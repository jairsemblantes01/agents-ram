'use strict';
// Seguridad y rutas de la pestaña «Consola»: Host, Origin, token, UID del par, tickets de un solo
// uso, auditoría con límite y el WebSocket. La lógica de sesiones está en console.js.
const fs = require('fs');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { ConsoleError } = require('./console');
const { validKey, handshakeResponse, WsConn } = require('./console-ws');

const MAX_BODY = 4096;
const REJECTS_PER_MINUTE = 30;

const hex4 = (p) => p.toString(16).toUpperCase().padStart(4, '0');

// /proc/net/tcp (Linux): uid de la conexión cuyo extremo local es el puerto del cliente y el
// remoto el del visor, ambos en 127.0.0.1. null si no aparece.
// Solo Linux con direcciones little-endian (x86/arm). Solo filas ESTABLISHED (st = 01).
function parseProcNetTcp(text, clientPort, serverPort) {
  const want = `0100007F:${hex4(clientPort)}`;
  const srv = `0100007F:${hex4(serverPort)}`;
  for (const line of String(text).split('\n').slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f.length > 7 && f[1] === want && f[2] === srv && f[3] === '01') {
      const uid = Number(f[7]);
      return Number.isInteger(uid) ? uid : null;
    }
  }
  return null;
}

// Salida de `lsof -F pun` (macOS): uid del proceso con el socket cliente->visor. null si no aparece.
function parseLsof(out, clientPort, serverPort) {
  const name = `127.0.0.1:${clientPort}->127.0.0.1:${serverPort}`;
  let uid = null;
  for (const line of String(out).split('\n')) {
    const tag = line[0];
    const val = line.slice(1);
    if (tag === 'p') uid = null;
    else if (tag === 'u') uid = Number(val);
    else if (tag === 'n' && val === name && Number.isInteger(uid)) return uid;
  }
  return null;
}

function defaultPeerUid(socket) {
  const clientPort = socket.remotePort;
  const serverPort = socket.localPort;
  if (!clientPort || !serverPort || socket.remoteAddress !== '127.0.0.1') return Promise.resolve(null);
  if (process.platform === 'linux') {
    try { return Promise.resolve(parseProcNetTcp(fs.readFileSync('/proc/net/tcp', 'utf8'), clientPort, serverPort)); } catch { return Promise.resolve(null); }
  }
  if (process.platform === 'darwin') {
    return new Promise((resolve) => {
      execFile('lsof', ['-nP', `-iTCP@127.0.0.1:${clientPort}`, '-sTCP:ESTABLISHED', '-F', 'pun'], { timeout: 2000 }, (err, out) => {
        resolve(err ? null : parseLsof(out, clientPort, serverPort));
      });
    });
  }
  return Promise.resolve(null);
}

function createConsoleHttp({ port, localHosts, manager, log = console.log, getPeerUid = defaultPeerUid, myUid = typeof process.getuid === 'function' ? process.getuid() : -1 }) {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenBuf = Buffer.from(token);
  const tickets = new Map(); // ticket -> { id, from, exp }
  const limits = manager.limits;

  // --- Auditoría ----------------------------------------------------------------------------
  let windowStart = Date.now();
  let rejects = 0;
  let omitted = 0;
  let flushTimer = null;
  const q = (v) => JSON.stringify(String(v).slice(0, 60));
  const line = (action, fields) => `[consola] ${new Date().toISOString()} ${action}${Object.entries(fields || {})
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => ` ${k}=${k === 'proyecto' ? q(v) : String(v).slice(0, 120).replace(/[^\w.:-]/g, '_')}`).join('')}`;
  function flushOmitted() {
    clearTimeout(flushTimer);
    flushTimer = null;
    if (omitted) { log(`[consola] ${new Date().toISOString()} ${omitted} rechazos más omitidos`); omitted = 0; }
  }
  function reject(motivo, extra) {
    const now = Date.now();
    if (now - windowStart > 60000) { flushOmitted(); windowStart = now; rejects = 0; }
    rejects++;
    if (rejects > REJECTS_PER_MINUTE) {
      omitted++;
      if (!flushTimer) { flushTimer = setTimeout(flushOmitted, 60000); flushTimer.unref(); }
      return;
    }
    log(line('rechazo', { motivo, ...extra }));
  }
  manager.audit = (action, f) => {
    log(line(action, {
      proyecto: f.project, id: f.id && String(f.id).slice(0, 8), pid: f.pid,
      codigo: f.code, senal: f.signal, motivo: f.reason,
    }));
  };

  // --- Comprobaciones comunes -----------------------------------------------------------------
  async function precheck(req) {
    if (!localHosts.has(req.headers.host)) return 'host';
    let uid = null;
    try { uid = await getPeerUid(req.socket); } catch { uid = null; }
    if (uid === null) return 'peer-unknown';
    if (uid !== myUid) return 'peer';
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return 'fetch-site';
    return null;
  }
  const originOk = (req) => req.headers.origin === `http://${req.headers.host}`;
  function tokenOk(req) {
    const t = req.headers['x-console-token'];
    if (typeof t !== 'string') return false;
    const b = Buffer.from(t);
    return b.length === tokenBuf.length && crypto.timingSafeEqual(b, tokenBuf);
  }

  function json(res, status, data) {
    const body = JSON.stringify(data);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
  }
  const deny = (res, motivo, extra) => { reject(motivo, extra); json(res, 403, { error: 'No autorizado' }); };

  function readBody(req) {
    return new Promise((resolve, reject2) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) { reject2(new ConsoleError(413, 'Cuerpo demasiado grande')); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {}); } catch { reject2(new ConsoleError(400, 'JSON no válido')); }
      });
      req.on('error', reject2);
    });
  }

  // --- Tickets ----------------------------------------------------------------------------------
  function issueTicket(id, from) {
    const now = Date.now();
    for (const [k, v] of tickets) if (v.exp < now) tickets.delete(k);
    const t = crypto.randomBytes(24).toString('hex');
    tickets.set(t, { id, from, exp: now + limits.ticketTtlMs });
    return t;
  }
  function takeTicket(t) {
    if (typeof t !== 'string') return null;
    const v = tickets.get(t);
    if (!v) return null;
    tickets.delete(t);
    return v.exp >= Date.now() ? v : null;
  }

  // --- Rutas ----------------------------------------------------------------------------------------
  function infoOf(url) {
    const av = manager.availability();
    const out = {
      available: av.ok, reason: av.reason, token: av.ok ? token : null, platform: process.platform,
      shells: av.ok ? manager.shells().map(({ id, path: p, default: d }) => ({ id, path: p, default: d })) : [],
      limits: { maxSessions: limits.maxSessions }, sessions: av.ok ? manager.list().map((s) => ({ id: s.id, project: s.project, state: s.state, ageMs: s.ageMs, clients: s.clients })) : [],
    };
    const project = url.searchParams.get('project');
    if (project !== null && av.ok) {
      const roots = manager.rootsInfo(project);
      if (!roots) return { status: 404, body: { error: 'Proyecto no encontrado' } };
      const s = manager.byProject(project);
      out.project = {
        roots,
        session: s ? { id: s.id, root: s.root, cwd: s.cwd, shell: s.shell, state: s.state, startedAt: s.startedAt, clients: s.clients.size, exit: s.exit } : null,
      };
    }
    return { status: 200, body: out };
  }

  async function handle(req, res, url) {
    const route = url.pathname.slice('/api/console/'.length);
    if (req.method === 'GET' && route === 'info' && localHosts.has(req.headers.host)) {
      const av0 = manager.availability();
      if (!av0.ok) return json(res, 200, { available: false, reason: av0.reason, token: null, platform: process.platform, limits: { maxSessions: limits.maxSessions }, sessions: [] });
    }
    const bad = await precheck(req);
    if (bad === 'peer-unknown' && req.method === 'GET' && route === 'info') {
      // No se puede comprobar el usuario de la conexión (macOS sin lsof, Windows...): se explica.
      reject('peer', { ruta: url.pathname });
      const av = manager.availability();
      const reason = av.ok ? 'La consola no está disponible en este sistema: no se puede comprobar el usuario de la conexión' : av.reason;
      return json(res, 200, { available: false, reason, token: null, platform: process.platform, limits: { maxSessions: limits.maxSessions }, sessions: [] });
    }
    if (bad) return deny(res, bad === 'peer-unknown' ? 'peer' : bad, { ruta: url.pathname });
    if (req.method === 'GET' && route === 'info') {
      const r = infoOf(url);
      return json(res, r.status, r.body);
    }
    if (req.method !== 'POST' || !['open', 'attach', 'close'].includes(route)) return json(res, 404, { error: 'No encontrado' });
    if (!originOk(req)) return deny(res, 'origin', { ruta: url.pathname });
    if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) return deny(res, 'content-type', { ruta: url.pathname });
    if (!tokenOk(req)) return deny(res, 'token', { ruta: url.pathname });
    let body;
    try { body = await readBody(req); } catch (e) { return json(res, e.status || 400, { error: e.message }); }

    try {
      if (route === 'open') {
        const { session, state } = await manager.open({
          project: body.project, rootIndex: body.root, cols: body.cols, rows: body.rows, shell: body.shell,
        });
        return json(res, 200, {
          id: session.id, project: session.project, root: session.root, cwd: session.cwd, shell: session.shell,
          cols: session.cols, rows: session.rows, state, ticket: issueTicket(session.id, 0),
        });
      }
      if (route === 'attach') {
        const s = typeof body.id === 'string' ? manager.get(body.id) : null;
        if (!s || s.state === 'ended') return json(res, 410, { ended: true, exit: s ? s.exit : null });
        const from = Number.isInteger(body.from) && body.from >= 0 ? body.from : 0;
        return json(res, 200, { ticket: issueTicket(s.id, from) });
      }
      await manager.close(typeof body.id === 'string' ? body.id : '', 'user');
      return json(res, 200, { ok: true });
    } catch (e) {
      if (e instanceof ConsoleError) {
        if (e.status === 429) reject('limit', { proyecto: body.project });
        else if (e.status === 409) reject('root', { proyecto: body.project });
        else if (e.status === 503) reject('unavailable');
        return json(res, e.status, { error: e.message, ...e.extra });
      }
      return json(res, 500, { error: 'Error interno de la consola' });
    }
  }

  function refuse(socket, code, text) {
    try { socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); } catch { /* socket cerrado */ }
    socket.destroy();
  }

  async function upgrade(req, socket, head) {
    socket.pause();
    socket.on('error', () => {});
    const url = new URL(req.url, `http://localhost:${port}`);
    if (url.pathname !== '/api/console/ws') return refuse(socket, 404, 'Not Found');
    const ticket = takeTicket(url.searchParams.get('ticket'));
    const bad = await precheck(req);
    if (bad) { reject(bad === 'peer-unknown' ? 'peer' : bad, { ruta: 'ws' }); return refuse(socket, 403, 'Forbidden'); }
    if (!originOk(req)) { reject('origin', { ruta: 'ws' }); return refuse(socket, 403, 'Forbidden'); }
    if (!ticket) { reject('ticket', { ruta: 'ws' }); return refuse(socket, 403, 'Forbidden'); }
    const key = req.headers['sec-websocket-key'];
    if (req.headers['sec-websocket-version'] !== '13' || !validKey(key) || String(req.headers.upgrade).toLowerCase() !== 'websocket') return refuse(socket, 400, 'Bad Request');
    const session = manager.get(ticket.id);
    if (!session || session.state === 'ended') return refuse(socket, 410, 'Gone');
    if (session.clients.size >= limits.maxClientsPerSession) { reject('limit', { ruta: 'ws' }); return refuse(socket, 429, 'Too Many Requests'); }

    socket.write(handshakeResponse(key));
    let client = null;
    const conn = new WsConn(socket, {
      maxFrame: limits.maxWsFrame,
      onText: (text) => {
        let m;
        try { m = JSON.parse(text); } catch { return; }
        if (!m || typeof m !== 'object' || !client || conn.closed) return;
        if (m.t === 'in' && typeof m.d === 'string') {
          if (Buffer.byteLength(m.d) > limits.maxInputMsg) { conn.close(1009, 'mensaje demasiado grande'); return; }
          session.write(m.d);
        } else if (m.t === 'size') session.resize(m.cols, m.rows);
        else if (m.t === 'pause') client.paused = true;
        else if (m.t === 'resume') { client.paused = false; session.pump(client); }
      },
      onClose: () => { if (client) session.removeClient(client); },
    });
    client = session.addClient(conn, ticket.from);
    if (head && head.length) conn.parser.push(head);
    socket.resume();
  }

  // Host ajeno en una ruta de la consola: se audita (el visor lo rechaza antes de llegar aquí).
  const auditHost = (ruta, host) => reject('host', { ruta, host: String(host || '').slice(0, 40) });

  return { auditHost, handle, upgrade, precheck, issueTicket, takeTicket, ticketCount: () => tickets.size };
}

module.exports = { createConsoleHttp, parseProcNetTcp, parseLsof, defaultPeerUid };
