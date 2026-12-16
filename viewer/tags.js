// Pestaña Proyectos: todas las carpetas que tiene Agents Code, el repo git que
// se detecta en cada una, y los proyectos con nombre que agrupan carpetas para
// que compartan memoria (internamente, "etiquetas": /api/tags).
(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const state = {
    home: '', sep: '/', tags: [], folders: [], suggestions: [], hidden: [], hiddenFolders: 0,
    view: 'all', // 'all' | 'editor'
    current: null, // proyecto abierto; null = nuevo
    roots: [], dirty: false, armedDelete: false, armedSwitch: false, loaded: false,
  };
  const short = (p) => (state.home && (p === state.home || p.startsWith(state.home + state.sep)) ? `~${p.slice(state.home.length)}` : p);
  const within = (p, r) => p === r || p.startsWith(r.endsWith(state.sep) ? r : r + state.sep);
  const hue = (name) => [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  const base = (p) => p.split(state.sep).filter(Boolean).pop() || p;
  const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);

  async function api(method, path, body) {
    const res = await fetch(path, {
      method,
      headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body === undefined ? {} : body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    return data;
  }

  function msg(text, tone = '') {
    const el = $('#tag-msg');
    el.textContent = text;
    el.className = `lib-msg ${tone}`;
  }

  // Proyecto del equipo con este nombre (si hay equipo).
  const teamProj = (name) => ((state.team && state.team.projects) || []).find((x) => x.name.toLowerCase() === String(name).toLowerCase()) || null;
  const isMember = () => !!(state.team && state.team.role !== 'admin');

  // Quitar una carpeta de un proyecto, guardando al momento. En un proyecto del equipo
  // queda apartada en este PC (la sincronización no la vuelve a añadir).
  async function removeRoot(tag, root) {
    const t = state.tags.find((x) => x.tag === tag);
    if (!t) return;
    if (teamProj(tag)) await api('POST', '/api/team/exclude-root', { tag, root });
    else {
      const rest = t.roots.filter((r) => r !== root);
      if (!rest.length) throw new Error('Es su única carpeta: para deshacer el proyecto usa «Quitar proyecto».');
      await api('PUT', '/api/tags', { tag, roots: rest, previous: tag });
    }
    await refresh();
    if (state.view === 'editor' && state.current === tag) {
      const now = state.tags.find((x) => x.tag === tag);
      if (now) { state.roots = now.roots.slice(); state.dirty = false; renderRoots(); } else showAll();
    }
  }

  // Botón con confirmación de dos clics.
  function armable(btn, label, fn, onError) {
    let armed = false;
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!armed) {
        armed = true;
        btn.classList.add('armed');
        btn.innerHTML = label;
        setTimeout(() => { if (armed && btn.isConnected) { armed = false; btn.classList.remove('armed'); btn.innerHTML = ic('x'); } }, 4000);
        return;
      }
      btn.disabled = true;
      try { await fn(); } catch (err) { armed = false; btn.disabled = false; btn.classList.remove('armed'); btn.innerHTML = ic('x'); onError(err.message); }
    });
  }

  const tagInfo = (t) => {
    const covered = state.folders.filter((f) => t.roots.some((r) => within(f.path, r)));
    return { covered, total: covered.reduce((n, f) => n + f.count, 0) };
  };

  document.addEventListener('agents-ram:synced', () => { refresh().then(() => { if (state.current && state.view === 'editor') renderTeam(); }).catch(() => {}); });

  async function refresh() {
    try {
      const t = await api('GET', '/api/team');
      state.team = t.connected ? t : null;
    } catch { state.team = null; }
    const data = await api('GET', '/api/projects/overview');
    Object.assign(state, {
      home: data.home, sep: data.sep, tags: data.tags, folders: data.folders,
      suggestions: data.suggestions, hidden: data.hidden, hiddenFolders: data.hiddenFolders,
    });
    renderList();
    if (state.view === 'all') renderOverview();
    window.AgentsApp?.reloadProjects();
  }

  // Rama de git de un documento: la de este PC y, si es del equipo, con la que se subió.
  const branchChip = (b, base, label) => `<span class="branch-chip" title="${esc(label)}">${ic('git-branch')} ${esc(b)}${base ? ` <span class="branch-from">← ${esc(base)}</span>` : ''}</span>`;
  function branchRow(doc) {
    const parts = [];
    if (doc.branch) parts.push(`<span class="proj-muted">Guardado en</span> ${branchChip(doc.branch, doc.baseBranch, 'Rama donde se guardó en este PC (y de cuál partió)')}`);
    if (doc.team && doc.team.branch && (doc.team.branch !== doc.branch || doc.team.baseBranch !== doc.baseBranch)) {
      parts.push(`<span class="proj-muted">En el equipo${doc.team.updatedBy ? ` (${esc(doc.team.updatedBy)})` : ''}:</span> ${branchChip(doc.team.branch, doc.team.baseBranch, 'Rama con la que se subió la versión del equipo')}`);
    }
    return parts.length ? `<div class="doc-branches">${parts.join(' ')}</div>` : '';
  }

  // --- Barra lateral ------------------------------------------------------------------

  function renderList() {
    $('#proj-all').classList.toggle('on', state.view === 'all');
    const nSug = visibleSuggestions().length;
    $('#proj-all-count').textContent = `${state.folders.length} carpetas${nSug ? ` · ${nSug} sugerencia(s)` : ''}`;
    const ul = $('#tag-list');
    ul.innerHTML = state.tags.length ? '' : '<li class="lib-none">Ninguno todavía</li>';
    for (const t of state.tags) {
      const { total } = tagInfo(t);
      const li = document.createElement('li');
      li.innerHTML = `<button type="button" class="${state.view === 'editor' && state.current === t.tag ? 'on' : ''}">
        <span class="lib-dot" style="background:hsl(${hue(t.tag)} 70% 60%)"></span>
        <span class="lib-item-name">${esc(t.tag)}${state.team && (state.team.projects || []).some((x) => x.name.toLowerCase() === t.tag.toLowerCase()) ? ` <span class="lib-tag" title="Compartido con el equipo">${ic('users')} equipo</span>` : ''}</span>
        <span class="lib-item-desc">${t.roots.length} carpeta(s) · ${total} recuerdos</span>
      </button>
      <ul class="side-roots" aria-label="Carpetas de ${esc(t.tag)}">${t.roots.map((r) => `<li><code title="${esc(r)}">${esc(short(r))}</code><button type="button" class="side-root-rm" data-root="${esc(r)}" title="Quitar esta carpeta del proyecto" aria-label="Quitar ${esc(short(r))}">${ic('x')}</button></li>`).join('')}</ul>
      <p class="lib-msg side-msg"></p>`;
      li.querySelector('button').addEventListener('click', () => open(t.tag));
      li.querySelectorAll('.side-root-rm').forEach((b) => armable(b, 'Quitar', () => removeRoot(t.tag, b.dataset.root), (m) => { const el = li.querySelector('.side-msg'); el.textContent = m; el.className = 'lib-msg side-msg bad'; }));
      const tree = document.createElement('details');
      tree.className = 'doc-tree';
      tree.dataset.tag = t.tag;
      tree.open = !!(state.openTrees && state.openTrees.has(t.tag));
      tree.innerHTML = `<summary>${ic('file-text')} Documentos de los agentes</summary><div class="doc-tree-body"><p class="lib-hint">Cargando…</p></div>`;
      tree.addEventListener('toggle', () => {
        state.openTrees = state.openTrees || new Set();
        if (tree.open) { state.openTrees.add(t.tag); loadTree(t.tag); } else state.openTrees.delete(t.tag);
      });
      li.appendChild(tree);
      ul.appendChild(li);
      if (tree.open) loadTree(t.tag);
    }
    const local = new Set(state.tags.map((t) => t.tag.toLowerCase()));
    for (const p of (state.team && state.team.projects) || []) {
      if (local.has(p.name.toLowerCase())) continue;
      if (ul.querySelector('.lib-none')) ul.innerHTML = '';
      if ((p.excluded || []).length) {
        // Quitaste todas sus carpetas en este PC: se pueden devolver.
        const li = document.createElement('li');
        li.className = 'team-missing';
        li.innerHTML = `<details open>
          <summary><span class="lib-dot" style="background:hsl(${hue(p.name)} 70% 60%)"></span>
            <span class="lib-item-name">${esc(p.name)} <span class="lib-tag">${ic('users')} equipo</span></span>
            <span class="lib-item-desc">Quitaste sus carpetas en este PC</span></summary>
          <ul class="side-roots">${p.excluded.map((r) => `<li><code title="${esc(r)}">${esc(short(r))}</code><button type="button" class="side-root-back" data-root="${esc(r)}" title="Volver a añadirla">${ic('rotate-ccw')}</button></li>`).join('')}</ul>
          <span class="lib-msg tm-msg"></span>
        </details>`;
        li.querySelectorAll('.side-root-back').forEach((b) => b.addEventListener('click', async () => {
          b.disabled = true;
          try { await api('POST', '/api/team/restore-root', { tag: p.name, root: b.dataset.root }); await refresh(); } catch (e) { b.disabled = false; const m = li.querySelector('.tm-msg'); m.textContent = e.message; m.className = 'lib-msg tm-msg bad'; }
        }));
        ul.appendChild(li);
        continue;
      }
      const li = document.createElement('li');
      li.className = 'team-missing';
      li.innerHTML = `<details>
        <summary><span class="lib-dot" style="background:hsl(${hue(p.name)} 70% 60%)"></span>
          <span class="lib-item-name">${esc(p.name)} <span class="lib-tag">${ic('users')} equipo</span></span>
          <span class="lib-item-desc">No se encontró en este PC: indica su carpeta</span></summary>
        <div class="team-missing-body">
          <span class="proj-muted">¿Ya lo tienes clonado? Indica la carpeta que contiene el proyecto entero (sus ${p.repos} repo(s) se buscan dentro).</span>
          <input type="text" placeholder="~/Documentos/toc/${esc(p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'))}" spellcheck="false" aria-label="Carpeta de ${esc(p.name)}">
          <div class="team-row"><button type="button" class="primary tm-use">Usar esta carpeta</button><button type="button" class="tm-find">Buscar en este PC</button></div>
          <span class="lib-msg tm-msg"></span>
        </div>
      </details>`;
      const say = (t, tone) => { const m = li.querySelector('.tm-msg'); m.textContent = t; m.className = `lib-msg tm-msg ${tone}`; };
      li.querySelector('.tm-use').addEventListener('click', async () => {
        const folder = li.querySelector('input').value.trim();
        if (!folder) return say('Escribe la carpeta del proyecto', 'bad');
        try {
          const r = await api('POST', '/api/team/locate', { project: p.name, folder });
          if (!r.found.length) return say(`En ${short(r.folder)} no hay repos de «${p.name}». Revisa la carpeta.`, 'bad');
          await refresh();
        } catch (e) { say(e.message, 'bad'); }
      });
      li.querySelector('.tm-find').addEventListener('click', async () => {
        say('Buscando…', '');
        try {
          const r = (await api('POST', '/api/team/discover', {})).find((x) => x.id === p.id);
          if (!r || !r.found.length) return say('No encontré sus repos en este PC. Indica la carpeta, o clónalos (Equipo te da los comandos).', 'bad');
          await refresh();
        } catch (e) { say(e.message, 'bad'); }
      });
      ul.appendChild(li);
    }
    // Proyectos del equipo que dejaste en este PC: se puede volver.
    const left = (state.team && state.team.left) || [];
    if (left.length) {
      const head = document.createElement('li');
      head.className = 'side-left-head';
      head.textContent = 'Proyectos que dejaste';
      ul.appendChild(head);
      for (const lp of left) {
        const li = document.createElement('li');
        li.className = 'side-left';
        li.innerHTML = `<span class="lib-dot" style="background:hsl(${hue(lp.name)} 30% 45%)"></span><span class="side-left-name">${esc(lp.name)}</span><button type="button" class="tag-act">Volver a unirme</button><span class="lib-msg"></span>`;
        li.querySelector('button').addEventListener('click', async (e) => {
          e.target.disabled = true;
          e.target.textContent = 'Sincronizando…';
          try { await api('POST', '/api/team/rejoin-project', { id: lp.id }); await refresh(); } catch (err) {
            e.target.disabled = false; e.target.textContent = 'Volver a unirme';
            const m = li.querySelector('.lib-msg'); m.textContent = err.message; m.className = 'lib-msg bad';
          }
        });
        ul.appendChild(li);
      }
    }
  }

  // --- Explorador de documentos de los agentes (.ai/**/*.md) --------------------------------

  const DOC_STATUS = {
    synced: ['', 'Sincronizado'],
    local: ['', 'Solo en este PC (el proyecto no es del equipo)'],
    edited: [ic('circle-dot'), 'Editado aquí: se sube al sincronizar'],
    new: [ic('plus'), 'Nuevo: se sube al sincronizar'],
    conflict: [ic('circle-alert'), 'Conflicto: alguien lo cambió en el equipo'],
    remote: [ic('cloud'), 'En el equipo: llega al sincronizar'],
    'missing-folder': [ic('triangle-alert'), 'En el equipo, pero su repo no está clonado en este PC'],
    'deleted-here': [ic('trash-2'), 'Borrado aquí: se borra del equipo al sincronizar'],
    'other-copy': [ic('circle-alert'), 'Copia de otra carpeta, distinta a la sincronizada: al sincronizar se compara con la del equipo y no se sube sola'],
  };

  async function loadTree(tag) {
    const tree = [...document.querySelectorAll('.doc-tree')].find((d) => d.dataset.tag === tag);
    if (!tree) return;
    const body = tree.querySelector('.doc-tree-body');
    let data;
    try { data = await api('GET', `/api/docs?tag=${encodeURIComponent(tag)}`); } catch (e) { body.innerHTML = `<p class="lib-msg bad">${esc(e.message)}</p>`; return; }
    state.docTrees = state.docTrees || {};
    state.docTrees[tag] = data;
    const pending = data.docs.filter((d) => ['edited', 'new', 'remote', 'deleted-here', 'conflict', 'other-copy'].includes(d.status)).length;
    // Árbol por carpetas a partir de las claves (p. ej. backend/.ai/plans/PLAN-1.md).
    const root = { dirs: new Map(), files: [] };
    for (const d of data.docs) {
      const parts = d.key.split('/');
      let node = root;
      for (const part of parts.slice(0, -1)) {
        if (!node.dirs.has(part)) node.dirs.set(part, { dirs: new Map(), files: [] });
        node = node.dirs.get(part);
      }
      node.files.push({ ...d, name: parts[parts.length - 1] });
    }
    const renderNode = (node, depth) => [...node.dirs.entries()].sort().map(([name, child]) => `<li><details ${depth < 3 ? 'open' : ''}><summary>${ic('folder')} ${esc(name)}</summary><ul>${renderNode(child, depth + 1)}</ul></details></li>`).join('')
      + node.files.map((f) => {
        const [icon, tip] = DOC_STATUS[f.status] || ['', f.status];
        const active = state.doc && state.doc.tag === tag && state.doc.key === f.key;
        const br = f.branch ? ` · rama ${f.branch}${f.baseBranch ? ` ← ${f.baseBranch}` : ''}` : '';
        return `<li><button type="button" class="doc-file ${active ? 'on' : ''} st-${f.status}" data-key="${esc(f.key)}" title="${esc(tip + br)}">${icon ? `<span class="doc-st">${icon}</span>` : ''}${ic('file-text')} ${esc(f.name)}${f.branch ? `<span class="doc-branch">${esc(f.branch)}</span>` : ''}</button></li>`;
      }).join('');
    const canSync = !!data.projectId && (data.share ? data.share.docs || data.role === 'admin' : true);
    body.innerHTML = `<div class="doc-tree-actions">
        ${canSync ? `<button type="button" class="doc-sync" title="Sube tus cambios y baja los del equipo">${ic('refresh-cw')} Sincronizar${pending ? ` (${pending})` : ''}</button>` : ''}
        ${data.canEdit ? '<button type="button" class="doc-new" title="Nuevo documento">+ Nuevo</button>' : ''}
      </div>
      ${!data.projectId ? '<p class="lib-hint">Solo en este PC: comparte el proyecto con el equipo para sincronizarlos.</p>' : ''}
      ${data.projectId && data.share && !data.share.docs ? '<p class="lib-hint">El proyecto no comparte documentos.</p>' : ''}
      ${data.sync && data.sync.lastSync ? `<p class="lib-hint">Sincronizado: ${esc(new Date(data.sync.lastSync).toLocaleString())}</p>` : ''}
      <div class="doc-new-form" hidden>
        <select class="doc-new-root">${data.roots.map((r) => `<option value="${esc(r.prefix)}">${esc(r.prefix ? `${r.prefix}/.ai/` : '.ai/')}</option>`).join('')}</select>
        <input type="text" class="doc-new-path" placeholder="specs/SPEC-2.md" spellcheck="false">
        <button type="button" class="doc-new-go">Crear</button>
      </div>
      <p class="doc-tree-msg lib-msg"></p>
      ${data.docs.length ? `<ul class="doc-ul">${renderNode(root, 0)}</ul>` : `<p class="lib-hint">Sin documentos todavía. Los agentes los guardan en ${data.roots.map((r) => `<code>${esc(r.prefix ? `${r.prefix}/.ai/` : '.ai/')}</code>`).join(', ') || '.ai/'}</p>`}`;
    body.querySelectorAll('.doc-file').forEach((b) => b.addEventListener('click', () => openDoc(tag, b.dataset.key)));
    body.querySelector('.doc-sync')?.addEventListener('click', (e) => syncDocs(tag, e.target));
    body.querySelector('.doc-new')?.addEventListener('click', () => { const f = body.querySelector('.doc-new-form'); f.hidden = !f.hidden; body.querySelector('.doc-new-path').focus(); });
    body.querySelector('.doc-new-go')?.addEventListener('click', async () => {
      const prefix = body.querySelector('.doc-new-root').value;
      let rel = body.querySelector('.doc-new-path').value.trim().replace(/^\/+/, '');
      if (!rel) return;
      if (!/\.md$/i.test(rel)) rel += '.md';
      const key = prefix ? `${prefix}/.ai/${rel}` : `.ai/${rel}`;
      try {
        await api('PUT', '/api/docs/file', { tag, key, content: `# ${rel.split('/').pop().replace(/\.md$/i, '')}\n\n` });
        await loadTree(tag);
        openDoc(tag, key, { edit: true });
      } catch (err) { treeMsg(tag, err.message, 'bad'); }
    });
  }

  function treeMsg(tag, text, tone = '') {
    const tree = [...document.querySelectorAll('.doc-tree')].find((d) => d.dataset.tag === tag);
    const m = tree && tree.querySelector('.doc-tree-msg');
    if (m) { m.textContent = text; m.className = `doc-tree-msg lib-msg ${tone}`; }
  }

  async function syncDocs(tag, btn) {
    if (btn) btn.disabled = true;
    try {
      const r = await api('POST', '/api/docs/sync', { tag });
      await loadTree(tag);
      const parts = [`${r.pushed} subido(s)`, `${r.pulled} recibido(s)`];
      if (r.deleted) parts.push(`${r.deleted} borrado(s)`);
      if (r.unplaced) parts.push(`${r.unplaced} esperan a que clones su repo`);
      if (r.conflicts.length) parts.push(`${r.conflicts.length} en conflicto`);
      if (r.keptLocal.length) parts.push(`${r.keptLocal.length} cambiados aquí no se suben (eres lector)`);
      treeMsg(tag, `Documentos: ${parts.join(', ')}.`, r.conflicts.length ? 'bad' : 'good');
      if (state.doc && state.doc.tag === tag) openDoc(tag, state.doc.key, { quiet: true });
    } catch (e) { treeMsg(tag, e.message, 'bad'); } finally { if (btn) btn.disabled = false; }
  }

  async function openDoc(tag, key, { edit = false, quiet = false } = {}) {
    if (state.doc && state.doc.dirty && !quiet && !(state.doc.armedSwitch === key)) {
      state.doc.armedSwitch = key;
      docMsg('Hay cambios sin guardar. Vuelve a hacer clic para descartarlos.', 'bad');
      return;
    }
    const view = $('#proj-doc');
    const info = (state.docTrees && state.docTrees[tag] && state.docTrees[tag].docs.find((d) => d.key === key)) || {};
    let doc;
    try { doc = await api('GET', `/api/docs/file?tag=${encodeURIComponent(tag)}&key=${encodeURIComponent(key)}`); } catch (e) {
      view.innerHTML = `<button type="button" class="proj-back" id="doc-back">${ic('arrow-left')} ${esc(tag)}</button><p class="lib-msg bad">${esc(e.message)}</p>`;
      showDocView();
      $('#doc-back').addEventListener('click', () => open(tag));
      return;
    }
    state.doc = { tag, key, content: doc.content, dirty: false, mode: edit ? 'edit' : (state.doc && state.doc.key === key ? state.doc.mode : 'view'), armedDelete: false };
    const [icon, tip] = DOC_STATUS[info.status] || ['', ''];
    view.innerHTML = `
      <button type="button" class="proj-back" id="doc-back">${ic('arrow-left')} ${esc(tag)}</button>
      <div class="doc-head"><h2>${ic('file-text')} ${esc(key.split('/').pop())}</h2><code class="proj-muted">${esc(key)}</code>${tip ? `<span class="lib-chip ${info.status === 'conflict' ? 'conflict' : info.status === 'synced' ? 'ok' : 'pending'}">${icon} ${esc(tip)}</span>` : ''}</div>
      ${doc.conflict ? `<div class="team-conflicts"><b>Conflicto:</b> alguien cambió este documento en el equipo mientras tú también lo cambiabas. Aquí ves tu versión.
        <details><summary>Ver la versión del equipo</summary><article class="lib-preview md">${window.MiniMarkdown.render(doc.conflict.content || '')}</article></details>
        <div class="team-row"><button type="button" class="doc-resolve" data-choice="theirs">Usar la del equipo</button><button type="button" class="doc-resolve" data-choice="mine">Subir la mía encima</button></div></div>` : ''}
      <div class="lib-modes">
        <button type="button" data-dmode="view" class="${state.doc.mode === 'view' ? 'on' : ''}">Formato</button>
        <button type="button" data-dmode="split" class="${state.doc.mode === 'split' ? 'on' : ''}">Dividida</button>
        <button type="button" data-dmode="edit" class="${state.doc.mode === 'edit' ? 'on' : ''}">Editar</button>
        <span class="lib-modes-hint">${esc(short(doc.abs))}</span>
      </div>
      ${branchRow(doc)}
      <div id="doc-pane" class="doc-pane mode-${state.doc.mode}">
        <textarea id="doc-body" spellcheck="false" aria-label="Contenido" ${doc.canEdit ? '' : 'readonly'}>${esc(doc.content)}</textarea>
        <article id="doc-preview" class="lib-preview md" aria-label="Vista con formato">${window.MiniMarkdown.render(doc.content) || '<p class="md-empty">Vacío</p>'}</article>
      </div>
      <div class="lib-buttons">
        ${doc.canEdit ? '<button type="button" class="primary" id="doc-save">Guardar</button><button type="button" class="danger" id="doc-delete">Eliminar</button>' : '<span class="proj-muted">Solo lectura (eres lector en el equipo).</span>'}
        <span id="doc-msg" class="lib-msg">${quiet ? '' : 'Al guardar se escribe en este PC; para compartirlo, Sincronizar en el explorador.'}</span>
      </div>`;
    showDocView();
    $('#doc-back').addEventListener('click', () => open(tag));
    const renderPreview = () => { $('#doc-preview').innerHTML = window.MiniMarkdown.render($('#doc-body').value) || '<p class="md-empty">Vacío</p>'; };
    view.classList.toggle('wide', state.doc.mode === 'split');
    view.querySelectorAll('[data-dmode]').forEach((b) => b.addEventListener('click', () => {
      state.doc.mode = b.dataset.dmode;
      if (state.doc.mode !== 'edit') renderPreview();
      $('#doc-pane').className = `doc-pane mode-${state.doc.mode}`;
      view.classList.toggle('wide', state.doc.mode === 'split');
      view.querySelectorAll('[data-dmode]').forEach((x) => x.classList.toggle('on', x === b));
    }));
    let previewTimer = null;
    $('#doc-body').addEventListener('input', () => {
      state.doc.dirty = true; state.doc.armedSwitch = null; docMsg('Sin guardar', 'muted');
      if (state.doc.mode !== 'split') return;
      clearTimeout(previewTimer);
      previewTimer = setTimeout(renderPreview, 150);
    });
    $('#doc-save')?.addEventListener('click', saveDoc);
    $('#doc-delete')?.addEventListener('click', async (e) => {
      if (!state.doc.armedDelete) { state.doc.armedDelete = true; e.target.textContent = '¿Seguro? Clic otra vez'; docMsg('Se borra de este PC; si está en el equipo, al sincronizar se borra para todos.', 'bad'); return; }
      try { await api('DELETE', `/api/docs/file?tag=${encodeURIComponent(tag)}&key=${encodeURIComponent(key)}`); state.doc = null; await loadTree(tag); open(tag); } catch (err) { docMsg(err.message, 'bad'); }
    });
    view.querySelectorAll('.doc-resolve').forEach((b) => b.addEventListener('click', async () => {
      try { await api('POST', '/api/docs/resolve', { tag, key, choice: b.dataset.choice }); await loadTree(tag); await openDoc(tag, key, { quiet: true });
        docMsg(b.dataset.choice === 'mine' ? 'Listo: tu versión se subirá en la próxima sincronización.' : 'Listo: ahora tienes la versión del equipo.', 'good');
      } catch (err) { docMsg(err.message, 'bad'); }
    }));
    renderTreeActive();
  }

  function showDocView() {
    $('#proj-overview').hidden = true;
    $('#proj-explore').hidden = true;
    $('#tag-editor').hidden = true;
    $('#proj-doc').hidden = false;
    state.view = 'doc';
    renderTreeActive();
  }

  function renderTreeActive() {
    document.querySelectorAll('.doc-file').forEach((b) => {
      const tree = b.closest('.doc-tree');
      b.classList.toggle('on', !!state.doc && tree && tree.dataset.tag === state.doc.tag && b.dataset.key === state.doc.key);
    });
  }

  function docMsg(text, tone = '') {
    const m = $('#doc-msg');
    if (m) { m.textContent = text; m.className = `lib-msg ${tone}`; }
  }

  async function saveDoc() {
    const { tag, key } = state.doc;
    try {
      await api('PUT', '/api/docs/file', { tag, key, content: $('#doc-body').value });
      state.doc.dirty = false;
      await loadTree(tag);
      const info = state.docTrees[tag].docs.find((d) => d.key === key) || {};
      docMsg(info.status === 'local' ? 'Guardado en este PC.' : 'Guardado en este PC. Para compartirlo: Sincronizar en el explorador.', 'good');
    } catch (e) { docMsg(e.message, 'bad'); }
  }

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 's' && !$('#tags-view').hidden && !$('#proj-doc').hidden && $('#doc-save')) {
      e.preventDefault();
      saveDoc();
    }
  });

  // --- Rutas navegables: cada parte abre el análisis de esa carpeta ------------------------

  function crumbs(p, { link = true } = {}) {
    const inHome = state.home && within(p, state.home);
    if (!inHome || !link) return `<code>${esc(short(p))}</code>`;
    const rest = p.slice(state.home.length).split(state.sep).filter(Boolean);
    let acc = state.home;
    const parts = [`<button type="button" class="crumb" data-explore="${esc(state.home)}" title="Analizar ~">~</button>`];
    for (const seg of rest) {
      acc += state.sep + seg;
      parts.push(`<button type="button" class="crumb" data-explore="${esc(acc)}" title="Analizar esta carpeta">${esc(seg)}</button>`);
    }
    return `<span class="crumbs">${parts.join('<span class="crumb-sep">/</span>')}</span>`;
  }

  // --- Vista general: sugerencias + carpetas ---------------------------------------------------

  function repoBadge(f) {
    if (!f.exists) return '<span class="proj-badge warn" title="La carpeta ya no existe en el disco">no existe</span>';
    if (!f.repo) return f.contains.length ? '' : '<span class="proj-badge">sin git</span>';
    if (!f.repo.hasRemote) return `<span class="proj-badge" title="${esc(f.repo.root)}">git sin remoto</span>`;
    const label = `${f.repo.provider === 'github' ? 'GitHub' : f.repo.provider === 'gitlab' ? 'GitLab' : f.repo.provider === 'bitbucket' ? 'Bitbucket' : esc(f.repo.host)} · ${esc(f.repo.slug)}`;
    return `<a class="proj-badge repo ${esc(f.repo.provider)}" href="${esc(f.repo.web)}" target="_blank" rel="noopener noreferrer" title="Abrir el repo">${label}</a>`;
  }

  // Sugerencias ignoradas: preferencia de este navegador.
  const DISMISS_KEY = 'agents-ram.proj.dismissed';
  const sugKey = (s) => `${s.type}:${s.roots.join('|')}`;
  const dismissed = {
    get() { try { return new Set(JSON.parse(localStorage.getItem(DISMISS_KEY) || '[]')); } catch { return new Set(); } },
    set(set) { try { localStorage.setItem(DISMISS_KEY, JSON.stringify([...set])); } catch { /* sin almacenamiento */ } },
  };
  const visibleSuggestions = () => { const d = dismissed.get(); return state.suggestions.filter((s) => !d.has(sugKey(s))); };
  const SUG_SHOWN = 3;

  // ¿Estos repos (owner/nombre) son de un proyecto del equipo? Entonces la carpeta
  // es ese proyecto: no hay que crear otro.
  function teamProjectFor(slugs) {
    const want = new Set(slugs.filter(Boolean).map((x) => String(x).toLowerCase()));
    if (!want.size || !state.team) return null;
    return (state.team.projects || []).find((p) => (p.slugs || []).some((k) => want.has(k.replace(/^[^/]+\//, '')))) || null;
  }

  function suggestionCard(s, i) {
    const teamP = s.type === 'group' ? teamProjectFor(s.repos.map((r) => r.slug)) : null;
    if (teamP) {
      return `<div class="proj-sug team" data-key="${esc(sugKey(s))}">
      <div class="proj-sug-title">${ic('users')} ${crumbs(s.root)} tiene repos de <b>${esc(teamP.name)}</b>, proyecto de tu equipo: ${s.repos.map((r) => `<code>${esc(base(r.root))}</code>`).join(', ')}</div>
      <div class="proj-sug-act">
        <span>No crees otro proyecto: usa esta carpeta para «${esc(teamP.name)}». Lo que falte del proyecto se clona dentro de ella.</span>
        <button type="button" class="primary proj-sug-team" data-project="${esc(teamP.name)}">Usar para «${esc(teamP.name)}»</button>
        <button type="button" class="proj-sug-skip" title="No volver a sugerirlo en este navegador">Ignorar</button>
      </div>
      <div class="proj-sug-msg lib-msg"></div>
    </div>`;
    }
    const repos = s.type === 'group'
      ? s.repos.map((r) => `<code>${esc(base(r.root))}</code>${r.slug ? ` <span class="proj-muted">(${esc(r.slug)})</span>` : ''}`).join(', ')
      : (s.allRoots || s.roots).map((r) => crumbs(r)).join(', ');
    const title = s.type === 'group'
      ? `${crumbs(s.root)} contiene ${s.repos.length} repos: ${repos}`
      : `El repo <b>${esc(s.slug)}</b> está clonado en ${(s.allRoots || s.roots).length} carpetas: ${repos}`;
    const hint = s.type === 'group'
      ? 'Ponle un nombre propio para que compartan memoria entre sí:'
      : s.addTo ? `El proyecto «${esc(s.addTo)}» ya tiene este repo; añade ${s.roots.length > 1 ? 'las demás carpetas' : 'la otra carpeta'} para que compartan memoria:` : 'Únelas para que compartan memoria:';
    return `<div class="proj-sug" data-key="${esc(sugKey(s))}" ${i >= SUG_SHOWN && !state.showAllSug ? 'hidden' : ''}>
      <div class="proj-sug-title">${s.type === 'group' ? ic('folder') : ic('link')} ${title}</div>
      <div class="proj-sug-act">
        <span>${hint}</span>
        ${s.addTo ? '' : `<input type="text" value="${esc(s.name)}" maxlength="40" spellcheck="false" aria-label="Nombre del proyecto">`}
        <button type="button" class="primary proj-sug-go">${s.addTo ? `Añadir a «${esc(s.addTo)}»` : s.type === 'group' ? 'Crear proyecto' : 'Unir'}</button>
        <button type="button" class="proj-sug-skip" title="No volver a sugerirlo en este navegador">Ignorar</button>
      </div>
      <div class="proj-sug-msg lib-msg"></div>
    </div>`;
  }

  // Una fila por repo (o por carpeta sin repo); las subcarpetas del mismo repo
  // con memoria propia van plegadas dentro.
  function groupFolders() {
    const groups = new Map();
    for (const f of state.folders) {
      const key = f.repo ? f.repo.root : f.path;
      const g = groups.get(key) || { key, head: null, children: [] };
      if (f.path === key) g.head = f;
      else g.children.push(f);
      groups.set(key, g);
    }
    return [...groups.values()].map((g) => {
      if (!g.head) {
        // La raíz del repo no tiene memoria propia: fila de grupo con los datos del repo.
        const c = g.children[0];
        g.head = { ...c, path: g.key, count: 0, contains: [], virtual: true };
      }
      g.total = g.head.count + g.children.reduce((n, c) => n + c.count, 0);
      return g;
    }).sort((a, b) => a.key.localeCompare(b.key));
  }

  function subRow(f, root) {
    const rel = f.path.startsWith(root + state.sep) ? f.path.slice(root.length + 1) : short(f.path);
    return `<li><code>${esc(rel)}</code><span>${f.count} recuerdos</span></li>`;
  }

  function folderRow(g) {
    const f = g.head;
    const chips = f.tags.map((t) => `<button type="button" class="proj-chip" data-tag="${esc(t)}" style="--h:${hue(t)}">${ic('folder')} ${esc(t)}</button>`).join('');
    const contains = f.contains.length
      ? `<div class="proj-contains">Contiene ${f.contains.length} repos: ${f.contains.map((c) => `<code>${esc(base(c.root))}</code>`).join(', ')}</div>`
      : '';
    const rootNote = '';
    let actions = '';
    if (!f.tags.length) {
      if (f.suggest && f.suggest.addTo) {
        actions = `<button type="button" class="proj-add" data-tag="${esc(f.suggest.addTo)}" data-root="${esc(f.suggest.root)}" title="El proyecto «${esc(f.suggest.addTo)}» ya tiene otro clon de este repo">Añadir a «${esc(f.suggest.addTo)}»</button>`;
      } else if (f.suggest) {
        actions = `<button type="button" class="proj-quick" data-name="${esc(f.suggest.name)}" data-root="${esc(f.suggest.root)}" title="Crear el proyecto «${esc(f.suggest.name)}» con ${esc(short(f.suggest.root))}">Nombrar «${esc(f.suggest.name)}»</button>`;
      }
      // El home (o algo que lo contenga) no se puede nombrar: uniría todos los proyectos.
      const nameable = within(g.key, state.home) && g.key !== state.home;
      if (f.exists && nameable) actions += `<button type="button" class="proj-custom" data-root="${esc(f.repo && f.repo.root ? f.repo.root : f.path)}" data-name="${esc(f.suggest && !f.suggest.addTo ? f.suggest.name : base(f.path))}">${f.suggest ? 'Otro nombre…' : 'Ponerle nombre…'}</button>`;
    }
    actions += `<button type="button" class="proj-hide" data-path="${esc(g.key)}" title="Ocultar esta carpeta y sus subcarpetas de la lista (la memoria se queda)">Ocultar</button>`;
    const search = [g.key, ...g.children.map((c) => c.path), f.repo && f.repo.slug, ...f.tags].filter(Boolean).join(' ').toLowerCase();
    const subs = g.children.length
      ? `<details class="proj-subs"><summary>${g.children.length} subcarpeta(s) con memoria</summary><ul>${g.children.map((c) => subRow(c, g.key)).join('')}</ul></details>`
      : '';
    return `<li class="proj-row${f.exists ? '' : ' gone'}" data-search="${esc(search)}">
      <div class="proj-main">
        <div class="proj-path">${crumbs(g.key, { link: f.exists })} ${repoBadge(f)} ${chips}</div>
        ${rootNote}${contains}${subs}
      </div>
      <div class="proj-side"><span class="proj-count">${g.total} recuerdos</span>${actions}</div>
    </li>`;
  }

  function renderOverview() {
    $('#proj-overview').hidden = false;
    $('#tag-editor').hidden = true;
    $('#proj-explore').hidden = true;
    $('#proj-doc').hidden = true;
    const sugBox = $('#proj-suggestions');
    const sugs = visibleSuggestions();
    const hiddenCount = state.suggestions.length - sugs.length;
    const more = sugs.length > SUG_SHOWN && !state.showAllSug ? `<button type="button" class="proj-link" id="proj-sug-more">Ver ${sugs.length - SUG_SHOWN} sugerencia(s) más</button>` : '';
    const restore = hiddenCount ? `<button type="button" class="proj-link" id="proj-sug-restore">Restaurar ${hiddenCount} ignorada(s)</button>` : '';
    // Proyectos del equipo sin ubicar cuyos repos sí están en carpetas con memoria de
    // este PC: se ofrece usar la carpeta que los contiene (no crear otro proyecto).
    const localNames = new Set(state.tags.map((t) => t.tag.toLowerCase()));
    const teamFinds = ((state.team && state.team.projects) || []).filter((tp) => !localNames.has(tp.name.toLowerCase())).map((tp) => {
      const want = new Set((tp.slugs || []).map((k) => k.replace(/^[^/]+\//, '')));
      const roots = [...new Set(state.folders.filter((f) => f.repo && f.repo.slug && want.has(f.repo.slug.toLowerCase())).map((f) => f.repo.root))];
      if (!roots.length) return null;
      const split = roots.map((r) => r.split(state.sep));
      let common = roots.length === 1 ? split[0].slice(0, -1) : [];
      if (roots.length > 1) for (let i = 0; i < split[0].length && split.every((x) => x[i] === split[0][i]); i += 1) common.push(split[0][i]);
      return { project: tp, roots, folder: common.join(state.sep) || state.sep };
    }).filter((x) => x && x.folder !== state.home);
    const teamHtml = teamFinds.map((x) => `<div class="proj-sug team">
      <div class="proj-sug-title">${ic('users')} Tienes repos de <b>${esc(x.project.name)}</b>, proyecto de tu equipo: ${x.roots.map((r) => crumbs(r)).join(', ')}</div>
      <div class="proj-sug-act">
        <span>No crees otro proyecto: usa ${crumbs(x.folder)} para «${esc(x.project.name)}». Lo que falte se clona dentro de ella.</span>
        <button type="button" class="primary proj-team-use" data-project="${esc(x.project.name)}" data-folder="${esc(x.folder)}">Usar para «${esc(x.project.name)}»</button>
      </div>
      <div class="proj-sug-msg lib-msg"></div>
    </div>`).join('');
    sugBox.innerHTML = (teamHtml ? `<h4 class="tag-h">Proyectos de tu equipo</h4>${teamHtml}` : '') + (sugs.length || hiddenCount
      ? `<h4 class="tag-h">Sugerencias</h4>${sugs.map(suggestionCard).join('')}<div class="proj-sug-foot">${more}${restore}</div>`
      : '') + '<p id="proj-sug-done" class="lib-msg"></p>';
    sugBox.querySelectorAll('.proj-team-use').forEach((b) => b.addEventListener('click', async () => {
      try {
        const r = await api('POST', '/api/team/locate', { project: b.dataset.project, folder: b.dataset.folder });
        await refresh();
        const m = $('#proj-sug-done');
        if (m) { m.textContent = `«${r.name}» usa ahora ${short(r.folder)}: ${r.found.length} repo(s) encontrados${r.missing.length ? `; faltan ${r.missing.map((x) => x.path).join(', ')} (clónalos dentro de esa carpeta)` : ''}.`; m.className = 'lib-msg good'; }
      } catch (err) {
        const m = b.closest('.proj-sug').querySelector('.proj-sug-msg');
        m.textContent = err.message;
        m.className = 'proj-sug-msg lib-msg bad';
      }
    }));
    $('#proj-sug-more')?.addEventListener('click', () => { state.showAllSug = true; renderOverview(); });
    $('#proj-sug-restore')?.addEventListener('click', () => { dismissed.set(new Set()); renderList(); renderOverview(); });
    sugBox.querySelectorAll('.proj-sug[data-key]').forEach((card) => {
      const s = sugs.find((x) => sugKey(x) === card.dataset.key);
      const input = card.querySelector('input');
      const go = async () => {
        try {
          await (s.addTo ? addToProject(s.addTo, s.roots) : api('PUT', '/api/tags', { tag: input.value, roots: s.roots }));
          await refresh();
        } catch (e) {
          const m = card.querySelector('.proj-sug-msg');
          m.textContent = e.message;
          m.className = 'proj-sug-msg lib-msg bad';
        }
      };
      card.querySelector('.proj-sug-go')?.addEventListener('click', go);
      card.querySelector('.proj-sug-team')?.addEventListener('click', async (e) => {
        try {
          const r = await api('POST', '/api/team/locate', { project: e.target.dataset.project, folder: s.root || s.roots[0] });
          await refresh();
          const m = $('#proj-sug-done');
          if (m) { m.textContent = `«${r.name}» usa ahora ${short(r.folder)}: ${r.found.length} repo(s) encontrados${r.missing.length ? `; faltan ${r.missing.map((x) => x.path).join(', ')} (clónalos dentro de esa carpeta)` : ''}.`; m.className = 'lib-msg good'; }
        } catch (err) {
          const m = card.querySelector('.proj-sug-msg');
          m.textContent = err.message;
          m.className = 'proj-sug-msg lib-msg bad';
        }
      });
      card.querySelector('.proj-sug-skip').addEventListener('click', () => {
        const d = dismissed.get();
        d.add(sugKey(s));
        dismissed.set(d);
        renderList();
        renderOverview();
      });
      input?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
    });

    const ul = $('#proj-folders');
    const groups = groupFolders();
    $('#proj-folders-title').textContent = `Carpetas en Agents Code · ${groups.length} proyecto(s), ${state.folders.length} carpeta(s)`;
    ul.innerHTML = groups.length
      ? groups.map(folderRow).join('')
      : '<li class="lib-none">Todavía no hay carpetas: aparecerán cuando uses un agente con Agents Code.</li>';
    ul.querySelectorAll('.proj-chip').forEach((b) => b.addEventListener('click', () => open(b.dataset.tag)));
    ul.querySelectorAll('.proj-quick').forEach((b) => b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        await api('PUT', '/api/tags', { tag: b.dataset.name, roots: [b.dataset.root] });
        await refresh();
      } catch (e) {
        // Nombre ocupado u otro problema: se abre el editor para resolverlo ahí.
        startNew(b.dataset.root, b.dataset.name);
        msg(e.message, 'bad');
      }
    }));
    ul.querySelectorAll('.proj-custom').forEach((b) => b.addEventListener('click', () => startNew(b.dataset.root, b.dataset.name)));
    ul.querySelectorAll('.proj-add').forEach((b) => b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        await addToProject(b.dataset.tag, [b.dataset.root]);
        await refresh();
      } catch (e) { b.disabled = false; b.title = e.message; }
    }));
    ul.querySelectorAll('.proj-hide').forEach((b) => b.addEventListener('click', () => {
      saveHidden([...state.hidden.map(({ path, children }) => ({ path, children })), { path: b.dataset.path, children: true }]);
    }));
    renderHidden();
    applyFilter();
  }

  // Reglas de carpetas ocultas: "y subcarpetas" o "solo la carpeta".
  function renderHidden() {
    const box = $('#proj-hidden');
    const open = box.open;
    box.innerHTML = `<summary>${state.hiddenFolders} carpeta(s) oculta(s) de esta lista · la memoria se sigue usando</summary>
      <ul>${state.hidden.map((r, i) => `<li>
        <code>${esc(short(r.path))}</code>
        <span class="proj-muted">${r.children ? 'y subcarpetas' : 'solo la carpeta'} · ${r.folders} carpeta(s), ${r.count} recuerdos</span>
        <button type="button" data-i="${i}" title="Volver a mostrarla">Mostrar</button>
      </li>`).join('') || '<li class="lib-none">Ninguna</li>'}</ul>
      <button type="button" class="proj-link" id="proj-hidden-reset">Restablecer las predeterminadas (clientes, Descargas, Documentos y home)</button>`;
    box.open = open;
    box.querySelectorAll('li button').forEach((b) => b.addEventListener('click', () => {
      saveHidden(state.hidden.filter((_, i) => i !== Number(b.dataset.i)).map(({ path, children }) => ({ path, children })));
    }));
    $('#proj-hidden-reset').addEventListener('click', () => saveHidden(null));
  }

  async function saveHidden(rules) {
    try {
      await api('PUT', '/api/projects/hidden', rules === null ? { reset: true } : { rules });
      await refresh();
    } catch (e) {
      $('#proj-folders-title').textContent = e.message;
    }
  }

  // --- Explorador: analizar una carpeta y sus niveles -------------------------------------------

  async function explore(p) {
    if (state.view === 'editor' && !guard()) return;
    state.view = 'explore';
    state.explorePath = p;
    $('#proj-overview').hidden = true;
    $('#tag-editor').hidden = true;
    $('#proj-explore').hidden = false;
    $('#proj-doc').hidden = true;
    $('#proj-crumbs').innerHTML = crumbs(p);
    $('#proj-explore-body').innerHTML = '<p class="lib-hint">Analizando la carpeta…</p>';
    renderList();
    try {
      const data = await api('GET', `/api/projects/analyze?path=${encodeURIComponent(p)}`);
      if (state.explorePath !== p) return; // ya se navegó a otra
      state.explore = data;
      renderExplore();
    } catch (e) {
      $('#proj-explore-body').innerHTML = `<p class="lib-msg bad">${esc(e.message)}</p>`;
    }
  }

  function exploreSuggestion(d) {
    const s = d.suggestion;
    const name = base(d.path);
    if (!s) {
      if (d.isHome) return '<p class="lib-hint">El home no se puede nombrar como proyecto: uniría todos tus proyectos. Entra en una carpeta.</p>';
      return '<p class="lib-hint">Aquí no hay repos de git. Entra en una subcarpeta o ponle nombre a mano con «+ Proyecto».</p>';
    }
    if (s.type === 'named') {
      return `<div class="proj-sug done">${ic('check', 'ok')} Esta carpeta ya es el proyecto <button type="button" class="proj-chip" data-tag="${esc(s.tag)}" style="--h:${hue(s.tag)}">${ic('folder')} ${esc(s.tag)}</button></div>`;
    }
    // Funciones: solo se arma el texto del tipo que toca (single lee d.repos[0]).
    const text = {
      group: () => `<b>${esc(name)}</b> contiene <b>${d.repos.length} repos</b>. Ponle un nombre propio para que todos compartan memoria:`,
      single: () => `Dentro hay un solo repo (<code>${esc(d.repos[0].rel)}</code>). Nómbralo:`,
      repo: () => (s.inRepo ? `Esta carpeta está dentro del repo ${crumbs(s.roots[0])}. Nombra el repo completo:` : 'Esta carpeta es un repo. Nómbralo:'),
    }[s.type]();
    const already = d.tags.length && s.type !== 'group' ? `<div class="proj-muted">Ya pertenece a: ${d.tags.map((t) => `<button type="button" class="proj-chip" data-tag="${esc(t)}" style="--h:${hue(t)}">${ic('folder')} ${esc(t)}</button>`).join(' ')}</div>` : '';
    return `<div class="proj-sug" id="proj-explore-sug">
      <div class="proj-sug-title">${s.type === 'group' ? ic('folder') : ic('bookmark')} ${text}</div>
      <div class="proj-sug-act">
        <input type="text" value="${esc(s.name)}" maxlength="40" spellcheck="false" aria-label="Nombre del proyecto">
        <button type="button" class="primary proj-sug-go">Crear proyecto</button>
        ${d.tags.length && s.type === 'group' ? `<span class="proj-muted">Ahora está dentro de: ${d.tags.map((t) => esc(t)).join(', ')}</span>` : ''}
      </div>
      ${already}
      <div class="proj-sug-msg lib-msg"></div>
    </div>`;
  }

  function renderExplore() {
    const d = state.explore;
    const repoLine = d.repo
      ? `<p>${repoBadge({ exists: true, repo: d.repo, contains: [] })} ${d.repo.root !== d.path ? `<span class="proj-muted">raíz del repo: ${crumbs(d.repo.root)}</span>` : ''}</p>`
      : '';
    const repos = d.repos.length
      ? `<h4 class="tag-h">Repos dentro (${d.repos.length})</h4><ul class="proj-x-list">${d.repos.map((r) => `<li>
          <button type="button" class="proj-x-open" data-explore="${esc(r.root)}"><code>${esc(r.rel)}</code></button>
          ${r.hasRemote ? repoBadge({ exists: true, repo: r, contains: [] }) : '<span class="proj-badge">git sin remoto</span>'}
          ${r.tags.map((t) => `<button type="button" class="proj-chip" data-tag="${esc(t)}" style="--h:${hue(t)}">${ic('folder')} ${esc(t)}</button>`).join('')}
          <span class="proj-count">${r.count} recuerdos</span>
        </li>`).join('')}</ul>`
      : '';
    const children = d.children.length
      ? `<h4 class="tag-h">Subcarpetas</h4><ul class="proj-x-list">${d.children.map((c) => `<li>
          <button type="button" class="proj-x-open" data-explore="${esc(c.path)}">${ic('folder-open')} ${esc(c.name)}</button>
          ${c.repo ? (c.repo.hasRemote ? repoBadge({ exists: true, repo: c.repo, contains: [] }) : '<span class="proj-badge">git sin remoto</span>') : c.repos ? `<span class="proj-contains">${c.repos} repo(s) dentro</span>` : ''}
          ${c.tags.filter((t) => !d.tags.includes(t)).map((t) => `<button type="button" class="proj-chip" data-tag="${esc(t)}" style="--h:${hue(t)}">${ic('folder')} ${esc(t)}</button>`).join('')}
          ${c.count ? `<span class="proj-count">${c.count} recuerdos</span>` : ''}
        </li>`).join('')}${d.truncated ? '<li class="lib-none">… y más (se muestran 200)</li>' : ''}</ul>`
      : '<p class="lib-hint">No tiene subcarpetas.</p>';
    $('#proj-explore-body').innerHTML = `
      <div class="proj-x-head">
        <h2>${esc(d.isHome ? '~' : base(d.path))}</h2>
        <span class="proj-muted">${d.count} recuerdos guardados aquí y en sus subcarpetas</span>
      </div>
      ${repoLine}
      ${exploreSuggestion(d)}
      ${repos}
      ${children}`;
    const sug = $('#proj-explore-sug');
    if (sug) {
      const input = sug.querySelector('input');
      const go = async () => {
        try {
          await api('PUT', '/api/tags', { tag: input.value, roots: d.suggestion.roots });
          await refresh();
          await explore(d.path);
        } catch (e) {
          const m = sug.querySelector('.proj-sug-msg');
          m.textContent = e.message;
          m.className = 'proj-sug-msg lib-msg bad';
        }
      };
      sug.querySelector('.proj-sug-go').addEventListener('click', go);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
    }
  }

  // Añade carpetas a un proyecto con nombre que ya existe.
  function addToProject(tag, roots) {
    const t = state.tags.find((x) => x.tag === tag);
    if (!t) throw new Error(`No existe el proyecto "${tag}"`);
    return api('PUT', '/api/tags', { tag, previous: tag, roots: [...t.roots, ...roots.filter((r) => !t.roots.includes(r))] });
  }

  function applyFilter() {
    const q = $('#proj-filter').value.trim().toLowerCase();
    document.querySelectorAll('#proj-folders .proj-row').forEach((li) => { li.hidden = !!q && !li.dataset.search.includes(q); });
  }

  function showAll() {
    if (state.view === 'editor' && !guard()) return;
    state.view = 'all';
    state.current = null;
    state.dirty = false;
    if (window.AgentsConsole) window.AgentsConsole.hide();
    renderList();
    renderOverview();
  }

  // --- Editor de un proyecto con nombre ----------------------------------------------------------

  function guard() {
    if (!state.dirty) return true;
    if (state.armedSwitch) { state.armedSwitch = false; return true; }
    state.armedSwitch = true;
    msg('Hay cambios sin guardar. Vuelve a hacer clic para descartarlos.', 'bad');
    return false;
  }

  function show(name, roots) {
    // Al cambiar de proyecto nunca se entra directo en la Consola.
    if (state.current !== name && state.ptab === 'console') state.ptab = 'summary';
    state.view = 'editor';
    state.current = name;
    state.roots = roots.slice();
    state.dirty = false;
    state.armedDelete = false;
    state.armedSwitch = false;
    $('#proj-overview').hidden = true;
    $('#proj-explore').hidden = true;
    $('#proj-doc').hidden = true;
    $('#tag-editor').hidden = false;
    $('#tag-name').value = name || '';
    headActions(name);
    $('#tag-delete').hidden = name === null;
    $('#tag-delete').textContent = 'Eliminar';
    $('#tag-root-input').value = '';
    msg('');
    renderRoots();
    renderList();
    renderTeam();
  }

  // Cabecera del proyecto: renombrar y salir (o quitar, si es solo local).
  function headActions(name) {
    const box = $('#tag-head-actions');
    const input = $('#tag-name');
    headMsg('');
    box.hidden = name === null;
    input.readOnly = name !== null;
    renaming(false);
    if (name === null) return;
    const tp = teamProj(name);
    const member = tp && isMember();
    $('#tag-rename').hidden = member;
    const leave = $('#tag-leave');
    leave.dataset.mode = member ? 'leave' : tp ? '' : 'remove';
    leave.hidden = !leave.dataset.mode;
    leave.classList.remove('armed');
    leave.querySelector('span').textContent = member ? 'Salir del proyecto' : 'Quitar proyecto';
    const del = $('#tag-team-delete');
    del.hidden = !(tp && !member);
    del.classList.remove('armed');
    document.querySelectorAll('#tag-editor > .confirm-name').forEach((x) => x.remove());
    leave.title = member
      ? 'Deja de recibirlo en este PC. No se borra nada: su memoria y sus carpetas se quedan, y puedes volver a unirte.'
      : 'Deshace el proyecto: las carpetas y su memoria no se borran, pero dejan de compartirla.';
  }

  function headMsg(text, tone = '') {
    const el = $('#tag-head-msg');
    el.textContent = text;
    el.className = `lib-msg tag-head-msg ${tone}`;
  }

  function renaming(on) {
    const input = $('#tag-name');
    $('#tag-rename').hidden = on || (teamProj(state.current) && isMember());
    $('#tag-rename-ok').hidden = !on;
    $('#tag-rename-cancel').hidden = !on;
    $('#tag-leave').hidden = on || !$('#tag-leave').dataset.mode;
    $('#tag-team-delete').hidden = on || !(teamProj(state.current) && !isMember());
    input.readOnly = !on && state.current !== null;
    input.classList.toggle('editing', on);
    if (on) { input.focus(); input.select(); }
  }

  async function saveName() {
    const name = $('#tag-name').value.trim();
    if (!name || name === state.current) { renaming(false); $('#tag-name').value = state.current; return; }
    const t = state.tags.find((x) => x.tag === state.current);
    $('#tag-rename-ok').disabled = true;
    try {
      const saved = await api('PUT', '/api/tags', { tag: name, roots: t ? t.roots : state.roots, previous: state.current });
      await refresh();
      show(saved.tag, saved.roots);
      headMsg(teamProj(saved.tag) ? 'Nombre cambiado, también en el equipo.' : 'Nombre cambiado.', 'good');
    } catch (e) { headMsg(e.message, 'bad'); } finally { $('#tag-rename-ok').disabled = false; }
  }

  async function leaveOrRemove() {
    const b = $('#tag-leave');
    const member = b.dataset.mode === 'leave';
    if (!b.classList.contains('armed')) {
      b.classList.add('armed');
      b.querySelector('span').textContent = '¿Seguro? Clic otra vez';
      headMsg(member
        ? 'Dejarás de recibirlo en este PC. La memoria y las carpetas se quedan; puedes volver desde «Proyectos que dejaste».'
        : 'Solo se borra el nombre: la memoria se queda, pero esas carpetas dejan de compartirla.', 'bad');
      return;
    }
    b.disabled = true;
    try {
      if (member) await api('POST', '/api/team/leave-project', { project: state.current });
      else await api('DELETE', `/api/tags/${encodeURIComponent(state.current)}`);
      state.dirty = false;
      state.view = 'all';
      state.current = null;
      await refresh();
      showAll();
    } catch (e) { headMsg(e.message, 'bad'); } finally { b.disabled = false; }
  }

  // Administrador: borrar el proyecto en el hub. El proyecto local se queda.
  function deleteFromTeam() {
    const tp = teamProj(state.current);
    if (!tp) return;
    const b = $('#tag-team-delete');
    b.classList.add('armed');
    headMsg('');
    window.confirmByName({
      after: $('#tag-head-msg'),
      name: tp.name,
      action: 'Eliminar del equipo',
      message: `Se borra «${tp.name}» del equipo para todos, con sus hechos, notas, documentos y carpetas compartidas en el hub. No se puede deshacer. Tu proyecto local y su memoria se quedan.`,
      onCancel: () => b.classList.remove('armed'),
      onConfirm: async () => {
        await api('DELETE', `/api/team/projects/${tp.id}`);
        await api('POST', '/api/team/sync', {}).catch(() => null);
        const name = state.current;
        await refresh();
        if (state.tags.some((x) => x.tag === name)) { show(name, state.tags.find((x) => x.tag === name).roots); headMsg('Eliminado del equipo. El proyecto sigue en este PC: «Quitar proyecto» lo deshace aquí.', 'good'); } else showAll();
      },
    });
  }

  function open(name) {
    if (state.view === 'editor' && !guard()) return;
    const t = state.tags.find((x) => x.tag === name);
    if (t) show(t.tag, t.roots);
  }

  function startNew(root, name) {
    if (state.view === 'editor' && !guard()) return;
    show(null, root ? [root] : []);
    $('#tag-name').value = name || (root ? base(root) : '');
    state.dirty = !!root;
    $('#tag-name').focus();
    $('#tag-name').select();
  }

  function markDirty() {
    state.dirty = true;
    state.armedSwitch = false;
    msg('Sin guardar', 'muted');
  }

  function renderRoots() {
    const ul = $('#tag-roots');
    ul.innerHTML = state.roots.length ? '' : '<li class="lib-none">Añade al menos una carpeta</li>';
    state.roots.forEach((r, i) => {
      const li = document.createElement('li');
      li.innerHTML = `<code>${esc(short(r))}</code><button type="button" title="Quitar">${ic('x')}</button>`;
      const saved = state.current !== null && (state.tags.find((x) => x.tag === state.current) || { roots: [] }).roots.includes(r);
      if (saved) {
        // Carpeta ya guardada: se quita al momento (con confirmación).
        armable(li.querySelector('button'), 'Quitar', () => removeRoot(state.current, r), (m) => msg(m, 'bad'));
      } else {
        li.querySelector('button').addEventListener('click', () => {
          state.roots.splice(i, 1);
          markDirty();
          renderRoots();
        });
      }
      ul.appendChild(li);
    });
    const tp = state.current !== null ? teamProj(state.current) : null;
    for (const r of (tp && tp.excluded) || []) {
      const li = document.createElement('li');
      li.className = 'root-excluded';
      li.innerHTML = `<code>${esc(short(r))}</code><span class="proj-muted">quitada en este PC</span><button type="button" title="Volver a añadirla">${ic('rotate-ccw')}</button>`;
      li.querySelector('button').addEventListener('click', async () => {
        try {
          await api('POST', '/api/team/restore-root', { tag: state.current, root: r });
          await refresh();
          const now = state.tags.find((x) => x.tag === state.current);
          if (now) { state.roots = now.roots.slice(); renderRoots(); }
        } catch (e) { msg(e.message, 'bad'); }
      });
      ul.appendChild(li);
    }
    const covered = state.folders.filter((f) => state.roots.some((r) => within(f.path, r)));
    $('#tag-covered').innerHTML = covered.length
      ? covered.map((f) => `<li><code>${esc(short(f.path))}</code><span>${f.repo && f.repo.slug ? `${esc(f.repo.slug)} · ` : ''}${f.count} recuerdos</span></li>`).join('')
      : `<li class="lib-none">${state.roots.length ? 'Ninguna carpeta con memoria guardada todavía; se sumarán cuando trabajes en ellas.' : '—'}</li>`;
  }

  // Candidatas: carpetas con memoria, sus raíces de repo y sus carpetas padre (sin llegar al home).
  function candidates(query) {
    const map = new Map();
    const add = (dir, f) => {
      const c = map.get(dir) || { path: dir, folders: 0, count: 0, slug: null };
      c.folders += 1;
      c.count += f.count;
      if (f.repo && f.repo.root === dir && f.repo.slug) c.slug = f.repo.slug;
      map.set(dir, c);
    };
    for (const f of state.folders) {
      let dir = f.path;
      while (dir && within(dir, state.home) && dir !== state.home) {
        add(dir, f);
        const parent = dir.slice(0, dir.lastIndexOf(state.sep)) || state.sep;
        if (parent === dir) break;
        dir = parent;
      }
    }
    const q = query.trim().toLowerCase().replace(/^~/, '');
    return [...map.values()]
      .filter((c) => !state.roots.includes(c.path) && (!q || `${short(c.path)} ${c.slug || ''}`.toLowerCase().includes(q)))
      .sort((a, b) => (b.folders - a.folders) || (b.count - a.count))
      .slice(0, 12);
  }

  function renderSuggest() {
    const ul = $('#tag-suggest');
    const list = candidates($('#tag-root-input').value);
    ul.hidden = !list.length || document.activeElement !== $('#tag-root-input');
    ul.innerHTML = list.map((c) => `<li><button type="button" data-path="${esc(c.path)}">
      <code>${esc(short(c.path))}</code>
      <span>${c.slug ? `${esc(c.slug)} · ` : ''}${c.folders > 1 ? `${c.folders} carpetas · ` : ''}${c.count} recuerdos</span>
    </button></li>`).join('');
    ul.querySelectorAll('button').forEach((b) => b.addEventListener('mousedown', (e) => {
      e.preventDefault();
      addRoot(b.dataset.path);
    }));
  }

  function addRoot(raw) {
    let r = String(raw || '').trim().replace(/[\\/]+$/, '');
    if (!r) return null;
    if (r === '~' || r.startsWith('~/')) r = state.home + r.slice(1);
    if (!r.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(r)) return msg('La ruta debe ser absoluta o empezar con ~/', 'bad');
    if (state.roots.includes(r)) return msg('Esa carpeta ya está en el proyecto', 'bad');
    state.roots.push(r);
    if (!$('#tag-name').value.trim()) $('#tag-name').value = base(r);
    $('#tag-root-input').value = '';
    markDirty();
    renderRoots();
    renderSuggest();
    return null;
  }

  // --- El proyecto en el equipo: qué se comparte y qué no, miembros, sincronizar ---------------

  async function teamApi(method, path, body) {
    return api(method, `/api/team${path}`, body);
  }

  // Pestañas de la página del proyecto: Compartir si hay equipo; Miembros
  // (administrador) y Reportes si el proyecto se comparte; Consola en todo proyecto con
  // nombre; Carpetas siempre, al final.
  // Orden de preferencia: la primera disponible se abre al entrar (nunca la Consola: abrir
  // un proyecto no arranca ninguna shell).
  const PTABS = ['summary', 'share', 'members', 'items', 'reports', 'console', 'folders'];
  state.ptab = 'summary';
  function applyPTab() {
    const inTeam = !!(state.team && state.current);
    const info = state.teamInfo;
    const avail = { folders: true, console: state.current !== null, summary: !!(info && info.shared), share: inTeam, members: !!(info && info.shared && info.admin), items: !!(info && info.shared), reports: !!(info && info.shared) };
    // Mientras se consulta el equipo se conserva la pestaña elegida.
    const pending = inTeam && !info;
    if (!avail[state.ptab] && !pending) state.ptab = PTABS.find((k) => avail[k] && k !== 'console');
    const bar = $('#tag-tabs');
    bar.hidden = state.current === null;
    bar.querySelectorAll('[data-ptab]').forEach((b) => {
      const k = b.dataset.ptab;
      b.hidden = !avail[k] && !(pending && k === state.ptab);
      b.classList.toggle('on', k === state.ptab);
      b.setAttribute('aria-selected', String(k === state.ptab));
    });
    const dot = bar.querySelector('.ptab-dot');
    dot.hidden = !(info && info.members && info.members.some((m) => window.AgentsPresence.isActive(m.presence, info.now)));
    $('#tag-editor .ppanel[data-ppanel="folders"]').hidden = state.ptab !== 'folders';
    $('#tag-console').hidden = state.ptab !== 'console';
    if (window.AgentsConsole) {
      if (state.ptab === 'console' && state.current !== null) window.AgentsConsole.show(state.current);
      else window.AgentsConsole.hide();
    }
    const box = $('#tag-team');
    box.classList.toggle('ptab-hidden', state.ptab === 'folders' || state.ptab === 'console');
    box.querySelectorAll('[data-ppanel]').forEach((el) => { el.hidden = el.dataset.ppanel !== state.ptab; });
    const sum = $('#tag-summary');
    sum.hidden = state.ptab !== 'summary';
    if (state.ptab === 'summary' && info && info.shared && sum.dataset.project !== String(info.projectId)) renderSummary(info.projectId, info.admin);
    const items = $('#tag-items');
    items.hidden = state.ptab !== 'items';
    if (state.ptab === 'items' && info && info.shared && items.dataset.project !== String(info.projectId)) renderItems(info.projectId);
  }

  // --- Resumen: historial de lo que se hizo en el proyecto ------------------------------
  // Novedades del proyecto y actividad de cada integrante con agentes, por día.
  const EVENT_ICON = { docs: 'file-text', notes: 'bookmark', repo: 'folder', folder: 'folder-open', share: 'settings', project: 'plus' };
  const CLIENT_NAME = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor', opencode: 'OpenCode' };

  async function renderSummary(pid, isAdmin) {
    const box = $('#tag-summary');
    box.dataset.project = String(pid);
    box.innerHTML = '<p class="lib-hint">Cargando…</p>';
    let data;
    try { data = await teamApi('GET', `/history?project=${pid}`); } catch (e) { box.innerHTML = `<p class="lib-msg bad">${esc(e.message)}</p>`; return; }
    const people = [...new Set(data.items.map((x) => x.user).filter(Boolean))].sort();
    state.sumFilter = state.sumFilter || { who: '', days: '30' };
    const draw = () => {
      const { who, days } = state.sumFilter;
      const since = days ? Date.now() - Number(days) * 86400000 : 0;
      const rows = data.items.filter((x) => (!who || x.user === who) && Date.parse(x.at) >= since);
      const byDay = new Map();
      for (const x of rows) {
        const d = new Date(x.at).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
        if (!byDay.has(d)) byDay.set(d, []);
        byDay.get(d).push(x);
      }
      const time = (x) => new Date(x.at).toLocaleTimeString([], { timeStyle: 'short' });
      const entry = (x) => {
        if (x.kind === 'event') {
          return `<li class="sum-item"><span class="sum-ic">${ic(EVENT_ICON[x.type] || 'circle')}</span><div><span class="proj-muted">${esc(time(x))}</span> ${esc(x.text)}</div></li>`;
        }
        const head = `<b>${esc(x.user)}</b> trabajó con ${(x.clients || []).map((c) => CLIENT_NAME[c] || c).join(' y ') || 'agentes'}${x.period === 'session' ? ' (una sesión)' : ''}: ${x.prompts} pedido(s), ${x.filesTotal} archivo(s), ${x.commits.length} commit(s)${x.pc ? ` <span class="proj-muted">· PC ${esc(x.pc)}</span>` : ''}`;
        const body = [
          x.summary && x.summary.length ? `<ul>${x.summary.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : '',
          x.commits.length ? `<div class="sum-commits">${x.commits.map((c) => `<div><code>${esc(c.hash)}</code> ${esc(c.subject)} <span class="proj-muted">${esc(c.repo)}</span></div>`).join('')}</div>` : '',
          x.facts && x.facts.length ? `<details><summary class="proj-muted">${x.facts.length} hecho(s)</summary><ul>${x.facts.map((f) => `<li>${esc(f)}</li>`).join('')}</ul></details>` : '',
          isAdmin && x.files && x.files.length ? `<details><summary class="proj-muted">Archivos (${x.filesTotal})</summary><ul class="rep-files">${x.files.map((f) => `<li><code>${esc(f.path)}</code></li>`).join('')}</ul></details>` : '',
        ].join('');
        return `<li class="sum-item act"><span class="sum-ic">${ic('activity')}</span><div><span class="proj-muted">${esc(time(x))}</span> ${head}${body}</div></li>`;
      };
      box.querySelector('.sum-list').innerHTML = byDay.size
        ? [...byDay].map(([d, xs]) => `<h5 class="sum-day">${esc(d)}</h5><ul class="sum-ul">${xs.map(entry).join('')}</ul>`).join('')
        : '<p class="lib-hint">Nada en ese periodo.</p>';
    };
    box.innerHTML = `<div class="team-card">
        <h3>Resumen de «${esc(data.project)}»</h3>
        <p class="lib-hint">Lo que se hizo en el proyecto: cambios en documentos, hechos y notas, repos y carpetas, y el trabajo de ${isAdmin ? 'cada integrante' : 'los integrantes'} con agentes (resumen del día y commits).</p>
        <div class="team-row">
          <select id="sum-who"><option value="">${isAdmin ? 'Todos' : 'Todos los integrantes'}</option>${people.map((u) => `<option ${state.sumFilter.who === u ? 'selected' : ''}>${esc(u)}</option>`).join('')}</select>
          <select id="sum-days">${[['7', 'Últimos 7 días'], ['30', 'Últimos 30 días'], ['', 'Todo']].map(([v, l]) => `<option value="${v}" ${state.sumFilter.days === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
        </div>
        <div class="sum-list"></div>
      </div>`;
    $('#sum-who').addEventListener('change', (e) => { state.sumFilter.who = e.target.value; draw(); });
    $('#sum-days').addEventListener('change', (e) => { state.sumFilter.days = e.target.value; draw(); });
    draw();
  }

  // --- Tus skills y agentes de este proyecto ---------------------------------------
  // Se guardan en este PC, se sincronizan con tus otros PCs (botón Sincronizar) y se
  // instalan dentro de los repos del proyecto para Claude Code.
  const ITEM_STATUS = { synced: ['ok', 'sincronizado'], edited: ['pending', 'cambiado aquí: se sube al sincronizar'], new: ['pending', 'nuevo: se sube al sincronizar'], conflict: ['conflict', 'conflicto con otro de tus PCs'] };
  const ITEM_TEMPLATE = {
    skills: (n) => `---\nname: ${n}\ndescription: Cuándo usarla en este proyecto (una o dos frases).\n---\n\n# ${n}\n\nInstrucciones para el agente.\n`,
    agents: (n) => `---\nname: ${n}\ndescription: Qué hace este agente y cuándo delegarle trabajo.\n---\n\nEres un agente que…\n`,
  };

  async function renderItems(pid, note = '') {
    const box = $('#tag-items');
    box.dataset.project = String(pid);
    let rows = [];
    try { rows = await api('GET', `/api/my-items?project=${pid}`); } catch (e) { box.innerHTML = `<p class="lib-msg bad">${esc(e.message)}</p>`; return; }
    const sel = state.itemSel && rows.find((r) => r.kind === state.itemSel.kind && r.name === state.itemSel.name);
    box.innerHTML = `<div class="team-card">
        <h3>Tus skills y agentes de este proyecto</h3>
        <p class="lib-hint">Solo para este proyecto: se instalan dentro de sus repos para Claude Code (sin aparecer como cambios en git) y se sincronizan con tus otros PCs con el botón Sincronizar.</p>
        <div class="items-list">${rows.length ? rows.map((r) => `<button type="button" class="items-row ${sel && sel.kind === r.kind && sel.name === r.name ? 'on' : ''}" data-kind="${r.kind}" data-name="${esc(r.name)}">
            <span class="lib-dot ${ITEM_STATUS[r.status][0]}" title="${esc(ITEM_STATUS[r.status][1])}"></span>
            <b>${esc(r.name)}</b> <span class="lib-tag">${r.kind === 'skills' ? 'Skill' : 'Agente'}</span>
            <span class="proj-muted">${esc(r.description || '')}</span></button>`).join('') : '<p class="lib-hint">Todavía no tienes ninguno en este proyecto.</p>'}</div>
        <div class="team-row"><select id="it-kind"><option value="skills">Skill</option><option value="agents">Agente</option></select>
          <input type="text" id="it-new" placeholder="nombre-nuevo" spellcheck="false" maxlength="64"><button type="button" id="it-add">${ic('plus')} Crear</button></div>
        ${sel ? `<div class="items-editor">
          <div class="team-row"><b>${esc(sel.name)}</b> <span class="lib-tag">${sel.kind === 'skills' ? 'Skill' : 'Agente'}</span> <span class="lib-chip ${ITEM_STATUS[sel.status][0]}">${esc(ITEM_STATUS[sel.status][1])}</span></div>
          ${sel.status === 'conflict' ? '<div class="team-row"><span class="lib-msg bad">Lo cambiaste aquí y en otro PC.</span><button type="button" class="it-resolve" data-choice="theirs">Usar la del otro PC</button><button type="button" class="it-resolve" data-choice="mine">Quedarme con esta</button></div>' : ''}
          <textarea id="it-content" spellcheck="false" rows="16">${esc(sel.content)}</textarea>
          <div class="team-row"><button type="button" class="primary" id="it-save">Guardar</button><button type="button" class="danger" id="it-del">Eliminar</button></div>
        </div>` : ''}
        <p class="lib-msg ${note ? 'good' : ''}" id="it-msg">${esc(note)}</p>
      </div>`;
    const say = (t, tone) => { const m = $('#it-msg'); m.textContent = t; m.className = `lib-msg ${tone}`; };
    box.querySelectorAll('.items-row').forEach((b) => b.addEventListener('click', () => { state.itemSel = { kind: b.dataset.kind, name: b.dataset.name }; renderItems(pid); }));
    $('#it-add').addEventListener('click', async () => {
      const kind = $('#it-kind').value;
      const name = $('#it-new').value.trim();
      try {
        if (rows.some((r) => r.kind === kind && r.name === name)) throw new Error('Ya tienes uno con ese nombre');
        await api('PUT', `/api/my-items?project=${pid}`, { kind, name, content: ITEM_TEMPLATE[kind](name) });
        state.itemSel = { kind, name };
        renderItems(pid, 'Creado e instalado en los repos de este proyecto. Edítalo y guarda.');
      } catch (e) { say(e.message, 'bad'); }
    });
    $('#it-save')?.addEventListener('click', async () => {
      try {
        await api('PUT', `/api/my-items?project=${pid}`, { kind: sel.kind, name: sel.name, content: $('#it-content').value });
        renderItems(pid, 'Guardado e instalado en los repos. Para tenerlo en tus otros PCs: Sincronizar.');
      } catch (e) { say(e.message, 'bad'); }
    });
    $('#it-del')?.addEventListener('click', async (e) => {
      if (e.target.dataset.armed !== '1') { e.target.dataset.armed = '1'; e.target.textContent = '¿Seguro? Clic otra vez'; return; }
      try {
        await api('DELETE', `/api/my-items?project=${pid}&kind=${sel.kind}&name=${encodeURIComponent(sel.name)}`);
        state.itemSel = null;
        renderItems(pid, 'Eliminado de este PC y de sus repos; al sincronizar se quita también en tus otros PCs.');
      } catch (err) { say(err.message, 'bad'); }
    });
    box.querySelectorAll('.it-resolve').forEach((b) => b.addEventListener('click', async () => {
      try {
        await api('POST', `/api/my-items?project=${pid}`, { kind: sel.kind, name: sel.name, resolve: b.dataset.choice });
        renderItems(pid, b.dataset.choice === 'mine' ? 'Te quedas con esta: se sube al sincronizar.' : 'Ahora tienes la versión de tu otro PC.');
      } catch (e) { say(e.message, 'bad'); }
    }));
  }
  $('#tag-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ptab]');
    if (!b) return;
    state.ptab = b.dataset.ptab;
    applyPTab();
  });

  async function renderTeam(note) {
    const box = $('#tag-team');
    state.teamInfo = null;
    const inTeam = !!(state.team && state.current);
    box.hidden = !inTeam;
    applyPTab();
    if (!inTeam) return;
    box.innerHTML = '<p class="lib-hint">Consultando el equipo…</p>';
    applyPTab();
    let st;
    try { st = await teamApi('GET', `/project-status?tag=${encodeURIComponent(state.current)}`); } catch (e) {
      box.innerHTML = `<h4 class="tag-h">En el equipo</h4><p class="lib-msg bad">${esc(e.message)}</p>`;
      return;
    }
    if (st.tag !== state.current && st.tag.toLowerCase() !== String(state.current).toLowerCase()) return; // se cambió de proyecto
    const isAdmin = st.role === 'admin';
    if (!st.shared) {
      box.innerHTML = `<h4 class="tag-h" data-ppanel="share">En el equipo «${esc(st.hubName)}»</h4>
        <div class="team-card" data-ppanel="share"><p><b>Este proyecto no se comparte con el equipo.</b> Todo lo suyo (repos, carpetas, hechos y notas) está solo en este PC.</p>
        ${isAdmin ? '<div class="team-row"><button type="button" class="primary" id="tt-share">Compartir con el equipo</button></div>' : '<p class="lib-hint">Solo el administrador puede compartir proyectos.</p>'}
        <p class="tt-msg lib-msg"></p></div>`;
      state.teamInfo = { shared: false, admin: isAdmin };
      applyPTab();
      $('#tt-share')?.addEventListener('click', (e) => busyTeam(e.target, async () => {
        await teamApi('POST', '/share-tag', { tag: state.current });
        await refresh();
        await renderTeam('Compartido. Ahora elige quién lo ve.');
      }));
      return;
    }
    const p = st.project;
    const repoRow = (r) => `<tr class="${r.shared ? '' : 'tt-off'}">
      <td>${r.shared ? ic('check', 'ok') : ic('x', 'bad')}</td><td><code>${esc(r.path)}</code> <span class="proj-muted">${esc(r.slug)}</span></td>
      <td>${r.shared ? `<span class="lib-chip ok">compartido</span> <span class="lib-tag">${r.required ? 'requerido' : 'opcional'}</span>` : '<span class="lib-chip">solo en este PC</span>'}</td>
      <td class="proj-muted">${r.shared ? (r.localRoot ? 'clonado aquí' : 'no está en este PC') : ''}</td>
      <td>${isAdmin ? (r.shared ? `<button type="button" class="tt-repo-rm" data-slug="${esc(r.slug)}">Dejar de compartir</button>` : `<button type="button" class="tt-repo-add" data-host="${esc(r.host)}" data-slug="${esc(r.slug)}" data-path="${esc(r.path)}">Compartir</button>`) : ''}</td>
    </tr>`;
    const folderRow = (f) => `<tr class="${f.shared ? '' : 'tt-off'}">
      <td>${f.shared ? ic('check', 'ok') : ic('x', 'bad')}</td><td>${ic('folder-open')} <code>${esc(f.shared ? f.path : f.name)}</code></td>
      <td>${f.shared ? (p.share.files ? `<span class="lib-chip ok">compartida</span> <span class="proj-muted">${f.files} archivo(s), ${fmtSize(f.size)}</span>` : '<span class="lib-chip">pausada: el proyecto no comparte archivos</span>') : '<span class="lib-chip">solo en este PC</span>'}</td>
      <td class="proj-muted">${f.shared ? (f.source ? `se sube desde ${esc(short(f.source))}` : f.target ? `se descarga en ${esc(short(f.target))}` : '') : esc(short(f.path))}</td>
      <td>${isAdmin ? (f.shared ? `<button type="button" class="tt-folder-rm" data-id="${f.id}">Dejar de compartir</button>` : `<button type="button" class="tt-folder-add" data-path="${esc(f.path)}">Compartir</button>`) : ''}</td>
    </tr>`;
    const n = st.notes;
    const members = isAdmin ? st.members : [];
    const seeing = members.filter((m) => m.sees);
    const notSeeing = members.filter((m) => !m.sees);
    box.innerHTML = `<h4 class="tag-h" data-ppanel="share">En el equipo «${esc(st.hubName)}»</h4>
      <div class="team-card" data-ppanel="share">
        <div class="team-row"><b>${ic('users')} Compartido con el equipo</b>
          <span class="proj-muted">sincronizado: ${esc(st.lastSync ? new Date(st.lastSync).toLocaleString() : 'nunca')}</span>
          <span class="team-spacer"></span>
          <button type="button" class="primary" id="tt-sync" title="Sube y baja solo los hechos, notas y carpetas de este proyecto">${ic('refresh-cw')} Sincronizar este proyecto</button></div>
        <p class="tt-msg lib-msg"></p>
      </div>
      <div class="team-card" data-ppanel="share">
        <h3>Qué comparte este proyecto</h3>
        <p class="lib-hint">${isAdmin ? 'Marca lo que sale de los PC hacia el equipo en este proyecto. Lo desmarcado deja de subirse y de llegar a los demás (lo ya compartido se conserva en el servidor por si lo vuelves a marcar).' : 'Lo decide el administrador.'}</p>
        <div class="team-access tt-share">
          ${[['facts', 'Hechos'], ['notes', 'Notas'], ['memories', 'Recuerdos (prompts y respuestas)'], ['files', 'Archivos (carpetas compartidas)'], ['docs', 'Documentos de los agentes (.ai/)']].map(([k, label]) => `<label><input type="checkbox" class="tt-share-cb" value="${k}" ${p.share[k] ? 'checked' : ''} ${isAdmin ? '' : 'disabled'}> ${label}</label>`).join('')}
        </div>
        <div class="team-row">Reportes de actividad de los invitados:
          <select id="tt-reports" ${isAdmin ? '' : 'disabled'}>
            ${[['daily', 'Diario'], ['session', 'Por sesión'], ['off', 'Desactivado']].map(([v, l]) => `<option value="${v}" ${(p.share.reports || 'daily') === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select>
          <span class="proj-muted">${isAdmin ? 'qué hicieron con agentes: archivos, commits, comandos por tipo y un resumen (sin el texto de sus conversaciones)' : 'lo decide el administrador'}</span></div>
        ${isAdmin && p.share.memories ? '<p class="lib-msg bad">Recuerdos activado: los prompts y respuestas de este proyecto llegarán a quienes lo ven. Los secretos conocidos se ocultan antes de guardarse, pero revisa que no haya nada personal.</p>' : ''}
        <p class="tt-msg lib-msg"></p>
      </div>
      <div class="team-card" data-ppanel="share">
        <h3>Qué se comparte y qué no</h3>
        <table class="team-table tt-table"><tbody>
          <tr><th colspan="5">Repos</th></tr>${st.repos.map(repoRow).join('') || '<tr><td colspan="5" class="proj-muted">Ninguno</td></tr>'}
          <tr><th colspan="5">Carpetas</th></tr>${[...st.folders, ...st.candidates.map((c) => ({ ...c, shared: false }))].map(folderRow).join('') || '<tr><td colspan="5" class="proj-muted">Ninguna carpeta (que no sea repo) en este proyecto</td></tr>'}
          <tr><th colspan="5">Recuerdos</th></tr>
          ${[['facts', 'Hechos', 'resúmenes que Agents Code saca de cada sesión'], ['notes', 'Notas', 'lo guardado a propósito con memory_save'], ['memories', 'Recuerdos de conversación', 'prompts y respuestas de las sesiones']].map(([k, label, hint]) => {
            const c = n[k];
            const state = !c.enabled ? '<span class="lib-chip">no se comparte</span>'
              : !n.canUpload ? '<span class="lib-chip">no los subes (eres lector)</span>'
                : `<span class="lib-chip ok">${c.uploaded} subidos</span>${c.pending ? ` <span class="lib-chip pending">${c.pending} por subir</span>` : ''}`;
            return `<tr class="${c.enabled ? '' : 'tt-off'}"><td>${c.enabled ? (c.pending ? ic('arrow-up') : ic('check', 'ok')) : ic('x', 'bad')}</td>
              <td>${label}: <b>${c.mine}</b> tuyos · ${c.fromOthers} de otros <div class="proj-muted">${hint}</div></td>
              <td>${state}</td><td class="proj-muted" colspan="2">${c.enabled ? `en el equipo: ${c.inTeam}` : 'se quedan en cada PC'}</td></tr>`;
          }).join('')}
          <tr class="tt-off"><td>${ic('x', 'bad')}</td><td>Comandos y herramientas</td><td><span class="lib-chip">nunca se comparten</span></td><td colspan="2" class="proj-muted">Se quedan en cada PC</td></tr>
        </tbody></table>
        <p class="tt-msg lib-msg"></p>
      </div>
      ${isAdmin ? `<div class="team-card" data-ppanel="members">
        <h3>Miembros del proyecto (${seeing.length})</h3>
        <label class="team-inline"><input type="checkbox" id="tt-general" ${p.general ? 'checked' : ''}> <b>Todo el equipo (General)</b> <span class="proj-muted">· incluye a quienes se unan después</span></label>
        ${st.groups.length ? `<div class="team-access">Equipos: ${st.groups.map((g) => `<label><input type="checkbox" class="tt-group" value="${g.id}" ${g.selected ? 'checked' : ''}> ${esc(g.name)} <span class="proj-muted">(${g.members})</span></label>`).join('')}</div>` : ''}
        <p class="lib-hint">El rol vale para todo el equipo: el <b>editor</b> sube hechos, notas y documentos y edita la biblioteca; el <b>lector</b> solo recibe. «Activo ahora» quiere decir que tiene una sesión de un agente abierta (se actualiza sola).</p>
        <table class="team-table"><tbody>${seeing.map((m) => `<tr><td><b>${esc(m.name)}</b></td>
          <td><select class="tt-member-role" data-id="${m.id}" aria-label="Rol de ${esc(m.name)}">${[['editor', 'editor'], ['viewer', 'lector']].map(([v, l]) => `<option value="${v}" ${m.role === v ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
          <td data-presence-user="${m.id}">${window.AgentsPresence.html(m.presence, st.now)}</td>
          <td class="proj-muted">lo ve por: ${esc(m.via.join(', '))}</td>
          <td>${m.via.includes('directo') ? `<button type="button" class="danger tt-member-rm" data-id="${m.id}">Quitar del proyecto</button>` : `<span class="proj-muted">${m.via.includes('General') ? 'desmarca General para quitarlo' : 'quítalo del equipo para quitarlo'}</span>`}</td></tr>`).join('') || '<tr><td class="proj-muted">Solo los administradores lo ven por ahora.</td></tr>'}</tbody></table>
        <div class="team-row">
          ${notSeeing.length ? `<select id="tt-member-pick">${notSeeing.map((m) => `<option value="${m.id}">${esc(m.name)} (${esc(m.roleLabel)})</option>`).join('')}</select><button type="button" id="tt-member-add">Añadir al proyecto</button>` : '<span class="proj-muted">Todas las personas registradas ya lo ven.</span>'}
        </div>
        <div class="team-row">
          <input id="tt-inv-note" type="text" placeholder="Invitar a alguien nuevo (nombre)" maxlength="120">
          <select id="tt-inv-role"><option value="viewer">lector</option><option value="editor">editor</option></select>
          <button type="button" id="tt-invite">Crear enlace</button>
        </div>
        <div id="tt-invite-out"></div>
        <p class="tt-msg lib-msg"></p>
        <h4 class="tag-h">Skills y agentes de los miembros en este proyecto</h4>
        <div id="tt-member-items"><p class="lib-hint">Cargando…</p></div>
      </div>` : ''}
      <div class="team-card" id="tt-reports-card" data-ppanel="reports">
        <h3>${isAdmin ? 'Reportes de actividad' : 'Lo que se reporta de ti'}</h3>
        <p class="lib-hint">${isAdmin
    ? 'Lo que cada invitado hizo con agentes en este proyecto. Llegan cuando cada persona sincroniza.'
    : 'Esto es lo que ve el administrador de tu trabajo en este proyecto. Se envía al sincronizar. Además ve cuándo tienes una sesión de agente abierta (qué agente y en qué proyecto del equipo, nada del contenido). En el Resumen del proyecto, los demás integrantes ven el resumen de tu día y tus commits (no la lista de archivos).'}</p>
        <div class="team-row">
          ${isAdmin ? `<select id="tt-rep-user"><option value="">Todos los miembros</option>${(st.members || []).map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join('')}</select>` : ''}
          <select id="tt-rep-days"><option value="7">Últimos 7 días</option><option value="30" selected>Últimos 30 días</option><option value="">Todo</option></select>
        </div>
        <div id="tt-rep-list"><p class="lib-hint">Cargando…</p></div>
      </div>`;
    state.teamInfo = { shared: true, admin: isAdmin, members: st.members || [], now: st.now, projectId: p.id };
    $('#tag-items').dataset.project = '';
    $('#tag-summary').dataset.project = '';
    applyPTab();
    if (note) teamMsg(box.querySelector(`.team-card[data-ppanel="${state.ptab}"]`) || box.querySelector('.team-card'), note, 'good');
    wireTeam(st);
    loadReports(st);
  }

  async function loadMemberItems(pid) {
    const box = $('#tt-member-items');
    if (!box) return;
    try {
      const rows = await teamApi('GET', `/user-items?project=${pid}`);
      const byUser = new Map();
      for (const r of rows) { if (!byUser.has(r.user)) byUser.set(r.user, []); byUser.get(r.user).push(r); }
      box.innerHTML = byUser.size ? [...byUser].map(([u, items]) => `<details class="mi-user"><summary><b>${esc(u)}</b> <span class="proj-muted">${items.length} elemento(s)</span></summary>
        ${items.map((it) => `<details class="mi-item"><summary>${esc(it.name)} <span class="lib-tag">${it.kind === 'skills' ? 'Skill' : 'Agente'}</span> <span class="proj-muted">v${it.version} · ${esc(new Date(`${it.updated_at.replace(' ', 'T')}Z`).toLocaleString())}</span></summary><pre>${esc(it.content)}</pre></details>`).join('')}
      </details>`).join('') : '<p class="lib-hint">Ningún miembro tiene todavía skills o agentes propios en este proyecto.</p>';
    } catch (e) { box.innerHTML = `<p class="lib-msg bad">${esc(e.message)}</p>`; }
  }

  async function loadReports(st) {
    const list = $('#tt-rep-list');
    if (!list) return;
    const q = new URLSearchParams({ project: st.project.id });
    const u = $('#tt-rep-user') && $('#tt-rep-user').value;
    if (u) q.set('user', u);
    const since = window.AgentsReports.sinceDays($('#tt-rep-days').value);
    if (since) q.set('from', since);
    try {
      const rows = await teamApi('GET', `/reports?${q}`);
      list.innerHTML = window.AgentsReports.render(rows, { showProject: false, showUser: st.role === 'admin', empty: st.role === 'admin' ? 'Todavía no hay reportes de este proyecto en ese periodo.' : 'Todavía no se ha enviado nada tuyo en ese periodo.' });
    } catch (e) { list.innerHTML = `<p class="lib-msg bad">${esc(e.message)}</p>`; }
  }

  function teamMsg(card, text, tone = '') {
    const m = (card && card.querySelector('.tt-msg')) || $('#tag-team .tt-msg');
    if (!m) return;
    m.textContent = text;
    m.className = `tt-msg lib-msg ${tone}`;
  }

  async function busyTeam(button, fn) {
    const card = button.closest('.team-card');
    button.disabled = true;
    try { await fn(); } catch (e) { teamMsg(card, e.message, 'bad'); button.disabled = false; }
  }

  function wireTeam(st) {
    const box = $('#tag-team');
    const p = st.project;
    const again = (note) => renderTeam(note);
    $('#tt-sync').addEventListener('click', (e) => busyTeam(e.target, async () => {
      const r = await teamApi('POST', `/projects/${p.id}/sync`, {});
      const f = r.folders || { uploaded: 0, downloaded: 0 };
      await again(`Sincronizado: subidos ${r.pushed.notes} hecho(s)/nota(s)${f.uploaded ? ` y ${f.uploaded} archivo(s)` : ''}; recibidos ${r.pulled.notes}${f.downloaded ? ` y ${f.downloaded} archivo(s)` : ''}.`);
    }));
    box.querySelectorAll('.tt-repo-add').forEach((b) => b.addEventListener('click', () => busyTeam(b, async () => {
      await teamApi('POST', '/project-repo', { projectId: p.id, host: b.dataset.host, slug: b.dataset.slug, path: b.dataset.path });
      await again(`${b.dataset.slug} ahora se comparte (requerido).`);
    })));
    box.querySelectorAll('.tt-repo-rm').forEach((b) => b.addEventListener('click', () => busyTeam(b, async () => {
      if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = '¿Seguro?'; b.disabled = false; return; }
      await teamApi('POST', '/project-repo', { projectId: p.id, slug: b.dataset.slug, remove: true });
      await again(`${b.dataset.slug} ya no se comparte.`);
    })));
    box.querySelectorAll('.tt-folder-add').forEach((b) => b.addEventListener('click', () => busyTeam(b, async () => {
      const r = await teamApi('POST', '/folders', { projectId: p.id, path: b.dataset.path });
      await again(`Carpeta «${r.path}» compartida: ${r.uploaded} archivo(s) subidos.`);
    })));
    box.querySelectorAll('.tt-folder-rm').forEach((b) => b.addEventListener('click', () => busyTeam(b, async () => {
      if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = '¿Seguro?'; b.disabled = false; return; }
      await teamApi('DELETE', `/folders/${b.dataset.id}`);
      await again('Carpeta dejada de compartir. Los demás conservan lo que ya descargaron.');
    })));
    $('#tt-rep-days')?.addEventListener('change', () => loadReports(st));
    $('#tt-rep-user')?.addEventListener('change', () => loadReports(st));
    if (st.role !== 'admin') return;
    $('#tt-reports').addEventListener('change', (e) => busyTeam(e.target, async () => {
      await teamApi('POST', '/project-share', { projectId: p.id, share: { reports: e.target.value } });
      await again(`Reportes: ${e.target.selectedOptions[0].textContent.toLowerCase()}. Se aplica cuando cada persona sincronice.`);
    }));
    box.querySelectorAll('.tt-share-cb').forEach((cb) => cb.addEventListener('change', () => busyTeam(cb, async () => {
      const share = { ...Object.fromEntries([...box.querySelectorAll('.tt-share-cb')].map((x) => [x.value, x.checked])), reports: $('#tt-reports').value };
      await teamApi('POST', '/project-share', { projectId: p.id, share });
      await again(`Guardado: ${cb.parentElement.textContent.trim()} ${cb.checked ? 'se comparte' : 'deja de compartirse'}. Se aplica en la próxima sincronización de cada persona.`);
    })));
    const saveAccess = async () => {
      const full = (await teamApi('GET', '/admin')).projects.find((x) => x.id === p.id);
      await teamApi('PUT', '/projects', { ...full, general: $('#tt-general').checked, groups: [...box.querySelectorAll('.tt-group:checked')].map((x) => Number(x.value)) });
    };
    $('#tt-general').addEventListener('change', (e) => busyTeam(e.target, async () => { await saveAccess(); await again(e.target.checked ? 'Ahora lo ve todo el equipo.' : 'Ya no lo ve todo el equipo: solo equipos y personas marcados.'); }));
    box.querySelectorAll('.tt-group').forEach((cb) => cb.addEventListener('change', () => busyTeam(cb, async () => { await saveAccess(); await again('Equipos actualizados.'); })));
    box.querySelectorAll('.tt-member-role').forEach((sel) => sel.addEventListener('change', () => busyTeam(sel, async () => {
      const name = sel.closest('tr').querySelector('b').textContent;
      await teamApi('PUT', `/users/${sel.dataset.id}`, { role: sel.value });
      await again(`${name} ahora es ${sel.selectedOptions[0].textContent}. Lo nota en su próxima sincronización.`);
    })));
    window.AgentsPresence.watch();
    loadMemberItems(p.id);
    box.querySelectorAll('.tt-member-rm').forEach((b) => b.addEventListener('click', () => busyTeam(b, async () => {
      await teamApi('POST', '/project-member', { projectId: p.id, userId: Number(b.dataset.id), add: false });
      await again('Quitado del proyecto: en su próxima sincronización deja de recibirlo.');
    })));
    $('#tt-member-add')?.addEventListener('click', (e) => busyTeam(e.target, async () => {
      await teamApi('POST', '/project-member', { projectId: p.id, userId: Number($('#tt-member-pick').value), add: true });
      await again('Añadido: lo recibirá en su próxima sincronización.');
    }));
    $('#tt-invite').addEventListener('click', (e) => busyTeam(e.target, async () => {
      const inv = await teamApi('POST', '/invites', { note: $('#tt-inv-note').value, role: $('#tt-inv-role').value, projectIds: [p.id] });
      $('#tt-invite-out').innerHTML = `<div class="team-link"><input id="tt-invite-url" type="text" readonly value="${esc(inv.url)}" class="mono"><button type="button" id="tt-copy">Copiar</button></div><p class="lib-hint">Entrará al equipo General y verá este proyecto, con la guía de carpetas y repos. Envíalo solo a esa persona.</p>`;
      $('#tt-copy').addEventListener('click', async (ev) => { try { await navigator.clipboard.writeText(inv.url); ev.target.textContent = '¡Copiado!'; } catch { $('#tt-invite-url').select(); } });
      e.target.disabled = false;
    }));
  }

  async function save(ev) {
    ev.preventDefault();
    $('#tag-save').disabled = true;
    try {
      const saved = await api('PUT', '/api/tags', { tag: $('#tag-name').value, roots: state.roots, previous: state.current });
      state.dirty = false;
      await refresh();
      show(saved.tag, saved.roots);
      const t = state.tags.find((x) => x.tag === saved.tag);
      msg(`Guardado · ${t ? tagInfo(t).covered.length : 0} carpeta(s) con memoria la comparten ahora`, 'good');
    } catch (e) { msg(e.message, 'bad'); } finally { $('#tag-save').disabled = false; }
  }

  async function remove() {
    if (!state.armedDelete) {
      state.armedDelete = true;
      $('#tag-delete').textContent = '¿Seguro? Clic otra vez';
      msg('Solo se borra el nombre: la memoria se queda, pero esas carpetas dejan de compartirla.', 'bad');
      return;
    }
    try {
      await api('DELETE', `/api/tags/${encodeURIComponent(state.current)}`);
      state.dirty = false;
      state.view = 'all';
      state.current = null;
      await refresh();
    } catch (e) { msg(e.message, 'bad'); }
  }

  // --- Eventos ----------------------------------------------------------------------------------

  $('#proj-all').addEventListener('click', showAll);
  $('#proj-explore-back').addEventListener('click', showAll);
  // Cualquier ruta o subcarpeta con data-explore abre su análisis; los chips, su proyecto.
  for (const sel of ['#proj-overview', '#proj-explore']) {
    $(sel).addEventListener('click', (e) => {
      const target = e.target.closest('[data-explore]');
      if (target) { e.preventDefault(); explore(target.dataset.explore); return; }
      const chip = e.target.closest('#proj-explore .proj-chip[data-tag]');
      if (chip) open(chip.dataset.tag);
    });
  }
  $('#tag-back').addEventListener('click', showAll);
  $('#proj-filter').addEventListener('input', applyFilter);
  $('#tag-new').addEventListener('click', () => startNew());
  $('#tag-editor').addEventListener('submit', save);
  $('#tag-delete').addEventListener('click', remove);
  $('#tag-name').addEventListener('input', () => { if (state.current === null) markDirty(); });
  $('#tag-name').addEventListener('keydown', (e) => {
    if (state.current === null || $('#tag-rename-ok').hidden) return;
    if (e.key === 'Enter') { e.preventDefault(); saveName(); }
    if (e.key === 'Escape') { $('#tag-name').value = state.current; renaming(false); }
  });
  $('#tag-rename').addEventListener('click', () => renaming(true));
  $('#tag-rename-ok').addEventListener('click', saveName);
  $('#tag-rename-cancel').addEventListener('click', () => { $('#tag-name').value = state.current; renaming(false); });
  $('#tag-leave').addEventListener('click', leaveOrRemove);
  $('#tag-team-delete').addEventListener('click', deleteFromTeam);
  $('#tag-root-add').addEventListener('click', () => addRoot($('#tag-root-input').value));
  const input = $('#tag-root-input');
  input.addEventListener('input', renderSuggest);
  input.addEventListener('focus', renderSuggest);
  input.addEventListener('blur', () => setTimeout(() => { $('#tag-suggest').hidden = true; }, 100));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); addRoot(input.value); }
    if (e.key === 'Escape') $('#tag-suggest').hidden = true;
  });

  document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => {
    if (tab.dataset.view !== 'tags-view') return;
    document.querySelector('header .controls').style.visibility = 'hidden';
    if (!state.loaded) { state.loaded = true; refresh().catch((e) => { $('#proj-folders').innerHTML = `<li class="lib-none">${esc(e.message)}</li>`; }); }
  }));
})();
