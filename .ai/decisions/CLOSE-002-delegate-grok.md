# Cierre técnico: SPEC-002 · delegación a Grok (`delegate-grok`)

> Hecho por: software-architect · claude-opus-5-5-high · Cursor · 2026-12-06

## 1. Decisión
**RECOMMEND_CLOSE**, con los riesgos residuales de §5 aceptados por el líder.

Versión cerrada: `git diff` sin commit sobre `main` (`cd4ae08`), sha256 `d295abe318d833ec2041865e075309f2d794f390a736b93fc20a98b734816b87`. Archivos: `README.md` (+1/-1), `bin/mcp.js` (+1/-1), `lib/delegate.js` y `test/delegate.test.js`. En total, 4 archivos, +405/-29. `package.json` no cambia, así que no hay dependencias nuevas.

## 2. Trazabilidad
SPEC-002 (software-analyst · grok-4.7-high) → PLAN-002, riesgo MEDIUM, READY_FOR_IMPLEMENTATION (software-architect · claude-opus-5-5-high) → implementación (software-developer) → CR-002: APPROVE_WITH_NITS, con CR-001, CR-002 y CR-003 en LOW y ninguna corrección obligatoria (code-reviewer · claude-opus-5-5-high) → QA-002: **QA_PASSED** (software-qa · grok-4.7-high).

El autor del diseño, el revisor del código y QA son roles separados. Este cierre evalúa la evidencia de otros, no revisa por segunda vez mi propio diseño.

## 3. Verificación de la puerta de QA
- QA-002 §9 dice literalmente **QA_PASSED**. Nada en el informe lo contradice: §5 no tiene defectos nuevos y §8 recomienda aceptar.
- Volví a ejecutar las pruebas en el árbol de trabajo actual:
  - `node --test test/delegate.test.js`: 20 pruebas, 20 pass, 0 fail.
  - `npm test`: 114 pruebas, 114 pass, 0 fail.
- Las cifras coinciden con QA-002 (20/20 y 114/114) y con CR-002.
- El alcance del diff coincide con QA-002 §4: solo cambian los cuatro archivos y no se toca ningún enlace ni la instalación de la CLI.

## 4. Coherencia con PLAN-002
- CR-002 §4 confirma que no hay desviaciones del plan:
  - Las piezas puras van por un lado y la sonda `probeVersion` por otro.
  - La sonda va antes de `delegationStarted`.
  - Las ramas de Cursor y Claude quedan iguales byte a byte.
  - Las firmas de `delegate()` y `available()` no cambian.
- El modo de lectura en Grok usa una allowlist cerrada más una denylist de meta-herramientas MCP. El modo de escritura tiene el mismo privilegio que el `--force` actual. No se amplía ningún privilegio respecto del diseño aprobado.
- La clasificación de riesgo se mantiene en MEDIUM. Nada de la implementación la cambia: no hay datos, migraciones, autenticación ni despliegue, y el cambio se revierte con un `git revert` o descartando el diff.

## 5. Riesgos residuales aceptados
1. **R-1: los ids de `--tools` no se han probado contra un modelo en vivo.** `read_file`, `hashline_read`, `grep`, `hashline_grep` y `list_dir` aparecen en la guía headless instalada y en el binario local. Lo que nadie ha observado es si la ruta `[unified]` los acepta sin el aviso `names no tool`, porque eso exige `grok -p` con un modelo y la puerta de QA lo prohíbe.
   - **Impacto si falla:** según la guía, un id desconocido deja disponibles las demás herramientas. Junto con `--always-approve`, una delegación de lectura tendría acceso completo.
   - **Mitigación recomendada:** antes de apoyarse en el modo de lectura, hacer una delegación real de lectura y comprobar que stderr no contiene `names no tool`.
   - **Si aparece el aviso:** se vuelve a la spec (RN-03). No se arregla con un parche silencioso.
2. **CR-001 · LOW · rendimiento.** El escaneo de `jsonObjects` es cuadrático cuando hay muchas `{` sin cerrar. La salida `json` documentada es un solo objeto y la ruta normal es lineal.
3. **CR-002 · LOW · corrección.** En `classify`, un objeto posterior con la clave `result` y otro `type` puede tapar un éxito. Es un hueco del diseño de PLAN-002, no una desviación. Es teórico, porque el formato `json` emite un único objeto.
4. **CR-003 · LOW · pruebas.** La prueba RNF-02 no fija el caso de un proceso nieto que retiene las tuberías. El código es correcto según la revisión, pero esa garantía no la sostiene ninguna prueba.

Limitaciones conocidas que no bloquean: `delegate()` no tiene prueba automática de punta a punta (D-2, revisado a mano en CR-002), y la sonda no se ha ejecutado en Windows (se salta en `win32`).

Ninguno de estos riesgos invalida un criterio de aceptación. Los tres LOW pueden ir a un ticket menor si el usuario quiere.

## 6. Criterios de aceptación
CA-01…CA-16 están cubiertos por pruebas ejecutadas o por la comprobación manual de QA-002 §4. No hay defectos BLOCKER, CRITICAL, HIGH ni MEDIUM abiertos.

## 7. Lo que decide el humano
- **Despliegue:** no hay ninguno que aprobar. El cambio vive en el repositorio local y no incluye ninguna publicación ni release.
- **Commit:** lo decide el usuario. El diff y los artefactos `.ai/` de SPEC-002 siguen sin commit en `main`.
- **R-1:** decidir si se hace la delegación real de lectura de §5.1 antes de usar el modo de lectura de Grok.
- **CR-001, CR-002 y CR-003:** aceptarlos tal cual o abrir un ticket menor.

## 8. Estado final
RECOMMEND_CLOSE
