// Pestaña «Consola» de un proyecto: terminal real (xterm.js) conectada por WebSocket a una shell
// del PC, abierta en la carpeta del proyecto. Ver lib/console*.js. Una sesión por proyecto: la
// instancia de xterm y el WebSocket siguen vivos al cambiar de pestaña o de proyecto.
(() => {
  const panel = document.getElementById('tag-console');
  if (!panel) return;

  const PAUSE_AT = 512 * 1024;
  const RESUME_AT = 128 * 1024;
  const CHUNK = 32 * 1024;
  const RETRY_MS = [500, 1000, 2000];
  const CLOSED_TEXT = {
    user: 'Consola cerrada.',
    idle: 'Consola cerrada por inactividad.',
    project: 'Consola cerrada: el proyecto se eliminó, se renombró o perdió su carpeta.',
    shutdown: 'Se perdió la conexión: el visor se detuvo.',
    replaced: 'Consola reemplazada.',
  };

  const narrowQuery = window.matchMedia('(max-width: 480px)');
  const entries = new Map(); // proyecto -> entrada
  let active = null;
  let token = null;
  let libPromise = null;

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  async function api(method, path, body) {
    const headers = {};
    if (method !== 'GET') {
      headers['Content-Type'] = 'application/json';
      headers['X-Console-Token'] = token || '';
    }
    let res;
    try {
      res = await fetch(path, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
    } catch {
      const err = new Error('Sin conexión con el visor');
      err.status = 0;
      throw err;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Error ${res.status}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error(`No se pudo cargar ${src}`));
      document.head.appendChild(s);
    });
  }

  // El emulador pesa unos 490 KB: solo se descarga la primera vez que se abre una consola.
  function loadLib() {
    if (!libPromise) {
      libPromise = (async () => {
        const css = document.createElement('link');
        css.rel = 'stylesheet';
        css.href = '/vendor/xterm/xterm.css';
        document.head.appendChild(css);
        await loadScript('/vendor/xterm/xterm.js');
        await loadScript('/vendor/xterm/addon-fit.js');
      })();
      libPromise.catch(() => { libPromise = null; });
    }
    return libPromise;
  }

  // Paleta ANSI del tema claro (PLAN-004 §5.7). En oscuro no se envía: xterm conserva sus colores.
  const LIGHT_ANSI = {
    black: '#25272b',
    red: '#c4314b',
    green: '#2f7d32',
    yellow: '#8a6100',
    blue: '#1f5fbf',
    magenta: '#8e44ad',
    cyan: '#0e7c86',
    white: '#6b6f77',
    brightBlack: '#777b83',
    brightRed: '#d9455f',
    brightGreen: '#3c8f40',
    brightYellow: '#9a6c00',
    brightBlue: '#1677d2',
    brightMagenta: '#9b51c0',
    brightCyan: '#0f8c96',
    brightWhite: '#4a4d53',
  };

  function theme() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n, d) => cs.getPropertyValue(n).trim() || d;
    const base = {
      background: v('--term-bg', '#0f1115'),
      foreground: v('--term-fg', '#e6e8ec'),
      cursor: v('--term-cursor', '#6ea8fe'),
      selectionBackground: v('--term-sel', 'rgba(110,168,254,.35)'),
    };
    if (document.documentElement.dataset.theme !== 'light') return base;
    return { ...base, ...LIGHT_ANSI };
  }

  document.addEventListener('agents-ram:theme', () => {
    for (const e of entries.values()) if (e.term) e.term.options.theme = theme();
  });

  // --- Entrada de un proyecto ------------------------------------------------------------------

  function makeEntry(project) {
    const box = el('div', 'console-box');
    box.hidden = true;
    const bar = el('div', 'console-bar');
    const path = el('span', 'console-path');
    const shell = el('span', 'console-shell');
    const status = el('span', 'console-status');
    status.setAttribute('role', 'status');
    const actions = el('span', 'console-actions');
    const reopen = el('button', 'tag-act', 'Abrir de nuevo');
    reopen.type = 'button';
    reopen.hidden = true;
    const close = el('button', 'tag-act danger', 'Cerrar consola');
    close.type = 'button';
    close.hidden = true;
    const shellSel = el('select', 'console-shell-select');
    shellSel.setAttribute('aria-label', 'Shell de la consola');
    shellSel.title = 'Con qué shell trabajar en esta consola';
    shellSel.hidden = true;
    actions.append(shellSel, reopen, close);
    bar.append(path, shell, status, actions);
    const note = el('p', 'console-note', 'Las consolas se cierran al reiniciar o parar el visor. Ctrl+Alt+E (o Ctrl+Shift+E) devuelve el foco a las pestañas.');
    const narrow = el('p', 'console-narrow', 'Una terminal sin teclado físico es poco práctica.');
    narrow.hidden = !narrowQuery.matches;
    const msgBox = el('div', 'console-msg');
    msgBox.hidden = true;
    const host = el('div', 'console-term');
    host.hidden = true;
    box.append(bar, note, narrow, msgBox, host);
    panel.appendChild(box);
    const e = {
      project, box, path, shell, status, reopen, close, msgBox, host, narrow, shellSel,
      term: null, fit: null, ws: null, id: null, received: 0, pending: 0, paused: false,
      state: 'idle', retries: 0, retryTimer: null, resizeTimer: null, armTimer: null, ro: null, token: 0,
    };
    narrowQuery.addEventListener('change', () => { narrow.hidden = !narrowQuery.matches; });
    reopen.addEventListener('click', () => { dispose(e, false); start(e, { reopen: true }); });
    shellSel.addEventListener('change', () => switchShell(e, shellSel.value));
    close.addEventListener('click', () => onClose(e));
    return e;
  }

  function setStatus(e, text, kind) {
    e.status.textContent = text;
    e.status.dataset.kind = kind || '';
  }

  function message(e, nodes) {
    e.msgBox.replaceChildren(...[].concat(nodes));
    e.msgBox.hidden = false;
    e.host.hidden = true;
  }

  function showTerm(e) {
    e.msgBox.hidden = true;
    e.host.hidden = false;
  }

  function button(label, fn, cls) {
    const b = el('button', cls || 'primary', label);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  }

  function endState(e, state, text, { reopen = true, kind = 'bad' } = {}) {
    e.state = state;
    setStatus(e, text, kind);
    e.close.hidden = true;
    e.reopen.hidden = !reopen;
  }

  // Libera xterm y el WebSocket de una entrada (sin avisar al servidor).
  function dispose(e, removeBox) {
    clearTimeout(e.retryTimer);
    clearTimeout(e.armTimer);
    e.token += 1;
    if (e.ws) { e.ws.onclose = null; e.ws.onmessage = null; try { e.ws.close(); } catch { /* ya cerrado */ } }
    e.ws = null;
    if (e.ro) { e.ro.disconnect(); e.ro = null; }
    if (e.term) { try { e.term.dispose(); } catch { /* ya liberado */ } }
    e.term = null;
    e.fit = null;
    e.host.replaceChildren();
    e.id = null;
    e.received = 0;
    e.pending = 0;
    e.paused = false;
    e.retries = 0;
    if (removeBox) { e.box.remove(); entries.delete(e.project); }
  }

  // --- Arranque -----------------------------------------------------------------------------------

  // Mensaje de error comprensible: qué pasó y qué hacer.
  const RESTART = 'systemctl --user restart agents-ram-viewer';
  function showError(e, err) {
    const st = err && err.status;
    let title = 'No se pudo abrir';
    const parts = [];
    if (st === 404) {
      title = 'Visor desactualizado';
      parts.push(el('p', 'lib-msg bad', 'El visor que está corriendo es una versión anterior y no tiene la consola. La página es nueva, pero el servidor sigue con el código viejo.'));
      parts.push(el('p', 'lib-hint', 'Reinícialo y recarga esta página:'));
      parts.push(el('code', 'console-cmd', RESTART));
    } else if (st === 0) {
      title = 'Visor apagado';
      parts.push(el('p', 'lib-msg bad', 'No hay respuesta del visor: está detenido o se está reiniciando.'));
      parts.push(el('p', 'lib-hint', 'Espera unos segundos y pulsa «Abrir de nuevo». Si sigue igual, arráncalo con:'));
      parts.push(el('code', 'console-cmd', RESTART));
    } else if (st === 403) {
      title = 'Acceso rechazado';
      parts.push(el('p', 'lib-msg bad', `El visor rechazó la petición: ${err.message}.`));
      parts.push(el('p', 'lib-hint', 'Recarga la página (el visor pudo reiniciarse y cambiar su clave). Si sigue igual, abre el visor desde http://localhost:4317 en este mismo PC.'));
    } else if (st === 429 || st === 409) {
      title = 'No se pudo abrir';
      parts.push(el('p', 'lib-msg bad', err.message));
    } else if (st >= 500) {
      title = 'Error del visor';
      parts.push(el('p', 'lib-msg bad', `El visor tuvo un error interno: ${err.message}.`));
      parts.push(el('p', 'lib-hint', 'Pulsa «Abrir de nuevo». Si se repite, mira el registro con: journalctl --user -u agents-ram-viewer -n 50'));
    } else {
      parts.push(el('p', 'lib-msg bad', (err && err.message) || 'Error desconocido'));
    }
    endState(e, 'error', title);
    message(e, parts);
  }

  async function start(e, { reopen = false } = {}) {
    const my = ++e.token;
    e.state = 'loading';
    e.close.hidden = true;
    e.reopen.hidden = true;
    e.path.textContent = '';
    e.shell.textContent = '';
    setStatus(e, 'Conectando…');
    message(e, el('p', 'lib-hint', 'Conectando…'));
    try {
      const info = await api('GET', `/api/console/info?project=${encodeURIComponent(e.project)}`);
      if (e.token !== my) return;
      token = info.token;
      fillShells(e, info.shells || [], info.project && info.project.session);
      if (!info.available) { endState(e, 'unavailable', 'No disponible', { reopen: false }); message(e, el('p', 'lib-msg bad', info.reason)); return; }
      const roots = (info.project && info.project.roots) || [];
      const found = info.project && info.project.session;
      // «Abrir de nuevo» salta la sesión terminada: el servidor la reemplaza por una nueva.
      const session = found && found.state === 'ended' && reopen ? null : found;
      if (session && session.state === 'ended') {
        const c = session.exit && session.exit.code !== null && session.exit.code !== undefined ? ` (código ${session.exit.code})` : '';
        endState(e, 'ended', `Sesión terminada${c}`);
        message(e, el('p', 'lib-hint', 'La shell de este proyecto terminó. Pulsa «Abrir de nuevo» para una nueva.'));
        return;
      }
      const existing = roots.filter((r) => r.exists);
      if (!session && !existing.length) {
        endState(e, 'noroots', 'Sin carpeta', { reopen: false });
        const list = el('ul', 'console-roots');
        for (const r of roots) list.appendChild(el('li', '', r.path));
        message(e, [
          el('p', 'lib-msg bad', 'Ninguna carpeta de este proyecto existe en este PC. Se esperaban:'), list,
          button('Ir a Carpetas', () => document.querySelector('#tag-tabs [data-ptab="folders"]').click(), 'tag-act'),
        ]);
        return;
      }
      if (!session && existing.length > 1) { chooser(e, existing, my); return; }
      await open(e, my, null);
    } catch (err) {
      if (e.token !== my) return;
      showError(e, err);
    }
  }

  // Selector de shell: las instaladas en este PC. La elección se recuerda en este navegador.
  const SHELL_KEY = 'agents-ram.console.shell';
  const savedShell = () => { try { return localStorage.getItem(SHELL_KEY); } catch { return null; } };
  function fillShells(e, shells, session) {
    e.shellSel.replaceChildren(...shells.map((x) => {
      const o = el('option', '', x.default ? `${x.id} (predeterminada)` : x.id);
      o.value = x.id;
      o.title = x.path;
      return o;
    }));
    e.shellSel.hidden = shells.length < 2;
    const live = session && session.state !== 'ended' ? shells.find((x) => x.path === session.shell) : null;
    const saved = shells.find((x) => x.id === savedShell());
    const pick = live || saved || shells.find((x) => x.default) || shells[0];
    if (pick) e.shellSel.value = pick.id;
  }

  // Cambiar de shell cierra la consola de este proyecto y abre una nueva con la elegida.
  async function switchShell(e, id) {
    try { localStorage.setItem(SHELL_KEY, id); } catch { /* sin almacenamiento */ }
    const old = e.id;
    dispose(e, false);
    if (old) { try { await api('POST', '/api/console/close', { id: old }); } catch { /* ya cerrada */ } }
    start(e, { reopen: true });
  }

  function chooser(e, existing, my) {
    e.state = 'choose';
    setStatus(e, 'Elige la carpeta');
    const sel = el('select', 'console-root-select');
    sel.setAttribute('aria-label', 'Carpeta de la consola');
    for (const r of existing) { const o = el('option', '', r.path); o.value = String(r.index); sel.appendChild(o); }
    message(e, [
      el('p', 'lib-hint', 'Este proyecto tiene varias carpetas. ¿En cuál abrir la consola?'), sel,
      button('Abrir consola', async () => {
        try { await open(e, my, Number(sel.value)); } catch (err) { showError(e, err); }
      }),
    ]);
  }

  async function open(e, my, rootIndex) {
    await loadLib();
    if (e.token !== my) return;
    createTerm(e);
    showTerm(e);
    fitNow(e);
    const body = { project: e.project, cols: e.term.cols, rows: e.term.rows };
    if (!e.shellSel.hidden && e.shellSel.value) body.shell = e.shellSel.value;
    if (rootIndex !== null) body.root = rootIndex;
    let r;
    try { r = await api('POST', '/api/console/open', body); } catch (err) {
      if (e.token !== my) return;
      if (err.data && err.data.expected) {
        dispose(e, false);
        endState(e, 'noroots', 'Sin carpeta', { reopen: false });
        const list = el('ul', 'console-roots');
        for (const p of err.data.expected) list.appendChild(el('li', '', p));
        message(e, [el('p', 'lib-msg bad', `${err.message}. Se esperaban:`), list]);
        return;
      }
      throw err;
    }
    if (e.token !== my) { api('POST', '/api/console/close', { id: r.id }).catch(() => {}); return; }
    e.id = r.id;
    e.path.textContent = r.cwd;
    e.path.title = r.cwd;
    e.shell.textContent = r.shell;
    e.close.hidden = false;
    connect(e, r.ticket);
  }

  function createTerm(e) {
    const keep = e.token;
    dispose(e, false);
    e.token = keep;
    const term = new window.Terminal({
      cursorBlink: true, scrollback: 5000, fontSize: 13, theme: theme(),
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "DejaVu Sans Mono", monospace',
    });
    const fit = new window.FitAddon.FitAddon();
    term.loadAddon(fit);
    term.open(e.host);
    if (term.textarea) term.textarea.setAttribute('aria-label', `Consola de ${e.project}`);
    e.term = term;
    e.fit = fit;
    term.onData((d) => sendInput(e, d));
    term.onResize(({ cols, rows }) => wsSend(e, { t: 'size', cols, rows }));
    term.attachCustomKeyEventHandler((ev) => keyHandler(e, ev));
    e.ro = new ResizeObserver(() => {
      clearTimeout(e.resizeTimer);
      e.resizeTimer = setTimeout(() => fitNow(e), 100);
    });
    e.ro.observe(e.host);
  }

  function fitNow(e) {
    if (!e.fit || !e.host.offsetWidth || !e.host.offsetHeight) return;
    try { e.fit.fit(); } catch { /* aún sin medidas */ }
  }

  // --- WebSocket ------------------------------------------------------------------------------------

  function wsSend(e, obj) {
    if (e.ws && e.ws.readyState === WebSocket.OPEN) e.ws.send(JSON.stringify(obj));
  }

  function sendInput(e, data) {
    let i = 0;
    while (i < data.length) {
      let end = Math.min(i + CHUNK, data.length);
      // No partir un par sustituto UTF-16 entre dos mensajes.
      if (end < data.length && data.charCodeAt(end - 1) >= 0xd800 && data.charCodeAt(end - 1) <= 0xdbff) end -= 1;
      wsSend(e, { t: 'in', d: data.slice(i, end) });
      i = end;
    }
  }

  function connect(e, ticket) {
    e.state = 'connecting';
    setStatus(e, 'Conectando…');
    const my = e.token;
    const ws = new WebSocket(`ws://${location.host}/api/console/ws?ticket=${encodeURIComponent(ticket)}`);
    ws.binaryType = 'arraybuffer';
    e.ws = ws;
    let finished = false;
    ws.onmessage = (ev) => {
      if (e.token !== my) return;
      if (typeof ev.data !== 'string') { onData(e, new Uint8Array(ev.data)); return; }
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.t === 'hello') {
        const reconnect = e.received > 0;
        e.received = m.from;
        e.retries = 0;
        e.state = 'connected';
        setStatus(e, 'Conectada', 'good');
        e.close.hidden = false;
        e.reopen.hidden = true;
        if (m.gap && reconnect) e.term.write('\r\n\x1b[2m… se omitió parte de la salida …\x1b[0m\r\n');
        wsSend(e, { t: 'size', cols: e.term.cols, rows: e.term.rows });
        if (e === entries.get(active) && !e.box.hidden) e.term.focus();
      } else if (m.t === 'gap') {
        e.term.write('\r\n\x1b[2m… se omitió parte de la salida …\x1b[0m\r\n');
      } else if (m.t === 'exit') {
        finished = true;
        const c = m.code !== null && m.code !== undefined ? ` (código ${m.code})` : m.signal ? ` (señal ${m.signal})` : '';
        endState(e, 'ended', `Sesión terminada${c}`);
      } else if (m.t === 'closed') {
        finished = true;
        const text = CLOSED_TEXT[m.reason] || 'Consola cerrada.';
        endState(e, 'closed', text, { kind: m.reason === 'user' ? '' : 'bad' });
      }
    };
    ws.onclose = () => {
      if (e.token !== my || finished) return;
      if (e.ws === ws) e.ws = null;
      reconnect(e, my);
    };
  }

  // Control de flujo: se pide pausa al servidor si xterm no da abasto.
  function onData(e, bytes) {
    e.received += bytes.length;
    e.pending += bytes.length;
    e.term.write(bytes, () => {
      e.pending -= bytes.length;
      if (e.paused && e.pending < RESUME_AT) { e.paused = false; wsSend(e, { t: 'resume' }); }
    });
    if (!e.paused && e.pending > PAUSE_AT) { e.paused = true; wsSend(e, { t: 'pause' }); }
  }

  function reconnect(e, my) {
    if (e.retries >= RETRY_MS.length) { lost(e, 'Se perdió la conexión con el visor.'); return; }
    setStatus(e, 'Reconectando…');
    const delay = RETRY_MS[e.retries];
    e.retries += 1;
    e.retryTimer = setTimeout(async () => {
      if (e.token !== my) return;
      try {
        const r = await api('POST', '/api/console/attach', { id: e.id, from: e.received });
        if (e.token !== my) return;
        connect(e, r.ticket);
      } catch (err) {
        if (e.token !== my) return;
        if (err.status === 410) {
          const c = err.data && err.data.exit && err.data.exit.code !== null && err.data.exit.code !== undefined ? ` (código ${err.data.exit.code})` : '';
          endState(e, 'ended', `Sesión terminada${c}`);
        } else if (err.status === 403) lost(e, 'Se perdió la conexión: el visor se reinició.');
        else reconnect(e, my);
      }
    }, delay);
  }

  function lost(e, text) {
    endState(e, 'lost', text);
    if (e.term) e.term.write(`\r\n\x1b[31m${text}\x1b[0m\r\n`);
  }

  // «Cerrar consola»: dos clics (no se detecta si hay algo en primer plano).
  function onClose(e) {
    if (!e.close.dataset.armed) {
      e.close.dataset.armed = '1';
      e.close.textContent = 'Confirmar cierre';
      e.close.classList.add('armed');
      e.armTimer = setTimeout(() => disarm(e), 4000);
      return;
    }
    disarm(e);
    if (e.id) api('POST', '/api/console/close', { id: e.id }).catch((err) => setStatus(e, err.message, 'bad'));
  }
  function disarm(e) {
    clearTimeout(e.armTimer);
    delete e.close.dataset.armed;
    e.close.textContent = 'Cerrar consola';
    e.close.classList.remove('armed');
  }

  // --- Teclado ------------------------------------------------------------------------------------------

  function focusTabs() {
    const t = document.querySelector('#tag-tabs [data-ptab].on') || document.querySelector('#tag-tabs [data-ptab]:not([hidden])');
    if (t) t.focus();
  }

  function keyHandler(e, ev) {
    if (ev.type !== 'keydown') return true;
    const k = ev.key.toLowerCase();
    if (ev.ctrlKey && !ev.altKey && ev.shiftKey && k === 'c') {
      ev.preventDefault();
      copySelection(e);
      return false;
    }
    if (ev.ctrlKey && !ev.altKey && !ev.shiftKey && k === 'c' && e.term.hasSelection()) {
      copySelection(e);
      return false;
    }
    // El navegador lanza el evento «paste»: xterm lo envía con pegado entre corchetes si procede.
    if (ev.ctrlKey && !ev.altKey && k === 'v') return false;
    if (ev.ctrlKey && k === 'e' && (ev.shiftKey !== ev.altKey)) {
      ev.preventDefault();
      focusTabs();
      return false;
    }
    return true;
  }

  function copySelection(e) {
    const text = e.term.getSelection();
    if (text && navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {});
  }

  // --- API para tags.js ------------------------------------------------------------------------------------

  function show(project) {
    if (!project) { hide(); return; }
    if (active && active !== project) { const prev = entries.get(active); if (prev) prev.box.hidden = true; }
    active = project;
    let e = entries.get(project);
    if (!e) { e = makeEntry(project); entries.set(project, e); }
    e.box.hidden = false;
    if (['idle', 'noroots', 'unavailable', 'error'].includes(e.state)) start(e);
    else if (e.term) requestAnimationFrame(() => { fitNow(e); if (e.state === 'connected') e.term.focus(); });
  }

  function hide() {
    const e = active && entries.get(active);
    if (e) e.box.hidden = true;
    active = null;
  }

  window.AgentsConsole = { show, hide };
})();
