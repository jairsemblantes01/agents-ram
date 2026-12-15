// Botón «Uso» (lib/usage.js): cómo se lee la cuota de cada proveedor. Sin llamar a ningún CLI.
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');

const u = require('../lib/usage');

test('nombre de cada ventana según sus minutos', () => {
  assert.equal(u.windowLabel(300), '5 horas');
  assert.equal(u.windowLabel(1440), '1 día');
  assert.equal(u.windowLabel(10080), '7 días');
  assert.equal(u.windowLabel(90), '90 min');
});

test('Claude Code: ventanas de 5 h y 7 días desde lo que guarda la barra de estado', () => {
  const w = u.claudeFromCache({ rate_limits: { five_hour: { used_percentage: 83, resets_at: 1797379800 }, seven_day: { used_percentage: 73, resets_at: 1797696000 } } });
  assert.deepEqual(w.map((x) => [x.label, x.used_percent, x.remaining_percent]), [['5 horas', 83, 17], ['7 días', 73, 27]]);
  assert.equal(w[0].resets_at, new Date(1797379800 * 1000).toISOString());
  assert.deepEqual(u.claudeFromCache({}), []);
});

test('Codex: el último rate_limits de la sesión', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'usage-codex-')), 'rollout.jsonl');
  const ev = (used) => JSON.stringify({ timestamp: '2026-12-15T20:00:00Z', type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: used, window_minutes: 1440, resets_at: 1797433996 }, secondary: { used_percent: 1, window_minutes: 10080, resets_at: 1797824584 } } } });
  fs.writeFileSync(f, [ev(5), '{"type":"turn_context","payload":{}}', ev(15)].join('\n'));
  const hit = u.codexLimitsFromRollout(f);
  assert.equal(hit.rl.primary.used_percent, 15);
  assert.equal(u.codexLimitsFromRollout('/no/existe'), null);
});

test('OpenCode: sesiones, costo y tokens de `opencode stats`', () => {
  const text = '│Sessions                                             19 │\n│Total Cost                                        $0.00 │\n│Input                                            245.3K │';
  const s = u.opencodeStats(text);
  assert.equal(s.sessions, '19');
  assert.equal(s.cost, '$0.00');
  assert.equal(s.input, '245.3K');
});

test('la barra de estado guarda la cuota de Claude Code solo si llega rate_limits', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'usage-claude-')), 'sub', 'claude-rate-limits.json');
  const prev = process.env.AGENTS_RAM_CLAUDE_LIMITS;
  process.env.AGENTS_RAM_CLAUDE_LIMITS = file;
  try {
    assert.equal(u.saveClaudeLimits({ model: { id: 'claude-opus-5-5' } }), false);
    assert.equal(fs.existsSync(file), false);
    assert.equal(u.saveClaudeLimits({ model: { id: 'claude-opus-5-5' }, rate_limits: { five_hour: { used_percentage: 40, resets_at: 1797379800 } } }), true);
    const saved = JSON.parse(fs.readFileSync(file, 'utf-8'));
    assert.equal(saved.model, 'claude-opus-5-5');
    assert.deepEqual(u.claudeFromCache(saved).map((w) => [w.label, w.used_percent]), [['5 horas', 40]]);
  } finally {
    if (prev === undefined) delete process.env.AGENTS_RAM_CLAUDE_LIMITS; else process.env.AGENTS_RAM_CLAUDE_LIMITS = prev;
  }
});
