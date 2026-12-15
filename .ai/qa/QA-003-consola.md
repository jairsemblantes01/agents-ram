# QA Validation Report: QA-003 (SPEC-003 / PLAN-003 pestaña «Consola»)

> Hecho por: software-qa · sonnet · Claude Code · 2026-12-15

## 1. Change under test

- Repositorio `agents-ram`, rama `feat/consola`, cambios sin commit (versión bajo prueba = árbol de trabajo actual, rondas 1-3 de IMPL-003; CR-003 `APPROVE_WITH_NITS`, CR-011 y CR-012 aplicados).
- Archivos modificados: `README.md`, `bin/viewer.js`, `docs/TECHNICAL.md`, `viewer/index.html`, `viewer/style.css`, `viewer/tags.js`. Archivos nuevos: `lib/console.js`, `lib/console-http.js`, `lib/console-ws.js`, `lib/console-pty.py`, `viewer/console.js`, `viewer/vendor/xterm/`, pruebas `test/console*.test.js`, artefactos `.ai/`.
- Entradas: SPEC-003 (CA-001…CA-028), PLAN-003, IMPL-003, CR-003.
- QA no modificó código de producción. Solo escribió este informe y scripts de prueba fuera del repositorio (`/tmp/claude-1000/s/903856210151/scratchpad/qa/`).

## 2. Environment

- Linux, Node `v22.14.0`, Python 3 del sistema, Google Chrome 155 headless por CDP (`/usr/bin/google-chrome --headless=new`), shell del visor `/usr/bin/zsh`.
- Visor propio: `node bin/viewer.js` con `AGENTS_RAM_VIEWER_PORT=4999`, `AGENTS_RAM_DB_DIR=/tmp/claude-1000/s/903856210151/scratchpad/db`, `AGENTS_RAM_CONSOLE_IDLE_MS=8000` (600000 en las pruebas de señales). Proyectos de prueba con raíces en la carpeta temporal (`qa-proj`, `qa-two`, `qa-both`, `qa-ghost`, `qa-m1…m5`). No se tocó el visor real (puerto 4317, PID 6960) ni su base de datos.
- Limitaciones: `vim` no está instalado (se usó `top` y `less`, ambos pantalla alterna). Firefox 161 está instalado y `geckodriver` también, pero la creación de sesión se colgó (Firefox snap con el Firefox del usuario abierto) y se abortó. No hay equipo conectado, ni macOS, ni escritorio.
- Los textos de pantalla se leen del DOM de xterm (`.xterm-rows`). Las teclas se envían por `Input.insertText` / `Input.dispatchKeyEvent`.

## 3. Requirements traceability

| CA | Prueba | Resultado | Evidencia |
| --- | --- | --- | --- |
| CA-001 | Navegador: proyecto con nombre sin equipo | PASSED | Pestañas visibles `["Consola","Carpetas"]`, barra visible. |
| CA-002 | Requiere hub y un integrante no administrador | NOT RUN | Manual (sección 9). Parte cubierta por la suite (`npm test`). |
| CA-003 | Navegador: abrir Consola, `pwd`, `echo $SHELL` | PASSED | `pwd` = raíz del proyecto en 821 ms desde el clic; `$SHELL` = `/usr/bin/zsh` igual al del visor. |
| CA-004 | Navegador: `qa-two` (solo la 2.ª existe) y `qa-both` (ambas) | PASSED | Usa `/proj2` y muestra la ruta; con ambas ofrece selector (primera por defecto) y al elegir la 2.ª abre en `/p3b`. |
| CA-005 | Navegador: `qa-ghost` | PASSED | Mensaje con la ruta esperada; sin sesión en `/api/console/info`; sin ayudantes. |
| CA-006 | Navegador: `printf` truecolor/16 colores; `top`; `less` | PASSED (con nota) | `ROJO` con `rgb(255,0,0)` y `VERDE` con `xterm-fg-2`. `top` ocupa toda la pantalla (no se ve el texto anterior) y `less` igual; al salir de `less` vuelve el texto previo. Con `top` la restauración se comprobó en una ejecución previa (la `q` por `insertText` no llegó; con evento de tecla real `top` salió). `vim` no instalado. |
| CA-007 | Navegador: `sleep` + Ctrl+C | PASSED | `^C` visible, la sesión sigue (`echo VIVO-42`), no queda `sleep`. |
| CA-008 | Navegador: ventana 1200 a 800 px | PASSED | `stty size` pasó de `18 103` a `16 54`; `top` se repinta. |
| CA-009 | Portapapeles | NOT RUN | Manual (sección 9). |
| CA-010 | Navegador: bucle `n1…`, cambio a «Carpetas» y vuelta; recarga | PASSED | Tras volver: 1..8 continuo. Tras recargar: 1..13 continuo, misma sesión. |
| CA-011 | Navegador: `exit` | PASSED, con defecto | Con `true; exit`: «Sesión terminada (código 0)» y botón «Abrir de nuevo»; sin procesos. **«Abrir de nuevo» no funciona: ver DEF-001.** |
| CA-012 | Señales al visor con `sleep` en primer plano | PASSED | SIGTERM: sin shell ni `sleep` en 0,40 s. SIGINT: 0,39 s. SIGKILL: 0,38 s (el ayudante detecta el EOF). |
| CA-013 | Navegador: borrar proyecto con consola y `sleep` | PASSED | `DELETE /api/tags/…` 200; pestaña dice «Consola cerrada: el proyecto se eliminó…»; sin sesión; `sleep` y ayudante desaparecen en ~45 ms (5 repeticiones). |
| CA-014 | Cierre del navegador con `IDLE_MS=8000` | PASSED | A los ~8 s cierre por inactividad (log `motivo=idle`) y 0 ayudantes. |
| CA-015 | Navegador: 5 consolas | PASSED | La 5.ª: «Ya hay 4 consolas abiertas; cierra alguna». Las 4 existentes responden. |
| CA-016 | curl con `Host: evil.test` y `ss` | PASSED | 403 (open e info); socket en `127.0.0.1:4999` solo. Sin sesión. |
| CA-017 | curl con Origin ajeno, sin Origin con token; WS con Origin ajeno y sin Origin | PASSED | Todos 403; sin sesiones nuevas. |
| CA-018 | curl sin token, token falso, sin `application/json`; entorno y URL | PASSED | 403. El token de consola no está en el entorno de la shell ni en la URL ni en el log (`grep token` = 0). |
| CA-019 | curl con `root` 5 y -1, proyecto `../etc`, cuerpo con `cwd`/`cmd`/`shell` | PASSED | 400 «Carpeta no válida», 404 para el proyecto inexistente; `cwd/cmd/path/shell` ignorados (sin archivo `PWNED`, sesión en raíz registrada). |
| CA-020 | Marcador `secreto-ca020-QWERTY` en consola, búsqueda en BD y log | PASSED | `grep -rl` en `memory.db`, `memory.db-wal`, `memory.db-shm` y `viewer.log`: 0 coincidencias (también `strings`). Sin llamadas al hub (no configurado). |
| CA-021 | Visor con `SHELL=/no/such/shell` | PASSED | La consola usa `/bin/sh`. No se probó que tampoco exista `/bin/sh` (ver prueba de unidad en la suite). |
| CA-022 | Visor como root | NOT RUN | Solo cubierto por la suite (`getuid`); manual con `sudo` si se desea. |
| CA-023 | `yes` en consola, 30 s de `/api/stats` y 80 s de RSS | PASSED | 198 peticiones, máximo 12 ms. RSS 80,4 MB a 144,8 MB y estable ~150 MB (141-150 MB en 80 s). |
| CA-024 | `win32` | NOT RUN | Cubierto por pruebas de unidad (suite); no simulable sin romper SQLite (IMPL-003). |
| CA-025 | Navegador a 420 px | PASSED | `scrollWidth = clientWidth = 410`, aviso visible, terminal de 378 px. |
| CA-026 | `package.json` | PASSED | `git diff` no incluye `package.json`; dependencias siguen siendo `better-sqlite3` y `sqlite-vec`. |
| CA-027 | Log tras rechazos de CA-016…019 | FAILED (parcial) | Líneas `rechazo motivo=origin/token/content-type/fetch-site/ticket/limit`, sin contenido de terminal. **No hay línea para el rechazo por Host ajeno** (`grep -c motivo=host` = 0): ver DEF-002. |
| CA-028 | `npm test` | PASSED | 167/167; 0 procesos vivos tras las pruebas. |

## 4. Executed tests

- `npm test` (`AGENTS_RAM_CODE_TOOLS=0 node --test test/*.test.js`): `# tests 167  # pass 167  # fail 0  # cancelled 0  # skipped 0` (17,2 s).
- Scripts CDP propios (no se añaden al repositorio): `t1.js` (flujo principal), `t2.js` (alterna, exit), `t3.js` (diagnóstico de reabrir), `t4.js`/`t5.js`/`t6.js` (carpetas, límite, borrar proyecto, `yes`, ancho), `t7.js` + `sig.sh` (SIGTERM/SIGINT/SIGKILL), `t8.js`/`t9.js` (SHELL, entorno), `t10.js` (RSS), `ws.js` (tickets y WebSocket).
- Rechazos con `curl` contra `localhost:4999` (códigos en la sección 3).
- Tickets por WebSocket (`ws.js`): sin Origin 403; Origin ajeno 403; ticket válido con Origin propio 101; mismo ticket otra vez 403; ticket falso 403. Un ticket usado en un intento con Origin ajeno queda consumido (aceptable).
- Notas de método: dos «fugas de `sleep`» aparentes fueron falsos positivos de mi propio `pgrep -f` (el patrón estaba en la línea de comandos de mi shell); se repitieron con `pgrep -x` y no hay fuga. `pkill -f` sobre mi propio patrón mató mi shell una vez; sin efecto en el producto.

## 5. Defects

### DEF-001 (HIGH): «Abrir de nuevo» no abre una consola nueva tras terminar la sesión
- Requisito: CA-011 (la pestaña muestra «Abrir de nuevo»), RN-008a.
- Precondiciones: sesión abierta en un proyecto.
- Pasos: escribir `exit` (o dejar que la shell termine); pulsar «Abrir de nuevo».
- Esperado: nueva sesión en la misma carpeta.
- Observado: la pestaña vuelve a mostrar «Sesión terminada (código 0)» y «La shell de este proyecto terminó. Pulsa «Abrir de nuevo» para una nueva.»; `GET /api/console/info?project=…` sigue devolviendo la sesión `ended` con el mismo `id`. Reproducido 3 veces (también tras `Ctrl+C`/código 130). El usuario queda sin poder abrir la consola hasta que la sesión terminada caduque por inactividad (30 min por defecto) o se reinicie el visor.
- Causa: `viewer/console.js`, el botón llama a `dispose(e,false); start(e)`; `start()` consulta `/api/console/info`, ve `session.state === 'ended'` y devuelve en la rama «Sesión terminada» sin llamar a `open`. El servidor sí sustituye una sesión terminada (`lib/console.js:406-409`: `if (old) { this.sessions.delete(old.id); old.close('replaced'); }`), de modo que basta con llamar a `open` desde «Abrir de nuevo».
- Recomendación: que «Abrir de nuevo» salte la comprobación de `ended` (por ejemplo `start(e, { fresh: true })` que pase a `open(e, my, null)`), y añadir una prueba de interfaz o de integración. Ninguna prueba de la suite lo cubre.
- Evidencia: `t3.js`, `t2.js` (CA-011c FAIL).

### DEF-002 (LOW): el rechazo por `Host` ajeno no deja línea de auditoría
- Requisito: CA-027 (cada rechazo de CA-016 a CA-019 deja una línea).
- Pasos: `curl -H "Host: evil.test" http://localhost:4999/api/console/info` (y `POST /api/console/open`).
- Observado: 403 sin cuerpo y sin línea en el log (`bin/viewer.js:370` responde 403 antes de llegar a la consola). Los demás motivos sí quedan registrados.
- Impacto: bajo, la petición se rechaza; solo falta rastro para el intento de DNS rebinding.
- Recomendación: registrar `rechazo motivo=host` con el límite de frecuencia existente para las rutas `/api/console/`, o corregir el CA si se decide no auditar el Host global.

## 6. Regression assessment

- Verificado: `npm test` completo (167 pruebas) y `/api/stats` respondiendo durante `yes`. El visor sigue respondiendo tras todos los rechazos y tras borrar un proyecto con consola abierta. La barra del proyecto sin equipo muestra solo «Consola» y «Carpetas»; la pestaña «Carpetas» (editor) sigue accesible.
- No cubierto: proyectos de equipo (pestañas Resumen/Compartir/Miembros/Skills/Reportes con «Consola» añadida), Biblioteca, Equipos, Mi cuenta, sincronización y el resto del visor en navegador.

## 7. Residual risks

- Firefox y Safari sin probar (xterm.js, WebSocket y portapapeles).
- macOS (`lsof` para el uid del par, `/proc/net/tcp` es solo Linux) sin probar.
- `claude` y `cursor-agent` interactivos dentro de la terminal sin probar.
- Visor como root (CA-022), `win32` (CA-024) y `/bin/sh` inexistente solo por pruebas de unidad.
- `vim` no estaba instalado; la pantalla alterna se probó con `top` y `less`.
- Observación: al cerrar por inactividad o por parada del visor el log muestra `exit codigo=1` en lugar de la señal; es cosmético y no hay defecto de comportamiento.
- Deuda aceptada en IMPL-003 (pongs sin contrapresión, `spawnSync` de `probePython` hasta 3 s una vez, SIGKILL de reserva solo al grupo de la shell) no se ejercitó.

## 8. Recommendation

Corregir DEF-001 (el botón «Abrir de nuevo» no funciona; es parte visible de CA-011) y volver a pasar CA-011. DEF-002 puede ir en una ronda posterior o aceptarse. Tras ello, QA recomienda aceptar el cambio con la lista manual de la sección 9. Esta recomendación no sustituye la aprobación técnica o de negocio.

## 9. Verificación manual pendiente (para el usuario)

1. Portapapeles (CA-009): seleccionar texto en la terminal, `Ctrl+Shift+C`, pegar en otro campo; copiar texto y `Ctrl+Shift+V` en la terminal (también pegar varias líneas).
2. CA-002: con un proyecto de equipo, entrar como integrante que no es administrador y comprobar que aparece «Consola» antes de «Carpetas» y que las demás pestañas siguen.
3. Firefox (y Safari si se usa): abrir la consola, `pwd`, colores, `top`, Ctrl+C y redimensionar.
4. `claude` y `cursor-agent` interactivos dentro de la consola: teclas, colores y salida limpia.
5. `vim` a pantalla completa y salida (en este PC falta `vim`).
6. macOS: abrir la consola (verificar que `lsof` permite el uid del par) y el mensaje si no está disponible.
7. Ventana de escritorio (si se usa) y vista móvil real: foco, teclado y el aviso de pantalla estrecha.
8. Tras corregir DEF-001: `exit`, «Abrir de nuevo» debe abrir una shell nueva en la misma carpeta.

## 10. Final status (ronda 1, histórico)

`QA_FAILED`: DEF-001 (HIGH) impide aceptar CA-011 tal como está; el resto de los criterios ejecutados pasa. No quedan procesos míos vivos (visor, Chrome, ayudantes, shells); solo el servicio real del usuario (PID 6960).

## 11. Re-test (ronda 4: DEF-001 y DEF-002)

> Hecho por: software-qa · sonnet · Claude Code · 2026-12-15 · re-test

Mismo método: visor propio en el puerto 4999, BD temporal, Chrome headless por CDP (`r1.js`, `r2.js`, `sig.sh`). Árbol actual sin commit.

| Comprobación | Prueba | Resultado | Evidencia |
| --- | --- | --- | --- |
| CA-011 / DEF-001 | `exit`, «Sesión terminada (código 0)», «Abrir de nuevo», Conectada, eco, id nuevo, una sola shell; 3 repeticiones | PASSED | Ids `dd39dbd6→80d1f20b→fff91b45→1870c4fb`, eco `REAB1..3`, un ayudante activo cada vez. |
| CA-011 doble clic | En la 3.ª repetición, 3 clics seguidos en el botón | PASSED | Un solo ayudante `console-pty` tras reabrir, un id nuevo. |
| Recarga con sesión terminada | Recargar página, Proyecto, Consola | PASSED | Sigue «Sesión terminada (código 0)», 0 ayudantes, la sesión sigue `ended`; tampoco se abre sola al cambiar de pestaña y volver. |
| CA-027 / DEF-002 | `curl -H "Host: evil.test"` a `info`, `open` y `ws` (upgrade) | PASSED | 403, 403 y conexión cerrada; log: `rechazo motivo=host ruta=_api_console host=evil.test` (x2) y `motivo=host ruta=ws host=evil.test`. |
| Regresión | Abrir, eco, cambio de pestaña, recarga | PASSED | `REG-ECO` sigue en pantalla tras ambos, misma sesión. |
| CA-012 SIGTERM | Visor con `sleep` en primer plano | PASSED | Sin shell ni `sleep` en 0,40 s. |
| CA-028 `npm test` | Suite completa | PASSED | 169 pruebas, 169 pasan, 0 fallos. |

Nota de método: mi primer `pgrep -f '[c]onsole-pty'` dio un falso positivo (coincidía con la línea de mi propia shell) y marcó un fallo inexistente; se repitió con `^python3 .*console-p[t]y` y pasa.

Al terminar no queda ningún proceso mío (visor, Chrome, ayudantes, shells). El servicio real (4317) no se tocó.

### Estado final tras el re-test

DEF-001 y DEF-002 cerrados. Sin defectos abiertos. Se mantienen los riesgos residuales y la lista manual de la sección 9 (los puntos 1 a 7 siguen pendientes; el 8 queda cubierto).

`QA_PASSED_WITH_OBSERVATIONS`
