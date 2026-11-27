// Modelo local (Ollama) opcional: apagado no se contacta nunca; por función.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const test = require('node:test');
const assert = require('node:assert');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-ram-ai-'));
process.env.AGENTS_RAM_DB_DIR = dir;
delete process.env.AGENTS_RAM_LOCAL_AI;
delete process.env.AGENTS_RAM_DISTILL;

// Un "Ollama" falso que cuenta las peticiones que recibe.
let hits = 0;
const fake = http.createServer((req, res) => {
  hits += 1;
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'nomic-embed-text:latest' }] }));
  return res.end(JSON.stringify({ embedding: new Array(768).fill(0.1) }));
});

test('modelo local: encendido por defecto, se apaga entero o por función y apagado no contacta a Ollama', async (t) => {
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  t.after(() => fake.close());
  process.env.OLLAMA_URL = `http://127.0.0.1:${fake.address().port}`;
  const ai = require('../lib/local-ai');
  const { embed } = require('../lib/embeddings');

  assert.deepStrictEqual(ai.settings().effective, ai.DEFAULTS);
  assert.ok(await embed('hola'), 'encendido: usa Ollama');
  assert.ok(hits > 0);

  // Apagado general: ni una petición, también en la detección.
  ai.save({ enabled: false });
  hits = 0;
  assert.strictEqual(await embed('hola'), null);
  const d = await ai.detect();
  assert.deepStrictEqual([d.checked, d.running, hits], [false, false, 0]);
  for (const f of ai.FEATURES) assert.strictEqual(ai.allowed(f), false);

  // Encendido, pero sin los hechos (el modelo pesado): la búsqueda sigue.
  ai.save({ enabled: true, distill: false });
  assert.strictEqual(ai.allowed('embeddings'), true);
  assert.strictEqual(ai.allowed('distill'), false);
  assert.ok(await embed('hola'));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(ai.file(), 'utf-8')), { enabled: true, embeddings: true, distill: false, reportSummary: true });

  // Las variables de entorno mandan y se dice quién lo apagó.
  process.env.AGENTS_RAM_LOCAL_AI = '0';
  assert.deepStrictEqual([ai.allowed('embeddings'), ai.settings().forced.enabled], [false, 'AGENTS_RAM_LOCAL_AI=0']);
  delete process.env.AGENTS_RAM_LOCAL_AI;

  assert.throws(() => ai.save({ otra: true }), /Ajuste desconocido/);
  assert.strictEqual(ai.ALIASES.hechos, 'distill');
});
