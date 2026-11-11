// Destilación: convierte una sesión terminada (prompts + respuestas + archivos
// tocados) en unos pocos hechos duraderos, con un modelo local de Ollama.
// Los hechos se guardan como kind = 'fact' y pesan más que el rastro crudo
// al buscar e inyectar memoria. Sin modelo disponible no se hace nada: la
// memoria sigue funcionando como antes.
const { stripPrivate, truncateMiddle, significantTerms } = require('./summarize');
const { OLLAMA_BASE } = require('./embeddings');
const { env } = require('./paths');

const DISTILL_MODEL = env('DISTILL_MODEL') || 'qwen2.5:7b';
// Una sesión se destila cuando lleva este tiempo sin actividad.
const IDLE_MINUTES = 20;
const MAX_FACTS = 5;
const FACT_MIN_CHARS = 25;
const FACT_MAX_CHARS = 300;
// Lo que cabe en el prompt del modelo pequeño sin perder calidad.
const TRANSCRIPT_MAX_CHARS = 7000;
// Un hecho nuevo con esta similitud (Jaccard) a uno viejo del mismo proyecto
// lo reemplaza: así "X está roto" no convive con "X ya está arreglado".
const REPLACE_SIMILARITY = 0.5;

function ensureSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS distilled_sessions (
      session_id TEXT PRIMARY KEY,
      last_obs_id INTEGER NOT NULL,   -- última observación ya destilada
      facts INTEGER NOT NULL DEFAULT 0,
      distilled_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

// Sesiones con al menos una respuesta, inactivas hace IDLE_MINUTES y con
// observaciones nuevas desde la última destilación. Las más recientes primero.
function pendingSessions(db, { idleMinutes = IDLE_MINUTES, sinceDays = 30, limit = 5, sessionId = null } = {}) {
  ensureSchema(db);
  const params = [`-${Number(sinceDays)} days`, `-${Number(idleMinutes)} minutes`];
  let extra = '';
  if (sessionId) { extra = 'AND o.session_id = ?'; params.push(sessionId); }
  params.push(limit);
  return db.prepare(`
    SELECT o.session_id, MAX(o.id) AS max_id, MAX(o.created_at) AS last_at,
           IFNULL(d.last_obs_id, 0) AS done_id
    FROM observations o
    LEFT JOIN distilled_sessions d ON d.session_id = o.session_id
    WHERE o.kind IN ('user_prompt', 'session_summary')
      AND o.session_id NOT LIKE 'mcp-%' AND o.session_id != 'unknown'
    GROUP BY o.session_id
    HAVING last_at > datetime('now', ?)
       AND last_at < datetime('now', ?)
       AND max_id > done_id
       AND SUM(o.kind = 'session_summary' AND o.id > done_id) > 0
       ${extra}
    ORDER BY last_at DESC
    LIMIT ?
  `).all(...params);
}

// Texto de la sesión para el modelo: lo que se pidió, lo que se respondió y
// qué archivos se tocaron. Si no cabe, se queda con lo último (la conclusión).
function buildTranscript(rows) {
  const edited = new Set();
  const lines = [];
  for (const r of rows) {
    if (r.kind === 'user_prompt') lines.push(`USUARIO: ${r.summary.replace(/^User asked:\s*/, '')}`);
    else if (r.kind === 'session_summary') lines.push(`AGENTE: ${r.summary.replace(/^Respuesta de \w+:\s*/, '')}`);
    else if (r.kind === 'tool_use' && /^(Edited|Wrote) /.test(r.summary)) edited.add(r.summary.replace(/^(Edited|Wrote) /, ''));
  }
  let text = lines.join('\n');
  if (text.length > TRANSCRIPT_MAX_CHARS) text = '…' + text.slice(text.length - TRANSCRIPT_MAX_CHARS);
  if (edited.size) text += `\n(Contexto: archivos tocados en la sesión: ${[...edited].slice(0, 15).join(', ')})`;
  return text;
}

function buildPrompt(transcript) {
  return [
    'Eres el archivista de un equipo de software. Lee esta sesión entre un desarrollador y un agente de código',
    `y extrae de 0 a ${MAX_FACTS} HECHOS que alguien necesitaría saber dentro de un mes:`,
    'cómo funciona algo del sistema, decisiones tomadas y su motivo, reglas de negocio,',
    'y, solo si el usuario o el agente lo dejaron explícitamente para después, tareas pendientes (empiézalas con "Pendiente:").',
    '',
    'Reglas:',
    '- Describe el ESTADO FINAL de la sesión. Si algo estaba mal y se arregló, el hecho es cómo quedó, no el problema.',
    '- Cada hecho es una sola oración autocontenida en español, con nombres concretos (servicios, módulos, variables).',
    '- NUNCA escribas hechos del tipo "se modificó/revisó/leyó el archivo X": eso no sirve a nadie.',
    '- Nada de saludos, pasos intermedios, comandos sueltos, contraseñas, claves ni tokens.',
    '- Mejor pocos hechos buenos que muchos flojos. Si la sesión no dejó nada duradero, devuelve una lista vacía.',
    '',
    '- Usa SOLO información que aparezca en la sesión de abajo. No inventes ni repitas los ejemplos.',
    '- Una tarea que se completó dentro de la sesión NO es pendiente.',

    '',
    'Responde SOLO con JSON: {"facts": ["...", "..."]}',
    '',
    '--- SESIÓN ---',
    transcript,
  ].join('\n');
}

// Frases de bitácora que el modelo a veces cuela pese a las instrucciones.
const LOG_LINE_RE = /\b(fue|fueron|ha sido|han sido)\s+(modificad|revisad|editad|leíd|creado)|^(se\s+)?(modific|revis|edit|le[ií])\w*\s+(el\s+)?(archivo|fichero)|\brevisad[oa]s?\.?$/i;

// Lo que devuelve el modelo no es de fiar: se valida, se limpia y se recorta.
function parseFacts(raw) {
  let data;
  try { data = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return []; }
  const list = Array.isArray(data) ? data : (data && Array.isArray(data.facts) ? data.facts : []);
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const clean = stripPrivate(item).trim().replace(/\s+/g, ' ');
    if (clean.length < FACT_MIN_CHARS || LOG_LINE_RE.test(clean)) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(truncateMiddle(clean, FACT_MAX_CHARS));
    if (out.length >= MAX_FACTS) break;
  }
  return out;
}

async function ollamaGenerate(prompt, { timeoutMs = 120000, model = DISTILL_MODEL } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${OLLAMA_BASE}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model, prompt, format: 'json', stream: false, keep_alive: '5m',
        options: { temperature: 0, num_ctx: 8192 },
      }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    return typeof data.response === 'string' ? data.response : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function modelAvailable(model = DISTILL_MODEL) {
  try {
    const res = await fetch(`${OLLAMA_BASE}/api/tags`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return false;
    const { models = [] } = await res.json();
    const want = model.includes(':') ? model : `${model}:latest`;
    return models.some((m) => m.name === want || m.model === want);
  } catch {
    return false;
  }
}

function jaccard(a, b) {
  const A = new Set(significantTerms(a));
  const B = new Set(significantTerms(b));
  if (A.size < 3 || B.size < 3) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return inter / (A.size + B.size - inter);
}

// Guarda los hechos; cada uno reemplaza al hecho viejo del proyecto que diga
// casi lo mismo. Devuelve los ids nuevos (para calcularles el vector).
// `created_at`: la fecha de la sesión, no la de la destilación (si no, un hecho
// viejo destilado hoy pasaría por nuevo).
function storeFacts(db, { facts, session_id, project_path, source, created_at = null }) {
  const { addObservation, scopeClause } = require('./db');
  const scope = scopeClause(project_path);
  const existing = db.prepare(`SELECT id, summary FROM observations WHERE kind = 'fact' AND ${scope.sql}`).all(...scope.params);
  const delObs = db.prepare('DELETE FROM observations WHERE id = ?');
  const delVec = db.vecEnabled ? db.prepare('DELETE FROM observations_vec WHERE rowid = ?') : null;
  const setDate = db.prepare('UPDATE observations SET created_at = ? WHERE id = ?');

  const ids = [];
  db.transaction(() => {
    for (const fact of facts) {
      for (const old of existing) {
        if (old.gone || jaccard(old.summary, fact) < REPLACE_SIMILARITY) continue;
        delObs.run(old.id);
        if (delVec) delVec.run(BigInt(old.id));
        old.gone = true;
      }
      const id = addObservation(db, { session_id, project_path, kind: 'fact', summary: fact, source });
      if (created_at) setDate.run(created_at, id);
      ids.push({ id, summary: fact });
    }
  })();
  return ids;
}

function markDistilled(db, session_id, last_obs_id, facts) {
  db.prepare(`
    INSERT INTO distilled_sessions (session_id, last_obs_id, facts) VALUES (?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET last_obs_id = excluded.last_obs_id,
      facts = distilled_sessions.facts + excluded.facts, distilled_at = datetime('now')
  `).run(session_id, last_obs_id, facts);
}

// Destila una sesión. `generate` se puede inyectar (tests). Devuelve los hechos
// guardados, o null si el modelo no respondió (se reintenta en otra pasada).
async function distillSession(db, { session_id, max_id, done_id = 0, last_at = null }, { generate = ollamaGenerate, dryRun = false } = {}) {
  const rows = db.prepare(`
    SELECT id, kind, summary, project_path, source FROM observations
    WHERE session_id = ? AND id > ? AND id <= ? AND kind IN ('user_prompt', 'session_summary', 'tool_use')
    ORDER BY id
  `).all(session_id, done_id, max_id);
  const talk = rows.filter((r) => r.kind !== 'tool_use');
  if (talk.length === 0) {
    if (!dryRun) markDistilled(db, session_id, max_id, 0);
    return [];
  }

  const raw = await generate(buildPrompt(buildTranscript(rows)));
  if (raw == null) return null;
  const facts = parseFacts(raw);
  if (dryRun) return facts.map((summary) => ({ summary }));

  // El proyecto y el cliente de la sesión: los de la mayoría de sus mensajes.
  const mode = (key) => {
    const count = {};
    for (const r of talk) count[r[key]] = (count[r[key]] || 0) + 1;
    return Object.entries(count).sort((a, b) => b[1] - a[1])[0][0];
  };
  const stored = storeFacts(db, { facts, session_id, project_path: mode('project_path'), source: mode('source'), created_at: last_at });
  markDistilled(db, session_id, max_id, stored.length);
  return stored;
}

module.exports = {
  DISTILL_MODEL,
  IDLE_MINUTES,
  ensureSchema,
  pendingSessions,
  buildTranscript,
  buildPrompt,
  parseFacts,
  storeFacts,
  distillSession,
  ollamaGenerate,
  modelAvailable,
};
