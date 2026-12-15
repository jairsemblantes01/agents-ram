# Diseño técnico: PLAN-004 Nueva apariencia del visor (tema claro y oscuro)

> Hecho por: software-architect · claude-opus-5-5 · Claude Code · 2026-12-15

## 1. Estado
**READY_FOR_IMPLEMENTATION**, riesgo **MEDIUM** (ver §4).

Hay dos preguntas no bloqueantes con un valor por defecto (SPEC-004 §12):
- **P-1, tema por defecto:** se queda en **Sistema**. Es una constante de `theme-init.js`.
- **P-2, lienzo de Cerebro:** se queda **oscuro en los dos temas**.

Si el usuario elige otra cosa, P-1 cambia una línea. P-2 añade el paso 8 opcional. Ninguna altera los pasos 1 a 7.

## 2. Especificación de referencia
SPEC-004-nueva-apariencia: RN-001…005, RF-001…008, RNF-001…004 y CA-001…016. Sustituye el criterio CA-007 de SPEC-001. El resto de los criterios de SPEC-001 siguen vigentes hasta 600 px de ancho.

## 3. Sistema actual (archivo:línea)

### Página y CSP
- `bin/viewer.js:46-49`: la CSP es `script-src 'self'` y `style-src 'self' 'unsafe-inline'`. No se toca.
  - Los estilos en línea están permitidos: los usan `app.js:145,178`, `tags.js:121,151,167,207` y `brain.js:255`.
  - `:533-535` sirve cualquier archivo de `viewer/`, así que `/theme-init.js` y `/shell.js` no necesitan rutas nuevas.
- `viewer/index.html`:
  - `:8-10`: la cabecera del documento carga `style.css`, `agents-live.css` y `icons.js`.
  - `:13-32`: `<header>` con `.brand`, `.controls` (`#project-select`, `#source-select`, `#search-input`), `#sync-all` y `.user-menu`.
  - `:34-54`: `<nav class="tabs">` con `.tabs-scroll` (5 `.tab[data-view]`), `#bell-btn` (`:42`) y `.tabs-more` (`#more-btn`, `#more-label`, `#more-menu` con 3 `.tab.more-item`).
  - `:56-288`: las 8 `.view`, todas hijas directas de `body`.
  - `:290`: `#toasts`, con `position: fixed`.
  - `:291-309`: scripts clásicos al final, sin scripts en línea.
  - Las etiquetas de cada `.tab` son **nodos de texto sueltos** detrás del `<svg>`, no `<span>`.

### Estilos
- `viewer/style.css`, 1111 líneas:
  - `:1-14`: el único bloque de tokens (`:root`, `color-scheme: dark`).
  - `:1076`: `--scroll-thumb*`, en un segundo `:root`.
  - Colores literales fuera de los tokens (inventario en §5.2):
    - `#ff6b6b` ×16, `#ff8a8a` ×11, `#0b1020` ×4, `#e5534b` ×2 (como respaldo de `var(--bad, …)`, que no está definida);
    - `#111`, `#fff` y `#4ade80`;
    - el halo de Cerebro `#141a2a`;
    - `rgba(255,255,255,.03)`, `rgba(15,17,21,.65)`, `rgba(23,26,33,.96/.97)`, `rgba(127,127,127,.15)`;
    - las sombras `rgba(0,0,0,.35/.4/.45)`;
    - `hsl()` en `.proj-chip`, `:500-503` (luminosidad del 70 %, ilegible sobre blanco).
- `viewer/agents-live.css`:
  - `:2-18`: tokens `--m-*` (modelos) y `--ag-*`, pensados para fondo oscuro.
  - `:30` `#06210f` y `:36` `color-mix(…, #000)`.
  - `:35-46`: `.agents-panel` es `fixed`, con `top: var(--ag-top)`. Por encima de 1400 px, `body.agents-open` deja un `padding-right` para el panel.

### Altura y scroll
- `style.css:212,241-242` fijan alturas con `calc(100vh - 118px)` (cabecera + pestañas).
- `:1064-1072` deja la página a alto fijo con `body:has(> .view:not([hidden]) > .lib)` **y exige que `header`, `.tabs` y `.view` sean hijos directos de `body`**.
- `:1036-1058`: la navegación estrecha de SPEC-001. `.tabs-scroll` usa `display: contents` en escritorio y es una tira horizontal con scroll interno a 1023 px o menos.

### JS que depende del DOM (comprobado con grep)
- **Cambio de vista:** `brain.js:333-337` lo hace para todos. Marca `.tab.active` y aplica `hidden` a cada `.view` según `data-view`.
- **Escuchas de `.tab` y `[data-view]`:**
  - `.tab` a nivel de documento: `library.js:528`, `tags.js:1548`, `vault.js:285`, `nav.js:46,68`;
  - `[data-view=…]`: `settings.js:67` y `library-team.js:907-908`;
  - `user-menu.js:24` hace `.tab[data-view=…].click()`.
- **`nav.js`:**
  - usa `#more-btn`, `#more-menu`, `#more-label`, `.more-item` y `.tabs-scroll`;
  - copia `tab.innerHTML` en `#more-label`;
  - `reveal()` no hace nada si la tira no desborda.
- **`notify-ui.js:29`:** `bell.parentElement.appendChild(panel)`. El panel de la campana se cuelga del **padre de `#bell-btn`**. `.bell-panel` (`style.css:852`) se posiciona en absoluto respecto a `.tabs`.
- **`agents-live.js`:**
  - `:246` y `:255` insertan `#agents-btn` dentro de `header`, antes de `#sync-all`;
  - `:266` añade el panel a `body`;
  - `:269` calcula `--ag-top` con la altura de `header`.
- **`console.js:84-87`:** `theme()` lee `--bg`, `--text` y `--accent` **solo al crear** cada terminal (`:306`).
  - Las terminales viven en `entries` (`:21`), en `e.term`.
  - xterm 6.0.0 admite reasignar `term.options.theme` en caliente.
- **Lo que no usa nadie:** ningún JS usa `.brand`, `header h1` ni el orden de los hijos de `body`.
- **`localStorage`:** ya hay claves `agents-ram.lib.mode`, `agents-panel-open` y la de `tags.js:441`. Todas se leen dentro de `try`.

### Pruebas
- `test/console-viewer.test.js:140-155` comprueba la CSP arrancando un visor con `AGENTS_RAM_DB_DIR` y `AGENTS_RAM_VIEWER_PORT` temporales.
- Ninguna prueba lee `index.html` ni el CSS.

### Inventario de contrato DOM que se debe conservar (CA-012)
- **ids de navegación:** `project-select`, `source-select`, `search-input`, `sync-all`, `user-menu`, `user-btn`, `user-avatar`, `user-name`, `user-sub`, `user-pop`, `team-tab`, `vault-tab`, `account-tab`, `bell-btn`, `bell-count`, `more-btn`, `more-label`, `more-menu`, `toasts`.
- **`data-view` (los 8):** `tags-view`, `library-view`, `team-view`, `vault-view`, `account-view`, `feed-view`, `brain-view`, `settings-view`.
- **`data-ptab` (los 7):** `summary`, `share`, `members`, `items`, `reports`, `console`, `folders`.
- **Clases:** `.tab`, `.more-item`, `.tabs-scroll` y `.view`.
- **ids de las vistas:** se conservan todos los de `:56-288`; ninguno cambia.

## 4. Clasificación de riesgo
**MEDIUM.** No toca la API, los datos, la seguridad ni la CSP, y todo se revierte con `git revert`. No llega a LOW por tres motivos:
1. **Toca todo el visor.** Se reescribe la maquetación de la página, de una cabecera horizontal a una retícula con barra lateral. Una regresión de alturas o de scroll puede dejar vistas inutilizables, como la Consola, la Biblioteca o Cerebro.
2. **Hay un criterio aprobado que respetar.** El contrato de SPEC-001 en el móvil se puede romper.
3. **Se añade un script en `<head>` que bloquea el análisis.** Es mínimo y sin red, pero tiene que estar bien hecho para no romper la CSP ni el primer pintado.

No es HIGH porque no hay datos, permisos ni contratos externos de por medio. No necesita aprobación humana antes de empezar. Pide revisión de código y QA visual en los dos temas.

## 5. Diseño

### 5.1 Enfoque elegido: retícula en `body` y el DOM casi igual
La barra lateral **es** el `nav.tabs` existente y la barra superior **es** el `header` existente. Por encima de 600 px, `body` pasa a ser una retícula:

```
body            { display:grid; grid-template-columns: var(--side-w) minmax(0,1fr);
                  grid-template-rows: auto minmax(0,1fr); height:100dvh; overflow:hidden; }
body > nav.tabs { grid-column:1; grid-row:1 / -1; flex-direction:column; }   /* barra lateral */
body > header   { grid-column:2; grid-row:1; }                               /* barra superior */
body > .view    { grid-column:2; grid-row:2; min-height:0; overflow:auto; }  /* cada vista hace su scroll */
:root           { --side-w: 228px }   :root[data-nav="rail"] { --side-w: 58px }
```

Así los 8 `.view`, `header` y `nav.tabs` siguen siendo hijos directos de `body`, y ningún JS cambia por la maquetación. El bloque `body:has(...)` (`:1064-1072`) **se elimina**: la retícula lo hace por defecto en todas las vistas. Las alturas `calc(100vh - 118px)` pasan a `height: 100%` o a `min-height: 0` dentro de la vista.

Hasta 600 px, `body` vuelve al flujo normal de bloque, como hoy: `header` pegajoso, `nav.tabs` horizontal y scroll de página. El CSS de SPEC-001 sigue valiendo, pero pasa de `max-width: 1023px` a `max-width: 600px`.

**Alternativas descartadas**
- **Envolver en `<div class="app"><aside>…</aside><main>…</main></div>`, como en la maqueta.** Rompe `:has(> .view)` y `agents-live.js` (el `header` dentro de otro contenedor y el `--ag-top`). Además cambia la relación padre-hijo que suponen varios selectores, a cambio de nada que la retícula en `body` no dé ya.
- **Duplicar la navegación**, una lateral y otra móvil. Duplica los `.tab`, y entonces `brain.js:335` (`t === tab`) y `nav.js` marcarían mal el activo.
- **Una hoja `theme-light.css` aparte.** Habría dos fuentes de verdad para los colores. Con tokens en `:root[data-theme]` basta.

### 5.2 Tokens (bloques `/* @tokens */ … /* @end-tokens */`)
Todos los colores del CSS salen de tokens. El bloque de `style.css` sustituye a `:1-14` y absorbe `--scroll-thumb*` (`:1076`). `agents-live.css` mantiene su propio bloque. Una prueba estática (paso 1) prohíbe colores literales fuera de los bloques. `hsl(var(--h) …)` se permite porque el tono viene de JS. La luminosidad pasa a tokens: `--chip-l-text`, `--chip-l-line` y `--chip-l-bg`.

| Token | Oscuro (actual o derivado) | Claro (maqueta o derivado) | Sustituye a |
|---|---|---|---|
| `--bg` | `#0f1115` | `#f4f5f7` | — |
| `--panel` | `#171a21` | `#ffffff` | — |
| `--soft` (hover, cabecera de panel) | `color-mix(in srgb,var(--panel) 60%,var(--bg))` | `#f7f8fa` | — |
| `--border` | `#262b36` | `#dedfe3` | — |
| `--line2` (separador interno) | `color-mix(in srgb,var(--border) 70%,var(--panel))` | `#e8e9ec` | — |
| `--text` | `#e6e8ec` | `#25272b` | — |
| `--muted` | `#8b93a3` | `#777b83` | — |
| `--accent` (activo, foco, bordes) | `#6ea8fe` | `#202226` | — |
| `--link` (enlaces, migas, `.proj-link`) | `var(--accent)` | `#1677d2` | `color: var(--accent)` de texto y enlaces |
| `--focus` | `var(--accent)` | `#1677d2` | — |
| `--primary-bg` / `--primary-fg` | `#6ea8fe` / `#0b1020` | `#17191d` / `#ffffff` | `.primary`, `.brain-refresh` (`#0b1020` ×4) |
| `--on-accent` | `#0b1020` | `#ffffff` | — |
| `--sidebar` / `--sidebar-line` | `var(--panel)` / `var(--border)` | `#f1f2f4` / `#d9dadd` | — |
| `--topbar` | `var(--panel)` | `#f6f7f8` | `header` |
| `--active-bg` / `--active-ring` | `color-mix(in srgb,var(--accent) 14%,transparent)` / `color-mix(in srgb,var(--accent) 35%,transparent)` | `#e7e8eb` / `#d8dadd` | `.tab.active` |
| `--seg-bg` / `--seg-on` | `var(--bg)` / `var(--panel)` | `#f0f1f3` / `#e5e7ea` | `.ptabs`, `.lib-modes` |
| `--input-bg` | `var(--bg)` | `#ffffff` | `select`, `input`, `textarea` |
| `--danger` / `--danger-text` / `--bad` | `#ff6b6b` / `#ff8a8a` / `#e5534b` | `#d64545` / `#c23b3b` / `#c93a32` | `#ff6b6b` ×16, `#ff8a8a` ×11, `#e5534b` ×2 |
| `--ok` | `#4ade80` | `#16a34a` | `.tg-now` `#4ade80` |
| `--on-note` | `#111111` | `#111111` | `.bell-count` `#111` |
| `--on-bad` | `#ffffff` | `#ffffff` | `#fff` |
| `--tool_use`, `--user_prompt`, `--session_summary`, `--note`, `--fact` | actuales | `#2f7fc1`, `#1f8f4e`, `#8a5cc2`, `#a87400`, `#14857c` | (los usan textos `.good`, chips y puntos) |
| `--chart-track` | `rgba(255,255,255,.03)` | `rgba(0,0,0,.04)` | `.chart .bar-col` |
| `--code-bg` | `rgba(127,127,127,.15)` | `rgba(127,127,127,.15)` | `.console-cmd` |
| `--shadow-pop` (menús, ventanas emergentes) | `0 12px 32px rgba(0,0,0,.4)` | `0 18px 55px rgba(22,25,30,.18)` | sombras `.35`/`.4` |
| `--shadow-side` (panel Agentes) | `-18px 0 40px rgba(0,0,0,.45)` | `-18px 0 40px rgba(22,25,30,.14)` | `agents-live.css:45` |
| `--scrim` | `rgba(0,0,0,.45)` | `rgba(0,0,0,.17)` | velos y diálogos |
| `--scroll-thumb` / `--scroll-thumb-hover` | `#2f3644` / `#414a5c` | `#c9cbd0` / `#a9acb3` | `:1076` |
| `--chip-l-text` / `--chip-l-line` / `--chip-l-bg` | `70%` / `55%` / `50%` | `32%` / `45%` / `50%` | `.proj-chip` |
| `--term-bg` / `--term-fg` / `--term-cursor` / `--term-sel` | `#0f1115` / `#e6e8ec` / `#6ea8fe` / `rgba(110,168,254,.35)` | `#ffffff` / `#25272b` / `#17191d` / `rgba(22,119,210,.22)` | `console.js:86` |
| `--brain-glow`, `--glass`, `--glass-soft` | `#141a2a`, `rgba(23,26,33,.96)`, `rgba(15,17,21,.65)` | (ámbito oscuro, ver más abajo) | Cerebro |
| `color-scheme` | `dark` | `light` | — |

**`agents-live.css` en el tema claro.** Variantes oscurecidas de `--m-*`:
- `opus #7c3aed`, `sonnet #b7791f`, `haiku #059669`, `fable #db2777`, `grok #0891b2`, `gpt #047857`;
- `composer #2563eb`, `mimo #dc2626`, `gemini #0284c7`, `opencode #c026d3`, `other #64748b`;
- `--ag-ok #16a34a`, `--ag-bad #dc2626`, `--ag-warn #b7791f`;
- además, `--ag-on-ok` (`#06210f` / `#ffffff`) y `--ag-panel-bg`, que sustituye a `color-mix(…, #000)` por `color-mix(in srgb, var(--panel) 94%, var(--text))` en claro.

**Selectores de los bloques**
- `:root, :root[data-theme="dark"] { …oscuro… }`
- `:root[data-theme="light"] { …claro… }`

Sin `data-theme`, es decir, sin JS, queda oscuro como hoy.

**Cerebro (P-2 por defecto).** En el bloque claro se repiten los valores oscuros para `:root[data-theme="light"] .brain-wrap` (`--bg`, `--panel`, `--border`, `--text`, `--muted`, `--accent`, `--glass*`, `--brain-glow` y `color-scheme: dark`). Así el lienzo, el HUD, la leyenda, el tooltip y el detalle siguen oscuros sin tocar `brain.js`, cuyos colores de dibujo están pensados para un fondo oscuro.

### 5.3 Tema antes del primer pintado: `viewer/theme-init.js` (nuevo)
Es un script clásico, el **primer** elemento de `<head>` tras `<meta>`, **antes** de los `<link rel="stylesheet">`. Es síncrono, sin `defer`, y pesa menos de 2 KB. No toca el DOM salvo `document.documentElement`. Hace lo siguiente:
1. Lee `localStorage['agents-ram.theme']` dentro de un `try`. Los valores válidos son `light`, `dark` y `system`; cualquier otro valor equivale a `DEFAULT = 'system'` (P-1).
2. Resuelve el tema efectivo con `matchMedia('(prefers-color-scheme: light)')` y aplica `documentElement.dataset.theme = 'light' | 'dark'`.
3. Calcula `data-nav="rail"` así: si el ancho está entre 601 y 850 px, o si es mayor de 850 px y `localStorage['agents-ram.sidebar'] === 'collapsed'`, añade el atributo; en otro caso lo quita. Para seguir los cambios usa `matchMedia('(min-width: 601px) and (max-width: 850px)')` y `('(min-width: 851px)')`, cada uno con `addEventListener('change')`.
4. Expone `window.agentsTheme = { pref(), resolved(), set(pref) }` y `window.agentsNav = { collapsed(), setCollapsed(bool) }`. Cada `set` guarda el valor (en un `try`), vuelve a aplicar el tema o la barra y emite `document.dispatchEvent(new CustomEvent('agents-ram:theme', { detail: { pref, theme } }))` o `'agents-ram:nav'`.
5. Escucha `prefers-color-scheme` y, si la preferencia es `system`, vuelve a aplicar el tema y emite el evento.

**Por qué un archivo externo y no en línea.** La CSP `script-src 'self'` prohíbe los scripts en línea, y la prueba de CSP lo vigila. Un `<script src>` síncrono en `<head>` se ejecuta antes de que el CSS pinte nada, así que no hay parpadeo.

### 5.4 Barra lateral, barra superior y controles

**Marcado (`index.html`)**
- **`nav.tabs`, en este orden:**
  - `.brand`, que se mueve desde `header` con su mismo marcado: el logo y `<span class="brand-name">Agents Code</span>` en lugar del `<h1>`;
  - `.tabs-scroll` con las 5 pestañas;
  - `.tabs-more`, sin `#bell-btn`;
  - `<div class="side-spacer"></div>`;
  - `<div class="side-foot">` con `button#theme-btn.side-btn` y `button#collapse-btn.side-btn`.
- **Etiquetas de las pestañas:** cada `.tab` envuelve su etiqueta en `<span class="tab-label">…</span>` y lleva `title="<etiqueta>"`. Si ya tiene `title`, se conserva el existente.
- **`header` (barra superior):**
  - empieza con `<h1 id="view-title" class="view-title">Proyectos</h1>`;
  - después van `.controls`, igual que hoy, y luego `#sync-all`;
  - **`#bell-btn` se mueve aquí, entre `#sync-all` y `.user-menu`**, de modo que `notify-ui.js` cuelga el panel de `header`;
  - después, `.user-menu`. `agents-live.js` inserta `#agents-btn` antes de `#sync-all`, sin cambios.
- **Iconos nuevos** de Lucide v0.460.0 (ISC, mismo formato que el resto de `icons.svg`): `sun`, `moon`, `sun-moon`, `panel-left-close` y `panel-left-open`.

**Barra lateral, por encima de 600 px**
- Columna con `background: var(--sidebar)` y `border-right: 1px solid var(--sidebar-line)`.
- `.brand` mide 48 px de alto, con línea inferior `--line2` y el logo de 28 px.
- Cada `.tab` es un ítem de 32 px de alto con radio de 5 px. Las reglas de `color` y `font-weight` siguen la maqueta.
- `.tab.active`: fondo `--active-bg`, `box-shadow: inset 0 0 0 1px var(--active-ring)`, color `--text` y sin el subrayado actual.
- **`.tabs-more` por encima de 600 px:**
  - `#more-btn` se oculta;
  - `#more-menu` se muestra **siempre** como continuación de la lista, aunque tenga `hidden`: `.more-menu, .more-menu[hidden] { display:flex; position:static; box-shadow:none; border:0; background:none; padding:0 }`;
  - los 3 `.more-item` se ven igual que el resto de `.tab`.
  - **`nav.js` no se toca en esta parte.** Al pulsar un ítem se llama a `setOpen(false)`, que pone `hidden`, y el CSS lo ignora. El manejador de teclado solo actúa con el menú abierto.
- `.side-foot` mide 24 px de alto por fila, con los colores de la maqueta.
- **`#theme-btn`** lleva un icono según la preferencia (`sun-moon` para Sistema, `sun` para Claro, `moon` para Oscuro) y `<span class="tab-label">Tema: Sistema|Claro|Oscuro</span>`. Su `aria-label` es el mismo texto.
- **`#collapse-btn`** muestra «Contraer» o «Expandir» y lleva `aria-pressed`. Se oculta entre 601 y 850 px (ahí la barra de iconos es obligatoria) y hasta 600 px.

**Barra de iconos (`:root[data-nav="rail"]`)**
- La barra mide 58 px.
- `.tab-label` y `.brand-name` se ocultan **de forma solo visual** (`position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap`), así el nombre accesible se conserva. No se usa `display:none`.
- Los ítems van centrados.
- `.ptab-dot` y `#bell-count` no se ven afectados.

**Barra superior**
- 48 px de alto como máximo cuando cabe (`min-height: 48px; flex-wrap: wrap`), con `background: var(--topbar)` y línea inferior `--border`.
- `#view-title` va a 12 px con peso 700.
- Los botones usan el estilo `.top-btn` de la maqueta: 28 px de alto, radio de 5 px y borde de 1 px.
- Los `select` y el campo de búsqueda miden 28 px de alto, con fondo `--input-bg`.
- `.controls` mantiene su regla de encoger.
- `#agents-btn`, `#sync-all` y `#bell-btn` se ajustan a 28 px de alto y la `.bell-count` se recoloca.
- `.bell-panel` pasa a `top: calc(100% + 6px); right: 8px`, relativo a `header`, que ya está posicionado por ser `sticky`.

**Hasta 600 px**
- `body` vuelve al flujo de bloque. `nav.tabs` es la barra horizontal de SPEC-001: `.brand` oculto, `.tabs-scroll` con scroll interno y `.tabs-more` como menú desplegable (`#more-btn` visible y `#more-menu` absoluto, como hoy).
- De `.side-foot` solo se ve `#theme-btn`, como icono de 32 px y con el texto oculto de forma visual.
- `#view-title` se oculta, porque la pestaña activa ya se ve en la barra.
- `data-nav` se ignora en este ancho: las reglas de la barra de iconos se escriben como `@media (min-width: 601px) { :root[data-nav="rail"] … }`.

**Estado activo en la barra:** se marca `nav.tabs .tab.active`. `#more-btn.active` (en `nav.js:49`) solo se ve hasta 600 px.

### 5.5 Componentes (lenguaje visual de la maqueta)
- **Base:** `body` a 12 px con `font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif`. El contenido de lectura va a 13 px: `.md`, `.lib-preview`, `.proj-doc`, `.item` del feed, `#lib-content`, `.brain-detail`, la terminal y los avisos.
- **Paneles y tarjetas:** `.item`, `.proj-x-list li`, `.tag-roots li`, `.ag-proj`, las tarjetas de equipo, `.lib-drop`, `.lib-upload` y `.proj-sug`.
  - Fondo `--panel`, borde de 1 px `--border` y radio de 6 a 8 px.
  - La cabecera de panel, donde exista (`.lib-editor-head`, `.ag-head`, `.ptabs`, `.console-bar`), mide 34 px de alto con fondo `--soft` y línea `--line2`.
- **Botones:**
  - Normal: 28 a 29 px de alto, radio de 5 px, borde `--border` y fondo `--panel` (en la maqueta, `#f5f6f7`/`#fff`).
  - `.primary`: fondo `--primary-bg` y texto `--primary-fg`.
  - `.danger`: color `--danger-text`.
  - Deshabilitado: `opacity: .65`.
  - `:focus-visible`: `outline: 2px solid var(--focus)`.
- **Campos:** fondo `--input-bg`, borde `--border`, radio de 5 px y 28 a 31 px de alto. Con foco, `border-color: var(--focus)`.
- **Controles segmentados:** `.ptabs` y `.lib-modes`, como `.layout-tabs` de la maqueta.
  - Contenedor de 30 px con borde de 1 px, radio de 6 px, `overflow: hidden` y fondo `--seg-bg`.
  - Seleccionado (`[aria-selected="true"]` o la clase activa que ya usa cada uno): fondo `--seg-on`.
  - Se conservan `role`, `data-*` y los indicadores `.ptab-dot` y `.ptab-info`.
  - Si `.ptabs` desborda, `overflow-x: auto` dentro del contenedor.
- **Menús y ventanas emergentes:** `#user-pop`, `#more-menu` hasta 600 px, `.bell-panel`, `.tag-suggest` y `.toast`.
  - Fondo `--panel`, borde de 1 px, radio de 6 px y `box-shadow: var(--shadow-pop)`.
- **Diálogos:** `.confirm-name` y `.lib-overlay`. Velo `--scrim` y bordes `--danger`. El radio baja de 10 a 6 px.
- **Pestañas antiguas:** `.tab` pierde el `border-bottom` de 2 px, salvo hasta 600 px, donde se mantiene el subrayado `--accent` para que la pestaña activa se identifique (SPEC-001 RF-005).

### 5.6 Mapeo de cambios en el DOM (RN-005)
| Antes | Después | Quién depende | Impacto |
|---|---|---|---|
| `.brand` dentro de `header` | `.brand` como primer hijo de `nav.tabs`; `h1` pasa a `span.brand-name` | nadie (grep) | ninguno |
| — | `h1#view-title` en `header` | `nav.js` (nuevo) | lo escribe `nav.js` |
| `#bell-btn` dentro de `nav.tabs` | `#bell-btn` dentro de `header` | `notify-ui.js:29` (`parentElement`) | el panel se cuelga de `header` y se recoloca con CSS |
| texto suelto en `.tab` | `<span class="tab-label">` | `nav.js:50` copia el `innerHTML` en `#more-label` | sigue funcionando: copia el icono y el texto |
| — | `.side-spacer`, `.side-foot`, `#theme-btn`, `#collapse-btn` | `shell.js` (nuevo) | — |

Ningún id, `data-view`, `data-ptab`, `data-ppanel`, `role` o `aria-*` existente cambia ni desaparece.

### 5.7 JS
- **`viewer/shell.js`** (nuevo, al final de `index.html`, antes de `nav.js`). Usa `window.agentsTheme` y `window.agentsNav`.
  - Conecta `#theme-btn`, que cicla Sistema, Claro y Oscuro, y `#collapse-btn`.
  - Pinta el icono, la etiqueta, `aria-label` y `aria-pressed` del estado actual.
  - Escucha `agents-ram:theme` y `agents-ram:nav` para mantenerlos sincronizados, por ejemplo cuando cambia el tema del sistema.
  - No toca ninguna vista.
- **`viewer/nav.js`**, cambio mínimo: en el manejador de clic de `.tab` (`:46`), `document.getElementById('view-title').textContent = (tab.querySelector('.tab-label') || tab).textContent.trim()`. Lo demás no cambia.
- **`viewer/console.js`**:
  - `theme()` lee `--term-bg`, `--term-fg`, `--term-cursor` y `--term-sel`.
  - En el tema claro añade la paleta ANSI clara de abajo. En el oscuro **no** añade paleta: se conservan los colores por defecto de xterm, que son los de hoy.
  - Añade `document.addEventListener('agents-ram:theme', () => { for (const e of entries.values()) if (e.term) e.term.options.theme = theme(); })`.

  Paleta ANSI clara: `black #25272b`, `red #c4314b`, `green #2f7d32`, `yellow #8a6100`, `blue #1f5fbf`, `magenta #8e44ad`, `cyan #0e7c86`, `white #6b6f77`, `brightBlack #777b83`, `brightRed #d9455f`, `brightGreen #3c8f40`, `brightYellow #9a6c00`, `brightBlue #1677d2`, `brightMagenta #9b51c0`, `brightCyan #0f8c96`, `brightWhite #4a4d53`.

  `white` y `brightWhite` se oscurecen a propósito para que sean legibles sobre blanco. Esto cubre CA-013.

## 6. Datos y migraciones
No hay servidor ni datos. Solo hay dos claves nuevas en `localStorage`, que se ignoran si son inválidas. El rollback es un `git revert` del merge; las claves que queden guardadas son inofensivas.

## 7. Seguridad
- **CSP:** no cambia. No hay `<script>` en línea, `eval` ni manejadores `on*`.
- **`theme-init.js`:** solo lee y escribe dos claves propias de `localStorage` y atributos de `<html>`. No usa `innerHTML` con datos.
- **`shell.js`:** escribe `innerHTML` solo con cadenas fijas, es decir, iconos con nombres literales y etiquetas fijas.
- **Exposición:** no se expone nada nuevo.

## 8. Plan de implementación (propietario: software-developer, Grok · Cursor · grok-4.7-high)

### Reglas comunes de cada delegación
- Rama `feat/nueva-apariencia`. Un commit por paso, con el mensaje `PLAN-004 paso N: …`.
- Solo se tocan los archivos listados. Si hace falta otro, **se para** y se pregunta.
- No se tocan `bin/`, `lib/` ni `hub/`, ni la CSP. **Nunca** se toca el visor del puerto 4317 ni su base de datos.
- **Visor de prueba:**

  ```
  D=$(mktemp -d); AGENTS_RAM_DB_DIR=$D AGENTS_RAM_VIEWER_PORT=4391 AGENTS_RAM_CODE_TOOLS=0 node bin/viewer.js &
  ```

  Al terminar, se para **solo** ese PID y se borra `$D`.
- **Chrome headless:** `/usr/bin/google-chrome --headless=new --remote-debugging-port=9333 --user-data-dir=$(mktemp -d)`, con scripts CDP propios (Node 22, `WebSocket` global) en un directorio temporal **fuera del repo**.
  - El tema se fija con `localStorage.setItem('agents-ram.theme', …)` y recarga, o con `Emulation.setEmulatedMedia` para `prefers-color-scheme`.
  - El viewport se fija con `Emulation.setDeviceMetricsOverride`.
  - Las capturas se hacen con `Page.captureScreenshot` y se guardan fuera del repo.
- **Antes de entregar cada paso:** `npm test` en verde, más la comprobación del paso. Hay que informar de los archivos tocados, las medidas y las rutas de las capturas.
- **Matriz de capturas** (en los pasos que la piden):
  - anchos 1300x850, 768x900 y 390x900;
  - las 8 vistas;
  - temas claro y oscuro.

  Las vistas que necesitan conexión (Información, Mi cuenta) se ven sin conexión en el visor temporal. Basta con comprobar que se activan si se quita `hidden` por CDP.

### Paso 1. Tokens, tema e inicialización (≤ 40 min)
- **Archivos:**
  - `viewer/style.css`, solo el bloque de tokens y la sustitución de literales por `var(--…)`;
  - `viewer/agents-live.css`, igual;
  - `viewer/theme-init.js` (nuevo);
  - `viewer/index.html`, solo añadir `<script src="/theme-init.js"></script>` antes de `:8`;
  - `test/viewer-ui.test.js` (nuevo).
- **Hacer:**
  1. Antes de tocar nada, capturar la **línea base oscura** de la matriz, solo a 1300 y 390 px.
  2. Escribir los bloques `/* @tokens */` según §5.2, incluido el ámbito oscuro de `.brain-wrap` y los `--term-*`.
  3. Sustituir todos los colores literales por tokens.
  4. Crear `theme-init.js` según §5.3. Puede incluir ya la parte `data-nav` y `agentsNav`, aunque el CSS aún no la use.
  5. Escribir la prueba estática con las comprobaciones de CA-001 (scripts en línea, orden en `<head>`) y CA-005 (literales fuera de los bloques).
- **Verificación:**
  - `npm test`;
  - capturas oscuras a 1300 y 390 px **idénticas píxel a píxel** a la línea base, porque es una refactorización pura; se compara con un hash del PNG o restando con una herramienta de imagen;
  - con `light` guardado, `body` sale en `rgb(244, 245, 247)` (CA-002) y CA-003 se cumple por CDP.
- **Parada:**
  - Si alguna captura oscura cambia y la causa no es evidente, se para y se informa.
  - Si un literal no tiene token claro en §5.2, se crea uno con el valor oscuro actual y se apunta en la entrega. No se inventa la estética.

### Paso 2. Estructura de escritorio: barra lateral y barra superior (≤ 40 min)
Depende del paso 1.
- **Archivos:**
  - `viewer/index.html` (§5.4 y §5.6: mover `.brand` y `#bell-btn`, añadir `#view-title`, `.tab-label` y `title`, y `.side-spacer`; **todavía sin** `.side-foot`);
  - `viewer/style.css`: secciones «Pestañas» (`:202-209`), «Cerebro» (solo alturas), «Biblioteca» (solo alturas de `.lib`/`.lib-side`), «Navegación» (`:558-580`), «Campanita» y «Panel de la campanita» (posición), «Navegación en pantallas estrechas» (`:1036-1058`) y el bloque `:has` (`:1060-1072`), que se elimina;
  - `viewer/nav.js` (solo `#view-title`);
  - `viewer/agents-live.css`, solo si `--ag-top` o el panel lo necesitan;
  - `test/viewer-ui.test.js`, para añadir el inventario de §3 (CA-012).
- **Hacer:**
  - Retícula de `body` por encima de 600 px (§5.1), con barra lateral de 228 px y barra superior.
  - Hasta 600 px, mover el CSS de SPEC-001 de `max-width: 1023px` a `max-width: 600px` y dejar ese ancho funcionando como hoy, con la estética antigua. El restyle llega en el paso 3.
  - Alturas con `height: 100%` dentro de `.view`.
  - La consola mantiene un alto útil: `.console-panel` deja de usar `calc(100vh - 320px)` y pasa a un alto flexible dentro de `.lib-main`, con 320 px como mínimo.
- **Verificación:**
  - `npm test`;
  - a 1300 px, CA-008 en las 8 vistas;
  - a 390 px, SPEC-001 CA-001, CA-004 y CA-005;
  - la campana abre su panel dentro de la ventana a 1300 y 390 px;
  - el panel «Agentes» abierto a 1300 y 1500 px no tapa la barra superior de forma incorrecta;
  - la Consola de un proyecto se abre y el terminal ocupa el alto (hay que crear un proyecto con carpeta en el directorio temporal);
  - las capturas de la matriz en oscuro.
- **Parada:** si mantener un `.view` como hijo directo o si la campana en `header` exige tocar otro JS que no sea `nav.js`, se para.

### Paso 3. Barra de iconos, Contraer, selector de tema y móvil (≤ 40 min)
Depende del paso 2.
- **Archivos:**
  - `viewer/index.html` (`.side-foot` y `<script src="/shell.js">` antes de `nav.js`);
  - `viewer/shell.js` (nuevo);
  - `viewer/theme-init.js`, solo ajustes de `agentsNav` si faltan;
  - `viewer/icons.svg` (5 iconos);
  - `viewer/style.css`: secciones de navegación del paso 2, más las nuevas `.side-foot` y `[data-nav="rail"]`.
- **Hacer:**
  - La barra de iconos, «Contraer» y el selector de tema según §5.4 y §5.7.
  - Hasta 600 px: la barra horizontal con el lenguaje nuevo (ítems de 32 px, radio de 5 px, activo con `--active-bg` y subrayado) y `#theme-btn` como icono.
- **Verificación:**
  - `npm test`;
  - CA-004, CA-009, CA-010 y CA-011 completos, con SPEC-001 CA-001 a CA-006 y CA-008 a CA-012 en 320 y 390 px en los **dos** temas;
  - lector de nombres accesibles: `Accessibility.getFullAXTree` por CDP o `el.computedName` en la barra de iconos.
- **Parada:** si SPEC-001 CA-008 (orden y visibilidad del foco) no se puede cumplir con el botón de tema añadido a la barra móvil, se para y se propone una alternativa, por ejemplo poner el tema como cuarto ítem del menú «…».

### Paso 4. Consola acorde al tema (≤ 25 min). **Se puede hacer en paralelo con los pasos 2, 3, 5 y 6**
Depende solo del paso 1.
- **Archivos:** `viewer/console.js`, y nada más.
- **Hacer:** lo descrito en §5.7 para `console.js`.
- **Verificación:**
  - `npm test`, incluida `test/console-viewer.test.js`;
  - por CDP, abrir la consola de un proyecto temporal en el tema oscuro, cambiar a claro con `agentsTheme.set('light')` y leer el tema efectivo de la terminal (`term.options.theme`, exponiendo temporalmente la entrada o con una captura);
  - ejecutar `printf` con los 16 colores ANSI y capturar en los dos temas (CA-013).
- **Parada:** si `term.options.theme = …` no repinta en xterm 6, se informa. No se recrea la terminal ni se toca el WebSocket.

### Paso 5. Componentes A (≤ 40 min)
Depende del paso 2; mejor después del 3.
- **Archivo:** `viewer/style.css`, solo las secciones desde el principio hasta «Proyectos: rutas navegables y explorador» incluida (cabecera, controles, estadísticas, feed, Cerebro superpuesto, Biblioteca, subida, modos de documento `.lib-modes`, Markdown y Proyectos).
- **Hacer:** aplicar §5.5 a esas secciones, con tipografía base de 12 px y 13 px en contenido, y `.lib-modes` segmentado.
- **Verificación:**
  - `npm test`;
  - matriz de capturas de Actividad, Proyectos (general, explorador y editor), Biblioteca (lista, editor en los 3 modos y subida) y Ajustes, en los dos temas;
  - `scrollWidth <= innerWidth` en cada captura.
- **Parada:** si un cambio de tamaño de letra rompe una disposición que depende de medidas en JS (`agents-live.js:180-184` dibuja el diagrama con `getBoundingClientRect`), se informa.

### Paso 6. Componentes B (≤ 40 min)
Depende del paso 5, porque toca el mismo archivo.
- **Archivos:** `viewer/style.css`, desde «Biblioteca: equipo» hasta el final (equipo, bóveda, en el equipo, documentos, reportes, presencia, `.ptabs` segmentado, campana, avisos, ajustes, Sincronizar, menú de usuario, renombrar, git, confirmar nombre, Equipos y consola), y `viewer/agents-live.css`.
- **Hacer:** aplicar §5.5. El panel «Agentes» lleva cabecera fina, tarjetas de radio 8 px (hoy 12 px) y la sombra `--shadow-side`.
- **Verificación:**
  - `npm test`;
  - capturas de Equipos, Información y Mi cuenta (forzando `hidden=false`), Proyecto, sus 7 pestañas, la consola, el menú de usuario, el panel de la campana (forzando `hidden=false` si no hay hub), un aviso emergente (el clic en Sincronizar sin equipo debe producir uno) y el panel «Agentes» abierto;
  - todo en los dos temas.
- **Parada:** la misma del paso 5.

### Paso 7. Repaso integral y CA-014/CA-016 (≤ 30 min)
Depende de todos los anteriores.
- **Archivos:** `viewer/style.css` y `viewer/agents-live.css`, solo correcciones puntuales.
- **Hacer:**
  - la matriz completa;
  - recorrer CA-001 a CA-016;
  - `grep -ri simbiosis viewer/`;
  - corregir islas de color, desbordamientos y faltas de contraste del texto principal, con AA en `--text`, `--danger-text`, `--link` y los textos `.good` sobre su fondo.
- **Entrega:** una tabla CA a CA con evidencia y las rutas de las capturas. Eso alimenta CR-004 y QA-004.

### Paso 8 (solo si P-2 = lienzo claro). Cerebro claro (≤ 30 min)
- **Archivos:** `viewer/brain.js` (colores de las aristas `:132`, el halo y el texto del lienzo) y `viewer/style.css` (se quita el ámbito oscuro de `.brain-wrap`).
- **Hacer:** que `brain.js` lea los colores de tokens (`--brain-edge`, `--brain-edge-lit`) con `getComputedStyle` y vuelva a pintar con `agents-ram:theme`.

### Paralelismo
Al haber un solo desarrollador, el orden recomendado es 1, 2, 3, 4, 5, 6 y 7. Si el líder quiere paralelizar, **solo el paso 4** (`console.js`) puede ir a la vez que los pasos 2, 3, 5 o 6, porque no comparte archivos con ellos. Todos los demás tocan `style.css` o `index.html` y deben ir en secuencia.

### Requiere aprobación humana
Ninguna acción del plan la requiere: no hay despliegue, datos ni seguridad de por medio. Lo que sí necesita al usuario son las respuestas a P-1 y P-2, antes del paso 7 o del 8.

## 9. Plan de pruebas
| CA | Prueba |
|---|---|
| CA-001 | `test/viewer-ui.test.js` (estática), más la prueba de CSP que ya existe |
| CA-002, CA-003 | CDP: `localStorage`, recarga, `getComputedStyle`; `Emulation.setEmulatedMedia` |
| CA-004 | CDP: clics en `#theme-btn`, más `localStorage`, `aria-label` y escucha del evento |
| CA-005 | `test/viewer-ui.test.js` (sin literales fuera de `@tokens`) |
| CA-006, CA-007 | CDP: `getComputedStyle(documentElement).getPropertyValue(...)` y los computados del primario, la barra lateral y el panel |
| CA-008 | CDP a 1300: rectángulos de `nav.tabs` y `header`, texto de `#view-title` y `scrollWidth` en las 8 vistas |
| CA-009, CA-010 | CDP a 768 y a 1300 con Contraer: ancho de la barra, `data-nav`, recarga y nombre accesible |
| CA-011 | El guion de SPEC-001 (QA-001) repetido a 320 y 390 en los dos temas |
| CA-012 | `test/viewer-ui.test.js` (inventario de §3), más el recorrido de las 8 vistas y del menú de usuario |
| CA-013 | CDP más consola temporal y captura con 16 colores; contraste calculado sobre `--term-bg` |
| CA-014 | Revisión visual de la matriz de capturas (QA y arquitecto) |
| CA-015 | `npm test` |
| CA-016 | `grep -ri simbiosis viewer/` |

**Regresión.** Sincronizar, la biblioteca (crear, guardar y borrar en el visor temporal), los proyectos (crear y renombrar) y la consola (abrir, escribir y cerrar). Son funciones sin cambios, pero su maquetación sí cambia.

## 10. Decisiones (ADR)
- **ADR-004-1. Retícula en `body` en lugar de envolver el DOM.**
  - **Contexto:** varios JS y selectores suponen que `header`, `nav.tabs` y `.view` son hijos de `body`.
  - **Decisión:** retícula CSS en `body`.
  - **Alternativa descartada:** el contenedor `.app` de la maqueta, por la rotura descrita en §5.1.
  - **Consecuencia:** el orden de tabulación es: barra superior, navegación, vista. La barra superior va antes que la lateral; se acepta.
- **ADR-004-2. Los temas son tokens en `:root[data-theme]` aplicados por un script externo síncrono en `<head>`.**
  - **Alternativas descartadas:**
    - solo `@media (prefers-color-scheme)`: no permite elegir;
    - un `<script>` en línea: lo prohíbe la CSP;
    - aplicar el tema al final del `body`: provoca parpadeo.
  - **Consecuencia:** hay un script bloqueante de menos de 2 KB.
- **ADR-004-3. El modo de barra de iconos lo decide `theme-init.js` (`data-nav`), no una `@media` duplicada.**
  - **Alternativa descartada:** duplicar unas 25 reglas en `@media (601–850)` y `[data-sidebar=collapsed]`.
  - **Consecuencia:** el layout depende de JS, igual que el resto del visor.
- **ADR-004-4. El menú «…» se muestra en línea en la barra lateral sin cambiar `nav.js`.**
  - **Alternativa descartada:** sacar Actividad, Cerebro y Ajustes del menú. Rompe `nav.js` en el móvil y SPEC-001 CA-010.
  - **Consecuencia:** por encima de 600 px el contenedor conserva `role="menu"`, una semántica algo impropia para una lista siempre visible. Se acepta como limitación menor.
- **ADR-004-5. Cerebro mantiene el lienzo oscuro en el tema claro (P-2 por defecto).**
  - **Contexto:** los colores de dibujo de `brain.js` están pensados para un fondo oscuro.
  - **Alternativa:** el paso 8.
- **ADR-004-6. La campana pasa a la barra superior**, con las acciones de la maqueta. No hace falta tocar JS, porque `notify-ui.js` usa `parentElement`.

## 11. Riesgos y preguntas abiertas
**Confirmado (leído en el código)**
- El inventario de JS de §3.
- La CSP permite `<script src>` propios y estilos en línea.
- xterm es la 6.0.0.
- El visor sirve cualquier archivo de `viewer/`.

**Riesgos**
- **R-1. Alturas y scroll con la nueva retícula** (Consola, Biblioteca dividida, Cerebro). Se mitiga con la verificación de los pasos 2, 5 y 6.
- **R-2. SPEC-001 en el móvil** con el botón de tema añadido. El paso 3 tiene una condición de parada y una alternativa.
- **R-3. La barra superior a 1024 px**, o con el panel «Agentes» acoplado a 1400 px o más, puede pasar a dos filas (se permite el ajuste de línea). CA-008 solo exige 48 px de alto con 1300 px y el panel cerrado.
- **R-4. Contraste.** El atenuado `#777b83` no llega a AA en texto de 12 px (4.25:1 sobre blanco y 3.9:1 sobre `#f4f5f7`). Lo pidió el usuario y se registra como limitación aceptada.
- **R-5. Colores en JS** (`KIND_COLORS` y `hsl` de los puntos). Son legibles en los dos temas como puntos, pero no se usan como texto.
- **R-6. La ventana de escritorio** (`desktop/tray.py`, Chromium `--app`) tiene su propio perfil, así que su preferencia de tema es independiente de la del navegador.

**Preguntas para el usuario (no bloqueantes)**
- **P-1.** Tema por defecto si no hay nada guardado: ¿**Sistema** (recomendado) u **Oscuro** (todo el mundo ve lo de hoy hasta que elija)?
- **P-2.** Cerebro en el tema claro: ¿lienzo **oscuro** como escenario (recomendado, sin coste) o lienzo **claro** (paso 8, unos 30 minutos más)?

## Handoff a software-developer
- **Diseño:** PLAN-004 v1 sobre SPEC-004.
- **Pasos:** del 1 al 7, cada uno con su lista cerrada de archivos (§8).
- **Criterios:** CA-001 a CA-016 de SPEC-004 y SPEC-001 CA-001 a CA-006 y CA-008 a CA-013 hasta 600 px.
- **Desviaciones permitidas sin preguntar:**
  - valores de tamaño y espaciado dentro de un ±2 px de la maqueta;
  - tokens nuevos con el valor oscuro actual cuando falte uno;
  - nombres de clase nuevos con el prefijo `side-` o `view-`.
- **Hay que parar** ante cualquier cambio de JS fuera de `nav.js`, `shell.js`, `theme-init.js` y `console.js`, o si cambia algún id o `data-*` del inventario, o si hay que tocar `bin/`, `lib/` o la CSP.
