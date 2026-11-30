# Code Review Report: CR-001 (SPEC-001 / PLAN-001 nav-movil)

Revisor: code-reviewer (Opus 5.5). Autor del código: Grok (Cursor). Fecha: 2026-11-30.

## 1. Alcance de la revisión
- Copia: `wt-nav`, rama `fix/nav-movil`, sin commit.
- Versión revisada: `git diff` actual. Su sha256 es `06c06d7be8da69df57da4e2097c8c7d78169bd2d893f63e335fdeaa2ac8beed3`, igual al de `.ai/reviews/DIFF-001.patch`. **El diff de trabajo no difiere del archivo.**
- Archivos del diff: `viewer/index.html` (+7/-5), `viewer/nav.js` (+9), `viewer/style.css` (+22). Ningún otro archivo modificado (fuera de `.ai/` y `node_modules`, sin seguimiento).
- Contexto leído: `style.css` (reglas de `.tabs`, `.tab`, `.tabs-more`, `.more-menu`, `.bell-btn`, `.bell-panel`, `.proj-*`, todas las `@media`), `nav.js` completo, `notify-ui.js:1-60`, `tags.js:510-545` y `:800`, y los manejadores `.tab` de `brain.js:333`, `library.js:528`, `vault.js:285`, `tags.js:1537`, `user-menu.js:24` y `library-team.js:911-912`.
- Entradas: SPEC-001, PLAN-001 (con el punto 3 aprobado por el líder) e IMPL-001.

## 2. Cumplimiento de la especificación (revisión estática; la medición es de QA)
| CA | Estado en código | Nota |
|---|---|---|
| CA-001/002/003 (sin scroll de página) | Plausible | Contenedor con `min-width:0` y `overflow-x:auto`; `.proj-row` apilado a 761-1023. Pendiente de medir |
| CA-004 (cada botón activable) | Plausible | Las pestañas siguen siendo `button.tab` en el DOM; desplazamiento interno |
| CA-005 (menú "…" dentro) | Plausible | `.tabs-more` fuera del contenedor con overflow; a 320 px el menú ocupa unos 128..308 px |
| CA-006 (99+) | Sin cambio | `.bell-count` no se toca; la campana es `flex:0 0 auto` y no la recorta el contenedor |
| CA-007 (≥1024 idéntico) | Correcto por construcción | `.tabs-scroll{display:contents}` fuera de la `@media`; todas las demás reglas nuevas están dentro de `max-width:1023px`/`480px`. Ver 4 |
| CA-008 (orden de Tab, foco visible) | Correcto | El orden DOM coincide con el visual; el navegador desplaza el contenedor al foco; `outline-offset:-2px` evita que `overflow-y:hidden` recorte el anillo |
| CA-009 (teclado del "…") | Sin cambio | `setOpen`, Escape y flechas no se tocaron |
| CA-010 (ARIA, ids, data-view) | Cumple | Verificado en el diff: los 5 botones se movieron literalmente, sin cambios |
| CA-011 (pestañas tardías) | Correcto | Información y Mi cuenta se añaden detrás de Equipos: no desplazan la activa |
| CA-012 (cabecera) | Sin cambio | No se toca `header` (P-1: no desborda) |
| CA-013 (npm test) | Cumple con reserva | Ver 6 |

## 3. Hallazgos
No hay hallazgos BLOCKER, CRITICAL, HIGH ni MEDIUM.

### CR-001 · LOW · maintainability
- **Ubicación:** `viewer/style.css:1039-1041` (nuevo) frente a `viewer/style.css:505-508` (existente).
- **Evidencia:** el plan (paso 4) pedía cambiar `760px` por `1023px` en `:505`. El código deja la regla de 760 px y duplica sus dos declaraciones dentro del bloque de navegación, con el comentario `/* D-2: las filas de carpeta se apilan hasta 1023 px (antes 760 px). */`.
- **Problema:** la regla de `:505` queda como código muerto, porque la nueva la cubre con la misma especificidad y va después. El comentario «antes 760 px» describe un cambio que no se hizo en ese lugar. Además, una regla de la vista Proyectos queda dentro de un bloque titulado «Navegación (SPEC-001)». IMPL-001 dice que el líder lo autorizó, y el comportamiento es correcto.
- **Impacto:** quien edite más tarde `:505` (por ejemplo, para cambiar el apilado) verá que no tiene efecto entre 0 y 1023 px.
- **Recomendación:** elegir una de dos: (a) cambiar `:505` a `max-width: 1023px` y quitar las líneas 1039-1041; o (b) borrar `:505-508` y dejar un comentario que apunte al bloque nuevo. No bloquea.

### CR-002 · LOW · maintainability / UX
- **Ubicación:** `viewer/style.css:1038` (`.bell-panel { right: 12px; }` dentro de `max-width:1023px`).
- **Evidencia:** el cambio es necesario a 320 px (con `right:56px` el panel queda 24 px fuera por la izquierda). Pero también se aplica a 761-1023 px, donde el panel de 420 px cabía con `right:56px` y estaba alineado bajo la campana.
- **Problema:** en tableta el panel se separa unos 44 px de la campana hacia la derecha. Es cosmético y queda dentro del alcance (<1024 px), pero no lo necesita ningún criterio.
- **Recomendación:** limitarlo a la `@media (max-width:480px)`, o usar `right: max(12px, …)`, si QA ve el desalineado molesto. Opcional.

### CR-003 · LOW · correctness (robustez, opcional)
- **Ubicación:** `viewer/nav.js:11-16`, `:35`.
- **Evidencia:** `reveal()` solo se llama en el clic de una pestaña de la barra. Todas las activaciones por código pasan por `.click()` (`user-menu.js:24`, `library-team.js:911-912`, `nav.js:52`), así que quedan cubiertas. No se vuelve a llamar al rotar o redimensionar.
- **Problema:** tras rotar de horizontal a vertical, la pestaña activa (por ejemplo, Mi cuenta) puede quedar fuera de la zona visible del contenedor hasta que el usuario desplace. RF-005 lo admite («debe poder verse»), así que no es un incumplimiento.
- **Recomendación:** opcional, `matchMedia('(max-width:1023px)').addEventListener('change', …)` o `resize` con `reveal(document.querySelector('.tabs-scroll .tab.active'))`. No bloquea.

### Observaciones verificadas sin defecto
- `reveal()`: a ≥1024 px, `display:contents` hace que `scrollWidth` y `clientWidth` valgan 0 y la función no hace nada. Los ítems del menú quedan fuera por `strip.contains(tab)`. Si falta `.tabs-scroll`, la guarda `!strip` lo cubre. No usa `scrollIntoView`, así que no hay salto vertical de página. Lee la geometría después de que otros manejadores cambien de vista: sin efectos perjudiciales.
- `notify-ui.js:26`: `#bell-btn` sigue siendo hijo directo de `nav.tabs` (`index.html:41`), así que el panel se sigue añadiendo a la barra y `.tabs{position:relative}` (`:852`) sigue siendo su bloque contenedor.
- Los selectores `document.querySelectorAll('.tab')` y `.tab[data-view=…]` de los 6 módulos siguen encontrando las 5 pestañas y los 3 ítems. Ningún código depende de `.tabs > …`, `children[]` ni hermanos. `.bell-btn + .tabs-more` (`:793`) sigue siendo válido.
- Especificidad y orden: `.tabs-scroll .tab` (0,2,0) gana a `.tab` (0,1,0). `.bell-btn, .tabs-more`, `.bell-panel`, `.tabs` (480) y `.proj-row`/`.proj-side` empatan en especificidad con las reglas previas y ganan por ir al final del archivo. No hay `!important` en las propiedades afectadas. `.proj-row[hidden]` (0,2,0) sigue ocultando las filas filtradas (`tags.js:800`): la regla nueva no toca `display`. El atributo `hidden` de `#vault-tab` y `#account-tab` sigue funcionando, porque ninguna regla nueva fija `display` en `.tab`.
- `.proj-row` solo lo genera `tags.js:538` (vista Proyectos). No afecta a otras vistas. El apilado a 761-1023 px es el mismo diseño que ya se usa en ≤760 px. `.proj-side{flex-shrink:0}` deja de importar en dirección columna y `flex-wrap` reparte los botones.

## 4. Evaluación arquitectónica
Se ciñe a ADR-NAV-1 y ADR-NAV-2: solo se envuelven las pestañas, la campana y el "…" quedan fuera del contenedor desplazable, el contenedor es un `div` sin rol y el escritorio queda protegido con `display:contents`. La única desviación del plan es CR-001, y está autorizada. No se tocaron archivos fuera del alcance. No hay dependencias nuevas.

## 5. Evaluación de seguridad
Sin impacto: solo hay marcado de presentación, CSS y desplazamiento en el cliente. No hay entradas, red, datos ni `innerHTML` nuevos (el `label.innerHTML` de `nav.js:33` es previo y copia marcado estático propio). Es una revisión estática limitada, no una auditoría.

## 6. Evaluación de pruebas
- `npm test` repetido 5 veces en la copia: 4 veces 85/85 y **1 vez 84/85 (un fallo intermitente)**, que no se reprodujo en las 4 ejecuciones siguientes. Según PLAN-001 §3, `test/` no tiene pruebas del visor, así que no es atribuible a este diff. Es una prueba inestable preexistente que conviene identificar aparte. No bloquea.
- No hay pruebas automáticas del visor. Toda la verificación de los CA depende de QA.
- **Qué debería medir QA, además de la tabla de PLAN-001 §11** (con viewport por CDP y comprobando `innerWidth`):
  1. CA-007 a 1024 y 1300 px frente a `main`: los rectángulos de `.tabs`, cada `.tab`, `#bell-btn` y `#more-btn`, y la altura de `nav.tabs`. Comprobar `getComputedStyle(.tabs-scroll).display === 'contents'`. Probar también a 1023 px, el borde del corte.
  2. A 768-1023 px en Chrome de escritorio con barra de desplazamiento clásica, forzando el desbordamiento (admin con `#more-label` relleno): altura de `nav.tabs` frente a la base, y si el subrayado de `.tab.active` se separa del borde inferior. Ojo: `.brain-wrap` usa `calc(100vh - 118px)`, así que una barra más alta puede provocar scroll vertical en Cerebro.
  3. D-2 a 768, 900 y 1023 px con datos reales, incluidas carpetas con nombres largos en «Nombrar «x»» / «Añadir a «x»» (botones `nowrap`) y subcarpetas con rutas largas (`.proj-subs li code` no corta palabras): `scrollWidth <= innerWidth`.
  4. `.bell-panel` a 320 px (dentro de 0..innerWidth) y a 900 px (alineación, CR-002).
  5. CA-008: foco en cada pestaña oculta por la derecha a 320 px. El contenedor se desplaza y el anillo de foco se ve entero (no lo recorta `overflow-y:hidden`).
  6. Rotación de 1023 a 390 px con Mi cuenta activa (CR-003).

## 7. Observaciones positivas
- Dejar fuera del contenedor desplazable la campana y el "…" evita el recorte de los desplegables absolutos y conserva `notify-ui.js` sin tocarlo.
- `display:contents` aplicado solo al contenedor nuevo hace que el escritorio no pueda cambiar por construcción.
- `reveal()` es mínimo y no hace nada en escritorio, y evita `scrollIntoView` a propósito.
- `outline-offset:-2px` tiene en cuenta el recorte del anillo de foco por `overflow-y:hidden`.
- El diff es pequeño, se ciñe al alcance y conserva el marcado de los botones byte a byte.

## 8. Decisión
**APPROVE_WITH_NITS**

## 9. Correcciones sugeridas (no bloqueantes)
1. CR-001: unificar el apilado de `.proj-row`, ya sea editando `:505` o borrándolo, y no tener dos reglas.
2. CR-002 (opcional): limitar `.bell-panel{right:12px}` a ≤480 px si QA ve el desalineado.
3. CR-003 (opcional): volver a llamar a `reveal` de la pestaña activa al cambiar el ancho.
4. Aparte de este cambio: identificar la prueba intermitente de `npm test`.

Memoria compartida: las herramientas `memory_search` y `memory_save` no están disponibles en esta sesión del revisor. No se consultaron ni se guardaron notas.
