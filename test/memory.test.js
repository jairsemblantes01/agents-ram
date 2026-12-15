// Usa una base temporal: nunca toca la memoria real.
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');

process.env.AGENTS_RAM_DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-ram-test-'));

const {
  openDb, addObservation, recentObservations, recentMeaningful, hybridSearch, pruneToolUse,
} = require('../lib/db');
const { shouldEmbed, missingEmbeddings, addEmbedding, lastSummaryOfSession } = require('../lib/db');
const {
  redactSecrets, stripPrivate, truncateMiddle, significantTerms, summarizeToolUse, dedupeSimilar,
} = require('../lib/summarize');

const HOME = os.homedir();
const P = (...s) => path.join(HOME, 'proj', ...s);

test('redactSecrets: llaves, JWT, URLs con clave y pares NOMBRE: valor', () => {
  const cases = [
    'client GOCSPX-abcdefghij1234567890',
    'key sk-ant-api03-abcdefghijklmnop',
    'Authorization: Bearer abcdefghijklmnopqrstuvwxyz',
    'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop',
    'mongodb://app:hunter2pass@mongodb:27017/db',
    'hex deadbeefcafebabe0123456789abcdefdeadbeefcafebabe0123456789abcdef',
    'SMTP_SECRET_KEY: "q7Wv2LmN9xKp4RtZ8bYc"',
    'ADMIN_PASSWORD=NotARealPass42!',
  ];
  for (const c of cases) {
    const out = redactSecrets(c);
    assert.match(out, /\[redacted\]/, c);
    assert.doesNotMatch(out, /GOCSPX-abc|sk-ant-api03|abcdefghijklmnopqrstuvwxyz|hunter2pass|deadbeefcafe|q7Wv2LmN9x|NotARealPass42/, out);
  }
});

test('redactSecrets: no toca texto normal ni nombres de variables sin valor', () => {
  const ok = 'FRONTEND_URL: https://app.example.com y RENTALS_FRONTEND_URL apuntan al front';
  assert.strictEqual(redactSecrets(ok), ok);
});

test('stripPrivate también redacta secretos', () => {
  assert.doesNotMatch(stripPrivate('<private>x</private> token=abcdef123456'), /abcdef123456|>x</);
});

test('las herramientas de Grok se resumen como las de Claude', () => {
  assert.strictEqual(summarizeToolUse('read_file', { target_file: '/p/a.js', limit: 30 }), 'Read /p/a.js');
  assert.match(summarizeToolUse('grep', { pattern: 'modelo', path: '/p' }), /^Searched for "modelo" in \/p$/);
  assert.match(summarizeToolUse('run_terminal_command', { command: 'node test', description: 'Pruebas' }), /^Bash: Pruebas — node test$/);
  assert.match(summarizeToolUse('list_dir', { pattern: '*.js' }), /^Listed files matching "\*\.js"$/);
});

test('un secreto largo en un comando se redacta antes de truncar', () => {
  const cmd = 'curl -H "x: ' + 'a'.repeat(170) + '" -d password=supersecreto123';
  const s = summarizeToolUse('Bash', { command: cmd });
  assert.doesNotMatch(s, /supersecreto123/);
});

test('truncateMiddle conserva principio y final', () => {
  const s = 'INICIO ' + 'x'.repeat(1000) + ' FINAL';
  const out = truncateMiddle(s, 100);
  assert.ok(out.length <= 100);
  assert.match(out, /^INICIO/);
  assert.match(out, /FINAL$/);
  assert.strictEqual(truncateMiddle('corto', 100), 'corto');
});

test('significantTerms quita palabras vacías y cortas', () => {
  assert.deepStrictEqual(significantTerms('existe algo más que se pueda mejorar?'), ['mejorar']);
  assert.deepStrictEqual(significantTerms('RENTALS_FRONTEND_URL del stack'), ['rentals_frontend_url', 'stack']);
  assert.ok(significantTerms('de la').length > 0, 'consulta solo de palabras vacías no queda vacía');
});

test('alcance por carpeta: padres e hijos comparten; ajenos y HOME no', () => {
  const db = openDb();
  const s = (p, t, kind = 'session_summary') => addObservation(db, { session_id: 'a', project_path: p, kind, summary: t });
  s(P(), 'raíz'); s(P('api'), 'api'); s(P('api', 'src'), 'src'); s(P('web'), 'web');
  s(P('otro_x'), 'otro'); s(HOME, 'home'); s(path.join(HOME, 'ajeno'), 'ajeno');

  const texts = (p) => recentObservations(db, { project_path: p, limit: 50 }).map((r) => r.summary).sort();
  assert.deepStrictEqual(texts(P('api')), ['api', 'raíz', 'src']);
  assert.deepStrictEqual(texts(P()), ['api', 'otro', 'raíz', 'src', 'web']);
  assert.deepStrictEqual(texts(HOME), ['home']);
  assert.deepStrictEqual(texts(P('ot_o_x')), ['raíz'], 'solo el padre: los _ de la ruta no actúan como comodín');
  assert.ok(recentMeaningful(db, { project_path: P('api'), limit: 5 }).length === 3);
});

test('hybridSearch exige 2 términos y no devuelve notas con una palabra suelta', async () => {
  const db = openDb();
  const p = P('busqueda');
  const add = (t) => addObservation(db, { session_id: 'b', project_path: p, kind: 'session_summary', summary: t });
  add('Cambié la letra del superadmin a Hanken Grotesk');
  add('El stack de acme necesita RENTALS_FRONTEND_URL en el servicio api');
  add('Deploy del stack acme sin la variable');

  const sinRuido = await hybridSearch(db, { query: 'existe algo más que se pueda mejorar en la letra?', project_path: p });
  assert.strictEqual(sinRuido.length, 0);

  const hits = await hybridSearch(db, { query: 'variable RENTALS_FRONTEND_URL del stack acme', project_path: p });
  assert.ok(hits.length >= 1);
  assert.ok(hits.every((h) => /acme/.test(h.summary)));
});

test('las llamadas a las herramientas de memoria no se guardan ni salen en búsquedas', async () => {
  for (const name of ['mcp__agents-ram__memory_search', 'mcp__agents-ram__memory_recent', 'MCP:memory_save']) {
    assert.strictEqual(summarizeToolUse(name, { query: 'agents ram' }), null, name);
  }
  assert.notStrictEqual(summarizeToolUse('mcp__otro__search', { query: 'x' }), null);

  const db = openDb();
  const p = P('memtools');
  addObservation(db, {
    session_id: 'm', project_path: p, kind: 'tool_use', tool_name: 'mcp__agents-ram__memory_search',
    summary: 'mcp__agents-ram__memory_search: query="agents ram funcionando hooks"',
  });
  addObservation(db, {
    session_id: 'm', project_path: p, kind: 'session_summary',
    summary: 'Agents Code funcionando: hooks instalados en los tres clientes',
  });
  const hits = await hybridSearch(db, { query: 'agents ram funcionando hooks', project_path: p });
  assert.ok(hits.length >= 1);
  assert.ok(hits.every((h) => h.kind !== 'tool_use'), JSON.stringify(hits));
});

test('pruneToolUse: dry-run no borra; apply borra solo tool_use viejos', () => {
  const db = openDb();
  const p = P('poda');
  const add = (kind, when) => {
    const id = addObservation(db, { session_id: 'c', project_path: p, kind, summary: kind });
    db.prepare('UPDATE observations SET created_at = datetime(\'now\', ?) WHERE id = ?').run(when, id);
  };
  add('tool_use', '-40 days'); add('tool_use', '-1 days'); add('session_summary', '-40 days');

  const count = () => db.prepare('SELECT COUNT(*) c FROM observations WHERE project_path = ?').get(p).c;
  assert.strictEqual(pruneToolUse(db, { days: 30 }), 1);
  assert.strictEqual(count(), 3);
  assert.strictEqual(pruneToolUse(db, { days: 30, dryRun: false }), 1);
  assert.strictEqual(count(), 2);
});

test('dedupeSimilar descarta la nota vieja que repite o contradice a una más nueva', () => {
  const rows = [
    { id: 3, summary: 'Respuesta de Claude: El servicio acme_api no tiene la variable RENTALS_FRONTEND_URL en el stack' },
    { id: 9, summary: 'Respuesta de Claude: El servicio acme_api ya tiene la variable RENTALS_FRONTEND_URL en el stack' },
    { id: 5, summary: 'Cambié la tipografía del superadmin a Hanken Grotesk' },
  ];
  assert.deepStrictEqual(dedupeSimilar(rows).map((r) => r.id), [9, 5]);
  assert.strictEqual(dedupeSimilar([rows[2]]).length, 1);
  const corto = [{ id: 1, summary: 'ok listo' }, { id: 2, summary: 'ok listo' }];
  assert.strictEqual(dedupeSimilar(corto).length, 2, 'textos muy cortos no se comparan');
});

test('shouldEmbed: ningún tool_use lleva vector; resúmenes y hechos sí', () => {
  assert.strictEqual(shouldEmbed({ kind: 'tool_use', tool_name: 'Read' }), false);
  assert.strictEqual(shouldEmbed({ kind: 'tool_use', tool_name: 'Bash' }), false);
  assert.strictEqual(shouldEmbed({ kind: 'session_summary' }), true);
  assert.strictEqual(shouldEmbed({ kind: 'fact' }), true);
});

test('missingEmbeddings: solo lo que debería tener vector, lo importante primero', () => {
  const db = openDb();
  if (!db.vecEnabled) return;
  const p = P('vectores');
  const add = (kind, tool_name, summary) => addObservation(db, { session_id: 'v', project_path: p, kind, tool_name, summary });
  const read = add('tool_use', 'Read', 'Read a.txt');
  const bash = add('tool_use', 'Bash', 'Bash: ls');
  const resumen = add('session_summary', null, 'resumen con vector pendiente');
  const hecho = add('session_summary', null, 'resumen ya embebido');
  addEmbedding(db, hecho, new Float32Array(768));

  const ids = missingEmbeddings(db, { limit: 100 }).map((r) => r.id).filter((id) => [read, bash, resumen, hecho].includes(id));
  assert.deepStrictEqual(ids, [resumen], 'ningún tool_use ni el ya embebido');
});

test('lastSummaryOfSession devuelve el último resumen de esa sesión', () => {
  const db = openDb();
  const add = (sid, t) => addObservation(db, { session_id: sid, project_path: P('ult'), kind: 'session_summary', summary: t });
  add('s1', 'primero'); add('s2', 'otra sesión'); add('s1', 'segundo');
  assert.strictEqual(lastSummaryOfSession(db, 's1'), 'segundo');
  assert.strictEqual(lastSummaryOfSession(db, 'nunca'), null);
});

test('buildGraph: une vecinos semánticos y la secuencia de una sesión, ignora tool_use', () => {
  const { buildGraph } = require('../lib/graph');
  const db = openDb();
  const vec = (...head) => { const v = new Float32Array(768); head.forEach((x, i) => { v[i] = x; }); return v; };
  const add = (sid, kind, summary, v) => {
    const id = addObservation(db, { session_id: sid, project_path: P('grafo'), kind, summary });
    addEmbedding(db, id, v);
    return id;
  };
  const a = add('g1', 'user_prompt', 'docker compose arriba', vec(1, 0.05));
  const b = add('g2', 'session_summary', 'levanté los contenedores', vec(1, 0.1));
  const c = add('g3', 'session_summary', 'receta de pan', vec(0, 0, 1));
  const tool = addObservation(db, { session_id: 'g1', project_path: P('grafo'), kind: 'tool_use', tool_name: 'Bash', summary: 'Bash: ls' });

  const g = buildGraph(db, { project_path: P('grafo') });
  const ids = g.nodes.map((n) => n.id);
  assert.deepStrictEqual(ids.sort(), [a, b, c].sort());
  assert.ok(!ids.includes(tool));
  const linked = (x, y) => g.edges.some((e) => (e.a === x && e.b === y) || (e.a === y && e.b === x));
  assert.ok(linked(a, b), 'vectores casi iguales deben unirse');
  assert.ok(!linked(a, c) && !linked(b, c), 'un tema ajeno queda aislado');
});

test('distill: parseFacts valida, limpia secretos y recorta', () => {
  const { parseFacts } = require('../lib/distill');
  const raw = JSON.stringify({ facts: [
    'La API se comunica con DeUna por RabbitMQ, no por HTTP',
    'corto',
    42,
    'La API se comunica con DeUna por RabbitMQ, no por HTTP',
    'Pendiente: rotar la clave, API_KEY=abcdefghijk123456 quedó en los logs',
    '/home/x/api/src/de-una.service.ts fue modificado',
    'Namespace tochealth en el clúster revisado',
  ] });
  const facts = parseFacts(raw);
  assert.strictEqual(facts.length, 2);
  assert.match(facts[1], /^Pendiente:/);
  assert.doesNotMatch(facts[1], /abcdefghijk123456/);
  assert.deepStrictEqual(parseFacts('no es json'), []);
  assert.deepStrictEqual(parseFacts('["un hecho suficientemente largo para guardarse"]').length, 1);
});

test('distill: destila una sesión inactiva, reemplaza hechos parecidos y no repite', async () => {
  const { pendingSessions, distillSession } = require('../lib/distill');
  const db = openDb();
  const p = P('destilar');
  const add = (sid, kind, summary, ago) => {
    const id = addObservation(db, { session_id: sid, project_path: p, kind, summary });
    db.prepare("UPDATE observations SET created_at = datetime('now', ?) WHERE id = ?").run(ago, id);
    return id;
  };
  add('vieja', 'fact', 'El servicio de pagos DeUna usa webhooks HTTP directos', '-3 days');
  add('d1', 'user_prompt', 'User asked: como se conecta la api con deuna', '-2 hours');
  add('d1', 'tool_use', 'Edited /x/de-una.service.ts', '-2 hours');
  add('d1', 'session_summary', 'Respuesta de Claude: la API usa RabbitMQ para hablar con DeUna', '-2 hours');
  add('activa', 'session_summary', 'Respuesta de Claude: algo en curso todavía', '-1 minutes');

  const pending = pendingSessions(db, { limit: 50 }).map((s) => s.session_id);
  assert.ok(pending.includes('d1'));
  assert.ok(!pending.includes('activa'), 'la sesión activa espera');

  let prompt = '';
  const generate = async (text) => {
    prompt = text;
    return JSON.stringify({ facts: ['El servicio de pagos DeUna usa RabbitMQ, no webhooks HTTP directos'] });
  };
  const s = pendingSessions(db, { limit: 50 }).find((x) => x.session_id === 'd1');
  const stored = await distillSession(db, s, { generate });
  assert.strictEqual(stored.length, 1);
  const date = db.prepare('SELECT created_at FROM observations WHERE id = ?').get(stored[0].id).created_at;
  assert.strictEqual(date, s.last_at, 'el hecho lleva la fecha de la sesión');
  assert.match(prompt, /archivos tocados en la sesión: \/x\/de-una.service.ts/);

  const facts = db.prepare("SELECT summary FROM observations WHERE kind = 'fact' AND project_path = ?").all(p);
  assert.deepStrictEqual(facts.map((f) => f.summary), ['El servicio de pagos DeUna usa RabbitMQ, no webhooks HTTP directos']);
  assert.ok(!pendingSessions(db, { limit: 50 }).some((x) => x.session_id === 'd1'), 'ya no está pendiente');

  // El modelo caído no marca la sesión: se reintenta luego.
  add('d2', 'session_summary', 'Respuesta de Claude: otra sesión terminada con contenido', '-1 hours');
  const s2 = pendingSessions(db, { limit: 50 }).find((x) => x.session_id === 'd2');
  assert.strictEqual(await distillSession(db, s2, { generate: async () => null }), null);
  assert.ok(pendingSessions(db, { limit: 50 }).some((x) => x.session_id === 'd2'));
});

test('hybridSearch: excludeKinds deja fuera tool_use y los hechos pesan más', async () => {
  const db = openDb();
  const p = P('pesos');
  addObservation(db, { session_id: 'w', project_path: p, kind: 'tool_use', tool_name: 'Bash', summary: 'Bash: curl rabbitmq deuna cola pagos' });
  addObservation(db, { session_id: 'w', project_path: p, kind: 'user_prompt', summary: 'User asked: rabbitmq deuna cola pagos' });
  addObservation(db, { session_id: 'w', project_path: p, kind: 'fact', summary: 'DeUna escucha la cola de pagos en rabbitmq' });
  const hits = await hybridSearch(db, { query: 'rabbitmq deuna cola pagos', project_path: p, excludeKinds: ['tool_use'] });
  assert.ok(hits.every((h) => h.kind !== 'tool_use'));
  assert.strictEqual(hits[0].kind, 'fact');
});

test('summarizeUserPrompt ignora los avisos que el cliente mete como mensaje', () => {
  const { summarizeUserPrompt } = require('../lib/summarize');
  assert.strictEqual(summarizeUserPrompt('<task-notification> <task-id>x</task-id> done</task-notification>'), null);
  assert.match(summarizeUserPrompt('hazlo'), /hazlo/);
});

test('compactVectors conserva los vectores vivos y la búsqueda sigue funcionando', () => {
  const { compactVectors, semanticSearchRaw } = require('../lib/db');
  const db = openDb();
  if (!db.vecEnabled) return;
  const p = P('compactar');
  const v = new Float32Array(768); v[0] = 1;
  const a = addObservation(db, { session_id: 'c', project_path: p, kind: 'fact', summary: 'vector vivo para compactar' });
  addEmbedding(db, a, v);
  const before = db.prepare('SELECT COUNT(*) n FROM observations_vec').get().n;
  assert.strictEqual(compactVectors(db), before);
  assert.ok(semanticSearchRaw(db, v, { limit: 5 }).some((r) => r.id === a));
});

test('etiquetas: carpetas hermanas comparten memoria solo si una etiqueta las une', async () => {
  const { setTag, listTags, tagsFor, deleteTag, overallStats } = require('../lib/db');
  const db = openDb();
  const app = P('miapp-tag', 'app');
  const api = P('miapp-tag', 'api');
  const otro = P('otro-tag');
  addObservation(db, { session_id: 't1', project_path: api, kind: 'note', summary: 'El endpoint de salud del api responde en /healthz' });
  addObservation(db, { session_id: 't2', project_path: otro, kind: 'note', summary: 'El endpoint de salud del otro responde en /ping' });

  const textOf = (rows) => rows.map((r) => r.summary).join(' | ');
  assert.doesNotMatch(textOf(recentMeaningful(db, { project_path: app, kinds: ['note'] })), /healthz/, 'sin etiqueta, app no ve a su hermana api');

  setTag(db, { tag: 'Mi App', roots: [P('miapp-tag')] });
  assert.match(textOf(recentMeaningful(db, { project_path: app, kinds: ['note'] })), /healthz/);
  assert.doesNotMatch(textOf(recentMeaningful(db, { project_path: app, kinds: ['note'] })), /ping/);
  const hits = await hybridSearch(db, { query: 'endpoint salud responde', project_path: app, vector: null });
  assert.ok(hits.some((h) => h.project_path === api) && !hits.some((h) => h.project_path === otro));
  assert.deepStrictEqual(tagsFor(db, api).map((t) => t.tag), ['Mi App']);
  assert.strictEqual(overallStats(db, { tag: 'Mi App' }).total, 1);

  // Una etiqueta también puede unir carpetas que no están juntas.
  setTag(db, { tag: 'Mi App', roots: [P('miapp-tag'), otro], previous: 'Mi App' });
  assert.match(textOf(recentMeaningful(db, { project_path: app, kinds: ['note'] })), /ping/);

  assert.throws(() => setTag(db, { tag: 'Mi App', roots: [otro] }), /Ya existe/);
  assert.throws(() => setTag(db, { tag: 'casa', roots: [HOME] }), /home/);
  assert.throws(() => setTag(db, { tag: 'raíz', roots: ['/'] }), /home/);
  assert.throws(() => setTag(db, { tag: 'rel', roots: ['proyectos/x'] }), /absoluta/);
  assert.throws(() => setTag(db, { tag: '', roots: [otro] }), /no válido/);

  setTag(db, { tag: 'Renombrada', roots: [P('miapp-tag')], previous: 'Mi App' });
  assert.deepStrictEqual(listTags(db).map((t) => t.tag), ['Renombrada']);
  assert.ok(deleteTag(db, 'Renombrada'));
  assert.doesNotMatch(textOf(recentMeaningful(db, { project_path: app, kinds: ['note'] })), /healthz/);
});
