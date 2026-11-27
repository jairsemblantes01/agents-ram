#!/usr/bin/env node
// Agents Code como aplicación de escritorio en Linux:
//   - la vista corre como servicio de usuario de systemd (arranca al iniciar sesión
//     y se reinicia si se cae),
//   - un icono en la barra superior con sus opciones (desktop/tray.py),
//   - "Agents Code" en el menú de aplicaciones, que la abre en su propia ventana.
//
//   node bin/desktop.js             instala (o actualiza) y lo deja corriendo
//   node bin/desktop.js --dry-run   muestra qué archivos escribiría
//   node bin/desktop.js --uninstall lo quita todo (la memoria y la biblioteca no se tocan)
//   node bin/desktop.js --status    cómo está cada pieza
require('../lib/node-check').requireNode();
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const TRAY = path.join(ROOT, 'desktop', 'tray.py');
const ICON = path.join(ROOT, 'viewer', 'logo.svg');
const NODE = process.execPath; // absoluto: el servicio y el escritorio no ven el PATH de nvm
const SERVICE = 'agents-ram-viewer.service';
const home = os.homedir();
const short = (f) => f.replace(home, '~');

const FILES = {
  service: path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'systemd', 'user', SERVICE),
  autostart: path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'autostart', 'agents-ram-tray.desktop'),
  launcher: path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'applications', 'agents-ram.desktop'),
};

// Las variables AGENTS_RAM_* y OLLAMA_URL de quien instala pasan al servicio y al icono.
const passEnv = Object.entries(process.env)
  .filter(([k]) => k.startsWith('AGENTS_RAM_') || k === 'OLLAMA_URL')
  .sort(([a], [b]) => a.localeCompare(b));

// Exec de un .desktop: cada argumento entre comillas dobles, escapando lo reservado.
const q = (s) => `"${String(s).replace(/([\\"`$])/g, '\\$1')}"`;
const desktopExec = (...args) => ['env', `AGENTS_RAM_NODE=${NODE}`, ...passEnv.map(([k, v]) => `${k}=${v}`), 'python3', TRAY, ...args].map(q).join(' ');

function serviceUnit() {
  return [
    '# Generado por agents-ram (bin/desktop.js). Para quitarlo: node bin/desktop.js --uninstall',
    '[Unit]',
    `Description=Agents Code · vista local (http://localhost:${process.env.AGENTS_RAM_VIEWER_PORT || 4317})`,
    '',
    '[Service]',
    'Type=simple',
    `WorkingDirectory=${ROOT}`,
    `ExecStart=${NODE} ${path.join(ROOT, 'bin', 'viewer.js')}`,
    ...passEnv.map(([k, v]) => `Environment=${JSON.stringify(`${k}=${v}`)}`),
    'Restart=on-failure',
    'RestartSec=3',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

function autostartEntry() {
  return `[Desktop Entry]
Type=Application
Name=Agents Code (barra superior)
Comment=Icono de Agents Code en la barra superior
Exec=${desktopExec()}
Icon=${ICON}
Terminal=false
NoDisplay=true
X-GNOME-Autostart-enabled=true
X-GNOME-Autostart-Delay=3
Hidden=false
`;
}

function launcherEntry() {
  return `[Desktop Entry]
Type=Application
Name=Agents Code
GenericName=Memoria para agentes de código
Comment=Memoria, skills y agentes compartidos entre Claude Code, Codex, Cursor y OpenCode
Exec=${desktopExec('--open')}
Icon=${ICON}
Terminal=false
Categories=Development;
Keywords=memoria;memory;agents;claude;codex;cursor;skills;
StartupNotify=false
Actions=sync;doctor;

[Desktop Action sync]
Name=Sincronizar skills y agentes
Exec=${desktopExec('--sync')}

[Desktop Action doctor]
Name=Diagnóstico
Exec=${desktopExec('--doctor')}
`;
}

const systemctl = (...a) => spawnSync('systemctl', ['--user', ...a], { encoding: 'utf-8' });

function trayRunning() {
  const r = spawnSync('busctl', ['--user', 'status', 'io.github.agentsram.Tray'], { encoding: 'utf-8' });
  return r.status === 0;
}

function stopTray() {
  // El icono es dueño de un nombre en D-Bus: se le pide el PID y se termina ese proceso.
  const r = spawnSync('busctl', ['--user', 'status', 'io.github.agentsram.Tray'], { encoding: 'utf-8' });
  const pid = /^PID=(\d+)$/m.exec(r.stdout || '');
  if (pid) try { process.kill(Number(pid[1]), 'SIGTERM'); } catch { /* ya no corre */ }
}

function write(file, content, dryRun) {
  let current = null;
  try { current = fs.readFileSync(file, 'utf-8'); } catch { /* nuevo */ }
  if (current === content) return console.log(`  - al día: ${short(file)}`);
  if (!dryRun) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  console.log(`  ✓ ${current === null ? 'creado' : 'actualizado'}: ${short(file)}`);
}

function checkRequirements() {
  if (process.platform !== 'linux') throw new Error('La app de escritorio es solo para Linux.');
  const missing = [];
  if (systemctl('--version').status !== 0) missing.push('systemd (systemctl --user)');
  const py = spawnSync('python3', ['-c', "import gi; gi.require_version('GdkPixbuf','2.0'); from gi.repository import Gio, GLib, GdkPixbuf"], { encoding: 'utf-8' });
  if (py.status !== 0) missing.push('python3 con PyGObject (sudo apt install python3-gi gir1.2-gdkpixbuf-2.0)');
  if (missing.length) throw new Error(`Falta: ${missing.join('; ')}`);
  const watcher = spawnSync('busctl', ['--user', 'status', 'org.kde.StatusNotifierWatcher'], { encoding: 'utf-8' });
  if (watcher.status !== 0) {
    console.log('  ! Tu escritorio no muestra iconos de bandeja ahora mismo. En GNOME activa la extensión');
    console.log('    "AppIndicator and KStatusNotifierItem Support" (en Ubuntu: ubuntu-appindicators).');
  }
}

function install({ dryRun }) {
  console.log(`Agents Code · app de escritorio${dryRun ? ' (simulación, no se escribe nada)' : ''}\n`);
  checkRequirements();
  write(FILES.service, serviceUnit(), dryRun);
  write(FILES.autostart, autostartEntry(), dryRun);
  write(FILES.launcher, launcherEntry(), dryRun);
  if (dryRun) return;

  systemctl('daemon-reload');
  const en = systemctl('enable', SERVICE);
  if (en.status !== 0) throw new Error(`systemctl enable falló: ${en.stderr.trim()}`);
  // restart y no start: así toma el código nuevo si ya estaba corriendo.
  const st = systemctl('restart', SERVICE);
  console.log(st.status === 0 ? `  ✓ vista corriendo como servicio (${SERVICE})` : `  ! no arrancó: ${st.stderr.trim()} — journalctl --user -u ${SERVICE}`);
  spawnSync('update-desktop-database', [path.dirname(FILES.launcher)]);

  // Se reinicia el icono para que cargue el código nuevo.
  stopTray();
  const start = Date.now();
  const launch = () => {
    if (trayRunning() && Date.now() - start < 3000) return setTimeout(launch, 150);
    const env = { ...process.env, AGENTS_RAM_NODE: NODE };
    spawn('python3', [TRAY], { detached: true, stdio: 'ignore', env }).unref();
    console.log('  ✓ icono en la barra superior');
    console.log('\nListo. Busca "Agents Code" en el menú de aplicaciones o usa el icono de la barra.');
    console.log('Arranca solo al iniciar sesión. Para quitarlo: node bin/desktop.js --uninstall');
    return null;
  };
  launch();
}

function uninstall({ dryRun }) {
  console.log(`Agents Code · quitar app de escritorio${dryRun ? ' (simulación)' : ''}\n`);
  if (!dryRun) {
    stopTray();
    systemctl('disable', '--now', SERVICE);
  }
  for (const f of Object.values(FILES)) {
    if (!fs.existsSync(f)) { console.log(`  - no estaba: ${short(f)}`); continue; }
    if (!dryRun) fs.unlinkSync(f);
    console.log(`  ✓ quitado: ${short(f)}`);
  }
  if (!dryRun) systemctl('daemon-reload');
  console.log('\nLa memoria y la biblioteca de skills y agentes siguen intactas.');
}

function status() {
  const active = systemctl('is-active', SERVICE).stdout.trim();
  const enabled = systemctl('is-enabled', SERVICE).stdout.trim();
  console.log(`Vista (servicio):       ${active || 'desconocido'}, ${enabled === 'enabled' ? 'arranca con la sesión' : 'no arranca sola'}`);
  console.log(`Icono en la barra:      ${trayRunning() ? 'corriendo' : 'no corre'}`);
  for (const [k, f] of Object.entries(FILES)) console.log(`${k.padEnd(22)}  ${fs.existsSync(f) ? '✓' : '✗'} ${short(f)}`);
}

try {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => !['--dry-run', '--uninstall', '--status'].includes(a));
  if (unknown.length) throw new Error(`Opción desconocida: ${unknown.join(' ')}`);
  const dryRun = args.includes('--dry-run');
  if (args.includes('--status')) status();
  else if (args.includes('--uninstall')) uninstall({ dryRun });
  else install({ dryRun });
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
