// Panel «Agentes» (lib/agent-runs.js + hooks/agents-live.js): el líder con su modelo, los
// subagentes de Claude (modelo de PreToolUse o del agente instalado) y de Cursor, las
// acciones de cada uno y las delegaciones.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `agents-ram-runs-${p}-`));
process.env.AGENTS_RAM_DB_DIR = tmp('db');
process.env.HOME = tmp('home');
fs.mkdirSync(path.join(process.env.HOME, '.claude', 'agents'), { recursive: true });
fs.writeFileSync(path.join(process.env.HOME, '.claude', 'agents', 'software-qa.md'), '---\nname: software-qa\nmodel: sonnet\n---\nQA');
const { openDb } = require('../lib/db');
const runs = require('../lib/agent-runs');

const HOOK = path.join(__dirname, '..', 'hooks', 'agents-live.js');
const hookEnv = { ...process.env };
delete hookEnv.GROK_SESSION_ID;
const hook = (input, client, extraEnv) => execFileSync(process.execPath, [HOOK, ...(client ? ['--client', client] : [])], { input: JSON.stringify(input), env: { ...hookEnv, ...extraEnv }, encoding: 'utf-8' });

test('líder: modelo al iniciar, trabajando con cada acción, en espera al responder', () => {
  const db = openDb();
  runs.leaderEvent(db, { client: 'claude', session_id: 'S1', cwd: '/p/app', model: 'claude-opus-5-5', status: 'idle' });
  runs.leaderEvent(db, { client: 'claude', session_id: 'S1', cwd: '/p/app', status: 'running', title: 'arregla el login', action: 'Read src/login.js' });
  let r = runs.get(db, 'lead:claude:S1');
  assert.deepEqual([r.model, r.status, r.title, r.last_action, r.actions, r.ended_at], ['claude-opus-5-5', 'running', 'arregla el login', 'Read src/login.js', 1, null]);
  runs.leaderEvent(db, { client: 'claude', session_id: 'S1', status: 'idle', action: 'Respondió' });
  r = runs.get(db, 'lead:claude:S1');
  assert.equal(r.status, 'idle');
  assert.ok(r.ended_at);
});

test('Claude: PreToolUse da el modelo pedido; SubagentStart lo empareja; las acciones y el fin se registran', () => {
  hook({ hook_event_name: 'PreToolUse', session_id: 'S1', cwd: '/p/app', tool_name: 'Agent', tool_use_id: 't1', tool_input: { subagent_type: 'code-reviewer', model: 'opus', description: 'Revisar el diff' } });
  hook({ hook_event_name: 'PreToolUse', session_id: 'S1', cwd: '/p/app', tool_name: 'Bash', tool_use_id: 't2', tool_input: { command: 'ls' } });
  hook({ hook_event_name: 'SubagentStart', session_id: 'S1', cwd: '/p/app', agent_id: 'a1', agent_type: 'code-reviewer' });
  const db = openDb();
  let r = runs.get(db, 'sub:claude:S1:a1');
  assert.deepEqual([r.role, r.model, r.title, r.parent_key, r.status], ['code-reviewer', 'opus', 'Revisar el diff', 'lead:claude:S1', 'running']);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM agent_runs WHERE status = 'pending'").get().n, 0, 'el pendiente se consumió y Bash no creó ninguno');
  runs.subagentAction(db, { client: 'claude', session_id: 'S1', agent_id: 'a1', action: 'Read src/login.js' });
  hook({ hook_event_name: 'SubagentStop', session_id: 'S1', cwd: '/p/app', agent_id: 'a1', agent_type: 'code-reviewer', last_assistant_message: 'APPROVE' });
  r = runs.get(db, 'sub:claude:S1:a1');
  assert.deepEqual([r.status, r.actions, r.last_action], ['done', 1, 'Entregó: APPROVE']);
});

test('Claude sin modelo pedido: usa el del agente instalado; si tampoco, el del líder', () => {
  hook({ hook_event_name: 'SubagentStart', session_id: 'S1', cwd: '/p/app', agent_id: 'a2', agent_type: 'software-qa' });
  hook({ hook_event_name: 'SubagentStart', session_id: 'S1', cwd: '/p/app', agent_id: 'a3', agent_type: 'Explore' });
  const db = openDb();
  assert.equal(runs.get(db, 'sub:claude:S1:a2').model, 'sonnet');
  assert.equal(runs.get(db, 'sub:claude:S1:a3').model, 'claude-opus-5-5');
});

test('Cursor: subagentStart con tipo, tarea y modelo; subagentStop lo cierra', () => {
  hook({ hook_event_name: 'subagentStart', conversation_id: 'C1', parent_conversation_id: 'C1', workspace_roots: ['/p/app'], subagent_id: 'x1', subagent_type: 'software-developer', task: 'Implementa PLAN-1', subagent_model: 'cursor-grok-4.6-high' }, 'cursor');
  const db = openDb();
  let r = runs.get(db, 'sub:cursor:C1:x1');
  assert.deepEqual([r.role, r.model, r.title, r.project_path, r.parent_key], ['software-developer', 'cursor-grok-4.6-high', 'Implementa PLAN-1', '/p/app', 'lead:cursor:C1']);
  hook({ hook_event_name: 'subagentStop', conversation_id: 'C1', parent_conversation_id: 'C1', subagent_id: 'x1', status: 'completed' }, 'cursor');
  r = runs.get(db, 'sub:cursor:C1:x1');
  assert.equal(r.status, 'done');
});

test('delegación: un trabajo con modelo y rol; la sesión hija cuenta sus acciones en él', () => {
  const db = openDb();
  const key = runs.delegationStarted(db, { to: 'cursor', model: 'cursor-grok-4.6-high', role: 'software-developer', mode: 'write', task: 'Implementa X', cwd: '/p/app', from: 'Claude Code' });
  process.env.AGENTS_RAM_RUN_KEY = key;
  try {
    assert.equal(runs.leaderEvent(db, { client: 'cursor', session_id: 'hija', cwd: '/p/app', status: 'running', action: 'Wrote x.js' }).key, key);
    assert.equal(runs.get(db, 'lead:cursor:hija'), undefined, 'la sesión hija no aparece como otro líder');
  } finally { delete process.env.AGENTS_RAM_RUN_KEY; }
  runs.delegationEnded(db, key, { ok: true, text: 'IMPLEMENTED' });
  const r = runs.get(db, key);
  assert.deepEqual([r.status, r.actions, r.model, r.mode], ['done', 1, 'cursor-grok-4.6-high', 'write']);
  const live = runs.live(db);
  assert.ok(live.some((x) => x.key === key));
  assert.ok(live.every((x) => x.status !== 'pending'));
});

test('el modelo del líder se lee del historial si la sesión empezó sin el hook', () => {
  const f = path.join(tmp('tr'), 's.jsonl');
  const big = JSON.stringify({ type: 'user', content: 'x'.repeat(900 * 1024) });
  fs.writeFileSync(f, `${JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5' } })}\n${big}\n`);
  assert.equal(runs.modelFromTranscript(f), 'claude-opus-5-5');
  const db = openDb();
  runs.leaderEvent(db, { client: 'claude', session_id: 'S9', cwd: '/p/x', status: 'running', action: 'Read a', transcript: f });
  assert.equal(runs.get(db, 'lead:claude:S9').model, 'claude-opus-5-5');
  assert.equal(runs.modelFromTranscript('/no/existe'), null);
});

test('Claude en paralelo: cada subagente toma el pendiente de su tipo, nunca el de otro', () => {
  hook({ hook_event_name: 'PreToolUse', session_id: 'P1', cwd: '/p/app', tool_name: 'Agent', tool_use_id: 'u1', tool_input: { subagent_type: 'software-analyst', model: 'haiku', description: 'Spec A' } });
  hook({ hook_event_name: 'PreToolUse', session_id: 'P1', cwd: '/p/app', tool_name: 'Agent', tool_use_id: 'u2', tool_input: { subagent_type: 'code-reviewer', model: 'opus', description: 'Revisión B' } });
  // Arranca primero el revisor, y luego un QA que no se pidió con PreToolUse.
  hook({ hook_event_name: 'SubagentStart', session_id: 'P1', cwd: '/p/app', agent_id: 'b', agent_type: 'code-reviewer' });
  hook({ hook_event_name: 'SubagentStart', session_id: 'P1', cwd: '/p/app', agent_id: 'q', agent_type: 'software-qa' });
  hook({ hook_event_name: 'SubagentStart', session_id: 'P1', cwd: '/p/app', agent_id: 'a', agent_type: 'software-analyst' });
  const db = openDb();
  assert.deepEqual([runs.get(db, 'sub:claude:P1:b').model, runs.get(db, 'sub:claude:P1:b').title], ['opus', 'Revisión B']);
  assert.deepEqual([runs.get(db, 'sub:claude:P1:q').model, runs.get(db, 'sub:claude:P1:q').title], ['sonnet', null], 'QA no se come el pendiente del analista');
  assert.deepEqual([runs.get(db, 'sub:claude:P1:a').model, runs.get(db, 'sub:claude:P1:a').title], ['haiku', 'Spec A']);
});

test('«en esto»: action_at cambia solo cuando cambia la acción', () => {
  const db = openDb();
  runs.upsert(db, 'sub:claude:T:1', { client: 'claude', role: 'software-qa', status: 'running', last_action: 'Read a' });
  db.prepare("UPDATE agent_runs SET action_at = datetime('now', '-90 seconds') WHERE key = 'sub:claude:T:1'").run();
  runs.upsert(db, 'sub:claude:T:1', { last_action: 'Read a', bump: true });
  const same = runs.get(db, 'sub:claude:T:1').action_at;
  runs.upsert(db, 'sub:claude:T:1', { last_action: 'Bash: npm test', bump: true });
  const changed = runs.get(db, 'sub:claude:T:1').action_at;
  assert.ok(Date.parse(`${changed.replace(' ', 'T')}Z`) - Date.parse(`${same.replace(' ', 'T')}Z`) >= 80000);
});

test('delegación de agent_delegate: queda unida al líder que la pidió, aunque corra en un repo de dentro', () => {
  const db = openDb();
  runs.leaderEvent(db, { client: 'claude', session_id: 'SN', cwd: '/d/snai', model: 'claude-opus-5-5', status: 'running', action: 'Agent' });
  runs.leaderEvent(db, { client: 'claude', session_id: 'OTRO', cwd: '/d/marca', model: 'claude-opus-5-5', status: 'running', action: 'Read' });
  runs.leaderEvent(db, { client: 'cursor', session_id: 'CUR', cwd: '/d/snai', model: 'grok', status: 'running', action: 'Read' });
  const key = runs.delegationStarted(db, { to: 'cursor', model: 'cursor-grok-4.6-high', role: 'software-qa', mode: 'read', task: 'QA OJ-17', cwd: '/d/snai/gestion-asp', from: 'Claude Code', fromClient: 'claude' });
  assert.equal(runs.get(db, key).parent_key, 'lead:claude:SN');
  // Sin líder del cliente en esa carpeta (ni arriba ni abajo): sin padre.
  const lone = runs.delegationStarted(db, { to: 'cursor', model: 'm', mode: 'read', task: 't', cwd: '/d/otro', fromClient: 'claude' });
  assert.equal(runs.get(db, lone).parent_key, null);
  // Trabaja en una carpeta ajena (el scratchpad en /tmp), pero el servidor MCP corre en la
  // del líder: se une a él por leaderCwd.
  const scratch = runs.delegationStarted(db, { to: 'cursor', model: 'm', mode: 'read', task: 't', cwd: '/tmp/claude-1000/s/1/scratchpad/hk', leaderCwd: '/d/snai', fromClient: 'claude' });
  assert.equal(runs.get(db, scratch).parent_key, 'lead:claude:SN');
  // La carpeta de trabajo sigue mandando si tiene su propio líder.
  const own = runs.delegationStarted(db, { to: 'cursor', model: 'm', mode: 'read', task: 't', cwd: '/d/marca', leaderCwd: '/d/snai', fromClient: 'claude' });
  assert.equal(runs.get(db, own).parent_key, 'lead:claude:OTRO');
});

test('mismo proyecto: la carpeta exacta, luego la más cercana que la contiene, luego la de dentro; nunca $HOME', () => {
  const home = os.homedir();
  const L = (key, project_path, extra = {}) => ({ key, project_path, status: 'idle', updated_at: '2026-01-01 10:00:00', ...extra });
  // El líder de la carpeta más cercana gana aunque el otro trabaje ahora y sea más reciente.
  const leaders = [L('outer', '/d/snai', { status: 'running', updated_at: '2026-01-01 11:00:00' }), L('inner', '/d/snai/gestion-asp')];
  assert.strictEqual(runs.pickLeader(leaders, '/d/snai/gestion-asp/api').key, 'inner');
  assert.strictEqual(runs.pickLeader(leaders, '/d/snai/gestion-asp').key, 'inner');
  assert.strictEqual(runs.pickLeader(leaders, '/d/snai').key, 'outer');
  // De dentro: el más cercano.
  assert.strictEqual(runs.pickLeader([L('deep', '/d/x/a/b'), L('near', '/d/x/a')], '/d/x').key, 'near');
  // Entre iguales: el que trabaja ahora.
  assert.strictEqual(runs.pickLeader([L('a', '/d/y'), L('b', '/d/y', { status: 'running' })], '/d/y').key, 'b');
  // Un líder en $HOME o en la raíz no se lleva las delegaciones de todo lo de dentro.
  assert.strictEqual(runs.pickLeader([L('h', home), L('r', '/')], path.join(home, 'proyectos', 'app')), null);
  assert.strictEqual(runs.pickLeader([L('h', home)], home).key, 'h');
  assert.strictEqual(runs.pickLeader([L('o', '/d/otro')], '/d/snai'), null);
  // Rutas con / final o con .. se comparan normalizadas.
  assert.strictEqual(runs.pickLeader([L('n', '/d/z/')], '/d/z/w/../api').key, 'n');
});

test('requestingLeader: con líderes anidados, la delegación va al de la carpeta más cercana', () => {
  const db = openDb();
  runs.leaderEvent(db, { client: 'claude', session_id: 'OUT', cwd: '/n/snai', status: 'running', title: 'x', action: 'Read a' });
  runs.leaderEvent(db, { client: 'claude', session_id: 'IN', cwd: '/n/snai/gestion-asp', status: 'idle' });
  assert.strictEqual(runs.requestingLeader(db, { client: 'claude', cwd: '/n/snai/gestion-asp/api' }), runs.leadKey('claude', 'IN'));
  assert.strictEqual(runs.requestingLeader(db, { client: 'claude', cwd: '/n/snai/otro' }), runs.leadKey('claude', 'OUT'));
});

test('Grok: el líder mal etiquetado como Claude pasa a Grok con el modelo de la sesión', () => {
  const db = openDb();
  const sid = 'grok-ses';
  const sessions = path.join(process.env.HOME, 'grok-sessions');
  process.env.AGENTS_RAM_GROK_SESSIONS = sessions;
  fs.mkdirSync(path.join(sessions, sid), { recursive: true });
  fs.writeFileSync(path.join(sessions, sid, 'usage.json'), JSON.stringify({ session: { primaryModelId: 'grok-4.7' } }));
  runs.leaderEvent(db, { client: 'claude', session_id: sid, cwd: '/p/app', status: 'running', title: 'arregla el panel', action: 'read_file: target_file=a' });
  runs.leaderEvent(db, { client: 'grok', session_id: sid, cwd: '/p/app', status: 'running', action: 'Read a.js' });
  const r = runs.get(db, 'lead:grok:grok-ses');
  assert.equal(runs.get(db, 'lead:claude:grok-ses'), null);
  assert.deepEqual([r.client, r.model, r.title, r.last_action, r.status], ['grok', 'grok-4.7', 'arregla el panel', 'Read a.js', 'running']);
  delete process.env.AGENTS_RAM_GROK_SESSIONS;
});

test('Grok: el hook sin --client registra el subagente como Grok', () => {
  hook({ hook_event_name: 'SubagentStart', session_id: 'GS', cwd: '/p/app', agent_id: 'g1', agent_type: 'software-developer' }, null, { GROK_SESSION_ID: 'GS' });
  const r = runs.get(openDb(), 'sub:grok:GS:g1');
  assert.equal(r.client, 'grok');
  assert.equal(r.role, 'software-developer');
});

test('Codex: el modelo sale del último turn_context de su historial', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-sessions-'));
  const dir = path.join(root, '2026', '12', '15');
  fs.mkdirSync(dir, { recursive: true });
  const id = '01a27b73-ff1d-7c62-a77b-10a4e3619fc1';
  fs.writeFileSync(path.join(dir, `rollout-2026-12-15T15-45-30-${id}.jsonl`), [
    JSON.stringify({ type: 'session_meta', payload: { id } }),
    JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-5.5' } }),
    JSON.stringify({ type: 'event_msg', payload: { text: '"model":"claude-opus-5-5"' } }),
    JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6-luna' } }),
  ].join('\n'));
  const prev = process.env.AGENTS_RAM_CODEX_SESSIONS;
  process.env.AGENTS_RAM_CODEX_SESSIONS = root;
  try {
    assert.equal(runs.codexModelId(id), 'gpt-6-luna');
    assert.equal(runs.codexModelId('otra-sesion'), null);
    assert.equal(runs.codexModelId('../x'), null);
  } finally {
    if (prev === undefined) delete process.env.AGENTS_RAM_CODEX_SESSIONS; else process.env.AGENTS_RAM_CODEX_SESSIONS = prev;
  }
});

test('detalle de un agente: pasos del más reciente al más antiguo, hijos y «sin señal» como en el panel', () => {
  const db = runs.ensure(openDb());
  runs.upsert(db, 'lead:claude:s1', { client: 'claude', role: 'líder', status: 'running', last_action: 'Read: a.js', bump: true });
  runs.upsert(db, 'lead:claude:s1', { last_action: 'Bash: npm test', bump: true });
  runs.upsert(db, 'sub:claude:s1:x', { parent_key: 'lead:claude:s1', client: 'claude', role: 'software-qa', status: 'running' });
  const d = runs.detail(db, 'lead:claude:s1');
  assert.deepEqual(d.log.map((x) => x.action), ['Bash: npm test', 'Read: a.js']);
  assert.deepEqual(d.kids.map((k) => k.key), ['sub:claude:s1:x']);
  assert.equal(runs.detail(db, 'sub:claude:s1:x').parent.key, 'lead:claude:s1');
  db.prepare("UPDATE agent_runs SET updated_at = datetime('now', '-30 minutes') WHERE key = 'lead:claude:s1'").run();
  assert.equal(runs.detail(db, 'lead:claude:s1').run.status, 'stale');
  assert.equal(runs.detail(db, 'no-existe'), null);
});
