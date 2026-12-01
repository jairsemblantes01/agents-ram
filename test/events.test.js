// Directorio del equipo (/api/directory): cualquier miembro ve los equipos y su gente,
// pero solo los proyectos que él mismo ve, y nada de usuarios, PCs ni claves.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `agents-ram-ev-${p}-`));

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

// Novedades del equipo: el administrador las ve todas; los demás, solo las de
// los proyectos que ven (y nada de presencia), por consulta y en tiempo real.
test('novedades: un invitado solo recibe las de sus proyectos', async (t) => {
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
    return fetch(`${hub.url}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: inv.code || code, name }) }).then((x) => x.json());
  };
  const ana = await join('Ana');
  const beto = await join('Beto');
  await call(A, 'PUT', `/api/projects/${visible.id}`, { name: 'visible', repos: [], general: false, groups: [], access: [ana.user.id] });
  await call(A, 'PUT', `/api/projects/${secret.id}`, { name: 'secreto', repos: [], general: false, groups: [], access: [beto.user.id] });
  const repo = (slug) => ({ host: 'github.com', slug, path: slug.split('/')[1], required: true });

  // En tiempo real.
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const res = await fetch(`${hub.url}/api/stream`, { headers: { Authorization: `Bearer ${ana.token}` }, signal: ctrl.signal });
  assert.strictEqual(res.status, 200);
  let got = '';
  const done = (async () => {
    const dec = new TextDecoder();
    for await (const c of res.body) { got += dec.decode(c, { stream: true }); if (got.includes('visible.bot')) return; }
  })();
  await new Promise((r) => setTimeout(r, 100));
  await call(A, 'PUT', `/api/projects/${secret.id}`, { name: 'secreto', repos: [repo('toc/secreto.api')], general: false, groups: [], access: [beto.user.id] });
  await call(beto.token, 'POST', '/api/presence', { client: 'claude', projectIds: [secret.id] });
  await call(A, 'PUT', `/api/projects/${visible.id}`, { name: 'visible', repos: [repo('toc/visible.bot')], general: false, groups: [], access: [ana.user.id] });
  await Promise.race([done, new Promise((_, rej) => setTimeout(() => rej(new Error(`no llegó la novedad: ${got}`)), 5000))]);
  assert.match(got, /event: team-event\ndata: .*Nuevo repo en «visible»: visible\.bot ← toc\/visible\.bot \(requerido\)/);
  assert.doesNotMatch(got, /secreto/);
  assert.doesNotMatch(got, /event: presence/);

  // Por consulta.
  const ev = await call(ana.token, 'GET', '/api/events?since=0');
  assert.ok(ev.length >= 1);
  assert.ok(ev.every((e) => e.project_id === visible.id), JSON.stringify(ev));
  const all = await call(A, 'GET', '/api/events?since=0');
  assert.ok(all.some((e) => /secreto/.test(e.summary)) && all.some((e) => /se unió/.test(e.summary)));
});
