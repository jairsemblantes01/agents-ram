#!/usr/bin/env node
// Destila las sesiones terminadas en hechos duraderos (kind = 'fact') con un
// modelo local de Ollama. Idempotente: cada sesión se procesa una vez (y otra
// más solo si se retomó después).
//   node bin/distill.js                    # hasta 5 sesiones pendientes de los últimos 30 días
//   node bin/distill.js --limit 50 --days 90
//   node bin/distill.js --session <id>     # una sesión concreta, aunque siga activa
//   node bin/distill.js --dry-run          # muestra los hechos sin guardarlos
//   node bin/distill.js --quiet            # sin salida (lo usa SessionStart)
// Modelo: AGENTS_RAM_DISTILL_MODEL (por defecto qwen2.5:7b).
require('../lib/node-check').requireNode();
const fs = require('fs');
const path = require('path');
const { openDb, addEmbedding, DB_DIR } = require('../lib/db');
const { embed } = require('../lib/embeddings');
const { pendingSessions, distillSession, modelAvailable, DISTILL_MODEL } = require('../lib/distill');

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
};
const quiet = flag('--quiet');
const dryRun = flag('--dry-run');
const limit = Number(opt('--limit', 5)) || 5;
const sinceDays = Number(opt('--days', 30)) || 30;
const sessionId = opt('--session', null);
const say = (m) => { if (!quiet) console.log(m); };

const LOCK = path.join(DB_DIR, 'distill.lock');
const LOCK_STALE_MS = 30 * 60 * 1000;

function takeLock() {
  try {
    if (Date.now() - fs.statSync(LOCK).mtimeMs < LOCK_STALE_MS) return false;
  } catch { /* sin lock previo */ }
  fs.writeFileSync(LOCK, String(process.pid));
  return true;
}

async function main() {
  if (!require('../lib/local-ai').allowed('distill')) return say('Los hechos destilados están desactivados (node bin/local-ai.js para cambiarlo).');
  if (!(await modelAvailable())) {
    return say(`El modelo ${DISTILL_MODEL} no está en Ollama. Instálalo con: ollama pull ${DISTILL_MODEL}`);
  }
  if (!dryRun && !takeLock()) return say('Ya hay otra destilación en curso.');

  try {
    const db = openDb();
    const sessions = pendingSessions(db, { limit, sinceDays, sessionId, idleMinutes: sessionId ? 0 : undefined });
    if (sessions.length === 0) return say('No hay sesiones pendientes de destilar.');

    let total = 0;
    for (const s of sessions) {
      const facts = await distillSession(db, s, { dryRun });
      if (facts == null) {
        say(`${s.session_id}: el modelo no respondió, se reintentará luego.`);
        break;
      }
      say(`\n${s.session_id} (${s.last_at}): ${facts.length} hecho(s)`);
      for (const f of facts) {
        say(`  - ${f.summary}`);
        if (!dryRun) addEmbedding(db, f.id, await embed(f.summary, { timeoutMs: 20000 }));
      }
      total += facts.length;
    }
    say(`\n${dryRun ? 'Se guardarían' : 'Guardados'} ${total} hechos de ${sessions.length} sesión(es).`);
  } finally {
    if (!dryRun) try { fs.unlinkSync(LOCK); } catch { /* ya no está */ }
  }
}

main().catch((err) => {
  if (!quiet) console.error(err);
  process.exit(0);
});
