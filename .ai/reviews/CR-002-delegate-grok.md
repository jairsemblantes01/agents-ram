# Code Review Report: CR-002 (SPEC-002 / PLAN-002 delegate-grok)

> Hecho por: code-reviewer · claude-opus-5-5-high · Cursor · 2026-12-06

## 1. Alcance de la revisión

- Repositorio `agents-ram`, rama `main`, HEAD `cd4ae08`, cambios sin commit.
- Diff revisado: `git diff` completo (sha256 `d295abe318d833ec2041865e075309f2d794f390a736b93fc20a98b734816b87`).
- Archivos del diff (`git diff --name-only`, solo estos cuatro):
  - `lib/delegate.js` (+154/-26)
  - `test/delegate.test.js` (+249/-1)
  - `README.md` (+1/-1)
  - `bin/mcp.js` (+1/-1)
- Contexto leído: `lib/delegate.js` completo, `test/delegate.test.js:1-92` (pruebas previas) y la guía headless de Grok (`~/.grok/docs/user-guide/14-headless-mode.md:40-150` y las secciones de `json`, error y always-approve).
- Entradas: SPEC-002, PLAN-002 (D-4 aceptada por el líder) y memoria compartida (notas de SPEC-002 y PLAN-002).
- Comandos que ejecuté yo:
  - `node --test test/delegate.test.js`: 20 pruebas, 0 fallos, código 0.
  - `npm test`: 114 pruebas, 0 fallos, código 0.
  - `tools/list` contra `bin/mcp.js`, para leer la descripción de `model`.
  - `rg "grok-4\.7-high" lib bin`.
  - Casos límite de `classify` y `parseResult` con Node, solo sobre funciones puras.
- No ejecuté `cursor-agent`. Auto-review bloqueó una comprobación sin modelo de la allowlist, así que la dejo pendiente para QA (sección 5).

## 2. Cumplimiento de la especificación

| CA | Estado | Evidencia |
|---|---|---|
| CA-01 | Cumple | La rama Grok está en `lib/delegate.js:128-133`. `deepEqual` exacto de lectura y escritura en la prueba CA-01. |
| CA-02 | Cumple | La rama de la CLI de Cursor (`:135-139`) no tiene ninguna línea `+/-` en el diff. `deepEqual` en CA-02. La prueba previa sin `flavor` sigue sin cambios. |
| CA-03 | Cumple | `GROK_READ_TOOLS` (`:28`) es exactamente el conjunto de RN-03 y `GROK_READ_DENY` (`:29`) tiene las seis meta-herramientas. `--disallowed-tools` va solo en lectura (`:130`, `mode !== 'write'`). La prueba escribe la lista a mano y comprueba que la intersección esté vacía. |
| CA-04 | Cumple | En escritura no hay `--tools`, `--disallowed-tools`, `--add-dir` ni `--allow`. |
| CA-05 | Cumple | `--resume` solo si `sessionId` es verdadero (`:131`). Con `''` no se envía. No hay `-s` ni `--session-id`. |
| CA-06 / CA-07 | Cumple | `modelFor` (`:78-82`). `''` toma el defecto. La variable de entorno gana al defecto. El modelo explícito se reenvía tal cual. Claude sigue con `AGENTS_RAM_CLAUDE_MODEL` o `sonnet`. |
| CA-08 | Cumple | El `deepEqual` previo se conserva; solo se renombra la prueba. |
| CA-09 | Cumple | Hay objeto pretty-printed con anidados, ruido con `{` y llaves dentro de cadenas. También comprobé a mano CRLF, que funciona. |
| CA-10 | Cumple | `type: "error"` falla con el código 0 y con el 1, y el mensaje es el `message`. |
| CA-11 | Cumple | `is_error: true` devuelve `result`. Si falta `is_error` no hay éxito (S-02). Si `is_error` es la cadena `"false"`, también falla, que es lo correcto. |
| CA-12 | Cumple | `permission required` en stderr con código 0 y un `result` válido da error, y el mensaje cita la línea de permiso. |
| CA-13 | Cumple | Otro aviso de stderr no anula el éxito. Un código 1 con objeto de éxito es éxito. |
| CA-14 | Cumple | La salida ilegible con stderr vacío da `terminó con código 0`. |
| CA-15 | Cumple | La rama Claude (`:141-150`) no tiene ninguna línea en el diff. Hay regresión de la salida real de Claude y `flavor` no le afecta. D-4 está aceptada. |
| CA-16 | Cumple | (a) Solo cambian cuatro archivos. (b) El diff no menciona `curl`, `ln -s` ni los enlaces como remedio. El mensaje de instalación de `:262` ya existía y la spec pide conservarlo. (c) La descripción MCP contiene `grok-4.7-high`, `cursor-grok-4.6-high`, `sonnet` y `AGENTS_RAM_CURSOR_MODEL`. (d) La frase del README coincide con RF-10. (e) El literal `'grok-4.7-high'` solo aparece en `DEFAULT_MODELS` (`lib/delegate.js:26`). En `bin/mcp.js:32` está en la lista de ejemplos y en la interpolación, y en `bin/delegate.js:3` en un comentario previo. |
| RNF-02 | Cumple | `PROBE_TIMEOUT_MS = 5000`. Al vencer el plazo, el temporizador hace `SIGKILL` y resuelve `null` sin esperar a `close` (`:104-107`). La guarda `settled` resuelve una sola vez. `error` resuelve `null`. Un código distinto de 0 no se toma por Grok (`:122`). Ver CR-003 sobre la prueba. |

Comprobé a mano el orden de argv de lectura en Grok, como pide el plan en la sección 4:

`-p --output-format json --cwd <cwd> --model <m> --always-approve --tools read_file,hashline_read,grep,hashline_grep,list_dir --disallowed-tools search_tool,use_tool,CallMcpTool,GetMcpTools,FetchMcpResource,ListMcpResources [--resume <id>] <prompt>`

Coincide con la tabla del plan.

## 3. Hallazgos

No hay hallazgos BLOCKER, CRITICAL, HIGH ni MEDIUM.

### CR-001 · LOW · performance
- **Ubicación:** `lib/delegate.js:154-198` (`jsonObjects` y `closingBrace`).
- **Evidencia:** 20 000 líneas `{ x` sin cerrar seguidas de un objeto válido tardan unos 8,9 s en `parseResult`. 2 MB de texto normal tardan 6 ms.
- **Problema:** cada `{` sin cerrar al inicio de una línea recorre el resto de stdout, así que el peor caso es cuadrático. El plan aceptó «lineal por candidato».
- **Impacto:** bajo. La salida `json` de Grok, de la CLI de Cursor y de Claude es un solo objeto, y la ruta normal es lineal.
- **Recomendación:** opcional. Se puede acotar el número de candidatos fallidos o anotar el límite. No bloquea.

### CR-002 · LOW · correctness
- **Ubicación:** `lib/delegate.js:211-222` (`classify`).
- **Evidencia:** con un objeto de éxito válido seguido de `{"type":"x","result":1}`, el resultado es `{ ok: false, why: 'terminó con código 0' }`.
- **Problema:** `res` es el último objeto que cumple `isResult` (`type === 'result'` o la clave `result`). Un objeto posterior con la clave `result` y otro `type` tapa el objeto de éxito. RN-06 dice que hay éxito si stdout «contiene un objeto» `type: "result"` con `is_error: false`, y el mensaje de error resultante engaña. El plan define esta lógica así, de modo que es un hueco del diseño, no una desviación.
- **Impacto:** teórico. En formato `json`, Grok emite un único objeto.
- **Recomendación:** opcional. En `classify`, se puede elegir el último objeto con `type === 'result'` y dejar `isResult` solo en `parseResult`. No bloquea.

### CR-003 · LOW · testing
- **Ubicación:** `test/delegate.test.js`, prueba «RNF-02» (script `lento`).
- **Evidencia:** el script es `exec sleep 5`. `SIGKILL` mata a `sleep` directamente y `close` llega enseguida.
- **Problema:** la prueba no distingue entre «resuelve `null` al vencer el plazo» y «resuelve al llegar `close` después de matar». No cubre el caso que justifica el diseño: un nieto que retiene las tuberías. El código es correcto (`:104-107`), pero la garantía no está fijada.
- **Recomendación:** opcional. Una variante sin `exec` (por ejemplo `sleep 5` como hijo de `sh`, que mantiene stdout abierto tras matar al `sh`) demostraría que se resuelve en menos de 2 s sin esperar a `close`. No bloquea.

## 4. Evaluación de arquitectura

- Se sigue PLAN-002 sin desviaciones. Hay piezas puras (`modelFor`, `flavorFromVersion`, `argsFor`, `parseResult`, `classify`) y una sola pieza nueva con proceso (`probeVersion`).
- `delegate()` compone las piezas en el orden del plan: la sonda va antes de `delegationStarted` y de `t0`, y la clasificación en línea desaparece.
- Las exportaciones son las del plan. `GROK_READ_*` no se exportan.
- `DEFAULTS` se elimina, y no tenía consumidores. `bin/mcp.js` interpola `DEFAULT_MODELS` (D-3).
- Las firmas de `delegate()` y `available()` no cambian. `bin/delegate.js` no se toca.
- Sin dependencias nuevas (RNF-05).

## 5. Evaluación de seguridad (revisión estática limitada; no es una auditoría completa)

- **Lectura en Grok.** `--always-approve` solo va acompañado de la allowlist cerrada y de la denylist de las meta-herramientas MCP. `--disallowed-tools` gana sobre `--tools`, según la guía (`:149`). La allowlist no incluye shell, edición, web, `todo_write` ni `task`.
- **Escritura en Grok.** Tiene el mismo privilegio que el `--force` actual. No se pasa `--add-dir`, `--allow` ni `--deny`.
- **Entrada.** `spawn` no usa shell, así que un modelo o un `sessionId` arbitrarios son un solo elemento de argv. La sonda no recibe ningún dato del llamador, salvo `cwd`.
- **Riesgo residual R-1. No es un defecto del código: el código cumple la spec al pie de la letra.**
  - La guía dice que un id de `--tools` que no se reconozca «deja disponibles las demás herramientas» (`:121`). Con `--always-approve`, un id desconocido convertiría la lectura en acceso completo.
  - El binario local es `[unified]`, es decir, la ruta daemon. Para esa ruta, la guía confirma `read_file`/`hashline_read` y `grep`/`hashline_grep` (`:111-112`), pero no nombra `list_dir` de forma explícita.
  - No pude comprobarlo empíricamente.
  - **QA debe verificarlo antes de cerrar:** en una ejecución real de lectura, stderr no debe contener ningún aviso de entrada de `--tools` que «names no tool» para esos cinco ids. Si aparece, se vuelve a la spec (RN-03), no se arregla en silencio.

## 6. Evaluación de pruebas

- Las pruebas nuevas cubren CA-01…CA-15 y RNF-02 con aserciones de comportamiento: `deepEqual` exacto de argv, conjuntos exactos, mensajes con `match` y casos negativos (código distinto de 0, sonda `null`, `is_error` ausente y `sessionId` vacío).
- `withEnv` restaura las variables de entorno en `finally`.
- No se debilitó ni desactivó ninguna prueba previa. La del parser de una línea solo cambia de nombre.
- Ninguna prueba ejecuta `cursor-agent`, `agent` ni `claude`:
  - Las pruebas de argv y del clasificador son puras.
  - La de la sonda ejecuta dos scripts temporales propios.
  - La de «CLI ausente» deja `PATH=''` y apunta `HOME` a una carpeta temporal, así que `which` falla antes de llegar a la sonda.
- El hueco menor de la prueba de la sonda está en CR-003. El cableado de `delegate()` no tiene prueba de punta a punta (D-2); lo revisé a mano y es correcto.

## 7. Observaciones positivas

- Las ramas de Cursor y Claude quedan byte a byte iguales: el diff no tiene ninguna línea `+/-` en ellas.
- El modelo por defecto está en un solo sitio, y la descripción MCP se deriva de él.
- La sonda resuelve en el temporizador sin depender de `close`, es asíncrona y no bloquea el servidor MCP.
- La precedencia del mensaje de error sigue RN-07 exactamente.
- Las pruebas escriben a mano las listas de herramientas, así que detectan cualquier cambio de las constantes.

## 8. Decisión

**APPROVE_WITH_NITS.** Los tres hallazgos son LOW y no bloquean. R-1 queda como verificación obligatoria de QA en la puerta de cierre.

## 9. Correcciones requeridas

Ninguna obligatoria. CR-001, CR-002 y CR-003 son opcionales, a criterio del líder.
