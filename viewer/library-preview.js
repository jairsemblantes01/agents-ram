// Vistas del editor de la Biblioteca:
//   Formato   el Markdown renderizado; clic en un bloque para editarlo ahí mismo
//   Dividida  código a la izquierda, vista previa en vivo a la derecha
//   Código    el Markdown en bruto, como antes
// El textarea #lib-content sigue siendo la única fuente de verdad: editar un
// bloque reescribe solo sus líneas ahí, y guardar funciona igual en las tres.
(() => {
  const $ = (s) => document.querySelector(s);
  const M = window.MiniMarkdown;
  const ta = $('#lib-content');
  const preview = $('#lib-preview');
  const doc = $('#lib-doc');
  const MODES = ['format', 'split', 'code'];
  const HINTS = {
    format: 'Clic en cualquier bloque para editarlo · Ctrl+Enter o clic fuera para terminar · Esc cancela',
    split: 'La vista previa se actualiza mientras escribes; también puedes hacer clic en ella para editar un bloque',
    code: 'Markdown en bruto, con el frontmatter',
  };

  const store = {
    get() { try { return localStorage.getItem('agents-ram.lib.mode'); } catch { return null; } },
    set(v) { try { localStorage.setItem('agents-ram.lib.mode', v); } catch { /* sin almacenamiento */ } },
  };
  let mode = MODES.includes(store.get()) ? store.get() : 'format';
  let editing = null; // { start, end, el, original }

  // --- Frontmatter como ficha ------------------------------------------------------

  function frontmatterRange(lines) {
    if (lines[0] !== '---' && lines[0] !== '﻿---') return null;
    const end = lines.indexOf('---', 1);
    return end > 0 ? { start: 0, end } : null;
  }

  function fmCard(lines, range) {
    const fields = [];
    for (const line of lines.slice(range.start + 1, range.end)) {
      const m = /^([A-Za-z_][\w-]*):[ \t]*(.*)$/.exec(line);
      if (m) fields.push([m[1], m[2].trim()]);
      else if (/^\s+-\s+/.test(line) && fields.length) fields[fields.length - 1][1] += `${fields[fields.length - 1][1] ? ', ' : ''}${line.replace(/^\s+-\s+/, '')}`;
    }
    const get = (k) => (fields.find(([key]) => key === k) || [])[1] || '';
    const clean = (v) => v.replace(/^\[|\]$/g, '').replace(/^(["'])(.*)\1$/, '$2');
    const chips = (v) => clean(v).split(',').map((x) => x.trim()).filter(Boolean)
      .map((x) => `<span class="md-chip">${M.esc(x)}</span>`).join('');
    const rest = fields.filter(([k]) => !['name', 'description'].includes(k));
    return `<div class="md-fm">
      <div class="md-fm-name">${M.esc(clean(get('name')) || 'sin nombre')}</div>
      <div class="md-fm-desc">${get('description') ? M.inline(clean(get('description'))) : '<em class="md-missing">Falta la descripción</em>'}</div>
      ${rest.length ? `<dl>${rest.map(([k, v]) => `<dt>${M.esc(k)}</dt><dd>${/^\[.*\]$/.test(v) || k === 'tools' || k === 'clients' ? chips(v) : M.esc(clean(v))}</dd>`).join('')}</dl>` : ''}
    </div>`;
  }

  // --- Render -------------------------------------------------------------------------

  function render() {
    if (mode === 'code' || editing) return;
    const lines = ta.value.split('\n');
    const fm = frontmatterRange(lines);
    const from = fm ? fm.end + 1 : 0;
    let html = fm ? `<div class="md-block" data-start="${fm.start}" data-end="${fm.end}" title="Editar el frontmatter">${fmCard(lines, fm)}</div>` : '';
    const blocks = M.blocks(lines, from);
    for (const b of blocks) {
      html += `<div class="md-block" data-start="${b.start}" data-end="${b.end}">${M.renderBlock(lines, b)}</div>`;
    }
    if (!blocks.length) html += '<div class="md-empty">El documento no tiene contenido todavía.</div>';
    html += '<button type="button" class="md-add">+ Añadir bloque</button>';
    preview.innerHTML = html;
  }

  let timer = null;
  const renderSoon = () => { clearTimeout(timer); timer = setTimeout(render, 120); };

  // --- Edición en el sitio ----------------------------------------------------------------

  function setContent(value) {
    ta.value = value;
    // Mismo camino que escribir en el textarea: marca "sin guardar" y
    // sincroniza las casillas de clientes.
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function autosize(el) {
    el.style.height = 'auto';
    el.style.height = `${Math.max(el.scrollHeight + 2, 64)}px`;
  }

  function openEditor(el, start, end, value) {
    if (editing) commit();
    editing = { start, end, el, original: value };
    el.classList.add('editing');
    el.innerHTML = `<textarea class="md-edit" spellcheck="false"></textarea>
      <div class="md-edit-bar"><span>Markdown de este bloque</span>
        <button type="button" class="md-cancel">Cancelar (Esc)</button>
        <button type="button" class="md-done primary">Listo (Ctrl+Enter)</button></div>`;
    const box = el.querySelector('textarea');
    box.value = value;
    autosize(box);
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
    box.addEventListener('input', () => autosize(box));
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); cancel(); }
      else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commit(); }
      else if ((e.ctrlKey || e.metaKey) && e.key === 's') commit(); // y el guardado global sigue su curso
      else if (e.key === 'Tab' && !e.shiftKey) {
        e.preventDefault();
        box.setRangeText('  ', box.selectionStart, box.selectionEnd, 'end');
      }
    });
    box.addEventListener('blur', () => setTimeout(() => { if (editing && editing.el === el && !el.contains(document.activeElement)) commit(); }, 0));
    // mousedown en los botones evitaría el blur antes del clic: se maneja aquí.
    el.querySelector('.md-cancel').addEventListener('mousedown', (e) => { e.preventDefault(); cancel(); });
    el.querySelector('.md-done').addEventListener('mousedown', (e) => { e.preventDefault(); commit(); });
  }

  function commit() {
    if (!editing) return;
    const { start, end, el, original } = editing;
    const value = el.querySelector('textarea').value.replace(/\s+$/, '');
    editing = null;
    if (value !== original.replace(/\s+$/, '')) {
      const lines = ta.value.split('\n');
      if (start === -1) {
        // Bloque nuevo al final.
        if (value) setContent(`${ta.value.replace(/\s+$/, '')}\n\n${value}\n`);
      } else {
        // Vaciar un bloque lo borra (y la línea en blanco que lo separaba).
        const replacement = value ? value.split('\n') : [];
        const extra = !value && lines[end + 1] !== undefined && !lines[end + 1].trim() ? 1 : 0;
        lines.splice(start, end - start + 1 + extra, ...replacement);
        setContent(lines.join('\n'));
      }
    }
    render();
  }

  function cancel() {
    editing = null;
    render();
  }

  preview.addEventListener('click', (e) => {
    if (ta.readOnly) return; // del equipo: solo lectura
    if (e.target.closest('a, input, .md-edit, .md-edit-bar')) return;
    if (e.target.closest('.md-add')) {
      const el = document.createElement('div');
      el.className = 'md-block';
      preview.insertBefore(el, e.target.closest('.md-add'));
      preview.querySelector('.md-empty')?.remove();
      openEditor(el, -1, -1, '');
      return;
    }
    const block = e.target.closest('.md-block');
    if (!block || block.classList.contains('editing')) return;
    // Seleccionar texto para copiarlo no abre el editor.
    if (String(window.getSelection())) return;
    const start = Number(block.dataset.start);
    const end = Number(block.dataset.end);
    openEditor(block, start, end, ta.value.split('\n').slice(start, end + 1).join('\n'));
  });

  // --- Modos ----------------------------------------------------------------------------------

  function setMode(next) {
    if (editing) commit();
    mode = next;
    store.set(mode);
    doc.className = `lib-doc mode-${mode}`;
    document.querySelectorAll('.lib-modes button').forEach((b) => {
      const on = b.dataset.mode === mode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $('#lib-modes-hint').textContent = ta.readOnly ? 'Solo lectura' : HINTS[mode];
    render();
    if (mode === 'code') ta.focus();
  }

  document.querySelectorAll('.lib-modes button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  ta.addEventListener('input', () => { if (mode !== 'code') renderSoon(); });
  document.addEventListener('lib:content-loaded', () => { editing = null; $('#lib-modes-hint').textContent = ta.readOnly ? 'Solo lectura' : HINTS[mode]; render(); });
  document.addEventListener('lib:content-changed', render);
  // Guardar con un bloque abierto: primero se aplica el bloque.
  $('#lib-editor').addEventListener('submit', () => commit(), true);

  setMode(mode);
})();
