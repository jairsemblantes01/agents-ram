#!/usr/bin/env node
// Barra de estado de Claude Code que trae Agents Code: modelo · carpeta · contexto · cuota
// del plan (5 h y 7 días). Además guarda esa cuota para el botón «Uso» del visor
// (lib/usage.js). Úsala si tu PC no tiene una barra propia; si ya tienes una, añade a la
// tuya la llamada a saveClaudeLimits (docs/CLAUDE-STATUSLINE.md).
//
// ~/.claude/settings.json:
//   "statusLine": { "type": "command", "command": "node /ruta/a/agents-ram/bin/statusline.js", "refreshInterval": 30 }
const path = require('path');
const { saveClaudeLimits } = require('../lib/usage');

let raw = '';
process.stdin.on('data', (d) => { raw += d; });
process.stdin.on('end', () => {
  let data = {};
  try { data = JSON.parse(raw || '{}'); } catch { /* entrada vacía o rota */ }
  saveClaudeLimits(data);

  const dim = '\x1b[2m';
  const reset = '\x1b[0m';
  const tone = (p) => (p >= 85 ? '\x1b[31m' : p >= 60 ? '\x1b[33m' : '\x1b[32m');
  const parts = [];
  const model = data.model && (data.model.display_name || data.model.id);
  if (model) parts.push(`\x1b[35m${model}${reset}`);
  const dir = (data.workspace && data.workspace.current_dir) || data.cwd;
  if (dir) parts.push(`\x1b[36m${path.basename(dir)}${reset}`);
  const ctx = data.context_window && data.context_window.used_percentage;
  if (typeof ctx === 'number') parts.push(`${tone(ctx)}ctx ${Math.round(ctx)}%${reset}`);
  const rl = data.rate_limits || {};
  for (const [k, label] of [['five_hour', '5h'], ['seven_day', '7d']]) {
    const u = rl[k] && rl[k].used_percentage;
    if (typeof u === 'number') parts.push(`${tone(u)}${label} ${Math.round(u)}%${reset}`);
  }
  process.stdout.write(parts.join(`${dim} │ ${reset}`));
});
