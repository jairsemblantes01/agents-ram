#!/usr/bin/env node
require('../lib/node-check').requireNode({ hook: true });
const { openDb, addObservation, addEmbedding, hybridSearch, originLabel } = require('../lib/db');
const { embed } = require('../lib/embeddings');
const { summarizeUserPrompt, truncateMiddle, dedupeSimilar } = require('../lib/summarize');
const { beat } = require('../lib/presence');
const { readStdinJson, emitContext, canInject, allowPrompt, safeRun, CLIENT } = require('../lib/hook-io');
// Panel «Agentes» del visor: nunca debe romper el hook.
function live(fn) { try { fn(require('../lib/agent-runs')); } catch { /* sin panel, sin problema */ } }


const MIN_RELEVANT_RESULTS = 1;
const INJECT_LIMIT = 3;
const LINE_MAX_CHARS = 240;
// Este hook bloquea el mensaje del usuario. Con el modelo caliente el
// embedding tarda ~13 ms; si está frío (7 s), mejor seguir sin él.
const EMBED_TIMEOUT_MS = 1200;

safeRun(async () => {
  allowPrompt();
  const input = readStdinJson();
  // Claude Code manda el texto en `prompt`; `user_input` queda por compatibilidad.
  const { session_id, cwd } = input;
  beat({ client: CLIENT, cwd: cwd }); // presencia en el equipo (si hay)
  const user_input = input.prompt || input.user_input;
  live((runs) => runs.leaderEvent(openDb(), { client: CLIENT, session_id, cwd: cwd || process.cwd(), model: input.model, status: 'running', title: user_input, action: 'Leyendo tu mensaje', transcript: input.transcript_path }));
  if (!user_input) return;

  const projectPath = cwd || process.cwd();
  const db = openDb();

  // Un solo embedding por mensaje: sirve para guardarlo y para buscar con él.
  const vector = await embed(user_input, { timeoutMs: EMBED_TIMEOUT_MS });

  // Record the prompt itself as an observation for future recall.
  const summary = summarizeUserPrompt(user_input);
  if (summary) {
    const id = addObservation(db, {
      session_id: session_id || 'unknown',
      project_path: projectPath,
      kind: 'user_prompt',
      summary,
      source: CLIENT,
    });
    addEmbedding(db, id, vector);
  }

  // Si el cliente no deja inyectar contexto aquí, buscar solo haría esperar al usuario.
  if (!canInject('UserPromptSubmit')) return;

  // Surface older, relevant memory triggered by this prompt (skip anything
  // from the current session — that's already in the live conversation).
  const found = (await hybridSearch(db, {
    // El rastro de herramientas se queda fuera: casi nunca es lo que hace falta
    // y era la mayor fuente de recuerdos ajenos al mensaje.
    query: user_input, project_path: projectPath, limit: INJECT_LIMIT * 3, vector, excludeKinds: ['tool_use'],
  })).filter((r) => r.session_id !== session_id);
  const hits = dedupeSimilar(found).slice(0, INJECT_LIMIT);

  if (hits.length < MIN_RELEVANT_RESULTS) return;

  const context = [
    'Memoria relevante encontrada (sesiones anteriores) para este mensaje:',
    ...hits.map((r) => `- (${r.created_at}) ${originLabel(projectPath, r.project_path)}${truncateMiddle(r.summary, LINE_MAX_CHARS)}`),
  ].join('\n');

  emitContext('UserPromptSubmit', context);
});
