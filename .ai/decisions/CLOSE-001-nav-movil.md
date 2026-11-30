# Cierre técnico: SPEC-001 · barra de navegación móvil

> Hecho por: software-architect · claude-opus-5-5 · Claude Code · 2026-11-30

## 1. Decisión
**RECOMMEND_CLOSE_WITH_LIMITATIONS**: recomiendo cerrar, con limitaciones aceptadas.

Versión cerrada: `git diff` de la rama `fix/nav-movil` (sin commit) = `.ai/reviews/DIFF-003.patch`, sha256 `c71151a427ea401e33fc22f739a0003f485713bc9154af3dd7e4bbb5efb6540e`. Comprobé que coincide con el árbol de trabajo. Archivos: `viewer/index.html` (+7/-5), `viewer/nav.js` (+25), `viewer/style.css` (+25/-1).

## 2. Trazabilidad
SPEC-001 (software-analyst · Sonnet) → PLAN-001 (software-architect · Opus) → IMPL-001, rondas 1 a 3 (software-developer · cursor-grok-4.6-high) → CR-001: APPROVE_WITH_NITS sobre DIFF-001 (Opus); CR-001 y CR-002 se corrigieron en la ronda 2 y CR-003 se cubrió en la ronda 3 → QA-001: QA_PASSED_WITH_OBSERVATIONS sobre DIFF-002 (Sonnet), con D-1, D-2 y D-3 → ronda 3 → verificación del líder sobre DIFF-003.

## 3. Revisión de la ronda 3 (DIFF-002 → DIFF-003)
Comparé los dos parches y no encontré cambios fuera de los tres hallazgos de QA.

**D-2 (foco y pestaña activa cortados), en `nav.js`:**
- `reveal()` ahora protege el caso `tab` nulo y respeta `scroll-padding-inline`: lee el valor con `getComputedStyle` y usa 0 si falta.
- Se añadió `revealActive()`. Se llama en `focusin` dentro de `.tabs-scroll` (cubre CA-008), en `resize` y con un `ResizeObserver` sobre la lista (cubre CA-011, cuando cambia el ancho al aparecer la campana).
- Es correcto y conservador:
  - Los ítems del menú "…" no están dentro de `strip`, así que `strip.contains` los descarta.
  - En escritorio `display:contents` deja `scrollWidth <= clientWidth` (0 ≤ 0), así que `reveal` no hace nada.
  - El callback del observer solo cambia `scrollLeft`, no el tamaño, así que no hay bucle de redimensionado.
- Nit, no bloquea: `resize` y `ResizeObserver` pueden disparar dos veces en el mismo cambio. Es idempotente y no tiene coste apreciable.
- Los listeners se registran una vez por carga y no se eliminan nunca. Es aceptable en esta página.

**D-1 (summary de `.proj-hidden` a ≤480 px), en CSS:** `min-width:0`, `max-width:100%` y ajuste de línea con `overflow-wrap:anywhere`. Solo afecta a la media query de ≤480 px.

**D-3 (controles de la cabecera fuera de pantalla), en CSS:** a ≤480 px, `.controls` pasa a usar `flex-wrap`, con `min-width:0` y `flex-start`, y los selects y la búsqueda llevan `max-width:100%`.
- Está dentro del alcance: RF-006 y CA-012 de SPEC-001 cubren la cabecera. No es una ampliación.

**Coherencia con PLAN-001:** se mantiene el principio de protección del escritorio.
- Todas las reglas nuevas están en `@media (max-width:1023px)` o `(max-width:480px)`.
- El JS no tiene efecto con `display:contents`.
- No se añadieron dependencias, ni datos, ni API.

## 4. ¿Hace falta otra revisión independiente de la ronda 3?
**No.** Motivos:
- El riesgo sigue en LOW. Ver la justificación en PLAN-001 §5. La ronda 3 no lo cambia: son unas 30 líneas, solo de presentación, revertibles con `git revert` y sin datos, autenticación ni contratos.
- Cada cambio corrige un hallazgo concreto, y el líder midió ese mismo hallazgo con viewport real (`innerWidth` comprobado) y datos reales:
  - 320 y 390 px: `scrollWidth` igual a `innerWidth`; cabecera dentro de pantalla; Equipos y Mi cuenta enteras dentro de la lista, antes de la campana.
  - 1024 y 1300 px: geometría numérica idéntica a main en header, .brand, .controls, selects, búsqueda, Sincronizar, .tabs, cada .tab, campana y "…".
  - `npm test`: 85/85.
- Esta revisión del diff de la ronda 3 la hace un modelo distinto del implementador (Grok), así que cumple la separación de autor y revisor para un cambio LOW. No reviso mi propio diseño, sino el código de otro contra él.

## 5. Criterios de aceptación
- CA-001 a CA-012: cumplidos según QA-001 más la verificación del líder sobre DIFF-003.
- CA-001, CA-003, CA-008, CA-011 y CA-012, que fallaban en QA, están re-medidos en verde.
- CA-007 (sin regresión ≥1024 px): diferencia 0 frente a main.

## 6. Riesgos residuales (no medidos, aceptados como limitaciones)
1. **Safari/iOS y táctil real.** `display:contents` en un contenedor con hijos interactivos tuvo errores de accesibilidad históricos en WebKit. `ResizeObserver` y `scroll-padding-inline` deberían estar soportados en versiones actuales, pero no se ha comprobado.
2. **Zoom de texto al 200 %.** Las pestañas se agrandan. El desplazamiento y `reveal` deberían absorberlo, pero no se ha medido, sobre todo en la cabecera entre 481 y 720 px, donde las reglas de D-3 no aplican.
3. **Barra de desplazamiento clásica (no superpuesta) entre 768 y 1023 px.** `scrollbar-width:thin` ocupa altura y puede cambiar la alineación inferior de las pestañas. No se ha medido.
4. **Roles no admin reales.** Información, Mi cuenta y la campana solo se simularon con `hidden`. No se ha probado el flujo `user-menu → go('account-view')` con interacción real.
5. **Anchos entre 481 y ~760 px en la cabecera y en `.proj-hidden`.** QA midió 390 y 768, y el líder 320 y 390. Los anchos intermedios se suponen cubiertos por el comportamiento previo, sin medición.

Ninguno bloquea: el peor caso es que esa pestaña o ese control haya que desplazarlo para verlo, sin pérdida de función ni de datos. El cambio se revierte con un commit.

## 7. Lo que decide el humano
- **Fusionar a main:** hacer commit en `fix/nav-movil` y fusionar. No hay despliegue en el alcance de este cierre.
- **Aceptar las limitaciones de §6.** Opcionalmente, pedir una prueba manual en un iPhone real o Safari antes de fusionar, o abrir un ticket para medir zoom al 200 % y la barra de desplazamiento clásica.
- **Nit de §3 (doble disparo de `resize`/`ResizeObserver`):** aceptarlo tal cual o crear un ticket menor.

## 8. Estado final
RECOMMEND_CLOSE_WITH_LIMITATIONS
