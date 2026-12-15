#!/usr/bin/env node
// Delegar una tarea a otro agente desde la terminal (útil para tareas largas en segundo plano):
//   node bin/delegate.js --to cursor [--mode write] [--role software-developer] [--model grok-4.7-high]
//                        [--session <id>] [--cwd <carpeta>] [--timeout <minutos>] "tarea"
// --timeout: minutos antes de cortar (por defecto AGENTS_RAM_DELEGATE_TIMEOUT_MIN o 60).
// También lee la tarea de stdin si no se pasa como argumento. Imprime la respuesta y,
// al final, la línea «session_id: …» para continuar la conversación con --session.
require('../lib/node-check').requireNode();
const { delegate, available } = require('../lib/delegate');

function parse(argv) {
  const o = { to: 'cursor', mode: 'read', rest: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--to') o.to = next();
    else if (a === '--mode') o.mode = next();
    else if (a === '--write') o.mode = 'write';
    else if (a === '--role') o.role = next();
    else if (a === '--model') o.model = next();
    else if (a === '--session') o.sessionId = next();
    else if (a === '--cwd') o.cwd = next();
    else if (a === '--timeout') o.timeoutMin = next();
    else if (a === '--from') o.from = next();
    else if (a === '--json') o.json = true;
    else if (a === '--check') o.check = true;
    else if (a === '-h' || a === '--help') o.help = true;
    else o.rest.push(a);
  }
  return o;
}

(async () => {
  const o = parse(process.argv.slice(2));
  if (o.help) { process.stdout.write(require('fs').readFileSync(__filename, 'utf-8').split('\n').slice(1, 7).map((l) => l.replace(/^\/\/ ?/, '')).join('\n') + '\n'); return; }
  if (o.check) { console.log(JSON.stringify(available())); return; }
  let task = o.rest.join(' ').trim();
  if (!task && !process.stdin.isTTY) task = require('fs').readFileSync(0, 'utf-8').trim();
  const r = await delegate({ to: o.to, task, mode: o.mode, role: o.role, model: o.model, sessionId: o.sessionId, cwd: o.cwd || process.cwd(), timeoutMin: o.timeoutMin, from: o.from || 'Opus (líder)' });
  if (o.json) { console.log(JSON.stringify(r)); return; }
  console.log(r.text);
  console.log(`\n— ${r.to === 'cursor' ? 'Cursor' : 'Claude Code'} · ${r.model} · ${r.mode} · ${Math.round(r.durationMs / 1000)} s${r.sessionId ? `\nsession_id: ${r.sessionId}` : ''}`);
})().catch((e) => { console.error(`Error: ${e.message}`); process.exit(1); });
