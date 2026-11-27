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
