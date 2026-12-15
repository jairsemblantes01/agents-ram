// Panel «Agentes» (a la derecha): qué modelos trabajan ahora en cada proyecto y qué
// hace cada uno. El líder (sesión principal) arriba; sus subagentes y delegaciones
// debajo, unidos por líneas animadas mientras trabajan. Datos: GET /api/agents-live,
// que sale de los hooks de Claude Code y Cursor, del plugin de OpenCode y de agent_delegate (lib/agent-runs.js).
(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (id) => `<svg class="ic" aria-hidden="true"><use href="/icons.svg?v=10#${id}"></use></svg>`;
  const STORE = 'agents-panel-open';
  const OPEN_MS = 2000;
  const CLOSED_MS = 8000;

  // --- Modelos: familia, color y nombre corto ------------------------------------------
  const FAMILIES = [
    ['opus', 'Opus', 'O'], ['sonnet', 'Sonnet', 'S'], ['haiku', 'Haiku', 'H'], ['fable', 'Fable', 'F'],
    ['grok', 'Grok', 'G'], ['gpt', 'GPT', 'GP'], ['codex', 'GPT', 'GP'], ['composer', 'Composer', 'C'],
    ['mimo', 'Mimo', 'Mi'], ['gemini', 'Gemini', 'Ge'],
  ];
  function modelInfo(raw) {
    const m = String(raw || '').toLowerCase();
    const f = FAMILIES.find(([k]) => m.includes(k));
    if (!f && (m.startsWith('opencode/') || m.startsWith('opencode'))) {
      const id = String(raw).split('/').pop().replace(/-free$/i, '');
      const version = (/(\d+)[.-](\d+)/.exec(id) || [])[0];
      const name = id.replace(/[-_.]v?\d.*$/, '').replace(/[-_.]+/g, ' ').trim();
      const label = `${name.replace(/\b[a-z]/g, (c) => c.toUpperCase())}${version ? ` ${version.replace('-', '.')}` : ''}`;
      return { fam: 'opencode', label, short: 'OC' };
    }
    if (!f) return { fam: 'other', label: raw && raw !== 'heredado' ? raw : 'modelo heredado', short: '?' };
    // GPT/Codex: el nombre entero, porque los modelos se distinguen por el sufijo
    // (gpt-6-luna → GPT-6 Luna, gpt-5.1-codex-max → GPT-5.1 Codex Max, codex → Codex).
    if (f[0] === 'gpt' || f[0] === 'codex') {
      const id = String(raw).split('/').pop();
      const g = /^gpt-?(\d+(?:\.\d+)?)(.*)$/i.exec(id);
      const words = (t) => t.split(/[-_\s]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
      const label = g ? `GPT-${g[1]}${g[2] ? ` ${words(g[2])}` : ''}` : words(id);
      return { fam: 'gpt', label, short: 'GP' };
    }
    // claude-opus-5-5 → 5.5 · cursor-grok-4.6-high → 4.6 · grok-4.7-high → 4.7
    const v = (/(\d+)[.-](\d+)(?![\d])/.exec(m.replace(/\[.*$/, '')) || [])[0];
    const version = v ? v.replace('-', '.') : '';
    return { fam: f[0] === 'codex' ? 'gpt' : f[0], label: `${f[1]}${version ? ` ${version}` : ''}`, short: f[2] };
  }
  const LEGEND = [['opus', 'Opus'], ['sonnet', 'Sonnet'], ['grok', 'Grok'], ['haiku', 'Haiku'], ['gpt', 'GPT'], ['mimo', 'Mimo'], ['gemini', 'Gemini'], ['opencode', 'OpenCode'], ['other', 'Otros']];

  // --- Roles: nombre y qué está haciendo -------------------------------------------------
  const ROLES = {
    'líder': ['Líder', 'Coordinando'],
    'software-analyst': ['Analista', 'Analizando requisitos'],
    'software-architect': ['Arquitecto', 'Diseñando la solución'],
    'software-developer': ['Desarrollador', 'Escribiendo código'],
    'code-reviewer': ['Revisor', 'Revisando el código'],
    'software-qa': ['QA', 'Probando'],
    Explore: ['Explorador', 'Explorando el código'],
    Plan: ['Planificador', 'Planificando'],
    'general-purpose': ['Agente', 'Trabajando'],
    'delegado (lectura)': ['Delegado', 'Leyendo'],
    'delegado (escritura)': ['Delegado', 'Escribiendo'],
  };
  const CLIENTS = { claude: 'Claude Code', cursor: 'Cursor', codex: 'Codex', opencode: 'OpenCode', grok: 'Grok' };

  // Qué tipo de acción es la última herramienta: leer, escribir o ejecutar.
  function actionKind(a) {
    const s = String(a || '');
    if (/^(Read|Searched|Listed|Fetched|Leyendo)/i.test(s)) return ['eye', 'leyendo'];
    if (/^(Wrote|Edited|Write|Edit|MultiEdit|NotebookEdit)/i.test(s)) return ['pencil', 'escribiendo'];
    if (/^(Bash|Shell)/i.test(s)) return ['terminal', 'ejecutando'];
    return null;
  }

  // Rechazo del proveedor del modelo (lib/delegate.js, BLOCKED_PREFIX): no es un fallo.
  // También las de antes de este cambio, que guardaron el mensaje del proveedor tal cual.
  const blocked = (r) => r.status === 'error' && /^(?:Entregó|Falló): (?:Bloqueado por política del proveedor|Request blocked)|usage polic|content polic/i.test(r.last_action || '');

  function describe(r) {
    const [role, verb] = ROLES[r.role] || [r.role || 'Agente', 'Trabajando'];
    // Grok hace el trabajo en la sesión principal: no coordina a otros.
    const solo = r.role === 'líder' && r.client === 'grok';
    let doing = solo ? 'Trabajando' : verb;
    let ic = r.role === 'líder' ? 'activity' : r.role === 'software-developer' ? 'pencil' : r.role === 'code-reviewer' || r.role === 'software-qa' ? 'circle-check' : 'bot';
    if (r.status === 'running') {
      const k = actionKind(r.last_action);
      if (k && solo) { ic = k[0]; doing = k[1].charAt(0).toUpperCase() + k[1].slice(1); }
      else if (k && r.role !== 'líder') { ic = k[0]; doing = `${verb} · ${k[1]}`; }
      else if (k) { ic = k[0]; doing = `Coordinando · ${k[1]}`; }
    } else if (r.status === 'idle') doing = 'En espera';
    else if (r.status === 'done') doing = 'Terminó';
    else if (r.status === 'error') { doing = blocked(r) ? 'Bloqueado por política del proveedor' : 'Falló'; if (blocked(r)) ic = 'triangle-alert'; }
    else if (r.status === 'stale') doing = 'Sin señal';
    return { role, doing, ic };
  }

  // --- Tiempo -------------------------------------------------------------------------------
  const ts = (sql) => (sql ? new Date(`${String(sql).replace(' ', 'T')}Z`).getTime() : null);
  function dur(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s} s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m} min ${String(s % 60).padStart(2, '0')} s`;
    return `${Math.floor(m / 60)} h ${m % 60} min`;
  }
  let skew = 0; // reloj del visor vs. el del navegador
  const now = () => Date.now() + skew;
  // Pie de la tarjeta: cuánto lleva en lo que hace ahora y el total.
  function timeText(r) {
    const start = ts(r.started_at);
    if (r.status === 'running') {
      const since = ts(r.action_at) || start;
      const total = dur(now() - start);
      return r.last_action ? `${dur(now() - since)} en esto · ${total} total` : `${total} trabajando`;
    }
    if (r.status === 'idle') return `en espera hace ${dur(now() - ts(r.updated_at))}`;
    if (r.status === 'stale') return `sin señal hace ${dur(now() - ts(r.updated_at))}`;
    const end = ts(r.ended_at) || ts(r.updated_at);
    return `tardó ${dur(end - start)}`;
  }

  // --- Árbol por proyecto ----------------------------------------------------------------------
  function tree(runs) {
    const byKey = new Map(runs.map((r) => [r.key, { ...r, kids: [] }]));
    const leaders = [...byKey.values()].filter((r) => r.role === 'líder');
    const pickLeader = () => leaders.slice().sort((a, b) => (b.status === 'running') - (a.status === 'running') || ts(b.updated_at) - ts(a.updated_at))[0];
    const roots = [];
    for (const r of byKey.values()) {
      let parent = r.parent_key && byKey.get(r.parent_key);
      if (!parent && r.role !== 'líder') parent = pickLeader(); // delegación hecha por el líder de este proyecto
      if (parent && parent !== r) parent.kids.push(r); else roots.push(r);
    }
    const order = (a, b) => (b.status === 'running') - (a.status === 'running') || ts(a.started_at) - ts(b.started_at);
    const sortDeep = (list) => { list.sort(order); list.forEach((x) => sortDeep(x.kids)); return list; };
    return sortDeep(roots);
  }

  function cardHtml(r, fresh) {
    const mi = modelInfo(r.model);
    const d = describe(r);
    const stateIc = r.status === 'done' ? icon('check') : r.status === 'error' ? icon('x') : r.status === 'running' ? '<i></i>' : '';
    return `<div class="ag-card ${r.status}${blocked(r) ? ' blocked' : ''}${fresh ? ' fresh' : ''}" data-key="${esc(r.key)}" style="--c: var(--m-${mi.fam})" role="button" tabindex="0" aria-haspopup="dialog" aria-label="${esc(`${d.role} · ${mi.label}: ver el detalle`)}">
      <span class="ag-avatar" title="${esc(r.model || 'modelo heredado')}">${esc(mi.short)}<span class="ag-state">${stateIc}</span></span>
      <div class="ag-top"><span class="ag-role">${esc(d.role)}</span><span class="ag-model" title="${esc(r.model || '')}">${esc(mi.label)}</span><span class="ag-client">${esc(CLIENTS[r.client] || r.client || '')}</span></div>
      <div class="ag-verb">${icon(d.ic)}<span>${esc(d.doing)}</span></div>
      ${r.title ? `<div class="ag-title" title="${esc(r.title)}">${esc(r.title)}</div>` : ''}
      ${r.last_action ? `<div class="ag-action" title="${esc(r.last_action)}">${esc(r.last_action)}</div>` : ''}
      <div class="ag-meta">${icon('clock')}<span class="ag-time" data-time="${esc(r.key)}">${esc(timeText(r))}</span>${r.actions ? `<span>${r.actions} acción(es)</span>` : ''}</div>
    </div>`;
  }

  // --- Diagrama de flujo: columnas por nivel (líder → agentes → sus subagentes) y flechas
  // dibujadas en un SVG encima, medidas sobre dónde quedó cada tarjeta.
  const EDGE_VERB = {
    'software-analyst': 'analiza', 'software-architect': 'diseña', 'software-developer': 'escribe código',
    'code-reviewer': 'revisa', 'software-qa': 'prueba', Explore: 'explora', Plan: 'planifica',
    'general-purpose': 'trabaja', 'delegado (lectura)': 'lee', 'delegado (escritura)': 'escribe',
  };
  function edgeLabel(r) {
    if (r.status === 'done') return 'entregó';
    if (r.status === 'error') return blocked(r) ? 'bloqueado' : 'falló';
    const v = EDGE_VERB[r.role] || 'trabaja';
    return r.mode === 'read' && !/lee/.test(v) ? `${v} · lee` : v;
  }

  function nodeHtml(r, seen, depth) {
    const fresh = !seen.has(r.key);
    return `<div class="fl-node depth-${Math.min(depth, 3)}">${cardHtml(r, fresh)}${r.kids.length
      ? `<div class="fl-kids">${r.kids.map((k) => nodeHtml(k, seen, depth + 1)).join('')}</div>` : ''}</div>`;
  }

  function projectHtml(p, seen) {
    const roots = tree(p.runs);
    const busy = p.runs.filter((r) => r.status === 'running').length;
    const models = [...new Set(p.runs.filter((r) => r.status === 'running').map((r) => modelInfo(r.model).label))];
    return `<section class="ag-proj" data-proj="${esc(p.key)}">
      <div class="ag-proj-head">${icon('folder')}<b title="${esc(p.path)}">${esc(p.name)}</b>
        <span class="ag-tally ${busy ? 'on' : ''}">${busy ? `${busy} trabajando · ${esc(models.join(', '))}` : 'en reposo'}</span></div>
      <div class="fl-tree"><svg class="fl-edges" aria-hidden="true"></svg>${roots.map((r) => nodeHtml(r, seen, 0)).join('')}</div>
    </section>`;
  }

  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const NS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };

  function drawTree(treeEl, runsByKey) {
    const svg = treeEl.querySelector(':scope > svg.fl-edges');
    if (!svg) return;
    treeEl.classList.toggle('vertical', treeEl.clientWidth < 540);
    const vertical = treeEl.classList.contains('vertical');
    treeEl.querySelectorAll(':scope > .fl-label').forEach((l) => l.remove());
    svg.replaceChildren();
    const base = treeEl.getBoundingClientRect();
    const W = treeEl.scrollWidth;
    const H = treeEl.scrollHeight;
    svg.setAttribute('width', W); svg.setAttribute('height', H); svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const box = (el) => { const r = el.getBoundingClientRect(); return { l: r.left - base.left + treeEl.scrollLeft, t: r.top - base.top + treeEl.scrollTop, r: r.right - base.left + treeEl.scrollLeft, b: r.bottom - base.top + treeEl.scrollTop }; };

    treeEl.querySelectorAll('.fl-node').forEach((node) => {
      const parentCard = node.querySelector(':scope > .ag-card');
      const kids = [...node.querySelectorAll(':scope > .fl-kids > .fl-node > .ag-card')];
      if (!parentCard || !kids.length) return;
      const P = box(parentCard);
      for (const kidCard of kids) {
        const run = runsByKey.get(kidCard.dataset.key);
        if (!run) continue;
        const K = box(kidCard);
        const color = getComputedStyle(kidCard).getPropertyValue('--c').trim() || '#94a3b8';
        let d; let ax; let ay; let ang; let lx; let ly;
        // Horizontal si el agente quedó a la derecha de quien le encargó; si no (panel
        // estrecho o tercer nivel, que va debajo de su agente), la flecha baja.
        if (!vertical && K.l > P.r) {
          // De la derecha del que encarga a la izquierda del que trabaja, en curva.
          const x1 = P.r; const y1 = (P.t + P.b) / 2; const x2 = K.l - 9; const y2 = (K.t + K.b) / 2;
          const dx = Math.max(30, (x2 - x1) / 2);
          d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
          ax = x2; ay = y2; ang = 0;
          lx = (x1 + x2) / 2; ly = (y1 + y2) / 2;
        } else {
          // Vertical: baja desde el avatar del que encarga y entra por la izquierda.
          const x1 = P.l + 19; const y1 = P.b; const x2 = K.l - 9; const y2 = K.t + 22;
          d = `M ${x1} ${y1} L ${x1} ${y2 - 10} Q ${x1} ${y2} ${x1 + 10} ${y2} L ${x2} ${y2}`;
          ax = x2; ay = y2; ang = 0;
          lx = x1 + 6; ly = (y1 + y2) / 2;
        }
        const live = run.status === 'running';
        const g = svgEl('g', { class: `fl-edge ${run.status}${blocked(run) ? ' blocked' : ''}` });
        g.style.setProperty('--c', color);
        g.appendChild(svgEl('path', { d, class: 'fl-line-bg' }));
        const line = svgEl('path', { d, class: 'fl-line' });
        g.appendChild(line);
        // Punta de flecha.
        const a = 8;
        g.appendChild(svgEl('path', { d: `M ${ax + a} ${ay} L ${ax} ${ay - a * 0.6} L ${ax} ${ay + a * 0.6} Z`, class: 'fl-head', transform: `rotate(${ang} ${ax} ${ay})` }));
        if (live && !reduceMotion) {
          const dot = svgEl('circle', { r: 3.5, class: 'fl-dot' });
          const mo = svgEl('animateMotion', { dur: '1.8s', repeatCount: 'indefinite', path: d, rotate: 'auto' });
          dot.appendChild(mo);
          g.appendChild(dot);
        }
        svg.appendChild(g);
        const lab = document.createElement('span');
        lab.className = `fl-label ${run.status}${vertical || K.l <= P.r ? ' v' : ''}`;
        lab.style.setProperty('--c', color);
        lab.style.left = `${lx}px`; lab.style.top = `${ly}px`;
        lab.textContent = edgeLabel(run);
        treeEl.appendChild(lab);
      }
    });
  }

  function drawAll() {
    if (panel.hidden || !data) return;
    const runsByKey = new Map(data.projects.flatMap((p) => p.runs.map((r) => [r.key, r])));
    body.querySelectorAll('.fl-tree').forEach((t) => drawTree(t, runsByKey));
  }

  // --- DOM ---------------------------------------------------------------------------------------
  const header = document.querySelector('header');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'agents-btn';
  btn.className = 'agents-btn';
  btn.title = 'Agentes trabajando ahora en cada proyecto';
  btn.setAttribute('aria-controls', 'agents-panel');
  btn.setAttribute('aria-expanded', 'false');
  btn.innerHTML = `${icon('bot')}<span>Agentes</span><span class="agents-count" id="agents-count">0</span>`;
  header.insertBefore(btn, document.getElementById('sync-all'));

  const panel = document.createElement('aside');
  panel.id = 'agents-panel';
  panel.className = 'agents-panel';
  panel.setAttribute('aria-label', 'Agentes trabajando');
  panel.hidden = true;
  panel.innerHTML = `<div class="ag-head"><div><h2>${icon('bot')} Agentes</h2><div class="ag-sub" id="ag-sub">Quién trabaja ahora y con qué modelo</div></div>
      <button type="button" class="ag-close" aria-label="Cerrar el panel">${icon('x')}</button></div>
    <div class="ag-body" id="ag-body" aria-live="polite"><div class="ag-empty">${icon('bot')}Cargando…</div></div>
    <div class="ag-legend">${LEGEND.map(([f, l]) => `<span style="--c: var(--m-${f})"><i></i>${l}</span>`).join('')}</div>`;
  document.body.appendChild(panel);
  const body = panel.querySelector('#ag-body');

  const placeTop = () => document.documentElement.style.setProperty('--ag-top', `${header.getBoundingClientRect().height}px`);
  placeTop();
  window.addEventListener('resize', placeTop);

  let seen = new Set();
  let lastSig = '';
  let data = null;
  let timer = null;

  // Orden estable de proyectos: los que trabajan arriba, cada uno en el puesto que
  // tomó al empezar (no salta porque otro haya hecho algo más reciente). Un proyecto
  // pierde su puesto solo cuando ya no trabaja nadie en él; entonces baja con los
  // terminados, que siguen el orden del servidor (actividad más reciente primero).
  const slots = new Map(); // clave del proyecto → turno en que empezó a trabajar
  let nextSlot = 0;
  function stableOrder(projects) {
    const working = (p) => p.runs.some((r) => r.status === 'running');
    const active = projects.filter(working);
    for (const k of [...slots.keys()]) if (!active.some((p) => p.key === k)) slots.delete(k);
    // Los nuevos, por la hora en que empezó lo que tienen en marcha.
    const since = (p) => Math.min(...p.runs.filter((r) => r.status === 'running').map((r) => ts(r.started_at) || 0));
    active.filter((p) => !slots.has(p.key)).sort((a, b) => since(a) - since(b)).forEach((p) => slots.set(p.key, nextSlot++));
    active.sort((a, b) => slots.get(a.key) - slots.get(b.key));
    return active.concat(projects.filter((p) => !working(p)));
  }

  function render() {
    if (!data) return;
    const projects = stableOrder(data.projects || []);
    const running = projects.reduce((n, p) => n + p.runs.filter((r) => r.status === 'running' && r.role !== 'líder').length, 0);
    const leaders = projects.reduce((n, p) => n + p.runs.filter((r) => r.status === 'running' && r.role === 'líder').length, 0);
    const count = document.getElementById('agents-count');
    count.textContent = String(running + leaders);
    btn.classList.toggle('busy', running + leaders > 0);
    btn.title = running + leaders ? `${leaders} líder(es) y ${running} agente(s) trabajando ahora` : 'Ningún agente trabajando ahora';
    if (panel.hidden) return;
    panel.querySelector('#ag-sub').textContent = running + leaders ? `${leaders} líder(es) · ${running} agente(s) trabajando` : 'Nadie trabajando ahora';

    // Solo se rehace el DOM si cambió la estructura o el estado; si no, se actualiza en su sitio
    // (así las animaciones no se reinician cada 2 s).
    const sig = JSON.stringify(projects.map((p) => [p.key, p.runs.map((r) => [r.key, r.parent_key, r.status, r.model, r.title, r.role])]));
    if (sig !== lastSig) {
      lastSig = sig;
      body.innerHTML = projects.length ? projects.map((p) => projectHtml(p, seen)).join('')
        : `<div class="ag-empty">${icon('bot')}<div>Ningún agente trabajando ahora.</div><div>Cuando Claude Code, Cursor, Grok u OpenCode trabajen en un proyecto, aquí verás cada modelo, su papel y lo que está haciendo.</div></div>`;
      seen = new Set(projects.flatMap((p) => p.runs.map((r) => r.key)));
      body.querySelectorAll('.fl-tree').forEach((t) => treeObserver.observe(t));
    }
    for (const p of projects) {
      for (const r of p.runs) {
        const card = body.querySelector(`.ag-card[data-key="${CSS.escape(r.key)}"]`);
        if (!card) continue;
        const act = card.querySelector('.ag-action');
        if (act && r.last_action && act.textContent !== r.last_action) {
          act.textContent = r.last_action;
          act.title = r.last_action;
          act.classList.remove('changed'); void act.offsetWidth; act.classList.add('changed');
          const d = describe(r);
          card.querySelector('.ag-verb').innerHTML = `${icon(d.ic)}<span>${esc(d.doing)}</span>`;
        } else if (!act && r.last_action) { lastSig = ''; }
        const meta = card.querySelector('.ag-meta');
        const n = r.actions ? `${r.actions} acción(es)` : '';
        const cnt = meta.querySelector('.ag-time + span');
        if (cnt ? cnt.textContent !== n : !!n) meta.innerHTML = `${icon('clock')}<span class="ag-time" data-time="${esc(r.key)}">${esc(timeText(r))}</span>${n ? `<span>${n}</span>` : ''}`;
      }
    }
    drawAll();
  }

  // Las flechas se vuelven a dibujar si cambia el tamaño de un diagrama (texto nuevo, ancho del panel).
  const treeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => requestAnimationFrame(drawAll)) : { observe() {} };

  // Los cronómetros avanzan cada segundo sin pedir nada al visor.
  setInterval(() => {
    if (panel.hidden || !data) return;
    const all = new Map(data.projects.flatMap((p) => p.runs.map((r) => [r.key, r])));
    body.querySelectorAll('[data-time]').forEach((el) => { const r = all.get(el.dataset.time); if (r) el.textContent = timeText(r); });
  }, 1000);

  async function load() {
    try {
      const res = await fetch('/api/agents-live');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = await res.json();
      if (data.now) skew = new Date(data.now).getTime() - Date.now();
      render();
    } catch (e) {
      if (!panel.hidden && !data) body.innerHTML = `<div class="ag-empty">${icon('triangle-alert')}No se pudo leer la actividad: ${esc(e.message)}</div>`;
    }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(async () => { await load(); schedule(); }, panel.hidden || document.hidden ? CLOSED_MS : OPEN_MS);
  }

  function setOpen(open) {
    panel.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('agents-open', open);
    try { localStorage.setItem(STORE, open ? '1' : '0'); } catch { /* sin almacenamiento */ }
    if (open) { lastSig = ''; placeTop(); load(); }
    schedule();
  }

  btn.addEventListener('click', () => setOpen(panel.hidden));
  panel.querySelector('.ag-close').addEventListener('click', () => { setOpen(false); btn.focus(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden && panel.contains(document.activeElement)) { setOpen(false); btn.focus(); } });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); schedule(); });

  let startOpen = false;
  try { startOpen = localStorage.getItem(STORE) === '1'; } catch { /* sin almacenamiento */ }
  if (new URLSearchParams(location.search).has('agentes')) startOpen = true; // enlace directo: /?agentes
  setOpen(startOpen);
  load();

  // --- Modal con el detalle de un agente -----------------------------------------------------
  // Clic (o Intro) en una tarjeta: qué hace ahora, la tarea entera, sus datos y el historial
  // de pasos (GET /api/agents-live/run). Se actualiza solo mientras el agente trabaja.
  const STATUS = { running: 'Trabajando', idle: 'En espera', done: 'Terminó', error: 'Falló', stale: 'Sin señal' };
  const clock = (sql) => { const t = ts(sql); return t ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : ''; };
  const when = (sql) => { const t = ts(sql); return t ? new Date(t).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—'; };
  const dlg = document.createElement('dialog');
  dlg.className = 'ag-modal';
  dlg.setAttribute('aria-labelledby', 'agm-title');
  document.body.appendChild(dlg);
  let detailKey = null;
  let detailTimer = null;
  let detailData = null;

  function who(x) {
    const mi = modelInfo(x.model);
    const [role] = ROLES[x.role] || [x.role || 'Agente'];
    return `<button type="button" class="agm-who" data-open="${esc(x.key)}" style="--c: var(--m-${mi.fam})"><span class="agm-dot"></span>${esc(role)} · ${esc(mi.label)}<span class="agm-who-st">${esc(STATUS[x.status] || x.status || '')}</span></button>`;
  }

  function stepHtml(st) {
    const k = actionKind(st.action);
    const done = /^(Entregó|Falló):/.test(st.action);
    const ic = done ? (st.action.startsWith('Falló') ? 'x' : 'check') : k ? k[0] : 'activity';
    return `<li class="${done ? 'agm-final' : ''}"><span class="agm-step-ic">${icon(ic)}</span><time>${esc(clock(st.at))}</time><div class="agm-step">${esc(st.action)}</div></li>`;
  }

  function detailHtml(d) {
    const r = d.run;
    const mi = modelInfo(r.model);
    const ds = describe(r);
    const now = (d.log[0] && d.log[0].action) || r.last_action || '';
    const facts = [
      ['Cliente', CLIENTS[r.client] || r.client],
      ['Modelo', r.model || 'heredado'],
      r.mode ? ['Modo', r.mode === 'write' ? 'Escritura' : 'Lectura'] : null,
      ['Proyecto', r.project_path],
      ['Empezó', when(r.started_at)],
      [r.status === 'running' ? 'Lleva' : 'Duró', r.status === 'running' ? dur(Date.now() + skew - ts(r.started_at)) : dur((ts(r.ended_at) || ts(r.updated_at)) - ts(r.started_at))],
      ['Última señal', `${when(r.updated_at)}`],
      ['Acciones', String(r.actions || 0)],
      r.session_id ? ['Sesión', r.session_id] : null,
    ].filter(Boolean);
    return `<form method="dialog" class="agm-head" style="--c: var(--m-${mi.fam})">
        <span class="ag-avatar">${esc(mi.short)}</span>
        <div class="agm-titles"><h3 id="agm-title">${esc(ds.role)} <span class="ag-model">${esc(mi.label)}</span></h3>
          <div class="agm-sub"><span class="agm-status ${esc(r.status)}">${esc(STATUS[r.status] || r.status)}</span>${esc(CLIENTS[r.client] || r.client || '')}</div></div>
        <button class="agm-x" value="close" aria-label="Cerrar">${icon('x')}</button>
      </form>
      <div class="agm-body">
        <section class="agm-now" style="--c: var(--m-${mi.fam})"><div class="agm-label">${icon(ds.ic)} ${esc(ds.doing)}</div>${now ? `<div class="agm-now-text">${esc(now)}</div>` : ''}</section>
        ${r.title ? `<section><div class="agm-label">Tarea</div><div class="agm-task">${esc(r.title)}</div></section>` : ''}
        <section><dl class="agm-facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl></section>
        ${d.parent || d.kids.length ? `<section class="agm-rel">${d.parent ? `<div><div class="agm-label">Lo lanzó</div>${who(d.parent)}</div>` : ''}${d.kids.length ? `<div><div class="agm-label">Lanzó (${d.kids.length})</div><div class="agm-kids">${d.kids.map(who).join('')}</div></div>` : ''}</section>` : ''}
        <section><div class="agm-label">Historial${d.log.length ? ` · ${d.log.length} paso(s), el más reciente arriba` : ''}</div>
          ${d.log.length ? `<ol class="agm-log">${d.log.map(stepHtml).join('')}</ol>` : '<p class="agm-empty">Sin pasos guardados: este agente empezó antes de que el panel guardara el historial.</p>'}</section>
      </div>`;
  }

  async function loadDetail() {
    if (!detailKey) return;
    try {
      const res = await fetch(`/api/agents-live/run?key=${encodeURIComponent(detailKey)}`);
      if (!res.ok) throw new Error(res.status === 404 ? 'Este agente ya no está en el registro.' : `HTTP ${res.status}`);
      const d = await res.json();
      const sig = JSON.stringify([d.run.status, d.run.updated_at, d.log.length, d.log[0], d.kids.map((k) => k.status)]);
      if (detailData && sig === detailData.sig) return;
      const scroll = dlg.querySelector('.agm-body') ? dlg.querySelector('.agm-body').scrollTop : 0;
      detailData = { sig };
      dlg.innerHTML = detailHtml(d);
      const b = dlg.querySelector('.agm-body');
      if (b) b.scrollTop = scroll;
      clearInterval(detailTimer);
      detailTimer = d.run.status === 'running' ? setInterval(loadDetail, OPEN_MS) : null;
    } catch (e) {
      dlg.innerHTML = `<form method="dialog" class="agm-head"><div class="agm-titles"><h3 id="agm-title">Agente</h3></div><button class="agm-x" value="close" aria-label="Cerrar">${icon('x')}</button></form><div class="agm-body"><p class="agm-empty">${esc(e.message)}</p></div>`;
    }
  }

  function openDetail(key) {
    detailKey = key;
    detailData = null;
    dlg.innerHTML = `<div class="agm-body"><p class="agm-empty">Cargando…</p></div>`;
    if (!dlg.open) dlg.showModal();
    loadDetail();
  }

  dlg.addEventListener('close', () => { clearInterval(detailTimer); detailTimer = null; detailKey = null; });
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) { dlg.close(); return; } // clic fuera del contenido
    const to = e.target.closest('[data-open]');
    if (to) openDetail(to.dataset.open);
  });
  body.addEventListener('click', (e) => {
    const card = e.target.closest('.ag-card[data-key]');
    if (card) openDetail(card.dataset.key);
  });
  body.addEventListener('keydown', (e) => {
    const card = e.target.closest && e.target.closest('.ag-card[data-key]');
    if (card && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openDetail(card.dataset.key); }
  });

  window.AgentsLive = { open: () => setOpen(true), close: () => setOpen(false), modelInfo, detail: openDetail };
})();
