// Novedades del equipo: campanita con las no vistas y un aviso emergente cuando
// llega algo nuevo (un miembro subió un documento, recuerdos, un repo nuevo…).
// El administrador ve todo; los demás, lo de los proyectos que ven. Arriba de
// todo, fijo mientras dure, lo que falta clonar en este PC. Llega en tiempo real por /api/team/stream (Server-Sent
// Events, que la vista local recibe del hub); por si se corta, también consulta
// cada 5 minutos y al volver a la ventana.
(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const bell = document.getElementById('bell-btn');
  const count = document.getElementById('bell-count');
  const toasts = document.getElementById('toasts');
  let me = null;
  let admin = false;
  let missing = []; // repos requeridos que faltan en este PC
  let lastToast = null; // id más alto ya avisado en esta ventana

  // Novedades quitadas una a una con su ✕: solo de esta campanita (este navegador); en el
  // hub siguen para el resto del equipo. Se guardan las últimas 500.
  const GONE_KEY = 'agents-ram.bell-dismissed';
  const gone = (() => { try { return new Set(JSON.parse(localStorage.getItem(GONE_KEY) || '[]')); } catch { return new Set(); } })();
  function dismiss(id) {
    gone.add(id);
    try { localStorage.setItem(GONE_KEY, JSON.stringify([...gone].slice(-500))); } catch { /* sin almacenamiento */ }
  }
  // Lo que se muestra: de otros (o alguien que entró al equipo) y no quitado.
  const visible = (e) => (e.user !== me || e.type === 'join') && !gone.has(e.id);

  function openTeam() {
    closePanel();
    if (window.AgentsTeam) window.AgentsTeam.open(admin ? 'news' : null);
  }

  // Panel desplegable de la campanita: las novedades ahí mismo, sin cambiar de pantalla.
  const panel = document.createElement('div');
  panel.id = 'bell-panel';
  panel.className = 'bell-panel';
  panel.hidden = true;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Novedades del equipo');
  bell.parentElement.appendChild(panel); // al final de la barra: no separa la campanita del menú ⋯
  const when = (sql) => new Date(`${String(sql).replace(' ', 'T')}Z`).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });

  function closePanel() { panel.hidden = true; bell.setAttribute('aria-expanded', 'false'); }

  async function openPanel() {
    panel.hidden = false;
    bell.setAttribute('aria-expanded', 'true');
    panel.innerHTML = '<p class="lib-hint">Cargando…</p>';
    try {
      const none = { events: [] };
      const [all, unseen] = await Promise.all([
        fetch('/api/team/events').then((r) => (r.ok ? r.json() : none)).catch(() => none),
        fetch('/api/team/events?unseen=1').then((r) => (r.ok ? r.json() : none)).catch(() => none),
      ]);
      const todo = missing.length ? `<div class="bell-missing"><b>${ic('circle-alert')} Falta en este PC</b>
          ${missing.map((x) => `<div><code>${esc(x.project)}/${esc(x.path)}</code> ← ${esc(x.slug)}<code class="bell-clone">${esc(x.clone)}</code></div>`).join('')}
          <span class="proj-muted">Clónalo y sincroniza. Si ya lo tienes en otra carpeta, indícala en Equipo.</span></div>` : '';
      const fresh = new Set(unseen.events.filter(visible).map((e) => e.id));
      const rows = all.events.filter(visible).slice(0, 20);
      panel.innerHTML = `${todo}<div class="bell-head"><b>Novedades del equipo</b>
          ${fresh.size ? `<button type="button" class="bell-seen" data-id="${all.events[0].id}">Marcar como vistas</button>` : ''}</div>
        ${rows.length ? `<ul>${rows.map((e) => `<li class="${fresh.has(e.id) ? 'new' : ''}" data-id="${e.id}"><span class="proj-muted">${esc(when(e.at))}</span> ${esc(e.summary)}<button type="button" class="bell-del" data-del="${e.id}" aria-label="Quitar esta novedad" title="Quitar">${ic('x')}</button></li>`).join('')}</ul>` : '<p class="lib-hint">Nada todavía.</p>'}
        <button type="button" class="proj-link bell-all">Ver el panel del equipo</button>`;
      panel.querySelector('.bell-seen')?.addEventListener('click', async (ev) => {
        await fetch('/api/team/seen', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: Number(ev.target.dataset.id) }) });
        document.dispatchEvent(new Event('agents-ram:events-seen'));
        openPanel();
      });
      panel.querySelector('.bell-all').addEventListener('click', openTeam);
      panel.querySelectorAll('.bell-del').forEach((b) => b.addEventListener('click', (ev) => {
        ev.stopPropagation(); // el <li> sale del DOM: que el clic no cierre el panel
        dismiss(Number(b.dataset.del));
        const li = b.closest('li');
        li.classList.add('gone');
        setTimeout(() => {
          const list = li.parentElement;
          li.remove();
          if (list && !list.children.length) list.outerHTML = '<p class="lib-hint">Nada todavía.</p>';
        }, 160);
        check(); // la campanita descuenta la que se quitó
      }));
    } catch (e) { panel.innerHTML = `<p class="lib-msg bad">${esc(e.message)}</p>`; }
  }

  document.addEventListener('click', (e) => { if (!panel.hidden && !panel.contains(e.target) && !bell.contains(e.target)) closePanel(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) { closePanel(); bell.focus(); } });

  function toast(events) {
    const el = document.createElement('div');
    el.className = 'toast';
    const lines = events.slice(0, 3).map((e) => `<li>${esc(e.summary)}</li>`).join('');
    el.innerHTML = `${ic('bell')}<div><b>${events.length === 1 ? 'Novedad en tu equipo' : `${events.length} novedades en tu equipo`}</b><ul>${lines}</ul>${events.length > 3 ? `<span class="proj-muted">… y ${events.length - 3} más</span>` : ''}</div>
      <div class="toast-actions"><button type="button" class="primary toast-see">Ver</button><button type="button" class="toast-x" aria-label="Cerrar">${ic('x')}</button></div>`;
    const close = () => el.remove();
    el.querySelector('.toast-see').addEventListener('click', () => { close(); openPanel(); });
    el.querySelector('.toast-x').addEventListener('click', close);
    toasts.appendChild(el);
    setTimeout(close, 15000);
  }

  async function check() {
    try {
      if (!me) {
        const st = await fetch('/api/team').then((r) => r.json());
        if (!st.connected) { bell.hidden = true; return; }
        me = st.name;
        admin = st.role === 'admin';
      }
      missing = await fetch('/api/team/missing').then((x) => (x.ok ? x.json() : [])).catch(() => []);
      // Hub sin actualizar: a quien no es administrador aún no le da novedades.
      const r = await fetch('/api/team/events?unseen=1').then((x) => (x.ok ? x.json() : null)).catch(() => null) || { events: [] };
      const others = r.events.filter(visible);
      const n = others.length + missing.length;
      bell.hidden = false;
      bell.classList.toggle('warn', missing.length > 0);
      count.hidden = !n;
      count.textContent = n > 99 ? '99+' : String(n);
      bell.title = [missing.length ? `Falta clonar ${missing.length} repo(s) en este PC` : '', others.length ? `${others.length} novedad(es) del equipo sin ver` : ''].filter(Boolean).join(' · ') || 'Novedades del equipo: nada nuevo';
      const top = r.events.length ? r.events[0].id : 0;
      if (lastToast === null) { lastToast = top; return; } // al abrir, solo la campanita
      const fresh = others.filter((e) => e.id > lastToast);
      if (fresh.length) toast(fresh);
      lastToast = Math.max(lastToast, top);
    } catch { /* sin hub: se reintenta en el próximo minuto */ }
  }

  bell.setAttribute('aria-haspopup', 'dialog');
  bell.setAttribute('aria-expanded', 'false');
  bell.addEventListener('click', (e) => { e.stopPropagation(); if (panel.hidden) openPanel(); else closePanel(); });
  window.addEventListener('focus', check);
  // Al marcarlas como vistas en Equipo, la campanita se pone al día.
  document.addEventListener('agents-ram:events-seen', check);
  check();
  setInterval(check, 5 * 60000);

  // Tiempo real: novedades y presencia empujadas por el hub.
  let es = null;
  function live() {
    if (es) return;
    es = new EventSource('/api/team/stream');
    es.addEventListener('team-event', () => check());
    es.addEventListener('presence', (e) => {
      try { const d = JSON.parse(e.data); window.AgentsPresence.apply(d.userId, d.presence, d.now); } catch { /* bloque dañado */ }
    });
    es.addEventListener('status', (e) => {
      try {
        const { status } = JSON.parse(e.data);
        bell.classList.toggle('live', status === 'live');
        if (status === 'live') check(); // al (re)conectar, ponerse al día
      } catch { /* bloque dañado */ }
    });
  }
  live();
})();
