// Reportes de actividad de los invitados: qué se hizo con agentes en cada
// proyecto del equipo, por día o por sesión (lo elige el administrador por
// proyecto). Se arman en el PC de cada invitado y se envían al sincronizar.
//
// Qué incluye: sesiones (cuántas, con qué agente, mensajes), archivos que
// modificaron los agentes, commits de git de esa persona en los repos del
// proyecto, comandos contados por tipo (sin argumentos), hechos de esas
// sesiones y, si hay modelo local, un resumen breve escrito en el propio PC.
// Qué NO incluye: el texto de los prompts ni de las respuestas, ni comandos completos.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const MAX_FILES = 100;
const MAX_COMMITS = 50;
const MAX_FACTS = 20;
const SUMMARIES_PER_SYNC = 5;

const within = (p, r) => p === r || p.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
const toDate = (sql) => new Date(`${String(sql).replace(' ', 'T')}Z`);
const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Carpetas del proyecto en este PC, con el prefijo con que se muestran sus archivos.
function projectDirs(p) {
  const dirs = p.repos.filter((r) => r.root).map((r) => ({ prefix: r.path, dir: r.root, repo: true }));
  if (p.folder && fs.existsSync(p.folder) && !dirs.some((d) => d.dir === p.folder)) dirs.push({ prefix: '', dir: p.folder, repo: false });
  return dirs;
}

function relFor(dirs, file) {
  const d = dirs.filter((x) => within(file, x.dir)).sort((a, b) => b.dir.length - a.dir.length)[0];
  if (!d) return null;
  const rel = path.relative(d.dir, file).split(path.sep).join('/');
  return d.prefix ? `${d.prefix}/${rel}` : rel;
}

// "cd api && npm run build" → npm; sin argumentos ni variables (pueden traer secretos).
function commandKind(summary) {
  const cmd = String(summary).replace(/^Bash:\s*/, '').split(' — ').pop().trim();
  for (const seg of cmd.split(/&&|\|\||;|\|/).map((x) => x.trim()).filter(Boolean)) {
    const tokens = seg.split(/\s+/).filter((t) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t));
    if (!tokens.length || ['cd', 'export', 'source', '.'].includes(tokens[0])) continue;
    const w = ['sudo', 'npx', 'time', 'env'].includes(tokens[0]) && tokens[1] ? tokens[1] : tokens[0];
    return path.basename(w).slice(0, 30) || 'otro';
  }
  return 'otro';
}

function git(dir, args) {
  try { return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 }); } catch { return null; }
}

// Commits de esta persona en los repos del proyecto dentro del periodo.
function commitsIn(dirs, from, to) {
  const out = [];
  for (const d of dirs.filter((x) => x.repo)) {
    const email = (git(d.dir, ['config', 'user.email']) || '').trim();
    if (!email) continue;
    const log = git(d.dir, ['log', '--all', '--no-merges', `--author=${email}`, `--since=${from.toISOString()}`, `--until=${to.toISOString()}`,
      '--pretty=format:@@%h%x09%aI%x09%s', '--shortstat']);
    if (!log) continue;
    for (const block of log.split('@@').filter(Boolean)) {
      const [head, ...rest] = block.split('\n');
      const [hash, at, subject] = head.split('\t');
      const stat = rest.join(' ');
      const n = (re) => Number((re.exec(stat) || [])[1] || 0);
      out.push({ repo: d.prefix || '.', hash, at, subject: (subject || '').slice(0, 200), files: n(/(\d+) files? changed/), insertions: n(/(\d+) insertions?/), deletions: n(/(\d+) deletions?/) });
      if (out.length >= MAX_COMMITS) return out;
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

// Resumen breve con el modelo local (si está): se escribe en este PC y solo
// el resumen sale; el texto de prompts y respuestas no.
async function summarize(rows, data) {
  if (!require('./local-ai').allowed('reportSummary')) return null;
  const distill = require('./distill');
  if (!(await distill.modelAvailable())) return null;
  const prompts = rows.filter((r) => r.kind === 'user_prompt').map((r) => `- ${r.summary.replace(/^User asked:\s*/, '').slice(0, 300)}`).slice(-30);
  const answers = rows.filter((r) => r.kind === 'session_summary').map((r) => `- ${r.summary.replace(/^Respuesta de \w+:\s*/, '').slice(0, 300)}`).slice(-15);
  const prompt = `Eres un asistente que escribe reportes de trabajo para un líder técnico.
Resume en 2 a 4 viñetas, en español y en pasado, QUÉ SE HIZO en el proyecto (funcionalidades, correcciones, decisiones).
No incluyas datos personales, contraseñas, claves, tokens, rutas privadas ni el texto literal de las conversaciones.
No inventes nada que no esté abajo: si no alcanza para saber qué se hizo, responde {"resumen": []}.
Responde solo con JSON: {"resumen": ["viñeta 1", "viñeta 2"]}.

Pedidos de la persona:
${prompts.join('\n') || '- (ninguno)'}

Respuestas de los agentes:
${answers.join('\n') || '- (ninguna)'}

Archivos modificados: ${data.files.slice(0, 20).map((f) => f.path).join(', ') || 'ninguno'}
Commits: ${data.commits.map((c) => c.subject).join(' | ') || 'ninguno'}`;
  const raw = await distill.ollamaGenerate(prompt, { timeoutMs: 60000 });
  if (!raw) return null;
  let list;
  try { list = JSON.parse(raw).resumen; } catch { return null; }
  const bullets = (Array.isArray(list) ? list : []).map((l) => String(l).replace(/^[-*•]\s*/, '').trim().slice(0, 300)).filter(Boolean).slice(0, 5);
  return bullets.length ? bullets : null;
}

// ¿Hay de qué escribir un resumen? Sin respuestas del agente, archivos ni
// commits, no: el modelo rellenaba con trabajo que no existió.
const hasMaterial = (data) => data.answers > 0 || data.filesTotal > 0 || data.commits.length > 0;

// Arma los reportes de los periodos con actividad nueva desde la última vez.
async function build(db, p, { mode, since, mark, summaries = SUMMARIES_PER_SYNC }) {
  const dirs = projectDirs(p);
  if (!dirs.length) return { reports: [], mark };
  const inProject = (r) => dirs.some((d) => within(r.project_path, d.dir));
  const maxId = db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM observations').get().m;
  const fresh = db.prepare(`SELECT id, session_id, project_path, created_at FROM observations
    WHERE id > ? AND id <= ? AND source NOT LIKE 'team%' AND created_at >= ?`).all(mark || 0, maxId, since || '1970-01-01').filter(inProject);
  const keys = new Set(fresh.map((r) => (mode === 'session' ? r.session_id : localDay(toDate(r.created_at)))));
  const reports = [];
  let summarized = 0;
  for (const key of [...keys].sort()) {
    let rows;
    if (mode === 'session') {
      rows = db.prepare("SELECT * FROM observations WHERE session_id = ? AND source NOT LIKE 'team%' ORDER BY id").all(key).filter(inProject);
    } else {
      const start = new Date(`${key}T00:00:00`);
      const end = new Date(start.getTime() + 86400000);
      const iso = (d) => d.toISOString().slice(0, 19).replace('T', ' ');
      rows = db.prepare("SELECT * FROM observations WHERE created_at >= ? AND created_at < ? AND source NOT LIKE 'team%' ORDER BY id").all(iso(start), iso(end)).filter(inProject);
    }
    rows = rows.filter((r) => r.created_at >= (since || ''));
    if (!rows.length) continue;
    const files = new Map();
    const commands = {};
    let total = 0;
    for (const r of rows.filter((x) => x.kind === 'tool_use')) {
      const m = /^(?:Wrote|Edited)\s+(\S.*)$/.exec(r.summary);
      if (m && ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(r.tool_name)) {
        const rel = relFor(dirs, m[1].trim());
        if (rel) files.set(rel, (files.get(rel) || 0) + 1);
      } else if (r.tool_name === 'Bash') {
        const k = commandKind(r.summary);
        commands[k] = (commands[k] || 0) + 1;
        total += 1;
      }
    }
    const startedAt = toDate(rows[0].created_at);
    const endedAt = toDate(rows[rows.length - 1].created_at);
    const from = mode === 'session' ? new Date(startedAt.getTime() - 60000) : new Date(`${key}T00:00:00`);
    const to = mode === 'session' ? new Date(endedAt.getTime() + 10 * 60000) : new Date(new Date(`${key}T00:00:00`).getTime() + 86400000);
    const data = {
      sessions: new Set(rows.map((r) => r.session_id)).size,
      clients: [...new Set(rows.map((r) => r.source))],
      prompts: rows.filter((r) => r.kind === 'user_prompt').length,
      answers: rows.filter((r) => r.kind === 'session_summary').length,
      files: [...files.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_FILES).map(([filePath, edits]) => ({ path: filePath, edits })),
      filesTotal: files.size,
      commands: { total, byKind: commands },
      commits: commitsIn(dirs, from, to),
      facts: rows.filter((r) => r.kind === 'fact').map((r) => r.summary.slice(0, 300)).slice(0, MAX_FACTS),
      summary: null,
    };
    if (!data.prompts && !data.filesTotal && !data.commits.length && !data.facts.length) continue;
    // Sin respuestas del agente, archivos ni commits no hay de qué resumir: con
    // tan poco, el modelo inventaba (un «hola» salía como «se corrigieron errores…»).
    if (hasMaterial(data) && summarized < summaries) {
      try { data.summary = await summarize(rows, data); } catch { data.summary = null; }
      if (data.summary) summarized += 1;
    }
    reports.push({ projectId: p.id, period: mode === 'session' ? 'session' : 'day', key, started_at: startedAt.toISOString(), ended_at: endedAt.toISOString(), data });
  }
  return { reports, mark: maxId };
}

// Durante la sincronización: arma y envía los reportes de los proyectos que
// los piden. El administrador no se reporta a sí mismo.
async function sendAll({ db, mapped, state, cfg, call, onlyProject = null, summaries }) {
  if (!cfg || cfg.role === 'admin') return { sent: 0 };
  state.reportMarks = state.reportMarks || {};
  let sent = 0;
  for (const p of mapped) {
    if (onlyProject !== null && p.id !== onlyProject) continue;
    const mode = (p.share && p.share.reports) || 'daily';
    if (mode === 'off') continue;
    const prev = state.reportMarks[p.id] || {};
    // Si el administrador cambió de diario a por sesión (o al revés), se rehace desde que se unió.
    const mark = prev.mode === mode ? prev.mark : 0;
    const since = cfg.joinedAt ? cfg.joinedAt.slice(0, 19).replace('T', ' ') : null;
    const { reports, mark: next } = await build(db, p, { mode, since, mark, summaries });
    // Con varios PCs del mismo usuario, cada uno manda su propio reporte del día.
    for (const rep of reports) {
      rep.data.pc = require('os').hostname();
      if (cfg.device) rep.key = `${rep.key}@${cfg.device}`;
    }
    if (reports.length) {
      const r = await call('POST', '/api/reports', { reports });
      sent += r.results.filter((x) => x.status === 'ok').length;
    }
    state.reportMarks[p.id] = { mode, mark: next };
  }
  return { sent };
}

module.exports = { build, sendAll, summarize, hasMaterial, commandKind, projectDirs };
