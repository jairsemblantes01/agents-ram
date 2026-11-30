# Implementation Report

> Hecho por: software-developer · cursor-grok-4.6-high · Cursor · 2026-11-30 · ronda 3

## 1. Task
SPEC-001 / PLAN-001 nav-movil: barra de pestañas sin desbordamiento horizontal en 320–1023 px, sin cambiar geometría a ≥1024 px.

## 2. Summary
Las cinco pestañas van en `div.tabs-scroll` (scroll interno ≤1023 px; `display:contents` en escritorio). Campana y `…` siguen hijas directas de `nav.tabs`. A ≤1023 px se apilan `.proj-row` (D-2, medición del líder). `reveal()` trae la pestaña activa al viewport del strip.

## 3. Files changed
- `viewer/index.html` — envolvió las 5 `.tab` de la barra en `.tabs-scroll`; ids, `data-view`, `hidden`, ARIA y `#bell-btn` / `.tabs-more` sin cambios.
- `viewer/style.css` — bloque nuevo al final (SPEC-001 + D-2). No se editó ninguna regla previa (la de 760 px queda).
- `viewer/nav.js` — `reveal(tab)` y llamada en el handler de `.tab` si no es ítem del menú.

## 4. Technical decisions
- D-2: stacking de `.proj-row` / `.proj-side` duplicado en `@media (max-width: 1023px)` al final, no se tocó `style.css:505`. Autorizado por el líder.
- CSS y JS copiados del PLAN-001 (sección 6). Sin desviaciones de padding ni scrollbar.
- `#bell-btn` no se envolvió: `notify-ui.js` sigue usando `bell.parentElement` = `nav.tabs`.

## 5. Tests executed
```
$ node --check viewer/nav.js
# exit 0, sin salida
```
PASSED.

```
$ npm test
> AGENTS_RAM_CODE_TOOLS=0 node --test test/*.test.js
ℹ tests 85
ℹ pass 85
ℹ fail 0
ℹ duration_ms 9892.450452
```
PASSED (85/85). CA-001–CA-012 de viewport: NOT RUN (QA, Chrome headless + CDP).

## 6. Acceptance criteria
| CA | Estado | Nota |
|---|---|---|
| CA-001–CA-006, CA-008, CA-011, CA-012, D-2 | pendiente | medición viewport; código según plan |
| CA-007 | pendiente | comparar geometría ≥1024 px vs base |
| CA-009 | cumplido (código) | teclado de `#more-btn` no se tocó |
| CA-010 | cumplido | ids, `data-view`, ARIA intactos; `#bell-btn` hija de `nav.tabs` |
| CA-013 | cumplido | `npm test` 85/85 |

## 7. Risks and limitations
- Barra de scroll clásica en Chrome 768–1023 px puede añadir altura bajo las pestañas (cosmético, QA).
- CA visuales no medidos aquí.
- A ≤760 px, stacking de `.proj-row` queda declarado dos veces (regla vieja + bloque nuevo); mismo efecto.

## 8. Handoff
Pedir revisión a `CODE_REVIEWER` y validación a `SOFTWARE_QA` (plan de pruebas sección 11 del PLAN-001, viewport por CDP, comprobar `innerWidth`).

**Estado final: `IMPLEMENTED`**

---

## Ronda 2 (CR-001 APPROVE_WITH_NITS)

Modelo: **Cursor Grok 4.6**. Alcance: solo `viewer/style.css`. CR-003 no se tocó (`nav.js` intacto).

### Correcciones
- **CR-001:** umbral de `.proj-row` / `.proj-side` en `style.css:505` de `760px` a `1023px`; declaraciones internas iguales. Eliminadas las copias y el comentario D-2 del bloque nuevo.
- **CR-002:** `.bell-panel { right: 12px }` pasó a `@media (max-width: 480px)` junto al padding de `.tabs`. Entre 481 y 1023 px sigue `right: 56px`.

### Files changed (esta ronda)
- `viewer/style.css` — las dos nits anteriores.
- `.ai/reviews/IMPL-001-nav-movil.md` — esta sección.

### Tests executed
```
$ npm test
> AGENTS_RAM_CODE_TOOLS=0 node --test test/*.test.js
ℹ tests 85
ℹ pass 85
ℹ fail 0
ℹ duration_ms 9975.213753
```
PASSED (85/85). Viewport CA: NOT RUN (QA).

### Handoff
Re-revisión a `CODE_REVIEWER` (nits CR-001 y CR-002) y QA según PLAN-001 §11 + puntos extra de CR-001 §6.

**Estado final: `IMPLEMENTED`**

---

## Ronda 3 (QA-001)

> Hecho por: software-developer · cursor-grok-4.6-high · Cursor · 2026-11-30

Alcance: `viewer/style.css`, `viewer/nav.js`. Sin commit.

### Correcciones
- **D-2 (del cambio):** `reveal()` respeta `scroll-padding-inline`; se llama en `focusin` de `.tabs-scroll` (Tab) y al cambiar el ancho (`resize` + `ResizeObserver`, cubre 1023→390 y CA-011 cuando aparece la campana). `.tabs-scroll` tiene `scroll-padding-inline: 8px` ≤1023 px.
- **D-1 (preexistente):** a ≤480 px, `.proj-hidden summary` pasa a `width:auto; max-width:100%; white-space:normal; overflow-wrap:anywhere` (la regla `width:max-content` de `:524` no se toca en escritorio).
- **D-3 (preexistente):** a ≤480 px, `.controls` con `flex-wrap`, `min-width:0`, `justify-content:flex-start`; selects y búsqueda `max-width:100%`.

### Tests executed
```
$ node --check viewer/nav.js
# exit 0
```
PASSED.

```
$ npm test
> AGENTS_RAM_CODE_TOOLS=0 node --test test/*.test.js
ℹ tests 85
ℹ pass 85
ℹ fail 0
ℹ duration_ms 10430.447
```
PASSED (85/85). Viewport CA: NOT RUN (QA).

### Handoff
Re-QA de CA-001 (320), CA-008, CA-011, CA-012 y rotación 1023→390. Revisión a `CODE_REVIEWER`.

**Estado final: `IMPLEMENTED`**
