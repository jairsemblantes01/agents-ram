// Tema (Sistema → Claro → Oscuro), al pie de la barra, y contraer / expandir la barra,
// en la cabecera a la izquierda del título.
// No cambia de vista. El estado vive en theme-init.js.
(() => {
  const themeBtn = document.getElementById('theme-btn');
  const collapseBtn = document.getElementById('collapse-btn');
  const order = ['system', 'light', 'dark'];
  const themeLabel = { system: 'Tema: Sistema', light: 'Tema: Claro', dark: 'Tema: Oscuro' };
  const themeIcon = { system: 'sun-moon', light: 'sun', dark: 'moon' };

  function paintTheme() {
    const pref = window.agentsTheme.pref();
    const text = themeLabel[pref] || themeLabel.system;
    themeBtn.setAttribute('aria-label', text);
    themeBtn.title = text;
    themeBtn.innerHTML = `${window.ic(themeIcon[pref] || 'sun-moon')}<span class="tab-label">${text}</span>`;
  }

  function paintNav() {
    const on = window.agentsNav.collapsed();
    const text = on ? 'Expandir la barra lateral' : 'Contraer la barra lateral';
    collapseBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    collapseBtn.setAttribute('aria-label', text);
    collapseBtn.title = text;
    collapseBtn.innerHTML = window.ic(on ? 'panel-left-open' : 'panel-left-close');
  }

  themeBtn.addEventListener('click', () => {
    const cur = window.agentsTheme.pref();
    const i = order.indexOf(cur);
    window.agentsTheme.set(order[(i + 1) % order.length]);
  });
  collapseBtn.addEventListener('click', () => {
    window.agentsNav.setCollapsed(!window.agentsNav.collapsed());
  });
  document.addEventListener('agents-ram:theme', paintTheme);
  document.addEventListener('agents-ram:nav', paintNav);
  paintTheme();
  paintNav();
})();
