'use strict';
// SPEC-004 paso 1: CA-001 (script de tema y ausencia de scripts en línea) y CA-005 (sin colores literales fuera de @tokens).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function outsideTokens(css, file) {
  const re = /\/\*\s*@tokens\s*\*\/[\s\S]*?\/\*\s*@end-tokens\s*\*\//g;
  let n = 0;
  let last = 0;
  let out = '';
  let m;
  while ((m = re.exec(css))) {
    out += css.slice(last, m.index);
    last = m.index + m[0].length;
    n += 1;
  }
  out += css.slice(last);
  assert.ok(n >= 1, `${file} no tiene bloque /* @tokens */`);
  assert.equal(out.includes('@tokens') || out.includes('@end-tokens'), false, `${file} tiene marcadores de tokens desbalanceados`);
  return out;
}

test('CA-001: theme-init.js es el primer script del head y va antes del CSS', () => {
  const html = read('viewer/index.html');
  const tags = [...html.matchAll(/<script\b([^>]*)>/gi)];
  assert.ok(tags.length > 0);
  for (const tag of tags) assert.match(tag[1], /\bsrc\s*=/, `script sin src: ${tag[0]}`);
  assert.equal(html.match(/\son[a-z]+\s*=/i), null);

  const head = html.slice(html.indexOf('<head'), html.indexOf('</head>'));
  const firstScript = head.search(/<script\b/i);
  const firstCss = head.search(/<link\b[^>]*\brel\s*=\s*["']stylesheet["']/i);
  assert.ok(firstScript !== -1 && firstCss !== -1 && firstScript < firstCss);
  const src = head.slice(firstScript).match(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i);
  assert.equal(src[1], '/theme-init.js');

  const init = read('viewer/theme-init.js');
  assert.ok(Buffer.byteLength(init) < 2048, 'theme-init.js pesa 2 KB o más');
  assert.match(init, /DEFAULT\s*=\s*'system'/);
  assert.match(init, /agents-ram\.theme/);
  assert.match(init, /agents-ram\.sidebar/);
  assert.match(init, /window\.agentsTheme\s*=/);
  assert.match(init, /window\.agentsNav\s*=/);
  assert.match(init, /agents-ram:theme/);
  assert.match(init, /agents-ram:nav/);
});

test('CA-005: style.css y agents-live.css no tienen colores literales fuera de @tokens', () => {
  const hex = /(^|[^\w-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9a-fA-F_-])/;
  const rgb = /\brgba?\(/;
  const hsl = /\bhsla?\(\s*[\d.]/;
  for (const file of ['viewer/style.css', 'viewer/agents-live.css']) {
    const out = outsideTokens(read(file), file);
    const bad = [hex.exec(out), rgb.exec(out), hsl.exec(out)].filter(Boolean).map((m) => m[0]);
    assert.deepEqual(bad, [], `${file} tiene color literal fuera de @tokens: ${bad.join(', ')}`);
  }
});

test('CA-012: el inventario de DOM de PLAN-004 §3 sigue en index.html', () => {
  const html = read('viewer/index.html');
  const ids = [
    'project-select', 'source-select', 'search-input', 'sync-all', 'user-menu', 'user-btn',
    'user-avatar', 'user-name', 'user-sub', 'user-pop', 'team-tab', 'vault-tab', 'account-tab',
    'bell-btn', 'bell-count', 'more-btn', 'more-label', 'more-menu', 'toasts', 'view-title',
  ];
  for (const id of ids) assert.match(html, new RegExp(`\\bid=["']${id}["']`), `falta #${id}`);
  for (const view of ['tags-view', 'library-view', 'team-view', 'vault-view', 'account-view', 'feed-view', 'brain-view', 'settings-view']) {
    assert.match(html, new RegExp(`data-view=["']${view}["']`));
    assert.match(html, new RegExp(`\\bid=["']${view}["']`));
  }
  for (const ptab of ['summary', 'share', 'members', 'items', 'reports', 'console', 'folders']) {
    assert.match(html, new RegExp(`data-ptab=["']${ptab}["']`));
  }
  for (const cls of ['tab', 'more-item', 'tabs-scroll', 'view', 'side-spacer', 'brand-name', 'tab-label']) {
    assert.match(html, new RegExp(`class=["'][^"']*\\b${cls}\\b`));
  }
  const header = html.slice(html.indexOf('<header>'), html.indexOf('</header>'));
  const nav = html.slice(html.indexOf('<nav class="tabs">'), html.indexOf('</nav>'));
  assert.match(header, /id="view-title"/);
  assert.match(header, /id="bell-btn"/);
  assert.equal(header.includes('class="brand"'), false);
  assert.match(nav, /class="brand"/);
  assert.match(nav, /class="side-spacer"/);
  assert.equal(nav.includes('id="bell-btn"'), false);
  assert.match(nav, /class="side-foot"/);
  assert.match(nav, /id="theme-btn"/);
  // Contraer la barra: en la cabecera, antes del título, no al pie de la barra.
  assert.equal(nav.includes('id="collapse-btn"'), false);
  assert.ok(header.indexOf('id="collapse-btn"') !== -1 && header.indexOf('id="collapse-btn"') < header.indexOf('id="view-title"'));
  const shellAt = html.indexOf('src="/shell.js"');
  const navAt = html.indexOf('src="/nav.js"');
  assert.ok(shellAt !== -1 && navAt !== -1 && shellAt < navAt);
  const navJs = read('viewer/nav.js');
  assert.match(navJs, /view-title/);
  assert.match(navJs, /\.tab-label/);
});
