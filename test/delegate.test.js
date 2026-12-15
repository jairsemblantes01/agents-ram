// Puente entre agentes (lib/delegate.js): argumentos de cada CLI según el modo,
// instrucciones de lectura/escritura, freno a la recursión y CLI ausente. Sin llamar a ningún modelo.
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');

const d = require('../lib/delegate');

function withEnv(vars, fn) {
  const prev = {};
  for (const k of Object.keys(vars)) {
    prev[k] = Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined;
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  try {
    return fn();
  } finally {
    for (const k of Object.keys(vars)) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
}

function values(args, flag) {
  const found = [];
  for (let i = 0; i < args.length; i++) if (args[i] === flag) found.push(args[i + 1]);
  return found.join(',');
}

const GROK_TOOLS = ['read_file', 'hashline_read', 'grep', 'hashline_grep', 'list_dir'];
const GROK_DENY = ['search_tool', 'use_tool', 'CallMcpTool', 'GetMcpTools', 'FetchMcpResource', 'ListMcpResources'];

test('Cursor: lectura en modo ask; escritura con --force; la sesión se retoma', () => {
  const read = d.argsFor('cursor', { model: 'm', mode: 'read', cwd: '/w', prompt: 'P' });
  assert.ok(read.includes('--mode') && read[read.indexOf('--mode') + 1] === 'ask');
  assert.ok(!read.includes('--force'));
  assert.equal(read.at(-1), 'P');
  const write = d.argsFor('cursor', { model: 'm', mode: 'write', cwd: '/w', prompt: 'P', sessionId: 'abc' });
  assert.ok(write.includes('--force') && !write.includes('--mode'));
  assert.equal(write[write.indexOf('--resume') + 1], 'abc');
  assert.equal(write[write.indexOf('--workspace') + 1], '/w');
});

test('Claude: lectura sin Edit/Write; escritura con acceptEdits; la tarea va tras «--»', () => {
  const read = d.argsFor('claude', { model: 'sonnet', mode: 'read', prompt: 'P' });
  assert.match(read[read.indexOf('--disallowedTools') + 1], /Edit,Write/);
  assert.deepEqual(read.slice(-2), ['--', 'P']);
  const write = d.argsFor('claude', { model: 'sonnet', mode: 'write', prompt: 'P' });
  assert.equal(write[write.indexOf('--permission-mode') + 1], 'acceptEdits');
  assert.ok(!write.includes('--disallowedTools'));
  assert.doesNotMatch(write[write.indexOf('--allowedTools') + 1], /Bash\(git (push|commit)/);
});

test('las instrucciones dicen el modo y prohíben delegar otra vez', () => {
  const r = d.buildPrompt({ task: 'T', mode: 'read', from: 'Opus', to: 'cursor' });
  assert.match(r, /Modo LECTURA/);
  assert.match(r, /No puedes delegar/);
  assert.match(r, /Tarea:\nT$/);
  assert.match(d.buildPrompt({ task: 'T', mode: 'write', to: 'claude' }), /Modo ESCRITURA[^]*No hagas commit, push ni despliegues/);
  assert.throws(() => d.roleInstructions('cursor', '../etc/passwd'), /Rol no válido/);
});

test('el resultado se lee del último objeto JSON', () => {
  const out = 'ruido\n{"type":"result","result":"hola","session_id":"s1","is_error":false}\n';
  assert.deepEqual(d.parseResult(out), { type: 'result', result: 'hola', session_id: 's1', is_error: false });
  assert.equal(d.parseResult('nada'), null);
});

test('quien recibe una delegación no puede delegar; sin la CLI, un error claro', async () => {
  const prev = { depth: process.env[d.DEPTH_VAR], path: process.env.PATH, home: process.env.HOME };
  try {
    process.env[d.DEPTH_VAR] = '1';
    await assert.rejects(d.delegate({ to: 'claude', task: 'x', record: false }), /no puede delegar otra vez/);
    delete process.env[d.DEPTH_VAR];
    process.env.PATH = '';
    process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-ram-deleg-'));
    // os.homedir() usa HOME en Linux/macOS: ~/.local/bin queda vacío.
    await assert.rejects(d.delegate({ to: 'cursor', task: 'x', record: false }), /No está instalado el CLI de Cursor/);
    await assert.rejects(d.delegate({ to: 'otro', task: 'x' }), /cursor, claude o codex/);
    await assert.rejects(d.delegate({ to: 'cursor', task: 'x', mode: 'todo' }), /read o write/);
  } finally {
    if (prev.depth === undefined) delete process.env[d.DEPTH_VAR]; else process.env[d.DEPTH_VAR] = prev.depth;
    process.env.PATH = prev.path;
    process.env.HOME = prev.home;
  }
});

test('CA-01: --version con grok arma el protocolo headless en lectura y escritura', () => {
  const real = 'grok 2.0.13 (c886b8920efa, public 1.0.104) [unified]\n';
  assert.equal(d.flavorFromVersion({ code: 0, out: real, err: '' }), 'grok');
  assert.equal(d.flavorFromVersion({ code: 0, out: '', err: 'GROK x' }), 'grok');
  const read = d.argsFor('cursor', { flavor: 'grok', model: 'm', mode: 'read', cwd: '/w', prompt: 'P' });
  const write = d.argsFor('cursor', { flavor: 'grok', model: 'm', mode: 'write', cwd: '/w', prompt: 'P' });
  for (const a of [read, write]) {
    assert.ok(a.includes('-p'));
    assert.equal(a[a.indexOf('--output-format') + 1], 'json');
    assert.ok(a.includes('--always-approve'));
    assert.equal(a[a.indexOf('--cwd') + 1], '/w');
    assert.equal(a[a.indexOf('--model') + 1], 'm');
    assert.equal(a.at(-1), 'P');
    for (const flag of ['--trust', '--workspace', '--force', '--mode']) assert.ok(!a.includes(flag));
  }
  assert.deepEqual(read, [
    '-p', '--output-format', 'json', '--cwd', '/w', '--model', 'm', '--always-approve',
    '--tools', GROK_TOOLS.join(','), '--disallowed-tools', GROK_DENY.join(','), '--deny', d.MCP_DENY_RULE, 'P',
  ]);
  assert.deepEqual(write, [
    '-p', '--output-format', 'json', '--cwd', '/w', '--model', 'm', '--always-approve', 'P',
  ]);
});

test('protocolo según --version de cursor-agent; AGENTS_RAM_CURSOR_FLAVOR lo fuerza', () => {
  assert.equal(d.FLAVOR_VAR, 'AGENTS_RAM_CURSOR_FLAVOR');
  const grok = { code: 0, out: 'grok 2.0.15 (f5c6f2a85b5a, public 1.0.106) [unified]\n', err: '' };
  const cursor = { code: 0, out: '2026.12.04-3564be9\n', err: '' };
  assert.equal(d.cursorFlavor(undefined, grok), 'grok');
  assert.equal(d.cursorFlavor('', grok), 'grok');
  assert.equal(d.cursorFlavor(undefined, cursor), 'cursor');
  assert.equal(d.cursorFlavor(undefined, null), 'cursor');
  assert.equal(d.cursorFlavor('  GROK  ', cursor), 'grok');
  assert.equal(d.cursorFlavor('cursor', grok), 'cursor');
  assert.equal(d.cursorFlavor('otro', grok), 'grok');
});

test('CLI de Cursor sobre el binario de Grok: en lectura se niegan las herramientas MCP (si no, cancela la ejecución)', () => {
  const read = d.argsFor('cursor', { flavor: 'cursor', model: 'm', mode: 'read', cwd: '/w', prompt: 'P', unified: true });
  assert.equal(read[read.indexOf('--deny') + 1], d.MCP_DENY_RULE);
  assert.equal(read.at(-1), 'P');
  // Escritura (--force aprueba todo) y la CLI real de Cursor (no conoce --deny): sin cambios.
  assert.ok(!d.argsFor('cursor', { flavor: 'cursor', model: 'm', mode: 'write', cwd: '/w', prompt: 'P', unified: true }).includes('--deny'));
  assert.ok(!d.argsFor('cursor', { flavor: 'cursor', model: 'm', mode: 'read', cwd: '/w', prompt: 'P' }).includes('--deny'));
  assert.match(d.buildPrompt({ task: 't', mode: 'read', to: 'cursor' }), /No uses herramientas MCP/);
});

test('CA-02: sin grok, sonda fallida o código distinto de 0 se quedan los flags de Cursor', () => {
  assert.equal(d.flavorFromVersion({ code: 0, out: '2025.11.25-abc' }), 'cursor');
  assert.equal(d.flavorFromVersion({ code: 1, out: 'grok 2' }), 'cursor');
  assert.equal(d.flavorFromVersion(null), 'cursor');
  const read = d.argsFor('cursor', { flavor: 'cursor', model: 'm', mode: 'read', cwd: '/w', prompt: 'P' });
  const write = d.argsFor('cursor', { flavor: 'cursor', model: 'm', mode: 'write', cwd: '/w', prompt: 'P', sessionId: 'abc' });
  assert.deepEqual(read, ['-p', '--output-format', 'json', '--trust', '--workspace', '/w', '--model', 'm', '--mode', 'ask', 'P']);
  assert.deepEqual(write, ['-p', '--output-format', 'json', '--trust', '--workspace', '/w', '--model', 'm', '--force', '--resume', 'abc', 'P']);
  for (const a of [read, write]) {
    for (const flag of ['--always-approve', '--cwd', '--tools', '--disallowed-tools']) assert.ok(!a.includes(flag));
  }
});

test('CA-03: la lectura de Grok usa el conjunto cerrado de herramientas', () => {
  const a = d.argsFor('cursor', { flavor: 'grok', model: 'm', mode: 'read', cwd: '/w', prompt: 'P' });
  const tools = new Set(values(a, '--tools').split(','));
  assert.deepEqual(tools, new Set(GROK_TOOLS));
  const deny = values(a, '--disallowed-tools');
  for (const name of GROK_DENY) assert.ok(deny.includes(name));
  for (const name of ['run_terminal_cmd', 'run_terminal_command', 'search_replace', 'hashline_edit', 'write', 'web_search', 'web_fetch']) {
    assert.ok(!tools.has(name));
  }
  const denied = new Set(deny.split(','));
  for (const name of tools) assert.ok(!denied.has(name));
});

test('CA-04: la escritura de Grok aprueba y no abre otra carpeta ni la allowlist', () => {
  const a = d.argsFor('cursor', { flavor: 'grok', model: 'm', mode: 'write', cwd: '/w', prompt: 'P' });
  assert.ok(a.includes('--always-approve'));
  for (const flag of ['--tools', '--disallowed-tools', '--add-dir', '--allow', '--trust', '--workspace', '--force', '--mode']) {
    assert.ok(!a.includes(flag));
  }
});

test('CA-05: Grok reanuda con --resume y la carpeta va en --cwd', () => {
  for (const mode of ['read', 'write']) {
    const a = d.argsFor('cursor', { flavor: 'grok', model: 'm', mode, cwd: '/w', prompt: 'P', sessionId: 'abc' });
    assert.equal(a[a.indexOf('--resume') + 1], 'abc');
    assert.equal(a[a.indexOf('--cwd') + 1], '/w');
    assert.ok(!a.includes('--session-id') && !a.includes('-s'));
    assert.equal(a.at(-1), 'P');
    assert.ok(!d.argsFor('cursor', { flavor: 'grok', model: 'm', mode, cwd: '/w', prompt: 'P' }).includes('--resume'));
    assert.ok(!d.argsFor('cursor', { flavor: 'grok', model: 'm', mode, cwd: '/w', prompt: 'P', sessionId: '' }).includes('--resume'));
  }
});

test('CA-06: el defecto de Grok es grok-4.7-high, salvo variable o modelo explícito', () => {
  withEnv({ AGENTS_RAM_CURSOR_MODEL: undefined }, () => {
    assert.equal(d.modelFor('cursor', 'grok'), 'grok-4.7-high');
    assert.equal(d.modelFor('cursor', 'grok', ''), 'grok-4.7-high');
    assert.equal(d.modelFor('cursor', 'grok', 'cursor-grok-4.6-high'), 'cursor-grok-4.6-high');
  });
  withEnv({ AGENTS_RAM_CURSOR_MODEL: 'otro' }, () => {
    assert.equal(d.modelFor('cursor', 'grok'), 'otro');
    assert.equal(d.modelFor('cursor', 'grok', 'cursor-grok-4.6-high'), 'cursor-grok-4.6-high');
  });
  assert.equal(d.DEFAULT_MODELS.grok, 'grok-4.7-high');
});

test('CA-07: la CLI de Cursor sigue en cursor-grok-4.6-high y Claude en sonnet', () => {
  withEnv({ AGENTS_RAM_CURSOR_MODEL: undefined, AGENTS_RAM_CLAUDE_MODEL: undefined }, () => {
    assert.equal(d.modelFor('cursor', 'cursor'), 'cursor-grok-4.6-high');
    assert.equal(d.modelFor('cursor', undefined), 'cursor-grok-4.6-high');
    assert.equal(d.modelFor('claude', null), 'sonnet');
  });
  withEnv({ AGENTS_RAM_CURSOR_MODEL: 'otro' }, () => {
    assert.equal(d.modelFor('cursor', 'cursor'), 'otro');
    assert.equal(d.modelFor('cursor', undefined), 'otro');
  });
  withEnv({ AGENTS_RAM_CLAUDE_MODEL: undefined }, () => {
    assert.equal(d.modelFor('claude', null, 'opus'), 'opus');
  });
});

test('CA-09: un objeto pretty-printed se lee entero, también con llaves dentro de cadenas', () => {
  const fixtureA = [
    'ruido { con llave a mitad de línea',
    '{',
    '  "type": "result",',
    '  "subtype": "success",',
    '  "is_error": false,',
    '  "result": "informe",',
    '  "session_id": "abc123",',
    '  "usage": {',
    '    "input_tokens": 1,',
    '    "server_tool_use": { "web_search_requests": 0 }',
    '  }',
    '}',
    'fin',
  ].join('\n');
  const parsed = d.parseResult(fixtureA);
  assert.equal(parsed.result, 'informe');
  assert.equal(parsed.session_id, 'abc123');
  const ok = d.classify({ code: 0, out: fixtureA, err: '' });
  assert.deepEqual(ok, { ok: true, text: 'informe', sessionId: 'abc123' });
  assert.equal(ok.why, undefined);
  assert.ok(!String(ok.why || '').includes('terminó con código 0'));
  const fixtureB = `{ sin cerrar\n${JSON.stringify({
    type: 'result', is_error: false, result: 'llaves } { y "comillas"\nsalto', session_id: 'b',
  }, null, 2)}`;
  assert.equal(d.parseResult(fixtureB).result, 'llaves } { y "comillas"\nsalto');
});

test('CA-10: type error es fallo y el mensaje es el del objeto', () => {
  const out = JSON.stringify({ type: 'error', message: "Couldn't start session: x" });
  for (const code of [0, 1]) {
    const c = d.classify({ code, out, err: '' });
    assert.equal(c.ok, false);
    assert.match(c.why, /Couldn't start session: x/);
  }
});

test('CA-11: is_error true devuelve el result; sin is_error no hay éxito', () => {
  const c = d.classify({
    code: 0,
    out: JSON.stringify({ type: 'result', is_error: true, result: 'falló el turno' }),
    err: '',
  });
  assert.equal(c.ok, false);
  assert.match(c.why, /falló el turno/);
  const missing = d.classify({
    code: 0,
    out: JSON.stringify({ type: 'result', result: 'x' }),
    err: '',
  });
  assert.equal(missing.ok, false);
});

test('CA-12: permission required con código 0 es error', () => {
  const c = d.classify({
    code: 0,
    out: JSON.stringify({ type: 'result', is_error: false, result: 'texto', session_id: 's' }),
    err: 'permission required: Edit calc.py was not run, as a headless run cannot ask for approval',
  });
  assert.equal(c.ok, false);
  assert.match(c.why, /permission required/);
});

test('CA-13: otra advertencia no anula el éxito; el código no manda', () => {
  const out = JSON.stringify({ type: 'result', is_error: false, result: 'listo', session_id: 's' });
  const warn = d.classify({ code: 0, out, err: 'warning: --tools entry "Read" names no tool' });
  assert.equal(warn.ok, true);
  assert.equal(warn.text, 'listo');
  const nonzero = d.classify({ code: 1, out, err: '' });
  assert.equal(nonzero.ok, true);
  assert.equal(nonzero.text, 'listo');
  const boom = d.classify({ code: 1, out: 'no', err: 'boom' });
  assert.equal(boom.ok, false);
  assert.match(boom.why, /boom/);
});

test('CA-14: stdout ilegible y stderr vacío conservan «terminó con código 0»', () => {
  const c = d.classify({ code: 0, out: 'no es json', err: '' });
  assert.equal(c.ok, false);
  assert.equal(c.why, 'terminó con código 0');
});

test('CA-15: la salida real de Claude se clasifica igual y flavor no le cambia los argumentos', () => {
  const ok = d.classify({
    code: 0,
    out: '{"type":"result","subtype":"success","is_error":false,"result":"ok","session_id":"c1"}\n',
    err: '',
  });
  assert.deepEqual(ok, { ok: true, text: 'ok', sessionId: 'c1' });
  const bad = d.classify({
    code: 0,
    out: '{"type":"result","subtype":"error_during_execution","is_error":true,"result":"boom"}',
    err: '',
  });
  assert.equal(bad.ok, false);
  assert.match(bad.why, /boom/);
  const fields = { model: 'sonnet', mode: 'read', prompt: 'P', cwd: '/w', sessionId: 'abc' };
  assert.deepEqual(d.argsFor('claude', { ...fields, flavor: 'grok' }), d.argsFor('claude', fields));
  assert.deepEqual(
    d.argsFor('claude', { ...fields, mode: 'write', flavor: 'grok' }),
    d.argsFor('claude', { ...fields, mode: 'write' }),
  );
});

test('RNF-02: la sonda reconoce grok y resuelve null si el plazo vence', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-ram-probe-'));
  const ver = path.join(dir, 'ver');
  const lento = path.join(dir, 'lento');
  fs.writeFileSync(ver, '#!/bin/sh\necho "grok 9.9 (test)"\n');
  fs.writeFileSync(lento, '#!/bin/sh\nexec sleep 5\n');
  fs.chmodSync(ver, 0o755);
  fs.chmodSync(lento, 0o755);
  try {
    assert.equal(d.flavorFromVersion(await d.probeVersion(ver)), 'grok');
    const t0 = Date.now();
    assert.equal(await d.probeVersion(lento, 200), null);
    assert.ok(Date.now() - t0 < 2000);
    assert.ok(d.PROBE_TIMEOUT_MS <= 10000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('tope de la delegación: 60 min por defecto, variable y valor pedido', () => {
  withEnv({ AGENTS_RAM_DELEGATE_TIMEOUT_MIN: undefined }, () => {
    assert.strictEqual(d.DEFAULT_TIMEOUT_MIN, 60);
    assert.strictEqual(d.timeoutMinutes(), 60);
    assert.strictEqual(d.timeoutMinutes('90'), 90);
  });
  withEnv({ AGENTS_RAM_DELEGATE_TIMEOUT_MIN: '30' }, () => {
    assert.strictEqual(d.timeoutMinutes(), 30);
    assert.strictEqual(d.timeoutMinutes(120), 120, 'el valor pedido gana a la variable');
    assert.strictEqual(d.timeoutMinutes('abc'), 30, 'un valor inválido cae a la variable');
    assert.strictEqual(d.timeoutMinutes(0), 30);
    assert.strictEqual(d.timeoutMinutes(5000), 30, 'más de 1440 min se ignora');
  });
  withEnv({ AGENTS_RAM_DELEGATE_TIMEOUT_MIN: 'nada' }, () => {
    assert.strictEqual(d.timeoutMinutes(), 60, 'variable inválida cae a 60');
  });
});

test('rechazo por política del proveedor: se marca como bloqueado, no como fallo genérico', () => {
  const msg = "Request blocked: We are unable to complete this request because it was blocked under the model provider's usage policy.";
  const c = d.classify({ code: 1, out: JSON.stringify({ type: 'result', is_error: true, result: msg }), err: '' });
  assert.equal(c.ok, false);
  assert.equal(c.blocked, true);
  assert.ok(c.why.startsWith(`${d.BLOCKED_PREFIX}: Request blocked`));
  const viaErr = d.classify({ code: 1, out: '', err: msg });
  assert.equal(viaErr.blocked, true);
  // Un fallo cualquiera sigue siendo fallo.
  const other = d.classify({ code: 1, out: JSON.stringify({ type: 'result', is_error: true, result: 'falló el turno' }), err: '' });
  assert.equal(other.blocked, undefined);
  assert.doesNotMatch(other.why, /Bloqueado/);
});

test('Codex: lectura con sandbox read-only, escritura con workspace-write y la sesión se retoma con exec resume', () => {
  const read = d.argsFor('codex', { model: 'codex', mode: 'read', cwd: '/w', prompt: 'P' });
  assert.deepStrictEqual(read.slice(0, 2), ['exec', '--json']);
  assert.strictEqual(values(read, '--sandbox'), 'read-only');
  assert.strictEqual(values(read, '-C'), '/w');
  assert.ok(!read.includes('--model'), 'sin modelo pedido se usa el de config.toml');
  assert.deepStrictEqual(read.slice(-2), ['--', 'P']);
  const write = d.argsFor('codex', { model: 'gpt-5.5', mode: 'write', cwd: '/w', prompt: 'P' });
  assert.strictEqual(values(write, '--sandbox'), 'workspace-write');
  assert.strictEqual(values(write, '--model'), 'gpt-5.5');
  const resumed = d.argsFor('codex', { model: 'codex', mode: 'read', cwd: '/w', prompt: 'P', sessionId: 'abc' });
  assert.deepStrictEqual(resumed.slice(0, 2), ['exec', 'resume']);
  assert.ok(!resumed.includes('--sandbox') && !resumed.includes('-C'), 'exec resume no acepta --sandbox ni -C');
  assert.strictEqual(values(resumed, '-c'), 'sandbox_mode="read-only"');
  assert.deepStrictEqual(resumed.slice(-3), ['abc', '--', 'P']);
});

test('Codex: modelo por defecto y AGENTS_RAM_CODEX_MODEL', () => {
  withEnv({ AGENTS_RAM_CODEX_MODEL: undefined }, () => assert.strictEqual(d.modelFor('codex', null, undefined), 'codex'));
  withEnv({ AGENTS_RAM_CODEX_MODEL: 'gpt-5.5' }, () => assert.strictEqual(d.modelFor('codex', null, undefined), 'gpt-5.5'));
  assert.strictEqual(d.modelFor('codex', null, 'o4'), 'o4');
});

test('Codex: lee la respuesta y el thread_id del JSONL; turn.failed es error; un error suelto con reintento no', () => {
  const ok = [
    '{"type":"thread.started","thread_id":"t-1"}',
    '{"type":"turn.started"}',
    '{"type":"error","message":"Reconnecting... 1/5"}',
    '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"Hecho"}}',
    '{"type":"turn.completed","usage":{}}',
  ].join('\n');
  assert.deepStrictEqual(d.classifyCodex({ code: 0, out: ok, err: 'Reading additional input from stdin...' }), { ok: true, text: 'Hecho', sessionId: 't-1' });
  const bad = '{"type":"thread.started","thread_id":"t-2"}\n{"type":"turn.failed","error":{"message":"quota exceeded"}}';
  assert.deepStrictEqual(d.classifyCodex({ code: 1, out: bad, err: '' }), { ok: false, why: 'quota exceeded' });
  const policy = '{"type":"turn.failed","error":{"message":"This request violates our usage policy"}}';
  assert.strictEqual(d.classifyCodex({ code: 1, out: policy, err: '' }).blocked, true);
  assert.strictEqual(d.classifyCodex({ code: 2, out: '', err: 'Reading additional input from stdin...\nNot logged in' }).why, 'Not logged in');
});

test('Codex figura entre los destinos', () => {
  assert.ok(d.TARGETS.includes('codex'));
  assert.ok('codex' in d.available());
});
