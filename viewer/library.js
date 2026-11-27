// Pestaña Biblioteca: ver, crear, editar, importar y repartir las skills y los
// agentes globales (lib/library.js) desde el visor.
(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const home = { dir: '' };
  const short = (p) => (home.dir && p.startsWith(home.dir) ? '~' + p.slice(home.dir.length) : p);

  const KIND_LABEL = { skills: 'Skill', agents: 'Agente' };
  const STATUS = {
    ok: ['al día', 'ok'],
    create: ['sin repartir', 'pending'],
    update: ['desactualizado', 'pending'],
    remove: ['se quitará', 'pending'],
    conflict: ['conflicto', 'conflict'],
  };

  const TEMPLATES = {
    skills: (name) => `---
name: ${name}
description: Qué hace esta skill y cuándo usarla. El agente lee esta línea para decidir si la carga.
---

# ${name}

## Cuándo usarla

- ...

## Pasos

1. ...
`,
    agents: (name) => `---
name: ${name}
description: Cuándo delegarle trabajo a este agente (el agente principal lee esto para decidir).
tools: [Read, Grep, Glob, Bash]
# model: sonnet        solo Claude Code; para los demás: codex_model, cursor_model, opencode_model
---

Eres un agente que ...

## Cómo trabajas

1. ...
`,
  };

  const HELP = {
    skills: 'Formato SKILL.md: frontmatter con name y description, y las instrucciones debajo. Se enlaza tal cual en cada cliente. Los archivos extra (scripts, referencias) van en la carpeta de la skill dentro de la biblioteca.',
    agents: 'Campos: description (obligatoria), tools (nombres de Claude Code; sin Write, Edit ni Bash el agente es de solo lectura en todos los clientes), readonly, model (Claude), codex_model, codex_reasoning, cursor_model, opencode_model, mode (OpenCode: subagent | primary | all). Se genera un archivo por cliente en su formato.',
  };

  const state = { data: null, current: null, isNew: false, dirty: false, armedDelete: false, armedSwitch: null, loaded: false };

  async function api(method, path, body) {
    const res = await fetch(`/api/library${path}`, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    return data;
  }

  function msg(text, tone = '') {
    const el = $('#lib-msg');
    el.textContent = text;
    el.className = `lib-msg ${tone}`;
  }

  // --- Lista lateral -----------------------------------------------------------

  function itemStatus(item) {
    if (item.error) return 'conflict';
    if (item.targets.some((t) => t.status === 'conflict')) return 'conflict';
    if (item.targets.some((t) => t.status !== 'ok')) return 'pending';
    return item.targets.length ? 'ok' : 'none';
  }

  function renderList() {
    for (const kind of ['skills', 'agents']) {
      const ul = $(`#lib-${kind}`);
      const items = state.data[kind];
      ul.innerHTML = items.length ? '' : `<li class="lib-none">Ninguno todavía</li>`;
      for (const it of items) {
        const li = document.createElement('li');
        const st = itemStatus(it);
        const active = state.current && state.current.kind === kind && state.current.name === it.name;
        li.innerHTML = `<button type="button" class="${active ? 'on' : ''}">
          <span class="lib-dot ${st}" title="${st === 'ok' ? 'Repartido' : st === 'pending' ? 'Sin repartir' : st === 'conflict' ? 'Conflicto' : 'Ningún cliente instalado'}"></span>
          <span class="lib-item-name">${esc(it.name)}</span>
          <span class="lib-item-desc">${esc(it.error || it.description || '')}</span>
        </button>`;
        li.querySelector('button').addEventListener('click', () => open(kind, it.name));
        ul.appendChild(li);
      }
    }
    $('#lib-dir').innerHTML = `Biblioteca: <code>${esc(short(state.data.dir))}</code>`;
    $('#lib-skills-title').textContent = state.data.team ? 'Mis skills (solo este PC)' : 'Skills';
    $('#lib-agents-title').textContent = state.data.team ? 'Mis agentes (solo este PC)' : 'Agentes';
    renderTeamList();
  }

  // --- A quién llega cada elemento del equipo (solo administrador) ---------------

  function audienceOf(kind, name) {
    const a = state.teamAdmin;
    if (!a) return null;
    const it = (a.items || []).find((x) => x.kind === kind && x.name === name);
    return it ? it.audience : undefined; // undefined: todavía no se subió
  }

  function audienceLabel(aud) {
    const a = state.teamAdmin;
    if (!aud || aud.all) return 'todo el equipo';
    const g = aud.groups.map((id) => (a.groups.find((x) => x.id === id) || {}).name).filter(Boolean).map((x) => `equipo ${x}`);
    const u = aud.users.map((id) => (a.users.find((x) => x.id === id) || {}).name).filter(Boolean);
    return [...g, ...u].join(', ') || 'nadie';
  }

  function audienceTag(it) {
    const aud = audienceOf(it.kind, it.name);
    return aud && !aud.all ? ` <span class="lib-tag" title="Solo le llega a: ${esc(audienceLabel(aud))}">${ic('users')} ${esc(audienceLabel(aud))}</span>` : '';
  }

  function renderAudience(kind, name, source) {
    const el = $('#lib-audience');
    const a = state.teamAdmin;
    el.hidden = !(a && source === 'team');
    if (el.hidden) return;
    const aud = audienceOf(kind, name);
    if (aud === undefined) {
      el.innerHTML = `<span class="proj-muted">${ic('users')} Llegará a todo el equipo. Sincroniza para poder elegir a quién.</span>`;
      return;
    }
    const members = a.users.filter((u) => u.role !== 'admin' && !u.revoked);
    el.innerHTML = `<div class="team-row"><span>${ic('users')} Llega a: <b>${esc(audienceLabel(aud))}</b></span><button type="button" id="aud-edit">Cambiar</button></div>
      <div id="aud-panel" hidden>
        <label class="team-inline"><input type="radio" name="aud-mode" value="all" ${aud.all ? 'checked' : ''}> Todo el equipo (General)</label>
        <label class="team-inline"><input type="radio" name="aud-mode" value="some" ${aud.all ? '' : 'checked'}> Solo a algunos:</label>
        <div class="team-access">Equipos: ${a.groups.length ? a.groups.map((g) => `<label><input type="checkbox" class="aud-g" value="${g.id}" ${aud.groups.includes(g.id) ? 'checked' : ''}> ${esc(g.name)}</label>`).join('') : '<span class="proj-muted">no hay equipos específicos</span>'}</div>
        <div class="team-access">Personas: ${members.length ? members.map((u) => `<label><input type="checkbox" class="aud-u" value="${u.id}" ${aud.users.includes(u.id) ? 'checked' : ''}> ${esc(u.name)}</label>`).join('') : '<span class="proj-muted">nadie todavía</span>'}</div>
        <div class="team-row"><button type="button" class="primary" id="aud-save">Guardar</button><span class="proj-muted">Se aplica al momento; cada persona lo recibe o se le quita al sincronizar.</span></div>
      </div>`;
    $('#aud-edit').addEventListener('click', () => { $('#aud-panel').hidden = !$('#aud-panel').hidden; });
    const sync = () => { const some = el.querySelector('input[name="aud-mode"][value="some"]').checked; el.querySelectorAll('.aud-g, .aud-u').forEach((cb) => { cb.disabled = !some; }); };
    el.querySelectorAll('input[name="aud-mode"]').forEach((r) => r.addEventListener('change', sync));
    sync();
    $('#aud-save').addEventListener('click', async (e) => {
      e.target.disabled = true;
      const all = el.querySelector('input[name="aud-mode"][value="all"]').checked;
      try {
        const res = await fetch('/api/team/audience', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind, name, all, groups: all ? [] : [...el.querySelectorAll('.aud-g:checked')].map((x) => Number(x.value)), users: all ? [] : [...el.querySelectorAll('.aud-u:checked')].map((x) => Number(x.value)) }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'No se pudo guardar');
        const item = state.teamAdmin.items.find((x) => x.kind === kind && x.name === name);
        if (item) item.audience = data.audience;
        renderAudience(kind, name, source);
        renderList();
        msg(`Ahora llega a: ${audienceLabel(data.audience)}.`, 'good');
      } catch (err) { msg(err.message, 'bad'); e.target.disabled = false; }
    });
  }

  // La biblioteca del equipo: editable para administrador y editores, de
  // solo lectura para lectores. Marca lo que falta subir y los conflictos.
  function renderTeamList() {
    const t = state.data.team;
    const line = $('#lib-team-line');
    line.hidden = !t;
    if (t) {
      const pend = t.pending.length ? ` · ${t.pending.length} sin subir` : '';
      const conf = t.conflicts.length ? ` · ${t.conflicts.length} conflicto(s)` : '';
      line.textContent = `«${t.hubName}» · ${t.roleLabel}${pend}${conf}`;
      line.classList.toggle('warn', !!(t.pending.length || t.conflicts.length));
    }
    const items = t ? [...t.skills.map((i) => ({ ...i, kind: 'skills' })), ...t.agents.map((i) => ({ ...i, kind: 'agents' }))] : [];
    const deleted = t ? t.pending.filter((p) => p.change === 'delete') : [];
    $('#lib-team-items').hidden = !t;
    if (!t) return;
    $('#lib-team-title').textContent = `Del equipo · ${t.hubName}`;
    const ul = $('#lib-team-list');
    ul.innerHTML = items.length || deleted.length ? '' : '<li class="lib-none">Vacía todavía</li>';
    const pendingOf = (it) => t.pending.find((p) => p.kind === it.kind && p.name === it.name);
    for (const it of items) {
      const li = document.createElement('li');
      const conflict = t.conflicts.includes(`${it.kind}/${it.name}`);
      const pend = pendingOf(it);
      const st = conflict ? 'conflict' : pend ? 'pending' : it.shadowed ? 'none' : itemStatus(it);
      const tip = conflict ? 'Conflicto: alguien lo cambió en el equipo' : pend ? 'Cambio sin subir: sincroniza para compartirlo' : it.shadowed ? 'Tienes uno propio con este nombre: se usa el tuyo' : 'Al día';
      const active = state.current && state.current.source === 'team' && state.current.kind === it.kind && state.current.name === it.name;
      li.innerHTML = `<button type="button" class="${active ? 'on' : ''}">
        <span class="lib-dot ${st}" title="${tip}"></span>
        <span class="lib-item-name">${esc(it.name)} <span class="lib-tag">${KIND_LABEL[it.kind]}</span>${audienceTag(it)}${pend ? ` <span class="lib-tag warn">${pend.change === 'new' ? 'nuevo' : 'editado'}</span>` : ''}${conflict ? ' <span class="lib-tag bad">conflicto</span>' : ''}${it.shadowed ? ' <span class="lib-tag">usas el tuyo</span>' : ''}${it.locked ? ` <span class="lib-tag" title="Lo publicó el administrador: solo él puede cambiarlo">${ic('lock')} del administrador</span>` : ''}</span>
        <span class="lib-item-desc">${esc(it.error || it.description || '')}</span>
      </button>`;
      li.querySelector('button').addEventListener('click', () => open(it.kind, it.name, { source: 'team' }));
      ul.appendChild(li);
    }
    for (const d of deleted) {
      const li = document.createElement('li');
      li.innerHTML = `<div class="lib-none">${ic('trash-2')} ${esc(d.name)} · borrado, se quitará del equipo al sincronizar</div>`;
      ul.appendChild(li);
    }
  }

  async function loadFound() {
    const rows = await api('GET', '/found');
    const box = $('#lib-found');
    box.querySelector('summary').textContent = `Instalados fuera de la biblioteca (${rows.length})`;
    const ul = box.querySelector('ul');
    ul.innerHTML = rows.length ? '' : '<li class="lib-none">Nada que importar</li>';
    for (const r of rows) {
      const li = document.createElement('li');
      li.innerHTML = `<div><b>${esc(r.name)}</b> <span class="lib-tag">${KIND_LABEL[r.kind]}</span></div>
        ${r.paths.map((p) => `<button type="button" class="lib-import" data-from="${esc(p)}" title="Copiar a la biblioteca y respaldar el original">Importar desde ${esc(short(p))}</button>`).join('')}`;
      li.querySelectorAll('.lib-import').forEach((b) => b.addEventListener('click', async () => {
        b.disabled = true;
        try {
          const res = await api('POST', `/${r.kind}/${encodeURIComponent(r.name)}/import`, { from: b.dataset.from });
          await refresh();
          await open(r.kind, r.name, { force: true });
          msg(`Importado. Respaldo en ${short(res.backup)}`, 'good');
        } catch (e) { b.disabled = false; alertMsg(e); }
      }));
      ul.appendChild(li);
    }
  }

  document.addEventListener('agents-ram:synced', () => { refresh().catch(() => {}); });

  async function refresh() {
    state.data = await api('GET', '');
    state.teamAdmin = null;
    if (state.data.team && state.data.team.role === 'admin') {
      try { state.teamAdmin = await fetch('/api/team/admin').then((r) => (r.ok ? r.json() : null)); } catch { state.teamAdmin = null; }
    }
    home.dir = (state.data.clients.find((c) => c.id === 'claude')?.skillsDir || '').replace(/\/\.claude\/skills$/, '');
    renderList();
    loadFound().catch(() => {});
  }

  // --- Editor ------------------------------------------------------------------

  function clientsFromText(text) {
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    const line = fm && /^clients:\s*\[(.*)\]\s*$/m.exec(fm[1]);
    const all = state.data.clients.map((c) => c.id);
    if (!line) return all;
    const picked = line[1].split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter((s) => all.includes(s));
    return picked.length ? picked : all;
  }

  function setClientsInText(text, clients) {
    const all = state.data.clients.map((c) => c.id);
    const line = clients.length === all.length ? null : `clients: [${clients.join(', ')}]`;
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    if (!fm) return line ? `---\n${line}\n---\n\n${text}` : text;
    let body = fm[1];
    if (/^clients:.*$/m.test(body)) body = line ? body.replace(/^clients:.*$/m, line) : body.replace(/^clients:.*\r?\n?/m, '');
    else if (line) body = /^description:.*$/m.test(body) ? body.replace(/^(description:.*)$/m, `$1\n${line}`) : `${body}\n${line}`;
    return `---\n${body.replace(/\n+$/, '')}\n---${text.slice(fm[0].length)}`;
  }

  function renderClientBoxes(text) {
    const picked = clientsFromText(text);
    const box = $('#lib-client-boxes');
    box.innerHTML = state.data.clients.map((c) => `
      <label class="${c.present ? '' : 'absent'}" title="${c.present ? esc(short(state.current.kind === 'skills' ? c.skillsDir : c.agentsDir)) : 'No está instalado en este equipo'}">
        <input type="checkbox" value="${c.id}" ${picked.includes(c.id) ? 'checked' : ''}>
        ${esc(c.label)}${c.present ? '' : ' <small>(no instalado)</small>'}
      </label>`).join('');
    box.querySelectorAll('input').forEach((cb) => cb.addEventListener('change', () => {
      const sel = [...box.querySelectorAll('input:checked')].map((i) => i.value);
      if (!sel.length) { cb.checked = true; return msg('Debe quedar al menos un cliente.', 'bad'); }
      const ta = $('#lib-content');
      ta.value = setClientsInText(ta.value, sel);
      document.dispatchEvent(new CustomEvent('lib:content-changed'));
      markDirty();
    }));
  }

  function renderTargets(item) {
    const el = $('#lib-targets');
    if (!item || state.isNew) { el.innerHTML = ''; return; }
    const labels = Object.fromEntries(state.data.clients.map((c) => [c.id, c.label]));
    el.innerHTML = item.targets.length
      ? item.targets.map((t) => {
        const [text, tone] = STATUS[t.status] || [t.status, ''];
        return `<span class="lib-chip ${tone}" title="${esc(short(t.path))}${t.detail ? ' — ' + esc(t.detail) : ''}">${esc(t.clients.map((c) => labels[c] || c).join(' + '))} · ${text}</span>`;
      }).join('')
      : '<span class="lib-chip">Ningún cliente seleccionado está instalado</span>';
    const conflict = item.targets.find((t) => t.status === 'conflict');
    if (conflict) msg(`Conflicto en ${short(conflict.path)}: ${conflict.detail}. Renómbralo o impórtalo desde "Instalados fuera de la biblioteca".`, 'bad');
  }

  function showEditor(kind, name, content, item, { readOnly = false, source = readOnly ? 'team' : 'personal' } = {}) {
    state.current = { kind, name, source };
    const t = state.data.team;
    const canTeam = !!(t && t.canEdit);
    $('#lib-source').textContent = t ? (source === 'team' ? `equipo «${t.hubName}»` : 'solo este PC') : '';
    $('#lib-source').hidden = !t || state.isNew;
    $('#lib-dest-wrap').hidden = !(state.isNew && canTeam);
    if (state.isNew && canTeam) $('#lib-dest').value = 'team';
    $('#lib-move').hidden = !(canTeam && source === 'personal' && !state.isNew);
    $('#lib-team').hidden = true;
    $('#lib-content').readOnly = readOnly;
    $('#lib-name').readOnly = readOnly;
    $('#lib-save').hidden = readOnly;
    $('#lib-copy').hidden = !readOnly;
    $('#lib-editor').classList.toggle('readonly', readOnly);
    state.dirty = false;
    state.armedDelete = false;
    $('#lib-empty').hidden = true;
    $('#lib-upload').hidden = true;
    $('#lib-editor').hidden = false;
    $('#lib-kind').textContent = KIND_LABEL[kind];
    $('#lib-name').value = name;
    $('#lib-content').value = content;
    document.dispatchEvent(new CustomEvent('lib:content-loaded'));
    $('#lib-help').textContent = HELP[kind];
    $('#lib-delete').hidden = state.isNew || readOnly;
    $('#lib-delete').textContent = 'Eliminar';
    $('#lib-save').textContent = 'Guardar y repartir';
    const files = item && item.files && item.files.length ? item.files : [];
    $('#lib-files').innerHTML = files.length
      ? `<b>Archivos de la skill</b> (edítalos en <code>${esc(short(item.file.replace(/\/SKILL\.md$/, '')))}</code>): ${files.map((f) => `<code>${esc(f)}</code>`).join(' ')}`
      : '';
    msg('');
    renderClientBoxes(content);
    renderTargets(item);
    renderAudience(kind, name, state.isNew ? null : source);
    const conflict = t && source === 'team' && t.conflicts.includes(`${kind}/${name}`);
    if (conflict) msg('Conflicto: alguien cambió esto en el equipo mientras tú también lo cambiabas. Resuélvelo en Equipo.', 'bad');
    if (readOnly) {
      $('#lib-client-boxes').querySelectorAll('input').forEach((cb) => { cb.disabled = true; });
      msg(item && item.shadowed
        ? 'Del equipo, solo lectura. Tienes uno propio con este nombre, así que en tus clientes se usa el tuyo.'
        : item && item.locked
          ? 'Lo publicó el administrador: solo él puede cambiarlo o borrarlo. Si necesitas otra versión, cópialo a tu biblioteca: tu copia tendrá prioridad en este PC.'
          : `Del equipo, solo lectura (tu rol es ${t ? t.roleLabel : 'lector'}). Para cambiarlo, cópialo a tu biblioteca: tu copia tendrá prioridad en este PC.`, 'muted');
    }
    renderList();
  }

  function guardSwitch(key) {
    if (!state.dirty || state.armedSwitch === key) { state.armedSwitch = null; return true; }
    state.armedSwitch = key;
    msg('Hay cambios sin guardar. Vuelve a hacer clic para descartarlos.', 'bad');
    return false;
  }

  async function open(kind, name, { force = false, source = 'personal' } = {}) {
    if (!force && !guardSwitch(`${source}/${kind}/${name}`)) return;
    try {
      const team = source === 'team';
      const item = await api('GET', `/${kind}/${encodeURIComponent(name)}${team ? '?source=team' : ''}`);
      const pool = team ? (state.data.team ? state.data.team[kind] : []) : state.data[kind];
      const listed = pool.find((i) => i.name === name) || { targets: [] };
      state.isNew = false;
      const readOnly = team && (!(state.data.team && state.data.team.canEdit) || !!listed.locked);
      showEditor(kind, name, item.content, { ...item, targets: listed.targets, shadowed: listed.shadowed, locked: !!listed.locked }, { readOnly, source });
    } catch (e) { alertMsg(e); }
  }

  async function moveToTeam() {
    const { kind, name } = state.current;
    try {
      await api('POST', `/${kind}/${encodeURIComponent(name)}/move-to-team`, {});
      await refresh();
      await open(kind, name, { force: true, source: 'team' });
      msg('Ahora está en la biblioteca del equipo. Sincroniza (Equipo) para compartirlo.', 'good');
    } catch (e) { alertMsg(e); }
  }

  async function copyFromTeam() {
    const { kind, name } = state.current;
    try {
      await api('POST', `/${kind}/${encodeURIComponent(name)}/copy-from-team`, {});
      await refresh();
      await open(kind, name, { force: true });
      msg('Copiado a tu biblioteca: ahora es tuyo y tiene prioridad sobre el del equipo.', 'good');
    } catch (e) { alertMsg(e); }
  }

  function startNew(kind) {
    if (!guardSwitch(`new/${kind}`)) return;
    state.isNew = true;
    $('#lib-content').readOnly = false;
    $('#lib-name').readOnly = false;
    const base = kind === 'skills' ? 'nueva-skill' : 'nuevo-agente';
    showEditor(kind, base, TEMPLATES[kind](base), null);
    state.dirty = true;
    msg('Sin guardar', 'muted');
    $('#lib-name').select();
  }

  function markDirty() {
    state.dirty = true;
    state.armedSwitch = null;
    msg('Sin guardar', 'muted');
  }

  function alertMsg(e) { msg(e.message || String(e), 'bad'); }

  function summarize(report, kind, name) {
    const mine = report.filter((r) => r.kind === kind && r.name === name);
    const done = mine.filter((r) => r.status === 'create' || r.status === 'update').length;
    const conflicts = mine.filter((r) => r.status === 'conflict').length;
    return `Guardado${done ? ` · ${done} destino(s) actualizado(s)` : ' · todo al día'}${conflicts ? ` · ${conflicts} conflicto(s)` : ''}`;
  }

  async function save(ev) {
    ev.preventDefault();
    const { kind, name: oldName } = state.current;
    const name = $('#lib-name').value.trim();
    const content = $('#lib-content').value;
    const source = state.isNew ? (!$('#lib-dest-wrap').hidden ? $('#lib-dest').value : 'personal') : state.current.source;
    const q = source === 'team' ? '?source=team' : '';
    const pool = source === 'team' ? (state.data.team ? state.data.team[kind] : []) : state.data[kind];
    $('#lib-save').disabled = true;
    try {
      const exists = pool.some((i) => i.name === name);
      if ((state.isNew || name !== oldName) && exists) throw new Error(`Ya existe "${name}" ${source === 'team' ? 'en el equipo' : 'en tu biblioteca'}`);
      const res = await api('PUT', `/${kind}/${encodeURIComponent(name)}${q}`, { content });
      if (!state.isNew && name !== oldName) await api('DELETE', `/${kind}/${encodeURIComponent(oldName)}${q}`);
      state.isNew = false;
      await refresh();
      await open(kind, name, { force: true, source });
      if (source === 'team') {
        msg('Guardado en tu copia del equipo. Sincroniza (Equipo) para compartirlo.', 'good');
        return;
      }
      if (!res.report.some((r) => r.status === 'conflict' && r.name === name)) msg(summarize(res.report, kind, name), 'good');
    } catch (e) { alertMsg(e); } finally { $('#lib-save').disabled = false; }
  }

  // Dos clics para borrar: sin diálogos del navegador.
  async function remove() {
    const { kind, name, source } = state.current;
    if (!state.armedDelete) {
      state.armedDelete = true;
      $('#lib-delete').textContent = '¿Seguro? Clic otra vez';
      msg(source === 'team'
        ? 'Se borrará de tu copia del equipo; al sincronizar se borrará para todo el equipo.'
        : `Se borrará de tu biblioteca y de todos los clientes${kind === 'skills' ? ', con todos sus archivos' : ''}.`, 'bad');
      return;
    }
    try {
      await api('DELETE', `/${kind}/${encodeURIComponent(name)}${source === 'team' ? '?source=team' : ''}`);
      state.current = null;
      state.dirty = false;
      $('#lib-editor').hidden = true;
      $('#lib-empty').hidden = false;
      await refresh();
    } catch (e) { alertMsg(e); }
  }

  async function syncAll() {
    const btn = $('#lib-sync');
    btn.disabled = true;
    try {
      const { report } = await api('POST', '/sync', {});
      await refresh();
      const changed = report.filter((r) => r.status !== 'ok' && r.status !== 'conflict').length;
      const conflicts = report.filter((r) => r.status === 'conflict').length;
      if (state.current && !state.isNew) await open(state.current.kind, state.current.name, { force: true });
      const out = $('#lib-sync-msg');
      out.textContent = `Sincronizado: ${changed} cambio(s)${conflicts ? `, ${conflicts} conflicto(s)` : ''}.`;
      out.className = `lib-msg ${conflicts ? 'bad' : 'good'}`;
    } catch (e) {
      $('#lib-sync-msg').textContent = e.message;
      $('#lib-sync-msg').className = 'lib-msg bad';
    } finally { btn.disabled = false; }
  }

  // Para library-upload.js: el panel de subida comparte estado y acciones.
  window.AgentsLib = {
    state, api, refresh, open, guardSwitch,
    showPanel(which) {
      $('#lib-empty').hidden = which !== 'empty';
      $('#lib-editor').hidden = which !== 'editor';
      $('#lib-upload').hidden = which !== 'upload';
      $('#lib-team').hidden = which !== 'team';
      if (which !== 'editor') { state.current = null; state.dirty = false; renderList(); }
    },
    async ensureLoaded() {
      if (!state.loaded) { state.loaded = true; await refresh(); }
    },
  };

  // --- Eventos -------------------------------------------------------------------

  $('#lib-new-skill').addEventListener('click', () => startNew('skills'));
  $('#lib-new-agent').addEventListener('click', () => startNew('agents'));
  $('#lib-sync').addEventListener('click', syncAll);
  $('#lib-editor').addEventListener('submit', save);
  $('#lib-delete').addEventListener('click', remove);
  $('#lib-copy').addEventListener('click', copyFromTeam);
  $('#lib-move').addEventListener('click', moveToTeam);
  $('#lib-name').addEventListener('input', markDirty);
  $('#lib-content').addEventListener('input', () => {
    markDirty();
    const picked = clientsFromText($('#lib-content').value);
    $('#lib-client-boxes').querySelectorAll('input').forEach((cb) => { cb.checked = picked.includes(cb.value); });
  });
  // Tab inserta dos espacios en vez de salir del editor; Ctrl/Cmd+S guarda.
  $('#lib-content').addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      const ta = e.target;
      ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end');
      markDirty();
    }
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 's' && !$('#library-view').hidden && !$('#lib-editor').hidden) {
      e.preventDefault();
      $('#lib-editor').requestSubmit();
    }
  });
  window.addEventListener('beforeunload', (e) => { if (state.dirty) e.preventDefault(); });

  // Los filtros de proyecto y la búsqueda no aplican aquí.
  document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => {
    const onLib = tab.dataset.view === 'library-view';
    document.querySelector('header .controls').style.visibility = onLib ? 'hidden' : '';
    if (onLib && !state.loaded) {
      state.loaded = true;
      refresh().catch(alertMsg);
    }
  }));
})();
