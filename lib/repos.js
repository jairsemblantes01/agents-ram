// Detección de repos git a partir de una carpeta, sin ejecutar `git`: se lee
// .git/config directamente. Solo se devuelven host, dueño y nombre del remoto;
// la URL cruda nunca sale de aquí (las https pueden llevar un token dentro).
const fs = require('fs');
const path = require('path');

const MAX_UP = 40;
const SCAN_SKIP = /^(\.|node_modules$|vendor$|dist$|build$|target$|__pycache__$)/;
const PROVIDERS = { 'github.com': 'github', 'gitlab.com': 'gitlab', 'bitbucket.org': 'bitbucket' };

// Carpeta que contiene .git (directorio o archivo "gitdir:" de worktree/submódulo).
function findRepoRoot(dir) {
  let d = path.resolve(dir);
  for (let i = 0; i < MAX_UP; i++) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    const parent = path.dirname(d);
    if (parent === d) return null;
    d = parent;
  }
  return null;
}

// Ruta del config real: en un worktree, .git es un archivo que apunta a
// .git/worktrees/<x>, y su config compartido está en el "commondir".
function gitConfigPath(root) {
  const dotgit = path.join(root, '.git');
  let gitdir = dotgit;
  try {
    if (fs.statSync(dotgit).isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotgit, 'utf-8'));
      if (!m) return null;
      gitdir = path.resolve(root, m[1].trim());
    }
    const common = path.join(gitdir, 'commondir');
    if (fs.existsSync(common)) gitdir = path.resolve(gitdir, fs.readFileSync(common, 'utf-8').trim());
  } catch { return null; }
  return path.join(gitdir, 'config');
}

function parseRemotes(text) {
  const remotes = {};
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const sec = /^\[\s*remote\s+"([^"]+)"\s*\]$/.exec(line);
    if (sec) { current = sec[1]; continue; }
    if (/^\[/.test(line)) { current = null; continue; }
    const url = current && /^url\s*=\s*(.+)$/.exec(line);
    if (url && !remotes[current]) remotes[current] = url[1].trim().replace(/^"|"$/g, '');
  }
  return remotes;
}

// git@github.com:toc/api.git · https://user:token@github.com/toc/api · ssh://git@host:22/a/b/c.git
function parseRemoteUrl(url) {
  if (typeof url !== 'string') return null;
  let host;
  let repoPath;
  let m = /^(?:[a-z+]+):\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(url);
  if (m) [, host, repoPath] = m;
  else if ((m = /^(?:[^@\s/]+@)?([^:\s/]+):(?!\/)(.+)$/.exec(url))) [, host, repoPath] = m;
  else return null;
  const parts = repoPath.replace(/\.git\/?$/, '').replace(/\/+$/, '').split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const name = parts.pop();
  const owner = parts.join('/');
  host = host.toLowerCase();
  return {
    host,
    provider: PROVIDERS[host] || host,
    owner,
    name,
    slug: `${owner}/${name}`,
    web: `https://${host}/${owner}/${name}`,
  };
}

// { root, remote: {host, provider, owner, name, slug, web} | null } o null si no hay git.
function detectRepo(dir, cache = new Map()) {
  const root = findRepoRoot(dir);
  if (!root) return null;
  if (cache.has(root)) return cache.get(root);
  let remote = null;
  const cfg = gitConfigPath(root);
  try {
    const remotes = parseRemotes(fs.readFileSync(cfg, 'utf-8'));
    const url = remotes.origin || remotes.upstream || Object.values(remotes)[0];
    remote = parseRemoteUrl(url);
  } catch { /* sin config legible: repo sin remoto conocido */ }
  const info = { root, remote };
  cache.set(root, info);
  return info;
}

// Repos que hay dentro de `dir` (sin contarlo a él), hasta `depth` niveles.
// No entra en un repo encontrado ni en carpetas ocultas o de dependencias.
function reposInside(dir, { depth = 2, maxEntries = 400, cache = new Map() } = {}) {
  const found = [];
  let seen = 0;
  const walk = (d, level) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (++seen > maxEntries) return;
      if (!e.isDirectory() || SCAN_SKIP.test(e.name)) continue;
      const child = path.join(d, e.name);
      if (fs.existsSync(path.join(child, '.git'))) found.push(detectRepo(child, cache));
      else if (level < depth) walk(child, level + 1);
    }
  };
  walk(dir, 1);
  return found.filter(Boolean);
}

module.exports = { findRepoRoot, parseRemotes, parseRemoteUrl, detectRepo, reposInside, SCAN_SKIP };

// --- Rama actual y rama de la que partió ------------------------------------------------------
// Para separar hechos, notas y documentos de ramas distintas. La rama de origen
// sale del reflog («branch: Created from develop») y, si no está, de la rama
// principal más cercana (la de merge-base con menos commits hasta HEAD).
const { execFileSync } = require('child_process');
const DEFAULT_BRANCHES = ['main', 'master', 'develop', 'development', 'dev', 'staging', 'qa'];
const branchCache = new Map();
const BRANCH_TTL_MS = 15000;

function git(root, args) {
  try {
    return execFileSync('git', ['-C', root, ...args], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).trim();
  } catch { return null; }
}

const cleanRef = (ref) => String(ref || '').trim().replace(/^refs\/(heads|remotes)\//, '').replace(/^(origin|upstream)\//, '');

function baseFromReflog(root, branch) {
  const log = git(root, ['reflog', 'show', '--format=%gs', `refs/heads/${branch}`, '--']);
  if (!log) return null;
  const first = log.split('\n').filter(Boolean).pop() || '';
  const m = /^branch: Created from (.+)$/.exec(first);
  if (!m) return null;
  const from = cleanRef(m[1]);
  if (!from || from === 'HEAD' || /^[0-9a-f]{7,40}$/.test(from) || from === branch) return null;
  return from;
}

function baseFromMergeBase(root, branch) {
  const refs = new Set((git(root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes']) || '').split('\n').filter(Boolean));
  let best = null;
  for (const name of DEFAULT_BRANCHES) {
    if (name === branch) continue;
    const ref = refs.has(name) ? name : refs.has(`origin/${name}`) ? `origin/${name}` : null;
    if (!ref) continue;
    const mb = git(root, ['merge-base', 'HEAD', ref]);
    if (!mb) continue;
    const ahead = Number(git(root, ['rev-list', '--count', `${mb}..HEAD`]));
    if (Number.isFinite(ahead) && (!best || ahead < best.ahead)) best = { name, ahead };
  }
  return best ? best.name : null;
}

// Rama actual leyendo .git/HEAD (sin lanzar git): así un proceso largo (el MCP)
// nota al momento un `git checkout`. Admite worktrees (.git como archivo).
function headBranch(root) {
  try {
    let gitDir = path.join(root, '.git');
    if (fs.statSync(gitDir).isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(gitDir, 'utf-8'));
      if (!m) return undefined;
      gitDir = path.resolve(root, m[1].trim());
    }
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf-8').trim();
    const m = /^ref: refs\/heads\/(.+)$/.exec(head);
    return m ? m[1] : null; // null: HEAD suelto
  } catch { return undefined; } // no se pudo leer: se pregunta a git
}

// { branch, base } de la carpeta (o null si no está en un repo o HEAD está suelto).
// La rama de origen (lo costoso) se guarda un rato por repo y rama.
function branchInfo(dir) {
  const root = findRepoRoot(dir);
  if (!root) return null;
  let branch = headBranch(root);
  if (branch === undefined) branch = git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (!branch) return null;
  const key = `${root}\0${branch}`;
  const hit = branchCache.get(key);
  if (hit && Date.now() - hit.at < BRANCH_TTL_MS) return { branch, base: hit.base };
  const base = DEFAULT_BRANCHES.slice(0, 2).includes(branch) ? null : (baseFromReflog(root, branch) || baseFromMergeBase(root, branch) || null);
  branchCache.set(key, { at: Date.now(), base });
  return { branch, base };
}

const isDefaultBranch = (name) => DEFAULT_BRANCHES.includes(String(name || ''));

module.exports.branchInfo = branchInfo;
module.exports.isDefaultBranch = isDefaultBranch;
module.exports.DEFAULT_BRANCHES = DEFAULT_BRANCHES;

// ¿Un hecho o nota es de esta rama? Sí si no tiene rama, si es de otro repo (las
// ramas solo se comparan dentro del mismo repo), si es de la rama actual, de la
// rama de la que partió, o de una rama principal (main, develop…).
function branchScope(dir) {
  const info = branchInfo(dir);
  const root = info ? findRepoRoot(dir) : null;
  const roots = new Map();
  const rootOf = (p) => { if (!roots.has(p)) roots.set(p, findRepoRoot(p)); return roots.get(p); };
  const keep = (row) => {
    if (!info || !row.branch) return true;
    if (rootOf(row.project_path) !== root) return true;
    return row.branch === info.branch || row.branch === info.base || isDefaultBranch(row.branch);
  };
  return { info, keep };
}

// «rama feature/x ← develop» para mostrar junto a un recuerdo o documento.
const branchLabel = (branch, base) => (branch ? `rama ${branch}${base ? ` ← ${base}` : ''}` : '');

module.exports.branchScope = branchScope;
module.exports.branchLabel = branchLabel;
