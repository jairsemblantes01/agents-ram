'use strict';
// WebSocket servidor mínimo (RFC 6455) para la pestaña «Consola». Sin lógica de consola.
const crypto = require('crypto');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const OP = { CONT: 0x0, TEXT: 0x1, BIN: 0x2, CLOSE: 0x8, PING: 0x9, PONG: 0xa };

function acceptKey(key) {
  return crypto.createHash('sha1').update(String(key) + GUID).digest('base64');
}

function validKey(key) {
  if (typeof key !== 'string') return false;
  try { return Buffer.from(key, 'base64').length === 16; } catch { return false; }
}

// Respuesta 101 lista para escribir en el socket.
function handshakeResponse(key) {
  return 'HTTP/1.1 101 Switching Protocols\r\n'
    + 'Upgrade: websocket\r\n'
    + 'Connection: Upgrade\r\n'
    + `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`;
}

// Trama de servidor (sin máscara).
function encodeFrame(opcode, payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || '');
  const n = body.length;
  let head;
  if (n < 126) head = Buffer.from([0x80 | opcode, n]);
  else if (n < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = 126; head.writeUInt16BE(n, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([head, body]);
}

function closePayload(code, reason) {
  const r = Buffer.from(reason || '');
  const b = Buffer.alloc(2 + r.length);
  b.writeUInt16BE(code, 0);
  r.copy(b, 2);
  return b;
}

// Parser de tramas de cliente. Llama a onMessage({opcode,data}), onPing(data), onPong(data),
// onClose(code) y onError(code, motivo) (1002 protocolo, 1009 demasiado grande).
class FrameParser {
  constructor({ maxFrame = 1024 * 1024, onMessage, onPing, onPong, onClose, onError }) {
    this.maxFrame = maxFrame;
    this.cb = { onMessage, onPing, onPong, onClose, onError };
    this.buf = Buffer.alloc(0);
    this.pending = []; // trozos aún sin juntar mientras llega una trama grande
    this.pendingLen = 0;
    this.need = 0; // bytes que hacen falta para completar la trama en curso
    this.frag = null; // { opcode, parts, size }
    this.dead = false;
  }

  fail(code, msg) {
    this.dead = true;
    this.buf = Buffer.alloc(0);
    this.pending = [];
    this.cb.onError(code, msg);
  }

  push(chunk) {
    if (this.dead) return;
    this.pending.push(chunk);
    this.pendingLen += chunk.length;
    if (this.buf.length + this.pendingLen < this.need) return;
    this.buf = Buffer.concat([this.buf, ...this.pending]);
    this.pending = [];
    this.pendingLen = 0;
    this.need = 0;
    while (!this.dead && this.step()) { /* consume */ }
  }

  step() {
    const b = this.buf;
    if (b.length < 2) return false;
    const fin = (b[0] & 0x80) !== 0;
    const rsv = b[0] & 0x70;
    const opcode = b[0] & 0x0f;
    const masked = (b[1] & 0x80) !== 0;
    let len = b[1] & 0x7f;
    let off = 2;
    if (rsv) { this.fail(1002, 'rsv'); return false; }
    if (!masked) { this.fail(1002, 'sin máscara'); return false; }
    if (len === 126) {
      if (b.length < 4) return false;
      len = b.readUInt16BE(2); off = 4;
    } else if (len === 127) {
      if (b.length < 10) return false;
      const big = b.readBigUInt64BE(2);
      if (big > BigInt(this.maxFrame)) { this.fail(1009, 'demasiado grande'); return false; }
      len = Number(big); off = 10;
    }
    if (len > this.maxFrame) { this.fail(1009, 'demasiado grande'); return false; }
    const isControl = opcode >= 0x8;
    if (isControl && (!fin || len > 125)) { this.fail(1002, 'control inválido'); return false; }
    if (b.length < off + 4 + len) { this.need = off + 4 + len; return false; }
    const mask = b.subarray(off, off + 4);
    const data = Buffer.from(b.subarray(off + 4, off + 4 + len));
    for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
    this.buf = b.subarray(off + 4 + len);

    if (isControl) {
      if (opcode === OP.PING) this.cb.onPing(data);
      else if (opcode === OP.PONG) this.cb.onPong(data);
      else if (opcode === OP.CLOSE) {
        if (data.length === 1) { this.fail(1002, 'cierre inválido'); return false; }
        const code = data.length >= 2 ? data.readUInt16BE(0) : 1005;
        const valid = code === 1005 || (code >= 1000 && code <= 1011 && ![1004, 1005, 1006].includes(code)) || (code >= 3000 && code <= 4999);
        if (!valid) { this.fail(1002, 'código de cierre reservado'); return false; }
        this.cb.onClose(code);
      }
      else { this.fail(1002, 'opcode'); return false; }
      return true;
    }
    if (opcode === OP.CONT) {
      if (!this.frag) { this.fail(1002, 'continuación sin inicio'); return false; }
      this.frag.size += data.length;
      if (this.frag.size > this.maxFrame) { this.fail(1009, 'demasiado grande'); return false; }
      this.frag.parts.push(data);
      if (fin) {
        const f = this.frag;
        this.frag = null;
        this.cb.onMessage({ opcode: f.opcode, data: Buffer.concat(f.parts) });
      }
      return true;
    }
    if (opcode !== OP.TEXT && opcode !== OP.BIN) { this.fail(1002, 'opcode'); return false; }
    if (this.frag) { this.fail(1002, 'fragmento pendiente'); return false; }
    if (fin) this.cb.onMessage({ opcode, data });
    else this.frag = { opcode, parts: [data], size: data.length };
    return true;
  }
}

// Conexión sobre un socket ya "upgradeado". Latidos: ping cada pingMs; sin pong en deadMs, se cierra.
class WsConn {
  constructor(socket, { maxFrame, pingMs = 30000, deadMs = 75000, onText, onBinary, onClose } = {}) {
    this.socket = socket;
    this.closed = false;
    this.lastSeen = Date.now();
    this.onClose = onClose || (() => {});
    this.parser = new FrameParser({
      maxFrame,
      onMessage: ({ opcode, data }) => {
        this.lastSeen = Date.now();
        if (opcode === OP.TEXT) { if (onText) onText(data.toString('utf8')); }
        else if (onBinary) onBinary(data);
        else this.close(1003, 'binario no admitido');
      },
      onPing: (d) => { this.lastSeen = Date.now(); this.sendRaw(encodeFrame(OP.PONG, d)); },
      onPong: () => { this.lastSeen = Date.now(); },
      onClose: (code) => { this.close(code === 1005 ? 1000 : code, ''); },
      onError: (code, msg) => this.close(code, msg),
    });
    this.onData = (c) => this.parser.push(c);
    socket.on('data', this.onData);
    socket.on('close', () => this.finish());
    socket.on('error', () => this.finish());
    this.timer = setInterval(() => {
      if (Date.now() - this.lastSeen > deadMs) { this.finish(); socket.destroy(); return; }
      this.sendRaw(encodeFrame(OP.PING, Buffer.alloc(0)));
    }, pingMs);
    this.timer.unref();
  }

  sendRaw(buf) {
    if (this.closed || this.socket.destroyed) return false;
    return this.socket.write(buf);
  }

  sendText(s) { return this.sendRaw(encodeFrame(OP.TEXT, Buffer.from(s))); }
  sendBinary(buf) { return this.sendRaw(encodeFrame(OP.BIN, buf)); }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    try { this.socket.write(encodeFrame(OP.CLOSE, closePayload(code, reason))); } catch { /* ya cerrado */ }
    this.finish();
    this.socket.end();
    const t = setTimeout(() => this.socket.destroy(), 1000);
    t.unref();
  }

  finish() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    // Tras un Close no se procesa nada más (RFC 6455 §5.5.1).
    this.parser.dead = true;
    this.socket.off('data', this.onData);
    this.onClose();
  }
}

module.exports = { OP, acceptKey, validKey, handshakeResponse, encodeFrame, closePayload, FrameParser, WsConn };
