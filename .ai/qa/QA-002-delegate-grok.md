# QA Validation Report: QA-002 (SPEC-002 / PLAN-002 delegate-grok)

> Hecho por: software-qa · grok-4.7-high · Cursor · 2026-12-06

## 1. Change under test

- Repositorio `agents-ram`, rama `main`, HEAD `cd4ae08`, cambios sin commit.
- Diff revisado: `git diff` (sha256 `d295abe318d833ec2041865e075309f2d794f390a736b93fc20a98b734816b87`). Coincide con el diff de CR-002.
- Archivos del diff (`git diff --name-only`, solo estos cuatro):
  - `README.md`
  - `bin/mcp.js`
  - `lib/delegate.js`
  - `test/delegate.test.js`
- Entradas: SPEC-002 (CA-01…CA-16), PLAN-002, CR-002 (`APPROVE_WITH_NITS`; CR-001, CR-002 y CR-003 son LOW y no obligatorios).
- QA no modificó `lib/`, `bin/`, `README.md` ni pruebas de producción. El único archivo escrito por esta validación es este informe.

## 2. Environment

- Linux, Node `v22.14.0`, carpeta `/home/jair/proyectos/agents-ram`.
- `npm test` es `AGENTS_RAM_CODE_TOOLS=0 node --test test/*.test.js` (`package.json`).
- Binario local, solo para identificar la instalación (no se lanzó un modelo): `cursor-agent` y `agent` resuelven a `/home/jair/.grok/downloads/agent-host-2.0.13-linux-x86_64`. `cursor-agent --version` imprimió `grok 2.0.13 (c886b8920efa, public 1.0.104) [unified]` y salió con código 0.
- `cursor-agent --help` describe `--tools` como allowlist, pero no enumera ids de herramienta.
- No se ejecutó `grok -p`, `cursor-agent -p`, `agent` con prompt ni `agent_delegate`. No hay red ni modelo en las pruebas.

## 3. Requirements traceability

| CA | Prueba o comprobación | Resultado | Evidencia |
| --- | --- | --- | --- |
| CA-01 | `test/delegate.test.js` «CA-01: --version con grok arma el protocolo headless en lectura y escritura» | PASS | Subtest ok. `flavorFromVersion` con el texto `grok 2.0.13 (…) [unified]` y con `GROK` en stderr. `deepEqual` de lectura y escritura; prompt último; sin `--trust`, `--workspace`, `--force` ni `--mode`. |
| CA-02 | «CA-02: sin grok, sonda fallida o código distinto de 0 se quedan los flags de Cursor» | PASS | Subtest ok. Versión sin `grok`, código 1 con `grok` en la salida, y sonda `null` dan `cursor`. Lectura `--mode ask` + `--workspace`; escritura `--force` + `--workspace`; sin `--always-approve`, `--cwd`, `--tools` ni `--disallowed-tools`. |
| CA-03 | «CA-03: la lectura de Grok usa el conjunto cerrado de herramientas» | PASS | Subtest ok. El conjunto escrito a mano en la prueba es `read_file`, `hashline_read`, `grep`, `hashline_grep`, `list_dir`. La denylist incluye las seis meta-herramientas. Shell, edición y web no están en `--tools`. La intersección allow/deny está vacía. |
| CA-04 | «CA-04: la escritura de Grok aprueba y no abre otra carpeta ni la allowlist» | PASS | Subtest ok. Hay `--always-approve`. No hay `--tools`, `--disallowed-tools`, `--add-dir`, `--allow`, `--trust`, `--workspace`, `--force` ni `--mode`. |
| CA-05 | «CA-05: Grok reanuda con --resume y la carpeta va en --cwd» | PASS | Subtest ok. Con sesión `abc`, `--resume` vale `abc`, `--cwd` es `/w`, no hay `--session-id` ni `-s`, el prompt queda último. Sin sesión y con `sessionId: ''` no hay `--resume`. |
| CA-06 | «CA-06: el defecto de Grok es grok-4.7-high, salvo variable o modelo explícito» | PASS | Subtest ok. Sin variable: `grok-4.7-high` (también con modelo `''`). Con `AGENTS_RAM_CURSOR_MODEL=otro`: `otro`. Explícito `cursor-grok-4.6-high` se reenvía, con variable y sin ella. |
| CA-07 | «CA-07: la CLI de Cursor sigue en cursor-grok-4.6-high y Claude en sonnet» | PASS | Subtest ok. Cursor sin variable: `cursor-grok-4.6-high` (flavor `cursor` y `undefined`). Con variable: `otro`. Claude sin `AGENTS_RAM_CLAUDE_MODEL`: `sonnet`. Explícito `opus` se reenvía. |
| CA-08 | «el resultado se lee del último objeto JSON» (prueba previa renombrada; PLAN-002 §9) | PASS | Subtest ok. Una línea `{"type":"result","result":"hola","session_id":"s1","is_error":false}` devuelve ese objeto. `parseResult('nada')` es `null`. |
| CA-09 | «CA-09: un objeto pretty-printed se lee entero, también con llaves dentro de cadenas» | PASS | Subtest ok. Texto `informe`, sesión `abc123`, `classify` en éxito y sin `terminó con código 0`. El fixture con llaves dentro de la cadena recupera el texto exacto. |
| CA-10 | «CA-10: type error es fallo y el mensaje es el del objeto» | PASS | Subtest ok. Código 0 y código 1: `ok === false` y el mensaje contiene `Couldn't start session: x`. |
| CA-11 | «CA-11: is_error true devuelve el result; sin is_error no hay éxito» | PASS | Subtest ok. El mensaje contiene `falló el turno`. Sin `is_error` no hay éxito (S-02). |
| CA-12 | «CA-12: permission required con código 0 es error» | PASS | Subtest ok. Objeto de éxito + stderr de permiso: error, y el mensaje contiene `permission required`. |
| CA-13 | «CA-13: otra advertencia no anula el éxito; el código no manda» | PASS | Subtest ok. Aviso `names no tool` con objeto de éxito: éxito y texto `listo`. Código 1 con objeto de éxito: éxito. Código 1 sin objeto y stderr `boom`: error con `boom`. |
| CA-14 | «CA-14: stdout ilegible y stderr vacío conservan «terminó con código 0»» | PASS | Subtest ok. `why === 'terminó con código 0'`. |
| CA-15 | Pruebas previas de Claude y de prompts, más «CA-15: la salida real de Claude se clasifica igual y flavor no le cambia los argumentos» | PASS | Las tres subpruebas ok. Lectura niega `Edit,Write` y el prompt va tras `--`. Escritura usa `--permission-mode acceptEdits` y no permite `git push` ni `git commit`. El prompt de escritura prohíbe commit, push y despliegue; el de lectura prohíbe editar y delegar otra vez. `flavor: 'grok'` no cambia los argv de Claude. La salida real de una línea se clasifica igual. |
| CA-16 | Comprobación manual (no es un test de Node) | PASS | (a) `git diff --name-only` lista solo los cuatro archivos de arriba. (b) `git diff` no contiene `curl`, `ln -s`, `~/.local/bin`, `~/.grok/bin` ni `cursor.com/install`. (c) `tools/list` de `bin/mcp.js` devuelve la descripción de `model` citada en la sección 4. (d) `README.md:286` cumple RF-10. (e) `rg -n "'grok-4\.7-high'" lib bin` solo acierta en `DEFAULT_MODELS` (`lib/delegate.js:26`). |
| RNF-02 | «RNF-02: la sonda reconoce grok y resuelve null si el plazo vence» | PASS | Subtest ok en Linux (no saltada). `PROBE_TIMEOUT_MS` es 5000 (`lib/delegate.js:28`), dentro del tope de 10 s de la prueba. El caso del nieto que retiene tuberías sigue siendo el nit CR-003, no un fallo de esta prueba. |

RN-10: ninguna prueba de `test/delegate.test.js` ejecuta `cursor-agent`, `agent` ni `claude`. Los argv y el clasificador son puros. La sonda usa dos scripts temporales (`ver`, `lento`). La prueba de CLI ausente pone `PATH=''` y un `HOME` temporal.

## 4. Executed tests

### `node --test test/delegate.test.js`

Código de salida 0. Contadores:

```
# tests 20
# suites 0
# pass 20
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 393.558246
```

Las 20 subpruebas imprimieron `ok`: las cinco previas (Cursor, Claude, instrucciones, parser de una línea, recursión y CLI ausente), CA-01…CA-07, CA-09…CA-15 y RNF-02. CA-08 es la prueba previa del parser, renombrada.

### `npm test`

Código de salida 0. Contadores:

```
# tests 114
# suites 0
# pass 114
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 16346.383257
```

Las 114 subpruebas imprimieron `ok`, incluidas las 20 de `test/delegate.test.js`.

### `git diff --name-only` y alcance

```
README.md
bin/mcp.js
lib/delegate.js
test/delegate.test.js
```

`git diff --stat`: 4 files changed, 405 insertions(+), 29 deletions(-). `package.json` no está en el diff (RNF-05: sin dependencia nueva). El diff no toca enlaces ni reinstala la CLI: la búsqueda en `git diff` de `curl`, `ln -s`, `~/.local/bin`, `~/.grok/bin` y `cursor.com/install` no devolvió líneas. `git status --short` solo marca esos cuatro archivos modificados, más los artefactos sin seguimiento `.ai/specs`, `.ai/plans` y `.ai/reviews` de SPEC-002 (y, al cerrar, este informe).

### RF-10 (README y descripción de `model`)

`README.md:286`:

> `to: "cursor"` runs `cursor-agent` (or `agent`). If its `--version` says `grok`, the bridge speaks Grok's headless protocol and the default model is `grok-4.7-high`; with the Cursor CLI it stays `cursor-grok-4.6-high`. `AGENTS_RAM_CURSOR_MODEL` overrides that default when no `model` is passed; a `model` you pass is sent as is. `to: "claude"` uses `sonnet`.

Cubre las cinco frases de RF-10: defecto Grok `grok-4.7-high`, defecto de la CLI de Cursor `cursor-grok-4.6-high`, `AGENTS_RAM_CURSOR_MODEL` anula el defecto si no hay modelo, un modelo explícito se envía tal cual, y Claude sigue en `sonnet`.

Comando (código 0):

```
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | node bin/mcp.js
```

La descripción publicada de `model` en `agent_delegate` quedó:

> Modelo. Cursor: p. ej. cursor-grok-4.6-high, grok-4.7-high, claude-sonnet-5-thinking-high. Claude: sonnet, opus, haiku. Sin modelo: grok-4.7-high si el binario de cursor es Grok, cursor-grok-4.6-high si es la CLI de Cursor (AGENTS_RAM_CURSOR_MODEL cambia ese defecto); sonnet en Claude. Un modelo explícito se envía tal cual.

El defecto sale de `DEFAULT_MODELS`, no de un segundo literal. `rg -n "'grok-4\.7-high'" lib bin` solo imprime `lib/delegate.js:26`.

### Ids de `--tools` sin modelo

`cursor-agent --help` no lista `read_file`, `hashline_read`, `grep`, `hashline_grep` ni `list_dir`.

La guía instalada en este PC sí los nombra:

- `~/.grok/docs/user-guide/14-headless-mode.md:85`: el ejemplo de solo lectura es `--tools "read_file,grep,list_dir"`.
- Misma guía, líneas 111-112: `read_file` y `hashline_read`, y `grep` y `hashline_grep`, nombran la misma herramienta de archivo «whichever file toolset is on».
- `~/.grok/docs/user-guide/01-getting-started.md` (tabla Tools) y `22-permissions-and-safety.md` (Read-Only Tools) incluyen `read_file`, `grep` y `list_dir`.
- `~/.grok/docs/user-guide/10-hooks.md`: `Glob` y `LS` mapean a `list_dir`; `List` mapea a `list_dir`.

En el binario de esta máquina (`agent-host-2.0.13-linux-x86_64`, 323479032 bytes) esas cadenas aparecen: `read_file` 103, `hashline_read` 9, `grep` 372, `hashline_grep` 7, `list_dir` 63. Eso muestra que el build las contiene. No demuestra que la ruta `[unified]` acepte cada id de `--tools` sin el aviso `names no tool`: ese aviso solo lo imprime `grok -p`, y no se lanzó.

## 5. Defects

Ningún defecto nuevo. Las 20 pruebas del criterio y las 114 de `npm test` pasaron.

Los tres LOW de CR-002 se mantienen como observaciones no bloqueantes. QA no los reclasifica y no los reprodujo aparte de la batería definida:

- **CR-001 · LOW.** Escaneo cuadrático de `jsonObjects` ante ruido con `{` sin cerrar. La salida `json` prevista es un solo objeto. La batería no incluye ese peor caso.
- **CR-002 · LOW.** Un objeto posterior con la clave `result` y otro `type` puede tapar un éxito. El plan define esa elección del último objeto. En formato `json` hay un solo objeto.
- **CR-003 · LOW.** La prueba RNF-02 mata `sleep` con `exec sleep 5` y no retiene las tuberías con un nieto. El subtest definido pasó (resolvió `null` en menos de 2 s). La garantía del nieto sigue sin estar fijada por una prueba.

## 6. Regression assessment

Verificado con `npm test`: 114/114, código 0. Entran las pruebas previas de delegación (argumentos de Cursor sin `flavor`, Claude, prompts, recursión y CLI ausente) y el resto de `test/*.test.js`.

No cubierto por esta ejecución: el cableado de punta a punta de `delegate()` (D-2 del plan; la revisión lo dio por correcto a mano), una delegación real, Windows (la sonda RNF-02 se salta en `win32`; aquí corrió) y el caso del nieto de CR-003.

## 7. Residual risks

- **R-1 (abierto, no es fallo de CA).** No se observó el stderr de un `--tools` real en la ruta `[unified]` de este PC. La guía headless y el binario local nombran los cinco ids, y la misma guía dice que un id desconocido deja el resto de herramientas disponibles. Confirmar que ninguno de los cinco imprime `names no tool` exige `grok -p` y un modelo; esta puerta lo prohíbe. Si en un humo posterior apareciera ese aviso, el arreglo vuelve a RN-03, no a un parche silencioso.
- **CR-003.** La prueba de la sonda no distingue «resuelve al vencer el plazo» de «resuelve al llegar `close`» cuando un nieto retiene las tuberías.
- **D-2.** `delegate()` no tiene prueba automática de composición. Lo cubrió la revisión, no esta ejecución.
- **CR-001 y CR-002.** Siguen siendo huecos teóricos del parser y del clasificador sobre salidas que el formato `json` documentado no emite.

## 8. Recommendation

Aceptar el cambio en la puerta de QA. CA-01…CA-16 están cubiertos por pruebas ejecutadas o por la comprobación manual de esta sección, con código 0 en `node --test test/delegate.test.js` y en `npm test`. No hay defectos BLOCKER, CRITICAL, HIGH ni MEDIUM abiertos. Los tres LOW de CR-002 no son correcciones obligatorias. R-1 queda documentado y no invalida un criterio de aceptación.

## 9. Final status

**QA_PASSED**

- `node --test test/delegate.test.js`: 20 pruebas, 20 pass, 0 fail, código 0.
- `npm test`: 114 pruebas, 114 pass, 0 fail, código 0.
- Informe: `.ai/qa/QA-002-delegate-grok.md`.
