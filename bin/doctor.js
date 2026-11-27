#!/usr/bin/env node
// Revisa que Agents Code esté funcionando de verdad: hooks registrados (Claude
// Code, Codex y Cursor), servidor MCP, Ollama al día, vectores guardados y
// errores recientes. Sale con código 1 si hay algo que corregir. Solo lee,
// salvo con --clear-errors, que únicamente vacía el log de errores.
//   node bin/doctor.js
//   node bin/doctor.js --clear-errors
require('../lib/node-check').requireNode();
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openDb, DB_PATH, overallStats } = require('../lib/db');
const { embed, OLLAMA_BASE, MODEL } = require('../lib/embeddings');
const { ERROR_LOG } = require('../lib/hook-io');

const ROOT = path.join(__dirname, '..');
const EVENTS = { SessionStart: 'session-start.js', UserPromptSubmit: 'user-prompt-submit.js', PostToolUse: 'post-tool-use.js', Stop: 'stop.js' };
const CURSOR_EVENTS = { sessionStart: 'session-start.js', beforeSubmitPrompt: 'user-prompt-submit.js', postToolUse: 'post-tool-use.js', afterAgentResponse: 'stop.js' };
const problems = [];
const ok = (m) => console.log(`  ✓ ${m}`);
const warn = (m) => { problems.push(m); console.log(`  ✗ ${m}`); };
const title = (t) => console.log(`\n${t}`);
// Informativo: no cuenta como problema (p. ej. Ollama, que es opcional).
const info = (m) => console.log(`  · ${m}`);
const ai = require('../lib/local-ai');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf-8'));
}

// Comandos registrados para un evento, en el formato de Claude/Codex
// ({ hooks: [{ command }] } por grupo) o en el de Cursor ({ command } directo).
function commandsFor(hooks, event) {
  return (hooks?.[event] || []).flatMap((g) => (g.hooks ? g.hooks.map((h) => h.command || '') : [g.command || '']));
}

function checkClientHooks({ name, file, events, client, optional }) {
  title(`Hooks de ${name} en ${file.replace(os.homedir(), '~')}`);
  let config;
  try {
    config = readJson(file);
  } catch (e) {
    // Codex y Cursor son opcionales: sin su carpeta, no se usan aquí.
    if (optional && e.code === 'ENOENT') return console.log('  - sin configurar (opcional)');
    return warn(`No se pudo leer ${file} (${e.message})`);
  }
  for (const [event, hookFile] of Object.entries(events)) {
    const target = path.join(ROOT, 'hooks', hookFile);
    const cmds = commandsFor(config.hooks, event).filter((c) => c.includes(target));
    const flag = client ? `--client ${client}` : null;
    if (cmds.length === 0) warn(`${event} no apunta a ${target}`);
    else if (flag && !cmds.some((c) => c.includes(flag))) warn(`${event} apunta a ${hookFile} pero sin \`${flag}\``);
    else ok(`${event} → ${hookFile}`);
  }
}

function checkHooks() {
  checkClientHooks({ name: 'Claude Code', file: path.join(os.homedir(), '.claude', 'settings.json'), events: EVENTS });
  const optionalClients = [
    { name: 'Codex', dir: '.codex', file: 'hooks.json', client: 'codex', events: EVENTS },
    { name: 'Cursor', dir: '.cursor', file: 'hooks.json', client: 'cursor', events: CURSOR_EVENTS },
  ];
  for (const c of optionalClients) {
    const dir = path.join(os.homedir(), c.dir);
    if (fs.existsSync(dir)) checkClientHooks({ ...c, file: path.join(dir, c.file), optional: true });
  }
}

// El servidor MCP es lo que deja a cada cliente buscar y guardar a mano.
function checkMcp() {
  title('Servidor MCP (bin/mcp.js)');
  const server = path.join(ROOT, 'bin', 'mcp.js');
  const home = os.homedir();
  const configs = [
    { name: 'Claude Code', file: path.join(home, '.claude.json'), dir: '.claude' },
    { name: 'Codex', file: path.join(home, '.codex', 'config.toml'), dir: '.codex' },
    { name: 'Cursor', file: path.join(home, '.cursor', 'mcp.json'), dir: '.cursor' },
  ];
  for (const c of configs) {
    if (!fs.existsSync(path.join(home, c.dir))) continue;
    let text = '';
    try { text = fs.readFileSync(c.file, 'utf-8'); } catch { /* sin archivo = sin registrar */ }
    text.includes(server)
      ? ok(`${c.name} lo tiene registrado`)
      : console.log(`  - ${c.name}: no registrado (opcional; ver README)`);
  }
}

// Skills y agentes globales: lo pendiente se arregla con `node bin/library.js sync`.
function checkLibrary() {
  const lib = require('../lib/library');
  title(`Biblioteca de skills y agentes (${lib.libraryDir().replace(os.homedir(), '~')})`);
  const all = lib.listLibrary();
  if (!all.skills.length && !all.agents.length) return console.log('  - vacía (opcional; se edita en el visor, pestaña Biblioteca)');
  all.skills.concat(all.agents).filter((i) => i.error).forEach((i) => warn(`${i.name}: ${i.error}`));
  const report = lib.sync({ dryRun: true });
  const pending = report.filter((r) => r.status === 'create' || r.status === 'update' || r.status === 'remove');
  report.filter((r) => r.status === 'conflict').forEach((r) => warn(`${r.name}: ${r.detail} (${r.path.replace(os.homedir(), '~')})`));
  if (pending.length) warn(`${pending.length} cambio(s) sin repartir: node bin/library.js sync`);
  else ok(`${all.skills.length} skill(s) y ${all.agents.length} agente(s) repartidos`);
}

// Equipo (bin/team.js): opcional.
function checkTeam() {
  const t = require('../lib/team').status();
  if (!t.connected) return;
  title(`Equipo «${t.hubName}» (${t.name}, ${t.roleLabel})`);
  if (t.lastError) warn(`Último error con el hub: ${t.lastError}`);
  else ok(`Última sincronización: ${t.lastSync || 'nunca'}`);
  if (t.pending.length) console.log(`  - ${t.pending.length} cambio(s) de biblioteca sin subir: node bin/team.js sync`);
  if (t.conflicts.length) warn(`Conflictos sin resolver: ${t.conflicts.join(', ')}`);
}

// App de escritorio (bin/desktop.js): opcional, solo Linux.
function checkDesktop() {
  const unit = path.join(os.homedir(), '.config', 'systemd', 'user', 'agents-ram-viewer.service');
  if (process.platform !== 'linux' || !fs.existsSync(unit)) return;
  title('App de escritorio');
  const { spawnSync } = require('child_process');
  const sc = (...a) => spawnSync('systemctl', ['--user', ...a], { encoding: 'utf-8' }).stdout.trim();
  sc('is-active', 'agents-ram-viewer.service') === 'active'
    ? ok('La vista corre como servicio')
    : warn('El servicio de la vista no está activo: systemctl --user start agents-ram-viewer');
  if (sc('is-enabled', 'agents-ram-viewer.service') !== 'enabled') console.log('  - no arranca con la sesión (se activa desde el icono de la barra)');
  spawnSync('busctl', ['--user', 'status', 'io.github.agentsram.Tray']).status === 0
    ? ok('Icono en la barra superior')
    : console.log('  - el icono de la barra no está corriendo (se abre con "Agents Code" en el menú de aplicaciones)');
}

function checkDb() {
  title('Base de datos');
  if (!fs.existsSync(DB_PATH)) return warn(`No existe ${DB_PATH}`);
  const db = openDb();
  const stats = overallStats(db);
  ok(`${stats.total} observaciones, ${(stats.diskBytes / 1048576).toFixed(1)} MB en disco`);
  if (stats.diskBytes > 200 * 1048576) warn('La base supera 200 MB: considera `node bin/prune.js`');

  const recent = db.prepare(`
    SELECT kind, COUNT(*) AS n FROM observations
    WHERE created_at >= datetime('now', '-7 days') GROUP BY kind
  `).all();
  const n = Object.fromEntries(recent.map((r) => [r.kind, r.n]));
  console.log(`    últimos 7 días: ${recent.map((r) => `${r.kind}=${r.n}`).join(', ') || 'sin actividad'}`);
  const bySource = db.prepare(`
    SELECT source, COUNT(*) AS n FROM observations
    WHERE created_at >= datetime('now', '-7 days') GROUP BY source ORDER BY n DESC
  `).all();
  if (bySource.length) console.log(`    por cliente: ${bySource.map((r) => `${r.source}=${r.n}`).join(', ')}`);

  // Cada mensaje del usuario debería guardarse junto a respuestas. Si hay muchas
  // respuestas y casi ningún mensaje, UserPromptSubmit está fallando.
  if ((n.session_summary || 0) >= 10 && (n.user_prompt || 0) < (n.session_summary || 0) * 0.3) {
    warn(`Hay ${n.session_summary} respuestas pero solo ${n.user_prompt || 0} mensajes guardados: UserPromptSubmit no está guardando`);
  } else ok('Mensajes y respuestas guardándose en proporción');

  if (!db.vecEnabled) return warn('sqlite-vec no se pudo cargar: solo hay búsqueda por palabras');
  if (!ai.allowed('embeddings')) return info('Búsqueda semántica apagada: no se revisan vectores');
  const cov = db.prepare(`
    SELECT COUNT(*) AS total, SUM(v.rowid IS NOT NULL) AS con
    FROM observations o LEFT JOIN observations_vec v ON v.rowid = o.id
    WHERE o.created_at >= datetime('now', '-7 days')
      AND o.kind != 'tool_use'
  `).get();
  const pct = cov.total ? Math.round((100 * (cov.con || 0)) / cov.total) : 100;
  pct >= 80
    ? ok(`Vectores al día: ${pct}% de lo que debería tenerlos (últimos 7 días)`)
    : warn(`Solo ${pct}% con vector (últimos 7 días). Ejecuta \`node bin/backfill-embeddings.js\``);
}

async function checkDistill() {
  title('Destilación de hechos');
  const { DISTILL_MODEL, ensureSchema } = require('../lib/distill');
  if (!ai.allowed('distill')) return info('Apagada en este PC (node bin/local-ai.js on hechos para encenderla)');
  if (!(await require('../lib/distill').modelAvailable())) {
    return info(`Opcional: sin el modelo ${DISTILL_MODEL} no se generan hechos. Instálalo (ollama pull ${DISTILL_MODEL}, ~4.7 GB) o apágalo: node bin/local-ai.js off hechos`);
  }
  const db = openDb();
  ensureSchema(db);
  const facts = db.prepare("SELECT COUNT(*) AS n FROM observations WHERE kind = 'fact'").get().n;
  const done = db.prepare('SELECT COUNT(*) AS n FROM distilled_sessions').get().n;
  ok(`${DISTILL_MODEL} disponible · ${facts} hechos de ${done} sesiones destiladas`);
}

// graphify y codebase-memory-mcp en los repos del equipo (opcionales: se informa).
function checkCodeTools() {
  const team = require('../lib/team');
  if (!team.readConfig()) return;
  title('Herramientas de código · graphify y codebase-memory-mcp');
  const ct = require('../lib/code-tools');
  if (!ct.enabled(team.readConfig())) return info('Apagadas en este PC (node bin/team.js code-tools on)');
  for (const m of ct.missing()) info(`Falta ${m.name}. Para instalarlo: ${m.install.filter((l) => !l.startsWith('#')).map((l) => l.split('#')[0].trim()).join(' && ')}`);
  const st = ct.readStatus();
  if (!st) return info('Todavía no se prepararon los repos: se hace al sincronizar (o node bin/team.js code-tools)');
  const repos = Object.values(st.repos);
  const ok_ = (k) => repos.filter((r) => r[k]).length;
  if (st.tools['codebase-memory-mcp']) ok(`Repos indexados: ${ok_('indexed')}/${repos.length}`);
  if (st.tools.graphify) ok(`Repos con grafo: ${ok_('graph')}/${repos.length} · con hook de git: ${ok_('hook')}/${repos.length}`);
  for (const r of repos) for (const e of r.errors) info(`${r.project}: ${e}`);
}

// Ollama es opcional: que no esté no es un problema, solo se informa cómo
// tenerlo o cómo apagarlo para que ni se intente.
async function checkOllama() {
  title('Modelo local · Ollama (opcional)');
  if (!ai.settings().effective.enabled) return info('Apagado en este PC: búsqueda por palabras, sin hechos destilados (node bin/local-ai.js on para encenderlo)');
  if (!ai.allowed('embeddings')) return info('Búsqueda semántica apagada (node bin/local-ai.js on busqueda)');
  try {
    const res = await fetch(`${OLLAMA_BASE}/api/tags`, { signal: AbortSignal.timeout(2000) });
    const tags = await res.json();
    if (!tags.models?.some((m) => m.name.startsWith(MODEL))) return info(`Ollama está, pero falta ${MODEL} (~275 MB): ollama pull ${MODEL}. O apaga la búsqueda semántica: node bin/local-ai.js off busqueda`);
    ok(`Ollama responde y tiene ${MODEL}`);
  } catch {
    return info(`Ollama no responde en ${OLLAMA_BASE}: la búsqueda es por palabras. Si este PC no lo va a usar: node bin/local-ai.js off`);
  }
  const t0 = Date.now();
  const v = await embed('prueba de latencia', { timeoutMs: 20000 });
  const ms = Date.now() - t0;
  if (!v) return warn('Ollama respondió pero no devolvió un embedding');
  ms < 800
    ? ok(`Embedding en ${ms} ms (modelo caliente)`)
    : warn(`Embedding en ${ms} ms: el modelo estaba frío. Ya queda cargado; los hooks usan timeouts de 0,6 a 1,5 s`);
}

// Solo cuentan como problema los errores recientes: uno viejo ya corregido no
// debería dejar el diagnóstico en rojo para siempre.
const ERROR_WINDOW_DAYS = 7;

function checkErrors() {
  title('Errores recientes de los hooks');
  let lines;
  try {
    lines = fs.readFileSync(ERROR_LOG, 'utf-8').trim().split('\n').filter(Boolean);
  } catch {
    return ok('Sin errores registrados');
  }
  const since = Date.now() - ERROR_WINDOW_DAYS * 86400000;
  const recent = lines.filter((l) => Date.parse(l.split(' ')[0]) >= since);
  const old = lines.length - recent.length;
  if (recent.length) {
    warn(`${recent.length} errores en los últimos ${ERROR_WINDOW_DAYS} días. Últimos:`);
    recent.slice(-5).forEach((l) => console.log(`      ${l}`));
  } else {
    ok(`Sin errores en los últimos ${ERROR_WINDOW_DAYS} días`);
  }
  if (old) console.log(`    ${old} más antiguos en el log; \`node bin/doctor.js --clear-errors\` lo vacía`);
}

function clearErrors() {
  try {
    fs.truncateSync(ERROR_LOG, 0);
    console.log(`Log de errores vaciado (${ERROR_LOG}).`);
  } catch {
    console.log('No hay log de errores que vaciar.');
  }
}

(async () => {
  if (process.argv.includes('--clear-errors')) return clearErrors();
  console.log('Agents Code · diagnóstico');
  checkHooks();
  checkMcp();
  checkLibrary();
  checkTeam();
  checkDesktop();
  checkDb();
  await checkOllama();
  await checkDistill();
  checkCodeTools();
  checkErrors();
  console.log(problems.length ? `\n${problems.length} problema(s) por revisar.` : '\nTodo en orden.');
  process.exit(problems.length ? 1 : 0);
})();
