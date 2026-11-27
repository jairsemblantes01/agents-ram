// Vista "Proyectos" del visor: todas las carpetas con memoria, su repo
// detectado, los proyectos con nombre (etiquetas) que las incluyen y
// sugerencias para nombrar o agrupar.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { listProjects, listTags, getSetting, setSetting } = require('./db');
const { detectRepo, reposInside, SCAN_SKIP } = require('./repos');

const within = (p, r) => p === r || p.startsWith(r.endsWith(path.sep) ? r : r + path.sep);

// --- Carpetas ocultas en la lista ---------------------------------------------
// Solo se ocultan de la vista Proyectos: la memoria sigue ahí y se sigue usando.

const HIDDEN_KEY = 'projects.hidden';

// Carpetas de usuario según XDG (en español: Descargas, Documentos).
function userDir(kind, home) {
  try {
    const cfg = fs.readFileSync(path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'user-dirs.dirs'), 'utf-8');
    const m = new RegExp(`^XDG_${kind}_DIR="(.+)"$`, 'm').exec(cfg);
    if (m) return path.resolve(m[1].replace(/^\$HOME(?=\/|$)/, home));
  } catch { /* sin user-dirs: nombres por defecto */ }
  return path.join(home, kind === 'DOWNLOAD' ? 'Downloads' : 'Documents');
}

// Predeterminadas: las carpetas de los clientes (no son proyectos), Descargas
// entera, y Documentos y el home solo como carpeta (los proyectos van dentro).
function defaultHidden(home) {
  const clients = ['.claude', '.cursor', '.codex', path.join('.config', 'opencode'), path.join('.local', 'share', 'opencode'), '.agents'];
  return [
    ...clients.map((d) => ({ path: path.join(home, d), children: true })),
    { path: userDir('DOWNLOAD', home), children: true },
    { path: userDir('DOCUMENTS', home), children: false },
    { path: home, children: false },
  ];
}

function hiddenRules(db, home = os.homedir()) {
  const saved = getSetting(db, HIDDEN_KEY);
  return Array.isArray(saved) ? saved : defaultHidden(home);
}

// `rules` null = volver a las predeterminadas.
function setHiddenRules(db, rules) {
  if (rules === null) return setSetting(db, HIDDEN_KEY, undefined);
  if (!Array.isArray(rules) || rules.length > 200) throw new Error('Lista de carpetas ocultas no válida');
  const clean = [];
  for (const r of rules) {
    if (!r || typeof r.path !== 'string' || !path.isAbsolute(r.path)) throw new Error(`Ruta no válida: ${r && r.path}`);
    const p = path.resolve(r.path);
    if (!clean.some((c) => c.path === p)) clean.push({ path: p, children: !!r.children });
  }
  return setSetting(db, HIDDEN_KEY, clean);
}

const hiddenBy = (p, rules) => rules.find((r) => (r.children ? within(p, r.path) : p === r.path));

function projectsOverview(db, { home = os.homedir() } = {}) {
  const cache = new Map();
  const tags = listTags(db);
  const rules = hiddenRules(db, home);
  const all = listProjects(db);
  const rows = all.filter((r) => !hiddenBy(r.project_path, rules));
  const tagsOf = (p) => tags.filter((t) => t.roots.some((r) => within(p, r))).map((t) => t.tag);
  const usable = (p) => within(p, home) && p !== home; // nada que contenga el home

  const folders = rows.map((r) => {
    const exists = fs.existsSync(r.project_path);
    const repo = exists ? detectRepo(r.project_path, cache) : null;
    // Una carpeta que no es repo pero contiene varios (p. ej. miapp con app y api).
    const inside = exists && !repo && usable(r.project_path) ? reposInside(r.project_path, { cache }) : [];
    return {
      path: r.project_path,
      count: r.count,
      last_activity: r.last_activity,
      exists,
      tags: tagsOf(r.project_path),
      repo: repo ? { root: repo.root, ...(repo.remote || {}), hasRemote: !!repo.remote } : null,
      contains: inside.length >= 2 ? inside.map((x) => ({ root: x.root, ...(x.remote || {}) })) : [],
    };
  }).sort((a, b) => a.path.localeCompare(b.path));

  const suggestions = [];
  const isRootOfTag = (p) => tags.some((t) => t.roots.includes(p));

  // 1. Carpeta donde trabajaste que contiene dos o más repos: nombre propio.
  // Si una candidata contiene a otra (p. ej. ~/toc y ~/toc/hem), la de fuera
  // suele ser un espacio de trabajo con proyectos sin relación: queda la de dentro.
  const groups = folders.filter((f) => f.contains.length >= 2 && !isRootOfTag(f.path));
  const innermost = groups.filter((g) => !groups.some((o) => o !== g && o.path.startsWith(g.path + path.sep)));
  innermost
    .sort((a, b) => (a.contains.length - b.contains.length) || (b.count - a.count))
    .forEach((f) => suggestions.push({
      type: 'group',
      root: f.path,
      roots: [f.path],
      name: path.basename(f.path),
      count: f.count,
      repos: f.contains.map((c) => ({ root: c.root, slug: c.slug || null, name: c.name || path.basename(c.root) })),
    }));

  // 2. El mismo repo (mismo remoto) clonado en varias carpetas.
  const bySlug = new Map();
  for (const f of folders) {
    if (!f.repo || !f.repo.hasRemote || !usable(f.repo.root)) continue;
    const key = `${f.repo.host}/${f.repo.slug}`;
    const entry = bySlug.get(key) || { slug: f.repo.slug, name: f.repo.name, roots: new Set() };
    entry.roots.add(f.repo.root);
    bySlug.set(key, entry);
  }
  // Si un proyecto con nombre ya tiene ese repo, se propone añadir ahí el resto
  // de clones en vez de crear otro con el mismo nombre.
  const coveredBy = (root) => tags.filter((t) => t.roots.some((tr) => within(root, tr)));
  for (const e of bySlug.values()) {
    const roots = [...e.roots];
    if (roots.length < 2) continue;
    const owners = [...new Set(roots.flatMap((r) => coveredBy(r).map((t) => t.tag)))];
    const missing = roots.filter((r) => !coveredBy(r).length);
    if (owners.length === 0) suggestions.push({ type: 'clones', name: e.name, slug: e.slug, roots });
    else if (owners.length === 1 && missing.length) suggestions.push({ type: 'clones', addTo: owners[0], name: owners[0], slug: e.slug, roots: missing, allRoots: roots });
  }

  // 3. Por carpeta: nombre según su repo (la raíz del repo, para incluir todas
  // sus subcarpetas), o añadirla al proyecto que ya tiene otro clon del mismo repo.
  const tagOfSlug = new Map();
  for (const f of folders) {
    if (f.repo && f.repo.hasRemote && f.tags.length === 1) tagOfSlug.set(`${f.repo.host}/${f.repo.slug}`, f.tags[0]);
  }
  for (const f of folders) {
    if (f.tags.length || !f.repo || !usable(f.repo.root)) continue;
    const owner = f.repo.hasRemote && tagOfSlug.get(`${f.repo.host}/${f.repo.slug}`);
    f.suggest = owner
      ? { addTo: owner, name: owner, root: f.repo.root }
      : { name: f.repo.hasRemote ? f.repo.name : path.basename(f.repo.root), root: f.repo.root };
  }

  const hidden = rules.map((r) => {
    const matched = all.filter((x) => (r.children ? within(x.project_path, r.path) : x.project_path === r.path));
    return { ...r, folders: matched.length, count: matched.reduce((n, x) => n + x.count, 0) };
  });
  return { home, sep: path.sep, tags, folders, suggestions, hidden, hiddenFolders: all.length - rows.length };
}

// --- Explorar una carpeta concreta -------------------------------------------------
// Se analiza en el momento: repos que contiene (hasta 4 niveles), sus
// subcarpetas para seguir entrando, memoria guardada debajo y una sugerencia
// de proyecto para esa carpeta en particular.

const MAX_CHILDREN = 200;

function publicRepo(r) {
  if (!r) return null;
  const { host, provider, owner, name, slug, web } = r.remote || {};
  return { root: r.root, hasRemote: !!r.remote, host, provider, owner, name, slug, web };
}

function analyzeFolder(db, dir, { home = os.homedir() } = {}) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new Error('Ruta no válida');
  const target = path.resolve(dir);
  if (!within(target, home)) throw new Error('Solo se pueden analizar carpetas dentro de tu home');
  let stat;
  try { stat = fs.statSync(target); } catch { throw new Error(`La carpeta ya no existe: ${target}`); }
  if (!stat.isDirectory()) throw new Error('No es una carpeta');

  const cache = new Map();
  const tags = listTags(db);
  const memory = listProjects(db);
  const memUnder = (p) => memory.filter((m) => within(m.project_path, p)).reduce((n, m) => n + m.count, 0);
  const tagsOver = (p) => tags.filter((t) => t.roots.some((r) => within(p, r))).map((t) => t.tag);
  const isHome = target === home;

  const repo = detectRepo(target, cache);
  // Dentro de un repo no se buscan otros (un repo anidado sería un submódulo).
  const inside = repo ? [] : reposInside(target, { depth: isHome ? 2 : 4, maxEntries: 3000, cache });

  let entries = [];
  try {
    entries = fs.readdirSync(target, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !SCAN_SKIP.test(e.name));
  } catch { /* sin permiso: sin subcarpetas */ }
  const children = entries.slice(0, MAX_CHILDREN).map((e) => {
    const p = path.join(target, e.name);
    const own = fs.existsSync(path.join(p, '.git')) ? detectRepo(p, cache) : null;
    return {
      name: e.name,
      path: p,
      repo: publicRepo(own),
      repos: own ? 0 : inside.filter((r) => within(r.root, p)).length,
      count: memUnder(p),
      tags: tagsOver(p),
    };
  }).sort((a, b) => (Number(!!b.repo || b.repos > 0) - Number(!!a.repo || a.repos > 0)) || (b.count - a.count) || a.name.localeCompare(b.name));

  // Sugerencia para esta carpeta.
  const exact = tags.find((t) => t.roots.includes(target));
  let suggestion = null;
  if (exact) suggestion = { type: 'named', tag: exact.tag };
  else if (repo) suggestion = { type: 'repo', name: repo.remote ? repo.remote.name : path.basename(repo.root), roots: [repo.root], inRepo: repo.root !== target };
  else if (isHome) suggestion = null; // el home no se nombra: uniría todos los proyectos
  else if (inside.length >= 2) suggestion = { type: 'group', name: path.basename(target), roots: [target] };
  else if (inside.length === 1) suggestion = { type: 'single', name: inside[0].remote ? inside[0].remote.name : path.basename(inside[0].root), roots: [inside[0].root] };

  return {
    path: target,
    home,
    sep: path.sep,
    isHome,
    parent: isHome ? null : path.dirname(target),
    repo: publicRepo(repo),
    count: memUnder(target),
    tags: tagsOver(target),
    repos: inside.map((r) => ({ ...publicRepo(r), rel: path.relative(target, r.root), count: memUnder(r.root), tags: tagsOver(r.root) })),
    children,
    truncated: entries.length > MAX_CHILDREN,
    suggestion,
  };
}

module.exports = { projectsOverview, analyzeFolder, hiddenRules, setHiddenRules, defaultHidden };
