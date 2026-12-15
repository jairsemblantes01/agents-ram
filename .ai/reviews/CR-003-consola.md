# Code Review Report: CR-003 (SPEC-003 / PLAN-003 consola)

> Hecho por: code-reviewer · claude-opus-5-5 · Claude Code · 2026-12-15

## 1. Alcance de la revisión

- Repositorio `agents-ram`, rama `feat/consola`, HEAD `50fe62e` (= `main`), cambios sin commit. Versión revisada: el árbol de trabajo actual.
- Diff de archivos modificados (`git diff`, sha256 `d3e00c1cd80272a0151381d164df2ebab6dc9da71e079856b25867c93d3f22f7`): `bin/viewer.js` (+47/-3), `viewer/tags.js` (+17/-7), `viewer/index.html` (+3), `viewer/style.css` (+29), `README.md` (+7), `docs/TECHNICAL.md` (+36/-2).
- Archivos nuevos que leí línea a línea: `lib/console-http.js`, `lib/console-ws.js`, `lib/console.js`, `lib/console-pty.py` y `viewer/console.js`. Leí enteros `test/console-viewer.test.js` y la mayor parte de `test/console.test.js`, y repasé por nombre las pruebas de `test/console-ws.test.js`.
- Vendor: comprobé el sha256 de `xterm.js` (`14903579…a972`) y de `addon-fit.js` (`ba3ea256…8527`). Coinciden con PLAN-003 §6 y con `VENDOR.md`. No audité el código de xterm.
- Entradas: SPEC-003, PLAN-003 (P-A a P-D cerradas) e IMPL-003.
- Comandos que ejecuté yo (los procesos fueron míos, en el scratchpad, y no quedó ninguno vivo; no toqué el visor del puerto 4317):
  - `npm test`: 155 pruebas, 155 correctas, 0 fallos (17,8 s).
  - Cargué `createConsoleHttp` con `process.getuid` indefinido para simular win32. Lanza una excepción (CR-001).
  - Ayudante real con `/bin/bash`: `grep SigIgn /proc/self/status` dentro de la shell y `yes | head -1` (CR-002).
  - Ayudante real con `stty raw -echo; sleep 7771`, 512 KiB de entrada y EOF en stdin: el ayudante y el `sleep` siguen vivos 6 s después (CR-003).
  - Visor temporal (puerto 48977, `AGENTS_RAM_DB_DIR` en el scratchpad) con `GET //a:99999` y `Host` válido: el proceso muere (CR-004).
  - `OutputLog` con trozos de 1 byte: memoria y tiempo de `since()` (CR-005).
  - `WsConn` con un socket falso: una trama Close seguida de una de texto (CR-006).
- No tuve herramientas de memoria compartida (`memory_search`/`memory_save`) en esta sesión: no consulté ni guardé nada.

## 2. Cumplimiento de la especificación

| CA / RNF | Estado | Evidencia |
|---|---|---|
| CA-001, CA-002 | Cumple en el código | `tags.js` `applyPTab`: `console: state.current !== null` y `bar.hidden = state.current === null`. La pestaña inicial nunca es Consola. CA-002 queda pendiente de QA (IMPL). |
| CA-003, CA-004, CA-005 | Cumple | `ConsoleManager.open` (`lib/console.js:387-434`): la ruta solo sale de `rootsOf`, se resuelve con `realpathSync` y se comprueba que sea un directorio. Pruebas reales. |
| CA-006 | Parcial | Colores y alternate screen dependen de xterm. Pero la shell hereda SIGPIPE y SIGXFSZ ignorados (CR-002): `yes \| head -1` imprime «Broken pipe», cosa que no pasa en una terminal normal. |
| CA-007, CA-008, CA-011, CA-014, CA-015 | Cumple | Pruebas del gestor con el ayudante real. |
| CA-010 | Cumple | `OutputLog` con offsets y `attach` con `from`, probado de extremo a extremo. Coste cuadrático con trozos pequeños: CR-005. |
| CA-012 | Cumple con SIGTERM y SIGINT. Parcial con SIGKILL | La prueba de SIGKILL pasa en el caso normal. Hay un caso reproducible de huérfanos tras SIGKILL o caída del visor (CR-003). La prueba acepta 7 s; la spec pide menos de 5 s (CR-008). |
| CA-013 | Cumple | `reconcile()` tras escrituras de `/api/tags` y `/api/team` y cada 15 s. |
| CA-016, CA-017, CA-018, CA-019, CA-027 | Cumple | Ver la sección 5. Pruebas de integración con el visor real. |
| CA-020, RN-006, RN-011 | Cumple | Nada del pty llega a logs, DB, hub ni hooks. La auditoría solo registra metadatos. La salida de error del ayudante se descarta. |
| CA-021, CA-022 | Cumple | `chooseShell` y `availability`. |
| CA-023, RNF-012 | Cumple en la prueba | Con `yes` los trozos son grandes. Con trozos pequeños el bucle de eventos se bloquea varios segundos (CR-005). |
| **CA-024, RN-009** | **No cumple** | En win32 el visor ni siquiera arranca (CR-001). |
| CA-025, CA-026, CA-028 | Cumple | `package.json` sin cambios. 420 px verificado por el desarrollador. |
| RNF-010 | Parcial | CR-003. |

## 3. Hallazgos

### CR-001 · HIGH · compatibility
- **Ubicación:** `lib/console-http.js:61` (`myUid = process.getuid()` como valor por defecto) y `bin/viewer.js:365` (llama sin `myUid`).
- **Evidencia:** en Windows `process.getuid` no existe. Al cargar el módulo con `process.getuid = undefined` obtengo `THROWS: process.getuid is not a function`. `createConsoleHttp` se ejecuta al cargar `bin/viewer.js`, así que el visor aborta al arrancar.
- **Problema:** RN-009 y CA-024 piden que en Windows la pestaña no aparezca o salga desactivada, no que todo el visor deje de funcionar. El proyecto ya contempla win32 en otros sitios (`lib/agent-runs.js:198`, el texto de `availability`).
- **Impacto:** regresión total en Windows. El panel deja de funcionar aunque nadie use la consola.
- **Recomendación:** `myUid = typeof process.getuid === 'function' ? process.getuid() : -1`. Así `precheck` sigue fallando cerrado e `info` devuelve `available:false`. Añadir una prueba que cargue `createConsoleHttp` y `bin/viewer.js` sin `process.getuid`, o con `myUid` y la plataforma inyectados.

### CR-002 · MEDIUM · correctness
- **Ubicación:** `lib/console-pty.py:175-183` (`child_exec`), en relación con `:205`.
- **Evidencia:** dentro de la shell de la consola, `SigIgn: 0000000001001000`, es decir SIGPIPE (13) y SIGXFSZ (25) ignorados. `yes | head -1` imprime `yes: standard output: Broken pipe` y `PIPESTATUS=1 0`; en una terminal normal sería `141 0` y en silencio. CPython ignora SIGPIPE y SIGXFSZ al arrancar, y `execv` conserva las señales ignoradas.
- **Problema:** la shell y todo lo que lance no se comportan como en una terminal normal (RF-003, D-4). Los pipelines muestran errores EPIPE y algunos programas no terminan al cerrarse el lector, porque esperan morir por SIGPIPE.
- **Impacto:** fallos visibles y sutiles en scripts y herramientas (`git log | head`, `find | head`, agentes que usan pipes).
- **Recomendación:** en el hijo, antes de `execv`, restaurar `SIG_DFL` para SIGPIPE y SIGXFSZ (o para todas las de `signal.valid_signals()` salvo SIGKILL y SIGSTOP). Añadir una prueba que compruebe `SigIgn` igual a 0 en Linux, o `yes | head -1` con PIPESTATUS 141.

### CR-003 · MEDIUM · correctness (ciclo de vida / RNF-010)
- **Ubicación:** `lib/console-pty.py:226-227` (`if stdin_open and len(pending) < MAX_PENDING_IN: rl.append(stdin)`).
- **Evidencia:** reproducido con el ayudante real. Hice `stty raw -echo; sleep 7771`, envié 8 tramas `d` de 64 KiB y cerré stdin (EOF, como si el visor muriera). Seis segundos después seguían vivos `python3 … console-pty.py` y `sleep 7771`.
- **Problema:** con 256 KiB o más de entrada pendiente que nadie lee, el ayudante deja de vigilar stdin y no puede ver el EOF. Si no hay salida que provoque un EPIPE, el ayudante y la sesión de la shell sobreviven indefinidamente. Eso contradice la garantía del plan («muere solo cuando su stdin llega a EOF… incluido SIGKILL»).
- **Impacto:** shells y procesos huérfanos tras un SIGKILL, un OOM o una caída del visor (ver CR-004). El caso es poco frecuente: un programa en modo raw que no lee mientras se pega mucho texto.
- **Recomendación:** comprobar en cada vuelta del bucle `os.getppid() != ppid_inicial` y llamar a `shutdown()` si cambia. En Linux, como refuerzo, `prctl(PR_SET_PDEATHSIG, SIGTERM)` con `ctypes`. Añadir una prueba con este mismo escenario.

### CR-004 · MEDIUM · security (disponibilidad; preexistente, agravado por este cambio)
- **Ubicación:** `bin/viewer.js:371`. `new URL(req.url, …)` queda fuera del `try` dentro de un manejador `async`.
- **Evidencia:** con `printf 'GET //a:99999 HTTP/1.1\r\nHost: localhost:48977\r\n\r\n' | nc 127.0.0.1 48977` el visor temporal muere con `ERR_INVALID_URL` (rechazo no capturado). Solo hace falta el `Host` correcto: ni token, ni UID, ni Origin.
- **Problema:** cualquier proceso local, incluido otro usuario del PC (justo la amenaza que motiva la comprobación de UID), tumba el visor. Antes solo cortaba el panel. Ahora, por RN-008c, mata además todas las shells del usuario y los agentes largos (`claude`) que corran dentro.
- **Impacto:** denegación de servicio sin autenticación sobre trabajo en curso. Combinado con CR-003, puede dejar huérfanos.
- **Recomendación:** pasar la construcción de `url` dentro del `try` y responder 400. `upgrade` ya está protegido con `.catch`. Es un cambio de una línea, pero toca código previo al diff: el líder decide si entra en este cambio. Mi recomendación es que sí.

### CR-005 · MEDIUM · performance (RNF-006 / RNF-012)
- **Ubicación:** `lib/console.js:54-97` (`OutputLog.append` y `since`), llamado desde `pump` (`:280`) y `addClient` (`:256`).
- **Evidencia:** con 262 144 trozos de 1 byte (256 KiB), el log ocupa unos 43,6 MB (heap y externos) en una sola sesión. `since(0)` tarda 19 ms con 10 000 trozos, 101 ms con 30 000 y 384 ms con 60 000. Es cuadrático por `parts.unshift`. Con el búfer lleno de trozos pequeños, la extrapolación da unos 7 s por llamada, y una nueva conexión llama a `since` varias veces (una por cada porción de 32 KiB).
- **Problema:** los trozos pequeños aparecen cuando el programa escribe poco y a menudo (spinners, `printf .; sleep`, CLIs que muestran el texto en streaming). Recargar la página o conectar un cliente con retraso bloquea el bucle de eventos de todo el visor durante segundos, y cuatro sesiones pueden retener unos 175 MB.
- **Impacto:** el visor se congela (todas las APIs y todas las consolas) y la memoria crece mucho más de lo que sugiere la cifra de 256 KiB.
- **Recomendación:** juntar los trozos al añadirlos (si el último mide menos de, por ejemplo, 16 KiB, concatenar en un bloque nuevo o usar un búfer circular de tamaño fijo) y montar `parts` con `push` y luego `reverse()`, o por índice. Añadir una prueba con más de 100 000 trozos pequeños que acote el tiempo de `since` y el número de trozos.

### CR-006 · LOW · correctness / security
- **Ubicación:** `lib/console-ws.js:140` y `:161-175` (`close`/`finish` no paran el parser ni quitan el listener de `data`). En `lib/console-http.js:247-258`, `onText` sigue usando `client`.
- **Evidencia:** con un socket falso, enviar una trama Close y una de texto en el mismo trozo produce `['CLOSED', '{"t":"in","d":"after-close"}']`. El texto llega a `onText`, y por tanto a `session.write`, después del cierre y de `removeClient`.
- **Problema:** RFC 6455 §5.5.1: tras una trama Close no se procesan más datos. Lo mismo pasa cuando el servidor cierra (por inactividad, `project` o `user`): el cliente puede seguir escribiendo en la shell hasta 1 s, mientras el socket sigue abierto.
- **Impacto:** bajo. Solo lo explota quien ya tiene un ticket. Aun así, la entrada se acepta después de que la sesión se haya dado por cerrada.
- **Recomendación:** en `finish()`, poner `this.parser.dead = true` y quitar el listener de `data`. En `onText`, ignorar el mensaje si `conn.closed`. Añadir una prueba.

### CR-007 · LOW · correctness (sin fallo de seguridad: falla cerrado)
- **Ubicación:** `lib/console-http.js:17-28` (`parseProcNetTcp`) y `:44-59`.
- **Evidencia:** se devuelve la primera fila que coincide con el par de puertos sin mirar la columna `st`. Una fila en TIME_WAIT (uid 0) de una conexión anterior con la misma tupla puede ir antes que la ESTABLISHED. La dirección está fija en formato little-endian (`0100007F`).
- **Problema:** se puede rechazar a un usuario legítimo: 403 en `info`, que la interfaz muestra como error. En un host big-endian nunca coincide.
- **Impacto:** bajo. Siempre falla cerrado. Comprobé el modelo de amenaza: otro usuario no puede conseguir que su fila muestre el uid del dueño, y la tabla no incluye `tcp6` porque el visor solo escucha en `127.0.0.1` IPv4, así que `::ffff:127.0.0.1` no se da.
- **Recomendación:** exigir `f[3] === '01'` (ESTABLISHED) y seguir buscando si no coincide. Opcionalmente, deducir el orden de bytes con `os.endianness()`.

### CR-008 · LOW · testing
- **Ubicación:** `test/console-viewer.test.js:349` y los huecos de cobertura.
- **Evidencia:** CA-012 pide menos de 5 s y la prueba acepta 7 s (`until(…, 7000)` y `assert.ok(… < 7000)`). Ninguna prueba cubre CR-001 (carga sin `getuid`), CR-002 (disposición de señales), CR-003, CR-005, CR-006 ni la caducidad del ticket (`ticketTtlMs`). El único `takeTicket` caducado posible no se ejerce.
- **Problema:** las pruebas existentes son de comportamiento, con procesos reales y aserciones significativas (bien), pero dejan sin red los defectos de este informe.
- **Recomendación:** bajar el plazo de CA-012 a 5 s y añadir pruebas para CR-001, CR-002, CR-003, CR-005 y CR-006, además de un ticket caducado (`ticketTtlMs: 1`).

### CR-009 · LOW · compatibility (P-B, macOS)
- **Ubicación:** `lib/console.js:135-142` y `lib/console-http.js:51-57` y `:100-108`.
- **Evidencia:** en macOS, `availability()` responde `ok:true` aunque `lsof` falle. El fallo aparece después como 403 en `info`, y la interfaz enseña «No autorizado» en lugar de un motivo.
- **Problema:** P-B pedía que en Mac la consola se desactivara si no se puede comprobar el uid. Funcionalmente falla cerrado, que es lo importante, pero el mensaje confunde.
- **Recomendación:** al arrancar en darwin, comprobar que el uid del par se puede leer (por ejemplo con una conexión a sí mismo) e incluirlo en `availability`, o traducir el motivo `peer` de `info` a un `reason` legible.

### CR-010 · NIT · varios
- `lib/console-ws.js:63`: `Buffer.concat` en cada trozo, cuadrático si una trama de 1 MiB llega byte a byte. También `onPing` responde sin contrapresión, así que una ráfaga de pings sin leer los pongs hace crecer `writableLength`. Solo afecta a quien ya tiene un ticket.
- `lib/console-ws.js:140`: se devuelve el código de cierre del cliente tal cual, incluidos los reservados (1006, 1015, 0). Una carga de Close de 1 byte no se trata como error de protocolo.
- `lib/console-http.js:75`: los campos de auditoría distintos de `proyecto` (por ejemplo `ruta`) no se truncan. Conviene `slice(0, 120)`.
- `lib/console-http.js:117-123`: a `json()` le falta `X-Content-Type-Options: nosniff` (no se puede explotar hoy; sería por coherencia).
- `lib/console.js:217`: si una línea de control es `null`, `JSON.parse` lo acepta y `msg.t` lanza una excepción. Solo escribe ahí el ayudante, así que no es atacable.
- `lib/console.js:129`: `probePython` usa `spawnSync`, que puede bloquear hasta 3 s la primera vez que se pide `info`.
- `lib/console.js:317` y `:266-269`: una sesión `ended` con una pestaña aún conectada nunca arma el temporizador de inactividad y retiene su log. La memoria queda acotada por proyecto.
- `lib/console.js:329`: el `SIGKILL` de reserva a `-pid` solo alcanza el grupo de la shell, no los trabajos en otros grupos de la misma sesión (solo importa si el ayudante se cuelga).

## 4. Evaluación de arquitectura

- El reparto en capas es limpio y sigue el plan: `console-pty.py` (pty), `console.js` (sesiones y búfer, sin HTTP), `console-ws.js` (RFC 6455, sin lógica de consola) y `console-http.js` (seguridad y rutas). Las dependencias se inyectan (`rootsOf`, `spawnHelper`, `getPeerUid`, `myUid`, `audit`), lo que permite probar la lógica.
- El servidor es el único que resuelve rutas: el cliente solo manda `project` y un índice. `rootsOf` lee las etiquetas en cada llamada. `reconcile` cubre el borrado y el renombrado, tanto desde la interfaz como desde la CLI o el equipo.
- Hay desviaciones menores ya declaradas en IMPL-003 (`startTimeoutMs`, `PWD`, atajo doble). Las acepto.
- El `try … finally reconcile()` de `bin/viewer.js:421` y `:449` está bien pensado. Ojo: si `reconcile` lanzara una excepción, taparía la respuesta de `handleTags` (es poco probable).

## 5. Evaluación de seguridad (revisión estática y pruebas dirigidas; no es una auditoría completa)

- **Host:** se comprueba en `request` (`viewer.js:370`), en `upgrade` (`:547`) y otra vez en `precheck`. Es exacto contra `LOCAL_HOSTS`, y el visor solo escucha en `127.0.0.1`.
- **Origin:** es obligatorio y exacto (`http://<host>`) en POST y en WS. GET `info` no lo exige, como pide el plan: lo protegen la política de mismo origen sin CORS, `Sec-Fetch-Site` (solo `same-origin` o `none`) y el UID. Un `OPTIONS` de preflight acaba en 404.
- **Token:** 32 bytes de `randomBytes`, solo en memoria. Se compara con `timingSafeEqual` tras comprobar la longitud. No aparece en la URL, en los logs ni en `shellEnv` (lo verifican las pruebas). En `info` va con `Cache-Control: no-store`.
- **Tickets:** 24 bytes, de un solo uso, se consumen antes de cualquier otra comprobación (también si el Origin es ajeno), caducan a los 30 s, se purgan al emitir otro y van ligados a `id` y `from`. No vi carreras: `takeTicket` es síncrono.
- **UID del par:** la columna y la dirección son correctas, y falla cerrado si la lectura da `null`, lanza una excepción o la dirección remota no es `127.0.0.1`. Otro usuario no puede hacerse pasar por el dueño. Hay falsos negativos posibles (CR-007) y una salvedad en macOS (CR-009).
- **No root:** `availability` con `uid === 0`. No se usa `sudo`.
- **CSP:** se aplica a todas las respuestas `.html` (la única página es `index.html`, y el resto son JSON, SSE o estáticos con `nosniff`). Busqué en `viewer/` manejadores en línea, `eval`, `new Function` y `<script>` en línea: no encontré ninguno. `markdown.js` pinta las imágenes como enlaces, así que `img-src 'self'` no rompe nada. Además hay `frame-ancestors 'none'`, `X-Frame-Options: DENY` y `Referrer-Policy`.
- **Inyección HTML** en lo nuevo: `viewer/console.js` y los cambios de `tags.js` solo usan `textContent` y `createElement`; no hay `innerHTML`. Los textos que se escriben en xterm son constantes.
- **Ayudante:** `python3 -I -B` (sin el directorio del script ni variables `PYTHON*` en `sys.path`). `chdir` antes de `fork`. `pty.fork` crea sesión y terminal de control. `closerange(3, 1024)` en el hijo, `argv` fijo y sin interpolar texto del cliente.
- **Privacidad:** no hay `require` de hub, presencia ni agent-runs. La salida de error del ayudante se descarta. La auditoría solo registra metadatos (no la ruta de trabajo).
- **Límites de esta revisión:** no audité xterm.js (por ejemplo, el manejo de enlaces OSC 8; la CSP bloquearía `javascript:`) ni las vistas que pintan contenido del hub (`markdown.js`, `library-team.js`, `reports-ui.js`), donde la CSP no cubre la inyección de HTML sin script. Tampoco verifiqué macOS.
- **Abiertos:** CR-004 (cualquier usuario local puede tumbar el visor) y CR-006.

## 6. Evaluación de pruebas

- `npm test`: 155 de 155 en mi ejecución. Las pruebas nuevas usan procesos reales (ayudante, shell y visor como proceso hijo con DB temporal y puerto libre), afirman comportamiento observable y comprueban que al terminar no queden procesos (CA-028). Son buenas pruebas.
- El parser de WS tiene pruebas con vectores de la RFC, longitudes 125/126/65535/65536, troceado, falta de máscara, tamaño excesivo, fragmentos y ping/pong/close. Faltan: control intercalado entre fragmentos, datos tras Close y una longitud de 64 bits enorme.
- Lagunas: CR-008.

## 7. Observaciones positivas

- El ticket de un solo uso se consume antes de comprobar el Origin, y la prueba lo demuestra.
- La comprobación de UID del par cierra la amenaza de otro usuario local, falla cerrado y tiene pruebas con fixtures y con conexiones reales.
- `OutputLog` con offsets absolutos da reconexión sin duplicados, con aviso de hueco y sin cortar caracteres UTF-8 por la mitad.
- La contrapresión funciona en los dos sentidos: `pause` del socket hacia el pty y `writableLength` con `drain` hacia el navegador.
- El ayudante usa solo la biblioteca estándar, limpia por sesión (`pgrep -s`) con HUP, luego TERM, luego KILL, y muere por EOF en el caso normal.
- La CSP se aplica a todo el visor y se recorrieron todas las vistas sin errores.
- Abrir un proyecto nunca arranca una shell.

## 8. Decisión

**`REQUEST_CHANGES`**

CR-001 es HIGH: en Windows el visor no arranca y CA-024 no se cumple. CR-002, CR-003 y CR-005 son defectos MEDIUM confirmados con reproducción. CR-004 es preexistente, pero con la consola permite a cualquier usuario local matar las shells sin autenticarse.

## 9. Correcciones requeridas

1. **CR-001:** que `createConsoleHttp` y el visor arranquen sin `process.getuid`, con una prueba.
2. **CR-002:** restaurar las señales por defecto (al menos SIGPIPE y SIGXFSZ) en el hijo antes de `execv`, con una prueba.
3. **CR-003:** detectar la muerte del visor aunque stdin no se esté leyendo (`getppid` y, en Linux, `PR_SET_PDEATHSIG`), con una prueba del escenario raw y entrada pendiente.
4. **CR-005:** juntar los trozos en `OutputLog` y quitar el `unshift` cuadrático, con una prueba de muchos trozos pequeños.
5. **CR-004** (decide el líder porque toca código previo): mover `new URL(...)` dentro del `try` en `bin/viewer.js` y devolver 400.
6. Recomendado, sin bloquear: CR-006, CR-007, CR-008 (plazo de CA-012 a 5 s y pruebas nuevas), CR-009 y los NIT de CR-010.

Modelo: claude-opus-5-5 (Claude Code).

---

## Ronda 2

> Hecho por: code-reviewer · claude-opus-5-5 · Claude Code · 2026-12-15 · ronda 2

### Alcance y comandos
- Árbol de trabajo actual (sin commit), con el informe «Ronda 2» de IMPL-003. Decisión del líder: CR-004 entra en este cambio.
- Releí enteros `lib/console-pty.py` y `lib/console-ws.js`, el diff de `bin/viewer.js`, `OutputLog`, `availability`, `armIdle` y `onCtl` en `lib/console.js`, `precheck` y `handle` en `lib/console-http.js` y las 12 pruebas nuevas.
- `npm test`: 167 de 167.
- Reproducciones propias, todas en el scratchpad, sin tocar el puerto 4317 y sin dejar procesos (al final solo queda el visor real del usuario, PID 6960):
  - **CR-002:** ayudante real con `/bin/bash`. Dentro, `SigIgn: 0000000000000000` y `yes | head -1` da `PS=141 0`, sin «Broken pipe».
  - **CR-003:** `stty raw -echo; sleep`, 512 KiB pendientes y luego EOF en stdin: no queda nada a los 6 s. Variante real: el proceso Node padre se mata a sí mismo con SIGKILL. El ayudante y el `sleep` desaparecen en menos de 1 s (por `getppid`).
  - **CR-004:** visor temporal en el puerto 48978. `GET //a:99999`, `GET http://[::1`, `GET //`, `POST //a:99999` y rutas con `%` mal formado dan 400. El visor sigue vivo y `/api/stats` responde 200.
  - **CR-005:** 600 000 escrituras de 1 byte dejan 17 bloques y unos 0,97 MB (antes, unos 43,6 MB). 200 llamadas a `since(0)` tardan 19 ms en total. Además comparé el nuevo `OutputLog` con un modelo de referencia (300 × 200 operaciones aleatorias, capacidades de 1 B a 70 KB): tamaño, `start`, `gap`, el salto UTF-8 y el contenido byte a byte coinciden. `since` nunca devuelve memoria sin inicializar de `allocUnsafe`, porque siempre recorta a `len`.
  - **CR-006:** Close seguido de texto en el mismo trozo, y texto en un trozo posterior: solo llega `CLOSED`.
  - **CR-001:** `createConsoleHttp` carga sin `process.getuid` y `availability()` da `ok:false` («no está disponible en este sistema»).
- ¿Fallan las pruebas sin el arreglo? Lo comprobé en una copia del repositorio en el scratchpad:
  - Sin `restore_signals()`, la prueba CR-002 falla (`pass 0, fail 1`).
  - Sin las comprobaciones de `getppid` y `poll`, la prueba CR-003 falla (`pass 0, fail 1`), pero **se queda colgada**: el ayudante huérfano mantiene abiertas las tuberías del proceso de pruebas y tuve que matarlo a mano (CR-012).
  - Para CR-004, CR-005, CR-006 y CR-007 lo deduje del código anterior, que ya había reproducido en la ronda 1: con él, sus aserciones no se cumplen.

### Estado de cada hallazgo

| CR | Estado | Verificación |
|---|---|---|
| CR-001 · HIGH | **Resuelto** | `myUid` con `typeof` y `availability` con `uid < 0`. `info` responde `available:false` antes del resto. Pruebas: unidad en un proceso hijo y visor real con `--require` que borra `getuid`. No se puede simular win32 completo (SQLite nativo); lo acepto. |
| CR-002 · MEDIUM | **Resuelto** | `restore_signals()` en el hijo antes de `closerange`/`execv`. Reproducido y con prueba que falla sin el arreglo. |
| CR-003 · MEDIUM | **Resuelto** | `getppid() != ppid0` en cada vuelta, más `poll` con máscara 0 (POLLHUP/POLLERR) sobre stdin cuando hay 256 KiB o más pendientes. Reproducido con EOF y con SIGKILL real del padre. |
| CR-004 · MEDIUM | **Resuelto** | `new URL` con 400 y un envoltorio `onRequest(...).catch` que responde 500 si quedan cabeceras por enviar. Reproducido. |
| CR-005 · MEDIUM | **Resuelto** | Bloques fijos de 16 KiB y `since` lineal (`push` + `reverse`). Medido y comparado con el modelo de referencia. |
| CR-006 · LOW | **Resuelto** | `finish()` pone `parser.dead` y quita el listener de `data`, y `onText` comprueba `conn.closed`. El bucle `while (!dead && step())` corta dentro del mismo trozo. |
| CR-007 · LOW | **Resuelto** | Exige `st === '01'` y sigue buscando. El límite de orden de bytes queda documentado. |
| CR-008 · LOW | **Resuelto** | CA-012 a 5 s (espera y aserción). Hay pruebas de ticket caducado y de un solo uso, y pruebas para CR-001 a CR-007. Ver CR-012 sobre la limpieza. |
| CR-009 · LOW | **Resuelto** | Si el uid es `null`, `info` responde 200 `available:false` con el motivo, sin token ni sesiones. El resto de rutas sigue en 403 y un uid ajeno sigue en 403. Revisé que este atajo no filtra nada: no devuelve token, sesiones ni proyectos. |
| CR-010 · NIT | **Resuelto en parte** | Aplicados: `nosniff`, auditoría truncada a 120, códigos de cierre reservados y Close de 1 byte → 1002, parser sin concatenación cuadrática (acumula hasta `need`), temporizador de inactividad en sesiones `ended` y línea de control `null`. Los tres pendientes se valoran abajo. |

### Revisión de las correcciones (posibles defectos nuevos)
- **Detección de EOF (`console-pty.py:232-243`):** correcta. `poll` con máscara 0 sigue informando de POLLHUP en Linux cuando no queda nadie escribiendo, aunque haya datos sin leer. Solo se consulta con la cola llena; si no, el `read` de stdin ya ve el EOF. `getppid` cubre cualquier muerte del visor (también con un subreaper como `systemd --user`) y no da falsos positivos mientras el padre vive. Si el padre muere antes de leer `ppid0`, el EOF de stdin lo cubre. En macOS, POLLHUP en tuberías no está verificado, pero `getppid` basta para el caso que importa (P-B ya lo acepta). `restore_signals` corre solo en el hijo y antes de que el padre instale sus manejadores, así que no los toca.
- **Envoltorio `onRequest` (`bin/viewer.js:367-541`):** correcto. El `catch` interno sigue respondiendo con `sendJson`. Si fallara a su vez (cabeceras ya enviadas, como en SSE), el `.catch` externo solo cierra la respuesta. No vi ninguna ruta que se quede sin responder.
- **Nuevo `OutputLog`:** correcto según el modelo de referencia. La memoria queda acotada a `cap` más un bloque. Los `subarray` devueltos son vistas de bloques que ya no cambian en el rango devuelto, y `encodeFrame` los copia.
- **Nuevo `FrameParser`:** correcto. La acumulación en `pending` está acotada por `need` (como mucho `maxFrame` + 14).

### Hallazgos nuevos

#### CR-011 · LOW · correctness (disponibilidad)
- **Ubicación:** `bin/viewer.js:558`: `setInterval(() => consoleManager.reconcile(), …)`.
- **Problema:** `reconcile()` llama a `listTags(db)` sin protección. Si la lectura lanzara una excepción (SQLite ocupado o en recuperación, disco lleno, base de datos bloqueada), la excepción quedaría sin capturar en un temporizador y tumbaría el visor, y con él todas las consolas. Con WAL y `busy_timeout` es poco probable. Las llamadas en `finally` sí están dentro del `try`. Este defecto ya existía en la ronda 1 y no lo vi entonces.
- **Recomendación:** `setInterval(() => { try { consoleManager.reconcile(); } catch { /* se reintenta en la siguiente vuelta */ } }, …)`.

#### CR-012 · LOW · testing
- **Ubicación:** `test/console.test.js:357-376` (prueba CR-003).
- **Evidencia:** con el arreglo quitado, la prueba falla, pero el proceso `node --test` no termina. El ayudante huérfano (y su `sleep`) mantiene vivas las tuberías y nadie lo mata, porque `after()` solo cierra los gestores. Tuve que matarlo a mano.
- **Recomendación:** envolver el cuerpo en `try/finally` que haga `process.kill(-h.pid, 'SIGKILL')` (el ayudante es líder de su grupo) y `pkill -f "sleep ${n}"`, para que una regresión dé un fallo limpio y sin procesos (CA-028).

#### CR-013 · NIT
- `lib/console-ws.js:66-74`: si una trama se recibe a trozos de 1 byte (segmentos TCP separados), `pending` acumula hasta unos 10⁶ objetos `Buffer` (decenas de MB) antes de juntarlos. Solo afecta a quien ya tiene un ticket. Se puede juntar cada N trozos.
- `lib/console.js:324`: una sesión `ended` con la pestaña aún abierta se cierra a los 30 min por inactividad, y la interfaz cambia «Sesión terminada (código N)» por «Consola cerrada por inactividad». Es solo cosmético.
- `lib/console-http.js:182-185`: el atajo de `info` llama a `availability()` antes que `precheck`. Así, la primera petición de cualquiera (incluso de otro usuario o de otro sitio) dispara el `spawnSync` de `probePython`. Ocurre una sola vez y no expone nada; se suma a la deuda de `probePython`.

### Pendientes que se proponen como deuda
Los acepto los tres como deuda, siempre que queden anotados en TECHNICAL o en el backlog:
1. **Contrapresión de pongs:** solo la puede provocar quien ya tiene ticket (el propio usuario). Hace crecer la cola de escritura de un socket, pero el ping cada 30 s y el corte por falta de pongs a los 75 s acaban cerrándolo. El riesgo es bajo.
2. **`spawnSync` de `probePython`:** como mucho 3 s de bloqueo una sola vez por arranque del visor, y el resultado queda guardado. Aceptable; conviene pasarlo a asíncrono o a la carga del módulo más adelante.
3. **SIGKILL de reserva solo al grupo de la shell:** solo actúa si el ayudante no termina en 5 s. El ayudante limpia toda la sesión con `pgrep -s` y ahora también sale ante la muerte del padre. Aun así, habría que documentar que, si el ayudante se cuelga, los trabajos de otros grupos de la sesión pueden sobrevivir.

### Decisión ronda 2

**`APPROVE_WITH_NITS`**

CR-001 a CR-009 quedan resueltos y verificados con reproducción propia, y CR-010 en parte (los tres pendientes, aceptados como deuda). Las pruebas cubren los arreglos y fallan sin ellos. No hay hallazgos MEDIUM o superiores abiertos. Quedan CR-011 y CR-012 (LOW) y CR-013 (NIT); los dos LOW se corrigen en una línea cada uno y recomiendo aplicarlos antes del commit, pero no bloquean. La validación manual de QA de IMPL-003 §8 (Firefox, `vim`/`htop`, portapapeles, CA-002 y macOS) sigue pendiente.

Modelo: claude-opus-5-5 (Claude Code).

---

## Ronda 3-4

> Hecho por: code-reviewer · claude-opus-5-5 · Claude Code · 2026-12-15 · ronda 3-4

### Alcance
Solo los cambios de las rondas 3 y 4, sobre el árbol de trabajo actual (sin commit):
- `bin/viewer.js`: `try/catch` del `reconcile` periódico y las llamadas a `auditHost`.
- `lib/console-http.js`: `auditHost`.
- `viewer/console.js`: `start(e, { reopen })` y el clic en «Abrir de nuevo».
- `test/console.test.js`: `try/finally` de la prueba CR-003.
- `test/console-viewer.test.js`: pruebas DEF-001 y DEF-002.
- `docs/TECHNICAL.md`: deuda aceptada.

Entradas: QA-003 (DEF-001 y DEF-002) e IMPL-003, rondas 3 y 4. `npm test`: 169 de 169, sin procesos de prueba vivos al terminar.

### Estado
| ID | Estado | Verificación |
|---|---|---|
| CR-011 | **Resuelto** | `bin/viewer.js:561-563`: `try/catch` que registra solo `e.message` (un error de SQLite, nunca contenido de la terminal), como mucho una línea cada 15 s. |
| CR-012 | **Resuelto** | `test/console.test.js:367-380`: el `finally` mata el grupo del ayudante (es su líder, con `detached`) y el `sleep` marcado. La shell muere con el SIGHUP al cerrarse el maestro. Una regresión ya no cuelga la ejecución. |
| Deuda (pongs, `probePython`, SIGKILL de reserva) | **Documentada** | `docs/TECHNICAL.md:422-426`, con el alcance correcto. |
| DEF-001 | **Resuelto en el código** (ver CR-014) | `viewer/console.js:116`: el clic llama a `dispose` y luego a `start(e, { reopen: true })`. En `:186-188`, solo con `reopen` se ignora la sesión `ended` y se llama a `open`, que en el servidor sustituye la sesión terminada (`old.state === 'ended'` → `replaced`). |
| DEF-002 | **Resuelto** | `bin/viewer.js:369-372` y `:556` llaman a `auditHost`, que a su vez usa `reject('host', …)`. Es el mismo limitador de 30 por minuto con resumen de omitidos. El Host se trunca a 40 caracteres y `line()` cambia todo lo que no sea `[\w.:-]` por `_`, así que no se pueden inyectar saltos de línea. Solo se registra la ruta genérica (`/api/console` o `ws`), sin query ni cuerpo. |

### Comprobaciones pedidas
- **No se abre una sesión sin que el usuario lo pida:** `reopen` solo es `true` en el manejador del botón. `show()` sigue llamando a `start(e)` sin opciones, y solo en los estados `idle/noroots/unavailable/error`. Al recargar o entrar por primera vez con una sesión `ended`, `found` se mantiene, así que se ve «Sesión terminada (código N)» con el botón y no se llama a `open`. Abrir un proyecto sigue sin arrancar ninguna shell.
- **Doble clic en «Abrir de nuevo»:** el primer clic, en su manejador síncrono, llama a `start()`, que oculta el botón (`e.reopen.hidden = true`) antes de cualquier `await`, así que el segundo clic no llega a un botón visible. Si llegaran dos `start` seguidos, el `token` por entrada anula el primero (`e.token !== my`). Una salvedad ya existente y no explotable con el botón oculto: en `open()` (`:250`) una llamada anulada cierra `r.id`, y si las dos peticiones hubieran recibido la misma sesión `existing`, cerraría la sesión buena. Ver CR-015.
- **Ramas de `reopen`:** sin raíces existentes muestra «Sin carpeta». Con varias raíces muestra el selector (y el servidor sustituye la sesión terminada también con un índice de raíz). Con una sesión `active` en el servidor (estado `lost` sin reinicio del visor), `open` devuelve `existing` y se reconecta, sin crear una segunda shell. Es correcto.
- **Inundación del log por `auditHost`:** comparte el límite global de 30 rechazos por minuto, así que el journal queda acotado. Como el contador es compartido, una página con DNS rebinding puede gastar el cupo y hacer que otros rechazos de ese minuto solo cuenten en «N rechazos más omitidos». Lo acepto (NIT, ver CR-015).

### Hallazgos nuevos
#### CR-014 · LOW · testing
- **Ubicación:** `test/console-viewer.test.js:424-441` (prueba DEF-001).
- **Problema:** la prueba solo ejercita el servidor (`open` tras `exit` devuelve `state:'new'`), que ya funcionaba antes de la ronda 4. Pasaría igual sin el arreglo de `viewer/console.js`, que es donde estaba el defecto. No hay prueba automatizada del navegador.
- **Recomendación:** que QA repita CA-011 y el paso 8 de QA-003 §9 en un navegador real, que es la verificación que de verdad cierra DEF-001. No bloquea.

#### CR-015 · NIT
- `viewer/console.js:250`: al anular una llamada, `open()` cierra `r.id` aunque sea una sesión `existing` compartida con la llamada vigente. Hoy no se alcanza (botón oculto y `show()` no reinicia en `loading`). Basta con cerrar solo si `r.state === 'new'`.
- `bin/viewer.js:556`: `auditHost('ws', …)` registra cualquier upgrade con Host ajeno, no solo los de `/api/console/ws`. Es inofensivo y está acotado por el límite.
- El cupo de 30 por minuto es compartido entre todos los motivos (explicado arriba).

### Decisión ronda 3-4

**`APPROVE_WITH_NITS`**

CR-011, CR-012, DEF-001 (en el código) y DEF-002 están resueltos, y la deuda queda documentada. Nada abre una sesión sin que el usuario lo pida, el doble clic no puede duplicar ni cerrar sesiones con el botón oculto, y `auditHost` no registra datos de más y queda bajo el límite. Quedan CR-014 (LOW: la prueba DEF-001 no cubre el cliente; la verificación de QA en un navegador real sustituye a la prueba que falta) y CR-015 (NIT). No hay hallazgos MEDIUM o superiores abiertos.

Modelo: claude-opus-5-5 (Claude Code).
