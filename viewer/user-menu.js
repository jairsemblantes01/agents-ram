// Menú del usuario en la cabecera: quién tiene la sesión abierta, ir a la
// configuración de la cuenta y cerrar sesión. Cerrar sesión no borra nada del PC:
// lo de ese usuario se aparta y vuelve cuando entra otra vez (lib/team.js logout).
(() => {
  const btn = document.getElementById('user-btn');
  const pop = document.getElementById('user-pop');
  const avatar = document.getElementById('user-avatar');
  const nameEl = document.getElementById('user-name');
  const subEl = document.getElementById('user-sub');
  const ROLE = { admin: 'Administrador', editor: 'Editor', viewer: 'Lector' };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (id) => `<svg class="ic" aria-hidden="true"><use href="/icons.svg?v=8#${id}"></use></svg>`;
  const initials = (n) => String(n || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  let status = null;
  let armed = false;

  async function api(method, path, body) {
    const res = await fetch(`/api/team${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    return data;
  }

  const go = (view) => document.querySelector(`.tab[data-view="${view}"]`)?.click();

  function paintButton() {
    const on = status && status.connected;
    btn.classList.toggle('signed-out', !on);
    avatar.innerHTML = on ? esc(initials(status.name)) : icon('circle-user');
    nameEl.textContent = on ? status.name : 'Sin sesión';
    subEl.textContent = on ? (status.hubName || ROLE[status.role] || '') : 'Iniciar sesión';
    btn.title = on ? `${status.name} · ${ROLE[status.role] || ''}` : 'Iniciar sesión en el equipo';
  }

  function paintMenu(note, bad) {
    const on = status && status.connected;
    pop.innerHTML = on ? `
      <div class="user-pop-head">
        <span class="user-avatar big" aria-hidden="true">${esc(initials(status.name))}</span>
        <div><b>${esc(status.name)}</b><div class="user-sub">${esc(ROLE[status.role] || '')}${status.hubName ? ` · ${esc(status.hubName)}` : ''}</div></div>
      </div>
      <button type="button" role="menuitem" class="user-item" data-act="account">${icon('settings')} Configuración de la cuenta</button>
      <button type="button" role="menuitem" class="user-item danger" data-act="logout">${icon('log-out')} ${armed ? '¿Cerrar sesión? Clic otra vez' : 'Cerrar sesión'}</button>
      ${note ? `<p class="user-note ${bad ? 'bad' : ''}">${esc(note)}</p>` : ''}`
      : `
      <div class="user-pop-head"><span class="user-avatar big" aria-hidden="true">${icon('circle-user')}</span><div><b>Sin sesión</b><div class="user-sub">${status && status.last ? `Último: ${esc(status.last.name)}` : 'Entra con tu usuario del equipo'}</div></div></div>
      <button type="button" role="menuitem" class="user-item" data-act="login">${icon('log-in')} Iniciar sesión</button>
      ${note ? `<p class="user-note ${bad ? 'bad' : ''}">${esc(note)}</p>` : ''}`;
  }

  async function refresh() {
    try { status = await api('GET', ''); } catch { status = null; }
    paintButton();
    if (!pop.hidden) paintMenu();
  }

  function setOpen(open) {
    pop.hidden = !open;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) { armed = false; paintMenu(); pop.querySelector('.user-item')?.focus(); }
  }

  btn.addEventListener('click', (e) => { e.stopPropagation(); setOpen(pop.hidden); });
  document.addEventListener('click', (e) => { if (!pop.hidden && !pop.contains(e.target) && !btn.contains(e.target)) setOpen(false); });
  document.addEventListener('keydown', (e) => {
    if (pop.hidden) return;
    if (e.key === 'Escape') { setOpen(false); btn.focus(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const items = [...pop.querySelectorAll('.user-item')];
      const i = items.indexOf(document.activeElement);
      e.preventDefault();
      items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
    }
  });

  pop.addEventListener('click', async (e) => {
    const b = e.target.closest('.user-item');
    if (!b) return;
    e.stopPropagation();
    const act = b.dataset.act;
    if (act === 'account') { setOpen(false); go('account-view'); return; }
    if (act === 'login') { setOpen(false); go('team-view'); document.getElementById('team-pw-user')?.focus(); return; }
    if (act === 'logout') {
      if (!armed) { armed = true; paintMenu('Lo de tu usuario queda guardado en este PC y vuelve cuando entres de nuevo.'); pop.querySelector('[data-act="logout"]').focus(); return; }
      b.disabled = true;
      try {
        await api('POST', '/logout', {});
        // Se recarga la ventana para que ninguna vista conserve datos del usuario anterior.
        try { sessionStorage.setItem('agents-after-logout', '1'); } catch { /* sin almacenamiento */ }
        location.reload();
      } catch (err) {
        armed = false;
        paintMenu(err.message, true);
      }
    }
  });

  // Después de cerrar sesión se abre Equipo, donde está el formulario para entrar.
  let afterLogout = false;
  try { afterLogout = sessionStorage.getItem('agents-after-logout') === '1'; sessionStorage.removeItem('agents-after-logout'); } catch { /* sin almacenamiento */ }
  if (afterLogout) go('team-view');

  // Entrar, conectarse o desconectarse desde Equipo avisa con este evento.
  window.addEventListener('team-session-changed', refresh);
  refresh();
})();
