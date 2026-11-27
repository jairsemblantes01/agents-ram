// Equipo de punta a punta con un hub real (hub/server.js) en un puerto local y
// tres personas (administrador, editora, lector), cada una con su base,
// biblioteca y home temporales. Nunca toca la memoria ni los clientes reales.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `agents-ram-team-${p}-`));
process.env.AGENTS_RAM_REPORT_SUMMARY = '0'; // sin modelo local en los tests
delete process.env.AGENTS_RAM_LIBRARY_DIR;
delete process.env.AGENTS_RAM_TEAM_LIBRARY_DIR;

function startHub(dataDir = tmp('hubdata')) {
  const port = 18700 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'hub', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', HUB_DATA_DIR: dataDir, HUB_NAME: 'TOC' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (c) => {
      out += c;
      const token = (/(arh_admin_\S+)/.exec(out) || [])[1];
      const recovery = (/(arh_rec_\S+)/.exec(out) || [])[1];
      if (token && out.includes('Agents Code Hub en el puerto')) resolve({ child, token, recovery, dataDir, url: `http://127.0.0.1:${port}` });
    });
    child.on('exit', (code) => reject(new Error(`el hub terminó (${code}): ${out}`)));
    setTimeout(() => reject(new Error(`el hub no arrancó: ${out}`)), 8000);
  });
}

function fakeRepo(dir, url) {
  fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.git', 'config'), `[remote "origin"]\n\turl = ${url}\n`);
}

// Cada persona: su carpeta de datos (memoria, team.json) y su home con clientes.
function person(name) {
  const data = tmp(name);
  const home = tmp(`${name}-home`);
  fs.mkdirSync(path.join(home, '.claude'));
  return { data, home, opts: { home, libDir: path.join(data, 'library'), teamDir: path.join(data, 'team-library') } };
}

// Los módulos leen AGENTS_RAM_DB_DIR al abrir la base: se cambia según quién actúa.
// Cada persona actúa con su propio HOME temporal: así ninguna carpeta por
// defecto (p. ej. la del equipo, ~/toc) puede caer en el home real.
const REAL_HOME = process.env.HOME;
process.on('exit', () => { process.env.HOME = REAL_HOME; });
function as(p) {
  process.env.AGENTS_RAM_DB_DIR = p.data;
  process.env.HOME = p.home;
  for (const k of Object.keys(require.cache)) if (k.includes(`${path.sep}lib${path.sep}`)) delete require.cache[k];
  return { team: require('../lib/team'), library: require('../lib/library'), db: require('../lib/db') };
}

test('equipo: roles, proyectos por repo, estructura de carpetas, notas, conflictos, avisos y recuperación', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());

  // --- Administrador: su biblioteca personal pasa al equipo al conectarse ---
  const admin = person('admin');
  let A = as(admin);
  A.library.uploadItem('skills', 'commits', '---\ndescription: Commits del equipo\n---\n# Commits\n', {
    ...admin.opts, files: [{ path: 'scripts/check.sh', data: Buffer.from('echo ok').toString('base64') }],
  });
  const miapp = path.join(admin.home, 'proyectos', 'miapp');
  fakeRepo(path.join(miapp, 'backend'), 'git@github.com:toc/miapp.api.git');
  fakeRepo(path.join(miapp, 'frontend'), 'git@github.com:toc/miapp.app.git');
  const adb = A.db.openDb();
  A.db.setTag(adb, { tag: 'miapp', roots: [miapp] });
  A.db.addObservation(adb, { session_id: 's', project_path: path.join(miapp, 'backend'), kind: 'fact', summary: 'El api firma los JWT con RS256' });
  A.db.addObservation(adb, { session_id: 's', project_path: path.join(miapp, 'backend'), kind: 'user_prompt', summary: 'User asked: algo privado' });

  await assert.rejects(A.team.connectAdmin(hub.url, 'arh_admin_falsa', admin.opts), /revocado|no es válida/);
  const conn = await A.team.connectAdmin(hub.url, hub.token, admin.opts);
  assert.deepStrictEqual([conn.moved.skills, conn.pushed.items], [1, 1], 'la biblioteca personal pasa al equipo y sube');
  assert.strictEqual(A.library.listLibrary(admin.opts).skills.length, 0);
  assert.strictEqual(fs.readlinkSync(path.join(admin.home, '.claude', 'skills', 'commits')), path.join(admin.opts.teamDir, 'skills', 'commits'));

  const project = await A.team.shareTag('miapp', { opts: admin.opts });
  assert.deepStrictEqual(project.repos.map((r) => [r.slug, r.path]), [['toc/miapp.api', 'backend'], ['toc/miapp.app', 'frontend']]);
  // Compartir el proyecto ya lo sincroniza: sube el hecho, el prompt no.
  const sharedNow = await A.team.projectDetails(project.id);
  assert.deepStrictEqual(sharedNow.notes.map((n) => n.text), ['El api firma los JWT con RS256'], 'sube el hecho del proyecto; el prompt no');
  assert.strictEqual((await A.team.sync(admin.opts)).pushed.notes, 0, 'y no lo vuelve a subir');
  const otro = await A.team.saveProject({ name: 'secreto', repos: [{ host: 'github.com', slug: 'toc/secreto', path: 'secreto' }] });

  const inviteEd = await A.team.createInvite({ note: 'Ana', role: 'editor', projectIds: [project.id] });
  const inviteVw = await A.team.createInvite({ note: 'Luis', role: 'viewer', projectIds: [project.id] });
  const page = await (await fetch(inviteEd.url)).text();
  assert.match(page, /Entrarás como <b>editor<\/b>/);
  assert.match(page, /miapp\/\n.*backend\/ {3}← toc\/miapp\.api/);
  assert.match(page, /git clone https:\/\/github\.com\/toc\/miapp\.api\.git ~\/toc\/miapp\/backend/);
  assert.doesNotMatch(page, /secreto/, 'la invitación solo muestra los proyectos asignados');

  // --- Editora: clona según la guía, se une y recibe todo ---
  const ana = person('ana');
  let B = as(ana);
  const ws = path.join(ana.home, 'toc');
  fakeRepo(path.join(ws, 'miapp', 'backend'), 'https://github.com/toc/miapp.api');
  const joined = await B.team.join(inviteEd.url, 'Ana', { ...ana.opts, workspace: ws });
  assert.strictEqual(joined.role, 'editor');
  assert.deepStrictEqual(joined.projects, [{ name: 'miapp', found: 1, repos: 2, folders: 0 }], 'solo ve su proyecto; encontró 1 de 2 repos');
  assert.deepStrictEqual(joined.missingRequired.map((r) => r.path), ['frontend']);
  const g = joined.guide[0];
  assert.strictEqual(g.repos.find((r) => r.path === 'frontend').root, null);
  assert.match(g.repos.find((r) => r.path === 'frontend').clone, /git clone https:\/\/github\.com\/toc\/miapp\.app\.git/);
  assert.strictEqual(joined.pulled.notes, 1);
  const bdb = B.db.openDb();
  const got = bdb.prepare("SELECT project_path, summary, source FROM observations WHERE kind = 'fact'").get();
  assert.deepStrictEqual(got, { project_path: path.join(ws, 'miapp', 'backend'), summary: '(de Administrador) El api firma los JWT con RS256', source: 'team:Administrador' });
  assert.deepStrictEqual(B.db.listTags(bdb).map((x) => x.tag), ['miapp'], 'el proyecto del equipo pasa a ser un proyecto local');
  assert.ok(fs.existsSync(path.join(ana.home, '.claude', 'skills', 'commits', 'scripts', 'check.sh')));

  // Ana intenta editar la skill del administrador (no puede: vuelve a la del equipo),
  // publica una suya y aporta una nota; el administrador recibe el aviso.
  fs.writeFileSync(path.join(ana.opts.teamDir, 'skills', 'commits', 'SKILL.md'), '---\ndescription: Commits del equipo v2\n---\n# Commits v2\n');
  const revDir = (p) => path.join(p.opts.teamDir, 'skills', 'revisiones');
  fs.mkdirSync(revDir(ana), { recursive: true });
  fs.writeFileSync(path.join(revDir(ana), 'SKILL.md'), '---\ndescription: Revisiones de Ana\n---\n# v1\n');
  B.db.addObservation(bdb, { session_id: 's2', project_path: path.join(ws, 'miapp', 'backend'), kind: 'note', summary: 'Probar con JWT de 15 min' });
  assert.deepStrictEqual(B.team.status(ana.opts).pending.map((p) => p.change).sort(), ['edit', 'new']);
  const s2 = await B.team.sync(ana.opts);
  assert.deepStrictEqual([s2.pushed.items, s2.pushed.notes, s2.restored], [1, 1, ['skills/commits']]);
  assert.match(fs.readFileSync(path.join(ana.opts.teamDir, 'skills', 'commits', 'SKILL.md'), 'utf-8'), /Commits del equipo/, 'vuelve a la versión del administrador');
  assert.doesNotMatch(fs.readFileSync(path.join(ana.opts.teamDir, 'skills', 'commits', 'SKILL.md'), 'utf-8'), /v2/);

  A = as(admin);
  const news = await A.team.newForNotification();
  assert.deepStrictEqual(news.map((e) => e.summary).sort(), ['Ana creó la skill «revisiones»', 'Ana se unió como editor', 'Ana subió 1 recuerdo (hechos, notas o conversaciones) a «miapp»']);
  assert.strictEqual((await A.team.newForNotification()).length, 0, 'no se avisa dos veces');
  const sA = await A.team.sync(admin.opts);
  assert.strictEqual(sA.pulled.notes, 1, 'recibe la nota de Ana');
  assert.ok(A.db.openDb().prepare("SELECT 1 FROM observations WHERE source = 'team:Ana' AND summary = '(de Ana) Probar con JWT de 15 min'").get());
  assert.ok(fs.existsSync(path.join(revDir(admin), 'SKILL.md')), 'recibe la skill de Ana');

  // Conflicto: Ana sube otra versión de su skill mientras el administrador la cambiaba sin sincronizar.
  B = as(ana);
  fs.writeFileSync(path.join(revDir(ana), 'SKILL.md'), '---\ndescription: Revisiones de Ana\n---\n# v2 de Ana\n');
  assert.strictEqual((await B.team.sync(ana.opts)).pushed.items, 1);
  A = as(admin);
  fs.writeFileSync(path.join(revDir(admin), 'SKILL.md'), '---\ndescription: Versión del admin\n---\n# Admin\n');
  const s3 = await A.team.sync(admin.opts);
  assert.deepStrictEqual(s3.conflicts, ['skills/revisiones']);
  assert.match(fs.readFileSync(path.join(revDir(admin), 'SKILL.md'), 'utf-8'), /Versión del admin/, 'su versión no se pisa');
  A.team.resolveConflict('skills', 'revisiones', 'mine', admin.opts);
  const s4 = await A.team.sync(admin.opts);
  assert.deepStrictEqual([s4.pushed.items, s4.conflicts.length, s4.pushed.notes], [1, 0, 0], 'la nota de Ana no rebota de vuelta');

  // --- Lector: recibe, no puede subir ---
  const luis = person('luis');
  let C = as(luis);
  await C.team.join(inviteVw.url, 'Luis', luis.opts);
  fs.mkdirSync(path.join(luis.opts.teamDir, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(luis.opts.teamDir, 'agents', 'mio.md'), '---\ndescription: x\n---\nx');
  assert.deepStrictEqual(C.team.status(luis.opts).pending, [], 'un lector no tiene cambios para subir');
  await C.team.sync(luis.opts);
  assert.ok(!fs.existsSync(path.join(luis.opts.teamDir, 'agents', 'mio.md')), 'lo que no está en el hub se quita');
  assert.match(fs.readFileSync(path.join(luis.opts.teamDir, 'skills', 'commits', 'SKILL.md'), 'utf-8'), /Commits del equipo/);
  assert.match(fs.readFileSync(path.join(luis.opts.teamDir, 'skills', 'revisiones', 'SKILL.md'), 'utf-8'), /Versión del admin/, 'recibe la versión que quedó tras el conflicto');

  // --- Acceso por proyecto y roles ---
  A = as(admin);
  const st = await A.team.adminState();
  assert.deepStrictEqual(st.users.map((u) => [u.name, u.role]), [['Administrador', 'admin'], ['Ana', 'editor'], ['Luis', 'viewer']]);
  const anaId = st.users.find((u) => u.name === 'Ana').id;
  await A.team.saveProject({ ...st.projects.find((p) => p.id === otro.id), access: [anaId] });
  await A.team.setUserRole(st.users.find((u) => u.name === 'Luis').id, 'editor');
  B = as(ana);
  const s5 = await B.team.sync(ana.opts);
  assert.deepStrictEqual(s5.projects.map((p) => p.name), ['miapp', 'secreto']);

  // --- Un repo nuevo en la carpeta del proyecto se suma solo (requerido) ---
  A = as(admin);
  fakeRepo(path.join(miapp, 'worker'), 'git@github.com:toc/miapp.worker.git');
  const s6 = await A.team.sync(admin.opts);
  assert.deepStrictEqual(s6.addedRepos.map((r) => [r.path, r.slug]), [['worker', 'toc/miapp.worker']]);
  assert.ok((await A.team.events()).events.some((e) => e.summary === 'Nuevo repo en «miapp»: worker ← toc/miapp.worker (requerido)'));

  // --- Carpeta compartida: el administrador la sube, los demás la descargan ---
  const docs = path.join(miapp, 'docs');
  fs.mkdirSync(path.join(docs, 'img'), { recursive: true });
  fs.writeFileSync(path.join(docs, 'arquitectura.md'), '# Arquitectura v1');
  fs.writeFileSync(path.join(docs, 'img', 'diagrama.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]));
  const shared = await A.team.addSharedFolder(project.id, docs, admin.opts);
  assert.deepStrictEqual([shared.path, shared.uploaded], ['docs', 2]);
  assert.deepStrictEqual(A.team.folderCandidates('miapp', admin.opts), [docs], 'sugiere subcarpetas que no son repos');

  B = as(ana);
  const s7 = await B.team.sync(ana.opts);
  assert.deepStrictEqual(s7.newRequired.map((r) => r.path), ['worker'], 'se le avisa del repo requerido nuevo');
  assert.match(s7.newRequired[0].clone, /git clone https:\/\/github\.com\/toc\/miapp\.worker\.git/);
  assert.strictEqual(s7.folders.downloaded, 2);
  const anaDocs = path.join(ws, 'miapp', 'docs');
  assert.strictEqual(fs.readFileSync(path.join(anaDocs, 'arquitectura.md'), 'utf-8'), '# Arquitectura v1');
  assert.deepStrictEqual([...fs.readFileSync(path.join(anaDocs, 'img', 'diagrama.png'))], [0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]);
  const anaToken = B.team.readConfig().token;
  const forbidden = await fetch(`${hub.url}/api/folders/${shared.id}/files`, { method: 'POST', headers: { Authorization: `Bearer ${anaToken}`, 'Content-Type': 'application/json' }, body: '{"put":[]}' });
  assert.strictEqual(forbidden.status, 403, 'solo el administrador cambia las carpetas compartidas');

  // Cambios del administrador: uno editado y uno borrado.
  A = as(admin);
  fs.writeFileSync(path.join(docs, 'arquitectura.md'), '# Arquitectura v2');
  fs.rmSync(path.join(docs, 'img', 'diagrama.png'));
  assert.strictEqual((await A.team.sync(admin.opts)).folders.uploaded, 2);
  assert.strictEqual((await A.team.sync(admin.opts)).folders.uploaded, 0, 'sin cambios no sube nada');
  B = as(ana);
  const s8 = await B.team.sync(ana.opts);
  assert.deepStrictEqual([s8.folders.downloaded, s8.folders.removed], [1, 1]);
  assert.strictEqual(fs.readFileSync(path.join(anaDocs, 'arquitectura.md'), 'utf-8'), '# Arquitectura v2');
  assert.ok(!fs.existsSync(path.join(anaDocs, 'img', 'diagrama.png')));

  // Si Ana cambió un archivo en su PC, no se le pisa.
  fs.writeFileSync(path.join(anaDocs, 'arquitectura.md'), 'mis apuntes');
  A = as(admin);
  fs.writeFileSync(path.join(docs, 'arquitectura.md'), '# Arquitectura v3');
  await A.team.sync(admin.opts);
  B = as(ana);
  const s9 = await B.team.sync(ana.opts);
  assert.deepStrictEqual(s9.folders.skipped, ['miapp/docs/arquitectura.md']);
  assert.strictEqual(fs.readFileSync(path.join(anaDocs, 'arquitectura.md'), 'utf-8'), 'mis apuntes');

  // Repo marcado como opcional: así aparece en la invitación.
  A = as(admin);
  const full = (await A.team.adminState()).projects.find((p) => p.id === project.id);
  await A.team.saveProject({ ...full, repos: full.repos.map((r) => (r.path === 'worker' ? { ...r, required: false } : r)) });
  const inv2 = await A.team.createInvite({ role: 'viewer', projectIds: [project.id] });
  const page2 = await (await fetch(inv2.url)).text();
  assert.match(page2, /worker\/ {3}← toc\/miapp\.worker {2}\(opcional\)/);
  assert.match(page2, /docs\/ {3}← carpeta compartida/);
  assert.match(page2, /# opcional: git clone https:\/\/github\.com\/toc\/miapp\.worker\.git/);

  // --- Respaldo y recuperación del administrador ---
  A = as(admin);
  const bk = await A.team.backup();
  assert.ok(fs.existsSync(bk.file) && bk.notes === 2 && bk.items === 2);
  const fresh = person('admin-pc-nueva');
  const R = as(fresh);
  await assert.rejects(R.team.restore(hub.url, 'arh_rec_falso', fresh.opts), /recuperación no válido/);
  const rec = await R.team.restore(hub.url, hub.recovery, fresh.opts);
  assert.match(rec.recoveryCode, /^arh_rec_/, 'entrega un código nuevo');
  assert.ok(fs.existsSync(path.join(fresh.opts.teamDir, 'skills', 'commits', 'scripts', 'check.sh')), 'recupera la biblioteca con sus archivos');
  await assert.rejects(R.team.restore(hub.url, hub.recovery, fresh.opts), /Ya hay un equipo/);
  A = as(admin);
  await assert.rejects(A.team.sync(admin.opts), /revocado|no es válida/, 'la clave de la PC vieja deja de servir');

  // --- Salir: el lector deja de recibir y se limpia lo repartido ---
  C = as(luis);
  C.team.leave(luis.opts);
  assert.ok(!fs.existsSync(path.join(luis.home, '.claude', 'skills', 'commits')));
  assert.strictEqual(C.team.status().connected, false);

  // Copia diaria de la base en el servidor.
  assert.ok(fs.readdirSync(path.join(hub.dataDir, 'backups')).some((f) => /^hub-\d{4}-\d{2}-\d{2}\.db$/.test(f)));
});

test('normalizeHub y parseInvite', () => {
  const { team } = as(person('urls'));
  assert.strictEqual(team.normalizeHub('https://agents.toc.com.ec/'), 'https://agents.toc.com.ec');
  assert.throws(() => team.normalizeHub('http://agents.toc.com.ec'), /https/);
  assert.throws(() => team.normalizeHub('https://user:pass@agents.toc.com.ec'), /usuario/);
  assert.deepStrictEqual(team.parseInvite('https://agents.toc.com.ec/equipo/i/abcdefghijklmnopqrstuvwxyz012345'), { hub: 'https://agents.toc.com.ec/equipo', code: 'abcdefghijklmnopqrstuvwxyz012345' });
  assert.throws(() => team.parseInvite('https://agents.toc.com.ec/otra/cosa'), /no válido/);
});

test('equipos: General y específicos, audiencia de la biblioteca, sincronizar un proyecto, detalle', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());
  const admin = person('admin2');
  let A = as(admin);
  A.library.writeItem('agents', 'para-todos', '---\ndescription: Visible para todo el equipo\n---\nTodos.\n', admin.opts);
  A.library.writeItem('agents', 'solo-backend', '---\ndescription: Solo equipo Backend\n---\nBackend.\n', admin.opts);
  const p1 = path.join(admin.home, 'p', 'general');
  const p2 = path.join(admin.home, 'p', 'privado');
  fakeRepo(path.join(p1, 'api'), 'git@github.com:toc/general.api.git');
  fakeRepo(path.join(p2, 'api'), 'git@github.com:toc/privado.api.git');
  const adb = A.db.openDb();
  A.db.setTag(adb, { tag: 'general', roots: [p1] });
  A.db.setTag(adb, { tag: 'privado', roots: [p2] });
  A.db.addObservation(adb, { session_id: 's', project_path: path.join(p1, 'api'), kind: 'fact', summary: 'Hecho del proyecto general' });
  A.db.addObservation(adb, { session_id: 's', project_path: path.join(p2, 'api'), kind: 'fact', summary: 'Hecho del proyecto privado' });
  await A.team.connectAdmin(hub.url, hub.token, admin.opts);

  const backend = await A.team.saveGroup({ name: 'Backend', members: [] });
  await assert.rejects(A.team.saveGroup({ name: 'general' }), /General/);
  const general = await A.team.shareTag('general', { opts: admin.opts });
  const privado = await A.team.shareTag('privado', { opts: admin.opts });
  await A.team.saveProject({ ...(await A.team.adminState()).projects.find((p) => p.id === general.id), general: true });
  await A.team.saveProject({ ...(await A.team.adminState()).projects.find((p) => p.id === privado.id), groups: [backend.id] });
  await A.team.sync(admin.opts);
  await A.team.setItemAudience('agents', 'solo-backend', { groups: [backend.id] });
  await assert.rejects(A.team.setItemAudience('agents', 'solo-backend', {}), /al menos/);

  // Ana entra solo al equipo General; Beto, al equipo Backend.
  const invAna = await A.team.createInvite({ role: 'editor' });
  const invBeto = await A.team.createInvite({ role: 'viewer', groupIds: [backend.id] });
  const ana = person('ana2');
  let B = as(ana);
  const anaWs = path.join(ana.home, 'toc');
  const jAna = await B.team.join(invAna.url, 'Ana', { ...ana.opts, workspace: anaWs });
  assert.deepStrictEqual(jAna.projects.map((p) => p.name), ['general'], 'Ana ve el proyecto del equipo General, no el de Backend');
  assert.deepStrictEqual(B.library.listLibrary({ ...ana.opts, source: 'team' }).agents.map((a) => a.name), ['para-todos']);
  const beto = person('beto');
  let C = as(beto);
  const jBeto = await C.team.join(invBeto.url, 'Beto', { ...beto.opts, workspace: path.join(beto.home, 'toc') });
  assert.deepStrictEqual(jBeto.projects.map((p) => p.name).sort(), ['general', 'privado']);
  assert.deepStrictEqual(C.library.listLibrary({ ...beto.opts, source: 'team' }).agents.map((a) => a.name).sort(), ['para-todos', 'solo-backend']);

  // Audiencia por persona: el admin se lo da a Ana y luego se lo quita.
  A = as(admin);
  const st = await A.team.adminState();
  assert.deepStrictEqual(st.groups.map((g) => [g.name, g.members.length]), [['Backend', 1]]);
  const anaId = st.users.find((u) => u.name === 'Ana').id;
  await A.team.setItemAudience('agents', 'solo-backend', { groups: [backend.id], users: [anaId] });
  B = as(ana);
  await B.team.sync(ana.opts);
  assert.ok(fs.existsSync(path.join(ana.home, '.claude', 'agents', 'solo-backend.md')));
  A = as(admin);
  await A.team.setItemAudience('agents', 'solo-backend', { groups: [backend.id] });
  B = as(ana);
  await B.team.sync(ana.opts);
  assert.ok(!fs.existsSync(path.join(ana.home, '.claude', 'agents', 'solo-backend.md')), 'al quitarle el acceso, desaparece de sus clientes');

  // Sincronizar un solo proyecto: sube y baja solo lo de ese proyecto.
  A = as(admin);
  A.db.addObservation(A.db.openDb(), { session_id: 's2', project_path: path.join(p1, 'api'), kind: 'note', summary: 'Nota nueva en general' });
  A.db.addObservation(A.db.openDb(), { session_id: 's2', project_path: path.join(p2, 'api'), kind: 'note', summary: 'Nota nueva en privado' });
  const onlyPriv = await A.team.syncProject(privado.id, admin.opts);
  assert.deepStrictEqual([onlyPriv.scope, onlyPriv.pushed.notes, onlyPriv.pushed.items], [privado.id, 1, 0]);
  const d1 = await A.team.projectDetails(general.id);
  assert.ok(!d1.notes.some((n) => n.text === 'Nota nueva en general'), 'la nota de general todavía no subió');
  const all = await A.team.sync(admin.opts);
  assert.strictEqual(all.pushed.notes, 1);

  // Detalle del proyecto: qué se comparte y quién lo ve.
  const d2 = await A.team.projectDetails(general.id);
  assert.strictEqual(d2.project.general, true);
  assert.deepStrictEqual(d2.project.repos.map((r) => r.slug), ['toc/general.api']);
  assert.deepStrictEqual(d2.notes.map((n) => n.text).sort(), ['Hecho del proyecto general', 'Nota nueva en general']);
  assert.deepStrictEqual(d2.byAuthor, [{ author: 'Administrador', n: 2 }]);
  B = as(ana);
  const dAna = await B.team.projectDetails(general.id);
  assert.strictEqual(dAna.project.access, undefined, 'un miembro no ve la lista de acceso');
  await assert.rejects(B.team.projectDetails(privado.id), /No existe/);

  // Sin el repo clonado, las notas esperan; al clonarlo se guardan, sin duplicarse.
  const teamNotes = () => B.db.openDb().prepare("SELECT COUNT(*) AS n FROM observations WHERE source LIKE 'team:%'").get().n;
  assert.strictEqual(teamNotes(), 0);
  assert.strictEqual((await B.team.sync(ana.opts)).unplaced, 2);
  fakeRepo(path.join(anaWs, 'general', 'api'), 'https://github.com/toc/general.api.git');
  const placed = await B.team.syncProject(general.id, ana.opts);
  assert.deepStrictEqual([placed.pulled.notes, placed.unplaced], [2, 0]);
  await B.team.sync(ana.opts);
  await B.team.syncProject(general.id, ana.opts);
  assert.strictEqual(teamNotes(), 2, 'sin duplicados');
});

test('estado de un proyecto: qué se comparte y qué no, miembros y por qué, quitar repos sin que vuelvan', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());
  const admin = person('admin3');
  let A = as(admin);
  const root = path.join(admin.home, 'p', 'auditoria');
  fakeRepo(path.join(root, 'backend'), 'git@github.com:toc/auditoria.api.git');
  fakeRepo(path.join(root, 'frontend'), 'git@github.com:toc/auditoria.app.git');
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'a.md'), 'doc');
  const db = A.db.openDb();
  A.db.setTag(db, { tag: 'auditoria', roots: [root] });
  A.db.addObservation(db, { session_id: 's', project_path: path.join(root, 'backend'), kind: 'fact', summary: 'uno' });
  await A.team.connectAdmin(hub.url, hub.token, admin.opts);

  assert.deepStrictEqual(await A.team.projectStatus('auditoria', admin.opts).then((x) => x.shared), false);
  const p = await A.team.shareTag('auditoria', { opts: admin.opts });
  let st = await A.team.projectStatus('auditoria', admin.opts);
  assert.deepStrictEqual(st.repos.map((r) => [r.path, r.shared]), [['backend', true], ['frontend', true]]);
  assert.deepStrictEqual(st.candidates.map((c) => c.name), ['docs'], 'docs se ve como «no compartida»');
  assert.deepStrictEqual([st.notes.facts.mine, st.notes.facts.uploaded, st.notes.facts.pending], [1, 1, 0], 'compartir ya sube sus hechos');
  assert.ok(st.repos.every((r) => r.localRoot), 'los repos de la carpeta local se reconocen aunque no tengan memoria');
  A.db.addObservation(db, { session_id: 's', project_path: path.join(root, 'backend'), kind: 'note', summary: 'dos' });
  st = await A.team.projectStatus('auditoria', admin.opts);
  assert.deepStrictEqual([st.notes.notes.uploaded, st.notes.notes.pending], [0, 1]);

  await A.team.addSharedFolder(p.id, path.join(root, 'docs'), admin.opts);
  await A.team.syncProject(p.id, admin.opts);
  st = await A.team.projectStatus('auditoria', admin.opts);
  assert.deepStrictEqual([st.folders.length, st.candidates.length], [1, 0]);
  assert.deepStrictEqual([st.notes.facts.uploaded, st.notes.notes.uploaded, st.notes.notes.pending], [1, 1, 0]);

  // Quitar un repo: no vuelve solo en la siguiente sincronización.
  await A.team.removeProjectRepo(p.id, 'toc/auditoria.app');
  await A.team.sync(admin.opts);
  st = await A.team.projectStatus('auditoria', admin.opts);
  assert.deepStrictEqual(st.repos.map((r) => [r.path, r.shared]), [['backend', true], ['frontend', false]]);
  await A.team.addProjectRepo(p.id, { host: 'github.com', slug: 'toc/auditoria.app', path: 'frontend' });
  st = await A.team.projectStatus('auditoria', admin.opts);
  assert.ok(st.repos.every((r) => r.shared));

  // Miembros y por qué lo ven.
  const g = await A.team.saveGroup({ name: 'QA', members: [] });
  const inv1 = await A.team.createInvite({ role: 'editor', groupIds: [g.id] });
  const inv2 = await A.team.createInvite({ role: 'viewer' });
  const ana = person('ana3');
  await as(ana).team.join(inv1.url, 'Ana', { ...ana.opts, workspace: path.join(ana.home, 'toc') });
  const luis = person('luis3');
  await as(luis).team.join(inv2.url, 'Luis', { ...luis.opts, workspace: path.join(luis.home, 'toc') });
  A = as(admin);
  st = await A.team.projectStatus('auditoria', admin.opts);
  assert.deepStrictEqual(st.members.map((m) => [m.name, m.sees]), [['Ana', false], ['Luis', false]]);
  const full = (await A.team.adminState()).projects.find((x) => x.id === p.id);
  await A.team.saveProject({ ...full, groups: [g.id] });
  const luisId = st.members.find((m) => m.name === 'Luis').id;
  await A.team.setProjectMember(p.id, luisId, true);
  st = await A.team.projectStatus('auditoria', admin.opts);
  assert.deepStrictEqual(st.members.map((m) => [m.name, m.via]), [['Ana', ['equipo QA']], ['Luis', ['directo']]]);
  await A.team.setProjectMember(p.id, luisId, false);
  st = await A.team.projectStatus('auditoria', admin.opts);
  assert.deepStrictEqual(st.members.find((m) => m.name === 'Luis').sees, false);
});

test('qué comparte cada proyecto: hechos, notas, recuerdos y archivos por casilla', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());
  const admin = person('admin5');
  let A = as(admin);
  const root = path.join(admin.home, 'p', 'svc');
  fakeRepo(path.join(root, 'api'), 'git@github.com:toc/svc.api.git');
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'x.md'), 'x');
  let db = A.db.openDb();
  A.db.setTag(db, { tag: 'svc', roots: [root] });
  const add = (kind, summary) => A.db.addObservation(A.db.openDb(), { session_id: 's', project_path: path.join(root, 'api'), kind, summary });
  add('fact', 'hecho 1');
  add('note', 'nota 1');
  add('user_prompt', 'User asked: cómo despliego el api');
  add('session_summary', 'Respuesta de Claude: con docker stack deploy');
  add('tool_use', 'Bash: cat .env');
  await A.team.connectAdmin(hub.url, hub.token, admin.opts);
  const p = await A.team.shareTag('svc', { opts: admin.opts });
  await A.team.addSharedFolder(p.id, path.join(root, 'docs'), admin.opts);
  let d = await A.team.projectDetails(p.id);
  assert.deepStrictEqual(d.project.share, { facts: true, notes: true, memories: false, files: true, docs: true, reports: 'daily' });
  assert.deepStrictEqual(d.notes.map((n) => n.kind).sort(), ['fact', 'note'], 'por defecto, prompts y respuestas no salen del PC');

  const inv = await A.team.createInvite({ role: 'editor', projectIds: [p.id] });
  const ana = person('ana5');
  let B = as(ana);
  const ws = path.join(ana.home, 'toc');
  fakeRepo(path.join(ws, 'svc', 'api'), 'https://github.com/toc/svc.api.git');
  await B.team.join(inv.url, 'Ana', { ...ana.opts, workspace: ws });
  const kinds = () => B.db.openDb().prepare("SELECT kind FROM observations WHERE source LIKE 'team:%' ORDER BY kind").all().map((r) => r.kind);
  assert.deepStrictEqual(kinds(), ['fact', 'note']);
  assert.ok(fs.existsSync(path.join(ws, 'svc', 'docs', 'x.md')));

  // Recuerdos activados: sube lo anterior (prompts y respuestas), nunca comandos.
  A = as(admin);
  await A.team.setProjectShare(p.id, { memories: true });
  await A.team.syncProject(p.id, admin.opts);
  d = await A.team.projectDetails(p.id);
  assert.deepStrictEqual(d.notes.map((n) => n.kind).sort(), ['answer', 'fact', 'note', 'prompt']);
  B = as(ana);
  await B.team.sync(ana.opts);
  assert.deepStrictEqual(kinds(), ['fact', 'note', 'session_summary', 'user_prompt'], 'le llegan como recuerdos con autor');

  // Hechos desactivados: ni se suben ni llegan; los ya recibidos se quedan.
  A = as(admin);
  await A.team.setProjectShare(p.id, { facts: false, files: false });
  add('fact', 'hecho 2 (no debe salir)');
  await A.team.syncProject(p.id, admin.opts);
  d = await A.team.projectDetails(p.id);
  assert.ok(!d.notes.some((n) => n.kind === 'fact'));
  const st = await A.team.projectStatus('svc', admin.opts);
  assert.deepStrictEqual([st.notes.facts.enabled, st.notes.facts.pending, st.notes.memories.uploaded], [false, 0, 2]);

  // Archivos desactivados: el miembro ya no puede descargar la carpeta.
  B = as(ana);
  const tok = B.team.readConfig().token;
  const res = await fetch(`${hub.url}/api/folders/${d.project.folders[0].id}/manifest`, { headers: { Authorization: `Bearer ${tok}` } });
  assert.strictEqual(res.status, 403);
  await B.team.sync(ana.opts);

  // Volver a activar hechos: llega lo que se había guardado mientras estuvo apagado.
  A = as(admin);
  await A.team.setProjectShare(p.id, { facts: true });
  await A.team.syncProject(p.id, admin.opts);
  B = as(ana);
  await B.team.sync(ana.opts);
  const facts = B.db.openDb().prepare("SELECT summary FROM observations WHERE kind = 'fact' AND source LIKE 'team:%'").all().map((r) => r.summary);
  assert.deepStrictEqual(facts.sort(), ['(de Administrador) hecho 1', '(de Administrador) hecho 2 (no debe salir)']);
  assert.ok(!B.db.openDb().prepare("SELECT 1 FROM observations WHERE source LIKE 'team:%' AND summary LIKE '%cat .env%'").get(), 'los comandos nunca se comparten');
});
