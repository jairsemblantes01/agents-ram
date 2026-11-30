// Pestaña "Información": información relevante del administrador. Se cifra
// en este PC y se respalda cifrada en el hub. Solo aparece si este PC está
// conectado como administrador del equipo.
(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const main = $('#vault-main');
  const state = { entries: [], current: null, dirty: false, armedDelete: false, armedSwitch: null, mode: 'edit', loaded: false };

  async function api(method, path = '', body) {
    const res = await fetch(`/api/vault${path}`, {
      method,
      headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body === undefined ? {} : body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `Error ${res.status}`), { locked: data.locked });
    return data;
  }

  const when = (iso) => (iso ? new Date(iso.includes('T') ? iso : `${iso.replace(' ', 'T')}Z`).toLocaleString() : '');
  const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);

  function msg(text, tone = '') {
    const el = $('#vault-msg');
    if (!el) return;
    el.textContent = text;
    el.className = `lib-msg ${tone}`;
  }

  // --- Bloqueada / sin contraseña ------------------------------------------------------------

  function renderGate(st) {
    $('#vault-list').innerHTML = '';
    if (!st.available) {
      main.innerHTML = `<div class="lib-empty"><h2>${ic('lock')} Información relevante</h2><p>${esc(st.reason || 'No disponible')}.</p></div>`;
      return;
    }
    if (!st.configured) {
      main.innerHTML = `<div class="vault-gate team-card">
        <h2>${ic('lock')} Crea la contraseña de la información relevante</h2>
        <p class="lib-hint">Todo lo que guardes aquí se cifra en este PC con esta contraseña antes de subirse al servidor del equipo. El servidor no puede leerlo, ni siquiera los títulos.</p>
        <label>Contraseña (mínimo 10 caracteres)<input id="vault-p1" type="password" autocomplete="new-password"></label>
        <label>Repítela<input id="vault-p2" type="password" autocomplete="new-password"></label>
        <label class="vault-check"><input id="vault-ack" type="checkbox"> Entiendo que si la pierdo, nadie puede recuperar el contenido. La guardaré en mi gestor de contraseñas, junto al código de recuperación.</label>
        <button id="vault-setup" type="button" class="primary">Crear y desbloquear</button>
        <p id="vault-msg" class="lib-msg"></p>
      </div>`;
      $('#vault-setup').addEventListener('click', async (e) => {
        const p1 = $('#vault-p1').value;
        if (p1 !== $('#vault-p2').value) return msg('Las contraseñas no coinciden.', 'bad');
        if (!$('#vault-ack').checked) return msg('Marca la casilla para confirmar que la guardarás.', 'bad');
        e.target.disabled = true;
        try { await api('POST', '/setup', { passphrase: p1 }); await load(); } catch (err) { msg(err.message, 'bad'); e.target.disabled = false; }
        return null;
      });
      return;
    }
    main.innerHTML = `<div class="vault-gate team-card">
      <h2>${ic('lock')} Información relevante bloqueada</h2>
      <p class="lib-hint">Escribe la contraseña de la bóveda. Se guarda una clave derivada solo en este PC, para no pedírtela cada vez; «Bloquear» la borra.</p>
      <label>Contraseña<input id="vault-pass" type="password" autocomplete="current-password"></label>
      <button id="vault-unlock" type="button" class="primary">Desbloquear</button>
      <p id="vault-msg" class="lib-msg"></p>
    </div>`;
    const go = async () => {
      $('#vault-unlock').disabled = true;
      try { await api('POST', '/unlock', { passphrase: $('#vault-pass').value }); await load(); } catch (err) { msg(err.message, 'bad'); $('#vault-unlock').disabled = false; }
    };
    $('#vault-unlock').addEventListener('click', go);
    $('#vault-pass').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    $('#vault-pass').focus();
  }

  // --- Lista ------------------------------------------------------------------------------

  function renderList() {
    const q = $('#vault-search').value.trim().toLowerCase();
    const items = state.entries.filter((e) => !q || `${e.title} ${(e.tags || []).join(' ')}`.toLowerCase().includes(q));
    const ul = $('#vault-list');
    ul.innerHTML = items.length ? '' : `<li class="lib-none">${state.entries.length ? 'Sin resultados' : 'Nada guardado todavía'}</li>`;
    for (const e of items) {
      const li = document.createElement('li');
      li.innerHTML = `<button type="button" class="${state.current && state.current.id === e.id ? 'on' : ''}">
        <span class="lib-dot ${e.broken ? 'conflict' : 'ok'}"></span>
        <span class="lib-item-name">${esc(e.title)}${(e.files || []).length ? ` <span class="lib-tag">${ic('paperclip')} ${e.files.length}</span>` : ''}</span>
        <span class="lib-item-desc">${(e.tags || []).map((t) => `#${esc(t)}`).join(' ')} ${esc(when(e.updated_at))}</span>
      </button>`;
      li.querySelector('button').addEventListener('click', () => open(e.id));
      ul.appendChild(li);
    }
  }

  // --- Editor -----------------------------------------------------------------------------------

  function guard(key) {
    if (!state.dirty || state.armedSwitch === key) { state.armedSwitch = null; return true; }
    state.armedSwitch = key;
    msg('Hay cambios sin guardar. Vuelve a hacer clic para descartarlos.', 'bad');
    return false;
  }

  function renderEditor() {
    const c = state.current;
    main.innerHTML = `<form id="vault-editor" class="lib-editor" autocomplete="off">
      <div class="lib-editor-head">
        <span class="lib-kind">${ic('lock')} Información</span>
        <input id="vault-title" type="text" placeholder="Título (p. ej. Servidor Contabo)" value="${esc(c.title)}" maxlength="200" required>
      </div>
      <input id="vault-tags" type="text" class="vault-tags" placeholder="Etiquetas separadas por coma (p. ej. infra, accesos)" value="${esc((c.tags || []).join(', '))}">
      <div class="lib-modes">
        <button type="button" data-vmode="edit" class="${state.mode === 'edit' ? 'on' : ''}">Editar</button>
        <button type="button" data-vmode="view" class="${state.mode === 'view' ? 'on' : ''}">Formato</button>
        <span class="lib-modes-hint">Markdown · se cifra antes de subirse</span>
      </div>
      <textarea id="vault-body" spellcheck="false" ${state.mode === 'view' ? 'hidden' : ''} placeholder="Escribe aquí: accesos, procedimientos, decisiones, contactos…">${esc(c.body || '')}</textarea>
      <article id="vault-preview" class="lib-preview md" ${state.mode === 'edit' ? 'hidden' : ''}>${window.MiniMarkdown.render(c.body || '') || '<p class="md-empty">Vacío</p>'}</article>
      <div class="vault-files">
        <b>Adjuntos</b> <span class="proj-muted">(hasta 15 MB cada uno, también cifrados)</span>
        <ul>${(c.files || []).map((f, i) => `<li>${ic('paperclip')} <button type="button" class="proj-link vault-dl" data-i="${i}">${esc(f.name)}</button> <span class="proj-muted">${fmtSize(Math.floor(f.data.length * 0.75))}</span> <button type="button" class="vault-rm" data-i="${i}">Quitar</button></li>`).join('') || '<li class="lib-none">Ninguno</li>'}</ul>
        <button type="button" id="vault-attach">Adjuntar archivos</button>
        <input id="vault-file" type="file" multiple hidden>
      </div>
      <div class="lib-buttons">
        <button type="submit" class="primary" id="vault-save">Guardar</button>
        ${c.id ? '<button type="button" class="danger" id="vault-delete">Eliminar</button>' : ''}
        <span id="vault-msg" class="lib-msg">${c.id ? `Respaldado cifrado en el servidor · ${esc(when(c.updated_at))}` : 'Nueva: sin guardar'}</span>
      </div>
    </form>`;
    const dirty = () => { state.dirty = true; state.armedSwitch = null; msg('Sin guardar', 'muted'); };
    $('#vault-title').addEventListener('input', (e) => { c.title = e.target.value; dirty(); });
    $('#vault-tags').addEventListener('input', (e) => { c.tags = e.target.value.split(',').map((t) => t.trim()).filter(Boolean); dirty(); });
    $('#vault-body').addEventListener('input', (e) => { c.body = e.target.value; dirty(); });
    main.querySelectorAll('[data-vmode]').forEach((b) => b.addEventListener('click', () => { state.mode = b.dataset.vmode; renderEditor(); }));
    $('#vault-attach').addEventListener('click', () => $('#vault-file').click());
    $('#vault-file').addEventListener('change', async (e) => {
      for (const file of e.target.files) {
        if (file.size > 15 * 1024 * 1024) { msg(`${file.name} supera 15 MB`, 'bad'); continue; }
        const bytes = new Uint8Array(await file.arrayBuffer());
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        c.files = [...(c.files || []), { name: file.name, data: btoa(bin) }];
      }
      state.dirty = true;
      renderEditor();
      msg('Sin guardar', 'muted');
    });
    main.querySelectorAll('.vault-rm').forEach((b) => b.addEventListener('click', () => { c.files.splice(Number(b.dataset.i), 1); state.dirty = true; renderEditor(); msg('Sin guardar', 'muted'); }));
    main.querySelectorAll('.vault-dl').forEach((b) => b.addEventListener('click', () => {
      const f = c.files[Number(b.dataset.i)];
      const bin = atob(f.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes]));
      const a = Object.assign(document.createElement('a'), { href: url, download: f.name });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }));
    $('#vault-editor').addEventListener('submit', save);
    $('#vault-delete')?.addEventListener('click', remove);
    if (!c.id) $('#vault-title').focus();
  }

  async function open(id) {
    if (!guard(id)) return;
    msg('Descifrando…');
    try {
      state.current = await api('GET', `/${id}`);
      state.dirty = false;
      state.armedDelete = false;
      state.mode = 'view';
      renderEditor();
      renderList();
    } catch (e) { handle(e); }
  }

  function startNew() {
    if (!guard('new')) return;
    state.current = { id: null, title: '', tags: [], body: '', files: [], version: null };
    state.dirty = false;
    state.mode = 'edit';
    renderEditor();
    renderList();
  }

  async function save(ev) {
    ev.preventDefault();
    const c = state.current;
    $('#vault-save').disabled = true;
    msg('Cifrando y guardando…');
    try {
      const r = await api('POST', '/entry', { id: c.id || undefined, title: c.title, tags: c.tags, body: c.body, files: c.files, baseVersion: c.version ?? null });
      state.dirty = false;
      await refreshList();
      await open(r.id);
      msg('Guardado: cifrado en este PC y respaldado en el servidor.', 'good');
    } catch (e) { handle(e); } finally { const b = $('#vault-save'); if (b) b.disabled = false; }
  }

  async function remove() {
    const btn = $('#vault-delete');
    if (!state.armedDelete) {
      state.armedDelete = true;
      btn.textContent = '¿Seguro? Clic otra vez';
      msg('Se borrará del servidor. Solo quedará en los respaldos diarios del servidor.', 'bad');
      return;
    }
    try {
      await api('DELETE', `/${state.current.id}`);
      state.current = null;
      state.dirty = false;
      await refreshList();
      main.innerHTML = `<div class="lib-empty"><h2>${ic('lock')} Información relevante</h2><p>Eliminada. Elige otra o crea una nueva.</p></div>`;
    } catch (e) { handle(e); }
  }

  function handle(e) {
    if (e.locked) { load(); return; }
    msg(e.message, 'bad');
  }

  async function refreshList() {
    state.entries = await api('GET');
    renderList();
  }

  // --- Carga -----------------------------------------------------------------------------------------

  async function load() {
    main.innerHTML = '<p class="lib-hint">Cargando…</p>';
    let st;
    try { st = await api('GET', '/status'); } catch (e) { main.innerHTML = `<p class="lib-msg bad">${esc(e.message)}</p>`; return; }
    $('#vault-new').disabled = !st.unlocked;
    $('#vault-lock').disabled = !st.unlocked;
    if (!st.unlocked) { renderGate(st); return; }
    try { await refreshList(); } catch (e) { handle(e); return; }
    if (!state.current) {
      main.innerHTML = `<div class="lib-empty"><h2>${ic('lock')} Información relevante</h2>
        <p>${state.entries.length ? 'Elige una a la izquierda o crea una nueva.' : 'Todavía no hay nada. Guarda aquí lo que no debe perderse si se daña tu PC: accesos a servidores, decisiones del negocio, contactos, procedimientos de despliegue…'}</p></div>`;
    }
  }

  async function changePass() {
    main.innerHTML = `<div class="vault-gate team-card">
      <h2>Cambiar la contraseña de la bóveda</h2>
      <p class="lib-hint">Se vuelve a cifrar todo con la contraseña nueva. Los otros PC del administrador tendrán que escribirla de nuevo.</p>
      <label>Contraseña actual<input id="vault-cur" type="password" autocomplete="current-password"></label>
      <label>Nueva (mínimo 10 caracteres)<input id="vault-n1" type="password" autocomplete="new-password"></label>
      <label>Repite la nueva<input id="vault-n2" type="password" autocomplete="new-password"></label>
      <div class="lib-buttons"><button id="vault-do-change" type="button" class="primary">Cambiar</button><button id="vault-cancel" type="button">Cancelar</button></div>
      <p id="vault-msg" class="lib-msg"></p>
    </div>`;
    $('#vault-cancel').addEventListener('click', load);
    $('#vault-do-change').addEventListener('click', async (e) => {
      if ($('#vault-n1').value !== $('#vault-n2').value) return msg('Las contraseñas nuevas no coinciden.', 'bad');
      e.target.disabled = true;
      try {
        const r = await api('POST', '/change', { current: $('#vault-cur').value, next: $('#vault-n1').value });
        state.current = null;
        await load();
        main.insertAdjacentHTML('afterbegin', `<p class="lib-msg good">Contraseña cambiada: ${r.entries} entrada(s) cifradas de nuevo.</p>`);
      } catch (err) { msg(err.message, 'bad'); e.target.disabled = false; }
      return null;
    });
  }

  $('#vault-new').addEventListener('click', startNew);
  $('#vault-search').addEventListener('input', renderList);
  $('#vault-lock').addEventListener('click', async () => {
    await api('POST', '/lock', {});
    state.current = null;
    state.entries = [];
    load();
  });
  $('#vault-change').addEventListener('click', changePass);
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 's' && !$('#vault-view').hidden && $('#vault-editor')) {
      e.preventDefault();
      $('#vault-editor').requestSubmit();
    }
  });

  // La pestaña solo aparece para el administrador.
  fetch('/api/team').then((r) => r.json()).then((t) => { $('#vault-tab').hidden = !(t.connected && t.role === 'admin'); }).catch(() => {});
  document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => {
    if (tab.dataset.view !== 'vault-view') return;
    document.querySelector('header .controls').style.visibility = 'hidden';
    if (!state.loaded) { state.loaded = true; load(); }
  }));
})();
