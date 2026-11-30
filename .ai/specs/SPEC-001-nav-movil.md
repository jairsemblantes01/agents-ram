# Especificación SPEC-001: Navegación móvil sin desbordamiento horizontal

## 1. Estado
Lista para revisión (sin decisiones de negocio bloqueantes; ver sección 13).

## 2. Contexto y problema
Evidencia medida por el líder con Chrome headless sobre el visor real (confirmado):
- A 390x900 px, `document.documentElement.scrollWidth` = 545 (> 390). Hay scroll horizontal de toda la página en las pestañas Proyectos y Equipos.
- Salen por la derecha: `button.tab#vault-tab` ("Información", solo admin), `button.tab#account-tab` ("Mi cuenta"), `button#bell-btn` (campana con `#bell-count`), `div.tabs-more` y `button#more-btn` (menú "…" con Actividad, Cerebro, Ajustes).
- A 1300 px se ve bien.

Evidencia en el código (leída, no medida):
- `viewer/index.html` líneas 33-51: `<nav class="tabs">` con 5 `button.tab[data-view]` (Proyectos, Biblioteca, Equipos, Información `hidden`, Mi cuenta `hidden`), `#bell-btn` (`hidden`), y `.tabs-more` con `#more-btn` (aria-haspopup="menu", aria-expanded, aria-controls="more-menu") y `#more-menu` (role="menu", ítems role="menuitem").
- `viewer/style.css` línea 200: `.tabs { display:flex; gap:4px; padding:10px 24px 0 }` sin `flex-wrap` ni `overflow-x`; `.tab` con `padding: 8px 14px` y sin `white-space: nowrap` explícito; `.tabs-more { margin-left:auto }` (556-557); `.bell-btn` 34 px (789). No hay regla `@media` que afecte a `.tabs` (las existentes en 308, 418, 505, 720/760/900 no la tocan, según búsqueda por selector; el arquitecto debe confirmarlo).
- `#vault-tab` se muestra por `viewer/vault.js:284` (conectado y rol admin); `#account-tab` por `viewer/library-team.js:837` (conectado); `#bell-btn` lo gestiona `viewer/notify-ui.js`; el menú "…" y su etiqueta `#more-label` por `viewer/nav.js`.
- Cabecera (`<header>`, líneas 12-31): marca, `.controls` (2 selects + búsqueda), `#sync-all`, menú de usuario. El líder indica que a 390 px se apila en varias líneas; si contribuye al desbordamiento no está confirmado (ver P-1). Ya existe regla a 720 px que oculta `.user-who`.

Peor caso: usuario admin conectado con las 5 pestañas + campana + "…" (y posible `#more-label` con el nombre de la vista activa de "…").

## 3. Objetivo
Que, en anchos móviles (320-767 px), la página no tenga scroll horizontal y todas las pestañas visibles para el rol, la campana y el menú "…" sigan alcanzables y operables, sin alterar la apariencia ni el comportamiento en escritorio.

## 4. Actores y permisos
- Usuario no conectado: Proyectos, Biblioteca, Equipos, menú "…".
- Usuario conectado (no admin): además Mi cuenta y campana (si aplica).
- Administrador del equipo conectado: además Información.
- Los permisos y las reglas de visibilidad actuales no cambian.

## 5. Alcance
### Incluye
- Barra de pestañas (`.tabs`), campana y menú "…" en anchos < 1024 px.
- Verificar y, si contribuye, corregir el desbordamiento causado por la cabecera.
- Comprobación de que ninguna vista principal desborda horizontalmente por culpa de la navegación.
### No incluye
- Rediseño visual de escritorio (>= 1024 px).
- Nuevas pestañas, cambios de roles/permisos, cambios en la lógica de `vault.js`, `library-team.js`, `notify-ui.js` salvo lo imprescindible.
- Desbordamientos causados por contenido interno de vistas (tablas, feed, cerebro, etc.), salvo que se detecten y se reporten aparte.
- Cambios en la API.

## 6. Flujo esperado
1. El usuario abre el visor en un móvil (320-767 px).
2. Ve la barra de navegación contenida en el ancho de pantalla, sin scroll horizontal de página.
3. Accede a cada pestaña visible para su rol (directamente o mediante un mecanismo de desplazamiento/agrupación interno a la barra).
4. Abre la campana de novedades y el menú "…" y selecciona Actividad, Cerebro o Ajustes.
5. En escritorio la barra se ve y se comporta exactamente como hoy.

## 7. Reglas de negocio
- RN-001: Toda pestaña visible para el rol/estado de conexión actual debe ser alcanzable en móvil.
- RN-002: La campana (con su contador) y el menú "…" deben permanecer accesibles y con la misma funcionalidad.
- RN-003: Sin cambios visibles ni de comportamiento en anchos >= 1024 px.
- RN-004: Las reglas de visibilidad de `#vault-tab`, `#account-tab` y `#bell-btn` (atributo `hidden` por JS) no cambian; el diseño debe funcionar para todas las combinaciones.
- RN-005: Ninguna información de la navegación debe perderse (p. ej. el contador de la campana, el estado activo de la pestaña).
- RN-006: No se introduce scroll horizontal de la página; el desplazamiento horizontal interno de la barra solo es admisible si se contiene dentro de ella (decisión del arquitecto).

## 8. Requisitos funcionales
- RF-001: A 320, 390 y 768 px, `document.documentElement.scrollWidth <= window.innerWidth` en todas las vistas alcanzables desde la navegación, para las combinaciones de visibilidad de la sección 4 (peor caso: admin conectado con campana visible).
- RF-002: Todas las pestañas visibles (incluidas Información y Mi cuenta) son alcanzables y activables en 320-767 px.
- RF-003: `#bell-btn` y `#bell-count` permanecen visibles y activables en 320-767 px, dentro del viewport o dentro de un contenedor de navegación alcanzable.
- RF-004: `#more-btn` y su menú (Actividad, Cerebro, Ajustes) permanecen alcanzables; el menú desplegado no se corta fuera de la pantalla.
- RF-005: La pestaña activa es identificable visualmente en móvil y, si queda fuera de la vista, debe poder verse o ser traída a la vista (a decidir por el arquitecto).
- RF-006: Si la cabecera contribuye al desbordamiento, también cumple RF-001; sus controles (proyecto, cliente, búsqueda, Sincronizar, menú de usuario) siguen operables.
- RF-007: A >= 1024 px la disposición de la barra y la cabecera queda idéntica a la actual.
- RF-008: Los objetivos táctiles de las pestañas, campana y "…" miden al menos 32 px de alto (hoy 32 px en campana/"…") y no se solapan.

## 9. Requisitos no funcionales
- RNF-001 Accesibilidad: se conservan los roles y atributos ARIA existentes (`aria-haspopup`, `aria-expanded`, `aria-controls`, `role="menu"`, `role="menuitem"`, `aria-label` de la campana, `aria-hidden` de los iconos).
- RNF-002 Teclado: Tab/Shift+Tab recorren todas las pestañas, campana y "…" en orden visual; el foco visible nunca queda oculto fuera de pantalla sin ser traído a la vista; Enter/Espacio activan; el menú "…" conserva su comportamiento de teclado actual (incl. Escape).
- RNF-003 Sin regresión funcional del JS (`nav.js`, `notify-ui.js`, `vault.js`, `library-team.js`).
- RNF-004 Rendimiento: sin nuevas dependencias ni peticiones de red.
- RNF-005 Compatibilidad: navegadores móviles actuales (Chrome/Safari); la viewport meta existente se mantiene.

## 10. Datos y contratos
Sin cambios en API, datos ni estados. Elementos afectados: `nav.tabs`, `.tab`, `.tabs-more`, `.more-btn`, `.bell-btn`, y posiblemente `header`/`.controls`. Contrato DOM existente (ids y `data-view`) debe preservarse porque lo usa el JS.

## 11. Casos alternativos y errores
- Etiqueta larga en `#more-label` (nombre de la vista activa de "…") a 320 px: no debe provocar desbordamiento.
- Pestañas que aparecen tarde (el `fetch` a `/api/team` hace visibles Información/Mi cuenta tras la carga): el diseño debe seguir cumpliendo RF-001 tras ese cambio, sin saltos que oculten la pestaña activa.
- Contador de campana con valores altos (p. ej. 99+): no desborda.
- Rotación de pantalla / cambio de ancho: se re-evalúa sin recargar.
- Zoom de texto/accesibilidad al 200 %: no se pierde acceso a ninguna pestaña (mejor esfuerzo).
- Sin JS de roles resuelto (todo `hidden`): la barra mínima sigue sin desbordar.

## 12. Criterios de aceptación
Método: Chrome headless, viewport con el ancho indicado y alto 900, sirviendo el visor real.
- CA-001: Dado el rol admin conectado con campana visible, cuando se carga la pestaña Proyectos a 320, 390 y 768 px, entonces `scrollWidth <= innerWidth` en cada ancho.
- CA-002: Dado lo anterior, cuando se activa cada pestaña (Proyectos, Biblioteca, Equipos, Información, Mi cuenta, Actividad, Cerebro, Ajustes) a 390 px, entonces `scrollWidth <= innerWidth` en cada una (los desbordamientos propios del contenido interno se reportan aparte).
- CA-003: Dados los roles no conectado, conectado no admin y admin, cuando se carga a 320 y 390 px, entonces `scrollWidth <= innerWidth` en los tres casos.
- CA-004: Dado el admin a 390 px, cuando se recorre cada botón de la navegación (cada `.tab`, `#bell-btn`, `#more-btn`), entonces cada uno puede activarse con un clic/toque (por desplazamiento interno o agrupación) y cambia de vista o abre su panel.
- CA-005: Dado el menú "…" abierto a 320 px, cuando se mide el menú, entonces su rectángulo queda íntegro dentro de `0..innerWidth` y los tres ítems son activables.
- CA-006: Dado `#bell-count` con valor "99+" a 320 px, cuando se renderiza, entonces no provoca desbordamiento horizontal de la página y el contador es legible.
- CA-007: Dado el visor a 1300 px (y 1024 px), cuando se compara la geometría (`getBoundingClientRect`) de `.tabs`, cada `.tab`, `#bell-btn` y `#more-btn` con la rama base, entonces coinciden (tolerancia 1 px) y `scrollWidth <= innerWidth`.
- CA-008: Dado el teclado, cuando se pulsa Tab desde `#vault-tab` a 390 px, entonces el foco pasa por Mi cuenta, campana y "…" en orden y el elemento enfocado queda visible en pantalla (no cortado).
- CA-009: Dado el foco en `#more-btn`, cuando se pulsa Enter/Espacio, entonces `aria-expanded` pasa a "true", el menú pierde `hidden`, y Escape lo cierra con `aria-expanded="false"` (comportamiento actual conservado).
- CA-010: Dado el DOM tras el cambio, cuando se inspeccionan, entonces siguen presentes `aria-haspopup="menu"`, `aria-controls="more-menu"`, `role="menu"`, `role="menuitem"` (x3), `aria-label` de `#bell-btn` y los ids/`data-view` originales.
- CA-011: Dado que `#vault-tab` y `#account-tab` pasan de `hidden` a visibles después de la carga a 390 px, cuando ocurre, entonces `scrollWidth <= innerWidth` se mantiene y la pestaña activa sigue visible.
- CA-012: Dado 390 px, cuando se mide la cabecera, entonces `header` tampoco excede `innerWidth` y selects, búsqueda, Sincronizar y menú de usuario son operables (RF-006).
- CA-013: Dada la suite de pruebas existente del proyecto, cuando se ejecuta, entonces pasa sin nuevos fallos.

## 13. Supuestos y preguntas abiertas
Confirmado: el defecto y las medidas de la sección 2; escritorio a 1300 px correcto.
Supuestos:
- S-1: Umbral móvil = anchos < 1024 px conservan el diseño actual solo desde 1024 px (RN-003); el punto de corte exacto de transición lo fija el arquitecto.
- S-2: Una solución que contenga el desplazamiento dentro de la barra, o que agrupe/compacte (p. ej. solo iconos), es aceptable mientras cumpla RN-001/RN-002.
- S-3: 320 px es el ancho mínimo soportado.
Preguntas abiertas (no bloqueantes para el diseño):
- P-1: ¿La cabecera contribuye a `scrollWidth` > 390? Medir desactivando la barra; si no, queda solo como comprobación (CA-012).
- P-2: ¿Se acepta ocultar el texto de las pestañas (solo icono) en móvil, o debe mantenerse la etiqueta? (preferencia de producto)
- P-3: ¿Se aceptan scroll interno horizontal de la barra, o se prefiere que todo quepa sin desplazamiento?
- P-4: ¿El 99+ del contador es un valor real de `notify-ui.js`? Confirmar el formato.

## 14. Trazabilidad
| Requisito | Criterios |
|---|---|
| RF-001 / RN-006 | CA-001, CA-002, CA-003 |
| RF-002 / RN-001 | CA-002, CA-004, CA-008 |
| RF-003 / RN-002 / RN-005 | CA-004, CA-006 |
| RF-004 | CA-005, CA-009 |
| RF-005 | CA-011 |
| RF-006 | CA-012 |
| RF-007 / RN-003 | CA-007 |
| RF-008 | CA-004 |
| RN-004 | CA-003, CA-011 |
| RNF-001 | CA-010 |
| RNF-002 | CA-008, CA-009 |
| RNF-003 | CA-009, CA-013 |

## Handoff al arquitecto
Áreas afectadas: `viewer/index.html` (nav y cabecera), `viewer/style.css` (`.tabs`, `.tab`, `.tabs-more`, `.bell-btn`, `@media`), posible ajuste menor en `viewer/nav.js` (etiqueta `#more-label`). Riesgos: pestañas visibles tarde por JS; etiqueta larga en "…"; menú absoluto cortado a la derecha; regresión de escritorio. Decisiones que requieren aprobación humana: P-2 y P-3.
