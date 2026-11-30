#!/usr/bin/env node
require('../lib/node-check').requireNode({ hook: true });
const path = require('path');
const { openDb, addObservation, addEmbedding, shouldEmbed, noteDocBranch } = require('../lib/db');
const { embed } = require('../lib/embeddings');
const { summarizeToolUse } = require('../lib/summarize');
const { beat } = require('../lib/presence');
const { readStdinJson, safeRun, CLIENT } = require('../lib/hook-io');
// Panel «Agentes» del visor: nunca debe romper el hook.
function live(fn) { try { fn(require('../lib/agent-runs')); } catch { /* sin panel, sin problema */ } }


// Este hook corre tras cada herramienta y bloquea a Claude mientras tanto:
// el embedding es opcional y con el modelo caliente tarda ~13 ms, así que si
// no llega rápido se guarda la fila sin vector (el backfill la completa luego).
const EMBED_TIMEOUT_MS = 600;

safeRun(async () => {
  const input = readStdinJson();
  const { session_id, cwd, tool_name, tool_input } = input;
  beat({ client: CLIENT, cwd: cwd }); // presencia en el equipo (si hay)
  if (!tool_name) return;

  const db = openDb();
  // Documento de los agentes (.ai/*.md) escrito o editado: se anota su rama.
  const file = tool_input && (tool_input.file_path || tool_input.path || tool_input.notebook_path);
  if (file && /(^|[\\/])\.ai[\\/].+\.md$/i.test(String(file)) && /write|edit|create|patch/i.test(tool_name)) {
    try { noteDocBranch(db, path.resolve(cwd || process.cwd(), String(file))); } catch { /* nunca rompe la sesión */ }
  }

  const summary = summarizeToolUse(tool_name, tool_input || {});
  live((runs) => {
    const action = summary || tool_name;
    if (input.agent_id) runs.subagentAction(db, { client: CLIENT, session_id: session_id || 'sin-sesion', agent_id: input.agent_id, action });
    else runs.leaderEvent(db, { client: CLIENT, session_id, cwd: cwd || process.cwd(), model: input.model, status: 'running', action, transcript: input.transcript_path });
  });
  if (!summary) return;

  const id = addObservation(db, {
    session_id: session_id || 'unknown',
    project_path: cwd || process.cwd(),
    kind: 'tool_use',
    tool_name,
    summary,
    source: CLIENT,
  });
  if (shouldEmbed({ kind: 'tool_use', tool_name })) {
    addEmbedding(db, id, await embed(summary, { timeoutMs: EMBED_TIMEOUT_MS }));
  }
});
