// Cerrar sesión: el hub invalida la clave, lo local se aparta (no se borra) y
// otro usuario puede entrar en el mismo PC sin ver ni subir lo del anterior.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

process.env.AGENTS_RAM_REPORT_SUMMARY = '0'; // sin modelo local en los tests
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `agents-ram-logout-${p}-`));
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

test('cerrar sesión y entrar con otro usuario en el mismo PC; al volver, se recupera lo propio', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());

  const admin = person('admin');
  let A = as(admin);
  const root = path.join(admin.home, 'p', 'miapp');
  realRepo(path.join(root, 'api'), 'git@github.com:toc/miapp.api.git', 'admin@toc.test');
  A.db.setTag(A.db.openDb(), { tag: 'miapp', roots: [root] });
  await A.team.connectAdmin(hub.url, hub.token, admin.opts);
  const p = await A.team.shareTag('miapp', { opts: admin.opts });
  const inv = await A.team.createInvite({ role: 'editor', projectIds: [p.id], uses: 2 });

  // Beto se une en su PC y crea su contraseña.
  const betoPc = person('beto');
  let B = as(betoPc);
  await B.team.join(inv.url, 'Beto', { ...betoPc.opts, workspace: path.join(betoPc.home, 'toc') });
  await B.team.setPassword({ username: 'beto', password: 'beto-prueba-123' });

  // Ana se une en el PC compartido.
  const pc = person('compartido');
  let C = as(pc);
  await C.team.join(inv.url, 'Ana', { ...pc.opts, workspace: path.join(pc.home, 'toc') });
  // Sin contraseña no puede cerrar sesión (no podría volver a entrar).
  await assert.rejects(C.team.logout(pc.opts), /crea tu usuario y contraseña/);
  await C.team.setPassword({ username: 'ana', password: 'ana-prueba-1234' });
  C.items.write(p.id, 'skills', 'deploy', SK('El deploy de Ana'));
  await C.team.sync(pc.opts);
  const anaCfg = C.team.readConfig();

  const out = await C.team.logout(pc.opts);
  assert.equal(out.loggedOut, true);
  assert.equal(out.hubRevoked, true);
  assert.equal(C.team.readConfig(), null);
  assert.equal(C.team.status().connected, false);
  assert.equal(C.team.status().last.hub, hub.url);
  assert.equal(C.team.status().last.username, 'ana');
  assert.deepEqual(C.items.list(), [], 'lo de Ana se aparta del uso');
  // Nada se borró: queda apartado en sessions/.
  const parked = fs.readdirSync(path.join(pc.data, 'sessions'));
  assert.equal(parked.length, 1);
  assert.ok(fs.existsSync(path.join(pc.data, 'sessions', parked[0], 'project-library', String(p.id), 'skills', 'deploy', 'SKILL.md')));
  // La clave vieja ya no sirve en el hub.
  const r = await fetch(`${hub.url}/api/me`, { headers: { Authorization: `Bearer ${anaCfg.token}` } });
  assert.equal(r.status, 401);

  // Beto entra en el PC compartido: no recibe ni sube lo de Ana.
  C = as(pc);
  const b = await C.team.loginPassword(hub.url, 'beto', 'beto-prueba-123', pc.opts);
  assert.equal(b.name, 'Beto');
  assert.equal(b.restored, false);
  assert.deepEqual(C.items.list(), []);
  assert.equal(C.team.readConfig().name, 'Beto');
  await C.team.logout(pc.opts);

  // Ana vuelve: recupera su skill, su PC (device) y su carpeta.
  C = as(pc);
  const a = await C.team.loginPassword(hub.url, 'ana', 'ana-prueba-1234', pc.opts);
  assert.equal(a.restored, true);
  assert.equal(C.team.readConfig().device, anaCfg.device);
  assert.equal(C.team.readConfig().workspace, anaCfg.workspace);
  assert.deepEqual(C.items.list().map((i) => i.name), ['deploy']);
  assert.equal(C.items.list()[0].description, 'El deploy de Ana');
  // Quedó apartada solo la sesión de Beto.
  assert.equal(fs.readdirSync(path.join(pc.data, 'sessions')).length, 1);
});

test('el administrador cierra sesión sin perder su clave', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());
  const admin = person('admin2');
  const A = as(admin);
  await A.team.connectAdmin(hub.url, hub.token, admin.opts);
  const out = await A.team.logout(admin.opts);
  assert.equal(out.loggedOut, true);
  assert.equal(out.hubRevoked, false);
  assert.match(out.note, /clave de administrador sigue valiendo/);
  const again = await A.team.connectAdmin(hub.url, hub.token, admin.opts);
  assert.deepEqual(again.moved, { skills: 0, agents: 0 });
  assert.equal(A.team.readConfig().role, 'admin');
});


test('salir de un proyecto, quitar una carpeta del equipo y renombrar', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());
  const admin = person('admin3');
  let A = as(admin);
  const root = path.join(admin.home, 'p', 'miapp');
  realRepo(path.join(root, 'api'), 'git@github.com:toc/miapp.api.git', 'admin@toc.test');
  realRepo(path.join(root, 'app'), 'git@github.com:toc/miapp.app.git', 'admin@toc.test');
  A.db.setTag(A.db.openDb(), { tag: 'miapp', roots: [root] });
  await A.team.connectAdmin(hub.url, hub.token, admin.opts);
  const p = await A.team.shareTag('miapp', { opts: admin.opts });
  const inv = await A.team.createInvite({ role: 'editor', projectIds: [p.id] });

  const ana = person('ana3');
  let B = as(ana);
  const api = path.join(ana.home, 'toc', 'miapp', 'api');
  const app = path.join(ana.home, 'toc', 'miapp', 'app');
  realRepo(api, 'https://github.com/toc/miapp.api.git', 'ana@toc.test');
  realRepo(app, 'https://github.com/toc/miapp.app.git', 'ana@toc.test');
  await B.team.join(inv.url, 'Ana', { ...ana.opts, workspace: path.join(ana.home, 'toc') });
  const tagOf = () => B.db.listTags(B.db.openDb()).find((x) => x.tag === 'miapp');
  assert.deepEqual(tagOf().roots.sort(), [api, app].sort());

  // Quitar una carpeta: no vuelve al sincronizar, y se puede devolver.
  B.team.excludeRoot('miapp', app, ana.opts);
  assert.deepEqual(tagOf().roots, [api]);
  await B.team.sync(ana.opts);
  assert.deepEqual(tagOf().roots, [api]);
  assert.deepEqual(B.team.status().projects[0].excluded, [app]);
  // También la última: el proyecto deja de estar agrupado, pero no reaparece.
  B.team.excludeRoot('miapp', api, ana.opts);
  assert.equal(tagOf(), undefined);
  await B.team.sync(ana.opts);
  assert.equal(tagOf(), undefined);
  B.team.restoreRoot('miapp', api, ana.opts);
  B.team.restoreRoot('miapp', app, ana.opts);
  await B.team.sync(ana.opts);
  assert.deepEqual(tagOf().roots.sort(), [api, app].sort());

  // Un editor no puede renombrar un proyecto del equipo.
  await assert.rejects(B.team.renameTeamProject('miapp', 'otra', ana.opts), /solo el administrador/);

  // Salir del proyecto: se deja de recibir, la memoria no se toca, y se puede volver.
  B.db.addObservation(B.db.openDb(), { session_id: 's', project_path: api, kind: 'note', summary: 'nota local' });
  const out = B.team.leaveProject('miapp', ana.opts);
  assert.equal(out.left, true);
  assert.equal(tagOf(), undefined);
  await B.team.sync(ana.opts);
  assert.equal(tagOf(), undefined);
  assert.equal(B.team.status().projects.length, 0);
  assert.deepEqual(B.team.status().left.map((x) => x.name), ['miapp']);
  assert.ok(B.db.openDb().prepare("SELECT 1 FROM observations WHERE summary = 'nota local'").get());
  await B.team.rejoinProject(p.id, ana.opts);
  assert.deepEqual(B.team.status().left, []);
  assert.deepEqual(tagOf().roots.sort(), [api, app].sort());

  // El administrador no "sale": elimina el proyecto del equipo.
  A = as(admin);
  assert.throws(() => A.team.leaveProject('miapp', admin.opts), /administrador/);
  // Renombrar (administrador): cambia en el hub y en su proyecto local; Ana lo recibe.
  const r = await A.team.renameTeamProject('miapp', 'Mi App', admin.opts);
  assert.equal(r.name, 'Mi App');
  assert.ok(A.db.listTags(A.db.openDb()).some((x) => x.tag === 'Mi App'));
  B = as(ana);
  await B.team.sync(ana.opts);
  const tags = B.db.listTags(B.db.openDb()).map((x) => x.tag);
  assert.ok(tags.includes('Mi App'));
  assert.ok(!tags.includes('miapp'));
});
