// Componente común para mostrar reportes de actividad (Proyectos y Equipo).
(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const CLIENT = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor', opencode: 'OpenCode' };
  const fmt = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');
  const day = (key) => new Date(`${key}T12:00:00`).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  function item(r, { showUser = true, showProject = true } = {}) {
    const d = r.data || {};
    const when = r.period === 'day' ? day(String(r.key).split('@')[0]) : `Sesión · ${fmt(r.started_at)} → ${new Date(r.ended_at).toLocaleTimeString([], { timeStyle: 'short' })}`;
    const ins = (d.commits || []).reduce((n, c) => n + c.insertions, 0);
    const del = (d.commits || []).reduce((n, c) => n + c.deletions, 0);
    const chips = [
      `${d.sessions || 0} sesión(es)`,
      `${d.prompts || 0} pedido(s) a agentes`,
      `${d.filesTotal || 0} archivo(s)`,
      `${(d.commits || []).length} commit(s)${(d.commits || []).length ? ` +${ins} −${del}` : ''}`,
    ];
    return `<details class="rep">
      <summary>
        <span class="rep-who">${showUser ? `<b>${esc(r.user)}</b> · ` : ''}${showProject ? `${ic('folder')} ${esc(r.project)} · ` : ''}${esc(when)}${d.pc ? ` <span class="proj-muted">· PC ${esc(d.pc)}</span>` : ''}</span>
        <span class="rep-chips">${chips.map((c) => `<span class="lib-chip">${esc(c)}</span>`).join('')}${(d.clients || []).map((c) => `<span class="lib-tag">${esc(CLIENT[c] || c)}</span>`).join('')}</span>
      </summary>
      <div class="rep-body">
        ${d.summary && d.summary.length ? `<div><h5>Resumen</h5><ul>${d.summary.map((x) => `<li>${esc(x)}</li>`).join('')}</ul><p class="proj-muted">Escrito por el modelo local en el PC de la persona.</p></div>` : ''}
        ${(d.commits || []).length ? `<div><h5>Commits</h5><ul>${d.commits.map((c) => `<li><code>${esc(c.hash)}</code> ${esc(c.subject)} <span class="proj-muted">${esc(c.repo)} · ${c.files} archivo(s) +${c.insertions} −${c.deletions}</span></li>`).join('')}</ul></div>` : ''}
        ${(d.files || []).length ? `<div><h5>Archivos modificados por los agentes (${d.filesTotal})</h5><ul class="rep-files">${d.files.map((f) => `<li><code>${esc(f.path)}</code>${f.edits > 1 ? ` <span class="proj-muted">×${f.edits}</span>` : ''}</li>`).join('')}</ul></div>` : ''}
        ${d.commands && d.commands.total ? `<div><h5>Comandos (${d.commands.total})</h5><div class="team-access">${Object.entries(d.commands.byKind).sort((a, b) => b[1] - a[1]).map(([k, n]) => `<span class="lib-chip">${esc(k)} ×${n}</span>`).join('')}</div><p class="proj-muted">Solo el tipo de comando: nunca sus argumentos.</p></div>` : ''}
        ${(d.facts || []).length ? `<div><h5>Hechos</h5><ul>${d.facts.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
        <p class="proj-muted">Actualizado: ${esc(fmt(`${String(r.updated_at).replace(' ', 'T')}Z`))}</p>
      </div>
    </details>`;
  }

  function render(rows, opts = {}) {
    if (!rows.length) return `<p class="lib-hint">${esc(opts.empty || 'Todavía no hay reportes.')}</p>`;
    return `<div class="rep-list">${rows.map((r) => item(r, opts)).join('')}</div>`;
  }

  // Desde hace N días (null = todo), para el filtro de periodo.
  function sinceDays(n) {
    if (!n) return null;
    return new Date(Date.now() - Number(n) * 86400000).toISOString();
  }

  window.AgentsReports = { render, sinceDays };
})();
