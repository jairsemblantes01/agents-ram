// Puente entre agentes (lib/delegate.js): argumentos de cada CLI según el modo,
// instrucciones de lectura/escritura, freno a la recursión y CLI ausente. Sin llamar a ningún modelo.
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');

const d = require('../lib/delegate');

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

test('el resultado se lee de la última línea JSON', () => {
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
    await assert.rejects(d.delegate({ to: 'otro', task: 'x' }), /cursor o claude/);
    await assert.rejects(d.delegate({ to: 'cursor', task: 'x', mode: 'todo' }), /read o write/);
  } finally {
    if (prev.depth === undefined) delete process.env[d.DEPTH_VAR]; else process.env[d.DEPTH_VAR] = prev.depth;
    process.env.PATH = prev.path;
    process.env.HOME = prev.home;
  }
});
