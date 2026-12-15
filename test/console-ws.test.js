'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { acceptKey, encodeFrame, FrameParser, WsConn, OP } = require('../lib/console-ws');

// Trama de cliente (con máscara).
function clientFrame(opcode, payload, { fin = true, mask = true } = {}) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const n = body.length;
  let head;
  const m = mask ? 0x80 : 0;
  const b0 = (fin ? 0x80 : 0) | opcode;
  if (n < 126) head = Buffer.from([b0, m | n]);
  else if (n < 65536) { head = Buffer.alloc(4); head[0] = b0; head[1] = m | 126; head.writeUInt16BE(n, 2); }
  else { head = Buffer.alloc(10); head[0] = b0; head[1] = m | 127; head.writeBigUInt64BE(BigInt(n), 2); }
  if (!mask) return Buffer.concat([head, body]);
  const key = Buffer.from([1, 2, 3, 4]);
  const out = Buffer.from(body);
  for (let i = 0; i < out.length; i++) out[i] ^= key[i & 3];
  return Buffer.concat([head, key, out]);
}

function parser(over = {}) {
  const ev = { messages: [], pings: [], pongs: [], closes: [], errors: [] };
  const p = new FrameParser({
    maxFrame: over.maxFrame || 1024 * 1024,
    onMessage: (m) => ev.messages.push(m),
    onPing: (d) => ev.pings.push(d),
    onPong: (d) => ev.pongs.push(d),
    onClose: (c) => ev.closes.push(c),
    onError: (c, m) => ev.errors.push([c, m]),
  });
  return { p, ev };
}

test('acceptKey cumple el vector de la RFC 6455', () => {
  assert.equal(acceptKey('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
});

test('tramas de 0, 125, 126, 65535 y 65536 bytes: ida y vuelta', () => {
  for (const n of [0, 125, 126, 65535, 65536]) {
    const data = Buffer.alloc(n, 0x61);
    const enc = encodeFrame(OP.BIN, data);
    // encodeFrame no lleva máscara: se comprueba la cabecera y la carga.
    assert.equal(enc[0], 0x82);
    const off = n < 126 ? 2 : n < 65536 ? 4 : 10;
    assert.equal(enc.length, off + n);
    assert.equal(enc[1] & 0x80, 0);
    const { p, ev } = parser();
    p.push(clientFrame(OP.BIN, data));
    assert.equal(ev.messages.length, 1);
    assert.equal(ev.messages[0].data.length, n);
    assert.ok(ev.messages[0].data.equals(data));
  }
});

test('el parser reensambla una trama partida en trozos de red', () => {
  const { p, ev } = parser();
  const f = clientFrame(OP.TEXT, 'hola mundo');
  for (let i = 0; i < f.length; i++) p.push(f.subarray(i, i + 1));
  assert.equal(ev.messages.length, 1);
  assert.equal(ev.messages[0].data.toString(), 'hola mundo');
});

test('trama sin máscara: error 1002', () => {
  const { p, ev } = parser();
  p.push(clientFrame(OP.TEXT, 'x', { mask: false }));
  assert.equal(ev.errors[0][0], 1002);
  assert.equal(ev.messages.length, 0);
});

test('trama mayor que maxFrame: error 1009 (declarada y real)', () => {
  const a = parser({ maxFrame: 100 });
  a.p.push(clientFrame(OP.TEXT, Buffer.alloc(101, 0x61)));
  assert.equal(a.ev.errors[0][0], 1009);
  const b = parser({ maxFrame: 100 });
  // Solo la cabecera de 64 bits que declara un tamaño enorme: se rechaza sin esperar la carga.
  const head = Buffer.alloc(10); head[0] = 0x81; head[1] = 0x80 | 127; head.writeBigUInt64BE(2n ** 40n, 2);
  b.p.push(head);
  assert.equal(b.ev.errors[0][0], 1009);
});

test('fragmentos de texto se reensamblan; fragmento huérfano es error', () => {
  const { p, ev } = parser();
  p.push(clientFrame(OP.TEXT, 'ab', { fin: false }));
  p.push(clientFrame(OP.CONT, 'cd', { fin: false }));
  p.push(clientFrame(OP.CONT, 'ef', { fin: true }));
  assert.equal(ev.messages.length, 1);
  assert.equal(ev.messages[0].data.toString(), 'abcdef');
  const o = parser();
  o.p.push(clientFrame(OP.CONT, 'zz'));
  assert.equal(o.ev.errors[0][0], 1002);
});

test('ping, pong y cierre', () => {
  const { p, ev } = parser();
  p.push(clientFrame(OP.PING, 'carga'));
  p.push(clientFrame(OP.PONG, 'otra'));
  const close = Buffer.alloc(2); close.writeUInt16BE(1001, 0);
  p.push(clientFrame(OP.CLOSE, close));
  assert.equal(ev.pings[0].toString(), 'carga');
  assert.equal(ev.pongs[0].toString(), 'otra');
  assert.deepEqual(ev.closes, [1001]);
});

test('WsConn: responde ping con pong de la misma carga y rechaza binarios sin manejador (1003)', async () => {
  const input = new PassThrough();
  const written = [];
  const socket = Object.assign(input, {
    destroyed: false,
    write(b) { written.push(Buffer.from(b)); return true; },
    end() {},
    destroy() { this.destroyed = true; },
  });
  let closed = false;
  const texts = [];
  const conn = new WsConn(socket, { onText: (t) => texts.push(t), onClose: () => { closed = true; } });
  input.emit('data', clientFrame(OP.PING, 'xyz'));
  assert.deepEqual([...written[0]], [0x8a, 3, 0x78, 0x79, 0x7a]);
  input.emit('data', clientFrame(OP.TEXT, '{"t":"x"}'));
  assert.deepEqual(texts, ['{"t":"x"}']);
  input.emit('data', clientFrame(OP.BIN, Buffer.from([1])));
  const last = written[written.length - 1];
  assert.equal(last[0], 0x88);
  assert.equal(last.readUInt16BE(2), 1003);
  assert.ok(closed);
  assert.ok(conn.closed);
});

test('CR-006: tras un Close no se procesan más tramas ni en el mismo trozo', () => {
  const input = new PassThrough();
  const written = [];
  const socket = Object.assign(input, { destroyed: false, write(b) { written.push(Buffer.from(b)); return true; }, end() {}, destroy() { this.destroyed = true; } });
  const texts = [];
  let closes = 0;
  const conn = new WsConn(socket, { onText: (t) => texts.push(t), onClose: () => { closes++; } });
  const code = Buffer.alloc(2); code.writeUInt16BE(1000, 0);
  input.emit('data', Buffer.concat([clientFrame(OP.CLOSE, code), clientFrame(OP.TEXT, '{"t":"in","d":"tras-close"}')]));
  assert.deepEqual(texts, []);
  assert.equal(closes, 1);
  assert.ok(conn.closed);
  input.emit('data', clientFrame(OP.TEXT, 'otro'));
  assert.deepEqual(texts, []);
  assert.equal(input.listenerCount('data'), 0);
});

test('Close con código reservado o carga de 1 byte es error de protocolo (1002)', () => {
  for (const payload of [Buffer.from([0x03]), Buffer.from([0x03, 0xee]), Buffer.from([0x03, 0xf6]), Buffer.from([0, 0])]) {
    const { p, ev } = parser();
    p.push(clientFrame(OP.CLOSE, payload));
    assert.equal(ev.errors[0] && ev.errors[0][0], 1002, [...payload].join(','));
    assert.deepEqual(ev.closes, []);
  }
  const { p, ev } = parser();
  const ok = Buffer.alloc(2); ok.writeUInt16BE(3001, 0);
  p.push(clientFrame(OP.CLOSE, ok));
  assert.deepEqual(ev.closes, [3001]);
});

test('una trama grande que llega en trozos pequeños se junta una sola vez (sin coste cuadrático)', () => {
  const { p, ev } = parser();
  const data = Buffer.alloc(1024 * 1024 - 1, 0x61);
  const f = clientFrame(OP.BIN, data);
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < f.length; i += 100) p.push(f.subarray(i, i + 100));
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(ev.messages.length, 1);
  assert.equal(ev.messages[0].data.length, data.length);
  assert.ok(ms < 1500, `tardó ${ms} ms`);
});
