// Con un Node viejo, hooks y comandos avisan en vez de caer con "Segmentation fault".
const test = require('node:test');
const assert = require('node:assert');
const pkg = require('../package.json');
const { MIN_MAJOR, message, ok } = require('../lib/node-check');

test('la versión mínima coincide con package.json y con better-sqlite3', () => {
  assert.strictEqual(pkg.engines.node, `>=${MIN_MAJOR}`);
  assert.ok(ok, 'las pruebas corren con un Node compatible');
  assert.match(message(), new RegExp(`Node ${MIN_MAJOR} o más`));
  assert.match(message(), /nvm install/);
});
