// Tiempo real: el hub empuja novedades y presencia por Server-Sent Events y la vista las reparte.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

process.env.AGENTS_RAM_REPORT_SUMMARY = '0'; // sin modelo local en los tests
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `agents-ram-sse-${p}-`));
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
  return { team: require('../lib/team'), db: require('../lib/db'), docs: require('../lib/docs'), reports: require('../lib/reports') };
}



function nextMsg(relay, type, ms = 5000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { relay.off('msg', on); reject(new Error(`no llegó «${type}» en ${ms} ms`)); }, ms);
    function on(m) { if (m.type === type) { clearTimeout(t); relay.off('msg', on); resolve(m.data); } }
    relay.on('msg', on);
  });
}

test('tiempo real: al administrador le llegan al instante la unión, los documentos y la presencia', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());
  const admin = person('admin');
  let A = as(admin);
  const root = path.join(admin.home, 'p', 'miapp');
  realRepo(path.join(root, 'backend'), 'git@github.com:toc/miapp.api.git', 'admin@toc.test');
  A.db.setTag(A.db.openDb(), { tag: 'miapp', roots: [root] });
  await A.team.connectAdmin(hub.url, hub.token, admin.opts);
  const p = await A.team.shareTag('miapp', { opts: admin.opts });
  const inv = await A.team.createInvite({ role: 'editor', projectIds: [p.id] });
  const adminCfg = A.team.readConfig();

  const { Relay } = require('../lib/team-stream');
  const relay = new Relay(() => adminCfg);
  t.after(() => relay.stop());
  const live = nextMsg(relay, 'status');
  relay.add();
  assert.strictEqual((await live).status, 'live');

  // Ana se une: la novedad llega sin consultar.
  const ana = person('ana');
  let B = as(ana);
  const ws = path.join(ana.home, 'toc');
  const repo = path.join(ws, 'miapp', 'backend');
  realRepo(repo, 'https://github.com/toc/miapp.api.git', 'ana@toc.test');
  const joined = nextMsg(relay, 'team-event');
  await B.team.join(inv.url, 'Ana', { ...ana.opts, workspace: ws });
  assert.match((await joined).summary, /Ana se unió/);

  // Abre su agente: llega su presencia, con el proyecto.
  const pres = nextMsg(relay, 'presence');
  await B.team.presence({ client: 'claude', cwd: repo });
  const pr = await pres;
  assert.deepStrictEqual(pr.presence.map((x) => [x.client, x.projects.map((q) => q.name)]), [['claude', ['miapp']]]);
  assert.ok(pr.now);

  // Sube un documento de los agentes: llega la novedad.
  fs.mkdirSync(path.join(repo, '.ai', 'notes'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.ai', 'notes', 'avance.md'), '# Avance\n');
  const doc = nextMsg(relay, 'team-event');
  const r = await B.docs.sync('miapp', ana.opts);
  assert.strictEqual(r.pushed, 1);
  assert.match((await doc).summary, /Ana .*documento/);

  // Sin oyentes, la conexión con el hub se cierra.
  relay.remove();
  assert.strictEqual(relay.status, 'off');
});

test('tiempo real: un invitado no puede abrir el flujo del administrador', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());
  const res = await fetch(`${hub.url}/api/stream`, { headers: { Authorization: 'Bearer arh_falsa' } });
  assert.strictEqual(res.status, 401);
});
