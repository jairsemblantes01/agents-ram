// Presencia (quién tiene una sesión de agente abierta) y cambio de rol de un miembro.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

process.env.AGENTS_RAM_REPORT_SUMMARY = '0'; // sin modelo local en los tests
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `agents-ram-pres-${p}-`));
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


test('presencia: el administrador ve quién tiene una sesión abierta y en qué proyecto; rol editable', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());

  const admin = person('admin');
  let A = as(admin);
  const root = path.join(admin.home, 'p', 'miapp');
  realRepo(path.join(root, 'backend'), 'git@github.com:toc/miapp.api.git', 'admin@toc.test');
  A.db.setTag(A.db.openDb(), { tag: 'miapp', roots: [root] });
  await A.team.connectAdmin(hub.url, hub.token, admin.opts);
  const p = await A.team.shareTag('miapp', { opts: admin.opts });
  const inv = await A.team.createInvite({ role: 'viewer', projectIds: [p.id] });

  const ana = person('ana');
  let B = as(ana);
  const ws = path.join(ana.home, 'toc');
  const repo = path.join(ws, 'miapp', 'backend');
  realRepo(repo, 'https://github.com/toc/miapp.api.git', 'ana@toc.test');
  const j = await B.team.join(inv.url, 'Ana', { ...ana.opts, workspace: ws });
  assert.strictEqual(j.role, 'viewer');

  // Sin sesiones todavía.
  A = as(admin);
  let pres = await A.team.presenceList();
  const anaId = (await A.team.adminState()).users.find((u) => u.name === 'Ana').id;
  assert.deepStrictEqual(pres.users[anaId], []);

  // Ana abre Claude Code en su repo y Codex fuera de los proyectos del equipo.
  B = as(ana);
  await B.team.presence({ client: 'claude', cwd: path.join(repo, 'src') });
  await B.team.presence({ client: 'codex', cwd: path.join(ana.home, 'otra-cosa') });
  await assert.rejects(B.team.presence({ client: 'navegador', cwd: repo }), /Agente no válido/);
  A = as(admin);
  pres = await A.team.presenceList();
  const byClient = Object.fromEntries(pres.users[anaId].map((x) => [x.client, x.projects.map((q) => q.name)]));
  assert.deepStrictEqual(byClient, { claude: ['miapp'], codex: [] }, 'solo nombra proyectos del equipo');
  const st = await A.team.projectStatus('miapp');
  const m = st.members.find((x) => x.name === 'Ana');
  assert.strictEqual(m.presence.length, 2);
  assert.ok(st.now, 'la hora del hub viaja para calcular «hace X min»');

  // Cierra Claude Code: desaparece esa fila.
  B = as(ana);
  await B.team.presence({ client: 'claude', ended: true });
  A = as(admin);
  assert.deepStrictEqual((await A.team.presenceList()).users[anaId].map((x) => x.client), ['codex']);

  // Un invitado no puede consultar la presencia de los demás.
  B = as(ana);
  await assert.rejects(async () => B.team.presenceList(), /administrador/);

  // El administrador la pasa a editora; Ana lo recibe al sincronizar.
  A = as(admin);
  await A.team.setUserRole(anaId, 'editor');
  B = as(ana);
  await B.team.sync(ana.opts);
  assert.strictEqual(B.team.readConfig().role, 'editor');
});

test('presencia desde los hooks: como mucho un aviso por minuto y solo con equipo', () => {
  const ana = person('solo');
  as(ana);
  delete require.cache[require.resolve('../lib/presence')];
  const { beat } = require('../lib/presence');
  assert.strictEqual(beat({ client: 'claude', cwd: '/x' }), false, 'sin team.json no avisa');
  fs.writeFileSync(path.join(ana.data, 'team.json'), JSON.stringify({ hub: 'http://127.0.0.1:9', token: 'x', role: 'viewer' }));
  assert.strictEqual(beat({ client: 'claude', cwd: '/x' }), true);
  assert.strictEqual(beat({ client: 'claude', cwd: '/x' }), false, 'el segundo aviso del mismo minuto se omite');
  assert.strictEqual(beat({ client: 'claude', cwd: '/y' }), true, 'cambiar de carpeta sí avisa');
  assert.strictEqual(beat({ client: 'codex', cwd: '/y' }), true, 'cada agente por separado');
});
