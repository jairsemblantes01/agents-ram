#!/usr/bin/env node
// Subagentes en vivo para el panel «Agentes» del visor (lib/agent-runs.js).
// Claude Code: PreToolUse (solo Agent/Task: modelo y descripción pedidos), SubagentStart
// y SubagentStop. Cursor: subagentStart y subagentStop (traen tipo, tarea y modelo).
// Nunca bloquea ni cambia nada: no escribe en stdout.
require('../lib/node-check').requireNode({ hook: true });
const { openDb } = require('../lib/db');
const runs = require('../lib/agent-runs');
const { readStdinJson, safeRun, CLIENT } = require('../lib/hook-io');

safeRun(async () => {
  const input = readStdinJson();
  const event = String(input.hook_event_name || '').replace(/^./, (c) => c.toLowerCase());
  const db = openDb();
  const session_id = input.session_id || 'sin-sesion';
  const cwd = input.cwd || process.cwd();

  if (CLIENT === 'claude' || CLIENT === 'codex' || CLIENT === 'grok') {
    if (event === 'preToolUse' && /^(Agent|Task)$/.test(input.tool_name || '')) {
      runs.claudeSpawnRequested(db, { client: CLIENT === 'grok' ? 'grok' : 'claude', session_id, cwd, tool_use_id: input.tool_use_id, tool_input: input.tool_input || {} });
    } else if (event === 'subagentStart' && input.agent_id) {
      runs.subagentStarted(db, { client: CLIENT, session_id, cwd, agent_id: input.agent_id, role: input.agent_type });
    } else if (event === 'subagentStop' && input.agent_id) {
      runs.subagentStopped(db, { client: CLIENT, session_id, agent_id: input.agent_id, last: input.last_assistant_message });
    }
    return;
  }

  if (CLIENT === 'cursor') {
    // En Cursor el id del subagente es subagent_id; la sesión que lo lanzó, parent_conversation_id.
    const parent = input.parent_conversation_id || session_id;
    const id = input.subagent_id || input.tool_call_id;
    if (event === 'subagentStart' && id) {
      runs.subagentStarted(db, {
        client: 'cursor', session_id: parent, cwd, agent_id: id, role: input.subagent_type,
        model: input.subagent_model || undefined, title: input.task,
      });
    } else if (event === 'subagentStop' && id) {
      const failed = /error|fail|abort|cancel/i.test(String(input.status || ''));
      runs.subagentStopped(db, { client: 'cursor', session_id: parent, agent_id: id, status: failed ? 'error' : 'done', last: input.summary || input.result });
    }
  }
});
