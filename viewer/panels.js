// Contraer / expandir la columna izquierda de las vistas de dos columnas
// (Proyectos, Biblioteca, Información), igual que la barra lateral.
// Cada vista recuerda su estado en localStorage.
(() => {
  const KEY = 'agents-ram.side.';
  const read = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const write = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* sin almacenamiento */ } };

  document.querySelectorAll('.view > .lib').forEach((lib) => {
    const view = lib.parentElement;
    const side = lib.querySelector(':scope > .lib-side');
    const actions = side && side.querySelector(':scope > .lib-actions');
    if (!view.id || !actions) return;
    const key = KEY + view.id;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'side-toggle';
    actions.appendChild(btn);

    function paint() {
      const on = lib.classList.contains('side-collapsed');
      const text = on ? 'Expandir el panel' : 'Contraer el panel';
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.setAttribute('aria-label', text);
      btn.title = text;
      btn.innerHTML = window.ic(on ? 'panel-left-open' : 'panel-left-close');
    }
    function set(on) {
      lib.classList.toggle('side-collapsed', on);
      write(key, on ? 'collapsed' : 'expanded');
      paint();
    }

    lib.classList.toggle('side-collapsed', read(key) === 'collapsed');
    paint();
    btn.addEventListener('click', () => set(!lib.classList.contains('side-collapsed')));
  });
})();
