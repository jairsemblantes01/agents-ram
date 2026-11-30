const Database = require('better-sqlite3');
const sqliteVec = require('sqlite-vec');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { EMBEDDING_DIMS } = require('./embeddings');
const { significantTerms, normalizeText, isMemoryTool } = require('./summarize');
const { dataDir } = require('./paths');

const DB_DIR = dataDir();
const DB_PATH = path.join(DB_DIR, 'memory.db');

function openDb() {
  fs.mkdirSync(DB_DIR, { recursive: true });
  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');

  // Vector search is optional: if the native extension can't load on this
  // platform, fall back silently to keyword-only (FTS5) search.
  try {
    sqliteVec.load(db);
    // Cosine distance is bounded to [0, 2] regardless of text length, which
    // makes it possible to threshold "is this actually relevant" — L2
    // (the vec0 default) scales with vector magnitude and can't be
    // thresholded reliably across different summaries.
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS observations_vec USING vec0(embedding float[${EMBEDDING_DIMS}] distance_metric=cosine)`);
    db.vecEnabled = true;
  } catch (err) {
    process.stderr.write(`agents-ram: sqlite-vec unavailable, falling back to keyword search only (${err.message})\n`);
    db.vecEnabled = false;
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS observations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      project_path TEXT NOT NULL,
      kind TEXT NOT NULL,           -- 'tool_use' | 'user_prompt' | 'session_summary' | 'note' | 'fact'
      tool_name TEXT,
      source TEXT NOT NULL DEFAULT 'claude', -- cliente que la guardó: claude | codex | cursor
      summary TEXT NOT NULL,        -- compact human-readable text, this is what gets indexed
      detail TEXT,                  -- optional raw JSON with extra info
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_observations_project ON observations(project_path);
    CREATE INDEX IF NOT EXISTS idx_observations_session ON observations(session_id);
    CREATE INDEX IF NOT EXISTS idx_observations_created ON observations(created_at);

    CREATE VIRTUAL TABLE IF NOT EXISTS observations_fts USING fts5(
      summary,
      content='observations',
      content_rowid='id'
    );

    CREATE TRIGGER IF NOT EXISTS observations_ai AFTER INSERT ON observations BEGIN
      INSERT INTO observations_fts(rowid, summary) VALUES (new.id, new.summary);
    END;

    CREATE TRIGGER IF NOT EXISTS observations_ad AFTER DELETE ON observations BEGIN
      INSERT INTO observations_fts(observations_fts, rowid, summary) VALUES ('delete', old.id, old.summary);
    END;

    CREATE TRIGGER IF NOT EXISTS observations_au AFTER UPDATE ON observations BEGIN
      INSERT INTO observations_fts(observations_fts, rowid, summary) VALUES ('delete', old.id, old.summary);
      INSERT INTO observations_fts(rowid, summary) VALUES (new.id, new.summary);
    END;
  `);

  // Preferencias del visor (p. ej. qué carpetas ocultar en Proyectos).
  db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');

  // Etiquetas de proyecto: una etiqueta agrupa una o varias carpetas raíz que
  // comparten memoria (p. ej. ~/proyectos/miapp con sus repos app y api).
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_tags (
      tag TEXT NOT NULL,
      root_path TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (tag, root_path)
    );
  `);

  // Bases creadas antes de que hubiera más de un cliente: todo lo viejo es de Claude.
  if (!db.prepare('PRAGMA table_info(observations)').all().some((c) => c.name === 'source')) {
    db.exec("ALTER TABLE observations ADD COLUMN source TEXT NOT NULL DEFAULT 'claude'");
  }
  // Rama de git donde se guardó un hecho o una nota, y la rama de la que partió.
  const cols = db.prepare('PRAGMA table_info(observations)').all().map((c) => c.name);
  if (!cols.includes('branch')) db.exec('ALTER TABLE observations ADD COLUMN branch TEXT');
  if (!cols.includes('base_branch')) db.exec('ALTER TABLE observations ADD COLUMN base_branch TEXT');
  // Rama con la que se guardó cada documento .ai/*.md (por ruta absoluta).
  db.exec(`CREATE TABLE IF NOT EXISTS doc_branches (
    path TEXT PRIMARY KEY, branch TEXT, base_branch TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  return db;
}

// Hechos y notas llevan la rama de git en la que se guardaron (y de cuál partió),
// para no mezclar lo de ramas distintas. Sin `branch`, se mira el repo de project_path.
const BRANCH_KINDS = new Set(['fact', 'note']);

function addObservation(db, { session_id, project_path, kind, tool_name = null, summary, detail = null, source = 'claude', branch, base_branch }) {
  if (branch === undefined && BRANCH_KINDS.has(kind)) {
    const info = currentBranch(project_path);
    branch = info ? info.branch : null;
    base_branch = info ? info.base : null;
  }
  const info = db.prepare(`
    INSERT INTO observations (session_id, project_path, kind, tool_name, summary, detail, source, branch, base_branch)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(session_id, project_path, kind, tool_name, summary, detail ? JSON.stringify(detail) : null, source, branch || null, base_branch || null);
  return info.lastInsertRowid;
}

function currentBranch(dir) {
  try { return fs.existsSync(dir) ? require('./repos').branchInfo(dir) : null; } catch { return null; }
}

// Documento .ai/*.md guardado (por un agente o desde el visor): se anota su rama.
function noteDocBranch(db, absPath, info = currentBranch(path.dirname(absPath))) {
  db.prepare(`INSERT INTO doc_branches (path, branch, base_branch, updated_at) VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(path) DO UPDATE SET branch = excluded.branch, base_branch = excluded.base_branch, updated_at = excluded.updated_at`)
    .run(absPath, info ? info.branch : null, info ? info.base : null);
}
const docBranch = (db, absPath) => db.prepare('SELECT branch, base_branch, updated_at FROM doc_branches WHERE path = ?').get(absPath) || null;

// vec0 requires the rowid to be bound with strict INTEGER affinity —
// a plain JS number sometimes binds as REAL and gets rejected, so use BigInt.
function addEmbedding(db, id, vector) {
  if (!db.vecEnabled || !vector) return;
  db.prepare('INSERT INTO observations_vec(rowid, embedding) VALUES (?, ?)').run(BigInt(id), vector);
}

// Los tool_use son ~95% de la base y casi nunca son la memoria que sirve:
// se encuentran bien por palabras (memory_search) y no se inyectan solos.
// Ninguno lleva vector; eso deja la búsqueda semántica para lo que importa.
function shouldEmbed({ kind }) {
  return kind !== 'tool_use';
}

// Filas que deberían tener vector y no lo tienen, lo importante primero
// (resúmenes y mensajes antes que herramientas) y lo más nuevo antes.
function missingEmbeddings(db, { limit = 500 } = {}) {
  if (!db.vecEnabled) return [];
  return db.prepare(`
    SELECT o.id, o.summary
    FROM observations o
    LEFT JOIN observations_vec v ON v.rowid = o.id
    WHERE v.rowid IS NULL AND o.kind != 'tool_use'
    ORDER BY (o.kind NOT IN ('fact', 'note')), o.id DESC
    LIMIT ?
  `).all(limit);
}

function lastSummaryOfSession(db, session_id) {
  const row = db.prepare(`
    SELECT summary FROM observations
    WHERE session_id = ? AND kind = 'session_summary'
    ORDER BY id DESC LIMIT 1
  `).get(session_id);
  return row ? row.summary : null;
}

function hasEmbedding(db, id) {
  if (!db.vecEnabled) return true; // nothing to backfill if vec is disabled
  return !!db.prepare('SELECT 1 FROM observations_vec WHERE rowid = ?').get(BigInt(id));
}

// Broad KNN pass, filtered/joined afterwards — simpler and plenty fast at
// personal-memory scale than fighting vec0's partition-key API for scoping.
function semanticSearchRaw(db, vector, { limit = 40 } = {}) {
  if (!db.vecEnabled) return [];
  return db.prepare(`
    SELECT o.id, o.session_id, o.project_path, o.kind, o.tool_name, o.summary, o.created_at, o.source, o.branch, o.base_branch,
           v.distance AS distance
    FROM observations_vec v
    JOIN observations o ON o.id = v.rowid
    WHERE v.embedding MATCH ? AND k = ?
    ORDER BY v.distance
  `).all(vector, limit);
}

// FTS5 MATCH syntax breaks on raw punctuation/operators; sanitize the query
// into a safe OR-of-terms expression before handing it to MATCH.
function sanitizeFtsQuery(query) {
  const terms = significantTerms(query);
  if (terms.length === 0) return null;
  return terms.map((t) => `"${t}"*`).join(' OR ');
}

// Una sesión en /a/b/c comparte memoria con su misma carpeta, sus subcarpetas
// y sus carpetas padre (así apps, apps/api y apps/api/src cuentan como un
// mismo proyecto aunque no haya git). Se excluyen HOME y las superiores:
// unir todo lo que cuelga de ahí mezclaría proyectos que no tienen relación.
function scopePaths(project_path) {
  const home = os.homedir();
  const isDeep = (p) => p.startsWith(home + path.sep) && p.length > home.length + 1;
  if (!project_path || !isDeep(project_path)) return { exact: [project_path], prefix: null };

  const exact = [];
  for (let p = project_path; isDeep(p); p = path.dirname(p)) exact.push(p);
  return { exact, prefix: project_path.replace(/[\\%_]/g, '\\$&') + path.sep + '%' };
}

// --- Etiquetas de proyecto -----------------------------------------------------

const within = (p, root) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
const TAG_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,39}$/u;
const MAX_TAG_ROOTS = 20;

function listTags(db) {
  const rows = db.prepare('SELECT tag, root_path FROM project_tags ORDER BY tag COLLATE NOCASE, root_path').all();
  const byTag = new Map();
  for (const r of rows) (byTag.get(r.tag) || byTag.set(r.tag, []).get(r.tag)).push(r.root_path);
  return [...byTag].map(([tag, roots]) => ({ tag, roots }));
}

// Etiquetas que incluyen esta carpeta (está dentro de alguna de sus raíces).
function tagsFor(db, project_path) {
  if (!project_path) return [];
  return listTags(db).filter((t) => t.roots.some((r) => within(project_path, r)));
}

// Todas las raíces de las etiquetas de esta carpeta: con ellas comparte memoria.
function tagRootsFor(db, project_path) {
  return [...new Set(tagsFor(db, project_path).flatMap((t) => t.roots))];
}

function rootsOfTag(db, tag) {
  return db.prepare('SELECT root_path FROM project_tags WHERE tag = ?').all(tag).map((r) => r.root_path);
}

function normalizeRoot(raw) {
  const home = os.homedir();
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('Ruta vacía');
  const expanded = raw.trim().replace(/^~(?=$|[\\/])/, home);
  if (!path.isAbsolute(expanded)) throw new Error(`La ruta debe ser absoluta: ${raw}`);
  const root = path.resolve(expanded);
  // Una raíz que contenga el home (o sea el home) uniría todos tus proyectos.
  if (within(home, root)) throw new Error(`${root} abarcaría todo tu home; elige la carpeta del proyecto`);
  return root;
}

function validateTagName(name) {
  const tag = typeof name === 'string' ? name.trim() : '';
  if (!TAG_NAME.test(tag)) throw new Error('Nombre no válido: letras, números, espacio, punto, guion o guion bajo (máx. 40)');
  return tag;
}

// Sin `previous`, crea una etiqueta nueva (falla si el nombre ya existe). Con
// `previous`, actualiza esa etiqueta y, si el nombre cambió, la renombra.
function setTag(db, { tag: name, roots, previous = null }) {
  const tag = validateTagName(name);
  if (!Array.isArray(roots) || !roots.length) throw new Error('Un proyecto necesita al menos una carpeta');
  if (roots.length > MAX_TAG_ROOTS) throw new Error(`Máximo ${MAX_TAG_ROOTS} carpetas por proyecto`);
  const clean = [...new Set(roots.map(normalizeRoot))];
  const exists = (t) => !!db.prepare('SELECT 1 FROM project_tags WHERE tag = ? LIMIT 1').get(t);
  if (previous !== null && !exists(previous)) throw new Error(`No existe el proyecto "${previous}"`);
  if (tag !== previous && exists(tag)) throw new Error(`Ya existe un proyecto llamado "${tag}"`);
  db.transaction(() => {
    if (previous !== null) db.prepare('DELETE FROM project_tags WHERE tag = ?').run(previous);
    const ins = db.prepare('INSERT INTO project_tags (tag, root_path) VALUES (?, ?)');
    for (const r of clean) ins.run(tag, r);
  })();
  return { tag, roots: clean };
}

// Etiqueta corta de la carpeta de un recuerdo cuando no es la de la sesión
// (p. ej. "[api] …" visto desde app): sin ella el agente no sabría de qué repo es.
function originLabel(project_path, other) {
  if (!other || other === project_path) return '';
  if (other.startsWith(project_path + path.sep)) return `[${path.relative(project_path, other)}] `;
  return `[${path.basename(other) || other}] `;
}

function deleteTag(db, tag) {
  return db.prepare('DELETE FROM project_tags WHERE tag = ?').run(tag).changes > 0;
}

function getSetting(db, key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? JSON.parse(row.value) : undefined;
}

function setSetting(db, key, value) {
  if (value === undefined) db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  else db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}

// SQL para "dentro de alguna de estas raíces".
function rootsClause(roots, col = 'project_path') {
  if (!roots.length) return { sql: '0', params: [] };
  const parts = roots.map(() => `(${col} = ? OR ${col} LIKE ? ESCAPE '\\')`);
  const params = roots.flatMap((r) => [r, r.replace(/[\\%_]/g, '\\$&') + path.sep + '%']);
  return { sql: `(${parts.join(' OR ')})`, params };
}

// Fragmento SQL (con alias de tabla opcional) + parámetros para el alcance.
// Con `db`, el alcance suma las carpetas de las etiquetas de este proyecto.
function scopeClause(project_path, col = 'project_path', db = null) {
  const { exact, prefix } = scopePaths(project_path);
  const marks = exact.map(() => '?').join(',');
  const base = !prefix
    ? { sql: `${col} IN (${marks})`, params: exact }
    : { sql: `(${col} IN (${marks}) OR ${col} LIKE ? ESCAPE '\\')`, params: [...exact, prefix] };
  const roots = db ? tagRootsFor(db, project_path) : [];
  if (!roots.length) return base;
  const tags = rootsClause(roots, col);
  return { sql: `(${base.sql} OR ${tags.sql})`, params: [...base.params, ...tags.params] };
}

function inScope(project_path, other, db = null) {
  const { exact, prefix } = scopePaths(project_path);
  if (exact.includes(other) || (!!prefix && other.startsWith(project_path + path.sep))) return true;
  return !!db && tagRootsFor(db, project_path).some((r) => within(other, r));
}

function searchObservations(db, { query, project_path = null, limit = 15, excludeKinds = [] }) {
  const ftsQuery = sanitizeFtsQuery(query);
  if (!ftsQuery) return [];

  const params = [ftsQuery];
  let sql = `
    SELECT o.id, o.session_id, o.project_path, o.kind, o.tool_name, o.summary, o.created_at, o.source, o.branch, o.base_branch,
           bm25(observations_fts) AS rank
    FROM observations_fts
    JOIN observations o ON o.id = observations_fts.rowid
    WHERE observations_fts MATCH ?
  `;
  if (project_path) {
    const scope = scopeClause(project_path, 'o.project_path', db);
    sql += ` AND ${scope.sql}`;
    params.push(...scope.params);
  }
  if (excludeKinds.length) {
    sql += ` AND o.kind NOT IN (${excludeKinds.map(() => '?').join(',')})`;
    params.push(...excludeKinds);
  }
  sql += ' ORDER BY rank LIMIT ?';
  params.push(limit);

  return db.prepare(sql).all(...params);
}

function recentObservations(db, { project_path, limit = 10 }) {
  const scope = scopeClause(project_path, 'project_path', db);
  return db.prepare(`
    SELECT id, session_id, project_path, kind, tool_name, summary, created_at, branch, base_branch
    FROM observations
    WHERE ${scope.sql}
    ORDER BY id DESC
    LIMIT ?
  `).all(...scope.params, limit);
}

// Lo que vale la pena recordar al abrir una sesión: lo que se pidió y lo que
// se respondió (y las notas y hechos), no el rastro de cada herramienta.
const MEANINGFUL_KINDS = ['fact', 'note', 'session_summary', 'user_prompt'];

function recentMeaningful(db, { project_path, limit = 8, kinds = MEANINGFUL_KINDS }) {
  const scope = scopeClause(project_path, 'project_path', db);
  return db.prepare(`
    SELECT id, session_id, project_path, kind, tool_name, summary, created_at, source, branch, base_branch
    FROM observations
    WHERE ${scope.sql} AND kind IN (${kinds.map(() => '?').join(',')})
    ORDER BY id DESC
    LIMIT ?
  `).all(...scope.params, ...kinds, limit);
}

// Hechos destilados y notas del proyecto, lo más nuevo primero. Los
// pendientes ("Pendiente: …") van delante: son lo primero que hay que saber.
function projectFacts(db, { project_path, limit = 8 }) {
  const scope = scopeClause(project_path, 'project_path', db);
  return db.prepare(`
    SELECT id, session_id, project_path, kind, summary, created_at, source, branch, base_branch
    FROM observations
    WHERE ${scope.sql} AND kind IN ('fact', 'note')
    ORDER BY (summary LIKE 'Pendiente:%') DESC, created_at DESC, id DESC
    LIMIT ?
  `).all(...scope.params, limit);
}

// Quita los vectores de los tool_use (ya no se calculan). Las filas se quedan:
// siguen disponibles por palabra clave. Con dryRun solo cuenta.
function pruneToolUseVectors(db, { dryRun = true } = {}) {
  if (!db.vecEnabled) return 0;
  const ids = db.prepare(`
    SELECT v.rowid AS id FROM observations_vec v
    JOIN observations o ON o.id = v.rowid
    WHERE o.kind = 'tool_use'
  `).all().map((r) => r.id);
  if (dryRun || ids.length === 0) return ids.length;
  const del = db.prepare('DELETE FROM observations_vec WHERE rowid = ?');
  db.transaction(() => { for (const id of ids) del.run(BigInt(id)); })();
  return ids.length;
}

// Retención: los tool_use son ~95% de la base y pierden valor rápido.
// Con dryRun solo cuenta; borra también los vectores para no dejar huérfanos.
function pruneToolUse(db, { days = 30, dryRun = true } = {}) {
  const ids = db.prepare(`
    SELECT id FROM observations
    WHERE kind = 'tool_use' AND created_at < datetime('now', ?)
  `).all(`-${Number(days)} days`).map((r) => r.id);
  if (dryRun || ids.length === 0) return ids.length;
  const delObs = db.prepare('DELETE FROM observations WHERE id = ?');
  const delVec = db.vecEnabled ? db.prepare('DELETE FROM observations_vec WHERE rowid = ?') : null;
  db.transaction(() => {
    for (const id of ids) {
      delObs.run(id);
      if (delVec) delVec.run(BigInt(id));
    }
  })();
  return ids.length;
}

// vec0 guarda los vectores en bloques preasignados: borrar filas no libera
// espacio. Esto rehace la tabla solo con los vectores vivos (y sin huérfanos).
// Devuelve cuántos vectores quedaron.
function compactVectors(db) {
  if (!db.vecEnabled) return 0;
  const rows = db.prepare(`
    SELECT v.rowid AS id, v.embedding FROM observations_vec v
    JOIN observations o ON o.id = v.rowid
  `).all();
  db.transaction(() => {
    db.exec('DROP TABLE observations_vec');
    db.exec(`CREATE VIRTUAL TABLE observations_vec USING vec0(embedding float[${EMBEDDING_DIMS}] distance_metric=cosine)`);
    const ins = db.prepare('INSERT INTO observations_vec(rowid, embedding) VALUES (?, ?)');
    for (const r of rows) ins.run(BigInt(r.id), r.embedding);
  })();
  return rows.length;
}

// Reciprocal Rank Fusion: combines the FTS5 (keyword) ranking and the vec0
// (semantic) ranking into one list. A row that shows up near the top of
// either list outranks one that's mediocre on both — no score normalization
// needed since RRF only cares about rank position, not raw distance/bm25 units.
const RRF_K = 60;
// Un hecho destilado o una nota guardada a propósito vale más que el texto
// crudo de un prompt o una respuesta que diga lo mismo.
const KIND_WEIGHT = { fact: 1.6, note: 1.6 };

function fuseRankings(lists) {
  const scored = new Map();
  for (const list of lists) {
    list.forEach((row, idx) => {
      const prev = scored.get(row.id);
      const add = (KIND_WEIGHT[row.kind] || 1) / (RRF_K + idx + 1);
      if (prev) prev.score += add;
      else scored.set(row.id, { row, score: add });
    });
  }
  return [...scored.values()].sort((a, b) => b.score - a.score).map((s) => s.row);
}

// Cosine distance ([0,2], lower = closer) below which a semantic match is
// worth surfacing at all. Calibrated empirically: genuinely related queries
// against this project's own memory landed at ~0.21-0.30; unrelated ones
// (e.g. "que opinas del clima hoy") never went below ~0.35. RRF rank alone
// can't make this call — vector search always returns *a* closest match
// even when nothing in memory is actually relevant, so this cutoff is what
// keeps irrelevant memory from being injected into every single prompt.
// Re-medido el 2026-10-08 con 11k observaciones y vectores completos:
// 8 consultas relevantes quedaron entre 0.18 y 0.29; 8 ajenas entre 0.32 y
// 0.42. El corte en 0.3 cae en el hueco, pero con poco margen: si empiezan a
// colarse notas ajenas, bajarlo a 0.28; si faltan las pertinentes, no pasar de 0.31.
const SEMANTIC_DISTANCE_THRESHOLD = 0.3;

// The async, best-quality search: keyword (FTS5) + semantic (vec0) fused
// with RRF. Degrades to keyword-only automatically if Ollama/vec is down.
// `vector`: embedding de la consulta ya calculado (así un hook no lo pide dos
// veces); `embedTimeoutMs`: cuánto esperar si hay que calcularlo aquí.
// `excludeKinds`: tipos que no deben salir (el hook que inyecta deja fuera tool_use).
async function hybridSearch(db, { query, project_path = null, limit = 8, minTerms = 2, vector: given, embedTimeoutMs, excludeKinds = [] }) {
  const { embed } = require('./embeddings');

  // Con varias palabras clave, una sola coincidencia suelta no basta: exigir
  // al menos dos evita inyectar notas que solo comparten una palabra común.
  const terms = significantTerms(query);
  const need = Math.min(minTerms, terms.length);
  const overlap = (row) => {
    const text = normalizeText(row.summary);
    return terms.filter((t) => text.includes(t)).length;
  };
  const ftsHits = searchObservations(db, { query, project_path, limit: limit * 5, excludeKinds })
    .filter((r) => overlap(r) >= need)
    .slice(0, limit * 3);

  let vecHits = [];
  const vector = given !== undefined ? given : await embed(query, embedTimeoutMs ? { timeoutMs: embedTimeoutMs } : undefined);
  if (vector) {
    const raw = semanticSearchRaw(db, vector, { limit: Math.max(40, limit * 8) });
    vecHits = raw.filter((r) => r.distance < SEMANTIC_DISTANCE_THRESHOLD);
    if (project_path) vecHits = vecHits.filter((r) => inScope(project_path, r.project_path, db));
    vecHits = vecHits.slice(0, limit * 3);
  }

  // Filas antiguas de llamadas a la propia memoria (ya no se guardan nuevas).
  const useful = (r) => !excludeKinds.includes(r.kind) && !(r.kind === 'tool_use' && isMemoryTool(r.tool_name));
  return fuseRankings([ftsHits.filter(useful), vecHits.filter(useful)]).slice(0, limit);
}

function listProjects(db) {
  return db.prepare(`
    SELECT project_path, COUNT(*) AS count, MAX(created_at) AS last_activity
    FROM observations
    GROUP BY project_path
    ORDER BY last_activity DESC
  `).all();
}

// Filtros exactos por proyecto y cliente de origen, compartidos por el dashboard.
// `tag`: todo lo que cae dentro de las carpetas de esa etiqueta (requiere `db`).
function whereExact({ project_path = null, kind = null, source = null, tag = null, db = null }) {
  const clauses = [];
  const params = [];
  if (project_path) { clauses.push('project_path = ?'); params.push(project_path); }
  if (tag && db) {
    const c = rootsClause(rootsOfTag(db, tag));
    clauses.push(c.sql);
    params.push(...c.params);
  }
  if (kind) { clauses.push('kind = ?'); params.push(kind); }
  if (source) { clauses.push('source = ?'); params.push(source); }
  return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

function listSources(db) {
  return db.prepare(`
    SELECT source, COUNT(*) AS count, MAX(created_at) AS last_activity
    FROM observations
    GROUP BY source
    ORDER BY count DESC
  `).all();
}

function overallStats(db, { project_path = null, source = null, tag = null } = {}) {
  const { where, params } = whereExact({ project_path, source, tag, db });

  const total = db.prepare(`SELECT COUNT(*) AS c FROM observations ${where}`).get(...params).c;

  const byKind = db.prepare(`
    SELECT kind, COUNT(*) AS count FROM observations ${where} GROUP BY kind
  `).all(...params);

  const bySource = db.prepare(`
    SELECT source, COUNT(*) AS count FROM observations ${where} GROUP BY source ORDER BY count DESC
  `).all(...params);

  const byDay = db.prepare(`
    SELECT date(created_at) AS day, kind, COUNT(*) AS count
    FROM observations
    ${where ? where + ' AND' : 'WHERE'} date(created_at) >= date('now', '-13 days')
    GROUP BY day, kind
    ORDER BY day ASC
  `).all(...params);

  return { total, byKind, bySource, byDay, vecEnabled: db.vecEnabled, diskBytes: diskUsageBytes() };
}

// Real bytes on disk, including the WAL/SHM files — in WAL mode most recent
// writes live there until a checkpoint, so the main .db file alone
// understates actual usage.
function diskUsageBytes() {
  return ['', '-wal', '-shm'].reduce((sum, suffix) => {
    try { return sum + fs.statSync(DB_PATH + suffix).size; } catch { return sum; }
  }, 0);
}

function pagedObservations(db, { project_path = null, kind = null, source = null, tag = null, limit = 50, offset = 0 }) {
  const { where, params } = whereExact({ project_path, kind, source, tag, db });
  params.push(limit, offset);
  return db.prepare(`
    SELECT id, session_id, project_path, kind, tool_name, summary, created_at, source, branch, base_branch
    FROM observations
    ${where}
    ORDER BY id DESC
    LIMIT ? OFFSET ?
  `).all(...params);
}

module.exports = {
  noteDocBranch,
  docBranch,
  currentBranch,
  getSetting,
  setSetting,
  originLabel,
  listTags,
  tagsFor,
  tagRootsFor,
  rootsOfTag,
  rootsClause,
  setTag,
  deleteTag,
  openDb,
  addObservation,
  addEmbedding,
  hasEmbedding,
  searchObservations,
  semanticSearchRaw,
  hybridSearch,
  recentObservations,
  recentMeaningful,
  projectFacts,
  MEANINGFUL_KINDS,
  pruneToolUse,
  pruneToolUseVectors,
  compactVectors,
  shouldEmbed,
  missingEmbeddings,
  lastSummaryOfSession,
  scopeClause,
  listProjects,
  listSources,
  overallStats,
  pagedObservations,
  DB_PATH,
  DB_DIR,
};
