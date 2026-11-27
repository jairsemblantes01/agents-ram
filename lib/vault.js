// Información relevante del administrador: una bóveda que se respalda en el hub
// pero cifrada en este PC (AES-256-GCM, clave derivada con scrypt de una
// contraseña que solo conoce el administrador). El hub guarda solo texto
// cifrado: ni los títulos le llegan en claro. Editores y lectores no tienen acceso.
//
// Cada entrada: { id, title, tags[], body (markdown), files[{ name, data(base64) }] }.
// En el hub se guarda en dos partes cifradas: head (título, etiquetas, nombres de
// adjuntos, fecha) para listar sin bajar todo, y body (contenido y adjuntos).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { dataDir } = require('./paths');

const KDF = { name: 'scrypt', N: 32768, r: 8, p: 1, len: 32 };
const CHECK = 'agents-ram-vault-ok';
const MIN_PASS = 10;
const MAX_FILE = 15 * 1024 * 1024;

const keyFile = () => path.join(dataDir(), 'vault.key');

function team() { return require('./team'); }

function adminConfig() {
  const cfg = team().readConfig();
  if (!cfg) throw new Error('Conecta este PC al equipo como administrador para usar la información relevante');
  if (cfg.role !== 'admin') throw new Error('La información relevante es solo para el administrador');
  return cfg;
}

async function call(method, pathname, body) {
  const cfg = adminConfig();
  const headers = { Accept: 'application/json', Authorization: `Bearer ${cfg.token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(`${cfg.hub}${pathname}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60000), redirect: 'error' });
  } catch (e) {
    throw new Error(`No se pudo contactar el hub (${e.cause?.code || e.name})`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `El hub respondió ${res.status}`), { status: res.status, data });
  return data;
}

// --- Cifrado ---------------------------------------------------------------------------

function deriveKey(passphrase, saltB64, kdf = KDF) {
  return crypto.scryptSync(String(passphrase).normalize('NFC'), Buffer.from(saltB64, 'base64'), kdf.len, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 128 * kdf.N * kdf.r * 2 });
}

// v1 | iv(12) | tag(16) | cifrado. El id va como dato autenticado: una parte
// cifrada no se puede mover a otra entrada sin que falle.
function encrypt(key, obj, aad) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const enc = Buffer.concat([c.update(JSON.stringify(obj), 'utf-8'), c.final()]);
  return Buffer.concat([Buffer.from([1]), iv, c.getAuthTag(), enc]).toString('base64');
}

function decrypt(key, b64, aad) {
  const buf = Buffer.from(b64, 'base64');
  if (buf[0] !== 1) throw new Error('Formato cifrado desconocido');
  const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(1, 13));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(buf.subarray(13, 29));
  return JSON.parse(Buffer.concat([d.update(buf.subarray(29)), d.final()]).toString('utf-8'));
}

function readKey() {
  try {
    const k = JSON.parse(fs.readFileSync(keyFile(), 'utf-8'));
    return { key: Buffer.from(k.key, 'base64'), salt: k.salt };
  } catch { return null; }
}

function writeKey(key, salt) {
  fs.mkdirSync(path.dirname(keyFile()), { recursive: true });
  fs.writeFileSync(keyFile(), JSON.stringify({ key: key.toString('base64'), salt }), { mode: 0o600 });
  fs.chmodSync(keyFile(), 0o600);
}

// La clave guardada sirve solo si corresponde a la sal actual del hub.
async function requireKey() {
  adminConfig(); // primero el rol: a un editor o lector no se le habla de contraseñas
  const local = readKey();
  if (!local) throw Object.assign(new Error('La información relevante está bloqueada: escribe su contraseña'), { locked: true });
  const meta = await call('GET', '/api/vault/meta');
  if (!meta.salt) throw new Error('La información relevante todavía no tiene contraseña');
  if (meta.salt !== local.salt) {
    fs.rmSync(keyFile(), { force: true });
    throw Object.assign(new Error('La contraseña cambió en otro equipo: escríbela de nuevo'), { locked: true });
  }
  return local.key;
}

// --- Estado, crear, desbloquear, bloquear, cambiar contraseña ----------------------------

async function status() {
  const cfg = team().readConfig();
  if (!cfg) return { available: false, reason: 'Sin equipo' };
  if (cfg.role !== 'admin') return { available: false, reason: 'Solo para el administrador' };
  const meta = await call('GET', '/api/vault/meta');
  const local = readKey();
  return { available: true, configured: !!meta.salt, unlocked: !!(local && meta.salt && local.salt === meta.salt) };
}

function checkPassphrase(p) {
  if (typeof p !== 'string' || p.length < MIN_PASS) throw new Error(`La contraseña debe tener al menos ${MIN_PASS} caracteres`);
}

async function setup(passphrase) {
  checkPassphrase(passphrase);
  const meta = await call('GET', '/api/vault/meta');
  if (meta.salt) throw new Error('La información relevante ya tiene contraseña: desbloquéala');
  const salt = crypto.randomBytes(16).toString('base64');
  const key = deriveKey(passphrase, salt);
  await call('PUT', '/api/vault/meta', { kdf: JSON.stringify(KDF), salt, check: encrypt(key, CHECK, 'check') });
  writeKey(key, salt);
  return { unlocked: true };
}

async function unlock(passphrase) {
  const meta = await call('GET', '/api/vault/meta');
  if (!meta.salt) throw new Error('La información relevante todavía no tiene contraseña');
  const key = deriveKey(passphrase, meta.salt, JSON.parse(meta.kdf));
  try {
    if (decrypt(key, meta.check, 'check') !== CHECK) throw new Error();
  } catch { throw new Error('Contraseña incorrecta'); }
  writeKey(key, meta.salt);
  return { unlocked: true };
}

function lock() {
  fs.rmSync(keyFile(), { force: true });
  return { unlocked: false };
}

// Cambiar la contraseña: se vuelve a cifrar todo con la clave nueva.
async function changePassphrase(current, next) {
  checkPassphrase(next);
  await unlock(current);
  const oldKey = readKey().key;
  const salt = crypto.randomBytes(16).toString('base64');
  const key = deriveKey(next, salt);
  const rows = await call('GET', '/api/vault');
  const full = await Promise.all(rows.map((r) => call('GET', `/api/vault/${r.id}`)));
  for (const r of full) {
    const head = decrypt(oldKey, r.head, `head:${r.id}`);
    const body = decrypt(oldKey, r.body, `body:${r.id}`);
    await call('PUT', `/api/vault/${r.id}`, { head: encrypt(key, head, `head:${r.id}`), body: encrypt(key, body, `body:${r.id}`), baseVersion: r.version });
  }
  await call('PUT', '/api/vault/meta', { kdf: JSON.stringify(KDF), salt, check: encrypt(key, CHECK, 'check'), replace: true });
  writeKey(key, salt);
  return { entries: full.length };
}

// --- Entradas ---------------------------------------------------------------------------------

async function list() {
  const key = await requireKey();
  const rows = await call('GET', '/api/vault');
  return rows.map((r) => {
    try { return { id: r.id, version: r.version, size: r.size, updated_at: r.updated_at, ...decrypt(key, r.head, `head:${r.id}`) }; } catch {
      return { id: r.id, version: r.version, size: r.size, updated_at: r.updated_at, title: '(no se pudo descifrar)', tags: [], files: [], broken: true };
    }
  });
}

async function get(id) {
  const key = await requireKey();
  const r = await call('GET', `/api/vault/${encodeURIComponent(id)}`);
  return { id: r.id, version: r.version, updated_at: r.updated_at, ...decrypt(key, r.head, `head:${r.id}`), ...decrypt(key, r.body, `body:${r.id}`) };
}

async function save({ id, title, tags = [], body = '', files = [], baseVersion = null }) {
  const key = await requireKey();
  const entryId = id || crypto.randomBytes(16).toString('hex');
  if (!/^[a-f0-9]{32}$/.test(entryId)) throw new Error('Identificador no válido');
  const cleanTitle = String(title || '').trim().slice(0, 200);
  if (!cleanTitle) throw new Error('Falta el título');
  const cleanTags = (Array.isArray(tags) ? tags : String(tags).split(',')).map((t) => String(t).trim()).filter(Boolean).slice(0, 20);
  const cleanFiles = (files || []).map((f) => {
    const name = path.basename(String(f.name || '')).slice(0, 200);
    if (!name || typeof f.data !== 'string') throw new Error('Adjunto no válido');
    if (Buffer.from(f.data, 'base64').length > MAX_FILE) throw new Error(`${name} supera ${MAX_FILE / 1048576} MB`);
    return { name, data: f.data };
  });
  const updated = new Date().toISOString();
  const head = { title: cleanTitle, tags: cleanTags, files: cleanFiles.map((f) => ({ name: f.name, size: Buffer.from(f.data, 'base64').length })), edited: updated };
  const r = await call('PUT', `/api/vault/${entryId}`, {
    head: encrypt(key, head, `head:${entryId}`),
    body: encrypt(key, { body: String(body), files: cleanFiles }, `body:${entryId}`),
    baseVersion,
  });
  return { id: entryId, version: r.version };
}

async function remove(id) {
  adminConfig();
  return call('DELETE', `/api/vault/${encodeURIComponent(id)}`);
}

module.exports = { keyFile, status, setup, unlock, lock, changePassphrase, list, get, save, remove, encrypt, decrypt, deriveKey };
