// Pestaña "Equipo" (antes un panel de la Biblioteca). El hub es la casa del equipo: biblioteca,
// proyectos (nombre + repos de GitHub), usuarios con rol, hechos y notas. Aquí
// se sincroniza a mano, se resuelven conflictos, se ve qué carpetas y repos
// tener, y el administrador gestiona proyectos, accesos, invitaciones,
// novedades y respaldo. Las claves nunca llegan al navegador.
(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const L = () => window.AgentsLib;
  const box = $('#lib-team');
  const ROLE = { admin: 'administrador', editor: 'editor', viewer: 'lector' };
  const state = { lastInvite: null, recoveryCode: null, armed: null, lastSync: null, view: null };

  async function api(method, path = '', body) {
    const res = await fetch(`/api/team${path}`, {
      method,
      // El visor solo acepta cambios con JSON (writeAllowed): un DELETE sin cuerpo también lo lleva.
      headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body === undefined ? {} : body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    return data;
  }

  const when = (iso) => (iso ? new Date(iso.includes('T') ? iso : `${iso.replace(' ', 'T')}Z`).toLocaleString() : 'nunca');
  const home = () => (L().state.data.clients.find((c) => c.id === 'claude')?.skillsDir || '').replace(/\/\.claude\/skills$/, '');
  const short = (p) => (home() && p && p.startsWith(home()) ? `~${p.slice(home().length)}` : p);

  function msg(el, text, tone = '') {
    const m = (el && el.querySelector('.team-msg')) || box.querySelector('.team-msg');
    if (!m) return;
    m.textContent = text;
    m.className = `team-msg lib-msg ${tone}`;
  }

  function armed(key, button, label) {
    if (state.armed === key) { state.armed = null; return true; }
    state.armed = key;
    button.textContent = label;
    return false;
  }

  async function busy(button, fn) {
    const card = button.closest('.team-card') || box;
    button.disabled = true;
    try { await fn(); } catch (e) { msg(card, e.message, 'bad'); } finally { button.disabled = false; }
  }

  const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
  const copyable = (id, value, mono = true) => `<div class="team-link"><input id="${id}" type="text" readonly value="${esc(value)}" class="${mono ? 'mono' : ''}"><button type="button" data-copy="${id}">Copiar</button></div>`;

  // --- Sin equipo ---------------------------------------------------------------------------

  function renderDisconnected() {
    box.innerHTML = `
      <h2>${ic('users')} Equipo</h2>
      <p class="lib-hint">El servidor del equipo (hub) guarda la biblioteca, los proyectos con sus repos de GitHub, los usuarios y los hechos y notas de cada proyecto. Cada persona sincroniza cuando quiere.</p>
      <div class="team-grid three">
        <div class="team-card">
          <h3>Soy el administrador</h3>
          <p class="lib-hint">Pega la dirección del hub y la clave que mostró al arrancar. Tu biblioteca personal pasará al equipo (queda un respaldo).</p>
          <label>Dirección del hub<input id="team-hub" type="url" placeholder="https://agents.tudominio.com" autocomplete="off" spellcheck="false"></label>
          <label>Clave de administrador<input id="team-token" type="password" placeholder="arh_admin_…" autocomplete="off"></label>
          <button id="team-connect" type="button" class="primary">Conectar</button>
          <p class="team-msg lib-msg"></p>
        </div>
        <div class="team-card">
          <h3>Recuperar el administrador</h3>
          <p class="lib-hint">¿Se dañó tu PC? Con el código de recuperación vuelves a ser administrador aquí y recibes todo del hub.</p>
          <label>Dirección del hub<input id="team-rhub" type="url" placeholder="https://agents.tudominio.com" autocomplete="off" spellcheck="false"></label>
          <label>Código de recuperación<input id="team-rcode" type="password" placeholder="arh_rec_…" autocomplete="off"></label>
          <button id="team-restore" type="button">Recuperar</button>
          <p class="team-msg lib-msg"></p>
        </div>
        <div class="team-card">
          <h3>Me invitaron</h3>
          <p class="lib-hint">Pega el enlace del administrador. Te diremos qué carpetas crear y qué repos clonar.</p>
          <label>Enlace de invitación<input id="team-link" type="url" placeholder="https://…/i/…" autocomplete="off" spellcheck="false"></label>
          <label>Tu nombre<input id="team-name" type="text" placeholder="Así te verá el administrador" maxlength="60"></label>
          <label>Carpeta del equipo (opcional)<input id="team-dir" type="text" placeholder="~/nombre-del-equipo" spellcheck="false"></label>
          <button id="team-join" type="button" class="primary">Unirme</button>
          <p class="team-msg lib-msg"></p>
        </div>
        <div class="team-card">
          <h3>Ya tengo usuario: entrar desde este PC</h3>
          <p class="lib-hint">Con el usuario y la contraseña que creaste en la pestaña Mi cuenta, o con un enlace creado en un PC donde ya entraste (o por el administrador). Recibirás tus proyectos, la biblioteca, los hechos y notas, y tus skills y agentes de cada proyecto.</p>
          <b>Con tu usuario y contraseña</b>
          <label>Dirección del equipo<input id="team-pw-hub" type="url" placeholder="https://agents.tu-dominio.com" autocomplete="url" spellcheck="false"></label>
          <label>Usuario<input id="team-pw-user" type="text" autocomplete="username" spellcheck="false"></label>
          <label>Contraseña<input id="team-pw-pass" type="password" autocomplete="current-password"></label>
          <button id="team-pw-login" type="button" class="primary">Entrar</button>
          <b>O con un enlace de inicio de sesión</b>
          <label>Enlace<input id="team-login-link" type="url" placeholder="https://…/l/…" autocomplete="off" spellcheck="false"></label>
          <label>Carpeta del equipo (opcional)<input id="team-login-dir" type="text" placeholder="~/nombre-del-equipo" spellcheck="false"></label>
          <button id="team-login" type="button">Entrar con el enlace</button>
          <p class="team-msg lib-msg"></p>
        </div>
      </div>`;
    // Tras cerrar sesión, se rellena la dirección del equipo del último usuario.
    api('GET').then((t) => {
      if (!t.last) return;
      if (!$('#team-pw-hub').value) $('#team-pw-hub').value = t.last.hub;
      if (t.last.username && !$('#team-pw-user').value) $('#team-pw-user').value = t.last.username;
    }).catch(() => {});
    $('#team-pw-login').addEventListener('click', (e) => busy(e.target, async () => {
      const r = await api('POST', '/login-password', { hub: $('#team-pw-hub').value.trim(), username: $('#team-pw-user').value.trim(), password: $('#team-pw-pass').value, workspace: $('#team-login-dir').value.trim() });
      $('#team-pw-pass').value = '';
      state.lastSync = r;
      const found = (r.found || []).filter((x) => x.found.length).map((x) => `«${x.name}» en ${short(x.folder)}`);
      await afterChange(`Entraste como ${r.name} (${ROLE[r.role]}).${found.length ? ` Encontré en este PC: ${found.join(', ')}.` : ''}`);
    }));
    $('#team-pw-pass').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#team-pw-login').click(); });
    $('#team-login').addEventListener('click', (e) => busy(e.target, async () => {
      const r = await api('POST', '/login', { link: $('#team-login-link').value, workspace: $('#team-login-dir').value.trim() });
      state.lastSync = r;
      const found = (r.found || []).filter((x) => x.found.length).map((x) => `«${x.name}» en ${short(x.folder)}`);
      await afterChange(`Entraste como ${r.name} (${ROLE[r.role]}).${found.length ? ` Encontré en este PC: ${found.join(', ')}.` : ''}`);
    }));
    $('#team-connect').addEventListener('click', (e) => busy(e.target, async () => {
      const r = await api('POST', '/connect', { hub: $('#team-hub').value, token: $('#team-token').value });
      state.lastSync = r;
      await afterChange(r.moved && (r.moved.skills || r.moved.agents)
        ? `Conectado. Tu biblioteca (${r.moved.skills} skills, ${r.moved.agents} agentes) pasó al equipo y se subió.`
        : 'Conectado como administrador.');
    }));
    $('#team-restore').addEventListener('click', (e) => busy(e.target, async () => {
      const r = await api('POST', '/restore', { hub: $('#team-rhub').value, code: $('#team-rcode').value });
      state.recoveryCode = r.recoveryCode;
      state.lastSync = r;
      await afterChange('Recuperado: vuelves a ser administrador y recibiste todo del hub.');
    }));
    $('#team-join').addEventListener('click', (e) => busy(e.target, async () => {
      const r = await api('POST', '/join', { link: $('#team-link').value, name: $('#team-name').value, workspace: $('#team-dir').value.trim() });
      state.lastSync = r;
      await afterChange(`Te uniste como ${ROLE[r.role]}. Mira abajo qué carpetas y repos tener.`);
    }));
  }

  // --- Común: sincronizar, conflictos, guía de carpetas ---------------------------------------------

  function syncCard(t) {
    const r = state.lastSync;
    const pend = t.pending.length
      ? `<p>${t.pending.length} cambio(s) de biblioteca sin subir: ${t.pending.map((p) => `<code>${esc(p.name)}</code> <span class="proj-muted">(${{ new: 'nuevo', edit: 'editado', delete: 'borrado' }[p.change]})</span>`).join(', ')}</p>`
      : '';
    const conflicts = t.conflicts.length ? `<div class="team-conflicts"><b>Conflictos</b>${t.conflicts.map((k) => {
      const [kind, name] = k.split('/');
      return `<div class="team-row"><span>Alguien cambió <code>${esc(name)}</code> en el equipo mientras tú también lo cambiabas.</span>
        <button type="button" class="team-resolve" data-kind="${kind}" data-name="${esc(name)}" data-choice="theirs">Usar la del equipo</button>
        <button type="button" class="team-resolve" data-kind="${kind}" data-name="${esc(name)}" data-choice="mine">Subir la mía encima</button></div>`;
    }).join('')}</div>` : '';
    const fold = r && r.folders ? r.folders : null;
    const result = r ? `<p class="lib-msg good">Subido: ${r.pushed.items} cambio(s) y ${r.pushed.notes} hecho(s)/nota(s)${fold && fold.uploaded ? `, ${fold.uploaded} archivo(s) de carpetas compartidas` : ''} · Recibido: ${r.pulled.items} cambio(s) y ${r.pulled.notes} hecho(s)/nota(s)${fold && (fold.downloaded || fold.removed) ? `, ${fold.downloaded} archivo(s) descargado(s)${fold.removed ? ` y ${fold.removed} quitado(s)` : ''}` : ''}${r.unplaced ? ` · ${r.unplaced} nota(s) esperan a que clones su proyecto` : ''}</p>
      ${(r.addedRepos || []).length ? `<p class="lib-msg good">Repos nuevos añadidos al equipo: ${r.addedRepos.map((x) => `<code>${esc(x.project)}/${esc(x.path)}</code> ← ${esc(x.slug)}`).join(', ')}</p>` : ''}
      ${(r.newRequired || []).length ? `<div class="team-conflicts warn"><b>Repo(s) requerido(s) nuevo(s): clónalos</b>${r.newRequired.map((x, i) => `<div><code>${esc(x.project)}/${esc(x.path)}</code> ← ${esc(x.slug)}</div>${copyable(`newreq-${i}`, x.clone)}`).join('')}</div>` : ''}
      ${fold && fold.skipped.length ? `<p class="lib-msg bad">No se actualizaron porque los cambiaste en este PC: ${fold.skipped.map((x) => `<code>${esc(x)}</code>`).join(', ')}. Bórralos o renómbralos para recibir la versión del equipo.</p>` : ''}` : '';
    return `<div class="team-card">
      <h3>Sincronizar</h3>
      <p class="lib-hint">${t.role === 'viewer' ? 'Baja la biblioteca, los proyectos y los hechos y notas del equipo.' : 'Sube tus cambios de la biblioteca del equipo y los hechos y notas de tus proyectos; baja lo de los demás.'} Última: <b>${esc(when(t.lastSync))}</b></p>
      ${pend}${conflicts}
      <div class="team-row"><button id="team-sync" type="button" class="primary">${ic('refresh-cw')} Sincronizar ahora</button></div>
      ${result}
      ${t.lastError ? `<p class="lib-msg bad">Último error: ${esc(t.lastError)}</p>` : ''}
      <p class="team-msg lib-msg"></p>
    </div>`;
  }

  function guideCard(guide, t) {
    if (!guide.length) return `<div class="team-card"><h3>Tus proyectos</h3><p class="lib-hint">${t.role === 'admin' ? 'Todavía no compartiste proyectos: hazlo abajo.' : 'El administrador todavía no te asignó proyectos.'}</p></div>`;
    const lastSync = Object.fromEntries((t.projects || []).map((p) => [p.id, p.lastSync]));
    const SOURCE = { chosen: 'elegida por ti o encontrada en este PC', local: 'la de tu proyecto local', team: 'sugerida por el equipo' };
    return `<div class="team-card"><h3>Tus proyectos y carpetas</h3>
      <p class="lib-hint"><b>¿Ya tienes los repos clonados?</b> No los vuelvas a clonar: <b>Buscar en este PC</b> los encuentra por su remoto de GitHub, o indica con <b>Cambiar carpeta</b> dónde está el proyecto entero. Solo hay que clonar lo que falte, dentro de esa carpeta.</p>
      <div class="team-row"><button type="button" id="team-discover">${ic('folder-open')} Buscar en este PC</button>
        <button type="button" id="team-codetools" title="Indexar los repos en codebase-memory-mcp y crear su grafo con graphify (sin IA)">Preparar grafo e índice</button><span class="team-msg lib-msg"></span></div>
      ${toolsNote()}
      ${guide.map((p) => `<div class="team-guide">
        <div class="team-row"><b>${ic('folder')} ${esc(p.name)}</b> <span class="proj-muted" title="${esc(SOURCE[p.folderSource] || '')}">${esc(short(p.folder))}</span> <span class="lib-chip ${p.repos.filter((x) => x.required && !x.root).length ? 'pending' : 'ok'}">${p.roots.length}/${p.repos.length} repos</span>
          <span class="proj-muted">sincronizado: ${esc(when(lastSync[p.id]))}</span>
          <span class="team-spacer"></span>
          <button type="button" class="team-locate-toggle" data-id="${p.id}">Cambiar carpeta</button>
          <button type="button" class="team-open-project" data-id="${p.id}">Ver proyecto</button>
          <button type="button" class="team-sync-project" data-id="${p.id}" title="Sube y baja solo los hechos, notas y documentos de este proyecto">${ic('refresh-cw')} Sincronizar</button></div>
        <div class="team-locate" data-id="${p.id}" hidden>
          <span class="proj-muted">Carpeta que contiene el proyecto entero (sus repos se buscan dentro, se llamen como se llamen):</span>
          <div class="team-row"><input type="text" class="team-locate-input" value="${esc(short(p.folder))}" spellcheck="false" aria-label="Carpeta del proyecto ${esc(p.name)}">
          <button type="button" class="primary team-locate-go" data-name="${esc(p.name)}">Usar esta carpeta</button>
          ${p.folderSource === 'chosen' ? `<button type="button" class="team-locate-reset" data-name="${esc(p.name)}">Volver a la sugerida</button>` : ''}</div>
        </div>
        <p class="proj-muted team-guide-src">Carpeta ${esc(SOURCE[p.folderSource] || '')}.${p.repos.some((x) => !x.root) ? ' Si ya tienes lo que falta en otra parte, no lo clones: cambia la carpeta o búscalo en este PC.' : ''}</p>
        ${p.repos.map((r, i) => `<div class="team-guide-repo">
          <span>${r.root ? ic('check', 'ok') : r.required ? ic('x', 'bad') : ic('circle')} <code>${esc(r.path)}</code> <span class="proj-muted">${esc(r.slug)}</span> <span class="lib-tag ${r.required && !r.root ? 'bad' : ''}">${r.required ? 'requerido' : 'opcional'}</span></span>
          ${r.root ? toolChips(r.root) : ''}
          ${r.root ? `<span class="proj-muted">${esc(short(r.root))}${r.manual ? ' · ruta elegida a mano' : ''}${r.manualMismatch ? ' · <b class="bad-text">su remoto no es este repo</b>' : ''}</span>` : copyable(`clone-${p.id}-${i}`, r.clone)}
          <button type="button" class="proj-link team-repo-path" data-name="${esc(p.name)}" data-path="${esc(r.path)}" data-cur="${esc(short(r.root || r.expected))}" data-manual="${r.manual ? 1 : ''}">Cambiar ruta</button>
        </div>`).join('')}
        ${(p.folders || []).map((f) => `<div class="team-guide-repo">
          <span>${ic('folder-open')} <code>${esc(f.path)}</code> <span class="proj-muted">carpeta compartida · ${f.files} archivo(s), ${fmtSize(f.size)}</span></span>
          <span class="proj-muted">${esc(short(f.target))}</span>
        </div>`).join('')}
      </div>`).join('')}</div>`;
  }

  // Grafo (graphify) e índice (codebase-memory-mcp) de cada repo.
  function toolChips(root) {
    const st = state.tools && state.tools.status;
    const r = st && st.repos[root];
    if (!st || !r) return '';
    const chip = (on, label, tip) => `<span class="lib-tag ${on ? '' : 'bad'}" title="${esc(tip)}">${on ? '✓' : '✗'} ${label}</span>`;
    return `${st.tools['codebase-memory-mcp'] ? chip(r.indexed, 'índice', 'codebase-memory-mcp') : ''} ${st.tools.graphify ? chip(r.graph, 'grafo', `graphify${r.hook ? ' · se actualiza en cada commit' : ''}`) : ''}`;
  }
  function toolsNote() {
    const t = state.tools;
    if (!t || !t.enabled) return '';
    return (t.missing || []).map((m) => `<p class="lib-hint">Falta <b>${esc(m.name)}</b> en este PC (para el grafo y el índice de los repos). Para instalarlo:</p><pre class="team-pre">${esc(m.install.join('\n'))}</pre>`).join('');
  }

  function syncResult(r) {
    const fold = r.folders || { uploaded: 0, downloaded: 0, removed: 0, skipped: [] };
    return `Subido: ${r.pushed.notes} hecho(s)/nota(s)${fold.uploaded ? `, ${fold.uploaded} archivo(s)` : ''} · Recibido: ${r.pulled.notes} hecho(s)/nota(s)${fold.downloaded || fold.removed ? `, ${fold.downloaded} archivo(s) descargado(s)${fold.removed ? ` y ${fold.removed} quitado(s)` : ''}` : ''}${r.unplaced ? ` · ${r.unplaced} nota(s) esperan a que clones el repo` : ''}${fold.skipped.length ? ` · no se actualizaron (los cambiaste aquí): ${fold.skipped.join(', ')}` : ''}`;
  }

  function wireCommon() {
    $('#team-sync').addEventListener('click', (e) => busy(e.target, async () => {
      state.lastSync = await api('POST', '/sync', {});
      await afterChange(state.lastSync.conflicts.length ? `Sincronizado con ${state.lastSync.conflicts.length} conflicto(s).` : 'Sincronizado.');
    }));
    box.querySelectorAll('.team-resolve').forEach((b) => b.addEventListener('click', () => busy(b, async () => {
      await api('POST', '/resolve', { kind: b.dataset.kind, name: b.dataset.name, choice: b.dataset.choice });
      await afterChange(b.dataset.choice === 'mine' ? 'Listo: tu versión se subirá al sincronizar.' : 'Listo: ahora tienes la versión del equipo.');
    })));
    box.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
      const input = document.getElementById(b.dataset.copy);
      try { await navigator.clipboard.writeText(input.value); b.textContent = '¡Copiado!'; } catch { input.select(); }
    }));
    $('#team-codetools')?.addEventListener('click', (e) => busy(e.target, async () => {
      const r = await api('POST', '/code-tools', {});
      const repos = Object.values(r.repos);
      await afterChange(`Listo: ${repos.filter((x) => x.indexed).length}/${repos.length} repos indexados, ${repos.filter((x) => x.graph).length}/${repos.length} con grafo.`);
    }));
    box.querySelectorAll('.team-open-project').forEach((b) => b.addEventListener('click', () => openProject(Number(b.dataset.id))));
    // ¿Ya tienes el proyecto? Buscar en el PC o indicar su carpeta.
    $('#team-discover')?.addEventListener('click', (e) => busy(e.target, async () => {
      const r = await api('POST', '/discover', {});
      const found = r.filter((x) => x.found.length);
      await afterChange(found.length
        ? `Encontrado en este PC: ${found.map((x) => `«${x.name}» en ${short(x.folder)} (${x.found.length} repo(s)${x.missing.length ? `, faltan ${x.missing.length}` : ''})`).join(' · ')}`
        : 'No encontré en este PC repos de tus proyectos. Si están en otra carpeta, usa «Cambiar carpeta».');
    }));
    box.querySelectorAll('.team-locate-toggle').forEach((b) => b.addEventListener('click', () => {
      const el = box.querySelector(`.team-locate[data-id="${b.dataset.id}"]`);
      el.hidden = !el.hidden;
      if (!el.hidden) el.querySelector('input').focus();
    }));
    const locate = (btn, folder) => busy(btn, async () => {
      const r = await api('POST', '/locate', { project: btn.dataset.name, folder });
      await afterChange(`«${r.name}» → ${short(r.folder)}: ${r.found.length} repo(s) encontrados${r.missing.length ? `, faltan ${r.missing.map((x) => x.path).join(', ')} (clónalos dentro de esa carpeta)` : '; no hay que clonar nada'}.`);
    });
    box.querySelectorAll('.team-locate-go').forEach((b) => b.addEventListener('click', () => {
      const v = b.closest('.team-locate').querySelector('input').value.trim();
      locate(b, v); // el PC expande ~ a tu carpeta personal
    }));
    box.querySelectorAll('.team-locate-reset').forEach((b) => b.addEventListener('click', () => locate(b, null)));
    // Ruta de un repo concreto, elegida a mano.
    box.querySelectorAll('.team-repo-path').forEach((b) => b.addEventListener('click', () => {
      const row = b.closest('.team-guide-repo');
      if (row.querySelector('.team-repo-edit')) return;
      const ed = document.createElement('div');
      ed.className = 'team-row team-repo-edit';
      ed.innerHTML = `<input type="text" class="team-locate-input" value="${esc(b.dataset.cur)}" spellcheck="false" aria-label="Ruta del repo ${esc(b.dataset.path)}">
        <button type="button" class="primary">Usar esta ruta</button>${b.dataset.manual ? '<button type="button" class="rp-auto">Buscarlo solo</button>' : ''}`;
      row.after(ed);
      const go = (folder) => busy(ed.querySelector('button'), async () => {
        const r = await api('POST', '/locate-repo', { project: b.dataset.name, path: b.dataset.path, folder });
        await afterChange(r.root ? `${r.path} de «${r.project}» → ${short(r.root)}${r.mismatch ? ' (ojo: el remoto de esa carpeta no es este repo)' : ''}.` : `${r.path} de «${r.project}» se vuelve a buscar solo.`);
      });
      ed.querySelector('.primary').addEventListener('click', () => go(ed.querySelector('input').value.trim()));
      ed.querySelector('.rp-auto')?.addEventListener('click', () => go(null));
      ed.querySelector('input').focus();
    }));
    box.querySelectorAll('.team-sync-project').forEach((b) => b.addEventListener('click', () => busy(b, async () => {
      const r = await api('POST', `/projects/${b.dataset.id}/sync`, {});
      await afterChange(`«${r.projects[0] ? r.projects[0].name : 'Proyecto'}» sincronizado. ${syncResult(r)}`);
    })));
    const leave = $('#team-leave');
    leave?.addEventListener('click', () => busy(leave, async () => {
      if (!armed('leave', leave, '¿Seguro? Clic otra vez')) {
        msg(box, $('#team-leave').dataset.warning, 'bad');
        return;
      }
      await api('POST', '/leave', {});
      state.lastInvite = null;
      state.lastSync = null;
      await afterChange('');
    }));
  }

  // --- Administrador ------------------------------------------------------------------------------------

  // A quién llega algo: todo el equipo, equipos o personas.
  function visibility(p, a) {
    if (p.general) return 'Todo el equipo (General)';
    const g = (p.groups || []).map((id) => (a.groups.find((x) => x.id === id) || {}).name).filter(Boolean);
    const u = (p.access || []).map((id) => (a.users.find((x) => x.id === id) || {}).name).filter(Boolean);
    return [...g.map((x) => `equipo ${x}`), ...u].join(', ') || 'Solo administradores';
  }

  // --- Equipos: los grupos con su gente, quién trabaja ahora y qué proyectos ve cada uno -------------
  const initials = (n) => String(n || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  const isActiveNow = (u, now) => window.AgentsPresence.isActive(u.presence, now);

  function personRow(u, dir) {
    return `<li class="tg-person">
      <span class="user-avatar" aria-hidden="true">${esc(initials(u.name))}</span>
      <div class="tg-who"><b>${esc(u.name)}</b>${u.id === dir.me ? ' <span class="proj-muted">(tú)</span>' : ''}
        <div class="proj-muted">${esc(ROLE[u.role] || u.role)} · visto ${esc(when(u.last_seen))}</div></div>
      <span class="tg-pres" data-presence-user="${u.id}">${window.AgentsPresence.html(u.presence, dir.now)}</span>
    </li>`;
  }

  function teamBlock({ id, name, people, projects, note }, dir, isAdmin) {
    const online = people.filter((u) => isActiveNow(u, dir.now)).length;
    const candidates = dir.users.filter((u) => u.role !== 'admin');
    return `<section class="tgroup" ${id ? `data-group="${id}"` : ''}>
      <div class="tgroup-head">
        <h4>${ic('users')} ${esc(name)}</h4>
        <span class="lib-chip">${people.length} persona(s)</span>
        ${online ? `<span class="lib-chip ok">${online} activa(s) ahora</span>` : ''}
        <span class="team-spacer"></span>
        ${isAdmin && id ? `<button type="button" class="tg-edit" title="Elegir quién está en este equipo">${ic('pencil')} Miembros</button>
          <button type="button" class="tg-rename">Renombrar</button>
          <button type="button" class="danger tg-del">Eliminar</button>` : ''}
      </div>
      ${note ? `<p class="lib-hint">${note}</p>` : ''}
      <div class="tg-projects"><span class="proj-muted">Ve:</span> ${projects.length ? projects.map((pr) => `<button type="button" class="lib-chip tg-project" data-id="${pr.id}" title="Abrir el proyecto">${ic('folder')} ${esc(pr.name)}</button>`).join(' ') : '<span class="proj-muted">ningún proyecto todavía</span>'}</div>
      ${isAdmin && id ? `<div class="tg-editor team-access" hidden>${candidates.length ? candidates.map((u) => `<label><input type="checkbox" class="tg-cb" value="${u.id}" ${people.some((x) => x.id === u.id) ? 'checked' : ''}> ${esc(u.name)}</label>`).join('') : '<span class="proj-muted">todavía no hay miembros invitados</span>'}
        <button type="button" class="primary tg-save">Guardar miembros</button></div>` : ''}
      ${people.length ? `<ul class="tg-people">${people.map((u) => personRow(u, dir)).join('')}</ul>` : '<p class="lib-hint">Nadie todavía.</p>'}
    </section>`;
  }

  function teamsCard(dir, a, isAdmin) {
    const byId = new Map(dir.users.map((u) => [u.id, u]));
    const order = (list) => [...list].sort((x, y) => (isActiveNow(y, dir.now) - isActiveNow(x, dir.now)) || x.name.localeCompare(y.name));
    const members = dir.users.filter((u) => u.role !== 'admin');
    const active = order(dir.users.filter((u) => isActiveNow(u, dir.now)));
    const general = dir.projects.filter((pr) => pr.general);
    const loose = members.filter((u) => !(u.groups || []).length);
    const invites = a ? a.invites.filter((i) => i.status === 'activa').length : 0;
    const blocks = [
      teamBlock({ name: 'General', people: order(dir.users), projects: general, note: 'Todas las personas del equipo están aquí. Lo que se comparte con General lo ve todo el mundo.' }, dir, isAdmin),
      ...dir.groups.map((g) => teamBlock({ id: g.id, name: g.name, people: order(g.members.map((id) => byId.get(id)).filter(Boolean)), projects: dir.projects.filter((pr) => pr.general || (pr.groups || []).includes(g.id)) }, dir, isAdmin)),
    ];
    return `<div class="team-card teams-card">
      <h3>Equipos</h3>
      <div class="tg-stats">
        <div><b>${dir.users.length}</b><span>personas</span></div>
        <div><b>${active.length}</b><span>activas ahora</span></div>
        <div><b>${dir.groups.length + 1}</b><span>equipos</span></div>
        <div><b>${dir.projects.length}</b><span>proyectos${isAdmin ? '' : ' que ves'}</span></div>
        ${isAdmin ? `<div><b>${invites}</b><span>invitaciones abiertas</span></div>` : ''}
      </div>
      ${active.length ? `<p class="tg-now">${ic('activity')} <b>Trabajando ahora:</b> ${active.map((u) => esc(u.name)).join(', ')}</p>` : ''}
      ${isAdmin && loose.length && dir.groups.length ? `<p class="lib-hint">Solo en General (sin equipo específico): ${loose.map((u) => esc(u.name)).join(', ')}.</p>` : ''}
      <div class="tg-grid">${blocks.join('')}</div>
      ${isAdmin ? `<div class="team-row tg-new"><input id="team-group-name" type="text" placeholder="Nombre del equipo nuevo (p. ej. Backend)" maxlength="40"><button id="team-group-add" type="button">${ic('plus')} Crear equipo</button>
        <span class="proj-muted">Para invitar gente o cambiar roles, ve a Miembros.</span></div>` : ''}
      <p class="team-msg lib-msg"></p>
    </div>`;
  }

  function wireTeams(dir) {
    const card = box.querySelector('.teams-card');
    if (!card) return;
    window.AgentsPresence.watch();
    card.querySelectorAll('.tg-project').forEach((b) => b.addEventListener('click', () => openProject(b.dataset.id)));
    $('#team-group-add')?.addEventListener('click', (e) => busy(e.target, async () => {
      const g = await api('POST', '/groups', { name: $('#team-group-name').value, members: [] });
      await render(`Equipo «${g.name}» creado. Pulsa «Miembros» para elegir quién está.`);
      box.querySelector(`.tgroup[data-group="${g.id}"] .tg-edit`)?.click();
    }));
    $('#team-group-name')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#team-group-add').click(); } });
    card.querySelectorAll('.tgroup[data-group]').forEach((sec) => {
      if (!sec.querySelector('.tg-edit')) return; // solo el administrador edita equipos
      const g = dir.groups.find((x) => x.id === Number(sec.dataset.group));
      sec.querySelector('.tg-edit').addEventListener('click', () => { const ed = sec.querySelector('.tg-editor'); ed.hidden = !ed.hidden; });
      sec.querySelector('.tg-save')?.addEventListener('click', (e) => busy(e.target, async () => {
        const members = [...sec.querySelectorAll('.tg-cb:checked')].map((x) => Number(x.value));
        await api('POST', '/groups', { id: g.id, name: g.name, members });
        await render(`Equipo «${g.name}»: ${members.length} persona(s).`);
      }));
      sec.querySelector('.tg-rename').addEventListener('click', () => {
        const head = sec.querySelector('.tgroup-head');
        if (sec.querySelector('.tg-rename-row')) return;
        head.insertAdjacentHTML('afterend', `<div class="team-row tg-rename-row"><input type="text" value="${esc(g.name)}" maxlength="40" aria-label="Nombre nuevo del equipo"><button type="button" class="primary">Guardar nombre</button><button type="button" class="tg-rename-cancel">Cancelar</button></div>`);
        const row = sec.querySelector('.tg-rename-row');
        const input = row.querySelector('input');
        input.focus(); input.select();
        row.querySelector('.tg-rename-cancel').addEventListener('click', () => row.remove());
        const save = row.querySelector('.primary');
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save.click(); } if (e.key === 'Escape') row.remove(); });
        save.addEventListener('click', () => busy(save, async () => {
          await api('POST', '/groups', { id: g.id, name: input.value.trim(), members: g.members });
          await render(`Equipo renombrado a «${input.value.trim()}».`);
        }));
      });
      sec.querySelector('.tg-del').addEventListener('click', (e) => busy(e.target, async () => {
        if (!armed(`grp${g.id}`, e.target, '¿Seguro? Sus miembros siguen en General')) return;
        await api('DELETE', `/groups/${g.id}`);
        await render(`Equipo «${g.name}» eliminado. Sus miembros siguen en General.`);
      }));
    });
  }

  function adminCards(a, localTags) {
    // Lo que hiciste tú mismo no es novedad (igual que la campanita); que alguien se una, sí.
    const myName = (a.users.find((u) => u.id === a.userId) || {}).name;
    const isNew = (e) => e.id > (a.lastSeenEvent || 0) && (e.user !== myName || e.type === 'join');
    const unseen = a.events.filter(isNew);
    const members = a.users.filter((u) => u.role !== 'admin' && !u.revoked);
    const projects = a.projects.map((p) => `<div class="team-project">
      <div class="team-row"><b>${ic('folder')} ${esc(p.name)}</b>
        <span class="lib-chip">${p.repos.length} repo(s)</span> <span class="lib-chip">${(p.folders || []).length} carpeta(s)</span>
        <span class="proj-muted">${ic('users')} ${esc(visibility(p, a))}</span>
        <span class="team-spacer"></span>
        <button type="button" class="primary team-open-project" data-id="${p.id}">Ver y gestionar</button></div>
    </div>`).join('');
    const sharable = localTags.filter((t) => !a.projects.some((p) => p.name.toLowerCase() === t.tag.toLowerCase()));
    return `
      <div class="team-card ${unseen.length ? 'highlight' : ''}">
        <h3>Novedades ${unseen.length ? `<span class="lib-chip pending">${unseen.length} sin ver</span>` : ''}</h3>
        ${a.events.length ? `<ul class="team-events">${a.events.slice(0, 15).map((e) => `<li class="${isNew(e) ? 'new' : ''}"><span class="proj-muted">${esc(when(e.at))}</span> ${esc(e.summary)}</li>`).join('')}</ul>` : '<p class="lib-hint">Nada todavía.</p>'}
        ${unseen.length ? `<button type="button" id="team-seen" data-id="${a.events[0].id}">Marcar como vistas</button>` : ''}
      </div>
      <div class="team-card">
        <h3>Proyectos del equipo</h3>
        <p class="lib-hint">Cada proyecto es un nombre con sus repos de GitHub (sin rutas), sus carpetas compartidas y sus hechos y notas. Ábrelo para ver todo lo que comparte y quién lo ve.</p>
        ${projects || '<p class="lib-hint">Ninguno todavía.</p>'}
        <div class="team-row">
          <select id="team-share-tag">${sharable.length ? sharable.map((t) => `<option value="${esc(t.tag)}">${esc(t.tag)} · ${t.roots.map((r) => esc(short(r))).join(', ')}</option>`).join('') : '<option value="">(no hay proyectos locales sin compartir: créalos en Proyectos)</option>'}</select>
          <button id="team-share" type="button" ${sharable.length ? '' : 'disabled'}>Compartir este proyecto</button>
        </div>
        <p class="team-msg lib-msg"></p>
      </div>
      <div class="team-card">
        <h3>Invitar a alguien</h3>
        <div class="team-row">
          <input id="team-note" type="text" placeholder="Para quién (opcional)" maxlength="120">
          <label class="team-inline">Rol <select id="team-role"><option value="viewer">lector</option><option value="editor">editor</option></select></label>
          <label class="team-inline">Caduca <select id="team-days"><option value="1">1 día</option><option value="7" selected>7 días</option><option value="30">30 días</option></select></label>
          <label class="team-inline">Usos <select id="team-uses"><option value="1" selected>1</option><option value="5">5</option><option value="20">20</option></select></label>
        </div>
        <div class="team-access">Equipos: <label><input type="checkbox" checked disabled> General</label>${a.groups.map((g) => `<label><input type="checkbox" class="team-invite-group" value="${g.id}"> ${esc(g.name)}</label>`).join('')}</div>
        <div class="team-access">Proyectos que verá: ${a.projects.length ? a.projects.map((p) => `<label><input type="checkbox" class="team-invite-project" value="${p.id}" ${p.general ? 'checked disabled title="Ya lo ve todo el equipo"' : ''}> ${esc(p.name)}</label>`).join('') : '<span class="proj-muted">comparte un proyecto primero</span>'}</div>
        <div class="team-row"><button id="team-invite" type="button" class="primary">Crear enlace</button></div>
        ${state.lastInvite ? `${copyable('team-invite-url', state.lastInvite.url)}<p class="lib-hint">Al abrirlo verá qué carpetas crear y qué repos clonar para quedar como tú. Envíalo solo a esa persona; este enlace no se vuelve a mostrar.</p>` : ''}
        ${a.invites.length ? `<table class="team-table"><tbody>${a.invites.slice(0, 10).map((i) => `<tr><td>${esc(i.note || '—')}</td><td>${ROLE[i.role]}</td><td><span class="lib-chip ${i.status === 'activa' ? 'pending' : i.status === 'usada' ? 'ok' : ''}">${esc(i.status)}</span> ${i.uses}/${i.max_uses}</td><td>caduca ${esc(when(i.expires_at))}</td><td>${i.status === 'activa' ? `<button type="button" class="team-revoke-invite" data-id="${i.id}">Revocar</button>` : ''}</td></tr>`).join('')}</tbody></table>` : ''}
        <p class="team-msg lib-msg"></p>
      </div>
      <div class="team-card">
        <h3>Reportes de actividad</h3>
        <p class="lib-hint">Lo que cada invitado hizo con agentes, por proyecto (diario o por sesión según cada proyecto).</p>
        <div class="team-row">
          <select id="rep-project"><option value="">Todos los proyectos</option>${a.projects.map((p) => `<option value="${p.id}">${esc(p.name)} · ${({ daily: 'diario', session: 'por sesión', off: 'desactivado' })[(p.share && p.share.reports) || 'daily']}</option>`).join('')}</select>
          <select id="rep-user"><option value="">Todos los miembros</option>${a.users.filter((u) => u.role !== 'admin').map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select>
          <select id="rep-days"><option value="1">Hoy</option><option value="7" selected>Últimos 7 días</option><option value="30">Últimos 30 días</option><option value="">Todo</option></select>
        </div>
        <div id="rep-list"><p class="lib-hint">Cargando…</p></div>
      </div>
      <div class="team-card">
        <h3>Usuarios</h3>
        <table class="team-table"><tbody>${a.users.map((u) => `<tr>
          <td><b>${esc(u.name)}</b>${u.id === a.userId ? ' <span class="proj-muted">(tú)</span>' : ''}${u.username ? `<div class="proj-muted">usuario: ${esc(u.username)}</div>` : '<div class="proj-muted">sin contraseña</div>'}</td>
          <td>${u.revoked ? '<span class="lib-chip conflict">revocado</span>' : `<select class="team-user-role" data-id="${u.id}" ${u.id === a.userId ? 'disabled' : ''}>${Object.entries(ROLE).filter(([k]) => k !== 'admin' || u.role === 'admin').map(([k, v]) => `<option value="${k}" ${u.role === k ? 'selected' : ''}>${v}</option>`).join('')}</select>`}</td>
          <td class="proj-muted">General${(u.groups || []).map((g) => `, ${esc((a.groups.find((x) => x.id === g) || {}).name || '')}`).join('')}</td>
          <td data-presence-user="${u.id}">${window.AgentsPresence.html(u.presence, a.now)}</td>
          <td class="proj-muted">visto ${esc(when(u.last_seen))}${(u.devices || []).length ? ` · ${u.devices.length + 1} PCs` : ''}</td>
          <td>${!u.revoked && u.id !== a.userId ? `<button type="button" class="team-user-login" data-id="${u.id}" data-name="${esc(u.name)}" title="Para que entre desde otro PC (p. ej. si perdió el suyo). Sirve una vez; eliges cuánto dura.">Enlace para entrar</button>${u.hasPassword ? ` <button type="button" class="team-user-pwreset" data-id="${u.id}" data-name="${esc(u.name)}" title="No ves su contraseña: se la quitas y la vuelve a crear tras entrar con un enlace">Quitar contraseña</button>` : ''} <button type="button" class="danger team-revoke-user" data-id="${u.id}">Quitar acceso</button>` : ''}</td>
        </tr>`).join('')}</tbody></table>
        <p class="team-msg lib-msg"></p>
      </div>
      <div class="team-card">
        <h3>Respaldo</h3>
        <p class="lib-hint">El hub guarda todo en su base y hace una copia diaria (se conservan 14). Además puedes descargar ahora un respaldo completo a este PC. Si se daña tu PC, recupera el acceso con tu código de recuperación (tarjeta «Recuperar el administrador» al desconectar).</p>
        <p>En el hub: ${a.counts.items} elementos de biblioteca, ${a.counts.notes} hechos y notas · copias diarias: ${a.backups.length ? esc(a.backups.slice(0, 3).join(', ')) : 'todavía ninguna'}</p>
        <div class="team-row">
          <button id="team-backup" type="button">Descargar respaldo a este PC</button>
          <input id="team-hubname" type="text" value="${esc(a.hub.name)}" maxlength="60" aria-label="Nombre del equipo">
          <button id="team-rename" type="button">Renombrar equipo</button>
        </div>
        <p class="team-msg lib-msg"></p>
      </div>`;
  }

  async function loadTeamReports() {
    const list = $('#rep-list');
    if (!list) return;
    const q = new URLSearchParams();
    if ($('#rep-project').value) q.set('project', $('#rep-project').value);
    if ($('#rep-user').value) q.set('user', $('#rep-user').value);
    const since = window.AgentsReports.sinceDays($('#rep-days').value);
    if (since) q.set('from', since);
    try {
      const rows = await api('GET', `/reports?${q}`);
      list.innerHTML = window.AgentsReports.render(rows, { empty: 'No hay reportes con esos filtros.' });
    } catch (e) { list.innerHTML = `<p class="lib-msg bad">${esc(e.message)}</p>`; }
  }

  function wireAdmin(a) {
    box.querySelectorAll('.team-user-pwreset').forEach((b) => b.addEventListener('click', () => busy(b, async () => {
      if (!armed(`pw-${b.dataset.id}`, b, '¿Seguro? Clic otra vez')) return;
      await api('DELETE', `/users/${b.dataset.id}/password`);
      await afterChange(`${b.dataset.name} ya no puede entrar con contraseña. Envíale un enlace para entrar: al abrirlo podrá crear una nueva.`);
    })));
    box.querySelectorAll('.team-user-login').forEach((b) => b.addEventListener('click', () => {
      const row = b.closest('tr');
      if (row.nextElementSibling && row.nextElementSibling.classList.contains('team-user-linkrow')) return;
      const pick = document.createElement('tr');
      pick.className = 'team-user-linkrow';
      const DEF = 1440;
      pick.innerHTML = `<td colspan="6"><div class="team-row"><span class="proj-muted">Enlace para que ${esc(b.dataset.name)} entre desde otro PC. Dura</span> <select class="team-dur" aria-label="Duración del enlace">${[[15, '15 minutos'], [30, '30 minutos'], [60, '1 hora'], [240, '4 horas'], [1440, '1 día'], [10080, '7 días']].map(([v, l]) => `<option value="${v}" ${v === DEF ? 'selected' : ''}>${l}</option>`).join('')}</select> <button type="button" class="primary team-user-link-go">Crear enlace</button></div><div class="team-user-link-out"></div></td>`;
      row.after(pick);
      pick.querySelector('.team-user-link-go').addEventListener('click', (ev) => busy(ev.target, async () => {
        const r = await api('POST', '/login-link', { userId: Number(b.dataset.id), minutes: Number(pick.querySelector('.team-dur').value) });
        pick.querySelector('.team-user-link-out').innerHTML = `<p class="lib-hint">Sirve una vez y caduca ${esc(new Date(`${r.expires_at.replace(' ', 'T')}Z`).toLocaleString())}. Envíaselo por un canal privado: al abrirlo puede crear su usuario y contraseña.</p>${copyable(`ulogin-${b.dataset.id}`, r.url)}`;
        pick.querySelectorAll('[data-copy]').forEach((c) => c.addEventListener('click', async () => {
          const input = document.getElementById(c.dataset.copy);
          try { await navigator.clipboard.writeText(input.value); c.textContent = '¡Copiado!'; } catch { input.select(); }
        }));
      }));
    }));
    window.AgentsPresence.watch();
    ['#rep-project', '#rep-user', '#rep-days'].forEach((sel) => $(sel)?.addEventListener('change', loadTeamReports));
    loadTeamReports();
    $('#team-seen')?.addEventListener('click', (e) => busy(e.target, async () => { await api('POST', '/seen', { id: Number(e.target.dataset.id) }); document.dispatchEvent(new Event('agents-ram:events-seen')); await render(); }));
    $('#team-share').addEventListener('click', (e) => busy(e.target, async () => {
      const p = await api('POST', '/share-tag', { tag: $('#team-share-tag').value });
      await openProject(p.id, `Proyecto «${p.name}» compartido con ${p.repos.length} repo(s). Elige abajo quién lo ve.`);
    }));
    $('#team-invite').addEventListener('click', (e) => busy(e.target, async () => {
      state.lastInvite = await api('POST', '/invites', {
        note: $('#team-note').value, role: $('#team-role').value, days: Number($('#team-days').value), uses: Number($('#team-uses').value),
        projectIds: [...box.querySelectorAll('.team-invite-project:checked:not(:disabled)')].map((x) => Number(x.value)),
        groupIds: [...box.querySelectorAll('.team-invite-group:checked')].map((x) => Number(x.value)),
      });
      await render();
      $('#team-invite-url')?.select();
    }));
    box.querySelectorAll('.team-revoke-invite').forEach((b) => b.addEventListener('click', () => busy(b, async () => {
      if (!armed(`inv${b.dataset.id}`, b, '¿Seguro?')) return;
      await api('DELETE', `/invites/${b.dataset.id}`);
      await render();
    })));
    box.querySelectorAll('.team-user-role').forEach((sel) => sel.addEventListener('change', () => busy(sel, async () => {
      await api('PUT', `/users/${sel.dataset.id}`, { role: sel.value });
      await render('Rol actualizado.');
    })));
    box.querySelectorAll('.team-revoke-user').forEach((b) => b.addEventListener('click', () => busy(b, async () => {
      if (!armed(`usr${b.dataset.id}`, b, '¿Seguro? Clic otra vez')) return;
      await api('DELETE', `/users/${b.dataset.id}`);
      await render();
    })));
    $('#team-backup').addEventListener('click', (e) => busy(e.target, async () => {
      const r = await api('POST', '/backup', {});
      msg(e.target.closest('.team-card'), `Guardado en ${short(r.file)}: ${r.items} elementos, ${r.notes} notas, ${r.projects} proyectos, ${r.users} usuarios.`, 'good');
    }));
    $('#team-rename').addEventListener('click', (e) => busy(e.target, async () => {
      await api('PUT', '/hub', { name: $('#team-hubname').value });
      await afterChange('Equipo renombrado.');
    }));
  }

  // --- Página de un proyecto: qué se comparte, quién lo ve, sincronizar --------------------------------

  async function openProject(id, note) {
    state.view = { project: Number(id) };
    state.notesFilter = '';
    await render(note);
  }

  function projectPage(d, t, a, guide) {
    const p = d.project;
    const g = guide.find((x) => x.id === p.id) || { repos: [], folders: [] };
    const isAdmin = t.role === 'admin';
    const lastSync = ((t.projects || []).find((x) => x.id === p.id) || {}).lastSync;
    const repoRows = p.repos.map((r, i) => {
      const local = g.repos.find((x) => x.slug === r.slug) || {};
      return `<div class="team-guide-repo">
        <span>${local.root ? ic('check', 'ok') : r.required ? ic('x', 'bad') : ic('circle')} <code>${esc(r.path)}</code> <a class="proj-badge repo" href="${esc(r.web)}" target="_blank" rel="noopener noreferrer">${esc(r.slug)}</a></span>
        ${isAdmin ? `<label class="team-inline"><input type="checkbox" class="team-required" data-slug="${esc(r.slug)}" ${r.required ? 'checked' : ''}> requerido</label>` : `<span class="lib-tag">${r.required ? 'requerido' : 'opcional'}</span>`}
        ${local.root ? `<span class="proj-muted">en este PC: ${esc(short(local.root))}</span>` : local.clone ? copyable(`pclone-${i}`, local.clone) : ''}
      </div>`;
    }).join('') || '<p class="lib-hint">Sin repos.</p>';
    const folderRows = p.folders.map((f) => {
      const local = (g.folders || []).find((x) => x.id === f.id) || {};
      return `<details class="team-folder">
        <summary>${ic('folder-open')} <code>${esc(f.path)}</code> <span class="proj-muted">${f.files} archivo(s), ${fmtSize(f.size)}${isAdmin && a && a.folderSources[f.id] ? ` · se sube desde ${esc(short(a.folderSources[f.id]))}` : local.target ? ` · en este PC: ${esc(short(local.target))}` : ''}</span>
          ${isAdmin ? `<button type="button" class="team-del-folder" data-id="${f.id}">Dejar de compartir</button>` : ''}</summary>
        <ul>${f.list.map((x) => `<li><code>${esc(x.path)}</code> <span class="proj-muted">${fmtSize(x.size)} · ${esc(when(x.updated_at))}</span></li>`).join('') || '<li class="lib-none">Vacía</li>'}</ul>
      </details>`;
    }).join('') || '<p class="lib-hint">Ninguna carpeta compartida.</p>';
    const notes = d.notes.map((n) => `<li data-search="${esc(`${n.text} ${n.author}`.toLowerCase())}"><span class="lib-tag">${n.kind === 'fact' ? 'hecho' : 'nota'}</span> <span class="proj-muted">${esc(n.author)} · ${esc(when(n.created_at))}${n.branch ? ` · rama ${esc(n.branch)}${n.base_branch ? ` ← ${esc(n.base_branch)}` : ''}` : ''}</span><div>${esc(n.text)}</div></li>`).join('');
    const members = a ? a.users.filter((u) => u.role !== 'admin' && !u.revoked) : [];
    const access = isAdmin && a ? `<div class="team-card">
        <h3>Quién lo ve</h3>
        <p class="lib-hint">Los administradores ven todo. Marca a quién más le llega este proyecto: sus repos, carpetas compartidas y hechos y notas.</p>
        <label class="team-inline team-general"><input type="checkbox" id="pa-general" ${p.general ? 'checked' : ''}> <b>Todo el equipo (General)</b> <span class="proj-muted">· ${members.length} miembro(s), también los que se unan después</span></label>
        <div class="team-access" ${p.general ? 'data-off' : ''}>Equipos: ${a.groups.length ? a.groups.map((x) => `<label><input type="checkbox" class="pa-group" value="${x.id}" ${p.groups.includes(x.id) ? 'checked' : ''} ${p.general ? 'disabled' : ''}> ${esc(x.name)} <span class="proj-muted">(${x.members.length})</span></label>`).join('') : '<span class="proj-muted">no hay equipos específicos (créalos en la vista general)</span>'}</div>
        <div class="team-access" ${p.general ? 'data-off' : ''}>Personas: ${members.length ? members.map((u) => `<label><input type="checkbox" class="pa-user" value="${u.id}" ${p.access.includes(u.id) ? 'checked' : ''} ${p.general ? 'disabled' : ''}> ${esc(u.name)} <span class="proj-muted">(${ROLE[u.role]})</span></label>`).join('') : '<span class="proj-muted">nadie todavía</span>'}</div>
        <div class="team-row"><button type="button" class="primary" id="pa-save">Guardar acceso</button></div>
        <h3>Añadir a alguien nuevo a este proyecto</h3>
        <div class="team-row">
          <input id="pa-note" type="text" placeholder="Para quién (p. ej. Ana)" maxlength="120">
          <label class="team-inline">Rol <select id="pa-role"><option value="viewer">lector</option><option value="editor">editor</option></select></label>
          <button type="button" id="pa-invite">Crear enlace de invitación</button>
        </div>
        ${state.lastInvite && state.lastInvite.projectIds && state.lastInvite.projectIds.includes(p.id) ? `${copyable('pa-invite-url', state.lastInvite.url)}<p class="lib-hint">Entrará al equipo General y verá este proyecto, con la guía de carpetas y repos.</p>` : ''}
        <p class="team-msg lib-msg"></p>
      </div>` : '';
    const sharable = isAdmin ? `<div class="team-row">
        <input type="text" id="pa-folder" list="pa-folder-list" placeholder="Carpeta a compartir (p. ej. ~/proyectos/${esc(p.name)}/docs)" spellcheck="false">
        <datalist id="pa-folder-list"></datalist>
        <button type="button" id="pa-add-folder">Compartir carpeta</button></div>` : '';
    return `
      <button type="button" class="proj-back" id="pa-back">${ic('arrow-left')} Equipo</button>
      <h2>${ic('folder')} ${esc(p.name)}</h2>
      <p class="lib-hint">${isAdmin ? `${ic('users')} ${esc(visibility(p, a || { groups: [], users: [] }))} · ` : ''}${p.repos.length} repo(s) · ${p.folders.length} carpeta(s) compartida(s) · ${d.notesTotal} hecho(s) y nota(s)</p>
      <div class="team-card">
        <h3>Sincronizar este proyecto</h3>
        <p class="lib-hint">Sube tus hechos y notas${isAdmin ? ' y las carpetas compartidas' : ''} de este proyecto y baja lo de los demás, sin tocar el resto. Última vez: <b>${esc(when(lastSync))}</b></p>
        <div class="team-row"><button type="button" class="primary" id="pa-sync">${ic('refresh-cw')} Sincronizar «${esc(p.name)}»</button></div>
        <p class="team-msg lib-msg"></p>
      </div>
      <div class="team-card">
        <h3>Qué comparte este proyecto</h3>
        <div class="team-access">${[['facts', 'Hechos'], ['notes', 'Notas'], ['memories', 'Recuerdos (prompts y respuestas)'], ['files', 'Archivos'], ['docs', 'Documentos']].map(([k, label]) => `<span class="lib-chip ${p.share && p.share[k] ? 'ok' : ''}">${p.share && p.share[k] ? ic('check') : ic('x')} ${label}</span>`).join('')}</div>
        ${isAdmin ? '<p class="lib-hint">Cámbialo en Proyectos → este proyecto → «Qué comparte este proyecto».</p>' : ''}
      </div>
      <div class="team-card">
        <h3>Qué se comparte</h3>
        <h4 class="tag-h">Repos</h4>${repoRows}
        <h4 class="tag-h">Carpetas compartidas</h4>${folderRows}${sharable}
        <h4 class="tag-h">Hechos y notas (${d.notesTotal})</h4>
        ${d.byAuthor.length ? `<div class="team-access">${d.byAuthor.map((x) => `<span class="lib-chip">${esc(x.author)}: ${x.n}</span>`).join('')}</div>` : ''}
        ${d.notes.length ? `<input type="search" id="pa-notes-q" class="vault-search" placeholder="Buscar en los hechos y notas…"><ul class="team-notes">${notes}</ul>${d.notesTotal > d.notes.length ? `<p class="lib-hint">Se muestran los ${d.notes.length} más recientes.</p>` : ''}` : '<p class="lib-hint">Todavía no hay hechos ni notas compartidos.</p>'}
        <p class="team-msg lib-msg"></p>
      </div>
      ${access}
      ${isAdmin && d.events.length ? `<div class="team-card"><h3>Actividad del proyecto</h3><ul class="team-events">${d.events.map((e) => `<li><span class="proj-muted">${esc(when(e.at))}</span> ${esc(e.summary)}</li>`).join('')}</ul></div>` : ''}
      ${isAdmin ? `<button type="button" class="danger team-leave" id="pa-delete">Eliminar el proyecto del equipo</button>` : ''}
      <p class="team-msg lib-msg"></p>`;
  }

  function wireProject(d, a) {
    const p = d.project;
    $('#pa-back').addEventListener('click', () => { state.view = null; render(); });
    $('#pa-sync').addEventListener('click', (e) => busy(e.target, async () => {
      const r = await api('POST', `/projects/${p.id}/sync`, {});
      await L().refresh();
      await render(`Sincronizado. ${syncResult(r)}`);
    }));
    $('#pa-notes-q')?.addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase();
      box.querySelectorAll('.team-notes li').forEach((li) => { li.hidden = !!q && !li.dataset.search.includes(q); });
    });
    box.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
      const input = document.getElementById(b.dataset.copy);
      try { await navigator.clipboard.writeText(input.value); b.textContent = '¡Copiado!'; } catch { input.select(); }
    }));
    if (!a) return;
    const full = a.projects.find((x) => x.id === p.id);
    $('#pa-general').addEventListener('change', (e) => box.querySelectorAll('.pa-group, .pa-user').forEach((cb) => { cb.disabled = e.target.checked; }));
    $('#pa-save').addEventListener('click', (e) => busy(e.target, async () => {
      await api('PUT', '/projects', {
        ...full,
        general: $('#pa-general').checked,
        groups: [...box.querySelectorAll('.pa-group:checked')].map((x) => Number(x.value)),
        access: [...box.querySelectorAll('.pa-user:checked')].map((x) => Number(x.value)),
      });
      await render('Acceso guardado. Lo verán al sincronizar.');
    }));
    $('#pa-invite').addEventListener('click', (e) => busy(e.target, async () => {
      state.lastInvite = await api('POST', '/invites', { note: $('#pa-note').value, role: $('#pa-role').value, projectIds: [p.id] });
      await render();
      $('#pa-invite-url')?.select();
    }));
    box.querySelectorAll('.team-required').forEach((cb) => cb.addEventListener('change', () => busy(cb, async () => {
      const repos = full.repos.map((r) => (r.slug === cb.dataset.slug ? { ...r, required: cb.checked } : r));
      await api('PUT', '/projects', { ...full, repos });
      full.repos = repos;
    })));
    api('GET', `/folder-candidates?project=${encodeURIComponent(p.name)}`).then((list) => {
      const dl = document.getElementById('pa-folder-list');
      if (dl) dl.innerHTML = list.map((x) => `<option value="${esc(x)}">`).join('');
    }).catch(() => {});
    $('#pa-add-folder').addEventListener('click', (e) => busy(e.target, async () => {
      const raw = $('#pa-folder').value.trim().replace(/^~(?=\/|$)/, home());
      const r = await api('POST', '/folders', { projectId: p.id, path: raw });
      await render(`Carpeta «${r.path}» compartida: ${r.uploaded} archivo(s) subidos. Los demás la recibirán al sincronizar.`);
    }));
    box.querySelectorAll('.team-del-folder').forEach((b) => b.addEventListener('click', (ev) => {
      ev.preventDefault();
      busy(b, async () => {
        if (!armed(`fold${b.dataset.id}`, b, '¿Seguro? Los demás conservan lo ya descargado')) return;
        await api('DELETE', `/folders/${b.dataset.id}`);
        await render();
      });
    }));
    $('#pa-delete').addEventListener('click', (e) => {
      e.target.hidden = true;
      window.confirmByName({
        after: e.target,
        name: p.name,
        action: 'Eliminar del equipo',
        message: `Se borra «${p.name}» del equipo para todos, con sus hechos, notas, documentos y carpetas compartidas en el hub. No se puede deshacer. Los proyectos y la memoria local de cada PC se quedan.`,
        onCancel: () => { e.target.hidden = false; },
        onConfirm: async () => {
          await api('DELETE', `/projects/${p.id}`);
          state.view = null;
          await render('Proyecto eliminado del equipo.');
        },
      });
    });
  }

  // --- Ciclo --------------------------------------------------------------------------------------------

  async function render(note) {
    const t = await api('GET');
    state.armed = null;
    if (!t.connected) { state.view = null; renderDisconnected(); return; }
    const [guide, admin, tags, tools, dir] = await Promise.all([
      api('GET', '/guide'),
      t.role === 'admin' ? api('GET', '/admin').catch((e) => ({ error: e.message })) : null,
      t.role === 'admin' && !(state.view && state.view.project) ? fetch('/api/tags').then((r) => r.json()).then((d) => d.tags) : [],
      api('GET', '/code-tools').catch(() => null),
      state.view && state.view.project ? null : api('GET', '/directory').catch((e) => ({ error: e.message })),
    ]);
    state.tools = tools;
    const a = admin && !admin.error ? admin : null;
    if (state.view && state.view.project) {
      let d;
      try { d = await api('GET', `/projects/${state.view.project}/details`); } catch (e) {
        state.view = null;
        return render(e.message);
      }
      box.innerHTML = projectPage(d, t, a, guide);
      wireProject(d, a);
      if (note) msg(box.querySelector('.team-card'), note, 'good');
      return null;
    }
    const recovery = state.recoveryCode ? `<div class="team-card highlight"><h3>Guarda tu nuevo código de recuperación</h3>
      <p class="lib-hint">El anterior ya no sirve. Guárdalo fuera de este PC (gestor de contraseñas o papel): no se vuelve a mostrar.</p>${copyable('team-recovery', state.recoveryCode)}</div>` : '';
    box.innerHTML = `
      <div class="team-head"><h2>${ic('users')} Equipos · ${esc(t.hubName)}</h2>
      <p class="lib-hint">Eres <b>${esc(t.name)}</b> (${esc(t.roleLabel)}) · <code>${esc(t.hub)}</code></p></div>
      ${recovery}
      ${dir && !dir.error ? teamsCard(dir, a, t.role === 'admin') : `<div class="team-card"><h3>Equipos</h3><p class="lib-msg bad">No se pudieron cargar los equipos: ${esc((dir && dir.error) || 'sin respuesta')}</p></div>`}
      ${syncCard(t)}
      ${guideCard(guide, t)}
      ${admin && admin.error ? `<p class="lib-msg bad">No se pudo cargar la administración: ${esc(admin.error)}</p>` : ''}
      ${a ? adminCards({ ...a, userId: t.userId, lastSeenEvent: t.lastSeenEvent }, tags) : ''}
      <button id="team-leave" type="button" class="danger team-leave" data-warning="${t.role === 'admin'
        ? 'Este PC deja de estar conectado. Tu biblioteca vuelve a ser personal aquí; el hub conserva todo.'
        : 'Se quitará de este PC lo recibido del equipo. Tu biblioteca personal no se toca.'}">Desconectar este PC del equipo</button>
      <p class="team-msg lib-msg"></p>`;
    teamTabs();
    wireCommon();
    if (a) wireAdmin({ ...a, userId: t.userId });
    if (dir && !dir.error) wireTeams(dir);
    if (note) msg(box.querySelector('.team-card:not([hidden])'), note, 'good');
    return null;
  }

  async function afterChange(note) {
    initAccountTab(); // conectar, unirse o desconectar muestra u oculta «Mi cuenta»
    window.dispatchEvent(new Event('team-session-changed')); // menú del usuario en la cabecera
    await L().refresh();
    await render(note);
  }


  // --- Pestaña «Mi cuenta» (barra superior): usuario y contraseña, otros PCs ------------------
  const abox = $('#account-box');
  function accountHtml(t, devices, acct) {
    const DEF = 30;
    return `${acct ? `<div class="team-card ${acct.hasPassword ? '' : 'highlight'}">
        <h3>Tu usuario y contraseña</h3>
        ${acct.hasPassword
    ? `<p class="lib-hint">Entras desde otros PCs con <b>${esc(acct.username)}</b> y tu contraseña (Equipos → Ya tengo usuario). Para cambiarla escribe la actual.</p>
        <div class="team-acct"><label>Usuario<input id="acct-user" type="text" value="${esc(acct.username)}" autocomplete="username" spellcheck="false"></label>
        <label>Contraseña actual<input id="acct-cur" type="password" autocomplete="current-password"></label>
        <label>Contraseña nueva<input id="acct-pass" type="password" autocomplete="new-password"></label>
        <label>Repítela<input id="acct-pass2" type="password" autocomplete="new-password"></label></div>
        <div class="team-row"><button type="button" class="primary" id="acct-save">Cambiar contraseña</button></div>`
    : `<p class="lib-hint">Crea tu usuario y contraseña para entrar desde cualquier otro PC sin pedir un enlace. Mínimo 10 caracteres.</p>
        <div class="team-acct"><label>Usuario<input id="acct-user" type="text" value="${esc((t.name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9._-]+/g, '.').replace(/^[._-]+|[._-]+$/g, '').slice(0, 32))}" autocomplete="username" spellcheck="false"></label>
        <label>Contraseña<input id="acct-pass" type="password" autocomplete="new-password"></label>
        <label>Repítela<input id="acct-pass2" type="password" autocomplete="new-password"></label></div>
        <div class="team-row"><button type="button" class="primary" id="acct-save">Crear usuario y contraseña</button></div>`}
        <p class="team-msg lib-msg"></p>
      </div>` : ''}
      <div class="team-card">
        <h3>Usar tu usuario en otro PC</h3>
        <p class="lib-hint">Con tu usuario y contraseña, o con un enlace de un solo uso que abres en el otro PC. Ese PC recibirá tus proyectos, la biblioteca del equipo, los hechos y notas, y tus skills y agentes de cada proyecto.</p>
        <div class="team-row"><span class="proj-muted">El enlace dura</span> <select class="team-dur" aria-label="Duración del enlace">${[[15, '15 minutos'], [30, '30 minutos'], [60, '1 hora'], [240, '4 horas'], [1440, '1 día'], [10080, '7 días']].map(([v, l]) => `<option value="${v}" ${v === DEF ? 'selected' : ''}>${l}</option>`).join('')}</select> <button type="button" id="team-login-make">Crear enlace de inicio de sesión</button></div>
        <div id="team-login-out"></div>
        ${devices.length ? `<p class="lib-hint">Otros PCs que entran con tu usuario:</p>${devices.map((d) => `<div class="team-row"><span>${ic('hard-drive')} <b>${esc(d.label)}</b> <span class="proj-muted">desde ${esc(when(d.created_at))}${d.last_used ? ` · usado ${esc(when(d.last_used))}` : ''}</span></span><span class="team-spacer"></span><button type="button" class="danger team-device-rm" data-id="${d.id}">Quitarle el acceso</button></div>`).join('')}` : ''}
        <p class="team-msg lib-msg"></p>
      </div>`;
  }

  async function renderAccount(note) {
    let t;
    try { t = await api('GET', ''); } catch (e) { abox.innerHTML = `<p class="lib-msg bad">${esc(e.message)}</p>`; return; }
    if (!t.connected) { abox.innerHTML = '<p class="lib-hint">Este PC no está conectado a un equipo. Únete o entra con tu usuario en la pestaña Equipos.</p>'; return; }
    const [devices, acct] = await Promise.all([api('GET', '/devices').catch(() => []), api('GET', '/account').catch(() => null)]);
    abox.innerHTML = `<div class="team-head"><h2>${ic('circle-user')} Mi cuenta</h2>
      <p class="lib-hint"><b>${esc(t.name)}</b> (${esc(t.roleLabel)}) en el equipo «${esc(t.hubName)}» · <code>${esc(t.hub)}</code></p></div>
      ${accountHtml(t, devices, acct)}`;
    wireAccount();
    markAccountTab(acct);
    if (note) msg(abox.querySelector('.team-card'), note, 'good');
  }
  async function accountChanged(note) { await renderAccount(note); }

  // La pestaña solo existe con equipo; «!» mientras falte el usuario y la contraseña.
  function markAccountTab(acct) {
    const tab = $('#account-tab');
    tab.querySelector('.lib-chip')?.remove();
    if (acct && !acct.hasPassword) tab.insertAdjacentHTML('beforeend', ' <span class="lib-chip pending" title="Todavía no creaste tu usuario y contraseña">!</span>');
  }
  async function initAccountTab() {
    try {
      const t = await api('GET', '');
      $('#account-tab').hidden = !t.connected;
      if (t.connected) markAccountTab(await api('GET', '/account').catch(() => null));
    } catch { $('#account-tab').hidden = true; }
  }

  function wireAccount() {
    // Usar tu usuario en otro PC
    $('#team-login-make')?.addEventListener('click', (e) => busy(e.target, async () => {
      const r = await api('POST', '/login-link', { minutes: Number(e.target.closest('.team-row').querySelector('.team-dur').value) });
      $('#team-login-out').innerHTML = `<p class="lib-hint">Ábrelo en el otro PC (sirve una vez, caduca ${esc(new Date(`${r.expires_at.replace(' ', 'T')}Z`).toLocaleString())}). No lo compartas: da acceso a tu usuario.</p>${copyable('login-link', r.url)}${copyable('login-cmd', `node bin/team.js login "${r.url}"`)}`;
      $('#team-login-out').querySelectorAll('[data-copy]').forEach((c) => c.addEventListener('click', async () => {
        const input = document.getElementById(c.dataset.copy);
        try { await navigator.clipboard.writeText(input.value); c.textContent = '¡Copiado!'; } catch { input.select(); }
      }));
    }));
    $('#acct-save')?.addEventListener('click', (e) => busy(e.target, async () => {
      if ($('#acct-pass').value !== $('#acct-pass2').value) throw new Error('Las contraseñas no coinciden');
      const r = await api('POST', '/password', { username: $('#acct-user').value.trim(), password: $('#acct-pass').value, current: $('#acct-cur') ? $('#acct-cur').value : undefined });
      ['#acct-cur', '#acct-pass', '#acct-pass2'].forEach((sel) => { if ($(sel)) $(sel).value = ''; });
      await accountChanged(`Listo: entras desde otros PCs con el usuario «${r.username}» y tu contraseña.`);
    }));
    abox.querySelectorAll('.team-device-rm').forEach((b) => b.addEventListener('click', () => busy(b, async () => {
      await api('DELETE', `/devices/${b.dataset.id}`);
      await accountChanged('Ese PC ya no puede entrar con tu usuario.');
    })));
  }

  async function show() {
    await L().ensureLoaded(); // datos de la biblioteca (clientes, carpeta personal)
    state.view = null;
    box.innerHTML = '<p class="lib-hint">Cargando…</p>';
    try { await render(); } catch (e) { box.innerHTML = `<p class="lib-msg bad">${esc(e.message)}</p>`; }
  }

  // Pestañas internas, como en la página de un proyecto. Cada tarjeta va a la suya
  // según su título; solo se muestran las pestañas que tienen algo.
  const TTABS = [
    ['teams', 'Equipos', 'users'], ['members', 'Miembros', 'circle-user'], ['projects', 'Proyectos', 'folder'], ['general', 'Sincronizar', 'refresh-cw'],
    ['news', 'Novedades', 'bell'], ['reports', 'Reportes', 'activity'], ['settings', 'Ajustes', 'settings'],
  ];
  const BY_TITLE = [
    [/^(Sincronizar|Guarda tu nuevo código)/, 'general'], [/^(Tus proyectos|Proyectos del equipo)/, 'projects'],
    [/^Equipos/, 'teams'], [/^(Usuarios|Invitar)/, 'members'], [/^Novedades/, 'news'], [/^Reportes/, 'reports'],
    [/^(Usar tu usuario|Tu usuario y contraseña)/, 'pcs'], [/^Respaldo/, 'settings'],
  ];
  state.ttab = 'teams';
  function teamTabs() {
    const parts = [...box.children].filter((el) => !el.matches('h2') && !el.matches('.team-head'));
    for (const el of parts) {
      if (el.id === 'team-leave' || (el.matches('p.team-msg') && el.previousElementSibling && el.previousElementSibling.id === 'team-leave')) { el.dataset.ttab = 'settings'; continue; }
      const title = (el.querySelector('h3') || {}).textContent || '';
      const hit = BY_TITLE.find(([re]) => re.test(title.trim()));
      el.dataset.ttab = hit ? hit[1] : 'general';
    }
    const has = new Set(parts.map((el) => el.dataset.ttab));
    if (!has.has(state.ttab)) state.ttab = TTABS.map(([k]) => k).find((k) => has.has(k)) || 'general';
    const news = box.querySelector('.team-card[data-ttab="news"] .lib-chip.pending');
    const bar = document.createElement('div');
    bar.className = 'ptabs team-tabs';
    bar.setAttribute('role', 'tablist');
    bar.innerHTML = TTABS.filter(([k]) => has.has(k)).map(([k, label, icon]) => `<button type="button" role="tab" data-ttab-btn="${k}">${ic(icon)} ${label}${k === 'news' && news ? ` <span class="lib-chip pending">${esc(news.textContent.replace(/\D+/g, ''))}</span>` : ''}</button>`).join('');
    box.querySelector('.team-head').after(bar);
    const apply = () => {
      bar.querySelectorAll('[data-ttab-btn]').forEach((b) => { const on = b.dataset.ttabBtn === state.ttab; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
      parts.forEach((el) => { el.hidden = el.dataset.ttab !== state.ttab; });
    };
    bar.addEventListener('click', (e) => { const b = e.target.closest('[data-ttab-btn]'); if (b) { state.ttab = b.dataset.ttabBtn; apply(); } });
    apply();
  }

  document.querySelectorAll('[data-view="team-view"]').forEach((t) => t.addEventListener('click', show));
  document.querySelectorAll('[data-view="account-view"]').forEach((t) => t.addEventListener('click', () => { abox.innerHTML = '<p class="lib-hint">Cargando…</p>'; renderAccount(); }));
  initAccountTab();
  // El aviso de la Biblioteca («Equipo: …») lleva a la pestaña.
  $('#lib-team-line').addEventListener('click', () => $('#team-tab').click());
  window.AgentsTeam = { open: (tab) => { if (tab) state.ttab = tab; $('#team-tab').click(); } };
})();
