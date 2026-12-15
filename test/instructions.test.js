// Instrucciones del equipo en CLAUDE.md / AGENTS.md y al iniciar sesión: usar los agentes y documentar en Agents Code.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

process.env.AGENTS_RAM_REPORT_SUMMARY = '0'; // sin modelo local en los tests
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `agents-ram-inst-${p}-`));
const REAL_HOME = process.env.HOME;
process.on('exit', () => { process.env.HOME = REAL_HOME; });

function startHub() {
  const port = 21700 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'hub', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', HUB_DATA_DIR: tmp('hub'), HUB_NAME: 'TOC' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (c) => {
      out += c;
      const token = (/(arh_admin_\S+)/.exec(out) || [])[1];
      if (token && out.includes('Agents Code Hub en el puerto')) resolve({ child, token, url: `http://127.0.0.1:${port}` });
    });
    child.on('exit', (code) => reject(new Error(`el hub terminó (${code}): ${out}`)));
    setTimeout(() => reject(new Error('el hub no arrancó')), 8000);
  });
}

const gitIn = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf-8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: dir } });
function realRepo(dir, url, email) {
  fs.mkdirSync(dir, { recursive: true });
  gitIn(dir, 'init', '-q');
  gitIn(dir, 'config', 'user.email', email);
  gitIn(dir, 'config', 'user.name', email.split('@')[0]);
  gitIn(dir, 'remote', 'add', 'origin', url);
}

function person(name) {
  const data = tmp(name);
  const home = tmp(`${name}-home`);
  return { data, home, opts: { home, libDir: path.join(data, 'library'), teamDir: path.join(data, 'team-library') } };
}

function as(p) {
  process.env.AGENTS_RAM_DB_DIR = p.data;
  process.env.HOME = p.home;
  for (const k of Object.keys(require.cache)) if (k.includes(`${path.sep}lib${path.sep}`)) delete require.cache[k];
  return { team: require('../lib/team'), db: require('../lib/db'), library: require('../lib/library') };
}



test('instrucciones del equipo: se añaden a los CLAUDE.md/AGENTS.md existentes, se inyectan al iniciar sesión y se quitan al salir', async (t) => {
  const hub = await startHub();
  t.after(() => hub.child.kill());
  const admin = person('admin');
  let A = as(admin);
  const root = path.join(admin.home, 'p', 'bio');
  realRepo(path.join(root, 'api'), 'https://github.com/toc/bio.api.git', 'admin@toc.test');
  A.db.setTag(A.db.openDb(), { tag: 'bio', roots: [root] });
  // Biblioteca del equipo: el orquestador y dos de los agentes del flujo.
  const lib = { libDir: admin.opts.teamDir };
  A.library.writeItem('skills', 'orquestador-desarrollo', '---\nname: orquestador-desarrollo\ndescription: Orquesta\n---\nx\n', lib);
  A.library.writeItem('agents', 'software-developer', '---\nname: software-developer\ndescription: Dev\n---\nx\n', lib);
  A.library.writeItem('agents', 'code-reviewer', '---\nname: code-reviewer\ndescription: Rev\n---\nx\n', lib);
  await A.team.connectAdmin(hub.url, hub.token, admin.opts);
  await A.team.sync(admin.opts);
  const p = await A.team.shareTag('bio', { opts: admin.opts });
  const inv = await A.team.createInvite({ role: 'editor', projectIds: [p.id] });

  // Ana ya tiene el repo con su CLAUDE.md y su AGENTS.md.
  const ana = person('ana');
  const B = as(ana);
  const repo = path.join(ana.home, 'trabajo', 'bio', 'api');
  realRepo(repo, 'https://github.com/toc/bio.api.git', 'ana@toc.test');
  const claudeMd = path.join(repo, 'CLAUDE.md');
  const agentsMd = path.join(repo, 'AGENTS.md');
  fs.writeFileSync(claudeMd, '# API de bio\n\nUsa pnpm.\n');
  fs.writeFileSync(agentsMd, '# Reglas\n- Sin console.log\n');
  await B.team.join(inv.url, 'Ana', { ...ana.opts, workspace: path.join(ana.home, 'toc') });

  const c1 = fs.readFileSync(claudeMd, 'utf-8');
  assert.ok(c1.startsWith('# API de bio\n\nUsa pnpm.\n'), 'lo que había queda igual, arriba');
  assert.match(c1, /agents-code:start[\s\S]*proyecto «bio» del equipo «TOC»[\s\S]*agents-code:end/);
  assert.match(c1, /`orquestador-desarrollo` y sus subagentes \(`software-developer`, `code-reviewer`\)/, 'solo los agentes que existen');
  assert.doesNotMatch(c1, /software-qa|herramientas-del-equipo/);
  assert.match(c1, /memory_save/);
  // Los documentos van en la carpeta del proyecto (fuera del repo), con ruta relativa.
  assert.match(c1, /en `\.\.\/\.ai\/`/, 'desde el repo apunta a ../.ai/');
  assert.match(c1, /Nunca crees `\.ai\/` dentro de un repo/);
  assert.doesNotMatch(c1, new RegExp(ana.home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'sin rutas locales en un archivo del repo');
  assert.match(fs.readFileSync(agentsMd, 'utf-8'), /agents-code:start/);
  // No se crea en repos que no lo tenían, ni se duplica al sincronizar otra vez.
  assert.ok(!fs.existsSync(path.join(path.dirname(repo), 'CLAUDE.md')));
  const s = await B.team.sync(ana.opts);
  assert.deepStrictEqual(s.instructions, []);
  assert.strictEqual(fs.readFileSync(claudeMd, 'utf-8').split('agents-code:start').length, 2);

  // Al iniciar una sesión en el repo, el hook lo dice (aunque no haya memoria aún).
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'hooks', 'session-start.js')], {
    input: JSON.stringify({ session_id: 'x', cwd: repo }),
    env: { ...process.env, HOME: ana.home, AGENTS_RAM_DB_DIR: ana.data, AGENTS_RAM_PRESENCE: '0', AGENTS_RAM_LOCAL_AI: '0' },
    encoding: 'utf-8',
  });
  assert.match(out, /proyecto «bio» del equipo «TOC»/);
  assert.match(out, /orquestador-desarrollo/);
  assert.ok(out.includes(`${path.dirname(repo)}${path.sep}.ai/`), 'al iniciar sesión, la ruta absoluta del .ai/ de la carpeta del proyecto');

  // Apagarlo las quita; volver a encenderlo las pone.
  B.team.setProjectInstructions(false);
  assert.strictEqual(fs.readFileSync(claudeMd, 'utf-8'), '# API de bio\n\nUsa pnpm.\n');
  B.team.setProjectInstructions(true);
  await B.team.sync(ana.opts);
  assert.match(fs.readFileSync(claudeMd, 'utf-8'), /agents-code:start/);

  // Desconectar el PC del equipo las quita y deja los archivos como estaban.
  B.team.leave(ana.opts);
  assert.strictEqual(fs.readFileSync(claudeMd, 'utf-8'), '# API de bio\n\nUsa pnpm.\n');
  assert.strictEqual(fs.readFileSync(agentsMd, 'utf-8'), '# Reglas\n- Sin console.log\n');
});

test('docsFrom: ruta al .ai/ de la carpeta del proyecto sin rutas locales', () => {
  const { docsFrom } = require('../lib/project-instructions');
  assert.strictEqual(docsFrom('/a/bio', '/a/bio'), '.ai/');
  assert.strictEqual(docsFrom('/a/bio/api', '/a/bio'), '../.ai/');
  assert.strictEqual(docsFrom('/a/bio/x/api', '/a/bio'), '../../.ai/');
  assert.strictEqual(docsFrom('/z/api', '/a/bio'), '.ai/ de la carpeta del proyecto');
  assert.strictEqual(docsFrom('/a/bio', null), '.ai/');
});
