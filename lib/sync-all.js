// Sincronizar todo de una vez (botón de la parte superior de la vista y
// `node bin/team.js sync-all`): equipo, documentos de los agentes de cada
// proyecto del equipo y reparto de la biblioteca a los clientes de este PC.
// Un paso que falla no detiene los demás: se informa al final.
async function syncAll(opts = {}) {
  const team = require('./team');
  const library = require('./library');
  const out = { team: null, docs: [], library: null, errors: [] };

  if (team.readConfig()) {
    // 1. Equipo: biblioteca, proyectos, hechos y notas, carpetas, reportes.
    try { out.team = await team.sync(opts); } catch (e) { out.errors.push(`Equipo: ${e.message}`); }

    // 2. Documentos de los agentes (.ai/) de cada proyecto del equipo que los comparte.
    if (out.team) {
      const docs = require('./docs');
      const { openDb, listTags } = require('./db');
      const tags = listTags(openDb()).map((t) => t.tag);
      for (const p of team.readState().projects || []) {
        const tag = tags.find((t) => t.toLowerCase() === p.name.toLowerCase());
        if (!tag) continue; // todavía no está en este PC
        const share = team.shareOf(p);
        if (!share.docs && team.readConfig().role !== 'admin') continue;
        try {
          const r = await docs.sync(tag, opts);
          out.docs.push({ project: p.name, pushed: r.pushed, pulled: r.pulled, deleted: r.deleted, conflicts: r.conflicts.length });
        } catch (e) { out.errors.push(`Documentos de «${p.name}»: ${e.message}`); }
      }
    }
  }

  // 3. Biblioteca: crear o actualizar los enlaces y archivos en cada cliente.
  try {
    const rep = library.sync(opts);
    out.library = {
      changed: rep.filter((r) => ['create', 'update', 'remove'].includes(r.status)).length,
      conflicts: rep.filter((r) => r.status === 'conflict').map((r) => `${r.name}: ${r.detail}`),
    };
  } catch (e) { out.errors.push(`Biblioteca: ${e.message}`); }

  out.summary = summarize(out);
  return out;
}

// Una línea por lo que cambió; si no cambió nada, se dice.
function summarize(out) {
  const lines = [];
  const t = out.team;
  if (t) {
    const up = t.pushed.items + t.pushed.notes;
    const down = t.pulled.items + t.pulled.notes;
    if (up) lines.push(`Subido al equipo: ${t.pushed.items} de biblioteca, ${t.pushed.notes} hecho(s)/nota(s)`);
    if (down) lines.push(`Recibido del equipo: ${t.pulled.items} de biblioteca, ${t.pulled.notes} hecho(s)/nota(s)`);
    if (t.reports) lines.push(`${t.reports} reporte(s) de actividad enviados`);
    for (const m of (t.codeTools && t.codeTools.missing) || []) lines.push(`Falta ${m.name} en este PC (para el grafo y el índice de los repos): ${m.install.filter((l) => !l.startsWith('#')).map((l) => l.split('#')[0].trim()).join(' && ')}`);
    for (const f of t.instructions || []) lines.push(`Instrucciones del equipo añadidas a ${f.replace(require('os').homedir(), '~')}`);
    for (const k of t.restored || []) lines.push(`${k}: lo publicó el administrador; tu copia volvió a la del equipo`);
    if (t.myItems && (t.myItems.pushed || t.myItems.pulled)) lines.push(`Tus skills y agentes de proyecto: ${t.myItems.pushed} subido(s), ${t.myItems.pulled} recibido(s) de tus otros PCs`);
    for (const k of (t.myItems && t.myItems.conflicts) || []) lines.push(`Conflicto en tu ${k}: lo cambiaste aquí y en otro PC; resuélvelo en el proyecto → Skills y agentes`);
    for (const c of t.conflicts) lines.push(`Conflicto en ${c}: resuélvelo en Equipos`);
    for (const x of t.discovered || []) lines.push(`«${x.project}» ya estaba en este PC: se usa ${x.folder}${x.missing.length ? ` (falta clonar ahí: ${x.missing.join(', ')})` : ''}`);
    for (const x of t.newRequired || []) lines.push(`Repo requerido nuevo en «${x.project}»: clona ${x.slug}`);
    const fresh = new Set((t.newRequired || []).map((x) => `${x.project}/${x.slug}`));
    for (const x of t.missingRequired || []) if (!fresh.has(`${x.project}/${x.slug}`)) lines.push(`Falta clonar ${x.slug} en «${x.project}»: ${x.clone}`);
  }
  for (const d of out.docs) {
    if (d.pushed || d.pulled || d.deleted) lines.push(`Documentos de «${d.project}»: ${d.pushed} subido(s), ${d.pulled} recibido(s)${d.deleted ? `, ${d.deleted} borrado(s)` : ''}`);
    if (d.conflicts) lines.push(`Documentos de «${d.project}»: ${d.conflicts} conflicto(s), resuélvelos en el explorador`);
  }
  if (out.library && out.library.changed) lines.push(`Biblioteca repartida a tus agentes: ${out.library.changed} cambio(s)`);
  for (const c of (out.library && out.library.conflicts) || []) lines.push(c);
  lines.push(...out.errors);
  return lines.length ? lines : ['Todo estaba al día.'];
}

module.exports = { syncAll, summarize };
