#!/usr/bin/env node
require('../lib/node-check').requireNode();
// Modelo local (Ollama): ver si está y encenderlo o apagarlo, todo o por función.
//   node bin/local-ai.js                 estado y qué hay instalado
//   node bin/local-ai.js off             apaga todo (nunca se contacta a Ollama)
//   node bin/local-ai.js on              enciende (cada función según su ajuste)
//   node bin/local-ai.js off hechos      apaga una función: busqueda | hechos | resumen
//   node bin/local-ai.js on busqueda     la enciende
const ai = require('../lib/local-ai');

const [cmd, what] = process.argv.slice(2);

async function status() {
  const { effective, forced } = ai.settings();
  const d = await ai.detect();
  console.log(`Modelo local (Ollama): ${effective.enabled ? 'encendido' : 'apagado'}${forced.enabled ? ` (lo apaga ${forced.enabled})` : ''}`);
  const model = { embeddings: d.models.embeddings, distill: d.models.distill, reportSummary: d.models.distill };
  for (const f of ai.FEATURES) {
    const on = effective.enabled && effective[f];
    const inst = f === 'embeddings' ? d.installed.embeddings : d.installed.distill;
    const note = !on ? (forced[f] ? `apagado por ${forced[f]}` : 'apagado')
      : !d.running ? 'encendido, pero Ollama no responde'
        : inst ? `listo (${model[f]})` : `encendido, falta el modelo: ollama pull ${model[f]}`;
    console.log(`  ${on && d.running && inst ? '✓' : on ? '·' : '✗'} ${ai.LABELS[f].padEnd(26)} ${note}`);
  }
  if (effective.enabled && !d.running) {
    console.log(`\nOllama no responde en ${d.url}. Es opcional: sin él la búsqueda es por palabras y no hay hechos destilados.`);
    console.log('Si este PC no lo va a usar, apágalo para no intentarlo: node bin/local-ai.js off');
  }
  if (!effective.enabled) console.log('\nTodo funciona sin él: búsqueda por palabras, sin hechos destilados ni resúmenes.');
  console.log('\nCambiar: node bin/local-ai.js on | off   ·   por función: off hechos | on busqueda | off resumen');
}

(async () => {
  if (!cmd || cmd === 'status' || cmd === 'estado') return status();
  if (cmd !== 'on' && cmd !== 'off') throw new Error('Usa: node bin/local-ai.js [on|off] [busqueda|hechos|resumen]');
  const value = cmd === 'on';
  if (!what) ai.save(value ? { enabled: true } : { enabled: false });
  else {
    const f = ai.ALIASES[what.toLowerCase()];
    if (!f) throw new Error(`Función desconocida: ${what} (usa busqueda, hechos o resumen)`);
    ai.save(value ? { enabled: true, [f]: true } : { [f]: false });
  }
  return status();
})().catch((e) => { console.error(e.message); process.exit(1); });
