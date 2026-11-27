// Novedades del equipo para el administrador: campanita con las no vistas y un
// aviso emergente cuando llega algo nuevo (un miembro subió un documento,
// recuerdos, se unió…). Llega en tiempo real por /api/team/stream (Server-Sent
// Events, que la vista local recibe del hub); por si se corta, también consulta
// cada 5 minutos y al volver a la ventana.
(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const bell = document.getElementById('bell-btn');
  const count = document.getElementById('bell-count');
  const toasts = document.getElementById('toasts');
  let me = null;
  let lastToast = null; // id más alto ya avisado en esta ventana

  function openTeam() {
    document.querySelector('[data-view="library-view"]').click();
    setTimeout(() => document.getElementById('lib-team-btn').click(), 50);
  }

  function toast(events) {
    const el = document.createElement('div');
    el.className = 'toast';
    const lines = events.slice(0, 3).map((e) => `<li>${esc(e.summary)}</li>`).join('');
    el.innerHTML = `${ic('bell')}<div><b>${events.length === 1 ? 'Novedad en tu equipo' : `${events.length} novedades en tu equipo`}</b><ul>${lines}</ul>${events.length > 3 ? `<span class="proj-muted">… y ${events.length - 3} más</span>` : ''}</div>
      <div class="toast-actions"><button type="button" class="primary toast-see">Ver</button><button type="button" class="toast-x" aria-label="Cerrar">${ic('x')}</button></div>`;
    const close = () => el.remove();
    el.querySelector('.toast-see').addEventListener('click', () => { close(); openTeam(); });
    el.querySelector('.toast-x').addEventListener('click', close);
    toasts.appendChild(el);
    setTimeout(close, 15000);
  }

  async function check() {
    try {
      if (!me) {
        const st = await fetch('/api/team').then((r) => r.json());
        if (!st.connected || st.role !== 'admin') { bell.hidden = true; return; }
        me = st.name;
      }
      const r = await fetch('/api/team/events?unseen=1').then((x) => (x.ok ? x.json() : null));
      if (!r) return;
      const others = r.events.filter((e) => e.user !== me || e.type === 'join');
      bell.hidden = false;
      count.hidden = !others.length;
      count.textContent = others.length > 99 ? '99+' : String(others.length);
      bell.title = others.length ? `${others.length} novedad(es) del equipo sin ver` : 'Novedades del equipo: nada nuevo';
      const top = r.events.length ? r.events[0].id : 0;
      if (lastToast === null) { lastToast = top; return; } // al abrir, solo la campanita
      const fresh = others.filter((e) => e.id > lastToast);
      if (fresh.length) toast(fresh);
      lastToast = Math.max(lastToast, top);
    } catch { /* sin hub: se reintenta en el próximo minuto */ }
  }

  bell.addEventListener('click', openTeam);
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
