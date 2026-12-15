#!/usr/bin/env node
// Servidor MCP (stdio) de Agents Code: la misma memoria para Claude Code,
// Codex y Cursor. Sin SDK: MCP por stdio es JSON-RPC 2.0, un mensaje por
// línea. stdout es solo del protocolo; cualquier diagnóstico va a stderr.
require('../lib/node-check').requireNode();
const readline = require('readline');
const { openDb, addObservation, addEmbedding, hybridSearch, recentMeaningful } = require('../lib/db');
const { branchInfo, branchLabel } = require('../lib/repos');
const { embed } = require('../lib/embeddings');
const { stripPrivate, truncateMiddle, dedupeSimilar } = require('../lib/summarize');
const { env } = require('../lib/paths');
const delegation = require('../lib/delegate');

const PROTOCOL_VERSION = '2025-06-18';
const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 30;
const NOTE_MAX_CHARS = 1000;
const LINE_MAX_CHARS = 400;
const EMBED_TIMEOUT_MS = 3000;

const TOOLS = [
  {
    name: 'agent_delegate',
    description: 'Delega una tarea a otro agente de otro cliente y devuelve su respuesta: "cursor" (Grok de Cursor por defecto), "claude" (Claude Code, Sonnet por defecto) o "codex" (Codex de OpenAI, con el modelo de su config.toml). Úsala para que otro modelo lea o escriba archivos mientras tú (el líder) decides y verificas, o para preguntarle algo al agente del otro cliente. mode "read" (por defecto) no cambia nada; "write" edita archivos en la carpeta del proyecto. Con "role" el delegado sigue las instrucciones de ese subagente (p. ej. software-developer). Con "session_id" sigues la misma conversación. El intercambio queda en la memoria compartida. Quien recibe una delegación no puede delegar otra vez. Las tareas de escritura pueden tardar minutos.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', enum: delegation.TARGETS, description: 'A quién: cursor (Grok u otro modelo de Cursor), claude (Claude Code) o codex (Codex, modelos GPT).' },
        task: { type: 'string', description: 'La tarea, autocontenida: objetivo, archivos o alcance, criterios y qué debe devolver.' },
        mode: { type: 'string', enum: ['read', 'write'], description: 'read (por defecto): solo lee. write: puede editar archivos del proyecto (nunca commit, push ni despliegue).' },
        role: { type: 'string', description: 'Subagente cuyas instrucciones sigue: software-analyst, software-architect, software-developer, code-reviewer o software-qa.' },
        model: { type: 'string', description: `Modelo. Cursor: p. ej. cursor-grok-4.6-high, grok-4.7-high, claude-sonnet-5-thinking-high. Claude: sonnet, opus, haiku. Sin modelo: ${delegation.DEFAULT_MODELS.grok} si cursor-agent es Grok Build (lo normal), ${delegation.DEFAULT_MODELS.cursor} si es la CLI antigua de Cursor; AGENTS_RAM_CURSOR_MODEL cambia ese defecto. ${delegation.DEFAULT_MODELS.claude} en Claude. Codex: p. ej. gpt-5.5; sin modelo, el de ~/.codex/config.toml (AGENTS_RAM_CODEX_MODEL lo cambia). Un modelo explícito se envía tal cual.` },
        session_id: { type: 'string', description: 'Para continuar una conversación anterior con ese agente (el session_id que devolvió).' },
        project: { type: 'string', description: 'Carpeta del proyecto donde trabaja. Por defecto, la carpeta de trabajo actual.' },
        timeout_min: { type: 'number', description: `Minutos antes de cortar la tarea (1 a 1440). Por defecto AGENTS_RAM_DELEGATE_TIMEOUT_MIN o ${delegation.DEFAULT_TIMEOUT_MIN}.` },
      },
      required: ['to', 'task'],
    },
  },
  {
    name: 'memory_search',
    description: 'Busca en la memoria persistente compartida (sesiones pasadas de Claude Code, Codex y Cursor) por palabras clave y por significado. Úsala antes de preguntar al usuario algo que pudo decidirse antes: decisiones, configuraciones, errores ya resueltos.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Qué buscar, en lenguaje natural.' },
        project: { type: 'string', description: 'Ruta absoluta del proyecto. Por defecto, la carpeta de trabajo actual.' },
        all_projects: { type: 'boolean', description: 'true para buscar en todos los proyectos.' },
        branch: { type: 'string', description: 'Solo hechos y notas guardados en esta rama de git ("actual" = la rama de la carpeta de trabajo). Sin él, todas las ramas.' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT },
      },
      required: ['query'],
    },
  },
  {
    name: 'memory_recent',
    description: 'Lo último que se pidió, respondió o anotó en este proyecto, desde cualquier cliente. Útil al empezar una sesión para retomar el contexto.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Ruta absoluta del proyecto. Por defecto, la carpeta de trabajo actual.' },
        branch: { type: 'string', description: 'Solo hechos y notas guardados en esta rama de git ("actual" = la rama de la carpeta de trabajo). Sin él, todas las ramas.' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT },
      },
    },
  },
  {
    name: 'memory_save',
    description: 'Guarda una nota en la memoria compartida para sesiones futuras (de cualquier cliente). Para decisiones, convenciones o hallazgos que valga la pena recordar; no para el rastro de cada paso.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'La nota, autocontenida y breve.' },
        project: { type: 'string', description: 'Ruta absoluta del proyecto. Por defecto, la carpeta de trabajo actual.' },
      },
      required: ['text'],
    },
  },
];

// El cliente se identifica en `initialize`; AGENTS_RAM_SOURCE lo fuerza.
function sourceFromClient(name) {
  const n = String(name || '').toLowerCase();
  if (n.includes('codex')) return 'codex';
  if (n.includes('cursor')) return 'cursor';
  if (n.includes('claude')) return 'claude';
  return n.replace(/[^a-z0-9_-]/g, '').slice(0, 32) || 'mcp';
}

const state = {
  source: env('SOURCE') || 'mcp',
  sessionId: `mcp-${process.pid}-${Date.now()}`,
  db: null,
};

function db() {
  if (!state.db) state.db = openDb();
  return state.db;
}

function clampLimit(n) {
  const v = Number.isInteger(n) ? n : DEFAULT_LIMIT;
  return Math.min(Math.max(v, 1), MAX_LIMIT);
}

function formatRows(rows, { showProject = false } = {}) {
  return rows.map((r) => {
    const where = showProject ? ` ${r.project_path}` : '';
    const flat = r.summary.replace(/\s+/g, ' ');
    const branch = r.branch ? `, ${branchLabel(r.branch, r.base_branch)}` : '';
    return `- [${r.created_at}] (${r.kind}, ${r.source || 'claude'}${branch})${where} ${truncateMiddle(flat, LINE_MAX_CHARS)}`;
  }).join('\n');
}

// Filtro por rama: «actual» es la rama de la carpeta del proyecto.
function byBranch(rows, branch, project) {
  if (!branch) return rows;
  let name = String(branch).trim();
  if (/^(actual|current)$/i.test(name)) {
    const info = branchInfo(project || process.cwd());
    if (!info) return rows;
    name = info.branch;
  }
  return rows.filter((r) => r.branch === name);
}

const handlers = {
  async agent_delegate({ to, task, mode, role, model, session_id, project, timeout_min }) {
    const from = { claude: 'Claude Code', cursor: 'Cursor', codex: 'Codex' }[state.source] || state.source;
    const r = await delegation.delegate({ to, task, mode: mode || 'read', role, model, sessionId: session_id, cwd: project || process.cwd(), leaderCwd: process.cwd(), timeoutMin: timeout_min, from, fromClient: state.source });
    return [
      `${delegation.LABEL[to] || to} · ${r.model} · ${r.mode === 'write' ? 'escritura' : 'lectura'} · ${Math.round(r.durationMs / 1000)} s${r.sessionId ? ` · session_id ${r.sessionId}` : ''}`,
      r.mode === 'write' ? 'Verifica lo que dice antes de darlo por hecho (git diff, pruebas).' : '',
      '',
      r.text || '(sin respuesta)',
    ].filter((x, i) => x || i === 2).join('\n');
  },

  async memory_search({ query, project, all_projects, branch, limit }) {
    if (!query || !String(query).trim()) throw new Error('query vacío');
    const project_path = all_projects ? null : (project || process.cwd());
    const n = clampLimit(limit);
    const rows = byBranch(dedupeSimilar(await hybridSearch(db(), { query: String(query), project_path, limit: n * (branch ? 6 : 2) })), branch, project).slice(0, n);
    if (rows.length === 0) return 'Sin resultados en la memoria.';
    return formatRows(rows, { showProject: !project_path });
  },

  async memory_recent({ project, branch, limit }) {
    const n = clampLimit(limit);
    const rows = byBranch(dedupeSimilar(recentMeaningful(db(), { project_path: project || process.cwd(), limit: n * (branch ? 10 : 3) })), branch, project).slice(0, n);
    if (rows.length === 0) return 'No hay memoria para este proyecto todavía.';
    return [
      'Notas sin verificar, de la más reciente a la más antigua; el estado real pudo cambiar desde entonces.',
      formatRows(rows),
    ].join('\n');
  },

  async memory_save({ text, project }) {
    const clean = stripPrivate(String(text || '')).trim().replace(/\s+/g, ' ');
    if (!clean) throw new Error('text vacío');
    const summary = truncateMiddle(clean, NOTE_MAX_CHARS);
    const id = addObservation(db(), {
      session_id: state.sessionId,
      project_path: project || process.cwd(),
      kind: 'note',
      summary,
      source: state.source,
    });
    addEmbedding(db(), id, await embed(summary, { timeoutMs: EMBED_TIMEOUT_MS }));
    const row = db().prepare('SELECT branch, base_branch FROM observations WHERE id = ?').get(id);
    return `Guardado (#${id}${row && row.branch ? `, ${branchLabel(row.branch, row.base_branch)}` : ''}).`;
  },
};

async function handle(msg) {
  const { id, method, params = {} } = msg;
  switch (method) {
    case 'initialize': {
      if (!env('SOURCE')) state.source = sourceFromClient(params.clientInfo && params.clientInfo.name);
      return {
        protocolVersion: params.protocolVersion || PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'agents-ram', version: require('../package.json').version },
        instructions: 'Memoria local compartida entre Claude Code, Codex y Cursor. Consulta memory_recent al empezar y memory_search antes de pedir al usuario contexto que pudo darse en otra sesión. Con agent_delegate pides trabajo o una respuesta al agente del otro cliente (Cursor/Grok, Claude Code o Codex).',
      };
    }
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: TOOLS };
    case 'tools/call': {
      const fn = handlers[params.name];
      if (!fn) throw Object.assign(new Error(`herramienta desconocida: ${params.name}`), { code: -32602 });
      // Un fallo de la herramienta es un resultado con isError, no un error de protocolo:
      // así el modelo lo ve y puede corregir los argumentos.
      try {
        const text = await fn(params.arguments || {});
        return { content: [{ type: 'text', text }] };
      } catch (err) {
        return { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true };
      }
    }
    default:
      if (id === undefined) return undefined; // notificaciones (p. ej. notifications/initialized)
      throw Object.assign(new Error(`método no soportado: ${method}`), { code: -32601 });
  }
}

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

// Las peticiones se atienden en paralelo; al cerrarse stdin se espera a que
// terminen las pendientes para no perder una respuesta ni una nota a medio guardar.
const pending = new Set();

async function onLine(line) {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON inválido' } });
    return;
  }
  try {
    const result = await handle(msg);
    if (msg.id !== undefined && result !== undefined) send({ jsonrpc: '2.0', id: msg.id, result });
  } catch (err) {
    process.stderr.write(`agents-ram mcp: ${err.stack || err}\n`);
    if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, error: { code: err.code || -32603, message: err.message } });
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const p = onLine(line).finally(() => pending.delete(p));
  pending.add(p);
});
rl.on('close', async () => {
  await Promise.allSettled([...pending]);
  process.exit(0);
});
