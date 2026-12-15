// Traduce los eventos del plugin de OpenCode a filas del panel «Agentes».
// No habla con OpenCode: el plugin (plugins/opencode.mjs) le pasa cada evento.
const runs = require('./agent-runs');

const parents = new Map();
const dirs = new Map();
// Sesión lanzada por un líder de otro cliente (Grok, Cursor…): no es otro líder.
const externals = new Map();
const PARENT_KEY = /^lead:(grok|cursor|claude|codex|opencode):[\w.-]+$/;

function externalParentKey() {
  const key = process.env.AGENTS_RAM_PARENT_KEY || '';
  return PARENT_KEY.test(key) ? key : null;
}

function externalRole() {
  const role = process.env.AGENTS_RAM_ROLE || '';
  return /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(role) ? role : undefined;
}

function noteExternal(sessionID) {
  if (!sessionID || externals.has(sessionID) || parentOf(sessionID)) return;
  const key = externalParentKey();
  if (key) externals.set(sessionID, key);
}

// Referencia para sub:<cliente>:<sesión del líder>:<sesión de OpenCode>.
function childRef(sessionID) {
  const oc = parentOf(sessionID);
  if (oc) return { session_id: oc, agent_id: sessionID };
  const ext = externals.get(sessionID);
  if (!ext) return null;
  return { session_id: ext.replace(/^lead:[^:]+:/, ''), agent_id: sessionID, parent_key: ext, role: externalRole() };
}

function modelName(model) {
  if (!model) return undefined;
  if (typeof model === 'string') return model;
  const id = model.modelID || model.id;
  if (model.providerID && id && !String(id).includes('/')) return `${model.providerID}/${id}`;
  return id || undefined;
}

function remember(sessionID, info) {
  // Un mensaje del asistente también trae parentID, pero es el id del mensaje
  // anterior, no una sesión padre. Solo una sesión (sin role) cuelga de otra.
  if (!sessionID || !info || info.role) return;
  if (info.parentID) parents.set(sessionID, info.parentID);
  if (info.directory) dirs.set(sessionID, info.directory);
}

function taskText(text) {
  const t = String(text || '').trim();
  if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) return t.slice(1, -1);
  return t;
}

function toolLabel(name, extra) {
  const n = String(name || 'tool');
  const tail = extra ? ` ${String(extra).replace(/\s+/g, ' ').trim()}` : '';
  if (/^(read|grep|glob|list|webfetch|fetch|codesearch)$/i.test(n)) return `Read ${n}${tail}`;
  if (/^(edit|write|apply_patch|multiedit|patch)$/i.test(n)) return `Wrote ${n}${tail}`;
  if (/^(bash|shell)$/i.test(n)) return `Bash${tail || ` ${n}`}`;
  return `${n}${tail}`;
}

// Sesión hija de otra: su tarjeta cuelga del líder, no sale como otro líder.
function parentOf(sessionID) {
  return sessionID ? parents.get(sessionID) : undefined;
}

function applyOpencodeEvent(db, event, ctx = {}) {
  if (!event || typeof event.type !== 'string') return null;
  const p = event.properties || {};
  const sessionID = p.sessionID || (p.info && p.info.id);
  if (p.location && p.location.directory && sessionID) dirs.set(sessionID, p.location.directory);
  remember(sessionID, p.info);
  noteExternal(sessionID);
  const sub = childRef(sessionID);
  const cwd = (sessionID && dirs.get(sessionID)) || ctx.directory;
  const model = modelName(p.model || (p.info && p.info.model));
  const type = event.type;

  if (type === 'session.created') {
    const info = p.info || {};
    if (info.parentID) {
      return runs.subagentStarted(db, {
        client: 'opencode', session_id: info.parentID, cwd: info.directory || cwd,
        agent_id: sessionID, role: info.agent || 'subagente', model: modelName(info.model), title: info.title,
      });
    }
    if (sub) {
      return runs.subagentStarted(db, {
        client: 'opencode', ...sub, cwd: info.directory || cwd,
        role: info.agent || sub.role, model: modelName(info.model), title: info.title,
      });
    }
    return runs.leaderEvent(db, {
      client: 'opencode', session_id: sessionID, cwd: info.directory || cwd,
      model: modelName(info.model), status: 'idle',
    });
  }

  if (type === 'session.updated') {
    if (sub) return null;
    return runs.leaderEvent(db, {
      client: 'opencode', session_id: sessionID, cwd, model,
    });
  }

  if (type === 'session.deleted') {
    if (sub) return runs.subagentStopped(db, { client: 'opencode', ...sub, status: 'done' });
    return runs.leaderEvent(db, { client: 'opencode', session_id: sessionID, status: 'idle', action: 'Respondió' });
  }

  if (type === 'session.next.prompted' || type === 'session.next.prompt.admitted') {
    const title = p.prompt && p.prompt.text;
    if (sub) {
      runs.subagentStarted(db, { client: 'opencode', ...sub, cwd, title });
      return runs.subagentAction(db, { client: 'opencode', ...sub, action: 'Leyendo tu mensaje' });
    }
    return runs.leaderEvent(db, {
      client: 'opencode', session_id: sessionID, cwd, status: 'running', title, action: 'Leyendo tu mensaje',
    });
  }

  if (type === 'session.next.step.started' || type === 'session.next.model.switched' || type === 'session.next.agent.switched') {
    if (sub) {
      return runs.subagentStarted(db, {
        client: 'opencode', ...sub, cwd, role: p.agent || sub.role, model,
      });
    }
    return runs.leaderEvent(db, { client: 'opencode', session_id: sessionID, cwd, model, status: 'running' });
  }

  if (type === 'session.next.tool.called' || type === 'session.next.tool.input.started') {
    const action = toolLabel(p.tool || p.name);
    if (sub) return runs.subagentAction(db, { client: 'opencode', ...sub, action });
    return runs.leaderEvent(db, { client: 'opencode', session_id: sessionID, cwd, status: 'running', action });
  }

  if (type === 'session.next.shell.started') {
    const action = toolLabel('bash', p.command);
    if (sub) return runs.subagentAction(db, { client: 'opencode', ...sub, action });
    return runs.leaderEvent(db, { client: 'opencode', session_id: sessionID, cwd, status: 'running', action });
  }

  if (type === 'session.next.step.ended') {
    if (sub) return runs.subagentAction(db, { client: 'opencode', ...sub, action: 'Respondió' });
    return runs.leaderEvent(db, { client: 'opencode', session_id: sessionID, cwd, status: 'idle', action: 'Respondió' });
  }

  if (type === 'session.next.step.failed') {
    if (sub) return runs.subagentStopped(db, { client: 'opencode', ...sub, status: 'error', last: 'falló el paso' });
    return runs.leaderEvent(db, { client: 'opencode', session_id: sessionID, cwd, status: 'error', action: 'Falló' });
  }

  // Esta versión de OpenCode avisa el trabajo con message.* y no siempre con session.next.*.
  if (type === 'message.updated' && p.info) {
    const info = p.info;
    const fromMessage = info.role === 'assistant'
      ? modelName({ providerID: info.providerID, modelID: info.modelID })
      : modelName(info.model);
    const messageCwd = (info.path && info.path.cwd) || cwd;
    const done = info.role === 'assistant' && (info.finish || (info.time && info.time.completed));
    if (done) {
      const status = info.error ? 'error' : 'idle';
      const action = info.error ? 'Falló' : 'Respondió';
      if (sub) {
        return info.error
          ? runs.subagentStopped(db, { client: 'opencode', ...sub, status: 'error', last: 'falló' })
          : runs.subagentStopped(db, { client: 'opencode', ...sub, status: 'done', last: action });
      }
      return runs.leaderEvent(db, { client: 'opencode', session_id: sessionID, cwd: messageCwd, model: fromMessage, status, action });
    }
    if (sub) return null;
    return runs.leaderEvent(db, { client: 'opencode', session_id: sessionID, cwd: messageCwd, model: fromMessage, status: 'running' });
  }

  if (type === 'message.part.updated' && p.part) {
    const part = p.part;
    if (part.type === 'tool' && part.tool) {
      const action = toolLabel(part.tool);
      if (sub) return runs.subagentAction(db, { client: 'opencode', ...sub, action });
      return runs.leaderEvent(db, { client: 'opencode', session_id: sessionID, cwd, status: 'running', action });
    }
    if (part.type === 'text' && part.text && !part.synthetic) {
      const key = sub ? `sub:opencode:${sub.session_id}:${sessionID}` : `lead:opencode:${sessionID}`;
      const cur = runs.get(db, key);
      if (cur && cur.title) return null;
      if (sub) return runs.subagentStarted(db, { client: 'opencode', ...sub, cwd, title: part.text });
      return runs.leaderEvent(db, { client: 'opencode', session_id: sessionID, cwd, status: 'running', title: part.text });
    }
  }

  return null;
}

// El gancho chat.message trae el texto del usuario, que es la tarea de la tarjeta.
function applyOpencodeChat(db, input, output, ctx = {}) {
  const sessionID = input && input.sessionID;
  if (!sessionID) return null;
  const text = taskText((output && output.parts || []).map((part) => (part && part.type === 'text' ? part.text : '')).filter(Boolean).join('\n'));
  const model = modelName(input.model);
  const cwd = ctx.directory;
  noteExternal(sessionID);
  const sub = childRef(sessionID);
  if (sub) {
    runs.subagentStarted(db, { client: 'opencode', ...sub, cwd, model, title: text });
    return runs.subagentAction(db, { client: 'opencode', ...sub, action: 'Leyendo tu mensaje' });
  }
  return runs.leaderEvent(db, {
    client: 'opencode', session_id: sessionID, cwd, model, status: 'running', title: text, action: 'Leyendo tu mensaje',
  });
}

function applyOpencodeTool(db, input, ctx = {}) {
  const sessionID = input && input.sessionID;
  if (!sessionID) return null;
  const args = input.args || {};
  const extra = args.command || args.filePath || args.path || args.file;
  const action = toolLabel(input.tool, extra);
  noteExternal(sessionID);
  const sub = childRef(sessionID);
  if (sub) {
    if (!runs.get(db, `sub:opencode:${sub.session_id}:${sessionID}`)) runs.subagentStarted(db, { client: 'opencode', ...sub, cwd: ctx.directory });
    return runs.subagentAction(db, { client: 'opencode', ...sub, action });
  }
  return runs.leaderEvent(db, {
    client: 'opencode', session_id: sessionID, cwd: ctx.directory, status: 'running', action,
  });
}

module.exports = { applyOpencodeEvent, applyOpencodeChat, applyOpencodeTool, modelName, toolLabel };
