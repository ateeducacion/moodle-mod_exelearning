---
id: DEC-1-01
title: "Visor de origen opaco: concesión de contenido por sesión, puente SCORM y medios externos en la página de la actividad"
status: Proposed
date: 2026-12-14
tracking_issue: 1
titulo: "Visor de origen opaco: concesión de contenido por sesión, puente SCORM y medios externos en la página de la actividad"
estado: Propuesta
fecha: 2026-12-14
agentes: [erseco]
herramienta_ia:
  interfaz: codex
  modelo: gpt-6
deciders:
  - erseco
sources:
  - REPO-004
related:
  adrs: [DEC-0-16, DEC-122-01]
see_also:
  - RIE-001
ai_assistance:
  tool: claude-code
  model: claude-fable-5-2
---

# DEC-1-01: Visor de origen opaco: concesión de contenido por sesión, puente SCORM y medios externos en la página de la actividad

## Contexto

Un paquete `.elpx` trae HTML y JavaScript escritos por su autor. Hasta ahora `view.php` lo
mostraba en un iframe con `allow-same-origin`, es decir, en el origen de Moodle: el script
del paquete podía leer el DOM de la página, las cookies y la sesión de quien lo abría
(RIE-001). [[DEC-0-16]] dejó escrito el análisis y un plan por niveles; este registro
recoge el diseño con el que se cierra.

## Problema

Hay que aislar el paquete de Moodle sin perder lo que el paquete necesita de Moodle:

1. sus propios ficheros, que desde un documento sin origen no pueden depender de la
   cookie de sesión;
2. guardar la puntuación SCORM 1.2, que exige sesión y `sesskey`;
3. el vídeo externo (YouTube, Vimeo y similares), que no funciona dentro de un documento
   sin origen;
4. que todo ello funcione en una instalación corriente de Moodle, sin infraestructura
   añadida.

## Opciones consideradas

1. **Dominio de contenido aparte.** El paquete se sirve desde otro dominio y el navegador
   lo aísla por origen. Funciona, pero pide al administrador un dominio más, DNS,
   certificado y reglas en el proxy, y un fallo de configuración deja el contenido en el
   origen de Moodle sin que nada lo avise. Descartada: el aislamiento no puede depender
   de la infraestructura de cada sitio.
2. **Iframe opaco con la clave `core_files` del usuario** (`tokenpluginfile.php`). Sin
   infraestructura, pero la clave que viaja en la URL del iframe abre todos los ficheros
   que ese usuario puede leer en el sitio, y el script del paquete puede leer su propia
   URL y enviarla fuera. Descartada: lo que se filtra vale demasiado.
3. **Iframe opaco con una concesión propia, por usuario.** Una clave de usuario de core
   cuyo `script` nombra la revisión y cuya `instance` es la actividad: sólo abre el área
   `content` de esa actividad en esa revisión, en lectura, y caduca. Queda un cabo suelto:
   cerrar la sesión no la invalida.
4. **La misma concesión, ligada además a la sesión de Moodle** (elegida).
5. **Ligar la concesión a la dirección IP**, como permite `get_user_key()`. Descartada
   (más abajo).
6. **Tabla propia para las concesiones.** Descartada: `user_private_key` ya da valor
   aleatorio, caducidad, limpieza al borrar el usuario y el login por clave de core
   (`require_user_key_login()`), sin cambio de esquema.

## Evidencia

- `classes/local/ui/player_iframe.php`: tokens del sandbox, CSP y cabeceras, con sus
  pruebas en `tests/player_iframe_test.php`.
- `classes/local/content_grant.php`, `content.php`, `db/events.php`, con
  `tests/content_grant_test.php` y `tests/external_test.php`.
- `js/scorm_bridge_shim.js`, `js/scorm_bridge_relay.js`, con `tests/js/scorm_bridge.test.js`.
- `js/exe_external_media/` (artefactos de eXeLearning, sin modificar) y
  `js/external_media_boot.js`.
- `docs/TRACKING.md`, apartados «The bridge» y «Residual risk».

## Decisión

### El paquete se muestra siempre en un origen opaco

El marco del paquete usa `sandbox="allow-scripts allow-forms allow-downloads"`.
Conserva el origen opaco y carece de acceso a la página de Moodle, sus cookies y
su almacenamiento. El paquete tampoco puede abrir ventanas, mostrar diálogos
modales ni desplazar la navegación de la página principal.

Cada fichero del paquete, salvo los PDF, se envía además con una cabecera
`Content-Security-Policy` cuya directiva `sandbox` repite esos tokens: abierto por su URL
fuera del iframe, sigue sin origen. El nombre no dice qué ficheros abre un navegador como
documento, porque Moodle lee el contenido de los que tienen una extensión que no conoce y
puede enviarlos como HTML. La misma
política no nombra el sitio como fuente: todas sus directivas, `connect-src` y
`form-action` incluidas, nombran los ficheros del propio paquete
(`…/mod/exelearning/content.php/`). Un documento sin origen puede seguir pidiendo cosas al
sitio que lo enmarca, aunque no leer la respuesta; un paquete no tiene nada que pedirle al
resto de Moodle. `frame-src` queda igual de cerrado en sus dos perfiles (`cspprofile`): un marco
externo no puede funcionar dentro del sandbox, así que cerrarlo evita incluso la petición
al proveedor mientras se analiza la página. El perfil estricto, por defecto, no admite
`https:` genérico en imágenes, medios ni scripts, de modo que el script del paquete no
tiene un canal fácil para sacar lo que lee.

El aislamiento también se aplica al desarrollo y al Moodle Playground. Si el entorno
no puede servir el contenido en un marco opaco, la página muestra un aviso y
mantiene las restricciones.

### Los ficheros se sirven con una concesión por sesión

`content.php` sirve el área `content` al iframe con una concesión en la URL
(`\mod_exelearning\local\content_grant`): una clave de usuario de core.

- **Alcance.** Un usuario, una actividad (`instance` = cmid), una revisión y una sesión
  (ambas en el `script`: `mod_exelearning/content/{revisión}/{marca}`). Sólo lectura, sólo
  el área `content`; `mod/exelearning:view` se comprueba en cada petición. No es una
  clave `core_files`: `tokenpluginfile.php` la rechaza.
- **Sin cookie.** `content.php` define `NO_MOODLE_COOKIES`: ni necesita la cookie de
  sesión ni la envía.
- **Caducidad.** Entre una y dos horas. La página de la actividad la renueva cinco
  minutos antes mientras siga abierta, con su propia sesión, y sólo la de esa sesión.
- **Revocación.** Al cerrar sesión, un observador de `\core\event\user_loggedout` borra
  las concesiones de esa sesión y deja intactas las de las demás sesiones y dispositivos
  del usuario. Una sesión que termina sin ese evento (caduca, se cierra el navegador, la
  cierra un administrador) no borra nada: su página deja de poder renovar, y la concesión
  se agota en dos horas como máximo.
- **El identificador de sesión no se guarda ni viaja.** La marca es un resumen de un solo
  sentido (los 32 primeros dígitos hexadecimales del SHA-256 del identificador). Ni el
  identificador ni la marca aparecen en la URL ni llegan al paquete.
- **Qué lleva la URL.** Su primer segmento es `{fila}x{clave}`: el id de la fila de
  `user_private_key` y el valor de la clave. El id permite a `content.php` leer el
  `script` de la clave por clave primaria antes de que core la valide. La alternativa,
  buscar por `script LIKE 'prefijo%'`, obliga en PostgreSQL a recorrer la tabla en cada
  fichero servido (el índice `(script, value)` no sirve a un `LIKE` con cotejamiento
  distinto de C). El id por sí solo no abre nada.

Coste medido de ligar la concesión a la sesión (Moodle 5.0.11, PHP 8.3, MariaDB, un
fichero de 22 kB): una consulta más por fichero servido, de 17 a 18, que es la lectura por
clave primaria. Esa lectura tarda unos 0,06 ms (media de 2000 llamadas), frente a los
40-60 ms de la petición completa; en tres tandas de 300 peticiones con cada variante, la
diferencia de tiempo total queda por debajo de la variación entre tandas.

### La concesión no se liga a la dirección IP

Ligarla haría inútil una URL reenviada desde otra red. A cambio, un teléfono que pasa de
la wifi a los datos, un centro que sale por varias direcciones o un relay de privacidad
dejarían la actividad sin imágenes ni páginas, con un `403` y sin explicación, y lo no
guardado se perdería. Lo que la ligadura evitaría es pequeño: que el script de un paquete
entregue a un tercero una forma breve y de sólo lectura de descargar ese mismo paquete,
cuyo autor ya lo tiene. El alcance, la caducidad, el fin de la sesión y la comprobación
de capacidad en cada petición son los límites de la concesión; la dirección no.

### La puntuación cruza por un puente validado

Cada página del paquete crea su propia `window.API` de SCORM 1.2
(`libs/exe_scorm_bridge.js`) y entrega lo que acumula a la página de la actividad por
`postMessage`. La página (`js/scorm_bridge_relay.js`) sólo acepta un mensaje si viene de
la ventana del iframe del paquete (`event.source`), pertenece a una lista cerrada de
acciones y lleva el nonce del saludo inicial. Es ella quien llama a `track.php`: la
`sesskey` y el token de intento no cruzan nunca el puente. Desde que recibe un resultado,
la página responde de él: lo reintenta, lo envía al salir y, si no consigue guardarlo,
avisa a la persona y le ofrece volver a intentarlo. `track.php` valida y acota de
nuevo en el servidor. El seguimiento sigue siendo sólo SCORM 1.2 ([[DEC-122-01]]).

Como `content.php` no abre sesión, navegar por el paquete no renueva la sesión de
Moodle. La página lo hace por él: con cada página del paquete que se anuncia,
y como mucho una vez por minuto, envía a `track.php` un guardado sin datos, que
comprueba la sesión y no registra nada.

### El vídeo externo se muestra en la página de la actividad

Ningún reproductor de un proveedor funciona dentro de un documento sin origen, y el
sandbox del paquete no se relaja para que funcione. En su lugar el paquete muestra una
caja con un botón y un enlace; cuando la persona pulsa el botón, la página de la
actividad muestra el vídeo en un panel junto al paquete.

- Las dos mitades son los artefactos que construye eXeLearning, copiados byte a byte en
  `js/exe_external_media/` y verificados en CI contra su manifiesto y contra el hash de
  compilación fijado en `.github/workflows/ci.yml`. No se parchean aquí.
- Nada se pide a un proveedor hasta que alguien pulsa.
- La página construye ella misma la dirección del reproductor a partir del proveedor y
  del identificador; no carga el SDK de ningún proveedor y habla con el marco del
  reproductor por `postMessage`.
- Qué puede mostrarse lo decide el sitio (`embedmode`): por defecto, sólo los proveedores
  que conoce el artefacto. El modo abierto es una opción explícita del administrador.
- El marco del reproductor es de otro origen que Moodle y lleva su propio sandbox,
  definido en el artefacto; es el del proveedor, no el del paquete.

## Consecuencias

- Positivas: el script de un paquete no alcanza la página, las cookies ni la sesión de
  Moodle; lo que puede filtrar es una concesión que abre ese mismo paquete, en lectura,
  hasta que la sesión se cierra o pasan dos horas; no se necesita dominio, DNS,
  certificado ni proxy adicionales.
- Coste: una lectura por clave primaria más en cada fichero servido; el estado de SCORM
  entre páginas del paquete viaja en el nombre de la ventana del iframe, porque un
  documento sin origen no tiene almacenamiento; ahí recibe también su estado la visita
  que continúa un intento sin terminar ([[DEC-193-01]]), sin el token del intento, y
  cada página del paquete dice a la de Moodle dónde está, porque ésta no puede leer la
  dirección de un marco sin origen; el almacenamiento web del paquete es en
  memoria (lo da el artefacto de medios, primer script de cada página) y no sobrevive a
  la página.
- Los invitados y los visitantes sin sesión no pueden abrir la actividad: core no admite
  el login por clave para invitados. La página lo dice (`securemodeguest`).
- Completa el nivel 2 del plan de [[DEC-0-16]].

## Riesgos

- RIE-001: pasa a mitigado. Riesgo residual: la concesión en la URL, descrito en
  `docs/TRACKING.md`.
- Las concesiones que un administrador creó con su propio usuario antes de «entrar como»
  otro en la misma sesión no se borran al cerrar sesión (el evento nombra al usuario
  suplantado); caducan en dos horas como máximo.
- La nota sigue siendo la que declara el navegador de quien aprende, como en cualquier
  reproductor SCORM (amenaza 1 de `docs/TRACKING.md`).

## Validación

- PHPUnit: `tests/content_grant_test.php` (alcance, caducidad, renovación, dos sesiones
  de un usuario, cierre de sesión, URL sin identificador ni marca),
  `tests/player_iframe_test.php` (tokens y CSP), `tests/external_test.php` (renovación).
- Vitest: `tests/js/scorm_bridge.test.js` (validación de mensajes, cola de guardados,
  mantenimiento de la sesión), `tests/js/package_storage.test.js`.
- `node js/exe_external_media/verify.mjs js/exe_external_media --build-hash <hash>` en CI.

## Seguimiento

- Renombrar este registro con el número del pull request y añadir `tracking_issue`.
- El perfil `compatible` de la CSP y el modo `open` de los medios externos son opciones
  del administrador que debilitan los valores por defecto; no se amplían.

## Actualización del borrador del 17 de diciembre de 2026

El [PR 1 de ATE](https://github.com/ateeducacion/moodle-mod_exelearning/pull/1) da al
registro su identificador definitivo. La implementación actual incorpora dos ajustes
a la propuesta inicial.

- [El visor](../../../classes/local/ui/player_iframe.php) solo concede
  `allow-scripts allow-forms allow-downloads`. El paquete no puede abrir ventanas por
  su cuenta. El visor valida el canal del marco, el foco, la activación del usuario y
  el destino HTTP o HTTPS antes de abrir un enlace sin referencia a la ventana original.
- La página de la actividad coloca el reproductor en el hueco del vídeo mientras la
  persona se desplaza. Los vídeos interactivos que requieren espacio para las preguntas
  conservan su panel.

El [contrato de entrega](../../../docs/preview-serving-contract.md) indica la procedencia
del visor y el orden de instalación. El editor genera la vista previa local
del borrador. Moodle conserva los permisos, la entrega de las revisiones
publicadas y el seguimiento. El servidor confirma el número del intento y
conserva en sesión un acuse por vista para evitar que un reintento tardío
sustituya a la respuesta más reciente.

## Actualización del borrador del 23 de diciembre de 2026

Con el artefacto de medios 1.2.0-rc.3 (capacidad `inline-slot-v2`) cambia un punto de
la actualización anterior, el del panel, y se añade otro, el de la pantalla completa.

- El vídeo que maneja un iDevice (el vídeo interactivo y los juegos de preguntas con
  YouTube) deja el panel: la página de la actividad lo coloca sobre el marco, en la zona
  de vídeo del propio iDevice. El panel queda para el vídeo que no tiene sitio en el
  paquete.
- El marco del paquete lleva `allow="fullscreen *"`. El botón de pantalla completa de un
  juego la pide desde dentro del paquete, que no tiene origen, y Firefox y Safari la
  niegan cuando el permiso se refiere al origen de la dirección del marco.
