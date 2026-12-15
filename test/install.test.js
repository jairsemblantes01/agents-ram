// Lógica del instalador sobre configs en memoria: nunca toca los archivos reales.
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');

const {
  HOOKS_DIR, MCP_SERVER, withHooks, withoutHooks, withCursorMcp, withCodexMcp, withOpencodePlugin,
  parseJsonc, hookCommand,
} = require('../lib/install');

const NODE = '/opt/node/bin/node';
const foreign = { type: 'command', command: 'python3 ~/otro-hook.py' };

test('withHooks (codex): agrega los 4 eventos con --client, conserva lo ajeno y es idempotente', () => {
  const start = { hooks: { Stop: [{ hooks: [foreign] }] }, otra: 1 };
  const { config, added } = withHooks(start, 'codex', NODE);
  assert.deepStrictEqual(added, ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Stop']);
  assert.strictEqual(config.otra, 1);
  assert.deepStrictEqual(config.hooks.Stop[0], { hooks: [foreign] });
  assert.strictEqual(config.hooks.Stop[1].hooks[0].command, `${NODE} ${path.join(HOOKS_DIR, 'stop.js')} --client codex`);

  assert.deepStrictEqual(withHooks(config, 'codex', NODE).added, []);
});

test('withHooks: un hook registrado para otro cliente no cuenta como el propio', () => {
  const cmd = hookCommand('codex', 'stop.js', NODE);
  const { added } = withHooks({ hooks: { Stop: [{ hooks: [{ type: 'command', command: cmd }] }] } }, 'claude', NODE);
  assert.ok(added.includes('Stop'));
});

test('withHooks / withoutHooks (cursor): formato plano, version 1 y desinstalación limpia', () => {
  const start = { hooks: { afterFileEdit: [{ command: './format.sh' }] } };
  const { config } = withHooks(start, 'cursor', NODE);
  assert.strictEqual(config.version, 1);
  assert.deepStrictEqual(config.hooks.sessionStart, [{ command: `${NODE} ${path.join(HOOKS_DIR, 'session-start.js')} --client cursor` }]);

  const { config: back, removed } = withoutHooks(config, 'cursor');
  assert.strictEqual(removed.length, 6);
  assert.deepStrictEqual(back.hooks, start.hooks);
});

test('withoutHooks (claude): quita solo lo propio y deja los grupos ajenos', () => {
  const { config } = withHooks({ hooks: { Stop: [{ hooks: [foreign] }] } }, 'claude', 'node');
  const { config: back } = withoutHooks(config, 'claude');
  assert.deepStrictEqual(back.hooks, { Stop: [{ hooks: [foreign] }] });
});

test('withCursorMcp: registra, no duplica y quita sin tocar otros servidores', () => {
  const start = { mcpServers: { otro: { command: 'x' } } };
  const { config, changed } = withCursorMcp(start, NODE);
  assert.ok(changed);
  assert.deepStrictEqual(config.mcpServers['agents-ram'], { command: NODE, args: [MCP_SERVER] });
  assert.strictEqual(withCursorMcp(config, NODE).changed, false);
  assert.deepStrictEqual(withCursorMcp(config, NODE, { remove: true }).config, start);
});

test('withCodexMcp: agrega el bloque TOML y lo quita con sus subtablas, sin tocar el resto', () => {
  const start = 'model = "gpt-5"\n\n[mcp_servers.otro]\ncommand = "x"\n';
  const { text, changed } = withCodexMcp(start, NODE);
  assert.ok(changed);
  assert.match(text, /\[mcp_servers\.agents-ram\]\ncommand = "\/opt\/node\/bin\/node"\nargs = \[".*mcp\.js"\]\n$/);
  assert.strictEqual(withCodexMcp(text, NODE).changed, false);

  const withEnv = text + '\n[mcp_servers.agents-ram.env]\nX = "1"\n\n[profiles.rapido]\nmodel = "o4"\n';
  const removed = withCodexMcp(withEnv, NODE, { remove: true }).text;
  assert.doesNotMatch(removed, /agents-ram/);
  assert.match(removed, /\[mcp_servers\.otro\]\ncommand = "x"/);
  assert.match(removed, /\[profiles\.rapido\]\nmodel = "o4"/);
});

test('withHooks: reemplaza las entradas de una copia del proyecto en otra carpeta, sin duplicar', () => {
  const old = (f) => `node /home/u/viejo/agents-ram/hooks/${f}`;
  const start = {
    hooks: {
      Stop: [{ hooks: [foreign] }, { hooks: [{ type: 'command', command: old('stop.js') }] }],
      SessionStart: [{ hooks: [{ type: 'command', command: old('session-start.js') }] }],
    },
  };
  const { config, added, replaced } = withHooks(start, 'claude', 'node');
  assert.deepStrictEqual(replaced.sort(), ['SessionStart', 'Stop']);
  assert.strictEqual(added.length, 7);
  assert.doesNotMatch(JSON.stringify(config), /\/home\/u\/viejo/);
  assert.deepStrictEqual(config.hooks.Stop[0], { hooks: [foreign] });
  assert.strictEqual(config.hooks.Stop.length, 2);

  // Desinstalar también reconoce esas entradas como propias.
  assert.deepStrictEqual(withoutHooks(start, 'claude').config.hooks, { Stop: [{ hooks: [foreign] }] });
});

test('withHooks: los hooks registrados con `node` del PATH pasan a la ruta absoluta de este node', () => {
  // Caso real: Claude Code abierto sin nvm usaba el Node 18 del sistema.
  const bare = (f) => ({ hooks: [{ type: 'command', command: `node ${path.join(HOOKS_DIR, f)}` }] });
  const start = { hooks: { Stop: [{ hooks: [foreign] }, bare('stop.js')], SessionStart: [bare('session-start.js')] } };
  const { config, added, replaced } = withHooks(start, 'claude', NODE);
  assert.deepStrictEqual(replaced.sort(), ['SessionStart', 'Stop']);
  assert.strictEqual(added.length, 7);
  assert.deepStrictEqual(config.hooks.Stop, [{ hooks: [foreign] }, { hooks: [{ type: 'command', command: `${NODE} ${path.join(HOOKS_DIR, 'stop.js')}` }] }]);
  // Con el mismo node ya no cambia nada.
  const again = withHooks(config, 'claude', NODE);
  assert.deepStrictEqual([again.added, again.replaced], [[], []]);
  // Una ruta con espacios va entre comillas.
  const spaced = withHooks({}, 'claude', '/opt/mi node/bin/node').config.hooks.Stop[0].hooks[0].command;
  assert.ok(spaced.startsWith('"/opt/mi node/bin/node" '));
});

test('withOpencodePlugin: agrega el plugin, reemplaza una copia vieja y lo quita sin tocar el resto', () => {
  const actual = '/home/jair/proyectos/agents-ram/plugins/opencode.mjs';
  const start = parseJsonc('{\n  "$schema": "https://opencode.ai/config.json",\n  // comentario\n  "plugin": ["otro", "/tmp/viejo/agents-ram/plugins/opencode.mjs"]\n}\n');
  const { config, changed } = withOpencodePlugin(start, actual);
  assert.ok(changed);
  assert.deepStrictEqual(config.plugin, ['otro', actual]);
  assert.strictEqual(withOpencodePlugin(config, actual).changed, false);
  const removed = withOpencodePlugin(config, actual, { remove: true });
  assert.deepStrictEqual(removed.config.plugin, ['otro']);
  assert.strictEqual(withOpencodePlugin({ plugin: ['otro'] }, actual, { remove: true }).changed, false);
});

test('withHooks (claude): el panel «Agentes» registra PreToolUse solo para Agent/Task y los eventos de subagentes', () => {
  const { config } = withHooks({}, 'claude', NODE);
  assert.deepStrictEqual(config.hooks.PreToolUse, [{ matcher: 'Agent|Task', hooks: [{ type: 'command', command: `${NODE} ${path.join(HOOKS_DIR, 'agents-live.js')}` }] }]);
  assert.ok(config.hooks.SubagentStart && config.hooks.SubagentStop);
  assert.strictEqual(config.hooks.SessionStart[0].matcher, undefined);
  const cur = withHooks({}, 'cursor', NODE).config.hooks;
  assert.deepStrictEqual(cur.subagentStart, [{ command: `${NODE} ${path.join(HOOKS_DIR, 'agents-live.js')} --client cursor` }]);
  // Desinstalar quita también agents-live.js.
  assert.deepStrictEqual(withoutHooks(config, 'claude').config.hooks, {});
});
