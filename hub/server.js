#!/usr/bin/env node
// Agents Code Hub: la casa del equipo. Es la fuente de verdad de:
//   - usuarios con rol (admin | editor | viewer),
//   - la biblioteca (skills con sus archivos y agentes), con historial,
//   - los proyectos: un nombre + los repos de GitHub que lo forman (sin rutas),
//     y quién ve cada uno,
//   - los hechos y notas de cada proyecto, con autor,
//   - las novedades (eventos) para avisar al administrador.
// Todo en un SQLite que solo escribe este proceso, con copia diaria en
// <datos>/backups. Claves, códigos de invitación y de recuperación se guardan
// solo como hash SHA-256.
//
//   node server.js                 arranca (PORT, HOST, HUB_DATA_DIR, HUB_PUBLIC_URL, HUB_NAME)
//   node server.js --reset-admin   clave de administrador y código de recuperación nuevos
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const PORT = Number(process.env.PORT || 8787);
const DATA_DIR = process.env.HUB_DATA_DIR || path.join(__dirname, 'data');
const PUBLIC_URL = (process.env.HUB_PUBLIC_URL || '').replace(/\/+$/, '');
const MAX_BODY = 25 * 1024 * 1024;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PROJECT_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,39}$/u;
const SLUG_RE = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)+$/;
const HOST_RE = /^[a-z0-9.-]+$/;
const ROLES = ['admin', 'editor', 'viewer'];
const ROLE_LABEL = { admin: 'administrador', editor: 'editor', viewer: 'lector' };
const BACKUP_KEEP = 14;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_FOLDER_BYTES = 500 * 1024 * 1024;
const MAX_VAULT_ENTRY = 24 * 1024 * 1024;
const VAULT_ID_RE = /^[a-f0-9]{32}$/;
const B64_RE = /^[A-Za-z0-9+/=_-]+$/;
const REPO_URL = 'https://github.com/jairsemblantes01/agents-ram.git';

// --- Base de datos -------------------------------------------------------------------

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new Database(path.join(DATA_DIR, 'hub.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
    token_hash TEXT NOT NULL UNIQUE,
    revoked INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_seen TEXT
  );
  CREATE TABLE IF NOT EXISTS invites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code_hash TEXT NOT NULL UNIQUE,
    note TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
    project_ids TEXT NOT NULL DEFAULT '[]',
    max_uses INTEGER NOT NULL DEFAULT 1,
    uses INTEGER NOT NULL DEFAULT 0,
    revoked INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS project_repos (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    host TEXT NOT NULL,
    slug TEXT NOT NULL,
    path TEXT NOT NULL,          -- carpeta sugerida dentro de la del proyecto (p. ej. "backend")
    required INTEGER NOT NULL DEFAULT 1,
    added_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (project_id, host, slug)
  );
  -- Carpetas compartidas del proyecto (documentos, diseños…): el administrador
  -- las sube y todos los que ven el proyecto las descargan.
  CREATE TABLE IF NOT EXISTS project_folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    path TEXT NOT NULL,          -- dentro de la carpeta del proyecto (p. ej. "docs")
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (project_id, path)
  );
  CREATE TABLE IF NOT EXISTS folder_files (
    folder_id INTEGER NOT NULL REFERENCES project_folders(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    hash TEXT NOT NULL,
    size INTEGER NOT NULL,
    data BLOB NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (folder_id, path)
  );
  CREATE TABLE IF NOT EXISTS project_access (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (project_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS items (
    kind TEXT NOT NULL CHECK (kind IN ('skills', 'agents')),
    name TEXT NOT NULL,
    content TEXT NOT NULL,
    files TEXT NOT NULL DEFAULT '[]',
    version INTEGER NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_by INTEGER,
    PRIMARY KEY (kind, name)
  );
  CREATE TABLE IF NOT EXISTS item_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL, name TEXT NOT NULL, version INTEGER NOT NULL,
    content TEXT NOT NULL, files TEXT NOT NULL, deleted INTEGER NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')), updated_by INTEGER
  );
  CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('fact', 'note', 'prompt', 'answer')),
    text TEXT NOT NULL,
    repo TEXT,                   -- host/owner/name del repo donde se anotó, si se sabe
    author_id INTEGER NOT NULL,
    client_key TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  );
  -- Información relevante del administrador: llega cifrada desde su PC (el hub
  -- no puede leerla, ni siquiera los títulos). head = título/etiquetas; body = contenido y adjuntos.
  CREATE TABLE IF NOT EXISTS vault (
    id TEXT PRIMARY KEY,
    head TEXT NOT NULL,
    body TEXT NOT NULL,
    size INTEGER NOT NULL,
    version INTEGER NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL DEFAULT (datetime('now')),
    user_id INTEGER,
    type TEXT NOT NULL,
    summary TEXT NOT NULL,
    project_id INTEGER
  );
`);

// Equipos específicos (además del equipo General, que son todos los usuarios).
db.exec(`
  CREATE TABLE IF NOT EXISTS groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS group_members (
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (group_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS project_group_access (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    PRIMARY KEY (project_id, group_id)
  );
`);

// Bases creadas por una versión anterior: se agregan las columnas nuevas.
// Nombre de rama de git que llega de un cliente: texto corto y sin caracteres raros.
const cleanBranch = (b) => (typeof b === 'string' && /^[\w./@+-]{1,200}$/.test(b) ? b : null);

function addColumn(table, column, definition) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
addColumn('projects', 'general', 'INTEGER NOT NULL DEFAULT 0');            // lo ve todo el equipo General
addColumn('items', 'audience', `TEXT NOT NULL DEFAULT '{"all":true}'`);     // a quién llega cada elemento de la biblioteca
addColumn('invites', 'group_ids', `TEXT NOT NULL DEFAULT '[]'`);
// Quién creó cada elemento de la biblioteca: lo que publicó el administrador
// solo lo cambia el administrador. Los existentes toman el autor de su primera
// versión (o el administrador si no hay historial).
if (!db.prepare('PRAGMA table_info(items)').all().some((c) => c.name === 'owner_id')) {
  db.exec('ALTER TABLE items ADD COLUMN owner_id INTEGER');
  db.exec(`UPDATE items SET owner_id = COALESCE(
    (SELECT h.updated_by FROM item_history h WHERE h.kind = items.kind AND h.name = items.name ORDER BY h.version LIMIT 1),
    updated_by, (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1))`);
}
addColumn('project_repos', 'required', 'INTEGER NOT NULL DEFAULT 1');
addColumn('project_repos', 'added_at', "TEXT NOT NULL DEFAULT '2026-01-01 00:00:00'");
// Qué comparte cada proyecto (lo decide el administrador).
const SHARE_DEFAULT = { facts: true, notes: true, memories: false, files: true, docs: true, reports: 'daily' };
// Reportes de actividad de los invitados por proyecto (diarios o por sesión).
db.exec(`
  CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    period TEXT NOT NULL CHECK (period IN ('day', 'session')),
    key TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    data TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (project_id, user_id, period, key)
  );
  CREATE INDEX IF NOT EXISTS idx_reports_project ON reports(project_id, started_at);
`);
const MAX_REPORT_BYTES = 256 * 1024;

// Presencia: cuándo cada persona tiene una sesión de agente abierta. Los hooks
// avisan como mucho una vez por minuto con el agente y los proyectos del equipo
// en que trabaja; nada del contenido. Una fila por persona y agente.
db.exec(`
  CREATE TABLE IF NOT EXISTS presence (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client TEXT NOT NULL,
    at TEXT NOT NULL,
    project_ids TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (user_id, client)
  );
`);
const PRESENCE_CLIENTS = ['claude', 'codex', 'cursor', 'opencode', 'grok'];
// Lo de las últimas 24 h, del más reciente al más viejo, con nombres de proyecto.
function presenceOf(userId) {
  return db.prepare("SELECT client, at, project_ids FROM presence WHERE user_id = ? AND at >= datetime('now', '-1 day') ORDER BY at DESC").all(userId)
    .map((r) => {
      const ids = JSON.parse(r.project_ids);
      const names = ids.length ? db.prepare(`SELECT id, name FROM projects WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids) : [];
      return { client: r.client, at: r.at, projects: names };
    });
}
// Documentos de los agentes (.ai/**/*.md de cada proyecto), con versión e historial.
db.exec(`
  CREATE TABLE IF NOT EXISTS project_docs (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    content TEXT NOT NULL,
    hash TEXT NOT NULL,
    size INTEGER NOT NULL,
    version INTEGER NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_by INTEGER,
    PRIMARY KEY (project_id, path)
  );
  CREATE TABLE IF NOT EXISTS project_docs_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL, path TEXT NOT NULL, version INTEGER NOT NULL,
    content TEXT NOT NULL, deleted INTEGER NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')), updated_by INTEGER
  );
`);
const MAX_DOC_BYTES = 2 * 1024 * 1024;
addColumn('projects', 'share', `TEXT NOT NULL DEFAULT '${JSON.stringify(SHARE_DEFAULT)}'`);
// Bases anteriores: la tabla de notas solo aceptaba hechos y notas. Se reconstruye
// (en una transacción, conservando todo) para aceptar también prompts y respuestas.
if (/'fact',\s*'note'\)/.test(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'notes'").get().sql)) {
  db.pragma('foreign_keys = OFF');
  db.transaction(() => {
    db.exec(`CREATE TABLE notes_v4 (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('fact', 'note', 'prompt', 'answer')),
      text TEXT NOT NULL, repo TEXT, author_id INTEGER NOT NULL,
      client_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL
    );
    INSERT INTO notes_v4 (id, project_id, kind, text, repo, author_id, client_key, created_at)
      SELECT id, project_id, kind, text, repo, author_id, client_key, created_at FROM notes;
    DROP TABLE notes;
    ALTER TABLE notes_v4 RENAME TO notes;`);
  })();
  db.pragma('foreign_keys = ON');
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

// Varios PCs por persona: cada PC extra tiene su propia llave (revocable), que se
// obtiene con un enlace de inicio de sesión de un solo uso. Las notas guardan de
// qué PC vienen, para que en un PC nuevo también lleguen las propias.
db.exec(`
  CREATE TABLE IF NOT EXISTS user_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_used TEXT
  );
  CREATE TABLE IF NOT EXISTS login_codes (
    code_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_by INTEGER NOT NULL,
    expires_at TEXT NOT NULL,
    used INTEGER NOT NULL DEFAULT 0
  );
  -- Skills y agentes de cada persona en cada proyecto (los suyos, en todos sus PCs).
  CREATE TABLE IF NOT EXISTS user_items (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('skills', 'agents')),
    name TEXT NOT NULL,
    content TEXT NOT NULL,
    files TEXT NOT NULL DEFAULT '[]',
    version INTEGER NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, project_id, kind, name)
  );
`);
addColumn('notes', 'device', 'TEXT');
// Rama de git donde se guardó cada hecho, nota o documento, y de qué rama partió.
addColumn('notes', 'branch', 'TEXT');
addColumn('notes', 'base_branch', 'TEXT');
addColumn('project_docs', 'branch', 'TEXT');
addColumn('project_docs', 'base_branch', 'TEXT');
addColumn('project_docs_history', 'branch', 'TEXT');
addColumn('project_docs_history', 'base_branch', 'TEXT');
// Usuario y contraseña (opcionales): cada persona los crea después de entrar por
// primera vez con un enlace. Solo se guarda el hash (scrypt con sal).
addColumn('users', 'username', 'TEXT');
addColumn('users', 'pass_hash', 'TEXT');
addColumn('users', 'failed_logins', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'locked_until', 'TEXT');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username)');

const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;
const MIN_PASSWORD = 10;
const SCRYPT = { N: 16384, r: 8, p: 1, len: 32 };
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(password).normalize('NFC'), salt, SCRYPT.len, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${h.toString('base64')}`;
}
function checkPassword(password, stored) {
  const [kind, N, r, p, salt, hash] = String(stored || '').split('$');
  if (kind !== 'scrypt') return false;
  const want = Buffer.from(hash, 'base64');
  const got = crypto.scryptSync(String(password).normalize('NFC'), Buffer.from(salt, 'base64'), want.length, { N: Number(N), r: Number(r), p: Number(p) });
  return crypto.timingSafeEqual(want, got);
}
// Duraciones permitidas para los enlaces de inicio de sesión (minutos).
const LINK_MINUTES = [15, 30, 60, 240, 1440, 10080];
const getMeta = (k) => db.prepare('SELECT value FROM meta WHERE key = ?').get(k)?.value;
const setMeta = (k, v) => db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
const hubName = () => getMeta('name') || process.env.HUB_NAME || 'Agents Code';
const nowSql = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
const fail = (status, message) => Object.assign(new Error(message), { status });

// Tiempo real (Server-Sent Events): cada PC de administrador mantiene abierta
// GET /api/stream y recibe al momento las novedades y los cambios de presencia.
// Cada conexión recuerda de quién es: el administrador lo recibe todo; los
// demás, solo las novedades de los proyectos que ven (nada de presencia).
const streams = new Map(); // res → usuario
function broadcast(type, data, to = (u) => u.role === 'admin') {
  const chunk = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const [res, u] of streams) {
    let send = false;
    try { send = to(u); } catch { send = false; }
    if (send) { try { res.write(chunk); } catch { streams.delete(res); } }
  }
}
// Un comentario cada 25 s mantiene viva la conexión a través de proxies (Traefik, nginx).
setInterval(() => { for (const res of streams.keys()) { try { res.write(': ping\n\n'); } catch { streams.delete(res); } } }, 25000).unref();

// ¿Ve este usuario esta novedad? El administrador, todas; los demás, solo las
// de proyectos que ven (las del equipo en general son del administrador).
function eventVisible(user, projectId, visible = null) {
  if (user.role === 'admin') return true;
  if (projectId === null || projectId === undefined) return false;
  return (visible || visibleProjectIds(user)).includes(Number(projectId));
}

function event(userId, type, summary, projectId = null) {
  const id = db.prepare('INSERT INTO events (user_id, type, summary, project_id) VALUES (?, ?, ?, ?)').run(userId, type, summary, projectId).lastInsertRowid;
  // Se envía después de la transacción en curso (p. ej. al guardar un proyecto, su
  // acceso se reescribe después de anotar la novedad): así quién la ve es lo guardado.
  if (streams.size) {
    setImmediate(() => {
      const row = db.prepare(`SELECT e.id, e.at, e.type, e.summary, e.project_id, u.name AS user
        FROM events e LEFT JOIN users u ON u.id = e.user_id WHERE e.id = ?`).get(id);
      if (row) broadcast('team-event', row, (u) => eventVisible(u, projectId));
    });
  }
}

// Primer administrador, o claves nuevas con --reset-admin. Se muestran una vez.
function issueAdminCredentials() {
  const token = `arh_admin_${randomToken()}`;
  const recovery = `arh_rec_${randomToken(18)}`;
  const admin = db.prepare("SELECT id FROM users WHERE role = 'admin' AND revoked = 0 ORDER BY id LIMIT 1").get();
  if (admin) db.prepare('UPDATE users SET token_hash = ? WHERE id = ?').run(sha256(token), admin.id);
  else db.prepare("INSERT INTO users (name, role, token_hash) VALUES ('Administrador', 'admin', ?)").run(sha256(token));
  setMeta('recovery_hash', sha256(recovery));
  console.log('\n====================================================================');
  console.log(' Agents Code Hub · credenciales de administrador (se muestran UNA vez)');
  console.log(`   Clave:                 ${token}`);
  console.log(`   Código de recuperación: ${recovery}`);
  console.log(' Conéctate desde tu PC:   node bin/team.js connect <url-del-hub> <clave>');
  console.log(' Guarda el código de recuperación fuera de tu PC: si la pierdes,');
  console.log('   node bin/team.js restore <url-del-hub> <código> te devuelve el acceso.');
  console.log('====================================================================\n');
}

if (process.argv.includes('--reset-admin')) {
  issueAdminCredentials();
  process.exit(0);
}
if (!db.prepare("SELECT 1 FROM users WHERE role = 'admin' AND revoked = 0").get()) issueAdminCredentials();

// --- Copia diaria de la base ---------------------------------------------------------------

const BACKUP_DIR = path.join(DATA_DIR, 'backups');
async function dailyBackup() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const today = new Date().toISOString().slice(0, 10);
  const dest = path.join(BACKUP_DIR, `hub-${today}.db`);
  if (fs.existsSync(dest)) return;
  await db.backup(dest);
  const old = fs.readdirSync(BACKUP_DIR).filter((f) => /^hub-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().slice(0, -BACKUP_KEEP);
  for (const f of old) fs.rmSync(path.join(BACKUP_DIR, f), { force: true });
}

// --- HTTP ----------------------------------------------------------------------------------------

function send(res, status, data, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(data === null ? '' : JSON.stringify(data));
}

function readJson(req, max = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > max) { reject(fail(413, 'Cuerpo demasiado grande')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf-8')) : {}); } catch { reject(fail(400, 'JSON no válido')); }
    });
    req.on('error', reject);
  });
}

function publicBase(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  const proto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  return `${proto}://${req.headers.host}`;
}

function auth(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '');
  if (!m) return null;
  const h = sha256(m[1]);
  let user = db.prepare('SELECT id, name, role FROM users WHERE token_hash = ? AND revoked = 0').get(h);
  if (!user) {
    const t = db.prepare('SELECT t.id AS token_id, u.id, u.name, u.role FROM user_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ? AND u.revoked = 0').get(h);
    if (t) {
      db.prepare("UPDATE user_tokens SET last_used = datetime('now') WHERE id = ?").run(t.token_id);
      user = { id: t.id, name: t.name, role: t.role };
    }
  }
  if (user) db.prepare("UPDATE users SET last_seen = datetime('now') WHERE id = ?").run(user.id);
  return user || null;
}

// Intentos por IP para canjear invitaciones o recuperar: 20 cada 10 minutos.
const attempts = new Map();
function tooManyAttempts(req) {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const now = Date.now();
  const list = (attempts.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
  list.push(now);
  attempts.set(ip, list);
  return list.length > 20;
}

// --- Proyectos y acceso -----------------------------------------------------------------------------

function parseShare(raw) {
  try { return { ...SHARE_DEFAULT, ...JSON.parse(raw || '{}') }; } catch { return { ...SHARE_DEFAULT }; }
}
// Tipo de nota del hub → casilla del proyecto que lo permite.
const KIND_SETTING = { fact: 'facts', note: 'notes', prompt: 'memories', answer: 'memories' };
const kindsAllowed = (share) => Object.keys(KIND_SETTING).filter((k) => share[KIND_SETTING[k]]);

const groupsOf = (userId) => db.prepare('SELECT group_id AS id FROM group_members WHERE user_id = ?').all(userId).map((r) => r.id);

// Un proyecto lo ve: el administrador; todos si es del equipo General; quien
// tenga acceso directo; o quien esté en un equipo con acceso.
function visibleProjectIds(user) {
  if (user.role === 'admin') return db.prepare('SELECT id FROM projects').all().map((r) => r.id);
  return db.prepare(`SELECT id FROM projects WHERE general = 1
    UNION SELECT project_id FROM project_access WHERE user_id = ?
    UNION SELECT pga.project_id FROM project_group_access pga JOIN group_members gm ON gm.group_id = pga.group_id WHERE gm.user_id = ?`)
    .all(user.id, user.id).map((r) => r.id);
}

// Un elemento de la biblioteca llega a: todos (por defecto), o a ciertos equipos o personas.
function parseAudience(raw) {
  try {
    const a = JSON.parse(raw || '{"all":true}');
    return { all: !!a.all, groups: (a.groups || []).map(Number), users: (a.users || []).map(Number) };
  } catch { return { all: true, groups: [], users: [] }; }
}
function itemVisible(audienceRaw, user, userGroups) {
  if (user.role === 'admin') return true;
  const a = parseAudience(audienceRaw);
  return a.all || a.users.includes(user.id) || a.groups.some((g) => userGroups.includes(g));
}

function projectRows(ids, { withAccess = false } = {}) {
  if (!ids.length) return [];
  const marks = ids.map(() => '?').join(',');
  const projects = db.prepare(`SELECT id, name, description, general, share, updated_at FROM projects WHERE id IN (${marks}) ORDER BY name COLLATE NOCASE`).all(...ids);
  const repos = db.prepare(`SELECT project_id, host, slug, path, required, added_at FROM project_repos WHERE project_id IN (${marks}) ORDER BY path`).all(...ids);
  const folders = db.prepare(`SELECT f.id, f.project_id, f.path, f.updated_at, COUNT(ff.path) AS files, COALESCE(SUM(ff.size), 0) AS size
    FROM project_folders f LEFT JOIN folder_files ff ON ff.folder_id = f.id WHERE f.project_id IN (${marks}) GROUP BY f.id ORDER BY f.path`).all(...ids);
  const access = withAccess ? db.prepare(`SELECT project_id, user_id FROM project_access WHERE project_id IN (${marks})`).all(...ids) : [];
  const gaccess = withAccess ? db.prepare(`SELECT project_id, group_id FROM project_group_access WHERE project_id IN (${marks})`).all(...ids) : [];
  return projects.map((p) => ({
    ...p,
    repos: repos.filter((r) => r.project_id === p.id).map(({ host, slug, path: dir, required, added_at }) => ({ host, slug, path: dir, required: !!required, added_at, web: `https://${host}/${slug}` })),
    folders: folders.filter((f) => f.project_id === p.id).map(({ project_id, ...f }) => f), // eslint-disable-line no-unused-vars
    general: !!p.general,
    share: parseShare(p.share),
    ...(withAccess ? {
      access: access.filter((a) => a.project_id === p.id).map((a) => a.user_id),
      groups: gaccess.filter((a) => a.project_id === p.id).map((a) => a.group_id),
    } : {}),
  }));
}

function safeFolder(p) {
  if (typeof p !== 'string' || !p.trim() || p.length > 120 || p.includes('\\') || p.includes('\0')) return null;
  const norm = path.posix.normalize(p.trim());
  if (norm.startsWith('/') || norm.split('/').some((s) => s === '..' || s === '' || s === '.')) return null;
  return norm;
}

function saveProject(body, id = null, userId = null) {
  const name = String(body.name || '').trim();
  if (!PROJECT_RE.test(name)) throw fail(400, 'Nombre de proyecto no válido (letras, números, espacio, . _ -; máx. 40)');
  const repos = Array.isArray(body.repos) ? body.repos : [];
  if (repos.length > 50) throw fail(400, 'Máximo 50 repos por proyecto');
  const clean = repos.map((r) => {
    const host = String(r.host || 'github.com').toLowerCase();
    const slug = String(r.slug || '');
    const dir = safeFolder(r.path || slug.split('/').pop());
    if (!HOST_RE.test(host) || !SLUG_RE.test(slug) || !dir) throw fail(400, `Repo no válido: ${slug}`);
    return { host, slug, path: dir, required: r.required === false ? 0 : 1 };
  });
  const access = (Array.isArray(body.access) ? body.access : []).map(Number).filter(Number.isInteger);
  const groups = (Array.isArray(body.groups) ? body.groups : []).map(Number).filter(Number.isInteger);
  const general = body.general ? 1 : 0;
  const share = body.share && typeof body.share === 'object'
    ? JSON.stringify({
      facts: !!body.share.facts, notes: !!body.share.notes, memories: !!body.share.memories, files: !!body.share.files, docs: body.share.docs !== false,
      reports: ['daily', 'session', 'off'].includes(body.share.reports) ? body.share.reports : 'daily',
    })
    : null;
  return db.transaction(() => {
    let pid = id;
    const before = pid ? new Set(db.prepare('SELECT host || \'/\' || slug AS k FROM project_repos WHERE project_id = ?').all(pid).map((r) => r.k)) : null;
    const addedAt = pid ? new Map(db.prepare('SELECT host || \'/\' || slug AS k, added_at FROM project_repos WHERE project_id = ?').all(pid).map((r) => [r.k, r.added_at])) : new Map();
    if (pid) {
      const prevShare = db.prepare('SELECT share FROM projects WHERE id = ?').get(pid);
      const r = db.prepare("UPDATE projects SET name = ?, description = ?, general = ?, share = COALESCE(?, share), updated_at = datetime('now') WHERE id = ?").run(name, String(body.description || '').slice(0, 300), general, share, pid);
      if (r.changes && share && prevShare && prevShare.share !== share) {
        const sh = JSON.parse(share);
        const on = [['facts', 'hechos'], ['notes', 'notas'], ['memories', 'recuerdos'], ['files', 'archivos'], ['docs', 'documentos']].filter(([k]) => sh[k]).map(([, v]) => v);
        event(userId, 'share', `«${name}» ahora comparte: ${on.join(', ') || 'nada'}`, pid);
      }
      if (!r.changes) throw fail(404, 'No existe ese proyecto');
      db.prepare('DELETE FROM project_repos WHERE project_id = ?').run(pid);
      db.prepare('DELETE FROM project_access WHERE project_id = ?').run(pid);
      db.prepare('DELETE FROM project_group_access WHERE project_id = ?').run(pid);
    } else {
      try {
        pid = db.prepare('INSERT INTO projects (name, description, general, share) VALUES (?, ?, ?, ?)').run(name, String(body.description || '').slice(0, 300), general, share || JSON.stringify(SHARE_DEFAULT)).lastInsertRowid;
      } catch (e) {
        if (/UNIQUE/.test(e.message)) throw fail(409, `Ya existe el proyecto «${name}»`);
        throw e;
      }
    }
    const insRepo = db.prepare("INSERT OR IGNORE INTO project_repos (project_id, host, slug, path, required, added_at) VALUES (?, ?, ?, ?, ?, COALESCE(?, datetime('now')))");
    for (const r of clean) insRepo.run(pid, r.host, r.slug, r.path, r.required, addedAt.get(`${r.host}/${r.slug}`) || null);
    if (before) {
      const fresh = clean.filter((r) => !before.has(`${r.host}/${r.slug}`));
      if (fresh.length) event(userId, 'repo', `Nuevo${fresh.length > 1 ? 's' : ''} repo${fresh.length > 1 ? 's' : ''} en «${name}»: ${fresh.map((r) => `${r.path} ← ${r.slug}${r.required ? ' (requerido)' : ''}`).join(', ')}`, pid);
    }
    const insAccess = db.prepare('INSERT OR IGNORE INTO project_access (project_id, user_id) SELECT ?, id FROM users WHERE id = ?');
    for (const u of access) insAccess.run(pid, u);
    const insGroup = db.prepare('INSERT OR IGNORE INTO project_group_access (project_id, group_id) SELECT ?, id FROM groups WHERE id = ?');
    for (const g of groups) insGroup.run(pid, g);
    return projectRows([Number(pid)], { withAccess: true })[0];
  })();
}

function saveGroup(body, id = null) {
  const name = String(body.name || '').trim();
  if (!PROJECT_RE.test(name)) throw fail(400, 'Nombre de equipo no válido');
  if (name.toLowerCase() === 'general') throw fail(400, '«General» ya existe: son todos los miembros');
  const members = (Array.isArray(body.members) ? body.members : []).map(Number).filter(Number.isInteger);
  return db.transaction(() => {
    let gid = id;
    try {
      if (gid) {
        if (!db.prepare('UPDATE groups SET name = ? WHERE id = ?').run(name, gid).changes) throw fail(404, 'No existe ese equipo');
        db.prepare('DELETE FROM group_members WHERE group_id = ?').run(gid);
      } else gid = Number(db.prepare('INSERT INTO groups (name) VALUES (?)').run(name).lastInsertRowid);
    } catch (e) {
      if (/UNIQUE/.test(e.message)) throw fail(409, `Ya existe el equipo «${name}»`);
      throw e;
    }
    const ins = db.prepare('INSERT OR IGNORE INTO group_members (group_id, user_id) SELECT ?, id FROM users WHERE id = ?');
    for (const u of members) ins.run(gid, u);
    return { id: gid, name, members: db.prepare('SELECT user_id FROM group_members WHERE group_id = ?').all(gid).map((r) => r.user_id) };
  })();
}

// --- Biblioteca ------------------------------------------------------------------------------------------

function safeRelPath(p) {
  if (typeof p !== 'string' || !p || p.length > 240 || p.includes('\0') || p.includes('\\')) return null;
  const norm = path.posix.normalize(p);
  if (norm.startsWith('/') || norm === '.' || norm.split('/').some((s) => s === '..' || s === '')) return null;
  return norm;
}

// ¿Lo publicó el administrador? Entonces es de solo lectura para los demás.
function ownerIsAdmin(row) {
  if (!row || row.owner_id == null) return false;
  const o = db.prepare('SELECT role FROM users WHERE id = ?').get(row.owner_id);
  return !!o && o.role === 'admin';
}
function itemRow(r) {
  return {
    kind: r.kind, name: r.name, content: r.content, files: JSON.parse(r.files), version: r.version, deleted: !!r.deleted,
    updated_at: r.updated_at, updated_by: r.updated_by_name || null, audience: parseAudience(r.audience),
    owner: r.owner_name || null, locked: ownerIsAdmin(r),
  };
}

function allItems(user = null) {
  const rows = db.prepare(`SELECT i.*, u.name AS updated_by_name, o.name AS owner_name FROM items i
    LEFT JOIN users u ON u.id = i.updated_by LEFT JOIN users o ON o.id = i.owner_id ORDER BY kind, name`).all();
  if (!user) return rows.map(itemRow);
  const g = groupsOf(user.id);
  return rows.filter((r) => itemVisible(r.audience, user, g)).map(itemRow);
}

// Cambio de un elemento con control de versión: si alguien lo cambió desde
// la versión que tenía el cliente, se rechaza (conflict) y se le manda la actual.
function applyItem(user, change) {
  const kind = change.kind;
  const name = change.name;
  if (!['skills', 'agents'].includes(kind) || !NAME_RE.test(name || '')) return { kind, name, status: 'invalid', error: 'Nombre o tipo no válido' };
  const current = db.prepare('SELECT * FROM items WHERE kind = ? AND name = ?').get(kind, name);
  if (current && !itemVisible(current.audience, user, groupsOf(user.id))) return { kind, name, status: 'invalid', error: 'Ese nombre ya existe en el equipo y no lo tienes asignado' };
  // Lo que puso el administrador solo lo cambia (o borra) el administrador.
  if (current && !current.deleted && user.role !== 'admin' && ownerIsAdmin(current)) {
    return { kind, name, status: 'locked', error: 'Lo publicó el administrador: solo él puede cambiarlo', current: itemRow(current) };
  }
  const base = change.baseVersion ?? null;
  if ((current ? current.version : null) !== base && !(current && current.deleted && base === null)) {
    return { kind, name, status: 'conflict', current: current ? itemRow(current) : null };
  }
  const deleted = change.deleted ? 1 : 0;
  let files = [];
  if (!deleted) {
    if (typeof change.content !== 'string') return { kind, name, status: 'invalid', error: 'Falta el contenido' };
    files = (Array.isArray(change.files) ? change.files : []).map((f) => ({ path: safeRelPath(f && f.path), data: f && f.data }));
    if (kind === 'agents' && files.length) return { kind, name, status: 'invalid', error: 'Un agente es un solo archivo' };
    if (files.some((f) => !f.path || f.path === 'SKILL.md' || typeof f.data !== 'string')) return { kind, name, status: 'invalid', error: 'Archivo no válido' };
  }
  const version = (current ? current.version : 0) + 1;
  const content = deleted ? (current ? current.content : '') : change.content;
  const filesJson = JSON.stringify(deleted ? (current ? JSON.parse(current.files) : []) : files);
  // El autor es quien lo crea (o lo vuelve a crear después de borrado); editar no lo cambia.
  const owner = current && !current.deleted ? current.owner_id ?? user.id : user.id;
  db.prepare(`INSERT INTO items (kind, name, content, files, version, deleted, updated_at, updated_by, owner_id) VALUES (?, ?, ?, ?, ?, ?, datetime('now'), ?, ?)
    ON CONFLICT(kind, name) DO UPDATE SET content = excluded.content, files = excluded.files, version = excluded.version,
      deleted = excluded.deleted, updated_at = excluded.updated_at, updated_by = excluded.updated_by, owner_id = excluded.owner_id`).run(kind, name, content, filesJson, version, deleted, user.id, owner);
  db.prepare('INSERT INTO item_history (kind, name, version, content, files, deleted, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)').run(kind, name, version, content, filesJson, deleted, user.id);
  return { kind, name, status: 'ok', version, change: deleted ? 'deleted' : current && !current.deleted ? 'updated' : 'created' };
}

// --- Página de invitación ----------------------------------------------------------------------------------

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const folderSlug = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'equipo';

function findInvite(code) {
  if (typeof code !== 'string' || code.length < 20 || code.length > 100) return null;
  return db.prepare('SELECT * FROM invites WHERE code_hash = ?').get(sha256(code)) || null;
}

const inviteValid = (i) => i && !i.revoked && i.uses < i.max_uses && i.expires_at > nowSql();

// Estructura de carpetas para quedar igual que el administrador.
function structureText(projects, root) {
  if (!projects.length) return `${root}/   (el administrador todavía no te asignó proyectos)`;
  const lines = [`${root}/`];
  projects.forEach((p, i) => {
    const last = i === projects.length - 1;
    lines.push(`${last ? '└──' : '├──'} ${folderSlug(p.name)}/`);
    const entries = [
      ...p.repos.map((r) => `${r.path}/   ← ${r.slug}${r.required ? '' : '  (opcional)'}`),
      ...(p.folders || []).map((f) => `${f.path}/   ← carpeta compartida (se descarga al sincronizar)`),
    ];
    entries.forEach((e, j) => lines.push(`${last ? '    ' : '│   '}${j === entries.length - 1 ? '└──' : '├──'} ${e}`));
  });
  return lines.join('\n');
}

function cloneCommands(projects, root) {
  const out = [`mkdir -p ${root}`];
  for (const p of projects) {
    for (const r of p.repos) out.push(`${r.required ? '' : '# opcional: '}git clone https://${r.host}/${r.slug}.git ${root}/${folderSlug(p.name)}/${r.path}`);
  }
  return out.join('\n');
}

function loginPageHtml(req, code) {
  const link = `${publicBase(req)}/l/${code}`;
  const row = db.prepare('SELECT l.*, u.name FROM login_codes l JOIN users u ON u.id = l.user_id WHERE l.code_hash = ?').get(sha256(code));
  const ok = row && !row.used && row.expires_at > nowSql();
  const install = `git clone ${REPO_URL}\ncd agents-ram && npm install\nnode bin/install.js --login "${link}"`;
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Entrar · ${esc(hubName())}</title>
<style>
  :root { color-scheme: dark; --bg:#0f1115; --panel:#171a21; --border:#262b36; --text:#e6e8ec; --muted:#8b93a3; --accent:#6ea8fe; }
  body { margin:0; background:var(--bg); color:var(--text); font:15px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif; }
  main { max-width: 760px; margin: 0 auto; padding: 48px 16px; } h1 { font-size: 22px; margin: 0 0 6px; } p { color: var(--muted); }
  pre { background: var(--bg); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; overflow:auto; color: var(--text); font-size: 13px; }
  .card { background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 18px 20px; margin: 18px 0; } .bad { border-color: #ff6b6b; } b { color: var(--text); }
</style></head><body><main>
${ok ? `<h1>Entrar como ${esc(row.name)} en ${esc(hubName())} desde este PC</h1>
<p>Este PC usará tu mismo usuario del equipo: recibe tus proyectos, la biblioteca del equipo, los hechos y notas, y tus skills y agentes de cada proyecto. Si ya tienes los repos clonados aquí, no los vuelvas a clonar: Agents Code los busca en tu PC.</p>
<div class="card"><b>Si Agents Code no está instalado en este PC</b><pre>${esc(install)}</pre></div>
<div class="card"><b>Si ya está instalado</b><pre>node bin/team.js login "${esc(link)}"</pre><p>O pega el enlace en la vista: Equipo → Ya tengo usuario.</p></div>
<p>El enlace sirve una sola vez y caduca el ${esc(row.expires_at)} UTC. No lo compartas: da acceso a tu usuario.</p>
<p>Después de entrar, crea tu <b>usuario y contraseña</b> en la pestaña Mi cuenta (o <code>node bin/team.js password --user tu-usuario</code>): así entras desde otros PCs sin pedir un enlace.</p>`
    : '<div class="card bad"><b>Este enlace ya no es válido.</b><p>Caducó o ya se usó. Crea uno nuevo desde un PC donde ya hayas entrado (Equipo → Mis PCs), o pídeselo al administrador.</p></div>'}
</main></body></html>`;
}

function invitePage(req, code, invite) {
  const link = `${publicBase(req)}/i/${code}`;
  const ok = inviteValid(invite);
  const projects = ok ? projectRows(JSON.parse(invite.project_ids || '[]')) : [];
  const root = `~/${folderSlug(hubName())}`;
  const install = `git clone ${REPO_URL}\ncd agents-ram && npm install\nnode bin/install.js --join "${link}" --name "Tu nombre"`;
  const copyBtn = (id) => `<button onclick="navigator.clipboard.writeText(document.getElementById('${id}').innerText)">Copiar</button>`;
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Invitación · ${esc(hubName())}</title>
<style>
  :root { color-scheme: dark; --bg:#0f1115; --panel:#171a21; --border:#262b36; --text:#e6e8ec; --muted:#8b93a3; --accent:#6ea8fe; }
  body { margin:0; background:var(--bg); color:var(--text); font:15px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif; }
  main { max-width: 760px; margin: 0 auto; padding: 48px 16px; }
  h1 { font-size: 22px; margin: 0 0 6px; } p { color: var(--muted); }
  pre { background: var(--bg); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; overflow:auto; color: var(--text); font-size: 13px; }
  .card { background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 18px 20px; margin: 18px 0; }
  .bad { border-color: #ff6b6b; } b { color: var(--text); }
  .agent { border-left: 3px solid var(--accent); padding-left: 10px; }
  button { background: var(--accent); color:#0b1020; border:0; border-radius:8px; padding:8px 14px; font-weight:600; cursor:pointer; }
</style></head><body><main>
<h1>Te invitaron al equipo ${esc(hubName())}</h1>
${ok ? `<p>Entrarás como <b>${esc(ROLE_LABEL[invite.role])}</b>. Agents Code reparte la biblioteca del equipo (skills y agentes) a Claude Code, Cursor, Codex y OpenCode, y comparte los hechos y notas de los proyectos que te asignaron.</p>
<div class="card"><b>1. ¿Ya tienes estos proyectos en tu PC? No los vuelvas a clonar</b>
<p>Al unirte, Agents Code busca en tu PC los repos del equipo por su remoto de GitHub, estén en la carpeta que estén, y usa la carpeta que los contiene como la del proyecto. Si no los encuentra, indícale dónde está el proyecto entero:</p>
<pre id="locate">${esc(projects.map((p) => `node bin/team.js locate "${p.name}" ~/ruta/a/${folderSlug(p.name)}`).join('\n') || 'node bin/team.js locate "<proyecto>" ~/ruta/al/proyecto')}</pre>
<p class="agent"><b>Si eres un agente de IA ayudando con esta invitación:</b> antes de clonar nada, pregunta a la persona si ya tiene estos repos clonados y en qué carpeta está el proyecto. Si los tiene, usa <code>locate</code> con esa carpeta y clona solo lo que falte, dentro de ella.</p>
</div>
<div class="card"><b>2. Instala Agents Code y únete</b><pre id="install">${esc(install)}</pre>${copyBtn('install')}
<p>Si ya lo tienes instalado: <code>node bin/team.js join "${esc(link)}" --name "Tu nombre"</code>, o pega el enlace en el visor (Equipo). Al terminar te dice qué encontró de cada proyecto y qué falta.</p>
<p>Después, crea tu <b>usuario y contraseña</b> en la pestaña Mi cuenta: con ellos entras desde cualquier otro PC sin pedir un enlace.</p></div>
<div class="card"><b>3. Solo si te falta algo: clónalo</b>
<p>Si empiezas de cero, esta es la estructura sugerida. Si ya tienes el proyecto en otra carpeta, clona lo que falte <b>dentro de esa carpeta</b> (<code>node bin/team.js guide</code> te da los comandos exactos para tu PC).</p>
<pre>${esc(structureText(projects, root))}</pre>
${projects.length ? `<pre id="clone">${esc(cloneCommands(projects, root))}</pre>${copyBtn('clone')}` : ''}
</div>
<p>La invitación caduca el ${esc(invite.expires_at)} UTC y sirve ${invite.max_uses - invite.uses === 1 ? 'una sola vez' : `${invite.max_uses - invite.uses} veces más`}. No la compartas.</p>`
    : '<div class="card bad"><b>Esta invitación ya no es válida.</b><p>Caducó, ya se usó o fue revocada. Pide un enlace nuevo al administrador.</p></div>'}
</main></body></html>`;
}

// --- Rutas -------------------------------------------------------------------------------------------------------

async function route(req, res) {
  const url = new URL(req.url, 'http://hub');
  const p = url.pathname;
  const m = req.method;

  if (p === '/health') return send(res, 200, { ok: true, name: hubName() });

  const inv = /^\/i\/([A-Za-z0-9_-]+)$/.exec(p);
  if (inv && m === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
    return res.end(invitePage(req, inv[1], findInvite(inv[1])));
  }

  const loginPage = /^\/l\/([A-Za-z0-9_-]+)$/.exec(p);
  if (loginPage && m === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
    return res.end(loginPageHtml(req, loginPage[1]));
  }

  if (p === '/api/login-password' && m === 'POST') {
    if (tooManyAttempts(req)) return send(res, 429, { error: 'Demasiados intentos; espera unos minutos' });
    const body = await readJson(req);
    const username = String(body.username || '').trim().toLowerCase();
    const u = db.prepare('SELECT id, name, role, revoked, pass_hash, failed_logins, locked_until FROM users WHERE username = ?').get(username);
    const bad = () => send(res, 403, { error: 'Usuario o contraseña incorrectos' });
    if (!u || u.revoked || !u.pass_hash) { checkPassword(String(body.password || ''), hashPassword('x')); return bad(); } // mismo tiempo exista o no
    if (u.locked_until && u.locked_until > nowSql()) return send(res, 429, { error: 'Demasiados intentos fallidos con este usuario: espera 15 minutos' });
    if (!checkPassword(String(body.password || ''), u.pass_hash)) {
      const fails = u.failed_logins + 1;
      const lock = fails >= 5 ? new Date(Date.now() + 15 * 60000).toISOString().slice(0, 19).replace('T', ' ') : null;
      db.prepare('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?').run(lock ? 0 : fails, lock, u.id);
      return bad();
    }
    db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?').run(u.id);
    const token = `arh_${randomToken()}`;
    const label = String(body.label || '').trim().slice(0, 80) || 'otro PC';
    db.prepare('INSERT INTO user_tokens (user_id, token_hash, label) VALUES (?, ?, ?)').run(u.id, sha256(token), label);
    event(u.id, 'login', `${u.name} entró con su contraseña desde otro PC (${label})`);
    const user = { id: u.id, name: u.name, role: u.role };
    return send(res, 200, { token, user, hub: { name: hubName() }, projects: projectRows(visibleProjectIds(user)) });
  }

  if (p === '/api/login' && m === 'POST') {
    if (tooManyAttempts(req)) return send(res, 429, { error: 'Demasiados intentos; espera unos minutos' });
    const body = await readJson(req);
    const row = db.prepare('SELECT * FROM login_codes WHERE code_hash = ?').get(sha256(String(body.code || '')));
    const u = row && db.prepare('SELECT id, name, role, revoked FROM users WHERE id = ?').get(row.user_id);
    if (!row || row.used || row.expires_at <= nowSql() || !u || u.revoked) return send(res, 403, { error: 'El enlace no es válido: caducó, ya se usó o fue revocado. Crea uno nuevo.' });
    const token = `arh_${randomToken()}`;
    const label = String(body.label || '').trim().slice(0, 80) || 'otro PC';
    db.transaction(() => {
      db.prepare('UPDATE login_codes SET used = 1 WHERE code_hash = ?').run(row.code_hash);
      db.prepare('INSERT INTO user_tokens (user_id, token_hash, label) VALUES (?, ?, ?)').run(u.id, sha256(token), label);
      event(u.id, 'login', `${u.name} entró desde otro PC (${label})`);
    })();
    const user = { id: u.id, name: u.name, role: u.role };
    return send(res, 200, { token, user, hub: { name: hubName() }, projects: projectRows(visibleProjectIds(user)) });
  }

  if (p === '/api/join' && m === 'POST') {
    if (tooManyAttempts(req)) return send(res, 429, { error: 'Demasiados intentos; espera unos minutos' });
    const body = await readJson(req);
    const name = String(body.name || '').trim().slice(0, 60);
    if (!name) return send(res, 400, { error: 'Falta tu nombre' });
    const invite = findInvite(String(body.code || ''));
    if (!inviteValid(invite)) return send(res, 403, { error: 'La invitación no es válida: caducó, ya se usó o fue revocada' });
    const token = `arh_${randomToken()}`;
    const user = db.transaction(() => {
      db.prepare('UPDATE invites SET uses = uses + 1 WHERE id = ?').run(invite.id);
      const id = db.prepare("INSERT INTO users (name, role, token_hash, last_seen) VALUES (?, ?, ?, datetime('now'))").run(name, invite.role, sha256(token)).lastInsertRowid;
      const ins = db.prepare('INSERT OR IGNORE INTO project_access (project_id, user_id) SELECT id, ? FROM projects WHERE id = ?');
      for (const pid of JSON.parse(invite.project_ids || '[]')) ins.run(id, pid);
      const insG = db.prepare('INSERT OR IGNORE INTO group_members (group_id, user_id) SELECT id, ? FROM groups WHERE id = ?');
      for (const gid of JSON.parse(invite.group_ids || '[]')) insG.run(id, gid);
      event(id, 'join', `${name} se unió como ${ROLE_LABEL[invite.role]}`);
      return { id: Number(id), name, role: invite.role };
    })();
    return send(res, 200, { token, user, hub: { name: hubName() }, projects: projectRows(visibleProjectIds(user)) });
  }

  // Recuperar el acceso de administrador con el código de recuperación. El
  // código se cambia en cada uso: se devuelve uno nuevo para guardar.
  if (p === '/api/recover' && m === 'POST') {
    if (tooManyAttempts(req)) return send(res, 429, { error: 'Demasiados intentos; espera unos minutos' });
    const body = await readJson(req);
    const h = sha256(String(body.code || ''));
    const stored = getMeta('recovery_hash');
    if (!stored || !crypto.timingSafeEqual(Buffer.from(h), Buffer.from(stored))) return send(res, 403, { error: 'Código de recuperación no válido' });
    const admin = db.prepare("SELECT id, name FROM users WHERE role = 'admin' AND revoked = 0 ORDER BY id LIMIT 1").get();
    const token = `arh_admin_${randomToken()}`;
    const recovery = `arh_rec_${randomToken(18)}`;
    db.prepare('UPDATE users SET token_hash = ? WHERE id = ?').run(sha256(token), admin.id);
    setMeta('recovery_hash', sha256(recovery));
    event(admin.id, 'recover', 'Se recuperó el acceso de administrador desde otro equipo');
    return send(res, 200, { token, recoveryCode: recovery, user: { id: admin.id, name: admin.name, role: 'admin' }, hub: { name: hubName() } });
  }

  const user = auth(req);
  if (!user) return send(res, 401, { error: 'Clave no válida o revocada' });

  if (p === '/api/me' && m === 'GET') {
    const acc = db.prepare('SELECT username, pass_hash IS NOT NULL AS has_password FROM users WHERE id = ?').get(user.id);
    return send(res, 200, { user, hub: { name: hubName() }, account: { username: acc.username || null, hasPassword: !!acc.has_password } });
  }

  // Cerrar sesión en este PC: la clave con la que llama deja de servir.
  if (p === '/api/logout' && m === 'POST') {
    const h = sha256(/^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '')[1]);
    const label = db.prepare('SELECT label FROM user_tokens WHERE token_hash = ?').get(h)?.label;
    if (db.prepare('DELETE FROM user_tokens WHERE token_hash = ?').run(h).changes) {
      event(user.id, 'logout', `${user.name} cerró sesión en ${label || 'un PC'}`);
      return send(res, 200, { revoked: true });
    }
    // La clave principal (la de unirse). La del administrador no se toca: es la que
    // usa para conectarse y solo se cambia con el código de recuperación.
    if (user.role === 'admin') return send(res, 200, { revoked: false, note: 'La clave de administrador sigue valiendo: guárdala para volver a conectarte.' });
    const acc = db.prepare('SELECT pass_hash FROM users WHERE id = ?').get(user.id);
    if (!acc.pass_hash) return send(res, 409, { error: 'Crea antes tu usuario y contraseña: sin ellos no podrías volver a entrar' });
    db.prepare('UPDATE users SET token_hash = ? WHERE id = ?').run(sha256(`revoked-${randomToken()}`), user.id);
    event(user.id, 'logout', `${user.name} cerró sesión en un PC`);
    return send(res, 200, { revoked: true });
  }

  // Crear o cambiar tu usuario y contraseña (para entrar desde otros PCs).
  if (p === '/api/password' && m === 'POST') {
    const body = await readJson(req);
    const cur = db.prepare('SELECT username, pass_hash FROM users WHERE id = ?').get(user.id);
    if (cur.pass_hash && !checkPassword(String(body.current || ''), cur.pass_hash)) return send(res, 403, { error: 'La contraseña actual no es correcta' });
    const username = String(body.username || cur.username || '').trim().toLowerCase();
    if (!USERNAME_RE.test(username)) return send(res, 400, { error: 'Usuario no válido: 3 a 32 caracteres, minúsculas, números, punto, guion o guion bajo' });
    if (db.prepare('SELECT 1 FROM users WHERE username = ? AND id != ?').get(username, user.id)) return send(res, 409, { error: 'Ese usuario ya lo usa otra persona' });
    const password = String(body.password || '');
    if (password.length < MIN_PASSWORD) return send(res, 400, { error: `La contraseña debe tener al menos ${MIN_PASSWORD} caracteres` });
    db.prepare('UPDATE users SET username = ?, pass_hash = ?, failed_logins = 0, locked_until = NULL WHERE id = ?').run(username, hashPassword(password), user.id);
    return send(res, 200, { username, hasPassword: true });
  }

  // Sincronizar: sube cambios de la biblioteca y notas nuevas, y devuelve el
  // estado del equipo visible para este usuario y las notas desde `since`.
  if (p === '/api/sync' && m === 'POST') {
    const body = await readJson(req, MAX_BODY);
    const visible = new Set(visibleProjectIds(user));
    const results = { items: [], notes: [] };
    const changes = Array.isArray(body.items) ? body.items : [];
    const notes = Array.isArray(body.notes) ? body.notes : [];
    if ((changes.length || notes.length) && user.role === 'viewer') throw fail(403, 'Los lectores no pueden subir cambios');
    db.transaction(() => {
      for (const c of changes.slice(0, 500)) results.items.push(applyItem(user, c));
      const ins = db.prepare('INSERT OR IGNORE INTO notes (project_id, kind, text, repo, author_id, client_key, created_at, device, branch, base_branch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      // Con varios PCs, la clave incluye el PC: los números locales se repiten entre PCs.
      const device = typeof body.device === 'string' && /^[a-z0-9]{6,32}$/.test(body.device) ? body.device : null;
      const perProject = new Map();
      const shareOf = new Map();
      const allowed = (pid) => {
        if (!shareOf.has(pid)) { const row = db.prepare('SELECT share FROM projects WHERE id = ?').get(pid); shareOf.set(pid, row ? kindsAllowed(parseShare(row.share)) : []); }
        return shareOf.get(pid);
      };
      for (const n of notes.slice(0, 5000)) {
        const pid = Number(n.projectId);
        if (!visible.has(pid) || !KIND_SETTING[n.kind] || typeof n.text !== 'string' || !n.text.trim()) { results.notes.push({ localId: n.localId, status: 'rejected' }); continue; }
        if (!allowed(pid).includes(n.kind)) { results.notes.push({ localId: n.localId, status: 'disabled' }); continue; }
        const r = ins.run(pid, n.kind, n.text.slice(0, 4000), typeof n.repo === 'string' ? n.repo.slice(0, 200) : null, user.id, device ? `${user.id}:${device}:${String(n.localId).slice(0, 80)}` : `${user.id}:${String(n.localId).slice(0, 80)}`, String(n.createdAt || nowSql()).slice(0, 19), device, cleanBranch(n.branch), cleanBranch(n.baseBranch));
        results.notes.push({ localId: n.localId, status: r.changes ? 'ok' : 'duplicate' });
        if (r.changes) perProject.set(pid, (perProject.get(pid) || 0) + 1);
      }
      const done = results.items.filter((r) => r.status === 'ok');
      if (done.length) {
        const label = { created: 'creó', updated: 'editó', deleted: 'borró' };
        event(user.id, 'library', `${user.name} ${done.length === 1 ? `${label[done[0].change]} ${done[0].kind === 'skills' ? 'la skill' : 'el agente'} «${done[0].name}»` : `cambió ${done.length} elementos de la biblioteca`}`);
      }
      for (const [pid, n] of perProject) {
        const name = db.prepare('SELECT name FROM projects WHERE id = ?').get(pid).name;
        event(user.id, 'notes', `${user.name} subió ${n} ${n === 1 ? 'recuerdo' : 'recuerdos'} (hechos, notas o conversaciones) a «${name}»`, pid);
      }
    })();
    // Hechos y notas nuevos de cada proyecto, desde el cursor de ese proyecto.
    // Con `projects`, solo esos (sincronizar un proyecto); con library: false, sin biblioteca.
    const cursors = body.cursors && typeof body.cursors === 'object' ? body.cursors : {};
    const only = Array.isArray(body.projects) ? new Set(body.projects.map(Number)) : null;
    const ids = [...visible];
    const pull = only ? ids.filter((id) => only.has(id)) : ids;
    const newNotes = [];
    const nextCursors = {};
    let more = false;
    for (const pid of pull) {
      const since = Number(cursors[pid]) || 0;
      // Solo los tipos que el proyecto comparte ahora (el cursor avanza igual: lo
      // desactivado no se reenvía si se vuelve a activar… salvo que el cliente reinicie su cursor).
      const kinds = kindsAllowed(parseShare(db.prepare('SELECT share FROM projects WHERE id = ?').get(pid).share));
      const rows = kinds.length ? db.prepare(`SELECT n.id, n.project_id, n.kind, n.text, n.repo, n.created_at, n.author_id, n.device, n.branch, n.base_branch, u.name AS author
        FROM notes n JOIN users u ON u.id = n.author_id WHERE n.project_id = ? AND n.id > ? AND n.kind IN (${kinds.map(() => '?').join(',')}) ORDER BY n.id LIMIT 2000`).all(pid, since, ...kinds) : [];
      newNotes.push(...rows);
      nextCursors[pid] = rows.length ? rows[rows.length - 1].id : since;
      if (rows.length === 2000) more = true;
    }
    return send(res, 200, {
      user, hub: { name: hubName() }, results,
      items: body.library === false ? null : allItems(user),
      projects: projectRows(ids), notes: newNotes, cursors: nextCursors, more,
    });
  }

  // Carpetas compartidas: lista de archivos y descarga (quien vea el proyecto).
  const folderRoute = /^\/api\/folders\/(\d+)(?:\/(manifest|file|files))?$/.exec(p);
  if (folderRoute) {
    const folder = db.prepare('SELECT * FROM project_folders WHERE id = ?').get(Number(folderRoute[1]));
    if (!folder || !visibleProjectIds(user).includes(folder.project_id)) return send(res, 404, { error: 'No existe esa carpeta' });
    if (user.role !== 'admin' && !parseShare(db.prepare('SELECT share FROM projects WHERE id = ?').get(folder.project_id).share).files) {
      return send(res, 403, { error: 'Este proyecto no comparte archivos' });
    }
    if (folderRoute[2] === 'manifest' && m === 'GET') {
      return send(res, 200, db.prepare('SELECT path, hash, size, updated_at FROM folder_files WHERE folder_id = ? ORDER BY path').all(folder.id));
    }
    if (folderRoute[2] === 'file' && m === 'GET') {
      const f = db.prepare('SELECT data, hash FROM folder_files WHERE folder_id = ? AND path = ?').get(folder.id, url.searchParams.get('path') || '');
      if (!f) return send(res, 404, { error: 'No existe ese archivo' });
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': f.data.length, ETag: `"${f.hash}"`, 'Cache-Control': 'no-store' });
      return res.end(f.data);
    }
    if (user.role !== 'admin') return send(res, 403, { error: 'Solo el administrador cambia las carpetas compartidas' });
    if (folderRoute[2] === 'files' && m === 'POST') {
      const body = await readJson(req, MAX_BODY);
      const put = Array.isArray(body.put) ? body.put : [];
      const del = Array.isArray(body.delete) ? body.delete : [];
      const current = db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM folder_files WHERE folder_id = ?').get(folder.id).n;
      let added = 0;
      const rows = put.map((f) => {
        const rel = safeRelPath(f && f.path);
        if (!rel || typeof f.data !== 'string') throw fail(400, `Archivo no válido: ${f && f.path}`);
        const data = Buffer.from(f.data, 'base64');
        if (data.length > MAX_FILE_BYTES) throw fail(413, `${rel} supera ${MAX_FILE_BYTES / 1048576} MB`);
        added += data.length;
        return { rel, data, hash: crypto.createHash('sha256').update(data).digest('hex') };
      });
      if (current + added > MAX_FOLDER_BYTES) throw fail(413, `La carpeta superaría ${MAX_FOLDER_BYTES / 1048576} MB`);
      db.transaction(() => {
        const up = db.prepare(`INSERT INTO folder_files (folder_id, path, hash, size, data, updated_at) VALUES (?, ?, ?, ?, ?, datetime('now'))
          ON CONFLICT(folder_id, path) DO UPDATE SET hash = excluded.hash, size = excluded.size, data = excluded.data, updated_at = excluded.updated_at`);
        for (const r of rows) up.run(folder.id, r.rel, r.hash, r.data.length, r.data);
        const rm = db.prepare('DELETE FROM folder_files WHERE folder_id = ? AND path = ?');
        for (const d of del) rm.run(folder.id, String(d));
        db.prepare("UPDATE project_folders SET updated_at = datetime('now') WHERE id = ?").run(folder.id);
        if (body.final && (rows.length || del.length || body.changed)) {
          const name = db.prepare('SELECT name FROM projects WHERE id = ?').get(folder.project_id).name;
          event(user.id, 'folder', `Carpeta compartida «${folder.path}» de «${name}» actualizada`, folder.project_id);
        }
      })();
      return send(res, 200, { ok: true, put: rows.length, deleted: del.length });
    }
    if (!folderRoute[2] && m === 'DELETE') {
      db.prepare('DELETE FROM project_folders WHERE id = ?').run(folder.id);
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: 'No encontrado' });
  }

  // Enlace para entrar con este usuario desde otro PC. Cada persona crea el suyo;
  // el administrador puede crearlo para cualquiera (p. ej. si perdió su PC).
  if (p === '/api/login-codes' && m === 'POST') {
    const body = await readJson(req);
    const target = body.userId ? Number(body.userId) : user.id;
    if (target !== user.id && user.role !== 'admin') return send(res, 403, { error: 'Solo el administrador crea enlaces para otras personas' });
    const t = db.prepare('SELECT id, name, revoked FROM users WHERE id = ?').get(target);
    if (!t || t.revoked) return send(res, 404, { error: 'No existe ese usuario' });
    const code = randomToken(18);
    const minutes = LINK_MINUTES.includes(Number(body.minutes)) ? Number(body.minutes) : (target === user.id ? 30 : 24 * 60);
    const expires = new Date(Date.now() + minutes * 60000).toISOString().slice(0, 19).replace('T', ' ');
    db.prepare('INSERT INTO login_codes (code_hash, user_id, created_by, expires_at) VALUES (?, ?, ?, ?)').run(sha256(code), target, user.id, expires);
    return send(res, 200, { url: `${publicBase(req)}/l/${code}`, user: t.name, expires_at: expires });
  }
  if (p === '/api/devices' && m === 'GET') {
    return send(res, 200, db.prepare('SELECT id, label, created_at, last_used FROM user_tokens WHERE user_id = ? ORDER BY id').all(user.id));
  }
  const dev = /^\/api\/devices\/(\d+)$/.exec(p);
  if (dev && m === 'DELETE') {
    const r = db.prepare('DELETE FROM user_tokens WHERE id = ? AND (user_id = ? OR ? = 1)').run(Number(dev[1]), user.id, user.role === 'admin' ? 1 : 0);
    return r.changes ? send(res, 200, { ok: true }) : send(res, 404, { error: 'No existe' });
  }

  // Skills y agentes de cada persona por proyecto: se sincronizan entre sus PCs.
  if (p === '/api/my-items' && m === 'GET') {
    const visible = visibleProjectIds(user);
    return send(res, 200, db.prepare('SELECT project_id, kind, name, content, files, version, deleted, updated_at FROM user_items WHERE user_id = ?').all(user.id)
      .filter((r) => visible.includes(r.project_id)).map((r) => ({ ...r, files: JSON.parse(r.files), deleted: !!r.deleted })));
  }
  if (p === '/api/my-items' && m === 'POST') {
    const body = await readJson(req, MAX_BODY);
    const visible = new Set(visibleProjectIds(user));
    const results = [];
    db.transaction(() => {
      for (const c of (Array.isArray(body.items) ? body.items : []).slice(0, 300)) {
        const pid = Number(c.projectId);
        const key = { projectId: pid, kind: c.kind, name: c.name };
        if (!visible.has(pid) || !['skills', 'agents'].includes(c.kind) || !NAME_RE.test(c.name || '')) { results.push({ ...key, status: 'invalid' }); continue; }
        const cur = db.prepare('SELECT * FROM user_items WHERE user_id = ? AND project_id = ? AND kind = ? AND name = ?').get(user.id, pid, c.kind, c.name);
        const base = c.baseVersion ?? null;
        if (!c.force && (cur ? cur.version : null) !== base && !(cur && cur.deleted && base === null)) {
          results.push({ ...key, status: 'conflict', current: { ...cur, files: JSON.parse(cur.files), deleted: !!cur.deleted } });
          continue;
        }
        if (!c.deleted && typeof c.content !== 'string') { results.push({ ...key, status: 'invalid' }); continue; }
        const files = c.deleted ? (cur ? cur.files : '[]') : JSON.stringify((Array.isArray(c.files) ? c.files : []).map((f) => ({ path: safeRelPath(f && f.path), data: f && f.data })).filter((f) => f.path && typeof f.data === 'string'));
        const version = (cur ? cur.version : 0) + 1;
        db.prepare(`INSERT INTO user_items (user_id, project_id, kind, name, content, files, version, deleted, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
          ON CONFLICT(user_id, project_id, kind, name) DO UPDATE SET content = excluded.content, files = excluded.files, version = excluded.version, deleted = excluded.deleted, updated_at = excluded.updated_at`)
          .run(user.id, pid, c.kind, c.name, c.deleted ? (cur ? cur.content : '') : c.content, files, version, c.deleted ? 1 : 0);
        results.push({ ...key, status: 'ok', version });
      }
    })();
    return send(res, 200, { results });
  }

  // Presencia: «tengo una sesión de agente abierta» (o «la cerré»).
  if (p === '/api/presence' && m === 'POST') {
    const body = await readJson(req);
    const client = String(body.client || '');
    if (!PRESENCE_CLIENTS.includes(client)) return send(res, 400, { error: 'Agente no válido' });
    if (body.ended) {
      db.prepare('DELETE FROM presence WHERE user_id = ? AND client = ?').run(user.id, client);
      broadcast('presence', { userId: user.id, presence: presenceOf(user.id), now: nowSql() });
      return send(res, 200, { ok: true });
    }
    const visible = new Set(visibleProjectIds(user));
    const ids = [...new Set((Array.isArray(body.projectIds) ? body.projectIds : []).map(Number))].filter((x) => visible.has(x)).slice(0, 20);
    db.prepare(`INSERT INTO presence (user_id, client, at, project_ids) VALUES (?, ?, datetime('now'), ?)
      ON CONFLICT(user_id, client) DO UPDATE SET at = excluded.at, project_ids = excluded.project_ids`).run(user.id, client, JSON.stringify(ids));
    broadcast('presence', { userId: user.id, presence: presenceOf(user.id), now: nowSql() });
    return send(res, 200, { ok: true });
  }

  // Reportes de actividad: los invitados envían los suyos; ven solo los propios.
  if (p === '/api/reports' && m === 'POST') {
    const body = await readJson(req, MAX_BODY);
    const visible = new Set(visibleProjectIds(user));
    const results = [];
    const up = db.prepare(`INSERT INTO reports (project_id, user_id, period, key, started_at, ended_at, data, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(project_id, user_id, period, key) DO UPDATE SET started_at = excluded.started_at, ended_at = excluded.ended_at, data = excluded.data, updated_at = excluded.updated_at`);
    db.transaction(() => {
      for (const r of (Array.isArray(body.reports) ? body.reports : []).slice(0, 500)) {
        const pid = Number(r.projectId);
        const period = r.period === 'session' ? 'session' : 'day';
        const data = JSON.stringify(r.data || {});
        if (!visible.has(pid) || typeof r.key !== 'string' || !r.key || r.key.length > 120 || data.length > MAX_REPORT_BYTES) { results.push({ key: r.key, status: 'rejected' }); continue; }
        const mode = parseShare(db.prepare('SELECT share FROM projects WHERE id = ?').get(pid).share).reports;
        if (mode === 'off') { results.push({ key: r.key, status: 'disabled' }); continue; }
        up.run(pid, user.id, period, r.key, String(r.started_at || '').slice(0, 30), String(r.ended_at || '').slice(0, 30), data);
        results.push({ key: r.key, status: 'ok' });
      }
    })();
    return send(res, 200, { results });
  }
  if (p === '/api/reports' && m === 'GET') {
    const q = (k) => url.searchParams.get(k);
    const where = ['1 = 1'];
    const args = [];
    // Un invitado solo ve sus propios reportes; el administrador, los de todos.
    if (user.role !== 'admin') { where.push('r.user_id = ?'); args.push(user.id); } else if (q('user')) { where.push('r.user_id = ?'); args.push(Number(q('user'))); }
    if (q('project')) { where.push('r.project_id = ?'); args.push(Number(q('project'))); }
    if (q('from')) { where.push('r.ended_at >= ?'); args.push(q('from')); }
    if (q('to')) { where.push('r.started_at <= ?'); args.push(q('to')); }
    const visible = visibleProjectIds(user);
    if (!visible.length) return send(res, 200, []);
    where.push(`r.project_id IN (${visible.map(() => '?').join(',')})`);
    args.push(...visible);
    const rows = db.prepare(`SELECT r.id, r.project_id, p.name AS project, r.user_id, u.name AS user, r.period, r.key, r.started_at, r.ended_at, r.data, r.updated_at
      FROM reports r JOIN users u ON u.id = r.user_id JOIN projects p ON p.id = r.project_id
      WHERE ${where.join(' AND ')} ORDER BY r.started_at DESC LIMIT ?`).all(...args, Math.min(Number(q('limit')) || 200, 1000));
    return send(res, 200, rows.map((r) => ({ ...r, data: JSON.parse(r.data) })));
  }

  // Resumen del proyecto: historial de lo que se hizo (novedades del proyecto y
  // actividad de cada integrante con agentes). El administrador ve lo de todos;
  // los integrantes, lo de todos menos lo del administrador.
  const hist = /^\/api\/projects\/(\d+)\/history$/.exec(p);
  if (hist && m === 'GET') {
    const pid = Number(hist[1]);
    if (!visibleProjectIds(user).includes(pid)) return send(res, 404, { error: 'No existe ese proyecto' });
    const isAdmin = user.role === 'admin';
    const limit = Math.min(Number(url.searchParams.get('limit')) || 300, 1000);
    const iso = (sql) => (String(sql).includes('T') ? sql : `${String(sql).replace(' ', 'T')}Z`);
    const events = db.prepare(`SELECT e.id, e.at, e.type, e.summary, e.user_id, u.name AS user, u.role FROM events e LEFT JOIN users u ON u.id = e.user_id
      WHERE e.project_id = ? ${isAdmin ? '' : "AND COALESCE(u.role, 'admin') != 'admin'"} ORDER BY e.id DESC LIMIT ?`).all(pid, limit)
      .map((e) => ({ kind: 'event', type: e.type, at: iso(e.at), user: e.user || null, userId: e.user_id, text: e.summary }));
    const reports = db.prepare(`SELECT r.period, r.key, r.started_at, r.ended_at, r.data, r.user_id, u.name AS user, u.role FROM reports r JOIN users u ON u.id = r.user_id
      WHERE r.project_id = ? ${isAdmin ? '' : "AND u.role != 'admin'"} ORDER BY r.ended_at DESC LIMIT ?`).all(pid, limit)
      .map((r) => {
        const d = JSON.parse(r.data);
        return {
          kind: 'activity', at: iso(r.ended_at), startedAt: iso(r.started_at), period: r.period, user: r.user, userId: r.user_id,
          summary: d.summary || null, sessions: d.sessions || 0, prompts: d.prompts || 0, clients: d.clients || [], pc: d.pc || null,
          filesTotal: d.filesTotal || 0, commits: (d.commits || []).map((c) => ({ hash: c.hash, subject: c.subject, repo: c.repo })),
          facts: d.facts || [],
          // La lista de archivos, solo para el administrador.
          ...(isAdmin ? { files: d.files || [] } : {}),
        };
      });
    const items = [...events, ...reports].sort((x, y) => y.at.localeCompare(x.at)).slice(0, limit);
    return send(res, 200, { project: db.prepare('SELECT name FROM projects WHERE id = ?').get(pid).name, items });
  }

  // Documentos de los agentes de un proyecto: lista, contenido y cambios con versión.
  const docsRoute = /^\/api\/projects\/(\d+)\/docs(?:\/(file))?$/.exec(p);
  if (docsRoute) {
    const pid = Number(docsRoute[1]);
    if (!visibleProjectIds(user).includes(pid)) return send(res, 404, { error: 'No existe ese proyecto' });
    const share = parseShare(db.prepare('SELECT share FROM projects WHERE id = ?').get(pid).share);
    if (!share.docs && user.role !== 'admin') return send(res, 403, { error: 'Este proyecto no comparte documentos' });
    if (!docsRoute[2] && m === 'GET') {
      return send(res, 200, db.prepare(`SELECT d.path, d.hash, d.size, d.version, d.deleted, d.updated_at, d.branch, d.base_branch, u.name AS updated_by
        FROM project_docs d LEFT JOIN users u ON u.id = d.updated_by WHERE d.project_id = ? ORDER BY d.path`).all(pid).map((r) => ({ ...r, deleted: !!r.deleted })));
    }
    if (docsRoute[2] === 'file' && m === 'GET') {
      const row = db.prepare('SELECT path, content, hash, version, deleted, branch, base_branch FROM project_docs WHERE project_id = ? AND path = ?').get(pid, url.searchParams.get('path') || '');
      return row ? send(res, 200, { ...row, deleted: !!row.deleted }) : send(res, 404, { error: 'No existe ese documento' });
    }
    if (!docsRoute[2] && m === 'POST') {
      if (user.role === 'viewer') return send(res, 403, { error: 'Los lectores no pueden subir documentos' });
      const body = await readJson(req, MAX_BODY);
      const changes = Array.isArray(body.changes) ? body.changes.slice(0, 1000) : [];
      const results = [];
      db.transaction(() => {
        for (const c of changes) {
          const docPath = safeRelPath(c && c.path);
          if (!docPath || !/\.md$/i.test(docPath) || !/(^|\/)\.ai\//.test(docPath)) { results.push({ path: c && c.path, status: 'invalid', error: 'Solo .md dentro de .ai/' }); continue; }
          const cur = db.prepare('SELECT * FROM project_docs WHERE project_id = ? AND path = ?').get(pid, docPath);
          const base = c.baseVersion ?? null;
          if ((cur ? cur.version : null) !== base && !(cur && cur.deleted && base === null)) {
            results.push({ path: docPath, status: 'conflict', current: cur ? { content: cur.content, version: cur.version, deleted: !!cur.deleted, hash: cur.hash } : null });
            continue;
          }
          const deleted = c.deleted ? 1 : 0;
          const content = deleted ? (cur ? cur.content : '') : String(c.content ?? '');
          if (Buffer.byteLength(content) > MAX_DOC_BYTES) { results.push({ path: docPath, status: 'invalid', error: 'Supera 2 MB' }); continue; }
          const hash = crypto.createHash('sha256').update(content).digest('hex');
          const version = (cur ? cur.version : 0) + 1;
          const branch = cleanBranch(c.branch);
          const baseBranch = cleanBranch(c.baseBranch);
          db.prepare(`INSERT INTO project_docs (project_id, path, content, hash, size, version, deleted, updated_at, updated_by, branch, base_branch) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, ?, ?)
            ON CONFLICT(project_id, path) DO UPDATE SET content = excluded.content, hash = excluded.hash, size = excluded.size, version = excluded.version,
              deleted = excluded.deleted, updated_at = excluded.updated_at, updated_by = excluded.updated_by, branch = excluded.branch, base_branch = excluded.base_branch`)
            .run(pid, docPath, content, hash, Buffer.byteLength(content), version, deleted, user.id, branch, baseBranch);
          db.prepare('INSERT INTO project_docs_history (project_id, path, version, content, deleted, updated_by, branch, base_branch) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(pid, docPath, version, content, deleted, user.id, branch, baseBranch);
          results.push({ path: docPath, status: 'ok', version, hash });
        }
        const done = results.filter((r) => r.status === 'ok');
        if (done.length) {
          const name = db.prepare('SELECT name FROM projects WHERE id = ?').get(pid).name;
          event(user.id, 'docs', `${user.name} ${done.length === 1 ? `actualizó el documento «${done[0].path}»` : `actualizó ${done.length} documentos`} en «${name}»`, pid);
        }
      })();
      return send(res, 200, { results });
    }
    return send(res, 404, { error: 'No encontrado' });
  }

  // Detalle de un proyecto: qué se comparte (repos, carpetas con sus archivos,
  // hechos y notas). El acceso (quién lo ve) solo se le muestra al administrador.
  // Directorio del equipo para cualquier miembro: los equipos (grupos), quién está en cada uno,
  // si tiene una sesión de agente abierta y qué proyectos ve cada equipo. Sin usuarios, PCs ni
  // claves; a quien no es administrador solo le salen los proyectos que él mismo ve.
  if (p === '/api/directory' && m === 'GET') {
    const visible = visibleProjectIds(user);
    const vis = new Set(visible);
    const projects = projectRows(visible, { withAccess: true }).map((x) => ({ id: x.id, name: x.name, general: x.general, groups: x.groups, access: user.role === 'admin' ? x.access : x.access.filter((id) => id === user.id) }));
    const users = db.prepare('SELECT id, name, role, created_at, last_seen FROM users WHERE revoked = 0 ORDER BY name COLLATE NOCASE').all().map((u) => ({
      ...u, groups: groupsOf(u.id),
      presence: presenceOf(u.id).map((x) => ({ ...x, projects: x.projects.filter((pr) => vis.has(pr.id)) })),
    }));
    const groups = db.prepare('SELECT id, name FROM groups ORDER BY name COLLATE NOCASE').all()
      .map((g) => ({ ...g, members: db.prepare('SELECT gm.user_id FROM group_members gm JOIN users u ON u.id = gm.user_id WHERE gm.group_id = ? AND u.revoked = 0').all(g.id).map((r) => r.user_id) }));
    return send(res, 200, { now: nowSql(), hub: { name: hubName() }, me: user.id, users, groups, projects });
  }

  const det = /^\/api\/projects\/(\d+)\/details$/.exec(p);
  if (det && m === 'GET') {
    const pid = Number(det[1]);
    if (!visibleProjectIds(user).includes(pid)) return send(res, 404, { error: 'No existe ese proyecto' });
    const project = projectRows([pid], { withAccess: user.role === 'admin' })[0];
    const folders = project.folders.map((f) => ({ ...f, list: db.prepare('SELECT path, size, updated_at FROM folder_files WHERE folder_id = ? ORDER BY path').all(f.id) }));
    const kinds = kindsAllowed(project.share);
    const km = kinds.map(() => '?').join(',') || "''";
    const notes = db.prepare(`SELECT n.id, n.kind, n.text, n.repo, n.branch, n.base_branch, n.created_at, u.name AS author FROM notes n JOIN users u ON u.id = n.author_id
      WHERE n.project_id = ? AND n.kind IN (${km}) ORDER BY n.id DESC LIMIT 300`).all(pid, ...kinds);
    const byAuthor = db.prepare(`SELECT u.name AS author, COUNT(*) AS n FROM notes n JOIN users u ON u.id = n.author_id WHERE n.project_id = ? AND n.kind IN (${km}) GROUP BY u.name ORDER BY n DESC`).all(pid, ...kinds);
    const total = db.prepare(`SELECT COUNT(*) AS n FROM notes WHERE project_id = ? AND kind IN (${km})`).get(pid, ...kinds).n;
    const byKind = db.prepare('SELECT kind, COUNT(*) AS n FROM notes WHERE project_id = ? GROUP BY kind').all(pid);
    const docsCount = db.prepare('SELECT COUNT(*) AS n FROM project_docs WHERE project_id = ? AND deleted = 0').get(pid).n;
    const events = user.role === 'admin' ? db.prepare(`SELECT e.at, e.summary FROM events e WHERE e.project_id = ? ORDER BY e.id DESC LIMIT 30`).all(pid) : [];
    return send(res, 200, { project: { ...project, folders: project.share.files || user.role === 'admin' ? folders : [] }, notes, notesTotal: total, byAuthor, byKind, docsCount, events });
  }

  // Novedades del equipo, en tiempo real (stream) o desde un id (events). Quien
  // no es administrador solo recibe las de los proyectos que ve.
  if (p === '/api/stream' && m === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(`retry: 5000\nevent: hello\ndata: ${JSON.stringify({ hub: hubName(), now: nowSql() })}\n\n`);
    streams.set(res, user);
    req.on('close', () => streams.delete(res));
    return undefined;
  }

  if (p === '/api/events' && m === 'GET') {
    const since = Number(url.searchParams.get('since')) || 0;
    const visible = user.role === 'admin' ? null : visibleProjectIds(user);
    const rows = db.prepare(`SELECT e.id, e.at, e.type, e.summary, e.project_id, u.name AS user
      FROM events e LEFT JOIN users u ON u.id = e.user_id WHERE e.id > ? ORDER BY e.id DESC LIMIT ${visible ? 1000 : 200}`).all(since);
    return send(res, 200, visible ? rows.filter((e) => eventVisible(user, e.project_id, visible)).slice(0, 200) : rows);
  }

  // --- Solo administrador ---
  if (user.role !== 'admin') return send(res, 403, { error: 'Solo el administrador' });

  if (p === '/api/admin/user-items' && m === 'GET') {
    const q = (k) => url.searchParams.get(k);
    const where = ['i.deleted = 0'];
    const args = [];
    if (q('user')) { where.push('i.user_id = ?'); args.push(Number(q('user'))); }
    if (q('project')) { where.push('i.project_id = ?'); args.push(Number(q('project'))); }
    return send(res, 200, db.prepare(`SELECT i.user_id, u.name AS user, i.project_id, p.name AS project, i.kind, i.name, i.content, i.files, i.version, i.updated_at
      FROM user_items i JOIN users u ON u.id = i.user_id JOIN projects p ON p.id = i.project_id WHERE ${where.join(' AND ')} ORDER BY u.name, p.name, i.kind, i.name`).all(...args)
      .map((r) => ({ ...r, files: JSON.parse(r.files) })));
  }

  if (p === '/api/admin/presence' && m === 'GET') {
    const users = db.prepare('SELECT id FROM users WHERE revoked = 0').all();
    return send(res, 200, { now: nowSql(), users: Object.fromEntries(users.map((u) => [u.id, presenceOf(u.id)])) });
  }

  if (p === '/api/admin/state' && m === 'GET') {
    return send(res, 200, {
      hub: { name: hubName() },
      users: db.prepare('SELECT id, name, role, revoked, created_at, last_seen FROM users ORDER BY id').all().map((u) => ({
        ...u, groups: groupsOf(u.id), presence: presenceOf(u.id),
        devices: db.prepare('SELECT id, label, created_at, last_used FROM user_tokens WHERE user_id = ? ORDER BY id').all(u.id),
        ...(() => { const a = db.prepare('SELECT username, pass_hash IS NOT NULL AS hp FROM users WHERE id = ?').get(u.id); return { username: a.username || null, hasPassword: !!a.hp }; })(),
        projectItems: db.prepare('SELECT COUNT(*) AS n FROM user_items WHERE user_id = ? AND deleted = 0').get(u.id).n,
      })),
      now: nowSql(),
      groups: db.prepare('SELECT id, name FROM groups ORDER BY name COLLATE NOCASE').all()
        .map((g) => ({ ...g, members: db.prepare('SELECT user_id FROM group_members WHERE group_id = ?').all(g.id).map((r) => r.user_id) })),
      items: db.prepare('SELECT kind, name, audience FROM items WHERE deleted = 0').all().map((r) => ({ kind: r.kind, name: r.name, audience: parseAudience(r.audience) })),
      invites: db.prepare('SELECT id, note, role, project_ids, group_ids, max_uses, uses, revoked, created_at, expires_at FROM invites ORDER BY id DESC LIMIT 200').all()
        .map((i) => ({ ...i, project_ids: JSON.parse(i.project_ids), group_ids: JSON.parse(i.group_ids || '[]'), status: i.revoked ? 'revocada' : i.uses >= i.max_uses ? 'usada' : i.expires_at <= nowSql() ? 'caducada' : 'activa' })),
      projects: projectRows(visibleProjectIds(user), { withAccess: true }),
      backups: fs.existsSync(BACKUP_DIR) ? fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.db')).sort().reverse() : [],
      counts: {
        items: db.prepare('SELECT COUNT(*) AS n FROM items WHERE deleted = 0').get().n,
        notes: db.prepare('SELECT COUNT(*) AS n FROM notes').get().n,
      },
    });
  }

  // --- Bóveda (solo administrador; todo llega y sale cifrado) ---
  if (p === '/api/vault/meta' && m === 'GET') {
    const meta = getMeta('vault_meta');
    return send(res, 200, meta ? JSON.parse(meta) : {});
  }
  if (p === '/api/vault/meta' && m === 'PUT') {
    const body = await readJson(req);
    if (getMeta('vault_meta') && !body.replace) return send(res, 409, { error: 'La bóveda ya tiene contraseña' });
    const meta = { kdf: String(body.kdf || '').slice(0, 200), salt: String(body.salt || ''), check: String(body.check || '') };
    if (!meta.kdf || !B64_RE.test(meta.salt) || !B64_RE.test(meta.check)) return send(res, 400, { error: 'Datos de la bóveda no válidos' });
    setMeta('vault_meta', JSON.stringify(meta));
    return send(res, 200, { ok: true });
  }
  if (p === '/api/vault' && m === 'GET') {
    return send(res, 200, db.prepare('SELECT id, head, size, version, updated_at FROM vault ORDER BY updated_at DESC').all());
  }
  const vaultItem = /^\/api\/vault\/([a-f0-9]{32})$/.exec(p);
  if (vaultItem && m === 'GET') {
    const row = db.prepare('SELECT id, head, body, size, version, updated_at FROM vault WHERE id = ?').get(vaultItem[1]);
    return row ? send(res, 200, row) : send(res, 404, { error: 'No existe' });
  }
  if (vaultItem && m === 'PUT') {
    const body = await readJson(req, MAX_BODY);
    const id = vaultItem[1];
    if (typeof body.head !== 'string' || typeof body.body !== 'string' || !B64_RE.test(body.head) || !B64_RE.test(body.body)) return send(res, 400, { error: 'Contenido cifrado no válido' });
    const size = body.head.length + body.body.length;
    if (size > MAX_VAULT_ENTRY) return send(res, 413, { error: `Supera ${MAX_VAULT_ENTRY / 1048576} MB` });
    const cur = db.prepare('SELECT version FROM vault WHERE id = ?').get(id);
    const base = body.baseVersion ?? null;
    if ((cur ? cur.version : null) !== base) return send(res, 409, { error: 'Cambió en otro equipo: recarga antes de guardar', version: cur ? cur.version : null });
    const version = (cur ? cur.version : 0) + 1;
    db.prepare(`INSERT INTO vault (id, head, body, size, version, updated_at) VALUES (?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(id) DO UPDATE SET head = excluded.head, body = excluded.body, size = excluded.size, version = excluded.version, updated_at = excluded.updated_at`)
      .run(id, body.head, body.body, size, version);
    return send(res, 200, { id, version });
  }
  if (vaultItem && m === 'DELETE') {
    const r = db.prepare('DELETE FROM vault WHERE id = ?').run(vaultItem[1]);
    return r.changes ? send(res, 200, { ok: true }) : send(res, 404, { error: 'No existe' });
  }

  // Equipos específicos
  if (p === '/api/groups' && m === 'POST') return send(res, 200, saveGroup(await readJson(req)));
  const grp = /^\/api\/groups\/(\d+)$/.exec(p);
  if (grp && m === 'PUT') return send(res, 200, saveGroup(await readJson(req), Number(grp[1])));
  if (grp && m === 'DELETE') {
    const r = db.prepare('DELETE FROM groups WHERE id = ?').run(Number(grp[1]));
    return r.changes ? send(res, 200, { ok: true }) : send(res, 404, { error: 'No existe' });
  }

  // A quién llega un elemento de la biblioteca
  const aud = /^\/api\/items\/(skills|agents)\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})\/audience$/.exec(p);
  if (aud && m === 'PUT') {
    const body = await readJson(req);
    const audience = { all: !!body.all, groups: (body.groups || []).map(Number).filter(Number.isInteger), users: (body.users || []).map(Number).filter(Number.isInteger) };
    if (!audience.all && !audience.groups.length && !audience.users.length) return send(res, 400, { error: 'Elige al menos un equipo o una persona, o «todo el equipo»' });
    const r = db.prepare('UPDATE items SET audience = ? WHERE kind = ? AND name = ?').run(JSON.stringify(audience), aud[1], aud[2]);
    if (!r.changes) return send(res, 404, { error: 'Sincroniza primero: ese elemento todavía no está en el equipo' });
    return send(res, 200, { kind: aud[1], name: aud[2], audience });
  }

  if (p === '/api/hub' && m === 'PUT') {
    const body = await readJson(req);
    const name = String(body.name || '').trim().slice(0, 60);
    if (!name) return send(res, 400, { error: 'Falta el nombre' });
    setMeta('name', name);
    return send(res, 200, { name: hubName() });
  }

  if (p === '/api/projects' && m === 'POST') {
    const project = saveProject(await readJson(req), null, user.id);
    event(user.id, 'project', `Proyecto «${project.name}» creado con ${project.repos.length} repo(s)`, project.id);
    return send(res, 200, project);
  }
  const newFolder = /^\/api\/projects\/(\d+)\/folders$/.exec(p);
  if (newFolder && m === 'POST') {
    const body = await readJson(req);
    const pid = Number(newFolder[1]);
    const project = db.prepare('SELECT name FROM projects WHERE id = ?').get(pid);
    if (!project) return send(res, 404, { error: 'No existe ese proyecto' });
    const dir = safeFolder(body.path);
    if (!dir) return send(res, 400, { error: 'Carpeta no válida (relativa a la del proyecto, sin ..)' });
    if (db.prepare('SELECT 1 FROM project_repos WHERE project_id = ? AND path = ?').get(pid, dir)) return send(res, 409, { error: `«${dir}» ya es la carpeta de un repo` });
    try {
      const id = db.prepare('INSERT INTO project_folders (project_id, path) VALUES (?, ?)').run(pid, dir).lastInsertRowid;
      event(user.id, 'folder', `Nueva carpeta compartida «${dir}» en «${project.name}»`, pid);
      return send(res, 200, { id: Number(id), project_id: pid, path: dir });
    } catch (e) {
      if (/UNIQUE/.test(e.message)) return send(res, 409, { error: `Ya existe la carpeta «${dir}» en ese proyecto` });
      throw e;
    }
  }

  // Cambiar solo el nombre de un proyecto (lo demás queda igual).
  const projName = /^\/api\/projects\/(\d+)\/name$/.exec(p);
  if (projName && m === 'PUT') {
    const name = String((await readJson(req)).name || '').trim();
    if (!PROJECT_RE.test(name)) return send(res, 400, { error: 'Nombre de proyecto no válido (letras, números, espacio, . _ -; máx. 40)' });
    const cur = db.prepare('SELECT id, name FROM projects WHERE id = ?').get(Number(projName[1]));
    if (!cur) return send(res, 404, { error: 'No existe' });
    if (db.prepare('SELECT 1 FROM projects WHERE name = ? AND id != ?').get(name, cur.id)) return send(res, 409, { error: `Ya hay un proyecto llamado «${name}»` });
    db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(name, cur.id);
    event(user.id, 'project', `Proyecto «${cur.name}» renombrado a «${name}»`, cur.id);
    return send(res, 200, { id: cur.id, name, previous: cur.name });
  }
  const proj = /^\/api\/projects\/(\d+)$/.exec(p);
  if (proj && m === 'PUT') return send(res, 200, saveProject(await readJson(req), Number(proj[1]), user.id));
  if (proj && m === 'DELETE') {
    const r = db.prepare('DELETE FROM projects WHERE id = ?').run(Number(proj[1]));
    return r.changes ? send(res, 200, { ok: true }) : send(res, 404, { error: 'No existe' });
  }

  // Quitar la contraseña de alguien (no se ve nunca): volverá a crearla tras entrar con un enlace.
  const pwReset = /^\/api\/users\/(\d+)\/password$/.exec(p);
  if (pwReset && m === 'DELETE') {
    const r = db.prepare('UPDATE users SET pass_hash = NULL, failed_logins = 0, locked_until = NULL WHERE id = ?').run(Number(pwReset[1]));
    return r.changes ? send(res, 200, { ok: true }) : send(res, 404, { error: 'No existe' });
  }

  const usr = /^\/api\/users\/(\d+)$/.exec(p);
  if (usr && m === 'PUT') {
    const body = await readJson(req);
    const id = Number(usr[1]);
    if (!ROLES.includes(body.role)) return send(res, 400, { error: 'Rol no válido' });
    if (id === user.id && body.role !== 'admin') return send(res, 400, { error: 'No puedes quitarte el rol de administrador' });
    const r = db.prepare('UPDATE users SET role = ? WHERE id = ?').run(body.role, id);
    return r.changes ? send(res, 200, { ok: true }) : send(res, 404, { error: 'No existe' });
  }
  if (usr && m === 'DELETE') {
    const id = Number(usr[1]);
    if (id === user.id) return send(res, 400, { error: 'No puedes revocarte a ti mismo' });
    const r = db.prepare('UPDATE users SET revoked = 1 WHERE id = ?').run(id);
    return r.changes ? send(res, 200, { ok: true }) : send(res, 404, { error: 'No existe' });
  }

  if (p === '/api/invites' && m === 'POST') {
    const body = await readJson(req);
    const days = Math.min(Math.max(Number(body.days) || 7, 1), 90);
    const uses = Math.min(Math.max(Number(body.uses) || 1, 1), 50);
    const role = body.role === 'editor' ? 'editor' : 'viewer';
    const known = new Set(db.prepare('SELECT id FROM projects').all().map((r) => r.id));
    const projectIds = (Array.isArray(body.projectIds) ? body.projectIds : []).map(Number).filter((id) => known.has(id));
    const knownGroups = new Set(db.prepare('SELECT id FROM groups').all().map((r) => r.id));
    const groupIds = (Array.isArray(body.groupIds) ? body.groupIds : []).map(Number).filter((id) => knownGroups.has(id));
    const code = randomToken(24);
    const expires = new Date(Date.now() + days * 86400000).toISOString().slice(0, 19).replace('T', ' ');
    const r = db.prepare('INSERT INTO invites (code_hash, note, role, project_ids, group_ids, max_uses, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(sha256(code), String(body.note || '').slice(0, 120), role, JSON.stringify(projectIds), JSON.stringify(groupIds), uses, expires);
    return send(res, 200, { id: r.lastInsertRowid, url: `${publicBase(req)}/i/${code}`, expires_at: expires, max_uses: uses, role, projectIds, groupIds });
  }
  const delInvite = /^\/api\/invites\/(\d+)$/.exec(p);
  if (delInvite && m === 'DELETE') {
    const r = db.prepare('UPDATE invites SET revoked = 1 WHERE id = ?').run(Number(delInvite[1]));
    return r.changes ? send(res, 200, { ok: true }) : send(res, 404, { error: 'No existe' });
  }

  // Respaldo completo en JSON (además de la copia diaria de la base en el servidor).
  if (p === '/api/backup' && m === 'GET') {
    return send(res, 200, {
      exported_at: new Date().toISOString(),
      hub: { name: hubName() },
      users: db.prepare('SELECT id, name, role, revoked, created_at, last_seen FROM users').all(),
      projects: projectRows(visibleProjectIds(user), { withAccess: true }),
      items: allItems(),
      notes: db.prepare('SELECT n.*, u.name AS author FROM notes n JOIN users u ON u.id = n.author_id ORDER BY n.id').all(),
      vault: { meta: getMeta('vault_meta') ? JSON.parse(getMeta('vault_meta')) : null, entries: db.prepare('SELECT * FROM vault').all() }, // cifrado
    }, { 'Content-Disposition': `attachment; filename="agents-ram-hub-${new Date().toISOString().slice(0, 10)}.json"` });
  }

  return send(res, 404, { error: 'No encontrado' });
}

const server = http.createServer((req, res) => {
  route(req, res).catch((err) => {
    if (!res.headersSent) send(res, err.status || 500, { error: err.status ? err.message : 'Error interno' });
    if (!err.status) console.error(err);
  });
});

if (require.main === module) {
  server.listen(PORT, process.env.HOST || '0.0.0.0', () => console.log(`Agents Code Hub en el puerto ${PORT} (datos: ${DATA_DIR})`));
  dailyBackup().catch((e) => console.error('copia diaria:', e.message));
  setInterval(() => dailyBackup().catch((e) => console.error('copia diaria:', e.message)), 6 * 3600 * 1000).unref();
  // Apagado ordenado (Docker manda SIGTERM al actualizar): deja de aceptar
  // conexiones, cierra la base y sale, en vez de esperar a que lo maten.
  const shutdown = (sig) => {
    console.log(`${sig}: cerrando el hub`);
    for (const res of streams.keys()) { try { res.end(); } catch { /* ya cerrada */ } }
    streams.clear();
    server.close(() => { try { db.close(); } catch { /* ya cerrada */ } process.exit(0); });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

module.exports = { server };
