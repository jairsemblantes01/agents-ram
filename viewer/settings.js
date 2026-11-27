// Ajustes (menú ⋯): por ahora, el modelo local (Ollama), que es opcional y se
// apaga entero o por función. Mismo archivo que usan hooks y comandos
// (lib/local-ai.js), así que el cambio vale para todo este PC al instante.
(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const body = document.getElementById('settings-body');
  const INFO = {
    embeddings: { size: '~275 MB, liviano', what: 'Encuentra recuerdos por significado («login» también trae «autenticación»). Sin ella, la búsqueda es por palabras.' },
    distill: { size: '~4.7 GB, pesado', what: 'Al terminar cada sesión, resume lo importante en unos pocos hechos que pesan más al recordar. Es lo que más CPU o GPU usa.' },
    reportSummary: { size: 'mismo modelo de los hechos', what: 'Escribe 2 a 4 líneas de resumen en los reportes de actividad del equipo.' },
  };

  async function api(method, payload) {
    const r = await fetch('/api/local-ai', { method, headers: payload ? { 'Content-Type': 'application/json' } : {}, body: payload ? JSON.stringify(payload) : undefined });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
    return data;
  }

  function render(st, note = '') {
    const { effective, saved, forced, detected: d, labels } = st;
    const master = effective.enabled;
    const status = !master ? `${ic('circle')} Apagado en este PC: no se contacta a Ollama.`
      : d.running ? `${ic('circle-check', 'ok')} Ollama responde en <code>${esc(d.url)}</code>.`
        : `${ic('triangle-alert')} Ollama no está o no responde en <code>${esc(d.url)}</code>: todo funciona con búsqueda por palabras. Si este PC no lo va a usar, apágalo.`;
    const model = { embeddings: d.models.embeddings, distill: d.models.distill, reportSummary: d.models.distill };
    const installed = { embeddings: d.installed.embeddings, distill: d.installed.distill, reportSummary: d.installed.distill };
    body.innerHTML = `<h2>${ic('settings')} Ajustes</h2>
      <div class="team-card">
        <h3>${ic('cpu')} Modelo local (Ollama) · opcional</h3>
        <p class="lib-hint">Agents Code puede usar un modelo de IA que corre en este PC para buscar mejor y resumir. No todos los PC pueden correrlo, y sin él todo sigue funcionando: búsqueda por palabras, sin hechos destilados ni resúmenes. Nada sale del PC en ningún caso.</p>
        <label class="set-switch"><input type="checkbox" id="ai-enabled" ${saved.enabled ? 'checked' : ''} ${forced.enabled ? 'disabled' : ''}>
          <span><b>Usar el modelo local en este PC</b>${forced.enabled ? ` <span class="proj-muted">(lo apaga ${esc(forced.enabled)})</span>` : ''}</span></label>
        <p class="set-status">${status}</p>
        <div class="set-features ${master ? '' : 'off'}">
          ${Object.keys(INFO).map((f) => {
    const on = master && effective[f];
    const state = !master ? '' : forced[f] ? `<span class="lib-chip">apagado por ${esc(forced[f])}</span>`
      : !effective[f] ? '<span class="lib-chip">apagado</span>'
        : !d.running ? '<span class="lib-chip pending">sin Ollama</span>'
          : installed[f] ? '<span class="lib-chip ok">listo</span>'
            : `<span class="lib-chip pending">falta: <code>ollama pull ${esc(model[f])}</code></span>`;
    return `<label class="set-feature"><input type="checkbox" class="ai-feature" value="${f}" ${saved[f] ? 'checked' : ''} ${!master || forced[f] ? 'disabled' : ''}>
              <span><b>${esc(labels[f])}</b> <span class="proj-muted">· ${esc(model[f])}, ${INFO[f].size}</span> ${on || !master ? state : state}
              <span class="proj-muted set-what">${INFO[f].what}</span></span></label>`;
  }).join('')}
        </div>
        <p class="lib-hint">En la terminal: <code>node bin/local-ai.js</code> (estado), <code>off</code> / <code>on</code>, o por función: <code>off hechos</code>, <code>on busqueda</code>, <code>off resumen</code>. Al instalar en un PC que no puede correrlo: <code>node bin/install.js --no-local-ai</code>.</p>
        <p class="lib-msg ${note ? 'good' : ''}" id="ai-msg">${esc(note)}</p>
      </div>`;
    document.getElementById('ai-enabled').addEventListener('change', (e) => change({ enabled: e.target.checked }, e.target.checked ? 'Modelo local encendido.' : 'Modelo local apagado: ya no se contacta a Ollama.'));
    body.querySelectorAll('.ai-feature').forEach((cb) => cb.addEventListener('change', () => change({ [cb.value]: cb.checked }, `${labels[cb.value]}: ${cb.checked ? 'encendida' : 'apagada'}.`)));
  }

  async function change(patch, note) {
    body.querySelectorAll('input').forEach((i) => { i.disabled = true; });
    try { render(await api('PUT', patch), `${note} Vale para todos los agentes de este PC desde ya.`); } catch (e) {
      const m = document.getElementById('ai-msg');
      if (m) { m.textContent = e.message; m.className = 'lib-msg bad'; }
    }
  }

  async function show() {
    try { render(await api('GET')); } catch (e) { body.innerHTML = `<p class="lib-msg bad">${esc(e.message)}</p>`; }
  }

  document.querySelectorAll('[data-view="settings-view"]').forEach((t) => t.addEventListener('click', show));
})();
