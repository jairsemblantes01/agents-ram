# Especificación SPEC-003: Pestaña «Consola» (terminal en el visor)

> Hecho por: software-analyst · sonnet · Claude Code · 2026-12-15

## 1. Estado

READY_FOR_ARCHITECTURE, con una pregunta abierta (sección 13, P-1) que no bloquea el diseño técnico pero sí la forma final de la pestaña. Las decisiones «terminal normal» y «solo Linux/Mac, sin dependencias nativas nuevas» están confirmadas por el usuario.

## 2. Contexto y problema

Hechos verificados en el código:

- El visor es `bin/viewer.js` (http nativo, escucha solo en `127.0.0.1:4317`, líneas 522 y 346-349). Rechaza con 403 toda petición cuyo `Host` no sea `localhost:<puerto>` o `127.0.0.1:<puerto>` (`LOCAL_HOSTS`, línea 70; defensa contra DNS rebinding).
- Lo que escribe exige `Origin` del propio visor (si hay Origin) y `Content-Type: application/json` (`writeAllowed`, líneas 123-125). Está documentado en `docs/TECHNICAL.md`, «Privacy and security».
- No hay ningún canal bidireccional: solo existe un flujo SSE (`/api/team/stream`) y no hay manejo de `upgrade` (WebSocket).
- La barra de pestañas del proyecto (`#tag-tabs`, `viewer/index.html` líneas 247-254; `PTABS` y `applyPTab` en `viewer/tags.js` líneas 1073-1102) se muestra solo si el proyecto es de equipo: `bar.hidden = !inTeam` con `inTeam = state.team && state.current`. Un proyecto con nombre sin equipo hoy no muestra barra, solo el editor de carpetas. Las pestañas son: Resumen, Compartir, Miembros, Skills y agentes, Reportes y Carpetas (esta última siempre disponible cuando la barra se ve).
- Un proyecto con nombre (etiqueta) tiene de 1 a `MAX_TAG_ROOTS` carpetas raíz (`lib/db.js`: `project_tags`, `setTag`, `rootsOfTag`).
- `desktop/` solo contiene el icono de bandeja (`tray.py`) y sus SVG: no hay una app con interfaz propia. La ventana de escritorio y la vista móvil son el mismo visor web (`viewer/style.css` tiene reglas `@media`).
- El proyecto no tiene dependencias nativas y solo depende de `better-sqlite3` y `sqlite-vec`; la interfaz es HTML/JS sin framework ni bundler.

Problema: para lanzar `claude`, `cursor-agent`, `npm`, etc. en la carpeta de un proyecto el usuario debe salir del visor y abrir otra terminal. Quiere una terminal normal e interactiva dentro de la página del proyecto.

## 3. Objetivo

Añadir a la página de un proyecto una pestaña «Consola» con una terminal interactiva real de la shell del usuario (`$SHELL`), abierta en la carpeta raíz del proyecto, utilizable en Linux y macOS, sin añadir dependencias nativas, y sin abrir una vía de ejecución de comandos a nada que no sea el propio visor local.

## 4. Actores y permisos

- **Usuario local** (dueño del PC): abre y usa la consola. Es la única persona con acceso; la consola ejecuta con sus mismos permisos de sistema.
- **Otras páginas web del navegador, otros equipos de la red, otros procesos sin el token de sesión del visor**: sin acceso en ningún caso.
- **Equipo / hub**: no interviene. Ninguna parte de la consola viaja al hub ni lo consulta. Ser administrador, miembro o visor de un proyecto de equipo no da ni quita acceso a la consola de este PC.
- **Agentes (MCP, hooks)**: no pueden abrir ni escribir en la consola.

## 5. Alcance

### Incluye

- Pestaña «Consola» en la barra de pestañas del proyecto, para proyectos de equipo y para proyectos con nombre sin equipo (ver RN-001 y RF-001).
- Terminal interactiva con pseudo-terminal (pty) real, shell de usuario, carpeta del proyecto, colores ANSI, programas a pantalla completa, redimensionado, Ctrl+C, copiar y pegar.
- Servidor: abrir, entrada, salida, redimensión y cierre de sesiones de terminal en el proceso del visor, con los controles de seguridad de la sección 9.
- Ciclo de vida de procesos y límite de sesiones.
- Pruebas automatizadas sin lanzar modelos ni agentes.
- Actualización de `docs/TECHNICAL.md` (Privacy and security) y README para describir la pestaña y sus protecciones.

### No incluye

- Windows (ni ConPTY, ni `cmd`/PowerShell). En Windows la pestaña no se ofrece (RN-009).
- Dependencias nativas nuevas (`node-pty` u otras que compilen). La forma de obtener un pty sin ellas es decisión del arquitecto (ver sección 13, supuesto S-3).
- Abrir la consola en una carpeta que no sea raíz de un proyecto conocido, o en una carpeta que escriba el cliente.
- Ejecutar un agente directamente (lanzar `claude` por API) o una vista de «agente» distinta de la terminal.
- Acceso remoto, multiusuario, compartir la consola con el equipo, o ver la consola de otro integrante.
- Guardar, buscar, resumir o sincronizar el contenido de la consola (RN-006).
- Varias pestañas de terminal por proyecto, divisiones de panel, temas, historial persistente tras cerrar el visor o reinicio del servidor.
- Cambios en la app de escritorio más allá de lo que ya hereda del visor.

## 6. Flujo esperado

1. El usuario abre la vista Proyectos, selecciona un proyecto y pulsa la pestaña «Consola».
2. La interfaz pide al servidor abrir una sesión para ese proyecto (por nombre de proyecto, no por ruta).
3. El servidor valida Host, Origin y token, comprueba que el proyecto existe y resuelve la carpeta de trabajo (RN-003 y RN-004), comprueba el límite de sesiones y arranca la shell en un pty.
4. La pestaña muestra la terminal ya conectada, con el cursor en el prompt de la shell.
5. El usuario escribe; cada tecla va al pty y la salida vuelve en tiempo real. Puede ejecutar `claude`, `vim`, `top`, `npm`, etc.
6. Al redimensionar la ventana o el panel, el tamaño del pty se actualiza.
7. Al cambiar a otra pestaña del proyecto la sesión sigue viva y se vuelve a ver al regresar (RN-007). Al cerrarla, salir con `exit`, cambiar de proyecto o recargar la página, se aplica la RN-008.
8. Al salir la shell, la pestaña indica «Sesión terminada» (con el código de salida) y ofrece «Abrir de nuevo».

## 7. Reglas de negocio

- **RN-001.** La pestaña «Consola» aparece para todo proyecto con nombre (etiqueta con raíces), esté o no conectado a un equipo, y para todo proyecto de equipo. No depende de ser administrador, miembro o visor del equipo.
- **RN-002.** Un proyecto sin ninguna carpeta que exista en este PC no puede abrir consola (RN-004).
- **RN-003.** La carpeta de trabajo es siempre una raíz registrada del proyecto, nunca una ruta enviada por el navegador. La ruta se resuelve en el servidor a partir del nombre del proyecto.
- **RN-004.** Si el proyecto tiene una sola raíz, se usa esa. Si tiene varias, se usa la primera raíz del proyecto que exista como carpeta en este PC, y la interfaz ofrece un selector para elegir otra raíz del mismo proyecto antes de abrir (no a mitad de sesión). Si ninguna existe, se muestra un mensaje que lista las raíces esperadas, sin abrir sesión. Una raíz que se vuelve inaccesible entre la consulta y el arranque produce error, no un respaldo a otra carpeta (como `$HOME`).
- **RN-005.** La shell es `$SHELL` del proceso del visor. Si no está definida, no existe o no es ejecutable, se usa `/bin/sh`. Se arranca como shell interactiva y no se imprime ni se guarda nada sobre su entorno. Las variables de entorno heredadas son las del visor, salvo las que el visor use para su propia protección (el token de sesión de la consola no debe quedar visible para la shell hija).
- **RN-006.** El contenido de la consola (entrada y salida) no se guarda, ni en la base de memoria, ni en logs, ni en archivos temporales, ni se envía al hub, ni a hooks, ni al MCP. El servidor solo mantiene en memoria, mientras la sesión vive, un búfer acotado para reconectar (RN-007). Los registros del servidor pueden anotar apertura, cierre, proyecto y código de salida, pero nunca bytes de la terminal ni la ruta si ya contiene datos personales fuera de lo normal del visor.
- **RN-007.** Una sesión pertenece a un proyecto. Cambiar de pestaña dentro del mismo proyecto o a otro proyecto y volver no cierra la sesión: se reconecta a la misma shell y se repinta lo reciente del búfer. Hay como máximo una sesión por proyecto.
- **RN-008.** Una sesión se cierra, terminando su shell y todo su grupo de procesos, cuando: (a) el usuario pulsa «Cerrar consola» o escribe `exit`; (b) se elimina o se renombra el proyecto, o se quita su raíz en uso; (c) el servidor del visor termina por cualquier causa; (d) pasan 30 minutos sin ningún navegador conectado a la sesión (valor inicial, ajustable por el arquitecto). Recargar la página o cerrar la pestaña del navegador no cierra la shell: la sesión queda desconectada y se puede retomar hasta que ocurra (d).
- **RN-009.** Solo se ofrece en Linux y macOS. En otro sistema la pestaña no aparece, o aparece desactivada con el texto «La consola aún no está disponible en Windows».
- **RN-010.** Como mucho 4 sesiones simultáneas en total en el visor (valor inicial). Superado el límite, el servidor rechaza con un mensaje claro sin matar sesiones ajenas.
- **RN-011.** Las sesiones de consola son del PC y del usuario local. No se muestran en la presencia del equipo ni cuentan como «actividad con agentes».

## 8. Requisitos funcionales

- **RF-001.** La barra de pestañas del proyecto incluye «Consola» (icono de terminal). La barra pasa a mostrarse también en proyectos con nombre sin equipo; en ese caso solo muestra «Consola» y «Carpetas» (las pestañas de equipo siguen limitadas al equipo, sin cambio). Orden: «Consola» antes de «Carpetas».
- **RF-002.** Al abrir la pestaña por primera vez en el proyecto se crea una sesión; en las siguientes visitas se reconecta a la existente (RN-007).
- **RF-003.** La terminal interpreta secuencias ANSI y de control suficientes para: colores de 16, 256 y 24 bits, cursor, borrar, pantalla alternativa y ratón no requerido. Ha de funcionar `vim`, `top`/`htop`, `less`, `claude` y `cursor-agent` sin corrupción visual.
- **RF-004.** La terminal soporta Ctrl+C (SIGINT al proceso en primer plano), Ctrl+D, Ctrl+Z, Ctrl+L, flechas, Tab, historial de la shell y teclas de edición. El navegador no debe interceptarlas cuando la terminal tiene el foco (salvo atajos del propio navegador que el usuario no puede evitar, como Ctrl+W o F5).
- **RF-005.** Copiar: lo seleccionado se copia con el portapapeles del navegador (Ctrl+Shift+C y menú contextual; Ctrl+C sin selección va a la shell). Pegar: Ctrl+Shift+V, menú contextual o Ctrl+V; el texto pegado llega a la shell tal cual y, si la aplicación activó el modo de pegado entre corchetes, con esa protección.
- **RF-006.** Al cambiar el tamaño del contenedor, la terminal se reajusta y el servidor actualiza las columnas y filas del pty (SIGWINCH); las aplicaciones a pantalla completa se repintan.
- **RF-007.** Mientras no hay sesión o ha terminado, la pestaña muestra su estado («Sin sesión», «Conectando…», «Sesión terminada (código N)») y una acción «Abrir de nuevo».
- **RF-008.** Botón «Cerrar consola» con confirmación si hay un proceso distinto de la shell en primer plano (o, si no se puede detectar, siempre).
- **RF-009.** Si el servidor se reinicia, la interfaz lo indica («Se perdió la conexión: el visor se reinició») y no reintenta una sesión nueva sin acción del usuario.
- **RF-010.** Si la reconexión recupera lo reciente del búfer, la interfaz no duplica texto ya mostrado en el navegador.
- **RF-011.** Selector de carpeta cuando el proyecto tenga varias raíces existentes (RN-004), con la ruta visible antes y después de abrir.
- **RF-012.** Vista móvil y ventana de escritorio: ver RNF-007.

## 9. Requisitos no funcionales

### Seguridad

- **RNF-001. Solo local.** El servidor sigue escuchando únicamente en `127.0.0.1` y validando `Host`. Ninguna ruta de la consola se atiende si el `Host` no es el propio visor. No se añade ninguna opción para exponerla fuera de localhost.
- **RNF-002. Origen.** Toda apertura de sesión, entrada, redimensión y cierre exige `Origin` del propio visor presente (en la consola no se admite la ausencia de Origin que `sameOrigin` tolera hoy para peticiones sin navegador), y `Content-Type: application/json` en las peticiones HTTP. Si la conexión de datos es un WebSocket o similar, el `Origin` del handshake se comprueba igual que arriba y se rechaza si es otro.
- **RNF-003. Token de sesión.** Además de Host y Origin, toda operación de la consola exige un token aleatorio (criptográficamente fuerte, al menos 128 bits) generado por el servidor al arrancar el visor, entregado solo a la página del propio visor (no en la URL, no en un enlace que se pueda compartir, no accesible a páginas de otro origen) y comparado en tiempo constante. Sin token válido: 401/403 y sin información. El token no se escribe en disco ni en logs. Razón: una página maliciosa que logre pasar el Host (p. ej. otro proceso local o una extensión) no debe poder abrir una shell solo con conocer el puerto.
- **RNF-004. Sin ruta del cliente.** El cliente nunca envía una ruta ni un comando de arranque. Envía nombre de proyecto y, como mucho, el índice de una raíz del propio proyecto (RF-011). El servidor valida que exista, que sea una raíz registrada y que sea un directorio real, resolviendo enlaces simbólicos antes de usarla.
- **RNF-005. Sin inyección.** La shell se lanza con argumentos fijos, sin pasar texto del cliente por una línea de shell. El nombre del proyecto no se interpola en ningún comando.
- **RNF-006. Límites.** Tope de sesiones (RN-010), tamaño máximo de cada mensaje de entrada, tope de tasa de entrada y de salida por sesión (el servidor aplica contrapresión y no acumula memoria sin límite), tamaño máximo del búfer de reconexión (valor inicial 256 KiB) y tamaño máximo de columnas/filas aceptado.
- **RNF-007. Sin escalada.** La shell corre con el mismo usuario y permisos que el proceso del visor; no se usa `sudo` ni se cambia de usuario. Si el visor se ejecuta como root, la consola no se ofrece y lo dice.
- **RNF-008. Auditoría ligera.** Cada apertura, cierre y rechazo (por Host, Origin, token, límite o carpeta) deja una línea en el registro del visor con hora, proyecto y motivo, sin contenido de terminal.
- **RNF-009. Cabeceras.** Las respuestas de la consola no se cachean (`Cache-Control: no-store`) y la página no se puede incrustar en otra (sin `frame` ajeno).

### Ciclo de vida y fiabilidad

- **RNF-010.** Sin procesos huérfanos: al terminar el visor por cualquier señal habitual (SIGINT, SIGTERM, cierre de la terminal que lo lanzó) y al cerrar o expirar una sesión, se termina el grupo de procesos de la shell (SIGHUP, luego SIGTERM, luego SIGKILL tras un plazo corto). Un reinicio del visor tras una caída dura no deja shells vivas atribuibles a una sesión anterior que no se puedan encontrar; si no es posible garantizarlo, se documenta.
- **RNF-011.** El fallo al arrancar (shell inexistente, sin permisos, sin pty disponible) se informa en la pestaña con un mensaje comprensible y no tumba el visor.
- **RNF-012.** El visor sigue respondiendo al resto de sus APIs con consolas abiertas y con salida intensa (p. ej. `yes`).

### Rendimiento y compatibilidad

- **RNF-013.** Latencia de eco local por pulsación inferior a 100 ms en condiciones normales (servidor y navegador en el mismo PC), medible con una prueba que escriba y lea un marcador.
- **RNF-014.** Salida de varios MB (p. ej. `cat` de un archivo grande) sin bloquear la interfaz del visor ni perder los últimos bytes.
- **RNF-015.** Funciona en los navegadores que ya soporta el visor (Chromium y Firefox actuales) y en la ventana de escritorio del visor.

### Accesibilidad y vista móvil/escritorio

- **RNF-016.** La pestaña respeta el patrón `role="tab"` existente; el contenedor de la terminal es operable por teclado (foco entrante y saliente documentado: una combinación que devuelve el foco a la barra de pestañas) y tiene nombre accesible («Consola de <proyecto>»).
- **RNF-017. Escritorio y móvil.** La ventana de escritorio (el visor en su ventana propia/ícono de bandeja) usa la misma pestaña sin cambios propios. En pantallas estrechas la pestaña se muestra, el tamaño de la terminal se ajusta al ancho y se muestra un aviso de que una terminal sin teclado físico es poco práctica; no se exige una barra de teclas especiales. No hay que probar el visor remoto en móvil: el visor solo atiende a localhost, por lo que la vista móvil es el mismo layout responsivo en una ventana estrecha del PC.

### Dependencias

- **RNF-018.** Sin `node-pty` ni paquetes que compilen código nativo ni descarguen binarios al instalar. Ningún cambio en `package.json` dependencies de ejecución del servidor sin aprobación (ver S-3 y P-2). El código de interfaz que emule la terminal puede ser propio o de un recurso estático incluido en el repositorio, sin instalación remota ni CDN en tiempo de ejecución.

## 10. Datos y contratos

Contrato lógico (los nombres de ruta y el transporte los fija el arquitecto):

- **Abrir/obtener sesión.** Entrada: nombre de proyecto, y opcional índice de raíz. Salida: identificador de sesión opaco, carpeta de trabajo mostrable, shell usada, tamaño inicial, estado (`nueva` o `existente`).
- **Entrada de teclado.** Datos de usuario (texto/bytes) hacia la sesión. Tamaño máximo por mensaje (RNF-006).
- **Salida.** Flujo continuo de bytes (UTF-8) del pty hacia la página, con marca de continuidad para reconectar sin duplicar (RF-010).
- **Redimensión.** Columnas y filas enteras dentro de límites.
- **Cierre.** Cierra y termina el grupo de procesos.
- **Evento de fin.** Código de salida o señal.
- **Estado de sesiones.** Lista mínima (proyecto, antigüedad, conectada o no) para decidir si «Abrir de nuevo» o «Reconectar»; nunca incluye contenido.

Estados de sesión: `arrancando` → `activa` (con o sin cliente conectado) → `terminada`. Transiciones: `activa` → `terminada` por `exit`, cierre del usuario, caducidad (RN-008), borrado del proyecto o apagado del visor. No se reanuda una `terminada`: se crea otra.

Persistencia: ninguna (RN-006). No se añaden tablas ni archivos.

## 11. Casos alternativos y errores

- Proyecto inexistente o sin raíces: 404 con mensaje, sin sesión.
- Raíz inexistente o no es directorio (por ejemplo, un proyecto de equipo creado en otro PC con otra ruta): mensaje con las raíces esperadas y botón a la pestaña «Carpetas» para configurarlas (RN-004).
- Host o Origin ajeno, token ausente o inválido: 403/401, registrado (RNF-008) y sin dar pistas de si existe el proyecto.
- Límite de sesiones alcanzado: mensaje y sin abrir (RN-010).
- Shell no arranca (permiso, no existe `$SHELL`): se usa `/bin/sh`; si tampoco, error visible.
- Visor ejecutado como root: consola no disponible (RNF-007).
- Windows: pestaña ausente o desactivada (RN-009).
- Dos ventanas del navegador sobre el mismo proyecto: ambas se conectan a la misma sesión; el comportamiento exacto de la escritura simultánea (ambas escriben, o una sola) lo fija el arquitecto, pero no debe corromper el estado ni duplicar procesos.
- Proyecto renombrado o borrado con consola abierta: se cierra la sesión (RN-008b) y la interfaz lo comunica.
- Cliente deja de leer la salida: contrapresión sin crecimiento de memoria ilimitado (RNF-006).
- Pérdida de red local o suspensión del PC: al volver, la interfaz se reconecta sola solo si la sesión sigue activa; si no, muestra «Sesión terminada».
- La entrada pegada contiene saltos de línea: se pega literal; el servidor no la interpreta ni la bloquea.

## 12. Criterios de aceptación

- **CA-001 (RF-001, RN-001).** Given un proyecto con nombre y sin equipo conectado, When se selecciona en Proyectos, Then se muestra la barra con «Consola» y «Carpetas» y no se muestran Resumen, Compartir, Miembros, Skills y agentes ni Reportes.
- **CA-002 (RF-001, RN-001).** Given un proyecto de equipo compartido, When se selecciona, Then la barra mantiene las pestañas actuales y añade «Consola» antes de «Carpetas», también para un integrante que no es administrador.
- **CA-003 (RF-002, RN-003, RN-005).** Given un proyecto con una raíz existente, When se abre «Consola», Then en menos de 3 s la terminal acepta `pwd` y la respuesta es la raíz resuelta del proyecto, y `echo $SHELL` coincide con el `$SHELL` del visor.
- **CA-004 (RN-004, RF-011).** Given un proyecto con dos raíces donde solo la segunda existe, When se abre, Then la carpeta usada es la segunda y la interfaz muestra su ruta. Given ambas existen, Then se usa la primera y se ofrece elegir la otra antes de abrir.
- **CA-005 (RN-002, RN-004).** Given un proyecto cuyas raíces no existen en este PC, When se abre «Consola», Then no se crea ningún proceso, se muestra el mensaje con las raíces esperadas, y ninguna sesión consta en el estado.
- **CA-006 (RF-003).** Given una sesión abierta, When se ejecuta `ls --color=auto`, `printf '\e[38;2;255;0;0mrojo\e[0m'` y `vim`, Then se ven colores, `vim` ocupa toda la terminal y al salir se restaura el prompt sin residuos.
- **CA-007 (RF-004).** Given `sleep 100` en ejecución, When se pulsa Ctrl+C con la terminal enfocada, Then `sleep` termina y vuelve el prompt, y la sesión sigue viva.
- **CA-008 (RF-006).** Given una sesión abierta, When se redimensiona la ventana, Then `stty size` (o `tput cols; tput lines`) devuelve el nuevo tamaño y `top` se repinta a esas dimensiones.
- **CA-009 (RF-005).** Given texto seleccionado, When se pulsa Ctrl+Shift+C y se pega en otro campo del navegador, Then coincide. Given un texto en el portapapeles, When se pulsa Ctrl+Shift+V, Then llega a la shell completo.
- **CA-010 (RN-007, RF-002, RF-010).** Given `i=1; while true; do echo $i; i=$((i+1)); sleep 1; done` en marcha, When se cambia a «Carpetas» y se vuelve a «Consola», Then el bucle sigue y la salida es continua sin duplicados ni huecos. When se recarga la página, Then se reconecta a la misma sesión y el bucle sigue.
- **CA-011 (RN-008a, RF-007).** Given una sesión abierta, When se escribe `exit`, Then la pestaña muestra «Sesión terminada (código 0)» y «Abrir de nuevo», y no queda ningún proceso de esa sesión (verificable con la lista de procesos del sistema).
- **CA-012 (RN-008c, RNF-010).** Given una consola con `sleep 1000` en primer plano, When se detiene el visor con SIGTERM (y, por separado, con SIGINT), Then en menos de 5 s no queda ningún `sleep` ni shell de esa sesión.
- **CA-013 (RN-008b).** Given una consola abierta, When se elimina el proyecto desde el editor de proyectos, Then la sesión se cierra, la pestaña lo indica y no quedan procesos.
- **CA-014 (RN-008d).** Given una sesión desconectada y el plazo de inactividad cumplido (configurado a un valor corto en la prueba), Then la sesión se cierra sola y sus procesos desaparecen.
- **CA-015 (RN-010, RNF-006).** Given el máximo de sesiones abiertas, When se abre una más, Then se rechaza con un mensaje y las existentes siguen funcionando.
- **CA-016 (RNF-001).** Given el visor en marcha, When se pide una operación de consola con `Host` distinto de `localhost:4317` o `127.0.0.1:4317`, Then la respuesta es 403 y no se crea ninguna sesión. Verificable también comprobando que el socket escucha solo en 127.0.0.1.
- **CA-017 (RNF-002).** Given una página en otro origen (`http://evil.test`), When intenta abrir una sesión, enviar entrada o conectar el canal de datos con ese `Origin`, Then se rechaza. When la petición no lleva `Origin` y token válido, Then también se rechaza para la consola.
- **CA-018 (RNF-003).** Given una petición con Host y Origin correctos pero sin token, o con token incorrecto, When se abre sesión o se envía entrada, Then 401/403 sin crear ni escribir en ninguna sesión. Given el token, Then no aparece en la URL de la página, en los registros ni en el entorno de la shell (`env | grep -i token` no lo muestra).
- **CA-019 (RNF-004).** Given una petición de abrir sesión con una ruta, un comando o un índice de raíz fuera de rango en el cuerpo, When se procesa, Then se ignora la ruta/comando y el índice inválido produce 400, y la carpeta usada nunca es distinta de una raíz registrada.
- **CA-020 (RN-006).** Given una sesión en la que se escribe `echo secreto-ca020`, When se cierra, Then esa cadena no aparece en `memory.db`, en los registros del visor, ni en ningún archivo bajo el directorio de datos de `agents-ram`, y no hay ninguna llamada al hub (verificable con el hub desconectado y con la lista de llamadas del cliente del hub en la prueba).
- **CA-021 (RN-005, RNF-011).** Given `SHELL` apuntando a un archivo inexistente, When se abre, Then se usa `/bin/sh`. Given que tampoco es posible arrancar, Then la pestaña muestra el error y el visor sigue respondiendo a `/api/stats`.
- **CA-022 (RNF-007).** Given el visor ejecutado como root, When se consulta la disponibilidad, Then la pestaña no ofrece abrir y muestra el motivo.
- **CA-023 (RNF-012, RNF-014).** Given `yes` en ejecución en la consola, When se llama a `/api/stats` repetidas veces, Then cada respuesta llega en menos de 1 s y el uso de memoria del visor no crece sin límite durante 30 s.
- **CA-024 (RN-009).** Given `process.platform === 'win32'`, Then la pestaña no se ofrece o se muestra desactivada con el mensaje de RN-009 y ninguna API de consola crea procesos.
- **CA-025 (RNF-017).** Given una ventana de menos de 480 px de ancho, When se abre la consola, Then la terminal se ajusta al ancho sin desborde horizontal de la página y se muestra el aviso.
- **CA-026 (RNF-018).** Given el repositorio tras el cambio, Then `package.json` no añade `node-pty` ni dependencias nativas y `npm install` no ejecuta compilaciones nuevas.
- **CA-027 (RNF-008).** Given cada rechazo de CA-016 a CA-019, Then queda una línea en el registro del visor con hora, motivo y sin contenido de terminal.
- **CA-028 (Pruebas).** Given la suite del repositorio, Then las pruebas automatizadas de la consola corren sin red, sin modelos y sin agentes, y dejan cero procesos vivos al terminar.

## 13. Supuestos y preguntas abiertas

### Confirmado por el usuario

- Terminal normal (la shell del usuario), no un agente directo.
- Solo Linux/Mac por ahora; sin dependencias nativas nuevas; Windows fuera de alcance.
- La pestaña vive en la barra de pestañas del proyecto del visor.

### Supuestos (no confirmados)

- **S-1.** El usuario quiere la consola también en proyectos con nombre sin equipo (por su pregunta «¿se puede usar un proyecto normalmente sin compartir con el equipo?»). Hoy esos proyectos no muestran barra; RF-001 la crea para ellos. Es la lectura más razonable, pero cambia un comportamiento visible.
- **S-2.** Una sesión por proyecto, persistente mientras el visor siga en marcha (RN-007, RN-008). Se prefiere sobre «una shell nueva en cada visita» porque el usuario va a lanzar agentes largos (`claude`) y perder la sesión al cambiar de pestaña sería un fallo. El plazo de 30 minutos y el tope de 4 sesiones son valores iniciales.
- **S-3.** Sin `node-pty` queda abierto cómo obtener un pty real en Node puro (por ejemplo, delegar en una utilidad del sistema como `script` o en un asistente de Python que ya existe en el entorno, como `desktop/tray.py`). Es decisión técnica del arquitecto. Condición de aceptación: cumple RF-003 a RF-006, no deja huérfanos y no añade dependencias nativas. Si se comprueba que no existe una vía fiable sin dependencias, el arquitecto debe devolver la decisión al usuario (no instalar nada por su cuenta).
- **S-4.** El lado del navegador necesita un emulador de terminal. Escribir uno propio con ANSI, pantalla alternativa y 24 bits es un trabajo grande; el arquitecto debe evaluar incluir un emulador existente (como xterm.js) vendorizado como archivo estático. Es una dependencia de interfaz, no nativa; ver P-2.
- **S-5.** El visor puede escuchar con otro puerto (`VIEWER_PORT`); las comprobaciones de Host/Origin usan siempre el puerto vigente, como hoy.
- **S-6.** El visor y la ventana de escritorio se usan solo en el PC local: no se contempla acceso desde otro dispositivo.

### Preguntas abiertas para el usuario

- **P-1 (cambia la solución).** ¿La pestaña «Consola» también debe verse en proyectos con nombre que no están en el equipo (hoy sin barra de pestañas), o solo en proyectos de equipo? La especificación asume lo primero (S-1). Si es solo equipo, RF-001 y CA-001 se reducen y no hay que tocar la visibilidad de la barra.
- **P-2 (bloquea el diseño si la respuesta es no).** ¿Se acepta incluir en el repositorio, como archivos estáticos, un emulador de terminal de código abierto para el navegador (p. ej. xterm.js, sin pasos de compilación ni instalación nativa)? Si no, la interfaz tendría que emular la terminal por su cuenta, con un alcance menor en RF-003 (por ejemplo, sin pantalla completa).

## 14. Trazabilidad

| Requisito | Criterios de aceptación |
|---|---|
| RN-001, RF-001 | CA-001, CA-002 |
| RN-002, RN-004, RF-011 | CA-004, CA-005 |
| RN-003, RN-005, RF-002 | CA-003, CA-021 |
| RN-006 | CA-020 |
| RN-007, RF-010 | CA-010 |
| RN-008, RF-007, RF-008 | CA-011, CA-012, CA-013, CA-014 |
| RN-009 | CA-024 |
| RN-010 | CA-015 |
| RN-011 | CA-020 (no hay presencia ni actividad registrada) |
| RF-003 | CA-006 |
| RF-004 | CA-007 |
| RF-005 | CA-009 |
| RF-006 | CA-008 |
| RF-009 | CA-012 (reinicio) |
| RNF-001 | CA-016 |
| RNF-002 | CA-017 |
| RNF-003 | CA-018 |
| RNF-004, RNF-005 | CA-019 |
| RNF-006, RNF-012, RNF-014 | CA-015, CA-023 |
| RNF-007 | CA-022 |
| RNF-008 | CA-027 |
| RNF-010 | CA-011, CA-012, CA-013, CA-014 |
| RNF-011 | CA-021 |
| RNF-013 | CA-003 (eco), CA-023 |
| RNF-016, RNF-017 | CA-025 |
| RNF-018 | CA-026 |
| Calidad general | CA-028 |

## Handoff al arquitecto

- Áreas afectadas: `bin/viewer.js` (nuevas rutas, validación de token, manejo de `upgrade` o equivalente, apagado), un módulo nuevo en `lib/` para sesiones de pty, `viewer/index.html` y `viewer/tags.js` (barra y pestaña), CSS, `docs/TECHNICAL.md`, `README.md`, `test/`.
- Riesgos funcionales: ejecución de comandos desde una página web (mitigada por RNF-001 a RNF-003), procesos huérfanos, consumo de memoria con salida intensa, cambio de visibilidad de la barra en proyectos sin equipo.
- Decisiones que necesitan aprobación humana: P-1, P-2, y la vía de pty sin dependencia nativa (S-3).
