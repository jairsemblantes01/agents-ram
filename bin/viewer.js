#!/usr/bin/env node
require('../lib/node-check').requireNode();
const http = require('http');
const fs = require('fs');
const path = require('path');
const {
  openDb, listProjects, listSources, overallStats, pagedObservations, hybridSearch,
  listTags, setTag, deleteTag, rootsOfTag,
} = require('../lib/db');
const { buildGraph } = require('../lib/graph');
const { env } = require('../lib/paths');
const library = require('../lib/library');
const team = require('../lib/team');
const { Relay } = require('../lib/team-stream');
const { ConsoleManager } = require('../lib/console');
const { createConsoleHttp } = require('../lib/console-http');

// Tiempo real: la ventana y el icono de la barra escuchan /api/team/stream; la
// vista mantiene una sola conexión con el hub mientras alguien escuche.
const relay = new Relay(() => team.readConfig());
function teamStream(req, res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.write(`retry: 3000\nevent: status\ndata: ${JSON.stringify({ status: relay.status })}\n\n`);
  const onMsg = ({ type, data }) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  relay.on('msg', onMsg);
  relay.add();
  req.on('close', () => { clearInterval(ping); relay.off('msg', onMsg); relay.remove(); });
}
const vault = require('../lib/vault');
const docs = require('../lib/docs');

const PORT = env('VIEWER_PORT') || 4317;
const STATIC_DIR = path.join(__dirname, '..', 'viewer');

const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.svg': 'image/svg+xml' };

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

// Con la pestaña Consola, una XSS en cualquier vista equivaldría a una shell: la política
// de contenido solo admite scripts del propio visor y prohíbe incrustarlo en otra página.
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
  `connect-src 'self' ws://localhost:${PORT} ws://127.0.0.1:${PORT}`, "object-src 'none'", "base-uri 'none'",
  "frame-ancestors 'none'", "form-action 'self'",
].join('; ');

function serveStatic(res, filePath) {
  fs.readFile(filePath, (err, content) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    const ext = path.extname(filePath);
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache' };
    if (ext === '.html') {
      Object.assign(headers, { 'Content-Security-Policy': CSP, 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
    }
    res.writeHead(200, headers);
    res.end(content);
  });
}

const db = openDb();

// Consola del proyecto (pestaña Consola): shells en un pty, solo para este usuario y este visor.
const consoleManager = new ConsoleManager({
  rootsOf: (tag) => (listTags(db).find((t) => t.tag === tag) || {}).roots || null,
});

// Armar el grafo cuesta ~2 s (n² comparaciones de vectores): se reutiliza
// mientras no entren observaciones nuevas.
const graphCache = new Map();
function cachedGraph(opts) {
  const last = db.prepare('SELECT MAX(id) AS m FROM observations').get().m;
  const key = JSON.stringify(opts);
  const hit = graphCache.get(key);
  if (hit && hit.last === last) return hit.graph;
  const graph = buildGraph(db, opts);
  graphCache.clear();
  graphCache.set(key, { last, graph });
  return graph;
}

// Solo se atiende a este mismo visor: el Host evita el DNS rebinding y, en lo
// que escribe, el Origin y el JSON obligatorio evitan que una página web
// cualquiera dispare peticiones a localhost (CSRF).
const LOCAL_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const sameOrigin = (req) => !req.headers.origin || [...LOCAL_HOSTS].some((h) => req.headers.origin === `http://${h}`);

function readJsonBody(req, max = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > max) { reject(new Error('Cuerpo demasiado grande')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf-8')) : {}); } catch { reject(new Error('JSON no válido')); }
    });
    req.on('error', reject);
  });
}

function libraryState() {
  const all = library.listLibrary();
  const report = library.sync({ dryRun: true });
  const statusOf = (kind, name) => report.filter((r) => r.kind === kind && r.name === name);
  const strip = ({ content, body, data, ...rest }) => rest; // eslint-disable-line no-unused-vars
  const teamLib = library.listLibrary({ source: 'team' });
  const mine = (kind) => new Set(all[kind].map((i) => i.name));
  const meta = team.readState().itemMeta || {};
  const isAdmin = team.status().role === 'admin';
  const teamRows = (kind) => teamLib[kind].map((i) => ({
    ...strip(i),
    owner: (meta[`${kind}/${i.name}`] || {}).owner || null,
    // Lo publicó el administrador: los demás no lo pueden cambiar ni borrar.
    locked: !isAdmin && !!(meta[`${kind}/${i.name}`] || {}).locked,
    shadowed: mine(kind).has(i.name), // tienes uno propio con ese nombre: gana el tuyo
    targets: mine(kind).has(i.name) ? [] : statusOf(kind, i.name),
  }));
  const t = team.status();
  return {
    dir: library.libraryDir(),
    clients: library.clientsInfo(),
    team: t.connected ? {
      role: t.role, roleLabel: t.roleLabel, hubName: t.hubName, name: t.name,
      canEdit: t.role !== 'viewer', pending: t.pending, conflicts: t.conflicts,
      skills: teamRows('skills'), agents: teamRows('agents'),
    } : null,
    skills: all.skills.map((i) => ({ ...strip(i), targets: statusOf('skills', i.name) })),
    agents: all.agents.map((i) => ({ ...strip(i), targets: statusOf('agents', i.name) })),
    pendingRemovals: report.filter((r) => r.status === 'remove'),
  };
}

// /api/library[/<skills|agents>/<nombre>[/import]] y /api/library/sync|found
// Lo que escribe solo se acepta desde el propio visor y con cuerpo JSON.
function writeAllowed(req) {
  return req.method === 'GET' || (sameOrigin(req) && /^application\/json\b/.test(req.headers['content-type'] || ''));
}

// Etiquetas de proyecto: GET lista (con carpetas cubiertas y totales),
// PUT /api/tags crea o edita ({ tag, roots, previous }), DELETE /api/tags/<nombre> borra.
async function handleTags(req, res, url) {
  if (!writeAllowed(req)) return sendJson(res, 403, { error: 'Solo el visor local puede cambiar los proyectos' });
  const name = decodeURIComponent(url.pathname.split('/').slice(3).join('/'));
  if (req.method === 'GET' && !name) {
    const projects = listProjects(db);
    const within = (p, r) => p === r || p.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
    const tags = listTags(db).map((t) => {
      const covered = projects.filter((p) => t.roots.some((r) => within(p.project_path, r)));
      return { ...t, paths: covered.map((p) => ({ path: p.project_path, count: p.count })), total: covered.reduce((n, p) => n + p.count, 0) };
    });
    return sendJson(res, 200, { home: require('os').homedir(), sep: path.sep, tags });
  }
  if (req.method === 'PUT' && !name) {
    const body = await readJsonBody(req);
    graphCache.clear();
    const previous = body.previous ?? null;
    const before = previous !== null ? rootsOfTag(db, previous) : [];
    // Proyecto del equipo: el nombre se cambia en el hub (solo el administrador).
    let renamed = null;
    if (previous !== null && body.tag !== previous) renamed = await team.renameTeamProject(previous, String(body.tag || '').trim());
    const saved = setTag(db, { tag: body.tag, roots: body.roots, previous: renamed ? renamed.name : previous });
    if (previous !== null) team.noteTagRoots(saved.tag, before, saved.roots);
    return sendJson(res, 200, saved);
  }
  if (req.method === 'DELETE' && name) {
    graphCache.clear();
    return deleteTag(db, name) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: `No existe el proyecto "${name}"` });
  }
  return sendJson(res, 405, { error: 'Método no permitido' });
}

// /api/team: conectar, unirse, recuperar, sincronizar, conflictos, guía de
// carpetas y, para el administrador, usuarios, proyectos, invitaciones,
// novedades y respaldo. Las claves se quedan en team.json: nunca se devuelven.
async function handleTeam(req, res, url) {
  if (!writeAllowed(req)) return sendJson(res, 403, { error: 'Solo el visor local puede cambiar el equipo' });
  const [what, id, sub] = url.pathname.split('/').slice(3).map(decodeURIComponent);
  const m = req.method;
  const ok = (data) => sendJson(res, 200, data);
  if (m === 'GET') {
    if (!what) return ok(team.status());
    if (what === 'projects' && id && sub === 'details') return ok(await team.projectDetails(id));
    if (what === 'guide') return ok(team.guide());
    if (what === 'missing') return ok(team.missingRepos());
    if (what === 'admin') {
      const [st, ev] = await Promise.all([team.adminState(), team.events()]);
      return ok({ ...st, events: ev.events, unseen: ev.unseen, folderSources: team.folderSources() });
    }
    if (what === 'directory') return ok(await team.directory());
    if (what === 'devices') return ok(await team.listDevices());
    if (what === 'account') return ok(await team.account());
    if (what === 'code-tools') { const ct = require('../lib/code-tools'); return ok({ status: ct.readStatus(), missing: ct.missing(), enabled: ct.enabled(team.readConfig()) }); }
    if (what === 'history') return ok(await team.projectHistory(url.searchParams.get('project'), url.searchParams.get('limit')));
    if (what === 'user-items') return ok(await team.hubCall('GET', `/api/admin/user-items?${new URLSearchParams(Object.fromEntries(['user', 'project'].map((k) => [k, url.searchParams.get(k)]).filter(([, v]) => v)))}`));
    if (what === 'events') return ok(await team.events({ unseenOnly: url.searchParams.get('unseen') === '1' }));
    if (what === 'folder-candidates') return ok(team.folderCandidates(url.searchParams.get('project') || ''));
    if (what === 'project-status') return ok(await team.projectStatus(url.searchParams.get('tag') || ''));
    if (what === 'presence') return ok(await team.presenceList());
    if (what === 'reports') return ok(await team.listReports(Object.fromEntries(['project', 'user', 'from', 'to', 'limit'].map((k) => [k, url.searchParams.get(k)]).filter(([, v]) => v))));
    return sendJson(res, 404, { error: 'No encontrado' });
  }
  const body = await readJsonBody(req);
  if (what === 'connect') return ok(await team.connectAdmin(body.hub, body.token));
  if (what === 'join') return ok(await team.join(body.link, body.name, { workspace: body.workspace || undefined }));
  if (what === 'restore') return ok(await team.restore(body.hub, body.code));
  if (what === 'sync') return ok(await team.sync());
  // ¿Ya tienes el proyecto? Buscar sus repos en el PC, o indicar su carpeta.
  if (what === 'discover') return ok(team.discover());
  if (what === 'code-tools') return ok(team.prepareCodeTools());
  if (what === 'locate-repo') return ok(team.locateRepo(body.project, body.path, body.folder || null));
  // Varios PCs con el mismo usuario.
  if (what === 'login') return ok(await team.login(body.link, { workspace: body.workspace || undefined }));
  if (what === 'login-link') return ok(await team.createLoginLink(body.userId || null, body.minutes || null));
  // Usuario y contraseña: la contraseña pasa por aquí hacia el hub (https) y no se guarda en este PC.
  if (what === 'login-password') return ok(await team.loginPassword(body.hub, body.username, body.password, { workspace: body.workspace || undefined }));
  if (what === 'password') return ok(await team.setPassword({ username: body.username, password: body.password, current: body.current }));
  if (what === 'users' && m === 'DELETE' && id && sub === 'password') return ok(await team.resetPassword(id));
  if (what === 'devices' && m === 'DELETE' && id) return ok(await team.revokeDevice(id));
  if (what === 'locate') return ok(team.locate(body.project, body.folder || null));
  if (what === 'resolve') return ok(team.resolveConflict(body.kind, body.name, body.choice));
  if (what === 'leave') return ok(team.leave());
  // Salir de un proyecto del equipo en este PC (no se borra nada) y volver.
  if (what === 'leave-project') return ok(team.leaveProject(body.project));
  if (what === 'rejoin-project') return ok(await team.rejoinProject(body.id));
  if (what === 'restore-root') return ok(team.restoreRoot(body.tag, body.root));
  if (what === 'exclude-root') return ok(team.excludeRoot(body.tag, body.root));
  // Cerrar sesión: no borra lo local, lo aparta hasta que ese usuario vuelva a entrar.
  if (what === 'logout') return ok(await team.logout({ force: !!body.force }));
  if (what === 'seen') return ok(team.markEventsSeen(body.id) || { ok: true });
  if (what === 'backup') return ok(await team.backup());
  if (what === 'hub' && m === 'PUT') return ok(await team.renameHub(body.name));
  if (what === 'invites' && m === 'POST') return ok(await team.createInvite(body));
  if (what === 'invites' && m === 'DELETE' && id) return ok(await team.revokeInvite(id));
  if (what === 'users' && m === 'PUT' && id) return ok(await team.setUserRole(id, body.role));
  if (what === 'users' && m === 'DELETE' && id) return ok(await team.revokeUser(id));
  if (what === 'projects' && id && sub === 'sync' && m === 'POST') return ok(await team.syncProject(id));
  if (what === 'projects' && m === 'PUT') return ok(await team.saveProject(body));
  if (what === 'groups' && m === 'POST') return ok(await team.saveGroup(body));
  if (what === 'groups' && m === 'DELETE' && id) return ok(await team.deleteGroup(id));
  if (what === 'audience' && m === 'PUT') return ok(await team.setItemAudience(body.kind, body.name, { all: !!body.all, groups: body.groups || [], users: body.users || [] }));
  if (what === 'projects' && m === 'DELETE' && id) return ok(await team.deleteProject(id));
  if (what === 'share-tag') return ok(await team.shareTag(body.tag, { access: body.access || [] }));
  if (what === 'folders' && m === 'POST') return ok(await team.addSharedFolder(body.projectId, body.path));
  if (what === 'project-share' && m === 'POST') return ok(await team.setProjectShare(body.projectId, body.share || {}));
  if (what === 'project-member' && m === 'POST') return ok(await team.setProjectMember(body.projectId, body.userId, !!body.add));
  if (what === 'project-repo' && m === 'POST') return ok(body.remove ? await team.removeProjectRepo(body.projectId, body.slug) : await team.addProjectRepo(body.projectId, body));
  if (what === 'folders' && m === 'DELETE' && id) return ok(await team.removeSharedFolder(id));
  return sendJson(res, 404, { error: 'No encontrado' });
}

// /api/docs: documentos de los agentes (.ai/**/*.md) de un proyecto: explorador,
// lectura, edición y sincronización manual con el equipo.
async function handleDocs(req, res, url) {
  if (!writeAllowed(req)) return sendJson(res, 403, { error: 'Solo el visor local puede cambiar documentos' });
  const [what] = url.pathname.split('/').slice(3);
  const m = req.method;
  const q = (k) => url.searchParams.get(k) || '';
  const ok = (data) => sendJson(res, 200, data);
  try {
    if (!what && m === 'GET') return ok(docs.list(q('tag')));
    if (what === 'file' && m === 'GET') return ok(docs.read(q('tag'), q('key')));
    if (what === 'file' && m === 'DELETE') return ok(docs.remove(q('tag'), q('key')));
    const body = await readJsonBody(req, 4 * 1024 * 1024);
    if (what === 'file' && m === 'PUT') return ok(docs.write(body.tag, body.key, body.content));
    if (what === 'sync' && m === 'POST') return ok(await docs.sync(body.tag));
    if (what === 'resolve' && m === 'POST') return ok(docs.resolve(body.tag, body.key, body.choice));
    return sendJson(res, 404, { error: 'No encontrado' });
  } catch (e) {
    return sendJson(res, 400, { error: e.message });
  }
}

// /api/vault: información relevante del administrador. Se descifra aquí, en
// este PC; al hub solo le llega cifrada. La clave nunca se devuelve.
async function handleVault(req, res, url) {
  if (!writeAllowed(req)) return sendJson(res, 403, { error: 'Solo el visor local puede usar la información relevante' });
  const [what] = url.pathname.split('/').slice(3).map(decodeURIComponent);
  const m = req.method;
  const ok = (data) => sendJson(res, 200, data);
  try {
    if (what === 'status' && m === 'GET') return ok(await vault.status());
    if (!what && m === 'GET') return ok(await vault.list());
    if (m === 'GET' && /^[a-f0-9]{32}$/.test(what)) return ok(await vault.get(what));
    const body = m === 'GET' || m === 'DELETE' ? {} : await readJsonBody(req, 32 * 1024 * 1024);
    if (what === 'setup' && m === 'POST') return ok(await vault.setup(body.passphrase));
    if (what === 'unlock' && m === 'POST') return ok(await vault.unlock(body.passphrase));
    if (what === 'lock' && m === 'POST') return ok(vault.lock());
    if (what === 'change' && m === 'POST') return ok(await vault.changePassphrase(body.current, body.next));
    if (what === 'entry' && m === 'POST') return ok(await vault.save(body));
    if (m === 'DELETE' && /^[a-f0-9]{32}$/.test(what)) return ok(await vault.remove(what));
    return sendJson(res, 404, { error: 'No encontrado' });
  } catch (e) {
    return sendJson(res, e.locked ? 423 : 400, { error: e.message, locked: !!e.locked });
  }
}

async function handleLibrary(req, res, url) {
  const parts = url.pathname.split('/').slice(3).map(decodeURIComponent);
  if (!writeAllowed(req)) return sendJson(res, 403, { error: 'Solo el visor local puede cambiar la biblioteca' });
  if (parts.length === 0 && req.method === 'GET') return sendJson(res, 200, libraryState());
  if (parts[0] === 'found' && req.method === 'GET') return sendJson(res, 200, library.discover().filter((r) => !r.inLibrary));
  if (parts[0] === 'sync' && req.method === 'POST') return sendJson(res, 200, { report: library.sync() });
  // Subida desde el visor (botón o arrastrar): no reparte; el visor llama a /sync al final.
  if (parts[0] === 'upload' && req.method === 'POST') {
    const body = await readJsonBody(req, 12 * 1024 * 1024);
    if (!library.validName(body.name)) return sendJson(res, 400, { error: `Nombre no válido: "${body.name}"` });
    try {
      const item = library.uploadItem(body.kind, body.name, body.content, { files: body.files || [], replace: !!body.replace });
      return sendJson(res, 200, { item });
    } catch (e) {
      return sendJson(res, e.code === 'EXISTS' ? 409 : 400, { error: e.message, code: e.code });
    }
  }

  const [kind, name, action] = parts;
  if (!['skills', 'agents'].includes(kind) || !library.validName(name)) return sendJson(res, 400, { error: 'Ruta no válida' });
  if (action === 'move-to-team' && req.method === 'POST') {
    const st = team.status();
    if (!st.connected || st.role === 'viewer') return sendJson(res, 403, { error: 'Tu rol en el equipo es de solo lectura' });
    const item = library.moveToTeam(kind, name);
    return sendJson(res, 200, { item, report: library.sync() });
  }
  if (action === 'copy-from-team' && req.method === 'POST') {
    const item = library.copyFromTeam(kind, name);
    return sendJson(res, 200, { item, report: library.sync() });
  }
  if (action === 'import' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const result = library.importItem(kind, name, String(body.from || ''));
    return sendJson(res, 200, { ...result, report: library.sync() });
  }
  if (action) return sendJson(res, 404, { error: 'No encontrado' });
  if (req.method === 'GET') {
    const source = url.searchParams.get('source') === 'team' ? 'team' : 'personal';
    try { return sendJson(res, 200, library.readItem(kind, name, { source })); } catch { return sendJson(res, 404, { error: `No existe: ${name}` }); }
  }
  // ?source=team: la copia de trabajo del equipo (solo administrador y editores).
  const toTeam = url.searchParams.get('source') === 'team';
  if (toTeam && (req.method === 'PUT' || req.method === 'DELETE')) {
    const st = team.status();
    if (!st.connected || st.role === 'viewer') return sendJson(res, 403, { error: 'Tu rol en el equipo es de solo lectura' });
    const meta = (team.readState().itemMeta || {})[`${kind}/${name}`];
    if (st.role !== 'admin' && meta && meta.locked) return sendJson(res, 403, { error: 'Lo publicó el administrador: solo él puede cambiarlo' });
  }
  const where = toTeam ? { libDir: library.teamLibraryDir() } : {};
  if (req.method === 'PUT') {
    const body = await readJsonBody(req);
    const item = library.writeItem(kind, name, body.content, where);
    return sendJson(res, 200, { item: { ...item, source: toTeam ? 'team' : 'personal' }, report: library.sync() });
  }
  if (req.method === 'DELETE') {
    library.deleteItem(kind, name, where);
    return sendJson(res, 200, { report: library.sync() });
  }
  return sendJson(res, 405, { error: 'Método no permitido' });
}

const consoleHttp = createConsoleHttp({ port: PORT, localHosts: LOCAL_HOSTS, manager: consoleManager });

async function onRequest(req, res) {
  // Everything here binds to localhost only (see listen() below) and reads
  // your own memory.db — never touches the network beyond your machine.
  if (!LOCAL_HOSTS.has(req.headers.host)) {
    if (String(req.url).startsWith('/api/console/')) consoleHttp.auditHost('/api/console', req.headers.host);
    res.writeHead(403); res.end(); return;
  }
  let url;
  try { url = new URL(req.url, `http://localhost:${PORT}`); } catch { res.writeHead(400); res.end(); return; }

  try {
    if (url.pathname.startsWith('/api/console/')) return await consoleHttp.handle(req, res, url);

    if (url.pathname === '/api/docs' || url.pathname.startsWith('/api/docs/')) {
      return await handleDocs(req, res, url);
    }

    if (url.pathname === '/api/vault' || url.pathname.startsWith('/api/vault/')) {
      return await handleVault(req, res, url);
    }

    if (url.pathname === '/api/local-ai') {
      // Modelo local (Ollama): estado y ajustes. Ver lib/local-ai.js.
      const ai = require('../lib/local-ai');
      if (req.method === 'PUT') {
        if (!writeAllowed(req)) return sendJson(res, 403, { error: 'Solo el visor local puede cambiar los ajustes' });
        ai.save(await readJsonBody(req));
      } else if (req.method !== 'GET') return sendJson(res, 405, { error: 'Método no permitido' });
      const st = ai.settings();
      return sendJson(res, 200, { ...st, labels: ai.LABELS, detected: await ai.detect() });
    }

    if (url.pathname === '/api/my-items') {
      // Tus skills y agentes de un proyecto del equipo (lib/project-items.js).
      const pi = require('../lib/project-items');
      const pid = Number(url.searchParams.get('project'));
      if (!pid) return sendJson(res, 400, { error: 'Falta el proyecto' });
      if (req.method !== 'GET') {
        if (!writeAllowed(req)) return sendJson(res, 403, { error: 'Solo el visor local puede cambiarlos' });
        const body = req.method === 'DELETE' ? {} : await readJsonBody(req);
        if (req.method === 'PUT') pi.write(pid, body.kind, body.name, body.content);
        else if (req.method === 'DELETE') pi.remove(pid, url.searchParams.get('kind'), url.searchParams.get('name'));
        else if (req.method === 'POST' && body.resolve) { const st = team.readState(); pi.resolve(st, pid, body.kind, body.name, body.resolve); team.writeState(st); }
        // Se instalan en los repos del proyecto al momento; se sincronizan con el botón Sincronizar.
        try { pi.install(team.guide().filter((p) => p.id === pid)); } catch { /* sin repos aquí todavía */ }
      }
      const st = team.readState();
      return sendJson(res, 200, pi.list(pid).map((it) => ({ ...it, status: pi.statusOf(st, it) })));
    }

    if (url.pathname === '/api/sync-all' && req.method === 'POST') {
      // Botón «Sincronizar todo» de la cabecera (lib/sync-all.js).
      if (!writeAllowed(req)) return sendJson(res, 403, { error: 'Solo el visor local puede sincronizar' });
      return sendJson(res, 200, await require('../lib/sync-all').syncAll());
    }

    if (url.pathname === '/api/team/stream' && req.method === 'GET') return teamStream(req, res);
    if (url.pathname === '/api/team' || url.pathname.startsWith('/api/team/')) {
      try { return await handleTeam(req, res, url); } finally { if (req.method !== 'GET') consoleManager.reconcile(); }
    }

    if (url.pathname === '/api/library' || url.pathname.startsWith('/api/library/')) {
      return await handleLibrary(req, res, url);
    }

    if (url.pathname === '/api/projects/overview') {
      return sendJson(res, 200, require('../lib/projects').projectsOverview(db));
    }

    if (url.pathname === '/api/projects/analyze') {
      try {
        return sendJson(res, 200, require('../lib/projects').analyzeFolder(db, url.searchParams.get('path') || ''));
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
    }

    // Carpetas ocultas en Proyectos: { rules: [{ path, children }] } o { reset: true }.
    if (url.pathname === '/api/projects/hidden' && req.method === 'PUT') {
      if (!writeAllowed(req)) return sendJson(res, 403, { error: 'Solo el visor local puede cambiar esto' });
      const body = await readJsonBody(req);
      require('../lib/projects').setHiddenRules(db, body.reset ? null : body.rules);
      return sendJson(res, 200, { ok: true });
    }

    if (url.pathname === '/api/tags' || url.pathname.startsWith('/api/tags/')) {
      try { return await handleTags(req, res, url); } finally { if (req.method !== 'GET') consoleManager.reconcile(); }
    }

    if (url.pathname === '/api/projects') {
      const tags = listTags(db);
      const within = (p, r) => p === r || p.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
      return sendJson(res, 200, listProjects(db).map((p) => ({ ...p, tags: tags.filter((t) => t.roots.some((r) => within(p.project_path, r))).map((t) => t.tag) })));
    }

    if (url.pathname === '/api/sources') {
      return sendJson(res, 200, listSources(db));
    }

    const source = url.searchParams.get('source') || null;
    const tag = url.searchParams.get('tag') || null;

    // Panel «Agentes»: quién trabaja ahora en cada proyecto, con qué modelo y haciendo qué.
    if (url.pathname === '/api/usage') {
      const data = await require('../lib/usage').collect({ fresh: url.searchParams.has('fresh') });
      return sendJson(res, 200, data);
    }

    if (url.pathname === '/api/agents-live/run') {
      const d = require('../lib/agent-runs').detail(db, url.searchParams.get('key') || '');
      return d ? sendJson(res, 200, d) : sendJson(res, 404, { error: 'No encontré ese agente' });
    }

    if (url.pathname === '/api/agents-live') {
      const runs = require('../lib/agent-runs').live(db, { minutes: Number(url.searchParams.get('minutes')) || 30 });
      const tags = listTags(db);
      const within = (p, r) => p === r || p.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
      const groups = new Map();
      // Delegaciones sin padre (las de un servidor MCP antiguo, que no lo anotaba): se unen
      // al líder del mismo proyecto (pickLeader: la carpeta más cercana) que estaba activo
      // cuando empezaron. Nunca a un líder del cliente que hace el trabajo (el destino).
      const leaders = runs.filter((r) => r.role === 'líder' && r.project_path);
      for (const r of runs) {
        if (r.parent_key || !String(r.key).startsWith('del:') || !r.project_path) continue;
        const cand = leaders.filter((l) => l.client !== r.client && l.started_at <= r.started_at && (!l.ended_at || l.ended_at >= r.started_at));
        const hit = require('../lib/agent-runs').pickLeader(cand, r.project_path);
        if (hit) r.parent_key = hit.key;
      }
      // Cada trabajo va en el proyecto de quien lo pidió (aunque corra en un repo de dentro),
      // para que su tarjeta salga unida a la del líder.
      const byKey = new Map(runs.map((r) => [r.key, r]));
      const rootOf = (r) => { const seen = new Set(); let x = r; while (x.parent_key && byKey.has(x.parent_key) && !seen.has(x.key)) { seen.add(x.key); x = byKey.get(x.parent_key); } return x; };
      for (const r of runs) {
        const p = rootOf(r).project_path || '';
        const t = tags.find((x) => x.roots.some((root) => within(p, root)));
        const name = t ? t.tag : (path.basename(p) || 'sin proyecto');
        const key = t ? `tag:${t.tag}` : `path:${p}`;
        if (!groups.has(key)) groups.set(key, { key, name, path: t ? t.roots[0] : p, runs: [] });
        groups.get(key).runs.push(r);
      }
      const order = (g) => -Math.max(...g.runs.map((r) => (r.status === 'running' ? 1e12 : 0) + new Date(`${r.updated_at.replace(' ', 'T')}Z`).getTime()));
      return sendJson(res, 200, { now: new Date().toISOString(), projects: [...groups.values()].sort((a, b) => order(a) - order(b)) });
    }

    if (url.pathname === '/api/stats') {
      const project_path = url.searchParams.get('project') || null;
      return sendJson(res, 200, overallStats(db, { project_path, source, tag }));
    }

    if (url.pathname === '/api/observations') {
      const project_path = url.searchParams.get('project') || null;
      const kind = url.searchParams.get('kind') || null;
      const limit = Math.min(parseInt(url.searchParams.get('limit') || '50', 10), 200);
      const offset = parseInt(url.searchParams.get('offset') || '0', 10);
      return sendJson(res, 200, pagedObservations(db, { project_path, kind, source, tag, limit, offset }));
    }

    if (url.pathname === '/api/graph') {
      const project_path = url.searchParams.get('project') || null;
      const limit = Math.min(parseInt(url.searchParams.get('limit') || '1200', 10), 3000);
      return sendJson(res, 200, cachedGraph({ project_path, source, tag, limit }));
    }

    if (url.pathname === '/api/search') {
      const query = url.searchParams.get('q') || '';
      const project_path = url.searchParams.get('project') || null;
      if (!query.trim()) return sendJson(res, 200, []);
      // Los filtros por cliente y etiqueta van después de la búsqueda: se pide de más para que no se quede corta.
      const roots = tag ? rootsOfTag(db, tag) : null;
      const inTag = (h) => !roots || roots.some((r) => h.project_path === r || h.project_path.startsWith(r.endsWith(path.sep) ? r : r + path.sep));
      const hits = await hybridSearch(db, { query, project_path, limit: source || tag ? 90 : 30 });
      return sendJson(res, 200, hits.filter((h) => (!source || h.source === source) && inTag(h)).slice(0, 30));
    }

    // Static frontend
    const relPath = url.pathname === '/' ? '/index.html' : url.pathname;
    const filePath = path.join(STATIC_DIR, relPath);
    if (!filePath.startsWith(STATIC_DIR)) { res.writeHead(403); res.end(); return; }
    return serveStatic(res, filePath);
  } catch (err) {
    sendJson(res, /^\/api\/(library|tags|team|projects\/hidden)/.test(url.pathname) ? 400 : 500, { error: err.message });
  }
}

// Ningún rechazo del manejador puede tumbar el visor (con él mueren las consolas).
const server = http.createServer((req, res) => {
  onRequest(req, res).catch(() => { try { if (!res.headersSent) res.writeHead(500); res.end(); } catch { /* socket cerrado */ } });
});

// Si ya hay una vista en el puerto (p. ej. el servicio de escritorio y además
// `npm run viewer`), se sale sin error para que systemd no la reintente en bucle.
server.on('error', (err) => {
  if (err.code !== 'EADDRINUSE') throw err;
  console.log(`Ya hay algo escuchando en http://localhost:${PORT}; no se inicia otra vista.`);
  process.exit(0);
});

// Los WebSocket solo se atienden en la consola; el resto de rutas se corta.
server.on('upgrade', (req, socket, head) => {
  if (!LOCAL_HOSTS.has(req.headers.host)) { consoleHttp.auditHost('ws', req.headers.host); socket.destroy(); return; }
  consoleHttp.upgrade(req, socket, head).catch(() => socket.destroy());
});

// Las etiquetas también cambian desde la CLI o la sincronización del equipo.
setInterval(() => {
  try { consoleManager.reconcile(); } catch (e) { console.error(`[consola] reconcile falló: ${e.message}`); }
}, consoleManager.limits.reconcileMs).unref();

// Al parar el visor mueren sus consolas (la shell no debe sobrevivirle).
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  const t = setTimeout(() => process.exit(0), 4000);
  t.unref();
  consoleManager.shutdownAll().finally(() => process.exit(0));
}
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, stop);
process.on('exit', () => consoleManager.killAllSync());

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Agents Code viewer -> http://localhost:${PORT}`);
});
