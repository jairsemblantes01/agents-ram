#!/usr/bin/env node
// Poda los tool_use viejos. Por defecto solo cuenta (dry-run); borra con --apply.
//   node bin/prune.js                 # cuántos se borrarían (más de 30 días)
//   node bin/prune.js --days 14       # otro umbral
//   node bin/prune.js --apply         # borra de verdad
//   node bin/prune.js --vectors       # solo los vectores de los tool_use (las filas se quedan)
require('../lib/node-check').requireNode();
const { openDb, pruneToolUse, pruneToolUseVectors, compactVectors } = require('../lib/db');

const args = process.argv.slice(2);
const apply = args.includes('--apply');

if (args.includes('--vectors')) {
  const n = pruneToolUseVectors(openDb(), { dryRun: !apply });
  console.log(apply
    ? `Borrados ${n} vectores de tool_use. Corre VACUUM (node bin/prune.js --vacuum) para recuperar el espacio en disco.`
    : `${n} vectores de tool_use se borrarían. Usa --vectors --apply para borrarlos.`);
  process.exit(0);
}
if (args.includes('--vacuum')) {
  const db = openDb();
  const kept = compactVectors(db);
  db.exec('VACUUM');
  db.pragma('wal_checkpoint(TRUNCATE)');
  console.log(`Índice de vectores rehecho (${kept} vectores) y VACUUM hecho.`);
  process.exit(0);
}
const i = args.indexOf('--days');
const days = i >= 0 ? Number(args[i + 1]) : 30;
if (!Number.isFinite(days) || days < 1) {
  console.error('--days debe ser un número mayor o igual a 1');
  process.exit(1);
}

const db = openDb();
const n = pruneToolUse(db, { days, dryRun: !apply });
console.log(apply
  ? `Borrados ${n} tool_use con más de ${days} días.`
  : `${n} tool_use con más de ${days} días se borrarían. Usa --apply para borrarlos.`);
