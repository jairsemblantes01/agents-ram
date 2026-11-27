// Información relevante del administrador: cifrada en el PC, respaldada en el
// hub sin que el hub pueda leerla, y fuera del alcance de editores y lectores.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

process.env.AGENTS_RAM_REPORT_SUMMARY = '0'; // sin modelo local en los tests

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `agents-ram-vault-${p}-`));

function startHub() {
  const dataDir = tmp('hub');
  const port = 19700 + Math.floor(Math.random() * 1000);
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
    setTimeout(() => reject(new Error('el hub no arrancó')), 8000);
  });
}

function person(name) {
  const data = tmp(name);
  const home = tmp(`${name}-home`);
  return { data, opts: { home, libDir: path.join(data, 'library'), teamDir: path.join(data, 'team-library') } };
}

function as(p) {
  process.env.AGENTS_RAM_DB_DIR = p.data;
  process.env.HOME = p.opts.home; // nunca el home real
  for (const k of Object.keys(require.cache)) if (k.includes(`${path.sep}lib${path.sep}`)) delete require.cache[k];
  return { team: require('../lib/team'), vault: require('../lib/vault') };
}

test('información relevante: cifrada, solo administrador, recuperable en otro PC', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());

  const admin = person('admin');
  let A = as(admin);
  await A.team.connectAdmin(hub.url, hub.token, admin.opts);
  assert.deepStrictEqual(await A.vault.status(), { available: true, configured: false, unlocked: false });
  await assert.rejects(A.vault.setup('corta'), /al menos 10/);
  await A.vault.setup('una contraseña larga y propia');
  assert.strictEqual((fs.statSync(A.vault.keyFile()).mode & 0o777).toString(8), '600');

  const secret = 'Mongo de producción: usuario admin, clave SECRETO-XYZ-123';
  const saved = await A.vault.save({
    title: 'Servidor Contabo principal', tags: ['infra', 'servidor'], body: `# Accesos\n\n${secret}`,
    files: [{ name: 'diagrama.png', data: Buffer.from('PNGDATA').toString('base64') }],
  });
  const listed = await A.vault.list();
  assert.deepStrictEqual(listed.map((e) => [e.title, e.tags, e.files.map((f) => f.name)]), [['Servidor Contabo principal', ['infra', 'servidor'], ['diagrama.png']]]);
  const full = await A.vault.get(saved.id);
  assert.match(full.body, /SECRETO-XYZ-123/);
  assert.strictEqual(Buffer.from(full.files[0].data, 'base64').toString(), 'PNGDATA');

  // El hub solo tiene texto cifrado: ni el título ni el contenido aparecen en su base.
  await new Promise((r) => setTimeout(r, 200));
  const raw = Buffer.concat(fs.readdirSync(hub.dataDir).filter((f) => f.startsWith('hub.db')).map((f) => fs.readFileSync(path.join(hub.dataDir, f))));
  for (const needle of ['SECRETO-XYZ-123', 'Servidor Contabo', 'diagrama.png', 'PNGDATA']) {
    assert.ok(!raw.includes(Buffer.from(needle)), `el hub no debe contener «${needle}»`);
  }

  // Conflicto: guardar sobre una versión vieja.
  await A.vault.save({ id: saved.id, title: 'Servidor Contabo principal', body: 'v2', baseVersion: saved.version });
  await assert.rejects(A.vault.save({ id: saved.id, title: 'x', body: 'v3', baseVersion: saved.version }), /otro equipo/);

  // Un editor no ve nada, ni por el visor ni pidiéndolo al hub.
  const invite = await A.team.createInvite({ role: 'editor' });
  const ana = person('ana');
  let B = as(ana);
  await B.team.join(invite.url, 'Ana', ana.opts);
  assert.deepStrictEqual(await B.vault.status(), { available: false, reason: 'Solo para el administrador' });
  await assert.rejects(B.vault.list(), /solo para el administrador/);
  const direct = await fetch(`${hub.url}/api/vault`, { headers: { Authorization: `Bearer ${B.team.readConfig().token}` } });
  assert.strictEqual(direct.status, 403);

  // PC nueva del administrador: recupera el rol y desbloquea con la contraseña.
  const nueva = person('admin-nuevo');
  const N = as(nueva);
  await N.team.restore(hub.url, hub.recovery, nueva.opts);
  assert.deepStrictEqual(await N.vault.status(), { available: true, configured: true, unlocked: false });
  await assert.rejects(N.vault.list(), /bloqueada/);
  await assert.rejects(N.vault.unlock('otra contraseña cualquiera'), /incorrecta/);
  await N.vault.unlock('una contraseña larga y propia');
  assert.strictEqual((await N.vault.get(saved.id)).body, 'v2');

  // Cambio de contraseña: todo se vuelve a cifrar y otro PC queda bloqueado hasta escribir la nueva.
  assert.deepStrictEqual(await N.vault.changePassphrase('una contraseña larga y propia', 'la contraseña nueva del 2027'), { entries: 1 });
  assert.strictEqual((await N.vault.get(saved.id)).body, 'v2');
  await assert.rejects(N.vault.unlock('una contraseña larga y propia'), /incorrecta/);

  // Salir del equipo borra la clave de la bóveda de ese PC.
  N.team.leave(nueva.opts);
  assert.ok(!fs.existsSync(N.vault.keyFile()));
});
