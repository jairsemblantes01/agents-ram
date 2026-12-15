# Implementation Report

> Hecho por: software-developer · sonnet · Claude Code · 2026-12-15

## 1. Task
SPEC-003 / PLAN-003: pestaña «Consola» (terminal interactiva en el visor). Riesgo HIGH, diseño aprobado por el usuario (P-A a P-D cerradas). Rama `feat/consola`, sin commit.

## 2. Summary
Ayudante pty en Python estándar (`lib/console-pty.py`), WebSocket mínimo propio, gestor de sesiones con búfer circular, capa de seguridad (Host, peer UID, Origin, token, ticket de un solo uso, auditoría con límite), CSP en todo el visor, interfaz con xterm.js 6.0.0 + addon-fit 0.11.0 vendorizados (sha256 verificados contra el plan y `dist.integrity` contra el registro) y pestaña visible en todo proyecto con nombre. Los proyectos sin equipo solo ven «Consola» y «Carpetas». Abrir un proyecto nunca arranca una shell.

## 3. Files changed
Nuevos:
- `lib/console-pty.py`: ayudante pty (protocolo del plan; `chdir` antes de `fork`, `closerange` en el hijo, shell de login con respaldo a `/bin/sh`, mensajes `started`/`error`/`exit`, EOF/BrokenPipe/SIGTERM llevan a limpieza de sesión).
- `lib/console.js`: `OutputLog`, `Session`, `ConsoleManager`, `chooseShell`, `shellEnv`, `availability`, `LIMITS`.
- `lib/console-ws.js`: `acceptKey`, `FrameParser`, `encodeFrame`, `WsConn`.
- `lib/console-http.js`: seguridad, rutas `/api/console/*`, `upgrade`, parsers de `/proc/net/tcp` y `lsof`.
- `viewer/console.js`: interfaz de la pestaña.
- `viewer/vendor/xterm/{xterm.js,xterm.css,addon-fit.js,LICENSE-xterm,LICENSE-addon-fit,VENDOR.md}`.
- `test/console-ws.test.js`, `test/console.test.js`, `test/console-viewer.test.js`.

Modificados:
- `bin/viewer.js`: gestor y `consoleHttp`, delegación de `/api/console/` antes del resto, `server.on('upgrade')` (Host repetido y 404 para rutas ajenas), `reconcile()` tras escrituras de `/api/tags` y `/api/team` (no GET) y cada 15 s (`unref`), señales SIGTERM/SIGINT/SIGHUP con tope de 4 s y `process.on('exit')`, CSP + `X-Frame-Options` + `Referrer-Policy` en HTML y `nosniff` en todo lo estático.
- `viewer/index.html`: botón de pestaña `console` (icono `terminal`, antes de «Carpetas»), panel `#tag-console`, `<script src="/console.js">`.
- `viewer/tags.js`: `PTABS`/`applyPTab` (barra visible con cualquier proyecto con nombre; la pestaña inicial nunca es Consola; `#tag-team` oculto con Consola; `AgentsConsole.show/hide`), `showAll()` y `show()` (al cambiar de proyecto no se entra en Consola).
- `viewer/style.css`: estilos del panel, barra, aviso estrecho y, a ≤480 px, `flex-wrap` en `.lib-editor-head` (ver sección 4).
- `docs/TECHNICAL.md` (viñeta «Console tab», variable de pruebas, layout, python3) y `README.md` (párrafo breve).

`package.json` sin cambios.

## 4. Technical decisions
Desviaciones respecto al plan (todas dentro de «permitidas» salvo la marcada):
- Nombres internos y reparto: `precheck`, `reject`, `takeTicket`, `Session.pump`, etc. La emisión de tickets y la auditoría viven en `console-http.js`; el gestor llama a un `audit` inyectado que `createConsoleHttp` asigna. (Permitida: repartir funciones.)
- Atajo para devolver el foco a las pestañas: se aceptan **Ctrl+Alt+E y Ctrl+Shift+E**. En Firefox Ctrl+Shift+E abre el panel de Red; Ctrl+Alt+E es la alternativa. (Permitida: otra combinación si choca.)
- Se añade a `LIMITS` `startTimeoutMs: 10 s` (plazo para que el ayudante emita `started`). Valor nuevo, no estaba en el plan.
- Error de carpeta desaparecida entre consulta y arranque: el gestor responde 500 con `extra.code === 'cwd'` (el plan solo exige «error cwd sin proceso»).
- Estilo (permitida): en pantallas ≤480 px se añadió `.tags .lib-editor-head { flex-wrap: wrap; }`. Sin esa regla, el botón «Salir del proyecto» de la cabecera existente provocaba 485 px de scroll en una ventana de 420 px (desborde ya presente antes de este cambio, en cualquier pestaña del proyecto); CA-025 lo exige. Es una única regla de maquetación sin efecto a >480 px.
- `shellEnv` fija también `PWD`; `pgrep` es obligatorio en el ayudante salvo que no exista (entonces usa `killpg` del grupo y del grupo en primer plano). No se usó `/proc/<pid>/stat`.
- Versión de `VENDOR.md`: se incluyen versiones, integridad `sha512`, `sha256` y procedimiento de actualización.
- El tamaño inicial `cols × rows` lo mide xterm tras `fit()` antes de pedir `open`; el ayudante aplica `TIOCSWINSZ` justo tras `pty.fork` (hay una ventana mínima en la que una shell podría leer 24×80; xterm reenvía `size` al recibir `hello`, así que queda corregido).

## 5. Tests executed
```
$ npm test    (AGENTS_RAM_CODE_TOOLS=0 node --test test/*.test.js)   [2 ejecuciones consecutivas]
# tests 155   # pass 155   # fail 0   # skipped 0   # duration_ms ~17900
```
PASSED (155/155: 116 previos + 39 nuevos). Los tests nuevos:
```
$ node --test test/console-ws.test.js       -> 8 pass / 0 fail (~60 ms)            PASSED
$ node --test test/console.test.js          -> 19 pass / 0 fail (~5,1 s)           PASSED
$ node --test test/console-viewer.test.js   -> 12 pass / 0 fail (~8,2 s)           PASSED
```

Cobertura de los tests de integración (visor real como hijo, puerto libre, `AGENTS_RAM_DB_DIR` temporal): CA-003, CA-010, CA-012 (SIGTERM, SIGINT, SIGKILL), CA-013 (borrar y renombrar), CA-016, CA-017, CA-018, CA-019, CA-020, CA-023, CA-027, CSP/cabeceras, parser de `/proc/net/tcp` y `lsof` con fixtures, rechazo si el UID del par es `null` o ajeno. Gestor/ayudante reales: CA-003, 004, 005, 007, 008, 010, 011, 013, 014, 015, 019, 021, 022, 024, RN-005, contrapresión. El `after()` de la prueba de integración comprueba (CA-028) que no queda ningún proceso con el directorio temporal en sus argumentos.

Procesos: tras cada ejecución, `ps` no muestra ningún `console-pty.py`, visor de prueba ni `sleep 98xx` míos (solo sigue el servicio real del usuario, PID 6960, que no toqué).

Verificación en navegador (no incluida en `npm test`): script desechable por CDP con `google-chrome --headless=new` contra un visor propio (puerto 48731, DB en el scratchpad, ambos detenidos al terminar). Resultado real:
- Recorrido de las 8 vistas (Proyectos, Biblioteca, Equipo, Información, Cuenta, Actividad, Cerebro, Ajustes): **sin errores CSP ni excepciones** en la consola del navegador (solo el aviso `Password field is not contained in a form`, preexistente).
- Proyecto local sin equipo: barra con solo `console,folders`; la pestaña activa al entrar es Carpetas y no se crea ninguna sesión hasta pulsar Consola.
- Consola: estado «Conectada», ruta mostrada, `echo hola$((1+1))`, `pwd`, color 24 bits y `stty size` correctos en la terminal.
- Bucle `B1..B5` con cambio a Carpetas y vuelta: continuo sin huecos. Cambiar a otro proyecto no abre shell. Tras recargar la página reconecta a la misma sesión (1 sesión) y repinta lo reciente.
- Ventana de 420 px: aviso visible y `scrollWidth` 410 ≤ `innerWidth` 420 (tras la regla de la sección 4).

## 6. Acceptance criteria
| CA | Estado |
|---|---|
| CA-001, CA-002 | cumplido para CA-001 (verificado en navegador headless); CA-002 pendiente de QA manual (no hay equipo en el entorno de prueba), código según plan |
| CA-003, 004, 005, 007, 008 | cumplido (automatizado, gestor/ayudante reales) |
| CA-006 | parcial: colores 24 bits verificados en navegador; `vim`/`htop`/`ls --color` pendientes de QA manual |
| CA-009 | pendiente (QA manual: portapapeles real) |
| CA-010 | cumplido (servidor, integración, y navegador para cambio de pestaña y recarga) |
| CA-011, 012, 013, 014, 015 | cumplido (automatizado) |
| CA-016, 017, 018, 019, 020 | cumplido (automatizado, visor real) |
| CA-021 | cumplido; el caso «tampoco `/bin/sh`» no se probó por no poder simularse sin tocar el sistema |
| CA-022, CA-024 | cumplido (unitario; `open` no lanza nada) |
| CA-023 | cumplido en 10 s con RSS < 64 MB (QA debe repetir 30 s) |
| CA-025 | cumplido en navegador a 420 px |
| CA-026 | cumplido (`package.json` sin cambios) |
| CA-027 | cumplido |
| CA-028 | cumplido (cero procesos al terminar) |

## 7. Risks and limitations
- **macOS sin verificar** (P-B): ni `pty.fork`, ni `pgrep -s`, ni `lsof` (`parseLsof` solo con fixture) se han ejecutado en Mac. Si el UID no se puede determinar, la consola falla cerrada (no se ofrece).
- **Linux, UID del par**: se lee `/proc/net/tcp` (IPv4 loopback). Verificado con conexiones reales de Node y Chrome (`localhost` incluida). Un navegador que llegue por otra ruta quedaría rechazado.
- Procesos que salen de la sesión (`setsid`, `tmux new -d`) sobreviven a propósito; documentado.
- Reiniciar el servicio mata las shells (y los agentes dentro); avisado en la interfaz y en el README.
- Extensiones del navegador con permiso sobre localhost pueden leer el token (documentado).
- `Ctrl+Shift+C` en Chrome abre el inspector si el navegador gana al `preventDefault`; en las pruebas headless no se pudo comprobar.
- Ventana de tamaño inicial: ver sección 4 (corregida por `size` en `hello`).
- El valor de `LIMITS.idleMs` lee `AGENTS_RAM_CONSOLE_IDLE_MS` al cargar el módulo (mín. 1000 ms); sirve solo para pruebas.
- Sin memoria compartida (`memory_save`) disponible en esta sesión: no se guardó nada.

## 8. Handoff
Revisión independiente a `CODE_REVIEWER`, con lectura de seguridad línea a línea de `lib/console-http.js`, `lib/console-ws.js` y `lib/console-pty.py` (mitigación 6 del plan). Validación a `SOFTWARE_QA`.

Pendiente para QA manual (navegador real, Chromium y Firefox): CA-002 (proyecto de equipo, no administrador), CA-006 (`ls --color`, `vim`, `htop`), CA-007 y CA-008 (Ctrl+C y `top` al redimensionar), CA-009 (Ctrl+Shift+C/V y Ctrl+V), CA-011 (`exit` → «Sesión terminada (código 0)»), RF-009 (`systemctl --user restart agents-ram-viewer` → «el visor se reinició»), `claude`/`cursor-agent`, atajo de foco, ventana de escritorio `--app`, CA-023 a 30 s, y recorrido de todas las vistas en Firefox buscando avisos CSP.

**Estado final: `IMPLEMENTED`**

---

## Ronda 2 (CR-003 REQUEST_CHANGES)

> Hecho por: software-developer · sonnet · Claude Code · 2026-12-15 · ronda 2

### Cambios por hallazgo
- **CR-001 (HIGH):** `createConsoleHttp` usa `typeof process.getuid === 'function' ? process.getuid() : -1`. `availability()` devuelve `ok:false` («La consola no está disponible en este sistema») si el uid es < 0. `GET /api/console/info` responde `available:false` con el motivo antes de la comprobación del par. Pruebas: carga de `createConsoleHttp` sin `getuid` en un proceso hijo, y visor real arrancado con `--require` que borra `process.getuid` (stats 200, info `available:false`, `open` 403). No se pudo simular win32 completo: falsear `process.platform` rompe el módulo nativo de SQLite.
- **CR-002:** `restore_signals()` en `lib/console-pty.py` pone `SIG_DFL` en todas las señales válidas (salvo KILL/STOP) antes de `closerange`/`execv`. Prueba: `SigIgn` = 0 y `yes | head -1` sin «Broken pipe». Comprobado que **falla sin el arreglo** y pasa con él.
- **CR-003:** el ayudante comprueba `getppid()` cambiado y, con entrada pendiente ≥256 KiB, `poll` con POLLHUP/POLLERR sobre stdin para detectar el EOF sin leer. Prueba con `stty raw -echo; sleep N`, 512 KiB y `stdin.end()`: el ayudante y el `sleep` desaparecen. Comprobado que **falla sin el arreglo** y pasa con él. No se usó `PR_SET_PDEATHSIG`.
- **CR-004:** `new URL` dentro de manejo de errores (400) y el manejador se renombra a `onRequest`, envuelto por `createServer` con `.catch` que responde 500, de modo que ningún rechazo tumba el visor. Prueba con `GET //a:99999`, `http://[::1` y `//` sobre socket crudo: 400/404 y el visor sigue respondiendo.
- **CR-005:** `OutputLog` pasa a bloques fijos de 16 KiB que juntan los trozos pequeños; `since()` es lineal (sin `unshift`). Prueba: 300 000 escrituras de 1 byte dejan ≤20 bloques y `since` tarda <50 ms.
- **CR-006:** `WsConn.finish()` marca el parser como muerto y quita el listener `data`; `onText` ignora si `conn.closed`. Prueba: Close + texto en el mismo trozo no llega a `onText`.
- **CR-007:** `parseProcNetTcp` exige estado `01` (ESTABLISHED) y sigue buscando; el orden little-endian queda documentado (Linux x86/arm). Prueba con fila TIME_WAIT previa.
- **CR-008:** CA-012 baja a 5 s (espera y aserción). Prueba de ticket caducado (`ticketTtlMs: 5`) y de un solo uso.
- **CR-009:** si el uid del par no se puede determinar (`null`), `info` responde 200 `available:false` con «La consola no está disponible en este sistema: no se puede comprobar el usuario de la conexión»; el resto de rutas siguen en 403 y el rechazo se audita como `peer`. Un uid distinto sigue siendo 403. Pruebas unitarias de ambos casos.
- **CR-010:** aplicados: `nosniff` en `json()`, auditoría truncada a 120, códigos de cierre reservados y Close de 1 byte → 1002, concatenación del parser sin coste cuadrático (prueba con 1 MiB en trozos de 100 B), sesión `ended` con pestaña conectada ahora arma el temporizador de inactividad, línea de control `null` ignorada. **Sin aplicar (anotado):** contrapresión de pongs ante ráfagas de ping, `spawnSync` de `probePython` (hasta 3 s la primera vez), SIGKILL de reserva solo al grupo de la shell.

### Pruebas ejecutadas
```
$ npm test  (3 ejecuciones consecutivas)
# tests 167   # pass 167   # fail 0   (~17,5 s cada una)
```
PASSED. 12 pruebas nuevas (3 de ws, 3 de gestor/ayudante, 6 de integración/unidad). Sin procesos míos vivos al terminar (solo el servicio real, PID 6960).

Estado final ronda 2: **`IMPLEMENTED`** (pendiente de nueva revisión).

---

## Ronda 3 (CR-003 ronda 2: APPROVE_WITH_NITS)

> Hecho por: software-developer · sonnet · Claude Code · 2026-12-15 · ronda 3

- **CR-011:** el `setInterval` de `reconcile()` en `bin/viewer.js` va dentro de `try/catch` y registra `[consola] reconcile falló: …` sin tumbar el visor. Sin prueba automatizada: no hay forma barata de hacer fallar `reconcile` en el visor real sin inyectar código de prueba en producción.
- **CR-012:** la prueba de CR-003 (`test/console.test.js`) tiene `try/finally` que hace `process.kill(-pid, 'SIGKILL')` al grupo del ayudante y mata el `sleep` marcado si algo falla.
- **Documentación:** `docs/TECHNICAL.md` (sección de la consola) recoge la deuda aceptada: pongs sin contrapresión, `spawnSync` de `probePython` (≤3 s, una vez) y SIGKILL de reserva solo al grupo de la shell si el ayudante se cuelga >5 s.

Pruebas: `npm test` dos veces: 167/167, 0 fallos. Sin procesos míos vivos.

Estado final ronda 3: **`IMPLEMENTED`**.

---

## Ronda 4 (QA_FAILED: DEF-001, DEF-002)

> Hecho por: software-developer · sonnet · Claude Code · 2026-12-15 · ronda 4

- **DEF-001 (HIGH):** `viewer/console.js`: «Abrir de nuevo» llama a `start(e, { reopen: true })`; con esa opción se ignora la sesión `ended` de `info` y se sigue hasta `open` (selector de carpeta incluido si hay varias raíces). Sin la opción (primer acceso o recarga con sesión terminada) se sigue mostrando «Sesión terminada». Pruebas: integración contra el visor real (`exit 4` → `info` dice `ended` → `open` devuelve estado `new`, id distinto y la consola responde `echo`). Esa prueba ya pasaba antes porque el fallo era del cliente; la evidencia del defecto corregido es la de navegador: script CDP con Chrome headless contra visor propio (puerto 48731, DB en el scratchpad): `exit 3` → «Sesión terminada (código 3)» con botón visible → clic → «Conectada», `echo NUEVA$((6+6))` aparece en la terminal y el visor lista una sola sesión `active` con id distinto del anterior.
- **DEF-002 (LOW):** `createConsoleHttp` expone `auditHost(ruta, host)` (rechazo `motivo=host`, Host truncado a 40 caracteres y saneado). `bin/viewer.js` lo llama cuando el Host es ajeno y la ruta empieza por `/api/console/` y en el `upgrade`. Prueba: Host de 200 caracteres → 403 y línea `[consola] … rechazo motivo=host` sin el Host completo.

Pruebas: `npm test` → 169/169, 0 fallos. `pgrep -f '[c]onsole-pty'` vacío; visor y Chrome de prueba detenidos; el servicio real (4317) no se tocó.

Estado final ronda 4: **`IMPLEMENTED`**.
