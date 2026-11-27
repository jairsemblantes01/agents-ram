#!/usr/bin/env python3
"""Icono de Agents Code en la barra superior.

Sin dependencias fuera de las que trae Ubuntu: habla StatusNotifierItem y
com.canonical.dbusmenu directamente por D-Bus con Gio (los mismos protocolos
que usa libappindicator), así que funciona con la extensión de indicadores de
GNOME, KDE, Cinnamon, XFCE, etc.

    tray.py            icono en la barra (una sola instancia)
    tray.py --open     asegura que la vista corra y la abre en una ventana
    tray.py --sync     reparte la biblioteca de skills y agentes y avisa
    tray.py --doctor   ejecuta el diagnóstico y avisa
"""
import json
import os
import shutil
import socket
import subprocess
import sys
import threading

import gi

gi.require_version('GdkPixbuf', '2.0')
from gi.repository import GdkPixbuf, Gio, GLib  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICON_DIR = os.path.join(ROOT, 'desktop', 'icons')
APP_ICON = os.path.join(ROOT, 'viewer', 'logo.svg')
PORT = int(os.environ.get('AGENTS_RAM_VIEWER_PORT', '4317'))
URL = f'http://localhost:{PORT}'
SERVICE = 'agents-ram-viewer.service'
AUTOSTART = os.path.expanduser('~/.config/autostart/agents-ram-tray.desktop')
NODE = os.environ.get('AGENTS_RAM_NODE') or shutil.which('node') or 'node'
DATA_DIR = os.environ.get('AGENTS_RAM_DB_DIR') or os.path.join(
    os.environ.get('XDG_DATA_HOME') or os.path.expanduser('~/.local/share'), 'agents-ram')
LIBRARY_DIR = os.environ.get('AGENTS_RAM_LIBRARY_DIR') or os.path.join(DATA_DIR, 'library')
TRAY_NAME = 'io.github.agentsram.Tray'


# --- Acciones (sirven igual desde el icono y desde la línea de comandos) --------

def viewer_up():
    try:
        with socket.create_connection(('127.0.0.1', PORT), timeout=0.3):
            return True
    except OSError:
        return False


def systemctl(*args):
    return subprocess.run(['systemctl', '--user', *args], capture_output=True, text=True)


def detached(args):
    subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                     stderr=subprocess.DEVNULL, start_new_session=True)


def notify(summary, body='', actions=None):
    """Notificación de escritorio. Con acciones devuelve la que se eligió (bloquea)."""
    cmd = ['notify-send', '--app-name=Agents Code', f'--icon={APP_ICON}', summary, body]
    if not shutil.which('notify-send'):
        return None
    if not actions:
        detached(cmd)
        return None
    for key, label in actions.items():
        cmd.insert(1, f'--action={key}={label}')
    res = subprocess.run(cmd, capture_output=True, text=True)
    return res.stdout.strip() or None


# Ventana propia (modo app de Chromium) si hay un navegador que lo soporte.
APP_BROWSERS = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser',
                'microsoft-edge', 'brave-browser', 'vivaldi']


def open_window():
    for b in APP_BROWSERS:
        exe = shutil.which(b)
        if exe:
            return detached([exe, f'--app={URL}'])
    detached(['xdg-open', URL])


def ensure_viewer(then=None):
    """Arranca la vista si hace falta. Con `then`, no bloquea: espera en el bucle de GLib."""
    if viewer_up():
        return then() if then else True
    systemctl('start', SERVICE)
    if then is None:
        for _ in range(40):
            if viewer_up():
                return True
            GLib.usleep(150_000)
        return False
    tries = {'n': 0}

    def poll():
        tries['n'] += 1
        if viewer_up():
            then()
            return False
        if tries['n'] > 40:
            notify('No se pudo iniciar la vista', f'Revisa: journalctl --user -u {SERVICE}')
            return False
        return True
    GLib.timeout_add(150, poll)
    return None


def run_node(script, *args):
    return subprocess.run([NODE, os.path.join(ROOT, 'bin', script), *args],
                          capture_output=True, text=True, cwd=ROOT)


def save_report(name, text):
    os.makedirs(DATA_DIR, exist_ok=True)
    path = os.path.join(DATA_DIR, name)
    with open(path, 'w', encoding='utf-8') as f:
        f.write(text)
    return path


def do_sync():
    res = run_node('library.js', 'sync')
    out = res.stdout + res.stderr
    path = save_report('library-sync.txt', out)
    if res.returncode != 0:
        title, body = 'Error al sincronizar', (res.stderr.strip() or out.strip())[-300:]
    else:
        lines = [l for l in out.splitlines() if l.startswith('  ')]
        changed = sum(1 for l in lines if l.lstrip()[:1] in '+~-')
        conflicts = sum(1 for l in lines if l.lstrip().startswith('!'))
        title = 'Skills y agentes sincronizados'
        body = (f'{changed} cambio(s)' if changed else 'Todo estaba al día') + (f', {conflicts} conflicto(s)' if conflicts else '')
    if notify(title, body, {'ver': 'Ver detalle'}) == 'ver':
        detached(['xdg-open', path])


def do_doctor():
    res = run_node('doctor.js')
    out = res.stdout + res.stderr
    path = save_report('doctor.txt', out)
    last = (out.strip().splitlines() or [''])[-1]
    title = 'Agents Code está en orden' if res.returncode == 0 else 'Agents Code: hay cosas por revisar'
    if notify(title, last, {'ver': 'Ver diagnóstico'}) == 'ver':
        detached(['xdg-open', path])


# --- Equipo: sincronizar a mano y avisos para el administrador -------------------

TEAM_FILE = os.path.join(DATA_DIR, 'team.json')
TEAM_CHECK_SECONDS = 5 * 60  # respaldo: lo normal es el aviso en tiempo real


def team_connected():
    return os.path.exists(TEAM_FILE)


def do_team_sync():
    res = run_node('team.js', 'sync')
    out = (res.stdout + res.stderr).strip()
    path = save_report('team-sync.txt', out)
    if res.returncode != 0:
        title, body = 'No se pudo sincronizar con el equipo', out[-300:]
    else:
        title = 'Equipo sincronizado'
        body = '\n'.join(l for l in out.splitlines() if l.startswith(('Subido', 'Recibido', '  !')))[:300]
    if notify(title, body, {'ver': 'Ver detalle'}) == 'ver':
        detached(['xdg-open', path])


TEAM_LOCK = threading.Lock()


def check_team_events():
    """Novedades del equipo que el administrador no ha visto: una notificación."""
    if not team_connected():
        return
    # Una consulta a la vez (tiempo real y consulta periódica pueden coincidir).
    with TEAM_LOCK:
        res = run_node('team.js', 'notify', '--json', '--quiet')
    if res.returncode != 0:
        return
    try:
        events = json.loads(res.stdout or '[]')
    except ValueError:
        return
    if not events:
        return
    lines = [e.get('summary', '') for e in events[:5]]
    more = f'\n… y {len(events) - 5} más' if len(events) > 5 else ''
    title = 'Novedad en tu equipo' if len(events) == 1 else f'{len(events)} novedades en tu equipo'
    if notify(title, '\n'.join(lines) + more, {'abrir': 'Abrir Agents Code'}) == 'abrir':
        GLib.idle_add(lambda: ensure_viewer(then=open_window) and False)


def listen_team_stream():
    """Tiempo real: escucha /api/team/stream de la vista local (que recibe del hub
    por Server-Sent Events) y avisa en cuanto llega una novedad del equipo."""
    import time
    import urllib.request
    url = f'http://127.0.0.1:{PORT}/api/team/stream'
    while True:
        try:
            if team_connected():
                req = urllib.request.Request(url, headers={'Accept': 'text/event-stream'})
                # La vista manda un ping cada 25 s: sin nada en 90 s, se reconecta.
                with urllib.request.urlopen(req, timeout=90) as stream:
                    kind = None
                    for raw in stream:
                        line = raw.decode('utf-8', 'replace').rstrip('\r\n')
                        if line.startswith('event:'):
                            kind = line[6:].strip()
                        elif not line:
                            if kind == 'team-event':
                                threading.Thread(target=check_team_events, daemon=True).start()
                            kind = None
        except Exception:  # noqa: BLE001 — vista apagada o sin red: se reintenta
            pass
        time.sleep(10)


def autostart_enabled():
    try:
        with open(AUTOSTART, encoding='utf-8') as f:
            text = f.read()
    except OSError:
        return False
    return 'Hidden=true' not in text and 'X-GNOME-Autostart-enabled=false' not in text \
        and systemctl('is-enabled', SERVICE).stdout.strip() == 'enabled'


def set_autostart(on):
    systemctl('enable' if on else 'disable', SERVICE)
    try:
        with open(AUTOSTART, encoding='utf-8') as f:
            lines = [l for l in f.read().splitlines() if not l.startswith(('Hidden=', 'X-GNOME-Autostart-enabled='))]
    except OSError:
        return
    lines += [f'X-GNOME-Autostart-enabled={"true" if on else "false"}', f'Hidden={"false" if on else "true"}']
    with open(AUTOSTART, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines) + '\n')


# --- D-Bus: StatusNotifierItem + dbusmenu ------------------------------------------

SNI_XML = """
<node>
  <interface name="org.kde.StatusNotifierItem">
    <property name="Category" type="s" access="read"/>
    <property name="Id" type="s" access="read"/>
    <property name="Title" type="s" access="read"/>
    <property name="Status" type="s" access="read"/>
    <property name="WindowId" type="i" access="read"/>
    <property name="IconName" type="s" access="read"/>
    <property name="IconThemePath" type="s" access="read"/>
    <property name="IconPixmap" type="a(iiay)" access="read"/>
    <property name="OverlayIconName" type="s" access="read"/>
    <property name="AttentionIconName" type="s" access="read"/>
    <property name="ToolTip" type="(sa(iiay)ss)" access="read"/>
    <property name="ItemIsMenu" type="b" access="read"/>
    <property name="Menu" type="o" access="read"/>
    <method name="ContextMenu"><arg name="x" type="i" direction="in"/><arg name="y" type="i" direction="in"/></method>
    <method name="Activate"><arg name="x" type="i" direction="in"/><arg name="y" type="i" direction="in"/></method>
    <method name="SecondaryActivate"><arg name="x" type="i" direction="in"/><arg name="y" type="i" direction="in"/></method>
    <method name="Scroll"><arg name="delta" type="i" direction="in"/><arg name="orientation" type="s" direction="in"/></method>
    <signal name="NewTitle"/>
    <signal name="NewIcon"/>
    <signal name="NewToolTip"/>
    <signal name="NewStatus"><arg name="status" type="s"/></signal>
  </interface>
</node>
"""

MENU_XML = """
<node>
  <interface name="com.canonical.dbusmenu">
    <property name="Version" type="u" access="read"/>
    <property name="TextDirection" type="s" access="read"/>
    <property name="Status" type="s" access="read"/>
    <property name="IconThemePath" type="as" access="read"/>
    <method name="GetLayout">
      <arg type="i" name="parentId" direction="in"/>
      <arg type="i" name="recursionDepth" direction="in"/>
      <arg type="as" name="propertyNames" direction="in"/>
      <arg type="u" name="revision" direction="out"/>
      <arg type="(ia{sv}av)" name="layout" direction="out"/>
    </method>
    <method name="GetGroupProperties">
      <arg type="ai" name="ids" direction="in"/>
      <arg type="as" name="propertyNames" direction="in"/>
      <arg type="a(ia{sv})" name="properties" direction="out"/>
    </method>
    <method name="GetProperty">
      <arg type="i" name="id" direction="in"/>
      <arg type="s" name="name" direction="in"/>
      <arg type="v" name="value" direction="out"/>
    </method>
    <method name="Event">
      <arg type="i" name="id" direction="in"/>
      <arg type="s" name="eventId" direction="in"/>
      <arg type="v" name="data" direction="in"/>
      <arg type="u" name="timestamp" direction="in"/>
    </method>
    <method name="EventGroup">
      <arg type="a(isvu)" name="events" direction="in"/>
      <arg type="ai" name="idErrors" direction="out"/>
    </method>
    <method name="AboutToShow">
      <arg type="i" name="id" direction="in"/>
      <arg type="b" name="needUpdate" direction="out"/>
    </method>
    <method name="AboutToShowGroup">
      <arg type="ai" name="ids" direction="in"/>
      <arg type="ai" name="updatesNeeded" direction="out"/>
      <arg type="ai" name="idErrors" direction="out"/>
    </method>
    <signal name="ItemsPropertiesUpdated">
      <arg type="a(ia{sv})" name="updatedProps"/>
      <arg type="a(ia{s})" name="removedProps"/>
    </signal>
    <signal name="LayoutUpdated">
      <arg type="u" name="revision"/>
      <arg type="i" name="parent"/>
    </signal>
    <signal name="ItemActivationRequested">
      <arg type="i" name="id"/>
      <arg type="u" name="timestamp"/>
    </signal>
  </interface>
</node>
"""

SNI_PATH = '/StatusNotifierItem'
MENU_PATH = '/MenuBar'


def pixmap(svg, sizes=(22, 32, 48)):
    """El icono como ARGB32 en orden de red, por si el panel no resuelve IconName."""
    out = []
    for s in sizes:
        try:
            pb = GdkPixbuf.Pixbuf.new_from_file_at_size(svg, s, s)
        except GLib.Error:
            continue
        if not pb.get_has_alpha():
            pb = pb.add_alpha(False, 0, 0, 0)
        w, h, stride, px = pb.get_width(), pb.get_height(), pb.get_rowstride(), pb.get_pixels()
        argb = bytearray(w * h * 4)
        for y in range(h):
            for x in range(w):
                i, j = y * stride + x * 4, (y * w + x) * 4
                argb[j:j + 4] = bytes((px[i + 3], px[i], px[i + 1], px[i + 2]))
        out.append((w, h, bytes(argb)))
    return out


class Tray:
    def __init__(self, conn):
        self.conn = conn
        self.revision = 1
        self.up = viewer_up()
        self.autostart = autostart_enabled()
        self.busy = set()
        self.pixmaps = {name: pixmap(os.path.join(ICON_DIR, f'{name}.svg'))
                        for name in ('agents-ram-panel', 'agents-ram-panel-off')}
        self.bus_name = f'org.kde.StatusNotifierItem-{os.getpid()}-1'

    # --- estado ---

    def icon_name(self):
        return 'agents-ram-panel' if self.up else 'agents-ram-panel-off'

    def status_text(self):
        return f'● Vista activa en localhost:{PORT}' if self.up else '○ Vista detenida'

    def refresh(self):
        up, auto = viewer_up(), autostart_enabled()
        if (up, auto) == (self.up, self.autostart):
            return False
        icon_changed = up != self.up
        self.up, self.autostart = up, auto
        self.revision += 1
        self.emit(MENU_PATH, 'com.canonical.dbusmenu', 'LayoutUpdated', GLib.Variant('(ui)', (self.revision, 0)))
        if icon_changed:
            self.emit(SNI_PATH, 'org.kde.StatusNotifierItem', 'NewIcon', None)
            self.emit(SNI_PATH, 'org.kde.StatusNotifierItem', 'NewToolTip', None)
        return True

    def emit(self, path, iface, name, params):
        try:
            self.conn.emit_signal(None, path, iface, name, params)
        except GLib.Error:
            pass

    # --- menú ---

    def items(self):
        """(id, propiedades, acción). id 0 es la raíz."""
        sep = {'type': 'separator'}
        busy = lambda key, label: {'label': label + ('…' if key in self.busy else ''), 'enabled': key not in self.busy}  # noqa: E731
        return [
            (1, {'label': 'Abrir Agents Code'}, self.open),
            (2, sep, None),
            (3, {'label': self.status_text(), 'enabled': False}, None),
            (4, {'label': 'Iniciar la vista', 'visible': not self.up}, lambda: self.service('start')),
            (5, {'label': 'Reiniciar la vista', 'visible': self.up}, lambda: self.service('restart')),
            (6, {'label': 'Detener la vista', 'visible': self.up}, lambda: self.service('stop')),
            (7, sep, None),
            (8, busy('sync', 'Sincronizar skills y agentes'), lambda: self.background('sync', do_sync)),
            (9, busy('doctor', 'Diagnóstico'), lambda: self.background('doctor', do_doctor)),
            (10, {'label': 'Abrir carpeta de la biblioteca'}, self.open_library),
            (15, {'label': busy('team', 'Sincronizar con el equipo')['label'], 'enabled': 'team' not in self.busy,
                  'visible': team_connected()}, lambda: self.background('team', do_team_sync)),
            (11, sep, None),
            (12, {'label': 'Iniciar al encender el equipo', 'toggle-type': 'checkmark',
                  'toggle-state': 1 if self.autostart else 0}, self.toggle_autostart),
            (13, sep, None),
            (14, {'label': 'Salir y detener la vista'}, self.quit),
        ]

    @staticmethod
    def props_variant(props):
        types = {'label': 's', 'type': 's', 'toggle-type': 's', 'children-display': 's',
                 'icon-name': 's', 'enabled': 'b', 'visible': 'b', 'toggle-state': 'i'}
        return {k: GLib.Variant(types[k], v) for k, v in props.items()}

    def layout(self):
        children = [GLib.Variant('(ia{sv}av)', (i, self.props_variant(p), [])) for i, p, _ in self.items()]
        return (0, self.props_variant({'children-display': 'submenu'}), children)

    def find(self, item_id):
        return next(((p, a) for i, p, a in self.items() if i == item_id), (None, None))

    # --- acciones del menú ---

    def open(self):
        ensure_viewer(then=lambda: (open_window(), self.refresh()))

    def service(self, verb):
        systemctl(verb, SERVICE)
        GLib.timeout_add(700, lambda: self.refresh() and False)
        GLib.timeout_add(2000, lambda: self.refresh() and False)

    def background(self, key, fn):
        if key in self.busy:
            return
        self.busy.add(key)
        self.revision += 1
        self.emit(MENU_PATH, 'com.canonical.dbusmenu', 'LayoutUpdated', GLib.Variant('(ui)', (self.revision, 0)))

        def done():
            self.busy.discard(key)
            self.revision += 1
            self.emit(MENU_PATH, 'com.canonical.dbusmenu', 'LayoutUpdated', GLib.Variant('(ui)', (self.revision, 0)))
            return False

        def work():
            try:
                fn()
            finally:
                GLib.idle_add(done)
        threading.Thread(target=work, daemon=True).start()

    def open_library(self):
        os.makedirs(os.path.join(LIBRARY_DIR, 'skills'), exist_ok=True)
        os.makedirs(os.path.join(LIBRARY_DIR, 'agents'), exist_ok=True)
        detached(['xdg-open', LIBRARY_DIR])

    def toggle_autostart(self):
        set_autostart(not self.autostart)
        self.refresh()

    def quit(self):
        systemctl('stop', SERVICE)
        loop.quit()

    # --- D-Bus ---

    def sni_property(self, conn, sender, path, iface, prop):
        icon = self.icon_name()
        tip = ('', [], 'Agents Code', self.status_text())
        values = {
            'Category': ('s', 'ApplicationStatus'), 'Id': ('s', 'agents-ram'), 'Title': ('s', 'Agents Code'),
            'Status': ('s', 'Active'), 'WindowId': ('i', 0), 'IconName': ('s', icon),
            'IconThemePath': ('s', ICON_DIR), 'IconPixmap': ('a(iiay)', self.pixmaps[icon]),
            'OverlayIconName': ('s', ''), 'AttentionIconName': ('s', ''),
            'ToolTip': ('(sa(iiay)ss)', tip), 'ItemIsMenu': ('b', False), 'Menu': ('o', MENU_PATH),
        }
        t, v = values[prop]
        return GLib.Variant(t, v)

    def sni_call(self, conn, sender, path, iface, method, params, inv):
        if method == 'Activate':
            self.open()
        inv.return_value(None)

    def menu_property(self, conn, sender, path, iface, prop):
        return {
            'Version': GLib.Variant('u', 3), 'TextDirection': GLib.Variant('s', 'ltr'),
            'Status': GLib.Variant('s', 'normal'), 'IconThemePath': GLib.Variant('as', [ICON_DIR]),
        }[prop]

    def menu_call(self, conn, sender, path, iface, method, params, inv):
        args = params.unpack()
        if method == 'GetLayout':
            return inv.return_value(GLib.Variant('(u(ia{sv}av))', (self.revision, self.layout())))
        if method == 'GetGroupProperties':
            ids = args[0] or [i for i, _, _ in self.items()]
            rows = [(i, self.props_variant(p)) for i, p, _ in self.items() if i in ids]
            return inv.return_value(GLib.Variant('(a(ia{sv}))', (rows,)))
        if method == 'GetProperty':
            props, _ = self.find(args[0])
            v = (props or {}).get(args[1])
            if v is None:
                return inv.return_dbus_error('org.freedesktop.DBus.Error.InvalidArgs', 'Sin esa propiedad')
            return inv.return_value(GLib.Variant('(v)', (self.props_variant({args[1]: v})[args[1]],)))
        if method == 'Event':
            self.event(args[0], args[1])
            return inv.return_value(None)
        if method == 'EventGroup':
            for item_id, event_id, _, _ in args[0]:
                self.event(item_id, event_id)
            return inv.return_value(GLib.Variant('(ai)', ([],)))
        if method == 'AboutToShow':
            return inv.return_value(GLib.Variant('(b)', (self.refresh(),)))
        if method == 'AboutToShowGroup':
            changed = self.refresh()
            return inv.return_value(GLib.Variant('(aiai)', ([0] if changed else [], [])))
        inv.return_dbus_error('org.freedesktop.DBus.Error.UnknownMethod', method)

    def event(self, item_id, event_id):
        if event_id != 'clicked':
            return
        _, action = self.find(item_id)
        if action:
            GLib.idle_add(lambda: action() and False)

    def register(self):
        sni = Gio.DBusNodeInfo.new_for_xml(SNI_XML).interfaces[0]
        menu = Gio.DBusNodeInfo.new_for_xml(MENU_XML).interfaces[0]
        # register_object_with_closures2 en PyGObject reciente; register_object en el anterior.
        reg = getattr(self.conn, 'register_object_with_closures2', None) or self.conn.register_object
        reg(SNI_PATH, sni, self.sni_call, self.sni_property, None)
        reg(MENU_PATH, menu, self.menu_call, self.menu_property, None)
        request_name(self.conn, self.bus_name)
        # Si el panel se reinicia (p. ej. gnome-shell), hay que volver a registrarse.
        Gio.bus_watch_name_on_connection(self.conn, 'org.kde.StatusNotifierWatcher',
                                         Gio.BusNameWatcherFlags.NONE, self.on_watcher, None)

    def on_watcher(self, conn, name, owner):
        conn.call('org.kde.StatusNotifierWatcher', '/StatusNotifierWatcher', 'org.kde.StatusNotifierWatcher',
                  'RegisterStatusNotifierItem', GLib.Variant('(s)', (self.bus_name,)), None,
                  Gio.DBusCallFlags.NONE, -1, None, None)


def request_name(conn, name):
    res = conn.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'RequestName',
                         GLib.Variant('(su)', (name, 4)), GLib.VariantType('(u)'), Gio.DBusCallFlags.NONE, -1, None)
    return res.unpack()[0] == 1  # 1 = dueño principal; 4 = DO_NOT_QUEUE


def tray_running(conn):
    res = conn.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'NameHasOwner',
                         GLib.Variant('(s)', (TRAY_NAME,)), GLib.VariantType('(b)'), Gio.DBusCallFlags.NONE, -1, None)
    return res.unpack()[0]


def start_tray_detached():
    detached([sys.executable, os.path.abspath(__file__)])


loop = None


def main():
    global loop
    args = sys.argv[1:]
    if '--sync' in args:
        return do_sync()
    if '--doctor' in args:
        return do_doctor()
    conn = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    if '--open' in args:
        if not tray_running(conn):
            start_tray_detached()
        if ensure_viewer():
            open_window()
        else:
            notify('No se pudo iniciar la vista', f'Revisa: journalctl --user -u {SERVICE}')
        return None
    if not request_name(conn, TRAY_NAME):
        print('Agents Code ya está en la barra superior.', file=sys.stderr)
        return None
    tray = Tray(conn)
    tray.register()
    GLib.timeout_add_seconds(5, lambda: tray.refresh() or True)
    # Avisos del equipo: en tiempo real (listen_team_stream) y, de respaldo, al poco
    # de arrancar y luego cada 5 minutos, sin bloquear el icono.
    team_check = lambda: threading.Thread(target=check_team_events, daemon=True).start() or True  # noqa: E731
    GLib.timeout_add_seconds(20, lambda: team_check() and False)
    GLib.timeout_add_seconds(TEAM_CHECK_SECONDS, team_check)
    threading.Thread(target=listen_team_stream, daemon=True).start()
    loop = GLib.MainLoop()
    try:
        gi.require_version('GLibUnix', '2.0')
        from gi.repository import GLibUnix
        add_signal = lambda sig, fn: GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, sig, fn)  # noqa: E731
    except (ImportError, ValueError):
        add_signal = lambda sig, fn: GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, sig, fn)  # noqa: E731
    for sig in (2, 15):  # SIGINT, SIGTERM
        add_signal(sig, lambda: loop.quit() or False)
    loop.run()
    return None


if __name__ == '__main__':
    main()
