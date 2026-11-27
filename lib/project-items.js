// Skills y agentes propios de cada persona en cada proyecto del equipo.
//
// Se guardan en este PC (<DB_DIR>/project-library/<proyecto>/{skills,agents}),
// se sincronizan con el hub para tenerlos en todos tus PCs y se instalan dentro
// de los repos de ese proyecto para Claude Code (.claude/skills/<nombre> y
// .claude/agents/<nombre>.md). Esas rutas se anotan en .git/info/exclude, que
// git no versiona: no aparecen como cambios del repo.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { dataDir } = require('./paths');

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MARK = 'agents-ram:project-item';
const EXCLUDE_START = '# agents-code: skills y agentes del proyecto (no versionar)';
const EXCLUDE_END = '# agents-code: fin';

const root = () => path.join(dataDir(), 'project-library');
const dirOf = (pid) => path.join(root(), String(Number(pid)));
const keyOf = (pid, kind, name) => `${Number(pid)}/${kind}/${name}`;
const hash = (content) => crypto.createHash('sha256').update(String(content)).digest('hex');

function checkName(kind, name) {
  if (!['skills', 'agents'].includes(kind)) throw new Error('Tipo no válido: skills o agents');
  if (!NAME_RE.test(String(name || ''))) throw new Error('Nombre no válido: letras, números, puntos, guiones (sin espacios)');
}

function fileOf(pid, kind, name) {
  return kind === 'skills' ? path.join(dirOf(pid), 'skills', name, 'SKILL.md') : path.join(dirOf(pid), 'agents', `${name}.md`);
}

const description = (content) => (/^---[\s\S]*?\ndescription:\s*(.+)\n[\s\S]*?---/m.exec(content) || [])[1] || '';

// Lo que hay en este PC de un proyecto (o de todos).
function list(pid = null) {
  const out = [];
  const pids = pid !== null ? [Number(pid)] : (fs.existsSync(root()) ? fs.readdirSync(root()).filter((x) => /^\d+$/.test(x)).map(Number) : []);
  for (const p of pids) {
    const sk = path.join(dirOf(p), 'skills');
    if (fs.existsSync(sk)) {
      for (const n of fs.readdirSync(sk)) {
        const f = path.join(sk, n, 'SKILL.md');
        if (fs.existsSync(f)) { const content = fs.readFileSync(f, 'utf-8'); out.push({ projectId: p, kind: 'skills', name: n, content, description: description(content) }); }
      }
    }
    const ag = path.join(dirOf(p), 'agents');
    if (fs.existsSync(ag)) {
      for (const n of fs.readdirSync(ag).filter((x) => x.endsWith('.md'))) {
        const content = fs.readFileSync(path.join(ag, n), 'utf-8');
        out.push({ projectId: p, kind: 'agents', name: n.slice(0, -3), content, description: description(content) });
      }
    }
  }
  return out.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
}

function write(pid, kind, name, content) {
  checkName(kind, name);
  if (typeof content !== 'string' || !content.trim()) throw new Error('Falta el contenido');
  const f = fileOf(pid, kind, name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, content);
  return { projectId: Number(pid), kind, name };
}

function remove(pid, kind, name) {
  checkName(kind, name);
  const f = fileOf(pid, kind, name);
  fs.rmSync(kind === 'skills' ? path.dirname(f) : f, { recursive: true, force: true });
}

// Estado de cada elemento frente al hub: al día, cambiado aquí, nuevo o en conflicto.
function statusOf(state, it) {
  const st = (state.myItems || {})[keyOf(it.projectId, it.kind, it.name)];
  if ((state.myConflicts || {})[keyOf(it.projectId, it.kind, it.name)]) return 'conflict';
  if (!st) return 'new';
  return st.hash === hash(it.content) ? 'synced' : 'edited';
}

// Subir lo cambiado aquí y bajar lo cambiado en tus otros PCs.
async function sync({ state, call, visible }) {
  state.myItems = state.myItems || {};
  state.myConflicts = state.myConflicts || {};
  const local = list().filter((it) => visible.has(it.projectId));
  const byKey = new Map(local.map((it) => [keyOf(it.projectId, it.kind, it.name), it]));
  const changes = [];
  for (const [key, it] of byKey) {
    if (state.myConflicts[key]) continue;
    const st = state.myItems[key];
    if (!st || st.deleted || st.hash !== hash(it.content)) {
      changes.push({ projectId: it.projectId, kind: it.kind, name: it.name, content: it.content, baseVersion: st && !st.deleted ? st.version : (st ? st.version : null) });
    }
  }
  for (const [key, st] of Object.entries(state.myItems)) {
    if (st.deleted || byKey.has(key) || state.myConflicts[key]) continue;
    const [pid, kind, name] = key.split('/');
    if (visible.has(Number(pid))) changes.push({ projectId: Number(pid), kind, name, deleted: true, baseVersion: st.version });
  }
  let pushed = 0;
  const conflicts = [];
  if (changes.length) {
    const r = await call('POST', '/api/my-items', { items: changes });
    for (const res of r.results) {
      const key = keyOf(res.projectId, res.kind, res.name);
      const mine = changes.find((c) => keyOf(c.projectId, c.kind, c.name) === key);
      if (res.status === 'ok') {
        pushed += 1;
        state.myItems[key] = mine.deleted ? { version: res.version, deleted: true } : { version: res.version, hash: hash(mine.content) };
      } else if (res.status === 'conflict') {
        state.myConflicts[key] = { current: res.current };
        conflicts.push(key);
      }
    }
  }
  // Bajar: lo de tus otros PCs.
  const remote = await call('GET', '/api/my-items');
  let pulled = 0;
  for (const it of remote) {
    const key = keyOf(it.project_id, it.kind, it.name);
    if (state.myConflicts[key]) continue;
    const st = state.myItems[key];
    const loc = byKey.get(key) || (list(it.project_id).find((x) => x.kind === it.kind && x.name === it.name));
    const editedHere = loc && (!st || st.hash !== hash(loc.content));
    if (editedHere && (!st || st.version !== it.version)) { state.myConflicts[key] = { current: it }; conflicts.push(key); continue; }
    if (editedHere) continue;
    if (it.deleted) {
      if (loc) { remove(it.project_id, it.kind, it.name); pulled += 1; }
      state.myItems[key] = { version: it.version, deleted: true };
    } else if (!st || st.version !== it.version || !loc) {
      write(it.project_id, it.kind, it.name, it.content);
      state.myItems[key] = { version: it.version, hash: hash(it.content) };
      pulled += 1;
    }
  }
  return { pushed, pulled, conflicts };
}

// Conflicto: quedarse con la versión de tu otro PC (theirs) o subir la de aquí (mine).
function resolve(state, pid, kind, name, choice) {
  const key = keyOf(pid, kind, name);
  const c = (state.myConflicts || {})[key];
  if (!c) throw new Error('No hay conflicto en ese elemento');
  if (choice === 'theirs') {
    if (c.current.deleted) remove(pid, kind, name); else write(pid, kind, name, c.current.content);
    state.myItems[key] = c.current.deleted ? { version: c.current.version, deleted: true } : { version: c.current.version, hash: hash(c.current.content) };
  } else if (choice === 'mine') {
    // Se sube encima en la próxima sincronización (con la versión actual como base).
    state.myItems[key] = { version: c.current.version, hash: 'subir' };
  } else throw new Error('Elige theirs o mine');
  delete state.myConflicts[key];
}

// Instalar en los repos del proyecto (Claude Code) y quitar lo que ya no está.
function install(mapped) {
  const report = [];
  for (const p of mapped) {
    const items = list(p.id);
    for (const repoRoot of p.roots) {
      const skillsDir = path.join(repoRoot, '.claude', 'skills');
      const agentsDir = path.join(repoRoot, '.claude', 'agents');
      const want = new Set(items.map((it) => `${it.kind}/${it.name}`));
      // Quitar lo nuestro que ya no existe.
      for (const [dir, kind] of [[skillsDir, 'skills'], [agentsDir, 'agents']]) {
        if (!fs.existsSync(dir)) continue;
        for (const e of fs.readdirSync(dir)) {
          const f = path.join(dir, e);
          const name = kind === 'agents' ? e.replace(/\.md$/, '') : e;
          let ours = false;
          try {
            if (kind === 'skills') ours = fs.lstatSync(f).isSymbolicLink() && fs.readlinkSync(f).startsWith(root());
            else ours = e.endsWith('.md') && fs.readFileSync(f, 'utf-8').includes(MARK);
          } catch { ours = false; }
          if (ours && !want.has(`${kind}/${name}`)) { fs.rmSync(f, { recursive: true, force: true }); report.push({ project: p.name, repo: repoRoot, kind, name, status: 'removed' }); }
        }
      }
      for (const it of items) {
        if (it.kind === 'skills') {
          const dest = path.join(skillsDir, it.name);
          const src = path.dirname(fileOf(p.id, 'skills', it.name));
          let cur = null;
          try { cur = fs.lstatSync(dest).isSymbolicLink() ? fs.readlinkSync(dest) : 'otro'; } catch { cur = null; }
          if (cur === src) continue;
          if (cur && cur !== 'otro' && !cur.startsWith(root())) { report.push({ project: p.name, repo: repoRoot, kind: 'skills', name: it.name, status: 'conflict' }); continue; }
          if (cur === 'otro') { report.push({ project: p.name, repo: repoRoot, kind: 'skills', name: it.name, status: 'conflict' }); continue; }
          fs.mkdirSync(skillsDir, { recursive: true });
          fs.rmSync(dest, { force: true });
          fs.symlinkSync(src, dest, 'dir');
          report.push({ project: p.name, repo: repoRoot, kind: 'skills', name: it.name, status: 'installed' });
        } else {
          const dest = path.join(agentsDir, `${it.name}.md`);
          const content = `${it.content.replace(/\s*$/, '')}\n\n<!-- ${MARK}: lo instala Agents Code; edítalo desde la vista -->\n`;
          let cur = null;
          try { cur = fs.readFileSync(dest, 'utf-8'); } catch { cur = null; }
          if (cur === content) continue;
          if (cur !== null && !cur.includes(MARK)) { report.push({ project: p.name, repo: repoRoot, kind: 'agents', name: it.name, status: 'conflict' }); continue; }
          fs.mkdirSync(agentsDir, { recursive: true });
          fs.writeFileSync(dest, content);
          report.push({ project: p.name, repo: repoRoot, kind: 'agents', name: it.name, status: 'installed' });
        }
      }
      exclude(repoRoot, items);
    }
  }
  return report;
}

// Anota las rutas instaladas en .git/info/exclude (no se versiona; solo este clon).
function exclude(repoRoot, items) {
  const gitDir = path.join(repoRoot, '.git');
  try { if (!fs.statSync(gitDir).isDirectory()) return; } catch { return; } // worktree o submódulo: se omite
  const file = path.join(gitDir, 'info', 'exclude');
  let text = '';
  try { text = fs.readFileSync(file, 'utf-8'); } catch { text = ''; }
  const re = new RegExp(`\\n?${EXCLUDE_START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${EXCLUDE_END}\\n?`);
  text = text.replace(re, '\n').replace(/\n+$/, '');
  if (items.length) {
    const lines = items.map((it) => (it.kind === 'skills' ? `/.claude/skills/${it.name}` : `/.claude/agents/${it.name}.md`));
    text = `${text}${text ? '\n\n' : ''}${EXCLUDE_START}\n${lines.join('\n')}\n${EXCLUDE_END}`;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text ? `${text}\n` : '');
}

module.exports = { list, write, remove, statusOf, sync, resolve, install, keyOf, hash, MARK };
