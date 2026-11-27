// Varios PCs con el mismo usuario, y skills y agentes propios por proyecto.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

process.env.AGENTS_RAM_REPORT_SUMMARY = '0'; // sin modelo local en los tests
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `agents-ram-multi-${p}-`));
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



const SK = (d) => `---\nname: deploy\ndescription: ${d}\n---\nPasos de despliegue.\n`;

test('el mismo usuario en otro PC: recibe sus notas, sus skills del proyecto y sus repos; el admin ve sus skills', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());

  const admin = person('admin');
  let A = as(admin);
  const root = path.join(admin.home, 'p', 'miapp');
  realRepo(path.join(root, 'api'), 'git@github.com:toc/miapp.api.git', 'admin@toc.test');
  A.db.setTag(A.db.openDb(), { tag: 'miapp', roots: [root] });
  await A.team.connectAdmin(hub.url, hub.token, admin.opts);
  const p = await A.team.shareTag('miapp', { opts: admin.opts });
  const inv = await A.team.createInvite({ role: 'editor', projectIds: [p.id] });

  // --- PC 1 de Ana ---
  const pc1 = person('ana1');
  let B = as(pc1);
  const repo1 = path.join(pc1.home, 'toc', 'miapp', 'api');
  realRepo(repo1, 'https://github.com/toc/miapp.api.git', 'ana@toc.test');
  await B.team.join(inv.url, 'Ana', { ...pc1.opts, workspace: path.join(pc1.home, 'toc') });
  const dev1 = B.team.readConfig().device;
  assert.match(dev1, /^[a-f0-9]{12}$/);
  B.db.addObservation(B.db.openDb(), { session_id: 'n1', project_path: repo1, kind: 'note', summary: 'El api usa Postgres 16' });
  B.items.write(p.id, 'skills', 'deploy', SK('Desplegar miapp'));
  let s = await B.team.sync(pc1.opts);
  assert.deepStrictEqual([s.pushed.notes, s.myItems.pushed], [1, 1]);
  // Instalada dentro del repo para Claude Code, y fuera de git.
  assert.ok(fs.lstatSync(path.join(repo1, '.claude', 'skills', 'deploy')).isSymbolicLink());
  assert.match(fs.readFileSync(path.join(repo1, '.git', 'info', 'exclude'), 'utf-8'), /\/\.claude\/skills\/deploy/);

  // --- Enlace de un solo uso para el PC 2 ---
  const link = await B.team.createLoginLink();
  assert.match(link.url, /\/l\/[A-Za-z0-9_-]+$/);
  const page = await (await fetch(link.url)).text();
  assert.match(page, /Entrar como Ana/);

  // --- PC 2 de Ana: el repo clonado con otro nombre ---
  const pc2 = person('ana2');
  let C = as(pc2);
  const repo2 = path.join(pc2.home, 'trabajo', 'miapp', 'backend');
  realRepo(repo2, 'https://github.com/toc/miapp.api', 'ana@toc.test');
  const L = await C.team.login(link.url, pc2.opts);
  assert.deepStrictEqual([L.name, L.role], ['Ana', 'editor']);
  assert.notStrictEqual(C.team.readConfig().device, dev1, 'cada PC tiene su identidad');
  assert.strictEqual(L.found[0].folder, path.dirname(repo2), 'encontró su repo');
  await assert.rejects(C.team.login(link.url), /Ya hay un equipo conectado/);
  // Recibe su propia nota (de otro PC) y su skill, instalada en su repo.
  const own = C.db.openDb().prepare("SELECT summary FROM observations WHERE summary LIKE '%Postgres%'").all();
  assert.deepStrictEqual(own.map((x) => x.summary), ['(tuyo, de otro PC) El api usa Postgres 16']);
  assert.match(fs.readFileSync(path.join(repo2, '.claude', 'skills', 'deploy', 'SKILL.md'), 'utf-8'), /Desplegar miapp/);
  // El enlace ya no sirve otra vez.
  const again = person('ana3');
  as(again);
  await assert.rejects(require('../lib/team').login(link.url), /no es válido/);

  // --- Cambios entre sus PCs, y conflicto ---
  C = as(pc2);
  C.items.write(p.id, 'skills', 'deploy', SK('Desplegar miapp v2 (desde PC2)'));
  C.items.write(p.id, 'agents', 'revisor', '---\nname: revisor\ndescription: Revisa PRs\n---\nRevisa.\n');
  s = await C.team.sync(pc2.opts);
  assert.strictEqual(s.myItems.pushed, 2);
  assert.match(fs.readFileSync(path.join(repo2, '.claude', 'agents', 'revisor.md'), 'utf-8'), /agents-ram:project-item/);
  B = as(pc1);
  B.items.write(p.id, 'skills', 'deploy', SK('Versión del PC1 sin sincronizar'));
  s = await B.team.sync(pc1.opts);
  assert.deepStrictEqual(s.myItems.conflicts, [`${p.id}/skills/deploy`]);
  assert.strictEqual(s.myItems.pulled, 1, 'el agente nuevo sí llega');
  assert.ok(fs.existsSync(path.join(repo1, '.claude', 'agents', 'revisor.md')));
  const st = B.team.readState();
  B.items.resolve(st, p.id, 'skills', 'deploy', 'theirs');
  B.team.writeState(st);
  assert.match(B.items.list(p.id).find((x) => x.name === 'deploy').content, /PC2/);

  // --- Reportes: cada PC manda el suyo (no se pisan) ---
  B.db.addObservation(B.db.openDb(), { session_id: 'w1', project_path: repo1, kind: 'user_prompt', summary: 'User asked: algo en pc1' });
  await B.team.sync(pc1.opts);
  C = as(pc2);
  C.db.addObservation(C.db.openDb(), { session_id: 'w2', project_path: repo2, kind: 'user_prompt', summary: 'User asked: algo en pc2' });
  await C.team.sync(pc2.opts);
  A = as(admin);
  const reps = await A.team.listReports({ project: p.id });
  assert.strictEqual(reps.length, 2, 'un reporte por PC');
  assert.ok(reps.every((r) => r.key.includes('@') && r.data.pc));

  // --- El administrador ve sus skills y agentes del proyecto ---
  const items = await A.team.hubCall('GET', `/api/admin/user-items?project=${p.id}`);
  assert.deepStrictEqual(items.map((x) => [x.user, x.kind, x.name]).sort(), [['Ana', 'agents', 'revisor'], ['Ana', 'skills', 'deploy']]);
  const ana = (await A.team.adminState()).users.find((u) => u.name === 'Ana');
  assert.deepStrictEqual([ana.devices.length, ana.projectItems], [1, 2]);
  // y puede crear un enlace para ella (p. ej. si perdió su PC).
  assert.match((await A.team.createLoginLink(ana.id)).url, /\/l\//);

  // --- Quitarle el acceso al PC 2 ---
  B = as(pc1);
  const devs = await B.team.listDevices();
  await B.team.revokeDevice(devs[0].id);
  C = as(pc2);
  await assert.rejects(C.team.sync(pc2.opts), /401|sesión|clave|autoriz/i);
});

test('ruta manual de un repo del proyecto', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());
  const admin = person('adm');
  const A = as(admin);
  const root = path.join(admin.home, 'p', 'web');
  realRepo(path.join(root, 'app'), 'https://github.com/toc/web.app.git', 'admin@toc.test');
  realRepo(path.join(root, 'app-copia'), 'https://github.com/toc/web.app.git', 'admin@toc.test');
  realRepo(path.join(root, 'otro'), 'https://github.com/toc/otro.git', 'admin@toc.test');
  A.db.setTag(A.db.openDb(), { tag: 'web', roots: [root] });
  await A.team.connectAdmin(hub.url, hub.token, admin.opts);
  await A.team.shareTag('web', { opts: admin.opts });
  let r = A.team.locateRepo('web', 'app', path.join(root, 'app-copia'), admin.opts);
  assert.deepStrictEqual([r.root, r.manual, r.mismatch], [path.join(root, 'app-copia'), true, false]);
  r = A.team.locateRepo('web', 'app', path.join(root, 'otro'), admin.opts);
  assert.strictEqual(r.mismatch, true, 'se respeta, pero avisa que el remoto no coincide');
  r = A.team.locateRepo('web', 'app', null, admin.opts);
  assert.deepStrictEqual([r.root, r.manual], [path.join(root, 'app'), false]);
  assert.throws(() => A.team.locateRepo('web', 'nada', root), /no tiene el repo/);
});

test('usuario y contraseña: se crean tras entrar, sirven en otro PC, con bloqueo y restablecimiento; duración del enlace', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());
  const admin = person('admpw');
  let A = as(admin);
  await A.team.connectAdmin(hub.url, hub.token, admin.opts);
  const inv = await A.team.createInvite({ role: 'editor' });

  const pc1 = person('lu1');
  let B = as(pc1);
  await B.team.join(inv.url, 'Lucía Pérez', { ...pc1.opts, workspace: path.join(pc1.home, 'toc') });
  assert.deepStrictEqual(await B.team.account(), { username: null, hasPassword: false });
  await assert.rejects(B.team.setPassword({ username: 'lucia', password: 'corta' }), /al menos 10/);
  await assert.rejects(B.team.setPassword({ username: 'L U', password: 'prueba-larga-123' }), /Usuario no válido/);
  await B.team.setPassword({ username: 'Lucia', password: 'prueba-larga-123' });
  assert.deepStrictEqual(await B.team.account(), { username: 'lucia', hasPassword: true });
  // Cambiarla exige la actual.
  await assert.rejects(B.team.setPassword({ username: 'lucia', password: 'otra-prueba-456', current: 'mala-mala-mala' }), /actual no es correcta/);
  // El nombre de usuario no se puede repetir.
  A = as(admin);
  await assert.rejects(A.team.setPassword({ username: 'lucia', password: 'admin-prueba-789' }), /ya lo usa otra persona/);

  // Otro PC: entra con usuario y contraseña (sin enlace).
  const pc2 = person('lu2');
  let C = as(pc2);
  await assert.rejects(C.team.loginPassword(hub.url, 'lucia', 'incorrecta-000'), /Usuario o contraseña incorrectos/);
  await assert.rejects(C.team.loginPassword(hub.url, 'nadie', 'prueba-larga-123'), /Usuario o contraseña incorrectos/);
  const r = await C.team.loginPassword(hub.url, 'LUCIA', 'prueba-larga-123', pc2.opts);
  assert.deepStrictEqual([r.name, r.role], ['Lucía Pérez', 'editor']);
  assert.strictEqual(C.team.readConfig().via, 'login');
  A = as(admin);
  let u = (await A.team.adminState()).users.find((x) => x.name === 'Lucía Pérez');
  assert.deepStrictEqual([u.username, u.hasPassword, u.devices.length], ['lucia', true, 1]);
  assert.ok((await A.team.events()).events.some((e) => /entró con su contraseña desde otro PC/.test(e.summary)));

  // 5 intentos fallidos bloquean el usuario 15 minutos (aunque luego acierte).
  const pc3 = person('lu3');
  let D = as(pc3);
  for (let i = 0; i < 5; i += 1) await assert.rejects(D.team.loginPassword(hub.url, 'lucia', `mala-${i}-xxxxxx`), /incorrectos/);
  await assert.rejects(D.team.loginPassword(hub.url, 'lucia', 'prueba-larga-123'), /espera 15 minutos/);

  // El administrador le quita la contraseña: ya no entra con ella; con un enlace sí, y la vuelve a crear.
  A = as(admin);
  await A.team.resetPassword(u.id);
  u = (await A.team.adminState()).users.find((x) => x.name === 'Lucía Pérez');
  assert.strictEqual(u.hasPassword, false);
  // Duración elegida del enlace (4 horas).
  const link = await A.team.createLoginLink(u.id, 240);
  const mins = (Date.parse(`${link.expires_at.replace(' ', 'T')}Z`) - Date.now()) / 60000;
  assert.ok(mins > 235 && mins <= 240, `dura 4 horas (${mins})`);
  D = as(person('lu4'));
  await assert.rejects(D.team.loginPassword(hub.url, 'lucia', 'prueba-larga-123'), /incorrectos|espera/);
  await D.team.login(link.url);
  await D.team.setPassword({ username: 'lucia', password: 'nueva-prueba-999' });
  assert.deepStrictEqual(await D.team.account(), { username: 'lucia', hasPassword: true });
});

