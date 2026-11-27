// Comprobación de la versión de Node, sin dependencias: se carga antes que
// better-sqlite3. Con un Node viejo ese módulo nativo no da un error legible,
// tumba el proceso con "Segmentation fault", y los hooks fallaban en cada
// evento sin decir por qué.
const MIN_MAJOR = 22;
const major = Number(process.versions.node.split('.')[0]);

function message() {
  return `Agents Code necesita Node ${MIN_MAJOR} o más; este es ${process.version} (${process.execPath}). `
    + `Instala Node ${MIN_MAJOR} (con nvm: nvm install ${MIN_MAJOR} && nvm alias default ${MIN_MAJOR}), `
    + 'abre una terminal nueva y vuelve a correr npm install en la carpeta de Agents Code.';
}

// En un hook: sale sin romper la sesión. Claude Code y Codex muestran el aviso
// (código 1 = error que no bloquea); Cursor necesita que se deje pasar el mensaje.
function requireNode({ hook = false } = {}) {
  if (major >= MIN_MAJOR) return;
  if (hook) {
    const i = process.argv.indexOf('--client');
    if (i >= 0 && process.argv[i + 1] === 'cursor') {
      process.stdout.write(JSON.stringify({ continue: true }));
      process.exit(0);
    }
    process.stderr.write(`${message()}\n`);
    process.exit(1);
  }
  console.error(message());
  process.exit(1);
}

module.exports = { MIN_MAJOR, requireNode, message, ok: major >= MIN_MAJOR };
