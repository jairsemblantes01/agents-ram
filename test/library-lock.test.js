// Biblioteca del equipo: lo que publica el administrador solo lo cambia el administrador.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

process.env.AGENTS_RAM_REPORT_SUMMARY = '0'; // sin modelo local en los tests
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `agents-ram-lock-${p}-`));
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
  return { team: require('../lib/team'), db: require('../lib/db'), library: require('../lib/library') };
}



const SKILL = (d) => `---\nname: herramientas\ndescription: ${d}\n---\nUsa graphify.\n`;
const readTeam = (p, kind, name) => fs.readFileSync(path.join(p.opts.teamDir, kind, name, 'SKILL.md'), 'utf-8');

test('lo que publica el administrador es de solo lectura para los invitados; lo suyo lo editan', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());

  const admin = person('admin');
  let A = as(admin);
  await A.team.connectAdmin(hub.url, hub.token, admin.opts);
  A.library.writeItem('skills', 'herramientas', SKILL('Estándar del equipo'), { libDir: admin.opts.teamDir });
  let s = await A.team.sync(admin.opts);
  assert.strictEqual(s.pushed.items, 1);
  const inv = await A.team.createInvite({ role: 'editor' });

  const ana = person('ana');
  let B = as(ana);
  await B.team.join(inv.url, 'Ana', { ...ana.opts, workspace: path.join(ana.home, 'toc') });
  assert.match(readTeam(ana, 'skills', 'herramientas'), /Estándar del equipo/);
  assert.deepStrictEqual(B.team.readState().itemMeta['skills/herramientas'], { owner: 'Administrador', locked: true });

  // Ana la edita a mano en su PC: al sincronizar el hub la rechaza y su copia vuelve a la del equipo.
  B.library.writeItem('skills', 'herramientas', SKILL('Versión de Ana'), { libDir: ana.opts.teamDir });
  s = await B.team.sync(ana.opts);
  assert.deepStrictEqual(s.restored, ['skills/herramientas']);
  assert.strictEqual(s.pushed.items, 0);
  assert.deepStrictEqual(s.conflicts, []);
  assert.match(readTeam(ana, 'skills', 'herramientas'), /Estándar del equipo/);

  // Tampoco puede borrarla.
  fs.rmSync(path.join(ana.opts.teamDir, 'skills', 'herramientas'), { recursive: true });
  s = await B.team.sync(ana.opts);
  assert.deepStrictEqual(s.restored, ['skills/herramientas']);
  assert.ok(fs.existsSync(path.join(ana.opts.teamDir, 'skills', 'herramientas', 'SKILL.md')));

  // Qué comparte cada proyecto lo decide solo el administrador: ni la vista ni la API se lo permiten a Ana.
  await assert.rejects(async () => B.team.setProjectShare(1, { memories: true }), /administrador/);
  const res = await fetch(`${hub.url}/api/projects/1`, { method: 'PUT', headers: { Authorization: `Bearer ${B.team.readConfig().token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'x', share: { memories: true } }) });
  assert.strictEqual(res.status, 403);

  // Lo que publica Ana sí lo puede editar ella (y no queda bloqueado para nadie).
  B.library.writeItem('skills', 'notas-ana', SKILL('De Ana v1').replace('herramientas', 'notas-ana'), { libDir: ana.opts.teamDir });
  s = await B.team.sync(ana.opts);
  assert.strictEqual(s.pushed.items, 1);
  B.library.writeItem('skills', 'notas-ana', SKILL('De Ana v2').replace('herramientas', 'notas-ana'), { libDir: ana.opts.teamDir });
  s = await B.team.sync(ana.opts);
  assert.deepStrictEqual([s.pushed.items, s.restored], [1, []]);
  assert.deepStrictEqual(B.team.readState().itemMeta['skills/notas-ana'], { owner: 'Ana', locked: false });

  // El administrador sigue cambiando lo suyo, y a Ana le llega.
  A = as(admin);
  await A.team.sync(admin.opts);
  A.library.writeItem('skills', 'herramientas', SKILL('Estándar v2'), { libDir: admin.opts.teamDir });
  s = await A.team.sync(admin.opts);
  assert.strictEqual(s.pushed.items, 1);
  B = as(ana);
  await B.team.sync(ana.opts);
  assert.match(readTeam(ana, 'skills', 'herramientas'), /Estándar v2/);

  // «Sincronizar todo» (botón de la cabecera): equipo + documentos + biblioteca, con un resumen.
  A = as(admin);
  A.library.writeItem('skills', 'herramientas', SKILL('Estándar v3'), { libDir: admin.opts.teamDir });
  const all = await require('../lib/sync-all').syncAll(admin.opts);
  assert.deepStrictEqual(all.errors, []);
  assert.strictEqual(all.team.pushed.items, 1);
  assert.ok(all.summary.some((l) => /Subido al equipo: 1 de biblioteca/.test(l)), all.summary.join(' | '));
  B = as(ana);
  const allB = await require('../lib/sync-all').syncAll(ana.opts);
  assert.deepStrictEqual(allB.errors, []);
  assert.ok(allB.summary.some((l) => /Recibido del equipo: 1 de biblioteca/.test(l)), allB.summary.join(' | '));
  assert.match(readTeam(ana, 'skills', 'herramientas'), /Estándar v3/);
  const again = await require('../lib/sync-all').syncAll(ana.opts);
  assert.deepStrictEqual(again.summary, ['Todo estaba al día.']);
});
