#!/usr/bin/env node
// Instala Agents RAM en Claude Code, Codex y Cursor: los cuatro hooks y el
// servidor MCP, con una sola base de memoria. Es idempotente y conserva el
// resto de cada archivo (deja un .bak antes de cambiarlo).
//   node bin/install.js                    todos los clientes presentes
//   node bin/install.js --client cursor    solo uno (claude | codex | cursor)
//   node bin/install.js --dry-run          muestra qué haría, sin escribir
//   node bin/install.js --uninstall        quita solo lo de Agents RAM
//   node bin/install.js --join <enlace> --name "Tu nombre"
//                                          instala, se une al equipo y muestra qué carpetas y repos tener
require('../lib/node-check').requireNode();
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const {
  MCP_NAME, MCP_SERVER, hooksFile, withHooks, withoutHooks, withCursorMcp, withCodexMcp,
  readText, readJsonFile, writeFile,
} = require('../lib/install');
const { sync, unsync, libraryDir } = require('../lib/library');

const CLIENTS = ['claude', 'codex', 'cursor'];
const NAMES = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor' };
const DIRS = { claude: '.claude', codex: '.codex', cursor: '.cursor' };

function parseArgs(argv) {
  const args = { client: null, dryRun: false, uninstall: false, join: null, name: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--client') args.client = argv[++i];
    else if (argv[i] === '--dry-run') args.dryRun = true;
    else if (argv[i] === '--uninstall') args.uninstall = true;
    else if (argv[i] === '--join') args.join = argv[++i];
    else if (argv[i] === '--name') args.name = argv[++i];
    else throw new Error(`Opción desconocida: ${argv[i]}`);
  }
  if (args.client && !CLIENTS.includes(args.client)) throw new Error(`--client debe ser ${CLIENTS.join(' | ')}`);
  if (args.join && !args.name) throw new Error('Con --join, indica también tu nombre: --name "Tu nombre"');
  return args;
}

const home = os.homedir();
const short = (f) => f.replace(home, '~');
// Ruta absoluta de node en todos los clientes: las apps de escritorio, y una
// sesión abierta sin nvm cargado, no ven el PATH de nvm y usarían el node del
// sistema, que puede ser viejo (pasó en un servidor con Node 18).
const NODE = process.execPath;

function installHooks(client, { dryRun, uninstall }) {
  const file = hooksFile(client, home);
  const config = readJsonFile(file);
  const res = uninstall ? withoutHooks(config, client) : withHooks(config, client, NODE);
  const events = uninstall ? res.removed : res.added;
  const replaced = uninstall ? [] : res.replaced;
  if (events.length === 0 && replaced.length === 0) return console.log(`  - hooks: ${uninstall ? 'no había' : 'ya estaban'} (${short(file)})`);
  writeFile(file, JSON.stringify(res.config, null, 2) + '\n', { dryRun });
  if (replaced.length) console.log(`  ✓ hooks que apuntaban a otra carpeta u otro node reemplazados: ${replaced.join(', ')} (${short(file)})`);
  if (events.length) console.log(`  ✓ hooks ${uninstall ? 'quitados' : 'agregados'}: ${events.join(', ')} (${short(file)})`);
}

function installCursorMcp({ dryRun, uninstall }) {
  const file = path.join(home, '.cursor', 'mcp.json');
  const res = withCursorMcp(readJsonFile(file), NODE, { remove: uninstall });
  if (!res.changed) return console.log(`  - MCP: ${uninstall ? 'no estaba' : 'ya estaba'} (${short(file)})`);
  writeFile(file, JSON.stringify(res.config, null, 2) + '\n', { dryRun });
  console.log(`  ✓ MCP ${uninstall ? 'quitado' : 'registrado'} (${short(file)})`);
}

function installCodexMcp({ dryRun, uninstall }) {
  const file = path.join(home, '.codex', 'config.toml');
  const res = withCodexMcp(readText(file), NODE, { remove: uninstall });
  if (!res.changed) return console.log(`  - MCP: ${uninstall ? 'no estaba' : 'ya estaba'} (${short(file)})`);
  writeFile(file, res.text, { dryRun });
  console.log(`  ✓ MCP ${uninstall ? 'quitado' : 'registrado'} (${short(file)})`);
}

// ~/.claude.json es grande y Claude Code lo reescribe en vivo: mejor su propio CLI.
function installClaudeMcp({ dryRun, uninstall }) {
  const claude = (...a) => spawnSync('claude', a, { encoding: 'utf-8' });
  const probe = claude('mcp', 'get', MCP_NAME);
  if (probe.error) return console.log(`  ! MCP: no encontré el comando \`claude\`; regístralo con: claude mcp add --scope user ${MCP_NAME} -- ${NODE} ${MCP_SERVER}`);
  const present = probe.status === 0;
  // Registrado con otro node (p. ej. `node` del PATH): se vuelve a registrar con este.
  const otherNode = present && !uninstall && !String(probe.stdout).includes(NODE);
  if (present !== uninstall && !otherNode) return console.log(`  - MCP: ${uninstall ? 'no estaba' : 'ya estaba'} (claude mcp)`);
  if (!dryRun) {
    if (otherNode) claude('mcp', 'remove', MCP_NAME, '-s', 'user');
    const r = uninstall
      ? claude('mcp', 'remove', MCP_NAME, '-s', 'user')
      : claude('mcp', 'add', '--scope', 'user', MCP_NAME, '--', NODE, MCP_SERVER);
    if (r.status !== 0) return console.log(`  ! MCP: claude mcp falló: ${(r.stderr || r.stdout).trim()}`);
  }
  console.log(`  ✓ MCP ${uninstall ? 'quitado' : otherNode ? `registrado de nuevo con ${short(NODE)}` : 'registrado'} (claude mcp, alcance user)`);
}

// Skills y agentes de la biblioteca global (bin/library.js). Sin --client: todos.
function installLibrary({ dryRun, uninstall, client }) {
  const report = uninstall ? unsync({ dryRun }) : sync({ dryRun });
  const mine = report.filter((r) => !client || r.clients.includes(client) || r.status === 'remove');
  const changed = mine.filter((r) => r.status !== 'ok' && r.status !== 'conflict');
  const conflicts = mine.filter((r) => r.status === 'conflict');
  console.log(`\nBiblioteca de skills y agentes (${short(libraryDir())})`);
  if (!changed.length && !conflicts.length) console.log(`  - ${mine.length ? 'todo al día' : 'vacía'}`);
  if (changed.length) console.log(`  ✓ ${changed.length} enlace(s)/archivo(s) ${uninstall ? 'quitados' : 'creados o actualizados'}`);
  conflicts.forEach((r) => console.log(`  ! ${r.name}: ${r.detail} (${short(r.path)})`));
}

function run(args) {
  // Sin --client: Claude Code siempre, Codex y Cursor solo si están instalados.
  const targets = args.client ? [args.client] : CLIENTS.filter((c) => c === 'claude' || fs.existsSync(path.join(home, DIRS[c])));
  console.log(`Agents RAM · ${args.uninstall ? 'desinstalar' : 'instalar'}${args.dryRun ? ' (simulación, no se escribe nada)' : ''}`);
  for (const client of targets) {
    console.log(`\n${NAMES[client]}`);
    installHooks(client, args);
    ({ claude: installClaudeMcp, codex: installCodexMcp, cursor: installCursorMcp })[client](args);
  }
  installLibrary(args);
  const notes = [];
  if (targets.includes('codex') && !args.uninstall) notes.push('Codex: ejecuta /hooks una vez para aprobar los hooks nuevos.');
  notes.push('Reinicia los clientes para que carguen los cambios. `node bin/doctor.js` revisa que todo quedó bien.');
  console.log(`\n${notes.join('\n')}`);
}

// Unirse al equipo al final: así lo recibido se reparte con todo ya instalado.
async function joinTeam(args) {
  if (!args.join || args.uninstall || args.dryRun) return;
  const team = require('../lib/team');
  console.log('\nEquipo');
  const r = await team.join(args.join, args.name);
  console.log(`  ✓ te uniste a «${team.status().hubName}» como ${team.ROLE_LABEL[r.role]}`);
  console.log(`  Carpeta del equipo: ${r.workspace}`);
  for (const p of r.guide) {
    console.log(`  📁 ${p.name} → ${p.folder}`);
    for (const repo of p.repos) console.log(`     ${repo.root ? '✓' : '✗'} ${repo.path}  ${repo.root ? repo.slug : repo.clone}`);
  }
  console.log('  Clona lo que falte y sincroniza cuando quieras: node bin/team.js sync (o el visor: Biblioteca → 👥 Equipo)');
}

(async () => {
  try {
    const args = parseArgs(process.argv.slice(2));
    run(args);
    await joinTeam(args);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();
