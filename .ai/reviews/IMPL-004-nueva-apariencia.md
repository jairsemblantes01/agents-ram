# Implementation Report — IMPL-004 Nueva apariencia del visor

> Hecho por: software-developer · grok-4.7-high · Cursor · 2026-12-15
> Hecho por: software-developer · grok-4.7-high · Cursor · 2026-12-15 · ronda paso 2
> Hecho por: software-developer · grok-4.7-high · Cursor · 2026-12-15 · ronda paso 4

## 1. Task
PLAN-004 paso 1 (Tokens, tema e inicialización) sobre SPEC-004. Rama `feat/nueva-apariencia`. Sin commit. P-1 = Sistema. P-2 = lienzo de Cerebro oscuro en los dos temas (no hay paso 8).

## 2. Summary
Los colores de `style.css` y `agents-live.css` salen de bloques `/* @tokens */`. El tema oscuro conserva los valores de hoy. El claro usa la paleta de la maqueta. `viewer/theme-init.js` aplica `data-theme` y `data-nav` antes del primer pintado, con preferencia por defecto `system`. En el tema oscuro, las 16 capturas (8 vistas × 1300 y 390) quedan idénticas píxel a píxel a la línea base tomada antes del cambio.

## 3. Files changed
- `viewer/style.css`: bloque de tokens (oscuro, claro y ámbito `.brain-wrap` en claro) y sustitución de literales por `var(--…)`. La maquetación no cambia.
- `viewer/agents-live.css`: tokens `--m-*`, `--ag-*`, `--ag-on-ok` y `--ag-panel-bg`; el panel y la sombra usan esas variables.
- `viewer/theme-init.js` (nuevo, 2047 bytes): lee `agents-ram.theme` y `agents-ram.sidebar`, expone `window.agentsTheme` y `window.agentsNav`, escucha `prefers-color-scheme` y los anchos 601–850 / ≥851.
- `viewer/index.html`: `<script src="/theme-init.js">` como primer script del `<head>`, antes de las hojas de estilo.
- `test/viewer-ui.test.js` (nuevo): CA-001 y CA-005.
- `.ai/reviews/IMPL-004-nueva-apariencia.md`: este informe.

No se tocó `bin/`, `lib/`, `hub/`, la CSP ni el visor del puerto 4317.

## 4. Technical decisions
Dentro de lo que el plan permite sin preguntar (token nuevo con el valor oscuro actual cuando el literal no coincide con uno de §5.2):

- `--glass-detail` = `rgba(23,26,33,.97)` en los dos temas. El plan define `--glass` a `.96`; el detalle de Cerebro usa `.97`. Unificarlo habría cambiado píxeles.
- Sombras que no son `0 12px 32px rgba(0,0,0,.4)`:
  - `--shadow-suggest`: `0 10px 30px rgba(0,0,0,.35)`
  - `--shadow-toast`: `0 8px 24px rgba(0,0,0,.35)`
  - `--shadow-bell`: `0 12px 32px rgba(0,0,0,.45)`
  En claro, el color es el de la maqueta `rgba(22,25,30,.18)` y se conservan el desplazamiento y el desenfoque de hoy. `--shadow-pop` solo sustituye las sombras que ya eran `0 12px 32px rgba(0,0,0,.4)`.
- En `:root[data-theme="light"] .brain-wrap` se repiten, además de la lista del plan, `--link`, `--focus`, `--primary-bg`, `--primary-fg`, `--on-accent` y `--chart-track` con los valores oscuros. Así el HUD del lienzo no hereda el tema claro (P-2).
- `color: var(--accent)` de texto y enlaces pasa a `var(--link)`. El foco (`outline` y `border-color` en `:focus`) pasa a `var(--focus)`. `.primary` y `.brain-refresh` usan `--primary-bg` / `--primary-fg`. En oscuro esos tokens resuelven al mismo color que antes; las capturas lo confirman.
- El icono del título del panel Agentes sigue en `color: var(--accent)`. No es un enlace.

## Paso 1. Tokens, tema e inicialización

### Archivos
Los de la sección 3, salvo este informe.

### Cambios
1. Línea base oscura, antes de editar, a 1300×850 y 390×900, 8 vistas.
2. Bloques `@tokens` según PLAN-004 §5.2, con el ámbito oscuro de `.brain-wrap` y los `--term-*`.
3. Literales sustituidos. `hsl(var(--h) …)` se queda; la luminosidad pasa a `--chip-l-text`, `--chip-l-line` y `--chip-l-bg`.
4. `theme-init.js` con `DEFAULT = 'system'`, `data-nav` y `agentsNav`. El CSS todavía no usa `data-nav`.
5. Prueba estática CA-001 y CA-005.

### Pruebas
Comparación de píxeles (PIL `ImageChops`), 16 pares, **0 píxeles distintos** en todos:

| Vista | 1300×850 | 390×900 |
|---|---|---|
| Proyectos, Biblioteca, Equipos, Información, Mi cuenta, Actividad, Cerebro, Ajustes | 0 | 0 |

Una segunda toma de la línea base a 1300, sin cambiar código, también dio 0. El método no introduce ruido.

CDP contra `http://127.0.0.1:4391` (18 comprobaciones, todas PASS):

- CA-002 claro: `data-theme=light`, fondo del `body` `rgb(244, 245, 247)`, `color-scheme: light`.
- CA-002 oscuro: `data-theme=dark`, fondo `rgb(15, 17, 21)`, `color-scheme: dark`.
- CA-003: con `system`, `Emulation.setEmulatedMedia` pasa a claro y vuelve a oscuro **sin recargar**. `agentsTheme.resolved()` sigue igual.
- Valor inválido en `localStorage` equivale a Sistema (RN-004).
- `data-nav=rail` a 768 px y, a 1300, solo si `agents-ram.sidebar=collapsed`. Se recuerda tras recargar. `setCollapsed(false)` lo quita.
- P-2: en claro, el gradiente de `.brain-wrap` es `radial-gradient(rgb(20, 26, 42) 0%, rgb(15, 17, 21) 70%)`.

`npm test` (184 pruebas):

- Primera pasada, con el entorno de la delegación (`AGENTS_RAM_RUN_KEY` definido): **177 pass, 7 fail**. Los 7 fallos son `test/agent-runs.test.js` y `test/opencode-live.test.js`: la sesión hija hereda la clave de la delegación. No tocan el visor.
- Segunda pasada, sin `AGENTS_RAM_RUN_KEY`, `AGENTS_RAM_DELEGATED_FROM` ni `AGENTS_RAM_DELEGATE_DEPTH`: **183 pass, 1 fail**. El fallo es `CR-003` de `test/console.test.js` («Tiempo agotado: ayudante terminado», 6729 ms). En la primera pasada esa prueba pasó. Repetida sola: **pass** en 1106 ms. Es un plazo del ayudante pty, ajeno a este paso.
- CA-001 y CA-005: pass en las dos pasadas. La prueba de CSP del visor (`test/console-viewer.test.js`) también pasó.

### Capturas
Directorio: `/tmp/claude-1000/s/903856210151/scratchpad/grok/capturas/`

- `antes/`: línea base, 8 vistas × 1300 y 390.
- `despues-oscuro/`: lo mismo con `agents-ram.theme=dark` tras el cambio.
- `claro/proyectos-1300-claro.png` y `claro/cerebro-1300-claro.png`.
- `claro/comprobaciones.json`: las 18 comprobaciones CDP.

Visor de prueba: `AGENTS_RAM_DB_DIR` en `/tmp/claude-1000/s/903856210151/scratchpad/grok/db-T2Gg` (borrado al terminar), puerto 4391. Chrome headless en el puerto 9333. El visor del puerto 4317 siguió en marcha y no se tocó. Al terminar no quedan el visor de prueba ni Chrome.

### Desviaciones
Las de la sección 4. Ninguna cambia el aspecto oscuro medido.

## 5. Tests executed
- Comparación de PNG: **PASSED** (0 píxeles en 16 pares).
- CDP CA-002, CA-003, RN-004, `data-nav`, P-2: **PASSED** (18/18).
- `npm test` limpio de variables de delegación: **183 pass, 1 fail** (CR-003, plazo del pty).
- Reintento aislado de CR-003: **PASSED**.
- `npm test` con `AGENTS_RAM_RUN_KEY` del proceso de delegación: **FAILED** (7), causa ambiental, no este diff.

## 6. Acceptance criteria
| Criterio | Estado |
|---|---|
| CA-001 | Cumplido. `theme-init.js` es el primer `<script>` del head y va antes del primer stylesheet. No hay `<script>` sin `src` ni atributos `on*`. CSP existente en verde. |
| CA-002 | Cumplido por CDP. |
| CA-003 | Cumplido por CDP, sin recargar. |
| CA-004 | Pendiente. El botón llega en el paso 3. `agentsTheme.set` ya existe. |
| CA-005 | Cumplido. La prueba estática no encuentra `#hex`, `rgb()`, `rgba()` ni `hsl()` con tono numérico fuera de `@tokens`. |
| CA-006 | Cumplido. Los tokens heredados del oscuro son los de RN-001 y las capturas oscuras no cambian. |
| CA-007 … CA-014 | Pendientes de los pasos 2 a 7. El fondo claro del `body` ya es el de CA-002. |
| CA-015 | Cumplido en lo que cubre este paso. El único fallo de la pasada limpia es CR-003, intermitente y ajeno; pasó en la otra pasada completa y al repetirlo solo. |
| CA-016 | Pendiente del paso 7. Este paso no añade la palabra «simbiosis». |

## 7. Risks and limitations
- El CSS de `data-nav` llega en el paso 3. El atributo ya se escribe.
- En claro, las sombras `--shadow-suggest`, `--shadow-toast` y `--shadow-bell` aún no son la sombra única de la maqueta. El paso 6 puede unificarlas a `--shadow-pop` cuando se retoquen menús y avisos.
- `#777b83` sigue siendo la limitación de contraste aceptada (RNF-002). Aún no se aplica a la interfaz: el texto atenuado visible sigue siendo el oscuro hasta que el usuario elija el tema claro y los pasos 5 y 6 usen `--muted`.
- `theme-init.js` ocupa 2047 bytes (el tope del plan es menos de 2 KB). El `catch` de `localStorage` va vacío a propósito: si falla, se usa el valor por defecto y no se lanza error.
- No se escribió la memoria compartida: esta delegación prohíbe las herramientas MCP.

## 8. Handoff
Pasos 1 y 2 listos para `CODE_REVIEWER` y `SOFTWARE_QA`. Los pasos 3 a 7 no están hechos. No hay commit.

## Estado
IMPLEMENTED

## Paso 2. Estructura de escritorio: barra lateral y barra superior

### Archivos
- `viewer/index.html`: `.brand` pasa a ser el primer hijo de `nav.tabs` (`h1` → `span.brand-name`). El `header` empieza por `h1#view-title`. `#bell-btn` queda entre `#sync-all` y `.user-menu`. Cada `.tab` envuelve el texto en `span.tab-label` y lleva `title` (Información y Mi cuenta conservan el suyo). Se añade `.side-spacer`. No hay `.side-foot`.
- `viewer/style.css`: retícula de `body` desde 601 px (`--side-w: 228px`), barra superior de 48 px, alturas `100%` / `min-height: 0` en Cerebro y Biblioteca, consola flexible (`min-height: 320px`, sin `calc(100vh - …)`). El CSS de SPEC-001 pasa de `max-width: 1023px` a `max-width: 600px`. Se elimina el bloque `body:has(> .view…)`.
- `viewer/nav.js`: al pulsar un `.tab`, escribe `#view-title` con el texto de `.tab-label`. El menú «…» no cambia.
- `test/viewer-ui.test.js`: inventario CA-012 (PLAN-004 §3) más `#view-title`, `.side-spacer`, `.brand-name` y `.tab-label`.

No se tocó `viewer/console.js`, `viewer/agents-live.css`, `viewer/notify-ui.js`, el puerto 4392 ni el visor del 4317.

### Desviaciones
- `--side-w` no baja a 58 px con `data-nav="rail"`. El carril de iconos, las etiquetas ocultas y `.side-foot` son el paso 3. A 768 px el atributo ya vale `rail` y la barra sigue midiendo 228 px; `scrollWidth` sigue igual a `innerWidth`.
- Por encima de 600 px, `.lib-main` es una columna flex y `#tag-editor` pierde el `max-width: 980px` para que la consola llene el alto de la vista. Hasta 600 px el editor conserva ese máximo.
- La barra superior solo se fija a 48 px (controles y botones más bajos, sin salto de línea) desde 601 px. Hasta 600 px la cabecera sigue pudiendo partirse, como antes.

### Pruebas
`env -u AGENTS_RAM_RUN_KEY -u AGENTS_RAM_DELEGATE_DEPTH -u AGENTS_RAM_DELEGATED_FROM npm test`

```
# tests 185
# pass 185
# fail 0
# duration_ms 17460.610195
```

CDP contra `http://127.0.0.1:4391` (Chrome headless, puerto 9333, tema `dark`). CA-008 a 1300×850, las 8 vistas: `nav.tabs` 228×850, `header` 48 px, `#view-title` con el nombre de la vista, `scrollWidth` 1300. Cada `.view` sigue siendo hijo directo de `body`.

A 390×900: `scrollWidth` 390 (SPEC-001 CA-001). Los 8 `.tab`, `#bell-btn` y `#more-btn` activan su vista o su panel (CA-004). El menú «…» queda en x=198…378 dentro de 0…390 y sus tres ítems se pueden pulsar (CA-005).

Campana: el panel cuelga de `header` sin cambiar `notify-ui.js`. A 1300, rectángulo x=872 y=53, 420×101, dentro de la ventana. A 390, x=20…378, y=160…216, dentro de la ventana.

Agentes, panel abierto de verdad (`agents-panel-open=1`, no un segundo clic que lo cierra): a 1300 el panel empieza en y=48, justo bajo la barra, y no cubre el título. A 1500, `top: 0`, x=850…1500, la cabecera termina en x=850 (padding-right 650 px) y mide 48 px. No hizo falta tocar `agents-live.css`.

Consola del proyecto `paso2` (carpeta en el directorio temporal): panel 611 px de alto sobre una vista de 802 px; `.console-term` 532 px. `scrollWidth` 1300.

### Capturas
`/tmp/claude-1000/s/903856210151/scratchpad/grok/capturas/paso2-oscuro/`

Matriz oscura: `proyectos`, `biblioteca`, `equipos`, `informacion`, `mi-cuenta`, `actividad`, `cerebro`, `ajustes` a 1300 y 390, más `proyectos-768.png`. Estados: `campana-1300.png`, `campana-390.png`, `agentes-1300.png`, `agentes-1500.png`, `consola-1300.png`, `mas-390.png`. Medidas en `medidas.json` (el JSON de agentes a 1500 es el del primer intento, con el panel cerrado por un doble toggle; la medida válida está en esta sección).

### Criterios de este paso
| Criterio | Estado |
|---|---|
| CA-008 | Cumplido a 1300×850 en las 8 vistas. |
| CA-012 (inventario estático) | Cumplido. La prueba `CA-012` pasa. El recorrido visual de las 8 vistas también. El menú de usuario y el teclado del «…» a 390 no se recorrieron aparte del menú abierto dentro de la ventana. |
| SPEC-001 CA-001, CA-004, CA-005 a 390 | Cumplidos. |
| Campana, Agentes, Consola | Cumplidos, con las medidas de arriba. |

### Estado del paso
IMPLEMENTED

## Paso 4. Consola acorde al tema

> Hecho por: software-developer · grok-4.7-high · Cursor · 2026-12-15

### Archivos
Solo `viewer/console.js`. `theme()` lee `--term-bg`, `--term-fg`, `--term-cursor` y `--term-sel`. En `data-theme="light"` añade la paleta ANSI de PLAN-004 §5.7. En oscuro no envía paleta. `agents-ram:theme` reasigna `term.options.theme` en las consolas ya abiertas. No se recrea la terminal ni se toca el WebSocket.

### Cambios
`theme()` deja de usar `--bg`, `--text` y `--accent`. El fondo, el texto, el cursor y la selección salen de los tokens `--term-*` del paso 1. La paleta clara es la del plan (`black #25272b` … `brightWhite #4a4d53`). Al volver a oscuro el objeto no lleva claves ANSI: xterm 6.0.0 restaura sus colores por defecto y repinta.

### Pruebas
`env -u AGENTS_RAM_RUN_KEY -u AGENTS_RAM_DELEGATE_DEPTH npm test` (árbol actual, con la prueba CA-012 del paso 2):

```
# tests 185
# pass 185
# fail 0
# duration_ms 20633.935602
```

Incluye `test/console-viewer.test.js` (CSP y consola). Una pasada anterior, antes de esa prueba nueva, fue 184/184.

CDP contra `http://127.0.0.1:4392` (Chrome headless, puerto 9334, no 9333). Proyecto `p4demo` con carpeta en el directorio temporal. Consola abierta en oscuro, luego `agentsTheme.set('light')` sin reabrirla.

| Comprobación | Resultado |
|---|---|
| Misma instancia de xterm | sí |
| Fondo oscuro | `#0f1115`, sin claves ANSI |
| Fondo tras `set('light')` | `#ffffff` |
| ANSI claro en `options.theme` | los 16 hex del plan |
| Contraste 3:1 de los ANSI 1–6 y 9–14 sobre `#ffffff` | el más bajo es brightCyan 4.03; el más alto, blue 6.09 |
| Vuelta a oscuro | `background` `#0f1115`, `red` ausente |

Headless usó el renderizador DOM de xterm (`xterm-dom-renderer-owner`), no canvas, así que no hubo píxeles de lienzo que leer. Los spans de la salida `printf` sí repintaron. En claro, `31 red` es `rgb(196, 49, 75)` (`#c4314b`) y el resto de la paleta coincide igual. Tras `set('dark')`, los mismos spans pasan a los colores por defecto de xterm (`31 red` = `rgb(204, 0, 0)`). `options.theme = …` repinta. No se recreó la terminal.

PIL sobre los recortes: el fondo oscuro es `(15, 17, 21)` y el claro `(255, 255, 255)`.

### Capturas
`/tmp/claude-1000/s/903856210151/scratchpad/grok/capturas/`

- `paso4-terminal-oscuro.png`, `paso4-terminal-claro.png`
- `paso4-consola-ansi-oscuro.png`, `paso4-consola-ansi-claro.png`
- `paso4-comprobaciones.json`, `paso4-colores.json`, `paso4-repaint.json`, `paso4-frame.json`

El recorte de la terminal muestra el cambio de fondo. Varias tomas encuadraron el eco del `printf` y no las cuatro filas de color, porque el viewport de headless dejaba esa salida en el borde. Los colores de esas filas están en `paso4-colores.json` (estilo computado, antes y después del cambio).

Visor de prueba: puerto 4392, base en `/tmp/claude-1000/s/903856210151/scratchpad/grok/p4/db` (borrada al parar). El visor del puerto 4317 siguió en marcha. Al terminar no quedan el visor de prueba ni Chrome.

### Desviaciones
Ninguna respecto de §5.7. No se escribió la memoria compartida: esta delegación no usa las herramientas MCP.

### Criterios de este paso
| Criterio | Estado |
|---|---|
| CA-013 | Cumplido. El fondo pasa a claro en la misma terminal. El contraste de los ANSI 1–6 y 9–14 sobre blanco es ≥ 4.03. |
| CA-015 | Cumplido en esta pasada: 185/185. |

### Estado del paso
IMPLEMENTED

## Paso 3. Barra de iconos, Contraer, selector de tema y móvil

> Hecho por: software-developer · grok-4.7-high · Cursor · 2026-12-15

### Archivos
- `viewer/index.html`: `.side-foot` con `#theme-btn` y `#collapse-btn` al final de `nav.tabs`. `<script src="/shell.js">` va justo antes de `nav.js`. Ya estaba en el árbol al retomar el paso; el marcado coincide con §5.4 y no hizo falta tocarlo.
- `viewer/shell.js` (nuevo): cicla Sistema → Claro → Oscuro, pinta icono, etiqueta, `title`, `aria-label` y `aria-pressed`, y escucha `agents-ram:theme` y `agents-ram:nav`. Ya estaba; coincide con §5.7.
- `viewer/theme-init.js`: `agentsNav` (`collapsed`, `setCollapsed`, `data-nav`, anchos 601–850 y ≥851) ya estaba completo. No se editó.
- `viewer/icons.svg`: `sun`, `moon`, `sun-moon`, `panel-left-close` y `panel-left-open` (Lucide v0.460.0). Ya estaban.
- `viewer/style.css`: carril `[data-nav="rail"]` solo dentro de `@media (min-width: 601px)`, pie de 24 px, «Contraer» oculto hasta 850 px, y la barra horizontal hasta 600 px (ítem de 32 px, radio 5 px, activo con `--active-bg` y subrayado). El borrador cortado se ajustó a la maqueta: separación del pie 7 px, lista `padding: 12px 9px` y `gap: 4px`, icono-texto 10 px, carril `padding: 12px 7px`, `#theme-btn` móvil en flex de 32 px con el texto oculto solo de forma visual, y `min-width: 0` en la barra para que el carril no ensanche la página.

No se tocó `viewer/nav.js`, `viewer/console.js`, `bin/`, `lib/`, `hub/` ni la CSP. No hay commit.

### Cambios
La barra de 601 a 850 px, y por encima de 850 px si `agents-ram.sidebar` es `collapsed`, mide 58 px. Las etiquetas y el nombre de la marca quedan en el árbol de accesibilidad (`position: absolute`, 1×1, sin `display: none`). «Contraer» pone `aria-pressed`, guarda la preferencia y, tras recargar, sigue contraída; «Expandir» la devuelve a 228 px. El selector recorre Sistema, Claro y Oscuro, guarda `agents-ram.theme`, cambia el fondo al momento y emite `agents-ram:theme`. En Sistema el botón sigue diciendo «Tema: Sistema» cuando cambia `prefers-color-scheme`. Hasta 600 px `data-nav` no se aplica: la barra es horizontal, el título de la vista no se ve y solo queda el icono de tema.

### Pruebas
`env -u AGENTS_RAM_RUN_KEY -u AGENTS_RAM_DELEGATE_DEPTH -u AGENTS_RAM_DELEGATED_FROM npm test`

```
# tests 185
# pass 185
# fail 0
# duration_ms 17933.975659
```

CDP contra `http://127.0.0.1:4393` (Chrome headless 155, puerto 9335). Última pasada: **135/135 PASS**.

| Comprobación | Resultado |
|---|---|
| CA-004 | Sistema → Claro → Oscuro → Sistema. `localStorage`, `aria-label`, icono y evento coinciden. Nombre accesible «Tema: Claro» tras el último clic. Fondo claro `rgb(244, 245, 247)`, oscuro `rgb(15, 17, 21)`. |
| CA-009 a 768 | Barra 58 px, `data-nav=rail`, `scrollWidth` 768. Etiquetas de 1 px y no `display: none`. Nombres: Proyectos, Biblioteca, Equipos, Actividad, Cerebro, Ajustes, Tema: Oscuro. «Contraer» oculto. En claro el fondo de la barra es `rgb(241, 242, 244)`. |
| CA-010 a 1300 | Expandida 228 px. Tras «Contraer», 58 px, `aria-pressed=true`, etiqueta «Expandir». Tras recargar sigue igual. «Expandir» vuelve a 228 px y quita `data-nav`. |
| CA-011 / SPEC-001 | A 320 y 390, temas oscuro y claro: `scrollWidth` igual al ancho en los tres roles y en las 8 vistas. Menú «…» dentro de la ventana (a 320, x=92…272). Campana con «99+» (25.8×16) sin desborde. Enter, Espacio y Escape del «…» conservan `aria-expanded`. Cabecera dentro del ancho. |
| Nombres en el carril | `Accessibility.getPartialAXTree`: cada `.tab` visible conserva su nombre. |
| SPEC-001 CA-008 | Desde `#vault-tab`, Tab va a Mi cuenta, «…» y Tema. Los cuatro quedan enteros en pantalla (a 390 claro, Tema en x=346…378). La campana no está en ese tramo: vive en la cabecera (ADR-004-1). |
| Cortes | 600 px: fila, sin `data-nav`, sin «Contraer». 601 px: carril de 58 px. 900 px expandida: 228 px y «Contraer» visible. |

`#source-select` sale con `display: none` en el visor vacío: `app.js` lo oculta si hay menos de dos clientes. El resto de la cabecera cabe y se puede usar.

### Capturas
`/tmp/paso3-agents-ram/shots/`

`1300-oscuro-expandida.png`, `1300-oscuro-contraida.png`, `1300-claro-tras-ciclo.png`, `768-oscuro-rail.png`, `768-claro-rail.png`, `320-dark.png`, `320-light.png`, `390-dark.png`, `390-light.png`. El orden de foco está en `focus-*.json`.

Visor de prueba en el puerto 4393, base en `/tmp/paso3-agents-ram/db` (borrada al parar). Chrome en el 9335. El visor del puerto 4317 no se usó. Al terminar no quedan ni el visor de prueba ni Chrome.

### Desviaciones
- El borrador dejaba el pie y la lista a más de 2 px de la maqueta. Quedaron en los valores de la maqueta (pie `gap: 7px`, lista `12px 9px`).
- SPEC-001 CA-008 pide, desde Información, el orden Mi cuenta → campana → «…». El orden medido es Mi cuenta → «…» → Tema. La campana está en la cabecera, antes que la navegación, como fija ADR-004-1. El botón de tema queda después de «…» y no recorta el foco. La alternativa de meter el tema en el menú «…» no devolvería la campana a ese hueco, así que no se aplica la parada.
- No se escribió la memoria compartida: esta delegación no usa las herramientas MCP.

### Criterios de este paso
| Criterio | Estado |
|---|---|
| CA-004 | Cumplido. |
| CA-009 | Cumplido a 768 en los dos temas. |
| CA-010 | Cumplido, incluida la recarga. |
| CA-011 | Cumplido a 320 y 390 en los dos temas, con la salvedad de orden de CA-008 anotada arriba. El foco enfocado no queda cortado. |
| CA-015 | Cumplido en esta pasada: 185/185. |

### Estado del paso
IMPLEMENTED

## Paso 5. Componentes A

> Hecho por: software-developer · grok-4.7-high · Cursor · 2026-12-15

### Archivos
- `viewer/style.css`: desde el inicio hasta «Proyectos: rutas navegables y explorador» incluida. No se editó lo que empieza en «Navegación».

### Cambios
`body` queda a 12 px con la pila Inter del plan. La lectura (`.item`, `.md`, `.lib-preview`, `#lib-content`, `.proj-doc`) queda a 13 px. Las tarjetas de esta zona (`.item`, `.tag-roots li`, `.lib-drop`, `.lib-upload`, `.lib-up-row`, `.proj-sug`, `.proj-row`, `.proj-x-list li`) usan `--panel`, borde de 1 px `--border` y radio de 6 u 8 px. `.lib-editor-head` tiene `min-height: 34px`, fondo `--soft` y borde `--line2`.

Los botones de Biblioteca y de `.team-page` miden 28 px, radio 5 px, borde `--border` y fondo `--panel`. `.primary` sigue en `--primary-bg` / `--primary-fg`. `.danger` usa `--danger-text`. Deshabilitado: opacidad .65. `:focus-visible` dibuja un contorno de 2 px `--focus`, también en los campos que ponían `outline: none` en `:focus`.

Los campos (`select`, `input[type=search]`, subida, filtro de sugerencias y alta de carpeta) usan `--input-bg`, radio 5 px, alto 28 px y, al foco, borde `--focus`. Heredan la pila de `body`. `.tag-suggest` usa radio 6 px y `--shadow-pop`. `.lib-overlay` usa el velo `--scrim`, borde `--danger` y radio 6 px.

`.lib-modes` queda segmentado a 30 px: fondo `--seg-bg`, seleccionado `--seg-on` (en claro, `rgb(229, 231, 234)`; en oscuro, `rgb(23, 26, 33)`). La especificidad `.lib .lib-modes button.on` gana a la regla de acento que sigue más abajo, fuera de este paso.

### Pruebas
`env -u AGENTS_RAM_RUN_KEY -u AGENTS_RAM_DELEGATE_DEPTH -u AGENTS_RAM_DELEGATED_FROM npm test`

```
# tests 190
# pass 190
# fail 0
# duration_ms 17593.629716
```

CA-001, CA-005 y CA-012 pasan en esa corrida. El recuento sube respecto de las 185 de los pasos anteriores por pruebas que ya estaban en el árbol y que este paso no tocó.

Matriz CDP (Chrome headless, puerto 9336) contra `http://127.0.0.1:4395`, anchos 1300×850, 768×900 y 390×900, temas oscuro y claro. 60 capturas, 0 con `scrollWidth > innerWidth`. Estilo medido en claro a 1300: `body` 12 px Inter, `.item` / `.md` / `.lib-preview` 13 px, botón primario 28 px `rgb(23, 25, 29)`, campo `#proj-filter` 28 px Inter, segmento activo 30 px `--seg-on`.

Capturas: `/tmp/paso5-agents-ram/shots/` (`{1300|768|390}-{dark|light}-{actividad|proyectos-general|proyectos-explorador|proyectos-editor|biblioteca-lista|biblioteca-formato|biblioteca-dividida|biblioteca-codigo|biblioteca-subida|ajustes}.png` y `medidas.json`).

Visor de prueba en el puerto 4395, base en `/tmp/paso5-agents-ram/db`, borrada al parar. Fixture de carpetas en `~/.local/share/paso5-agents-ram-fixture`, borrado al parar. El visor del puerto 4317 no se usó. Al terminar no quedan ni el visor de prueba ni Chrome.

### Desviaciones
- El aviso `.lib-modes-hint` es hermano de los botones. `overflow: hidden` en el contenedor lo recortaría, así que el marco de 1 px y el radio de 6 px van en los botones (sombra interior). El aviso queda fuera, con puntos suspensivos, y se oculta desde 900 px como ya hacía.
- `.lib-drop` conserva el borde discontinuo: es la zona de soltar, no una tarjeta cerrada.
- `.lib-overlay` sigue el diálogo de §5.5 (velo, borde `--danger`, radio 6 px, texto 13 px).
- `#lib-name` y `#tag-name` siguen a 18 px y alto automático. Un alto fijo de 28 px recortaría el título. La cabecera usa `min-height: 34px` y crece con ese título.
- Enlaces y filas (`.proj-back`, `.proj-link`, `.proj-x-open`, `.crumb`, `.proj-chip`, `.doc-file`, `.lib-list button`, `.tag-suggest button`) quedan en `height: auto`.
- `.team-page button` comparte la regla de botones que vive en esta sección. El paso 6 puede afinar el resto de Equipos.
- La regla `.lib-modes button.on` del bloque de la bóveda (fuera de alcance) sigue en el archivo. No pinta el acento porque la regla de este paso es más específica.
- Parada del diagrama: no se dispara. `drawTree` mide `getBoundingClientRect` al dibujar, y las tarjetas de `agents-live.css` traen su propio tamaño (`flex: 0 0 236px` y `font-size` propios). Este paso no toca esa hoja. El fixture no tenía sesiones vivas, así que el árbol no se fotografió.
- No se escribió la memoria compartida: esta delegación no usa las herramientas MCP.

### Criterios de este paso
| Criterio | Estado |
|---|---|
| §5.5 en el tramo asignado | Cumplido, con las desviaciones de arriba. |
| `.lib-modes` segmentado | Cumplido. Activo en `--seg-on`, no en `--accent`. |
| `scrollWidth <= innerWidth` | Cumplido en las 60 capturas. |
| CA-005 | Cumplido: 190/190, sin literales nuevos. |
| CA-015 | Cumplido en esta pasada: 190/190. |

### Estado del paso
IMPLEMENTED
