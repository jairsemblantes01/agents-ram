// Documentos de los agentes (.ai/**/*.md) por proyecto: ver, editar y
// sincronizar a mano con versión. Hub real en local; homes y bases temporales.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

process.env.AGENTS_RAM_REPORT_SUMMARY = '0'; // sin modelo local en los tests

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `agents-ram-docs-${p}-`));
const REAL_HOME = process.env.HOME;
process.on('exit', () => { process.env.HOME = REAL_HOME; });

function startHub() {
  const port = 20700 + Math.floor(Math.random() * 1000);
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

function fakeRepo(dir, url) {
  fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.git', 'config'), `[remote "origin"]\n\turl = ${url}\n`);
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
  return { team: require('../lib/team'), docs: require('../lib/docs'), db: require('../lib/db') };
}

const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

test('documentos de los agentes: explorador, edición y sincronización manual con el equipo', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());

  const admin = person('admin');
  let A = as(admin);
  const root = path.join(admin.home, 'proyectos', 'miapp');
  fakeRepo(path.join(root, 'backend'), 'git@github.com:toc/miapp.api.git');
  write(path.join(root, '.ai', 'specs', 'SPEC-1.md'), '# SPEC-1\n\nLogin con JWT.');
  write(path.join(root, 'backend', '.ai', 'plans', 'PLAN-1.md'), '# PLAN-1\n\nPasos.');
  write(path.join(root, 'backend', 'README.md'), 'no es de .ai: no cuenta');
  A.db.setTag(A.db.openDb(), { tag: 'miapp', roots: [root] });

  // Sin equipo: el explorador ya funciona en local.
  let l = A.docs.list('miapp', admin.opts);
  assert.deepStrictEqual(l.docs.map((d) => [d.key, d.status]), [['.ai/specs/SPEC-1.md', 'local'], ['backend/.ai/plans/PLAN-1.md', 'local']]);
  assert.throws(() => A.docs.write('miapp', '.ai/../../fuera.md', 'x', admin.opts), /no válida/);
  assert.throws(() => A.docs.write('miapp', '.ai/specs/x.txt', 'x', admin.opts), /no válida/);
  A.docs.write('miapp', '.ai/decisions/ADR-1.md', '# ADR-1\n\nUsar Mongo.', admin.opts);

  await A.team.connectAdmin(hub.url, hub.token, admin.opts);
  const p = await A.team.shareTag('miapp', { opts: admin.opts });
  l = A.docs.list('miapp', admin.opts);
  assert.ok(l.docs.every((d) => d.status === 'new'));
  const s1 = await A.docs.sync('miapp', admin.opts);
  assert.strictEqual(s1.pushed, 3);
  assert.ok(A.docs.list('miapp', admin.opts).docs.every((d) => d.status === 'synced'));

  // Ana (editora) se une y los recibe en sus carpetas.
  const inv = await A.team.createInvite({ role: 'editor', projectIds: [p.id] });
  const ana = person('ana');
  let B = as(ana);
  const ws = path.join(ana.home, 'toc');
  fakeRepo(path.join(ws, 'miapp', 'backend'), 'https://github.com/toc/miapp.api.git');
  await B.team.join(inv.url, 'Ana', { ...ana.opts, workspace: ws });
  const s2 = await B.docs.sync('miapp', ana.opts);
  assert.strictEqual(s2.pulled, 3);
  assert.strictEqual(fs.readFileSync(path.join(ws, 'miapp', 'backend', '.ai', 'plans', 'PLAN-1.md'), 'utf-8'), '# PLAN-1\n\nPasos.');
  assert.strictEqual(B.docs.read('miapp', '.ai/specs/SPEC-1.md', ana.opts).content, '# SPEC-1\n\nLogin con JWT.');

  // Ana edita y crea; el administrador lo recibe.
  B.docs.write('miapp', '.ai/specs/SPEC-1.md', '# SPEC-1\n\nLogin con JWT y 2FA.', ana.opts);
  B.docs.write('miapp', 'backend/.ai/reviews/REVIEW-1.md', '# REVIEW-1\n\nAPPROVE', ana.opts);
  assert.deepStrictEqual(B.docs.list('miapp', ana.opts).docs.filter((d) => d.status !== 'synced').map((d) => [d.key, d.status]),
    [['.ai/specs/SPEC-1.md', 'edited'], ['backend/.ai/reviews/REVIEW-1.md', 'new']]);
  assert.strictEqual((await B.docs.sync('miapp', ana.opts)).pushed, 2);
  A = as(admin);
  assert.strictEqual((await A.docs.sync('miapp', admin.opts)).pulled, 2);
  assert.match(fs.readFileSync(path.join(root, '.ai', 'specs', 'SPEC-1.md'), 'utf-8'), /2FA/);
  assert.ok(fs.existsSync(path.join(root, 'backend', '.ai', 'reviews', 'REVIEW-1.md')));

  // Los dos editan lo mismo: conflicto, nadie pisa a nadie.
  A.docs.write('miapp', '.ai/decisions/ADR-1.md', '# ADR-1\n\nUsar Mongo (versión admin).', admin.opts);
  await A.docs.sync('miapp', admin.opts);
  B = as(ana);
  B.docs.write('miapp', '.ai/decisions/ADR-1.md', '# ADR-1\n\nUsar Postgres (versión Ana).', ana.opts);
  const s3 = await B.docs.sync('miapp', ana.opts);
  assert.deepStrictEqual(s3.conflicts, ['.ai/decisions/ADR-1.md']);
  assert.match(B.docs.read('miapp', '.ai/decisions/ADR-1.md', ana.opts).content, /Postgres/, 'su versión no se pisa');
  assert.match(B.docs.read('miapp', '.ai/decisions/ADR-1.md', ana.opts).conflict.content, /versión admin/);
  B.docs.resolve('miapp', '.ai/decisions/ADR-1.md', 'theirs', ana.opts);
  assert.match(B.docs.read('miapp', '.ai/decisions/ADR-1.md', ana.opts).content, /versión admin/);

  // Un borrado se propaga.
  B.docs.remove('miapp', 'backend/.ai/reviews/REVIEW-1.md', ana.opts);
  await B.docs.sync('miapp', ana.opts);
  A = as(admin);
  assert.strictEqual((await A.docs.sync('miapp', admin.opts)).deleted, 1);
  assert.ok(!fs.existsSync(path.join(root, 'backend', '.ai', 'reviews', 'REVIEW-1.md')));

  // Un lector recibe pero no sube.
  const invL = await A.team.createInvite({ role: 'viewer', projectIds: [p.id] });
  const luis = person('luis');
  let C = as(luis);
  await C.team.join(invL.url, 'Luis', { ...luis.opts, workspace: path.join(luis.home, 'toc') });
  const sL = await C.docs.sync('miapp', luis.opts);
  assert.deepStrictEqual([sL.pulled, sL.unplaced], [2, 1], 'SPEC y ADR; PLAN espera a que clone el repo backend');
  assert.strictEqual(C.docs.list('miapp', luis.opts).docs.find((d) => d.key === 'backend/.ai/plans/PLAN-1.md').status, 'missing-folder');
  C.docs.write('miapp', '.ai/specs/SPEC-1.md', 'cambio del lector', luis.opts);
  assert.strictEqual((await C.docs.sync('miapp', luis.opts)).pushed, 0);

  // Documentos desactivados en el proyecto: los miembros ya no los reciben.
  A = as(admin);
  await A.team.setProjectShare(p.id, { docs: false });
  C = as(luis);
  await C.team.sync(luis.opts);
  await assert.rejects(C.docs.sync('miapp', luis.opts), /no comparte documentos/);
});
