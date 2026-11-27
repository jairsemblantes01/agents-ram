// graphify y codebase-memory-mcp en los repos de los proyectos del equipo.
//
// Después de cada sincronización completa (en segundo plano, sin demorarla), en
// cada repo de los proyectos del equipo que estén en este PC:
//   - codebase-memory-mcp: si el repo no está indexado, se indexa (sin IA, rápido).
//   - graphify: si no hay graphify-out/graph.json, se crea el grafo del código
//     (`graphify update`, sin IA) y se instala su hook de git, que lo reconstruye
//     en cada commit. graphify-out/ se anota en .git/info/exclude si no está
//     versionado. El grafo completo (documentos, conceptos) sigue siendo
//     `/graphify` en una sesión con el agente, porque usa el modelo.
// Si una herramienta no está instalada no se instala sola (son programas que se
// instalan en todo el sistema): se avisa con los comandos para instalarla.
// Se apaga con `node bin/team.js code-tools off` o AGENTS_RAM_CODE_TOOLS=0.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, spawn } = require('child_process');
const { dataDir, env } = require('./paths');

const statusFile = () => path.join(dataDir(), 'code-tools.json');
const lockFile = () => path.join(dataDir(), 'code-tools.lock');
const EXCLUDE_START = '# agents-code: herramientas de código (no versionar)';
const EXCLUDE_END = '# agents-code: fin herramientas';

const INSTALL = {
  graphify: ['uv tool install graphifyy        # o: pip install graphifyy', 'graphify install --platform claude   # también: codex | cursor | opencode'],
  'codebase-memory-mcp': ['# binario de https://github.com/DeusData/codebase-memory-mcp (Releases)', 'codebase-memory-mcp install         # lo registra en tus agentes'],
};

function enabled(cfg) {
  if (env('CODE_TOOLS') === '0') return false;
  return !(cfg && cfg.codeTools === false);
}

// Dónde está un ejecutable: el PATH y las carpetas habituales (el servicio de la
// vista y los hooks no siempre ven el PATH de la terminal).
function findExec(name) {
  const dirs = [...(process.env.PATH || '').split(path.delimiter), path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), '.cargo', 'bin'), '/usr/local/bin', '/opt/homebrew/bin'];
  for (const d of dirs.filter(Boolean)) {
    const f = path.join(d, name);
    try { fs.accessSync(f, fs.constants.X_OK); if (fs.statSync(f).isFile()) return f; } catch { /* no está aquí */ }
  }
  return null;
}

function detect(bins = {}) {
  return {
    graphify: bins.graphify !== undefined ? bins.graphify : findExec('graphify'),
    cbm: bins.cbm !== undefined ? bins.cbm : findExec('codebase-memory-mcp'),
  };
}

const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf-8', timeout: opts.timeout || 300000, cwd: opts.cwd, env: { ...process.env, NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });

function indexedRoots(cbm) {
  const r = run(cbm, ['cli', '--quiet', 'list_projects', '{"limit":1000,"format":"json"}'], { timeout: 60000 });
  try { return new Set(JSON.parse(r.stdout).projects.map((p) => p.root_path)); } catch { return new Set(); }
}

function tracked(root, rel) {
  const r = spawnSync('git', ['-C', root, 'ls-files', '--error-unmatch', rel], { stdio: 'ignore' });
  return r.status === 0;
}

// /graphify-out/ en .git/info/exclude (solo este clon; no se versiona).
function excludeGraph(root) {
  const gitDir = path.join(root, '.git');
  try { if (!fs.statSync(gitDir).isDirectory()) return; } catch { return; }
  if (tracked(root, 'graphify-out')) return; // el repo ya lo versiona: se respeta
  const file = path.join(gitDir, 'info', 'exclude');
  let text = '';
  try { text = fs.readFileSync(file, 'utf-8'); } catch { text = ''; }
  if (text.includes(EXCLUDE_START)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${text.replace(/\s*$/, '')}${text.trim() ? '\n\n' : ''}${EXCLUDE_START}\n/graphify-out/\n${EXCLUDE_END}\n`);
}

// `graphify hook install` también añade a .gitattributes una regla para combinar
// graphify-out/graph.json en git. Como aquí el grafo no se versiona, no sirve y
// dejaría un archivo nuevo a la vista de git: se quita (o el archivo, si solo
// tenía esa línea y no está versionado).
const MERGE_LINE = /^graphify-out\/graph\.json merge=graphify\s*$/m;
function cleanAttributes(root) {
  if (tracked(root, 'graphify-out')) return; // si el repo versiona el grafo, la regla sí sirve
  const f = path.join(root, '.gitattributes');
  let text;
  try { text = fs.readFileSync(f, 'utf-8'); } catch { return; }
  if (!MERGE_LINE.test(text)) return;
  const rest = text.split('\n').filter((l) => !MERGE_LINE.test(l)).join('\n');
  if (!rest.trim() && !tracked(root, '.gitattributes')) fs.rmSync(f, { force: true });
  else fs.writeFileSync(f, `${rest.replace(/\s*$/, '')}\n`);
}

function hookInstalled(root) {
  try { return fs.readFileSync(path.join(root, '.git', 'hooks', 'post-commit'), 'utf-8').includes('graphify'); } catch { return false; }
}

// Prepara los repos. `repos`: [{ project, root }]. Devuelve el estado por repo.
function prepare(repos, { bins } = {}) {
  const tools = detect(bins);
  const out = { checkedAt: new Date().toISOString(), tools: { graphify: !!tools.graphify, 'codebase-memory-mcp': !!tools.cbm }, repos: {} };
  const indexed = tools.cbm ? indexedRoots(tools.cbm) : new Set();
  for (const { project, root } of repos) {
    if (!fs.existsSync(path.join(root, '.git'))) continue;
    const st = { project, graph: false, hook: false, indexed: false, errors: [] };
    if (tools.cbm) {
      if (indexed.has(root)) st.indexed = true;
      else {
        const r = run(tools.cbm, ['cli', '--quiet', 'index_repository', JSON.stringify({ repo_path: root })]);
        st.indexed = r.status === 0 && /"status":"indexed"/.test(r.stdout || '');
        if (!st.indexed) st.errors.push(`codebase-memory-mcp: ${(r.stderr || r.stdout || 'no se pudo indexar').trim().slice(0, 200)}`);
      }
    }
    if (tools.graphify) {
      const graph = path.join(root, 'graphify-out', 'graph.json');
      if (!fs.existsSync(graph)) {
        const r = run(tools.graphify, ['update', root]);
        if (r.status !== 0 || !fs.existsSync(graph)) st.errors.push(`graphify: ${(r.stderr || r.stdout || 'no se pudo crear el grafo').trim().split('\n').filter((l) => !/warning/.test(l)).slice(-1)[0] || 'error'}`);
      }
      st.graph = fs.existsSync(graph);
      if (st.graph) excludeGraph(root);
      if (!hookInstalled(root)) run(tools.graphify, ['hook', 'install'], { cwd: root, timeout: 60000 });
      st.hook = hookInstalled(root);
      cleanAttributes(root);
    }
    out.repos[root] = st;
  }
  fs.mkdirSync(path.dirname(statusFile()), { recursive: true });
  fs.writeFileSync(statusFile(), JSON.stringify(out, null, 2));
  return out;
}

function readStatus() {
  try { return JSON.parse(fs.readFileSync(statusFile(), 'utf-8')); } catch { return null; }
}

// Lo que falta instalar en este PC, con sus comandos.
function missing(bins) {
  const t = detect(bins);
  return [!t.graphify && 'graphify', !t.cbm && 'codebase-memory-mcp'].filter(Boolean).map((name) => ({ name, install: INSTALL[name] }));
}

// En segundo plano después de sincronizar (una sola a la vez).
function runInBackground() {
  try {
    if (fs.existsSync(lockFile()) && Date.now() - fs.statSync(lockFile()).mtimeMs < 30 * 60000) return false;
    spawn(process.execPath, [path.join(__dirname, '..', 'bin', 'team.js'), 'code-tools', '--quiet'], { detached: true, stdio: 'ignore', env: process.env }).unref();
    return true;
  } catch { return false; }
}

function withLock(fn) {
  fs.mkdirSync(path.dirname(lockFile()), { recursive: true });
  fs.writeFileSync(lockFile(), String(process.pid));
  try { return fn(); } finally { fs.rmSync(lockFile(), { force: true }); }
}

module.exports = { enabled, detect, prepare, readStatus, missing, runInBackground, withLock, findExec, INSTALL };
