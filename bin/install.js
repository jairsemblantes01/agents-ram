#!/usr/bin/env node
// Instala Agents Code en Claude Code, Codex, Cursor y OpenCode: los hooks (o, en
// OpenCode, el plugin del panel Agentes) y el servidor MCP, con una sola base de
// memoria. Es idempotente y conserva el resto de cada archivo (deja un .bak antes
// de cambiarlo).
//   node bin/install.js                    todos los clientes presentes
//   node bin/install.js --client cursor    solo uno (claude | codex | cursor | opencode)
//   node bin/install.js --dry-run          muestra qué haría, sin escribir
//   node bin/install.js --uninstall        quita solo lo de Agents Code
//   node bin/install.js --join <enlace> --name "Tu nombre"
//                                          instala, se une al equipo y muestra qué carpetas y repos tener
//   node bin/install.js --login <enlace>   instala y entra con tu usuario (otro PC tuyo)
//   node bin/install.js --hub <dirección> --user <usuario>
//                                          instala y entra con tu usuario y contraseña (se pide oculta)
//   node bin/install.js --no-local-ai      instala con el modelo local (Ollama) apagado,
//                                          para PCs que no pueden correrlo
require('../lib/node-check').requireNode();
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const {
  MCP_NAME, MCP_SERVER, hooksFile, withHooks, withoutHooks, withCursorMcp, withCodexMcp,
  withOpencodePlugin, OPENCODE_PLUGIN_FILE, readText, readJsonFile, parseJsonc, writeFile,
} = require('../lib/install');
const { sync, unsync, libraryDir } = require('../lib/library');

const CLIENTS = ['claude', 'codex', 'cursor', 'opencode'];
const NAMES = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor', opencode: 'OpenCode' };
const DIRS = { claude: '.claude', codex: '.codex', cursor: '.cursor', opencode: path.join('.config', 'opencode') };

function parseArgs(argv) {
  const args = { client: null, dryRun: false, uninstall: false, join: null, name: null, noLocalAi: false, login: null, hub: null, user: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--client') args.client = argv[++i];
    else if (argv[i] === '--dry-run') args.dryRun = true;
    else if (argv[i] === '--uninstall') args.uninstall = true;
    else if (argv[i] === '--join') args.join = argv[++i];
    else if (argv[i] === '--name') args.name = argv[++i];
    else if (argv[i] === '--login') args.login = argv[++i];
    else if (argv[i] === '--hub') args.hub = argv[++i];
    else if (argv[i] === '--user') args.user = argv[++i];
    else if (argv[i] === '--no-local-ai' || argv[i] === '--sin-ollama') args.noLocalAi = true;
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
// OpenCode no tiene hooks de stdin. El plugin observa la sesión y escribe la fila
// del panel (modelo, color y tarea). No registra el MCP: eso sigue en los otros clientes.
function installOpencode({ dryRun, uninstall }) {
  const file = path.join(home, '.config', 'opencode', 'opencode.jsonc');
  let config;
  try { config = parseJsonc(readText(file)); }
  catch (e) { return console.log(`  ! plugin: no pude leer ${short(file)} (${e.message})`); }
  const res = withOpencodePlugin(config, OPENCODE_PLUGIN_FILE, { remove: uninstall });
  if (!res.changed) return console.log(`  - plugin: ${uninstall ? 'no estaba' : 'ya estaba'} (${short(file)})`);
  const schema = res.config.$schema || 'https://opencode.ai/config.json';
  const body = { ...res.config };
  delete body.$schema;
  writeFile(file, `${JSON.stringify({ $schema: schema, ...body }, null, 2)}\n`, { dryRun });
  console.log(`  ✓ plugin del panel Agentes ${uninstall ? 'quitado' : 'registrado'} (${short(file)})`);
}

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
  console.log(`Agents Code · ${args.uninstall ? 'desinstalar' : 'instalar'}${args.dryRun ? ' (simulación, no se escribe nada)' : ''}`);
  for (const client of targets) {
    console.log(`\n${NAMES[client]}`);
    if (client === 'opencode') installOpencode(args);
    else {
      installHooks(client, args);
      ({ claude: installClaudeMcp, codex: installCodexMcp, cursor: installCursorMcp })[client](args);
    }
  }
  installLibrary(args);
  const notes = [];
  if (targets.includes('codex') && !args.uninstall) notes.push('Codex: ejecuta /hooks una vez para aprobar los hooks nuevos.');
  if (targets.includes('opencode') && !args.uninstall) notes.push('OpenCode: reinicia la sesión para que cargue el plugin del panel Agentes.');
  notes.push('Reinicia los clientes para que carguen los cambios. `node bin/doctor.js` revisa que todo quedó bien.');
  console.log(`\n${notes.join('\n')}`);
}

// Modelo local (Ollama): opcional. Se apaga con --no-local-ai; si no, se dice
// qué hay en este PC y cómo apagarlo si no se va a usar.
async function localAi(args) {
  if (args.uninstall) return;
  const ai = require('../lib/local-ai');
  console.log('\nModelo local (Ollama, opcional)');
  if (args.noLocalAi) {
    if (!args.dryRun) ai.save({ enabled: false });
    console.log('  ✓ apagado: búsqueda por palabras, sin hechos destilados ni resúmenes');
    console.log('    Para encenderlo después: node bin/local-ai.js on (o en la vista: ⋯ → Ajustes)');
    return;
  }
  if (!ai.settings().effective.enabled) {
    console.log('  - apagado en este PC (node bin/local-ai.js on para encenderlo)');
    return;
  }
  const d = await ai.detect();
  if (!d.running) {
    console.log(`  - Ollama no está o no responde (${d.url}): todo funciona con búsqueda por palabras`);
    console.log('    Si este PC no lo va a usar: node bin/local-ai.js off (o vuelve a instalar con --no-local-ai)');
    return;
  }
  console.log(`  ✓ Ollama responde · búsqueda semántica: ${d.installed.embeddings ? 'lista' : `falta ollama pull ${d.models.embeddings}`} · hechos: ${d.installed.distill ? 'listos' : `falta ollama pull ${d.models.distill} (~4.7 GB)`}`);
  console.log('    Si el PC va lento con el modelo grande: node bin/local-ai.js off hechos');
}

// Contraseña sin eco en la terminal (nunca como argumento).
function askPassword(question) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) { let d = ''; stdin.setEncoding('utf8'); stdin.on('data', (c) => { d += c; }); stdin.on('end', () => resolve(d.split(/\r?\n/)[0])); return; }
    process.stdout.write(question);
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    let v = '';
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') { stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); process.stdout.write('\n'); resolve(v); return; }
        if (ch === '\u0003') { process.stdout.write('\n'); process.exit(130); }
        if (ch === '\u007f' || ch === '\b') v = v.slice(0, -1); else v += ch;
      }
    };
    stdin.on('data', onData);
  });
}

// Entrar con tu usuario (otro PC tuyo): como unirse, pero sin crear un usuario nuevo.
async function loginTeam(args) {
  if ((!args.login && !(args.hub && args.user)) || args.uninstall || args.dryRun) return;
  const team = require('../lib/team');
  console.log('\nEquipo');
  const r = args.login ? await team.login(args.login) : await team.loginPassword(args.hub, args.user, await askPassword(`  Contraseña de ${args.user}: `));
  console.log(`  ✓ entraste como ${r.name} (${team.ROLE_LABEL[r.role]}) en «${team.status().hubName}»`);
  for (const p of r.guide) {
    console.log(`  📁 ${p.name} → ${p.folder}`);
    for (const repo of p.repos) console.log(`     ${repo.root ? '✓' : repo.required ? '✗' : '○'} ${repo.path.padEnd(14)} ${repo.root ? `${repo.slug}  (${repo.root})` : `falta: ${repo.clone}`}`);
    if (p.repos.some((x) => !x.root)) console.log(`     ¿Lo tienes en otra carpeta? node bin/team.js locate "${p.name}" <carpeta>`);
  }
}

// Unirse al equipo al final: así lo recibido se reparte con todo ya instalado.
async function joinTeam(args) {
  if (!args.join || args.uninstall || args.dryRun) return;
  const team = require('../lib/team');
  console.log('\nEquipo');
  const r = await team.join(args.join, args.name);
  console.log(`  ✓ te uniste a «${team.status().hubName}» como ${team.ROLE_LABEL[r.role]}`);
  // Antes de clonar: lo que ya estaba en este PC se encontró solo (join busca por el remoto de GitHub).
  for (const p of r.guide) {
    const f = (r.found || []).find((x) => x.id === p.id);
    console.log(`  📁 ${p.name} → ${p.folder}${f && f.foundNow ? '  (ya lo tenías: se usa esta carpeta)' : ''}`);
    for (const repo of p.repos) console.log(`     ${repo.root ? '✓' : repo.required ? '✗' : '○'} ${repo.path.padEnd(14)} ${repo.root ? `${repo.slug}  (${repo.root})` : `falta: ${repo.clone}`}`);
    if (p.repos.some((x) => !x.root)) {
      console.log(`     ¿Lo tienes en otra carpeta? No lo clones de nuevo: node bin/team.js locate "${p.name}" <carpeta>`);
    }
  }
  console.log('  Clona solo lo que falte (dentro de la carpeta del proyecto) y sincroniza: node bin/team.js sync');
}

(async () => {
  try {
    const args = parseArgs(process.argv.slice(2));
    run(args);
    await localAi(args);
    await joinTeam(args);
    await loginTeam(args);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();
