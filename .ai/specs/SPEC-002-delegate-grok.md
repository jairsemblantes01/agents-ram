# Especificación SPEC-002: Delegar a Grok por el protocolo headless

> Hecho por: software-analyst · grok-4.7-high · Cursor · 2026-12-06

## 1. Estado

READY_FOR_ARCHITECTURE.

La petición y las nueve reglas de la sección 7 están confirmadas por el usuario. No hay decisiones de negocio abiertas que cambien la solución (sección 13).

## 2. Contexto y problema

`agent_delegate` (`lib/delegate.js`) habla con el destino `to: "cursor"` como si el binario fuera la CLI de Cursor. En este PC `cursor-agent` y `agent` son enlaces a `~/.grok/bin/agent-host` (`grok 2.0.13`). El proceso arranca con flags que ese binario no entiende, la delegación no devuelve el texto del agente y el líder ve `MCP task (agents-ram/agent_delegate) failed`.

Hechos confirmados (no redescubrir; son la evidencia de esta especificación):

- `cursor-agent --version` imprime `grok 2.0.13 (...)`.
- `cursor-agent --help` no tiene `--trust`, `--workspace`, `--force` ni `--mode`.
- Sí tiene: `-p` / `--single`, `--output-format json`, `--cwd`, `--always-approve`, `--tools`, `--disallowed-tools`, `-r` / `--resume`, `-m` / `--model`.
- `--output-format json` emite un objeto con `type: "result"`, `result`, `session_id` e `is_error`. Puede ocupar varias líneas.
- Sin `--always-approve`, una herramienta que pide permiso se niega, el proceso sale con código 0 y stderr dice `permission required: … was not run, as a headless run cannot ask for approval`.
- En la base local, delegaciones recientes a `cursor-grok-4.6-high` fallaron con ese texto o con `terminó con código 0`.
- El código actual, para `to: "cursor"`, arma `-p --output-format json --trust --workspace <cwd> --model <model>`, luego `--force` (escritura) o `--mode ask` (lectura), y `--resume <id>` si hay sesión. El modelo por defecto es `process.env.AGENTS_RAM_CURSOR_MODEL || 'cursor-grok-4.6-high'` (`lib/delegate.js` líneas 22-24 y 74-81).
- `parseResult` solo acepta una línea JSON (`lib/delegate.js` líneas 94-104). Un objeto pretty-printed no se reconoce y, con código 0 y stderr vacío, el error queda `terminó con código 0` (líneas 152-155). El síntoma está cubierto por `test/delegate.test.js` líneas 41-45, que solo fijan el caso de una línea.

El mismo objeto y el mismo aviso de permiso están documentados en la guía headless de Grok instalada en este PC (`~/.grok/docs/user-guide/14-headless-mode.md`: formato `json` con `type` / `result` / `session_id` / `is_error`; objeto `{"type":"error","message":...}`; sección «Always-approve for automation», que fija el texto `permission required:` y el código de salida 0). Esa guía es la referencia del protocolo. No forma parte del repositorio y no hay que copiarla.

Contrato público que hoy contradice el modelo nuevo y hay que alinear (sección 5):

- `README.md` línea 286: `to: "cursor"` usa `cursor-grok-4.6-high` por defecto.
- `bin/mcp.js` línea 32: la descripción del parámetro `model` dice «Por defecto cursor-grok-4.6-high / sonnet».

El camino `to: "claude"` (`lib/delegate.js` líneas 82-91, `test/delegate.test.js` líneas 22-30) no interviene en el fallo.

## 3. Objetivo

Cuando el binario resuelto para `to: "cursor"` sea Grok, `agent_delegate` habla el protocolo headless de Grok y devuelve el texto de `result` (o un error reconocible). Cuando ese binario siga siendo la CLI de Cursor, los argumentos quedan como están hoy. El destino Claude no cambia.

## 4. Actores y permisos

- **Líder** (Claude Code, Cursor u otro cliente MCP): llama a `agent_delegate` con `to: "cursor"` o `to: "claude"`. No cambia de permisos.
- **Delegado Cursor/Grok**: lee o edita solo dentro de la carpeta de proyecto que ya recibe la delegación. No hace commit, push ni despliegue (el prompt de escritura ya lo prohíbe: `lib/delegate.js` líneas 65-67). No gana carpetas ni reglas de permiso nuevas fuera de esa carpeta.
- **Delegado Claude**: sin cambios de permisos ni de argumentos.
- Quien ya está dentro de una delegación sigue sin poder delegar otra vez (`AGENTS_RAM_DELEGATE_DEPTH`, máximo 1).

## 5. Alcance

### Incluye

- Detección Grok frente a CLI de Cursor, y los argumentos de cada camino, para `to: "cursor"` en lectura y escritura.
- Modelo por defecto según el binario, la variable `AGENTS_RAM_CURSOR_MODEL` y un modelo explícito del llamador.
- Lectura del objeto JSON de stdout en una o varias líneas, y la clasificación éxito/error (incluido `permission required` con código 0 y `type: "error"`).
- Pruebas de argumentos y del parser en `test/delegate.test.js`, sin llamar a ningún modelo y sin ejecutar `cursor-agent`, `agent` ni `claude`.
- La mención pública del modelo por defecto en `README.md` (sección Agent bridge) y en la descripción del parámetro `model` de `agent_delegate` en `bin/mcp.js`.

Archivos previstos (el arquitecto puede ajustar la lista si el comportamiento cabe en otros módulos, sin ampliar el alcance funcional):

- `lib/delegate.js`
- `test/delegate.test.js`
- `README.md` (solo el párrafo del puente que fija el modelo por defecto)
- `bin/mcp.js` (solo el texto de la descripción de `model`)

`docs/TECHNICAL.md` no describe hoy ese modelo. No hace falta una sección nueva. Si el cambio lo menciona, el texto debe coincidir con RN-05.

### No incluye

- Reinstalar la CLI de Cursor, cambiar enlaces en `~/.local/bin` o en `~/.grok/bin`, ni documentar esa reinstalación como remedio.
- Cualquier cambio de argumentos, permisos, modelo o parser de `to: "claude"`.
- Cambiar el texto del prompt de lectura/escritura, el tope de recursión, el registro en memoria o el panel Agentes, salvo que una frase cite el modelo por defecto y haya que alinearla con RN-05.
- Traducir o reescribir un modelo que el llamador haya pasado (aunque sea `cursor-grok-4.6-high` contra un binario Grok).
- Formatos `streaming-json`, `stream-json` o `streaming-messages-json`.
- `--add-dir`, reglas `--allow` / `--deny` de rutas, y cualquier permiso nuevo fuera de la carpeta del proyecto.
- Sandbox, `--yolo` o `--permission-mode` como sustituto del flag acordado `--always-approve`.
- Llamar a un modelo, en pruebas o como paso de aceptación.

## 6. Flujo esperado

1. El llamador pide `to: "cursor"` con `mode` `read` (defecto) o `write`, tarea, y de forma opcional modelo, `session_id` y carpeta.
2. Se resuelve el mismo binario que hoy (`cursor-agent` y, si no está, `agent`, buscando en `PATH` y en `~/.local/bin`).
3. Se ejecuta ese binario con `--version`, sin prompt y sin esperar el plazo de la delegación (15 min). Si la salida (stdout o stderr) contiene `grok` sin distinguir mayúsculas, el destino de esta llamada es Grok. Si no lo contiene, si el proceso falla o si no termina, el destino es la CLI de Cursor.
4. Se elige el modelo (RN-05) y se arma el prompt actual.
5. **CLI de Cursor:** los argumentos siguen siendo los de hoy (RN-02). **Grok:** los argumentos son los de RN-03 o RN-04.
6. Al cerrar el proceso se lee el objeto JSON completo de stdout (una línea o varias) y se clasifica (RN-06, RN-07).
7. Éxito: el llamador recibe el texto de `result` y, si viene, `session_id`, para poder reanudar con `--resume`. Error: la delegación falla con un mensaje que explica la causa (permiso, `message` del objeto error, o el respaldo actual). No se presenta como respuesta válida un objeto de error ni un aviso `permission required`.

## 7. Reglas de negocio

Confirmadas por el usuario, salvo RN-03 en el detalle de la lista de herramientas y RN-07 en el detalle del mensaje, que aplican esas reglas usando la guía headless citada.

- **RN-01 Detección.** El destino de `to: "cursor"` es Grok solo si `--version` del binario resuelto contiene `grok` (sin distinguir mayúsculas). En cualquier otro resultado de esa sonda se usan los argumentos actuales de la CLI de Cursor, sin cambios. La sonda no usa el timeout de 15 minutos de la delegación.
- **RN-02 CLI de Cursor, intacta.** Con destino CLI de Cursor, lectura y escritura, los argumentos siguen siendo: `-p`, `--output-format`, `json`, `--trust`, `--workspace`, `<cwd>`, `--model`, `<model>`; en escritura `--force` y en lectura `--mode` `ask`; `--resume` `<id>` solo si el llamador pasó sesión; el prompt es el último argumento. No se añaden `--always-approve`, `--cwd`, `--tools` ni `--disallowed-tools`.
- **RN-03 Grok, lectura.** Argumentos: `-p`, `--output-format` `json`, `--cwd` `<carpeta del proyecto>`, `--model` `<model>`, `--always-approve`, y una allowlist `--tools` que es exactamente este conjunto cerrado: `read_file`, `hashline_read`, `grep`, `hashline_grep`, `list_dir`. Esas cinco son las de solo lectura que nombra la guía: el ejemplo «Only allow read-only tools» (`read_file`, `grep`, `list_dir`) y los alias que «name the same file tool» (`hashline_read`, `hashline_grep`). No entran `web_search`, `web_fetch`, `todo_write`, la shell (`run_terminal_cmd` / `run_terminal_command`), ni herramientas de edición (`search_replace`, `hashline_edit`, `write`, `StrReplace`, `Delete`). Como la misma guía dice que las meta-herramientas MCP siguen disponibles salvo que se nieguen, la lectura también pasa `--disallowed-tools` con `search_tool`, `use_tool`, `CallMcpTool`, `GetMcpTools`, `FetchMcpResource` y `ListMcpResources`. No se añaden nombres que esa guía no reconozca como id de herramienta (`Read`, `Grep`, `Glob`, `LS`): un `--tools` con un nombre desconocido deja el resto de herramientas disponibles. No se edita ni se ejecutan comandos. El prompt de lectura actual se mantiene.
- **RN-04 Grok, escritura.** Argumentos: `-p`, `--output-format` `json`, `--cwd` `<carpeta del proyecto>`, `--model` `<model>`, `--always-approve`. No se pasa `--tools` de solo lectura (la escritura debe poder editar). No se pasa `--add-dir` ni ninguna regla que conceda rutas fuera de la carpeta del proyecto. No se pasan `--trust`, `--workspace`, `--force` ni `--mode`. El prompt de escritura actual sigue prohibiendo commit, push y despliegue; no se añaden otras prohibiciones de negocio.
- **RN-05 Modelo.** Si el llamador pasa modelo (cadena no vacía), se reenvía tal cual en los dos destinos de `to: "cursor"` y en Claude. Si no lo pasa y el destino es Grok, el defecto es `grok-4.7-high`, salvo que `AGENTS_RAM_CURSOR_MODEL` tenga valor: esa variable lo anula. Si no lo pasa y el destino es la CLI de Cursor, el defecto sigue siendo `AGENTS_RAM_CURSOR_MODEL` o, si no existe, `cursor-grok-4.6-high`. Claude no cambia: `AGENTS_RAM_CLAUDE_MODEL` o `sonnet`.
- **RN-06 Éxito.** Hay éxito solo si stdout contiene un objeto JSON con `type` igual a `result` e `is_error` igual a `false`, y stderr no contiene el texto `permission required`. El texto devuelto es el de `result`. El `session_id` devuelto es el de ese objeto (o ninguno si falta). El código de salida no convierte en éxito un objeto que no cumpla esto, ni anula un objeto que sí lo cumpla. Un aviso en stderr que no sea `permission required` no anula ese éxito.
- **RN-07 Error.** Es error cualquiera de estos casos: no hay objeto de éxito; `is_error` no es `false`; hay un objeto `type: "error"`; el código de salida no es 0 y no hay objeto de éxito; stderr contiene `permission required` (aunque el código sea 0 y haya texto en `result`). El mensaje que ve el llamador incluye, en este orden de preferencia: la línea o líneas de stderr que contienen `permission required`; el `message` del objeto `type: "error"`; el `result` si el objeto es `type: "result"` con `is_error` verdadero; si no hay nada de eso, las últimas líneas de stderr, y en último caso `terminó con código <n>` (se conserva para el caso ya visto: código 0, stdout ilegible y stderr vacío).
- **RN-08 Reanudación y carpeta, en Grok.** La carpeta del proyecto va en `--cwd`, nunca en `--workspace`. Reanudar va en `--resume` con el id que devolvió la llamada anterior, nunca en `--session-id` / `-s` (en la guía, `-s` crea una sesión nueva). Sin id, no se envía `--resume`. El prompt es el último argumento.
- **RN-09 Claude.** `to: "claude"` conserva argumentos, herramientas permitidas, modelo por defecto y parser que ya usa. Las reglas nuevas de detección, flags y modelo no se le aplican.
- **RN-10 Pruebas.** `test/delegate.test.js` cubre los dos juegos de argumentos y el parser con salidas fijas. No invoca un modelo ni ejecuta `cursor-agent`, `agent` ni `claude`. La detección se fija desde la prueba (Grok o CLI de Cursor); el resultado no depende de los enlaces de esta máquina.
- **RN-11 Entorno.** No se reinstala la CLI de Cursor ni se modifican enlaces en `~/.local/bin` ni en `~/.grok/bin`.

## 8. Requisitos funcionales

- **RF-01** Detectar Grok con `--version` del binario ya resuelto para `to: "cursor"`, con el criterio de RN-01, antes de armar los argumentos.
- **RF-02** Con destino CLI de Cursor, emitir exactamente el juego de argumentos de RN-02.
- **RF-03** Con destino Grok y modo lectura, emitir los argumentos de RN-03. La unión de los valores de `--tools` es el conjunto cerrado, sin nombres de más ni de menos. `--disallowed-tools` incluye las seis meta-herramientas MCP de RN-03.
- **RF-04** Con destino Grok y modo escritura, emitir los argumentos de RN-04 y ningún flag que conceda otra carpeta.
- **RF-05** Elegir el modelo según RN-05. Una cadena vacía cuenta como «el llamador no pasó modelo» (comportamiento actual de `model || defecto`).
- **RF-06** Aceptar como resultado tanto una línea JSON como un objeto pretty-printed de varias líneas, anidado, aunque la última línea sea solo `}` o esté rodeada de líneas que no son JSON.
- **RF-07** Clasificar éxito y error según RN-06 y RN-07, incluida la pareja código 0 + `permission required` en stderr.
- **RF-08** En éxito, devolver el texto de `result` (recortado, como hoy) y `session_id` para una llamada posterior con `--resume`.
- **RF-09** Dejar `argsFor` / el parser / la clasificación cubiertos por pruebas que no ejecutan el binario (RN-10). Las pruebas ya existentes de Claude, del prompt y de la recursión siguen pasando.
- **RF-10** Actualizar las dos frases públicas citadas en la sección 2 para que digan: si el binario es Grok y no se pasa modelo, el defecto es `grok-4.7-high`; si sigue siendo la CLI de Cursor, sigue `cursor-grok-4.6-high`; `AGENTS_RAM_CURSOR_MODEL` anula ese defecto cuando el llamador no pasa modelo; un modelo explícito se reenvía tal cual. El defecto de Claude sigue siendo `sonnet`.

## 9. Requisitos no funcionales

- **RNF-01** Las pruebas de `test/delegate.test.js` no abren red, no arrancan un modelo y no dependen de que `cursor-agent` exista ni de a qué apunte el enlace.
- **RNF-02** La sonda `--version` termina por sí misma en un plazo corto, muy por debajo de los 15 minutos de la delegación. Si no termina, se aplica el camino CLI de Cursor (RN-01). El plazo concreto lo fija el arquitecto.
- **RNF-03** Un aviso de stderr distinto de `permission required` (por ejemplo, un nombre de herramienta no reconocido) no convierte en fallo un objeto de éxito. Así una advertencia de Grok no repite el fallo «código 0».
- **RNF-04** El fallo de una delegación sigue siendo un error hacia el MCP (el líder no recibe el texto de un objeto `type: "error"` ni un resultado con permiso denegado como si el trabajo hubiera terminado bien).
- **RNF-05** Sin dependencias nuevas.

## 10. Datos y contratos

Entrada de `delegate` / `agent_delegate` (sin campos nuevos):

| Campo | Regla |
| --- | --- |
| `to` | `cursor` o `claude`. Solo `cursor` entra en la detección. |
| `mode` | `read` (defecto) o `write`. |
| `model` | Opcional. Vacío o ausente: RN-05. Presente: se reenvía igual. |
| `session_id` | Opcional. En Grok y en la CLI de Cursor se traduce a `--resume`. |
| `project` / `cwd` | Carpeta de la delegación. En Grok, valor de `--cwd`. En la CLI de Cursor, valor de `--workspace`. |

Salida de éxito (igual que hoy): texto de `result`, `sessionId` tomado de `session_id`, modelo usado, `to`, `mode`, duración.

Stdout de Grok que debe aceptarse (forma reducida del objeto documentado; puede ir en una línea o en varias):

```json
{
  "type": "result",
  "is_error": false,
  "result": "informe",
  "session_id": "abc123"
}
```

Stdout de error documentado:

```json
{"type":"error","message":"Couldn't start session: ..."}
```

Stderr que obliga a error aunque haya objeto `result` y el código sea 0: cualquier texto que contenga `permission required`.

Argumentos que Grok no debe recibir: `--trust`, `--workspace`, `--force`, `--mode`.

Argumentos que la CLI de Cursor no debe recibir en este cambio: `--always-approve`, `--cwd`, `--tools`, `--disallowed-tools`.

## 11. Casos alternativos y errores

- `--version` no imprimible, código distinto de 0, o sonda que no acaba: camino RN-02. No se reintenta con flags de Grok.
- La salida de versión contiene `grok` en otra posición de la frase (por ejemplo `grok 2.0.13 (...)`): es Grok. La regla acordada es esa subcadena, no un número de versión concreto.
- Sesión ausente: no aparece `--resume` ni un valor vacío.
- Modelo explícito `cursor-grok-4.6-high` con binario Grok: se envía ese id. No se sustituye por `grok-4.7-high`.
- `AGENTS_RAM_CURSOR_MODEL` definido y llamador sin modelo: gana la variable, en Grok y en la CLI de Cursor.
- Objeto `type: "result"` con `is_error: true` y código 0: error; el mensaje incluye `result` si viene.
- Objeto `type: "error"` y código 0: error; el mensaje incluye `message`. No se usa como `session_id` (la guía dice que ese objeto no trae `session_id`).
- Código 0, objeto `result` válido, stderr con otra advertencia y sin `permission required`: éxito.
- Código 0, stdout que no es JSON, stderr vacío: error `terminó con código 0`.
- Código distinto de 0 con objeto de éxito y sin `permission required`: éxito (manda el objeto, RN-06).
- Código distinto de 0 sin objeto de éxito: error, con el respaldo de RN-07.
- Binario ausente: se conserva el error actual «No está instalado el CLI de Cursor (cursor-agent)...». No se cambia el consejo de instalación en este trabajo; el arreglo es hablar el protocolo del binario que ya está, no reinstalarlo.
- Profundidad de delegación agotada, `to` inválido, `mode` inválido, tarea vacía, carpeta inexistente: iguales que hoy.
- Claude con los mismos juegos de prueba de argumentos: sin diferencias respecto a `test/delegate.test.js` líneas 22-30.

## 12. Criterios de aceptación

Comando de QA (sin modelo y sin red): `node --test test/delegate.test.js`. Debe terminar con código 0. `npm test` no debe romperse por este cambio. Ninguna prueba ejecuta `cursor-agent`, `agent` ni `claude`.

- **CA-01** Dado un resultado de `--version` que contiene `grok` (el texto real `grok 2.0.13 (...)` vale), cuando se arman los argumentos de `to: "cursor"` en lectura y en escritura, entonces ambos incluyen `-p`, `--output-format` `json`, `--always-approve`, `--cwd` con la carpeta pedida y `--model` con el modelo elegido; el prompt es el último argumento; no aparecen `--trust`, `--workspace`, `--force` ni `--mode`.
- **CA-02** Dado un resultado de `--version` que no contiene `grok`, o una sonda fallida o no terminada, cuando se arman los argumentos de lectura, entonces aparecen `--mode` `ask` y `--workspace` con la carpeta, y no aparecen `--force`, `--always-approve` ni `--cwd`. En escritura aparecen `--force` y `--workspace`, y no aparecen `--mode`, `--always-approve` ni `--cwd`.
- **CA-03** Dado destino Grok y modo lectura, cuando se leen los valores de `--tools`, entonces el conjunto es exactamente `read_file`, `hashline_read`, `grep`, `hashline_grep`, `list_dir`. `--disallowed-tools` incluye `search_tool`, `use_tool`, `CallMcpTool`, `GetMcpTools`, `FetchMcpResource` y `ListMcpResources`. No están `run_terminal_cmd`, `run_terminal_command`, `search_replace`, `hashline_edit`, `write`, `web_search` ni `web_fetch`.
- **CA-04** Dado destino Grok y modo escritura, cuando se listan los argumentos, entonces está `--always-approve` y no están `--tools`, `--add-dir`, `--allow`, `--trust`, `--workspace`, `--force` ni `--mode`.
- **CA-05** Dado un `session_id` `abc` y destino Grok, cuando se arman los argumentos, entonces `--resume` vale `abc`, no aparece `--session-id` ni `-s`, y `--cwd` es la carpeta del proyecto. Sin sesión, no aparece `--resume`.
- **CA-06** Dado destino Grok, sin modelo del llamador y sin `AGENTS_RAM_CURSOR_MODEL`, cuando se resuelve el modelo, entonces es `grok-4.7-high`. Con `AGENTS_RAM_CURSOR_MODEL=otro`, es `otro`. Con modelo de llamador `cursor-grok-4.6-high`, es `cursor-grok-4.6-high` aunque el destino sea Grok.
- **CA-07** Dado destino CLI de Cursor, sin modelo del llamador y sin la variable, cuando se resuelve el modelo, entonces es `cursor-grok-4.6-high`. Con la variable definida, gana la variable. Claude, sin modelo y sin `AGENTS_RAM_CLAUDE_MODEL`, sigue en `sonnet`.
- **CA-08** Dado el stdout de una sola línea `{"type":"result","result":"hola","session_id":"s1","is_error":false}`, cuando se analiza, entonces se obtienen ese texto y esa sesión. Dado `nada`, no hay objeto de resultado.
- **CA-09** Dado un objeto pretty-printed de varias líneas, con `usage` u otro objeto anidado, `type` `result`, `is_error` false, `result` `informe` y `session_id` `abc123`, y cuya última línea no es JSON por sí sola, cuando se analiza, entonces el texto es `informe` y la sesión es `abc123`. No se produce el error `terminó con código 0`.
- **CA-10** Dado stdout `{"type":"error","message":"Couldn't start session: x"}` y código 0, cuando se clasifica la delegación, entonces es error y el mensaje contiene `Couldn't start session: x`.
- **CA-11** Dado un objeto `type` `result` con `is_error` true y `result` `falló el turno`, cuando se clasifica, entonces es error y el mensaje contiene `falló el turno`.
- **CA-12** Dado código 0, un objeto `type` `result` con `is_error` false y `result` con texto, y stderr `permission required: Edit calc.py was not run, as a headless run cannot ask for approval`, cuando se clasifica, entonces es error y el mensaje contiene `permission required`.
- **CA-13** Dado el mismo objeto de éxito y un stderr de advertencia que no contiene `permission required`, cuando se clasifica, entonces es éxito y el texto es el de `result`.
- **CA-14** Dado código 0, stdout que no es JSON y stderr vacío, cuando se clasifica, entonces es error y el mensaje contiene `terminó con código 0`.
- **CA-15** Dado `to: "claude"`, cuando se arman lectura y escritura, entonces la lectura sigue negando `Edit,Write`, la escritura sigue en `--permission-mode` `acceptEdits`, el prompt sigue después de `--`, y las herramientas de escritura no permiten `git push` ni `git commit`. El prompt de escritura sigue conteniendo que no se hace commit, push ni despliegue, y el de lectura sigue prohibiendo editar y delegar otra vez.
- **CA-16** Dado el diff de la implementación, cuando se listan los archivos, entonces no modifica enlaces fuera del repositorio ni instruye reinstalar la CLI de Cursor. `README.md` y la descripción de `model` en `bin/mcp.js` cumplen RF-10.

## 13. Supuestos y preguntas abiertas

### Confirmado

Las nueve reglas del encargo (detección, lectura, escritura, `--cwd` / `--resume`, modelo, parser, Claude intacto, pruebas sin modelo, no reinstalar ni tocar enlaces). Los hechos de la sección 2. El conjunto de herramientas de RN-03, leído de `~/.grok/docs/user-guide/14-headless-mode.md` (ejemplo de solo lectura, alias `hashline_*`, meta-herramientas MCP que siguen disponibles salvo negación, y el fallo en abierto si `--tools` nombra una herramienta que no existe).

### Supuesto (no bloquea)

- **S-01** «Dice `grok`» se interpreta como la subcadena `grok` en stdout o stderr de `--version`, sin distinguir mayúsculas. El texto comprobado es `grok 2.0.13 (...)`.
- **S-02** `is_error` ausente no es éxito. El objeto de éxito documentado trae `is_error: false`.
- **S-03** El plazo corto de la sonda `--version` lo elige el arquitecto (RNF-02). No cambia el protocolo.
- **S-04** La etiqueta visible sigue siendo «Cursor» para `to: "cursor"`, también cuando el binario es Grok. El usuario no pidió renombrar el actor.
- **S-05** El prompt sigue siendo un solo argumento final, como hoy. La guía pide `--` delante del prompt si Grok fuera a leer la primera palabra como subcomando. El prompt actual empieza por «Actúa como» o «Te delega», no por un subcomando de Grok. No se exige `--` en este alcance. Si en el diseño un prompt real se rechazara por eso, se añade `--` inmediatamente antes del prompt sin cambiar el resto de los flags; no hace falta otra decisión de negocio.

### Pendiente

Nada que cambie la solución. No hay preguntas abiertas para el usuario.

## 14. Trazabilidad

| Regla | Requisitos | Criterios |
| --- | --- | --- |
| RN-01 | RF-01 | CA-01, CA-02 |
| RN-02 | RF-02 | CA-02 |
| RN-03 | RF-03 | CA-01, CA-03 |
| RN-04 | RF-04 | CA-01, CA-04 |
| RN-05 | RF-05, RF-10 | CA-06, CA-07, CA-16 |
| RN-06 | RF-06, RF-07, RF-08 | CA-08, CA-09, CA-13 |
| RN-07 | RF-07 | CA-10, CA-11, CA-12, CA-14 |
| RN-08 | RF-03, RF-04 | CA-01, CA-05 |
| RN-09 | RF-09 | CA-07, CA-15 |
| RN-10 | RF-09, RNF-01 | CA-01…CA-15 (todas vía `node --test test/delegate.test.js`) |
| RN-11 | RF-10 | CA-16 |

## 15. Entrega al arquitecto

- **Problema.** `agent_delegate` usa flags de la CLI de Cursor contra `grok 2.0.13`, y el parser no lee el JSON de varias líneas. El líder ve la tarea MCP fallida.
- **Especificación.** SPEC-002, versión de este documento, estado READY_FOR_ARCHITECTURE.
- **Contrato.** RN-01…RN-11, RF-01…RF-10, CA-01…CA-16.
- **Supuestos.** S-01…S-05. Ninguno bloquea el diseño.
- **Zona afectada.** `lib/delegate.js` (argumentos, modelo por defecto, parser y clasificación), `test/delegate.test.js`, la frase de modelo en `README.md` y la descripción de `model` en `bin/mcp.js`. Claude, memoria, recursión y panel Agentes quedan fuera.
- **Riesgos.** Una allowlist `--tools` con un id que Grok no reconozca deja más herramientas de las debidas (por eso el conjunto está cerrado). Tratar cualquier stderr como fallo volvería a marcar delegaciones buenas como error. Reenviar un modelo explícito obsoleto puede fallar en runtime: es el comportamiento pedido, no hay que corregirlo en silencio.
- **Decisión humana ya tomada.** Adaptar el puente al binario Grok y conservar el camino Cursor. No reinstalar la CLI ni tocar enlaces.

READY_FOR_ARCHITECTURE
