// Reportes de actividad de los invitados: diarios o por sesión, con git real.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

process.env.AGENTS_RAM_REPORT_SUMMARY = '0'; // sin modelo local en los tests
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `agents-ram-rep-${p}-`));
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
  return { team: require('../lib/team'), db: require('../lib/db'), reports: require('../lib/reports') };
}

test('commandKind: solo el tipo de comando, nunca argumentos ni variables', () => {
  const { commandKind } = require('../lib/reports');
  assert.strictEqual(commandKind('Bash: Run tests — cd /x/api && npm test'), 'npm');
  assert.strictEqual(commandKind('Bash: DB_PASSWORD=secreta node migrar.js'), 'node');
  assert.strictEqual(commandKind('Bash: sudo docker ps'), 'docker');
});

test('reportes de actividad: diario, por sesión, desactivado; solo invitados; sin texto privado', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());

  const admin = person('admin');
  let A = as(admin);
  const root = path.join(admin.home, 'p', 'miapp');
  realRepo(path.join(root, 'backend'), 'git@github.com:toc/miapp.api.git', 'admin@toc.test');
  A.db.setTag(A.db.openDb(), { tag: 'miapp', roots: [root] });
  A.db.addObservation(A.db.openDb(), { session_id: 'admin-s', project_path: path.join(root, 'backend'), kind: 'user_prompt', summary: 'User asked: algo del admin' });
  await A.team.connectAdmin(hub.url, hub.token, admin.opts);
  const p = await A.team.shareTag('miapp', { opts: admin.opts });
  const inv = await A.team.createInvite({ role: 'editor', projectIds: [p.id] });
  const invL = await A.team.createInvite({ role: 'viewer' });

  // Ana: repo real clonado según la guía.
  const ana = person('ana');
  let B = as(ana);
  const ws = path.join(ana.home, 'toc');
  const repo = path.join(ws, 'miapp', 'backend');
  realRepo(repo, 'https://github.com/toc/miapp.api.git', 'ana@toc.test');
  // Actividad de antes de unirse: no debe reportarse.
  B.db.addObservation(B.db.openDb(), { session_id: 'vieja', project_path: repo, kind: 'user_prompt', summary: 'User asked: algo de antes' });
  await new Promise((r) => setTimeout(r, 1100));
  await B.team.join(inv.url, 'Ana', { ...ana.opts, workspace: ws });
  await new Promise((r) => setTimeout(r, 1100));

  // Sesión de trabajo de Ana con un agente.
  const obs = (kind, summary, extra = {}) => B.db.addObservation(B.db.openDb(), { session_id: 'ana-s1', project_path: repo, kind, summary, ...extra });
  obs('user_prompt', 'User asked: agrega el login; mi contraseña de prueba es Secreta123');
  obs('tool_use', `Edited ${path.join(repo, 'src', 'login.js')}`, { tool_name: 'Edit' });
  obs('tool_use', `Edited ${path.join(repo, 'src', 'login.js')}`, { tool_name: 'Edit' });
  obs('tool_use', `Wrote ${path.join(repo, 'test', 'login.test.js')}`, { tool_name: 'Write' });
  obs('tool_use', 'Bash: Pruebas — cd backend && DB_PASSWORD=x npm test', { tool_name: 'Bash' });
  obs('tool_use', `Edited ${path.join(admin.home, 'fuera-del-proyecto.js')}`, { tool_name: 'Edit' });
  obs('session_summary', 'Respuesta de Claude: listo, agregué el login con JWT');
  obs('fact', 'El login usa JWT con expiración de 15 minutos');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'src', 'login.js'), 'module.exports = 1;\n');
  gitIn(repo, 'add', '.');
  gitIn(repo, 'commit', '-q', '-m', 'feat(auth): login con JWT');

  const s1 = await B.team.sync(ana.opts);
  assert.strictEqual(s1.reports, 1, 'un reporte diario');

  A = as(admin);
  let reps = await A.team.listReports({ project: p.id });
  assert.strictEqual(reps.length, 1);
  const r = reps[0];
  assert.deepStrictEqual([r.user, r.project, r.period, r.key.split('@')[0].length], ['Ana', 'miapp', 'day', 10]);
  assert.deepStrictEqual([r.data.sessions, r.data.prompts, r.data.answers], [1, 1, 1], 'lo de antes de unirse no cuenta');
  assert.deepStrictEqual(r.data.files, [{ path: 'backend/src/login.js', edits: 2 }, { path: 'backend/test/login.test.js', edits: 1 }]);
  assert.deepStrictEqual(r.data.commands, { total: 1, byKind: { npm: 1 } });
  assert.deepStrictEqual(r.data.commits.map((c) => [c.repo, c.subject, c.files]), [['backend', 'feat(auth): login con JWT', 1]]);
  assert.deepStrictEqual(r.data.facts, ['El login usa JWT con expiración de 15 minutos']);
  const json = JSON.stringify(reps);
  for (const secret of ['Secreta123', 'DB_PASSWORD', 'agrega el login', 'fuera-del-proyecto', 'algo de antes', 'algo del admin']) {
    assert.ok(!json.includes(secret), `el reporte no debe contener «${secret}»`);
  }

  // Más trabajo el mismo día: se actualiza el mismo reporte (no se duplica).
  B = as(ana);
  B.db.addObservation(B.db.openDb(), { session_id: 'ana-s2', project_path: repo, kind: 'user_prompt', summary: 'User asked: otra cosa' });
  await B.team.syncProject(p.id, ana.opts);
  A = as(admin);
  reps = await A.team.listReports({ project: p.id });
  assert.deepStrictEqual([reps.length, reps[0].data.sessions, reps[0].data.prompts], [1, 2, 2]);

  // Por sesión: el administrador lo cambia y llegan dos reportes, uno por sesión.
  const full = (await A.team.adminState()).projects.find((x) => x.id === p.id);
  await A.team.saveProject({ ...full, share: { ...full.share, reports: 'session' } });
  B = as(ana);
  await B.team.sync(ana.opts);
  A = as(admin);
  const sessions = (await A.team.listReports({ project: p.id })).filter((x) => x.period === 'session');
  assert.deepStrictEqual(sessions.map((x) => x.key.split('@')[0]).sort(), ['ana-s1', 'ana-s2']);
  assert.deepStrictEqual(sessions.find((x) => x.key.startsWith('ana-s1')).data.commits.length, 1);

  // Filtros por persona y lo que ve cada invitado.
  const st = await A.team.adminState();
  const anaId = st.users.find((u) => u.name === 'Ana').id;
  assert.strictEqual((await A.team.listReports({ user: anaId })).length, 3);
  B = as(ana);
  assert.ok((await B.team.listReports({})).every((x) => x.user === 'Ana'), 'Ana ve solo los suyos');
  const luis = person('luis');
  const C = as(luis);
  await C.team.join(invL.url, 'Luis', { ...luis.opts, workspace: path.join(luis.home, 'toc') });
  assert.deepStrictEqual(await C.team.listReports({}), [], 'Luis no ve los de Ana');

  // Desactivado: ya no se envían.
  A = as(admin);
  await A.team.saveProject({ ...(await A.team.adminState()).projects.find((x) => x.id === p.id), share: { ...full.share, reports: 'off' } });
  B = as(ana);
  B.db.addObservation(B.db.openDb(), { session_id: 'ana-s3', project_path: repo, kind: 'user_prompt', summary: 'User asked: tercera' });
  assert.strictEqual((await B.team.sync(ana.opts)).reports, 0);
});

test('resumen del modelo local: solo con material, para que no invente', () => {
  const { hasMaterial } = require('../lib/reports');
  const base = { answers: 0, filesTotal: 0, commits: [] };
  assert.strictEqual(hasMaterial({ ...base, prompts: 1 }), false, 'un «hola» sin respuesta ni cambios no se resume');
  assert.strictEqual(hasMaterial({ ...base, answers: 1 }), true);
  assert.strictEqual(hasMaterial({ ...base, filesTotal: 2 }), true);
  assert.strictEqual(hasMaterial({ ...base, commits: [{}] }), true);
});
