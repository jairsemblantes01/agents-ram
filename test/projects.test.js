// Vista Proyectos: carpetas, repos detectados y sugerencias, con un home y
// una base temporales.
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');

process.env.AGENTS_RAM_DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-ram-projects-'));
const { openDb, addObservation, setTag } = require('../lib/db');
const { projectsOverview } = require('../lib/projects');

function fakeRepo(dir, url) {
  fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.git', 'config'), `[remote "origin"]\n\turl = ${url}\n`);
}

test('projectsOverview: sugiere nombre por repo, agrupar una carpeta con dos repos y unir clones', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-ram-home-'));
  const P = (...s) => path.join(home, ...s);
  fakeRepo(P('miapp', 'app'), 'git@github.com:toc/miapp-app.git');
  fakeRepo(P('miapp', 'api'), 'https://u:ghp_SECRETO@github.com/toc/miapp-api.git');
  fakeRepo(P('firmador'), 'git@github.com:toc/firmador.git');
  fakeRepo(P('trabajo', 'firmador'), 'https://github.com/toc/firmador');
  fs.mkdirSync(P('notas'));
  const db = openDb();
  for (const p of [P('miapp'), P('miapp', 'api'), P('firmador'), P('trabajo', 'firmador'), P('notas'), P('borrado')]) {
    addObservation(db, { session_id: 's', project_path: p, kind: 'note', summary: `nota en ${p}` });
  }

  let o = projectsOverview(db, { home });
  assert.doesNotMatch(JSON.stringify(o), /SECRETO/, 'nunca sale el token del remoto');
  const f = (p) => o.folders.find((x) => x.path === p);
  assert.strictEqual(f(P('miapp', 'api')).suggest.name, 'miapp-api');
  assert.deepStrictEqual(f(P('miapp')).contains.map((c) => c.name).sort(), ['miapp-api', 'miapp-app']);
  assert.strictEqual(f(P('borrado')).exists, false);
  assert.strictEqual(f(P('notas')).repo, null);
  assert.deepStrictEqual(o.suggestions.map((s) => s.type).sort(), ['clones', 'group']);
  assert.deepStrictEqual(o.suggestions.find((s) => s.type === 'group').roots, [P('miapp')]);

  // Una carpeta que contiene a otra candidata (un espacio de trabajo) no se sugiere.
  fakeRepo(P('miapp', 'web', 'a'), 'git@github.com:toc/a.git');
  fakeRepo(P('miapp', 'web', 'b'), 'git@github.com:toc/b.git');
  addObservation(db, { session_id: 's', project_path: P('miapp', 'web'), kind: 'note', summary: 'web' });
  o = projectsOverview(db, { home });
  assert.deepStrictEqual(o.suggestions.filter((s) => s.type === 'group').map((s) => s.root), [P('miapp', 'web')]);
  fs.rmSync(P('miapp', 'web'), { recursive: true });

  // Con uno de los clones ya nombrado, se propone añadir el otro a ese proyecto.
  setTag(db, { tag: 'firmador', roots: [P('firmador')] });
  setTag(db, { tag: 'miapp', roots: [P('miapp')] });
  o = projectsOverview(db, { home });
  assert.deepStrictEqual(o.suggestions, [{ type: 'clones', addTo: 'firmador', name: 'firmador', slug: 'toc/firmador', roots: [P('trabajo', 'firmador')], allRoots: [P('firmador'), P('trabajo', 'firmador')] }]);
  assert.strictEqual(f(P('trabajo', 'firmador')).suggest.addTo, 'firmador');
  assert.strictEqual(f(P('miapp', 'api')).suggest, undefined, 'ya pertenece a miapp');
});

test('carpetas ocultas: clientes, Descargas entera, Documentos y home solo como carpeta; configurables', () => {
  const { setHiddenRules } = require('../lib/projects');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-ram-home2-'));
  const P = (...s) => path.join(home, ...s);
  fs.mkdirSync(P('.config'), { recursive: true });
  fs.writeFileSync(P('.config', 'user-dirs.dirs'), 'XDG_DOWNLOAD_DIR="$HOME/Descargas"\nXDG_DOCUMENTS_DIR="$HOME/Documentos"\n');
  const prev = process.env.XDG_CONFIG_HOME;
  delete process.env.XDG_CONFIG_HOME;
  const db = openDb();
  db.prepare('DELETE FROM observations').run();
  const paths = [home, P('.claude'), P('.cursor', 'projects', 'x', 'terminals'), P('.config', 'opencode'), P('Descargas'), P('Descargas', 'repo'),
    P('Documentos'), P('Documentos', 'auditoria'), P('trabajo', 'api')];
  for (const p of paths) addObservation(db, { session_id: 'h', project_path: p, kind: 'note', summary: p });

  let o = projectsOverview(db, { home });
  assert.deepStrictEqual(o.folders.map((f) => f.path), [P('Documentos', 'auditoria'), P('trabajo', 'api')]);
  assert.strictEqual(o.hiddenFolders, 7);

  setHiddenRules(db, [{ path: P('trabajo'), children: true }]);
  o = projectsOverview(db, { home });
  assert.ok(o.folders.some((f) => f.path === P('.claude')), 'con reglas propias, las predeterminadas dejan de aplicar');
  assert.ok(!o.folders.some((f) => f.path === P('trabajo', 'api')));
  assert.throws(() => setHiddenRules(db, [{ path: 'relativa' }]), /no válida/);
  setHiddenRules(db, null);
  assert.strictEqual(projectsOverview(db, { home }).hiddenFolders, 7, 'restablecer vuelve a las predeterminadas');
  if (prev !== undefined) process.env.XDG_CONFIG_HOME = prev;
});

test('analyzeFolder: cada nivel se analiza y sugiere según lo que contiene', () => {
  const { analyzeFolder } = require('../lib/projects');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-ram-home3-'));
  const P = (...s) => path.join(home, ...s);
  fakeRepo(P('toc', 'generico-firmas', 'principal', 'api'), 'git@github.com:tocsystems/arsuite.api.git');
  fakeRepo(P('toc', 'generico-firmas', 'principal', 'new-app'), 'git@github.com:tocsystems/arsuite.newapp.git');
  fakeRepo(P('toc', 'generico-firmas', 'legacy'), 'git@github.com:tocsystems/firmas-legacy.git');
  fs.mkdirSync(P('toc', 'generico-firmas', 'docs'));
  const db = openDb();

  const gf = analyzeFolder(db, P('toc', 'generico-firmas'), { home });
  assert.deepStrictEqual(gf.repos.map((r) => r.rel).sort(), ['legacy', path.join('principal', 'api'), path.join('principal', 'new-app')]);
  assert.deepStrictEqual(gf.suggestion, { type: 'group', name: 'generico-firmas', roots: [P('toc', 'generico-firmas')] });
  assert.deepStrictEqual(gf.children.map((c) => [c.name, c.repos, !!c.repo]), [['legacy', 0, true], ['principal', 2, false], ['docs', 0, false]]);

  const pr = analyzeFolder(db, P('toc', 'generico-firmas', 'principal'), { home });
  assert.strictEqual(pr.suggestion.type, 'group');
  assert.strictEqual(pr.repos.length, 2);

  const api = analyzeFolder(db, P('toc', 'generico-firmas', 'principal', 'api'), { home });
  assert.deepStrictEqual(api.suggestion, { type: 'repo', name: 'arsuite.api', roots: [api.path], inRepo: false });

  const docs = analyzeFolder(db, P('toc', 'generico-firmas', 'docs'), { home });
  assert.strictEqual(docs.suggestion, null);

  setTag(db, { tag: 'arsuite', roots: [P('toc', 'generico-firmas', 'principal')] });
  assert.deepStrictEqual(analyzeFolder(db, P('toc', 'generico-firmas', 'principal'), { home }).suggestion, { type: 'named', tag: 'arsuite' });
  assert.deepStrictEqual(analyzeFolder(db, P('toc', 'generico-firmas', 'principal', 'api'), { home }).tags, ['arsuite']);

  assert.throws(() => analyzeFolder(db, '/etc', { home }), /dentro de tu home/);
  assert.throws(() => analyzeFolder(db, 'relativa', { home }), /no válida/);
  assert.strictEqual(analyzeFolder(db, home, { home }).suggestion, null, 'el home no se sugiere');
});
