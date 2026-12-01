// Documentos de los agentes por proyecto: los .md de las carpetas .ai/ del
// proyecto y de cada uno de sus repos (la convención del orquestador: specs/,
// plans/, reviews/, qa/, decisions/). Se ven y editan desde el visor, y se
// sincronizan a mano con el equipo, con versión: si dos personas cambian el
// mismo documento, queda en conflicto y nadie pisa a nadie.
//
// Cada documento tiene una clave común a todos los PC:
//   .ai/specs/SPEC-1.md            (.ai/ del proyecto)
//   backend/.ai/plans/PLAN-1.md    (.ai/ del repo que en el proyecto va en "backend")
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const team = require('./team');
const { detectRepo, reposInside } = require('./repos');

const MAX_DOC = 2 * 1024 * 1024;
const MAX_FILES = 3000;
const SKIP = /^(node_modules|\.git)$/;
const hashOf = (text) => crypto.createHash('sha256').update(text).digest('hex');

// ¿Falta el documento porque se borró aquí? Solo si falta en el mismo archivo
// donde se sincronizó. Si la carpeta del proyecto cambió desde entonces (o el
// registro es antiguo y no guarda el archivo), no es un borrado: se vuelve a bajar.
const deletedHere = (s, target) => !!(s && !s.deleted && s.abs && target && s.abs === target.abs);
// Copia de otra carpeta: el documento se sincronizó en otro archivo (la carpeta del
// proyecto cambió) o el registro es antiguo y no anota ninguno, y el que hay aquí
// tiene otro contenido. No es una edición: no se sube sola; al sincronizar se
// compara con la del equipo y, si difieren, queda en conflicto.
const otherCopy = (s, l) => !!(s && !s.deleted && l && s.hash !== l.hash && (!s.abs || s.abs !== l.abs));
// La clave del documento en el equipo no depende de la carpeta; el registro local
// sí anota el archivo. Si el de aquí tiene el contenido sincronizado, se adopta.
// Devuelve si cambió algo.
function adoptLocal(ds, local) {
  let changed = false;
  for (const [key, l] of local) {
    const s = ds.synced[key];
    if (s && !s.deleted && s.hash === l.hash && s.abs !== l.abs) { s.abs = l.abs; changed = true; }
  }
  return changed;
}
// Anotar ya dónde quedó cada documento (al cambiar de carpeta, al abrir el
// explorador, antes de guardar): así una edición hecha después de mudarse no
// parece una copia de otra carpeta.
function adoptNow(info, local = localDocs(info)) {
  if (!info.projectId) return local;
  const state = team.readState();
  if (adoptLocal(docState(state, info.projectId), local)) team.writeState(state);
  return local;
}

function findTag(db, name) {
  const { listTags } = require('./db');
  return listTags(db).find((t) => t.tag.toLowerCase() === String(name).toLowerCase()) || null;
}

// Carpetas .ai/ del proyecto, cada una con su prefijo de clave.
function docRoots(tagName, opts = {}) {
  const { openDb } = require('./db');
  const db = opts.db || openDb();
  const tag = findTag(db, tagName);
  const cfg = team.readConfig();
  const state = cfg ? team.readState() : null;
  const tp = cfg ? (state.projects || []).find((p) => p.name.toLowerCase() === String(tagName).toLowerCase()) : null;
  const roots = [];
  const add = (prefix, dir) => { if (!roots.some((r) => r.dir === dir || r.prefix === prefix)) roots.push({ prefix, dir }); };
  const isRepoRoot = (dir) => fs.existsSync(path.join(dir, '.git'));

  if (tp) {
    // Proyecto del equipo: prefijos = carpetas de los repos en el proyecto (iguales en todos los PC).
    const mapped = team.mapProjects([tp], db, cfg)[0];
    let local = [];
    try { local = tag ? team.reposOfTag(tag.tag, opts) : []; } catch { local = []; }
    const projectDir = (tag && tag.roots.find((r) => !isRepoRoot(r))) || mapped.folder;
    add('', path.join(projectDir, '.ai'));
    for (const r of mapped.repos) {
      const root = r.root || (local.find((x) => x.host === r.host && x.slug.toLowerCase() === r.slug.toLowerCase()) || {}).root;
      if (root) add(r.path, path.join(root, '.ai'));
    }
  } else if (tag) {
    // Proyecto solo de este PC: las carpetas del proyecto y los repos que contienen.
    let first = true;
    for (const root of tag.roots) {
      if (isRepoRoot(root)) { add(path.basename(root), path.join(root, '.ai')); continue; }
      add(first ? '' : path.basename(root), path.join(root, '.ai'));
      first = false;
      for (const r of reposInside(root, { depth: 3 })) add(path.relative(root, r.root).split(path.sep).join('/'), path.join(r.root, '.ai'));
    }
  }
  return {
    tag: tag ? tag.tag : tagName,
    projectId: tp ? tp.id : null,
    share: tp ? team.shareOf(tp) : null,
    role: cfg ? cfg.role : null,
    canEdit: !cfg || !tp || cfg.role !== 'viewer',
    roots,
  };
}

const keyFor = (prefix, rel) => (prefix ? `${prefix}/.ai/${rel}` : `.ai/${rel}`);

// Clave → archivo en este PC (o null si su carpeta no está aquí). Solo .md dentro de .ai/.
function resolveKey(info, key) {
  const k = String(key || '');
  if (!/\.md$/i.test(k) || k.includes('\\') || k.includes('\0')) return null;
  const candidates = info.roots
    .filter((r) => (r.prefix ? k.startsWith(`${r.prefix}/.ai/`) : k.startsWith('.ai/')))
    .sort((a, b) => b.prefix.length - a.prefix.length);
  for (const r of candidates) {
    const rel = path.posix.normalize(k.slice(r.prefix ? r.prefix.length + 5 : 4));
    if (!rel || rel.startsWith('..') || rel.startsWith('/') || rel.split('/').includes('..')) return null;
    const abs = path.join(r.dir, ...rel.split('/'));
    if (!abs.startsWith(r.dir + path.sep)) return null;
    return { abs, rel, root: r };
  }
  return null;
}

function walk(dir, base, out) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (out.length >= MAX_FILES || SKIP.test(e.name)) continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walk(abs, base, out);
    else if (e.isFile() && /\.md$/i.test(e.name)) out.push({ abs, rel: path.relative(base, abs).split(path.sep).join('/') });
  }
}

// Rama del documento: la anotada al guardarlo (agente o visor) o, si no se anotó,
// la rama actual de su repo.
let branchDb = null;
function branchOf(abs) {
  try {
    const { openDb, docBranch, currentBranch } = require('./db');
    branchDb = branchDb || openDb();
    const saved = docBranch(branchDb, abs);
    if (saved && saved.branch) return { branch: saved.branch, base: saved.base_branch };
    const cur = currentBranch(path.dirname(abs));
    return { branch: cur ? cur.branch : null, base: cur ? cur.base : null };
  } catch { return { branch: null, base: null }; }
}

function localDocs(info) {
  const out = new Map();
  for (const r of info.roots) {
    const files = [];
    walk(r.dir, r.dir, files);
    for (const f of files) {
      let st;
      try { st = fs.statSync(f.abs); } catch { continue; }
      if (st.size > MAX_DOC) continue;
      const content = fs.readFileSync(f.abs, 'utf-8');
      const b = branchOf(f.abs);
      out.set(keyFor(r.prefix, f.rel), { abs: f.abs, size: st.size, mtime: st.mtime.toISOString(), hash: hashOf(content), branch: b.branch, baseBranch: b.base });
    }
  }
  return out;
}

function docState(state, pid) {
  state.docs = state.docs || {};
  state.docConflicts = state.docConflicts || {};
  state.docRemote = state.docRemote || {};
  state.docs[pid] = state.docs[pid] || {};
  state.docConflicts[pid] = state.docConflicts[pid] || {};
  return { synced: state.docs[pid], conflicts: state.docConflicts[pid], remote: state.docRemote[pid] || [] };
}

// Árbol del explorador: documentos de este PC y, si es del equipo, los que
// existen en el equipo pero no están aquí (p. ej. de un repo sin clonar).
function list(tagName, opts = {}) {
  const info = docRoots(tagName, opts);
  const local = adoptNow(info);
  const docs = [];
  let sync = null;
  if (info.projectId) {
    const state = team.readState();
    const ds = docState(state, info.projectId);
    sync = { conflicts: Object.keys(ds.conflicts).length, lastSync: (state.docSync || {})[info.projectId] || null };
    for (const [key, l] of local) {
      const s = ds.synced[key];
      const status = ds.conflicts[key] ? 'conflict' : !s || s.deleted ? 'new' : s.hash === l.hash ? 'synced' : otherCopy(s, l) ? 'other-copy' : 'edited';
      docs.push({ key, ...l, status });
    }
    for (const r of ds.remote) {
      if (r.deleted || local.has(r.path)) continue;
      const target = resolveKey(info, r.path);
      docs.push({ key: r.path, size: r.size, status: deletedHere(ds.synced[r.path], target) ? 'deleted-here' : target ? 'remote' : 'missing-folder', updated_by: r.updated_by, branch: r.branch || null, baseBranch: r.base_branch || null });
    }
  } else {
    for (const [key, l] of local) docs.push({ key, ...l, status: 'local' });
  }
  docs.sort((a, b) => a.key.localeCompare(b.key));
  return { tag: info.tag, projectId: info.projectId, share: info.share, role: info.role, canEdit: info.canEdit, roots: info.roots, docs, sync };
}

function read(tagName, key, opts = {}) {
  const info = docRoots(tagName, opts);
  const r = resolveKey(info, key);
  if (!r) throw new Error('Documento no válido');
  if (!fs.existsSync(r.abs)) throw new Error('Ese documento no está en este PC: sincroniza para traerlo');
  const content = fs.readFileSync(r.abs, 'utf-8');
  let conflict = null;
  if (info.projectId) {
    const ds = docState(team.readState(), info.projectId);
    conflict = ds.conflicts[key] || null;
  }
  const b = branchOf(r.abs);
  let onTeam = null;
  if (info.projectId) {
    const rem = (docState(team.readState(), info.projectId).remote || []).find((x) => x.path === key);
    if (rem) onTeam = { branch: rem.branch || null, baseBranch: rem.base_branch || null, updatedBy: rem.updated_by || null, updatedAt: rem.updated_at || null };
  }
  return { key, abs: r.abs, content, conflict, canEdit: info.canEdit, branch: b.branch, baseBranch: b.base, team: onTeam };
}

function write(tagName, key, content, opts = {}) {
  const info = docRoots(tagName, opts);
  const r = resolveKey(info, key);
  if (!r) throw new Error('Ruta no válida: debe ser un .md dentro de .ai/ (p. ej. .ai/specs/SPEC-1.md)');
  if (Buffer.byteLength(String(content)) > MAX_DOC) throw new Error('El documento supera 2 MB');
  if (info.projectId && fs.existsSync(r.abs)) adoptNow(info);
  fs.mkdirSync(path.dirname(r.abs), { recursive: true });
  fs.writeFileSync(r.abs, String(content));
  const { openDb, noteDocBranch } = require('./db');
  try { noteDocBranch(opts.db || openDb(), r.abs); } catch { /* sin rama: no pasa nada */ }
  return { key, abs: r.abs };
}

function remove(tagName, key, opts = {}) {
  const info = docRoots(tagName, opts);
  const r = resolveKey(info, key);
  if (!r) throw new Error('Documento no válido');
  let team_ = false;
  if (info.projectId && fs.existsSync(r.abs)) {
    // Borrado a propósito desde aquí: si este archivo es el sincronizado (el mismo
    // archivo, o con el mismo contenido), se anota para que se borre del equipo al
    // sincronizar. Una copia de otra carpeta solo se borra de este PC: al
    // sincronizar vuelve la versión del equipo.
    const state = team.readState();
    const s = docState(state, info.projectId).synced[key];
    if (s && !s.deleted) {
      const same = s.abs === r.abs || hashOf(fs.readFileSync(r.abs, 'utf-8')) === s.hash;
      if (same) { team_ = true; if (s.abs !== r.abs) { s.abs = r.abs; team.writeState(state); } }
    }
  }
  fs.rmSync(r.abs, { force: true });
  return { key, team: team_ };
}

// Sincronizar los documentos de un proyecto del equipo.
async function sync(tagName, opts = {}) {
  const info = docRoots(tagName, opts);
  if (!info.projectId) throw new Error('Este proyecto no es del equipo: compártelo primero');
  if (info.share && !info.share.docs && info.role !== 'admin') throw new Error('Este proyecto no comparte documentos');
  const pid = info.projectId;
  const canWrite = info.role !== 'viewer';
  const state = team.readState();
  const ds = docState(state, pid);
  const local = localDocs(info);
  adoptLocal(ds, local);
  const before = JSON.parse(JSON.stringify(ds.synced));
  let remote = await team.hubCall('GET', `/api/projects/${pid}/docs`);
  const remoteBy = new Map(remote.map((r) => [r.path, r]));
  const out = { pushed: 0, pulled: 0, deleted: 0, conflicts: [], unplaced: 0, keptLocal: [] };

  // Subir lo nuevo o cambiado aquí (y lo borrado aquí que ya estaba sincronizado).
  if (canWrite) {
    const changes = [];
    for (const [key, l] of local) {
      const s = ds.synced[key];
      if (ds.conflicts[key] || otherCopy(s, l)) continue;
      if (!s || s.deleted || s.hash !== l.hash) changes.push({ path: key, content: fs.readFileSync(l.abs, 'utf-8'), baseVersion: s ? s.version : null, hash: l.hash, branch: l.branch, baseBranch: l.baseBranch });
    }
    for (const [key, s] of Object.entries(ds.synced)) {
      const target = resolveKey(info, key);
      if (local.has(key) || ds.conflicts[key] || !deletedHere(s, target)) continue;
      if (!fs.existsSync(path.dirname(target.root.dir))) continue; // su repo o carpeta no está aquí: no es un borrado
      changes.push({ path: key, deleted: true, baseVersion: s.version });
    }
    if (changes.length) {
      const { results } = await team.hubCall('POST', `/api/projects/${pid}/docs`, { changes: changes.map(({ hash, ...c }) => c) }); // eslint-disable-line no-unused-vars
      for (const r of results) {
        const c = changes.find((x) => x.path === r.path);
        if (r.status === 'ok') {
          out.pushed += 1;
          ds.synced[r.path] = c.deleted ? { version: r.version, deleted: true } : { version: r.version, hash: r.hash, abs: local.get(r.path).abs };
        } else if (r.status === 'conflict') {
          ds.conflicts[r.path] = r.current;
          out.conflicts.push(r.path);
        }
      }
      remote = await team.hubCall('GET', `/api/projects/${pid}/docs`);
    }
  }

  // Bajar lo que cambió en el equipo.
  for (const r of remote) {
    const s = ds.synced[r.path];
    const target = resolveKey(info, r.path);
    if (ds.conflicts[r.path]) continue;
    // Misma versión: nada que bajar… salvo que el archivo no esté donde toca sin haberse borrado aquí.
    if (s && s.version === r.version && (r.deleted || !target || deletedHere(s, target) || (fs.existsSync(target.abs) && !otherCopy(s, local.get(r.path))))) continue;
    // Borrado en el equipo y sin copia aquí: nada que esperar ni que borrar.
    if (r.deleted && (!target || !fs.existsSync(target.abs))) { ds.synced[r.path] = { version: r.version, deleted: true }; continue; }
    if (!target) { out.unplaced += 1; continue; }
    const l = local.get(r.path) || (fs.existsSync(target.abs) ? { abs: target.abs, hash: hashOf(fs.readFileSync(target.abs, 'utf-8')) } : null);
    const editedHere = l && (!s || s.deleted || s.hash !== l.hash) && l.hash !== r.hash;
    if (editedHere) {
      if (canWrite) {
        const cur = await team.hubCall('GET', `/api/projects/${pid}/docs/file?path=${encodeURIComponent(r.path)}`);
        ds.conflicts[r.path] = { content: cur.content, version: cur.version, deleted: cur.deleted, hash: cur.hash };
        out.conflicts.push(r.path);
      } else out.keptLocal.push(r.path);
      continue;
    }
    if (r.deleted) {
      if (l) { fs.rmSync(target.abs, { force: true }); out.deleted += 1; }
      ds.synced[r.path] = { version: r.version, deleted: true };
      continue;
    }
    if (l && l.hash === r.hash) { ds.synced[r.path] = { version: r.version, hash: r.hash, abs: target.abs }; continue; }
    const cur = await team.hubCall('GET', `/api/projects/${pid}/docs/file?path=${encodeURIComponent(r.path)}`);
    fs.mkdirSync(path.dirname(target.abs), { recursive: true });
    fs.writeFileSync(target.abs, cur.content);
    ds.synced[r.path] = { version: cur.version, hash: cur.hash, abs: target.abs };
    out.pulled += 1;
  }
  // Se guarda sobre el estado de ahora, no el del principio: lo que cambió
  // mientras tanto (un borrado desde el visor, otra sincronización del equipo) se
  // conserva si esta sincronización no tocó ese documento.
  const now = team.readState();
  const nds = docState(now, pid);
  for (const [key, cur] of Object.entries(nds.synced)) {
    const was = JSON.stringify(before[key]);
    if (JSON.stringify(cur) !== was && JSON.stringify(ds.synced[key]) === was) ds.synced[key] = cur;
  }
  now.docs[pid] = ds.synced;
  now.docConflicts[pid] = ds.conflicts;
  now.docRemote[pid] = remote;
  now.docSync = { ...(now.docSync || {}), [pid]: new Date().toISOString() };
  team.writeState(now);
  return out;
}

// Conflicto: quedarse con la versión del equipo, o subir la propia encima.
function resolve(tagName, key, choice, opts = {}) {
  const info = docRoots(tagName, opts);
  if (!info.projectId) throw new Error('Este proyecto no es del equipo');
  const state = team.readState();
  const ds = docState(state, info.projectId);
  const c = ds.conflicts[key];
  if (!c) throw new Error('No hay conflicto en ese documento');
  const target = resolveKey(info, key);
  if (choice === 'theirs') {
    if (!target) throw new Error('Su carpeta no está en este PC');
    if (c.deleted) { fs.rmSync(target.abs, { force: true }); ds.synced[key] = { version: c.version, deleted: true }; }
    else { fs.mkdirSync(path.dirname(target.abs), { recursive: true }); fs.writeFileSync(target.abs, c.content); ds.synced[key] = { version: c.version, hash: c.hash, abs: target.abs }; }
  } else if (choice === 'mine') {
    ds.synced[key] = { version: c.version, hash: 'local', abs: target ? target.abs : undefined }; // la próxima sincronización sube la tuya
  } else throw new Error('Elige theirs o mine');
  delete ds.conflicts[key];
  team.writeState(state);
  return { key, choice };
}

module.exports = { docRoots, resolveKey, list, read, write, remove, sync, resolve, adoptNow };
