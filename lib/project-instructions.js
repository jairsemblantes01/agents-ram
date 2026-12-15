// Instrucciones del equipo para los agentes en cada proyecto: usar los agentes y
// skills de Agents Code y documentar en su memoria.
//
// Dos vías:
//   1. Si un repo (o la carpeta del proyecto) ya tiene CLAUDE.md o AGENTS.md (el
//      que leen Codex, Cursor y OpenCode), se le añade una sección delimitada por
//      marcadores; el resto del archivo no se toca. Se actualiza al sincronizar y
//      se quita al desconectar el PC del equipo.
//   2. Al iniciar cada sesión en un proyecto del equipo, el hook inyecta el mismo
//      texto (sirve también en repos sin CLAUDE.md, sin crearles archivos).
// Se apaga con AGENTS_RAM_PROJECT_INSTRUCTIONS=0 o `node bin/team.js instructions off`.
const fs = require('fs');
const path = require('path');
const { env } = require('./paths');

const START = '<!-- agents-code:start · lo mantiene Agents Code; se actualiza solo, no edites dentro -->';
const END = '<!-- agents-code:end -->';
const FILES = ['CLAUDE.md', 'AGENTS.md'];
const FLOW_AGENTS = ['software-analyst', 'software-architect', 'software-developer', 'code-reviewer', 'software-qa'];

function enabled(cfg) {
  if (env('PROJECT_INSTRUCTIONS') === '0') return false;
  return !(cfg && cfg.projectInstructions === false);
}

// Skills y agentes disponibles en este PC (biblioteca del equipo y la personal).
function available() {
  const out = { skills: new Set(), agents: new Set() };
  try {
    const library = require('./library');
    for (const src of [library.listLibrary({ source: 'team' }), library.listLibrary()]) {
      for (const k of ['skills', 'agents']) for (const it of src[k] || []) out[k].add(it.name);
    }
  } catch { /* sin biblioteca */ }
  return out;
}

// El texto, con solo lo que existe de verdad en la biblioteca.
// `docs`: dónde van los documentos de trabajo, visto desde quien lo lee (`.ai/` en la
// carpeta del proyecto, `../.ai/` en un repo dentro de ella, o una ruta absoluta al
// iniciar sesión). Los documentos van en la carpeta del proyecto, nunca dentro de un repo.
function text(projectName, hubName, avail = available(), { docs = '.ai/' } = {}) {
  const flow = FLOW_AGENTS.filter((a) => avail.agents.has(a));
  const lines = [
    `## Agents Code · proyecto «${projectName}» del equipo «${hubName}»`,
    '',
    'Al trabajar en este proyecto:',
  ];
  if (avail.skills.has('orquestador-desarrollo')) {
    lines.push(`- Para implementar funcionalidades o corregir defectos que no sean triviales, usa la skill \`orquestador-desarrollo\`${flow.length ? ` y sus subagentes (${flow.map((a) => `\`${a}\``).join(', ')})` : ''}: especificación, diseño, implementación, revisión independiente y QA. No te saltes la revisión ni las pruebas.`);
  } else if (flow.length) {
    lines.push(`- Delega en los subagentes del equipo según la fase: ${flow.map((a) => `\`${a}\``).join(', ')}. Después de implementar, pide siempre una revisión independiente${flow.includes('code-reviewer') ? ' (`code-reviewer`)' : ''}.`);
  }
  lines.push(
    '- Antes de pedirle contexto a la persona, búscalo en la memoria compartida con `memory_search` (MCP `agents-ram`): puede haber decisiones o notas de otras sesiones y de compañeros.',
    '- Guarda con `memory_save` las decisiones, convenciones, hallazgos y pendientes que otra sesión o un compañero necesiten. Sin secretos ni datos personales.',
    `- Deja los documentos de trabajo (especificaciones, planes, revisiones, QA, decisiones, notas) en \`${docs}\`: la carpeta \`.ai/\` de la carpeta del proyecto, la que contiene los repos y no está bajo git. Nunca crees \`.ai/\` dentro de un repo (salvo que el proyecto sea un solo repo sin carpeta que lo contenga: entonces en su raíz). Dentro, por tipo: \`specs/\`, \`plans/\`, \`reviews/\`, \`qa/\`, \`decisions/\`, \`notes/\`; lo que es de un solo repo va en una subcarpeta con su nombre (\`specs/api/\`, \`decisions/app/\`) y lo que afecta a varios, directo en el tipo. Se comparten con el equipo al sincronizar.`,
  );
  if (avail.skills.has('herramientas-del-equipo')) lines.push('- Sigue la skill `herramientas-del-equipo` (GitHub CLI, graphify y codebase-memory-mcp) antes de leer código a ciegas.');
  return lines.join('\n');
}

const block = (body) => `${START}\n${body}\n${END}`;
const BLOCK_RE = new RegExp(`\\n*${START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n*`);

// Pone (o actualiza) la sección en un archivo existente. Devuelve si cambió.
function upsert(file, body) {
  const cur = fs.readFileSync(file, 'utf-8');
  const want = block(body);
  const next = BLOCK_RE.test(cur)
    ? cur.replace(BLOCK_RE, `\n\n${want}\n`).replace(/^\n+/, '')
    : `${cur.replace(/\s*$/, '')}\n\n${want}\n`;
  if (next === cur) return false;
  fs.writeFileSync(file, next);
  return true;
}

function strip(file) {
  let cur;
  try { cur = fs.readFileSync(file, 'utf-8'); } catch { return false; }
  if (!BLOCK_RE.test(cur)) return false;
  fs.writeFileSync(file, `${cur.replace(BLOCK_RE, '\n').replace(/\s*$/, '')}\n`);
  return true;
}

// Ruta relativa (sin rutas locales: el archivo puede estar en un repo) desde `dir`
// hasta el `.ai/` de la carpeta del proyecto.
function docsFrom(dir, folder) {
  if (!folder) return '.ai/';
  const rel = path.relative(dir, folder);
  if (!rel) return '.ai/';
  const parts = rel.split(path.sep);
  // Solo si la carpeta del proyecto contiene a `dir` (un repo dentro de ella); si el
  // repo vive en otro sitio, no se escribe su ruta en un archivo que va en el repo.
  if (path.isAbsolute(rel) || parts.some((x) => x !== '..')) return '.ai/ de la carpeta del proyecto';
  return `${parts.join('/')}/.ai/`;
}

// En cada proyecto del equipo: sus CLAUDE.md / AGENTS.md existentes (carpeta del
// proyecto y raíz de cada repo). Devuelve los archivos cambiados.
function apply(mapped, hubName, state) {
  const avail = available();
  const changed = [];
  const touched = new Set(state.instructionFiles || []);
  for (const p of mapped) {
    const dirs = [...new Set([p.folder, ...p.roots].filter((d) => d && fs.existsSync(d)))];
    for (const dir of dirs) {
      const body = text(p.name, hubName, avail, { docs: docsFrom(dir, p.folder) });
      for (const name of FILES) {
        const f = path.join(dir, name);
        if (!fs.existsSync(f)) continue;
        touched.add(f);
        if (upsert(f, body)) changed.push(f);
      }
    }
  }
  state.instructionFiles = [...touched];
  return changed;
}

// Al desconectar o apagarlo: quitar la sección de todos los archivos donde se puso.
function removeAll(state) {
  const removed = (state.instructionFiles || []).filter((f) => strip(f));
  state.instructionFiles = [];
  return removed;
}

module.exports = { text, apply, removeAll, enabled, upsert, strip, docsFrom, START, END };
