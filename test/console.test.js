'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const {
  ConsoleManager, OutputLog, chooseShell, listShells, shellEnv, availability, HELPER,
} = require('../lib/console');

const av = availability();
const skip = process.platform === 'win32' ? 'solo Linux/macOS' : !av.ok ? av.reason : false;

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ar-console-')));
const BASE_ENV = { ...process.env, SHELL: '/bin/sh', npm_config_x: '1', AGENTS_RAM_CONSOLE_IDLE_MS: '5000' };
const managers = [];

function mkdir(name) { const d = path.join(TMP, name); fs.mkdirSync(d, { recursive: true }); return d; }
function manager(map, opts = {}) {
  const m = new ConsoleManager({ rootsOf: (p) => map[p] || null, baseEnv: BASE_ENV, ...opts });
  managers.push(m);
  return m;
}
function fakeClient(socketOver = {}) {
  return {
    chunks: [], texts: [], closed: false,
    socket: { writableLength: 0, once() {}, pause() {}, resume() {}, ...socketOver },
    sendText(t) { this.texts.push(JSON.parse(t)); },
    sendBinary(b) { this.chunks.push(Buffer.from(b)); },
    close() { this.closed = true; },
    get bytes() { return Buffer.concat(this.chunks); },
    get out() { return Buffer.concat(this.chunks).toString(); },
  };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000, what = 'condición') {
  const t = Date.now();
  while (Date.now() - t < ms) { const v = fn(); if (v) return v; await sleep(10); }
  throw new Error(`Tiempo agotado: ${what}`);
}
const sessionPids = (sid) => spawnSync('pgrep', ['-s', String(sid)], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
const helpersFor = (dir) => spawnSync('pgrep', ['-f', dir], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);

test.after(async () => {
  for (const m of managers) await m.shutdownAll();
});

test('OutputLog: since sin duplicados ni huecos y recorte con gap', () => {
  const log = new OutputLog(10);
  log.append(Buffer.from('abcd'));
  log.append(Buffer.from('efgh'));
  assert.equal(log.total, 8);
  assert.deepEqual(log.since(0), { gap: false, from: 0, data: Buffer.from('abcdefgh') });
  assert.equal(log.since(5).data.toString(), 'fgh');
  assert.equal(log.since(8).data.length, 0);
  log.append(Buffer.from('ijklmn'));
  assert.equal(log.start, 4);
  const r = log.since(0);
  assert.equal(r.gap, true);
  assert.equal(r.data.toString(), 'efghijklmn');
  assert.equal(log.since(6).gap, false);
  assert.equal(log.since(6).data.toString(), 'ghijklmn');
  assert.ok(log.size <= 10);
});

test('OutputLog: tras recortar no empieza a mitad de un carácter UTF-8', () => {
  const log = new OutputLog(10);
  log.append(Buffer.from('€€€€€'));
  assert.equal(log.total, 15);
  const r = log.since(0);
  assert.equal(r.gap, true);
  const text = r.data.toString('utf8');
  assert.ok(!text.includes('�'), `carácter partido: ${JSON.stringify(text)}`);
  assert.equal(r.from + r.data.length, 15);
});

test('chooseShell, shellEnv y availability (RN-005, CA-021, CA-022, CA-024)', () => {
  assert.equal(chooseShell({ SHELL: '/no/existe' }), '/bin/sh');
  assert.equal(chooseShell({ SHELL: 'zsh' }), '/bin/sh');
  assert.equal(chooseShell({}), '/bin/sh');
  assert.equal(chooseShell({ SHELL: '/bin/sh' }), '/bin/sh');
  const env = shellEnv({ A: '1', npm_config_foo: 'x', npm_lifecycle_event: 'viewer', AGENTS_RAM_CONSOLE_IDLE_MS: '1', U: undefined }, { shell: '/bin/sh', cwd: '/tmp' });
  assert.deepEqual(Object.keys(env).sort(), ['A', 'COLORTERM', 'PWD', 'SHELL', 'TERM']);
  assert.equal(env.TERM, 'xterm-256color');
  assert.equal(env.COLORTERM, 'truecolor');
  const root = availability({ platform: 'linux', uid: 0, python: true });
  assert.equal(root.ok, false);
  assert.match(root.reason, /root/);
  const win = availability({ platform: 'win32', uid: 1000, python: true });
  assert.equal(win.ok, false);
  assert.equal(win.reason, 'La consola aún no está disponible en Windows');
  assert.equal(availability({ platform: 'linux', uid: 1000, python: false }).ok, false);
  assert.equal(availability({ platform: 'linux', uid: 1000, python: true }).ok, true);
});

test('CA-022/024: con root o win32, open no lanza nada', async () => {
  let spawned = 0;
  const spy = () => { spawned++; throw new Error('no debería lanzarse'); };
  const dir = mkdir('av');
  for (const a of [availability({ platform: 'linux', uid: 0, python: true }), availability({ platform: 'win32', uid: 1, python: true })]) {
    const m = new ConsoleManager({ rootsOf: () => [dir], spawnHelper: spy, avail: undefined, availability: () => a, baseEnv: BASE_ENV });
    await assert.rejects(m.open({ project: 'p', cols: 80, rows: 24 }), (e) => e.status === 503);
  }
  assert.equal(spawned, 0);
});

test('CA-003: pwd es la raíz resuelta, $SHELL coincide y el eco llega en menos de 3 s', { skip }, async () => {
  const dir = mkdir('ca003');
  const link = path.join(TMP, 'ca003-link');
  fs.symlinkSync(dir, link);
  const m = manager({ p: [link] });
  const t0 = Date.now();
  const { session, state } = await m.open({ project: 'p', cols: 80, rows: 24 });
  assert.equal(state, 'new');
  assert.equal(session.cwd, dir);
  const c = fakeClient();
  session.addClient(c, 0);
  session.write('echo MARK$((40+2)); pwd; echo $SHELL\n');
  await until(() => /MARK42/.test(c.out) && c.out.includes(dir) && c.out.includes('/bin/sh\r\n'), 3000, 'eco');
  assert.ok(Date.now() - t0 < 3000);
  assert.equal(c.texts[0].t, 'hello');
});

test('CA-004: raíces — solo existe la segunda; ambas existen; índice', { skip }, async () => {
  const gone = path.join(TMP, 'no-existe-1');
  const a = mkdir('ca004a');
  const b = mkdir('ca004b');
  const m = manager({ solo2: [gone, b], ambas: [a, b], ambas2: [a, b] });
  const s1 = (await m.open({ project: 'solo2', cols: 80, rows: 24 })).session;
  assert.equal(s1.cwd, b);
  const s2 = (await m.open({ project: 'ambas', cols: 80, rows: 24 })).session;
  assert.equal(s2.cwd, a);
  const s3 = (await m.open({ project: 'ambas2', rootIndex: 1, cols: 80, rows: 24 })).session;
  assert.equal(s3.cwd, b);
  const again = await m.open({ project: 'ambas2', cols: 80, rows: 24 });
  assert.equal(again.state, 'existing');
  assert.equal(again.session, s3);
  await assert.rejects(m.open({ project: 'ambas2', rootIndex: 0, cols: 80, rows: 24 }), (e) => e.status === 409 && e.extra.root === b);
  await assert.rejects(m.open({ project: 'solo2', rootIndex: 0, cols: 80, rows: 24 }), (e) => e.status === 409);
});

test('CA-005: ninguna raíz existe — 409 con expected y ningún proceso', { skip }, async () => {
  const dir = path.join(TMP, 'ca005-no-existe');
  const m = manager({ p: [dir] });
  await assert.rejects(m.open({ project: 'p', cols: 80, rows: 24 }), (e) => e.status === 409 && e.extra.expected[0] === dir);
  assert.deepEqual(m.list(), []);
  assert.deepEqual(helpersFor(dir), []);
});

test('CA-007: Ctrl+C mata sleep y la shell sigue', { skip }, async () => {
  const m = manager({ p: [mkdir('ca007')] });
  const { session } = await m.open({ project: 'p', cols: 80, rows: 24 });
  const c = fakeClient();
  session.addClient(c, 0);
  session.write('sleep 9871\n');
  await until(() => spawnSync('pgrep', ['-s', String(session.pid), '-f', 'sleep 9871']).status === 0, 3000, 'sleep vivo');
  session.write('\x03');
  session.write('echo OK$((1+1))\n');
  await until(() => /OK2/.test(c.out), 3000, 'OK2');
  assert.equal(spawnSync('pgrep', ['-s', String(session.pid), '-f', 'sleep 9871']).status, 1);
});

test('CA-008: redimensión 132x40', { skip }, async () => {
  const m = manager({ p: [mkdir('ca008')] });
  const { session } = await m.open({ project: 'p', cols: 80, rows: 24 });
  const c = fakeClient();
  session.addClient(c, 0);
  session.write('stty size\n');
  await until(() => /24 80/.test(c.out), 3000, '24 80');
  session.resize(132, 40);
  session.resize(9999, 40);
  session.write('stty size\n');
  await until(() => /40 132/.test(c.out), 3000, '40 132');
});

test('CA-010: dos clientes con from distintos reciben lo correcto', { skip }, async () => {
  const m = manager({ p: [mkdir('ca010')] });
  const { session } = await m.open({ project: 'p', cols: 80, rows: 24 });
  const c1 = fakeClient();
  session.addClient(c1, 0);
  session.write('echo AAA$((1+1)); echo BBB$((2+2))\n');
  await until(() => /BBB4/.test(c1.out), 3000, 'BBB4');
  const all = c1.bytes;
  const half = Math.floor(all.length / 2);
  const c2 = fakeClient();
  session.addClient(c2, half);
  assert.equal(c2.texts[0].from, half);
  assert.equal(c2.texts[0].gap, false);
  assert.ok(c2.bytes.equals(all.subarray(half)));
  const c3 = fakeClient();
  session.addClient(c3, 0);
  assert.ok(c3.bytes.equals(all));
  session.write('echo CCC$((3+3))\n');
  await until(() => /CCC6/.test(c2.out) && /CCC6/.test(c3.out), 3000, 'CCC6');
  assert.ok(Buffer.concat([all, c1.bytes.subarray(all.length)]).subarray(half).equals(c2.bytes));
});

test('CA-011: exit 3 — evento, estado ended y sin procesos (también con sleep en segundo plano)', { skip }, async () => {
  const m = manager({ p: [mkdir('ca011')] });
  const { session } = await m.open({ project: 'p', cols: 80, rows: 24 });
  const c = fakeClient();
  session.addClient(c, 0);
  session.write('sleep 9872 &\n');
  await until(() => sessionPids(session.pid).length >= 2, 3000, 'sleep en segundo plano');
  session.write('exit 3\n');
  await until(() => session.state === 'ended', 8000, 'ended');
  assert.equal(session.exit.code, 3);
  await until(() => c.texts.some((t) => t.t === 'exit' && t.code === 3), 3000, 'evento exit');
  await until(() => sessionPids(session.pid).length === 0, 3000, 'sesión vacía');
  const re = await m.open({ project: 'p', cols: 80, rows: 24 });
  assert.equal(re.state, 'new');
  assert.notEqual(re.session.id, session.id);
});

test('CA-014: sin clientes, caduca por inactividad y no quedan procesos', { skip }, async () => {
  const events = [];
  const m = manager({ p: [mkdir('ca014')] }, { limits: { idleMs: 1000 }, audit: (a, f) => events.push([a, f]) });
  const { session } = await m.open({ project: 'p', cols: 80, rows: 24 });
  const t0 = Date.now();
  await until(() => events.some(([a, f]) => a === 'close' && f.reason === 'idle'), 4000, 'cierre idle');
  assert.ok(Date.now() - t0 < 4000);
  await until(() => sessionPids(session.pid).length === 0, 5000, 'sin procesos');
  assert.equal(m.list().length, 0);
});

test('CA-015: la quinta consola se rechaza con 429 y las cuatro siguen vivas', { skip }, async () => {
  const map = {};
  for (let i = 1; i <= 5; i++) map[`p${i}`] = [mkdir(`ca015-${i}`)];
  const m = manager(map);
  const clients = [];
  for (let i = 1; i <= 4; i++) {
    const { session } = await m.open({ project: `p${i}`, cols: 80, rows: 24 });
    const c = fakeClient();
    session.addClient(c, 0);
    clients.push([session, c]);
  }
  await assert.rejects(m.open({ project: 'p5', cols: 80, rows: 24 }), (e) => e.status === 429);
  for (const [s, c] of clients) {
    s.write('echo ECO$((7+7))\n');
    await until(() => /ECO14/.test(c.out), 3000, 'eco');
  }
});

test('CA-019: índice inválido da 400 y los campos extra se ignoran', { skip }, async () => {
  const dir = mkdir('ca019');
  const m = manager({ p: [dir] });
  for (const bad of [-1, 99, 'a', 1.5]) {
    await assert.rejects(m.open({ project: 'p', rootIndex: bad, cols: 80, rows: 24 }), (e) => e.status === 400, String(bad));
  }
  await assert.rejects(m.open({ project: 'nope', cols: 80, rows: 24 }), (e) => e.status === 404);
  const { session } = await m.open({ project: 'p', path: '/etc', cmd: 'rm', cols: 80, rows: 24 });
  assert.equal(session.cwd, dir);
});

test('CA-021: SHELL inexistente usa /bin/sh; carpeta borrada antes del arranque da error cwd sin proceso', { skip }, async () => {
  const dir = mkdir('ca021');
  const m = manager({ p: [dir] }, { baseEnv: { ...BASE_ENV, SHELL: '/no/existe' } });
  const { session } = await m.open({ project: 'p', cols: 80, rows: 24 });
  assert.equal(session.shell, '/bin/sh');
  const c = fakeClient();
  session.addClient(c, 0);
  session.write('echo "S=$SHELL"\n');
  await until(() => /S=\/bin\/sh\r/.test(c.out), 3000, 'SHELL');
  await m.close(session.id);

  const gone = mkdir('ca021-gone');
  const { spawn: realSpawn } = require('node:child_process');
  const racing = (o) => { fs.rmSync(gone, { recursive: true }); return realSpawn('python3', ['-I', '-B', HELPER, o.shell, gone, String(o.cols), String(o.rows)], { stdio: ['pipe', 'pipe', 'pipe', 'pipe'], detached: true, env: o.env }); };
  const m2 = manager({ q: [gone] }, { spawnHelper: racing });
  await assert.rejects(m2.open({ project: 'q', cols: 80, rows: 24 }), (e) => e.status === 500 && e.extra.code === 'cwd');
  assert.deepEqual(m2.list(), []);
  assert.deepEqual(helpersFor(gone), []);
});

test('CA-013 (gestor): quitar la raíz o el proyecto cierra la sesión sin procesos', { skip }, async () => {
  const map = { p: [mkdir('ca013a')], q: [mkdir('ca013b')] };
  const events = [];
  const m = manager(map, { audit: (a, f) => events.push([a, f]) });
  const s1 = (await m.open({ project: 'p', cols: 80, rows: 24 })).session;
  const s2 = (await m.open({ project: 'q', cols: 80, rows: 24 })).session;
  const c = fakeClient();
  s1.addClient(c, 0);
  m.reconcile();
  assert.equal(m.list().length, 2);
  map.p = [path.join(TMP, 'otra-raiz')];
  delete map.q;
  m.reconcile();
  await Promise.all([s1.finished, s2.finished]);
  assert.equal(m.list().length, 0);
  assert.ok(c.texts.some((t) => t.t === 'closed' && t.reason === 'project'));
  assert.deepEqual(sessionPids(s1.pid), []);
  assert.deepEqual(sessionPids(s2.pid), []);
});

test('RN-005: el entorno de la shell no tiene npm_* ni AGENTS_RAM_CONSOLE_* y sí TERM/COLORTERM', { skip }, async () => {
  const m = manager({ p: [mkdir('rn005')] });
  const { session } = await m.open({ project: 'p', cols: 80, rows: 24 });
  const c = fakeClient();
  session.addClient(c, 0);
  session.write('env | grep -c -E "^(npm_|AGENTS_RAM_CONSOLE_)"; echo T=$TERM C=$COLORTERM\n');
  await until(() => /T=xterm-256color C=truecolor\r/.test(c.out), 3000, 'env');
  assert.match(c.out, /\$ 0\r\nT=/);
});

test('contrapresión: con un cliente que no drena y yes, el búfer queda acotado', { skip }, async () => {
  const m = manager({ p: [mkdir('bp')] });
  const { session } = await m.open({ project: 'p', cols: 80, rows: 24 });
  const stuck = fakeClient({ writableLength: 50 * 1024 * 1024 });
  session.addClient(stuck, 0);
  session.write('yes\n');
  await until(() => session.log.total > 4 * 1024 * 1024, 8000, 'salida intensa');
  assert.ok(session.log.size <= m.limits.bufferBytes, `size ${session.log.size}`);
  assert.equal(stuck.chunks.length, 0);
  session.write('\x03');
});

test('helper: cwd inexistente emite error cwd y no crea procesos', { skip }, async () => {
  const gone = path.join(TMP, 'helper-cwd-no-existe');
  const h = spawn('python3', ['-I', '-B', HELPER, '/bin/sh', gone, '80', '24'], { stdio: ['pipe', 'pipe', 'pipe', 'pipe'], detached: true });
  let ctl = '';
  h.stdio[3].on('data', (d) => { ctl += d; });
  const code = await new Promise((r) => h.on('close', r));
  assert.equal(code, 2);
  assert.equal(JSON.parse(ctl.trim()).code, 'cwd');
});

test('CR-005: OutputLog con 300 000 escrituras de 1 byte: pocos bloques y since() rápido', () => {
  const log = new OutputLog(256 * 1024);
  for (let i = 0; i < 300000; i++) log.append(Buffer.from([0x61 + (i % 26)]));
  assert.equal(log.total, 300000);
  assert.equal(log.size, 256 * 1024);
  assert.ok(log.blocks.length - log.head <= 20, `bloques: ${log.blocks.length - log.head}`);
  const t0 = process.hrtime.bigint();
  const r = log.since(0);
  const r2 = log.since(log.total - 10);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(r.gap, true);
  assert.equal(r.data.length, 256 * 1024);
  assert.equal(r.from, 300000 - 256 * 1024);
  assert.equal(r2.data.length, 10);
  assert.equal(r2.data.toString(), Buffer.from(Array.from({ length: 10 }, (_, k) => 0x61 + ((299990 + k) % 26))).toString());
  assert.ok(ms < 50, `since tardó ${ms} ms`);
});

test('CR-002: la shell no hereda señales ignoradas (SIGPIPE/SIGXFSZ)', { skip: skip || (process.platform !== 'linux' && 'solo Linux') }, async () => {
  const m = manager({ p: [mkdir('cr002')] });
  const { session } = await m.open({ project: 'p', cols: 80, rows: 24 });
  const c = fakeClient();
  session.addClient(c, 0);
  session.write('grep SigIgn /proc/self/status; yes | head -1; echo PS=$?\n');
  await until(() => /PS=\d+\r/.test(c.out), 4000, 'resultado');
  assert.match(c.out, /SigIgn:\s+0000000000000000/);
  assert.ok(!/Broken pipe/.test(c.out), 'yes no debe quejarse de EPIPE');
});

test('CR-003: el ayudante sale por EOF de stdin aunque tenga 512 KiB de entrada sin leer', { skip }, async () => {
  const { frame } = require('../lib/console');
  const dir = mkdir('cr003');
  const n = 30000 + Math.floor(Math.random() * 9000);
  const h = spawn('python3', ['-I', '-B', HELPER, '/bin/sh', dir, '80', '24'], { stdio: ['pipe', 'pipe', 'pipe', 'pipe'], detached: true, env: { ...process.env, PS1: '' } });
  h.stdout.resume();
  h.stdio[3].resume();
  let exited = false;
  h.on('close', () => { exited = true; });
  h.stdin.on('error', () => {});
  try {
    h.stdin.write(frame('d', Buffer.from(`stty raw -echo; sleep ${n}\n`)));
    await until(() => spawnSync('pgrep', ['-f', `sleep ${n}`], { encoding: 'utf8' }).stdout.trim(), 4000, 'sleep vivo');
    const chunk = Buffer.alloc(64 * 1024, 0x78);
    for (let i = 0; i < 8; i++) h.stdin.write(frame('d', chunk));
    await sleep(500);
    h.stdin.end();
    await until(() => exited, 6000, 'ayudante terminado');
    await until(() => !spawnSync('pgrep', ['-f', `sleep ${n}`], { encoding: 'utf8' }).stdout.trim(), 4000, 'sleep terminado');
  } finally {
    // Si algo falla, no se deja ningún proceso: grupo del ayudante y el sleep marcado.
    try { process.kill(-h.pid, 'SIGKILL'); } catch { /* ya terminó */ }
    for (const pid of spawnSync('pgrep', ['-f', `^sleep ${n}$`], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean)) { try { process.kill(Number(pid), 'SIGKILL'); } catch { /* ya terminó */ } }
  }
});

test('listShells: shells de /etc/shells, una por nombre, la de $SHELL primero, sin rbash ni screen', () => {
  const etc = '# comentario\n/bin/sh\n/bin/bash\n/usr/bin/bash\n/bin/rbash\n/usr/bin/screen\n/no/existe/zsh\nrelativa\n';
  const list = listShells({ SHELL: '/bin/bash' }, { read: () => etc });
  assert.equal(list[0].id, 'bash');
  assert.equal(list[0].default, true);
  assert.deepEqual(list.map((x) => x.id), ['bash', 'sh']);
  assert.equal(list.filter((x) => x.default).length, 1);
  // Sin /etc/shells: al menos la predeterminada.
  assert.deepEqual(listShells({ SHELL: '/bin/sh' }, { read: () => { throw new Error('no'); } }).map((x) => x.id), ['sh']);
});

test('open con shell: solo una de las instaladas y no cambia la de una consola abierta', { skip }, async () => {
  const dir = mkdir('shellpick');
  const shells = () => [{ id: 'sh', path: '/bin/sh', default: true }, { id: 'bash', path: '/bin/bash', default: false }];
  const m = manager({ p: [dir], q: [dir] }, { shells });
  await assert.rejects(m.open({ project: 'p', cols: 80, rows: 24, shell: '/bin/bash' }), (e) => e.status === 400);
  await assert.rejects(m.open({ project: 'p', cols: 80, rows: 24, shell: 'fish' }), (e) => e.status === 400);
  await assert.rejects(m.open({ project: 'p', cols: 80, rows: 24, shell: 7 }), (e) => e.status === 400);
  const { session } = await m.open({ project: 'p', cols: 80, rows: 24, shell: 'bash' });
  assert.equal(session.shell, '/bin/bash');
  assert.equal((await m.open({ project: 'p', cols: 80, rows: 24, shell: 'bash' })).state, 'existing');
  await assert.rejects(m.open({ project: 'p', cols: 80, rows: 24, shell: 'sh' }), (e) => e.status === 409);
  const other = await m.open({ project: 'q', cols: 80, rows: 24 });
  assert.equal(other.session.shell, '/bin/sh');
});
