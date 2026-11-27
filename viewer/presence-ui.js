// Presencia de los miembros: quién tiene ahora una sesión de agente abierta.
// Cada elemento con data-presence-user cambia al momento cuando el hub empuja un
// cambio (notify-ui.js → apply) y se recalcula cada minuto («hace X min»).
(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const CLIENT = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor', opencode: 'OpenCode' };
  const ACTIVE_MIN = 5; // los hooks avisan cada minuto mientras se trabaja
  const sqlTime = (s) => new Date(`${String(s).replace(' ', 'T')}Z`).getTime();

  function ago(min) {
    if (min < 60) return `hace ${min} min`;
    const h = Math.floor(min / 60);
    return h < 24 ? `hace ${h} h` : 'hace más de un día';
  }

  // list: [{ client, at, projects: [{ id, name }] }] del más reciente al más viejo; now: hora del hub.
  function html(list, now) {
    const ref = now ? sqlTime(now) : Date.now();
    const rows = (list || []).map((x) => ({ ...x, min: Math.max(0, Math.round((ref - sqlTime(x.at)) / 60000)) }));
    const active = rows.filter((x) => x.min < ACTIVE_MIN);
    if (active.length) {
      const what = active.map((x) => `${CLIENT[x.client] || x.client}${x.projects.length ? ` en ${x.projects.map((p) => esc(p.name)).join(', ')}` : ''}`).join(' · ');
      return `<span class="pres on" title="Tiene una sesión de agente abierta (aviso ${active[0].min ? ago(active[0].min) : 'hace menos de un minuto'})"><i></i>Activo ahora</span> <span class="proj-muted">${what}</span>`;
    }
    if (rows.length) return `<span class="pres recent" title="Última sesión de agente: ${esc(CLIENT[rows[0].client] || rows[0].client)}"><i></i>Activo ${ago(rows[0].min)}</span>`;
    return '<span class="pres off"><i></i>Sin sesión hoy</span>';
  }

  function isActive(list, now) {
    const ref = now ? sqlTime(now) : Date.now();
    return (list || []).some((x) => (ref - sqlTime(x.at)) / 60000 < ACTIVE_MIN);
  }

  let timer = null;
  async function refresh() {
    const els = document.querySelectorAll('[data-presence-user]');
    if (!els.length) { clearInterval(timer); timer = null; return; }
    try {
      const r = await fetch('/api/team/presence').then((x) => (x.ok ? x.json() : null));
      if (!r) return;
      els.forEach((el) => { el.innerHTML = html(r.users[el.dataset.presenceUser] || [], r.now); });
      const dot = document.querySelector('#tag-tabs .ptab-dot');
      if (dot) dot.hidden = ![...els].some((el) => isActive(r.users[el.dataset.presenceUser] || [], r.now));
    } catch { /* sin conexión con el hub: se deja lo último */ }
  }

  function watch() {
    if (!timer) timer = setInterval(refresh, 60000);
  }

  // Cambio empujado por el hub para una persona.
  const latest = {};
  function apply(userId, list, now) {
    latest[userId] = { list, now };
    document.querySelectorAll(`[data-presence-user="${Number(userId)}"]`).forEach((el) => { el.innerHTML = html(list, now); });
    const dot = document.querySelector('#tag-tabs .ptab-dot');
    if (dot) {
      dot.hidden = ![...document.querySelectorAll('[data-presence-user]')]
        .some((el) => { const x = latest[el.dataset.presenceUser]; return x && isActive(x.list, x.now); }) && dot.hidden;
    }
  }

  window.AgentsPresence = { html, watch, refresh, isActive, apply };
})();
