// Panel «Agentes» para OpenCode: el plugin traduce eventos a filas con modelo y tarea.
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `agents-ram-oc-${p}-`));
const home = tmp('home');
process.env.AGENTS_RAM_DB_DIR = tmp('db');
process.env.HOME = home;
fs.mkdirSync(path.join(home, '.config', 'opencode', 'agents'), { recursive: true });
fs.writeFileSync(path.join(home, '.config', 'opencode', 'agents', 'software-developer.md'), '---\nmodel: opencode/mimo-v2.6-flash-free\n---\n');

const { openDb } = require('../lib/db');
const runs = require('../lib/agent-runs');
const { applyOpencodeEvent, applyOpencodeChat, applyOpencodeTool } = require('../lib/opencode-live');

const ev = (type, properties) => applyOpencodeEvent(openDb(), { type, properties }, { directory: '/p/app' });

test('una sesión de OpenCode guarda el modelo, la tarea y la herramienta', () => {
  ev('session.created', { sessionID: 'S1', info: { id: 'S1', directory: '/p/app' } });
  ev('session.next.prompted', { sessionID: 'S1', prompt: { text: 'revisa el login' } });
  ev('session.next.step.started', { sessionID: 'S1', model: { providerID: 'opencode', modelID: 'mimo-v2.6-flash-free' } });
  ev('session.next.tool.called', { sessionID: 'S1', tool: 'read' });
  ev('session.next.shell.started', { sessionID: 'S1', command: 'node sum.js' });
  let r = runs.get(openDb(), 'lead:opencode:S1');
  assert.equal(r.model, 'opencode/mimo-v2.6-flash-free');
  assert.equal(r.title, 'revisa el login');
  assert.equal(r.status, 'running');
  assert.equal(r.project_path, '/p/app');
  assert.match(r.last_action, /^Bash node sum\.js/);
  ev('session.next.step.ended', { sessionID: 'S1' });
  r = runs.get(openDb(), 'lead:opencode:S1');
  assert.equal(r.status, 'idle');
  assert.equal(r.last_action, 'Respondió');
});

test('un subagente cuelga del líder y hereda el modelo instalado si el evento no lo trae', () => {
  ev('session.created', {
    sessionID: 'hijo',
    info: { id: 'hijo', parentID: 'S1', directory: '/p/app', agent: 'software-developer', title: 'escribe el fix' },
  });
  const r = runs.get(openDb(), 'sub:opencode:S1:hijo');
  assert.equal(r.parent_key, 'lead:opencode:S1');
  assert.equal(r.role, 'software-developer');
  assert.equal(r.model, 'opencode/mimo-v2.6-flash-free');
  assert.equal(r.title, 'escribe el fix');
  ev('session.next.step.failed', { sessionID: 'hijo' });
  assert.equal(runs.get(openDb(), 'sub:opencode:S1:hijo').status, 'error');
});

test('chat.message guarda la tarea y message.updated la cierra; una herramienta no pisa el título', () => {
  applyOpencodeChat(openDb(), {
    sessionID: 'S2', model: { providerID: 'google', modelID: 'gemini-3-flash' },
  }, { parts: [{ type: 'text', text: '"explica sum.js"' }] }, { directory: '/p/app' });
  ev('message.part.updated', { sessionID: 'S2', part: { type: 'tool', tool: 'read', sessionID: 'S2' } });
  ev('message.part.updated', { sessionID: 'S2', part: { type: 'text', text: 'el bucle está mal', sessionID: 'S2' } });
  let r = runs.get(openDb(), 'lead:opencode:S2');
  assert.equal(r.model, 'google/gemini-3-flash');
  assert.equal(r.title, 'explica sum.js');
  assert.equal(r.last_action, 'Read read');
  ev('message.updated', {
    sessionID: 'S2',
    info: { role: 'assistant', sessionID: 'S2', parentID: 'msg_usuario', providerID: 'google', modelID: 'gemini-3-flash', finish: 'stop', time: { completed: 1 }, path: { cwd: '/p/app' } },
  });
  r = runs.get(openDb(), 'lead:opencode:S2');
  assert.equal(r.status, 'idle');
  assert.equal(r.last_action, 'Respondió');
  assert.equal(r.title, 'explica sum.js');
  assert.equal(runs.get(openDb(), 'sub:opencode:msg_usuario:S2'), undefined);
  applyOpencodeTool(openDb(), { sessionID: 'S2', tool: 'bash', args: { command: 'node sum.js' } }, { directory: '/p/app' });
  assert.match(runs.get(openDb(), 'lead:opencode:S2').last_action, /^Bash node sum\.js/);
});

test('el panel declara color para Mimo, Gemini y el resto de modelos de OpenCode', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'viewer', 'agents-live.js'), 'utf-8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'viewer', 'agents-live.css'), 'utf-8');
  for (const name of ['mimo', 'gemini', 'opencode']) {
    assert.match(js, new RegExp(`'${name}'`));
    assert.match(css, new RegExp(`--m-${name}:`));
  }
  assert.match(js, /OpenCode trabajen/);
});

test('AGENTS_RAM_PARENT_KEY cuelga la sesión del líder que la lanzó', () => {
  process.env.AGENTS_RAM_PARENT_KEY = 'lead:grok:L1';
  process.env.AGENTS_RAM_ROLE = 'software-analyst';
  try {
    ev('session.created', { sessionID: 'C1', info: { id: 'C1', directory: '/p/app', agent: 'software-analyst' } });
    applyOpencodeChat(openDb(), { sessionID: 'C1', model: { providerID: 'opencode', modelID: 'mimo-v2.6-flash-free' } }, { parts: [{ type: 'text', text: 'di tu rol' }] }, { directory: '/p/app' });
    const r = runs.get(openDb(), 'sub:opencode:L1:C1');
    assert.equal(r.parent_key, 'lead:grok:L1');
    assert.equal(r.role, 'software-analyst');
    assert.equal(r.model, 'opencode/mimo-v2.6-flash-free');
    assert.equal(r.title, 'di tu rol');
    assert.equal(runs.get(openDb(), 'lead:opencode:C1'), undefined);
    ev('message.updated', { sessionID: 'C1', info: { id: 'C1', role: 'assistant', finish: 'stop', providerID: 'opencode', modelID: 'mimo-v2.6-flash-free' } });
    assert.equal(runs.get(openDb(), 'sub:opencode:L1:C1').status, 'done');
  } finally {
    delete process.env.AGENTS_RAM_PARENT_KEY;
    delete process.env.AGENTS_RAM_ROLE;
  }
});
