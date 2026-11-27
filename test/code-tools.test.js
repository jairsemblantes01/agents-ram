// graphify y codebase-memory-mcp en los repos del equipo (con versiones de prueba de ambos).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-ram-ct-'));
process.env.AGENTS_RAM_DB_DIR = path.join(dir, 'db');
const ct = require('../lib/code-tools');

function stub(name, body) {
  const f = path.join(dir, 'bin', name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 });
  return f;
}

test('prepara los repos: índice, grafo sin IA, hook de git y graphify-out fuera de git; avisa lo que falta', () => {
  const log = path.join(dir, 'calls.log');
  const graphify = stub('graphify', `
const fs = require('fs'); const path = require('path');
const [cmd, a] = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, 'graphify ' + process.argv.slice(2).join(' ') + ' @' + process.cwd() + '\\n');
if (cmd === 'update') { fs.mkdirSync(path.join(a, 'graphify-out'), { recursive: true }); fs.writeFileSync(path.join(a, 'graphify-out', 'graph.json'), '{}'); }
if (cmd === 'hook' && a === 'install') { fs.mkdirSync('.git/hooks', { recursive: true }); fs.writeFileSync('.git/hooks/post-commit', '#!/bin/sh\\ngraphify update .\\n'); fs.appendFileSync('.gitattributes', 'graphify-out/graph.json merge=graphify\\n'); }`);
  const cbm = stub('codebase-memory-mcp', `
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, 'cbm ' + args.join(' ') + '\\n');
const db = ${JSON.stringify(path.join(dir, 'cbm-index.json'))};
const roots = fs.existsSync(db) ? JSON.parse(fs.readFileSync(db, 'utf-8')) : [${JSON.stringify(path.join(dir, 'ya-indexado'))}];
if (args.includes('list_projects')) console.log(JSON.stringify({ projects: roots.map((r) => ({ root_path: r })) }));
if (args.includes('index_repository')) { roots.push(JSON.parse(args[args.length - 1]).repo_path); fs.writeFileSync(db, JSON.stringify(roots)); console.log(JSON.stringify({ status: 'indexed' })); }`);

  const repo = (name) => { const r = path.join(dir, name); fs.mkdirSync(r, { recursive: true }); execFileSync('git', ['-C', r, 'init', '-q']); return r; };
  const a = repo('api');
  const b = repo('ya-indexado');
  const r = ct.prepare([{ project: 'bio', root: a }, { project: 'bio', root: b }, { project: 'bio', root: path.join(dir, 'no-es-repo') }], { bins: { graphify, cbm } });

  assert.deepStrictEqual(r.tools, { graphify: true, 'codebase-memory-mcp': true });
  assert.deepStrictEqual(Object.keys(r.repos).sort(), [a, b].sort(), 'solo repos de git');
  assert.deepStrictEqual([r.repos[a].indexed, r.repos[a].graph, r.repos[a].hook], [true, true, true]);
  const calls = fs.readFileSync(log, 'utf-8');
  assert.match(calls, new RegExp(`cbm cli --quiet index_repository .*${a.replace(/[/.]/g, '\\$&')}`));
  assert.doesNotMatch(calls, /index_repository[^\n]*ya-indexado/, 'lo ya indexado no se vuelve a indexar');
  assert.match(calls, new RegExp(`graphify hook install @${a.replace(/[/.]/g, '\\$&')}`), 'el hook se instala dentro del repo');
  assert.match(fs.readFileSync(path.join(a, '.git', 'info', 'exclude'), 'utf-8'), /\/graphify-out\//);
  assert.ok(!fs.existsSync(path.join(a, '.gitattributes')), 'la regla de combinación (inútil sin versionar el grafo) no deja archivos a la vista');
  assert.strictEqual(execFileSync('git', ['-C', a, 'status', '--porcelain'], { encoding: 'utf-8' }), '', 'git no ve cambios en el repo');
  // Si el repo ya tenía .gitattributes, solo se quita la línea de graphify.
  const c = repo('con-attrs');
  fs.writeFileSync(path.join(c, '.gitattributes'), '*.png binary\n');
  ct.prepare([{ project: 'bio', root: c }], { bins: { graphify, cbm } });
  assert.strictEqual(fs.readFileSync(path.join(c, '.gitattributes'), 'utf-8'), '*.png binary\n');

  // Segunda vez: nada que hacer.
  fs.writeFileSync(log, '');
  ct.prepare([{ project: 'bio', root: a }], { bins: { graphify, cbm } });
  assert.doesNotMatch(fs.readFileSync(log, 'utf-8'), /update|index_repository|hook install/);
  assert.strictEqual(fs.readFileSync(path.join(a, '.git', 'info', 'exclude'), 'utf-8').split('/graphify-out/').length, 2, 'sin duplicar');
  assert.strictEqual(ct.readStatus().repos[a].graph, true);

  // Sin herramientas instaladas: no hace nada en los repos y dice cómo instalarlas.
  const none = ct.prepare([{ project: 'bio', root: repo('web') }], { bins: { graphify: null, cbm: null } });
  assert.deepStrictEqual(none.tools, { graphify: false, 'codebase-memory-mcp': false });
  assert.ok(!fs.existsSync(path.join(dir, 'web', 'graphify-out')));
  const miss = ct.missing({ graphify: null, cbm: null });
  assert.deepStrictEqual(miss.map((m) => m.name), ['graphify', 'codebase-memory-mcp']);
  assert.ok(miss[0].install.some((l) => /uv tool install graphifyy/.test(l)));
});
