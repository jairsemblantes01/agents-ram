# Ayudante pty de la pestaña «Consola». Solo biblioteca estándar, Python >= 3.9.
# Uso: python3 -I -B console-pty.py <shell> <cwd> <cols> <rows>
#
# stdin  (Node -> ayudante): tramas [tipo:1][longitud:uint32 BE][carga]
#          'd' bytes de entrada para el pty; 'r' redimensión (uint16 cols, uint16 rows).
# stdout (ayudante -> Node): bytes crudos del pty.
# fd 3   (ayudante -> Node): líneas JSON de control:
#          {"t":"started","pid":N} | {"t":"error","code":"cwd"|"exec","message":"..."}
#          {"t":"exit","code":N|null,"signal":S|null}
# stderr: diagnóstico del propio ayudante; nunca lleva bytes de la terminal.
#
# Muere solo cuando su stdin llega a EOF (el visor murió) y limpia toda la sesión de la shell.
import errno
import fcntl
import json
import os
import select
import signal
import struct
import subprocess
import sys
import termios
import time

import pty

HEADER = 5
MAX_PENDING_IN = 256 * 1024

ctl = None
pid = 0
master = -1
closing = False
status = None
reported = False


def emit(obj):
    global ctl
    try:
        if ctl is None:
            ctl = os.fdopen(3, 'w', buffering=1)
        ctl.write(json.dumps(obj) + '\n')
        ctl.flush()
    except Exception:
        pass


def winsz(fd, cols, rows):
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
    except OSError:
        pass


def reap():
    global status
    if status is not None or not pid:
        return
    try:
        w, st = os.waitpid(pid, os.WNOHANG)
    except ChildProcessError:
        status = 0
        return
    if w == pid:
        status = st


def session_pids():
    # None si no hay pgrep (se usará el grupo de procesos).
    try:
        r = subprocess.run(['pgrep', '-s', str(pid)], capture_output=True, text=True, timeout=2)
    except (OSError, subprocess.SubprocessError):
        return None
    return [int(x) for x in r.stdout.split() if x.isdigit()]


def send_signal(sig, pids):
    if pids is None:
        for target in (pid, _foreground_pgid()):
            if target and target > 0:
                try:
                    os.killpg(target, sig)
                except OSError:
                    pass
        return
    for p in pids:
        try:
            os.kill(p, sig)
        except OSError:
            pass


def _foreground_pgid():
    try:
        return os.tcgetpgrp(master)
    except OSError:
        return 0


def session_alive():
    reap()
    pids = session_pids()
    if pids is None:
        try:
            os.killpg(pid, 0)
            return status is None
        except OSError:
            return False
    return len(pids) > 0


def shutdown():
    global closing, master
    if closing:
        return
    closing = True
    for sig, wait in ((signal.SIGHUP, 1.0), (signal.SIGTERM, 1.0), (signal.SIGKILL, 0.5)):
        pids = session_pids()
        if pids is not None and not pids and status is not None:
            break
        send_signal(sig, pids)
        if sig == signal.SIGHUP and master >= 0:
            try:
                os.close(master)
            except OSError:
                pass
            master = -1
        end = time.time() + wait
        while time.time() < end:
            if not session_alive():
                break
            time.sleep(0.05)
        if not session_alive():
            break
    reap()


def report_exit():
    global reported, status
    if reported:
        return
    reported = True
    reap()
    if status is None:
        try:
            _, st = os.waitpid(pid, 0)
        except ChildProcessError:
            st = 0
        status = st
    st = status
    if os.WIFEXITED(st):
        emit({'t': 'exit', 'code': os.WEXITSTATUS(st), 'signal': None})
    elif os.WIFSIGNALED(st):
        emit({'t': 'exit', 'code': None, 'signal': os.WTERMSIG(st)})
    else:
        emit({'t': 'exit', 'code': None, 'signal': None})


def on_term(*_):
    if closing:
        return
    shutdown()
    report_exit()
    os._exit(0)


def write_all(fd, data):
    view = memoryview(data)
    while view:
        n = os.write(fd, view)
        view = view[n:]


def restore_signals():
    # CPython ignora SIGPIPE y SIGXFSZ y exec conserva lo ignorado: la shell debe ver las
    # disposiciones por defecto, como en una terminal normal.
    for sig in signal.valid_signals():
        if sig in (signal.SIGKILL, signal.SIGSTOP):
            continue
        try:
            signal.signal(sig, signal.SIG_DFL)
        except (OSError, ValueError, RuntimeError):
            pass


def child_exec(shell):
    restore_signals()
    os.closerange(3, 1024)
    candidates = [shell]
    if shell != '/bin/sh':
        candidates.append('/bin/sh')
    last = None
    for cand in candidates:
        try:
            os.execv(cand, ['-' + os.path.basename(cand)])
        except OSError as e:
            last = e
    try:
        os.write(2, ('No se pudo arrancar la shell: %s\r\n' % (last,)).encode())
    finally:
        os._exit(127)


def main():
    global pid, master, status
    if len(sys.argv) != 5:
        sys.stderr.write('uso: console-pty.py <shell> <cwd> <cols> <rows>\n')
        return 64
    shell, cwd = sys.argv[1], sys.argv[2]
    cols, rows = int(sys.argv[3]), int(sys.argv[4])
    try:
        os.chdir(cwd)
    except OSError as e:
        emit({'t': 'error', 'code': 'cwd', 'message': e.strerror or 'cwd'})
        return 2

    pid, master = pty.fork()
    if pid == 0:
        child_exec(shell)
        os._exit(127)

    winsz(master, cols, rows)
    for s in (signal.SIGINT, signal.SIGHUP, signal.SIGPIPE):
        signal.signal(s, signal.SIG_IGN)
    signal.signal(signal.SIGTERM, on_term)
    fl = fcntl.fcntl(master, fcntl.F_GETFL)
    fcntl.fcntl(master, fcntl.F_SETFL, fl | os.O_NONBLOCK)
    emit({'t': 'started', 'pid': pid})

    stdin = sys.stdin.fileno()
    ppid0 = os.getppid()
    hup = select.poll()
    hup.register(stdin, 0)  # sin eventos pedidos: solo informa de POLLHUP/POLLERR
    inbuf = b''
    pending = b''
    stdin_open = True
    try:
        while True:
            if os.getppid() != ppid0:
                break  # el visor murió
            if len(pending) >= MAX_PENDING_IN and any(ev & (select.POLLHUP | select.POLLERR) for _, ev in hup.poll(0)):
                break  # EOF aunque no se esté leyendo stdin
            rl = [master]
            wl = []
            if stdin_open and len(pending) < MAX_PENDING_IN:
                rl.append(stdin)
            if pending:
                wl.append(master)
            try:
                r, w, _ = select.select(rl, wl, [], 0.25)
            except InterruptedError:
                continue
            if master in r:
                try:
                    data = os.read(master, 65536)
                except OSError as e:
                    data = b''
                    if e.errno in (errno.EAGAIN, errno.EINTR):
                        data = None
                if data:
                    write_all(1, data)
            if stdin in r:
                chunk = os.read(stdin, 65536)
                if not chunk:
                    stdin_open = False
                    break
                inbuf += chunk
                while len(inbuf) >= HEADER:
                    kind = inbuf[0:1]
                    n = struct.unpack('>I', inbuf[1:5])[0]
                    if len(inbuf) < HEADER + n:
                        break
                    payload, inbuf = inbuf[HEADER:HEADER + n], inbuf[HEADER + n:]
                    if kind == b'd':
                        pending += payload
                    elif kind == b'r' and n == 4:
                        c, rr = struct.unpack('>HH', payload)
                        winsz(master, c, rr)
            if pending and master in w:
                try:
                    n = os.write(master, pending)
                    pending = pending[n:]
                except (BlockingIOError, InterruptedError):
                    pass
                except OSError:
                    pending = b''
            reap()
            if status is not None:
                # Vaciar la salida que quede y limpiar los trabajos en segundo plano.
                try:
                    while select.select([master], [], [], 0.05)[0]:
                        d = os.read(master, 65536)
                        if not d:
                            break
                        write_all(1, d)
                except OSError:
                    pass
                break
    except BrokenPipeError:
        pass
    shutdown()
    report_exit()
    return 0


if __name__ == '__main__':
    code = main()
    try:
        sys.stdout.flush()
    except Exception:
        pass
    os._exit(code or 0)
