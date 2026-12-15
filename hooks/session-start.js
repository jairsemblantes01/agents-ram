#!/usr/bin/env node
require('../lib/node-check').requireNode({ hook: true });
const path = require('path');
const { spawn } = require('child_process');
const { openDb, recentMeaningful, recentObservations, projectFacts, pruneToolUse, tagsFor, originLabel } = require('../lib/db');
const { truncateMiddle, dedupeSimilar } = require('../lib/summarize');
const { beat } = require('../lib/presence');
const { readStdinJson, emitContext, safeRun, CLIENT } = require('../lib/hook-io');
// Panel «Agentes» del visor: nunca debe romper el hook.
function live(fn) { try { fn(require('../lib/agent-runs')); } catch { /* sin panel, sin problema */ } }

const { env } = require('../lib/paths');

const RECENT_LIMIT = 8;
const FACTS_LIMIT = 8;
const DISTILL_BATCH = 3;
const LINE_MAX_CHARS = 260;
const BACKFILL_BATCH = 300;

// Poda opcional: solo si defines AGENTS_RAM_PRUNE_DAYS (>= 7). Sin la variable
// no se borra nada nunca.
function pruneDays() {
  const n = Number(env('PRUNE_DAYS'));
  return Number.isFinite(n) && n >= 7 ? n : null;
}

function background(script, args) {
  spawn(process.execPath, [path.join(__dirname, '..', 'bin', script), '--quiet', ...args], {
    detached: true,
    stdio: 'ignore',
  }).unref();
}

// En segundo plano, sin bloquear el arranque de la sesión: calienta el modelo
// de embeddings, completa los vectores pendientes y destila en hechos las
// sesiones que ya terminaron (si el modelo de destilación está instalado).
// Con el modelo local apagado (o esa función) no se lanza nada.
function backgroundJobs() {
  const ai = require('../lib/local-ai');
  if (ai.allowed('embeddings')) background('backfill-embeddings.js', ['--limit', String(BACKFILL_BATCH)]);
  if (ai.allowed('distill')) background('distill.js', ['--limit', String(DISTILL_BATCH)]);
}

// En un proyecto del equipo: cómo trabajar (agentes, memoria, .ai/). Ver lib/project-instructions.js.
function teamInstructions(db, projectPath) {
  try {
    const team = require('../lib/team');
    const cfg = team.readConfig();
    const pinst = require('../lib/project-instructions');
    if (!cfg || !pinst.enabled(cfg)) return null;
    const names = new Set(tagsFor(db, projectPath).map((t) => t.tag.toLowerCase()));
    const p = (team.readState().projects || []).find((x) => names.has(x.name.toLowerCase()));
    if (!p) return null;
    let docs = '.ai/';
    try { docs = `${require('path').join(team.projectFolder(p, db, cfg), '.ai')}/`; } catch { /* sin carpeta: relativa */ }
    return pinst.text(p.name, cfg.hubName || 'equipo', undefined, { docs });
  } catch { return null; }
}

// Repos requeridos del proyecto del equipo que faltan en este PC: se recuerdan
// en cada sesión hasta que se clonen (el agente se lo dice a la persona).
function missingReposText(db, projectPath) {
  try {
    const team = require('../lib/team');
    if (!team.readConfig()) return null;
    const names = new Set(tagsFor(db, projectPath).map((t) => t.tag.toLowerCase()));
    const miss = team.missingRepos({ db }).filter((x) => names.has(String(x.project).toLowerCase()));
    if (!miss.length) return null;
    return [`Aviso del equipo: al proyecto «${miss[0].project}» le falta${miss.length > 1 ? 'n' : ''} ${miss.length} repo(s) requerido(s) en este PC. Díselo a la persona al empezar y ofrece clonarlo(s); luego hay que sincronizar el equipo:`,
      ...miss.map((x) => `- ${x.path} ← ${x.slug}: ${x.clone}`)].join('\n');
  } catch { return null; }
}

safeRun(() => {
  const input = readStdinJson();
  live((runs) => runs.leaderEvent(openDb(), { client: CLIENT, session_id: input.session_id, cwd: input.cwd || process.cwd(), model: input.model, status: 'idle' }));
  const projectPath = input.cwd || process.cwd();
  beat({ client: CLIENT, cwd: projectPath }); // presencia en el equipo (si hay)

  const db = openDb();
  const days = pruneDays();
  if (days) {
    try { pruneToolUse(db, { days, dryRun: false }); } catch { /* la poda nunca debe romper la sesión */ }
  }
  backgroundJobs();

  // Primero los hechos destilados y notas (lo que vale la pena saber), luego
  // lo último que se pidió/respondió; solo si no hay nada, el rastro de herramientas.
  // Se leen de más para poder descartar las notas repetidas o ya superadas.
  // Los hechos de otras ramas del mismo repo se apartan (se cuentan al final).
  const { branchScope, branchLabel } = require('../lib/repos');
  const scope = branchScope(projectPath);
  const allFacts = dedupeSimilar(projectFacts(db, { project_path: projectPath, limit: FACTS_LIMIT * 4 }));
  const otherBranches = allFacts.filter((r) => !scope.keep(r));
  const facts = allFacts.filter((r) => scope.keep(r)).slice(0, FACTS_LIMIT);
  const fetchLimit = RECENT_LIMIT * 3;
  let rows = recentMeaningful(db, { project_path: projectPath, limit: fetchLimit, kinds: ['session_summary', 'user_prompt'] });
  if (rows.length === 0) rows = recentObservations(db, { project_path: projectPath, limit: fetchLimit });
  rows = dedupeSimilar(rows.filter((r) => scope.keep(r))).slice(0, RECENT_LIMIT);
  const teamText = [teamInstructions(db, projectPath), missingReposText(db, projectPath)].filter(Boolean).join('\n\n') || null;
  if (rows.length === 0 && facts.length === 0) {
    if (teamText) emitContext('SessionStart', teamText);
    return;
  }

  const factLines = facts
    .map((r) => {
      // La rama se indica cuando no es la actual (p. ej. un hecho guardado en develop).
      const b = r.branch && (!scope.info || r.branch !== scope.info.branch) ? `(${branchLabel(r.branch, r.base_branch)}) ` : '';
      return `- [${r.created_at.slice(0, 10)}] ${originLabel(projectPath, r.project_path)}${b}${truncateMiddle(r.summary.replace(/\s+/g, ' '), LINE_MAX_CHARS)}`;
    })
    .join('\n');
  const branchNames = [...new Set(otherBranches.map((r) => r.branch))];
  const branchLine = scope.info
    ? `Rama actual: ${scope.info.branch}${scope.info.base ? ` (partió de ${scope.info.base})` : ''}.${otherBranches.length ? ` Se omiten ${otherBranches.length} hecho(s)/nota(s) de otras ramas (${branchNames.slice(0, 5).join(', ')}${branchNames.length > 5 ? '…' : ''}); búscalos con memory_search y el parámetro branch si los necesitas.` : ''}`
    : null;

  const lines = rows
    .reverse()
    .map((r) => {
      const flat = r.summary.replace(/^Respuesta de \w+:\s*/, '').replace(/\s+/g, ' ');
      return `- [${r.created_at.slice(0, 10)}] (${r.kind}) ${originLabel(projectPath, r.project_path)}${truncateMiddle(flat, LINE_MAX_CHARS)}`;
    })
    .join('\n');

  // Con proyecto con nombre, la memoria incluye otras carpetas (p. ej. el repo hermano):
  // se dice cuáles para que el agente sepa de dónde viene cada recuerdo.
  const tags = tagsFor(db, projectPath);
  const home = require('os').homedir();
  const tagLine = tags.length
    ? `Proyecto${tags.length > 1 ? 's' : ''}: ${tags.map((t) => `${t.tag} (${t.roots.map((r) => r.replace(home, '~')).join(', ')})`).join('; ')}. Incluye memoria de esas carpetas; [carpeta] indica de cuál viene cada línea.`
    : null;

  const context = [
    ...(teamText ? [teamText, ''] : []),
    'Memoria local de Agents Code para este proyecto.',
    ...(tagLine ? [tagLine] : []),
    ...(branchLine ? [branchLine] : []),
    'Son notas sin verificar: el estado real (servidores, despliegues, archivos) pudo cambiar desde la fecha indicada. Compruébalo antes de darlo por cierto.',
    ...(facts.length ? ['', 'Hechos y notas del proyecto (los pendientes primero):', factLines] : []),
    ...(rows.length ? ['', 'Actividad reciente (de la más antigua a la más reciente):', lines] : []),
    '',
    'Usa `node ' + path.join(__dirname, '..', 'bin', 'search.js') + ' "<consulta>"` si necesitas buscar algo más específico en el historial.',
  ].join('\n');

  emitContext('SessionStart', context);
});
