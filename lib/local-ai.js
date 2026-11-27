// Modelo local (Ollama): opcional y fácil de apagar. Hay PCs que no pueden
// correrlo, o no conviene (el modelo de hechos pesa 4.7 GB y usa CPU o GPU).
// Sin él todo funciona igual, con búsqueda por palabras y sin hechos destilados.
//
// Ajustes en <DB_DIR>/local-ai.json, compartidos por hooks, MCP, vista y comandos:
//   enabled        interruptor general (false = nunca se contacta a Ollama)
//   embeddings     búsqueda semántica (nomic-embed-text, ~275 MB, liviano)
//   distill        hechos destilados de cada sesión (qwen2.5:7b, ~4.7 GB, pesado)
//   reportSummary  resumen breve en los reportes de actividad (mismo modelo pesado)
// Variables que mandan sobre el archivo: AGENTS_RAM_LOCAL_AI=0 (todo),
// AGENTS_RAM_DISTILL=0 y AGENTS_RAM_REPORT_SUMMARY=0.
const fs = require('fs');
const path = require('path');
const { dataDir, env } = require('./paths');

const FEATURES = ['embeddings', 'distill', 'reportSummary'];
const DEFAULTS = { enabled: true, embeddings: true, distill: true, reportSummary: true };
const LABELS = {
  embeddings: 'Búsqueda semántica',
  distill: 'Hechos destilados',
  reportSummary: 'Resumen en los reportes',
};
// Nombres que acepta la terminal (bin/local-ai.js).
const ALIASES = {
  busqueda: 'embeddings', búsqueda: 'embeddings', semantica: 'embeddings', embeddings: 'embeddings',
  hechos: 'distill', destilacion: 'distill', distill: 'distill',
  resumen: 'reportSummary', resumenes: 'reportSummary', reportes: 'reportSummary', reportsummary: 'reportSummary',
};

const file = () => path.join(dataDir(), 'local-ai.json');

function readFile() {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf-8'));
    return Object.fromEntries(Object.entries(raw).filter(([k, v]) => k in DEFAULTS && typeof v === 'boolean'));
  } catch { return {}; }
}

// Lo guardado más lo que imponen las variables de entorno (forced dice cuáles).
function settings() {
  const saved = { ...DEFAULTS, ...readFile() };
  const forced = {};
  if (env('LOCAL_AI') === '0') forced.enabled = 'AGENTS_RAM_LOCAL_AI=0';
  if (env('DISTILL') === '0') forced.distill = 'AGENTS_RAM_DISTILL=0';
  if (env('REPORT_SUMMARY') === '0') forced.reportSummary = 'AGENTS_RAM_REPORT_SUMMARY=0';
  const effective = { ...saved };
  for (const k of Object.keys(forced)) effective[k] = false;
  return { saved, effective, forced };
}

// ¿Se puede usar el modelo local para esta función?
function allowed(feature) {
  const { effective } = settings();
  return effective.enabled && !!effective[feature];
}

function save(patch) {
  const next = { ...DEFAULTS, ...readFile() };
  for (const [k, v] of Object.entries(patch || {})) {
    if (!(k in DEFAULTS)) throw new Error(`Ajuste desconocido: ${k}`);
    next[k] = !!v;
  }
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), `${JSON.stringify(next, null, 2)}\n`);
  return settings();
}

// Qué hay en este PC: si Ollama responde y qué modelos tiene. Solo consulta si
// el interruptor general está encendido (apagado = ni una petición a Ollama).
async function detect() {
  const { OLLAMA_BASE, MODEL } = require('./embeddings');
  const { DISTILL_MODEL } = require('./distill');
  const out = { url: OLLAMA_BASE, checked: false, running: false, models: { embeddings: MODEL, distill: DISTILL_MODEL }, installed: { embeddings: false, distill: false } };
  if (!settings().effective.enabled) return out;
  out.checked = true;
  try {
    const res = await fetch(`${OLLAMA_BASE}/api/tags`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return out;
    const { models = [] } = await res.json();
    out.running = true;
    const has = (m) => models.some((x) => x.name === m || x.name === `${m}:latest` || x.name.startsWith(`${m}:`));
    out.installed = { embeddings: has(MODEL), distill: has(DISTILL_MODEL) };
  } catch { /* no está o no responde */ }
  return out;
}

module.exports = { FEATURES, DEFAULTS, LABELS, ALIASES, settings, allowed, save, detect, file };
