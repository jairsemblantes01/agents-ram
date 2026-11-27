// Invitados que ya tienen los repos clonados: no se vuelven a clonar.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

process.env.AGENTS_RAM_REPORT_SUMMARY = '0'; // sin modelo local en los tests
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `agents-ram-disc-${p}-`));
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



test('al unirse, encuentra los repos que el invitado ya tenía y solo pide clonar lo que falta', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());

  // El administrador: «TOC Biometric» con app, api y documentation (requerido).
  const admin = person('admin');
  let A = as(admin);
  const root = path.join(admin.home, 'Documentos', 'toc', 'biometric');
  realRepo(path.join(root, 'app'), 'https://github.com/tocsystems/biometric.app.git', 'admin@toc.test');
  realRepo(path.join(root, 'api'), 'https://github.com/tocsystems/biometric.api.git', 'admin@toc.test');
  realRepo(path.join(root, 'documentation'), 'https://github.com/tocsystems/biometric.documentation.full.git', 'admin@toc.test');
  A.db.setTag(A.db.openDb(), { tag: 'TOC Biometric', roots: [root] });
  await A.team.connectAdmin(hub.url, hub.token, admin.opts);
  const p = await A.team.shareTag('TOC Biometric', { opts: admin.opts });
  // La carpeta del administrador es la de su proyecto local, no ~/toc/...
  const ag = A.team.guide(admin.opts).find((x) => x.id === p.id);
  assert.deepStrictEqual([ag.folder, ag.folderSource, ag.roots.length], [root, 'local', 3]);
  const inv = await A.team.createInvite({ role: 'editor', projectIds: [p.id] });

  // La página de invitación pregunta antes de clonar.
  const page = await (await fetch(inv.url)).text();
  assert.match(page, /¿Ya tienes estos proyectos en tu PC\? No los vuelvas a clonar/);
  assert.match(page, /Si eres un agente de IA/);
  assert.match(page, /node bin\/team.js locate &quot;TOC Biometric&quot;/);

  // Ana ya tenía app y api, con otros nombres de carpeta y en otro lugar.
  const ana = person('ana');
  let B = as(ana);
  const hers = path.join(ana.home, 'Documentos', 'toc', 'biometric');
  realRepo(path.join(hers, 'frontend'), 'git@github.com:tocsystems/biometric.app.git', 'ana@toc.test');
  realRepo(path.join(hers, 'backend'), 'https://github.com/tocsystems/biometric.api', 'ana@toc.test');
  const j = await B.team.join(inv.url, 'Ana', { ...ana.opts, workspace: path.join(ana.home, 'toc') });
  const f = j.found.find((x) => x.id === p.id);
  assert.strictEqual(f.foundNow, true, 'encontró el proyecto en su PC');
  assert.strictEqual(f.folder, hers);
  assert.deepStrictEqual(f.found.map((x) => [x.path, x.root]).sort(), [['api', path.join(hers, 'backend')], ['app', path.join(hers, 'frontend')]]);
  assert.deepStrictEqual(f.missing.map((x) => x.path), ['documentation']);
  assert.ok(f.missing[0].clone.includes(path.join(hers, 'documentation')), 'lo que falta se clona dentro de su carpeta');
  assert.ok(!fs.existsSync(path.join(ana.home, 'toc', 'toc-biometric')), 'no se creó otra copia en ~/toc');
  // Su proyecto local agrupa los repos que ya tenía.
  const tag = B.db.listTags(B.db.openDb()).find((x) => x.tag === 'TOC Biometric');
  assert.deepStrictEqual(tag.roots.sort(), [path.join(hers, 'backend'), path.join(hers, 'frontend')]);

  // Si lo mueve o lo tiene en otra parte, lo indica con locate.
  const other = path.join(ana.home, 'trabajo', 'bio');
  fs.mkdirSync(other, { recursive: true });
  fs.renameSync(path.join(hers, 'frontend'), path.join(other, 'cliente'));
  const loc = B.team.locate('toc biometric', other, ana.opts);
  assert.strictEqual(loc.folder, other);
  // app está ahora en la carpeta nueva (con otro nombre); api sigue donde estaba y se recuerda: nada que clonar.
  assert.deepStrictEqual(loc.found.map((x) => [x.path, x.root]).sort(), [['api', path.join(hers, 'backend')], ['app', path.join(other, 'cliente')]]);
  assert.throws(() => B.team.locate('TOC Biometric', path.join(ana.home, 'no-existe')), /No existe la carpeta/);
  assert.throws(() => B.team.locate('Otro', other), /No tienes el proyecto/);
  // Volver a la sugerida.
  const back = B.team.locate('TOC Biometric', null, ana.opts);
  assert.strictEqual(back.folderSource, 'team');
});

test('al sincronizar, un proyecto del equipo que no está en este PC se busca solo (una vez al día)', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());
  const admin = person('admin');
  let A = as(admin);
  const root = path.join(admin.home, 'bio');
  realRepo(path.join(root, 'app'), 'https://github.com/tocsystems/biometric.app.git', 'admin@toc.test');
  A.db.setTag(A.db.openDb(), { tag: 'TOC Biometric', roots: [root] });
  await A.team.connectAdmin(hub.url, hub.token, admin.opts);
  const p = await A.team.shareTag('TOC Biometric', { opts: admin.opts });
  const inv = await A.team.createInvite({ role: 'editor', projectIds: [p.id] });

  // Magdiel se une sin tener nada clonado: el proyecto aparece en su estado, sin carpeta.
  const mag = person('magdiel');
  let M = as(mag);
  const j = await M.team.join(inv.url, 'Magdiel', { ...mag.opts, workspace: path.join(mag.home, 'toc') });
  assert.deepStrictEqual(j.found[0].found, []);
  const st = M.team.status();
  assert.deepStrictEqual(st.projects[0].slugs, ['github.com/tocsystems/biometric.app'], 'la vista puede reconocer sus repos');
  assert.ok(!M.db.listTags(M.db.openDb()).some((x) => x.tag === 'TOC Biometric'));

  // Lo clona después, en su propia carpeta: hoy ya se buscó, así que no se vuelve a buscar…
  const his = path.join(mag.home, 'Documentos', 'biometric');
  realRepo(path.join(his, 'cliente'), 'git@github.com:tocsystems/biometric.app.git', 'mag@toc.test');
  let s = await M.team.sync(mag.opts);
  assert.strictEqual(s.discovered, undefined, 'una búsqueda al día por proyecto');
  // …pero al día siguiente sí, y queda como su proyecto local.
  const state = M.team.readState();
  state.discoverTried = { [p.id]: new Date(Date.now() - 2 * 86400000).toISOString() };
  M.team.writeState(state);
  s = await M.team.sync(mag.opts);
  assert.deepStrictEqual(s.discovered, [{ project: 'TOC Biometric', folder: his, found: 1, missing: [] }]);
  const tag = M.db.listTags(M.db.openDb()).find((x) => x.tag === 'TOC Biometric');
  assert.deepStrictEqual(tag.roots, [path.join(his, 'cliente')]);
  const all = require('../lib/sync-all').summarize({ team: s, docs: [], library: null, errors: [] });
  assert.ok(all.some((l) => /«TOC Biometric» ya estaba en este PC/.test(l)), all.join(' | '));
});

