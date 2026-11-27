// Biblioteca global de skills y agentes: se escriben una vez en una carpeta
// propia y se reparten a cada cliente (Claude Code, Cursor, Codex, OpenCode)
// en el formato que cada uno lee.
//
//   <biblioteca>/skills/<nombre>/SKILL.md   (+ los archivos que la skill use)
//   <biblioteca>/agents/<nombre>.md         (frontmatter + instrucciones)
//
// Skills: el formato SKILL.md ya es común, así que se enlazan (symlink) tal cual.
// Agentes: cada cliente tiene el suyo, así que se genera un archivo por cliente
// con la marca MARK. Solo se tocan entradas propias (symlinks hacia la
// biblioteca o archivos con la marca); lo ajeno con el mismo nombre se reporta
// como conflicto y se deja como está.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { env, dataDir } = require('./paths');

const MARK = 'agents-ram:managed';
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const KINDS = ['skills', 'agents'];

// Dónde lee cada cliente. `root` decide si el cliente está instalado.
const CLIENTS = {
  claude: { label: 'Claude Code', root: ['.claude'], skills: ['.claude', 'skills'], agents: ['.claude', 'agents'], ext: '.md' },
  cursor: { label: 'Cursor', root: ['.cursor'], skills: ['.cursor', 'skills'], agents: ['.cursor', 'agents'], ext: '.md' },
  // Codex lee las skills de usuario en ~/.agents/skills.
  codex: { label: 'Codex', root: ['.codex'], skills: ['.agents', 'skills'], agents: ['.codex', 'agents'], ext: '.toml' },
  // OpenCode también lee ~/.claude/skills y ~/.agents/skills: su carpeta propia
  // solo se usa si la skill no llega por esas (ver skillDirsFor).
  opencode: { label: 'OpenCode', root: ['.config', 'opencode'], skills: ['.config', 'opencode', 'skills'], agents: ['.config', 'opencode', 'agents'], ext: '.md' },
};
const CLIENT_IDS = Object.keys(CLIENTS);

// Herramientas de Claude que escriben: un agente sin ninguna es de solo lectura.
const WRITE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash'];

function libraryDir() {
  return env('LIBRARY_DIR') || path.join(dataDir(), 'library');
}

// Biblioteca del equipo: copia de solo lectura de la biblioteca del
// administrador, que trae lib/team.js desde el hub. Se reparte junto a la
// personal; si un nombre coincide, gana la personal.
function teamLibraryDir() {
  return env('TEAM_LIBRARY_DIR') || path.join(dataDir(), 'team-library');
}

function ctx(opts = {}) {
  const home = opts.home || os.homedir();
  const lib = opts.libDir || libraryDir();
  const team = opts.teamDir || teamLibraryDir();
  const p = (parts) => path.join(home, ...parts);
  const present = Object.fromEntries(CLIENT_IDS.map((c) => [c, fs.existsSync(p(CLIENTS[c].root))]));
  return { home, lib, team, p, present };
}

// Carpeta de una fuente: 'personal' (editable) o 'team' (solo lectura).
const sourceDir = (c, source) => (source === 'team' ? c.team : c.lib);

function validName(name) {
  return typeof name === 'string' && NAME_RE.test(name);
}

function assertName(name) {
  if (!validName(name)) throw new Error(`Nombre no válido: "${name}". Usa letras, números, punto, guion o guion bajo (máx. 64).`);
}

// --- Frontmatter (subconjunto de YAML: lo que usan skills y agentes) --------

function splitFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { data: {}, body: text, has: false };
  return { data: parseYamlLite(m[1]), body: text.slice(m[0].length), has: true };
}

function scalar(raw) {
  let v = raw.trim();
  if (/^\[.*\]$/.test(v)) return v.slice(1, -1).split(',').map((s) => scalar(s)).filter((s) => s !== '');
  if (/^".*"$/.test(v)) { try { return JSON.parse(v); } catch { return v.slice(1, -1); } }
  if (/^'.*'$/.test(v)) return v.slice(1, -1).replace(/''/g, "'");
  v = v.replace(/\s+#.*$/, '');
  if (v === 'true') return true;
  if (v === 'false') return false;
  return v;
}

// Solo claves de primer nivel. Soporta escalares, listas [a, b] o con guiones,
// bloques | y >, y escalares que siguen en líneas indentadas.
function parseYamlLite(src) {
  const data = {};
  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^([A-Za-z_][\w-]*):(?:[ \t]+(.*))?$/.exec(lines[i]);
    if (!m) continue;
    const key = m[1];
    const v = (m[2] || '').trim();
    const block = [];
    while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || (lines[i + 1].trim() === '' && /^\s/.test(lines[i + 2] || '')))) block.push(lines[++i]);
    if (/^[|>][-+]?$/.test(v)) data[key] = block.map((l) => l.trim()).join(v[0] === '>' ? ' ' : '\n').trim();
    else if (v === '' && block.some((l) => /^\s*-\s/.test(l))) data[key] = block.filter((l) => /^\s*-\s/.test(l)).map((l) => scalar(l.replace(/^\s*-\s+/, '')));
    else if (v === '') data[key] = block.length ? null : '';
    else if (block.length && !/^["'[]/.test(v)) data[key] = [v, ...block.map((l) => l.trim())].join(' ');
    else data[key] = scalar(v);
  }
  return data;
}

const list = (v) => (Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? v.split(',') : []).map((s) => String(s).trim()).filter(Boolean);
const yamlStr = (s) => JSON.stringify(String(s)); // las comillas dobles de JSON son YAML válido
const tomlStr = (s) => JSON.stringify(String(s)); // y también strings básicos de TOML

// Clientes a los que va un elemento: `clients: [claude, cursor]`; sin el campo, todos.
function clientsOf(data) {
  const c = list(data.clients).filter((x) => CLIENT_IDS.includes(x));
  return c.length ? c : CLIENT_IDS.slice();
}

// --- Lectura de la biblioteca ------------------------------------------------

function itemPath(lib, kind, name) {
  return kind === 'skills' ? path.join(lib, 'skills', name, 'SKILL.md') : path.join(lib, 'agents', `${name}.md`);
}

function listFiles(dir, base = dir, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) listFiles(full, base, out);
    else out.push(path.relative(base, full));
    if (out.length > 200) break;
  }
  return out.sort();
}

function readItem(kind, name, opts = {}) {
  if (!KINDS.includes(kind)) throw new Error(`Tipo desconocido: ${kind}`);
  assertName(name);
  const source = opts.source === 'team' ? 'team' : 'personal';
  const file = itemPath(sourceDir(ctx(opts), source), kind, name);
  const content = fs.readFileSync(file, 'utf-8');
  const { data, body } = splitFrontmatter(content);
  const item = {
    kind, name, source, file, content, body,
    description: typeof data.description === 'string' ? data.description : '',
    clients: clientsOf(data),
    data,
  };
  if (kind === 'skills') item.files = listFiles(path.dirname(file)).filter((f) => f !== 'SKILL.md');
  return item;
}

function listNames(lib, kind) {
  const dir = path.join(lib, kind);
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return entries
    .filter((e) => (kind === 'skills'
      ? (e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'SKILL.md')))
      : (e.isFile() && e.name.endsWith('.md'))))
    .map((e) => (kind === 'skills' ? e.name : e.name.slice(0, -3)))
    .filter(validName)
    .sort();
}

// Con `source: 'team'`, la biblioteca del equipo; por defecto, la personal.
function listLibrary(opts = {}) {
  const source = opts.source === 'team' ? 'team' : 'personal';
  const dir = sourceDir(ctx(opts), source);
  const out = {};
  for (const kind of KINDS) {
    out[kind] = listNames(dir, kind).map((name) => {
      try { return readItem(kind, name, { ...opts, source }); } catch (e) { return { kind, name, source, error: e.message, clients: [] }; }
    });
  }
  return out;
}

// Lo que se reparte: la personal más lo del equipo que no choque con ella.
function effectiveLibrary(opts = {}) {
  const mine = listLibrary({ ...opts, source: 'personal' });
  const team = listLibrary({ ...opts, source: 'team' });
  const out = {};
  for (const kind of KINDS) {
    const taken = new Set(mine[kind].map((i) => i.name));
    out[kind] = [...mine[kind], ...team[kind].filter((i) => !taken.has(i.name))];
  }
  return out;
}

// --- Escritura en la biblioteca ----------------------------------------------

// Fija `name:` en el frontmatter (lo crea si falta) para que coincida con el archivo.
function withName(content, name) {
  const text = content.replace(/^﻿/, '');
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return `---\nname: ${name}\n---\n\n${text}`;
  const fm = /^name:.*$/m.test(m[1]) ? m[1].replace(/^name:.*$/m, `name: ${name}`) : `name: ${name}\n${m[1]}`;
  return `---\n${fm}\n---${text.slice(m[0].length)}`;
}

function writeItem(kind, name, content, opts = {}) {
  if (!KINDS.includes(kind)) throw new Error(`Tipo desconocido: ${kind}`);
  assertName(name);
  if (typeof content !== 'string') throw new Error('Falta el contenido');
  const { lib } = ctx(opts);
  const file = itemPath(lib, kind, name);
  const next = withName(content, name);
  if (!splitFrontmatter(next).data.description) throw new Error('Falta `description` en el frontmatter: es lo que el agente lee para decidir cuándo usarlo.');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, next.endsWith('\n') ? next : `${next}\n`);
  return readItem(kind, name, opts);
}

// Archivos que acompañan a una skill subida (scripts, referencias…): rutas
// relativas dentro de su carpeta, sin salirse de ella.
const UPLOAD_MAX_FILES = 200;
const UPLOAD_MAX_BYTES = 8 * 1024 * 1024;

function safeRelPath(p) {
  if (typeof p !== 'string' || !p || p.length > 240 || p.includes('\0') || p.includes('\\')) return null;
  const norm = path.posix.normalize(p);
  if (norm.startsWith('/') || norm === '.' || norm.split('/').some((s) => s === '..' || s === '')) return null;
  return norm;
}

// Sube un SKILL.md o un agente (.md) desde el visor. Con `replace`, lo que
// había con ese nombre se sustituye: una skill subida con su carpeta, entera;
// un SKILL.md solo, únicamente ese archivo. Todo se valida antes de borrar nada.
function uploadItem(kind, name, content, { files = [], replace = false, ...opts } = {}) {
  if (!KINDS.includes(kind)) throw new Error(`Tipo desconocido: ${kind}`);
  assertName(name);
  if (typeof content !== 'string' || !content.trim()) throw new Error('El archivo está vacío');
  if (!splitFrontmatter(withName(content, name)).data.description) {
    throw new Error('Falta `description` en el frontmatter (--- description: … ---)');
  }
  if (!Array.isArray(files)) throw new Error('`files` debe ser una lista');
  if (kind === 'agents' && files.length) throw new Error('Un agente es un solo archivo .md');
  if (files.length > UPLOAD_MAX_FILES) throw new Error(`Demasiados archivos (máx. ${UPLOAD_MAX_FILES})`);
  let total = 0;
  const decoded = files.map((f) => {
    const rel = safeRelPath(f && f.path);
    if (!rel) throw new Error(`Ruta no válida: ${f && f.path}`);
    if (rel === 'SKILL.md') throw new Error('SKILL.md va como contenido, no como archivo extra');
    if (typeof f.data !== 'string') throw new Error(`Falta el contenido de ${rel}`);
    const buf = Buffer.from(f.data, 'base64');
    total += buf.length;
    return { rel, buf };
  });
  if (total > UPLOAD_MAX_BYTES) throw new Error(`Los archivos suman más de ${UPLOAD_MAX_BYTES / 1048576} MB`);

  const { lib } = ctx(opts);
  if (listNames(lib, kind).includes(name)) {
    if (!replace) {
      const err = new Error(`Ya existe "${name}" en la biblioteca`);
      err.code = 'EXISTS';
      throw err;
    }
    // Con carpeta, la skill se sustituye entera; con solo SKILL.md, se conservan sus archivos.
    if (kind === 'skills' && decoded.length) fs.rmSync(path.join(lib, 'skills', name), { recursive: true, force: true });
  }
  writeItem(kind, name, content, opts);
  const dir = path.join(lib, 'skills', name);
  for (const { rel, buf } of decoded) {
    const dest = path.join(dir, ...rel.split('/'));
    if (!dest.startsWith(dir + path.sep)) throw new Error(`Ruta no válida: ${rel}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buf);
  }
  return readItem(kind, name, opts);
}

// Pasa un elemento de la biblioteca personal a la del equipo (se sube al sincronizar).
function moveToTeam(kind, name, opts = {}) {
  if (!KINDS.includes(kind)) throw new Error(`Tipo desconocido: ${kind}`);
  assertName(name);
  const c = ctx(opts);
  if (!listNames(c.lib, kind).includes(name)) throw new Error(`"${name}" no está en tu biblioteca`);
  if (listNames(c.team, kind).includes(name)) throw new Error(`Ya hay "${name}" en la biblioteca del equipo`);
  const from = kind === 'skills' ? path.join(c.lib, 'skills', name) : itemPath(c.lib, kind, name);
  const to = kind === 'skills' ? path.join(c.team, 'skills', name) : itemPath(c.team, kind, name);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true });
  fs.rmSync(from, { recursive: true, force: true });
  return readItem(kind, name, { ...opts, source: 'team' });
}

// Copia un elemento de la biblioteca del equipo a la personal (con todos los
// archivos de la skill) para poder modificarlo: desde entonces gana la copia.
function copyFromTeam(kind, name, opts = {}) {
  if (!KINDS.includes(kind)) throw new Error(`Tipo desconocido: ${kind}`);
  assertName(name);
  const c = ctx(opts);
  if (!listNames(c.team, kind).includes(name)) throw new Error(`"${name}" no está en la biblioteca del equipo`);
  if (listNames(c.lib, kind).includes(name)) throw new Error(`Ya tienes "${name}" en tu biblioteca`);
  if (kind === 'skills') fs.cpSync(path.join(c.team, 'skills', name), path.join(c.lib, 'skills', name), { recursive: true });
  else {
    fs.mkdirSync(path.join(c.lib, 'agents'), { recursive: true });
    fs.copyFileSync(itemPath(c.team, kind, name), itemPath(c.lib, kind, name));
  }
  return readItem(kind, name, opts);
}

function deleteItem(kind, name, opts = {}) {
  if (!KINDS.includes(kind)) throw new Error(`Tipo desconocido: ${kind}`);
  assertName(name);
  const { lib } = ctx(opts);
  const target = kind === 'skills' ? path.join(lib, 'skills', name) : itemPath(lib, kind, name);
  if (!fs.existsSync(target)) throw new Error(`No existe en la biblioteca: ${name}`);
  fs.rmSync(target, { recursive: true, force: true });
}

// --- Traducción de agentes a cada cliente -------------------------------------

function agentSpec(item) {
  const d = item.data;
  const tools = list(d.tools);
  const readonly = typeof d.readonly === 'boolean' ? d.readonly : tools.length > 0 && !tools.some((t) => WRITE_TOOLS.includes(t));
  return {
    name: item.name,
    description: item.description,
    tools,
    readonly,
    mode: typeof d.mode === 'string' ? d.mode : 'subagent',
    model: (c) => (typeof d[`${c}_model`] === 'string' ? d[`${c}_model`] : c === 'claude' && typeof d.model === 'string' ? d.model : ''),
    reasoning: typeof d.codex_reasoning === 'string' ? d.codex_reasoning : '',
    body: item.body.replace(/^\s+/, '').replace(/\s+$/, ''),
  };
}

function markLine(item) {
  return `${MARK} · generado desde ${item.file}; edítalo en la biblioteca, no aquí`;
}

function renderAgent(client, item) {
  const a = agentSpec(item);
  if (client === 'codex') {
    const lines = [`# ${markLine(item)}`, `name = ${tomlStr(a.name)}`, `description = ${tomlStr(a.description)}`];
    if (a.model('codex')) lines.push(`model = ${tomlStr(a.model('codex'))}`);
    if (a.reasoning) lines.push(`model_reasoning_effort = ${tomlStr(a.reasoning)}`);
    if (a.readonly) lines.push('sandbox_mode = "read-only"');
    lines.push(`developer_instructions = ${tomlStr(a.body)}`);
    return `${lines.join('\n')}\n`;
  }
  const fm = [`# ${markLine(item)}`];
  if (client !== 'opencode') fm.push(`name: ${a.name}`);
  fm.push(`description: ${yamlStr(a.description)}`);
  if (client === 'claude' && a.tools.length) fm.push(`tools: ${a.tools.join(', ')}`);
  if (client === 'cursor' && a.readonly) fm.push('readonly: true');
  if (client === 'opencode') {
    fm.push(`mode: ${a.mode}`);
    // Solo lectura: no edita; si el agente usa Bash (p. ej. git diff, tests), lo pide en vez de no poder.
    if (a.readonly) fm.push('permission:', '  edit: deny', `  bash: ${a.tools.includes('Bash') ? 'ask' : 'deny'}`);
  }
  if (a.model(client)) fm.push(`model: ${a.model(client)}`);
  return `---\n${fm.join('\n')}\n---\n\n${a.body}\n`;
}

// --- Sincronización ----------------------------------------------------------

// Carpetas de skills a las que va una skill. OpenCode se salta su carpeta si la
// skill ya llega por ~/.claude/skills o ~/.agents/skills (las lee igual).
function skillDirsFor(item, c) {
  const enabled = item.clients.filter((id) => c.present[id]);
  const dirs = new Map(); // carpeta → clientes que la leen
  for (const id of enabled) {
    if (id === 'opencode' && (enabled.includes('claude') || enabled.includes('codex'))) continue;
    const dir = c.p(CLIENTS[id].skills);
    dirs.set(dir, [...(dirs.get(dir) || []), id]);
  }
  return dirs;
}

function allSkillDirs(c) {
  return [...new Set(CLIENT_IDS.filter((id) => c.present[id]).map((id) => c.p(CLIENTS[id].skills)))];
}

function linkTarget(p) {
  try {
    if (!fs.lstatSync(p).isSymbolicLink()) return { exists: true, link: null };
    return { exists: true, link: path.resolve(path.dirname(p), fs.readlinkSync(p)) };
  } catch { return { exists: false, link: null }; }
}

const isManagedFile = (file) => { try { return fs.readFileSync(file, 'utf-8').includes(MARK); } catch { return false; } };

// Sin dryRun aplica los cambios; con dryRun solo dice qué haría. Devuelve una
// fila por elemento y destino: ok | create | update | remove | conflict.
function sync(opts = {}) {
  const c = ctx(opts);
  const dry = !!opts.dryRun;
  const only = opts.empty ? { skills: [], agents: [] } : effectiveLibrary(opts);
  const report = [];
  const add = (r) => report.push(r);

  // Skills → symlinks. Propios = los que apuntan a la biblioteca personal o a la del equipo.
  const owned = [path.join(c.lib, 'skills'), path.join(c.team, 'skills')];
  const isOwnedLink = (link) => !!link && owned.some((root) => link.startsWith(root + path.sep));
  const wanted = new Map(); // carpeta → Set de nombres
  for (const item of only.skills.filter((s) => !s.error)) {
    const src = path.join(sourceDir(c, item.source), 'skills', item.name);
    for (const [dir, clients] of skillDirsFor(item, c)) {
      (wanted.get(dir) || wanted.set(dir, new Set()).get(dir)).add(item.name);
      const dest = path.join(dir, item.name);
      const t = linkTarget(dest);
      const base = { kind: 'skills', name: item.name, source: item.source, clients, path: dest };
      if (t.link === src) { add({ ...base, status: 'ok' }); continue; }
      if (t.exists && !isOwnedLink(t.link)) { add({ ...base, status: 'conflict', detail: 'ya hay una skill con ese nombre que no es de la biblioteca' }); continue; }
      if (!dry) {
        fs.mkdirSync(dir, { recursive: true });
        if (t.exists) fs.unlinkSync(dest);
        fs.symlinkSync(src, dest, 'dir');
      }
      add({ ...base, status: t.exists ? 'update' : 'create' });
    }
  }
  for (const dir of allSkillDirs(c)) {
    let entries = [];
    try { entries = fs.readdirSync(dir); } catch { continue; }
    for (const name of entries) {
      const dest = path.join(dir, name);
      const t = linkTarget(dest);
      if (!isOwnedLink(t.link)) continue;
      if (wanted.get(dir)?.has(name)) continue;
      if (!dry) fs.unlinkSync(dest);
      add({ kind: 'skills', name, clients: [], path: dest, status: 'remove' });
    }
  }

  // Agentes → un archivo generado por cliente
  const wantedAgents = new Set();
  for (const item of only.agents.filter((a) => !a.error)) {
    for (const id of item.clients.filter((x) => c.present[x])) {
      const dest = path.join(c.p(CLIENTS[id].agents), `${item.name}${CLIENTS[id].ext}`);
      wantedAgents.add(dest);
      const base = { kind: 'agents', name: item.name, source: item.source, clients: [id], path: dest };
      const content = renderAgent(id, item);
      let current = null;
      try { current = fs.readFileSync(dest, 'utf-8'); } catch { /* no existe */ }
      if (current === content) { add({ ...base, status: 'ok' }); continue; }
      if (current !== null && !current.includes(MARK)) { add({ ...base, status: 'conflict', detail: 'ya hay un agente con ese nombre que no es de la biblioteca' }); continue; }
      if (!dry) {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, content);
      }
      add({ ...base, status: current === null ? 'create' : 'update' });
    }
  }
  for (const id of CLIENT_IDS.filter((x) => c.present[x])) {
    const dir = c.p(CLIENTS[id].agents);
    let entries = [];
    try { entries = fs.readdirSync(dir); } catch { continue; }
    for (const f of entries.filter((x) => x.endsWith(CLIENTS[id].ext))) {
      const dest = path.join(dir, f);
      if (wantedAgents.has(dest) || !isManagedFile(dest)) continue;
      if (!dry) fs.unlinkSync(dest);
      add({ kind: 'agents', name: f.slice(0, -CLIENTS[id].ext.length), clients: [id], path: dest, status: 'remove' });
    }
  }
  return report;
}

// Quita todo lo que la biblioteca puso en los clientes (la biblioteca queda intacta).
function unsync(opts = {}) {
  return sync({ ...opts, empty: true });
}

// --- Skills y agentes que ya existen fuera de la biblioteca ---------------------

function realpath(p) {
  try { return fs.realpathSync(p); } catch { return null; }
}

// Lo que cada cliente tiene instalado por su cuenta, para poder importarlo.
function discover(opts = {}) {
  const c = ctx(opts);
  const ownedReal = [path.join(c.lib, 'skills'), path.join(c.team, 'skills')].map(realpath).filter(Boolean);
  const inLib = { skills: new Set(listNames(c.lib, 'skills')), agents: new Set(listNames(c.lib, 'agents')) };
  const found = new Map();
  const note = (kind, name, client, p) => {
    const key = `${kind}/${name}`;
    const row = found.get(key) || { kind, name, clients: [], paths: [], inLibrary: inLib[kind].has(name) };
    if (!row.clients.includes(client)) row.clients.push(client);
    if (!row.paths.includes(p)) row.paths.push(p);
    found.set(key, row);
  };
  for (const id of CLIENT_IDS.filter((x) => c.present[x])) {
    const sdir = c.p(CLIENTS[id].skills);
    let entries = [];
    try { entries = fs.readdirSync(sdir); } catch { /* sin carpeta */ }
    for (const name of entries) {
      const p = path.join(sdir, name);
      if (name.startsWith('.') || !validName(name) || !fs.existsSync(path.join(p, 'SKILL.md'))) continue;
      if (ownedReal.some((root) => (realpath(p) || '').startsWith(root + path.sep))) continue;
      note('skills', name, id, p);
    }
    if (id === 'codex') continue; // los agentes TOML de Codex no se importan
    const adir = c.p(CLIENTS[id].agents);
    try { entries = fs.readdirSync(adir); } catch { entries = []; }
    for (const f of entries.filter((x) => x.endsWith('.md'))) {
      const p = path.join(adir, f);
      if (!validName(f.slice(0, -3)) || isManagedFile(p)) continue;
      note('agents', f.slice(0, -3), id, p);
    }
  }
  return [...found.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
}

function backupDir(c) {
  return path.join(path.dirname(c.lib), 'library-backups', new Date().toISOString().replace(/[:.]/g, '-'));
}

// Copia a la biblioteca algo que ya existía en un cliente y mueve los originales
// a una carpeta de respaldo, para que la sincronización ponga su enlace en su
// lugar. Solo se respaldan las entradas que son ese mismo contenido.
function importItem(kind, name, fromPath, opts = {}) {
  if (!KINDS.includes(kind)) throw new Error(`Tipo desconocido: ${kind}`);
  assertName(name);
  const c = ctx(opts);
  if (listNames(c.lib, kind).includes(name)) throw new Error(`Ya existe "${name}" en la biblioteca`);
  const candidates = discover(opts).find((r) => r.kind === kind && r.name === name);
  if (!candidates || !candidates.paths.includes(fromPath)) throw new Error(`No encontré "${name}" en ${fromPath}`);
  const backup = backupDir(c);
  const moved = [];
  const move = (p) => {
    const dest = path.join(backup, path.relative(c.home, p));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(p, dest);
    moved.push({ from: p, to: dest });
  };

  if (kind === 'skills') {
    const real = realpath(fromPath);
    fs.cpSync(real, path.join(c.lib, 'skills', name), { recursive: true, dereference: true });
    // Mismo contenido = misma ruta real (p. ej. ~/.claude/skills/x → ~/.agents/skills/x)
    // o un enlace que apunta a una entrada de esas.
    const same = allSkillDirs(c).map((d) => path.join(d, name)).filter((p) => linkTarget(p).exists && realpath(p) === real);
    const pointers = same.filter((p) => linkTarget(p).link);
    const realDirs = same.filter((p) => !linkTarget(p).link);
    [...pointers, ...realDirs].forEach(move);
  } else {
    const item = splitFrontmatter(fs.readFileSync(fromPath, 'utf-8'));
    const d = item.data;
    const fm = [`name: ${name}`, `description: ${yamlStr(d.description || name)}`];
    const tools = list(d.tools);
    if (tools.length) fm.push(`tools: [${tools.join(', ')}]`);
    if (typeof d.model === 'string' && d.model) fm.push(`model: ${d.model}`);
    if (d.readonly === true) fm.push('readonly: true');
    writeItem('agents', name, `---\n${fm.join('\n')}\n---\n\n${item.body.replace(/^\s+/, '')}`, opts);
    move(fromPath);
  }
  return { item: readItem(kind, name, opts), backup, moved };
}

function clientsInfo(opts = {}) {
  const c = ctx(opts);
  return CLIENT_IDS.map((id) => ({
    id,
    label: CLIENTS[id].label,
    present: c.present[id],
    skillsDir: c.p(CLIENTS[id].skills),
    agentsDir: c.p(CLIENTS[id].agents),
  }));
}

module.exports = {
  MARK, CLIENTS, CLIENT_IDS, libraryDir, teamLibraryDir, validName, safeRelPath, effectiveLibrary,
  splitFrontmatter, parseYamlLite, clientsOf,
  listLibrary, readItem, writeItem, uploadItem, deleteItem, copyFromTeam, moveToTeam,
  renderAgent, sync, unsync, discover, importItem, clientsInfo,
};
