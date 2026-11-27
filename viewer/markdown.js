// Markdown → HTML, pequeño y sin dependencias, para la vista con formato de la
// Biblioteca. Dos reglas:
//   1. Todo el texto se escapa: nunca pasa HTML del archivo a la página (una
//      skill descargada no puede ejecutar nada en el visor, que puede escribir
//      en la biblioteca). Los enlaces solo se activan con http, https o mailto.
//   2. Cada bloque recuerda sus líneas (start/end) para editarlo en su sitio.
// Cubre lo que usan skills y agentes: títulos, párrafos, listas anidadas y de
// tareas, código, citas, tablas, separadores y formato en línea.
(() => {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([^`\s]*)/;
  const HEADING = /^\s{0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/;
  const HR = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
  const QUOTE = /^\s{0,3}>/;
  const LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
  const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;
  const blank = (l) => !l || !l.trim();

  function isTableStart(lines, k) {
    return lines[k].includes('|') && k + 1 < lines.length && TABLE_SEP.test(lines[k + 1]);
  }

  function startsBlock(lines, k) {
    const l = lines[k];
    return FENCE.test(l) || HEADING.test(l) || HR.test(l) || QUOTE.test(l) || LIST.test(l) || isTableStart(lines, k);
  }

  function fenceCloses(open, line) {
    const m = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line || '');
    return !!m && m[1][0] === open[0] && m[1].length >= open.length;
  }

  // Divide en bloques con su rango de líneas (índices absolutos en `lines`).
  function blocks(lines, from = 0, to = lines.length) {
    const out = [];
    let i = from;
    while (i < to) {
      const l = lines[i];
      if (blank(l)) { i += 1; continue; }
      let m = FENCE.exec(l);
      if (m) {
        let j = i + 1;
        while (j < to && !fenceCloses(m[1], lines[j])) j += 1;
        out.push({ type: 'code', start: i, end: Math.min(j, to - 1), lang: m[2] || '', fence: m[1] });
        i = j + 1;
        continue;
      }
      if (HEADING.test(l)) { out.push({ type: 'heading', start: i, end: i }); i += 1; continue; }
      if (HR.test(l)) { out.push({ type: 'hr', start: i, end: i }); i += 1; continue; }
      if (QUOTE.test(l)) {
        let j = i;
        while (j + 1 < to && (QUOTE.test(lines[j + 1]) || (!blank(lines[j + 1]) && !startsBlock(lines, j + 1)))) j += 1;
        out.push({ type: 'quote', start: i, end: j });
        i = j + 1;
        continue;
      }
      if (isTableStart(lines, i)) {
        let j = i + 1;
        while (j + 1 < to && lines[j + 1].includes('|') && !blank(lines[j + 1])) j += 1;
        out.push({ type: 'table', start: i, end: j });
        i = j + 1;
        continue;
      }
      if (LIST.test(l)) {
        let j = i;
        while (j + 1 < to) {
          const n = lines[j + 1];
          if (blank(n)) {
            // Una línea en blanco sigue dentro de la lista si después viene otro
            // elemento o texto indentado.
            let k = j + 2;
            while (k < to && blank(lines[k])) k += 1;
            if (k < to && (LIST.test(lines[k]) || /^\s{2,}\S/.test(lines[k]))) { j = k - 1; continue; }
            break;
          }
          if (LIST.test(n) || /^\s+\S/.test(n) || !startsBlock(lines, j + 1)) j += 1;
          else break;
        }
        out.push({ type: 'list', start: i, end: j });
        i = j + 1;
        continue;
      }
      let j = i;
      while (j + 1 < to && !blank(lines[j + 1]) && !startsBlock(lines, j + 1)) j += 1;
      out.push({ type: 'paragraph', start: i, end: j });
      i = j + 1;
    }
    return out;
  }

  // --- En línea --------------------------------------------------------------------

  function safeUrl(raw) {
    const url = raw.replace(/&amp;/g, '&');
    if (/^(https?:|mailto:)/i.test(url)) return esc(url);
    return null; // relativas, javascript:, data:… se muestran como texto
  }

  function inline(src) {
    const codes = [];
    let s = String(src).replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, __, c) => {
      codes.push(c);
      return `\u0000${codes.length - 1}\u0000`;
    });
    s = esc(s);
    // `s` ya está escapado: alt y url se insertan tal cual.
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^]*?&quot;)?\)/g, (m, alt, url) => {
      const href = safeUrl(url);
      const label = `${window.ic ? ic('image') : ''} ${alt || 'imagen'}`;
      return href
        ? `<a class="md-img" href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`
        : `<span class="md-img" title="${url}">${label}</span>`;
    });
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^]*?&quot;)?\)/g, (m, text, url) => {
      const href = safeUrl(url);
      return href
        ? `<a href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`
        : `<span class="md-link" title="${url}">${text}</span>`;
    });
    s = s.replace(/&lt;((?:https?:\/\/|mailto:)[^\s&]+)&gt;/g, (m, url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`);
    s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*|__(?=\S)([\s\S]*?\S)__/g, (m, a, b) => `<strong>${a || b}</strong>`);
    s = s.replace(/(^|[^*\w])\*(?=\S)([^*]*?\S)\*(?!\*)/g, '$1<em>$2</em>');
    s = s.replace(/(^|[^\w])_(?=\S)([^_]*?\S)_(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[Number(i)])}</code>`);
  }

  function paragraphText(lines) {
    // Dos espacios o "\" al final de línea = salto de línea.
    return lines.map((l, k) => {
      const t = l.trim();
      if (k === lines.length - 1) return inline(t);
      return /( {2,}|\\)$/.test(l) ? `${inline(t.replace(/\\$/, ''))}<br>` : `${inline(t)} `;
    }).join('');
  }

  // --- Bloques ------------------------------------------------------------------------

  function renderList(lines) {
    const items = [];
    for (const line of lines) {
      const m = LIST.exec(line);
      if (m) {
        items.push({
          indent: m[1].replace(/\t/g, '    ').length,
          ordered: /\d/.test(m[2]),
          start: parseInt(m[2], 10),
          text: [m[3]],
        });
      } else if (items.length && !blank(line)) {
        items[items.length - 1].text.push(line.trim());
      }
    }
    const build = (i, base) => {
      const first = items[i];
      const tag = first.ordered ? 'ol' : 'ul';
      const startAttr = first.ordered && first.start !== 1 ? ` start="${first.start}"` : '';
      let html = `<${tag}${startAttr}>`;
      // Un cambio de viñetas a números (o al revés) en el mismo nivel abre otra lista.
      while (i < items.length && items[i].indent >= base && !(items[i].indent === base && items[i].ordered !== first.ordered)) {
        const it = items[i];
        let text = it.text.join(' ');
        let task = '';
        const t = /^\[([ xX])\]\s+(.*)$/.exec(text);
        if (t) {
          task = `<input type="checkbox" disabled ${t[1] === ' ' ? '' : 'checked'}> `;
          text = t[2];
        }
        let li = task + inline(text);
        i += 1;
        if (i < items.length && items[i].indent > it.indent) {
          const [sub, next] = build(i, items[i].indent);
          li += sub;
          i = next;
        }
        html += `<li${task ? ' class="md-task"' : ''}>${li}</li>`;
      }
      return [`${html}</${tag}>`, i];
    };
    let html = '';
    let i = 0;
    while (i < items.length) {
      const [part, next] = build(i, items[i].indent);
      html += part;
      i = next;
    }
    return html;
  }

  function splitRow(line) {
    let l = line.trim();
    if (l.startsWith('|')) l = l.slice(1);
    if (l.endsWith('|') && !l.endsWith('\\|')) l = l.slice(0, -1);
    return l.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
  }

  function renderTable(lines) {
    const head = splitRow(lines[0]);
    const aligns = splitRow(lines[1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : ''));
    const cell = (tag, c, k) => `<${tag}${aligns[k] ? ` style="text-align:${aligns[k]}"` : ''}>${inline(c)}</${tag}>`;
    const body = lines.slice(2).map((r) => `<tr>${splitRow(r).map((c, k) => cell('td', c, k)).join('')}</tr>`).join('');
    return `<table><thead><tr>${head.map((c, k) => cell('th', c, k)).join('')}</tr></thead><tbody>${body}</tbody></table>`;
  }

  function renderBlock(lines, b) {
    const part = lines.slice(b.start, b.end + 1);
    switch (b.type) {
      case 'code': {
        const closed = b.end > b.start && fenceCloses(b.fence, lines[b.end]);
        const code = lines.slice(b.start + 1, closed ? b.end : b.end + 1).join('\n');
        return `<pre${b.lang ? ` data-lang="${esc(b.lang)}"` : ''}><code>${esc(code)}</code></pre>`;
      }
      case 'heading': {
        const m = HEADING.exec(part[0]);
        const n = m[1].length;
        return `<h${n}>${inline(m[2] || '')}</h${n}>`;
      }
      case 'hr': return '<hr>';
      case 'quote': return `<blockquote>${render(part.map((l) => l.replace(/^\s{0,3}> ?/, '')).join('\n'))}</blockquote>`;
      case 'table': return renderTable(part);
      case 'list': return renderList(part);
      default: return `<p>${paragraphText(part)}</p>`;
    }
  }

  function render(text) {
    const lines = String(text).split(/\r?\n/);
    return blocks(lines).map((b) => renderBlock(lines, b)).join('\n');
  }

  window.MiniMarkdown = { blocks, renderBlock, render, inline, esc };
})();
