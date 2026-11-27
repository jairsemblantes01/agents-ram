#!/usr/bin/env node
// Proyectos con nombre: carpetas que comparten memoria entre sí (p. ej. los
// repos app y api dentro de ~/proyectos/miapp). Internamente se guardan como
// "etiquetas". También desde el visor, pestaña Proyectos.
//   node bin/tags.js                          lista
//   node bin/tags.js add <nombre> <carpeta>…  crea (o añade carpetas a una existente)
//   node bin/tags.js set <nombre> <carpeta>…  reemplaza sus carpetas
//   node bin/tags.js rm <nombre>              borra el proyecto con nombre (la memoria se queda)
//   node bin/tags.js which [carpeta]          proyectos de una carpeta (por defecto, la actual)
require('../lib/node-check').requireNode();
const os = require('os');
const path = require('path');
const { openDb, listTags, setTag, deleteTag, tagsFor, listProjects } = require('../lib/db');

const short = (p) => p.replace(os.homedir(), '~');
const abs = (p) => path.resolve(p.replace(/^~(?=$|[\\/])/, os.homedir()));

function main([cmd = 'list', name, ...dirs]) {
  const db = openDb();
  if (cmd === 'list') {
    const tags = listTags(db);
    if (!tags.length) return console.log('Sin proyectos con nombre. Crea uno con: node bin/tags.js add <nombre> <carpeta>');
    const projects = listProjects(db);
    for (const t of tags) {
      const covered = projects.filter((p) => t.roots.some((r) => p.project_path === r || p.project_path.startsWith(r + path.sep)));
      console.log(`📁 ${t.tag}`);
      t.roots.forEach((r) => console.log(`   carpeta  ${short(r)}`));
      covered.forEach((p) => console.log(`   memoria  ${short(p.project_path)} (${p.count})`));
    }
    return null;
  }
  if (cmd === 'which') {
    const dir = abs(name || process.cwd());
    const tags = tagsFor(db, dir);
    return console.log(tags.length ? tags.map((t) => `📁 ${t.tag}: ${t.roots.map(short).join(', ')}`).join('\n') : `${short(dir)} no pertenece a ningún proyecto con nombre`);
  }
  if (!name) throw new Error('Falta el nombre del proyecto');
  if (cmd === 'rm') {
    if (!deleteTag(db, name)) throw new Error(`No existe el proyecto "${name}"`);
    return console.log(`Proyecto "${name}" borrado (la memoria se queda).`);
  }
  if (cmd === 'add' || cmd === 'set') {
    if (!dirs.length) throw new Error('Falta al menos una carpeta');
    const current = listTags(db).find((t) => t.tag === name);
    const roots = cmd === 'add' && current ? [...current.roots, ...dirs.map(abs)] : dirs.map(abs);
    const saved = setTag(db, { tag: name, roots, previous: current ? name : null });
    return console.log(`📁 ${saved.tag}: ${saved.roots.map(short).join(', ')}`);
  }
  throw new Error(`Comando desconocido: ${cmd}`);
}

try {
  main(process.argv.slice(2));
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
