'use strict';
// Gestor de sesiones de la pestaña «Consola»: ayudante pty, búfer de reconexión y ciclo de vida.
// Sin HTTP. El contenido de la terminal solo vive en memoria (OutputLog, acotado).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const HELPER = path.join(__dirname, 'console-pty.py');

function idleFromEnv() {
  const v = Number(process.env.AGENTS_RAM_CONSOLE_IDLE_MS);
  return Number.isFinite(v) && v >= 1000 ? v : 30 * 60 * 1000;
}

const LIMITS = {
  maxSessions: 4,
  idleMs: idleFromEnv(),
  bufferBytes: 256 * 1024,
  maxInputMsg: 64 * 1024,
  maxWsFrame: 1024 * 1024,
  clientHighWater: 1024 * 1024,
  maxClientsPerSession: 4,
  cols: [2, 500],
  rows: [1, 200],
  ticketTtlMs: 30 * 1000,
  killGraceMs: 5000,
  reconcileMs: 15 * 1000,
  startTimeoutMs: 10 * 1000,
};

const SEND_SLICE = 32 * 1024;

class ConsoleError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra || {};
  }
}

// Búfer con offsets absolutos. Guarda como mucho `cap` bytes, en bloques de tamaño fijo: los
// trozos pequeños se juntan, así que la memoria y el coste de since() no dependen del número de
// escrituras.
const BLOCK = 16 * 1024;
class OutputLog {
  constructor(cap = LIMITS.bufferBytes) {
    this.cap = cap;
    this.blocks = []; // { off, buf, len }
    this.head = 0;
    this.total = 0;
    this.startOff = 0;
  }

  get start() { return this.startOff; }
  get size() { return this.total - this.startOff; }

  append(buf) {
    let pos = 0;
    while (pos < buf.length) {
      let last = this.blocks[this.blocks.length - 1];
      if (!last || last.len === last.buf.length) {
        last = { off: this.total, buf: Buffer.allocUnsafe(BLOCK), len: 0 };
        this.blocks.push(last);
      }
      const n = Math.min(last.buf.length - last.len, buf.length - pos);
      buf.copy(last.buf, last.len, pos, pos + n);
      last.len += n;
      this.total += n;
      pos += n;
    }
    while (this.size > this.cap) {
      const first = this.blocks[this.head];
      const end = first.off + first.len;
      const cut = this.total - this.cap;
      if (cut >= end && this.head < this.blocks.length - 1) { this.blocks[this.head++] = undefined; this.startOff = this.blocks[this.head].off; }
      else { this.startOff = cut; break; }
    }
    if (this.head > 64) { this.blocks = this.blocks.slice(this.head); this.head = 0; }
  }

  // Bytes desde `offset`. Si ya se recortaron, devuelve `gap:true` y empieza en el primer byte
  // conservado, saltando bytes de continuación UTF-8 para no abrir a mitad de carácter.
  since(offset) {
    let from = Math.min(Math.max(0, offset), this.total);
    let gap = false;
    if (from < this.startOff) { from = this.startOff; gap = true; }
    const parts = [];
    for (let i = this.blocks.length - 1; i >= this.head; i--) {
      const c = this.blocks[i];
      if (c.off + c.len <= from) break;
      parts.push(c.off >= from ? c.buf.subarray(0, c.len) : c.buf.subarray(from - c.off, c.len));
      if (c.off <= from) break;
    }
    parts.reverse();
    let data = parts.length === 1 ? parts[0] : Buffer.concat(parts);
    if (gap) {
      let i = 0;
      while (i < data.length && i < 4 && (data[i] & 0xc0) === 0x80) i++;
      if (i) { data = data.subarray(i); from += i; }
    }
    return { gap, from, data };
  }
}

function chooseShell(env = process.env) {
  const s = env.SHELL;
  try {
    if (typeof s === 'string' && path.isAbsolute(s) && fs.statSync(s).isFile()) {
      fs.accessSync(s, fs.constants.X_OK);
      return s;
    }
  } catch { /* se usa /bin/sh */ }
  return '/bin/sh';
}

// Shells interactivas que se ofrecen en el selector de la consola. Se omiten las restringidas
// (rbash) y lo que no es una shell (screen, tmux...).
const SHELL_NAMES = ['zsh', 'bash', 'fish', 'nu', 'pwsh', 'elvish', 'xonsh', 'ksh', 'mksh', 'tcsh', 'csh', 'dash', 'sh'];

// Shells instaladas: [{ id, path, default }]. La predeterminada es la de $SHELL (o /bin/sh) y va
// primero. Una por nombre (/bin/zsh y /usr/bin/zsh son la misma). Fuente: /etc/shells.
function listShells(env = process.env, { read = () => fs.readFileSync('/etc/shells', 'utf8') } = {}) {
  const def = chooseShell(env);
  let lines = [];
  try { lines = String(read()).split('\n'); } catch { /* sin /etc/shells */ }
  const byName = new Map();
  const seen = new Set(); // rutas reales: /bin/sh suele ser un enlace a dash
  const candidates = lines.map((l) => l.trim()).filter((p) => p && !p.startsWith('#') && path.isAbsolute(p) && SHELL_NAMES.includes(path.basename(p)))
    .sort((x, y) => SHELL_NAMES.indexOf(path.basename(x)) - SHELL_NAMES.indexOf(path.basename(y)));
  for (const p of [def, ...candidates]) {
    const id = path.basename(p);
    if (!SHELL_NAMES.includes(id) || byName.has(id)) continue;
    let real;
    try { real = fs.realpathSync(p); if (!fs.statSync(real).isFile()) continue; fs.accessSync(p, fs.constants.X_OK); } catch { continue; }
    if (seen.has(real)) continue;
    seen.add(real);
    byName.set(id, { id, path: p, default: p === def });
  }
  return [...byName.values()].sort((a, b) => (b.default - a.default) || (SHELL_NAMES.indexOf(a.id) - SHELL_NAMES.indexOf(b.id)));
}

function shellEnv(baseEnv, { shell, cwd }) {
  const out = {};
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined) continue;
    if (/^npm_/i.test(k) || k.startsWith('AGENTS_RAM_CONSOLE_')) continue;
    out[k] = v;
  }
  out.TERM = 'xterm-256color';
  out.COLORTERM = 'truecolor';
  out.SHELL = shell;
  out.PWD = cwd;
  return out;
}

let pythonProbe;
function probePython() {
  if (pythonProbe !== undefined) return pythonProbe;
  try {
    const r = spawnSync('python3', ['-I', '-c', 'import sys,pty,termios,fcntl; sys.exit(sys.version_info < (3,9))'], { timeout: 3000, stdio: 'ignore' });
    pythonProbe = r.status === 0;
  } catch { pythonProbe = false; }
  return pythonProbe;
}

function availability({ platform = process.platform, uid = typeof process.getuid === 'function' ? process.getuid() : -1, python } = {}) {
  if (platform === 'win32') return { ok: false, reason: 'La consola aún no está disponible en Windows' };
  if (platform !== 'linux' && platform !== 'darwin') return { ok: false, reason: 'La consola solo está disponible en Linux y macOS' };
  if (uid < 0) return { ok: false, reason: 'La consola no está disponible en este sistema' };
  if (uid === 0) return { ok: false, reason: 'La consola no se ofrece si el visor corre como root' };
  const hasPython = python === undefined ? probePython() : python;
  if (!hasPython) return { ok: false, reason: 'Falta python3 (en macOS: xcode-select --install)' };
  return { ok: true, reason: '' };
}

function frame(type, payload) {
  const b = Buffer.alloc(5 + payload.length);
  b.write(type, 0, 'latin1');
  b.writeUInt32BE(payload.length, 1);
  payload.copy(b, 5);
  return b;
}

function defaultSpawnHelper({ shell, cwd, cols, rows, env }) {
  return spawn('python3', ['-I', '-B', HELPER, shell, cwd, String(cols), String(rows)], {
    stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    detached: true,
    env,
  });
}

const clamp = (n, [lo, hi]) => Math.min(hi, Math.max(lo, n));

class Session {
  constructor(manager, { project, root, cwd, shell, cols, rows }) {
    this.m = manager;
    this.id = crypto.randomBytes(16).toString('hex');
    this.project = project;
    this.root = root;
    this.cwd = cwd;
    this.shell = shell;
    this.cols = cols;
    this.rows = rows;
    this.startedAt = Date.now();
    this.state = 'starting';
    this.clients = new Set();
    this.log = new OutputLog(manager.limits.bufferBytes);
    this.exit = null;
    this.pid = null;
    this.helper = null;
    this.closing = false;
    this.idleTimer = null;
    this.killTimer = null;
    this.ctlBuf = '';
    this.finished = new Promise((res) => { this.resolveFinished = res; });
    this.ready = new Promise((res, rej) => { this.resolveReady = res; this.rejectReady = rej; });
    this.ready.catch(() => {});
  }

  start(env) {
    const h = this.m.spawnHelper({ shell: this.shell, cwd: this.cwd, cols: this.cols, rows: this.rows, env });
    this.helper = h;
    h.stdout.on('data', (d) => this.onOutput(d));
    h.stderr.on('data', () => {});
    h.stdio[3].setEncoding('utf8');
    h.stdio[3].on('data', (d) => this.onCtl(d));
    h.stdin.on('error', () => {});
    h.stdin.on('drain', () => { for (const c of this.clients) c.conn.socket.resume(); });
    h.on('error', (e) => this.fail(new ConsoleError(500, `No se pudo lanzar el ayudante: ${e.message}`)));
    h.on('close', () => this.onHelperClose());
    this.startTimer = setTimeout(() => this.fail(new ConsoleError(500, 'La consola tardó demasiado en arrancar')), this.m.limits.startTimeoutMs);
    this.startTimer.unref();
    this.armIdle();
  }

  fail(err) {
    if (this.state !== 'starting') return;
    this.rejectReady(err);
    this.terminate();
  }

  onCtl(chunk) {
    this.ctlBuf += chunk;
    let i;
    while ((i = this.ctlBuf.indexOf('\n')) >= 0) {
      const line = this.ctlBuf.slice(0, i);
      this.ctlBuf = this.ctlBuf.slice(i + 1);
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (!msg || typeof msg !== 'object') continue;
      if (msg.t === 'started') {
        this.pid = msg.pid;
        this.state = 'active';
        clearTimeout(this.startTimer);
        this.resolveReady(this);
      } else if (msg.t === 'error') {
        const text = msg.code === 'cwd' ? `No se pudo abrir la carpeta del proyecto (${msg.message})` : `No se pudo arrancar la shell (${msg.message})`;
        this.fail(new ConsoleError(500, text, { code: msg.code }));
      } else if (msg.t === 'exit') {
        this.markEnded({ code: msg.code, signal: msg.signal });
      }
    }
  }

  onOutput(d) {
    this.log.append(d);
    for (const c of this.clients) this.pump(c);
  }

  onHelperClose() {
    clearTimeout(this.killTimer);
    clearTimeout(this.startTimer);
    if (this.state === 'starting') this.rejectReady(new ConsoleError(500, 'El ayudante de la consola terminó al arrancar'));
    this.markEnded(this.exit || { code: null, signal: null });
    this.resolveFinished();
  }

  markEnded(exit) {
    if (this.state === 'ended' && this.exit) return;
    this.exit = exit;
    this.state = 'ended';
    for (const c of this.clients) this.pump(c);
    this.m.audit('exit', { project: this.project, id: this.id, pid: this.pid, code: exit.code, signal: exit.signal });
    this.armIdle();
  }

  addClient(conn, from) {
    const requested = Number.isFinite(from) ? from : 0;
    const first = this.log.since(requested);
    const gap = first.gap;
    const c = { conn, sent: first.from, paused: false, waiting: false };
    this.clients.add(c);
    clearTimeout(this.idleTimer);
    conn.sendText(JSON.stringify({ t: 'hello', id: this.id, cols: this.cols, rows: this.rows, from: c.sent, gap }));
    this.pump(c);
    return c;
  }

  removeClient(c) {
    if (!this.clients.delete(c)) return;
    if (this.clients.size === 0) this.armIdle();
  }

  pump(c) {
    const sock = c.conn.socket;
    if (c.paused || c.conn.closed) return;
    const high = this.m.limits.clientHighWater;
    while (c.sent < this.log.total) {
      if (sock.writableLength >= high) {
        if (!c.waiting) { c.waiting = true; sock.once('drain', () => { c.waiting = false; this.pump(c); }); }
        return;
      }
      const r = this.log.since(c.sent);
      if (r.gap) c.conn.sendText(JSON.stringify({ t: 'gap' }));
      const slice = r.data.subarray(0, SEND_SLICE);
      c.conn.sendBinary(slice);
      c.sent = r.from + slice.length;
    }
    if (this.state === 'ended' && !c.exitSent) {
      c.exitSent = true;
      c.conn.sendText(JSON.stringify({ t: 'exit', code: this.exit.code, signal: this.exit.signal }));
    }
  }

  write(str) {
    if (this.state !== 'active') return;
    const buf = Buffer.from(String(str), 'utf8');
    if (buf.length === 0) return;
    const ok = this.helper.stdin.write(frame('d', buf));
    if (!ok) for (const c of this.clients) c.conn.socket.pause();
  }

  resize(cols, rows) {
    if (this.state !== 'active') return;
    if (!Number.isInteger(cols) || !Number.isInteger(rows)) return;
    if (cols < this.m.limits.cols[0] || cols > this.m.limits.cols[1]) return;
    if (rows < this.m.limits.rows[0] || rows > this.m.limits.rows[1]) return;
    if (cols === this.cols && rows === this.rows) return;
    this.cols = cols;
    this.rows = rows;
    const p = Buffer.alloc(4);
    p.writeUInt16BE(cols, 0);
    p.writeUInt16BE(rows, 2);
    this.helper.stdin.write(frame('r', p));
  }

  armIdle() {
    clearTimeout(this.idleTimer);
    if (this.closing || (this.clients.size > 0 && this.state !== 'ended')) return;
    this.idleTimer = setTimeout(() => this.m.close(this.id, 'idle'), this.m.limits.idleMs);
    this.idleTimer.unref();
  }

  // SIGTERM al ayudante; él limpia toda la sesión. Si no sale a tiempo, SIGKILL.
  terminate() {
    const h = this.helper;
    if (!h || h.exitCode !== null || h.signalCode !== null) { this.resolveFinished(); return; }
    try { process.kill(h.pid, 'SIGTERM'); } catch { /* ya terminó */ }
    clearTimeout(this.killTimer);
    this.killTimer = setTimeout(() => {
      try { process.kill(h.pid, 'SIGKILL'); } catch { /* ya terminó */ }
      if (this.pid) { try { process.kill(-this.pid, 'SIGKILL'); } catch { /* ya terminó */ } }
    }, this.m.limits.killGraceMs);
    this.killTimer.unref();
  }

  close(reason) {
    if (this.closing) return this.finished;
    this.closing = true;
    clearTimeout(this.idleTimer);
    for (const c of this.clients) {
      c.conn.sendText(JSON.stringify({ t: 'closed', reason }));
      c.conn.close(1000, reason);
    }
    this.clients.clear();
    this.terminate();
    this.m.audit('close', { project: this.project, id: this.id, pid: this.pid, reason });
    return this.finished;
  }

  info() {
    return {
      id: this.id, project: this.project, root: this.root, cwd: this.cwd, shell: this.shell,
      state: this.state, startedAt: this.startedAt, ageMs: Date.now() - this.startedAt,
      clients: this.clients.size, cols: this.cols, rows: this.rows,
      exit: this.exit,
    };
  }
}

class ConsoleManager {
  constructor({ rootsOf, spawnHelper = defaultSpawnHelper, limits = {}, audit = () => {}, availability: avail, baseEnv, shells } = {}) {
    this.rootsOf = rootsOf;
    this.spawnHelper = spawnHelper;
    this.limits = { ...LIMITS, ...limits };
    this.audit = audit;
    this.avail = avail || (() => availability());
    this.baseEnv = baseEnv || process.env;
    this.shellsOf = shells || (() => listShells(this.baseEnv));
    this.sessions = new Map(); // id -> Session
  }

  availability() { return this.avail(); }

  shells() { return this.shellsOf(); }

  byProject(project) {
    for (const s of this.sessions.values()) if (s.project === project && !s.closing) return s;
    return null;
  }

  get(id) { return this.sessions.get(id) || null; }

  list() { return [...this.sessions.values()].map((s) => s.info()); }

  // Raíces del proyecto con la marca de si existen como carpeta en este PC.
  rootsInfo(project) {
    const roots = this.rootsOf(project);
    if (!roots) return null;
    return roots.map((p, index) => ({ index, path: p, exists: dirOf(p) !== null }));
  }

  async open({ project, rootIndex, cols, rows, shell: shellId }) {
    const av = this.avail();
    if (!av.ok) throw new ConsoleError(503, av.reason);
    const roots = typeof project === 'string' ? this.rootsOf(project) : null;
    if (!roots) throw new ConsoleError(404, 'Proyecto no encontrado');
    let idx = null;
    if (rootIndex !== undefined && rootIndex !== null) {
      if (!Number.isInteger(rootIndex) || rootIndex < 0 || rootIndex >= roots.length) throw new ConsoleError(400, 'Carpeta no válida');
      idx = rootIndex;
    }
    // Shell elegida: solo una de las instaladas (por nombre), nunca una ruta que mande el cliente.
    let picked = null;
    if (shellId !== undefined && shellId !== null) {
      picked = typeof shellId === 'string' ? this.shells().find((x) => x.id === shellId) : null;
      if (!picked) throw new ConsoleError(400, 'Esa shell no está instalada en este PC');
    }
    const old = [...this.sessions.values()].find((s) => s.project === project && !s.closing);
    if (old && old.state !== 'ended') {
      if (idx !== null && roots[idx] !== old.root) throw new ConsoleError(409, 'El proyecto ya tiene una consola abierta en otra carpeta', { root: old.root });
      if (picked && picked.path !== old.shell) throw new ConsoleError(409, 'El proyecto ya tiene una consola abierta con otra shell; ciérrala primero', { shell: old.shell });
      await old.ready;
      return { session: old, state: 'existing' };
    }
    if (old) { this.sessions.delete(old.id); old.close('replaced'); }
    const live = [...this.sessions.values()].filter((s) => !s.closing && s.state !== 'ended').length;
    if (live >= this.limits.maxSessions) throw new ConsoleError(429, `Ya hay ${this.limits.maxSessions} consolas abiertas; cierra alguna`);

    let root = null;
    let cwd = null;
    if (idx === null) {
      for (const r of roots) { const real = dirOf(r); if (real) { root = r; cwd = real; break; } }
    } else {
      const real = dirOf(roots[idx]);
      if (real) { root = roots[idx]; cwd = real; }
    }
    if (!cwd) throw new ConsoleError(409, 'Ninguna carpeta del proyecto existe en este PC', { expected: roots });

    const shell = picked ? picked.path : chooseShell(this.baseEnv);
    const s = new Session(this, {
      project, root, cwd, shell,
      cols: clamp(Number.isInteger(cols) ? cols : 80, this.limits.cols),
      rows: clamp(Number.isInteger(rows) ? rows : 24, this.limits.rows),
    });
    this.sessions.set(s.id, s);
    try {
      s.start(shellEnv(this.baseEnv, { shell, cwd }));
      await s.ready;
    } catch (e) {
      this.sessions.delete(s.id);
      s.terminate();
      throw e instanceof ConsoleError ? e : new ConsoleError(500, `No se pudo abrir la consola: ${e.message}`);
    }
    this.audit('open', { project, id: s.id, pid: s.pid });
    return { session: s, state: 'new' };
  }

  close(id, reason = 'user') {
    const s = this.sessions.get(id);
    if (!s) return Promise.resolve();
    this.sessions.delete(id);
    return s.close(reason);
  }

  // Cierra las sesiones cuyo proyecto ya no existe o cuya raíz ya no es una de sus raíces.
  reconcile() {
    for (const s of [...this.sessions.values()]) {
      const roots = this.rootsOf(s.project);
      if (!roots || !roots.includes(s.root)) this.close(s.id, 'project');
    }
  }

  async shutdownAll(reason = 'shutdown') {
    const all = [...this.sessions.keys()].map((id) => this.close(id, reason));
    await Promise.race([Promise.all(all), new Promise((r) => { const t = setTimeout(r, this.limits.killGraceMs + 500); t.unref(); })]);
  }

  // Último recurso síncrono (process.on('exit')): SIGTERM a los ayudantes que queden.
  killAllSync() {
    for (const s of this.sessions.values()) {
      const h = s.helper;
      if (h && h.exitCode === null && h.signalCode === null) { try { process.kill(h.pid, 'SIGTERM'); } catch { /* ya terminó */ } }
    }
  }
}

function dirOf(p) {
  try {
    const real = fs.realpathSync(p);
    return fs.statSync(real).isDirectory() ? real : null;
  } catch { return null; }
}

module.exports = {
  LIMITS, ConsoleError, OutputLog, Session, ConsoleManager,
  chooseShell, listShells, shellEnv, availability, probePython, frame, HELPER,
};
