# Cierre técnico: SPEC-003 · pestaña «Consola» (`consola`)

> Hecho por: software-architect · claude-opus-5-5 · Claude Code · 2026-12-15

## 1. Decisión
**RECOMMEND_CLOSE**, con los riesgos residuales de §5 aceptados y con la verificación manual de §7.1 hecha por el usuario **antes** del commit o del merge a `main`.

Esta recomendación es técnica. No autoriza el merge a `main`, el reinicio del servicio real ni la instalación en otros PCs. Esas decisiones son del usuario.

Versión cerrada: árbol de trabajo sin commit en la rama `feat/consola`, sobre `50fe62e` (= `main`).
- `git diff` de los archivos modificados: sha256 `7182c66a47f72f44501fcba2cc97db31f3b354a5c3cd1192ba3c730f043a4bbb`. Son 6 archivos, +158/-15: `README.md`, `bin/viewer.js`, `docs/TECHNICAL.md`, `viewer/index.html`, `viewer/style.css` y `viewer/tags.js`.
- Archivos nuevos:
  - `lib/console.js`, `lib/console-http.js`, `lib/console-ws.js`, `lib/console-pty.py` y `viewer/console.js`.
  - Las pruebas `test/console.test.js`, `test/console-ws.test.js` y `test/console-viewer.test.js`. Con el código nuevo suman 2742 líneas.
  - `viewer/vendor/xterm/`: xterm 6.0.0 y addon-fit 0.11.0 con sus licencias y `VENDOR.md`.
- `package.json` no cambia, así que no hay dependencias de ejecución nuevas ni compilación nativa (CA-026, RNF-018).

## 2. Trazabilidad
SPEC-003 (software-analyst) → PLAN-003, riesgo **HIGH**, NEEDS_INPUT (software-architect · claude-opus-5-5) → aprobación humana de P-A…P-D → IMPL-003, rondas 1 a 4 (software-developer · sonnet) → CR-003 (code-reviewer · claude-opus-5-5) → QA-003 (software-qa · sonnet).

- **CR-003:** la ronda 1 terminó en REQUEST_CHANGES (CR-001 HIGH; CR-002…CR-005 MEDIUM). La ronda 2 dio APPROVE_WITH_NITS y la ronda 3-4 también; quedan abiertos CR-014 (LOW) y CR-015 (NIT).
- **QA-003:** la ronda 1 dio QA_FAILED por DEF-001 (HIGH). El re-test de la ronda 4 da **QA_PASSED_WITH_OBSERVATIONS**.

Yo diseñé PLAN-003, así que este cierre no revisa por segunda vez mi propio diseño. Evalúa la evidencia de la revisión y de QA, que hicieron roles separados, y comprueba que lo construido sigue el plan.

**Hueco de trazabilidad (no bloquea).** PLAN-003 sigue diciendo `NEEDS_INPUT` en §1 y en su estado final. No tiene ninguna línea que registre la aprobación de P-A…P-D, que el líder me transmite y que consta en la sesión: «Sí, implementar», «Sí, cerrar en Linux» y «Sí, así». La dejo registrada en §4. Recomiendo que el líder añada a PLAN-003, antes del commit, una línea de aprobación con la fecha.

## 3. Verificación de las puertas
- **QA:** el estado final de QA-003 §11 dice literalmente `QA_PASSED_WITH_OBSERVATIONS`.
  - DEF-001 (HIGH, «Abrir de nuevo») se cerró con un navegador real: tres repeticiones y una prueba de triple clic.
  - DEF-002 (LOW, falta de auditoría del Host) se cerró con las líneas `motivo=host` en el registro.
  - No queda ningún defecto abierto.
- **Revisión:** CR-003 ronda 3-4 da `APPROVE_WITH_NITS`, sin hallazgos MEDIUM o superiores abiertos.
  - Los hallazgos de seguridad y ciclo de vida de la ronda 1 se reprodujeron, se corrigieron y tienen pruebas que fallan sin el arreglo: CR-001 (el visor no arrancaba en win32), CR-002 (señales ignoradas heredadas), CR-003 (ayudantes huérfanos) y CR-004 (una URL malformada tumbaba el visor).
- **Pruebas que ejecuté yo:**
  - `npm test` en el árbol actual: 169 pruebas, 169 pasan, 0 fallos. La cifra coincide con IMPL-003 ronda 4, CR-003 ronda 3-4 y QA-003 §11.
  - Al terminar no quedó vivo ningún ayudante `console-pty`.
- **Vendor:** el sha256 de `xterm.js` (`14903579…a972`) y el de `addon-fit.js` (`ba3ea256…8527`) coinciden con PLAN-003 §6 y con CR-003.

## 4. Coherencia con PLAN-003 y decisiones humanas
- **P-A (aprobación HIGH):** aprobada. Incluye `python3` ≥ 3.9 como requisito y la shell de login.
- **P-B:** se cierra con la verificación solo en Linux. macOS queda «implementado, sin verificar» y falla cerrado: si no se puede determinar el UID del par, la consola no se ofrece.
- **P-C:** la CSP cubre todo el visor. El desarrollador recorrió las 8 vistas en Chrome y no vio errores de CSP.
- **P-D:** 4 consolas como máximo, cierre a los 30 min sin ventana conectada, y parar el visor cierra todas las consolas. QA lo comprobó en CA-012, CA-014 y CA-015.
- **Desviaciones (IMPL-003 §4).** Todas son de las permitidas en PLAN-003 §8 o menores, y las acepto:
  - El reparto interno de funciones.
  - El atajo de foco, que acepta Ctrl+Alt+E además de Ctrl+Shift+E porque en Firefox Ctrl+Shift+E abre el panel de Red.
  - `startTimeoutMs` de 10 s.
  - Un 500 con `code:'cwd'` cuando la carpeta desaparece.
  - `flex-wrap` a ≤480 px, que corrige un desborde que ya existía y que CA-025 obliga a resolver.
  - `PWD` en el entorno de la shell.
  - El reenvío de `size` tras `hello`.

  Los arreglos de la revisión añaden mecanismos que no estaban en el plan. Los acepto como endurecimiento, sin cambio de contrato:
  - `restore_signals`.
  - La detección de muerte del padre con `getppid` y `POLLHUP`.
  - El envoltorio `onRequest(...).catch`.
  - `OutputLog` por bloques.
  - `info` con `available:false` cuando no hay UID.
  - `auditHost`.
- **Riesgo:** se mantiene en **HIGH**. La superficie es una shell interactiva expuesta por HTTP y WebSocket en loopback. Lo que la sostiene es la cadena de controles de PLAN-003 §7, que QA comprobó en CA-016…CA-020 y CA-027 y la revisión leyó línea a línea: Host, UID del par, `Sec-Fetch-Site`, Origin, token, ticket de un solo uso y CSP. Ningún privilegio se amplía respecto del diseño aprobado. El cambio se revierte descartando el diff o con `git revert`, y no hay datos ni migraciones.

## 5. Riesgos residuales aceptados
1. **Plataformas sin verificar:** macOS (`pty.fork`, `pgrep -s`, `lsof`), Firefox y Safari, la ventana de escritorio `--app` y el móvil real. En macOS falla cerrado. En los navegadores el riesgo es de funcionamiento, no de seguridad: los controles son del servidor.
2. **Solo pruebas de unidad:** el visor ejecutado como root (CA-022), win32 (CA-024; no se puede simular sin romper SQLite) y la ausencia de `/bin/sh` (CA-021b).
3. **Deuda documentada en `docs/TECHNICAL.md`:**
   - Los pongs se responden sin contrapresión. Solo puede abusar de ello quien ya tiene ticket.
   - `spawnSync` de `probePython` bloquea como mucho 3 s, una sola vez.
   - El SIGKILL de reserva solo llega al grupo de la shell si el ayudante se cuelga más de 5 s.
4. **CR-014 · LOW:** la prueba automática de DEF-001 solo cubre el servidor. El cliente lo cubre la prueba de QA en un navegador real, sin regresión automática.
5. **CR-015 · NIT:**
   - `viewer/console.js:252`: si se anula una llamada a `open()`, cierra `r.id` aunque sea una sesión `existing`. Hoy no se puede alcanzar, porque el botón se oculta.
   - `auditHost('ws')` también registra upgrades que no son de la consola.
   - El cupo de 30 rechazos por minuto es compartido entre todos los motivos.
6. **Observaciones de QA:**
   - Cuando la consola se cierra por inactividad o por parada, el registro dice `exit codigo=1` en lugar de la señal. Es cosmético.
   - CR-013 (NIT): fragmentación de `pending` con trozos de 1 byte, y la etiqueta de las sesiones `ended` cambia a «cerrada por inactividad».
7. **Inherente al diseño y documentado:**
   - Las extensiones del navegador con acceso a `localhost` pueden leer el token.
   - Los procesos que salen de la sesión (`setsid`, `tmux new -d`) sobreviven.
   - Reiniciar el visor mata las shells y los agentes que estén dentro.

Ninguno de estos riesgos invalida un criterio de aceptación verificado. CR-014 y CR-015 pueden ir a un ticket menor.

## 6. Criterios de aceptación
- **Pasan con QA en navegador o con `curl`:** CA-001, CA-003…CA-008, CA-010…CA-021, CA-023 y CA-025…CA-028. En CA-006 la pantalla alterna se probó con `top` y `less` en lugar de `vim`.
- **Cubiertos solo por pruebas de unidad:** CA-022 y CA-024.
- **Pendientes de prueba manual:** CA-002 y CA-009.

No hay defectos BLOCKER, CRITICAL, HIGH ni MEDIUM abiertos.

## 7. Lo que decide y verifica el humano

### 7.1 Antes del commit o del merge a `main` (en Linux y Chrome, el entorno principal)
Son unos 10 minutos con el visor de la rama:
1. **Portapapeles (CA-009, QA-003 §9.1):**
   - Ctrl+Shift+C copia la selección y no abre el inspector de Chrome. IMPL-003 §7 deja abierto ese riesgo.
   - Ctrl+Shift+V pega, también varias líneas.

   Es un criterio de aceptación que ninguna prueba cubre.
2. **`claude` y `cursor-agent` interactivos dentro de la consola (§9.4):** teclas, colores, Ctrl+C y salida limpia. Es el uso principal de la pestaña.
3. **Proyecto de equipo (CA-002, §9.2):**
   - Al menos, abrir un proyecto de equipo y comprobar que «Consola» aparece antes de «Carpetas» y que Resumen, Compartir, Miembros, Skills y Reportes siguen funcionando.
   - Con un integrante no administrador, si se tiene a mano.

   QA no cubrió en el navegador la regresión de la barra de equipo (QA-003 §6), y `viewer/tags.js` la toca.
4. **Reinicio del servicio real tras el merge:** `systemctl --user restart agents-ram-viewer`. Comprobar que el panel carga sin avisos de CSP y que una consola abierta muestra que el visor se reinició (RF-009). Ojo: el reinicio cierra las consolas y cualquier agente que tengan dentro.

### 7.2 Puede quedar para después (no bloquea el merge)
- `vim` (§9.5): la pantalla alterna ya se verificó con `top` y `less`. Basta con instalarlo y probarlo cuando se use.
- Firefox o Safari (§9.3): antes de usarlos con la consola. Los controles de seguridad no dependen del navegador.
- macOS (§9.6): **antes de instalar en un Mac**. Hasta entonces la consola falla cerrada allí.
- La ventana de escritorio y el móvil real (§9.7).
- Root y Windows (CA-022, CA-024): basta con las pruebas de unidad mientras no se use ninguno de los dos.
- CR-014 y CR-015: un ticket menor opcional.

### 7.3 Decisiones que no son técnicas
- El merge a `main` y el commit, que incluye `.ai/` de SPEC-003.
- La instalación en otros PCs. Exige `python3` ≥ 3.9, y en un Mac aplica lo dicho en §7.2.
- Si se acepta el riesgo residual de §5 tal como está.

## 8. Estado final
RECOMMEND_CLOSE
