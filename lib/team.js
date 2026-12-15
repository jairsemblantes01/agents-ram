// Equipo: esta instancia de Agents Code conectada a un hub (hub/server.js), que
// es la fuente de verdad del equipo. Se sincroniza a mano (sync):
//   - Biblioteca: la copia de trabajo vive en teamLibraryDir(). Administrador y
//     editores la editan; los cambios suben con control de versión (si alguien
//     cambió lo mismo antes, queda en conflicto y se resuelve a mano). Los
//     lectores solo la reciben.
//   - Proyectos: en el hub son un nombre + repos de GitHub (sin rutas). Aquí se
//     buscan esos repos en el disco y se crea un proyecto local (etiqueta) con
//     las carpetas encontradas, para que compartan memoria.
//   - Hechos y notas: suben los de las carpetas de cada proyecto (administrador
//     y editores) y bajan los de los demás, con su autor.
// La clave vive en team.json (permisos 600) y nunca sale hacia el visor.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { dataDir } = require('./paths');
const library = require('./library');

const TIMEOUT_MS = 20000;
const ROLE_LABEL = { admin: 'administrador', editor: 'editor', viewer: 'lector' };

const configFile = () => path.join(dataDir(), 'team.json');
const stateFile = () => path.join(dataDir(), 'team-state.json');

function readJsonFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf-8')); } catch { return fallback; }
}

function writeJsonFile(file, data, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode });
  fs.renameSync(tmp, file);
  fs.chmodSync(file, mode);
}

const readConfig = () => readJsonFile(configFile(), null);
const writeConfig = (cfg) => writeJsonFile(configFile(), cfg);
const updateConfig = (patch) => { const c = readConfig(); if (c) writeConfig({ ...c, ...patch }); };
const emptyState = () => ({
  items: {}, cursor: 0, projects: [], pushed: {}, managedTags: [], unplaced: [], conflicts: {},
  knownRepos: [], folderSources: {}, folderFiles: {},
});
const readState = () => ({ ...emptyState(), ...readJsonFile(stateFile(), {}) });
const writeState = (s) => writeJsonFile(stateFile(), s);

// Nombre de carpeta a partir de un nombre (como lo hace el hub en la invitación).
const folderSlug = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'equipo';
const within = (p, r) => p === r || p.startsWith(r.endsWith(path.sep) ? r : r + path.sep);

function normalizeHub(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { throw new Error('URL del hub no válida'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new Error('El hub debe usar https://');
  if (u.username || u.password) throw new Error('La URL del hub no debe llevar usuario ni contraseña');
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

// Enlace para entrar con tu usuario en otro PC: <hub>/l/<código>.
function parseLogin(link) {
  const m = /^(.*)\/l\/([A-Za-z0-9_-]{16,100})\/?(?:[?#].*)?$/.exec(String(link || '').trim());
  if (!m) throw new Error('Enlace de inicio de sesión no válido (debe terminar en /l/<código>)');
  return { hub: normalizeHub(m[1]), code: m[2] };
}

// Identidad de este PC dentro del equipo: separa sus notas y reportes de los de
// tus otros PCs (con el mismo usuario).
const newDevice = () => crypto.randomBytes(6).toString('hex');

function parseInvite(link) {
  const m = /^(.*)\/i\/([A-Za-z0-9_-]{20,100})\/?(?:[?#].*)?$/.exec(String(link || '').trim());
  if (!m) throw new Error('Enlace de invitación no válido (debe terminar en /i/<código>)');
  return { hub: normalizeHub(m[1]), code: m[2] };
}

async function request(hub, method, pathname, { token, body } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(`${hub}${pathname}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error',
    });
  } catch (e) {
    throw new Error(`No se pudo contactar el hub (${e.cause?.code || e.name})`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = res.status === 401 ? 'Tu acceso al equipo fue revocado o la clave ya no es válida' : data.error || `El hub respondió ${res.status}`;
    throw Object.assign(new Error(msg), { status: res.status });
  }
  return data;
}

function requireConfig(role) {
  const cfg = readConfig();
  if (!cfg) throw new Error('Esta instancia no está conectada a ningún equipo');
  if (role === 'admin' && cfg.role !== 'admin') throw new Error('Solo el administrador puede hacer esto');
  return cfg;
}

const call = (method, pathname, body) => {
  const cfg = requireConfig();
  return request(cfg.hub, method, pathname, { token: cfg.token, body });
};

// --- Biblioteca: copia de trabajo y cambios pendientes ---------------------------------------

const keyOf = (kind, name) => `${kind}/${name}`;

function hashItem(item) {
  const files = (item.files || []).slice().sort((a, b) => a.path.localeCompare(b.path));
  return crypto.createHash('sha256').update(JSON.stringify([item.content, files.map((f) => [f.path, f.data])])).digest('hex').slice(0, 20);
}

function teamDirOf(opts) {
  return opts.teamDir || library.teamLibraryDir();
}

// Lo que hay ahora en la copia de trabajo, con los archivos de cada skill.
function localItems(opts = {}) {
  const lib = library.listLibrary({ ...opts, source: 'team' });
  const out = new Map();
  for (const kind of ['skills', 'agents']) {
    for (const it of lib[kind].filter((i) => !i.error)) {
      const dir = path.dirname(it.file);
      const files = kind === 'skills'
        ? (it.files || []).map((rel) => ({ path: rel.split(path.sep).join('/'), data: fs.readFileSync(path.join(dir, rel)).toString('base64') }))
        : [];
      out.set(keyOf(kind, it.name), { kind, name: it.name, content: it.content, files });
    }
  }
  return out;
}

function writeLocalItem(item, opts = {}) {
  const dir = teamDirOf(opts);
  if (!library.validName(item.name)) return;
  if (item.kind === 'skills') {
    const sdir = path.join(dir, 'skills', item.name);
    fs.rmSync(sdir, { recursive: true, force: true });
    fs.mkdirSync(sdir, { recursive: true });
    fs.writeFileSync(path.join(sdir, 'SKILL.md'), item.content);
    for (const f of item.files || []) {
      const rel = library.safeRelPath(f.path);
      if (!rel || rel === 'SKILL.md') continue;
      const dest = path.join(sdir, ...rel.split('/'));
      if (!dest.startsWith(sdir + path.sep)) continue;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, Buffer.from(f.data, 'base64'));
    }
  } else {
    fs.mkdirSync(path.join(dir, 'agents'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'agents', `${item.name}.md`), item.content);
  }
}

function removeLocalItem(kind, name, opts = {}) {
  const dir = teamDirOf(opts);
  if (!library.validName(name)) return;
  if (kind === 'skills') fs.rmSync(path.join(dir, 'skills', name), { recursive: true, force: true });
  else fs.rmSync(path.join(dir, 'agents', `${name}.md`), { force: true });
}

// Cambios de la copia de trabajo que todavía no están en el hub.
function pendingChanges(opts = {}) {
  const cfg = readConfig();
  if (!cfg || cfg.role === 'viewer') return [];
  const state = readState();
  const local = localItems(opts);
  const out = [];
  for (const [key, it] of local) {
    const st = state.items[key];
    const h = hashItem(it);
    if (!st || st.deleted) out.push({ ...it, baseVersion: st ? st.version : null, hash: h, change: 'new' });
    else if (st.hash !== h) out.push({ ...it, baseVersion: st.version, hash: h, change: 'edit' });
  }
  for (const [key, st] of Object.entries(state.items)) {
    if (st.deleted || local.has(key)) continue;
    const [kind, name] = key.split('/');
    out.push({ kind, name, deleted: true, baseVersion: st.version, change: 'delete' });
  }
  return out;
}

// --- Proyectos: repos del hub → carpetas en este disco ------------------------------------------------

function knownRepos(db, cache) {
  const { detectRepo } = require('./repos');
  const { listProjects } = require('./db');
  const found = [];
  const seen = new Set();
  for (const p of listProjects(db)) {
    if (!fs.existsSync(p.project_path)) continue;
    const r = detectRepo(p.project_path, cache);
    if (r && r.remote && !seen.has(r.root)) { seen.add(r.root); found.push(r); }
  }
  return found;
}

// Para cada proyecto visible: dónde debería ir cada repo según la estructura
// del equipo y dónde está de verdad (si se encuentra en el disco).
// Carpeta de cada proyecto en este PC, en este orden:
//   1. la que eligió la persona (locate, o la que encontró discover al unirse);
//   2. la de un proyecto local con el mismo nombre y una sola carpeta (el
//      administrador, o quien ya lo tenía organizado);
//   3. la sugerida por el equipo: <carpeta del equipo>/<proyecto>.
// Cada repo se busca en su ruta esperada, luego donde se encontró al buscar en el
// PC, luego dentro de la carpeta del proyecto (se llame como se llame la
// subcarpeta) y por último entre las carpetas con memoria.
// Carpeta del proyecto en este PC (la que contiene sus repos): elegida a mano, la
// del proyecto local con el mismo nombre, o la del espacio de trabajo del equipo.
function resolveFolder(p, { workspace, chosen, managed, localTags }) {
  const set = chosen[p.id];
  if (set && fs.existsSync(set)) return { folder: set, folderSource: 'chosen' };
  const t = localTags.get(p.name.toLowerCase());
  if (t && !managed.has(t.tag) && t.roots.length === 1 && fs.existsSync(t.roots[0])) return { folder: t.roots[0], folderSource: 'local' };
  return { folder: path.join(workspace, folderSlug(p.name)), folderSource: 'team' };
}

// Solo la carpeta, sin buscar repos en el disco (barato: sirve al iniciar sesión).
function projectFolder(p, db, cfg = readConfig() || {}, state = readState()) {
  let localTags;
  try { localTags = new Map(require('./db').listTags(db).map((t) => [t.tag.toLowerCase(), t])); } catch { localTags = new Map(); }
  return resolveFolder(p, {
    workspace: cfg.workspace || path.join(os.homedir(), folderSlug(cfg.hubName || 'equipo')),
    chosen: state.localFolders || {}, managed: new Set(state.managedTags || []), localTags,
  }).folder;
}

function mapProjects(projects, db, cfg, state = readState()) {
  const { detectRepo, reposInside } = require('./repos');
  const cache = new Map();
  const workspace = cfg.workspace || path.join(os.homedir(), folderSlug(cfg.hubName || 'equipo'));
  const chosen = state.localFolders || {};
  const overrides = state.repoOverrides || {}; // ruta elegida a mano para un repo concreto
  const repoRoots = state.repoRoots || {};
  const managed = new Set(state.managedTags || []);
  let known = null;
  let localTags = null;
  const inside = new Map();
  const folderFor = (p) => {
    if (!localTags) {
      try { localTags = new Map(require('./db').listTags(db).map((t) => [t.tag.toLowerCase(), t])); } catch { localTags = new Map(); }
    }
    return resolveFolder(p, { workspace, chosen, managed, localTags });
  };
  return projects.map((p) => {
    const { folder, folderSource } = folderFor(p);
    const repos = p.repos.map((r) => {
      const expected = path.join(folder, ...r.path.split('/'));
      const match = (info) => info && info.remote && info.remote.host === r.host && info.remote.slug.toLowerCase() === r.slug.toLowerCase();
      let root = null;
      const atExpected = fs.existsSync(expected) ? detectRepo(expected, cache) : null;
      const remembered = repoRoots[`${r.host}/${r.slug}`.toLowerCase()];
      const manual = overrides[`${p.id}/${r.path}`];
      let manualMismatch = false;
      if (manual && fs.existsSync(manual)) {
        const info = detectRepo(manual, cache);
        root = manual;
        manualMismatch = !match(info); // se respeta, pero se avisa si el remoto no coincide
      } else if (atExpected && atExpected.root === expected && match(atExpected)) root = expected;
      else if (remembered && fs.existsSync(remembered) && match(detectRepo(remembered, cache))) root = remembered;
      else {
        if (!inside.has(folder)) inside.set(folder, fs.existsSync(folder) ? reposInside(folder, { depth: 3, maxEntries: 3000, cache }) : []);
        const hitInside = inside.get(folder).find(match);
        if (hitInside) root = hitInside.root;
        else {
          known = known || knownRepos(db, cache);
          const hit = known.find(match);
          if (hit) root = hit.root;
        }
      }
      return { ...r, required: r.required !== false, expected, root, manual: !!(manual && root === manual), manualMismatch, clone: `git clone https://${r.host}/${r.slug}.git "${expected}"` };
    });
    const folders = (p.folders || []).map((f) => ({ ...f, target: path.join(folder, ...f.path.split('/')) }));
    // Carpetas que la persona quitó de este proyecto en este PC: no cuentan.
    const excluded = new Set((state.excludedRoots || {})[p.id] || []);
    const found = repos.filter((r) => r.root).map((r) => r.root);
    const roots = found.filter((r) => !excluded.has(r));
    return { id: p.id, name: p.name, description: p.description, share: shareOf(p), folder, folderSource, repos, folders, roots, allExcluded: found.length > 0 && !roots.length };
  });
}

// Proyecto local (etiqueta) por cada proyecto del equipo con carpetas encontradas.
function ensureTags(mapped, db, state) {
  const { listTags, setTag, deleteTag } = require('./db');
  const warnings = [];
  const existing = new Map(listTags(db).map((t) => [t.tag, t]));
  const managed = new Set(state.managedTags);
  for (const p of mapped) {
    if (!p.roots.length) {
      if (p.allExcluded && managed.has(p.name)) { deleteTag(db, p.name); managed.delete(p.name); }
      continue;
    }
    const cur = existing.get(p.name);
    if (cur && !managed.has(p.name)) {
      // Un proyecto local con el mismo nombre que no creó el equipo: se le suman las carpetas.
      // (solo las que no estén ya dentro de una carpeta del proyecto local)
      const roots = [...new Set([...cur.roots, ...p.roots.filter((r) => !cur.roots.some((c) => within(r, c)))])];
      if (roots.length !== cur.roots.length) setTag(db, { tag: p.name, roots, previous: p.name });
      continue;
    }
    try {
      setTag(db, { tag: p.name, roots: p.roots, previous: cur ? p.name : null });
      managed.add(p.name);
    } catch (e) { warnings.push(`Proyecto «${p.name}»: ${e.message}`); }
  }
  for (const name of [...managed]) {
    if (!mapped.some((p) => p.name === name)) { deleteTag(db, name); managed.delete(name); }
  }
  state.managedTags = [...managed];
  return warnings;
}

// --- Hechos y notas ----------------------------------------------------------------------------------------

// Qué comparte cada proyecto (lo decide el administrador en el hub).
const SHARE_DEFAULT = { facts: true, notes: true, memories: false, files: true, docs: true, reports: 'daily' };
const shareOf = (p) => ({ ...SHARE_DEFAULT, ...((p && p.share) || {}) });
// Tipo en la memoria local ↔ tipo en el hub, y la casilla que lo permite.
const KINDS = [
  { local: 'fact', hub: 'fact', setting: 'facts' },
  { local: 'note', hub: 'note', setting: 'notes' },
  { local: 'user_prompt', hub: 'prompt', setting: 'memories' },
  { local: 'session_summary', hub: 'answer', setting: 'memories' },
];
const HUB_TO_LOCAL = Object.fromEntries(KINDS.map((k) => [k.hub, k.local]));

// Avanza las marcas de lo subido, salvo los tipos que el hub rechazó porque el
// proyecto ya no los comparte: esos se volverán a intentar si se reactivan.
function applyMarks(state, marks, sent, results) {
  const refused = new Set();
  const byId = new Map(sent.map((n) => [String(n.localId), n]));
  for (const r of results || []) {
    if (r.status !== 'disabled') continue;
    const n = byId.get(String(r.localId));
    if (n) refused.add(`${n.projectId}:${n.kind}`);
  }
  for (const [pid, next] of Object.entries(marks)) {
    const prev = pushedMarks(state, pid);
    const merged = { ...next };
    for (const kind of Object.keys(next)) if (refused.has(`${pid}:${kind}`)) merged[kind] = prev[kind] || 0;
    state.pushed[pid] = merged;
  }
}

// Marca de hasta dónde se subió cada tipo en cada proyecto (antes era un solo número).
function pushedMarks(state, pid) {
  const v = state.pushed[pid];
  if (typeof v === 'number') return { fact: v, note: v };
  return { ...(v || {}) };
}

function collectNotes(db, mapped, state) {
  const { detectRepo } = require('./repos');
  const cache = new Map();
  const maxId = db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM observations').get().m;
  const notes = [];
  const marks = {};
  for (const p of mapped) {
    if (!p.roots.length) continue;
    const share = shareOf(p);
    const done = pushedMarks(state, p.id);
    const next = { ...done };
    for (const k of KINDS.filter((x) => share[x.setting])) {
      const rows = db.prepare(`SELECT id, project_path, summary, created_at, branch, base_branch FROM observations
        WHERE kind = ? AND id > ? AND id <= ? AND source NOT LIKE 'team%' ORDER BY id`).all(k.local, done[k.hub] || 0, maxId);
      for (const r of rows) {
        if (!p.roots.some((root) => within(r.project_path, root))) continue;
        const repo = fs.existsSync(r.project_path) ? detectRepo(r.project_path, cache) : null;
        notes.push({ localId: r.id, projectId: p.id, kind: k.hub, text: r.summary, repo: repo && repo.remote ? `${repo.remote.host}/${repo.remote.slug}` : null, createdAt: r.created_at, branch: r.branch || null, baseBranch: r.base_branch || null });
      }
      next[k.hub] = maxId; // solo avanza lo que el proyecto comparte: lo desactivado sube completo si se activa
    }
    marks[p.id] = next;
  }
  return { notes, marks };
}

// Guarda en la memoria local los hechos y notas de los demás, en la carpeta
// del repo donde se anotaron (o en la primera del proyecto).
function placeNotes(db, notes, mapped, me, myDevice = null) {
  const { addObservation } = require('./db');
  const left = [];
  let placed = 0;
  const seenStmt = db.prepare('SELECT 1 FROM observations WHERE session_id = ? LIMIT 1');
  const seen = { get: (sid) => !!seenStmt.get(sid) };
  for (const n of notes) {
    // Las propias ya están en este PC… salvo que vengan de otro de tus PCs.
    if (n.author_id === me && (n.device || null) === (myDevice || null)) continue;
    const p = mapped.find((x) => x.id === n.project_id);
    if (!p || !p.roots.length) { left.push(n); continue; }
    if (seen.get(`team-${n.id}`)) continue; // ya estaba (p. ej. tras cambiar a cursores por proyecto)
    const viaRepo = n.repo && p.repos.find((r) => r.root && `${r.host}/${r.slug}`.toLowerCase() === n.repo.toLowerCase());
    addObservation(db, {
      session_id: `team-${n.id}`,
      project_path: viaRepo ? viaRepo.root : p.roots[0],
      kind: HUB_TO_LOCAL[n.kind] || 'note',
      summary: n.author_id === me ? `(tuyo, de otro PC) ${n.text}` : `(de ${n.author}) ${n.text}`,
      source: `team:${n.author}`,
      branch: n.branch || null, // la rama de quien lo guardó, no la de este PC
      base_branch: n.base_branch || null,
    });
    placed += 1;
  }
  return { placed, left };
}

// --- Carpetas compartidas --------------------------------------------------------------------------------------

const FOLDER_SKIP = /^(\.git|node_modules|\.DS_Store|Thumbs\.db)$/;
const BATCH_BYTES = 12 * 1024 * 1024;
const MAX_FOLDER_FILES = 5000;
const fileHash = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function walkFiles(dir, base = dir, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (FOLDER_SKIP.test(e.name) || out.length >= MAX_FOLDER_FILES) continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(abs, base, out);
    else if (e.isFile()) out.push({ rel: path.relative(base, abs).split(path.sep).join('/'), abs });
  }
  return out;
}

// Administrador: sube lo que cambió en su carpeta local (por tandas) y borra
// en el hub lo que ya no está. Sin cambios, no llama al hub.
async function uploadFolder(cfg, folderId, localDir) {
  const manifest = await request(cfg.hub, 'GET', `/api/folders/${folderId}/manifest`, { token: cfg.token });
  const remote = new Map(manifest.map((f) => [f.path, f.hash]));
  const local = walkFiles(localDir);
  const changed = [];
  for (const f of local) {
    const buf = fs.readFileSync(f.abs);
    if (remote.get(f.rel) !== fileHash(buf)) changed.push({ path: f.rel, buf });
  }
  const seen = new Set(local.map((f) => f.rel));
  const gone = manifest.map((f) => f.path).filter((p) => !seen.has(p));
  if (!changed.length && !gone.length) return { uploaded: 0, deleted: 0 };
  const batches = [];
  let cur = [];
  let size = 0;
  for (const c of changed) {
    if (cur.length && size + c.buf.length > BATCH_BYTES) { batches.push(cur); cur = []; size = 0; }
    cur.push(c);
    size += c.buf.length;
  }
  if (cur.length) batches.push(cur);
  if (!batches.length) batches.push([]);
  for (let i = 0; i < batches.length; i++) {
    const last = i === batches.length - 1;
    await request(cfg.hub, 'POST', `/api/folders/${folderId}/files`, {
      token: cfg.token,
      body: { put: batches[i].map((c) => ({ path: c.path, data: c.buf.toString('base64') })), delete: last ? gone : [], final: last, changed: true },
    });
  }
  return { uploaded: changed.length, deleted: gone.length };
}

// Todos los demás: descargan lo nuevo o cambiado. Un archivo que la persona
// modificó en su PC no se pisa (se avisa).
async function downloadFolder(cfg, folder, known) {
  const manifest = await request(cfg.hub, 'GET', `/api/folders/${folder.id}/manifest`, { token: cfg.token });
  const target = folder.target;
  const next = {};
  const skipped = [];
  let downloaded = 0;
  let removed = 0;
  for (const f of manifest) {
    const rel = library.safeRelPath(f.path);
    if (!rel) continue;
    const abs = path.join(target, ...rel.split('/'));
    if (!abs.startsWith(target + path.sep)) continue;
    const localHash = fs.existsSync(abs) ? fileHash(fs.readFileSync(abs)) : null;
    if (localHash === f.hash) { next[rel] = f.hash; continue; }
    if (localHash !== null && localHash !== known[rel]) { skipped.push(rel); next[rel] = known[rel]; continue; }
    const res = await fetch(`${cfg.hub}/api/folders/${folder.id}/file?path=${encodeURIComponent(rel)}`, {
      headers: { Authorization: `Bearer ${cfg.token}` }, signal: AbortSignal.timeout(120000), redirect: 'error',
    });
    if (!res.ok) throw new Error(`No se pudo descargar ${rel} (${res.status})`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (fileHash(buf) !== f.hash) throw new Error(`${rel} llegó incompleto`);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, buf);
    next[rel] = f.hash;
    downloaded += 1;
  }
  // Lo que el administrador quitó se quita aquí, salvo que la persona lo haya cambiado.
  for (const [rel, h] of Object.entries(known)) {
    if (next[rel] !== undefined) continue;
    const abs = path.join(target, ...rel.split('/'));
    if (fs.existsSync(abs) && fileHash(fs.readFileSync(abs)) === h) { fs.rmSync(abs); removed += 1; }
  }
  return { files: next, downloaded, removed, skipped };
}

async function syncFolders(cfg, mapped, state, { prune = true } = {}) {
  const out = { uploaded: 0, downloaded: 0, removed: 0, skipped: [] };
  const alive = new Set();
  for (const p of mapped) {
    if (!shareOf(p).files) { for (const f of p.folders) alive.add(String(f.id)); continue; }
    for (const f of p.folders) {
      alive.add(String(f.id));
      const source = state.folderSources[f.id];
      if (cfg.role === 'admin' && source && fs.existsSync(source)) {
        const r = await uploadFolder(cfg, f.id, source);
        out.uploaded += r.uploaded + r.deleted;
      } else {
        const r = await downloadFolder(cfg, f, state.folderFiles[f.id] || {});
        state.folderFiles[f.id] = r.files;
        out.downloaded += r.downloaded;
        out.removed += r.removed;
        out.skipped.push(...r.skipped.map((x) => `${p.name}/${f.path}/${x}`));
      }
    }
  }
  if (prune) for (const id of Object.keys(state.folderFiles)) if (!alive.has(id)) delete state.folderFiles[id];
  return out;
}

// Administrador: repos que aparecieron en la carpeta de un proyecto compartido
// (el proyecto local con el mismo nombre) se suman al proyecto del equipo.
async function addNewRepos(state, opts) {
  const { openDb, listTags } = require('./db');
  const local = new Map(listTags(opts.db || openDb()).map((t) => [t.tag.toLowerCase(), t]));
  if (!local.size) return [];
  // La lista actual del hub (no la de la última sincronización): así un
  // proyecto recién compartido también se revisa.
  const admin = await adminState();
  const added = [];
  for (const full of admin.projects) {
    const tag = local.get(full.name.toLowerCase());
    if (!tag) continue;
    let found;
    try { found = reposOfTag(tag.tag, opts); } catch { continue; }
    const excluded = new Set(state.excludedRepos || []);
    const fresh = found.filter((r) => !full.repos.some((x) => x.host === r.host && x.slug.toLowerCase() === r.slug.toLowerCase())
      && !excluded.has(`${full.id}:${r.host}/${r.slug}`.toLowerCase()));
    if (!fresh.length) continue;
    await saveProject({ ...full, repos: [...full.repos, ...fresh.map((r) => ({ ...r, required: true }))] });
    added.push(...fresh.map((r) => ({ project: full.name, ...r })));
  }
  return added;
}

// --- Sincronizar ------------------------------------------------------------------------------------------------

// Sincronizar todo (biblioteca + todos los proyectos), o un solo proyecto con
// `projectId` (solo sus hechos, notas y carpetas compartidas; sin biblioteca).
async function sync(opts = {}, { projectId = null } = {}) {
  const cfg = requireConfig();
  const { openDb } = require('./db');
  const db = opts.db || openDb();
  const state = readState();
  state.cursors = state.cursors || {};
  const canWrite = cfg.role !== 'viewer';
  const one = projectId !== null && projectId !== undefined ? Number(projectId) : null;
  const inScope = (p) => one === null || p.id === one;
  const post = (body) => request(cfg.hub, 'POST', '/api/sync', { token: cfg.token, body: { cursors: state.cursors, device: cfg.device, ...(one !== null ? { projects: [one], library: false } : {}), ...body } });

  const addedRepos = cfg.role === 'admin' ? (await addNewRepos(state, { ...opts, db })).filter((x) => one === null || (state.projects || []).some((p) => p.id === one && p.name === x.project)) : [];
  const before = mapProjects(state.projects || [], db, cfg, state).filter(inScope);
  const changes = canWrite && one === null ? pendingChanges(opts) : [];
  const { notes, marks } = canWrite ? collectNotes(db, before, state) : { notes: [], marks: {} };

  let r = await post({ items: changes.map(({ hash, change, ...c }) => c), notes }); // eslint-disable-line no-unused-vars
  // Proyectos que dejaste en este PC: no se reciben (el hub los sigue enviando).
  const leftIds = new Set((state.leftProjects || []).map((x) => x.id));
  const dropLeft = (resp) => {
    if (resp.projects) {
      for (const lp of state.leftProjects || []) { const fresh = resp.projects.find((x) => x.id === lp.id); if (fresh) lp.name = fresh.name; }
      resp.projects = resp.projects.filter((x) => !leftIds.has(x.id));
    }
    if (resp.notes) resp.notes = resp.notes.filter((n) => !leftIds.has(n.project_id));
    return resp;
  };
  dropLeft(r);

  // Resultado de lo subido
  const conflicts = [];
  const restored = []; // cambios tuyos a algo del administrador: se vuelve a su versión
  let pushedItems = 0;
  for (const res of r.results.items) {
    const key = keyOf(res.kind, res.name);
    const mine = changes.find((c) => keyOf(c.kind, c.name) === key);
    if (res.status === 'ok') {
      pushedItems += 1;
      state.items[key] = mine.deleted ? { version: res.version, deleted: true } : { version: res.version, hash: mine.hash };
      delete state.conflicts[key];
    } else if (res.status === 'conflict') {
      conflicts.push(key);
      state.conflicts[key] = { current: res.current, at: new Date().toISOString() };
    } else if (res.status === 'locked' && res.current) {
      // Lo publicó el administrador: solo él lo cambia. Tu copia vuelve a la del equipo.
      writeLocalItem(res.current, opts);
      state.items[key] = { version: res.current.version, hash: hashItem(res.current) };
      delete state.conflicts[key];
      restored.push(key);
    }
  }
  const pushedNotes = r.results.notes.filter((n) => n.status === 'ok').length;
  if (canWrite) applyMarks(state, marks, notes, r.results.notes);

  // Biblioteca (solo en la sincronización completa)
  let pulledItems = 0;
  if (r.items) {
    const local = localItems(opts);
    const remoteKeys = new Set(r.items.map((i) => keyOf(i.kind, i.name)));
    // Quién publicó cada elemento: lo del administrador es de solo lectura para los demás.
    state.itemMeta = Object.fromEntries(r.items.map((i) => [keyOf(i.kind, i.name), { owner: i.owner || null, locked: !!i.locked }]));
    for (const item of r.items) {
      const key = keyOf(item.kind, item.name);
      if (state.conflicts[key]) continue; // se resuelve a mano
      const st = state.items[key];
      const loc = local.get(key);
      // Lo que publicó el administrador es de solo lectura para los demás: como a un
      // lector, cualquier cambio local se pisa con la versión del equipo.
      const mayEdit = canWrite && (cfg.role === 'admin' || !item.locked);
      const locallyEdited = mayEdit && loc && (!st || st.hash !== hashItem(loc));
      if (locallyEdited && (!st || st.version !== item.version)) {
        conflicts.push(key);
        state.conflicts[key] = { current: item, at: new Date().toISOString() };
        continue;
      }
      if (locallyEdited) continue;
      if (item.deleted) {
        if (loc) { removeLocalItem(item.kind, item.name, opts); pulledItems += 1; }
        state.items[key] = { version: item.version, deleted: true };
      } else if (!st || st.version !== item.version || !loc || (!mayEdit && st.hash !== hashItem(loc))) {
        writeLocalItem(item, opts);
        state.items[key] = { version: item.version, hash: hashItem(item) };
        pulledItems += 1;
      }
    }
    // Lo que ya no te llega (te quitaron de su audiencia): se quita si no lo cambiaste.
    for (const [key, st] of Object.entries(state.items)) {
      if (remoteKeys.has(key) || st.deleted) continue;
      const loc = local.get(key);
      if (!loc || st.hash === hashItem(loc) || !canWrite) {
        const [k, n] = key.split('/');
        if (loc) { removeLocalItem(k, n, opts); pulledItems += 1; }
        delete state.items[key];
      }
    }
    // Un lector no conserva nada que no esté en el hub.
    if (!canWrite) for (const key of local.keys()) if (!remoteKeys.has(key)) { const [k, n] = key.split('/'); removeLocalItem(k, n, opts); }
  }

  // Si el administrador activó un tipo que antes no se compartía, se vuelve a
  // pedir el proyecto desde el principio (lo repetido se descarta al guardarlo).
  const prevShare = new Map((state.projects || []).map((p) => [p.id, shareOf(p)]));
  const reopened = r.projects.filter((p) => prevShare.has(p.id) && Object.keys(SHARE_DEFAULT).some((k) => shareOf(p)[k] && !prevShare.get(p.id)[k]));
  for (const p of reopened) state.cursors[p.id] = 0;
  let reopenedNotes = 0;
  if (reopened.length) {
    // Con la configuración nueva: lo recién activado también sube ahora.
    const extra = canWrite ? collectNotes(db, mapProjects(reopened, db, cfg, state).filter(inScope), state) : { notes: [], marks: {} };
    const r3 = await request(cfg.hub, 'POST', '/api/sync', { token: cfg.token, body: { cursors: state.cursors, device: cfg.device, projects: reopened.map((p) => p.id), library: false, items: [], notes: extra.notes } });
    reopenedNotes = r3.results.notes.filter((n) => n.status === 'ok').length;
    applyMarks(state, extra.marks, extra.notes, r3.results.notes);
    r.notes = r.notes.concat(dropLeft(r3).notes);
    Object.assign(r.cursors, r3.cursors);
  }

  // Proyectos y hechos/notas (puede venir en varias tandas)
  state.projects = r.projects;
  const mapped = mapProjects(r.projects, db, { ...cfg, hubName: r.hub.name }, state);
  const warnings = ensureTags(mapped, db, state);
  let incoming = [...(state.unplaced || []), ...r.notes];
  Object.assign(state.cursors, r.cursors);
  // Proyectos que aparecen ahora (recién compartidos o asignados, o con carpetas
  // recién encontradas): sus hechos y notas suben en esta misma sincronización.
  let extraNotes = 0;
  if (canWrite) {
    const had = new Map(before.map((p) => [p.id, p.roots.join('|')]));
    const fresh = mapped.filter(inScope).filter((p) => p.roots.length && had.get(p.id) !== p.roots.join('|'));
    const extra = collectNotes(db, fresh, state);
    if (extra.notes.length) {
      const r2 = dropLeft(await post({ items: [], notes: extra.notes }));
      extraNotes = r2.results.notes.filter((n) => n.status === 'ok').length;
      incoming = incoming.concat(r2.notes);
      Object.assign(state.cursors, r2.cursors);
      applyMarks(state, extra.marks, extra.notes, r2.results.notes);
    } else applyMarks(state, extra.marks, [], []);
  }
  while (r.more) {
    r = dropLeft(await post({ items: [], notes: [] }));
    incoming = incoming.concat(r.notes);
    Object.assign(state.cursors, r.cursors);
  }
  const { placed, left } = placeNotes(db, incoming, mapped, r.user.id, cfg.device || null);
  state.unplaced = left;

  // Repos requeridos que llegaron al proyecto y no están en este disco.
  const known = new Set(state.knownRepos || []);
  const newRequired = [];
  for (const p of mapped.filter(inScope)) {
    for (const repo of p.repos) {
      const key = `${p.id}:${repo.host}/${repo.slug}`;
      if (!known.has(key) && (state.knownRepos || []).length && repo.required && !repo.root) newRequired.push({ project: p.name, path: repo.path, slug: repo.slug, clone: repo.clone });
      known.add(key);
    }
  }
  state.knownRepos = [...known];
  const folders = await syncFolders(cfg, mapped.filter(inScope), state, { prune: one === null });
  // Reportes de actividad de los invitados (el administrador no se reporta).
  let reportsSent = 0;
  try {
    const r4 = await require('./reports').sendAll({ db, mapped, state, cfg: { ...cfg, role: r.user.role }, call: (method, pathname, body) => request(cfg.hub, method, pathname, { token: cfg.token, body }), onlyProject: one, summaries: opts.summaries });
    reportsSent = r4.sent;
  } catch (e) { warnings.push(`Reportes: ${e.message}`); }
  // Instrucciones del equipo en los CLAUDE.md / AGENTS.md que ya existan en sus proyectos.
  let instructions = [];
  if (one === null) {
    try {
      const pinst = require('./project-instructions');
      if (pinst.enabled(cfg)) instructions = pinst.apply(mapped, r.hub.name, state);
      else if ((state.instructionFiles || []).length) pinst.removeAll(state);
    } catch (e) { warnings.push(`Instrucciones en CLAUDE.md / AGENTS.md: ${e.message}`); }
  }
  // graphify y codebase-memory-mcp en los repos del equipo (en segundo plano).
  let codeTools = null;
  if (one === null && !opts.noCodeTools) {
    try {
      const ct = require('./code-tools');
      if (ct.enabled(cfg) && mapped.some((p) => p.roots.length)) codeTools = { started: ct.runInBackground(), missing: ct.missing() };
    } catch (e) { warnings.push(`Herramientas de código: ${e.message}`); }
  }
  // Tus skills y agentes de cada proyecto: entre tus PCs y dentro de sus repos.
  let myItems = null;
  if (one === null) {
    try {
      const pi = require('./project-items');
      myItems = await pi.sync({ state, call: (method, pathname, body) => request(cfg.hub, method, pathname, { token: cfg.token, body }), visible: new Set(mapped.map((p) => p.id)) });
      myItems.install = pi.install(mapped).filter((x) => x.status !== 'ok');
    } catch (e) { warnings.push(`Tus skills y agentes de proyecto: ${e.message}`); }
  }
  const now = new Date().toISOString();
  if (one === null) state.lastSync = now;
  state.projectSync = { ...(state.projectSync || {}), ...Object.fromEntries(mapped.filter(inScope).map((p) => [p.id, now])) };
  writeState(state);
  updateConfig({ role: r.user.role, name: r.user.name, userId: r.user.id, hubName: r.hub.name, ...(one === null ? { lastSync: now } : {}), lastError: null });

  // Proyectos del equipo sin ningún repo en este PC ni carpeta elegida: se buscan
  // en el PC (una vez al día por proyecto) por si ya estaban clonados en otra
  // parte. Si aparecen, se sincroniza otra vez para dejar hechos y notas en ellos.
  if (one === null && !opts.noDiscover) {
    const tried = state.discoverTried || {};
    const due = mapped.filter((p) => !p.roots.length && !(state.localFolders || {})[p.id]
      && (!tried[p.id] || Date.now() - Date.parse(tried[p.id]) > 86400000));
    if (due.length) {
      let discovered = [];
      try {
        discovered = discover(opts).filter((x) => x.found.length && due.some((p) => p.id === x.id))
          .map((x) => ({ project: x.name, folder: x.folder, found: x.found.length, missing: x.missing.map((m) => m.path) }));
      } catch (e) { warnings.push(`Buscar repos en este PC: ${e.message}`); }
      const st = readState();
      st.discoverTried = { ...(st.discoverTried || {}), ...Object.fromEntries(due.map((p) => [p.id, now])) };
      writeState(st);
      if (discovered.length) {
        const again = await sync({ ...opts, noDiscover: true }, { projectId });
        return { ...again, discovered, pulled: { items: again.pulled.items + pulledItems, notes: again.pulled.notes + placed } };
      }
    }
  }

  const report = library.sync(opts);
  return {
    scope: one === null ? 'all' : one,
    reports: reportsSent,
    pushed: { items: pushedItems, notes: pushedNotes + extraNotes + reopenedNotes },
    pulled: { items: pulledItems, notes: placed },
    conflicts,
    restored,
    myItems,
    instructions,
    codeTools,
    unplaced: left.length,
    addedRepos,
    newRequired,
    missingRequired: mapped.filter(inScope).flatMap((p) => p.repos.filter((x) => x.required && !x.root).map((x) => ({ project: p.name, path: x.path, slug: x.slug, clone: x.clone }))),
    folders,
    projects: mapped.filter(inScope).map((p) => ({ name: p.name, found: p.roots.length, repos: p.repos.length, folders: p.folders.length })),
    warnings,
    report,
  };
}

async function safeSync(opts, scope) {
  try { return await sync(opts, scope); } catch (e) {
    updateConfig({ lastError: e.message, lastErrorAt: new Date().toISOString() });
    throw e;
  }
}

// Conflicto: quedarse con la versión del equipo o subir la propia encima.
function resolveConflict(kind, name, choice, opts = {}) {
  const state = readState();
  const key = keyOf(kind, name);
  const c = state.conflicts[key];
  if (!c) throw new Error('No hay conflicto en ese elemento');
  const current = c.current;
  if (choice === 'theirs') {
    if (!current || current.deleted) { removeLocalItem(kind, name, opts); state.items[key] = { version: current ? current.version : 0, deleted: true }; }
    else { writeLocalItem(current, opts); state.items[key] = { version: current.version, hash: hashItem(current) }; }
  } else if (choice === 'mine') {
    // Se toma la versión del equipo como base: en la próxima sincronización sube la tuya.
    state.items[key] = current ? { version: current.version, hash: 'local' } : { version: null };
    if (!current) delete state.items[key];
  } else throw new Error('Elige theirs o mine');
  delete state.conflicts[key];
  writeState(state);
  library.sync(opts);
  return { resolved: key, choice };
}

// --- Sesiones de cada usuario en este PC --------------------------------------------------------------------
// Cerrar sesión no borra nada: lo recibido de ese usuario (estado, biblioteca del
// equipo, skills y agentes propios por proyecto, clave de la bóveda) se aparta en
// sessions/<hub+usuario>/ y vuelve a su sitio cuando ese mismo usuario entra otra
// vez. Así otro usuario empieza limpio y no sube como suyo lo del anterior.

const sessionsDir = () => path.join(dataDir(), 'sessions');
const sessionKey = (hub, userId) => crypto.createHash('sha256').update(`${hub}#${userId}`).digest('hex').slice(0, 16);
const projectLibDir = () => path.join(dataDir(), 'project-library');
const vaultKeyFile = () => path.join(dataDir(), 'vault.key');

// Lo que se aparta y se recupera: [nombre dentro de la sesión, ruta en uso].
const sessionParts = (opts) => [
  ['team-state.json', stateFile()],
  ['team-library', teamDirOf(opts)],
  ['project-library', projectLibDir()],
  ['vault.key', vaultKeyFile()],
];

function moveAside(from, to) {
  if (!fs.existsSync(from)) return;
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try { fs.renameSync(from, to); } catch { fs.cpSync(from, to, { recursive: true }); fs.rmSync(from, { recursive: true, force: true }); }
}

function parkSession(cfg, opts = {}) {
  const dir = path.join(sessionsDir(), sessionKey(cfg.hub, cfg.userId));
  for (const [name, live] of sessionParts(opts)) moveAside(live, path.join(dir, name));
  const { token, ...meta } = cfg; // eslint-disable-line no-unused-vars
  writeJsonFile(path.join(dir, 'session.json'), { ...meta, parkedAt: new Date().toISOString() });
  return dir;
}

// Si quedó el estado de otra sesión sin su configuración (algo se interrumpió), lo
// de esa sesión se aparta también, para no mezclarlo con el usuario que entra.
function setAsideStray(opts = {}) {
  if (!fs.existsSync(stateFile())) return null;
  const stray = sessionParts(opts).filter(([, live]) => fs.existsSync(live));
  if (!stray.length) return null;
  const dir = path.join(sessionsDir(), `sin-usuario-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  for (const [name, live] of stray) moveAside(live, path.join(dir, name));
  return dir;
}

// Lo apartado de este usuario en este hub, si lo hay.
function parkedSession(hub, userId) {
  const dir = path.join(sessionsDir(), sessionKey(hub, userId));
  const meta = readJsonFile(path.join(dir, 'session.json'), null);
  return meta ? { dir, meta } : null;
}

// Empezar la sesión de un usuario: recupera lo suyo o parte de cero.
function startSession(cfg, opts = {}) {
  setAsideStray(opts);
  const parked = parkedSession(cfg.hub, cfg.userId);
  if (parked) {
    for (const [name, live] of sessionParts(opts)) moveAside(path.join(parked.dir, name), live);
    // Mismo PC y mismo usuario: se conserva su identidad de PC y sus preferencias.
    const keep = Object.fromEntries(['workspace', 'codeTools', 'projectInstructions'].filter((k) => parked.meta[k] !== undefined && cfg[k] === undefined).map((k) => [k, parked.meta[k]]));
    writeConfig({ ...cfg, ...keep, ...(parked.meta.device ? { device: parked.meta.device } : {}) });
    fs.rmSync(parked.dir, { recursive: true, force: true });
  } else {
    writeConfig(cfg);
  }
  if (!fs.existsSync(stateFile())) writeState(emptyState());
  return { restored: !!parked };
}

// Último usuario que cerró sesión en este PC (para rellenar el formulario de entrar).
function lastSession() {
  let best = null;
  try {
    for (const d of fs.readdirSync(sessionsDir())) {
      const m = readJsonFile(path.join(sessionsDir(), d, 'session.json'), null);
      if (m && m.hub && (!best || m.parkedAt > best.parkedAt)) best = m;
    }
  } catch { /* sin sesiones */ }
  return best && { hub: best.hub, name: best.name, hubName: best.hubName, username: best.username || null };
}

// Cerrar sesión: el hub invalida la clave de este PC y lo de este usuario se aparta
// (no se borra). Después puede entrar otra persona, o la misma, con su usuario.
async function logout(opts = {}) {
  const cfg = readConfig();
  if (!cfg) return { loggedOut: false };
  let username = null;
  let hubRevoked = false;
  let hubNote = null;
  try {
    const acc = (await request(cfg.hub, 'GET', '/api/me', { token: cfg.token })).account || {};
    username = acc.username || null;
    // Sin contraseña no podría volver a entrar (salvo el administrador, con su clave).
    if (!acc.hasPassword && cfg.role !== 'admin' && !opts.force) {
      throw Object.assign(new Error('Antes de cerrar sesión crea tu usuario y contraseña (Mi cuenta): si no, no podrás volver a entrar sin pedir un enlace.'), { code: 'NO_PASSWORD' });
    }
    const r = await request(cfg.hub, 'POST', '/api/logout', { token: cfg.token, body: {} });
    hubRevoked = !!r.revoked;
    hubNote = r.note || null;
  } catch (e) {
    if (e.code === 'NO_PASSWORD') throw e;
    // Sin conexión, hub antiguo o clave ya revocada: se cierra igual en este PC.
    hubNote = e.status === 401 ? 'La clave ya no era válida en el hub.' : `No se pudo avisar al hub (${e.message}): la clave de este PC se borró igualmente.`;
  }
  parkSession({ ...cfg, username }, opts);
  fs.rmSync(configFile(), { force: true });
  library.sync(opts); // lo del equipo deja de estar en tus agentes hasta que vuelvas a entrar
  return { loggedOut: true, name: cfg.name, hubRevoked, note: hubNote };
}

// --- Conectar, unirse, recuperar, salir -----------------------------------------------------------------------

// La primera vez, el administrador mueve su biblioteca personal a la del
// equipo (con respaldo): desde entonces vive en el hub.
function movePersonalToTeam(opts = {}) {
  const personal = library.listLibrary(opts);
  const names = { skills: personal.skills.filter((i) => !i.error).map((i) => i.name), agents: personal.agents.filter((i) => !i.error).map((i) => i.name) };
  if (!names.skills.length && !names.agents.length) return { skills: 0, agents: 0 };
  const lib = opts.libDir || library.libraryDir();
  const team = teamDirOf(opts);
  const backup = path.join(path.dirname(lib), 'library-backups', `antes-del-equipo-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.cpSync(lib, backup, { recursive: true });
  for (const kind of ['skills', 'agents']) {
    fs.mkdirSync(path.join(team, kind), { recursive: true });
    for (const name of names[kind]) {
      const from = kind === 'skills' ? path.join(lib, 'skills', name) : path.join(lib, 'agents', `${name}.md`);
      const to = kind === 'skills' ? path.join(team, 'skills', name) : path.join(team, 'agents', `${name}.md`);
      if (fs.existsSync(to)) continue;
      fs.cpSync(from, to, { recursive: true });
      fs.rmSync(from, { recursive: true, force: true });
    }
  }
  return { skills: names.skills.length, agents: names.agents.length, backup };
}

async function connectAdmin(hubUrl, adminToken, opts = {}) {
  const hub = normalizeHub(hubUrl);
  if (readConfig()) throw new Error('Ya hay un equipo conectado: desconéctalo primero');
  const token = String(adminToken || '').trim();
  const me = await request(hub, 'GET', '/api/me', { token });
  if (me.user.role !== 'admin') throw new Error('Esa clave no es de administrador');
  const { restored } = startSession({ role: 'admin', hub, token, name: me.user.name, userId: me.user.id, hubName: me.hub.name, connectedAt: new Date().toISOString() }, opts);
  const moved = restored ? { skills: 0, agents: 0 } : movePersonalToTeam(opts);
  const result = await safeSync(opts);
  return { ...result, moved };
}

// --- ¿Ya tienes el proyecto en este PC? ----------------------------------------------------------------------
// Un invitado puede tener los repos clonados desde antes, en cualquier carpeta
// y con cualquier nombre. Antes de pedirle que clone nada, se buscan en su PC
// por su remoto de GitHub; la carpeta que los contiene pasa a ser la del proyecto.

const HOME_SKIP = /^(snap|Library|AppData|Applications|Games|go|miniconda3|anaconda3|Android|Steam)$/;

// Repos clonados en el home (hasta 5 niveles) cuyo remoto está entre `wanted`
// (claves "host/slug" en minúsculas). Se detiene al encontrarlos todos.
function findClones(wanted, { home = os.homedir(), depth = 5, maxEntries = 60000 } = {}) {
  const { detectRepo, SCAN_SKIP } = require('./repos');
  const cache = new Map();
  const found = new Map();
  let seen = 0;
  const walk = (dir, level) => {
    if (found.size >= wanted.size || seen > maxEntries) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (++seen > maxEntries || found.size >= wanted.size) return;
      if (!e.isDirectory() || SCAN_SKIP.test(e.name) || (level === 1 && HOME_SKIP.test(e.name))) continue;
      const child = path.join(dir, e.name);
      if (fs.existsSync(path.join(child, '.git'))) {
        const info = detectRepo(child, cache);
        const key = info && info.remote ? `${info.remote.host}/${info.remote.slug}`.toLowerCase() : null;
        if (key && wanted.has(key) && !found.has(key)) found.set(key, info.root);
      } else if (level < depth) walk(child, level + 1);
    }
  };
  walk(home, 1);
  return found;
}

// Carpeta común a varias rutas (o la carpeta padre si es una sola).
function commonFolder(roots) {
  if (roots.length === 1) return path.dirname(roots[0]);
  const parts = roots.map((r) => r.split(path.sep));
  const out = [];
  for (let i = 0; i < parts[0].length; i += 1) {
    if (parts.every((p) => p[i] === parts[0][i])) out.push(parts[0][i]); else break;
  }
  return out.join(path.sep) || path.sep;
}

// Qué hay y qué falta de cada proyecto en este PC (para la guía y la vista).
function projectSummary(m) {
  return {
    id: m.id, name: m.name, folder: m.folder, folderSource: m.folderSource,
    found: m.repos.filter((r) => r.root).map((r) => ({ path: r.path, slug: r.slug, root: r.root })),
    missing: m.repos.filter((r) => !r.root).map((r) => ({ path: r.path, slug: r.slug, required: r.required, clone: r.clone })),
    folders: m.folders.map((f) => ({ path: f.path, target: f.target, present: fs.existsSync(f.target) })),
  };
}

function refreshTags(opts = {}) {
  const cfg = requireConfig();
  const { openDb } = require('./db');
  const db = opts.db || openDb();
  const state = readState();
  const mapped = mapProjects(state.projects || [], db, cfg, state);
  ensureTags(mapped, db, state);
  writeState(state);
  return mapped;
}

// Busca en el PC los repos de los proyectos del equipo. Si un proyecto aún no
// tiene carpeta propia, la carpeta donde están sus repos pasa a ser la suya.
function discover(opts = {}) {
  const cfg = requireConfig();
  const state = readState();
  const projects = state.projects || [];
  const wanted = new Set(projects.flatMap((p) => p.repos.map((r) => `${r.host}/${r.slug}`.toLowerCase())));
  const found = wanted.size ? findClones(wanted, { home: opts.home || os.homedir() }) : new Map();
  state.repoRoots = { ...(state.repoRoots || {}), ...Object.fromEntries(found) };
  state.localFolders = state.localFolders || {};
  const home = opts.home || os.homedir();
  const chosenNow = [];
  for (const p of projects) {
    if (state.localFolders[p.id]) continue;
    const roots = p.repos.map((r) => found.get(`${r.host}/${r.slug}`.toLowerCase())).filter(Boolean);
    if (!roots.length) continue;
    const folder = commonFolder(roots);
    // Nunca el home entero ni la raíz: ahí no hay "un proyecto".
    if (folder === home || folder === path.sep || !within(folder, home)) continue;
    state.localFolders[p.id] = folder;
    chosenNow.push(p.id);
  }
  writeState(state);
  const mapped = refreshTags(opts);
  return mapped.map((m) => ({ ...projectSummary(m), foundNow: chosenNow.includes(m.id) }));
}

// «El proyecto entero está en esta carpeta» (o null para volver a la sugerida).
function locate(projectRef, folder, opts = {}) {
  requireConfig();
  const state = readState();
  const ref = String(projectRef || '').trim().toLowerCase();
  const p = (state.projects || []).find((x) => String(x.id) === ref || x.name.toLowerCase() === ref);
  if (!p) throw new Error(`No tienes el proyecto «${projectRef}» (node bin/team.js guide los lista)`);
  state.localFolders = state.localFolders || {};
  if (folder) {
    const abs = path.resolve(String(folder).replace(/^~(?=$|[\\/])/, os.homedir()));
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error(`No existe la carpeta ${abs}`);
    state.localFolders[p.id] = abs;
  } else delete state.localFolders[p.id];
  writeState(state);
  const mapped = refreshTags(opts).find((m) => m.id === p.id);
  // Los documentos ya sincronizados que están en la carpeta nueva quedan anotados ahí.
  try { require('./docs').adoptNow(require('./docs').docRoots(p.name, opts)); } catch { /* se anotan al sincronizar */ }
  return projectSummary(mapped);
}

// Entrar con tu usuario en otro PC (enlace de un solo uso creado desde un PC
// donde ya entraste, o por el administrador). Este PC recibe tus proyectos, la
// biblioteca, los hechos y notas (también los tuyos) y tus skills y agentes.
// Ruta manual de un repo del proyecto (o null para volver a buscarlo solo).
function locateRepo(projectRef, repoPath, folder, opts = {}) {
  requireConfig();
  const state = readState();
  const ref = String(projectRef || '').trim().toLowerCase();
  const p = (state.projects || []).find((x) => String(x.id) === ref || x.name.toLowerCase() === ref);
  if (!p) throw new Error(`No tienes el proyecto «${projectRef}»`);
  const repo = p.repos.find((r) => r.path === repoPath || r.slug.toLowerCase() === String(repoPath).toLowerCase());
  if (!repo) throw new Error(`«${p.name}» no tiene el repo «${repoPath}» (tiene: ${p.repos.map((r) => r.path).join(', ')})`);
  state.repoOverrides = state.repoOverrides || {};
  const key = `${p.id}/${repo.path}`;
  if (folder) {
    const abs = path.resolve(String(folder).replace(/^~(?=$|[\\/])/, os.homedir()));
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error(`No existe la carpeta ${abs}`);
    state.repoOverrides[key] = abs;
  } else delete state.repoOverrides[key];
  writeState(state);
  const m = refreshTags(opts).find((x) => x.id === p.id);
  const r = m.repos.find((x) => x.path === repo.path);
  return { project: p.name, path: r.path, slug: r.slug, root: r.root, manual: r.manual, mismatch: r.manualMismatch };
}

async function login(link, { workspace, ...opts } = {}) {
  const { hub, code } = parseLogin(link);
  if (readConfig()) throw new Error('Ya hay un equipo conectado en este PC: desconéctalo primero');
  const r = await request(hub, 'POST', '/api/login', { body: { code, label: os.hostname() } });
  return finishLogin(hub, r, { workspace, ...opts });
}

// Entrar con tu usuario y contraseña (creados en la pestaña Mi cuenta).
async function loginPassword(hubUrl, username, password, { workspace, ...opts } = {}) {
  const hub = normalizeHub(hubUrl);
  if (readConfig()) throw new Error('Ya hay un equipo conectado en este PC: desconéctalo primero');
  if (!username || !password) throw new Error('Escribe tu usuario y tu contraseña');
  const r = await request(hub, 'POST', '/api/login-password', { body: { username, password, label: os.hostname() } });
  return finishLogin(hub, r, { workspace, ...opts });
}

// Lo común al entrar en un PC nuevo: configuración, sincronizar, buscar tus repos.
async function finishLogin(hub, r, { workspace, ...opts }) {
  const parked = parkedSession(hub, r.user.id);
  const ws = workspace ? path.resolve(String(workspace).replace(/^~(?=$|[\\/])/, os.homedir()))
    : (parked && parked.meta.workspace) || path.join(os.homedir(), folderSlug(r.hub.name));
  const { restored } = startSession({ role: r.user.role, hub, token: r.token, name: r.user.name, userId: r.user.id, hubName: r.hub.name, workspace: ws, joinedAt: new Date().toISOString(), device: newDevice(), via: 'login' }, opts);
  let result = await safeSync(opts);
  const found = discover(opts).map((x) => ({ ...x, foundNow: x.folderSource === 'chosen' }));
  if (found.some((x) => x.found.length)) {
    const again = await safeSync(opts);
    result = { ...again, pulled: { items: result.pulled.items + again.pulled.items, notes: result.pulled.notes + again.pulled.notes } };
  }
  return { ...result, role: r.user.role, name: r.user.name, workspace: ws, guide: guide(opts), found, restored };
}

// graphify y codebase-memory-mcp en los repos de los proyectos del equipo de este PC.
function prepareCodeTools(opts = {}) {
  const ct = require('./code-tools');
  const repos = guide(opts).flatMap((p) => p.roots.map((root) => ({ project: p.name, root })));
  return ct.withLock(() => ct.prepare(repos, opts));
}
function setCodeTools(on) { requireConfig(); updateConfig({ codeTools: !!on }); return { on: !!on }; }

// Encender o apagar las instrucciones del equipo (CLAUDE.md / AGENTS.md y al iniciar sesión).
function setProjectInstructions(on) {
  requireConfig();
  updateConfig({ projectInstructions: !!on });
  if (!on) { const st = readState(); require('./project-instructions').removeAll(st); writeState(st); }
  return { on: !!on };
}

// Tu cuenta: usuario y si ya tienes contraseña.
const account = async () => (await call('GET', '/api/me')).account;
// Crear o cambiar tu usuario y contraseña (si ya tenías, hace falta la actual).
const setPassword = ({ username, password, current }) => call('POST', '/api/password', { username, password, current });
// Administrador: quitar la contraseña de alguien (volverá a crearla tras entrar con un enlace).
const resetPassword = (userId) => { requireConfig('admin'); return call('DELETE', `/api/users/${Number(userId)}/password`); };

// Enlace para entrar con tu usuario en otro PC (o, si eres administrador, con el de otra persona).
const LINK_MINUTES = [15, 30, 60, 240, 1440, 10080];
const createLoginLink = (userId = null, minutes = null) => call('POST', '/api/login-codes', {
  ...(userId ? { userId: Number(userId) } : {}),
  ...(LINK_MINUTES.includes(Number(minutes)) ? { minutes: Number(minutes) } : {}),
});
const listDevices = () => call('GET', '/api/devices');
// Resumen (historial) de un proyecto: lo del administrador solo lo ve el administrador.
const projectHistory = (projectId, limit = 300) => call('GET', `/api/projects/${Number(projectId)}/history?limit=${Number(limit) || 300}`);
const revokeDevice = (id) => call('DELETE', `/api/devices/${Number(id)}`);

async function join(link, name, { workspace, ...opts } = {}) {
  const { hub, code } = parseInvite(link);
  if (readConfig()) throw new Error('Ya hay un equipo conectado: desconéctalo primero');
  const who = String(name || '').trim();
  if (!who) throw new Error('Falta tu nombre (así te verá el administrador)');
  const r = await request(hub, 'POST', '/api/join', { body: { code, name: who } });
  const ws = workspace ? path.resolve(String(workspace).replace(/^~(?=$|[\\/])/, os.homedir())) : path.join(os.homedir(), folderSlug(r.hub.name));
  startSession({ role: r.user.role, hub, token: r.token, name: r.user.name, userId: r.user.id, hubName: r.hub.name, workspace: ws, joinedAt: new Date().toISOString(), device: newDevice() }, opts);
  let result = await safeSync(opts);
  // ¿Ya tenía los repos clonados? Se buscan antes de pedirle que clone nada, y
  // se vuelve a sincronizar para dejar hechos y notas en esas carpetas.
  // (Al unirse se parte de cero: toda carpeta elegida al terminar se encontró ahora.)
  const found = discover(opts).map((x) => ({ ...x, foundNow: x.folderSource === 'chosen' }));
  if (found.some((x) => x.found.length)) {
    const again = await safeSync(opts);
    // Lo recibido cuenta las dos pasadas; el estado de los proyectos, el de la segunda.
    result = { ...again, pulled: { items: result.pulled.items + again.pulled.items, notes: result.pulled.notes + again.pulled.notes } };
  }
  return { ...result, role: r.user.role, workspace: ws, guide: guide(opts), found };
}

// Si se dañó la PC del administrador: con el código de recuperación se vuelve
// a tener la clave (el hub entrega un código nuevo, que hay que guardar).
async function restore(hubUrl, code, opts = {}) {
  const hub = normalizeHub(hubUrl);
  if (readConfig()) throw new Error('Ya hay un equipo conectado: desconéctalo primero');
  const r = await request(hub, 'POST', '/api/recover', { body: { code: String(code || '').trim() } });
  startSession({ role: 'admin', hub, token: r.token, name: r.user.name, userId: r.user.id, hubName: r.hub.name, connectedAt: new Date().toISOString() }, opts);
  const result = await safeSync(opts);
  return { ...result, recoveryCode: r.recoveryCode };
}

// Salir: se borra la clave y lo del equipo de este equipo. El administrador
// conserva su biblioteca: vuelve a su biblioteca personal (lo que no choque).
function leave(opts = {}) {
  const cfg = readConfig();
  if (!cfg) return { left: false };
  const state = readState();
  const team = teamDirOf(opts);
  if (cfg.role === 'admin' && fs.existsSync(team)) {
    const lib = opts.libDir || library.libraryDir();
    for (const kind of ['skills', 'agents']) {
      const dir = path.join(team, kind);
      if (!fs.existsSync(dir)) continue;
      fs.mkdirSync(path.join(lib, kind), { recursive: true });
      for (const f of fs.readdirSync(dir)) {
        const to = path.join(lib, kind, f);
        if (!fs.existsSync(to)) fs.cpSync(path.join(dir, f), to, { recursive: true });
      }
    }
  }
  try {
    const { openDb, deleteTag } = require('./db');
    const db = opts.db || openDb();
    for (const t of state.managedTags || []) deleteTag(db, t);
  } catch { /* sin base: nada que quitar */ }
  // Las instrucciones del equipo que se añadieron a CLAUDE.md / AGENTS.md se quitan.
  try { require('./project-instructions').removeAll(state); } catch { /* nada que quitar */ }
  fs.rmSync(configFile(), { force: true });
  fs.rmSync(stateFile(), { force: true });
  fs.rmSync(path.join(dataDir(), 'vault.key'), { force: true }); // la clave de la información relevante
  fs.rmSync(team, { recursive: true, force: true });
  library.sync(opts);
  return { left: true, role: cfg.role };
}

// --- Salir de un proyecto, quitar carpetas y renombrar ------------------------------------------------------

// Proyecto del equipo que corresponde a un proyecto local (por nombre).
function teamProjectOf(tagName, state = readState()) {
  const n = String(tagName || '').toLowerCase();
  return (state.projects || []).find((p) => p.name.toLowerCase() === n) || null;
}

// Dejar de recibir un proyecto del equipo en este PC. No se borra nada: su memoria
// y sus carpetas siguen aquí; solo se deshace el agrupamiento que creó el equipo y
// deja de sincronizarse. Se puede volver con rejoinProject.
function leaveProject(ref, opts = {}) {
  if (requireConfig().role === 'admin') throw new Error('Eres el administrador: para quitar un proyecto del equipo usa «Eliminar el proyecto del equipo» (pestaña Compartir)');
  const state = readState();
  const key = String(ref).toLowerCase();
  const p = (state.projects || []).find((x) => String(x.id) === key || x.name.toLowerCase() === key);
  if (!p) throw new Error(`No recibes ningún proyecto «${ref}» del equipo`);
  const { openDb, deleteTag } = require('./db');
  const db = opts.db || openDb();
  if ((state.managedTags || []).includes(p.name)) {
    deleteTag(db, p.name);
    state.managedTags = state.managedTags.filter((t) => t !== p.name);
  }
  state.leftProjects = [...(state.leftProjects || []).filter((x) => x.id !== p.id), { id: p.id, name: p.name, at: new Date().toISOString() }];
  state.projects = state.projects.filter((x) => x.id !== p.id);
  writeState(state);
  return { left: true, id: p.id, name: p.name };
}

const leftProjects = () => (readConfig() ? readState().leftProjects || [] : []);

async function rejoinProject(id, opts = {}) {
  requireConfig();
  const state = readState();
  const lp = (state.leftProjects || []).find((x) => x.id === Number(id));
  if (!lp) throw new Error('Ese proyecto no está entre los que dejaste');
  state.leftProjects = state.leftProjects.filter((x) => x.id !== lp.id);
  state.cursors = { ...(state.cursors || {}), [lp.id]: 0 }; // se vuelve a pedir desde el principio
  writeState(state);
  const result = await safeSync(opts);
  return { ...result, rejoined: lp.name };
}

// Al cambiar las carpetas de un proyecto local: si es del equipo, las que se quitan
// quedan apartadas (la sincronización no las vuelve a añadir) y las que se añaden
// dejan de estarlo.
function noteTagRoots(tagName, before, after) {
  if (!readConfig()) return;
  const state = readState();
  const tp = teamProjectOf(tagName, state);
  if (!tp) return;
  const ex = new Set((state.excludedRoots || {})[tp.id] || []);
  for (const r of before) if (!after.includes(r)) ex.add(r);
  for (const r of after) ex.delete(r);
  state.excludedRoots = { ...(state.excludedRoots || {}), [tp.id]: [...ex] };
  if (!ex.size) delete state.excludedRoots[tp.id];
  writeState(state);
}

// Quitar una carpeta de un proyecto del equipo en este PC (aunque sea la última).
function excludeRoot(tagName, root, opts = {}) {
  requireConfig();
  const { openDb, listTags, setTag, deleteTag } = require('./db');
  const db = opts.db || openDb();
  const t = listTags(db).find((x) => x.tag.toLowerCase() === String(tagName).toLowerCase());
  if (!t || !t.roots.includes(root)) throw new Error('Esa carpeta no está en el proyecto');
  const rest = t.roots.filter((r) => r !== root);
  noteTagRoots(t.tag, t.roots, rest);
  if (!teamProjectOf(t.tag)) throw new Error(`«${t.tag}» no es un proyecto del equipo`);
  if (rest.length) setTag(db, { tag: t.tag, roots: rest, previous: t.tag });
  else {
    deleteTag(db, t.tag);
    const state = readState();
    state.managedTags = (state.managedTags || []).filter((x) => x !== t.tag);
    writeState(state);
  }
  return { tag: t.tag, roots: rest };
}

// Carpetas quitadas de un proyecto del equipo (para poder devolverlas).
function excludedRoots(tagName) {
  if (!readConfig()) return [];
  const state = readState();
  const tp = teamProjectOf(tagName, state);
  return tp ? (state.excludedRoots || {})[tp.id] || [] : [];
}

function restoreRoot(tagName, root, opts = {}) {
  requireConfig();
  const state = readState();
  const tp = teamProjectOf(tagName, state);
  if (!tp) throw new Error(`«${tagName}» no es un proyecto del equipo`);
  state.excludedRoots = state.excludedRoots || {};
  state.excludedRoots[tp.id] = (state.excludedRoots[tp.id] || []).filter((r) => r !== root);
  if (!state.excludedRoots[tp.id].length) delete state.excludedRoots[tp.id];
  const { openDb, listTags, setTag } = require('./db');
  const db = opts.db || openDb();
  const t = listTags(db).find((x) => x.tag.toLowerCase() === tp.name.toLowerCase());
  if (t) { if (!t.roots.includes(root)) setTag(db, { tag: t.tag, roots: [...t.roots, root], previous: t.tag }); }
  else if (fs.existsSync(root)) { setTag(db, { tag: tp.name, roots: [root] }); state.managedTags = [...new Set([...(state.managedTags || []), tp.name])]; }
  writeState(state);
  return { restored: root };
}

// Renombrar un proyecto. Si es del equipo, solo el administrador, y se cambia en el
// hub (todos lo verán con el nombre nuevo al sincronizar). Devuelve null si no es
// del equipo (entonces es solo local y lo renombra quien llama).
async function renameTeamProject(oldName, newName, opts = {}) {
  const cfg = readConfig();
  if (!cfg) return null;
  const state = readState();
  const tp = teamProjectOf(oldName, state);
  if (!tp || tp.name === newName) return null;
  if (cfg.role !== 'admin') throw new Error('Es un proyecto del equipo: solo el administrador puede cambiarle el nombre');
  const r = await call('PUT', `/api/projects/${tp.id}/name`, { name: newName }).catch((e) => {
    if (e.status === 404) throw new Error('El hub del equipo todavía no permite renombrar proyectos: hay que actualizarlo. El nombre no se cambió.');
    throw e;
  });
  const { openDb, listTags, setTag } = require('./db');
  const db = opts.db || openDb();
  const t = listTags(db).find((x) => x.tag === oldName);
  if (t) setTag(db, { tag: r.name, roots: t.roots, previous: t.tag });
  const st = readState();
  st.projects = (st.projects || []).map((p) => (p.id === tp.id ? { ...p, name: r.name } : p));
  st.managedTags = (st.managedTags || []).map((x) => (x === oldName ? r.name : x));
  writeState(st);
  return { id: tp.id, name: r.name, previous: oldName };
}

// --- Estado y guía de carpetas ----------------------------------------------------------------------------------

function guide(opts = {}) {
  const cfg = readConfig();
  if (!cfg) return [];
  const { openDb } = require('./db');
  const state = readState();
  return mapProjects(state.projects || [], opts.db || openDb(), cfg, state);
}

// Repos requeridos de los proyectos del equipo que faltan en este PC (para el
// recordatorio fijo del visor y del inicio de sesión de los agentes).
function missingRepos(opts = {}) {
  const left = new Set((readState().leftProjects || []).map((x) => Number(x.id)));
  return guide(opts).filter((p) => !left.has(Number(p.id))).flatMap((p) => p.repos.filter((r) => r.required && !r.root)
    .map((r) => ({ projectId: p.id, project: p.name, folder: p.folder, path: r.path, slug: r.slug, clone: r.clone })));
}

function status(opts = {}) {
  const cfg = readConfig();
  if (!cfg) return { connected: false, last: lastSession() };
  const { token, ...rest } = cfg; // eslint-disable-line no-unused-vars
  const state = readState();
  const pending = pendingChanges(opts);
  return {
    connected: true,
    ...rest,
    roleLabel: ROLE_LABEL[cfg.role],
    pending: pending.map(({ kind, name, change }) => ({ kind, name, change })),
    conflicts: Object.keys(state.conflicts || {}),
    projects: (state.projects || []).map((p) => ({
      id: p.id, name: p.name, repos: p.repos.length, general: !!p.general, lastSync: (state.projectSync || {})[p.id] || null,
      // Para reconocer en la vista una carpeta que ya contiene los repos de este proyecto.
      slugs: p.repos.map((r) => `${r.host}/${r.slug}`.toLowerCase()),
      folder: (state.localFolders || {})[p.id] || null,
      excluded: (state.excludedRoots || {})[p.id] || [], // carpetas que quitaste en este PC
    })),
    left: state.leftProjects || [], // proyectos que dejaste en este PC
    unplaced: (state.unplaced || []).length,
  };
}

// --- Administrador ----------------------------------------------------------------------------------------------

const adminState = () => { requireConfig('admin'); return call('GET', '/api/admin/state'); };
const createInvite = ({ note = '', days = 7, uses = 1, role = 'viewer', projectIds = [], groupIds = [] } = {}) => { requireConfig('admin'); return call('POST', '/api/invites', { note, days, uses, role, projectIds, groupIds }); };
const saveGroup = (group) => { requireConfig('admin'); return group.id ? call('PUT', `/api/groups/${Number(group.id)}`, group) : call('POST', '/api/groups', group); };
const deleteGroup = (id) => { requireConfig('admin'); return call('DELETE', `/api/groups/${Number(id)}`); };
// A quién llega un elemento de la biblioteca del equipo: { all } o { groups, users }.
const setItemAudience = (kind, name, audience) => { requireConfig('admin'); return call('PUT', `/api/items/${kind}/${encodeURIComponent(name)}/audience`, audience); };
// Qué se comparte en un proyecto (para cualquiera que lo vea; el acceso solo lo ve el administrador).
const projectDetails = (id) => call('GET', `/api/projects/${Number(id)}/details`);
const syncProject = (id, opts = {}) => safeSync(opts, { projectId: Number(id) });
const revokeInvite = (id) => { requireConfig('admin'); return call('DELETE', `/api/invites/${Number(id)}`); };
// Presencia: lo llama `team.js presence` (lanzado por los hooks). Asocia la
// carpeta de trabajo con los proyectos del equipo; fuera de ellos no se nombra ninguno.
async function presence({ client, cwd = '', ended = false }) {
  const cfg = readConfig();
  if (!cfg) return { ok: false };
  let projectIds = [];
  if (cwd && !ended) {
    const state = readState();
    const db = require('./db').openDb();
    projectIds = mapProjects(state.projects || [], db, cfg)
      .filter((p) => [...(p.roots || []), p.folder].filter(Boolean).some((r) => within(cwd, r)))
      .map((p) => p.id);
  }
  return call('POST', '/api/presence', { client, projectIds, ended });
}

// Equipos y miembros para cualquier rol. Un hub anterior (sin /api/directory) se suple con
// el estado de administración cuando quien pregunta es el administrador.
async function directory() {
  const cfg = requireConfig();
  try { return await call('GET', '/api/directory'); } catch (e) {
    if (e.status !== 404 || cfg.role !== 'admin') throw e;
    const st = await adminState();
    return { now: st.now, hub: st.hub, me: null, groups: st.groups, projects: st.projects, users: st.users.filter((u) => !u.revoked).map(({ id, name, role, created_at, last_seen, groups, presence }) => ({ id, name, role, created_at, last_seen, groups, presence })) };
  }
}
const presenceList = () => { requireConfig('admin'); return call('GET', '/api/admin/presence'); };

const setUserRole = (id, role) => { requireConfig('admin'); return call('PUT', `/api/users/${Number(id)}`, { role }); };
const revokeUser = (id) => { requireConfig('admin'); return call('DELETE', `/api/users/${Number(id)}`); };
const saveProject = (project) => {
  requireConfig('admin');
  return project.id ? call('PUT', `/api/projects/${Number(project.id)}`, project) : call('POST', '/api/projects', project);
};
const deleteProject = (id) => { requireConfig('admin'); return call('DELETE', `/api/projects/${Number(id)}`); };
async function renameHub(name) {
  requireConfig('admin');
  const r = await call('PUT', '/api/hub', { name });
  updateConfig({ hubName: r.name });
  return r;
}

// Repos de un proyecto local (etiqueta): lo que hay en sus carpetas, con la
// ruta de cada repo relativa a la carpeta del proyecto.
function reposOfTag(tagName, opts = {}) {
  const { openDb, listTags } = require('./db');
  const { detectRepo, reposInside } = require('./repos');
  const db = opts.db || openDb();
  const tag = listTags(db).find((t) => t.tag === tagName);
  if (!tag) throw new Error(`No existe el proyecto local «${tagName}»`);
  const cache = new Map();
  const repos = [];
  const add = (info, base) => {
    if (!info || !info.remote || repos.some((r) => r.slug === info.remote.slug && r.host === info.remote.host)) return;
    repos.push({ host: info.remote.host, slug: info.remote.slug, path: path.relative(base, info.root).split(path.sep).join('/') || path.basename(info.root), root: info.root });
  };
  for (const root of tag.roots) {
    const own = fs.existsSync(root) ? detectRepo(root, cache) : null;
    if (own && own.root === root) add(own, path.dirname(root));
    else if (fs.existsSync(root)) for (const r of reposInside(root, { depth: 4, cache })) add(r, root);
  }
  return repos;
}

async function shareTag(tagName, { access = [], opts = {} } = {}) {
  requireConfig('admin');
  const repos = reposOfTag(tagName, opts);
  if (!repos.length) throw new Error(`No encontré repos de GitHub en las carpetas de «${tagName}»`);
  const st = await adminState();
  const existing = st.projects.find((p) => p.name.toLowerCase() === tagName.toLowerCase());
  const merged = repos.map((r) => {
    const prev = existing && existing.repos.find((x) => x.host === r.host && x.slug === r.slug);
    return { ...r, required: prev ? prev.required : true };
  });
  const saved = await saveProject({ id: existing && existing.id, name: tagName, description: existing ? existing.description : '', repos: merged.map(({ root, ...r }) => r), access: existing ? existing.access : access }); // eslint-disable-line no-unused-vars
  // Se sincroniza ese proyecto para que este PC ya lo tenga como del equipo.
  try { await safeSync(opts, { projectId: saved.id }); } catch { /* se verá en la próxima sincronización */ }
  return saved;
}

// Novedades del equipo (el hub filtra: a quien no es administrador solo le
// llegan las de sus proyectos): las no vistas y, aparte, las no notificadas
// (para el aviso del escritorio).
async function events({ unseenOnly = false } = {}) {
  const cfg = requireConfig();
  const list = await call('GET', `/api/events?since=${unseenOnly ? cfg.lastSeenEvent || 0 : 0}`);
  return { events: list, unseen: list.filter((e) => e.id > (cfg.lastSeenEvent || 0)).length };
}
function markEventsSeen(id) {
  const cfg = requireConfig();
  updateConfig({ lastSeenEvent: Math.max(Number(id) || 0, cfg.lastSeenEvent || 0), lastNotifiedEvent: Math.max(Number(id) || 0, cfg.lastNotifiedEvent || 0) });
}
async function newForNotification() {
  const cfg = readConfig();
  if (!cfg) return [];
  let list;
  try { list = await call('GET', `/api/events?since=${cfg.lastNotifiedEvent || 0}`); } catch (e) {
    if (cfg.role !== 'admin' && e.status === 403) return []; // hub sin actualizar: aún solo para el administrador
    throw e;
  }
  const mine = list.filter((e) => e.user !== cfg.name || e.type === 'join');
  if (list.length) updateConfig({ lastNotifiedEvent: list[0].id });
  return mine;
}

// Carpeta compartida nueva: `localDir` es la carpeta de este PC que se sube;
// en el hub queda con su ruta relativa a la carpeta del proyecto.
async function addSharedFolder(projectId, localDir, opts = {}) {
  const cfg = requireConfig('admin');
  const dir = path.resolve(String(localDir || '').replace(/^~(?=$|[\\/])/, os.homedir()));
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`No existe la carpeta ${dir}`);
  const state = readState();
  // El proyecto puede ser recién compartido (aún no en la última sincronización): se busca en el hub.
  const p = (state.projects || []).find((x) => x.id === Number(projectId))
    || (await adminState()).projects.find((x) => x.id === Number(projectId));
  if (!p) throw new Error('No existe ese proyecto en el equipo');
  const { openDb, listTags } = require('./db');
  const tag = listTags(opts.db || openDb()).find((t) => t.tag.toLowerCase() === p.name.toLowerCase());
  const base = tag && tag.roots.find((r) => within(dir, r) && dir !== r);
  const rel = base ? path.relative(base, dir).split(path.sep).join('/') : path.basename(dir);
  const created = await call('POST', `/api/projects/${p.id}/folders`, { path: rel });
  state.folderSources[created.id] = dir;
  writeState(state);
  const up = await uploadFolder(cfg, created.id, dir);
  return { ...created, local: dir, uploaded: up.uploaded };
}

async function removeSharedFolder(folderId) {
  requireConfig('admin');
  await call('DELETE', `/api/folders/${Number(folderId)}`);
  const state = readState();
  delete state.folderSources[folderId];
  delete state.folderFiles[folderId];
  writeState(state);
  return { ok: true };
}

// Sugerencias de carpetas para compartir: subcarpetas (no repos) de las
// carpetas del proyecto local con ese nombre.
function folderCandidates(projectName, opts = {}) {
  const { openDb, listTags } = require('./db');
  const tag = listTags(opts.db || openDb()).find((t) => t.tag.toLowerCase() === String(projectName).toLowerCase());
  if (!tag) return [];
  const out = [];
  for (const root of tag.roots) {
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules') continue;
      const p = path.join(root, e.name);
      if (fs.existsSync(path.join(p, '.git'))) continue;
      out.push(p);
    }
  }
  return out.slice(0, 50);
}

// Un proyecto local (etiqueta) frente al equipo: qué se comparte y qué no, y
// (para el administrador) quién lo ve y por qué.
async function projectStatus(tagName, opts = {}) {
  const cfg = readConfig();
  if (!cfg) return { connected: false };
  const { openDb, listTags } = require('./db');
  const db = opts.db || openDb();
  const tag = listTags(db).find((t) => t.tag.toLowerCase() === String(tagName).toLowerCase());
  const state = readState();
  const isAdmin = cfg.role === 'admin';
  const admin = isAdmin ? await adminState() : null;
  const pool = isAdmin ? admin.projects : (state.projects || []);
  const tp = pool.find((p) => p.name.toLowerCase() === String(tagName).toLowerCase()) || null;
  const base = { connected: true, role: cfg.role, roleLabel: ROLE_LABEL[cfg.role], hubName: cfg.hubName, tag: tag ? tag.tag : tagName };
  if (!tp) return { ...base, shared: false };

  const details = await projectDetails(tp.id);
  const p = details.project;
  // Repos: los del equipo y los que hay en las carpetas locales pero no se comparten.
  let localRepos = [];
  try { localRepos = tag ? reposOfTag(tag.tag, opts) : []; } catch { localRepos = []; }
  const mapped = mapProjects([p], db, cfg)[0];
  const same = (a, b) => a.host === b.host && a.slug.toLowerCase() === b.slug.toLowerCase();
  const repos = [
    ...p.repos.map((r) => ({
      ...r, shared: true,
      localRoot: (mapped.repos.find((x) => same(x, r)) || {}).root || (localRepos.find((x) => same(x, r)) || {}).root || null,
      clone: (mapped.repos.find((x) => same(x, r)) || {}).clone,
    })),
    ...localRepos.filter((r) => !p.repos.some((x) => same(x, r))).map((r) => ({ ...r, shared: false })),
  ];
  // Carpetas: las compartidas y las subcarpetas (no repos) que no se comparten.
  const sources = state.folderSources || {};
  const folders = p.folders.map((f) => ({ ...f, shared: true, source: sources[f.id] || null, target: (mapped.folders.find((x) => x.id === f.id) || {}).target }));
  const sharedSources = new Set(Object.values(sources));
  const candidates = folderCandidates(tp.name, { db }).filter((c) => !sharedSources.has(c)
    && !p.folders.some((f) => tag && tag.roots.some((r) => path.join(r, ...f.path.split('/')) === c)));
  // Hechos y notas: los tuyos (subidos y pendientes) y los recibidos de otros.
  const roots = tag ? tag.roots : mapped.roots;
  const inRoots = (pp) => roots.some((r) => within(pp, r));
  const share = shareOf(p);
  const rows = db.prepare("SELECT id, kind, project_path, source FROM observations WHERE kind IN ('fact', 'note', 'user_prompt', 'session_summary')").all().filter((r) => inRoots(r.project_path));
  const marks = pushedMarks(state, tp.id);
  const canUpload = cfg.role !== 'viewer';
  const count = (setting) => {
    const ks = KINDS.filter((k) => k.setting === setting);
    const all = rows.filter((r) => ks.some((k) => k.local === r.kind));
    const mine = all.filter((r) => !String(r.source).startsWith('team'));
    const up = mine.filter((r) => { const k = ks.find((x) => x.local === r.kind); return r.id <= (marks[k.hub] || 0); });
    return {
      enabled: !!share[setting],
      mine: mine.length,
      uploaded: canUpload && share[setting] ? up.length : 0,
      pending: canUpload && share[setting] ? mine.length - up.length : 0,
      fromOthers: all.length - mine.length,
      inTeam: (details.byKind || []).filter((b) => ks.some((k) => k.hub === b.kind)).reduce((n, b) => n + b.n, 0),
    };
  };
  const notes = { facts: count('facts'), notes: count('notes'), memories: count('memories'), canUpload };
  const out = {
    ...base, shared: true,
    project: { id: p.id, name: p.name, general: p.general, groups: p.groups, access: p.access, share },
    repos, folders, candidates: candidates.map((c) => ({ path: c, name: path.basename(c) })), notes,
    lastSync: (state.projectSync || {})[p.id] || null,
  };
  if (isAdmin) {
    // Quién lo ve y por qué: todo General, un equipo o acceso directo.
    const people = admin.users.filter((u) => u.role !== 'admin' && !u.revoked);
    out.members = people.map((u) => {
      const via = [];
      if (p.general) via.push('General');
      for (const g of admin.groups) if (p.groups.includes(g.id) && g.members.includes(u.id)) via.push(`equipo ${g.name}`);
      if (p.access.includes(u.id)) via.push('directo');
      return { id: u.id, name: u.name, role: u.role, roleLabel: ROLE_LABEL[u.role], via, sees: via.length > 0, presence: u.presence || [] };
    });
    out.now = admin.now;
    out.groups = admin.groups.map((g) => ({ id: g.id, name: g.name, members: g.members.length, selected: p.groups.includes(g.id) }));
  }
  return out;
}

// Reportes de actividad: el administrador ve los de todos (por proyecto y
// persona); un invitado ve solo los suyos.
function listReports({ project, user, from, to, limit } = {}) {
  const q = new URLSearchParams();
  if (project) q.set('project', project);
  if (user) q.set('user', user);
  if (from) q.set('from', from);
  if (to) q.set('to', to);
  if (limit) q.set('limit', limit);
  return call('GET', `/api/reports?${q}`);
}

// Administrador: qué comparte un proyecto (hechos, notas, recuerdos, archivos).
async function setProjectShare(projectId, share) {
  requireConfig('admin');
  const full = (await adminState()).projects.find((x) => x.id === Number(projectId));
  if (!full) throw new Error('No existe ese proyecto');
  return saveProject({ ...full, share: { ...shareOf(full), ...share } });
}

// Administrador: dar o quitar acceso directo a una persona en un proyecto.
async function setProjectMember(projectId, userId, add) {
  requireConfig('admin');
  const full = (await adminState()).projects.find((x) => x.id === Number(projectId));
  if (!full) throw new Error('No existe ese proyecto');
  const access = new Set(full.access);
  if (add) access.add(Number(userId)); else access.delete(Number(userId));
  return saveProject({ ...full, access: [...access] });
}

// Administrador: sumar al proyecto del equipo un repo que estaba solo en este PC.
// Repos que el administrador dejó de compartir a mano: la sincronización no los
// vuelve a sumar aunque sigan en la carpeta del proyecto.
function setRepoExcluded(projectId, host, slug, excluded) {
  const state = readState();
  const key = `${Number(projectId)}:${host}/${slug}`.toLowerCase();
  const set = new Set(state.excludedRepos || []);
  if (excluded) set.add(key); else set.delete(key);
  state.excludedRepos = [...set];
  writeState(state);
}

async function addProjectRepo(projectId, repo) {
  requireConfig('admin');
  setRepoExcluded(projectId, repo.host, repo.slug, false);
  const full = (await adminState()).projects.find((x) => x.id === Number(projectId));
  if (!full) throw new Error('No existe ese proyecto');
  if (full.repos.some((r) => r.host === repo.host && r.slug === repo.slug)) return full;
  return saveProject({ ...full, repos: [...full.repos, { host: repo.host, slug: repo.slug, path: repo.path, required: true }] });
}

async function removeProjectRepo(projectId, slug) {
  requireConfig('admin');
  const full = (await adminState()).projects.find((x) => x.id === Number(projectId));
  if (!full) throw new Error('No existe ese proyecto');
  const repo = full.repos.find((r) => r.slug === slug);
  if (repo) setRepoExcluded(projectId, repo.host, repo.slug, true);
  return saveProject({ ...full, repos: full.repos.filter((r) => r.slug !== slug) });
}

function folderSources() {
  return readState().folderSources || {};
}

async function backup() {
  requireConfig('admin');
  const data = await call('GET', '/api/backup');
  const dir = path.join(dataDir(), 'team-backups');
  const file = path.join(dir, `hub-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeJsonFile(file, data);
  return { file, items: data.items.length, notes: data.notes.length, projects: data.projects.length, users: data.users.length };
}

module.exports = {
  ROLE_LABEL, configFile, readConfig, status, normalizeHub, parseInvite, folderSlug,
  pendingChanges, sync: safeSync, resolveConflict, guide, missingRepos,
  connectAdmin, join, restore, leave, logout,
  leaveProject, rejoinProject, leftProjects, noteTagRoots, excludeRoot, excludedRoots, restoreRoot, renameTeamProject, teamProjectOf, projectFolder,
  adminState, directory, createInvite, revokeInvite, setUserRole, presence, presenceList, discover, locate, projectSummary, findClones,
  login, createLoginLink, listDevices, revokeDevice, parseLogin, locateRepo,
  loginPassword, account, setPassword, resetPassword, LINK_MINUTES, projectHistory, setProjectInstructions,
  prepareCodeTools, setCodeTools, revokeUser, saveProject, deleteProject, renameHub,
  reposOfTag, shareTag, events, markEventsSeen, newForNotification, backup,
  saveGroup, deleteGroup, setItemAudience, projectDetails, syncProject,
  projectStatus, setProjectMember, addProjectRepo, removeProjectRepo, setProjectShare, listReports,
  // para lib/docs.js
  readState, writeState, mapProjects, shareOf, hubCall: call, within,
  addSharedFolder, removeSharedFolder, folderCandidates, folderSources,
};
