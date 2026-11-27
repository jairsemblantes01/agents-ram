// Presencia en el equipo: los hooks avisan al hub que hay una sesión de agente
// abierta, como mucho una vez por minuto por agente, en un proceso aparte para
// no demorar la sesión. Solo viaja qué agente es y en qué proyectos del equipo
// se está trabajando; nada del contenido. Sin equipo (sin team.json) no hace nada.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { dataDir, env } = require('./paths');

const EVERY_MS = 60 * 1000;

function beat({ client = 'claude', cwd = '', ended = false } = {}) {
  try {
    if (env('PRESENCE') === '0') return false;
    const dir = dataDir();
    if (!fs.existsSync(path.join(dir, 'team.json'))) return false;
    const file = path.join(dir, 'presence.json');
    let st = {};
    try { st = JSON.parse(fs.readFileSync(file, 'utf-8')); } catch { /* primera vez */ }
    const prev = st[client] || {};
    const now = Date.now();
    if (!ended && prev.cwd === cwd && now - (prev.at || 0) < EVERY_MS) return false;
    st[client] = ended ? { at: 0, cwd: '' } : { at: now, cwd };
    fs.writeFileSync(file, JSON.stringify(st));
    const args = [path.join(__dirname, '..', 'bin', 'team.js'), 'presence', '--client', client, '--cwd', cwd || ''];
    if (ended) args.push('--ended');
    spawn(process.execPath, args, { detached: true, stdio: 'ignore', env: process.env }).unref();
    return true;
  } catch { return false; }
}

module.exports = { beat, EVERY_MS };
