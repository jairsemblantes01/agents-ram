# QA Validation Report: QA-001 (SPEC-001 / PLAN-001 nav-movil)

Firmado: software-qa, modelo Sonnet 5.5 (claude-sonnet-5-5). Fecha: 2026-11-30.

## 1. Change under test
- Copia `wt-nav`, rama `fix/nav-movil`, sin commit. `git diff` sha256 = `a4ceb210d222a7bf...` (coincide con `.ai/reviews/DIFF-002.patch`; comprobado al empezar y al terminar).
- Archivos: `viewer/index.html`, `viewer/nav.js`, `viewer/style.css`. Sin cambios de código de producción por QA.

## 2. Environment
- Visor de la rama: `AGENTS_RAM_VIEWER_PORT=4391 node bin/viewer.js` (datos reales, solo lectura). Referencia main: http://localhost:4317 (no tocado).
- Chrome headless (`/usr/bin/google-chrome`) con playwright-core; `newPage({viewport})` y `innerWidth` verificado en cada medida (no hubo discrepancias).
- Estado real de los datos: admin conectado; `#vault-tab`, `#account-tab`, `#bell-btn` visibles; `#bell-count` = "11". Roles no admin/no conectado simulados con `hidden` por consola (como indica PLAN-001 §11); "99+" simulado.
- Scripts y capturas en `/tmp/claude-1000/-home-jair/82e1b0cb-d260-4b05-9fb3-31affee712fa/scratchpad/qa/` (`full.js`, `full2.js`, `geo.js`, `kb.js`, `ext.js`, `ov*.js`, `*.png`).
- Limitación: Chrome headless usa barras de desplazamiento superpuestas; no se pudo medir el efecto de una barra clásica (ver §7). Solo se hicieron clics/teclado, nada que escriba datos (no se pulsó "Marcar como vistas", Sincronizar, etc.). Visor de 4391 detenido.

## 3. Requirements traceability
| CA | Prueba | Resultado | Evidencia |
|---|---|---|---|
| CA-001 | Proyectos, admin+campana, 320/390/768 | **FAILED a 320** (390 y 768 PASSED) | scrollWidth 370/390/768 con innerWidth 320/390/768. La barra NO es la causa: el exceso es el `summary` de `.proj-hidden` (ver D-1). Aislado: ocultando ese `summary` sw=320; con la barra oculta en main sw sigue 370 |
| CA-002 | 8 vistas a 390 (clic) | PASSED | sw=390 en Proyectos, Biblioteca, Equipos, Información, Mi cuenta, Actividad, Cerebro, Ajustes |
| CA-003 | 3 combinaciones de visibilidad, 320 y 390 | PASSED (barra); contenido ver D-1 | `nav` cabe en las 3 (scrollWidth<=clientWidth). sw en Equipos 320/320/320 y 390/390/390. Proyectos a 320: 370 (D-1) |
| CA-004 | 390, clic real por coordenadas tras desplazar la lista | PASSED | 5 pestañas activan su vista (`elementFromPoint` = la pestaña, scrollLeft 0/0/41/167/278); campana abre `#bell-panel` (20..378, sw 390); "…" abre el menú (`aria-expanded=true`). Alturas 34/34/34/34/34/32/32 (>=32, RF-008) |
| CA-005 | 320, menú "…" abierto | PASSED (rectángulo); sw=370 en Proyectos por D-1 | menú left 128, right 308 (iw 320), con y sin `#more-label` ("Ajustes" activo, sw=320); 3 ítems activan Actividad, Cerebro, Ajustes |
| CA-006 | 320, `#bell-count`="99+" | PASSED | sw=320; contador 241..267 dentro de la campana (234..268) y del viewport; font 10.5 px |
| CA-007 | 1024 y 1300, rama vs main, 3 combinaciones | PASSED | `getBoundingClientRect` de `nav.tabs`, 5 `.tab`, `#bell-btn`, `#more-btn`, `header`: diferencia máxima 0,00 px en las 6 combinaciones; alto de nav 47 = 47; `.tabs-scroll` = `display:contents`; sw=iw. Ver O-1 para 1023 |
| CA-008 | Tab desde el inicio de la lista, 390 y 320 | **FAILED** (orden PASSED) | Orden correcto: Biblioteca, Equipos, Información, Mi cuenta, campana, "…" (luego `#tag-new`). Pero el foco queda parcialmente cortado: a 390, Equipos [240,339] con la lista en 12..300 (sl=0) y Mi cuenta [221,330]; a 320, Biblioteca [127,236] vs 12..230 y Información [174,296]. Captura `focus_team390.png`: se ve "Equ" cortado por la campana. Ver D-2 |
| CA-009 | Enter y Espacio en `#more-btn`, Escape | PASSED | `aria-expanded` "true"/menú sin `hidden`; Escape: "false", `hidden`, foco vuelve a `#more-btn` |
| CA-010 | Inspección del DOM | PASSED | `aria-haspopup=menu`, `aria-controls=more-menu`, `aria-expanded`, `role=menu`, 3 `menuitem`, `aria-label` campana, ids, 8 `data-view`, iconos `aria-hidden`; `#bell-btn` y `#bell-panel` hijos de `nav.tabs` |
| CA-011 | 390, todo oculto, activar Equipos y mostrar Información/Mi cuenta/campana | **FAILED (parcial)** | sw 390 antes y después (PASSED esa parte). La pestaña activa Equipos queda en [239,338] con la lista reducida a 12..300 al aparecer la campana: 38 px de 99 cortados. `reveal` no se ejecuta ante el cambio de ancho. Con Proyectos activa (arranque normal) no ocurre. Ver D-2 |
| CA-012 | Cabecera a 390 | **FAILED** (preexistente) | `header` right 390 (<= iw). Pero `#project-select` [-163,-15] y `#source-select` [-7,160] quedan fuera de pantalla por la izquierda (no operables); en main: [-244,-96] y [-88,79]. `#sync-all` y `#user-btn` operables. Ver D-3 |
| CA-013 | `npm test` x3 | PASSED | 85/85, 0 fallos, exit 0 en las 3 ejecuciones (`qa/npmtest1..3.log`). No se reprodujo el fallo intermitente citado en CR-001 |
| D-2 (plan) | Proyectos 768/900/1023 | PASSED | sw = iw (768/768, 900/900, 1023/1023); main a 768 daba 817 |
| Extra | Panel campana 320/390/900 | PASSED | 320: 20..308; 390: 20..378; 900: 424..844 (alineado con la campana 802..836, mismo `right:56px` que main) |
| Extra | Reveal "Mi cuenta" a 320 | PASSED | tras `click()` programático con scrollLeft=0: tab [121,230] dentro de lista 12..230, scrollLeft 348; volver a Proyectos devuelve scrollLeft a 0 |
| Extra | Cerebro, altura | PASSED / sin regresión | scrollHeight rama vs main: 768: 946/946; 900: 900/946; 1023 y 1300: 900/900; 390: 989 (rama) vs 1004 (main). Alto de nav 47 en todos (main a 390: 61) |
| Extra | Rotación 1023 -> 390 con Mi cuenta activa | **FAILED (menor)** | tab [469,578] fuera de la lista 12..300 (CR-003 confirmado). Volver a 1300: sw=1300, `display:contents` |

## 4. Executed tests
- `node probe.js`, `node qa.js`, `node ov*.js`, `node full.js`, `node geo.js`, `node kb.js`, `node ext.js`, `node full2.js`, `node hdr*.js` (en `.../scratchpad/qa/`).
- `cd wt-nav && npm test` x3: `# tests 85 # pass 85 # fail 0`, exit 0.
- Medida de partida en 4317 (main) a 390: sw=545; en 4391 (rama): sw=390.

## 5. Defects
### D-1 · MEDIUM · Proyectos desborda a 320 px por contenido, no por la navegación
- Requisito: CA-001/CA-005 a 320 (SPEC §5 excluye desbordes del contenido interno; se reporta aparte).
- Entorno: 4391, 320x900, datos reales, pestaña Proyectos (vista inicial).
- Pasos: abrir a 320 px y medir `document.documentElement.scrollWidth`.
- Esperado: <=320. Observado: 370 (a 360 px también: 370; a 390 ya cabe).
- Causa aislada: `.proj-hidden summary { width: max-content }` (`viewer/style.css:524`), texto "8 carpeta(s) oculta(s) de esta lista · la memoria se sigue usando". Con ese `summary` oculto sw=320. En main, con la barra oculta, también 370. Es preexistente y depende de los datos (hay carpetas ocultas).
- Reproducibilidad: 100 % con estos datos. Impacto: scroll horizontal de página en el ancho mínimo soportado (S-3). Recomendación: `.proj-hidden summary { width: auto; max-width: 100% }` u otro ajuste del contenido; ticket aparte o ampliar el alcance.

### D-2 · MEDIUM · Foco visible y pestaña activa parcialmente cortados por la campana (CA-008, CA-011)
- Entorno: 4391, 390 y 320 px, admin con campana visible.
- Pasos: foco en Proyectos, pulsar Tab. Con la lista sin desplazar (390): Equipos mide [240,339] y la lista termina en 300. Chrome no desplaza porque el elemento está parcialmente visible. Idem Mi cuenta a 390 y Biblioteca/Información a 320. CA-011: con Equipos activa, al aparecer la campana la lista se estrecha de 12..338 a 12..300 y Equipos queda cortada.
- Esperado: elemento enfocado y activo entero dentro de la lista (CA-008, RNF-002, RF-005). Observado: hasta 66 px cortados (Información a 320); el anillo y el texto se recortan ("Equ", `focus_team390.png`). Todas las pestañas siguen alcanzables (desplazando o con Tab; la lista termina por desplazarse), por eso no es BLOCKER.
- Impacto: pestaña enfocada con aspecto cortado; no se pierde acceso. Recomendación: llamar a `reveal()` también en `focusin` de la lista y ante cambios de ancho/visibilidad (relacionado con CR-003), o `scroll-padding-inline` en `.tabs-scroll`.

### D-3 · MEDIUM · Controles de la cabecera fuera de pantalla a 390 px (preexistente, CA-012)
- `#project-select` [-163,-15] y `#source-select` [-7,160] (main: [-244,-96] y [-88,79]) quedan a la izquierda de la pantalla, fuera del alcance de clic y de scroll. El `header` no excede `innerWidth`. No es causado por este diff (no toca la cabecera). Recomendación: ticket aparte (`.controls` con `flex-wrap` o ancho máximo en móvil).

### Observaciones (LOW)
- O-1: a 1023 px sin campana visible (usuario no conectado), "…" se alinea a la derecha (x 963); en main quedaba pegado a las pestañas (x 355). Con campana la geometría a 1023 es idéntica (diferencia 0). Está en el rango móvil y es coherente con el diseño; no afecta a >=1024.
- O-2: rotación/cambio de ancho no vuelve a traer la pestaña activa (CR-003): confirmado.
- O-3: el servidor de referencia 4317 mide diferente el ancho de `#search-input` en 1300 (198 vs 239); es cabecera (no tocada); probablemente otra versión o estado de main, no se analizó.

## 6. Regression assessment
Verificado con ejecución: geometría >=1024 idéntica (6 combinaciones), ARIA/DOM, teclado del menú "…" (Enter/Espacio/Escape), panel de la campana (320/390/900), activación por clic de todas las vistas, altura de Cerebro, `npm test`. No cubierto: pestaña Información/Mi cuenta con roles reales no admin (solo simulados con `hidden`), `user-menu` -> `go('account-view')` por interacción real, zoom de texto 200 %, Safari/iOS, táctil real, barra de desplazamiento clásica, vistas internas distintas de Proyectos con datos extremos.

## 7. Residual risks
- Barra de desplazamiento clásica entre 481 y 1023 px con la lista desbordada podría añadir altura (en headless la lista medía 34 px = clientHeight, sin barra visible): NOT RUN.
- Descubribilidad del desplazamiento horizontal: no hay indicador de que hay más pestañas; mitigado por el recorte parcial visible de la siguiente pestaña.
- D-1 y D-3 siguen dejando la página usable a 320/390 px solo parcialmente mientras no se resuelvan (fuera del cambio).

## 8. Recommendation
El defecto que motivó SPEC-001 está corregido: a 390 px sw pasa de 545 a 390 (todas las vistas), sin regresión a >=1024 px (diferencia 0), sin fallos de `npm test`. No hay defectos BLOCKER ni CRITICAL. Quedan abiertos D-2 (MEDIUM, propio del cambio: foco/activa cortados) y dos observaciones de contenido/cabecera preexistentes (D-1, D-3). Se recomienda aceptar con observaciones y decidir con el líder si D-2 se corrige antes de cerrar (fix pequeño en `nav.js`) y si D-1/D-3 pasan a tickets aparte.

**Estado final: QA_PASSED_WITH_OBSERVATIONS**
