// Biblioteca global: siempre con un home y una biblioteca temporales.
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');

const lib = require('../lib/library');

function sandbox(clients = ['.claude', '.cursor', '.codex', '.config/opencode']) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-ram-lib-'));
  const home = path.join(root, 'home');
  for (const c of clients) fs.mkdirSync(path.join(home, c), { recursive: true });
  return { home, libDir: path.join(root, 'library') };
}

const SKILL = '---\ndescription: Commits con Conventional Commits en español\n---\n\n# Commits\n\nUsa feat:, fix:...\n';
const AGENT = '---\ndescription: "Revisa: coordina subagentes de revisión"\ntools: [Read, Grep, Glob]\ncodex_model: gpt-5\n---\n\nEres el orquestador de revisiones.\n';

test('parseYamlLite: escalares, comillas, listas, bloques y comentarios', () => {
  const d = lib.parseYamlLite([
    'name: x', 'description: "con: dos puntos"', 'tools: [Read, Grep]', 'other:', '  - a', '  - b',
    'long: >', '  línea uno', '  línea dos', '# comentario', 'readonly: true', "single: 'it''s'",
  ].join('\n'));
  assert.deepStrictEqual(d, {
    name: 'x', description: 'con: dos puntos', tools: ['Read', 'Grep'], other: ['a', 'b'],
    long: 'línea uno línea dos', readonly: true, single: "it's",
  });
});

test('writeItem fija el name, exige description y valida el nombre', () => {
  const o = sandbox();
  const it = lib.writeItem('skills', 'commits', SKILL, o);
  assert.match(it.content, /^---\nname: commits\n/);
  assert.deepStrictEqual(it.clients, lib.CLIENT_IDS);
  assert.throws(() => lib.writeItem('skills', '../x', SKILL, o), /no válido/);
  assert.throws(() => lib.writeItem('agents', 'sin-desc', '---\nname: a\n---\nhola', o), /description/);
});

test('sync: enlaza skills sin duplicar para OpenCode, genera agentes por cliente y es idempotente', () => {
  const o = sandbox();
  lib.writeItem('skills', 'commits', SKILL, o);
  lib.writeItem('agents', 'revisor', AGENT, o);
  const report = lib.sync(o);
  assert.ok(report.every((r) => r.status === 'create'), JSON.stringify(report));

  const src = path.join(o.libDir, 'skills', 'commits');
  for (const d of ['.claude/skills', '.cursor/skills', '.agents/skills']) {
    assert.strictEqual(fs.readlinkSync(path.join(o.home, d, 'commits')), src);
  }
  assert.ok(!fs.existsSync(path.join(o.home, '.config/opencode/skills/commits')), 'OpenCode ya lo lee de ~/.claude/skills');

  const claude = fs.readFileSync(path.join(o.home, '.claude/agents/revisor.md'), 'utf-8');
  assert.match(claude, new RegExp(lib.MARK));
  assert.match(claude, /^name: revisor$/m);
  assert.match(claude, /^tools: Read, Grep, Glob$/m);
  assert.match(claude, /Eres el orquestador de revisiones\.\n$/);
  assert.match(fs.readFileSync(path.join(o.home, '.cursor/agents/revisor.md'), 'utf-8'), /^readonly: true$/m);
  const oc = fs.readFileSync(path.join(o.home, '.config/opencode/agents/revisor.md'), 'utf-8');
  assert.match(oc, /^mode: subagent$/m);
  assert.match(oc, /^ {2}edit: deny$/m);
  assert.doesNotMatch(oc, /^name:/m);
  const codex = fs.readFileSync(path.join(o.home, '.codex/agents/revisor.toml'), 'utf-8');
  assert.match(codex, /^description = "Revisa: coordina subagentes de revisión"$/m);
  assert.match(codex, /^model = "gpt-5"$/m);
  assert.match(codex, /^sandbox_mode = "read-only"$/m);
  assert.match(codex, /^developer_instructions = "Eres el orquestador de revisiones\."$/m);

  assert.ok(lib.sync(o).every((r) => r.status === 'ok'));
});

test('sync: respeta `clients`, los clientes no instalados y lo ajeno (conflicto)', () => {
  const o = sandbox(['.claude', '.cursor']);
  fs.mkdirSync(path.join(o.home, '.cursor/agents'), { recursive: true });
  fs.writeFileSync(path.join(o.home, '.cursor/agents/revisor.md'), '---\nname: revisor\n---\nmío');
  lib.writeItem('agents', 'revisor', AGENT, o);
  lib.writeItem('skills', 'solo-claude', SKILL.replace('---\n\n', 'clients: [claude]\n---\n\n'), o);

  const report = lib.sync(o);
  const cursorAgent = report.find((r) => r.kind === 'agents' && r.clients[0] === 'cursor');
  assert.strictEqual(cursorAgent.status, 'conflict');
  assert.strictEqual(fs.readFileSync(path.join(o.home, '.cursor/agents/revisor.md'), 'utf-8'), '---\nname: revisor\n---\nmío');
  assert.ok(!report.some((r) => r.clients.includes('codex') || r.clients.includes('opencode')));
  assert.ok(fs.existsSync(path.join(o.home, '.claude/skills/solo-claude')));
  assert.ok(!fs.existsSync(path.join(o.home, '.cursor/skills/solo-claude')));
});

test('sync quita lo que ya no está en la biblioteca; unsync quita todo lo propio y nada ajeno', () => {
  const o = sandbox();
  lib.writeItem('skills', 'commits', SKILL, o);
  lib.writeItem('agents', 'revisor', AGENT, o);
  lib.sync(o);
  fs.mkdirSync(path.join(o.home, '.claude/skills/ajena'), { recursive: true });
  fs.writeFileSync(path.join(o.home, '.claude/skills/ajena/SKILL.md'), '---\ndescription: x\n---\n');

  lib.deleteItem('agents', 'revisor', o);
  const removed = lib.sync(o).filter((r) => r.status === 'remove');
  assert.strictEqual(removed.length, 4);
  assert.ok(!fs.existsSync(path.join(o.home, '.codex/agents/revisor.toml')));

  lib.unsync(o);
  assert.ok(!fs.existsSync(path.join(o.home, '.claude/skills/commits')));
  assert.ok(fs.existsSync(path.join(o.home, '.claude/skills/ajena/SKILL.md')));
  assert.ok(fs.existsSync(path.join(o.libDir, 'skills/commits/SKILL.md')), 'la biblioteca queda intacta');
});

test('discover + importItem: copia la skill, respalda sus copias enlazadas y la reparte', () => {
  const o = sandbox(['.claude', '.cursor']);
  const real = path.join(o.home, '.agents/skills/vieja');
  fs.mkdirSync(path.join(real, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(real, 'SKILL.md'), '---\nname: vieja\ndescription: d\n---\nx');
  fs.writeFileSync(path.join(real, 'scripts/a.sh'), 'echo');
  fs.mkdirSync(path.join(o.home, '.claude/skills'), { recursive: true });
  fs.mkdirSync(path.join(o.home, '.cursor/skills'), { recursive: true });
  fs.symlinkSync(real, path.join(o.home, '.claude/skills/vieja'));
  fs.symlinkSync('../../.claude/skills/vieja', path.join(o.home, '.cursor/skills/vieja'));

  const found = lib.discover(o).find((r) => r.name === 'vieja');
  assert.deepStrictEqual(found.clients.sort(), ['claude', 'cursor']);

  const res = lib.importItem('skills', 'vieja', path.join(o.home, '.claude/skills/vieja'), o);
  assert.deepStrictEqual(res.item.files, ['scripts/a.sh']);
  assert.strictEqual(res.moved.length, 2);
  assert.ok(fs.existsSync(path.join(o.home, '.agents/skills/vieja/SKILL.md')), 'el original fuera de los clientes no se toca');
  const report = lib.sync(o);
  assert.ok(report.every((r) => r.status === 'create'), JSON.stringify(report));
  assert.ok(!lib.discover(o).some((r) => r.name === 'vieja'));
});

test('importItem de un agente de Claude lo pasa al formato de la biblioteca', () => {
  const o = sandbox(['.claude']);
  fs.mkdirSync(path.join(o.home, '.claude/agents'), { recursive: true });
  const f = path.join(o.home, '.claude/agents/rev.md');
  fs.writeFileSync(f, '---\nname: rev\ndescription: Revisa código\ntools: Read, Grep\nmodel: sonnet\n---\n\nInstrucciones.\n');
  const { item } = lib.importItem('agents', 'rev', f, o);
  assert.deepStrictEqual(item.data.tools, ['Read', 'Grep']);
  assert.strictEqual(item.data.model, 'sonnet');
  assert.ok(!fs.existsSync(f));
  lib.sync(o);
  assert.match(fs.readFileSync(f, 'utf-8'), /^model: sonnet$/m);
});

test('uploadItem: skill con archivos, rutas peligrosas, nombre existente y reemplazo', () => {
  const o = sandbox(['.claude']);
  const b64 = (s) => Buffer.from(s).toString('base64');
  const it = lib.uploadItem('skills', 'subida', SKILL, { ...o, files: [{ path: 'scripts/run.sh', data: b64('echo hi') }] });
  assert.deepStrictEqual(it.files, ['scripts/run.sh']);
  assert.strictEqual(fs.readFileSync(path.join(o.libDir, 'skills/subida/scripts/run.sh'), 'utf-8'), 'echo hi');

  for (const bad of ['../fuera.sh', '/etc/passwd', 'a/../../b', 'a\\b', '', 'SKILL.md']) {
    assert.throws(() => lib.uploadItem('skills', 'otra', SKILL, { ...o, files: [{ path: bad, data: b64('x') }] }), /no válida|SKILL\.md/, bad);
  }
  assert.ok(!fs.existsSync(path.join(o.libDir, 'skills/otra')), 'si algo falla no queda nada a medias');
  assert.ok(!fs.existsSync(path.join(o.libDir, 'fuera.sh')));

  assert.throws(() => lib.uploadItem('skills', 'subida', SKILL, o), (e) => e.code === 'EXISTS');
  assert.throws(() => lib.uploadItem('skills', 'subida', '---\nname: x\n---\nsin descripción', { ...o, replace: true }), /description/);
  assert.ok(fs.existsSync(path.join(o.libDir, 'skills/subida/scripts/run.sh')), 'una subida inválida no borra la existente');

  const onlyMd = lib.uploadItem('skills', 'subida', SKILL.replace('Commits', 'Otra cosa'), { ...o, replace: true });
  assert.deepStrictEqual(onlyMd.files, ['scripts/run.sh'], 'reemplazar solo el SKILL.md conserva sus archivos');
  assert.match(onlyMd.content, /Otra cosa/);
  const whole = lib.uploadItem('skills', 'subida', SKILL, { ...o, replace: true, files: [{ path: 'ref.md', data: b64('r') }] });
  assert.deepStrictEqual(whole.files, ['ref.md'], 'reemplazar con carpeta sustituye la skill entera');
  assert.throws(() => lib.uploadItem('agents', 'a', AGENT, { ...o, files: [{ path: 'x', data: '' }] }), /un solo archivo/);
  assert.strictEqual(lib.uploadItem('agents', 'a', AGENT, o).data.codex_model, 'gpt-5');
});
