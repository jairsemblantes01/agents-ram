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

// Casos de la revisión: cambiar de carpeta nunca sube una copia vieja ni borra
// del equipo lo que solo era una copia de este PC.
test('documentos al cambiar de carpeta: editar tras mudarse, borrar una copia ajena, registros antiguos', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());
  const admin = person('admin');
  let A = as(admin);
  const root = path.join(admin.home, 'proyectos', 'miapp');
  fakeRepo(path.join(root, 'backend'), 'git@github.com:toc/miapp.api.git');
  for (const n of [1, 2, 3]) write(path.join(root, '.ai', 'specs', `SPEC-${n}.md`), `# SPEC-${n}\n\nTeam v1`);
  A.db.setTag(A.db.openDb(), { tag: 'miapp', roots: [root] });
  await A.team.connectAdmin(hub.url, hub.token, admin.opts);
  const p = await A.team.shareTag('miapp', { opts: admin.opts });
  await A.docs.sync('miapp', admin.opts);
  const inv = await A.team.createInvite({ role: 'editor', projectIds: [p.id] });

  const ana = person('ana');
  let B = as(ana);
  const ws = path.join(ana.home, 'toc');
  fakeRepo(path.join(ws, 'miapp', 'backend'), 'https://github.com/toc/miapp.api.git');
  await B.team.join(inv.url, 'Ana', { ...ana.opts, workspace: ws });
  await B.docs.sync('miapp', ana.opts);
  const status = (k) => B.docs.list('miapp', ana.opts).docs.find((d) => d.key === k)?.status;
  const adminDoc = (n) => { const f = path.join(root, '.ai', 'specs', `SPEC-${n}.md`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf-8') : null; };

  // 1. Mover la carpeta y editar antes de sincronizar: es una edición, no una copia ajena.
  const moved = path.join(ana.home, 'renamed');
  fs.renameSync(path.join(ws, 'miapp'), moved);
  B.team.locate('miapp', moved, ana.opts);
  B.docs.write('miapp', '.ai/specs/SPEC-1.md', '# SPEC-1\n\nAna edit after mv', ana.opts);
  assert.strictEqual(status('.ai/specs/SPEC-1.md'), 'edited');
  let r = await B.docs.sync('miapp', ana.opts);
  assert.deepStrictEqual(r.conflicts, []);
  assert.strictEqual(r.pushed, 1);
  A = as(admin);
  await A.docs.sync('miapp', admin.opts);
  assert.match(adminDoc(1), /Ana edit after mv/);

  // 2. Carpeta nueva con una copia vieja: borrarla solo la borra en este PC y vuelve la del equipo.
  B = as(ana);
  const clone2 = path.join(ana.home, 'clone2');
  fakeRepo(path.join(clone2, 'backend'), 'https://github.com/toc/miapp.api.git');
  write(path.join(clone2, '.ai', 'specs', 'SPEC-2.md'), '# SPEC-2\n\nstale copy');
  B.team.locate('miapp', clone2, ana.opts);
  assert.strictEqual(status('.ai/specs/SPEC-2.md'), 'other-copy');
  assert.strictEqual(B.docs.remove('miapp', '.ai/specs/SPEC-2.md', ana.opts).team, false);
  r = await B.docs.sync('miapp', ana.opts);
  assert.strictEqual(r.pushed, 0);
  assert.match(fs.readFileSync(path.join(clone2, '.ai', 'specs', 'SPEC-2.md'), 'utf-8'), /Team v1/);
  A = as(admin);
  await A.docs.sync('miapp', admin.opts);
  assert.match(adminDoc(2), /Team v1/, 'el documento sigue en el equipo');

  // 2b. Borrar el documento sincronizado (mismo contenido) sí se borra del equipo.
  B = as(ana);
  assert.strictEqual(B.docs.remove('miapp', '.ai/specs/SPEC-2.md', ana.opts).team, true);
  r = await B.docs.sync('miapp', ana.opts);
  assert.strictEqual(r.pushed, 1);
  A = as(admin);
  await A.docs.sync('miapp', admin.opts);
  assert.strictEqual(adminDoc(2), null);

  // 3. Registro antiguo (sin archivo anotado) y una copia vieja en la carpeta nueva:
  //    conflicto, nunca se sube encima de la del equipo.
  B = as(ana);
  const st = B.team.readState();
  for (const s of Object.values(st.docs[p.id])) delete s.abs;
  B.team.writeState(st);
  const clone3 = path.join(ana.home, 'clone3');
  fakeRepo(path.join(clone3, 'backend'), 'https://github.com/toc/miapp.api.git');
  write(path.join(clone3, '.ai', 'specs', 'SPEC-3.md'), '# SPEC-3\n\nstale old copy');
  B.team.locate('miapp', clone3, ana.opts);
  assert.strictEqual(status('.ai/specs/SPEC-3.md'), 'other-copy');
  r = await B.docs.sync('miapp', ana.opts);
  assert.strictEqual(r.pushed, 0);
  assert.deepStrictEqual(r.conflicts, ['.ai/specs/SPEC-3.md']);
  A = as(admin);
  await A.docs.sync('miapp', admin.opts);
  assert.match(adminDoc(3), /Team v1/);
  // Los que faltaban en la carpeta nueva se vuelven a bajar.
  assert.match(fs.readFileSync(path.join(clone3, '.ai', 'specs', 'SPEC-1.md'), 'utf-8'), /Ana edit after mv/);
});
