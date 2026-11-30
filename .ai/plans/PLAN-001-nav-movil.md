# Diseño técnico: PLAN-001 Navegación móvil sin desbordamiento horizontal

## 1. Estado
Listo para implementación (READY_FOR_IMPLEMENTATION). Riesgo LOW. Hay un paso de medición obligatorio (paso 1) para confirmar la causa del desbordamiento a 768 px antes de aplicar su corrección.

## 2. Especificación de referencia
SPEC-001-nav-movil (READY_FOR_ARCHITECTURE, aprobada por el líder), con estas decisiones del líder: P-1 la cabecera no desborda; P-2 se mantienen las etiquetas de texto; P-3 se acepta desplazamiento horizontal interno de la lista de pestañas con la campana y el "…" fijos a la derecha; P-4 el contador no cambia.

## 3. Sistema actual (archivo:línea)
- `viewer/index.html:33-52` `<nav class="tabs">`. Sus hijos directos son 5 `button.tab` (`:34-38`; `#vault-tab` y `#account-tab` con `hidden`), `button#bell-btn.bell-btn` (`:39`, `hidden`) y `div.tabs-more` (`:40-51`), que contiene `#more-btn` y `#more-menu` (absoluto).
- `viewer/style.css:200`: `.tabs { display:flex; gap:4px; padding:10px 24px 0 }`, sin `flex-wrap` ni `overflow`. `:201-204`: `.tab`, sin `white-space` ni `flex-shrink`. `:556`: `.tabs { align-items:flex-end }`. `:557`: `.tabs-more { margin-left:auto; position:relative }`. `:567-571`: `.more-menu { position:absolute; right:0; top:calc(100% + 2px); min-width:180px }`. `:789`: `.bell-btn` (34x32, `margin-left:auto`). `:793`: `.bell-btn + .tabs-more { margin-left:0 }`. `:845`: `.bell-panel { position:absolute; top:48px; right:56px; width:min(420px, calc(100vw - 32px)) }`. `:852`: `.tabs { position:relative }` (bloque contenedor del panel de la campana).
- He confirmado que ninguna `@media` toca `.tabs`, `.tab`, `.bell-btn` ni `.tabs-more`. Las `@media` están en 308, 418, 505, 617, 638, 927 y 1023, y ninguna nombra esos selectores.
- JS que depende de la navegación:
  - `nav.js:5-8` usa ids y `menu.querySelectorAll('.more-item')`. `nav.js:22` y `:43` usan `document.querySelectorAll('.tab')` y `.tab[data-view="tags-view"]`.
  - `brain.js:333`, `library.js:528`, `vault.js:285`, `tags.js:1537` y `user-menu.js:24` usan `.tab` / `.tab[data-view=…]` a nivel de documento.
  - `vault.js:284` y `library-team.js:837` solo cambian `hidden` de `#vault-tab` y `#account-tab`. `library-team.js:911-912` usa `#team-tab`.
  - `notify-ui.js:26` hace `bell.parentElement.appendChild(panel)`, es decir, **depende de que `#bell-btn` sea hijo directo de `nav.tabs`**.
  - Ningún código usa `.tabs >`, `children[...]` ni hermanos sobre la barra.
  - En `test/` no hay pruebas del visor.

## 4. Causa raíz
**D-1, la barra (320/390 px).** La fila flex de `.tabs` no envuelve ni desborda internamente. El ancho intrínseco con admin conectado (5 pestañas, campana y "…", más el padding de 24+24) es unos 545 px, y ese exceso va al documento. La campana y el "…" se van a la derecha porque son los últimos hijos de la fila.

**D-2, a 768 px (+49 px, la barra mide 768/768).** No es la cabecera ni la barra:
- He medido el marcado estático con Chrome headless a 768 px, sin datos de la API: `document.scrollWidth = 768`, sin desbordamiento. El exceso depende de datos y sale del contenido de la vista Proyectos.
- Causa más probable, por lectura del CSS. La vista usa `.lib { grid-template-columns: 300px 1fr }` (`style.css:238`) y solo pasa a una columna a ≤760 px (`:308`). A 768 px, `.lib-main` dispone de 768-300-48 = 420 px de contenido.
- Cada fila de carpeta (`tags.js:515-545`) es `.proj-row` flex, con `.proj-side { flex-shrink:0 }` (`style.css:487`) y botones `white-space:nowrap` (`:488-489`): "N recuerdos", "Nombrar «x»" / "Añadir a «x»", "Otro nombre…" y "Ocultar".
- `.proj-row` solo se apila a ≤760 px (`style.css:505-508`). Entre 761 y unos 1000 px, un `.proj-side` de más de unos 396 px desborda `.lib-main`, que tiene `overflow:visible`, y eso amplía el `scrollWidth` del documento.
- Hay que confirmarlo midiendo (paso 1). Si el culpable es otro elemento, se aplica la condición de parada.

Nota de método: con `--window-size` Chrome headless no baja de unos 500 px de `innerWidth`. Al pedir 390 px he obtenido `innerWidth=500` y `scrollWidth=545`. Los 545 iguales a 320 y 390 px apuntan a este límite. Para medir hay que fijar el viewport con CDP `Emulation.setDeviceMetricsOverride` (o el `viewport` de puppeteer/playwright), y comprobar siempre que `innerWidth` sea el ancho pedido.

## 5. Clasificación de riesgo
**LOW.** Es solo CSS y marcado de presentación, más 6 líneas de JS opcionales y sin efecto en escritorio. No toca datos, API, autenticación, permisos ni dependencias, y se revierte con un `git revert`. El escritorio queda protegido por construcción (`display:contents` y reglas solo dentro de `@media (max-width:1023px)`) y lo verifica CA-007.

## 6. Diseño
### Enfoque elegido
Las 5 pestañas van dentro de un contenedor nuevo, `div.tabs-scroll`. La campana y `.tabs-more` siguen siendo hijos directos de `nav.tabs`, fuera del contenedor desplazable. Así:
- el menú "…" (que es absoluto) no queda recortado por ningún `overflow`;
- `notify-ui.js:26` sigue añadiendo el panel a `nav.tabs`;
- el selector `.bell-btn + .tabs-more` sigue funcionando.

Marcado exacto. En `viewer/index.html` se sustituyen las líneas 34-38 por lo mismo envuelto. El contenido de cada botón no cambia: mismos atributos, ids, `data-view`, `title`, `hidden` y clase `active`.
```html
  <nav class="tabs">
    <div class="tabs-scroll">
      <button class="tab active" data-view="tags-view">…Proyectos</button>
      <button class="tab" data-view="library-view">…Biblioteca</button>
      <button class="tab" data-view="team-view" id="team-tab">…Equipos</button>
      <button class="tab" data-view="vault-view" id="vault-tab" hidden title="…">…Información</button>
      <button class="tab" data-view="account-view" id="account-tab" hidden title="…">…Mi cuenta</button>
    </div>
    <button id="bell-btn" …>…</button>          <!-- sin cambios, hijo directo de nav -->
    <div class="tabs-more">…</div>              <!-- sin cambios, hijo directo de nav -->
  </nav>
```
El contenedor es un `div` sin rol ni atributos ARIA. No hace falta `tabindex`: los botones ya son enfocables y el navegador desplaza el contenedor al foco.

CSS: se añade un bloque nuevo al final de `viewer/style.css`. No se modifica ninguna regla existente.
```css
/* Navegación en pantallas estrechas (SPEC-001). En escritorio el contenedor
   no existe a efectos de maquetación: las pestañas siguen siendo hijas flex de .tabs. */
.tabs-scroll { display: contents; }
@media (max-width: 1023px) {
  .tabs-scroll {
    display: flex; gap: 4px; align-items: flex-end;
    flex: 1 1 auto; min-width: 0;
    overflow-x: auto; overflow-y: hidden;
    scrollbar-width: thin; overscroll-behavior-x: contain;
  }
  .tabs-scroll .tab { flex: 0 0 auto; white-space: nowrap; }
  .tabs-scroll .tab:focus-visible { outline-offset: -2px; }
  .bell-btn, .tabs-more { flex: 0 0 auto; }
  .bell-panel { right: 12px; }
}
@media (max-width: 480px) {
  .tabs { padding-left: 12px; padding-right: 12px; }
}
```
Razones:
- `display:contents` a ≥1024 px hace que la caja del contenedor no exista. Las pestañas se maquetan como hoy (gap 4 px, `align-items:flex-end` y el `margin-left:auto` de campana y "…"), así que la geometría de escritorio no cambia (RN-003, CA-007).
- `min-width:0` y `flex:1 1 auto` hacen que la lista ocupe solo el hueco que dejan la campana y el "…". Lo que no cabe se desplaza dentro del contenedor (RN-006, P-3).
- El `margin-left:auto` de `.bell-btn` / `.tabs-more` vale 0 cuando la lista crece, de modo que quedan pegados a la derecha.
- `nowrap` evita que "Mi cuenta" se parta en dos líneas (P-2).
- `.bell-panel { right:12px }`: hoy, a 320 px, `right:56px` con ancho `100vw-32px` deja el panel 24 px fuera por la izquierda. Con 12 px cabe entero. Su bloque contenedor sigue siendo `nav.tabs` (`:852`).
- `#more-menu` (`right:0` respecto a `.tabs-more`, min 180 px) a 320 px y con padding de 12 px ocupa 128..308 px, dentro de `0..innerWidth` (CA-005).
- El contador (`.bell-count`) no se toca (P-4). Queda dentro de la campana, que no está en el contenedor recortado.

**Corrección D-2 (condicionada al paso 1).** Si la medición confirma `.proj-row` / `.proj-side`, se amplía el umbral de la regla existente `style.css:505` de `max-width: 760px` a `max-width: 1023px`. Las filas se apilan como ya hacen en móvil y el cambio solo afecta a 761-1023 px. Es una edición de una línea, sin selectores nuevos.

**JS, `viewer/nav.js` (mantener visible la pestaña activa, CA-011 y CA-004).** Cuando una pestaña se activa por código, como `user-menu.js:24` con `go('account-view')`, puede quedar fuera de la zona visible del contenedor. Se añade dentro del IIFE y se llama desde el manejador de `nav.js:22`, para las pestañas que no son del menú:
```js
const strip = document.querySelector('.tabs-scroll');
function reveal(tab) {
  if (!strip || !strip.contains(tab) || strip.scrollWidth <= strip.clientWidth) return;
  const s = strip.getBoundingClientRect(), r = tab.getBoundingClientRect();
  if (r.left < s.left) strip.scrollLeft -= s.left - r.left;
  else if (r.right > s.right) strip.scrollLeft += r.right - s.right;
}
// en el handler existente: if (!inMenu) reveal(tab);
```
No se usa `scrollIntoView` a propósito: desplazaría la página en vertical en escritorio cuando se navega desde el menú de usuario con la página desplazada. En escritorio (`display:contents`) `scrollWidth` y `clientWidth` valen 0, así que la función no hace nada.

### Alternativas descartadas
- **`flex-wrap: wrap` en `.tabs`**: la barra pasa a 2-3 filas y la campana y el "…" saltan de línea. P-3 pide que queden fijos a la derecha.
- **`overflow-x:auto` en el propio `nav.tabs`**: recortaría `#more-menu` y `.bell-panel`, que son absolutos y descendientes. Contradice P-3.
- **Mover pestañas al menú "…" por JS (priority+)**: mucho más complejo y toca la lógica de visibilidad (RN-004).
- **Solo iconos en móvil**: rechazado por P-2.
- **`.lib { grid-template-columns: 300px minmax(0,1fr) }` para D-2**: no resuelve nada, porque el desbordamiento lo hace el contenido de `.lib-main`, no la pista.

## 7. Datos y migraciones
No aplica. Rollback: revertir el commit.

## 8. Seguridad
Sin impacto: no cambian autenticación, autorización, exposición de datos ni entradas. Se mantienen los atributos ARIA (CA-010).

## 9. Impacto en JS existente (comprobado)
| Código | Dependencia | Resultado |
|---|---|---|
| `nav.js:5-8,22,43` | ids, `.more-item`, `.tab` a nivel de documento | Sin cambio funcional, más `reveal` |
| `brain.js:333`, `library.js:528`, `vault.js:285`, `tags.js:1537`, `user-menu.js:24` | `document.querySelectorAll('.tab')` / `.tab[data-view]` | Siguen encontrando las 5 pestañas y los 3 ítems |
| `vault.js:284`, `library-team.js:837` | `hidden` por id | Sin cambio |
| `library-team.js:911-912` | `#team-tab` | Sin cambio |
| `notify-ui.js:26` | `bell.parentElement` es `nav.tabs` | Se mantiene, porque la campana no se envuelve |
| CSS `.bell-btn + .tabs-more` (`:793`) | hermanos adyacentes | Se mantiene |

## 10. Plan de implementación (propietario: software-developer)
Alcance exacto de archivos: `viewer/index.html`, `viewer/style.css`, `viewer/nav.js`. No se toca ningún otro archivo.
1. **Medir D-2 (antes de editar)**. Sirve el visor real con datos (`npm run viewer`), con viewport de 768x900 fijado por CDP y la vista Proyectos. En consola: `[...document.querySelectorAll('body *')].filter(e=>e.getBoundingClientRect().right>innerWidth+0.5).map(e=>e.className)`. Anota el elemento más externo que desborda.
2. `viewer/index.html`: envolver las líneas 34-38 en `<div class="tabs-scroll">` (sección 6). Sin más cambios.
3. `viewer/style.css`: añadir al final el bloque de la sección 6.
4. `viewer/style.css:505`: cambiar `760px` por `1023px`, **solo si** el paso 1 señala `.proj-row`/`.proj-side`.
5. `viewer/nav.js`: añadir `reveal` y llamarla en el manejador existente.
6. Ejecutar `npm test` y las mediciones de la sección 11.

Desviaciones permitidas: ajustar valores de padding y espaciado dentro de `@media (max-width:1023px)` / `480px`, y ocultar la barra de desplazamiento si `thin` rompe la alineación del subrayado, siempre informando.

Condiciones de parada (consultar al arquitecto):
- El paso 1 señala un culpable distinto de `.proj-row`/`.proj-side`, o varios.
- Cualquier diferencia mayor de 1 px en escritorio (CA-007).
- Se necesita tocar un archivo fuera del alcance o cambiar la lógica de visibilidad.

## 11. Plan de pruebas (Chrome headless, viewport por CDP, alto 900; comprobar `innerWidth`)
Simulación de roles en el visor real: si no hay cuenta admin, quitar `hidden` a `#vault-tab`, `#account-tab` y `#bell-btn` desde la consola. Simular "99+" con `bell-count.hidden=false; textContent='99+'`.

| CA | Prueba |
|---|---|
| CA-001 | Admin y campana; Proyectos; a 320/390/768: `documentElement.scrollWidth <= innerWidth` |
| CA-002 | A 390, activar las 8 vistas y comprobar lo mismo en cada una. Los desbordamientos de contenido se reportan aparte |
| CA-003 | Tres combinaciones de visibilidad (ninguna, account+bell, todas) a 320/390 |
| CA-004 | A 390, por cada `.tab` de la barra: desplazar `.tabs-scroll` si hace falta, `click()` y comprobar que se muestra su `data-view`. `#bell-btn` abre `#bell-panel` y su rectángulo queda dentro de `0..innerWidth`. `#more-btn` abre el menú |
| CA-005 | A 320, con el menú abierto: el `getBoundingClientRect` de `#more-menu` cumple `left>=0` y `right<=innerWidth`; los 3 ítems activan su vista. Repetir con `#more-label` relleno (vista "Ajustes" activa) |
| CA-006 | "99+" a 320: sin desbordamiento; el rectángulo de `#bell-count` está dentro del de `#bell-btn` y del viewport |
| CA-007 | A 1024 y 1300, base (`main`) frente a la rama: rectángulos de `.tabs`, cada `.tab`, `#bell-btn` y `#more-btn`, tolerancia 1 px, en las 3 combinaciones de visibilidad. Además, `getComputedStyle(.tabs-scroll).display === 'contents'` |
| CA-008 | A 390, foco en `#vault-tab` y Tab x3: Mi cuenta, campana, "…"; el rectángulo del elemento enfocado queda dentro del viewport y del rectángulo de `.tabs-scroll` (las pestañas) |
| CA-009 | Enter/Espacio sobre `#more-btn`: `aria-expanded="true"` y el menú sin `hidden`; Escape lo cierra con `"false"` |
| CA-010 | Comprobar en el DOM los ids, `data-view`, `aria-haspopup`, `aria-controls`, `role="menu"`, 3 `role="menuitem"` y el `aria-label` de la campana |
| CA-011 | A 390, cargar con todo `hidden`, activar Equipos y quitar `hidden` a vault/account: sigue sin desbordar y la pestaña activa queda dentro de `.tabs-scroll`. Además, `go('account-view')` desde el menú de usuario deja Mi cuenta visible |
| CA-012 | A 390, rectángulo de `header` con `right <= innerWidth`; los selects, la búsqueda, `#sync-all` y `#user-btn` son clicables |
| CA-013 | `npm test` sin fallos nuevos |
| D-2 | A 768 y 900, vista Proyectos con datos reales: `scrollWidth <= innerWidth` |

## 12. Decisiones (ADR)
**ADR-NAV-1. Contenedor de desplazamiento con `display:contents` en escritorio.**
- Contexto: hace falta desplazamiento interno sin recortar los desplegables y sin cambiar nada a ≥1024 px.
- Decisión: envolver solo las pestañas y dejar la campana y el "…" fuera. El contenedor no genera caja a ≥1024 px.
- Alternativas: `overflow` en `nav` (recorta menús), `wrap` (incumple P-3), priority+ (complejo).
- Consecuencias: un elemento más en el DOM, sin efecto en los selectores existentes. La regla del contenedor pierde efecto si alguien cambia `display` fuera de la `@media`.

**ADR-NAV-2. El punto de corte móvil es 1023 px** (S-1).

## 13. Riesgos y preguntas abiertas
Confirmado:
- La causa D-1.
- Que el JS no se rompe.
- Que la barra no es la causa a 768 px.
- Que el marcado estático no desborda a 768 px.
- El límite de unos 500 px de `--window-size` en headless.

Pendiente:
- El elemento exacto de D-2 (paso 1). La hipótesis es `.proj-row`/`.proj-side`.

Riesgos:
- La barra de desplazamiento clásica en Chrome de escritorio entre 768 y 1023 px puede añadir altura bajo las pestañas. Es cosmético y se ve en QA.
- Descubribilidad del desplazamiento en móvil: queda mitigada porque la pestaña activa se revela y el foco desplaza el contenedor.
- `#more-label` largo reduce el hueco de la lista: sigue sin desbordar porque la lista se encoge con `min-width:0`.
