(function () {
  var THEME_KEY = 'agents-ram.theme';
  var NAV_KEY = 'agents-ram.sidebar';
  var DEFAULT = 'system';
  var root = document.documentElement;
  var mqLight = matchMedia('(prefers-color-scheme: light)');
  var mqRail = matchMedia('(min-width: 601px) and (max-width: 850px)');
  var mqWide = matchMedia('(min-width: 851px)');
  function read(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  function write(key, value) {
    try { localStorage.setItem(key, value); } catch (e) {}
  }
  function pref() {
    var v = read(THEME_KEY);
    return v === 'light' || v === 'dark' || v === 'system' ? v : DEFAULT;
  }
  function resolved() {
    var p = pref();
    return p === 'light' || p === 'dark' ? p : (mqLight.matches ? 'light' : 'dark');
  }
  function applyTheme() { root.dataset.theme = resolved(); }
  function collapsed() { return read(NAV_KEY) === 'collapsed'; }
  function applyNav() {
    if (mqRail.matches || (mqWide.matches && collapsed())) root.dataset.nav = 'rail';
    else delete root.dataset.nav;
  }
  function emitTheme() {
    document.dispatchEvent(new CustomEvent('agents-ram:theme', {detail:{pref:pref(),theme:resolved()}}));
  }
  function emitNav() {
    document.dispatchEvent(new CustomEvent('agents-ram:nav', {detail:{collapsed:collapsed()}}));
  }
  function set(next){
    if (next !== 'light' && next !== 'dark' && next !== 'system') return;
    write(THEME_KEY, next);
    applyTheme();
    emitTheme();
  }
  function setCollapsed(on) {
    write(NAV_KEY, on ? 'collapsed' : 'expanded');
    applyNav();
    emitNav();
  }

  applyTheme();
  applyNav();
  mqLight.addEventListener('change', function () {
    if (pref() !== 'system') return;
    applyTheme();
    emitTheme();
  });
  function onNav(){ applyNav(); emitNav(); }
  mqRail.addEventListener('change', onNav);
  mqWide.addEventListener('change', onNav);
  window.agentsTheme = { pref: pref, resolved: resolved, set: set };
  window.agentsNav = { collapsed: collapsed, setCollapsed: setCollapsed };
})();
