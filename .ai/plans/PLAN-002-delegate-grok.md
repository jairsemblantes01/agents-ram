# Diseño técnico: PLAN-002 Delegar a Grok por el protocolo headless

> Hecho por: software-architect · claude-opus-5-5-high · Cursor · 2026-12-06

## 1. Estado

Listo para implementación (READY_FOR_IMPLEMENTATION). Riesgo MEDIUM (confirmado, sección 4). No hace falta un ADR aparte: las decisiones caben en la sección 10.

## 2. Especificación de referencia

SPEC-002-delegate-grok (READY_FOR_ARCHITECTURE, puerta A aprobada por el líder). Contrato: RN-01…RN-11, RF-01…RF-10, RNF-01…RNF-05, CA-01…CA-16, supuestos S-01…S-05. Este plan no cambia el alcance.

## 3. Sistema actual (archivo:línea)

- `lib/delegate.js:22-25` `DEFAULTS` (funciones por destino). Se exporta en `:176`, pero no lo usa nadie fuera del módulo (el `DEFAULTS` de `lib/local-ai.js` es otro).
- `lib/delegate.js:74-92` `argsFor(to, { model, mode, sessionId, cwd, prompt })` es una función pura. Tiene la rama Cursor (`:75-81`) y la de Claude (`:82-91`).
- `lib/delegate.js:95-104` `parseResult` parsea línea a línea desde el final y acepta `type === 'result' || 'result' in j`.
- `lib/delegate.js:106-117` `run()` hace el spawn con el plazo de la delegación (SIGTERM). Si el proceso ignora SIGTERM, la promesa no se resuelve.
- `lib/delegate.js:129-161` `delegate()`: valida y luego `which` (`:134`), comprueba la carpeta (`:140-141`), elige modelo (`:142`), registra en el panel (`:146`), ejecuta (`:149`) y clasifica en línea (`:150-156`). La clasificación está mezclada con el spawn, así que hoy no se puede probar sin proceso.
- `bin/mcp.js:12` ya importa `delegation = require('../lib/delegate')` antes de `TOOLS` (`:21`). `:32` es la descripción literal de `model` («Por defecto cursor-grok-4.6-high / sonnet»).
- `README.md:286` es la frase del modelo por defecto.
- `test/delegate.test.js`: `:11-20` prueba los argumentos de Cursor llamando a `argsFor('cursor', …)` sin otro parámetro, `:22-30` los de Claude, `:32-39` el prompt, `:41-45` el parser de una línea y `:47-64` la recursión y la CLI ausente (con `PATH=''`, que falla antes de cualquier spawn).
- `bin/delegate.js` usa solo `delegate` y `available`, que no cambian de firma.
- Comprobado en este PC: `cursor-agent --version` imprime `grok 2.0.13 (c886b8920efa, public 1.0.104) [unified]` en 0,04-0,06 s (tres medidas).
- Guía headless de Grok (`~/.grok/docs/user-guide/14-headless-mode.md`), los puntos que fijan el orden de argumentos:
  - `-p` también funciona como interruptor: le pueden seguir otros flags, y el prompt va al final.
  - `--tools` y `--disallowed-tools` toman un único valor separado por comas y se pueden repetir; no son variádicos, así que no se comen el prompt.
  - `-r/--resume` toma el valor siguiente.
  - El objeto `json` trae `session_id` (igual que `sessionId`).
  - Con `--tools`, el conjunto final es lo pedido más las meta-herramientas MCP. Por eso la herramienta de subagentes (`task`) queda fuera de la lectura.
  - `--disallowed-tools` gana sobre `--tools`.

## 4. Clasificación de riesgo

**MEDIUM (confirmado).**

- **Lo que lo sube de LOW.** Cambia cómo un proceso hijo con capacidad de agente recibe `--always-approve` y una allowlist de herramientas. Si la allowlist de lectura estuviera mal, un delegado «de lectura» podría editar o ejecutar comandos sin pedir permiso en el PC del usuario. También cambia la clasificación de éxito o error, que decide si el líder recibe o no un texto como respuesta válida.
- **Lo que no lo lleva a HIGH:**
  - No toca la autenticación del producto, dinero, datos persistentes, migraciones ni el hub.
  - Es local y se revierte con un `git revert` de un solo commit.
  - En escritura, `--always-approve` no da más privilegio que el `--force` actual de la CLI de Cursor (que ya «ejecuta comandos sin preguntar», `lib/delegate.js:8-9`).
  - El usuario ya aprobó este enfoque (adaptar el puente y conservar el camino de la CLI de Cursor).
- **Mitigación exigida.** Las pruebas fijan con `deepEqual` exacto los cuatro juegos de argumentos y el conjunto cerrado de `--tools`. La revisión de código debe comprobar a mano la rama de lectura de Grok.

## 5. Diseño

### Enfoque elegido

Todo vive en `lib/delegate.js`, sin módulo nuevo. Se separan cinco piezas puras, que se prueban sin proceso, de dos piezas con proceso (la sonda y `run`, este último ya existe):

| Pieza | Tipo | Responsabilidad |
| --- | --- | --- |
| `probeVersion(bin, timeoutMs = PROBE_TIMEOUT_MS)` | con proceso | Ejecuta `bin --version`. Devuelve `{ code, out, err }` o `null` (error de spawn o plazo agotado). |
| `flavorFromVersion(probe)` | pura | Devuelve `'grok'` si `probe && probe.code === 0 && /grok/i.test(out + '\n' + err)`; si no, `'cursor'` (RN-01, sección 11 de la spec). |
| `modelFor(to, flavor, model)` | pura | Elige el modelo según RN-05 y RF-05. |
| `argsFor(to, { flavor, model, mode, sessionId, cwd, prompt })` | pura | Arma los argumentos: rama Grok nueva, rama Cursor intacta y rama Claude intacta. |
| `parseResult(stdout)` | pura | Devuelve el último objeto de resultado, en una línea o en varias (RF-06). |
| `classify({ code, out, err })` | pura | Devuelve `{ ok: true, text, sessionId }` o `{ ok: false, why }` (RN-06, RN-07). |

`delegate()` solo compone estas piezas. La detección se inyecta en las pruebas de dos formas, sin ejecutar ningún binario (RN-10):

1. Se pasa `flavor: 'grok' | 'cursor'` a `argsFor`.
2. Se pasan salidas fijas de `--version` (o `null`) a `flavorFromVersion`.

`argsFor` sin `flavor` toma `'cursor'`, igual que el respaldo de RN-01. Así la prueba existente `test/delegate.test.js:11-20` sigue pasando sin tocarla y demuestra que la firma es compatible.

### Constantes (un solo sitio)

```js
const DEFAULT_MODELS = { grok: 'grok-4.7-high', cursor: 'cursor-grok-4.6-high', claude: 'sonnet' };
const PROBE_TIMEOUT_MS = 5000;
const GROK_READ_TOOLS = ['read_file', 'hashline_read', 'grep', 'hashline_grep', 'list_dir'];
const GROK_READ_DENY = ['search_tool', 'use_tool', 'CallMcpTool', 'GetMcpTools', 'FetchMcpResource', 'ListMcpResources'];
```

`DEFAULTS` se elimina; no tiene consumidores. `DEFAULT_MODELS` se exporta, y `bin/mcp.js` lo interpola en la descripción de `model`. El literal del modelo por defecto existe solo en `lib/delegate.js`; el README lo documenta con el mismo valor.

### Modelo (RN-05)

```
modelFor(to, flavor, model):
  si model (cadena no vacía)  → model, tal cual
  si to === 'claude'          → env.AGENTS_RAM_CLAUDE_MODEL || DEFAULT_MODELS.claude
  si no                       → env.AGENTS_RAM_CURSOR_MODEL || DEFAULT_MODELS[flavor === 'grok' ? 'grok' : 'cursor']
```

### Sonda `--version` (RN-01, RNF-02)

- **Plazo: `PROBE_TIMEOUT_MS = 5000` (5 s).** La sonda real tarda unos 50 ms, así que 5 s es un margen de unas 100 veces para un arranque en frío o una máquina cargada, y es despreciable frente a los 15 min de la delegación. Si se agota, se sigue el camino de la CLI de Cursor, como pide la spec.
- Implementación:
  - `spawn(bin, ['--version'], { cwd, stdio: ['ignore', 'pipe', 'pipe'] })`, con el `env` heredado.
  - Una guarda `settled` para resolver una sola vez.
  - Un temporizador propio que, al vencer, hace `child.kill('SIGKILL')` y **resuelve `null` de inmediato**. No espera a `close`, para que el plazo quede garantizado aunque un nieto retenga las tuberías.
  - `error` resuelve `null`. `close(code)` resuelve `{ code, out, err }` y limpia el temporizador.
- No se reutiliza `run()`: envía SIGTERM y espera a `close`, así que no garantiza el plazo.
- No hay caché: la spec define la detección por llamada, y 50 ms frente a minutos no justifica guardar estado en un proceso MCP de larga vida, que además quedaría obsoleto si cambia el enlace.
- La sonda es asíncrona. `spawnSync` bloquearía las demás peticiones del servidor MCP, que se atienden en paralelo (`bin/mcp.js:212-238`).

### Argumentos (RN-02, RN-03, RN-04, RN-08)

Orden exacto (las pruebas lo fijan con `deepEqual`):

| Destino | Modo | Argumentos |
| --- | --- | --- |
| Cursor (`flavor` ausente o `'cursor'`) | lectura | `-p --output-format json --trust --workspace <cwd> --model <m> --mode ask [--resume <id>] <prompt>`, **sin cambios** |
| Cursor | escritura | `-p --output-format json --trust --workspace <cwd> --model <m> --force [--resume <id>] <prompt>`, **sin cambios** |
| Grok | lectura | `-p --output-format json --cwd <cwd> --model <m> --always-approve --tools read_file,hashline_read,grep,hashline_grep,list_dir --disallowed-tools search_tool,use_tool,CallMcpTool,GetMcpTools,FetchMcpResource,ListMcpResources [--resume <id>] <prompt>` |
| Grok | escritura | `-p --output-format json --cwd <cwd> --model <m> --always-approve [--resume <id>] <prompt>` |
| Claude | ambos | sin cambios (`lib/delegate.js:82-91`) |

- `--resume` solo se añade si `sessionId` es verdadero. Nunca se envían `--session-id` ni `-s`.
- En Grok no se pone `--` antes del prompt (decisión D-5).

### Parser (RF-06)

`jsonObjects(stdout)` es interno y devuelve, en orden, los objetos JSON de primer nivel que encuentra:

```
re = /^[ \t]*\{/gm ; i = 0 ; found = []
mientras haya un «{» que sea el primer carácter no blanco de su línea, en una posición ≥ i:
  end = índice de su «}» de cierre (contando profundidad de llaves; dentro de "cadenas" se ignoran
        las llaves y la barra invertida salta el carácter siguiente); -1 si no cierra
  si end ≥ 0 y JSON.parse(s.slice(start, end + 1)) da un objeto (no un array):
      found.push(obj); i = end + 1      // salta el interior: nunca toma un objeto anidado
  si no: i = start + 1                  // ruido como «{ sin cerrar»: prueba el siguiente candidato
```

- `parseResult(stdout)` devuelve el último elemento de `jsonObjects` que cumple `o.type === 'result' || 'result' in o` (el mismo predicado que hoy), o `null`.
- La línea JSON sola sigue funcionando (CA-08, `deepEqual` intacto). El objeto pretty-printed también: el `{` inicial va en su propia línea, los anidados no empiezan línea, y la última línea `}` o el ruido posterior no estorban (CA-09).
- El coste es lineal por candidato. Se descartan las alternativas de combinar rangos de líneas, que son cuadráticas o peores.

### Clasificación (RN-06, RN-07)

```
classify({ code, out, err }):
  objs   = jsonObjects(out)
  res    = último o con (o.type === 'result' || 'result' in o)      // igual que parseResult
  errObj = último o con o.type === 'error'
  perm   = líneas de String(err) que contienen 'permission required' (recortadas)
  si res && res.type === 'result' && res.is_error === false && !errObj && perm vacío:
      → { ok: true, text: String(res.result || '').trim(), sessionId: res.session_id || null }
  why = perm.join(' ')
     || (errObj && errObj.message && String(errObj.message))
     || (res && res.is_error === true && res.result && String(res.result))
     || String(err).trim().split('\n').slice(-5).join(' ')
     || `terminó con código ${code}`
  → { ok: false, why }
```

- El código de salida no interviene en el éxito (RN-06): un `code ≠ 0` con un objeto de éxito es éxito, y un `code ≠ 0` sin él da error con el respaldo.
- Un aviso de stderr que no contiene `permission required` no anula el éxito (RNF-03).
- La búsqueda es la subcadena literal de la spec. Si falta `is_error`, no hay éxito (S-02).
- El objeto de error nunca aporta un `session_id`.

### `delegate()` (composición)

Orden nuevo. Lo que no se nombra queda igual:

1. Las validaciones de `to`, `mode`, la tarea y la profundidad no cambian.
2. `which` y el mensaje de binario ausente no cambian.
3. La comprobación de la carpeta no cambia.
4. `flavor = to === 'cursor' ? flavorFromVersion(await probeVersion(bin, PROBE_TIMEOUT_MS, dir)) : null`. Si conviene pasar la carpeta a la sonda, la firma puede ser `probeVersion(bin, timeoutMs, cwd)`.
5. `m = modelFor(to, flavor, model)`.
6. El prompt, el panel (`delegationStarted` con `m`), el `env` y `t0` no cambian.
7. `r = await run(bin, argsFor(to, { flavor, model: m, mode, sessionId, cwd: dir, prompt }), …)`.
8. `c = classify(r)`. Si `!c.ok`, se cierra el panel con `ok: false, text: c.why` y se lanza `${LABEL[to]} (${m}) no completó la tarea: ${c.why}`, con el mismo texto que hoy (RNF-04).
9. Éxito: `out = { text: c.text, sessionId: c.sessionId, model: m, to, mode, durationMs }`. El panel y `recordExchange` no cambian.

La sonda va antes de `delegationStarted` (para que el panel registre el modelo correcto) y antes de `t0` (`durationMs` mide solo la delegación).

Exportaciones finales: `delegate, available, buildPrompt, argsFor, parseResult, classify, flavorFromVersion, probeVersion, modelFor, roleInstructions, DEFAULT_MODELS, PROBE_TIMEOUT_MS, DEPTH_VAR, which`. `GROK_READ_TOOLS` y `GROK_READ_DENY` no se exportan: las pruebas escriben a mano el conjunto de la spec para detectar si alguien cambia la constante.

El comentario de cabecera de `lib/delegate.js:6-9` se actualiza para describir las dos variantes del destino Cursor:

- Grok, lectura: `--tools` de solo lectura con `--always-approve`.
- Grok, escritura: `--always-approve`.
- CLI de Cursor: `--mode ask` en lectura y `--force` en escritura.

### Alternativas descartadas

- **Mockear `child_process` o inyectar un `spawn` en `delegate()`.** Añade una superficie de inyección que no hace falta: la spec pide probar los argumentos, el parser y la clasificación, que ya son puros.
- **Prueba de punta a punta con un `cursor-agent` falso en `PATH`.** Choca con la letra de RN-10, y `delegate()` abre la base real (`live()`, `recordExchange`). El cableado lo verifica la revisión.
- **Caché de la detección por ruta del binario.** Guarda estado sin beneficio medible.
- **`spawnSync` con `timeout`.** Bloquea el bucle del servidor MCP.
- **Detección por versión numérica.** Contradice RN-01.
- **Un parser y un clasificador aparte solo para Claude (legado).** Ver D-4.

## 6. Datos y migraciones

No hay esquema, datos ni configuración nuevos. La variable `AGENTS_RAM_CURSOR_MODEL` amplía su efecto al defecto de Grok, como pide RN-05. Rollback: `git revert` del commit. Ninguna sesión ni nota guardada depende del cambio.

## 7. Seguridad

- **Lectura en Grok.**
  - `--always-approve` aprueba solo lo que queda disponible, y eso es la allowlist cerrada de cinco herramientas de lectura más las meta-herramientas MCP. Esas seis se quitan con `--disallowed-tools`, que gana sobre `--tools`.
  - Quedan fuera la shell, la edición, la web, `todo_write` y la herramienta de subagentes (`task`), porque no están en la allowlist.
  - Un nombre de `--disallowed-tools` que la ruta no reconozca solo produce un aviso en stderr y no falla (RNF-03).
- **Escritura en Grok.** Tiene el mismo privilegio que el `--force` actual de la CLI de Cursor. No hay `--add-dir`, `--allow` ni `--deny`. La prohibición de commit, push y despliegue sigue en el prompt (`lib/delegate.js:65-67`), igual que hoy en Cursor.
- **Riesgo residual aceptado por la spec.** `--cwd` fija la carpeta de trabajo pero no es un sandbox, igual que `--workspace` hoy. No se añade sandbox (fuera de alcance).
- **Entrada.** El modelo explícito se reenvía tal cual como un elemento de argv. `spawn` no usa shell, así que no hay inyección. `sessionId` sigue igual que hoy.
- **Datos.** No se registran secretos. Los mensajes de error incluyen stderr recortado (cinco líneas), igual que hoy.
- **Profundidad.** `AGENTS_RAM_DELEGATE_DEPTH` se hereda igual en el hijo. La sonda `--version` no recibe ese entorno especial, y no le hace falta porque no ejecuta ningún agente.

## 8. Plan de implementación

Propietario: `software-developer`, un solo desarrollador y en secuencia (sin trabajo paralelo).

**Archivos que puede tocar (y ninguno más):**

1. `lib/delegate.js`
2. `test/delegate.test.js`
3. `README.md`: solo la viñeta de la línea 286.
4. `bin/mcp.js`: solo la cadena `description` de `model` (línea 32).

Pasos:

1. **Constantes y modelo** (`lib/delegate.js`).
   - Añadir `DEFAULT_MODELS`, `PROBE_TIMEOUT_MS`, `GROK_READ_TOOLS` y `GROK_READ_DENY`.
   - Sustituir `DEFAULTS` por `modelFor(to, flavor, model)`.
   - Ajustar el comentario de la línea 21.
2. **Detección** (`lib/delegate.js`). Añadir `probeVersion` (el temporizador propio resuelve `null` y mata con SIGKILL) y `flavorFromVersion`.
3. **Argumentos** (`lib/delegate.js`). Añadir el parámetro `flavor` a `argsFor` con la rama Grok de la sección 5. Las ramas de Cursor y Claude quedan byte a byte iguales.
4. **Parser y clasificación** (`lib/delegate.js`). Añadir `jsonObjects` (interno), reescribir `parseResult` sobre él (mismo predicado) y añadir `classify`. Actualizar el comentario de `parseResult`, porque ya no es «una línea».
5. **Composición** (`lib/delegate.js`). Cablear `delegate()` según la sección 5, quitar la clasificación en línea (`:150-156`), actualizar las exportaciones y el comentario de cabecera `:6-9`.
6. **Descripción MCP** (`bin/mcp.js:32`). Convertirla en una plantilla que interpole `delegation.DEFAULT_MODELS`. Por ejemplo: «Modelo. Cursor: p. ej. cursor-grok-4.6-high, grok-4.7-high, claude-sonnet-5-thinking-high. Claude: sonnet, opus, haiku. Sin modelo: `${grok}` si el binario de cursor es Grok, `${cursor}` si es la CLI de Cursor (AGENTS_RAM_CURSOR_MODEL cambia ese defecto); `${claude}` en Claude. Un modelo explícito se envía tal cual.» El resto de `TOOLS` no cambia (S-04).
7. **README** (`README.md:286`). Sustituir solo esa viñeta. Por ejemplo: «`to: "cursor"` runs `cursor-agent` (or `agent`). If its `--version` says `grok`, the bridge speaks Grok's headless protocol and the default model is `grok-4.7-high`; with the Cursor CLI it stays `cursor-grok-4.6-high`. `AGENTS_RAM_CURSOR_MODEL` overrides that default when no `model` is passed; a `model` you pass is sent as is. `to: "claude"` uses `sonnet`.» No se menciona reinstalar nada.
8. **Pruebas** (`test/delegate.test.js`). Seguir la sección 9.
9. **Verificación local.** `node --test test/delegate.test.js` y `npm test`, ambos con código 0. `git diff --name-only` debe listar solo los cuatro archivos.

**Condiciones de parada** (detenerse y consultar al arquitecto):

- Hace falta tocar un archivo fuera de los cuatro, o cambiar la firma de `delegate()` o `available()`.
- Falla una prueba existente que no sea la del parser de una línea (que solo se renombra).
- Una rama de Cursor o de Claude no puede quedar idéntica a la de hoy.
- Habría que añadir una dependencia, ejecutar `cursor-agent`, `agent` o `claude`, llamar a un modelo, reinstalar la CLI o tocar enlaces en `~/.local/bin` o `~/.grok/bin`.

**Desviaciones permitidas sin consulta:**

- Nombres de variables internas.
- La técnica concreta del escáner, si es lineal por candidato y pasa CA-08 y CA-09.
- Pasar `cwd` a la sonda.
- Implementar la sonda con `execFile`, si conserva el temporizador propio que resuelve `null`.

**Desviación permitida solo con evidencia (S-05).** Si una delegación real rechaza el prompt por leerlo como subcomando, se añade `--` inmediatamente antes del prompt **solo en la rama Grok** y se ajustan sus `deepEqual`. Hay que informar de ello al arquitecto.

## 9. Plan de pruebas

Comando de QA (sin modelo ni red): `node --test test/delegate.test.js`. Después, `npm test`. Las pruebas existentes de Claude (`:22-30`), del prompt (`:32-39`) y de la recursión (`:47-64`) se conservan sin cambios. La de Cursor (`:11-20`) también se conserva tal cual, como prueba de compatibilidad de `argsFor` sin `flavor`.

Ayudas de prueba:

- `withEnv(vars, fn)`, para fijar y restaurar `AGENTS_RAM_CURSOR_MODEL` y `AGENTS_RAM_CLAUDE_MODEL`.
- `values(args, flag)`, que une todos los valores de un flag repetible y los separa por comas.

| CA | Prueba (asserts) |
| --- | --- |
| CA-01 | `flavorFromVersion({ code: 0, out: 'grok 2.0.13 (c886b8920efa, public 1.0.104) [unified]\n', err: '' }) === 'grok'`, y también con `{ code: 0, out: '', err: 'GROK x' }` (stderr y mayúsculas). Para lectura y escritura con `flavor: 'grok'`: incluyen `-p`, `--output-format` seguido de `json`, `--always-approve`, `--cwd` seguido de `'/w'` y `--model` seguido de `'m'`; `at(-1) === 'P'`; ninguno de `--trust`, `--workspace`, `--force` ni `--mode`. Además, `deepEqual` exacto con las dos filas Grok de la tabla de la sección 5. |
| CA-02 | `flavorFromVersion` da `'cursor'` para: `{ code: 0, out: '2025.11.25-abc' }`, `{ code: 1, out: 'grok 2' }` (código distinto de 0) y `null` (sonda fallida o no terminada). Con ese `flavor`: lectura en `deepEqual` exacto con `['-p','--output-format','json','--trust','--workspace','/w','--model','m','--mode','ask','P']`; escritura con sesión en `deepEqual` exacto con `[…,'--model','m','--force','--resume','abc','P']`. Ninguno contiene `--always-approve` ni `--cwd`, y en ninguno aparecen `--tools` ni `--disallowed-tools`. |
| CA-03 | En lectura Grok, `new Set(values(a,'--tools'))` es exactamente igual a `{read_file, hashline_read, grep, hashline_grep, list_dir}`. `values(a,'--disallowed-tools')` incluye las seis meta-herramientas MCP. Ni `run_terminal_cmd`, `run_terminal_command`, `search_replace`, `hashline_edit`, `write`, `web_search` ni `web_fetch` aparecen en `--tools`. La intersección entre `--tools` y `--disallowed-tools` está vacía. |
| CA-04 | En escritura Grok: contiene `--always-approve`; no contiene `--tools`, `--disallowed-tools`, `--add-dir`, `--allow`, `--trust`, `--workspace`, `--force` ni `--mode`. |
| CA-05 | En Grok, lectura y escritura con `sessionId: 'abc'`: `--resume` seguido de `'abc'`, `--cwd` seguido de `'/w'`, y no aparecen `--session-id` ni `-s`; el prompt sigue último. Sin `sessionId` (y con `sessionId: ''`) no aparece `--resume`. |
| CA-06 | Con `withEnv({ AGENTS_RAM_CURSOR_MODEL: undefined })`, `modelFor('cursor','grok')` es `'grok-4.7-high'` y `modelFor('cursor','grok','')` también. Con la variable en `'otro'`, da `'otro'`. `modelFor('cursor','grok','cursor-grok-4.6-high')` da `'cursor-grok-4.6-high'`, tanto con la variable definida como sin ella. `d.DEFAULT_MODELS.grok === 'grok-4.7-high'`. |
| CA-07 | Sin variable, `modelFor('cursor','cursor')` y `modelFor('cursor', undefined)` dan `'cursor-grok-4.6-high'`. Con la variable en `'otro'`, dan `'otro'`. Sin `AGENTS_RAM_CLAUDE_MODEL`, `modelFor('claude', null)` da `'sonnet'`. `modelFor('claude', null, 'opus')` da `'opus'`. |
| CA-08 | Se conserva el `deepEqual` actual de `parseResult('ruido\n{…"hola"…"s1"…}\n')`, y `parseResult('nada') === null`. La prueba se renombra (ya no es «última línea»). |
| CA-09 | Fixture A: ruido con `{` a mitad de línea, después el objeto en varias líneas con `usage: { …, server_tool_use: { … } }`, `type`, `subtype`, `is_error: false`, `result: 'informe'` y `session_id: 'abc123'`, cerrado con la línea `}`, y al final la línea `fin`. `parseResult` da `result === 'informe'` y `session_id === 'abc123'`. `classify({ code: 0, out: A, err: '' })` da `{ ok: true, text: 'informe', sessionId: 'abc123' }`, y su `why` no existe ni contiene `terminó con código 0`. Fixture B: `JSON.stringify({ type:'result', is_error:false, result:'llaves } { y "comillas"\nsalto', session_id:'b' }, null, 2)`, precedido de la línea `{ sin cerrar`; el texto se recupera exacto. |
| CA-10 | `classify({ code: 0, out: '{"type":"error","message":"Couldn\'t start session: x"}', err: '' })`: `ok === false` y `why` contiene `Couldn't start session: x`. Con `code: 1`, el mismo resultado. |
| CA-11 | Objeto con `type: 'result'`, `is_error: true` y `result: 'falló el turno'`, y `code: 0`: `ok === false` y `why` contiene `falló el turno`. Extra (S-02): el mismo objeto sin `is_error` da `ok === false`. |
| CA-12 | `code: 0`, un objeto de éxito con texto y stderr `permission required: Edit calc.py was not run, as a headless run cannot ask for approval`: `ok === false` y `why` contiene `permission required`. |
| CA-13 | El mismo objeto de éxito con stderr `warning: --tools entry "Read" names no tool`: `ok === true` y `text` igual al de `result`. Extra (spec §11): `code: 1` con un objeto de éxito y sin `permission required` da `ok === true`. `code: 1` sin objeto y con stderr `boom` da `ok === false` y `why` contiene `boom`. |
| CA-14 | `classify({ code: 0, out: 'no es json', err: '' })`: `ok === false` y `why === 'terminó con código 0'`. |
| CA-15 | Se conservan las pruebas `:22-30` (argumentos de Claude) y `:32-39` (prompts) sin cambios. Se añade una regresión de Claude: `classify` de `'{"type":"result","subtype":"success","is_error":false,"result":"ok","session_id":"c1"}\n'` da `{ ok: true, text: 'ok', sessionId: 'c1' }`, y la de `{"type":"result","subtype":"error_during_execution","is_error":true,"result":"boom"}` da un error con `boom`. `argsFor('claude', { flavor: 'grok', … })` es igual (`deepEqual`) a `argsFor('claude', { … })` sin `flavor`: Claude ignora la detección. |
| CA-16 | No es una prueba automática; lo comprueban la revisión y QA: (a) `git diff --name-only` lista solo los cuatro archivos de la sección 8; (b) el diff no menciona `curl https://cursor.com/install`, `ln -s` ni las rutas `~/.local/bin` o `~/.grok/bin` como remedio; (c) `printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' \| node bin/mcp.js` devuelve una descripción de `model` que contiene `grok-4.7-high`, `cursor-grok-4.6-high`, `sonnet` y `AGENTS_RAM_CURSOR_MODEL`; (d) `README.md:286` dice lo mismo; (e) `rg -n "'grok-4\.7-high'" lib bin` solo encuentra `DEFAULT_MODELS` en `lib/delegate.js` (en `bin/mcp.js` aparece únicamente en la lista de ejemplos, no como defecto). |
| RNF-02 | Prueba de sonda con `{ skip: process.platform === 'win32' }`. En un directorio temporal se crean dos scripts ejecutables: `ver` (`#!/bin/sh` + `echo "grok 9.9 (test)"`) y `lento` (`#!/bin/sh` + `exec sleep 5`). `flavorFromVersion(await probeVersion(ver))` da `'grok'`. `await probeVersion(lento, 200)` da `null` en menos de 2000 ms. `d.PROBE_TIMEOUT_MS <= 10000`. No ejecuta `cursor-agent`, `agent` ni `claude`, ni abre red. |

Fuera de la batería, y opcional para el líder: un humo manual con una delegación real de lectura después del cierre. Llama a un modelo, así que no es criterio de aceptación (spec §5).

## 10. Decisiones (ADR en línea)

- **D-1. Detección por llamada en `lib/delegate.js`, asíncrona, con plazo de 5 s y sin caché.**
  - Contexto: RN-01, RNF-02 y la medida de unos 50 ms.
  - Alternativas: `spawnSync`, que bloquea el MCP; caché por ruta, que guarda estado obsoleto; un módulo nuevo, innecesario para unas 20 líneas.
  - Consecuencia: unos 50 ms extra por delegación a Cursor; en el peor caso, 5 s y el camino de la CLI de Cursor.
- **D-2. Costuras puras en lugar de inyección en `delegate()`.**
  - Contexto: RN-10.
  - Alternativas: mockear `child_process` o usar un binario falso en `PATH`.
  - Consecuencia: el cableado de `delegate()` no tiene prueba automática y lo cubre la revisión. Es una composición de cinco llamadas.
- **D-3. Modelo por defecto en un solo sitio: `DEFAULT_MODELS` en `lib/delegate.js`.** `bin/mcp.js` lo interpola, y el README lo documenta con el mismo valor (texto estático, comprobado en CA-16).
  - Alternativa: literales en los dos archivos, que es justo lo que pidió evitar el líder.
  - Consecuencia: `DEFAULTS` desaparece de las exportaciones; no tenía consumidores.
- **D-4. Claude comparte `parseResult` y `classify`.**
  - Contexto: RF-06 obliga a cambiar `parseResult`, que hoy es compartido, y RN-09 pide que el comportamiento de Claude no cambie.
  - Por qué se cumple RN-09: para la salida real de `claude -p --output-format json` (una línea con `type: 'result'` e `is_error` booleano, sin `type: 'error'` y sin `permission required` en stderr), el resultado es idéntico al de hoy. La regresión de CA-15 lo fija. Las únicas diferencias teóricas (falta de `type` o de `is_error`, o `code ≠ 0` con `result` vacío) no ocurren en esa salida.
  - Alternativa descartada: mantener un parser y un clasificador legados solo para Claude. Duplica lógica sin cambiar ningún comportamiento observable.
  - Si el líder prefiere la letra estricta, el cambio es local: `to === 'claude'` conserva la condición actual de `:152-153`. Esa variante no altera el resto del plan.
- **D-5. Sin `--` antes del prompt en Grok.**
  - Contexto: la guía documenta que `-p` funciona como interruptor, que `--tools` y `--disallowed-tools` toman un solo valor, y que solo una palabra que nombre un comando se toma como subcomando. El prompt es un único elemento de argv que siempre empieza por «Te delega» o «Actúa como».
  - Consecuencia: se sigue la spec al pie de la letra. S-05 queda como desviación permitida con evidencia.
- **D-6. Sonda válida solo con código 0.** La spec §11 trata el código distinto de 0 como camino de la CLI de Cursor, aunque la salida contenga `grok`.

## 11. Riesgos y preguntas abiertas

### Confirmado

- La aridad de los flags de Grok, el formato del objeto `json` y `session_id`, y que la herramienta de subagentes queda fuera con `--tools` (guía headless).
- El tiempo real de `--version` (unos 50 ms).
- `DEFAULTS` no tiene consumidores fuera del módulo.
- `bin/mcp.js` importa `delegation` antes de definir `TOOLS`.

### Riesgos

- **Allowlist abierta por un id desconocido.** Un `--tools` con un nombre que Grok no reconozca deja disponibles las demás herramientas. Mitigación: el conjunto cerrado, fijado con `deepEqual` y con un conjunto exacto (CA-03).
- **Falso negativo de la sonda.** Si un Grok lento supera los 5 s o devuelve un código distinto de 0, recibirá los flags de la CLI de Cursor y fallará con un error visible, no con un falso éxito. Se acepta (RN-01).
- **Modelo explícito obsoleto.** Por ejemplo, `cursor-grok-4.6-high` con un binario Grok puede fallar en tiempo de ejecución. Es el comportamiento pedido: no se traduce.
- **`stopReason` desconocido.** La guía dice que un turno con un `stopReason` desconocido no debería tratarse como éxito, pero la spec define el éxito solo por `type` e `is_error`. No se amplía el alcance; se anota para una iteración futura si aparece.
- **Ruido con `{` al inicio de línea y balanceado que además parsea como objeto con `result`.** Se tomaría como resultado. Es improbable y el comportamiento es el mismo que el del parser actual con una línea así.

### Qué no hay que hacer

- No reinstalar la CLI de Cursor ni documentarlo como remedio. No tocar enlaces en `~/.local/bin` ni en `~/.grok/bin` (RN-11).
- No cambiar los argumentos, el modelo por defecto ni los prompts de Claude. Tampoco el tope de recursión, `recordExchange`, el panel Agentes, `available()` ni `bin/delegate.js`.
- No añadir dependencias (RNF-05), `--add-dir`, `--allow`, `--deny`, `--yolo`, `--permission-mode` ni formatos de streaming.
- No traducir modelos explícitos ni añadir `Agent` ni otros nombres a las listas de herramientas fuera de las de RN-03.
- No ejecutar `cursor-agent`, `agent` ni `claude` en pruebas, y no llamar a un modelo.
- No tocar `docs/TECHNICAL.md`, porque hoy no describe el modelo por defecto.

### Pendiente

Nada que bloquee. D-4 queda anotada para que el líder la vea en la puerta B; su variante estricta es local y no cambia el resto del plan.

## 12. Entrega al desarrollador

- **Diseño:** PLAN-002 en esta versión. **Spec:** SPEC-002.
- **Alcance de archivos:** `lib/delegate.js`, `test/delegate.test.js`, `README.md` (solo la viñeta de la línea 286) y `bin/mcp.js` (solo la descripción de `model`).
- **Criterios:** CA-01…CA-16, más RNF-02 según la tabla de la sección 9.
- **Plazo de la sonda:** `PROBE_TIMEOUT_MS = 5000`.
- **Desviaciones permitidas y condiciones de parada:** sección 8.

READY_FOR_IMPLEMENTATION
