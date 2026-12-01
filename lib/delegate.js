// Puente entre agentes de distintos clientes: Claude Code (Opus, el líder, o Sonnet)
// y Cursor (Grok u otro modelo de Cursor) se piden trabajo entre sí por su CLI en
// modo no interactivo. Cada intercambio queda en la memoria compartida del proyecto,
// así el otro lado (y las sesiones futuras) lo ven con memory_recent / memory_search.
//
// - Lectura (por defecto): el delegado no puede editar archivos ni ejecutar comandos
//   que cambien nada. Cursor: --mode ask. Claude: sin Edit/Write.
// - Escritura: el delegado edita archivos en la carpeta del proyecto. Cursor: --force
//   (ejecuta comandos sin preguntar). Claude: acceptEdits y solo comandos de prueba/git de lectura.
// - Sin recursión: quien recibe una delegación no puede delegar otra vez
//   (AGENTS_RAM_DELEGATE_DEPTH), para que dos agentes no se llamen en bucle.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const DEPTH_VAR = 'AGENTS_RAM_DELEGATE_DEPTH';
const MAX_DEPTH = 1;
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;

// Modelos por defecto de cada lado; AGENTS_RAM_CURSOR_MODEL / AGENTS_RAM_CLAUDE_MODEL los cambian.
const DEFAULTS = {
  cursor: () => process.env.AGENTS_RAM_CURSOR_MODEL || 'cursor-grok-4.6-high',
  claude: () => process.env.AGENTS_RAM_CLAUDE_MODEL || 'sonnet',
};

const BIN = { cursor: ['cursor-agent', 'agent'], claude: ['claude'] };
const LABEL = { cursor: 'Cursor', claude: 'Claude Code' };

function which(names) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).concat([path.join(os.homedir(), '.local', 'bin')]);
  for (const n of names) {
    for (const d of dirs) {
      const f = path.join(d, n);
      try { fs.accessSync(f, fs.constants.X_OK); return f; } catch { /* sigue */ }
    }
  }
  return null;
}

function depth() {
  const n = Number(process.env[DEPTH_VAR] || 0);
  return Number.isFinite(n) ? n : 0;
}

// Instrucciones del rol (p. ej. software-developer) tal como las recibe ese cliente,
// sin la cabecera YAML: así el delegado trabaja con el mismo contrato que el subagente.
function roleInstructions(to, role) {
  if (!role) return '';
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(role)) throw new Error(`Rol no válido: ${role}`);
  const dirs = to === 'cursor' ? ['.cursor/agents', '.claude/agents'] : ['.claude/agents', '.cursor/agents'];
  for (const d of dirs) {
    const f = path.join(os.homedir(), d, `${role}.md`);
    if (fs.existsSync(f)) return fs.readFileSync(f, 'utf-8').replace(/^---\n[\s\S]*?\n---\n/, '').trim();
  }
  throw new Error(`No encontré el agente «${role}» en ~/.cursor/agents ni ~/.claude/agents`);
}

function buildPrompt({ task, role, mode, from, to }) {
  const parts = [];
  const rules = roleInstructions(to, role);
  if (rules) parts.push(`Actúa como el subagente «${role}». Sus instrucciones:\n\n${rules}\n\n---`);
  parts.push([
    `Te delega esta tarea ${from || 'otro agente'} (el líder de la sesión) a través de Agents Code.`,
    mode === 'write'
      ? 'Modo ESCRITURA: puedes editar archivos dentro de la carpeta del proyecto, solo en el alcance que se indica. No hagas commit, push ni despliegues, y no toques secretos.'
      : 'Modo LECTURA: no edites, crees ni borres archivos, ni ejecutes comandos que cambien algo. Solo lee y responde.',
    'No puedes delegar a otro agente. Responde con un informe breve y verificable: qué hiciste, archivos leídos o cambiados (rutas), comandos ejecutados con su resultado real, y lo que quede pendiente o dudoso.',
  ].join('\n'));
  parts.push(`Tarea:\n${task}`);
  return parts.join('\n\n');
}

function argsFor(to, { model, mode, sessionId, cwd, prompt }) {
  if (to === 'cursor') {
    const a = ['-p', '--output-format', 'json', '--trust', '--workspace', cwd, '--model', model];
    if (mode === 'write') a.push('--force'); else a.push('--mode', 'ask');
    if (sessionId) a.push('--resume', sessionId);
    a.push(prompt);
    return a;
  }
  const a = ['-p', '--output-format', 'json', '--model', model];
  if (mode === 'write') {
    a.push('--permission-mode', 'acceptEdits', '--allowedTools',
      'Read,Grep,Glob,Edit,Write,Bash(git status:*),Bash(git diff:*),Bash(git log:*),Bash(npm test:*),Bash(npm run test:*),Bash(node --test:*),Bash(npx jest:*),Bash(npx vitest:*),Bash(pytest:*)');
  } else {
    a.push('--disallowedTools', 'Edit,Write,NotebookEdit', '--allowedTools', 'Read,Grep,Glob,Bash(git status:*),Bash(git diff:*),Bash(git log:*),Bash(ls:*)');
  }
  if (sessionId) a.push('--resume', sessionId);
  a.push('--', prompt); // --allowedTools acepta varios valores: el «--» separa la tarea
  return a;
}

// Las dos CLI terminan con una línea JSON { type: 'result', result, session_id, is_error }.
function parseResult(stdout) {
  const lines = String(stdout).trim().split('\n').reverse();
  for (const l of lines) {
    try {
      const j = JSON.parse(l);
      if (j && (j.type === 'result' || 'result' in j)) return j;
    } catch { /* no es JSON */ }
  }
  return null;
}

function run(bin, args, { cwd, timeoutMs, env }) {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { child.kill('SIGTERM'); err += `\n(se canceló a los ${Math.round(timeoutMs / 1000)} s)`; }, timeoutMs);
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: `${err}${e.message}` }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

// Nunca rompe una delegación: sin panel, se sigue igual.
function live(fn) {
  try { return fn(require('./agent-runs'), require('./db').openDb()); } catch { return null; }
}

function available() {
  return { cursor: !!which(BIN.cursor), claude: !!which(BIN.claude) };
}

// to: 'cursor' | 'claude'. Devuelve { text, sessionId, model, to, mode, durationMs }.
async function delegate({ to, task, mode = 'read', model, role, sessionId, cwd = process.cwd(), from, fromClient, timeoutMs = DEFAULT_TIMEOUT_MS, record = true }) {
  if (!['cursor', 'claude'].includes(to)) throw new Error('«to» debe ser cursor o claude');
  if (!['read', 'write'].includes(mode)) throw new Error('«mode» debe ser read o write');
  if (!task || !String(task).trim()) throw new Error('Falta la tarea');
  if (depth() >= MAX_DEPTH) throw new Error('Esta sesión ya es una delegación: no puede delegar otra vez. Responde tú o devuélvele la pregunta a quien te delegó.');
  const bin = which(BIN[to]);
  if (!bin) {
    throw new Error(to === 'cursor'
      ? 'No está instalado el CLI de Cursor (cursor-agent). Usa el subagente de Claude (Sonnet) o instálalo: curl https://cursor.com/install -fsS | bash'
      : 'No está instalado Claude Code (claude) en este PC.');
  }
  const dir = path.resolve(cwd);
  if (!fs.existsSync(dir)) throw new Error(`No existe la carpeta ${dir}`);
  const m = model || DEFAULTS[to]();
  const prompt = buildPrompt({ task: String(task), role, mode, from, to });
  // Panel «Agentes» del visor: la delegación es un trabajo en curso con su modelo y rol;
  // la sesión hija (AGENTS_RAM_RUN_KEY) cuenta su actividad aquí.
  const liveKey = live((runs, db) => runs.delegationStarted(db, { to, model: m, role, mode, task: String(task), cwd: dir, from, fromClient }));
  const env = { ...process.env, [DEPTH_VAR]: String(depth() + 1), AGENTS_RAM_DELEGATED_FROM: from || '', ...(liveKey ? { AGENTS_RAM_RUN_KEY: liveKey } : {}) };
  const t0 = Date.now();
  const r = await run(bin, argsFor(to, { model: m, mode, sessionId, cwd: dir, prompt }), { cwd: dir, timeoutMs, env });
  const res = parseResult(r.out);
  const durationMs = Date.now() - t0;
  if (!res || res.is_error || (r.code !== 0 && !res.result)) {
    const why = (res && res.result) || r.err.trim().split('\n').slice(-5).join(' ') || `terminó con código ${r.code}`;
    if (liveKey) live((runs, db) => runs.delegationEnded(db, liveKey, { ok: false, text: why }));
    throw new Error(`${LABEL[to]} (${m}) no completó la tarea: ${why}`);
  }
  const out = { text: String(res.result || '').trim(), sessionId: res.session_id || null, model: m, to, mode, durationMs };
  if (liveKey) live((runs, db) => runs.delegationEnded(db, liveKey, { ok: true, text: out.text.split('\n').filter(Boolean).slice(-1)[0] }));
  if (record) recordExchange({ ...out, task: String(task), role, from, cwd: dir });
  return out;
}

// Nota en la memoria del proyecto: quién pidió qué a quién y qué respondió.
function recordExchange({ to, model, mode, role, task, text, from, cwd, sessionId }) {
  try {
    const { openDb, addObservation } = require('./db');
    const { truncateMiddle, stripPrivate } = require('./summarize');
    const flat = (s, n) => truncateMiddle(stripPrivate(String(s)).replace(/\s+/g, ' ').trim(), n);
    const summary = `Delegación ${from || 'líder'} → ${LABEL[to]} ${model} (${mode === 'write' ? 'escritura' : 'lectura'}${role ? `, rol ${role}` : ''}${sessionId ? `, sesión ${sessionId}` : ''}). Tarea: ${flat(task, 300)} ⇒ Respuesta: ${flat(text, 600)}`;
    addObservation(openDb(), { session_id: `delegate-${Date.now()}`, project_path: cwd, kind: 'note', summary, source: to === 'cursor' ? 'cursor' : 'claude' });
  } catch (e) {
    process.stderr.write(`agents-ram delegate: no se pudo guardar en la memoria: ${e.message}\n`);
  }
}

module.exports = { delegate, available, buildPrompt, argsFor, parseResult, roleInstructions, DEFAULTS, DEPTH_VAR, which };
