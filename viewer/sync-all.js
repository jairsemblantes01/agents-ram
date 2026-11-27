// Botón «Sincronizar» de la cabecera: todo de una vez (lib/sync-all.js).
// Muestra el resultado en un aviso y avisa a las pantallas para que se refresquen.
(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const btn = document.getElementById('sync-all');
  const label = btn.querySelector('span');
  const toasts = document.getElementById('toasts');

  function toast(lines, tone) {
    const el = document.createElement('div');
    el.className = `toast ${tone}`;
    el.innerHTML = `${ic(tone === 'bad' ? 'triangle-alert' : 'refresh-cw')}<div><b>${tone === 'bad' ? 'Sincronización con avisos' : 'Sincronizado'}</b><ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul></div>
      <div class="toast-actions"><button type="button" class="toast-x" aria-label="Cerrar">${ic('x')}</button></div>`;
    el.querySelector('.toast-x').addEventListener('click', () => el.remove());
    toasts.appendChild(el);
    setTimeout(() => el.remove(), tone === 'bad' ? 20000 : 8000);
  }

  async function run() {
    if (btn.disabled) return;
    btn.disabled = true;
    btn.classList.add('busy');
    label.textContent = 'Sincronizando…';
    try {
      const r = await fetch('/api/sync-all', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
      const warn = data.errors.length || (data.team && data.team.conflicts.length) || data.docs.some((d) => d.conflicts);
      toast(data.summary, warn ? 'bad' : 'good');
      btn.title = `Última sincronización: ${new Date().toLocaleString()}. Sincroniza todo: equipo, documentos de los agentes y biblioteca en tus agentes`;
      document.dispatchEvent(new Event('agents-ram:synced'));
    } catch (e) {
      toast([e.message], 'bad');
    } finally {
      btn.disabled = false;
      btn.classList.remove('busy');
      label.textContent = 'Sincronizar';
    }
  }

  btn.addEventListener('click', run);
})();
