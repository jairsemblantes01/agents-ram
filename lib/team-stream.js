// Relevo en tiempo real del hub: una sola conexión Server-Sent Events con el hub
// (GET /api/stream, con la clave de team.json) que la vista local reparte a sus
// propios oyentes (la ventana y el icono de la barra). La clave nunca sale del
// PC hacia el navegador. Se conecta mientras haya oyentes y se reconecta sola.
const { EventEmitter } = require('events');

const IDLE_MS = 70 * 1000; // el hub manda un ping cada 25 s: sin nada en 70 s, se reconecta

class Relay extends EventEmitter {
  constructor(readConfig) {
    super();
    this.readConfig = readConfig;
    this.listeners_ = 0;
    this.status = 'off';
    this.abort = null;
    this.timer = null;
    this.backoff = 5000;
  }

  setStatus(status, detail = '') {
    if (this.status === status) return;
    this.status = status;
    this.emit('msg', { type: 'status', data: { status, detail } });
  }

  add() {
    this.listeners_ += 1;
    if (this.listeners_ === 1) this.connect();
  }

  remove() {
    this.listeners_ = Math.max(0, this.listeners_ - 1);
    if (!this.listeners_) this.stop();
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.abort) this.abort.abort();
    this.abort = null;
    this.setStatus('off');
  }

  retry(ms) {
    clearTimeout(this.timer);
    if (!this.listeners_) return;
    this.timer = setTimeout(() => this.connect(), ms);
  }

  async connect() {
    if (this.abort || !this.listeners_) return;
    const cfg = this.readConfig();
    // Novedades para todos (el hub filtra por proyecto); presencia, solo el
    // administrador. Sin equipo se vuelve a mirar luego.
    if (!cfg) { this.setStatus('off'); return this.retry(30000); }
    const ctrl = new AbortController();
    this.abort = ctrl;
    let last = Date.now();
    const watchdog = setInterval(() => { if (Date.now() - last > IDLE_MS) ctrl.abort(); }, 10000);
    try {
      const res = await fetch(`${cfg.hub}/api/stream`, {
        headers: { Authorization: `Bearer ${cfg.token}`, Accept: 'text/event-stream' }, signal: ctrl.signal, redirect: 'error',
      });
      // Hub sin actualizar: el tiempo real aún es solo del administrador. Se
      // vuelve a probar cada 10 minutos, sin marcarlo como caído.
      if (res.status === 403 && cfg.role !== 'admin') { this.setStatus('off'); this.backoff = 5000; return this.retry(600000); }
      if (!res.ok) throw new Error(`El hub respondió ${res.status}`);
      this.setStatus('live');
      this.backoff = 5000;
      const dec = new TextDecoder();
      let buf = '';
      for await (const chunk of res.body) {
        last = Date.now();
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          let type = 'message';
          const data = [];
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) type = line.slice(6).trim();
            else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
          }
          if (!data.length || type === 'hello') continue;
          try { this.emit('msg', { type, data: JSON.parse(data.join('\n')) }); } catch { /* bloque dañado */ }
        }
      }
      throw new Error('El hub cerró la conexión');
    } catch (e) {
      if (!this.listeners_) return;
      this.setStatus('offline', e.cause?.code || e.message);
      this.retry(this.backoff);
      this.backoff = Math.min(this.backoff * 2, 60000);
    } finally {
      clearInterval(watchdog);
      if (this.abort === ctrl) this.abort = null;
    }
    return undefined;
  }
}

module.exports = { Relay };
