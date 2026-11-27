// Subir skills y agentes desde la PC: botón de archivos, botón de carpeta o
// arrastrar y soltar sobre la pestaña Biblioteca. Antes de subir se revisa
// cada uno (tipo, nombre, reemplazar) en un panel.
(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const L = () => window.AgentsLib;

  const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  const MAX_SKILL_BYTES = 8 * 1024 * 1024;
  const IGNORED_DIR = /(^|\/)(\.[^/]*|node_modules|__pycache__)(\/|$)/;
  const isMd = (p) => /\.(md|markdown)$/i.test(p);
  const base = (p) => p.split('/').pop();
  const dir = (p) => p.split('/').slice(0, -1).join('/');
  const slug = (s) => String(s || '').trim().replace(/\.(md|markdown)$/i, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 64);

  const state = { rows: [], skipped: [], seq: 0 };

  // --- Leer lo soltado o elegido ------------------------------------------------

  function readAllEntries(reader) {
    return new Promise((resolve, reject) => {
      const out = [];
      const next = () => reader.readEntries((batch) => {
        if (!batch.length) return resolve(out);
        out.push(...batch);
        return next();
      }, reject);
      next();
    });
  }

  async function walk(entry, prefix, out) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej));
      out.push({ rel, file });
    } else if (entry.isDirectory && !IGNORED_DIR.test(`/${entry.name}/`)) {
      for (const child of await readAllEntries(entry.createReader())) await walk(child, rel, out);
    }
  }

  async function fromDataTransfer(dt) {
    const out = [];
    const entries = [...dt.items].map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null)).filter(Boolean);
    if (entries.length) {
      for (const e of entries) await walk(e, '', out);
    } else {
      for (const file of dt.files) out.push({ rel: file.name, file });
    }
    return out;
  }

  const fromInput = (input) => [...input.files].map((file) => ({ rel: file.webkitRelativePath || file.name, file }));

  // --- Agrupar: cada SKILL.md es una skill con su carpeta; el resto de .md, agentes

  function frontmatter(text) {
    const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    const get = (k) => {
      const line = m && new RegExp(`^${k}:[ \\t]*(.*)$`, 'm').exec(m[1]);
      if (!line) return '';
      const v = line[1].trim();
      if (/^[|>]/.test(v)) return 'bloque';
      return v.replace(/^(["'])(.*)\1$/, '$2');
    };
    return { has: !!m, name: get('name'), description: get('description') };
  }

  async function group(files) {
    const usable = files.filter((f) => !IGNORED_DIR.test(`/${f.rel}`));
    const skipped = files.length - usable.length ? [`${files.length - usable.length} archivo(s) ocultos o de node_modules`] : [];
    // Raíz de cada skill = carpeta de su SKILL.md. Un SKILL.md suelto (sin
    // carpeta) no se lleva otros archivos sueltos.
    const roots = usable.filter((f) => base(f.rel).toLowerCase() === 'skill.md').map((f) => dir(f.rel));
    const rootOf = (rel) => roots.filter((r) => r && rel.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0];
    const rows = [];
    for (const root of roots) {
      const main = usable.find((f) => dir(f.rel) === root && base(f.rel).toLowerCase() === 'skill.md');
      const extras = root ? usable.filter((f) => f !== main && rootOf(f.rel) === root) : [];
      const content = await main.file.text();
      const fm = frontmatter(content);
      rows.push({
        source: main.rel, kind: 'skills', content, fm,
        name: slug(fm.name || base(root) || ''),
        files: extras.map((f) => ({ path: f.rel.slice(root.length + 1), file: f.file })),
      });
    }
    for (const f of usable) {
      if (base(f.rel).toLowerCase() === 'skill.md' || rootOf(f.rel) !== undefined) continue;
      if (!isMd(f.rel)) { skipped.push(f.rel); continue; }
      const content = await f.file.text();
      const fm = frontmatter(content);
      rows.push({ source: f.rel, kind: 'agents', content, fm, name: slug(fm.name || base(f.rel)), files: [] });
    }
    return { rows, skipped };
  }

  // --- Panel de revisión ---------------------------------------------------------

  function exists(row) {
    return L().state.data[row.kind].some((i) => i.name === row.name);
  }

  function rowProblem(row) {
    if (!NAME_RE.test(row.name)) return 'Nombre no válido: letras, números, punto, guion o guion bajo.';
    if (state.rows.some((r) => r !== row && !r.done && r.kind === row.kind && r.name === row.name)) return 'Hay otro con el mismo nombre en esta subida.';
    if (!row.fm.description && !row.description.trim()) return 'Falta la descripción (es lo que lee el agente para decidir cuándo usarlo).';
    if (exists(row) && !row.replace && !row.done) return 'Ya existe en la biblioteca: marca "Reemplazar" o cambia el nombre.';
    const bytes = row.files.reduce((n, f) => n + f.file.size, 0);
    if (row.kind === 'skills' && bytes > MAX_SKILL_BYTES) return 'Los archivos de la skill suman más de 8 MB.';
    return '';
  }

  function render() {
    const ul = $('#lib-upload-list');
    ul.innerHTML = '';
    for (const row of state.rows) {
      const li = document.createElement('li');
      const problem = row.done ? '' : rowProblem(row);
      li.className = `lib-up-row${row.done ? ' done' : ''}${row.error || problem ? ' bad' : ''}`;
      const extra = row.kind === 'skills' && row.files.length
        ? `<span class="lib-tag">+${row.files.length} archivo(s)</span>`
        : row.kind === 'agents' && row.files.length ? `<span class="lib-tag">se ignorarán ${row.files.length} archivo(s)</span>` : '';
      li.innerHTML = `
        <div class="lib-up-src" title="${esc(row.source)}">${esc(row.source)} ${extra}</div>
        <div class="lib-up-fields">
          <select aria-label="Tipo" ${row.done ? 'disabled' : ''}>
            <option value="skills" ${row.kind === 'skills' ? 'selected' : ''}>Skill</option>
            <option value="agents" ${row.kind === 'agents' ? 'selected' : ''}>Agente</option>
          </select>
          <input class="lib-up-name" type="text" value="${esc(row.name)}" aria-label="Nombre" spellcheck="false" ${row.done ? 'disabled' : ''}>
          ${exists(row) && !row.done ? `<label class="lib-up-replace"><input type="checkbox" ${row.replace ? 'checked' : ''}> Reemplazar${row.kind === 'skills' ? (row.files.length ? ' (carpeta completa)' : ' (conserva sus archivos)') : ''}</label>` : ''}
          ${row.done ? '' : '<button type="button" class="lib-up-remove" title="Quitar de esta subida">' + ic('x') + '</button>'}
        </div>
        ${!row.fm.description && !row.done ? `<input class="lib-up-desc" type="text" placeholder="Descripción (obligatoria): cuándo usar ${row.kind === 'skills' ? 'esta skill' : 'este agente'}" value="${esc(row.description)}">` : ''}
        <div class="lib-up-status">${row.done ? `${ic('check', 'ok')} Subido` : esc(row.error || problem || (row.fm.description ? row.fm.description : ''))}</div>`;
      li.querySelector('select')?.addEventListener('change', (e) => { row.kind = e.target.value; row.error = ''; render(); });
      li.querySelector('.lib-up-name')?.addEventListener('change', (e) => { row.name = e.target.value.trim(); row.error = ''; render(); });
      li.querySelector('.lib-up-replace input')?.addEventListener('change', (e) => { row.replace = e.target.checked; row.error = ''; render(); });
      li.querySelector('.lib-up-desc')?.addEventListener('input', (e) => {
        row.description = e.target.value;
        const st = li.querySelector('.lib-up-status');
        const p = rowProblem(row);
        st.textContent = p;
        li.classList.toggle('bad', !!p);
        updateGo();
      });
      li.querySelector('.lib-up-remove')?.addEventListener('click', () => {
        state.rows = state.rows.filter((r) => r !== row);
        if (!state.rows.length) return close();
        return render();
      });
      ul.appendChild(li);
    }
    $('#lib-upload-skipped').textContent = state.skipped.length
      ? `No se suben (no son .md ni parte de una skill): ${state.skipped.slice(0, 6).join(', ')}${state.skipped.length > 6 ? ` y ${state.skipped.length - 6} más` : ''}.`
      : '';
    updateGo();
  }

  function updateGo() {
    const pending = state.rows.filter((r) => !r.done);
    const ready = pending.filter((r) => !rowProblem(r));
    const go = $('#lib-upload-go');
    go.hidden = !pending.length;
    go.disabled = !ready.length;
    go.textContent = ready.length === pending.length ? `Subir y repartir (${ready.length})` : `Subir ${ready.length} de ${pending.length}`;
    $('#lib-upload-cancel').textContent = pending.length ? 'Cancelar' : 'Cerrar';
  }

  function msg(text, tone = '') {
    const el = $('#lib-upload-msg');
    el.textContent = text;
    el.className = `lib-msg ${tone}`;
  }

  async function start(files) {
    if (!files.length) return;
    await L().ensureLoaded();
    if (!L().guardSwitch('upload')) return;
    const { rows, skipped } = await group(files);
    if (!rows.length) {
      L().showPanel('upload');
      state.rows = [];
      state.skipped = skipped;
      render();
      return msg('No encontré archivos .md para subir.', 'bad');
    }
    state.rows = rows.map((r) => ({ ...r, id: ++state.seq, replace: false, description: '', error: '', done: false }));
    state.skipped = skipped;
    L().showPanel('upload');
    msg('');
    render();
  }

  function close() {
    state.rows = [];
    L().showPanel('empty');
  }

  // --- Subir ---------------------------------------------------------------------

  function withDescription(content, description) {
    const line = `description: ${JSON.stringify(description.trim())}`;
    const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---/.exec(content);
    if (!m) return `---\n${line}\n---\n\n${content}`;
    const body = /^description:.*$/m.test(m[1]) ? m[1].replace(/^description:.*$/m, line) : `${m[1]}\n${line}`;
    return `---\n${body}\n---${content.slice(m[0].length)}`;
  }

  async function toBase64(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  async function upload() {
    const go = $('#lib-upload-go');
    go.disabled = true;
    const ready = state.rows.filter((r) => !r.done && !rowProblem(r));
    let ok = 0;
    for (const row of ready) {
      msg(`Subiendo ${row.name}…`);
      try {
        const content = row.fm.description ? row.content : withDescription(row.content, row.description);
        const files = row.kind === 'skills' ? await Promise.all(row.files.map(async (f) => ({ path: f.path, data: await toBase64(f.file) }))) : [];
        await L().api('POST', '/upload', { kind: row.kind, name: row.name, content, files, replace: row.replace });
        row.done = true;
        ok += 1;
      } catch (e) {
        row.error = e.message;
      }
    }
    let conflicts = 0;
    if (ok) {
      const { report } = await L().api('POST', '/sync', {});
      conflicts = report.filter((r) => r.status === 'conflict' && ready.some((x) => x.done && x.name === r.name && x.kind === r.kind)).length;
    }
    await L().refresh();
    const failed = ready.length - ok;
    if (ok && !failed && state.rows.every((r) => r.done) && ok === 1) {
      const row = ready[0];
      return L().open(row.kind, row.name, { force: true });
    }
    render();
    return msg(`${ok} subido(s) y repartido(s)${failed ? `, ${failed} con error` : ''}${conflicts ? `, ${conflicts} con conflicto en algún cliente (ábrelo para ver dónde)` : ''}.`, failed || conflicts ? 'bad' : 'good');
  }

  // --- Eventos ---------------------------------------------------------------------

  $('#lib-pick-files').addEventListener('click', () => $('#lib-file-input').click());
  $('#lib-pick-folder').addEventListener('click', () => $('#lib-folder-input').click());
  for (const id of ['#lib-file-input', '#lib-folder-input']) {
    $(id).addEventListener('change', async (e) => {
      const files = fromInput(e.target);
      e.target.value = '';
      await start(files);
    });
  }
  $('#lib-upload-go').addEventListener('click', upload);
  $('#lib-upload-cancel').addEventListener('click', close);

  // Arrastrar: en cualquier parte de la pestaña Biblioteca. En las demás pestañas
  // solo se evita que el navegador abra el archivo y salga del visor.
  const onLibrary = () => !$('#library-view').hidden;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  let depth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e) || !onLibrary()) return;
    depth += 1;
    $('#lib-overlay').hidden = false;
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e) || !onLibrary()) return;
    depth = Math.max(0, depth - 1);
    if (!depth) $('#lib-overlay').hidden = true;
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = onLibrary() ? 'copy' : 'none';
  });
  window.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    $('#lib-overlay').hidden = true;
    if (onLibrary()) await start(await fromDataTransfer(e.dataTransfer));
  });
})();
