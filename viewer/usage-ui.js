// Botón «Uso» de la cabecera (entre Sincronizar y la campanita): un modal con la cuota
// usada y restante de cada proveedor instalado en este PC (GET /api/usage, lib/usage.js).
(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (id) => (window.ic ? window.ic(id) : '');
  const header = document.querySelector('header');
  const bell = document.getElementById('bell-btn');

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'usage-btn';
  btn.className = 'usage-btn';
  btn.title = 'Cuota usada y restante de cada proveedor';
  btn.setAttribute('aria-haspopup', 'dialog');
  btn.innerHTML = `${icon('activity')}<span>Uso</span>`;
  header.insertBefore(btn, bell);

  const dlg = document.createElement('dialog');
  dlg.className = 'usage-modal';
  dlg.setAttribute('aria-labelledby', 'usage-title');
  document.body.appendChild(dlg);

  const fmtPct = (n) => `${Math.round(n)} %`;
  const level = (used) => (used >= 85 ? 'bad' : used >= 60 ? 'warn' : 'ok');
  function inTime(isoText) {
    const t = new Date(isoText).getTime();
    if (!t) return '';
    const s = Math.max(0, Math.round((t - Date.now()) / 1000));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rel = d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
    const abs = new Date(t).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
    return `se reinicia en ${rel} · ${abs}`;
  }
  function ago(isoText) {
    const t = new Date(isoText).getTime();
    if (!t) return '';
    const s = Math.max(0, Math.round((Date.now() - t) / 1000));
    if (s < 60) return 'hace un momento';
    if (s < 3600) return `hace ${Math.floor(s / 60)} min`;
    if (s < 86400) return `hace ${Math.floor(s / 3600)} h`;
    return `hace ${Math.floor(s / 86400)} d`;
  }

  function windowHtml(w) {
    const lv = level(w.used_percent);
    return `<div class="us-win ${lv}">
        <div class="us-win-top"><span class="us-win-name">${esc(w.label)}</span><span class="us-win-left"><b>${fmtPct(w.remaining_percent)}</b> restante</span></div>
        <div class="us-bar" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(w.used_percent)}" aria-label="${esc(w.label)}: ${fmtPct(w.used_percent)} usado"><i style="width:${w.used_percent}%"></i></div>
        <div class="us-win-foot"><span>${fmtPct(w.used_percent)} usado</span>${w.resets_at ? `<span>${esc(inTime(w.resets_at))}</span>` : ''}</div>
      </div>`;
  }

  function providerHtml(p) {
    return `<section class="us-card us-${esc(p.id)}">
        <div class="us-card-head"><h4>${esc(p.name)}</h4>${p.plan ? `<span class="us-plan">${esc(p.plan)}</span>` : ''}</div>
        ${p.windows.length ? p.windows.map(windowHtml).join('') : ''}
        ${p.stats && p.stats.length ? `<dl class="us-stats">${p.stats.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : ''}
        ${p.note ? `<p class="us-note">${esc(p.note)}</p>` : ''}
        ${p.extra ? `<p class="us-note">${esc(p.extra)}</p>` : ''}
        ${p.also ? `<p class="us-note">${esc(p.also)}</p>` : ''}
        <div class="us-src">Fuente: ${esc(p.source)}${p.updated_at ? ` · ${esc(ago(p.updated_at))}` : ''}</div>
      </section>`;
  }

  function shell(bodyHtml) {
    return `<form method="dialog" class="us-head">
        <h3 id="usage-title">${icon('activity')} Uso de los proveedores</h3>
        <button type="button" class="us-refresh" title="Volver a consultar">${icon('refresh-cw')}<span>Actualizar</span></button>
        <button class="us-x" value="close" aria-label="Cerrar">${icon('x')}</button>
      </form>
      <div class="us-body">${bodyHtml}</div>`;
  }

  async function load(fresh) {
    const body = dlg.querySelector('.us-body');
    if (body && fresh) body.classList.add('loading');
    try {
      const res = await fetch(`/api/usage${fresh ? '?fresh=1' : ''}`);
      if (!res.ok) throw new Error(res.status === 404 ? 'El visor aún no tiene esta función: reinícialo (systemctl --user restart agents-ram-viewer).' : `HTTP ${res.status}`);
      const d = await res.json();
      dlg.innerHTML = shell(d.providers.length
        ? `<div class="us-grid">${d.providers.map(providerHtml).join('')}</div>`
        : '<p class="us-note">No encontré ningún proveedor instalado (Claude Code, Codex, Grok u OpenCode).</p>');
    } catch (e) {
      dlg.innerHTML = shell(`<p class="us-note bad">${esc(e.message)}</p>`);
    }
    dlg.querySelector('.us-refresh').addEventListener('click', () => load(true));
  }

  btn.addEventListener('click', () => {
    dlg.innerHTML = shell('<p class="us-note">Consultando a cada proveedor…</p>');
    dlg.querySelector('.us-refresh').addEventListener('click', () => load(true));
    dlg.showModal();
    load(false);
  });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
})();
