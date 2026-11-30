#!/usr/bin/env node
// Equipo: el hub es la casa del equipo (biblioteca, proyectos, usuarios,
// hechos y notas). Se sincroniza a mano. También desde el visor: Equipo.
//
//   node bin/team.js status
//   node bin/team.js sync                                   subir lo tuyo y bajar lo del equipo
//   node bin/team.js guide                                  carpetas y repos que debes tener
//   node bin/team.js resolve <skills|agents> <nombre> <theirs|mine>
//   node bin/team.js logout                                 cerrar sesión (lo local se conserva)
//   node bin/team.js leave                                  desconectar y quitar lo del equipo de este PC
// Administrador
//   node bin/team.js connect <url-del-hub> <clave-admin>
//   node bin/team.js restore <url-del-hub> <código-de-recuperación>   (PC nueva)
//   node bin/team.js share <proyecto-local> [--to <id,id>]          compartir un proyecto (sus repos)
//   node bin/team.js share-folder <id-proyecto> <carpeta>             carpeta compartida (se sube al sincronizar)
//   node bin/team.js unshare-folder <id-carpeta>
//   node bin/team.js required <id-proyecto> <dueño/repo> <si|no>    repo requerido u opcional
//   node bin/team.js invite --role editor|viewer [--projects <id,id>] [--note "Ana"] [--days 7] [--uses 1]
//   node bin/team.js users | projects | invites | events | backup
//   node bin/team.js role <id-usuario> <admin|editor|viewer>
//   node bin/team.js revoke-user <id> | revoke-invite <id>
//   node bin/team.js notify --json                          novedades no avisadas (lo usa la barra)
// Invitado
//   node bin/team.js join <enlace> --name "Tu nombre" [--dir ~/toc]
require('../lib/node-check').requireNode();
const team = require('../lib/team');

const FLAGS = /^--(name|note|days|uses|role|projects|dir|to|client|cwd|minutes|hub|user)$/;
// Pide algo sin mostrarlo en pantalla (contraseñas). Con la entrada redirigida,
// lee la primera línea. Nunca se pasa una contraseña como argumento: quedaría
// en el historial de la terminal.
function askHidden(question) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) {
      let data = '';
      stdin.setEncoding('utf8');
      stdin.on('data', (c) => { data += c; });
      stdin.on('end', () => resolve(data.split(/\r?\n/)[0]));
      return;
    }
    process.stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const done = () => { stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); process.stdout.write('\n'); resolve(value); };
    function onData(chunk) {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') return done();
        if (ch === '\u0003') { process.stdout.write('\n'); process.exit(130); }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1); else value += ch;
      }
      return undefined;
    }
    stdin.on('data', onData);
  });
}

const flag = (args, name, fallback = null) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback; };
const ids = (s) => String(s || '').split(',').map(Number).filter(Number.isInteger).filter((n) => n > 0);

function printSync(r, log) {
  log(`Subido: ${r.pushed.items} cambio(s) de biblioteca, ${r.pushed.notes} hecho(s)/nota(s).`);
  log(`Recibido: ${r.pulled.items} cambio(s) de biblioteca, ${r.pulled.notes} hecho(s)/nota(s).`);
  for (const p of r.projects) log(`  📁 ${p.name}: ${p.found}/${p.repos} repos encontrados en este equipo${p.folders ? `, ${p.folders} carpeta(s) compartida(s)` : ''}`);
  for (const f of r.instructions || []) log(`  ✓ instrucciones del equipo en ${f.replace(require('os').homedir(), '~')}`);
  for (const x of r.discovered || []) log(`  ✓ «${x.project}» ya estaba en este PC: se usa ${x.folder}${x.missing.length ? ` (falta clonar ahí: ${x.missing.join(', ')})` : ''}`);
  for (const x of r.addedRepos || []) log(`  + repo nuevo en «${x.project}»: ${x.path} ← ${x.slug}`);
  for (const x of r.newRequired || []) log(`  ! repo requerido nuevo en «${x.project}»: ${x.path} ← ${x.slug}\n      ${x.clone}`);
  if (r.folders && (r.folders.uploaded || r.folders.downloaded || r.folders.removed)) log(`  Carpetas compartidas: ${r.folders.uploaded} subido(s), ${r.folders.downloaded} descargado(s), ${r.folders.removed} quitado(s)`);
  for (const x of (r.folders && r.folders.skipped) || []) log(`  ! ${x}: no se actualizó porque lo cambiaste en este PC`);
  if (r.unplaced) log(`  ${r.unplaced} nota(s) esperan a que clones su proyecto (ver: node bin/team.js guide)`);
  for (const k of r.restored || []) log(`  ! ${k}: lo publicó el administrador y solo él puede cambiarlo; tu copia volvió a la del equipo`);
  for (const c of r.conflicts) log(`  ! conflicto en ${c}: resuélvelo con node bin/team.js resolve ${c.replace('/', ' ')} theirs|mine`);
  for (const w of r.warnings) log(`  ! ${w}`);
}

const FOLDER_SOURCE = { chosen: 'la elegiste o se encontró en este PC', local: 'la de tu proyecto local', team: 'sugerida por el equipo; si ya lo tienes en otra parte, indícala' };

// Lo que hay y lo que falta de cada proyecto. Antes de clonar: si ya lo tienes,
// se indica su carpeta (locate) y solo se clona lo que falte, dentro de ella.
function printGuide(guide, log) {
  if (!guide.length) return log('No tienes proyectos asignados todavía.');
  for (const p of guide) {
    log(`📁 ${p.name}  →  ${p.folder}  (${FOLDER_SOURCE[p.folderSource] || ''})`);
    for (const r of p.repos) log(`   ${r.root ? '✓' : r.required ? '✗' : '○'} ${r.path.padEnd(16)} ${r.slug}${r.required ? '' : ' (opcional)'}${r.root ? `  (${r.root})` : `\n       ${r.clone}`}`);
    for (const f of p.folders || []) log(`   📂 ${f.path.padEnd(15)} carpeta compartida → ${f.target}`);
    if (p.repos.some((r) => !r.root)) {
      log(`   ¿Ya tienes este proyecto en otra carpeta? No lo vuelvas a clonar: node bin/team.js locate "${p.name}" <carpeta>`);
    }
  }
  log('\nPara buscar en todo el PC los repos que ya tengas clonados: node bin/team.js discover');
}

async function main(args) {
  const positional = args.filter((x, i) => !x.startsWith('--') && !(i > 0 && FLAGS.test(args[i - 1])));
  const [cmd = 'status', a, b, c] = positional;
  const quiet = args.includes('--quiet');
  const log = (...m) => { if (!quiet) console.log(...m); };
  switch (cmd) {
    case 'status': {
      const s = team.status();
      if (!s.connected) return log('Sin equipo. Administrador: connect <url> <clave>. Invitado: join <enlace> --name "Tu nombre".');
      log(`${s.name} (${s.roleLabel}) en «${s.hubName}» · ${s.hub}`);
      log(`Última sincronización: ${s.lastSync || 'nunca'}`);
      if (s.pending.length) log(`Cambios sin subir: ${s.pending.map((p) => `${p.name} (${p.change})`).join(', ')}`);
      if (s.conflicts.length) log(`Conflictos: ${s.conflicts.join(', ')}`);
      if (s.lastError) log(`Último error: ${s.lastError}`);
      return null;
    }
    case 'connect': {
      if (!a || !b) throw new Error('Uso: connect <url-del-hub> <clave-admin>');
      const r = await team.connectAdmin(a, b);
      if (r.moved.skills || r.moved.agents) log(`Tu biblioteca (${r.moved.skills} skills, ${r.moved.agents} agentes) pasó al equipo. Respaldo: ${r.moved.backup}`);
      return printSync(r, log);
    }
    case 'restore': {
      if (!a || !b) throw new Error('Uso: restore <url-del-hub> <código-de-recuperación>');
      const r = await team.restore(a, b);
      printSync(r, log);
      log(`\nGUARDA tu nuevo código de recuperación (el anterior ya no sirve):\n  ${r.recoveryCode}\n`);
      return null;
    }
    case 'join': {
      const r = await team.join(a, flag(args, '--name'), { workspace: flag(args, '--dir') || undefined });
      log(`Te uniste como ${team.ROLE_LABEL[r.role]}. Carpeta del equipo: ${r.workspace}\n`);
      printGuide(r.guide, log);
      log('');
      return printSync(r, log);
    }
    case 'sync-all': {
      // Todo de una vez: equipo, documentos de los agentes y reparto de la biblioteca.
      const r = await require('../lib/sync-all').syncAll();
      r.summary.forEach((l) => log(l));
      return null;
    }
    case 'sync': {
      if (!team.readConfig()) return null;
      return printSync(await team.sync(), log);
    }
    case 'guide': return printGuide(team.guide(), log);
    case 'login': {
      // Entrar con tu usuario en este PC (enlace creado en otro PC tuyo o por el administrador).
      const r = await team.login(a, { workspace: flag(args, '--dir') || undefined });
      log(`✓ Entraste como ${r.name} (${team.ROLE_LABEL[r.role]}) en «${team.status().hubName}».`);
      for (const p of r.found || []) log(`  📁 ${p.name} → ${p.folder}${p.foundNow ? '  (ya lo tenías: se usa esta carpeta)' : ''}${p.missing.length ? `  · falta: ${p.missing.map((m) => m.path).join(', ')}` : ''}`);
      return log('Ver lo que falta clonar: node bin/team.js guide');
    }
    case 'code-tools': {
      // graphify y codebase-memory-mcp en los repos de tus proyectos del equipo: on | off, o prepararlos ahora.
      if (a === 'on' || a === 'off') { team.setCodeTools(a === 'on'); return log(a === 'on' ? 'Encendido: se preparan al sincronizar.' : 'Apagado: ya no se indexan ni se crean grafos al sincronizar.'); }
      const ct = require('../lib/code-tools');
      for (const m of ct.missing()) log(`Falta ${m.name}. Para instalarlo:\n  ${m.install.join('\n  ')}`);
      const r = team.prepareCodeTools();
      for (const [root, st] of Object.entries(r.repos)) {
        log(`${st.project} · ${root.replace(require('os').homedir(), '~')}: índice ${r.tools['codebase-memory-mcp'] ? (st.indexed ? '✓' : '✗') : '—'} · grafo ${r.tools.graphify ? (st.graph ? '✓' : '✗') : '—'} · hook ${r.tools.graphify ? (st.hook ? '✓' : '✗') : '—'}`);
        for (const e of st.errors) log(`   ! ${e}`);
      }
      return null;
    }
    case 'instructions': {
      // Instrucciones del equipo en CLAUDE.md / AGENTS.md y al iniciar sesión: on | off.
      if (a !== 'on' && a !== 'off') throw new Error('Usa: node bin/team.js instructions on | off');
      team.setProjectInstructions(a === 'on');
      if (a === 'on') { const r = await team.sync(); return log(`Encendidas. ${(r.instructions || []).length} archivo(s) actualizados; también se dicen al iniciar cada sesión en un proyecto del equipo.`); }
      return log('Apagadas: se quitaron de los CLAUDE.md / AGENTS.md y ya no se dicen al iniciar sesión.');
    }
    case 'password': {
      // Crear o cambiar tu usuario y contraseña (para entrar desde otros PCs sin enlace).
      const acct = await team.account();
      const username = flag(args, '--user') || acct.username || a;
      if (!username) throw new Error('Indica tu usuario: node bin/team.js password --user <usuario>');
      const current = acct.hasPassword ? await askHidden('Contraseña actual: ') : undefined;
      const password = await askHidden('Contraseña nueva (mínimo 10 caracteres): ');
      if (process.stdin.isTTY && (await askHidden('Repítela: ')) !== password) throw new Error('Las contraseñas no coinciden');
      const r = await team.setPassword({ username, password, current });
      return log(`Listo: entras desde otros PCs con el usuario «${r.username}» y tu contraseña.`);
    }
    case 'login-user': {
      // Entrar con usuario y contraseña: login-user <dirección-del-equipo> <usuario> (la contraseña se pide).
      if (!a || !b) throw new Error('Usa: node bin/team.js login-user <dirección-del-equipo> <usuario>');
      const password = await askHidden(`Contraseña de ${b}: `);
      const r = await team.loginPassword(a, b, password, { workspace: flag(args, '--dir') || undefined });
      log(`✓ Entraste como ${r.name} (${team.ROLE_LABEL[r.role]}) en «${team.status().hubName}».`);
      for (const p of r.found || []) log(`  📁 ${p.name} → ${p.folder}${p.missing.length ? `  · falta: ${p.missing.map((m) => m.path).join(', ')}` : ''}`);
      return log('Ver lo que falta clonar: node bin/team.js guide');
    }
    case 'login-link': {
      // Enlace para entrar con tu usuario en otro PC (o, si eres administrador, `login-link <id-usuario>`).
      // --minutes 15 | 30 | 60 | 240 | 1440 | 10080 (por defecto 30; 1 día si es para otra persona).
      const r = await team.createLoginLink(a || null, flag(args, '--minutes'));
      log(`Enlace para ${r.user} (sirve una vez, caduca ${r.expires_at} UTC):\n  ${r.url}`);
      return log(`En el otro PC: node bin/team.js login "${r.url}"  (o node bin/install.js --login "${r.url}")`);
    }
    case 'devices': {
      const list = await team.listDevices();
      if (!list.length) return log('Solo este PC entra con tu usuario.');
      for (const d of list) log(`#${d.id}  ${d.label} · desde ${d.created_at}${d.last_used ? ` · usado ${d.last_used}` : ''}`);
      return log('Quitarle el acceso a uno: node bin/team.js revoke-device <id>');
    }
    case 'revoke-device': await team.revokeDevice(a); return log(`PC #${a}: ya no entra con tu usuario.`);
    case 'locate-repo': {
      // Ruta manual de un repo: locate-repo "<proyecto>" <repo> <carpeta> (sin carpeta: se vuelve a buscar solo).
      if (!a || !b) throw new Error('Usa: node bin/team.js locate-repo "<proyecto>" <repo> <carpeta>');
      const r = team.locateRepo(a, b, c || null);
      return log(r.root ? `${r.project} · ${r.path} → ${r.root}${r.mismatch ? '  (ojo: el remoto de esa carpeta no es este repo)' : ''}` : `${r.project} · ${r.path}: se vuelve a buscar solo`);
    }
    case 'discover': case 'buscar': {
      // Busca en el PC los repos de los proyectos del equipo que ya tengas clonados.
      for (const p of team.discover()) {
        log(`📁 ${p.name} → ${p.folder}${p.foundNow ? '  (encontrada en este PC)' : ''}`);
        for (const r of p.found) log(`   ✓ ${r.path.padEnd(16)} ${r.root}`);
        for (const r of p.missing) log(`   ${r.required ? '✗' : '○'} ${r.path.padEnd(16)} falta: ${r.clone}`);
      }
      return null;
    }
    case 'locate': case 'ubicar': {
      // «El proyecto entero está en esta carpeta»: sus repos se buscan dentro.
      if (!a) throw new Error('Usa: node bin/team.js locate "<proyecto>" <carpeta>   (sin carpeta: vuelve a la sugerida)');
      const p = team.locate(a, b || null);
      log(`📁 ${p.name} → ${p.folder}`);
      for (const r of p.found) log(`   ✓ ${r.path.padEnd(16)} ${r.root}`);
      for (const r of p.missing) log(`   ${r.required ? '✗' : '○'} ${r.path.padEnd(16)} no está en esa carpeta: ${r.clone}`);
      for (const f of p.folders.filter((x) => !x.present)) log(`   📂 ${f.path.padEnd(15)} carpeta compartida: se descarga al sincronizar en ${f.target}`);
      if (!p.missing.length) log('   Todo el proyecto está en esa carpeta: no hay que clonar nada.');
      return null;
    }
    case 'resolve': return log(JSON.stringify(team.resolveConflict(a, b, c)));
    case 'logout': {
      const r = await team.logout();
      if (!r.loggedOut) return log('No había ninguna sesión abierta.');
      return log(`Sesión de ${r.name} cerrada. Lo de este usuario queda guardado en este PC y vuelve al entrar de nuevo.${r.note ? ` ${r.note}` : ''}`);
    }
    case 'leave': {
      const r = team.leave();
      return log(r.left ? 'Desconectado del equipo.' : 'No había equipo conectado.');
    }
    case 'share': {
      const p = await team.shareTag(a, { access: ids(flag(args, '--to')) });
      return log(`📁 ${p.name} compartido (id ${p.id}) con ${p.repos.map((r) => `${r.path} ← ${r.slug}`).join(', ')}`);
    }
    case 'share-folder': {
      const r = await team.addSharedFolder(a, b);
      return log(`📂 «${r.path}» compartida (id ${r.id}): ${r.uploaded} archivo(s) subidos desde ${r.local}`);
    }
    case 'unshare-folder': await team.removeSharedFolder(a); return log(`Carpeta #${a} ya no se comparte.`);
    case 'required': {
      const p = (await team.adminState()).projects.find((x) => x.id === Number(a));
      if (!p) throw new Error(`No existe el proyecto #${a}`);
      if (!p.repos.some((r) => r.slug === b)) throw new Error(`${b} no está en «${p.name}»`);
      await team.saveProject({ ...p, repos: p.repos.map((r) => (r.slug === b ? { ...r, required: c !== 'no' } : r)) });
      return log(`${b}: ${c !== 'no' ? 'requerido' : 'opcional'} en «${p.name}»`);
    }
    case 'invite': {
      const r = await team.createInvite({
        role: flag(args, '--role', 'viewer'), projectIds: ids(flag(args, '--projects')),
        note: flag(args, '--note', ''), days: Number(flag(args, '--days', 7)), uses: Number(flag(args, '--uses', 1)),
      });
      log(`Invitación (${team.ROLE_LABEL[r.role]}, caduca ${r.expires_at} UTC, ${r.max_uses} uso(s)):\n\n  ${r.url}\n`);
      return log('Envíala solo a esa persona.');
    }
    case 'users': for (const u of (await team.adminState()).users) log(`#${u.id}  ${team.ROLE_LABEL[u.role].padEnd(13)} ${u.revoked ? '(revocado) ' : ''}${u.name} · visto ${u.last_seen || '—'}`); return null;
    case 'projects': for (const p of (await team.adminState()).projects) log(`#${p.id}  ${p.name}: ${p.repos.map((r) => `${r.path} ← ${r.slug}`).join(', ')} · acceso: ${p.access.join(', ') || 'solo administradores'}`); return null;
    case 'invites': for (const i of (await team.adminState()).invites) log(`#${i.id}  ${i.status.padEnd(9)} ${team.ROLE_LABEL[i.role]} ${i.uses}/${i.max_uses} caduca ${i.expires_at}  ${i.note}`); return null;
    case 'events': for (const e of (await team.events()).events) log(`${e.at}  ${e.summary}`); return null;
    case 'backup': { const r = await team.backup(); return log(`Respaldo guardado: ${r.file} (${r.items} elementos, ${r.notes} notas, ${r.projects} proyectos, ${r.users} usuarios)`); }
    case 'presence': await team.presence({ client: flag(args, '--client', 'claude'), cwd: flag(args, '--cwd', ''), ended: args.includes('--ended') }); return null;
    case 'role': await team.setUserRole(a, b); return log(`Usuario #${a}: ${team.ROLE_LABEL[b]}`);
    case 'revoke-user': await team.revokeUser(a); return log(`Usuario #${a} revocado.`);
    case 'revoke-invite': await team.revokeInvite(a); return log(`Invitación #${a} revocada.`);
    case 'notify': {
      const list = await team.newForNotification();
      if (args.includes('--json')) return console.log(JSON.stringify(list));
      return list.forEach((e) => log(e.summary));
    }
    default:
      throw new Error(`Comando desconocido: ${cmd}`);
  }
}

main(process.argv.slice(2)).catch((err) => {
  if (!process.argv.includes('--quiet')) console.error(err.message);
  process.exit(1);
});
