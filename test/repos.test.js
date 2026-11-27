// Detección de repos con carpetas temporales: nunca toca repos reales.
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');
const { parseRemoteUrl, parseRemotes, detectRepo, reposInside } = require('../lib/repos');

function fakeRepo(dir, url) {
  fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.git', 'config'), `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch "main"]\n\tremote = origin\n`);
}

test('parseRemoteUrl: ssh, https con token, ssh://, gitlab con subgrupos; nunca devuelve credenciales', () => {
  assert.deepStrictEqual(parseRemoteUrl('git@github.com:toc/api.git'), {
    host: 'github.com', provider: 'github', owner: 'toc', name: 'api', slug: 'toc/api', web: 'https://github.com/toc/api',
  });
  const https = parseRemoteUrl('https://jair:ghp_SECRETO123@github.com/toc/app.git');
  assert.strictEqual(https.slug, 'toc/app');
  assert.doesNotMatch(JSON.stringify(https), /SECRETO|jair:/);
  assert.strictEqual(parseRemoteUrl('ssh://git@gitlab.com:2222/grupo/sub/proyecto.git').owner, 'grupo/sub');
  assert.strictEqual(parseRemoteUrl('https://github.com/toc/app/').name, 'app');
  assert.strictEqual(parseRemoteUrl('/ruta/local/repo'), null);
  assert.strictEqual(parseRemoteUrl('https://github.com/solo'), null);
});

test('parseRemotes: lee los url de cada remoto e ignora otras secciones', () => {
  assert.deepStrictEqual(parseRemotes('[remote "origin"]\n url = a\n[branch "x"]\n url = no\n[remote "up"]\n\turl = b'), { origin: 'a', up: 'b' });
});

test('detectRepo desde una subcarpeta, worktree y reposInside para una carpeta con dos repos', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-ram-repos-'));
  const miapp = path.join(root, 'miapp');
  fakeRepo(path.join(miapp, 'app'), 'git@github.com:toc/app.git');
  fakeRepo(path.join(miapp, 'api'), 'https://github.com/toc/api.git');
  fs.mkdirSync(path.join(miapp, 'app', 'src', 'ui'), { recursive: true });
  fs.mkdirSync(path.join(miapp, 'node_modules', 'dep', '.git'), { recursive: true });

  const sub = detectRepo(path.join(miapp, 'app', 'src', 'ui'));
  assert.strictEqual(sub.root, path.join(miapp, 'app'));
  assert.strictEqual(sub.remote.slug, 'toc/app');
  assert.strictEqual(detectRepo(miapp), null, 'la carpeta que agrupa no es un repo');

  const inside = reposInside(miapp).map((r) => r.remote.slug).sort();
  assert.deepStrictEqual(inside, ['toc/api', 'toc/app'], 'node_modules no cuenta');

  // worktree: .git es un archivo que apunta al gitdir del repo principal
  const wt = path.join(root, 'app-wt');
  const gitdir = path.join(miapp, 'app', '.git', 'worktrees', 'app-wt');
  fs.mkdirSync(gitdir, { recursive: true });
  fs.writeFileSync(path.join(gitdir, 'commondir'), '../..');
  fs.mkdirSync(wt);
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${gitdir}\n`);
  assert.strictEqual(detectRepo(wt).remote.slug, 'toc/app');
});
