// Plugin de OpenCode para el panel «Agentes» de Agents Code.
// OpenCode lo carga desde opencode.jsonc (lo registra bin/install.js).
// Solo observa eventos: no cambia el mensaje, las herramientas ni los permisos.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { openDb } = require('../lib/db.js');
const { applyOpencodeEvent, applyOpencodeChat, applyOpencodeTool } = require('../lib/opencode-live.js');

const quiet = (fn) => async (...args) => {
  try { await fn(...args); } catch { /* Un fallo del panel no puede tumbar la sesión. */ }
};

export default async function agentsCodePlugin(input) {
  const directory = input && input.directory;
  const ctx = { directory };
  return {
    event: quiet(({ event }) => applyOpencodeEvent(openDb(), event, ctx)),
    'chat.message': quiet((hookInput, output) => applyOpencodeChat(openDb(), hookInput, output, ctx)),
    'tool.execute.before': quiet((hookInput) => applyOpencodeTool(openDb(), hookInput, ctx)),
  };
}
