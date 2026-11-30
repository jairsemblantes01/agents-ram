// Directorio del equipo (/api/directory): cualquier miembro ve los equipos y su gente,
// pero solo los proyectos que él mismo ve, y nada de usuarios, PCs ni claves.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `agents-ram-dir-${p}-`));

function startHub() {
  const port = 22700 + Math.floor(Math.random() * 1000);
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

test('el directorio muestra equipos y miembros a cualquiera, con solo sus proyectos', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());
  const call = async (token, method, p, body) => {
    const r = await fetch(`${hub.url}${p}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const data = await r.json();
    if (!r.ok) throw Object.assign(new Error(data.error), { status: r.status });
    return data;
  };
  const A = hub.token;
  const visible = await call(A, 'POST', '/api/projects', { name: 'visible', repos: [] });
  const secret = await call(A, 'POST', '/api/projects', { name: 'secreto', repos: [] });
  const join = async (name) => {
    const inv = await call(A, 'POST', '/api/invites', { role: 'editor', projectIds: [] });
    const code = new URL(inv.url).hash.slice(1) || inv.url.split('/').pop();
    const r = await fetch(`${hub.url}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: inv.code || code, name }) }).then((x) => x.json());
    return r;
  };
  const ana = await join('Ana');
  const beto = await join('Beto');
  assert.ok(ana.token && beto.token, JSON.stringify(ana));
  const g = await call(A, 'POST', '/api/groups', { name: 'Backend', members: [ana.user.id] });
  await call(A, 'PUT', `/api/projects/${visible.id}`, { name: 'visible', repos: [], general: false, groups: [g.id], access: [] });
  await call(ana.token, 'POST', '/api/presence', { client: 'claude', projectIds: [visible.id, secret.id] });
  await call(A, 'PUT', `/api/projects/${secret.id}`, { name: 'secreto', repos: [], general: false, groups: [], access: [beto.user.id] });

  const d = await call(ana.token, 'GET', '/api/directory');
  assert.equal(d.me, ana.user.id);
  assert.deepEqual(d.groups.map((x) => [x.name, x.members]), [['Backend', [ana.user.id]]]);
  assert.deepEqual(d.users.map((u) => u.name).sort(), ['Administrador', 'Ana', 'Beto'].sort());
  for (const u of d.users) assert.deepEqual(Object.keys(u).sort(), ['created_at', 'groups', 'id', 'last_seen', 'name', 'presence', 'role']);
  assert.deepEqual(d.projects.map((p) => p.name), ['visible'], 'Ana no ve el proyecto secreto');
  const anaRow = d.users.find((u) => u.id === ana.user.id);
  assert.deepEqual(anaRow.presence[0].projects.map((p) => p.name), ['visible'], 'la presencia no filtra nombres de proyectos ajenos');

  const da = await call(A, 'GET', '/api/directory');
  assert.deepEqual(da.projects.map((p) => p.name).sort(), ['secreto', 'visible']);
});
