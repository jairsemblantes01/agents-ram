// Agentes trabajando ahora: quién (cliente, modelo, rol), en qué proyecto y qué hace.
// Lo alimentan los hooks (sesión principal = líder, subagentes de Claude Code y de
// Cursor), el plugin de OpenCode y las delegaciones de agent_delegate; el visor lo muestra en vivo.
//
// key: lead:<cliente>:<sesión> · sub:<cliente>:<sesión>:<agente> · del:<id> · pend:<sesión>:<llamada>
// Una sesión que nació de una delegación (AGENTS_RAM_RUN_KEY) se cuenta dentro de
// esa delegación en vez de aparecer como otro líder.
const fs = require('fs');
const os = require('os');
const path = require('path');

const ACTION_MAX = 120;
const LOG_TEXT_MAX = 2000; // detalle de cada paso en el modal del panel
const LOG_KEEP = 80; // pasos que se guardan por agente
const TITLE_MAX = 1500; // la tarjeta la corta a 2 líneas; el modal la muestra entera

function ensure(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_runs (
    id INTEGER PRIMARY KEY,
    key TEXT UNIQUE NOT NULL,
    parent_key TEXT,
    project_path TEXT,
    client TEXT,
    session_id TEXT,
    role TEXT,
    model TEXT,
    mode TEXT,
    title TEXT,
    status TEXT NOT NULL DEFAULT 'running',
    last_action TEXT,
    actions INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    ended_at TEXT
  );
  CREATE INDEX IF NOT EXISTS agent_runs_updated ON agent_runs(updated_at);`);
  // Desde cuándo hace lo que hace ahora (cambia cuando cambia la última acción).
  if (!db.prepare('PRAGMA table_info(agent_runs)').all().some((c) => c.name === 'action_at')) db.exec('ALTER TABLE agent_runs ADD COLUMN action_at TEXT');
  // Historial de pasos de cada agente (el modal del panel). Los subagentes comparten
  // sesión con su líder, así que la memoria no distingue quién hizo qué: esto sí.
  db.exec(`CREATE TABLE IF NOT EXISTS agent_run_log (
    id INTEGER PRIMARY KEY,
    key TEXT NOT NULL,
    action TEXT NOT NULL,
    at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS agent_run_log_key ON agent_run_log(key, id);`);
  return db;
}

const clip = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

function get(db, key) {
  return ensure(db).prepare('SELECT * FROM agent_runs WHERE key = ?').get(key);
}

// Crea o actualiza; los campos vacíos no borran lo que ya había.
function logStep(db, key, text) {
  const t = String(text || '').trim();
  if (!t) return;
  db.prepare('INSERT INTO agent_run_log (key, action) VALUES (?, ?)').run(key, t.length > LOG_TEXT_MAX ? `${t.slice(0, LOG_TEXT_MAX - 1)}…` : t);
  db.prepare('DELETE FROM agent_run_log WHERE key = ? AND id <= (SELECT id FROM agent_run_log WHERE key = ? ORDER BY id DESC LIMIT 1 OFFSET ?)').run(key, key, LOG_KEEP);
}

function upsert(db, key, fields = {}) {
  ensure(db);
  const cur = get(db, key);
  const f = { ...fields };
  // Cada acción nueva (o repetida con bump) queda en el historial, con su texto entero.
  const step = f.log || f.last_action;
  if (step && (f.bump || f.log || !cur || f.last_action !== cur.last_action)) {
    try { logStep(db, key, step); } catch { /* el historial nunca corta el panel */ }
  }
  if (f.title !== undefined) f.title = clip(f.title, TITLE_MAX);
  if (f.last_action !== undefined) f.last_action = clip(f.last_action, ACTION_MAX);
  const cols = ['parent_key', 'project_path', 'client', 'session_id', 'role', 'model', 'mode', 'title', 'status', 'last_action'];
  if (!cur) {
    const vals = cols.map((c) => (f[c] === undefined || f[c] === '' ? null : f[c]));
    const nowSql = new Date().toISOString().replace('T', ' ').slice(0, 19);
    db.prepare(`INSERT INTO agent_runs (key, ${cols.join(', ')}, actions, ended_at, action_at) VALUES (?, ${cols.map(() => '?').join(', ')}, ?, ?, ?)`)
      .run(key, ...vals.map((v, i) => (cols[i] === 'status' && !v ? 'running' : v)), f.bump ? 1 : 0, f.ended ? nowSql : null, nowSql);
    return get(db, key);
  }
  const sets = [];
  const args = [];
  for (const c of cols) {
    if (f[c] === undefined || f[c] === null || f[c] === '') continue;
    sets.push(`${c} = ?`);
    args.push(f[c]);
  }
  if (f.last_action && f.last_action !== cur.last_action) sets.push("action_at = datetime('now')");
  if (f.bump) sets.push('actions = actions + 1');
  if (f.ended) sets.push("ended_at = datetime('now')");
  else if (f.status === 'running') sets.push('ended_at = NULL');
  sets.push("updated_at = datetime('now')");
  db.prepare(`UPDATE agent_runs SET ${sets.join(', ')} WHERE key = ?`).run(...args, key);
  return get(db, key);
}

// La delegación que lanzó esta sesión (si la hay).
const delegatedRun = () => process.env.AGENTS_RAM_RUN_KEY || null;

// Modelo declarado en el agente instalado (~/.claude/agents, ~/.cursor/agents
// o ~/.config/opencode/agents).
function agentModel(client, role) {
  if (!role || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(role)) return null;
  const dir = client === 'cursor' || client === 'grok' ? path.join('.cursor', 'agents')
    : client === 'opencode' ? path.join('.config', 'opencode', 'agents')
      : path.join('.claude', 'agents');
  try {
    const head = fs.readFileSync(path.join(os.homedir(), dir, `${role}.md`), 'utf-8').slice(0, 1500);
    const m = /^model:\s*(\S+)/m.exec(head);
    return m ? m[1] : null;
  } catch { return null; }
}

// --- Líder: la sesión principal ------------------------------------------------

// Modelo de la sesión leído del final de su historial (Claude Code guarda "model" en
// cada respuesta). Sirve cuando la sesión empezó antes de instalar el hook.
function modelFromTranscript(file) {
  if (!file) return null;
  const RE = /"model":"(claude-[^"]+|[a-z][\w.-]*(?:opus|sonnet|haiku|fable)[\w.-]*)"/g;
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const CHUNK = 512 * 1024;
    // Hacia atrás por bloques (con solape): las respuestas quedan entre resultados largos.
    for (let end = size, read = 0; end > 0 && read < 4 * 1024 * 1024; end -= CHUNK, read += CHUNK) {
      const from = Math.max(0, end - CHUNK - 200);
      const buf = Buffer.alloc(end - from);
      fs.readSync(fd, buf, 0, buf.length, from);
      const all = [...buf.toString('utf-8').matchAll(RE)];
      if (all.length) return all[all.length - 1][1];
    }
    return null;
  } catch { return null; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* nada */ } }
}

function leadKey(client, session) { return `lead:${client}:${session || 'sin-sesion'}`; }

// Grok no manda el modelo en el hook. Lo deja en el uso de la sesión del agent host.
function grokModelId(sessionId) {
  if (!sessionId || !/^[\w.-]+$/.test(sessionId)) return null;
  const root = process.env.AGENTS_RAM_GROK_SESSIONS || path.join(os.homedir(), '.grok', 'agent-host', 'sessions');
  try {
    const data = JSON.parse(fs.readFileSync(path.join(root, sessionId, 'usage.json'), 'utf-8'));
    const id = data && data.session && data.session.primaryModelId;
    return typeof id === 'string' && id ? id : null;
  } catch { return null; }
}

// Una sesión de Grok que entró por el hook de Claude quedó como lead:claude:<id>.
// Se pasa a lead:grok:<id> para que el panel no muestre dos líderes.
function reclaimGrokLeader(db, sessionId) {
  const wrong = leadKey('claude', sessionId);
  const right = leadKey('grok', sessionId);
  const old = get(db, wrong);
  if (!old) return;
  const cur = get(db, right);
  if (!cur) {
    db.prepare("UPDATE agent_runs SET key = ?, client = 'grok' WHERE key = ?").run(right, wrong);
    return;
  }
  // La fila de Grok se creó vacía mientras la de Claude aún tenía la tarea y la hora de inicio.
  db.prepare('DELETE FROM agent_runs WHERE key = ?').run(wrong);
  if (!cur.title && old.title) db.prepare('UPDATE agent_runs SET title = ? WHERE key = ?').run(old.title, right);
  if (old.started_at && (!cur.started_at || old.started_at < cur.started_at)) {
    db.prepare('UPDATE agent_runs SET started_at = ? WHERE key = ?').run(old.started_at, right);
  }
}

// Codex no dice el modelo en su salida de `exec --json` y puede no mandarlo en el hook.
// Lo deja en su historial (~/.codex/sessions/AAAA/MM/DD/rollout-…-<sesión>.jsonl):
// cada turno empieza con un turn_context que trae el modelo. Se toma el último.
function codexSessionsRoot() {
  return process.env.AGENTS_RAM_CODEX_SESSIONS
    || path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions');
}

function codexRollout(sessionId) {
  if (!sessionId || !/^[\w.-]+$/.test(sessionId)) return null;
  const suffix = `-${sessionId}.jsonl`;
  const desc = (dir) => { try { return fs.readdirSync(dir).sort().reverse(); } catch { return []; } };
  const root = codexSessionsRoot();
  // Las sesiones van por fecha: se busca desde la más reciente y en los últimos días.
  let days = 0;
  for (const y of desc(root)) {
    for (const m of desc(path.join(root, y))) {
      for (const d of desc(path.join(root, y, m))) {
        const dir = path.join(root, y, m, d);
        const hit = desc(dir).find((f) => f.endsWith(suffix));
        if (hit) return path.join(dir, hit);
        if (++days >= 14) return null;
      }
    }
  }
  return null;
}

function codexModelFromRollout(file) {
  if (!file) return null;
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const CHUNK = 1024 * 1024;
    // El último turno está al final; si un turno largo lo empujó fuera, vale el primero.
    for (const from of [Math.max(0, size - CHUNK), 0]) {
      const buf = Buffer.alloc(Math.min(CHUNK, size - from));
      fs.readSync(fd, buf, 0, buf.length, from);
      const lines = buf.toString('utf-8').split('\n').filter((l) => l.includes('"turn_context"'));
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        try {
          const o = JSON.parse(lines[i]);
          const model = o && o.type === 'turn_context' && o.payload && o.payload.model;
          if (typeof model === 'string' && model) return model;
        } catch { /* línea cortada por el bloque */ }
      }
      if (from === 0) break;
    }
    return null;
  } catch { return null; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* nada */ } }
}

function codexModelId(sessionId, transcript) {
  const file = transcript && fs.existsSync(transcript) ? transcript : codexRollout(sessionId);
  return codexModelFromRollout(file);
}

function leaderEvent(db, { client, session_id, cwd, model, status, title, action, transcript }) {
  const del = delegatedRun();
  if (del) {
    // Sesión hija de una delegación: su actividad se cuenta en la delegación.
    if (action) return upsert(db, del, { last_action: action, bump: true });
    return null;
  }
  if (client === 'grok') reclaimGrokLeader(db, session_id);
  if (client === 'codex' && !model) model = codexModelId(session_id, transcript) || undefined;
  if (!model && transcript && client !== 'codex') {
    const cur = get(db, leadKey(client, session_id));
    if (!cur || !cur.model) model = modelFromTranscript(transcript) || undefined;
  }
  if (client === 'grok' && !model) model = grokModelId(session_id) || 'grok';
  return upsert(db, leadKey(client, session_id), {
    client, session_id, project_path: cwd, role: 'líder', model, status, title,
    last_action: action, bump: !!action, ended: status === 'idle',
  });
}

// --- Subagentes ------------------------------------------------------------------

// Claude: PreToolUse de Agent/Task trae el modelo pedido y la descripción; SubagentStart
// trae el id. Se guarda lo primero como «pendiente» y se empareja al arrancar.
function claudeSpawnRequested(db, { client = 'claude', session_id, cwd, tool_use_id, tool_input = {} }) {
  return upsert(db, `pend:${session_id}:${tool_use_id || Date.now()}`, {
    client, session_id, project_path: cwd, role: tool_input.subagent_type || 'general-purpose',
    model: tool_input.model, title: tool_input.description || clip(tool_input.prompt, 80), status: 'pending',
  });
}

function parentKey(client, session_id) { return delegatedRun() || leadKey(client, session_id); }

function subagentStarted(db, { client, session_id, cwd, agent_id, role, model, title, parent_key }) {
  ensure(db);
  const key = `sub:${client}:${session_id}:${agent_id}`;
  const existing = get(db, key);
  if (!role && existing) role = existing.role;
  let m = model;
  let t = title;
  if (client === 'claude' || client === 'grok') {
    // Solo un pendiente del MISMO tipo de agente (el más antiguo: Claude los arranca en el
    // orden en que los pidió). Sin él no se toma el de otro tipo: se usa el modelo del agente.
    const pend = db.prepare(`SELECT * FROM agent_runs WHERE status = 'pending' AND session_id = ? AND client = ?
      AND role = ? AND started_at >= datetime('now', '-10 minutes') ORDER BY id ASC LIMIT 1`).get(session_id, client, role || 'general-purpose');
    if (pend) {
      m = m || pend.model;
      t = t || pend.title;
      db.prepare('DELETE FROM agent_runs WHERE id = ?').run(pend.id);
    }
  }
  if (!m || m === 'inherit') m = agentModel(client, role) || undefined;
  if (!m || m === 'inherit') {
    if (existing && existing.model) m = existing.model;
    else if (!parent_key) {
      const lead = get(db, parentKey(client, session_id));
      m = lead && lead.model ? lead.model : 'heredado';
    } else m = undefined;
  }
  return upsert(db, key, {
    parent_key: parent_key || parentKey(client, session_id), client, session_id, project_path: cwd, role: role || 'subagente',
    model: m, title: t, status: 'running',
  });
}

function subagentAction(db, { client, session_id, agent_id, action }) {
  const key = `sub:${client}:${session_id}:${agent_id}`;
  if (!get(db, key)) return null;
  return upsert(db, key, { last_action: action, bump: true });
}

function subagentStopped(db, { client, session_id, agent_id, status = 'done', last }) {
  const key = `sub:${client}:${session_id}:${agent_id}`;
  if (!get(db, key)) return null;
  return upsert(db, key, { status, ended: true, last_action: last ? `Entregó: ${last}` : undefined });
}

// --- Delegaciones (agent_delegate) -------------------------------------------------

// ¿Qué líder es del mismo proyecto que una carpeta? El de la misma carpeta; si no,
// el de la carpeta más cercana que la contiene (el líder en el proyecto y la
// delegación en un repo de él); si no, el de la carpeta de dentro más cercana.
// Entre iguales, el que trabaja ahora y luego el más reciente. Una carpeta tan
// amplia como el inicio ($HOME) o la raíz solo cuenta si coincide exacta.
// La usan el servidor MCP (requestingLeader) y el visor (delegaciones sin padre).
function normPath(p) {
  const x = path.resolve(String(p));
  return process.platform === 'win32' ? x.toLowerCase() : x;
}
function proximity(dir, leaderPath) {
  const d = normPath(dir);
  const l = normPath(leaderPath);
  if (d === l) return [0, 0];
  const broad = (x) => x === normPath(os.homedir()) || x === path.parse(x).root;
  if (broad(d) || broad(l)) return null;
  const under = (a, b) => a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);
  const depth = (x) => x.split(path.sep).filter(Boolean).length;
  if (under(d, l)) return [1, depth(d) - depth(l)];
  if (under(l, d)) return [2, depth(l) - depth(d)];
  return null;
}
function pickLeader(leaders, cwd) {
  if (!cwd) return null;
  const ranked = leaders.filter((l) => l.project_path).map((l) => ({ l, p: proximity(cwd, l.project_path) })).filter((x) => x.p);
  ranked.sort((a, b) => a.p[0] - b.p[0] || a.p[1] - b.p[1]
    || (b.l.status === 'running') - (a.l.status === 'running') || String(b.l.updated_at).localeCompare(String(a.l.updated_at)));
  return ranked.length ? ranked[0].l : null;
}

// Quién pidió la delegación: agent_delegate corre en el servidor MCP, que no conoce la
// sesión. Se toma el líder de ese cliente activo hace poco del mismo proyecto (pickLeader).
function requestingLeader(db, { client, cwd }) {
  if (!client || !cwd) return null;
  const leads = ensure(db).prepare(`SELECT key, project_path, status, updated_at FROM agent_runs WHERE role = 'líder' AND client = ?
    AND updated_at >= datetime('now', '-30 minutes')`).all(client);
  const hit = pickLeader(leads, cwd);
  return hit ? hit.key : null;
}

// leaderCwd: la carpeta donde corre el servidor MCP, que es la de la sesión que pidió.
// Sirve cuando la delegación trabaja en una carpeta que no es de ningún líder (p. ej. el
// scratchpad en /tmp): sin ella, la tarjeta quedaba suelta en un «proyecto» propio.
function delegationStarted(db, { to, model, role, mode, task, cwd, leaderCwd, from, fromClient }) {
  const key = `del:${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 7)}`;
  const parent = delegatedRun() || requestingLeader(db, { client: fromClient, cwd })
    || (leaderCwd && leaderCwd !== cwd ? requestingLeader(db, { client: fromClient, cwd: leaderCwd }) : null);
  upsert(db, key, {
    parent_key: parent, client: to, project_path: cwd, role: role || (mode === 'write' ? 'delegado (escritura)' : 'delegado (lectura)'),
    model, mode, title: task, status: 'running', last_action: `Pedido por ${from || 'el líder'}`,
  });
  return key;
}

function delegationEnded(db, key, { ok, text, full }) {
  const said = full || text;
  return upsert(db, key, {
    status: ok ? 'done' : 'error', ended: true, last_action: text ? `${ok ? 'Entregó' : 'Falló'}: ${text}` : undefined,
    log: said ? `${ok ? 'Entregó' : 'Falló'}: ${said}` : undefined,
  });
}

// --- Lectura para el visor ---------------------------------------------------------

// Lo vivo y lo reciente: líderes activos en los últimos 30 min, subagentes y
// delegaciones en curso, y lo terminado en los últimos 20 min. Lo que lleva más de
// 20 min sin señal y no terminó se marca «sin señal».
function live(db, { minutes = 30 } = {}) {
  ensure(db);
  db.prepare("DELETE FROM agent_runs WHERE updated_at < datetime('now', '-7 days')").run();
  db.prepare("DELETE FROM agent_run_log WHERE at < datetime('now', '-7 days')").run();
  db.prepare("DELETE FROM agent_runs WHERE status = 'pending' AND started_at < datetime('now', '-15 minutes')").run();
  const rows = db.prepare(`SELECT *, (strftime('%s','now') - strftime('%s', started_at)) AS age_s,
      (strftime('%s','now') - strftime('%s', updated_at)) AS idle_s
    FROM agent_runs WHERE status != 'pending' AND (
      (status = 'running' AND updated_at >= datetime('now', '-6 hours'))
      OR updated_at >= datetime('now', ?)
    ) ORDER BY started_at`).all(`-${Number(minutes) || 30} minutes`);
  return rows.map((r) => ({
    ...r,
    status: r.status === 'running' && r.idle_s > 20 * 60 ? 'stale' : r.status,
  })).filter((r) => !(r.role === 'líder' && r.status !== 'running' && r.idle_s > Number(minutes) * 60));
}

// Todo lo de un agente para el modal del panel: su fila, sus pasos (del más reciente
// al más antiguo), quién lo lanzó y a quién lanzó él.
function detail(db, key) {
  ensure(db);
  const run = db.prepare(`SELECT *, (strftime('%s','now') - strftime('%s', started_at)) AS age_s,
    (strftime('%s','now') - strftime('%s', updated_at)) AS idle_s FROM agent_runs WHERE key = ?`).get(key);
  if (!run) return null;
  if (run.status === 'running' && run.idle_s > 20 * 60) run.status = 'stale'; // igual que live()
  const pick = 'key, role, model, client, status, title, started_at, ended_at';
  return {
    run,
    log: db.prepare('SELECT action, at FROM agent_run_log WHERE key = ? ORDER BY id DESC LIMIT ?').all(key, LOG_KEEP),
    parent: run.parent_key ? db.prepare(`SELECT ${pick} FROM agent_runs WHERE key = ?`).get(run.parent_key) || null : null,
    kids: db.prepare(`SELECT ${pick} FROM agent_runs WHERE parent_key = ? AND status != 'pending' ORDER BY started_at`).all(key),
  };
}

module.exports = {
  detail,
  ensure, upsert, get, live, leaderEvent, leadKey, claudeSpawnRequested, subagentStarted, subagentAction, subagentStopped,
  delegationStarted, delegationEnded, requestingLeader, pickLeader, proximity, agentModel, delegatedRun, modelFromTranscript, codexModelId,
};
