// Puente entre agentes de distintos clientes: Claude Code (Opus, el líder, o Sonnet),
// Cursor (Grok u otro modelo de Cursor) y Codex (GPT) se piden trabajo entre sí por su CLI en
// modo no interactivo. Cada intercambio queda en la memoria compartida del proyecto,
// así el otro lado (y las sesiones futuras) lo ven con memory_recent / memory_search.
//
// - Lectura (por defecto): el delegado no puede editar archivos ni ejecutar comandos
//   que cambien nada. Grok (si `cursor-agent --version` dice grok): --tools de solo
//   lectura con --always-approve y sin herramientas MCP. CLI de Cursor: --mode ask.
//   Claude: sin Edit/Write. Codex: `codex exec --sandbox read-only`.
// - Escritura: el delegado edita archivos en la carpeta del proyecto. Grok:
//   --always-approve. CLI de Cursor: --force. Claude: acceptEdits y solo comandos
//   de prueba/git de lectura. Codex: --sandbox workspace-write.
// - Sin recursión: quien recibe una delegación no puede delegar otra vez
//   (AGENTS_RAM_DELEGATE_DEPTH), para que dos agentes no se llamen en bucle.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const DEPTH_VAR = 'AGENTS_RAM_DELEGATE_DEPTH';
const FLAVOR_VAR = 'AGENTS_RAM_CURSOR_FLAVOR';
const MAX_DEPTH = 1;
const TIMEOUT_VAR = 'AGENTS_RAM_DELEGATE_TIMEOUT_MIN';
const DEFAULT_TIMEOUT_MIN = 60;
const MAX_TIMEOUT_MIN = 24 * 60;

// Minutos que puede durar una delegación antes de cortarla. Orden: el valor pedido
// (--timeout o timeout_min), luego AGENTS_RAM_DELEGATE_TIMEOUT_MIN, luego 60. Un valor
// no numérico o fuera de 1..1440 se ignora y se usa el siguiente.
function timeoutMinutes(requested) {
  for (const v of [requested, process.env[TIMEOUT_VAR]]) {
    if (v === undefined || v === null || v === '') continue;
    const n = Number(v);
    if (Number.isFinite(n) && n >= 1 && n <= MAX_TIMEOUT_MIN) return n;
  }
  return DEFAULT_TIMEOUT_MIN;
}

// Un solo sitio para el modelo por defecto. AGENTS_RAM_CURSOR_MODEL anula el de Grok
// y el de la CLI de Cursor; AGENTS_RAM_CLAUDE_MODEL anula el de Claude. Un modelo
// explícito se reenvía tal cual.
const DEFAULT_MODELS = { grok: 'grok-4.7-high', cursor: 'cursor-grok-4.6-high', claude: 'sonnet' };
const PROBE_TIMEOUT_MS = 5000;
const GROK_READ_TOOLS = ['read_file', 'hashline_read', 'grep', 'hashline_grep', 'list_dir'];
const GROK_READ_DENY = ['search_tool', 'use_tool', 'CallMcpTool', 'GetMcpTools', 'FetchMcpResource', 'ListMcpResources'];
// Herramientas MCP (servidor__herramienta). Un Grok sin interfaz que pide una que necesita
// aprobación cancela TODA la ejecución («permission required … headless run cannot ask for
// approval»); denegada, sigue sin ella. Ojo: un deny gana a cualquier allow.
const MCP_DENY_RULE = '*__*';

const BIN = { cursor: ['cursor-agent', 'agent'], claude: ['claude'], codex: ['codex'] };
const LABEL = { cursor: 'Cursor', claude: 'Claude Code', codex: 'Codex' };
const TARGETS = Object.keys(BIN);
// Codex no dice qué modelo usó: sin uno pedido ni AGENTS_RAM_CODEX_MODEL se deja el de
// su config.toml y en el panel se muestra «codex» (familia GPT).
const CODEX_MODEL_LABEL = 'codex';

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
    'No uses herramientas MCP (memoria, índices de código, etc.): en una delegación no se pueden aprobar. Todo el contexto está en la tarea y en los archivos.',
    'No puedes delegar a otro agente. Responde con un informe breve y verificable: qué hiciste, archivos leídos o cambiados (rutas), comandos ejecutados con su resultado real, y lo que quede pendiente o dudoso.',
  ].join('\n'));
  parts.push(`Tarea:\n${task}`);
  return parts.join('\n\n');
}

function modelFor(to, flavor, model) {
  if (model) return model;
  if (to === 'codex') return process.env.AGENTS_RAM_CODEX_MODEL || CODEX_MODEL_LABEL;
  if (to === 'claude') return process.env.AGENTS_RAM_CLAUDE_MODEL || DEFAULT_MODELS.claude;
  return process.env.AGENTS_RAM_CURSOR_MODEL || DEFAULT_MODELS[flavor === 'grok' ? 'grok' : 'cursor'];
}

// `--version` con plazo propio: al vencer, SIGKILL y null al momento, sin esperar a close.
function probeVersion(bin, timeoutMs = PROBE_TIMEOUT_MS, cwd) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let child;
    try {
      const options = { stdio: ['ignore', 'pipe', 'pipe'] };
      if (cwd) options.cwd = cwd;
      child = spawn(bin, ['--version'], options);
    } catch {
      finish(null);
      return;
    }
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(null);
    }, timeoutMs);
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    child.on('error', () => {
      clearTimeout(timer);
      finish(null);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish({ code, out, err });
    });
  });
}

function flavorFromVersion(probe) {
  if (probe && probe.code === 0 && /grok/i.test(`${probe.out}\n${probe.err}`)) return 'grok';
  return 'cursor';
}

// Protocolo según el binario: Grok si su --version dice grok (cursor-agent ya es Grok
// Build tras `cursor-agent update`), si no la CLI de Cursor. AGENTS_RAM_CURSOR_FLAVOR
// (grok o cursor) lo fuerza sin mirar la versión.
function cursorFlavor(value = process.env[FLAVOR_VAR], probe = null) {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'grok' || v === 'cursor') return v;
  return flavorFromVersion(probe);
}

// unified: el binario es Grok Build (su --version dice grok) aunque se le hable con los
// flags de la CLI de Cursor; solo él entiende --deny.
function argsFor(to, { flavor, model, mode, sessionId, cwd, prompt, unified = false }) {
  if (to === 'codex') {
    // `exec resume` no acepta --sandbox ni -C: el sandbox va por -c y la carpeta es el cwd del proceso.
    const sandbox = mode === 'write' ? 'workspace-write' : 'read-only';
    const a = ['exec'];
    if (sessionId) a.push('resume');
    a.push('--json', '--skip-git-repo-check');
    if (sessionId) a.push('-c', `sandbox_mode="${sandbox}"`);
    else a.push('--sandbox', sandbox, '-C', cwd);
    if (model && model !== CODEX_MODEL_LABEL) a.push('--model', model);
    if (sessionId) a.push(sessionId);
    a.push('--', prompt);
    return a;
  }
  if (to === 'cursor') {
    if (flavor === 'grok') {
      const a = ['-p', '--output-format', 'json', '--cwd', cwd, '--model', model, '--always-approve'];
      if (mode !== 'write') a.push('--tools', GROK_READ_TOOLS.join(','), '--disallowed-tools', GROK_READ_DENY.join(','), '--deny', MCP_DENY_RULE);
      if (sessionId) a.push('--resume', sessionId);
      a.push(prompt);
      return a;
    }
    const a = ['-p', '--output-format', 'json', '--trust', '--workspace', cwd, '--model', model];
    if (mode === 'write') a.push('--force'); else a.push('--mode', 'ask');
    if (unified && mode !== 'write') a.push('--deny', MCP_DENY_RULE);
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

// Objetos JSON de primer nivel. El «{» tiene que abrir la línea; el interior se salta.
function jsonObjects(stdout) {
  const s = String(stdout);
  const re = /^[ \t]*\{/gm;
  const found = [];
  let i = 0;
  let m;
  while ((m = re.exec(s)) !== null) {
    const start = m.index + m[0].length - 1;
    if (start < i) continue;
    const end = closingBrace(s, start);
    if (end >= 0) {
      try {
        const obj = JSON.parse(s.slice(start, end + 1));
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          found.push(obj);
          i = end + 1;
          re.lastIndex = i;
          continue;
        }
      } catch { /* ruido que parece un objeto */ }
    }
    i = start + 1;
    re.lastIndex = i;
  }
  return found;
}

function closingBrace(s, start) {
  let depth = 0;
  let inStr = false;
  for (let j = start; j < s.length; j++) {
    const c = s[j];
    if (inStr) {
      if (c === '\\') { j += 1; continue; }
      if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return j;
    }
  }
  return -1;
}

function isResult(o) {
  return !!o && (o.type === 'result' || 'result' in o);
}

// Último objeto de resultado, en una línea o en varias (no hace falta que una línea sea JSON sola).
function parseResult(stdout) {
  const found = jsonObjects(stdout).filter(isResult);
  return found.length ? found[found.length - 1] : null;
}

// Rechazo del proveedor del modelo por su política de uso (p. ej. xAI ante tareas de
// pentesting): no es un fallo de la herramienta y se dice así en el panel y al líder.
const POLICY_RE = /usage polic|content polic|blocked under the model provider|request blocked|violat\w* (?:our|the) (?:usage|content|acceptable use)/i;
const BLOCKED_PREFIX = 'Bloqueado por política del proveedor';

// Codex (`exec --json`): JSONL con thread.started (thread_id), item.completed
// (agent_message con el texto) y turn.completed, o turn.failed / error al fallar.
function classifyCodex({ code, out, err }) {
  let sessionId = null;
  let text = '';
  let failed = null;
  let warning = null; // «error» suelto: Codex lo emite también al reintentar y luego termina bien
  let completed = false;
  for (const o of jsonObjects(out)) {
    if (o.type === 'thread.started' && o.thread_id) sessionId = o.thread_id;
    else if (o.type === 'item.completed' && o.item && o.item.type === 'agent_message') text = String(o.item.text || '');
    else if (o.type === 'turn.completed') completed = true;
    else if (o.type === 'turn.failed') failed = (o.error && o.error.message) || 'turn.failed';
    else if (o.type === 'error' && o.message) warning = String(o.message);
  }
  if (completed && !failed && code === 0) return { ok: true, text: text.trim(), sessionId };
  const why = failed || warning
    || String(err).trim().split('\n').filter((l) => !/^Reading additional input from stdin/.test(l)).slice(-5).join(' ')
    || `terminó con código ${code}`;
  if (POLICY_RE.test(why)) return { ok: false, blocked: true, why: `${BLOCKED_PREFIX}: ${why}` };
  return { ok: false, why };
}

function classify({ code, out, err }) {
  const objs = jsonObjects(out);
  let res = null;
  let errObj = null;
  for (const o of objs) {
    if (isResult(o)) res = o;
    if (o && o.type === 'error') errObj = o;
  }
  const perm = String(err).split('\n').filter((l) => l.includes('permission required')).map((l) => l.trim());
  if (res && res.type === 'result' && res.is_error === false && !errObj && perm.length === 0) {
    return { ok: true, text: String(res.result || '').trim(), sessionId: res.session_id || null };
  }
  const why = perm.join(' ')
    || (errObj && errObj.message && String(errObj.message))
    || (res && res.is_error === true && res.result && String(res.result))
    || String(err).trim().split('\n').slice(-5).join(' ')
    || `terminó con código ${code}`;
  if (POLICY_RE.test(why)) return { ok: false, blocked: true, why: `${BLOCKED_PREFIX}: ${why}` };
  return { ok: false, why };
}

function run(bin, args, { cwd, timeoutMs, env, onStdout }) {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { child.kill('SIGTERM'); err += `\n(se canceló a los ${Math.round(timeoutMs / 1000)} s)`; }, timeoutMs);
    child.stdout.on('data', (c) => {
      out += c;
      if (onStdout) try { onStdout(out); } catch { /* el aviso nunca corta la tarea */ }
    });
    child.stderr.on('data', (c) => { err += c; });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: `${err}${e.message}` }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

// Modelo real de una sesión de Codex (lo deja en su historial, no en la salida).
function codexModel(threadId) {
  try { return require('./agent-runs').codexModelId(threadId); } catch { return null; }
}

// En cuanto Codex abre su sesión (thread.started), se busca el modelo en su historial y
// se pone en la tarjeta del panel, sin esperar a que termine.
function watchCodexModel(liveKey) {
  let started = false;
  let timer = null;
  const stop = () => { if (timer) clearInterval(timer); timer = null; };
  const onStdout = (out) => {
    if (started || !liveKey) return;
    const m = /"type":"thread\.started","thread_id":"([\w.-]+)"/.exec(out);
    if (!m) return;
    started = true;
    let tries = 0;
    timer = setInterval(() => {
      const model = codexModel(m[1]);
      if (model) live((runs, db) => runs.upsert(db, liveKey, { model }));
      if (model || ++tries >= 30) stop();
    }, 1000);
    timer.unref();
  };
  return { onStdout, stop };
}

// Nunca rompe una delegación: sin panel, se sigue igual.
function live(fn) {
  try { return fn(require('./agent-runs'), require('./db').openDb()); } catch { return null; }
}

function available() {
  return Object.fromEntries(TARGETS.map((t) => [t, !!which(BIN[t])]));
}

// to: 'cursor' | 'claude' | 'codex'. Devuelve { text, sessionId, model, to, mode, durationMs }.
async function delegate({ to, task, mode = 'read', model, role, sessionId, cwd = process.cwd(), leaderCwd, from, fromClient, timeoutMs, timeoutMin, record = true }) {
  if (!TARGETS.includes(to)) throw new Error('«to» debe ser cursor, claude o codex');
  if (!['read', 'write'].includes(mode)) throw new Error('«mode» debe ser read o write');
  if (!task || !String(task).trim()) throw new Error('Falta la tarea');
  if (depth() >= MAX_DEPTH) throw new Error('Esta sesión ya es una delegación: no puede delegar otra vez. Responde tú o devuélvele la pregunta a quien te delegó.');
  const bin = which(BIN[to]);
  if (!bin) {
    throw new Error({
      cursor: 'No está instalado el CLI de Cursor (cursor-agent). Usa el subagente de Claude (Sonnet) o instálalo: curl https://cursor.com/install -fsS | bash',
      claude: 'No está instalado Claude Code (claude) en este PC.',
      codex: 'No está instalado Codex (codex) en este PC. Instálalo con: npm install -g @openai/codex y luego codex login',
    }[to]);
  }
  const dir = path.resolve(cwd);
  if (!fs.existsSync(dir)) throw new Error(`No existe la carpeta ${dir}`);
  const probe = to === 'cursor' ? await probeVersion(bin, PROBE_TIMEOUT_MS, dir) : null;
  const flavor = to === 'cursor' ? cursorFlavor(process.env[FLAVOR_VAR], probe) : null;
  // Forzada la CLI de Cursor sobre el binario de Grok: también entiende --deny.
  const unified = flavor === 'cursor' && flavorFromVersion(probe) === 'grok';
  const m = modelFor(to, flavor, model);
  const prompt = buildPrompt({ task: String(task), role, mode, from, to });
  // Panel «Agentes» del visor: la delegación es un trabajo en curso con su modelo y rol;
  // la sesión hija (AGENTS_RAM_RUN_KEY) cuenta su actividad aquí.
  const liveKey = live((runs, db) => runs.delegationStarted(db, { to, model: m, role, mode, task: String(task), cwd: dir, leaderCwd, from, fromClient }));
  const env = { ...process.env, [DEPTH_VAR]: String(depth() + 1), AGENTS_RAM_DELEGATED_FROM: from || '', ...(liveKey ? { AGENTS_RAM_RUN_KEY: liveKey } : {}) };
  const t0 = Date.now();
  const limitMs = timeoutMs || timeoutMinutes(timeoutMin) * 60 * 1000;
  const watch = to === 'codex' ? watchCodexModel(liveKey) : null;
  const r = await run(bin, argsFor(to, { flavor, model: m, mode, sessionId, cwd: dir, prompt, unified }), { cwd: dir, timeoutMs: limitMs, env, onStdout: watch && watch.onStdout });
  if (watch) watch.stop();
  const durationMs = Date.now() - t0;
  const c = to === 'codex' ? classifyCodex(r) : classify(r);
  const used = (to === 'codex' && c.sessionId && codexModel(c.sessionId)) || m;
  if (used !== m && liveKey) live((runs, db) => runs.upsert(db, liveKey, { model: used }));
  if (!c.ok) {
    if (liveKey) live((runs, db) => runs.delegationEnded(db, liveKey, { ok: false, text: c.why }));
    if (c.blocked) throw new Error(`${LABEL[to]} (${used}) rechazó la tarea por la política de uso de su proveedor; no es un fallo de Agents Code. Reformúlala (por ejemplo, verificar en el código que una corrección está aplicada en vez de pedir explotarla) o encárgasela a un subagente de Claude. Detalle: ${c.why.slice(BLOCKED_PREFIX.length + 2)}`);
    throw new Error(`${LABEL[to]} (${used}) no completó la tarea: ${c.why}`);
  }
  const out = { text: c.text, sessionId: c.sessionId, model: used, to, mode, durationMs };
  if (liveKey) live((runs, db) => runs.delegationEnded(db, liveKey, { ok: true, text: out.text.split('\n').filter(Boolean).slice(-1)[0], full: out.text }));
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
    addObservation(openDb(), { session_id: `delegate-${Date.now()}`, project_path: cwd, kind: 'note', summary, source: to === 'claude' ? 'claude' : to });
  } catch (e) {
    process.stderr.write(`agents-ram delegate: no se pudo guardar en la memoria: ${e.message}\n`);
  }
}

module.exports = {
  timeoutMinutes,
  DEFAULT_TIMEOUT_MIN,
  delegate, available, buildPrompt, argsFor, parseResult, classify, classifyCodex, BLOCKED_PREFIX, TARGETS, LABEL, flavorFromVersion, cursorFlavor, probeVersion,
  modelFor, roleInstructions, DEFAULT_MODELS, PROBE_TIMEOUT_MS, DEPTH_VAR, FLAVOR_VAR, MCP_DENY_RULE, which,
};
