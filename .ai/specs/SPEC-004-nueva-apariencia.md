# Especificación SPEC-004: Nueva apariencia del visor (tema claro y oscuro)

> Hecho por: software-architect · claude-opus-5-5 · Claude Code · 2026-12-15

## 1. Estado
READY_FOR_ARCHITECTURE. La redactó el arquitecto a partir de la petición del usuario que transmitió el líder, sin pasar por un analista. Hay dos preguntas no bloqueantes con valor por defecto (sección 12).

## 2. Contexto y problema
El visor (`viewer/`) tiene hoy un solo tema oscuro. La cabecera ocupa todo el ancho y debajo hay una fila de pestañas con un menú «…». El usuario quiere el lenguaje visual de una maqueta de referencia (`~/Descargas/simbiosis-ai-recreacion.html`). La maqueta es HTML estático: solo se toma su aspecto, no su marca ni sus contenidos. Además pide poder elegir entre tema claro y oscuro.

## 3. Objetivo
Aplicar a todo el visor la estructura y el estilo de la maqueta y añadir un selector de tema:
- **Claro:** con la paleta de la maqueta.
- **Oscuro:** con la paleta actual del visor.
- **Sistema:** sigue la preferencia del sistema operativo.

No cambia ningún comportamiento, API ni dato.

## 4. Actores y permisos
Los de siempre: sin conexión, conectado y administrador. La visibilidad de `#vault-tab`, `#account-tab` y `#bell-btn` no cambia.

## 5. Alcance
### Incluye
- **Estructura:**
  - Barra lateral izquierda con la marca Agents Code (`logo.svg`) arriba.
  - Navegación vertical con todas las vistas: Proyectos, Biblioteca, Equipos, Información, Mi cuenta, Actividad, Cerebro y Ajustes. El ítem activo va resaltado.
  - Al pie de la barra lateral, «Tema» y «Contraer».
  - Barra superior compacta con el título de la vista, los filtros actuales y las acciones (Agentes, Sincronizar, campana y usuario).
- **Estilo:**
  - Paneles con cabecera fina, bordes de 1 px y radios de 5 a 8 px.
  - Tipografía Inter/system-ui de 12 px en la interfaz y 13 px en el contenido de lectura.
  - Botones sobrios. El botón primario es oscuro en el tema claro.
  - Controles segmentados: pestañas del proyecto `.ptabs` (incluida Consola) y modos `.lib-modes`.
  - Menús, ventanas emergentes y diálogos con sombra.
- **Temas:** tokens CSS para los dos temas, selector con tres estados que se recuerda en `localStorage` y se aplica antes del primer pintado.
- **Responsive:**
  - De 601 a 850 px, barra lateral de iconos (58 px).
  - Hasta 600 px, barra horizontal de pestañas según SPEC-001.
  - Por encima de 850 px, «Contraer» deja la barra en iconos y se recuerda.
- **Consola:** el tema de xterm sigue al tema activo, también al cambiarlo con una consola abierta.
- **Panel «Agentes»** (`agents-live.css`), avisos, campana, menú de usuario y diálogos, en los dos temas.

### No incluye
- La marca, los textos y las funciones de la maqueta (Workspace, Juez, Broadcast, etc.).
- Cambios en `bin/`, `lib/` y `hub/`, en la API y en la CSP.
- Fuentes web descargadas. Inter se usa solo si el sistema la tiene instalada.
- Rediseñar el contenido de las vistas: se cambia el estilo, no la información que muestran.
- Los colores generados en JS para los puntos de proyecto (`tags.js`, `app.js`, `brain.js`). Sirven en los dos temas.

## 6. Flujo esperado
1. El usuario abre el visor. Se pinta directamente con el tema que tenía guardado; si no guardó ninguno, se usa el valor por defecto (P-1).
2. Navega desde la barra lateral. La vista activa se resalta y su nombre aparece en la barra superior.
3. Pulsa «Tema»: pasa de Sistema a Claro, de Claro a Oscuro y de Oscuro a Sistema. El cambio es inmediato, sin recargar, y alcanza a las consolas abiertas.
4. Pulsa «Contraer»: la barra queda en iconos. Al recargar sigue igual.
5. En el móvil ve la barra de pestañas horizontal (SPEC-001) con la nueva estética.

## 7. Reglas de negocio
- **RN-001:** el tema oscuro conserva los valores actuales de `--bg #0f1115`, `--panel #171a21`, `--border #262b36`, `--text #e6e8ec`, `--muted #8b93a3`, `--accent #6ea8fe` y los colores por tipo. Los tokens nuevos del tema oscuro se derivan de esos valores.
- **RN-002:** el tema claro usa la paleta de la maqueta:
  - Fondos: `--bg #f4f5f7`, panel `#fff` y suave `#f7f8fa`.
  - Líneas: `#dedfe3` y `#e8e9ec`.
  - Texto `#25272b` y atenuado `#777b83`.
  - Oscuro y acento: `#17191d` y `#202226`.
  - Barra lateral `#f1f2f4` con borde `#d9dadd`. Barra superior `#f6f7f8`.
  - Activo: `#e7e8eb` con anillo `#d8dadd`. Segmentado: `#f0f1f3` y `#e5e7ea`.
  - Sombra `0 18px 55px rgba(22,25,30,.18)`. Velo `rgba(0,0,0,.17)`. Enlace y foco `#1677d2`.
  - Los colores de estado (ok, aviso, error, tipos y modelos) que la maqueta no define usan variantes oscurecidas con contraste suficiente sobre blanco.
- **RN-003:** la marca sigue siendo «Agents Code» con `viewer/logo.svg`. No aparece «Simbiosis» en ningún archivo del visor.
- **RN-004:** la preferencia se guarda como `agents-ram.theme` (`light` | `dark` | `system`) y la barra contraída como `agents-ram.sidebar` (`collapsed` | `expanded`). Si `localStorage` falla, se usa el valor por defecto y no se lanza ningún error.
- **RN-005:** no cambian los ids, `data-view`, `data-ptab`, `data-ppanel` ni las clases que usa el JS. La única excepción son los cambios listados en el mapeo del PLAN-004 (§5.6).

## 8. Requisitos funcionales
- **RF-001:** selector de tema con tres estados, accesible (nombre accesible con el estado actual) y presente en todos los anchos.
- **RF-002:** el tema se aplica antes del primer pintado mediante un script externo en `<head>`, sin `<script>` en línea y sin tocar la CSP.
- **RF-003:** en el modo Sistema el tema sigue los cambios de `prefers-color-scheme` en vivo.
- **RF-004:** maquetación de escritorio por encima de 850 px: barra lateral de 228 px y barra superior de 48 px como máximo, con el título de la vista.
- **RF-005:** de 601 a 850 px, o por encima de 850 px con la barra contraída: barra lateral de 58 px con iconos. Los nombres accesibles se conservan y cada ítem tiene un `title` como tooltip.
- **RF-006:** hasta 600 px: barra de pestañas horizontal con «…» y el selector de tema. Se cumplen SPEC-001 CA-001 a CA-006 y CA-008 a CA-013.
- **RF-007:** la consola usa un tema de xterm coherente con el tema activo y se actualiza en vivo.
- **RF-008:** `color-scheme` coincide con el tema, de modo que selects, barras de desplazamiento y controles nativos usan el esquema correcto.

## 9. Requisitos no funcionales
- **RNF-001:** no hay dependencias, peticiones externas ni pasos de compilación nuevos.
- **RNF-002:** en los dos temas, el texto principal tiene un contraste de 4.5:1 o más sobre su fondo. En el atenuado se acepta el `#777b83` de la maqueta (4.25:1 sobre blanco), como limitación conocida.
- **RNF-003:** el cambio de tema no provoca un parpadeo visible al cargar (FOUC).
- **RNF-004:** `npm test` pasa.

## 10. Datos y contratos
Sin cambios de API ni de datos. Contratos nuevos, solo en el cliente:
- Claves de `localStorage`: ver RN-004.
- `window.agentsTheme` con `pref()`, `resolved()` y `set(pref)`.
- Evento `agents-ram:theme` en `document`, con `detail: { pref, theme }`.
- Atributos en `<html>`: `data-theme="light|dark"` y `data-nav="rail"` cuando la barra está en modo iconos.

## 11. Criterios de aceptación
- **CA-001:** en una prueba estática, `index.html` no tiene `<script>` sin `src` ni atributos `on*=`. `/theme-init.js` es el primer `<script>` del `<head>` y va antes del primer `<link rel="stylesheet">`. La prueba de CSP de `test/console-viewer.test.js` sigue pasando.
- **CA-002:** con `agents-ram.theme=light` guardado, tras recargar, `document.documentElement.dataset.theme === 'light'` y `getComputedStyle(body).backgroundColor` es `rgb(244, 245, 247)`. Con `dark`, es `rgb(15, 17, 21)`.
- **CA-003:** con `system` y la emulación `prefers-color-scheme: light` o `dark` por CDP, `data-theme` sigue a la emulación sin recargar.
- **CA-004:** al pulsar el selector, la secuencia es Sistema, Claro, Oscuro y de vuelta a Sistema. Se guarda en `localStorage`, el nombre accesible indica el estado y se emite `agents-ram:theme`.
- **CA-005:** en una prueba estática, `style.css` y `agents-live.css` no tienen colores literales (`#hex`, `rgb()`, `rgba()`, `hsl()` con tono numérico) fuera de los bloques marcados `/* @tokens */ … /* @end-tokens */`.
- **CA-006:** en el tema oscuro, los tokens heredados valen lo mismo que hoy (RN-001).
- **CA-007:** en el tema claro, los computados son:
  - barra lateral `rgb(241, 242, 244)`;
  - panel o tarjeta `rgb(255, 255, 255)`;
  - texto del `body` `rgb(37, 39, 43)`;
  - botón primario con fondo `rgb(23, 25, 29)` y texto blanco.
- **CA-008:** a 1300x850:
  - `nav.tabs` mide 228 px de ancho y ocupa todo el alto;
  - `header` mide 48 px de alto o menos;
  - `#view-title` muestra el nombre de la vista activa en cada una de las 8 vistas;
  - en cada vista, `scrollWidth <= innerWidth`.
- **CA-009:** a 768 px, la barra lateral mide 58 px y las etiquetas no se ven, pero cada `.tab` conserva su nombre accesible. `scrollWidth <= innerWidth`.
- **CA-010:** a 1300 px, «Contraer» deja la barra en 58 px y `data-nav="rail"`. Tras recargar sigue igual y «Expandir» lo revierte.
- **CA-011:** a 320 y 390 px se cumplen SPEC-001 CA-001 a CA-006 y CA-008 a CA-012, en los dos temas. SPEC-001 CA-007 (geometría de escritorio idéntica) queda sustituido por esta especificación.
- **CA-012:**
  - Cada una de las 8 vistas se activa desde la navegación.
  - `user-menu.js` sigue llevando a Mi cuenta y Ajustes.
  - El menú «…» a 390 px conserva el comportamiento de teclado de SPEC-001 CA-009.
  - Una prueba estática comprueba que siguen en `index.html` los ids y atributos `data-*` del inventario del PLAN-004 §3.
- **CA-013:** con la consola abierta en el tema oscuro, al cambiar a claro, `term.options.theme.background` pasa al fondo claro sin reabrir la consola. En claro, los colores ANSI del 1 al 6 y del 9 al 14 tienen un contraste de 3:1 o más sobre el fondo de la terminal.
- **CA-014:** en el tema claro, las capturas de las 8 vistas, del panel «Agentes», del menú de usuario, del panel de la campana, del diálogo de confirmación y de la consola no muestran islas oscuras sin intención. Las únicas excepciones son el botón primario, la marca y el lienzo de Cerebro si se mantiene P-2. Lo revisan QA y el arquitecto.
- **CA-015:** `npm test` pasa sin fallos nuevos.
- **CA-016:** `grep -ri simbiosis viewer/` no devuelve nada.

## 12. Supuestos y preguntas abiertas
- **P-1 (no bloqueante):** tema por defecto cuando no hay nada guardado. Por defecto: **Sistema**. La alternativa es **Oscuro**, que conserva el aspecto de hoy hasta que cada usuario elija.
- **P-2 (no bloqueante):** Cerebro en el tema claro. Por defecto: **el lienzo sigue oscuro en los dos temas**, como un escenario, sin tocar `brain.js`. La alternativa es un lienzo claro, que obliga a cambiar los colores de dibujo de `brain.js` y añade un paso al plan.
- **Supuesto:** el atenuado `#777b83` de la maqueta se usa tal cual (RNF-002).

## 13. Trazabilidad
| Requisito | Criterios |
|---|---|
| RF-001, RN-004 | CA-004 |
| RF-002, RNF-003 | CA-001, CA-002 |
| RF-003 | CA-003 |
| RF-004 | CA-008 |
| RF-005 | CA-009, CA-010 |
| RF-006 | CA-011 |
| RF-007 | CA-013 |
| RF-008, RN-001, RN-002 | CA-005, CA-006, CA-007, CA-014 |
| RN-003 | CA-016 |
| RN-005 | CA-012 |
| RNF-004 | CA-015 |
