'use strict';
// Integración: bin/viewer.js real como proceso hijo, con base de datos temporal y puerto libre.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { availability } = require('../lib/console');
const { parseProcNetTcp, parseLsof, createConsoleHttp } = require('../lib/console-http');

const av = availability();
const skip = process.platform === 'win32' ? 'solo Linux/macOS' : !av.ok ? av.reason : false;
const ROOT = path.join(__dirname, '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ar-cv-')));
const viewers = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 6000, what = 'condición') {
  const t = Date.now();
  while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(15); }
  throw new Error(`Tiempo agotado: ${what}`);
}
const pgrepF = (pat) => spawnSync('pgrep', ['-f', pat], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

async function startViewer(extraEnv = {}) {
  const port = await freePort();
  const dbDir = fs.mkdtempSync(path.join(TMP, 'db-'));
  const env = {
    ...process.env, AGENTS_RAM_DB_DIR: dbDir, AGENTS_RAM_VIEWER_PORT: String(port), AGENTS_RAM_CODE_TOOLS: '0',
    SHELL: '/bin/sh', AGENTS_RAM_CONSOLE_IDLE_MS: '600000', ...extraEnv,
  };
  const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'viewer.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  await until(() => out.includes('Agents Code viewer'), 8000, 'visor arrancado');
  const v = { child, port, dbDir, get out() { return out; } };
  viewers.push(v);
  return v;
}

function request(v, { method = 'GET', pathname, headers = {}, body, origin = `http://127.0.0.1:${v.port}`, host, json = true }) {
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    if (origin) h.Origin = origin;
    if (host) h.Host = host;
    let payload;
    if (body !== undefined) { payload = JSON.stringify(body); if (json) h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(payload); }
    const req = http.request({ host: '127.0.0.1', port: v.port, method, path: pathname, headers: h }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        let data = null;
        try { data = JSON.parse(text); } catch { /* no JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, data, text });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function setup(v, name, dir) {
  const r = await request(v, { method: 'PUT', pathname: '/api/tags', body: { tag: name, roots: [dir] } });
  assert.equal(r.status, 200, r.text);
}
const tokenOf = async (v) => (await request(v, { pathname: '/api/console/info', origin: null })).data.token;
const post = (v, route, token, body, { headers, ...extra } = {}) => request(v, { method: 'POST', pathname: `/api/console/${route}`, headers: { ...(token ? { 'X-Console-Token': token } : {}), ...headers }, body, ...extra });

function wsClient(v, ticket, origin = `http://127.0.0.1:${v.port}`) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${v.port}/api/console/ws?ticket=${ticket}`, { headers: { Origin: origin } });
    ws.binaryType = 'arraybuffer';
    const c = { ws, chunks: [], texts: [], closed: false, open: false };
    Object.defineProperty(c, 'out', { get: () => Buffer.concat(c.chunks).toString() });
    Object.defineProperty(c, 'bytes', { get: () => Buffer.concat(c.chunks) });
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') c.texts.push(JSON.parse(ev.data));
      else c.chunks.push(Buffer.from(ev.data));
    };
    ws.onopen = () => { c.open = true; resolve(c); };
    ws.onclose = () => { c.closed = true; if (!c.open) reject(new Error('rechazado')); };
    ws.onerror = () => { if (!c.open) reject(new Error('rechazado')); };
    c.send = (o) => ws.send(JSON.stringify(o));
    c.type = (s) => c.send({ t: 'in', d: s });
  });
}

// Abre una consola completa y devuelve { id, ticket, client }.
async function openConsole(v, project, { cols = 80, rows = 24 } = {}) {
  const token = await tokenOf(v);
  const r = await post(v, 'open', token, { project, cols, rows });
  assert.equal(r.status, 200, r.text);
  const client = await wsClient(v, r.data.ticket);
  return { token, id: r.data.id, client, info: r.data };
}

test.after(async () => {
  for (const v of viewers) { try { v.child.kill('SIGKILL'); } catch { /* ya terminó */ } }
  // CA-028: ningún ayudante ni shell de estas pruebas sigue vivo.
  await until(() => !pgrepF(TMP).length, 8000, 'procesos de la prueba vivos');
});

test('parser de /proc/net/tcp y de lsof con fixtures; sin UID del par se rechaza', async () => {
  const fixture = [
    '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
    '   0: 0100007F:D2F4 0100007F:10DD 01 00000000:00000000 00:00000000 00000000  1000        0 1234 1 0 20 4 30 10 -1',
    '   1: 0100007F:D2F5 0100007F:10DD 01 00000000:00000000 00:00000000 00000000   999        0 1235 1 0 20 4 30 10 -1',
  ].join('\n');
  assert.equal(parseProcNetTcp(fixture, 0xD2F4, 0x10DD), 1000);
  assert.equal(parseProcNetTcp(fixture, 0xD2F5, 0x10DD), 999);
  assert.equal(parseProcNetTcp(fixture, 0xD2F6, 0x10DD), null);
  assert.equal(parseProcNetTcp(fixture, 0xD2F4, 0x1111), null);
  const lsof = 'p100\nu501\nn127.0.0.1:4317->127.0.0.1:55000\np200\nu501\nn127.0.0.1:55000->127.0.0.1:4317\n';
  assert.equal(parseLsof(lsof, 55000, 4317), 501);
  assert.equal(parseLsof(lsof, 55001, 4317), null);

  const manager = { limits: { ticketTtlMs: 1000 }, audit() {} };
  const lines = [];
  const mk = (getPeerUid) => createConsoleHttp({ port: 1, localHosts: new Set(['127.0.0.1:1']), manager, log: (l) => lines.push(l), getPeerUid, myUid: 1000 });
  const req = { headers: { host: '127.0.0.1:1' }, socket: {} };
  assert.equal(await mk(async () => null).precheck(req), 'peer-unknown');
  assert.equal(await mk(async () => 1001).precheck(req), 'peer');
  assert.equal(await mk(async () => 1000).precheck(req), null);
  assert.equal(await mk(async () => 1000).precheck({ ...req, headers: { host: 'evil.test:1' } }), 'host');
});

test('CSP y cabeceras de seguridad en el visor', { skip }, async () => {
  const v = await startViewer();
  const r = await request(v, { pathname: '/', origin: null });
  assert.equal(r.status, 200);
  const csp = r.headers['content-security-policy'];
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /unsafe-eval/);
  assert.equal(r.headers['x-frame-options'], 'DENY');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  const js = await request(v, { pathname: '/console.js', origin: null });
  assert.equal(js.headers['x-content-type-options'], 'nosniff');
  assert.ok(!js.headers['content-security-policy']);
  const x = await request(v, { pathname: '/vendor/xterm/xterm.js', origin: null });
  assert.equal(x.status, 200);
});

test('CA-016: Host ajeno da 403 en info, open y upgrade; solo escucha en 127.0.0.1', { skip }, async () => {
  const v = await startViewer();
  const dir = path.join(TMP, 'ca016'); fs.mkdirSync(dir);
  await setup(v, 'p', dir);
  const host = `evil.test:${v.port}`;
  assert.equal((await request(v, { pathname: '/api/console/info', host, origin: null })).status, 403);
  const token = await tokenOf(v);
  assert.equal((await post(v, 'open', token, { project: 'p', cols: 80, rows: 24 }, { host })).status, 403);
  // Upgrade con Host ajeno: el visor corta el socket.
  const closed = await new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: v.port, path: '/api/console/ws?ticket=x', headers: { Connection: 'Upgrade', Upgrade: 'websocket', Host: host, 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'), Origin: `http://${host}` } });
    req.on('upgrade', () => resolve(false));
    req.on('response', () => resolve(true));
    req.on('error', () => resolve(true));
    req.end();
  });
  assert.equal(closed, true);
  const info = await request(v, { pathname: '/api/console/info', origin: null });
  assert.deepEqual(info.data.sessions, []);
  const ss = spawnSync('ss', ['-ltn'], { encoding: 'utf8' });
  if (ss.status === 0) {
    const mine = ss.stdout.split('\n').filter((l) => new RegExp(`:${v.port}\\s`).test(l));
    assert.ok(mine.length > 0);
    for (const l of mine) assert.match(l, new RegExp(`127\\.0\\.0\\.1:${v.port}`), l);
  }
});

test('CA-017/018/027: Origin, Sec-Fetch-Site, token y ticket; rechazos auditados sin contenido', { skip }, async () => {
  const v = await startViewer();
  const dir = path.join(TMP, 'ca017'); fs.mkdirSync(dir);
  await setup(v, 'p', dir);
  const token = await tokenOf(v);
  const body = { project: 'p', cols: 80, rows: 24 };
  assert.equal((await post(v, 'open', token, body, { origin: 'http://evil.test' })).status, 403);
  assert.equal((await post(v, 'open', token, body, { origin: `http://localhost:${v.port + 1}` })).status, 403);
  assert.equal((await post(v, 'open', token, body, { origin: null })).status, 403);
  assert.equal((await post(v, 'open', token, body, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await request(v, { pathname: '/api/console/info', headers: { 'Sec-Fetch-Site': 'same-site' }, origin: null })).status, 403);
  assert.equal((await post(v, 'open', null, body)).status, 403);
  const altered = token.slice(0, -1) + (token.endsWith('0') ? '1' : '0');
  assert.equal((await post(v, 'open', altered, body)).status, 403);
  assert.equal((await post(v, 'open', 'corto', body)).status, 403);
  assert.equal((await request(v, { method: 'POST', pathname: '/api/console/open', headers: { 'X-Console-Token': token }, body, json: false })).status, 403);
  const none = await request(v, { pathname: '/api/console/info', origin: null });
  assert.deepEqual(none.data.sessions, []);

  // Ticket: con Origin ajeno se rechaza y queda consumido.
  const ok = await post(v, 'open', token, body);
  assert.equal(ok.status, 200);
  await assert.rejects(wsClient(v, ok.data.ticket, 'http://evil.test'));
  await assert.rejects(wsClient(v, ok.data.ticket));
  const fresh = await post(v, 'attach', token, { id: ok.data.id, from: 0 });
  const c = await wsClient(v, fresh.data.ticket);
  await assert.rejects(wsClient(v, fresh.data.ticket), 'ticket reutilizado');
  c.ws.close();

  const lines = v.out.split('\n').filter((l) => l.startsWith('[consola]'));
  const rej = lines.filter((l) => l.includes(' rechazo '));
  for (const motivo of ['origin', 'token', 'fetch-site', 'ticket']) assert.ok(rej.some((l) => l.includes(`motivo=${motivo}`)), `falta motivo=${motivo}`);
  for (const l of lines) assert.doesNotMatch(l, new RegExp(token));
  assert.ok(lines.every((l) => /^\[consola\] \d{4}-\d\d-\d\dT/.test(l)));
});

test('CA-003/CA-010/CA-018: flujo completo, reconexión sin repetir bytes, sin token en el entorno', { skip }, async () => {
  const v = await startViewer();
  const dir = path.join(TMP, 'ca003'); fs.mkdirSync(dir);
  await setup(v, 'p', dir);
  const { token, id, client, info } = await openConsole(v, 'p');
  assert.equal(info.cwd, dir);
  assert.equal(info.state, 'new');
  await until(() => client.texts.some((t) => t.t === 'hello'), 3000, 'hello');
  client.type('echo MARK$((40+2)); pwd; env; echo ENVDONE$((1+1))\n');
  await until(() => /MARK42/.test(client.out) && client.out.includes(`${dir}\r\n`) && /ENVDONE2/.test(client.out), 4000, 'eco');
  assert.match(client.out, /TERM=xterm-256color/);
  assert.ok(!client.out.includes(token));

  client.type('i=1; while [ $i -le 400 ]; do echo L$i; i=$((i+1)); done\n');
  await until(() => /L400\r/.test(client.out), 5000, 'bucle');
  const before = client.bytes;
  const received = client.texts.find((t) => t.t === 'hello').from + before.length;
  client.ws.close();
  await sleep(200);
  const a = await post(v, 'attach', token, { id, from: received });
  assert.equal(a.status, 200);
  const c2 = await wsClient(v, a.data.ticket);
  await until(() => c2.texts.some((t) => t.t === 'hello'), 3000, 'hello2');
  assert.equal(c2.texts[0].from, received);
  assert.equal(c2.texts[0].gap, false);
  c2.type('echo NUEVO$((5+5))\n');
  await until(() => /NUEVO10/.test(c2.out), 3000, 'NUEVO10');
  assert.ok(!c2.out.includes('L400'), 'no repite lo ya recibido');
  assert.ok(!/L\d+\r\n/.test(c2.out));
  // Segundo open del mismo proyecto: devuelve la existente.
  const again = await post(v, 'open', token, { project: 'p', cols: 80, rows: 24 });
  assert.equal(again.data.state, 'existing');
  assert.equal(again.data.id, id);
  const cl = await post(v, 'close', token, { id });
  assert.equal(cl.status, 200);
  await until(() => c2.texts.some((t) => t.t === 'closed' && t.reason === 'user'), 3000, 'closed');
  assert.equal((await post(v, 'attach', token, { id, from: 0 })).status, 410);
});

test('CA-013: borrar o renombrar el proyecto cierra la consola y no deja procesos', { skip }, async () => {
  const v = await startViewer();
  const d1 = path.join(TMP, 'ca013a'); fs.mkdirSync(d1);
  const d2 = path.join(TMP, 'ca013b'); fs.mkdirSync(d2);
  await setup(v, 'borrar', d1);
  await setup(v, 'renombrar', d2);
  const a = await openConsole(v, 'borrar');
  const b = await openConsole(v, 'renombrar');
  a.client.type('sleep 9881\n');
  b.client.type('sleep 9882\n');
  await until(() => pgrepF('sleep 9881').length && pgrepF('sleep 9882').length, 4000, 'sleeps');
  const del = await request(v, { method: 'DELETE', pathname: '/api/tags/borrar', body: {} });
  assert.equal(del.status, 200, del.text);
  const ren = await request(v, { method: 'PUT', pathname: '/api/tags', body: { tag: 'nuevo', previous: 'renombrar', roots: [d2] } });
  assert.equal(ren.status, 200, ren.text);
  await until(() => a.client.texts.some((t) => t.t === 'closed' && t.reason === 'project'), 4000, 'closed borrar');
  await until(() => b.client.texts.some((t) => t.t === 'closed' && t.reason === 'project'), 4000, 'closed renombrar');
  await until(() => !pgrepF('sleep 9881').length && !pgrepF('sleep 9882').length, 6000, 'sin sleeps');
  await until(() => !pgrepF(d1).length && !pgrepF(d2).length, 6000, 'sin ayudantes');
});

test('CA-019: el cliente no elige ruta ni comando', { skip }, async () => {
  const v = await startViewer();
  const dir = path.join(TMP, 'ca019'); fs.mkdirSync(dir);
  await setup(v, 'p', dir);
  const token = await tokenOf(v);
  assert.equal((await post(v, 'open', token, { project: 'p', root: 99, cols: 80, rows: 24 })).status, 400);
  assert.equal((await post(v, 'open', token, { project: 'p', root: -1, cols: 80, rows: 24 })).status, 400);
  assert.equal((await post(v, 'open', token, { project: 'nope', cols: 80, rows: 24 })).status, 404);
  const r = await post(v, 'open', token, { project: 'p', path: '/etc', cmd: 'rm -rf /', cols: 80, rows: 24 });
  assert.equal(r.status, 200);
  assert.equal(r.data.cwd, dir);
  await post(v, 'close', token, { id: r.data.id });
});

test('CA-020: lo escrito en la consola no se guarda en ningún archivo ni en el log del visor', { skip }, async () => {
  const v = await startViewer();
  const dir = path.join(TMP, 'ca020'); fs.mkdirSync(dir);
  await setup(v, 'p', dir);
  const secret = `secreto-ca020-${crypto.randomBytes(6).toString('hex')}`;
  const { token, id, client } = await openConsole(v, 'p');
  client.type(`echo ${secret}\n`);
  await until(() => client.out.includes(`${secret}\r\n`), 4000, 'eco secreto');
  await post(v, 'close', token, { id });
  await sleep(300);
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const f of walk(v.dbDir)) assert.ok(!fs.readFileSync(f).includes(secret), `en ${f}`);
  assert.ok(!v.out.includes(secret));
  for (const f of ['console.js', 'console-http.js', 'console-ws.js']) {
    const src = fs.readFileSync(path.join(ROOT, 'lib', f), 'utf8');
    assert.doesNotMatch(src, /require\(.*(team|hub|presence|agent-runs)/);
  }
});

test('CA-023: con yes en marcha el visor responde y la memoria no crece sin límite', { skip }, async () => {
  const v = await startViewer();
  const dir = path.join(TMP, 'ca023'); fs.mkdirSync(dir);
  await setup(v, 'p', dir);
  const { token, id, client } = await openConsole(v, 'p');
  const second = await post(v, 'attach', token, { id, from: 0 });
  const slow = await wsClient(v, second.data.ticket);
  slow.send({ t: 'pause' });
  const rss = () => Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${v.child.pid}/status`, 'utf8'))[1]) / 1024;
  const r0 = rss();
  client.type('yes\n');
  await until(() => client.chunks.length > 10, 4000, 'salida de yes');
  for (let i = 0; i < 20; i++) {
    const t = Date.now();
    const r = await request(v, { pathname: '/api/stats', origin: null });
    assert.equal(r.status, 200);
    assert.ok(Date.now() - t < 1000, `stats tardó ${Date.now() - t} ms`);
  }
  await sleep(3000);
  assert.ok(rss() - r0 < 64, `RSS creció ${(rss() - r0).toFixed(1)} MB`);
  client.type('\x03');
  await post(v, 'close', token, { id });
});

for (const sig of ['SIGTERM', 'SIGINT', 'SIGKILL']) {
  test(`CA-012: ${sig} al visor no deja shells ni ayudantes`, { skip }, async () => {
    const v = await startViewer();
    const n = { SIGTERM: 9891, SIGINT: 9892, SIGKILL: 9893 }[sig];
    const dir = path.join(TMP, `ca012-${sig}`); fs.mkdirSync(dir);
    await setup(v, 'p', dir);
    const { client } = await openConsole(v, 'p');
    client.type(`sleep ${n}\n`);
    await until(() => pgrepF(`sleep ${n}`).length, 4000, 'sleep vivo');
    assert.ok(pgrepF(`console-pty.py.*${dir}`).length >= 1);
    const t0 = Date.now();
    v.child.kill(sig);
    await until(() => !pgrepF(`sleep ${n}`).length && !pgrepF(`console-pty.py.*${dir}`).length, 5000, `limpieza tras ${sig}`);
    assert.ok(Date.now() - t0 < 5000);
  });
}

test('CR-001: sin process.getuid el visor arranca y la consola no se ofrece', { skip }, async () => {
  const pre = path.join(TMP, 'nogetuid.js');
  fs.writeFileSync(pre, 'process.getuid = undefined;\n');
  const v = await startViewer({ NODE_OPTIONS: `--require ${pre}` });
  const info = await request(v, { pathname: '/api/console/info', origin: null });
  assert.equal(info.status, 200);
  assert.equal(info.data.available, false);
  assert.match(info.data.reason, /no está disponible en este sistema/);
  assert.equal(info.data.token, null);
  const stats = await request(v, { pathname: '/api/stats', origin: null });
  assert.equal(stats.status, 200);
  assert.equal((await post(v, 'open', 'x', { project: 'p' })).status, 403);
});

test('CR-001 (unidad): createConsoleHttp se carga sin process.getuid', () => {
  const code = `process.getuid = undefined; const { createConsoleHttp } = require(${JSON.stringify(path.join(ROOT, 'lib', 'console-http.js'))}); createConsoleHttp({ port: 1, localHosts: new Set(), manager: { limits: {}, audit() {} } }); console.log('ok');`;
  const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' });
  assert.equal(r.stdout.trim(), 'ok', r.stderr);
});

test('CR-009 (unidad): si no se puede comprobar el usuario, info explica que no está disponible', async () => {
  const manager = { limits: { ticketTtlMs: 1000, maxSessions: 4 }, audit() {}, availability: () => ({ ok: true, reason: '' }) };
  const h = createConsoleHttp({ port: 1, localHosts: new Set(['127.0.0.1:1']), manager, log() {}, getPeerUid: async () => null, myUid: 1000 });
  const res = { writeHead(s, hd) { this.status = s; this.hd = hd; }, end(b) { this.body = JSON.parse(b); } };
  await h.handle({ headers: { host: '127.0.0.1:1' }, socket: {}, method: 'GET' }, res, new URL('http://127.0.0.1:1/api/console/info'));
  assert.equal(res.status, 200);
  assert.equal(res.body.available, false);
  assert.match(res.body.reason, /no está disponible en este sistema/);
  assert.equal(res.body.token, null);
  // Un usuario distinto sigue siendo 403.
  const h2 = createConsoleHttp({ port: 1, localHosts: new Set(['127.0.0.1:1']), manager, log() {}, getPeerUid: async () => 1001, myUid: 1000 });
  const res2 = { writeHead(s) { this.status = s; }, end() {} };
  await h2.handle({ headers: { host: '127.0.0.1:1' }, socket: {}, method: 'GET' }, res2, new URL('http://127.0.0.1:1/api/console/info'));
  assert.equal(res2.status, 403);
});

test('CR-007: parseProcNetTcp ignora filas que no están ESTABLISHED', () => {
  const head = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode';
  const row = (st, uid) => `   0: 0100007F:D2F4 0100007F:10DD ${st} 00000000:00000000 00:00000000 00000000  ${uid}        0 1 1 0 20 4 30 10 -1`;
  assert.equal(parseProcNetTcp([head, row('06', 0), row('01', 1000)].join('\n'), 0xD2F4, 0x10DD), 1000);
  assert.equal(parseProcNetTcp([head, row('06', 0)].join('\n'), 0xD2F4, 0x10DD), null);
});

test('CR-008: un ticket caducado no se acepta', async () => {
  const manager = { limits: { ticketTtlMs: 5 }, audit() {} };
  const h = createConsoleHttp({ port: 1, localHosts: new Set(), manager, log() {}, getPeerUid: async () => 1, myUid: 1 });
  const t = h.issueTicket('abc', 0);
  await sleep(30);
  assert.equal(h.takeTicket(t), null);
  const t2 = h.issueTicket('abc', 7);
  assert.deepEqual({ id: h.takeTicket(t2).id }, { id: 'abc' });
  assert.equal(h.takeTicket(t2), null);
});

test('CR-004: una URL inválida da 400 y el visor sigue vivo', { skip }, async () => {
  const v = await startViewer();
  const raw = (reqLine) => new Promise((resolve) => {
    const s = net.connect(v.port, '127.0.0.1', () => s.write(`${reqLine} HTTP/1.1\r\nHost: localhost:${v.port}\r\nConnection: close\r\n\r\n`));
    let out = '';
    s.on('data', (d) => { out += d; });
    s.on('close', () => resolve(out));
  });
  for (const line of ['GET //a:99999', 'GET http://[::1', 'GET //']) {
    const out = await raw(line);
    assert.match(out, /^HTTP\/1\.1 (400|404)/, line);
  }
  assert.equal(v.child.exitCode, null);
  assert.equal((await request(v, { pathname: '/api/stats', origin: null })).status, 200);
});

test('DEF-001: tras exit, open de nuevo devuelve una sesión nueva y viva', { skip }, async () => {
  const v = await startViewer();
  const dir = path.join(TMP, 'def001'); fs.mkdirSync(dir);
  await setup(v, 'p', dir);
  const first = await openConsole(v, 'p');
  first.client.type('exit 4\n');
  await until(() => first.client.texts.some((t) => t.t === 'exit' && t.code === 4), 5000, 'exit');
  const info = await request(v, { pathname: '/api/console/info?project=p', origin: null });
  assert.equal(info.data.project.session.state, 'ended');
  const again = await post(v, 'open', first.token, { project: 'p', cols: 80, rows: 24 });
  assert.equal(again.status, 200);
  assert.equal(again.data.state, 'new');
  assert.notEqual(again.data.id, first.id);
  const c = await wsClient(v, again.data.ticket);
  c.type('echo VIVA$((3+4))\n');
  await until(() => /VIVA7/.test(c.out), 4000, 'sesión nueva viva');
  await post(v, 'close', first.token, { id: again.data.id });
});

test('DEF-002: un Host ajeno en una ruta de la consola deja línea de auditoría truncada', { skip }, async () => {
  const v = await startViewer();
  const host = `${'x'.repeat(200)}.test`;
  assert.equal((await request(v, { pathname: '/api/console/info', host, origin: null })).status, 403);
  await until(() => v.out.includes('motivo=host'), 3000, 'auditoría host');
  const line = v.out.split('\n').find((l) => l.includes('motivo=host'));
  assert.match(line, /^\[consola\] \d{4}-/);
  assert.ok(!line.includes('x'.repeat(60)), 'el Host no debe ir completo');
});
