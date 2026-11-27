#!/usr/bin/env node
// Biblioteca global de skills y agentes para todos los clientes.
//   node bin/library.js                 estado: qué está al día, qué falta, conflictos
//   node bin/library.js sync            reparte la biblioteca a cada cliente
//   node bin/library.js sync --dry-run  muestra qué haría, sin escribir
//   node bin/library.js list            lo que hay en la biblioteca
//   node bin/library.js found           skills/agentes de los clientes que no están en ella
//   node bin/library.js import <skills|agents> <nombre> <ruta>
//   node bin/library.js unsync          quita de los clientes todo lo de la biblioteca
// También se maneja desde el visor (npm run viewer → pestaña Biblioteca).
require('../lib/node-check').requireNode();
const os = require('os');
const lib = require('../lib/library');

const short = (f) => f.replace(os.homedir(), '~');
const ICON = { ok: '✓', create: '+', update: '~', remove: '-', conflict: '!' };
const VERB = { ok: 'al día', create: 'crear', update: 'actualizar', remove: 'quitar', conflict: 'CONFLICTO' };

function printReport(report, { dry }) {
  if (!report.length) return console.log('  (nada que repartir: la biblioteca está vacía)');
  for (const r of report) {
    const verb = r.status === 'ok' || r.status === 'conflict' || dry ? VERB[r.status] : `${VERB[r.status]} ✓`;
    console.log(`  ${ICON[r.status]} ${r.kind === 'skills' ? 'skill ' : 'agente'} ${r.name.padEnd(24)} ${verb.padEnd(14)} ${short(r.path)}${r.detail ? `  (${r.detail})` : ''}`);
  }
  const conflicts = report.filter((r) => r.status === 'conflict').length;
  if (conflicts) console.log(`\n${conflicts} conflicto(s): renombra el elemento de la biblioteca o importa el existente (\`found\` / \`import\`).`);
}

function main(argv) {
  const [cmd = 'status', ...rest] = argv;
  const dry = rest.includes('--dry-run');
  console.log(`Agents Code · biblioteca en ${short(lib.libraryDir())}`);
  const present = lib.clientsInfo().filter((c) => c.present).map((c) => c.label);
  console.log(`Clientes encontrados: ${present.join(', ') || 'ninguno'}\n`);

  if (cmd === 'status') return printReport(lib.sync({ dryRun: true }), { dry: true });
  if (cmd === 'sync') return printReport(lib.sync({ dryRun: dry }), { dry });
  if (cmd === 'unsync') return printReport(lib.unsync({ dryRun: dry }), { dry });
  if (cmd === 'list') {
    const all = lib.listLibrary();
    for (const kind of ['skills', 'agents']) {
      console.log(kind === 'skills' ? 'Skills' : 'Agentes');
      if (!all[kind].length) console.log('  (ninguno)');
      for (const it of all[kind]) console.log(`  ${it.name.padEnd(26)} [${it.clients.join(', ')}] ${it.error || it.description.slice(0, 80)}`);
    }
    return;
  }
  if (cmd === 'found') {
    for (const r of lib.discover().filter((x) => !x.inLibrary)) {
      console.log(`  ${r.kind === 'skills' ? 'skill ' : 'agente'} ${r.name.padEnd(28)} ${r.paths.map(short).join(', ')}`);
    }
    return;
  }
  if (cmd === 'import') {
    const [kind, name, from] = rest;
    if (!kind || !name || !from) throw new Error('Uso: import <skills|agents> <nombre> <ruta>');
    const res = lib.importItem(kind, name, from.replace(/^~(?=\/|$)/, os.homedir()));
    console.log(`Importado a ${short(res.item.file)}`);
    res.moved.forEach((m) => console.log(`  respaldo: ${short(m.from)} → ${short(m.to)}`));
    return printReport(lib.sync(), { dry: false });
  }
  throw new Error(`Comando desconocido: ${cmd}`);
}

try {
  main(process.argv.slice(2));
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
