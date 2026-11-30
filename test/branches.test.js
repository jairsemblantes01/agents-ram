// Rama de git en hechos, notas y documentos: se guarda, viaja por el equipo y
// separa lo de ramas distintas al empezar una sesión.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

process.env.AGENTS_RAM_REPORT_SUMMARY = '0'; // sin modelo local en los tests
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `agents-ram-branch-${p}-`));
const REAL_HOME = process.env.HOME;
process.on('exit', () => { process.env.HOME = REAL_HOME; });

function startHub() {
  const port = 21700 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'hub', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', HUB_DATA_DIR: tmp('hub'), HUB_NAME: 'TOC' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (c) => {
      out += c;
      const token = (/(arh_admin_\S+)/.exec(out) || [])[1];
      if (token && out.includes('Agents Code Hub en el puerto')) resolve({ child, token, url: `http://127.0.0.1:${port}` });
    });
    child.on('exit', (code) => reject(new Error(`el hub terminó (${code}): ${out}`)));
    setTimeout(() => reject(new Error('el hub no arrancó')), 8000);
  });
}

const gitIn = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf-8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: dir } });
function realRepo(dir, url, email) {
  fs.mkdirSync(dir, { recursive: true });
  gitIn(dir, 'init', '-q');
  gitIn(dir, 'config', 'user.email', email);
  gitIn(dir, 'config', 'user.name', email.split('@')[0]);
  gitIn(dir, 'remote', 'add', 'origin', url);
}

function person(name) {
  const data = tmp(name);
  const home = tmp(`${name}-home`);
  return { data, home, opts: { home, libDir: path.join(data, 'library'), teamDir: path.join(data, 'team-library') } };
}

function as(p) {
  process.env.AGENTS_RAM_DB_DIR = p.data;
  process.env.HOME = p.home;
  for (const k of Object.keys(require.cache)) if (k.includes(`${path.sep}lib${path.sep}`)) delete require.cache[k];
  return { team: require('../lib/team'), db: require('../lib/db'), items: require('../lib/project-items') };
}




const commit = (dir) => gitIn(dir, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-q', '--allow-empty', '-m', 'x');

test('hechos y notas llevan su rama; la sesión aparta los de otras ramas; viaja por el equipo', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());
  const admin = person('admin');
  let A = as(admin);
  const root = path.join(admin.home, 'p', 'miapp');
  const repo = path.join(root, 'api');
  realRepo(repo, 'git@github.com:toc/miapp.api.git', 'admin@toc.test');
  gitIn(repo, 'checkout', '-q', '-b', 'main');
  commit(repo);
  gitIn(repo, 'checkout', '-q', '-b', 'develop');
  commit(repo);
  gitIn(repo, 'checkout', '-q', '-b', 'feature/login');
  const db = A.db.openDb();
  A.db.setTag(db, { tag: 'miapp', roots: [root] });
  A.db.addObservation(db, { session_id: 's1', project_path: repo, kind: 'note', summary: 'El login usa JWT' });
  let row = db.prepare("SELECT branch, base_branch FROM observations WHERE summary = 'El login usa JWT'").get();
  assert.deepEqual(row, { branch: 'feature/login', base_branch: 'develop' });
  // Lo que no es hecho ni nota no pregunta a git.
  A.db.addObservation(db, { session_id: 's1', project_path: repo, kind: 'tool_use', summary: 'Read x' });
  assert.equal(db.prepare("SELECT branch FROM observations WHERE summary = 'Read x'").get().branch, null);

  gitIn(repo, 'checkout', '-q', 'develop');
  gitIn(repo, 'checkout', '-q', '-b', 'feature/pagos');
  A.db.addObservation(db, { session_id: 's2', project_path: repo, kind: 'note', summary: 'Pagos con Stripe' });
  gitIn(repo, 'checkout', '-q', 'develop');
  A.db.addObservation(db, { session_id: 's3', project_path: repo, kind: 'fact', summary: 'Postgres 16 en develop' });

  // Sesión en feature/pagos: ve lo suyo y lo de develop, no lo de feature/login.
  gitIn(repo, 'checkout', '-q', 'feature/pagos');
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'hooks', 'session-start.js')], {
    input: JSON.stringify({ session_id: 'x', cwd: repo }), encoding: 'utf-8', env: { ...process.env },
  });
  const ctx = JSON.parse(out).hookSpecificOutput.additionalContext;
  assert.match(ctx, /Rama actual: feature\/pagos \(partió de develop\)/);
  assert.match(ctx, /Pagos con Stripe/);
  assert.match(ctx, /\(rama develop ← main\) Postgres 16/);
  assert.doesNotMatch(ctx, /El login usa JWT/);
  assert.match(ctx, /Se omiten 1 hecho\(s\)\/nota\(s\) de otras ramas \(feature\/login\)/);

  // Por el equipo: la nota llega con la rama de quien la guardó.
  await A.team.connectAdmin(hub.url, hub.token, admin.opts);
  const p = await A.team.shareTag('miapp', { opts: admin.opts });
  await A.team.sync(admin.opts);
  const inv = await A.team.createInvite({ role: 'editor', projectIds: [p.id] });
  const ana = person('ana');
  const B = as(ana);
  const anaRepo = path.join(ana.home, 'toc', 'miapp', 'api');
  realRepo(anaRepo, 'https://github.com/toc/miapp.api.git', 'ana@toc.test');
  await B.team.join(inv.url, 'Ana', { ...ana.opts, workspace: path.join(ana.home, 'toc') });
  const got = B.db.openDb().prepare("SELECT branch, base_branch FROM observations WHERE summary LIKE '%El login usa JWT'").get();
  assert.deepEqual(got, { branch: 'feature/login', base_branch: 'develop' });

  // Documentos: la rama con la que se guardó viaja con el documento.
  A = as(admin);
  gitIn(repo, 'checkout', '-q', 'feature/login');
  const docs = require('../lib/docs');
  docs.write('miapp', 'api/.ai/specs/SPEC-1.md', '# Login\n');
  const listed = docs.list('miapp').docs.find((d) => d.key === 'api/.ai/specs/SPEC-1.md');
  assert.equal(listed.branch, 'feature/login');
  assert.equal(listed.baseBranch, 'develop');
  // Aunque luego se cambie de rama, queda la rama con la que se guardó.
  gitIn(repo, 'checkout', '-q', 'develop');
  assert.equal(docs.read('miapp', 'api/.ai/specs/SPEC-1.md').branch, 'feature/login');
  await docs.sync('miapp');
  const remote = await A.team.hubCall('GET', `/api/projects/${p.id}/docs`);
  const r = remote.find((d) => d.path === 'api/.ai/specs/SPEC-1.md');
  assert.equal(r.branch, 'feature/login');
  assert.equal(r.base_branch, 'develop');
});
