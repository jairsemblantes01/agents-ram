// Resumen (historial) de un proyecto: el administrador ve todo; los integrantes, todo menos lo del administrador.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

process.env.AGENTS_RAM_REPORT_SUMMARY = '0'; // sin modelo local en los tests
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `agents-ram-hist-${p}-`));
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



test('resumen del proyecto: el administrador ve lo de todos; los integrantes, lo de todos menos lo del administrador', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());
  const admin = person('admin');
  let A = as(admin);
  const root = path.join(admin.home, 'p', 'bio');
  realRepo(path.join(root, 'api'), 'https://github.com/toc/bio.api.git', 'admin@toc.test');
  A.db.setTag(A.db.openDb(), { tag: 'bio', roots: [root] });
  await A.team.connectAdmin(hub.url, hub.token, admin.opts);
  const p = await A.team.shareTag('bio', { opts: admin.opts });
  const inv1 = await A.team.createInvite({ role: 'editor', projectIds: [p.id] });
  const inv2 = await A.team.createInvite({ role: 'editor', projectIds: [p.id] });
  const inv3 = await A.team.createInvite({ role: 'editor' });

  // Ana trabaja: una nota y actividad con agentes en su repo.
  const ana = person('ana');
  let B = as(ana);
  const repo = path.join(ana.home, 'toc', 'bio', 'api');
  realRepo(repo, 'https://github.com/toc/bio.api.git', 'ana@toc.test');
  await B.team.join(inv1.url, 'Ana', { ...ana.opts, workspace: path.join(ana.home, 'toc') });
  await new Promise((r) => setTimeout(r, 1100));
  const o = (kind, summary, extra = {}) => B.db.addObservation(B.db.openDb(), { session_id: 's1', project_path: repo, kind, summary, ...extra });
  o('note', 'El login usa JWT');
  o('user_prompt', 'User asked: agrega el login');
  o('tool_use', `Edited ${path.join(repo, 'src', 'login.js')}`, { tool_name: 'Edit' });
  o('session_summary', 'Respuesta de Claude: listo el login');
  await B.team.sync(ana.opts);

  // El administrador: ve su propio evento (crear el proyecto), la nota y la actividad de Ana con archivos.
  A = as(admin);
  const ha = await A.team.projectHistory(p.id);
  assert.strictEqual(ha.project, 'bio');
  assert.ok(ha.items.some((x) => x.kind === 'event' && /Proyecto «bio» creado/.test(x.text)), 'el admin ve lo suyo');
  assert.ok(ha.items.some((x) => x.kind === 'event' && /Ana subió 1 recuerdo/.test(x.text)));
  const act = ha.items.find((x) => x.kind === 'activity' && x.user === 'Ana');
  assert.ok(act && act.prompts === 1 && act.filesTotal === 1 && act.files.length === 1, 'actividad de Ana con archivos');

  // Beto, otro integrante: ve lo de Ana, no lo del administrador ni la lista de archivos.
  const beto = person('beto');
  let C = as(beto);
  await C.team.join(inv2.url, 'Beto', { ...beto.opts, workspace: path.join(beto.home, 'toc') });
  const hb = await C.team.projectHistory(p.id);
  assert.ok(!hb.items.some((x) => /creado|comparte/.test(x.text || '')), 'nada del administrador');
  assert.ok(hb.items.some((x) => x.kind === 'event' && /Ana subió 1 recuerdo/.test(x.text)));
  const actB = hb.items.find((x) => x.kind === 'activity' && x.user === 'Ana');
  assert.ok(actB && actB.filesTotal === 1 && actB.files === undefined, 've el resumen y la cuenta, no los archivos');
  assert.ok(!JSON.stringify(hb).includes('agrega el login'), 'nunca el texto de las conversaciones');

  // Alguien sin acceso al proyecto: nada.
  const otro = person('otro');
  const D = as(otro);
  await D.team.join(inv3.url, 'Otro', { ...otro.opts, workspace: path.join(otro.home, 'toc') });
  await assert.rejects(D.team.projectHistory(p.id), /No existe ese proyecto/);
});
