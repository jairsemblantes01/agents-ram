# Diseño técnico: PLAN-003 Pestaña «Consola» (terminal interactiva en el visor)

> Hecho por: software-architect · claude-opus-5-5 · Claude Code · 2026-12-15

## 1. Estado

**Aprobado por el usuario el 2026-12-15** (READY_FOR_IMPLEMENTATION): P-A diseño aprobado (python3 ≥ 3.9, shell de login); P-B cerrar verificado solo en Linux, en Mac se desactiva si no se comprueba el uid; P-C CSP en todo el visor; P-D 4 consolas, 30 min sin cliente, parar el visor cierra todas. Implementado y cerrado: ver .ai/decisions/CLOSE-003-consola.md.

Texto original: Diseño completo, **pendiente de aprobación humana** (NEEDS_INPUT). Riesgo **HIGH** (sección 4): por contrato no puede pasar a implementación sin el visto bueno explícito del usuario sobre este diseño y sobre las preguntas P-A a P-D de la sección 11. Ninguna pregunta cambia la estructura del plan; solo ajustan valores o aceptan riesgos.

## 2. Especificación de referencia

SPEC-003-consola (READY_FOR_ARCHITECTURE). Contrato: RN-001…RN-011, RF-001…RF-012, RNF-001…RNF-018, CA-001…CA-028.

Preguntas de la spec cerradas por el usuario (vía líder):

- **P-1:** la pestaña aparece en **todos** los proyectos con nombre, también en los locales sin equipo (p. ej. SNAI).
- **P-2:** se acepta vendorizar xterm.js (MIT) y sus addons como archivos estáticos, sin build ni dependencias npm nuevas en runtime.
- Solo Linux y macOS. Sin `node-pty` ni otros módulos nativos.

Este plan no cambia el alcance. Las precisiones que añade (shell de login, selector de raíz con un clic extra, CSP global) están justificadas en la sección 10.

## 3. Sistema actual (archivo:línea)

### Servidor (`bin/viewer.js`)

- `:31` `PORT = env('VIEWER_PORT') || 4317`. `:522` `server.listen(PORT, '127.0.0.1')`: solo IPv4 de loopback.
- `:70` `LOCAL_HOSTS` y `:349` rechazo con 403 de todo `Host` ajeno. Esto **solo cubre el evento `request`**: hoy no hay listener de `upgrade` (Node cierra el socket). Al añadir uno, la comprobación de Host debe repetirse dentro.
- `:71` `sameOrigin` acepta peticiones **sin** `Origin`. `:123-125` `writeAllowed` exige además `Content-Type: application/json`. La consola necesita algo más estricto (RNF-002).
- `:141-156` PUT/DELETE de `/api/tags`: crear, renombrar (`setTag` con `previous`, que borra e inserta) y borrar etiquetas. `:163-237` `/api/team`, varias rutas cambian etiquetas (`leave-project`, `exclude-root`, `restore-root`, `sync`…). Las etiquetas también cambian desde la CLI (`bin/tags.js`) y la sincronización del equipo, fuera del proceso del visor.
- `:19-27` el único flujo largo actual es SSE (`/api/team/stream`).
- `:42-49` `serveStatic`: sin cabeceras de seguridad (ni CSP ni `X-Frame-Options`). `:504-508` sirve todo `viewer/`, así que `viewer/vendor/...` se sirve sin tocar la ruta.
- No hay manejadores de señales (`process.on` no aparece en `bin/` ni en `lib/`). Con SIGTERM o SIGINT, Node muere sin limpiar nada.

### Raíces de un proyecto (`lib/db.js`)

- `:212-217` `listTags(db)`: `[{ tag, roots }]`, raíces **ordenadas por `root_path`**.
- `:230-232` `rootsOfTag`: sin `ORDER BY`, así que su orden no está definido.
- `:210` `MAX_TAG_ROOTS = 20`.
- `:234-242` `normalizeRoot`: rutas absolutas y resueltas, nunca el home ni una carpeta que lo contenga.
- `lib/team.js` no aporta raíces propias para la consola. La consola trabaja sobre etiquetas locales, que es lo que abre el editor del visor.

### Interfaz

- `viewer/index.html:247-254` `#tag-tabs`. `:289-306` scripts clásicos (sin módulos ni bundler), **sin `<script>` en línea ni manejadores `on*=`** (comprobado): se puede aplicar `script-src 'self'`.
- `viewer/tags.js:1073` `PTABS`. `:1075-1102` `applyPTab` con `bar.hidden = !inTeam` (`:1083`). `:1081` elige la primera pestaña disponible. `:1224-1229` clic en una pestaña. `:823-845` `show(name, roots)` abre un proyecto. `:805-811` `showAll()`. `:916` y `:1491` borran la etiqueta desde la interfaz.
- `viewer/icons.svg` ya tiene el icono `terminal`. `viewer/style.css:779-791` tiene los estilos `.ptabs`.
- No hay ningún `<iframe>` en el visor, así que `frame-ancestors 'none'` no rompe nada.

### Escritorio

- `bin/desktop.js:41-58`: el visor corre como servicio de usuario `agents-ram-viewer.service`, `Type=simple`, `Restart=on-failure` y `KillMode` por defecto (`control-group`). Al pararlo, systemd envía SIGTERM a **todo** el cgroup, que incluye las shells hijas.
- `desktop/tray.py:79-84`: la ventana es Chromium `--app=URL`, el mismo visor web.
- Entorno real del servicio en este PC: `SHELL=/usr/bin/zsh` y un `PATH` mínimo, sin `~/.local/bin` ni nvm.

### Pruebas

`npm test` = `AGENTS_RAM_CODE_TOOLS=0 node --test test/*.test.js`. Ninguna prueba levanta `bin/viewer.js` hoy. `test/stream.test.js` y `test/presence.test.js` lanzan el hub con `spawn` y directorios en `mkdtemp`; las nuevas pruebas seguirán ese patrón. `lib/paths.js` usa `AGENTS_RAM_DB_DIR` como directorio de datos aislable.

### Evidencia medida en este PC

Node 22.14.0, Python 3.14.4, util-linux 2.41.3, zsh. Prototipos desechables en `/tmp/claude-1000/s/903856210151/scratchpad/pty/`.

| Prueba | Resultado |
|---|---|
| Ayudante Python `pty.fork`, eco `echo MARK$((40+2))` | Primer eco en 214-266 ms (incluye el arranque de zsh). Después, 5-11 ms. |
| Tamaño inicial `stty size` | `24 80`. Tras `TIOCSWINSZ` 132×40: `40 132`. |
| Ctrl+C (`\x03`) con `sleep 100` | `sleep` termina y vuelve el prompt. |
| `exit 3` | El canal de control recibe `{"exit":3}`. |
| Limpieza de la sesión | `sleep 777 &` y `(sleep 778 &)` (huérfano reasignado, misma sesión): `pgrep -s <sid>` los encuentra y no queda ninguno. |
| SIGKILL al proceso Node | El ayudante ve EOF en stdin, limpia la sesión y a los 4 s no queda ni el ayudante ni ningún `sleep`. |
| Contrapresión con `yes` y stdout pausado 2 s | 0 bytes extra y RSS del ayudante estable en 22 MB. |
| SIGTERM al ayudante bloqueado escribiendo | Sale en 2,2 s y `yes` desaparece. |
| Rendimiento | Unos 13 MB/s del pty a Node. |
| `script -qfec "bash -i" /dev/null` con stdin en tubería | `stty size` da `0 0`. No hay forma de fijar el tamaño desde fuera sin localizar el esclavo y usar `stty -F` (Linux) o `stty -f` (macOS), y la sintaxis BSD es distinta. **Descartado.** |
| UID del par TCP por `/proc/net/tcp` | Devuelve uid 1000 (el mío) en 1,6 ms. |
| `new WebSocket(url, { headers: { Origin } })` global de Node 22.14 | Envía el `Origin` elegido. Sirve para las pruebas de rechazo. |
| xterm.js 6.0.0 | Build UMD `lib/xterm.js` (488.663 B), sin `eval` ni `new Function`. Crea elementos `<style>`, así que la CSP necesita `style-src 'unsafe-inline'`. |

## 4. Clasificación de riesgo

**HIGH (confirmado).** Requiere aprobación humana explícita antes de implementar y revisión de seguridad reforzada.

### Lo que lo hace HIGH

- **Ejecución arbitraria de comandos.** Se abre en un servidor HTTP local una vía de ejecución de comandos con los permisos del usuario. Cualquier fallo de Host, Origin, token, del canal WebSocket o una XSS en el visor pasaría a ser ejecución remota de código.
- **XSS amplificada.** El visor pinta contenido que llega del hub (documentos, notas, reportes de otros integrantes). Con la consola, una XSS en cualquier vista del visor equivale a una shell en el PC.
- **Otros usuarios locales.** En un PC multiusuario, cualquier usuario local puede conectarse a `127.0.0.1:4317`. Hoy eso solo expone lectura de memoria y algunas escrituras; con la consola daría una shell como el dueño del visor.
- **Ciclo de vida de procesos.** Huérfanos, señales, apagado de systemd y consumo de memoria con salida intensa.
- **Dependencia de terceros en el navegador** (xterm.js), vendorizada.

### Lo que no lo lleva a CRITICAL

- Solo local. No hay datos persistentes, migraciones, dinero ni hub.
- Mismos permisos que el usuario, sin escalada.
- Se revierte con un `git revert`: sin esquema ni configuración persistente.

### Mitigaciones exigidas (todas en el diseño)

1. Host, `Origin` obligatorio, token y ticket de un solo uso.
2. **Verificación del UID del par TCP** (sección 7): solo el mismo usuario del sistema puede usar la consola.
3. CSP `script-src 'self'` en todo el visor.
4. Ayudante con limpieza por sesión y muerte garantizada por EOF.
5. Límites de memoria.
6. La revisión de código debe incluir una lectura de seguridad línea a línea de `lib/console-http.js`, `lib/console-ws.js` y `lib/console-pty.py`.

## 5. Diseño

### Enfoque elegido

1. **PTY:** un ayudante en Python estándar (`lib/console-pty.py`, solo con la biblioteca estándar: `pty`, `termios`, `fcntl`, `select`, `struct`, `signal`). Node lo lanza con `child_process.spawn` (`python3 -I -B`).
   - El ayudante crea el pty (`pty.fork`, que hace `setsid`, así que la shell es líder de sesión y de grupo), redimensiona con `TIOCSWINSZ` y limpia **toda la sesión** al cerrar.
   - Muere solo cuando su stdin llega a EOF, lo que garantiza que no queden shells si el visor muere por cualquier causa, incluido SIGKILL (comprobado).
2. **Transporte:** HTTP JSON para las órdenes (abrir, adjuntar, cerrar) y un **WebSocket mínimo escrito a mano** sobre `http` de Node para el flujo interactivo.
3. **Emulador:** xterm.js 6.0.0 + `@xterm/addon-fit` 0.11.0, vendorizados en `viewer/vendor/xterm/` y cargados bajo demanda al abrir la pestaña.

### Alternativas descartadas

| Alternativa | Motivo |
|---|---|
| `node-pty` | Nativo: lo prohíbe RNF-018. |
| `script -qfec` (util-linux) / `script -q /dev/null` (BSD) | No se puede redimensionar desde el servidor: `stty size` da `0 0` (medido), y hacerlo exige localizar el esclavo y usar `stty -F`/`-f` según el sistema. La sintaxis cambia entre Linux y macOS. El código de salida va mezclado con el flujo, y no limpia procesos en segundo plano ni desasociados. |
| Ayudante en C compilado al instalar | Es una dependencia nativa por otra vía. |
| `python3 -c 'import pty; pty.spawn(...)'` | No permite redimensionar desde fuera ni informar del código de salida, y deja los trabajos en segundo plano. |
| SSE para la salida + POST por tecla | Cada consola abierta ocupa una de las 6 conexiones HTTP/1.1 por origen del navegador, igual que el SSE del equipo. Con 4 consolas y el SSE se agotan y **el visor deja de responder**. Además hay un POST por pulsación, con orden a reconstruir y el doble de superficie CSRF. Los WebSocket no cuentan en ese límite. |
| Librería `ws` de npm | Es una dependencia de runtime nueva (RNF-018 pide aprobación). El subconjunto necesario cabe en unas 150 líneas probables (sección 9). |
| Emulador propio en el navegador | No cumple RF-003 (vim, top, pantalla alternativa, 24 bits) a un coste razonable. |
| Pasar el token en el `Sec-WebSocket-Protocol` | Funciona, pero el token largo viajaría en cada conexión. Con el ticket de un solo uso, el token solo aparece en peticiones `fetch` con cabecera propia. |

### Componentes y archivos

| Archivo | Nuevo/Mod. | Responsabilidad |
|---|---|---|
| `lib/console-pty.py` | nuevo | Ayudante pty (protocolo abajo). Python ≥ 3.9 y solo biblioteca estándar. |
| `lib/console.js` | nuevo | `OutputLog` (búfer circular con offsets), `Session`, `ConsoleManager` (abrir, adjuntar, cerrar, caducar, conciliar, apagar), `chooseShell`, `shellEnv`, `availability`. Sin HTTP. |
| `lib/console-ws.js` | nuevo | WebSocket servidor mínimo (RFC 6455): `acceptKey`, `handshake`, `FrameParser` (máscara obligatoria, fragmentos, control, límite de tamaño), `encodeFrame`, `WsConn` (ping/pong, cierre). Sin lógica de consola. |
| `lib/console-http.js` | nuevo | Seguridad y rutas: token, Origin, `Sec-Fetch-Site`, UID del par, tickets, auditoría con límite, `handle(req,res,url)` y `upgrade(req,socket,head)`. Cablea el WS con el gestor. |
| `bin/viewer.js` | mod. | Delegar `/api/console/*`, `server.on('upgrade')`, conciliar tras escrituras de etiquetas o equipo, señales, cabeceras de seguridad en lo estático. |
| `viewer/console.js` | nuevo | Interfaz: carga perezosa de xterm, estados, WS por proyecto, control de flujo, teclado, portapapeles, redimensión, accesibilidad. |
| `viewer/index.html` | mod. | Botón de pestaña `console`, panel `#tag-console` y `<script src="/console.js">`. |
| `viewer/tags.js` | mod. | `applyPTab`: barra visible para todo proyecto con nombre, pestaña `console` y aviso a `AgentsConsole` al cambiar de proyecto o pestaña. |
| `viewer/style.css` | mod. | Estilos del panel y de la terminal, y aviso de pantalla estrecha. |
| `viewer/vendor/xterm/*` | nuevo | `xterm.js`, `xterm.css`, `addon-fit.js`, `LICENSE-xterm`, `LICENSE-addon-fit` y `VENDOR.md`. |
| `test/console-ws.test.js` | nuevo | Unitarias del códec WS. |
| `test/console.test.js` | nuevo | Gestor y ayudante con shell real. |
| `test/console-viewer.test.js` | nuevo | Integración con `bin/viewer.js` real. |
| `docs/TECHNICAL.md`, `README.md` | mod. | Documentación (paso 10). |

### Protocolo del ayudante (`lib/console-pty.py`)

Invocación:

```
python3 -I -B lib/console-pty.py <shell> <cwd> <cols> <rows>
```

Node lo lanza con `stdio: ['pipe','pipe','pipe','pipe']`, `detached: true` (grupo propio, para que Ctrl+C en la terminal que lanzó `npm run viewer` no le llegue) y el `env` de `shellEnv()`.

Canales:

- **stdin (Node → ayudante):** tramas `[tipo:1 byte][longitud:uint32 BE][carga]`.
  - `d`: bytes de entrada para el pty.
  - `r`: redimensión, carga `uint16 cols, uint16 rows` BE. El ayudante aplica `TIOCSWINSZ` y el núcleo envía SIGWINCH al grupo en primer plano.
  - No hay trama de cierre: el cierre es SIGTERM, porque el ayudante puede estar bloqueado escribiendo en stdout.
- **stdout (ayudante → Node):** bytes crudos del pty. La escritura bloqueante da contrapresión natural (medido).
- **fd 3 (ayudante → Node):** líneas JSON de control:
  - `{"t":"started","pid":N}`
  - `{"t":"error","code":"cwd"|"exec","message":"…"}`
  - `{"t":"exit","code":N|null,"signal":S|null}`
- **stderr:** solo para diagnóstico del propio ayudante. Node lo descarta (nunca contiene bytes de la terminal).

Comportamiento obligatorio:

1. `os.chdir(cwd)` **en el padre, antes de `fork`**. Si falla, emite `error/cwd` y sale con 2 sin crear ningún proceso (RN-004: sin respaldo a otra carpeta).
2. En el hijo:
   - `os.closerange(3, 1024)` antes de `exec`, para que la shell **no herede** el canal de control ni otros descriptores. El prototipo no lo hacía: corregirlo.
   - `execv(shell, ['-' + basename(shell)])`: **shell interactiva de login** (D-4).
   - Si `exec` falla, prueba `/bin/sh` con `['-sh']`. Si también falla, escribe el motivo en el pty y hace `_exit(127)`.
3. En el padre:
   - Ignora SIGINT, SIGHUP y SIGPIPE.
   - SIGTERM lanza `shutdown()` y luego informa de la salida.
   - `BrokenPipeError` al escribir en stdout (Node murió) lleva a `shutdown()`.
4. Bucle:
   - `select([master, stdin], timeout=0.25)` y `waitpid(pid, WNOHANG)` en cada vuelta. **No esperar a EIO del maestro**: un trabajo en segundo plano que conserve el esclavo abierto lo impediría (medido con zsh).
   - Si la shell terminó, vaciar la salida pendiente, `shutdown()` y emitir `exit`.
   - EOF en stdin lleva a `shutdown()` (el visor murió o cerró).
5. `shutdown()`:
   - Para cada señal en (SIGHUP, 1 s), (SIGTERM, 1 s), (SIGKILL, 0): enviarla a todos los PID de `pgrep -s <sid>` (`sid` = PID de la shell) o, si `pgrep` no está, a `-pgid` de la shell y a `tcgetpgrp(master)`.
   - Cerrar el maestro tras SIGHUP.
   - Parar en cuanto la sesión quede vacía.
   - Tarda como mucho unos 2,5 s.
6. Código de salida sin `os.waitstatus_to_exitcode` (es de Python 3.9; vale, pero se prefiere `WIFEXITED`/`WTERMSIG`, que es portable).

### Gestor (`lib/console.js`)

Constantes, en un solo sitio y exportadas para las pruebas:

```js
const LIMITS = {
  maxSessions: 4,              // RN-010
  idleMs: 30 * 60 * 1000,      // RN-008d; AGENTS_RAM_CONSOLE_IDLE_MS solo para pruebas (mín. 1000)
  bufferBytes: 256 * 1024,     // RN-007, RNF-006
  maxInputMsg: 64 * 1024,      // por mensaje de entrada
  maxWsFrame: 1024 * 1024,     // trama entrante máxima (cierre 1009)
  clientHighWater: 1024 * 1024,// bytes pendientes por cliente antes de marcarlo «retrasado»
  maxClientsPerSession: 4,
  cols: [2, 500], rows: [1, 200],
  ticketTtlMs: 30 * 1000,
  killGraceMs: 5000,           // si el ayudante no sale tras SIGTERM: SIGKILL a él y a -pgid de la shell
  reconcileMs: 15 * 1000,
};
```

- **`OutputLog`** (pura): `append(buf)`; `total` (offset absoluto); `start` (offset del primer byte conservado); `since(offset)` devuelve `{ gap: boolean, data: Buffer }`. Si se recorta, salta los bytes de continuación UTF-8 iniciales (`0x80-0xBF`) para no empezar a mitad de carácter.
- **`Session`**:
  - Campos: `id` (16 bytes aleatorios en hex), `project`, `root` (la registrada), `cwd` (realpath), `shell`, `startedAt`, `state` (`starting`/`active`/`ended`), `cols`/`rows`, `clients` (Set), `log` (OutputLog) y `exit`.
  - Lee el stdout del ayudante **siempre**, con o sin clientes: el pty nunca se bloquea por un navegador lento, igual que tmux. La memoria la acota `bufferBytes`.
  - Por cada cliente guarda `sent` (offset enviado), `paused` (control de flujo del navegador) y `lagging`.
  - `pump(client)`: mientras no esté en pausa y `socket.writableLength < clientHighWater`, envía `log.since(client.sent)`. Si `gap`, envía antes `{t:'gap'}`. Al pasar el umbral marca `lagging` y retoma en `drain`.
  - **Entrada:** si `helper.stdin.write()` devuelve `false`, `socket.pause()` en todos los clientes de la sesión hasta `drain`. Es contrapresión TCP, sin cola en memoria.
  - **Redimensión:** gana la última recibida, de cualquier cliente. Solo se reenvía si cambia.
- **`ConsoleManager`**:
  - `open({ project, rootIndex, cols, rows })`, en este orden:
    1. disponibilidad;
    2. raíces de `rootsOf(project)` (orden de `listTags`); si es `null`, 404;
    3. índice: entero en rango o 400;
    4. sesión existente del proyecto: se devuelve `existing`; si se pidió otra raíz, 409 con la raíz en uso;
    5. límite: 429;
    6. sin índice, primera raíz con `fs.statSync(realpath).isDirectory()`; con índice, esa o 409 `{ expected: roots }`;
    7. `spawn`.
  - `attach(id, from)` devuelve un ticket, o 410 si la sesión no existe o terminó.
  - `close(id, reason)`.
  - `reconcile()`: cierra con `reason:'project'` toda sesión cuyo `project` ya no exista o cuya `root` ya no esté entre sus raíces. Cubre borrar, renombrar y quitar la raíz desde el visor, la CLI o la sincronización del equipo (RN-008b).
  - `shutdownAll()`: SIGTERM a todos los ayudantes y espera hasta `killGraceMs`.
  - `list()`: proyecto, id, antigüedad, clientes y raíz. **Nunca** contenido.
  - Caducidad: al quedar en 0 clientes arranca un temporizador `idleMs` (con `unref`), que se cancela al adjuntar.
- **`chooseShell(env)`**: `env.SHELL` si es ruta absoluta, archivo regular y ejecutable (`fs.accessSync(X_OK)`); si no, `/bin/sh` (RN-005, CA-021).
- **`shellEnv(baseEnv, { shell, cwd })`**:
  - Parte de una copia del entorno del visor.
  - Quita las claves `npm_*` (las mete `npm run viewer`) y `AGENTS_RAM_CONSOLE_*`.
  - Fija `TERM=xterm-256color`, `COLORTERM=truecolor`, `SHELL=<elegida>` y `PWD=<cwd>`.
  - El token no está nunca en `process.env`: solo vive en memoria de `console-http.js`.
- **`availability({ platform, uid, python })`** devuelve `{ ok, reason }`:
  - `win32` → «La consola aún no está disponible en Windows».
  - `uid === 0` → «La consola no se ofrece si el visor corre como root».
  - Sin python3 ≥ 3.9 → «Falta python3 (en macOS: xcode-select --install)».
  - La sonda de python (`python3 -I -c 'import sys,pty,termios,fcntl; sys.exit(sys.version_info < (3,9))'`) se ejecuta una vez y se cachea (con `spawnSync`, plazo de 3 s, solo en la primera consulta).

### API HTTP (`/api/console/*`, todo JSON y `Cache-Control: no-store`)

Comprobaciones comunes, en este orden. Cada rechazo deja una línea de auditoría (RNF-008):

1. `Host` ∈ `LOCAL_HOSTS` (ya lo hace `viewer.js:349`; se repite en `upgrade`).
2. **UID del par** = `process.getuid()` (sección 7). Si falla: 403.
3. `Sec-Fetch-Site`, si viene, ∈ {`same-origin`, `none`}. Si no: 403.

| Método y ruta | Además exige | Respuesta |
|---|---|---|
| `GET /api/console/info[?project=X]` | Nada más: es la ruta que entrega el token. Una página de otro origen no puede leerla (sin CORS), y otro usuario local la rechaza por UID. | `{ available, reason, token, platform, limits:{maxSessions}, sessions:[…], project?: { roots:[{index,path,exists}], session:{id,root,cwd,shell,state,startedAt,clients}|null } }` |
| `POST /api/console/open` `{ project, root?, cols, rows }` | `Origin` presente y exacto, `Content-Type: application/json`, cabecera `X-Console-Token` (comparada con `timingSafeEqual`), cuerpo ≤ 4 KiB. Campos desconocidos (`path`, `cmd`…) se ignoran (CA-019). | 200 `{ id, project, cwd, shell, cols, rows, state:'new'|'existing', ticket }`. 400 índice inválido. 404 proyecto. 409 `{ expected:[…] }` sin raíz existente o con otra raíz en uso. 429 límite. 503 no disponible. 500 fallo de arranque, con mensaje. |
| `POST /api/console/attach` `{ id, from }` | Igual que `open`. | 200 `{ ticket }` o 410 `{ ended:true, exit }`. |
| `POST /api/console/close` `{ id }` | Igual que `open`. | 200 `{ ok:true }`. Idempotente. |
| `GET /api/console/ws?ticket=T` (Upgrade) | Host, UID, `Origin` presente y exacto, `Sec-WebSocket-Version: 13`, ticket válido, no caducado y **de un solo uso** (se borra al usarlo; está ligado a `id` y `from`), y menos de `maxClientsPerSession` clientes. | 101 o 403/400/410, con `HTTP/1.1 <código>` y `socket.destroy()`. |

- Sin token o con token inválido: 403 `{ error:'No autorizado' }`, sin revelar si el proyecto existe (CA-018).
- El token son 32 bytes de `crypto.randomBytes`, en hex, generados al cargar el módulo. No se escribe en disco ni en logs.

### Mensajes WebSocket

- **Cliente → servidor:** solo tramas de texto JSON. Una binaria provoca el cierre 1003.
  - `{t:'in', d:string}`: se codifica en UTF-8. Si pasa de `maxInputMsg`, cierre 1009. El cliente trocea lo que pega en partes de 32 KiB.
  - `{t:'size', cols, rows}`: enteros fuera de rango se ignoran.
  - `{t:'pause'}` y `{t:'resume'}`: control de flujo de xterm.
- **Servidor → cliente:**
  - Tramas **binarias**: bytes del pty, tal cual. xterm decodifica UTF-8 entre trozos.
  - Tramas de texto:
    - `{t:'hello', id, cols, rows, from, gap}`
    - `{t:'gap'}`
    - `{t:'exit', code, signal}`
    - `{t:'closed', reason:'user'|'idle'|'project'|'shutdown'}`
- **Mantenimiento:** ping cada 30 s. Si no hay pong en 75 s, se cierra el socket. Así la caducidad por inactividad (RN-008d) es fiable tras suspender el PC.
- **Varias ventanas sobre la misma sesión** (spec §11): todas reciben la salida y todas pueden escribir, como en `tmux attach`. El tamaño lo fija la última que redimensiona. Cada cliente lo reenvía al ganar el foco.

### Interfaz (`viewer/console.js` + cambios en `tags.js`)

**`applyPTab`:**

- `bar.hidden = state.current === null` (antes `!inTeam`).
- `PTABS = ['summary','share','members','items','reports','console','folders']` y `avail.console = state.current !== null`.
- La pestaña inicial **nunca** es `console`: si nada está disponible, `folders`. Así seleccionar un proyecto no arranca procesos (D-5).
- Con la pestaña `console`, `#tag-team` se oculta como con `folders`.
- El panel `#tag-console` se muestra solo con `console`.
- Se llama a `window.AgentsConsole.show(state.current)` o `.hide()`.
- `showAll()` y el cambio de proyecto llaman a `.hide()`.

**`viewer/console.js`** (IIFE, `window.AgentsConsole`):

- **Carga perezosa** la primera vez: añade `<link>` a `/vendor/xterm/xterm.css` y `<script>` a `/vendor/xterm/xterm.js` y `/vendor/xterm/addon-fit.js`. El visor no paga los 490 KB si no se usa la consola.
- **Estado por proyecto** en un `Map`: `{ term, fit, ws, id, received, pending, paused, el }`. Al cambiar de pestaña o de proyecto, el `div` de la terminal se oculta pero **el WS y la instancia de xterm siguen vivos**. La salida sigue entrando y al volver no hay huecos ni duplicados (RN-007, CA-010).
- **Flujo** de `show(project)`:
  1. `GET /api/console/info?project=` y luego:
     - no disponible: muestra el motivo;
     - sin raíces existentes: lista las esperadas y un botón «Ir a Carpetas»;
     - una raíz existente o sesión existente: abre o adjunta directamente (RF-002);
     - varias raíces existentes y sin sesión: selector con la primera elegida y el botón «Abrir consola» (RN-004/RF-011, CA-004).
  2. `POST open`, `new WebSocket('ws://' + location.host + '/api/console/ws?ticket=…')` y `binaryType='arraybuffer'`.
- **Barra del panel:** ruta (`cwd`) y shell visibles, estado («Conectando…», «Conectada», «Sesión terminada (código N)», «Se perdió la conexión: el visor se reinició») y botones «Cerrar consola» (confirmación de dos clics, como `armable`, D-6) y «Abrir de nuevo».
- **Reconexión:**
  - Si el WS se cierra sin `exit` ni `closed`, hace `POST attach { id, from: received }` hasta 3 veces con espera creciente (0,5, 1 y 2 s).
  - Si responde 410: «Sesión terminada».
  - Si responde 403 (token nuevo porque el visor se reinició): «Se perdió la conexión: el visor se reinició», **sin** crear otra sesión (RF-009).
  - Tras recargar la página (`received = 0`), el servidor repinta hasta 256 KiB del búfer y el cliente envía su tamaño, lo que hace repintar a vim o top.
- **Control de flujo** (patrón recomendado por xterm.js): `pending += n` en cada trozo y `term.write(data, () => pending -= n)`. Si `pending > 512 KiB`, envía `pause`; si baja de `128 KiB`, envía `resume`.
- **Teclado** (`attachCustomKeyEventHandler`):
  - Ctrl+Shift+C, o Ctrl+C con selección: copia con `navigator.clipboard.writeText` (localhost es contexto seguro).
  - Ctrl+Shift+V y Ctrl+V: devuelve `false` para que el navegador lance `paste`, que xterm envía con pegado entre corchetes si la aplicación lo activó.
  - **Ctrl+Shift+E** devuelve el foco a la pestaña activa (RNF-016; desviación permitida: otra combinación si choca).
  - El resto lo maneja xterm (Ctrl+C sin selección, Ctrl+D, Ctrl+Z, Ctrl+L, flechas, Tab).
- **Redimensión:** `ResizeObserver` sobre el contenedor, `fit.fit()` con espera de 100 ms y `term.onResize` envía `size`.
- **Accesibilidad:** el textarea de xterm recibe `aria-label="Consola de <proyecto>"` y el panel tiene `role="tabpanel"`.
- **Pantalla estrecha** (`matchMedia('(max-width: 480px)')`): aviso «Una terminal sin teclado físico es poco práctica» sobre la terminal. La terminal ocupa el 100 % del ancho sin desborde (CA-025).
- **Tema:** colores tomados de las variables CSS del visor. `scrollback: 5000` y `fontFamily` monoespaciada del sistema.

## 6. Datos y migraciones

- No hay esquema, tablas, archivos ni configuración persistente (RN-006).
- Variable nueva **solo para pruebas:** `AGENTS_RAM_CONSOLE_IDLE_MS`. Se documenta en TECHNICAL como ajuste de desarrollo.
- Archivos estáticos nuevos en `viewer/vendor/xterm/`.
- **Rollback:** `git revert` del commit o commits. Las shells abiertas mueren al reiniciar el visor.

### Vendorización (P-2)

| Paquete | Versión | Archivo en el repo | Origen en el tarball | sha256 del archivo |
|---|---|---|---|---|
| `@xterm/xterm` | **6.0.0** | `viewer/vendor/xterm/xterm.js` | `package/lib/xterm.js` | `14903579ff54664cd72f8e8699e6961a6272c21863ec1c3b118cdc8af5d4a972` |
| | | `viewer/vendor/xterm/xterm.css` | `package/css/xterm.css` | `854a7c0fb70e8b1a083c16797ab827299fb18744f5ad34f227b48337e33293c6` |
| | | `viewer/vendor/xterm/LICENSE-xterm` | `package/LICENSE` (MIT) | (copia literal) |
| `@xterm/addon-fit` | **0.11.0** | `viewer/vendor/xterm/addon-fit.js` | `package/lib/addon-fit.js` | `ba3ea256ce0620a0992a197d6c9baea64823fc93d8da07a9e366ca9943c18527` |
| | | `viewer/vendor/xterm/LICENSE-addon-fit` | `package/LICENSE` (MIT) | (copia literal) |

- Integridad del registro, comprobada contra el tarball descargado:
  - `@xterm/xterm@6.0.0`: `sha512-TQwDdQGtwwDt+2cgKDLn0IRaSxYu1tSUjgKarSDkUM0ZNiSRXFpjxEsvc/Zgc5kq5omJ+V0a8/kIM2WD3sMOYg==`
  - `@xterm/addon-fit@0.11.0`: `sha512-jYcgT6xtVYhnhgxh3QgYDnnNMYTcf8ElbxxFzX0IZo+vabQqSPAjC3c1wJrKB5E19VwQei89QCiZZP86DCPF7g==`
- **Cómo obtenerlos:**
  1. En un directorio vacío fuera del repo, `npm pack @xterm/xterm@6.0.0 @xterm/addon-fit@0.11.0`.
  2. Verificar con `openssl dgst -sha512 -binary <tgz> | base64` contra el `dist.integrity` de `npm view`.
  3. `tar -xzf`, copiar **byte a byte** los archivos de la tabla y verificar con `sha256sum`.
  - No se ejecuta nada del paquete y no se toca `package.json`.
- `VENDOR.md` registra: versiones, URL del registro, `dist.integrity`, los sha256, la fecha y el procedimiento de actualización.
- `addon-web-links` **no** se incluye (YAGNI). xterm 6 ya enlaza OSC 8. Si se quiere después, es otro archivo con el mismo procedimiento.
- Los `.js` conservan su línea `//# sourceMappingURL` (no se modifican para que el sha256 coincida). El `.map` no se incluye: las DevTools muestran un 404 inofensivo.

## 7. Seguridad

### Defensas en capas

| Amenaza | Defensa |
|---|---|
| Otro equipo de la red | `listen('127.0.0.1')` sin opción para cambiarlo (RNF-001). |
| DNS rebinding | `Host` exacto en las peticiones y **también en `upgrade`**. |
| CSRF desde otra web (incluido `http://localhost:<otro puerto>`) | `Origin` obligatorio y exacto en POST y WS. JSON obligatorio. `X-Console-Token` (cabecera propia: el navegador exige preflight y no hay CORS). `Sec-Fetch-Site` debe ser `same-origin`; otro puerto de localhost es `same-site` y se rechaza. |
| Secuestro de WebSocket entre sitios | `Origin` exacto en el handshake y ticket de un solo uso (30 s) que solo obtiene quien tiene el token. |
| **Otro usuario local** (`curl` a 127.0.0.1:4317) | **UID del par TCP** igual al del visor en `info`, `open`, `attach`, `close` y `ws`. Linux: se busca en `/proc/net/tcp` la fila con `local=127.0.0.1:<remotePort>` y `rem=127.0.0.1:<PORT>`, columna `uid` (medido: 1,6 ms). macOS: `lsof -nP -a -u <uid> -iTCP@127.0.0.1:<remotePort> -sTCP:ESTABLISHED -t`, con 2 s de plazo: tiene que encontrar un proceso propio (sin verificar, P-B). **Si no se puede determinar, se rechaza.** |
| XSS en el visor (contenido del hub) que lea el token | CSP en todas las respuestas HTML (D-7): `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws://localhost:<PORT> ws://127.0.0.1:<PORT>; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`. Además `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` y `Referrer-Policy: no-referrer`. |
| Clickjacking (engañar para teclear en la consola) | `frame-ancestors 'none'` y `X-Frame-Options: DENY` (RNF-009). |
| Inyección de ruta o comando | El cliente envía nombre de proyecto e índice. La ruta sale de `listTags` y se resuelve con `realpath` y `isDirectory`. `spawn` con argv fijo y sin shell. El nombre del proyecto no se pasa nunca al ayudante (RNF-004/005). |
| Escalada | Si `uid === 0`, no disponible. Sin `sudo` (RNF-007). |
| Fuga del token | Solo en memoria. No va en la URL de la página, el `env` de la shell ni los logs. Se compara con `crypto.timingSafeEqual` sobre buffers de igual longitud (si la longitud difiere, se rechaza sin comparar). |
| Agotamiento | Topes de sesiones, clientes, tramas, mensajes y búfer. Contrapresión de entrada. Salida acotada por cliente. |

### Auditoría (RNF-008)

- Una línea por apertura, cierre y rechazo en la salida estándar del visor (que va al journal con systemd), con prefijo `[consola]`, hora ISO, acción, proyecto (si se conoce y es válido), id corto de sesión, PID, código de salida y motivo (`host`, `origin`, `token`, `peer`, `fetch-site`, `ticket`, `limit`, `root`, `unavailable`).
- **Nunca** bytes de la terminal ni la ruta de trabajo.
- Los rechazos se limitan a 30 por minuto. Después se escribe una sola línea `[consola] N rechazos más omitidos`, para que una página hostil no inunde el journal.

### Riesgo residual

Sección 11.

## 8. Plan de implementación

Propietario: **un solo `software-developer`**, en secuencia. Cada paso termina con sus pruebas en verde.

**Archivos que puede tocar (y ninguno más):**

- Nuevos:
  - `lib/console-pty.py`, `lib/console.js`, `lib/console-ws.js` y `lib/console-http.js`.
  - `viewer/console.js`.
  - `viewer/vendor/xterm/{xterm.js,xterm.css,addon-fit.js,LICENSE-xterm,LICENSE-addon-fit,VENDOR.md}`.
  - `test/console-ws.test.js`, `test/console.test.js` y `test/console-viewer.test.js`.
- Modificados:
  - `bin/viewer.js`.
  - `viewer/index.html`, `viewer/tags.js` y `viewer/style.css`.
  - `docs/TECHNICAL.md` y `README.md`.

**Pasos:**

1. **Vendorizar xterm** (`viewer/vendor/xterm/*`). Seguir el procedimiento de la sección 6, en un directorio temporal fuera del repo. Comprobar los sha256 y escribir `VENDOR.md`.
2. **Ayudante** (`lib/console-pty.py`). Implementar el protocolo de la sección 5. Puede partir del prototipo `/tmp/claude-1000/s/903856210151/scratchpad/pty/helper.py`, pero aplicando las correcciones marcadas:
   - `chdir` antes de `fork`;
   - `closerange` en el hijo;
   - shell de login;
   - respaldo a `/bin/sh`;
   - mensajes `started`/`error`;
   - `BrokenPipe` lleva a `shutdown`;
   - código de salida portable.
3. **`lib/console-ws.js` + `test/console-ws.test.js`.** Implementar:
   - `acceptKey` (vector de la RFC: clave `dGhlIHNhbXBsZSBub25jZQ==`, aceptación `s3pPLMBiTxaQ9kYGzzhZRbK+xOo=`);
   - parser con payloads de 7, 16 y 64 bits, máscara obligatoria (sin máscara, cierre 1002), fragmentación de texto, ping/pong y cierre;
   - límite `maxWsFrame` (1009);
   - `encodeFrame` sin máscara.
4. **`lib/console.js` + `test/console.test.js`.** `OutputLog`, `chooseShell`, `shellEnv`, `availability`, `Session` y `ConsoleManager` con `rootsOf` y `spawnHelper` inyectables (las pruebas usan el ayudante real).
5. **`lib/console-http.js`.** Token, UID del par (Linux y macOS), comprobaciones, tickets, rutas, `upgrade`, auditoría con límite y `createConsoleHttp({ port, localHosts, manager, log })`. Debe exportar el parser de `/proc/net/tcp` como función pura para probarlo con un fixture.
6. **`bin/viewer.js`:**
   - Crear el gestor con `rootsOf = (t) => (listTags(db).find((x) => x.tag === t) || {}).roots || null`.
   - Delegar `url.pathname.startsWith('/api/console/')` **antes** del resto de rutas.
   - `server.on('upgrade', consoleHttp.upgrade)`: toda ruta que no sea `/api/console/ws` se responde con 404 y `destroy`.
   - Tras cada PUT/DELETE de `/api/tags` y cada escritura de `/api/team`, `manager.reconcile()`. Además, intervalo `reconcileMs` con `unref`.
   - `process.on('SIGTERM'|'SIGINT'|'SIGHUP')`: `shutdownAll()` con un tope de 4 s y `process.exit(0)`. `process.on('exit')`: SIGTERM síncrono a los ayudantes que queden.
   - En `serveStatic`, las cabeceras de seguridad de la sección 7. La CSP solo en `.html`; `nosniff` en todo.
   - `docs/TECHNICAL.md` no se toca en este paso.
7. **Interfaz:**
   - `viewer/index.html`: botón `<button type="button" role="tab" data-ptab="console">` con el icono `terminal` y el texto «Consola», antes de «Carpetas»; panel `<div class="ppanel" data-ppanel="console" id="tag-console" role="tabpanel" hidden>`; `<script src="/console.js">` antes de `/tags.js`.
   - `viewer/tags.js`: `applyPTab` y las llamadas a `AgentsConsole`, según la sección 5.
   - `viewer/console.js`.
   - `viewer/style.css`: panel a la altura disponible, con `min-height: 320px` y altura `calc(100vh - …)` ajustada a la cabecera; barra del panel; aviso estrecho; sin desborde horizontal.
8. **`test/console-viewer.test.js`.** Integración, según la sección 9.
9. **Verificación local:**
   - `npm test` en verde.
   - `pgrep -f console-pty.py` vacío al terminar.
   - `git status`: solo los archivos listados.
   - Prueba manual en Chromium y Firefox con la lista de QA de la sección 9.
10. **Documentación:**
    - `docs/TECHNICAL.md`, «Privacy and security»: viñeta nueva «Console tab» (capas de la sección 7, sin contenido guardado, requisitos python3 y pgrep, Windows no). Añadir los archivos nuevos en «Project layout».
    - `README.md`: párrafo breve de uso (qué es, que se abre en la carpeta del proyecto, que muere al cerrar el visor y que necesita python3).

**Condiciones de parada** (detenerse y consultar al arquitecto):

- Hace falta una dependencia npm, un binario nativo o modificar `package.json`.
- El ayudante no puede cumplir en este PC alguna de estas: eco, redimensión, código de salida o cero procesos tras cierre, SIGTERM o SIGKILL del visor.
- La CSP rompe una vista existente y no se arregla sin `'unsafe-inline'` o `'unsafe-eval'` en `script-src`.
- La comprobación del UID del par falla con conexiones legítimas en Linux (p. ej. el navegador conecta por una ruta que no aparece en `/proc/net/tcp`).
- Alguna prueba deja procesos vivos o tarda más de 60 s en total.
- Hay que tocar archivos fuera de la lista o cambiar el comportamiento de las pestañas de equipo existentes.

**Desviaciones permitidas sin consulta:**

- Nombres internos.
- Valores de `LIMITS` dentro de ±50 %, salvo `maxSessions`, `idleMs` y `bufferBytes`, que vienen de la spec.
- Repartir funciones entre `console-http.js` y `console-ws.js`.
- Otra combinación de teclas para salir del foco, si Ctrl+Shift+E choca con el navegador.
- Estilos.
- Usar `/proc/<pid>/stat` en lugar de `pgrep` en Linux, si se mantiene `pgrep -s` en macOS.

## 9. Plan de pruebas

Todas las pruebas que lanzan procesos llevan `{ skip }` si `process.platform === 'win32'` o si no hay `python3` ≥ 3.9 (con mensaje). Usan `mkdtemp`, `AGENTS_RAM_DB_DIR` temporal, un puerto aleatorio libre (`AGENTS_RAM_VIEWER_PORT`), `SHELL=/bin/sh` fijo para que el arranque sea rápido y determinista (salvo CA-003, que usa la `$SHELL` del entorno) y marcadores únicos (`sleep 9871`, `secreto-ca020-<rand>`). Un `after()` global hace SIGKILL al visor hijo y comprueba con `pgrep -f` que no queda ningún marcador ni `console-pty.py` (CA-028).

### `test/console-ws.test.js` (unitarias, sin procesos)

`acceptKey` con el vector de la RFC. Ida y vuelta de tramas de 0 B, 125 B, 126 B, 65535 B y 65536 B. Rechazo de trama sin máscara (1002), de trama mayor que `maxWsFrame` (1009) y de binaria de cliente en la capa de consola (1003). Fragmentos de texto reensamblados. Ping respondido con pong de la misma carga. El cierre devuelve el código.

### `test/console.test.js` (gestor y ayudante reales, sin HTTP)

| CA | Prueba |
|---|---|
| CA-003 | `open` sobre un tmp: `pwd` devuelve el realpath, `echo $SHELL` coincide con la shell elegida y el primer eco llega en menos de 3 s. |
| CA-004 | Dos raíces, solo existe la segunda: `cwd` = la segunda. Ambas existen: sin índice, la primera; con `root:1`, la segunda. |
| CA-005 | Ninguna existe: 409 con `expected`, `list()` vacío y ningún `console-pty.py` vivo. |
| CA-007 | `sleep 100` + `\x03` y luego `echo OK$((1+1))`: aparece `OK2`. |
| CA-008 | Redimensión 132×40: `stty size` da `40 132`. |
| CA-010 (servidor) | `OutputLog`: `since(offset)` sin duplicados ni huecos. Recorte con `gap:true`. Sin empezar a mitad de un carácter UTF-8. Dos clientes con `from` distintos reciben lo correcto. |
| CA-011 | `exit 3`: evento `{code:3}`, la sesión pasa a `ended` y `pgrep -s <sid>` queda vacío. Con `sleep 9871 &` antes de `exit`, tampoco queda. |
| CA-014 | `idleMs=1000` y 0 clientes: en menos de 4 s se cierra con `reason:'idle'` y sin procesos. |
| CA-015 | 4 sesiones abiertas: la 5.ª da 429 y las 4 siguen respondiendo al eco. |
| CA-019 | Índice `-1`, `99` o `'a'`: 400. Cuerpo con `path:'/etc'` y `cmd:'rm'`: se ignoran y `cwd` es la raíz registrada. |
| CA-021 | `SHELL=/no/existe`: `chooseShell` da `/bin/sh` y `echo $SHELL` da `/bin/sh`. `chdir` a una carpeta borrada entre la consulta y el arranque: error `cwd` sin proceso. |
| CA-022, CA-024 | `availability({ uid:0 })` y `availability({ platform:'win32' })` dan `ok:false` con el texto de la spec. `open` no lanza nada (espía de `spawnHelper`). |
| CA-013 (gestor) | Se quita la raíz de `rootsOf` y `reconcile()` cierra con `project` y sin procesos. |
| RN-005 | `shellEnv`: sin claves `npm_*` ni `AGENTS_RAM_CONSOLE_*`, con `TERM` y `COLORTERM`. Ningún valor del entorno contiene el token. |
| Contrapresión | Con `yes` y un cliente falso que no drena, el `log` no pasa de `bufferBytes` y la memoria de la sesión queda acotada. |

### `test/console-viewer.test.js` (visor real como hijo)

| CA | Prueba |
|---|---|
| CA-016 | `Host: evil.test:<port>` en `info`, `open` y `upgrade`: 403 y ninguna sesión. Comprobar que `server.address()` (o `ss -ltn`) escucha solo en 127.0.0.1. |
| CA-017 | `open` con `Origin: http://evil.test` y con `Origin: http://localhost:<otro>`: 403. `open` **sin** Origin con token válido: 403. WS con `Origin` ajeno y ticket válido: 403, y el ticket queda consumido. `Sec-Fetch-Site: cross-site`: 403. |
| CA-018 | Sin token o con un token de igual longitud alterado: 403 sin sesión. El token no aparece en la salida capturada del visor y `env` dentro de la consola no lo contiene. |
| CA-003, CA-010 | Flujo completo `info` → `open` → WS: eco y `pwd`. Cerrar el WS y `attach` con `from = recibido`: no se repite ningún byte y llegan los nuevos del bucle `echo $i`. Ticket reutilizado: 403. |
| CA-012 | Con `sleep 9871` en primer plano, SIGTERM al visor: en menos de 5 s no hay `sleep 9871` ni `console-pty.py`. Repetir con **SIGINT** y con **SIGKILL** (prueba de EOF). |
| CA-013 | `DELETE /api/tags/<p>` con la sesión abierta: el WS recibe `{t:'closed', reason:'project'}` y no quedan procesos. Ídem al renombrar con PUT `previous`. |
| CA-020 | `echo secreto-ca020-<rand>` y cierre: la cadena no está en ningún archivo bajo `AGENTS_RAM_DB_DIR` (recorrido recursivo) ni en el stdout/stderr del visor. Con `rg -n "require\\(.*(team|hub|presence|agent-runs)" lib/console*.js` sin resultados se demuestra que no hay llamadas al hub ni presencia (RN-011). |
| CA-023 | `yes` en la consola con un cliente WS que lee, y otro que envía `pause`: 20 llamadas a `/api/stats`, cada una en menos de 1 s. El RSS del visor (`/proc/<pid>/status` VmRSS) crece menos de 64 MB en 10 s; QA repite con 30 s. |
| CA-027 | Tras los rechazos de CA-016 a CA-019, la salida del visor tiene líneas `[consola] … rechazo motivo=<x>` sin bytes de terminal. |
| UID del par | Parser de `/proc/net/tcp` con un fixture (coincidencia y no coincidencia). Conexión real: el uid propio se acepta. Si `getPeerUid` devuelve `null`, se rechaza (inyectado). |
| CSP | `GET /` tiene `Content-Security-Policy` con `script-src 'self'` y `frame-ancestors 'none'`, y `X-Frame-Options: DENY`. |

### QA manual (navegador; no automatizable sin navegador)

| CA | Comprobación |
|---|---|
| CA-001, CA-002 | Proyecto local sin equipo (SNAI): la barra solo tiene Consola y Carpetas. Proyecto de equipo como no administrador: las pestañas de siempre más Consola antes de Carpetas. |
| CA-006 | `ls --color=auto`, `printf '\e[38;2;255;0;0mrojo\e[0m'`, `vim` y `htop`. Salir de vim sin residuos. |
| CA-007 | Ctrl+C sobre `sleep 100`. |
| CA-008 | Redimensionar la ventana: `stty size` y `top` se ajustan. |
| CA-009 | Copiar con Ctrl+Shift+C y pegar en otro campo. Pegar con Ctrl+Shift+V y con Ctrl+V. |
| CA-010 | Bucle `echo $i`: cambiar a Carpetas y volver, cambiar de proyecto y volver, y recargar. Sin huecos ni duplicados. |
| CA-011 | `exit` muestra «Sesión terminada (código 0)» y «Abrir de nuevo». |
| CA-025 | Ventana de menos de 480 px: aviso visible y sin scroll horizontal. |
| RF-009 | `systemctl --user restart agents-ram-viewer`: la pestaña dice «se reinició» y no abre otra sola. |
| Teclado | `claude` y `cursor-agent` arrancan en la consola. Ctrl+Shift+E saca el foco. |
| Escritorio | Ventana de escritorio (`--app`): igual que en el navegador. |
| CSP | Recorrer todas las vistas del visor (Memoria, Grafo, Biblioteca, Equipo, Proyectos, Agentes y Ajustes) sin errores CSP en la consola del navegador. |
| CA-026 | `git diff package.json` vacío. |

## 10. Decisiones (ADR en línea)

- **D-1. PTY con un ayudante en Python estándar** (`lib/console-pty.py`).
  - Contexto: RNF-018 y S-3.
  - Evidencia: sección 3 (eco, redimensión, Ctrl+C, código de salida, limpieza de sesión, SIGKILL del visor y contrapresión, todo medido).
  - Alternativas: `script` (no redimensiona, medido), `node-pty` (nativo) y un ayudante en C (compilación).
  - Consecuencias:
    - Requisito de runtime nuevo: `python3` ≥ 3.9 en el PATH del visor. Ya existe en Linux, y `desktop/tray.py` ya depende de él. En macOS viene con las Command Line Tools, que también instalan git.
    - Si falta, la pestaña lo explica y no rompe nada.
- **D-2. WebSocket propio sobre `http` y órdenes por HTTP JSON.**
  - Contexto: el límite de 6 conexiones por origen del navegador hace inviable el SSE con varias consolas, la latencia y la superficie CSRF.
  - Alternativas: SSE + POST (descartado) y la librería `ws` (dependencia nueva).
  - Consecuencia: unas 150 líneas de protocolo con pruebas propias, que son superficie de seguridad y requieren revisión línea a línea.
- **D-3. Token + ticket de un solo uso + UID del par.**
  - Contexto: RNF-002/003 y el riesgo de otro usuario local, que la spec no contempla.
  - Alternativas: token solo (otro usuario local lo lee con `curl`) o socket Unix con permisos (el navegador no puede usarlo).
  - Consecuencia: en Linux, 1,6 ms por orden. En macOS se usa `lsof`, sin verificar, y si no se puede determinar se rechaza (P-B).
- **D-4. Shell interactiva de login** (`argv[0] = '-<shell>'`).
  - Contexto: el servicio de systemd tiene un `PATH` mínimo (medido). Con login se leen `~/.profile`/`~/.zprofile` y el `PATH` es el de una terminal normal (en macOS, Terminal.app también abre shells de login).
  - Consecuencia: el arranque puede ser algo más lento si los perfiles son pesados. `$SHELL` no cambia (CA-003 se cumple).
- **D-5. Abrir un proyecto nunca arranca una shell.**
  - La pestaña inicial no es nunca Consola: en proyectos sin equipo es Carpetas, como hoy.
  - La sesión se crea al pulsar la pestaña (RF-002). Con varias raíces existentes hace falta un clic en «Abrir consola» para elegir antes (RN-004).
- **D-6. «Cerrar consola» siempre con confirmación de dos clics.** La spec lo permite si no se detecta el proceso en primer plano. Detectarlo (`tcgetpgrp`) añade protocolo sin valor proporcional (YAGNI).
- **D-7. CSP estricta y anti-framing en todo el visor.**
  - Contexto: con la consola, una XSS equivale a ejecución de código.
  - Comprobado: no hay scripts en línea, manejadores `on*=` ni recursos externos, y xterm no usa `eval`.
  - Alternativa: CSP solo en la consola, que no sirve porque el visor es una sola página y la XSS de cualquier vista lee el token.
  - Consecuencia: cambia las cabeceras de todas las páginas. Hay una condición de parada si rompe algo.
- **D-8. El pty no se bloquea por un navegador lento.** Búfer circular con offsets y clientes «retrasados» que se ponen al día desde el búfer. La continuidad (RF-010) y la memoria acotada (RNF-006) se resuelven con un único mecanismo. Consecuencia: un `yes` sin nadie mirando consume CPU hasta que se cierre o caduque, igual que en tmux.
- **D-9. Orden de raíces = el de `listTags`** (alfabético por ruta). `rootsOfTag` no define orden. El índice que envía el cliente se refiere a ese orden, el mismo que ve el usuario en Carpetas.
- **D-10. xterm.js 6.0.0 + addon-fit 0.11.0, UMD, carga perezosa y sin web-links.**

## 11. Riesgos y preguntas abiertas

### Confirmado (medido en este PC)

Todo lo de la tabla de evidencia de la sección 3. Además, el servicio tiene `SHELL=/usr/bin/zsh`. No hay iframes, scripts en línea ni recursos externos en el visor. Los hashes de xterm coinciden con el registro.

### Riesgos residuales

- **macOS sin verificar.** `pty.fork`, `pgrep -s`, `lsof` para el UID del par y Python de las CLT. El diseño usa solo APIs POSIX presentes en macOS, pero ninguna prueba se ha ejecutado allí. Si no hay un Mac para QA, el cierre debe aceptarlo como limitación (P-B).
- **Procesos que salen de la sesión** (`setsid`, `nohup setsid`, `tmux new -d`, daemons) sobreviven al cierre a propósito. Se documenta.
- **Caída del propio ayudante** (p. ej. OOM-kill): el núcleo envía SIGHUP a la shell al cerrarse el maestro. Los trabajos en segundo plano que ignoren SIGHUP pueden quedar. Con systemd, el `KillMode=control-group` los mata al parar el servicio.
- **Extensiones del navegador con permisos sobre localhost** pueden leer el token. Está fuera del alcance de cualquier defensa web y se documenta.
- **XSS no cubierta por la CSP**, como la inyección de HTML sin script (phishing dentro del visor). La revisión debe auditar lo que se pinta del hub (`markdown.js`, `library-team.js`, `reports-ui.js`).
- **Los navegadores de fondo** ralentizan xterm. La sesión sigue y el cliente se pone al día. Si pasa de 256 KiB, se marca el hueco.
- **Reiniciar el servicio del visor mata las shells**, incluidos agentes largos (`claude`). Es lo que pide RN-008c; se avisa en la interfaz y el README.
- **Coste de mantenimiento** del WebSocket propio y de una dependencia vendorizada que no recibe parches automáticos (VENDOR.md documenta cómo actualizar).

### Preguntas para el usuario (no bloquean la estructura del plan, sí la aprobación HIGH)

- **P-A (aprobación HIGH).** ¿Apruebas este diseño? En particular, que la consola **requiera `python3` ≥ 3.9** en el PC (en macOS, las Command Line Tools) y que arranque tu shell **como shell de login** (lee `~/.profile`/`~/.zprofile`), para tener el mismo PATH que una terminal normal.
- **P-B (macOS).** ¿Hay un Mac para probar antes del cierre? Si no, ¿aceptas cerrar con macOS «implementado pero sin verificar»? Si allí no se puede comprobar el usuario de la conexión, la consola se desactiva (falla cerrada). ¿De acuerdo con ese comportamiento?
- **P-C (CSP global).** Para que un fallo en otra parte del visor no se convierta en una shell, el plan añade una política de seguridad de contenido a **todo** el visor. Si algo dejara de verse, se para y se avisa. ¿De acuerdo?
- **P-D (valores).** ¿Confirmas 4 consolas como máximo, cierre a los 30 min sin ninguna ventana conectada y que reiniciar o parar el visor cierre todas las consolas, con los agentes que tengan dentro?

### Memoria compartida

Las herramientas `memory_search` y `memory_save` no están disponibles en esta sesión del arquitecto. No se consultó ni se guardó nada. Si el líder las tiene, conviene guardar D-1, D-2, D-3 y D-7 como notas breves con el identificador PLAN-003.

## 12. Entrega al desarrollador (tras la aprobación humana)

- **Diseño:** PLAN-003 en esta versión. **Spec:** SPEC-003.
- **Alcance de archivos:** sección 8.
- **Criterios:** CA-001…CA-028, según la sección 9. Los que solo se pueden comprobar en el navegador van en la lista de QA manual.
- **Constantes:** `LIMITS` (sección 5). **Versión de xterm y hashes:** sección 6.
- **Desviaciones permitidas y condiciones de parada:** sección 8.
- **Prototipos de referencia** (desechables, no copiar sin las correcciones del paso 2): `/tmp/claude-1000/s/903856210151/scratchpad/pty/helper.py`, `drive.js`, `bp.js`, `peer.js` y `ws.js`.

NEEDS_INPUT (aprobación humana de un cambio HIGH y P-A…P-D)
