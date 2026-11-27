// Navegación: Proyectos y Biblioteca como pestañas; Actividad y Cerebro en el
// menú de los tres puntos. Los elementos del menú siguen siendo `.tab`, así
// que cada vista reacciona a ellos igual que a una pestaña normal.
(() => {
  const btn = document.getElementById('more-btn');
  const menu = document.getElementById('more-menu');
  const label = document.getElementById('more-label');
  const items = [...menu.querySelectorAll('.more-item')];

  function setOpen(open) {
    menu.hidden = !open;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) (items.find((i) => i.classList.contains('active')) || items[0]).focus();
  }

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    setOpen(menu.hidden);
  });

  // Elegir una opción cierra el menú; el botón muestra en qué vista estás.
  document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => {
    const inMenu = items.includes(tab);
    btn.classList.toggle('active', inMenu);
    label.innerHTML = inMenu ? tab.innerHTML.trim() : '';
    if (inMenu) setOpen(false);
  }));

  document.addEventListener('click', (e) => {
    if (!menu.hidden && !menu.contains(e.target)) setOpen(false);
  });
  document.addEventListener('keydown', (e) => {
    if (menu.hidden) return;
    if (e.key === 'Escape') { setOpen(false); btn.focus(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const i = items.indexOf(document.activeElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
    }
  });

  // Vista inicial: Proyectos (con un clic, para que cada vista haga su carga).
  document.querySelector('.tab[data-view="tags-view"]').click();
})();
