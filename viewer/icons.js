// Iconos de Lucide (viewer/icons.svg). ic('folder') devuelve el <svg> para insertar en HTML.
window.ic = (name, cls = '') => `<svg class="ic${cls ? ` ${cls}` : ''}" aria-hidden="true"><use href="/icons.svg?v=6#${name}"></use></svg>`;
