// Cuota usada y restante de cada proveedor instalado en este PC, para el botón «Uso»
// del visor. Todo sale de lo que cada herramienta deja o dice en local; nada se pide a
// un servicio con las credenciales del usuario.
//
// - Claude Code: la barra de estado (~/.claude/statusline.js) recibe rate_limits y los
//   guarda en ~/.cache/agents-ram/claude-rate-limits.json (ventanas de 5 h y 7 días).
// - Codex: cada sesión (~/.codex/sessions/…/rollout-*.jsonl) apunta rate_limits en sus
//   eventos token_count; vale el último de la sesión más reciente.
// - Cursor (grok y cursor-agent son el mismo Grok Build con la cuenta de Cursor): `grok usage --json`.
// - OpenCode: no tiene cuota; `opencode stats` da sesiones, tokens y costo.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const home = () => os.homedir();
const CMD_TIMEOUT_MS = 20000;
const CACHE_MS = 30000;
const MAX_CODEX_DAYS = 14;

function which(name) {
  // El servicio del visor arranca con un PATH mínimo: se añaden ~/.local/bin y la carpeta
  // del Node que lo ejecuta (con nvm, ahí quedan codex y opencode de `npm install -g`).
  const dirs = String(process.env.PATH || '').split(path.delimiter)
    .concat([path.join(home(), '.local', 'bin'), path.dirname(process.execPath)]);
  for (const d of dirs) {
    const f = path.join(d, name);
    try { fs.accessSync(f, fs.constants.X_OK); return f; } catch { /* sigue */ }
  }
  return null;
}

function run(bin, args) {
  return new Promise((resolve) => {
    // Con la carpeta del binario en el PATH: opencode y codex son scripts de Node (#!/usr/bin/env node).
    const PATH = [path.dirname(bin), path.dirname(process.execPath), process.env.PATH || ''].join(path.delimiter);
    execFile(bin, args, { timeout: CMD_TIMEOUT_MS, env: { ...process.env, PATH, NO_COLOR: '1' }, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || (err && err.message) || '') });
    });
  });
}

// Nombre de una ventana a partir de sus minutos: 300 → «5 horas», 10080 → «7 días».
function windowLabel(minutes) {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0) return 'Ventana';
  if (m % 1440 === 0) { const d = m / 1440; return d === 1 ? '1 día' : `${d} días`; }
  if (m % 60 === 0) { const h = m / 60; return h === 1 ? '1 hora' : `${h} horas`; }
  return `${m} min`;
}

// Segundos Unix o texto ISO → ISO.
function iso(t) {
  if (t === null || t === undefined || t === '') return null;
  const n = Number(t);
  const d = Number.isFinite(n) ? new Date(n < 1e12 ? n * 1000 : n) : new Date(t);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const pct = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.min(100, Number(v))) : null);
function win(label, used, resetsAt) {
  const u = pct(used);
  return u === null ? null : { label, used_percent: u, remaining_percent: 100 - u, resets_at: iso(resetsAt) };
}

// --- Claude Code ----------------------------------------------------------------------------
// Dónde la barra de estado deja la cuota (docs/CLAUDE-STATUSLINE.md).
const claudeLimitsFile = () => process.env.AGENTS_RAM_CLAUDE_LIMITS || path.join(home(), '.cache', 'agents-ram', 'claude-rate-limits.json');

// Lo llama la barra de estado con el JSON que le pasa Claude Code: si trae rate_limits,
// los guarda (escritura atómica). Nunca lanza: la barra no se puede romper por esto.
function saveClaudeLimits(data) {
  if (!data || !data.rate_limits || typeof data.rate_limits !== 'object') return false;
  try {
    const file = claudeLimitsFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ at: new Date().toISOString(), model: (data.model && data.model.id) || null, rate_limits: data.rate_limits }));
    fs.renameSync(tmp, file);
    return true;
  } catch { return false; }
}

const CLAUDE_WINDOWS = { five_hour: '5 horas', seven_day: '7 días', seven_day_opus: '7 días · Opus', seven_day_sonnet: '7 días · Sonnet' };

function claudeFromCache(data) {
  const rl = data && data.rate_limits;
  if (!rl || typeof rl !== 'object') return [];
  const out = [];
  for (const [k, v] of Object.entries(rl)) {
    if (!v || typeof v !== 'object') continue;
    const used = v.used_percentage ?? v.used_percent ?? v.utilization;
    const w = win(CLAUDE_WINDOWS[k] || k.replace(/_/g, ' '), used, v.resets_at ?? v.resetsAt);
    if (w) out.push(w);
  }
  return out;
}

function claude() {
  const p = { id: 'claude', name: 'Claude Code', installed: !!which('claude'), windows: [], source: 'barra de estado de Claude Code' };
  if (!p.installed) return p;
  const file = claudeLimitsFile();
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf-8'));
    p.windows = claudeFromCache(data);
    p.updated_at = data.at || null;
    if (!p.windows.length) p.note = 'Claude Code no mandó la cuota: solo la da con un plan de suscripción (Pro o Max).';
  } catch {
    p.note = 'Aún sin datos: la barra de estado de Claude Code tiene que guardarlos (docs/CLAUDE-STATUSLINE.md) y se apuntan al usar Claude Code.';
  }
  return p;
}

// --- Codex ------------------------------------------------------------------------------------
function newestCodexRollouts(root, limit = 8) {
  const desc = (dir) => { try { return fs.readdirSync(dir).sort().reverse(); } catch { return []; } };
  const files = [];
  let days = 0;
  for (const y of desc(root)) {
    for (const m of desc(path.join(root, y))) {
      for (const d of desc(path.join(root, y, m))) {
        const dir = path.join(root, y, m, d);
        for (const f of desc(dir)) if (f.endsWith('.jsonl')) files.push(path.join(dir, f));
        if (++days >= MAX_CODEX_DAYS || files.length >= limit * 4) {
          return files.map((f) => ({ f, t: fs.statSync(f).mtimeMs })).sort((a, b) => b.t - a.t).slice(0, limit).map((x) => x.f);
        }
      }
    }
  }
  return files.map((f) => ({ f, t: fs.statSync(f).mtimeMs })).sort((a, b) => b.t - a.t).slice(0, limit).map((x) => x.f);
}

// Último rate_limits de un historial de Codex (se lee el final del archivo).
function codexLimitsFromRollout(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 2 * 1024 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf-8').split('\n').filter((l) => l.includes('"rate_limits"'));
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        const o = JSON.parse(lines[i]);
        const rl = o && o.payload && o.payload.rate_limits;
        if (rl && (rl.primary || rl.secondary)) return { at: o.timestamp || null, rl };
      } catch { /* línea cortada */ }
    }
    return null;
  } catch { return null; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* nada */ } }
}

function codex() {
  const p = { id: 'codex', name: 'Codex', installed: !!which('codex'), windows: [], source: 'historial de sesiones de Codex' };
  if (!p.installed) return p;
  const root = process.env.AGENTS_RAM_CODEX_SESSIONS || path.join(process.env.CODEX_HOME || path.join(home(), '.codex'), 'sessions');
  for (const f of newestCodexRollouts(root)) {
    const hit = codexLimitsFromRollout(f);
    if (!hit) continue;
    const { rl } = hit;
    p.windows = [rl.primary, rl.secondary].filter(Boolean)
      .map((w) => win(windowLabel(w.window_minutes), w.used_percent, w.resets_at)).filter(Boolean);
    p.updated_at = iso(hit.at);
    if (rl.credits && rl.credits.has_credits) p.extra = rl.credits.unlimited ? 'Créditos: ilimitados' : `Créditos: ${rl.credits.balance}`;
    return p;
  }
  p.note = 'Aún sin datos: Codex los apunta en cuanto responde a algo.';
  return p;
}

// --- Grok / Cursor ---------------------------------------------------------------------------
async function grok() {
  const bin = which('grok');
  // grok y cursor-agent son el mismo Grok Build, con la sesión de la cuenta de Cursor:
  // la cuota que da es la del plan de Cursor.
  const p = { id: 'grok', name: 'Cursor', installed: !!bin, windows: [], source: '`grok usage` (cuenta de Cursor)' };
  p.also = 'Modelos Grok y los demás de Cursor; grok y cursor-agent comparten este plan.';
  if (!bin) return p;
  const r = await run(bin, ['usage', '--json']);
  try {
    const d = JSON.parse(r.out);
    if (d.status && d.status !== 'ok') throw new Error(d.status);
    p.plan = d.plan || null;
    const label = { monthly: 'Mes', weekly: 'Semana', daily: 'Día' }[d.period] || d.period || 'Periodo';
    p.windows = [win(label, d.usedPercent, d.resetsAt)].filter(Boolean);
    if (d.payAsYouGo && d.payAsYouGo.mode) p.extra = d.payAsYouGo.mode === 'disabled' ? 'Pago por uso desactivado: al llegar al 100 % se corta hasta el reinicio.' : `Pago por uso: ${d.payAsYouGo.mode}`;
    p.updated_at = new Date().toISOString();
  } catch (e) {
    p.note = `No se pudo leer la cuota de Grok: ${(r.err || e.message).trim().split('\n').slice(-1)[0] || 'sin respuesta'}. Necesita el servicio de Grok en segundo plano.`;
  }
  return p;
}

// --- OpenCode ---------------------------------------------------------------------------------
function opencodeStats(text) {
  const row = (name) => {
    const m = new RegExp(`│\\s*${name}\\s+([^│]+?)\\s*│`).exec(text);
    return m ? m[1].trim() : null;
  };
  return { sessions: row('Sessions'), cost: row('Total Cost'), input: row('Input'), output: row('Output'), days: row('Days') };
}

async function opencode() {
  const bin = which('opencode');
  const p = { id: 'opencode', name: 'OpenCode', installed: !!bin, windows: [], source: '`opencode stats`' };
  if (!bin) return p;
  const r = await run(bin, ['stats']);
  const s = opencodeStats(r.out);
  p.note = 'Sin cuota de plan: OpenCode usa modelos gratuitos o tus propias claves.';
  p.stats = [
    s.sessions && ['Sesiones', s.sessions], s.days && ['Días', s.days], s.cost && ['Costo total', s.cost],
    s.input && ['Tokens de entrada', s.input], s.output && ['Tokens de salida', s.output],
  ].filter(Boolean);
  p.updated_at = new Date().toISOString();
  return p;
}

let cache = null;
async function collect({ fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cache.t < CACHE_MS) return cache.data;
  const providers = await Promise.all([claude(), codex(), grok(), opencode()]);
  const data = { now: new Date().toISOString(), providers: providers.filter((p) => p.installed) };
  cache = { t: Date.now(), data };
  return data;
}

module.exports = { collect, saveClaudeLimits, claudeLimitsFile, windowLabel, claudeFromCache, codexLimitsFromRollout, opencodeStats, iso };
