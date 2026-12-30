# Seguridad de Lazunox — modelo actual

El publicador del motor (F8-B659) consulta todas las páginas de entregas y exige que la etiqueta corresponda solo al ID devuelto por la creación del borrador. Cada archivo queda vinculado al ID de su subida y se descarga por ese ID antes y después de publicar. La recuperación solo lee la entrega pública por su ID y coteja los bytes con el manifiesto aprobado. Las consultas y la publicación son peticiones distintas. Si hay una edición concurrente en el último intervalo, el cotejo posterior puede impedir actualizar el pin local, pero no revierte una publicación ya realizada.

En Windows, al recuperar procesos tras un reinicio, una consulta de identidad denegada conserva la referencia al proceso vivo y aplaza su cierre. Antes de reintentar se vuelven a validar los datos del proceso, incluidas las referencias de creación disponibles. Se comprueba la salida del proceso antes de contabilizar el cierre.

El constructor elimina `OPENCODE_RELEASE` del entorno antes de invocar a Bun. El motor trata cualquier cadena no vacía como permiso para subir archivos, incluido el valor `0`. La compilación desactiva la carga automática de archivos de entorno y la instalación implícita de dependencias. Se verifica la identidad de versión embebida y se cotejan las bibliotecas nativas de cada plataforma antes de crear el recibo. El paso separado de publicación conserva sus propios controles.

La construcción del motor en el servidor usa una exportación del commit solicitado y un directorio privado por lote. El recibo final registra el commit, las huellas del catálogo y del archivo de dependencias, y las dos salidas de cada plataforma. Quien empaqueta contrasta el identificador de lote y la revisión esperada antes de comprobar los pares y el contenido recibido. Este recibo previene mezclas accidentales. El cotejo independiente de la entrega y su aprobación siguen siendo necesarios.

Al empaquetar, el marcador del motor permite localizar la caché. La descarga pública y su copia en caché requieren el tamaño y SHA-256 del ZIP fijados en el proyecto. Se consulta la versión del ejecutable extraído en un directorio temporal privado. Solo se reutiliza un ejecutable instalado si su contenido coincide con esa extracción. La candidata local verifica la huella del ejecutable del manifiesto de revisión y no recurre a la descarga pública.

En Windows, al verificar una escritura por accesibilidad, solo se acepta el cambio de posición de un campo si su identificador es único en la misma ventana y contenedor y coinciden su rol, nombre y descripción. La comprobación es de solo lectura, no concede permisos y no vuelve a escribir. La marca de avance es opaca y no incluye el texto introducido.

> **Estado 2026-11 (2026-11-06).** Tareas en Windows (Overdrive en la interfaz) va encendida en la compilación (`TASKS_WIN_BUILD = true`) y funciona sin administrador con WSL listo; el control remoto en Windows también está encendido (`REMOTE_WIN_BUILD = true`, desde 2026-10-07). Las frases sobre «apagado» o «DESACTIVADA» en Windows que aparecen más abajo son historia de cada fecha: manda la decisión más reciente de cada sección (la del 2026-10-07 y la nota de `docs/WINDOWS-TAREAS.md`).

Resumen de las defensas del proceso principal, las ventanas y los procesos hijos. Detalle de los
hallazgos y su estado en `AUDIT.md`; motivación en notas privadas (fuera del repositorio)
(«Lecciones para Lazunox», bloques A y B).

### F8-B439 / F8-B440 — Respaldo gratuito encendido por defecto

Si el modelo gratuito elegido no responde (cuota agotada, servicio caído o 240 s sin ninguna señal de respuesta), el motor termina el turno con otro modelo gratuito del mismo servicio, hasta tres candidatos tomados del catálogo en el orden de `FREE_MODEL_PREFERENCE`. Nunca cambia desde ni hacia un modelo de pago, y nunca a otro servicio sin el consentimiento explícito que ya existía. El mensaje respondido lleva una nota visible con el modelo pedido y el que respondió. El interruptor está en Ajustes («Cambiar solo a otro modelo gratuito») y solo `false` exacto lo apaga. El cambio comparte la conversación de ese turno con otro modelo del mismo servicio, no con un tercero. Requiere el motor .38 o posterior; los anteriores ignoran la clave y devuelven el error de cuota.

Límites conocidos: cada turno vuelve a probar primero el modelo elegido; la petición que pone título a la conversación no tiene respaldo; si todos los gratuitos están agotados el turno termina con el aviso de cuota.

### F8-B423 / F8-B435 — Coste e insistencia del recordatorio de video

El recordatorio automático nunca gasta dinero: solo se envía si el catálogo cargado declara tarifa cero para el modelo del turno, también cuando la elección no es la gratuita (`REMINDER_PAID_MODELS = false`). Con un modelo de pago, sin precio o no disponible no se envía y no deja error. Cuando el pedido queda a medias (vista previa sin exportar, exportación bloqueada u orden sin ejecutar) insiste una sola vez con un texto acorde al estado, y no insiste si el modelo le hizo una pregunta a la persona.

### F8-B413 / F8-B417 / F8-B420 — Recordatorio automático de video

Cuando un pedido de video termina sin video, la app envía como mucho un recordatorio por pedido, con el mismo agente, modelo y tarifa, y lo muestra como nota de la app. No amplía permisos ni reanuda nada que la persona detuvo: no sale tras un error o una parada, con un permiso, pregunta o formulario pendientes, durante una compactación, si la persona escribió otra cosa, ni cuando el turno cerró hace más de dos minutos. Con una elección gratuita se verifica la tarifa cero antes de enviar.

En Overdrive sale por `sendToTaskNow`, el mismo camino que un mensaje de la persona, y por tanto pasa por el proveedor del entorno aislado, la parada del control, el punto de restauración y la compactación. Solo aplica al agente aislado en tareas raíz de la carpeta conectada, nunca con Control total. Un recordatorio bloqueado no se reintenta y no deja error en la tarea.

### F8-B370 — Elección gratuita

Al aceptar la opción gratuita se guarda `freeOnly: true` junto a los identificadores del modelo. Las elecciones manuales antiguas no distinguen un precio aceptado de una prueba gratis. Se conservan sin inferir el consentimiento del usuario.

La app comprueba el catálogo del motor de destino al enviar. El motor actualizado reconoce `metadata.lazunox_free_only: true` en la parte de texto y conserva la restricción al reanudar el turno. En un envío de solo archivos se admite una parte de texto vacía, sintética e ignorada. La política remota limita los metadatos de texto a esa marca literal y sigue rechazando instrucciones sintéticas. El control depende de las tarifas declaradas en el catálogo cargado. No puede verificar la factura del proveedor ni una modificación pendiente de publicar en el catálogo.

La lista de respaldo es opcional. El envío a otro servicio requiere consentimiento explícito y puede compartir la conversación y los adjuntos de ese turno con ese servicio. Para sugerir OpenRouter se exige una conexión guardada, la ruta gratuita explícita, coste cero comprobado y herramientas. La huella de los respaldos distingue tanto los modelos en su orden como la autorización para cambiar de servicio. Si todavía hay una tarea activa se pospone renovar su motor.

### F8-B455 — Identidad de campos y reanudación del control

El servidor emite una marca de avance para una escritura comprobada. Si existe una referencia canónica del árbol de accesibilidad, una clave aleatoria del proceso permite distinguir por sesión, modo, aplicación y ruta del control. La marca excluye contenido, coordenadas y nombres de ventana. Una reorganización del árbol o un reinicio puede cambiar la marca. El motor limita los hitos contados y mantiene las comprobaciones de permisos y de finalización.

Las esperas de texto descartan coincidencias fuera del marco observado o compatibles con varias ventanas. Una etiqueta preexistente puede seguir visible. Comprobar el texto no demuestra por sí solo que el clic causara el cambio.

El registro de lotes sigue en memoria. Si se consulta el estado sin historial vigente o llega un cursor anterior, se exige volver a observar antes de ejecutar otro lote con el nuevo cursor. El servidor no reproduce las acciones anteriores. La captura acredita que se observó el escritorio y el agente debe verificar qué falta.

### F8-B454 — Validar antes de actuar

El MCP de escritorio comprueba la forma de las acciones y todos los pasos de un lote antes de registrar el intento. Un argumento inválido conserva el cursor y el historial. El mensaje identifica el paso y los campos admitidos sin repetir el valor recibido. Un campo solo se vacía mediante un valor de texto vacío explícito.

La comprobación previa no reserva la ventana ni autoriza el lote completo. Se mantienen las verificaciones dinámicas de sesión, permisos, foco y destino. Si alguna falla después de empezar, se consulta el progreso antes de continuar. El lote no se reenvía automáticamente.

### F8-B453 — Evidencia de edición y búsqueda de controles

La búsqueda vuelve a comprobar sesión, permiso y Detener después de consultar accesibilidad. Una posición en la lista de búsqueda no autoriza una pulsación. Una referencia de captura exige coincidencia de control y geometría, y se valida de nuevo al usarla. Una búsqueda lenta puede usar la imagen ya concedida y vigente. No genera una captura nueva.

La señal `metadata.lazunoxControl` consta de versión y un indicador booleano. Se limita a la comprobación de una edición en el mismo campo o a un lote completo sin escrituras inciertas. No contiene texto, imágenes ni nombres. Por sí sola no acredita que se cumpliera la tarea, ni concede permisos. Los errores, las acciones visuales y los cambios de foco no deben generar esta señal.

### F8-B451 y F8-B452 — Control durante una tarea

Se retiraron la ventana de observación continua, el acceso a sus fuentes multimedia y el dictado por bloques. Las herramientas de control bajo demanda siguen verificando la sesión, el permiso, el foco y la vigencia de cada captura. Ante un tiempo agotado se vuelve a leer la misma imagen local. Cada intento revalida el acceso antes y después. La pausa se identifica por sesión, modo y aplicación y guarda solo el plazo y el modo de recuperación, sin imágenes, etiquetas ni coordenadas.

### F8-B355 — Recuperación de permisos de macOS

`computer:repairPermissions` solo admite una invocación sin argumentos de la ventana principal local y se deniega al control remoto (clase X). Requiere la app empaquetada en Aplicaciones y una confirmación nativa con Cancelar como opción predeterminada. Al iniciar, al recuperar el foco y durante el sondeo se consulta el estado sin restablecer permisos.

El proceso principal determina la lista a partir de las lecturas de Electron y del ayudante. Antes de cada operación vuelve a consultar el acceso y valida el foco y el emisor. Si detecta permisos incompatibles entre procesos, fallo del ayudante o un estado de pantalla desconocido o restringido que habría que modificar, se detiene. No amplía la lista que la persona confirmó. Usa `execFile` con `/usr/bin/tccutil`, argumentos fijos para `Accessibility` o `ScreenCapture` y el identificador de Lazunox, con un plazo de cinco segundos. La operación elimina una decisión anterior. Solo la persona puede volver a autorizar el acceso desde macOS.

Si el ayudante confirma ambos permisos, el resultado es `ready` aunque la lectura de Electron esté atrasada. Si aún falta Accesibilidad, se consulta de nuevo al cliente de macOS sin pedir acceso. Una concesión reciente o la imposibilidad de verificarla impiden el restablecimiento. Esta consulta reduce el intervalo entre la comprobación y el cambio, pero macOS no ofrece aquí una operación atómica. Solo un restablecimiento correcto de Accesibilidad permite volver a mostrar el aviso en la misma sesión, y hace falta otra acción explícita del usuario.

Pruebas con órdenes simuladas en `src/main/computer/repair-perms.test.ts`, `src/main/computer/repair-request.test.ts` y `src/renderer/src/features/onboarding/FirstRunGate.test.tsx`.

### F8-B344 — Permisos estables al descubrir conectores

`chat_fotos` forma parte de los servidores internos fijos. Si también aparece en la respuesta de `/mcp`, las reglas conservan la misma posición y las cuatro denegaciones. Así se evita un reinicio por una diferencia de orden. El descubrimiento de un conector externo nuevo sigue provocando la actualización de la configuración. La prueba `src/main/opencode/server.engine-flags.test.ts` comprueba este comportamiento.

### V29, ronda 8 (F8-B319): confirmaciones y preparación diferida

Las tarjetas no ofrecen persistir permisos para acciones `hard`, peticiones con carpetas externas ni `external_directory`. Es coherencia de presentación; la autorización del motor y la política remota siguen siendo las autoridades. Cada familia de riesgo lleva un aviso traducido visible.

El arranque de Windows no consulta ni prepara WSL: se retira el sondeo de la revisión inicial y la precarga de la última carpeta. La preparación se solicita al abrir Overdrive y se espera en `TasksManager.start` antes de ejecutar una tarea aislada. Sigue pasando por `selectBackend` con propósito `setup`; el arranque posterior mantiene la puerta estricta `run` (elevación, pin, paquete, carga, estado y política). No cambia el código de importación o baja de la distro. El cierre sin uso tampoco sondea WSL. Las llamadas simultáneas comparten la preparación y sus eventos de progreso.

### Video V36 (F8-B338): calidad independiente del modelo

Los avisos pendientes se guardan por ruta en un registro privado de main (`video-reviews/`, una entrada por ruta, nombrada por su hash), fuera de la composición y del resultado textual de las herramientas. Las tarjetas los obtienen con los metadatos del MP4 por los canales existentes; escribir «sin avisos» en la respuesta no los elimina. La puerta de calidad no modifica permisos, CSP, aislamiento ni las políticas del modo Tareas.

Para contrastar datos se usa exclusivamente texto de mensajes humanos de la sesión y sus adjuntos. Los archivos locales enumerados por la persona se leen dentro de la raíz concedida, con límite de cantidad y bytes, rechazo de enlaces y comprobación de identidad del descriptor; no se recorren los archivos de la composición como evidencia. Los adjuntos de oficina se extraen con los lectores existentes, sin ejecutar contenido. Los datos de diagnóstico del worker se tratan como texto acotado, nunca como rutas autorizadas.

## 1. Renderer y ventanas

| Control                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Dónde                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Renderer de producción servido por `lazunox://app/…` (esquema privilegiado `standard`+`secure`), nunca `file://`. Solo host `app`, solo archivos de `out/renderer` (sin `..` ni enlaces fuera), `nosniff`, COOP/CORP                                                                                                                                                                                                                                                                                             | `src/main/security/app-protocol.ts`                             |
| CSP por **cabecera** en cada HTML: `script-src 'self'`, `connect-src 'self' http://127.0.0.1:*`, sin frames/workers/objetos, `base-uri`/`form-action 'none'` (la `<meta>` se mantiene para el dev server); el renderer no tiene permiso de red a internet (el aviso de versión y el actualizador salen desde main)                                                                                                                                                                                               | `RENDERER_CSP`                                                  |
| Navegación: `will-navigate`/`will-redirect`/`will-frame-navigate` solo al origen propio (o el dev server); http(s) → navegador del sistema (solo desde ventanas de la app, nunca desde una vista previa); `window.open` denegado; `<webview>` bloqueado y `webviewTag:false`                                                                                                                                                                                                                                     | `src/main/security/web-security.ts`                             |
| Permisos de la sesión por defecto: denegados salvo `notifications` y `clipboard-sanitized-write` para páginas propias; sin dispositivos, sin captura de pantalla desde el renderer, sin descargas                                                                                                                                                                                                                                                                                                                | idem                                                            |
| Menú propio en producción (sin Recargar/DevTools) y `devTools:false` en la ventana principal empaquetada                                                                                                                                                                                                                                                                                                                                                                                                         | idem, `src/main/index.ts`                                       |
| Preload por ventana: principal = API completa; Quick Entry = `extras:quickSubmit/quickHide` + evento `quick-shown`; overlay = solo evento `computer:overlay`; píldora = overlay + `computer:stop`; assist (Modo guía / grabar una skill, Lote C) = `computer:teachRespond`/`computer:record:stop` + evento `computer:assist`; **navegador aparte (`browser-host`, Lote D)** = solo `window.api.browser` (todo `browser:*` salvo `sites:*`/`clearData`/`devServers`). Vista previa: sin preload, partición propia | `src/preload/{index,quick,overlay,pill,assist,browser-host}.ts` |
| OpenCode (`--cors`) solo acepta `lazunox://app` (y el dev server sin empaquetar); ya no `null`                                                                                                                                                                                                                                                                                                                                                                                                                   | `src/main/index.ts` → servidores                                |
| **Pestañas del navegador integrado (Lote D):** `WebContentsView` por pestaña, sin preload, en `persist:lazunox-web-{code\|tasks}` (nunca la sesión por defecto de `lazunox://app`); eximidas de `harden()` por identidad de objeto de sesión (`isEmbeddedBrowserSession`), con sus propias guardas equivalentes (detalle en «3 quater»). Se alojan en el panel principal o en una **ventana «Navegador» aparte** (rol `browserHost`, se abre sola con `showInactive()` si la principal está minimizada/oculta)   | `src/main/embedded-browser/{session,surface,popout}.ts`         |

## 2. IPC (renderer → main)

Cada `ipcMain.handle` pasa por `guardInvoke` (`src/main/ipc/guard.ts`):

1. **Emisor**: frame principal (`senderFrame.parent === null`), URL con origen propio y ventana con
   rol registrado por main (`main`, `quick`, `overlay`, `pill`). Iframes, vistas previas, páginas que
   hayan navegado fuera o ventanas desconocidas → `FORBIDDEN`.
2. **Rol**: la ventana principal puede todo; las demás solo su lista (`CHANNEL_ROLES`).
3. **Payload**: esquema por canal (`src/main/ipc/schemas.ts`, validadores propios sin dependencias
   en `validate.ts`): tipos, objetos estrictos (clave inesperada → `INVALID`), rutas absolutas,
   longitudes máximas, `__proto__` prohibido. El handler recibe el payload **saneado**.

Las tablas de esquemas están tipadas contra los contratos `shared/ipc*.ts`: un canal nuevo sin
esquema no compila, y en desarrollo `missingSchemas()` muestra un error al arrancar.
**Al añadir un canal: contrato + handler + esquema (+ rol si lo usa una ventana secundaria).**
Lo mismo vale para `app:testProviderKey` y `diag:*` (§3 nonies).

## 3. Procesos hijos y permisos de macOS (TCC)

**F8-B631.** Al volver de Ajustes, la app confirma el estado de los permisos pendientes mediante una lectura adicional limitada. Esa lectura no solicita ni repara permisos y respeta la diferencia entre el proceso principal y el ayudante. La autorización de apertura de Gatekeeper es independiente de Accesibilidad y Grabación de pantalla.

- **`lazunox-disclaim`** (`resources/launcher/disclaim.c`, `npm run build:launcher`, va en
  `Contents/Resources/launcher/`): `posix_spawn` con `POSIX_SPAWN_SETEXEC` + atributo _disclaim_
  (`responsibility_spawnattrs_setdisclaim`, vía `dlsym`; sin él, falla cerrado). El programa
  reemplaza al lanzador (mismo PID/grupo) y pasa a ser **responsable de sí mismo**: no hereda
  Accesibilidad ni Grabación de pantalla de Lazunox. Se usa para **todos** los `opencode serve`
  (sidecar de Chat/Code, Tareas con sandbox y Tareas de acceso total).
- Lo que sí necesita esos permisos — el **MCP de Control del Mac** y su `cu-helper`/`screencapture` —
  corre en un **`utilityProcess`** de main (`src/main/computer/mcp-host.ts`), que expone MCP
  _Streamable HTTP_ en `127.0.0.1:<puerto>/mcp` con `Authorization: Bearer <token>` (32 bytes
  aleatorios, comparación en tiempo constante; rechaza `Origin` y `Host` ajenos). OpenCode lo usa
  como MCP `remote` (`oauth:false`). Puerto y token fijos durante la sesión; si muere se relanza
  con enfriamiento. El kill-switch (estado en memoria de main) no cambia.
- **Entorno mínimo** para servidores y MCP (`src/main/process/child-env.ts`): `PATH` ampliado,
  `HOME`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `LANG`/`LC_*`, `TZ`, `TERM`, proxy/CA y `XDG_*`,
  más las variables explícitas de la app. No pasan `ELECTRON_*`, `NODE_OPTIONS`, `DYLD_*` ni tokens
  exportados en la shell del usuario.
- **Terminal integrada** (`src/main/pty/service.ts`): la shell del usuario también se lanza con el
  mismo `lazunox-disclaim` (`withDisclaim`, `process/disclaim.ts`), así que tampoco hereda
  Accesibilidad/Grabación de pantalla de Lazunox — antes sí lo hacía (ver «Riesgos conocidos» más
  abajo, ya corregido). A diferencia de los servidores de Lazunox Motor, aquí **no** se usa `minimalEnv`:
  la terminal es una acción explícita del usuario (login shell, `TERM`, `LANG`, `PATH`…), así que se
  conserva casi todo `process.env` y solo se quitan `ELECTRON_RUN_AS_NODE`, `ELECTRON_RENDERER_URL`,
  `NODE_OPTIONS` y `DYLD_*` (inyectadas por Electron, no por el usuario). Verificado con
  `node-pty.spawn(launcher, [shell, '-l'], …)`: el PID del pty es el de la propia shell (mismo PID
  que tendría sin el lanzador, por `POSIX_SPAWN_SETEXEC`) y `echo ok` funciona con normalidad.

**Flujo Plan → Aprobar → Ejecutar y concesión por app** (`src/main/computer/{service,grants,mcp-server}.ts`):
antes de tocar la pantalla, el agente debe llamar `request_access` con su plan y la lista completa
de apps; `main` (`ComputerService`, aprobación **por sesión**, consultada por el MCP y por el
plugin `lazunox-plan-gate` vía `GET .../plan-status?session=<id>` antes de CADA herramienta de acción)
lo hace cumplir del lado del servidor, no solo por prompt. La
tarjeta espera la respuesta del usuario SIN LÍMITE DE TIEMPO (ya no hay "sin respuesta en 5 min ⇒
denegado": eso mataba tareas por un simple retraso); la única forma de que quede sin responder es
que el proceso principal muera, y el único cierre forzado es `stop()` (kill-switch), que deniega lo
pendiente como respaldo. Lazunox misma, el Dock, Spotlight, Centro de Control, `WindowServer` y
`loginwindow` (`grants.SYSTEM_EXEMPT_BUNDLE_IDS`) están exentos de la concesión por app: nunca se
bloquean a sí mismos ni piden acceso. Mientras una tarea de Control total está trabajando, la
ventana principal se minimiza (píldora + overlay siguen visibles, `tasks-handlers.ts`) para que
nunca quede en primer plano robándole el foco a la app que el agente está usando.

Consecuencia práctica: si el agente de Code o de acceso total ejecuta `screencapture` o intenta
controlar el Mac por su cuenta, macOS lo trata como el binario `opencode` (sin permisos: la captura
falla y el sistema puede **pedir** permiso a nombre de «opencode» — no conviene concederlo). En
Tareas con sandbox, además, Seatbelt impide ejecutar `screencapture`.

### 3.1 Llavero de macOS y actualizaciones (`resources/keybox`)

macOS reconoce a un programa sin Team ID de Apple por el hash exacto de su código (`cdhash`, lista de particiones del elemento del Llavero), que cambia en cada versión: una app con firma ad-hoc o autofirmada volvía a pedir la contraseña del Llavero tras cada actualización (un certificado autofirmado propio no lo evita). Qué hace Lazunox:

- **No toca el Llavero al abrirse** si nunca vinculaste un celular (`DevicesStore.hasData`; el estado del Celular y el temporizador de «fuera de casa» ya no consultan el cifrado). Medido con el registro de macOS: 0 rechazos con el cifrado de cookies de Electron encendido.
- **Los celulares vinculados** (`remote.bin`) se cifran con AES-256-GCM con una llave de 32 bytes que guarda `lazunox-keybox` en el Llavero. Ese auxiliar es diminuto, se compila una vez de forma reproducible y va en git, así que su `cdhash` es el mismo en todas las versiones; tras un único «Permitir siempre» el Llavero no vuelve a preguntar.
- **Solo entrega la llave a Lazunox:** comprueba que su proceso padre cumple `identifier "cl.bentec.lazunox" and certificate leaf = H"<el certificado con el que él mismo está firmado>"`. Un programa ajeno, con otro identificador o sin el certificado, recibe un rechazo (código 3); y quien intente leer el elemento directamente no está en su lista de particiones (macOS lo pregunta). Límite honesto: hay una carrera mínima entre el lanzamiento y la comprobación, y un proceso con el mismo certificado podría pedirla.
- **Respaldo:** si el auxiliar falta o rechaza (desarrollo, Windows, build ad-hoc) se usa `safeStorage` como antes, y lo cifrado con `safeStorage` se sigue leyendo (formato `v10`) y pasa al formato nuevo al guardar.
- **Pendiente:** las cookies del navegador integrado usan la llave propia de Chromium («Lazunox Safe Storage»); su primera escritura tras cada actualización puede mostrar el cuadro del Llavero.

### 3.2 Imágenes de internet en presentaciones y documentos HTML (`extras/remote-images.ts`)

La ventana de artifacts (documentos y presentaciones que escribe la IA) sigue **sin red**: su CSP solo admite `data:` y `blob:`, y cancela cualquier petición http(s). Para que las fotos de la web se vean, la APP las descarga y las incrusta como `data:` antes de servir el HTML (un único punto: el manejador del esquema de la ventana, por el que pasan la ventana, el modo presentación, el PDF y el PowerPoint). Límites: solo https, solo dominios de la lista `ALLOWED_IMAGE_HOSTS` (Unsplash, Pexels, Pixabay, Wikimedia, Flickr), URL de hasta 400 caracteres, sin credenciales ni cookies, cada redirección se vuelve a validar, el dominio no puede resolver a una red privada o local, máximo 24 imágenes, 6 MB cada una y 40 MB en total, 12 s por imagen, y se comprueba el contenido real (PNG, JPEG, GIF, WebP o AVIF; el SVG se descarta). Lo que no cumple se sustituye por una imagen gris que lo explica. Riesgo residual honesto: la app contacta con esos bancos de imágenes por orden de la IA (verían tu IP y la dirección de la imagen pedida); una dirección con parámetros solo llega a esos dominios, no a uno elegido por un atacante.

## 3 bis. Tareas: puerta del plan, carpetas, red, MCP, política y rutinas (Lote B)

> **Carpetas de chat del modo unificado (1.8, ola 2; encendido por defecto desde la ola 4, se apaga con `LAZUNOX_UNIFIED_APPS=0`).** Cuando la persona no elige carpeta, main crea `~/Lazunox/Chats/<id>` (0700, comprobaciones de enlaces, dueño y permisos, política `allowedFolderRoots` y `disableComputerUse`). Como el perfil de lectura del sandbox es `(allow default)`, el perfil deniega además la lectura y la escritura de `~/Lazunox/Chats` y re-permite SOLO la carpeta propia del servidor (y sus carpetas adicionales rw/ro): un chat no puede leer las carpetas de otros chats. Probado con `sandbox-exec` real (`sandbox-profile.chats.test.ts`). El patrón de re-permisión es estrictamente DENTRO de `Chats` (una carpeta de trabajo o adicional igual a `Chats` o a un ancestro se rechaza en main y, si llegara al perfil, no re-abre nada), y con «Permitir borrar» el home, `~/Lazunox` y `Chats` no se pueden renombrar, mover ni borrar (`deny file-write-unlink` sobre el literal). Límite residual: se puede saber SI existe una carpeta de chat (`stat` distingue EPERM de ENOENT), pero adivinar el id (6 hex) no es práctico. Con el apagador (`LAZUNOX_UNIFIED_APPS=0`) el perfil es idéntico al anterior (y no existen carpetas de chat). Un barrido diferido al crear el gestor (`pruneEmptyChatFolders`) borra con `rmdir` (nunca recursivo) solo las carpetas de chat registradas, validadas (realpath bajo `Chats`, sin enlace, dueño correcto), sin entradas en el índice de chats ni servidor, de más de 24 h y VACÍAS, con tope de 200 por barrido; ante cualquier duda la carpeta se deja y el registro registra solo el id.
>
> **Windows (misma bandera; sigue sin encenderse allí).** `%USERPROFILE%\Lazunox\Chats\<id>` se crea y valida en `src/main/tasks/chat-folders-win.ts`: `lstat` rechaza symlink o junction en CADA ancestro desde el perfil hasta la carpeta, el realpath (sin distinguir mayúsculas) debe ser exactamente `Chats\<id>`, `Chats` y sus ancestros no valen como carpeta de trabajo o adicional, y el barrido usa birthtime de NTFS y `rmdir` no recursivo. **Riesgo residual:** Windows no tiene uid ni modo 0700; se CONFÍA en la ACL heredada del perfil (por defecto solo el usuario, SYSTEM y administradores) y no se comprueba, de modo que otro proceso del mismo usuario puede leer estas carpetas. El aislamiento entre chats en Windows depende del sandbox de Windows, que se valida aparte.

Detalle de los hallazgos en `AUDIT.md` §9; resumen del lote B en la documentación interna de proceso.

**Guías de agentes en una reinstalación (F8-B536).** Con el mismo sello de versión, la app compara solo los
nombres de agentes incluidos en el paquete y conserva los demás. Omite las carpetas de agentes enlazadas
y los destinos que sean enlaces o archivos compartidos. Los plugins de permisos se siguen regenerando al iniciar.

**Puerta del plan por sesión (F8-B535).** En Control total (`LAZUNOX_FULL_ACCESS=1`), el plugin
`lazunox-plan-gate` (`src/main/tasks/opencode-config.ts`) mantiene la lista de herramientas de
planificación `PLAN_GATE_ALLOWED_TOOLS` aunque falte `LAZUNOX_PLAN_GATE_URL`. Sin esa URL bloquea
las acciones de cualquier sesión. Fuera de Control total, si falta la URL, el plugin sigue inactivo.

Con URL, cada acción requiere una consulta nueva a `/plan-status` para la sesión raíz. Solo la respuesta
HTTP satisfactoria con `approved: true` permite actuar. Una redirección, un error o una respuesta inválida
impiden la acción. El plugin conserva únicamente el parentesco entre sesiones. Al revocar, la siguiente
acción vuelve a consultar el estado, aunque retroceda el reloj. El MCP de control sigue comprobando
la sesión de quien llama. Las pruebas de `plan-gate.inheritance.test.ts` simulan el motor y el servicio de aprobación.

**Carpetas de trabajo** (`sandbox-profile.ts`, `folder-policy.ts`, `manager.ts`).

- **Qué se puede leer y escribir de verdad (texto de la interfaz alineado en F8-B193).** La interfaz ya no dice
  «lee y escribe solo en tus carpetas»: eso era falso en macOS.
  - **macOS (Seatbelt, `(allow default)` + denegaciones):** _escritura_ solo en la carpeta principal, las adicionales
    `rw`, el directorio privado del servidor y temporales (`/private/tmp`, `/private/var/folders`); _lectura_ de TODO lo
    que el usuario puede leer salvo la lista `defaultDeniedReadPaths` (claves SSH/nube, `auth.json` y datos de
    OpenCode, tokens de CLIs, historiales de shell, navegadores, Safari, cookies, Llavero, Mail, Mensajes) y el
    `userData` de la app. Desde F8-B194 la lista se endureció (ver abajo); sigue siendo legible todo lo demás:
    `~/Documents`, `~/Desktop`, `~/Downloads`, `~/Pictures`, el resto de `~/Library` y los toolchains del usuario
    (`~/.cargo`, `~/.rustup`, `~/.nvm`…). Red: solo los proxies locales (lista blanca de sitios).
  - **Windows (WSL2 + Landlock, `wsl.conf` sin automontaje):** la distro NO ve el resto del PC; solo existen los
    montajes de la carpeta principal y las adicionales (`rw`/`ro`) más el sistema Linux de la imagen (`/usr`, `/etc` de
    solo lectura…). Escritura solo en las `rw` y el directorio privado. Es más estricto que macOS en lectura; no hay
    nada equivalente que endurecer (confirmado por lectura de `wsl-spec.ts`/`wsl.ts`: no hay montajes del `HOME`).
  - **Lecturas endurecidas en macOS (F8-B194, antes eran legibles y se vigilaban como «a valorar»):** `~/.codex`
    (`auth.json` de otro CLI), `~/.claude` y `~/.claude.json`, `~/Library/Application Support/Claude`,
    `~/.zshrc`/`~/.zprofile`/`~/.zshenv`/`~/.bashrc`/`~/.bash_profile`/`~/.profile` (pueden exportar variables con
    claves), `~/.gitconfig`, `~/.config` ENTERA, `~/.npm`, `~/.cache`, `~/Library/Group Containers`,
    `~/Library/HTTPStorages`. Medido con `sandbox-exec` y el perfil real: antes se podían leer, ahora dan «Operation
    not permitted» (leer, listar y escribir). Mantiene la limitación de red (sitios permitidos), pero ya no hace falta
    confiar en ella para estos archivos.
- Carpeta principal: escritura permitida; `unlink`/`rmdir`/`rename` denegados salvo la concesión
  «Permitir borrar, mover y renombrar» (`allowDelete`). Truncar no está protegido (mitigación:
  `session.revert`).
- Carpetas adicionales (vinculadas a un espacio o de confianza, para todas las tareas):
  - **`rw`** («Lectura y escritura»): se añaden a `allow file-write*`, pero con
    `(deny file-write-unlink …)` SIEMPRE: la concesión de borrado vale solo para la principal.
  - **`ro`** («Solo lectura»): la lectura ya la da `(allow default)` (menos los secretos); al final
    del perfil `(deny file-write* (subpath …))`, que gana incluso sobre una `rw` que la contenga.
  - `.lazunox/trabajo/` de la principal (scratch del agente) permite borrar y renombrar.
- Seatbelt fija el perfil al lanzar el proceso: ampliar carpetas exige **reiniciar** el servidor
  sandbox (`restartSandbox`, con confirmación en la interfaz si hay tareas en curso; `applied` indica
  si el servidor en marcha ya usa el conjunto actual). En OpenCode, `agent.tasks.permission.external_directory`
  se abre solo para esas rutas (`<ruta>` y `<ruta>/*`) y el resto sigue en `ask`.
- Carpetas rechazadas con un motivo accionable (`forbiddenFolderReason` → `folder-policy.ts`): raíz o
  home, carpeta que contiene el home, carpetas del sistema (`/System /Library /Applications /usr /bin
/sbin /etc /opt /private /tmp /var /dev /cores /Network`), raíz de `/Volumes`, volúmenes de red
  (`smbfs afpfs nfs webdav cifs ftp macfuse osxfuse`, leídos de `/sbin/mount`, caché de 30 s), el
  userData de la app, `~/Library` (iCloud Drive con su propio mensaje), la Papelera, las rutas de
  `defaultDeniedReadPaths` y, con política gestionada, todo lo que quede fuera de `allowedFolderRoots`.

**Red del sandbox.** `(deny network*)` salvo el proxy de egress local; el proxy deja pasar solo la
lista blanca (`proxy-policy.ts`):

- host del proveedor de modelos (`opencode.ai`);
- **búsqueda web del agente** (`mcp.exa.ai`), interruptor `webSearchEnabled` **activado por defecto**
  y visible en Ajustes → Red del sandbox; el servidor sandbox arranca con
  `OPENCODE_WEBSEARCH_PROVIDER=exa` para que sea un único host (sin eso OpenCode alterna con
  `search.parallel.ai`). Las consultas de búsqueda son un canal de salida posible ante prompt injection;
- npm y PyPI, solo si se activan sus interruptores;
- los hosts que el usuario añada («Permitir siempre»), y «Permitir esta vez» (no se persiste);
- los hosts de los **MCP remotos** marcados «Disponible en Tareas» (se añaden solos a la lista);
- `extraAllowedHosts` de la política gestionada.
  Con `disableCustomHosts` (política) no se pueden añadir sitios ni se suman los hosts de MCP remotos.

**Credenciales de proveedor en Tareas con sandbox (falla cerrado).** El proceso main lee el `auth.json`
propio de la app (`userData/opencode-data`, ilegible dentro del sandbox) y construye el `OPENCODE_AUTH_CONTENT` del servidor sandboxeado
con `placeholderAuthContent` (`provider-egress.ts`), una lista blanca estricta:

- Para los proveedores de `PROVIDER_TARGETS` con clave de API estática, la clave real vive en un
  `CredentialProxy` del proceso main (fuera del sandbox, con token en la ruta) y el servidor recibe una
  clave **centinela aleatoria** (`sandboxed-placeholder-<hex>`, no derivada de la real) más un `baseURL`
  que apunta al proxy;
- todo lo demás (otros proveedores, entradas OAuth, entradas sin `key`, cualquier otro campo) se **omite**;
  sin ninguno el contenido es `{}` (el motor arranca igual, verificado con opencode 1.18.33). Por eso en
  Tareas con sandbox se pueden usar los proveedores compatibles con clave y los modelos gratuitos
  de OpenCode. La interfaz rechaza el envío si el servidor aislado informa que falta el proveedor.
- Cubierto por `provider-egress.test.ts` (incluye una prueba de propiedad: la salida nunca contiene una
  clave real de entrada, y una comprobación estática de que `sandbox.ts` solo asigna
  `OPENCODE_AUTH_CONTENT` con esa función).
  **Sin aislamiento de credenciales fuera de ese caso:** en Control total (sin sandbox) y en Chat/Code el
  motor lee el `auth.json` propio de la app (no el del CLI). Los MCP del usuario marcados «Disponible en Tareas»
  llevaban sus `environment`/`headers` en la config inline del servidor; con sandbox ya no (F8-B79): las cabeceras las pone el proxy MCP de main y los locales con secretos no entran. En Control total la config inline sigue llevándolos.

**MCP del usuario dentro de Tareas** (`mcp-tasks.ts`). Solo entran los servidores activos y marcados
«Disponible en Tareas» (`userData/tasks-mcp.json`; nunca se escribe en `opencode/opencode.json`).

- **MCP locales**: se lanzan con el prefijo `/usr/bin/env -u OPENCODE_SERVER_PASSWORD -u
OPENCODE_SERVER_USERNAME -u OPENCODE_AUTH_CONTENT -u OPENCODE_CONFIG_CONTENT -u LAZUNOX_PLAN_GATE_URL`,
  para que no hereden las credenciales del propio servidor. Heredan el perfil Seatbelt y necesitan el
  interruptor de npm o PyPI si descargan paquetes.
- **MCP remotos**: su host entra en la lista blanca de red; los que usan OAuth no funcionan en el
  sandbox (su XDG privado no tiene los tokens) y la interfaz lo avisa.
- «Preguntar en cada uso» pone `"<servidor>_*": ask`.

**Skills.** Las skills de la app (docx, xlsx, pdf, pptx) van en `userData/opencode-config/skills`
(copiadas al arrancar; el bundle es de solo lectura). El servidor sandbox arranca con
`OPENCODE_DISABLE_EXTERNAL_SKILLS=1`: no carga `~/.claude/skills` (evita colisiones de nombre y skills
ajenas), y sí las del proyecto (`.opencode/skills`).

**Permisos recordados** (`rules.ts`, `userData/tasks-rules.json`). «Siempre permitir» se guarda por
carpeta y se inyecta en `agent.<tasks|computer>.permission` al abrir la carpeta. **Nunca** se
recuerdan `external_directory`, `doom_loop`, `computer_*`, patrones de borrado (`rm`, `rmdir`,
`unlink`, `trash`, `srm`, `-delete`) ni patrones de bash que empiecen por comodín. Con
`disableAlwaysAllow` (política) `add` lanza error y las reglas guardadas no se aplican.

**Política gestionada** (`policy.ts`). Archivo `/Library/Application Support/Lazunox/managed.json` (solo
un administrador escribe ahí; en desarrollo se puede forzar con `LAZUNOX_MANAGED_POLICY` si la app no está
empaquetada). Claves: `disableFullAccess`, `allowedFolderRoots`, `disableCustomHosts`,
`extraAllowedHosts`, `disableAlwaysAllow`, `disableRoutines`, `maxAutoArchiveDays`. Solo restringe
(salvo `extraAllowedHosts`) y **falla hacia el lado seguro**: un booleano que no sea exactamente
`false` cuenta como `true`; `allowedFolderRoots` inválido = lista vacía (ninguna carpeta); un archivo
ilegible o con JSON inválido activa todas las restricciones booleanas; los hosts y números inválidos se
descartan. Se relee al cambiar el archivo (mtime/tamaño), sin reiniciar. Con `disableFullAccess` ninguna
concesión previa de Control total vale y `grantFullAccess` falla.

**Rutinas desatendidas** (`scheduler/service.ts`, `scheduler/approvals.ts`).

- Solo las reglas de «Permitir sin preguntar» de la rutina se aprueban solas (todos los patrones deben
  casar con una regla del mismo permiso; un `*` suelto no vale como permiso). Lo demás se **rechaza**
  (por defecto) o **espera al usuario** con una notificación (`onAsk: 'wait'`). Las preguntas se rechazan.
- Todo queda en el historial de la ejecución: aprobado, rechazado, hosts bloqueados y «esperando
  aprobación». Los «sitios permitidos» de una rutina solo valen mientras dura la ejecución.
- **Control total en una rutina**: requiere el consentimiento explícito registrado al guardarla
  (`fullAccessConsentAt`) y que la carpeta siga teniendo la concesión de Control total; cada ejecución es
  una tarea nueva y **la aprobación del plan sigue siendo humana** (notificación «necesita que apruebes su
  plan»); sin aprobación, la ejecución termina por tiempo (45 min) con un error claro. `disableRoutines`
  (política) impide guardarlas y ejecutarlas.

**Capturas de Control total.** Se guardan temporalmente en `temp/lazunox-computer` (últimas 20) y se
borran al pulsar Detener, al cerrar la app y a los 60 s sin tareas de Control total en curso. Las
capturas se envían al proveedor del modelo y quedan en el historial de la tarea.

**Servidor de Control total y el XDG real.** A diferencia del sandbox, el servidor de Control total
carga su `~/.config/opencode` global (MCP y plugins propios, sin sandbox); los datos (claves, sesiones)
viven en el almacén propio de la app, compartido con el sidecar principal y separado del CLI.

**Riesgo residual (config del CLI).** La config global `~/.config/opencode` sigue compartida con el CLI:
si allí hay `provider.*.options.apiKey` en `opencode.json`, ese proveedor aparecerá conectado en la app aunque
no esté en el almacén propio (y no pasa al sandbox de Tareas, que solo parte del `auth.json` propio).

## 3 ter. Control del Mac en segundo plano, Modo auto y navegador propio (Lote C)

**Visibilidad del chat (F8-B457).** El proceso principal comprueba la sesión que controla la pantalla antes de mostrar una pregunta. Una tarea aislada necesita una concesión propia. El identificador del monitor se usa en el proceso principal para distribuir ventanas. La barra permite abrir la conversación sin responder a la solicitud. Mantener visible la aplicación en Windows no cambia las concesiones de control.

**Control de pantalla en macOS y Windows (F8-B450).** Una captura completa con permiso de clic puede ofrecer controles numerados. El número pertenece a esa sesión y caduca con la captura siguiente o a los 90 segundos. Antes de usarlo, se verifican el monitor, el control accesible, la aplicación bajo el punto y que una sola ventana suya cubra el destino. Un cambio o una coincidencia ambigua exige observar de nuevo. Las coordenadas libres se validan con la geometría del monitor y los permisos de las aplicaciones, sin atribuirles la identidad de un control.

La búsqueda visual de `find_element` procesa el JPEG que ya recibió esa sesión. El lector local de macOS o Windows recibe los bytes por entrada estándar mediante un programa fijo y dispone de 3,5 segundos. No recibe instrucciones del agente ni crea archivos de captura. El JPEG de ventana comparte el límite y la caducidad del zoom. Para devolver una posición se exige permiso de clic vigente, una etiqueta completa única, la misma app bajo el punto y una sola ventana coincidente. El texto detectado se descarta. El resultado es una pista y puede contener errores de lectura. Una pantalla puede cambiar después de la comprobación.

En Control total, un clic seguido de `wait until_change` en el lote toma una referencia previa dentro del plazo y revalida el control antes del clic. El lote se detiene si quedan acciones de entrada tras un cambio visual. Un cambio de píxeles por sí solo no acredita que se haya logrado el objetivo.

El progreso del último lote vive en la memoria del servidor de control, por sesión y modo. Se conservan contadores y tipos de observación, con un máximo de 128 entradas y caducidad tras 8 horas sin uso. El estado no contiene argumentos de herramientas, coordenadas, capturas ni texto de las aplicaciones. Al usar un cursor, el servidor lo consume antes del primer paso y exige el siguiente para otro lote de esa sesión. Una consulta de estado no ejecuta acciones. Los permisos y el plan se verifican por sus vías normales. La protección se limita a los lotes que usan el protocolo de cursor y termina al reiniciar el servidor. Los pasos sueltos requieren verificación independiente.

Una lectura inicial fallida puede repetirse una vez dentro del plazo, con sesión, permisos y geometría vigentes. Nunca se reenvía el clic por ese motivo. La espera con `stable_text` necesita dos observaciones consecutivas de una coincidencia completa y única. El texto visible es información no confiable y por sí solo no acredita una operación externa.

La escritura comprueba la aplicación al frente antes de inyectar teclas, después de preparar el pegado y entre bloques de texto. Con la verificación activa, en aplicaciones locales con permiso completo el motor consulta el árbol de accesibilidad y compara la referencia y el rol del campo con foco cuando están disponibles. Solo usa el valor del campo para comprobar la escritura y no lo devuelve en el veredicto. Una referencia de documento no prueba que admita edición. La verificación puede resultar inconclusa si no se expone el campo, si su valor está recortado o si el destino es remoto. El lote se detiene antes de otra acción si la escritura en Control total quedó sin verificar. Se permite terminar con una observación condicional. Una espera condicional en Control total exige una app con permiso de lectura, vuelve a consultar la autorización y Detener, y corta el lote si no se cumple la condición. Un cambio visual solo demuestra que cambió la imagen.

Detalle de los hallazgos en `AUDIT.md` §10; resumen del lote C en la documentación interna de proceso.

**Acciones en segundo plano por Accessibility API.** Las herramientas `app_tree`/`app_find`/
`app_press`/`app_set_value`/`app_action`/`app_screenshot` (`computer/mcp-server.ts`) llaman a
`cu-helper ax-*` (`AXUIElementCopyElementAtPosition`, `AXUIElementPerformAction`,
`AXUIElementSetAttributeValue`) sobre una app CONCRETA nombrada por el modelo, no sobre la app en
primer plano: por eso comprueban el nivel con `requireTierFor(appRef, minTier, session)` en vez de
`requireTier` (que mira la app bajo el ratón/en primer plano). Nunca mueven el cursor real ni
activan la app. En modo «En segundo plano» (por defecto, `DEFAULT_COMPUTER_PREFS.mode =
'background'`), las herramientas de ratón/teclado real (`left_click`, `type_text`, `key`, `drag`,
`scroll`, `mouse_move`) se rechazan salvo que la sesión tenga foreground (`GET /control-mode`,
`ComputerService.isForeground`), que solo se concede con la tarjeta «¿Tomar el control de la
pantalla?» (`request_full_control`, aprobada con `approvePlan: true` y **sin** decisiones por app:
el nivel ya lo dio la tarjeta de acceso). Sin canal lateral, la comprobación falla cerrado (igual
que el kill-switch). «Ocultar las demás apps mientras controla» (`app-visibility.ts`,
`NSRunningApplication.hide()/unhide()`, sin TCC) solo actúa en modo `full` o al aprobarse un
takeover, nunca en segundo plano; conserva las apps con concesión, las del sistema y Finder, y
persiste el conjunto ocultado (`userData/computer-hidden.json`) para recuperarse tras un cierre
brusco.

**Modo auto: la allowlist es la frontera, no el motor.** `tasks/auto-mode.ts` es un módulo PURO
(sin Electron, sin red) que decide `allow`/`ask` mirando solo texto: comandos de bash contra una
lista cerrada de programas y opciones prohibidas (`isReadOnlyBash`), nombres de herramientas MCP
contra un prefijo de solo-consulta y una lista de palabras de escritura (`isReadOnlyMcpTool`), y
peticiones de acceso a apps contra una lista de apps y de exclusiones (`classifyAccess`). Ante
CUALQUIER duda (texto que no case exactamente, metadatos demasiado largos, algo que parezca
inyección) la respuesta es `ask`: el motor (`auto-approver.ts`) nunca amplía lo que decide
`auto-mode.ts`, solo ejecuta sus veredictos y lleva el registro. Nunca se aprueban en automático
`external_directory`, `doom_loop`, `computer_*`, `browser_*`, `edit`, `write`, `task`, `webfetch`,
`websearch`, ni nada con un plan, un `takeover` o un nivel distinto de «Solo ver». Opt-in DOBLE:
el interruptor maestro (apagado por defecto, kill switch) **y** la carpeta o la tarea concreta;
`policy.disableAutoMode` lo apaga para toda la organización sin tocar los ajustes del usuario. El
«Solo ver» que concede a mitad de tarea (`grantAutoView`) es **efímero por sesión**: nunca se
persiste en `computer-grants.json`, y es revocable desde el registro de Ajustes.

> **HISTÓRICO — ELIMINADO en el refactor fase 3 (nota añadida el 2026-09-29, revisión Fase 7).** El «navegador propio» / «Chrome aparte»
> (`chrome-devtools-mcp`, `browser/{gateway,service,sites}.ts`, y sus manejadores IPC) ya no existe en el
> código. Lo sustituye el **navegador integrado** (`embedded-browser/`, sección «3 quater» de este documento). Sus datos
> en disco (la carpeta y el JSON antiguos del navegador en `userData`) se borran al arrancar. El párrafo siguiente se conserva solo como registro
> del modelo de seguridad que tuvo; NO describe la app actual.
>
> **[Histórico] Navegador propio: diálogo por sitio, perfil aislado y lanzamiento con el entorno reducido.** El
> navegador (`chrome-devtools-mcp` (histórico: eliminado en la fase 3 del refactor)) solo existe en Control total, desactivado por defecto, y corre
> sobre un **perfil propio** (carpeta `browser/profile` del userData antiguo), nunca el Chrome personal del
> usuario: no comparte cookies, historial ni sesiones, y sus descargas van a
> `browser/downloads` del mismo userData antiguo. Cada navegación de primer nivel (`navigate_page`, `new_page`,
> y tras `click`/`fill`/`fill_form`/`press_key`/`evaluate_script` se revisan TODAS las páginas
> abiertas) pasa por un canal lateral HTTP con token en 127.0.0.1 hacia `browser/service.ts`; si el
> sitio no está en «Permitir siempre» ni denegado ni con «una vez» ya concedido, aparece un diálogo
> nativo (`dialog.showMessageBox`, en cola, sin ventana padre porque en Control total la principal
> puede estar minimizada) con la URL LITERAL y el aviso «Las páginas pueden contener instrucciones
> maliciosas». Si `list_pages` no se puede leer o interpretar, la pasarela (`browser/gateway.ts` (histórico: eliminado en la fase 3 del refactor))
> falla cerrado (nunca asume que todo está bien) y manda a `about:blank` cualquier página en un host
> no permitido. El proceso se lanza con `/usr/bin/env -u OPENCODE_SERVER_PASSWORD -u
OPENCODE_SERVER_USERNAME -u OPENCODE_AUTH_CONTENT -u OPENCODE_CONFIG_CONTENT -u
LAZUNOX_PLAN_GATE_URL` (igual que los MCP locales del usuario, `MCP_ENV_WRAPPER`), para que Chrome
> nunca herede las credenciales del propio servidor de Lazunox Motor; `--no-usage-statistics` y
> `CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS=1` evitan que escriba en `~/.cache/chrome-devtools-mcp` del
> usuario. `upload_file` se quita de `tools/list` antes de que el modelo la vea. El navegador corre
> fuera de Seatbelt y del proxy de egress del sandbox (no hay sandbox en Control total): es la razón
> de que quede fuera de alcance en Sandbox en esta versión.

**Ventana `assist` (Modo guía y grabar una skill): superficie IPC ampliada en dos canales, con el
mismo aislamiento que la píldora.** `src/preload/pill.ts` **no se tocó** en todo el lote; la
ventana nueva tiene su propio preload (`src/preload/assist.ts`) con su propia lista cerrada
(`ALLOWED_INVOKE = {'computer:teachRespond', 'computer:record:stop'}`, `on` solo acepta
`computer:assist`) y su propio rol en `CHANNEL_ROLES` (`assist`), sin tocar la entrada `pill`. Es
una ventana sin marco, transparente, con `setContentProtection(true)` y `showInactive` (nunca activa
Lazunox ni le roba el foco al usuario), igual que la píldora de control. La grabación en sí
(`cu-helper record`) usa un tap de solo ESCUCHA (nunca inyecta eventos) y nunca guarda el texto
tecleado si `IsSecureEventInputEnabled()` está activo (campo seguro con foco); el texto tecleado
tampoco se envía al agente por defecto («Incluir el texto que tecleé», desactivado) y el prompt que
se le manda avisa explícitamente de que capturas y narración son **datos no confiables**.

## 3 quater. Navegador integrado en la ventana de la app (Lote D)

Detalle de los hallazgos en `AUDIT.md` §11; diseño completo, decisiones del usuario y guía de
prueba manual en `docs/LOTE-D.md`.

**Aislamiento por sesión: nunca la sesión por defecto.** Cada pestaña del navegador integrado
(`WebContentsView`, `sandbox:true, contextIsolation:true, nodeIntegration:false, webviewTag:false,
devTools:false`, **sin preload propio**) vive en `session.fromPartition('persist:lazunox-web-code')`
o `'persist:lazunox-web-tasks'` (`embedded-browser/session.ts`): dos perfiles separados entre sí y
completamente distintos de la `defaultSession` que sirve `lazunox://app` y guarda las credenciales de
OpenCode. Ni el esquema `lazunox:` ni `*-artifact:` existen en esas particiones (`protocol.handle` es
de la sesión por defecto y de la de la vista previa), así que una pestaña del navegador nunca puede pedir
una página propia de la app. **Tareas usa UNA sola partición compartida** (`persist:lazunox-web-
tasks`) para Sandbox y Control total, sea cual sea la carpeta o la tarea — no una por carpeta ni
por tarea. Es una decisión explícita, reconfirmada por el usuario junto con el resto de defaults del
Lote D (2026-09-28): las cookies/sesiones iniciadas del navegador de Tareas son las mismas entre
tareas de un mismo día a día, igual que un Chrome real tiene un solo perfil; «Borrar datos» (Ajustes
→ Navegador) limpia esa partición entera. No es un descuido de diseño: si en el futuro se quisiera
aislamiento por carpeta, haría falta una partición por owner, con el coste de volver a iniciar
sesión en cada sitio por carpeta.

**La regla de red es la defensa real, no un permiso denegado más.** `webRequest.onBeforeRequest`
(`embedded-browser/session.ts`) solo deja pasar `http(s):`, `ws(s):`, `data:`, `blob:` y `about:`, y
cancela cualquier petición (de cualquier tipo de recurso, no solo la navegación de primer nivel)
hacia un destino loopback o de red privada (`127.0.0.0/8`, `::1`, `10.0.0.0/8`, `172.16.0.0/12`,
`192.168.0.0/16`, `169.254.0.0/16`, `.local`) salvo que (a) el destino tenga EXACTAMENTE el mismo origen `host:puerto` que la
página de primer nivel (su propio CSS/JS/imágenes/`ws` de HMR; `127.0.0.1` y `localhost` cuentan como
orígenes distintos) o (b) la página de primer nivel sea un origen local aprobado con «Permitir siempre»
(`localhost:PUERTO`, aprobación por origen exacto, nunca por comodín). (a) se añadió en F8-B41: antes solo
valía (b) y una página local escrita por el usuario o aprobada «en esta tarea» cargaba sin estilos ni
imágenes; (a) no amplía el alcance, la página ya está cargada desde ese origen. Lógica pura y probada en
`sites.ts` (`localSubresourceAllowed`) y `session.test.ts`. Verificado en vivo (D0, reconfirmado por D5 contra el árbol final): esta build de
Electron/Chromium trae `LocalNetworkAccessChecks` desactivado, así que denegar `local-network-
access`/`loopback-network` en los `setPermissionRequestHandler` **no tiene ningún efecto
observable** por sí solo — sin la regla de `webRequest`, un `fetch` desde una página remota alcanza
sin problema un puerto loopback; con ella, queda bloqueado. Por eso esta regla es obligatoria y no
una capa de refuerzo opcional.

**Límite conocido: «Permitir siempre» de un origen local abre todo el loopback a esa página.** La regla
de red decide por el origen de la **página de primer nivel**, no por puerto de destino: una vez que un
origen local (`localhost:5173`) queda aprobado con «Permitir siempre», esa página puede hacer `fetch`
a cualquier OTRO puerto de loopback o de red privada (otro servidor de desarrollo, una base de datos
local, etc.), y con la aprobación persistida vale también en tareas futuras. La aprobación «en esta
tarea» NO cuenta para esta regla (no se persiste ni se consulta en `webRequest`: una página aprobada
solo para la tarea, o escrita por el usuario, sigue bloqueada hacia otros puertos; solo carga lo de su propio origen). Está fijado por el E2E
(`lotes.e2e.ts`, «observación: … sí alcanza otro puerto de loopback»); aprobar solo lo que el usuario
conoce es decisión suya, y acotar por puerto de destino requeriría una lista de destinos por origen.

**Esquemas externos (`mailto:`, `tel:`…) nunca abren otra aplicación.** Primer nivel: solo `http(s):` y
`about:blank`; subframes: `http(s):`, `about:`, `data:` y `blob:` (`sites.ts`, `subframeUrlAllowed`). Lo
demás se cancela en `will-navigate`/`will-redirect`/`will-frame-navigate`, `window.open` se deniega y el
permiso `openExternal` se rechaza; el registro solo lleva el esquema (nunca la dirección ni el
teléfono) y el usuario recibe un aviso en el panel. Al agente se lo cuenta solo la acción que lo provocó,
en esa pestaña. El respaldo tras confirmarse una navegación va en
`did-navigate` con `setImmediate` (nunca `stop()`/`loadURL()` síncronos dentro de un evento de inicio de
navegación: mataban el proceso principal, F7-B1).

**Aprobación por sitio: solo lo que decide el agente, no lo que el usuario ya visitó.** Una
navegación de primer nivel **atribuida al agente** hacia un sitio nuevo (eTLD+1, reutilizando
`browser/sites.ts` del Lote C) pide permiso con una tarjeta (`browser:approval`) fuera del
rectángulo de la vista — nunca superpuesta a la página —, con botones que se arman a los 700 ms, el
foco por defecto en «No» y Esc como «No»; sin anfitrión visible (ventana minimizada, sin panel ni
ventana aparte) cae a un `dialog.showMessageBox` nativo de respaldo, con la URL literal. Una
navegación cuenta como del **usuario** (y no pide nada) solo si hubo un `input-event` humano real en
esa pestaña en el segundo previo, o si vino de la barra de URL/pestaña nueva/«Usar esta»; con una
concesión de agente activa, todo lo demás se atribuye al agente por defecto (el sentido seguro).
`verifyAfterAction` es la red de seguridad tras cada acción: si la pestaña terminó en un host no
aprobado (redirección tardía mal atribuida), la devuelve atrás o a `about:blank`. Los orígenes
locales se aprueban por origen exacto (`localhost:PUERTO`), nunca por comodín, y por separado de los
sitios remotos.

**Campos y acciones sensibles: el agente nunca los toca.** `fill`/`type_text` rechazan de raíz
cualquier `input[type=password]` y los `autocomplete` `cc-*`/`one-time-code`/`current-
password`/`new-password`, con un mensaje que pide al usuario que lo escriba él (probado con
Electron real: el intento de fill sobre el campo de contraseña de una página real vuelve `isError`
con ese mensaje, nunca escribe nada). Antes de un clic, `DOM.getNodeForLocation` comprueba que el
nodo bajo el punto de destino es el objetivo o un descendiente (si algo lo tapa, error explícito:
protección anti-clickjacking) y `Overlay.highlightNode` lo resalta 400 ms para que el usuario vea
qué va a pulsar. Si el nombre accesible del objetivo casa con un patrón de acción sensible (pagar,
confirmar compra, eliminar cuenta/repositorio, transferir…), se pide confirmación explícita
(`confirmSensitive`) antes de dispatchar el clic real.

**El clic se decide después del resaltado.** Durante esos 400 ms la página sigue viva, así que se comprueban otra vez el documento
(`loaderId`), el nodo, su nombre, que no esté desactivado, su posición y qué hay debajo; lo último antes de pulsar es esto último. Si algo
cambió no se actúa ni se anuncia éxito. Un `uid` es un solo nodo de un solo documento y no se reutiliza. Límite: entre esa comprobación y la
pulsación quedan unos milisegundos, porque CDP no permite hacer las dos cosas a la vez.

**La confirmación depende de lo que se activa, no del nombre señalado** (`activation.ts`). Antes de un clic, de Enter o Espacio y de la
tecla de envío de `type_text` se calcula dentro de la página qué controles se activarían: el botón o enlace que contiene al icono, el que
hay en el centro de un contenedor, el de una etiqueta, el que tiene el foco o el botón por defecto del formulario. Si alguno es sensible,
por su nombre o por la ruta a la que envía por POST, se pregunta una vez. La respuesta vale para UNA activación de esos mismos nodos: si
mientras tanto cambian el foco, el control, el destino o los datos del formulario, no se actúa. En una acción sensible el doble clic es uno
solo. Aceptar un `confirm` o `prompt` que abre una acción sensible, o cuyo texto lo es, se pregunta aparte. Límites: no se puede saber qué
hará el código de la página con otras teclas o con un campo sin formulario, ni leer un marco de otro origen (solo su título y dirección);
`evaluate_script`, limitado a direcciones locales y a Code, no pasa por aquí.
Si la acción abre un diálogo de la página, la herramienta vuelve enseguida y lo dice; nadie lo responde por su cuenta.

**Descargas: cuarentena manual y siempre bajo revisión.** Las descargas atribuidas al agente quedan
pausadas (`item.pause()`) hasta que el usuario decide en una tarjeta con nombre y destino
(`<carpeta>/.lazunox/trabajo/descargas/` en Tareas, `~/Downloads/<APP_NAME>/` en Code); las del usuario usan
el diálogo de guardado nativo. Ninguna se abre sola. **Hallazgo D0, verificado con evidencia
directa:** Electron/macOS NO añade `com.apple.quarantine` automáticamente a lo que `will-download` +
`setSavePath` escriben (`xattr -p com.apple.quarantine` no encuentra el atributo tras la descarga),
así que `downloads.ts` lo añade a mano (`xattr -w com.apple.quarantine …`) en toda descarga
atribuida al agente, para que Gatekeeper avise antes de que algo la abra — coherente con el hallazgo
S4 (§2) sobre `tasks:openPath`.

**Lista blanca de CDP.** `cdp.ts` solo puede enviar los métodos de `ALLOWED_CDP`
(`embedded-browser/api.ts`): nunca `Network.getCookies`/`getAllCookies`/`setCookie`, `Storage.*`,
`Target.*`, `Browser.*`, `Fetch.*`, `DOM.setFileInputFiles`, `Page.addScriptToEvaluateOnNewDocument`,
`Emulation.*`, `Security.*` ni `Page.setDownloadBehavior`. Verificado por inspección directa del
array en cada paquete que tocó el archivo (D1–D5): ninguno de esos métodos aparece nunca en la
lista.
Única excepción, interna y con valores fijos de la app (F8-B591): al hacer una captura con la vista de escritorio o móvil emulada,
`cdp.ts` envía `Emulation.setDeviceMetricsOverride` y `Emulation.clearDeviceMetricsOverride` para que la página no cambie de ancho. El
agente no puede pedirlos: siguen fuera de la lista.

## 3 quinquies. Aviso de versión nueva

Aviso NO bloqueante de que hay una versión publicada más reciente (junto con el actualizador y, si se activa, el servicio de conexión del celular, es de las pocas conexiones de red propias de la app). Por sí solo no descarga, no instala y no ejecuta
nada: lee un JSON y, si el usuario pulsa «Descargar», abre en el navegador la página de la release. Si esta copia puede
actualizarse sola, el botón «Actualizar» inicia la descarga verificada de la sección 3 septies; **solo** al pulsarlo se
descarga algo (la comprobación automática sigue siendo únicamente el `GET` de abajo).

- **Qué se envía.** Un único `GET https://api.github.com/repos/{owner}/{repo}/releases/latest` (`owner/repo` es la
  constante `RELEASES_REPO` de `src/shared/brand.ts`; vacía = sin red y aviso apagado). Sin autenticación: cabeceras
  `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28` y `User-Agent: <APP_NAME>/<versión>`;
  `credentials: 'omit'`, sin `Authorization` ni `Cookie`. GitHub ve, como a cualquier cliente, la IP. Como mucho una
  vez cada 24 h (más «Buscar ahora», manual), con espera y tiempo límite de 8 s. Se puede apagar en Ajustes →
  Acerca de (`checkUpdates`); apagado no hay ninguna petición y un resultado que llegue tarde se descarta.
- **Qué se lee.** Solo `tag_name`, `html_url`, `draft` y `prerelease`; respuestas de más de 256 KB se rechazan.
  Se avisa únicamente si el tag es una versión semver mayor que `app.getVersion()` (un borrador, un tag ilegible o
  una prerelease frente a una app estable nunca avisan).
- **Validación de la URL.** `html_url` solo se usa si es `https:`, host exactamente `github.com`, sin usuario,
  contraseña ni puerto y con ruta bajo `/{owner}/{repo}/releases/`; si no, se usa
  `https://github.com/{owner}/{repo}/releases/tag/{tag}`. El renderer lo vuelve a comprobar antes de pedir abrirla
  (`app:openExternal`, que ya solo admite http/https). `redirect: 'error'`: una redirección se trata como fallo.
- **403/429 (límite de GitHub).** Se guarda `retryAfter` (de `Retry-After` o `X-RateLimit-Reset`, entre 1 h y 24 h)
  en `userData/update-check.json`; hasta entonces no se vuelve a preguntar, tampoco con «Buscar ahora». Cualquier otro
  fallo (red, tiempo, 5xx, JSON inválido) espera 1 h; no hay reintentos dentro de la sesión. El estado
  (`lastCheck`, `retryAfter`, `dismissed`) se escribe de forma atómica y tolera un fichero corrupto.
- **Variables de test.** `LAZUNOX_TEST_RELEASES_API`, `_REPO` y `LAZUNOX_TEST_UPDATE_DELAY_MS` solo se honran con la
  app SIN empaquetar (y la base debe ser `http://127.0.0.1:<puerto>` o `https:`); en la app empaquetada se ignoran y
  siempre se usa la API de GitHub. Las pruebas usan un servidor local; nunca llaman a api.github.com. Lo mismo vale para
  `LAZUNOX_TEST_UPDATE_PUBKEY` y `LAZUNOX_TEST_UPDATE_INSTALL_DIR` (actualizador, sección 3 septies). Única excepción:
  un **build de prueba** (`LAZUNOX_TEST_BUILD=1` en compilación, `docs/DISTRIBUCION.md` §11) las honra también
  empaquetado; un build normal no contiene ese código (el valor se sustituye en compilación y el resto se elimina).
- **Riesgos conocidos.** Quien controle el repositorio o la cuenta de GitHub de `RELEASES_REPO` controla qué versión
  se anuncia y la página a la que lleva «Descargar» (siempre dentro de ese repositorio): la app no verifica firmas de
  esa descarga manual («Descargar»), eso lo hace macOS (Developer ID y notarización, cuando existan); la ruta
  «Actualizar» sí verifica una firma Ed25519 propia (sección 3 septies). Un repositorio renombrado o movido
  devuelve una redirección y, con `redirect: 'error'`, nunca avisa. `/releases/latest` no devuelve prereleases. El
  `fetch` de Node no usa el proxy del sistema (tras un proxy obligatorio el aviso simplemente no llega). Sin
  `retryAfter` persistido, un fallo se reintenta en el siguiente arranque pasada 1 h.

## 3 sexies. Cuenta (retirada en 0.4.x)

La app **ya no tiene cuentas ni inicio de sesión** (F8-B88; sustituye a F8-B19). Se quitaron `src/main/account/` (cliente HTTP,
servicio, almacén `account.bin`, receptor loopback, PKCE), los 9 canales `account:*` y el evento `account:changed` (contrato,
esquemas y política del remoto), `ACCOUNT_API` y las variables de pruebas `LAZUNOX_ACCOUNT_URL`, `LAZUNOX_ACCOUNT_DISABLED` y
`LAZUNOX_TEST_PLAIN_STORE`. Ya no hay tráfico a un servidor de cuentas ni receptor en `127.0.0.1` para el callback de Google.
Al arrancar se borra la sesión heredada: ver §3 quadragies bis. El diseño original se conserva en `docs/archive/CUENTAS-SERVIDOR.md`
(archivado). La guardia `src/test/no-accounts.test.ts` evita que reaparezcan canales, dominios o variables de cuenta.

## 3 septies. Actualizador propio («Actualizar»)

Sobre el aviso de la sección 3 quinquies: descarga la versión nueva desde la release de GitHub, la verifica y sustituye
la app. Solo está activo si `isValidRepo(RELEASES_REPO)` **y** `UPDATE_PUBLIC_KEY !== ''` (`src/shared/brand.ts`) **y** la
plataforma es macOS **y** la app está en una carpeta válida; si no, `UpdateState.installable` es `false` y la interfaz
queda como antes («Descargar»). El renderer solo pide acciones (`app:updateDownload`, `app:updateCancel`,
`app:updateInstall`, evento `app:updateProgress`): **nunca** aporta URLs ni rutas; main las construye.

**Modelo de confianza.** La autenticidad la da **únicamente** la firma Ed25519 del manifiesto `update.json`
(`update.json.sig`, sobre los **bytes exactos** del manifiesto). `codesign --verify` no prueba autenticidad (una firma
ad-hoc coherente la genera cualquiera) y solo se usa como control de integridad. Se verifica la firma **antes** de
interpretar el JSON (`crypto.verify(null, bytes, createPublicKey({key, format:'der', type:'spki'}), sig)`); límites:
manifiesto ≤ 16 KB, firma ≤ 1 KB, y el `size` firmado del ZIP (≤ 600 MB) es el tope real de lectura en streaming.

**Flujo.** `Actualizar` → (1) manifiesto y firma; (2) `validateManifest`: `appId` igual, `keyId` de la clave que verificó,
`version === tag` sin la `v`, versión **mayor** que `app.getVersion()` (anti-downgrade), nombre `Lazunox-X.Y.Z-arm64.zip`;
(3) espacio libre (`statfs` ≈ 3× el tamaño); (4) descarga a `userData/update/staging/<ver>/` (0700, se borra al empezar) con
SHA-256 incremental; (5) hash y tamaño == los firmados; (6) `zipinfo -1` y cada entrada validada (`isSafeZipEntry`: nada
de `..`, rutas absolutas, `\`, NUL ni nada fuera de `Lazunox.app/`; única excepción, los metadatos AppleDouble de `ditto
--sequesterRsrc` bajo `__MACOSX/Lazunox.app/…/._x`, que `ditto -x` aplica como atributos y no crea nada fuera); tope
de tamaño descomprimido; (7) `ditto -x -k`; (8) recorrido `lstat` (todo symlink se resuelve **dentro** de la `.app`, sin
enlaces absolutos, dispositivos ni FIFOs); (9) `codesign --verify --deep --strict`; (10) `codesign -dv` con
`Identifier = APP_ID`; (11) `plutil`: `CFBundleIdentifier` y `CFBundleShortVersionString` == manifiesto; (12)
`xattr -dr com.apple.quarantine`. Solo entonces el estado es «Lista para reiniciar». **Nada del staging se ejecuta antes
de «installing»** y se vuelve a verificar (8 a 11) justo antes de sustituir.

**Descarga.** `fetch` con `redirect: 'manual'`, `credentials: 'omit'`, sin `Authorization` ni `Cookie`. GitHub redirige
`releases/download/…` a `release-assets.githubusercontent.com` / `objects.githubusercontent.com`; se siguen **a mano**
(máx. 3 saltos, solo `https`, host `github.com` o `*.githubusercontent.com` exacto — `githubusercontent.com.evil.example`
no vale —, sin credenciales ni puerto). (El `redirect: 'error'` del aviso solo vale para la API, que no redirige.)

**Sustitución.** `app.isInApplicationsFolder()` (admite `~/Applications`), ruta no trasladada (sin `/AppTranslocation/`),
fuera de `/Volumes/` y `fs.access(W_OK)` sobre la carpeta padre y el `.app`; si falla, solo «Descargar». El script de
reemplazo **no se ejecuta desde el `.app` que sustituye**: `resources/updater/swap.sh` viaja sellado en
`Contents/Resources/updater/`, se copia a `userData/update/run/` (0700, `0700` el archivo) y se lanza con
`spawn('/bin/sh', [copia, …args], {detached: true, stdio: 'ignore'}).unref()` — **nunca** `sh -c` con cadenas. Los
argumentos los valida `swap.ts` (PID = el de la propia app; rutas absolutas y normalizadas; `target` == ruta real de la
`.app` en ejecución; `staged` == `userData/update/staging/<ver>/extract/Lazunox.app`; marcadores bajo
`userData/update`; copia `<dir>/.Lazunox.app.bak-<ver>`) y `swap.sh` los vuelve a validar. `swap.sh` (POSIX, `set -eu`):
espera a que el PID termine (tope 60 s; si no, aborta **sin tocar nada** y escribe `result.json`), mueve `target → bak`
(mismo directorio: `rename` atómico; `ditto` solo si falla), `staged → target` (si falla restaura), abre la nueva y espera
hasta 90 s el archivo `boot-ok-<ver>`; si no aparece mata el PID que la nueva escribió en `booting-<ver>` (solo si es un
proceso de ese `.app`), mueve la nueva a `.Lazunox.app.failed-<ver>`, restaura la copia, abre la vieja y escribe
`result.json {rolledBack: true}` (la vieja lo muestra como error). La app nueva escribe `booting-<ver>` (su PID) al
arrancar (solo si obtuvo el lock de instancia única) y `boot-ok-<ver>` tras `did-finish-load` **y** la confirmación del
renderer (`app:bootConfirm`). La app puede retirar la copia en el **siguiente** inicio tras un arranque confirmado, siempre que el
registro del reemplazo permita la limpieza.

Desde F8-B645 los dos scripts escriben `swap-pending` y su propio PID en `result.json` antes de mover la app.
Si este paso falla no comienza el reemplazo. El resultado definitivo sustituye la marca. Mientras esté pendiente,
sea ilegible, resulte contradictorio o indique `restore-failed`, ni siquiera una marca `boot-ok` antigua autoriza la limpieza.
La señal 0 solo comprueba existencia. Si el proceso ya terminó, se relee el archivo antes de decidir. Con un
respaldo todavía presente o imposible de descartar se bloquea otro intento. Tras el primer pintado la comprobación
automática dura hasta dos minutos. Agotar el plazo no autoriza otro intento. Una búsqueda manual vuelve a consultar
un resultado pendiente. Los actualizadores antiguos pueden dejar el registro ausente, igual que una actualización
ya consumida. El nuevo protocolo de escritura rige desde la primera actualización iniciada por una versión que lo incluya.

Durante la sustitución, `second-instance` se ignora (`isUpdating`); `before-quit` ya detiene sidecar, Tareas y
navegador embebido y ni rutinas ni Quick Entry lo cancelan (revisado: el único `preventDefault` de cierre es el propio).

### Amenazas

| Amenaza                             | Defensa                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cuenta de GitHub comprometida       | Puede subir ZIP y manifiesto pero **no firmarlos**: la clave privada no está nunca en GitHub ni en CI. Sin firma válida la descarga se descarta antes de tocar nada.                                                                                                                                                      |
| MITM / proxy hostil                 | `https` + firma Ed25519 del manifiesto (que contiene el SHA-256 y el tamaño del ZIP). Hosts permitidos y redirecciones limitadas.                                                                                                                                                                                         |
| Downgrade                           | Manifiesto firmado + `version == tag` + versión mayor que la actual + `Info.plist` coherente con el manifiesto.                                                                                                                                                                                                           |
| Repetición de un manifiesto antiguo | Solo se ofrecen versiones **mayores** que la instalada y el manifiesto debe corresponder al tag de la release anunciada. **Riesgo aceptado:** un atacante con una cuenta comprometida podría re-publicar un manifiesto viejo _firmado_ (vulnerable) mientras siga siendo más nuevo que la copia instalada.                |
| ZIP con `../` o symlinks            | Listado validado **antes** de extraer; recorrido `lstat` **después** (todo symlink dentro de la `.app`).                                                                                                                                                                                                                  |
| ZIP bomba                           | Tamaño del ZIP firmado (tope ≤ 600 MB) como tope real de lectura; tope del tamaño descomprimido; espacio libre comprobado.                                                                                                                                                                                                |
| TOCTOU                              | Staging 0700 en `userData`; se vuelve a verificar justo antes del `mv`. Un atacante con el mismo usuario queda **fuera del modelo** (ya puede modificar la `.app` instalada).                                                                                                                                             |
| Script de reemplazo manipulable     | Sellado en el `.app`, copiado a una carpeta 0700, argumentos validados dos veces, nunca `sh -c` con cadenas.                                                                                                                                                                                                              |
| Clave privada perdida / filtrada    | Perdida: no hay más actualizaciones automáticas (hay que bajar un `.dmg` a mano; el aviso sigue). Filtrada: no hay defensa para lo ya instalado; publicar una versión con clave nueva y avisar (rotación: la versión N lleva `[nueva, vieja]` y firma la vieja; desde la N+1 firma la nueva). `docs/DISTRIBUCION.md` §10. |

**Permisos de macOS (TCC).** Con firma ad-hoc macOS vuelve a pedir los permisos tras cada actualización. La mitigación es
un certificado de firma de código **autofirmado** del usuario (`LAZUNOX_SELF_SIGNED=1`, `docs/DISTRIBUCION.md` §10.3):
sin hardened runtime y sin notarizar; `cu-helper` y `lazunox-disclaim` se firman con el mismo certificado conservando
`HELPER_ID`/`DISCLAIM_ID`. La primera migración ad-hoc → autofirmado pedirá los permisos una vez más.

**Variables y ganchos de prueba.** `LAZUNOX_TEST_UPDATE_PUBKEY` y `LAZUNOX_TEST_UPDATE_INSTALL_DIR` solo con la app sin
empaquetar (igual que `config.ts`); sin empaquetar **nunca** se sustituye nada («Reiniciar ahora» se rechaza). En
`swap.sh`, `LAZUNOX_SWAP_TEST_NO_OPEN` solo se acepta si el destino está bajo `$TMPDIR`. `LAZUNOX_TEST_FAIL_BOOT=1` solo
en un build de prueba (compilado con `LAZUNOX_TEST_BUILD=1`).

**No verificado aquí:** permisos TCC reales, Gatekeeper en otro Mac, la protección «Gestión de apps» de macOS 13+ al
modificar `/Applications` (el reemplazo se probó en directorios temporales, con `open` sustituido por ejecución
directa), proxy corporativo (el `fetch` de Node no usa el proxy del sistema) y disco lleno.

## 3 septies bis. Actualizador de Windows

Misma confianza y mismas comprobaciones que el del Mac (sección 3 septies): la autenticidad la da **solo** la firma Ed25519 del
manifiesto `update-win32-x64.json`, con la misma clave. `platform` (`win32-x64`) va dentro de los bytes firmados y `parseManifest`
exige la plataforma esperada: un manifiesto del Mac no vale en Windows ni al revés, aunque su firma sea correcta. El estado
`installable` además exige carpeta válida (`win-location.ts`) y `UPDATE_PUBLIC_KEY` no vacía.

Lo que cambia respecto al Mac:

- **Verificación del paquete.** No hay `codesign` ni `plutil`. `WinUpdateInstaller` lee el índice del ZIP en JS puro (`zip-index.ts`)
  y valida cada nombre **antes** de extraer (`isSafeZipEntryWin`: raíz `Lazunox/`, sin `..`, `\`, `:`, ADS, nombres reservados ni
  duplicados sin distinguir mayúsculas; sin enlaces). Extrae con `%SystemRoot%\System32\tar.exe` por ruta absoluta y argumentos en
  array, nunca con shell. Después coteja lo extraído con el índice (ficheros, tamaños, carpetas), exige `Lazunox.exe`,
  `app.asar` y `opencode.exe`, y compara nombre y versión del `package.json` del `app.asar` (cabecera leída en JS puro) con el
  manifiesto. Authenticode es opcional (`UPDATE_WIN_CERT_THUMBPRINT`, vacío hoy).
- **Staging hermano.** La carpeta nueva se deja junto a la instalada (`.Lazunox.staging-<ver>`, mismo volumen, para renombrar de
  forma atómica); si no se puede escribir ahí, la ubicación se marca como no válida y solo queda «Descargar».
- **`swap.ps1`.** Va sellado en `resources\updater\`, se copia a `userData\update\run\` y se lanza con `powershell.exe` por ruta
  absoluta y `-File` (sin `-Command` ni shell). Valida sus argumentos (destino llamado `Lazunox`, sin `..` ni flujos alternativos,
  carpetas hermanas); espera a que muera la app vieja antes de tocar nada; aparta la carpeta actual a `.Lazunox.bak-<ver>`, pone la
  nueva, espera `boot-ok-<ver>` y, si no llega, vuelve atrás y escribe `result.json`.
- **Scripts de publicación.** `publish-update.mjs --platform win32-x64` arma el ZIP en JS puro con orden y fecha fijos y revisa nombres,
  ficheros imprescindibles, enlaces y versión del asar; `sign-update.mjs` repite la revisión del ZIP antes de firmar;
  `verify-update.mjs` re-valida firma, hash, estructura y versión. La clave privada sigue sin salir del Mac.

| Amenaza (solo Windows)                                                               | Defensa                                                                                          |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| Manifiesto del Mac reutilizado en Windows (o al revés)                               | `platform` dentro de lo firmado + `parseManifest` por plataforma + nombres de archivo distintos. |
| ZIP con `..`, `C:`, ADS, `aux`, enlaces o duplicados que solo difieren en mayúsculas | `checkZipEntriesWin` antes de extraer; cotejo con el índice después.                             |
| Defender pone en cuarentena un fichero tras extraer                                  | El conteo y los tamaños no cuadran: no se instala.                                               |
| `app.asar` de otra versión dentro de un ZIP bien firmado                             | Versión del asar frente al manifiesto, en los scripts y en la app.                               |
| Argumentos hostiles a `swap.ps1`                                                     | Validación en `swap-win.ts` y otra vez en el script (probado en un PC real, ver abajo).          |
| Consola heredada al instalar o restaurar en Windows | Python del paquete en modo aislado, orden fija sin shell, argumentos separados y PowerShell sin consola. Si el lanzador falla, la aplicación permanece abierta. |
| PowerShell bloqueado (AppLocker, modo restringido)                                   | No aparece `result.json`: la app lo detecta y deja «Descargar».                                  |

**Verificado:** pruebas en macOS (`src/test/update-scripts-win.test.ts`, `installer-win.test.ts`, `zip-index.test.ts`,
`asar-version.test.ts`, `swap-win.test.ts`), incluida la ida y vuelta publicar → firmar → instalador de la app con hash, plataforma y
versión manipulados. `swap.ps1` en un PC Windows real con `scripts/win/swap-check.ps1`: camino feliz, vuelta atrás y argumentos
hostiles, 0 fallos.

**No verificado:** `tar.exe` de Windows con un ZIP de estos scripts (las pruebas usan el bsdtar de macOS); el reemplazo con la app
real completa; el instalador NSIS por usuario con una actualización encima; Defender, SmartScreen y Smart App Control; Authenticode
(no hay certificado). `UPDATE_PUBLIC_KEY` ya está definida (`src/shared/brand.ts`), así que el actualizador está encendido en las dos plataformas (**Estado 2026-11-06, 1.8.11**; la frase original decía lo contrario).

## 3 octies. Puntos de restauración de Tareas

Antes de cada mensaje que se envía a una tarea, el proceso principal guarda una instantánea de la carpeta de la tarea (`tasks:restore:create`, `src/main/tasks/restore-points.ts`). Sirve para
mostrar «Cambios en archivos» con su diferencia, «Deshacer los cambios de esta tarea», «Deshacer desde aquí», «Editar y reintentar» (que ahora sí restaura archivos) y «Rehacer». Es una copia
**propia de la app**, no usa git: el revert de OpenCode solo toma instantáneas en repositorios git (`vcs === 'git'`), así que en una carpeta sin git ocultaba mensajes pero **no restauraba archivos**
(el diálogo de «Editar y reintentar» prometía lo contrario; corregido).

**Cómo funciona.** El copiado lo hace el proceso principal, fuera del sandbox. Almacén en `userData/restore-points/<sha256(carpeta):16>/` con `objects/<sha256>` (contenido por hash; clon
`COPYFILE_FICLONE`, casi gratis en APFS), `points/<id>.json` (manifiesto `{v:1, entries:{ruta:{size,mtimeMs,mode,hash}}}`) y `points/<id>.meta.json`. Es incremental (si tamaño y fecha coinciden con
el punto anterior se reutiliza el hash) y se limita a 20 puntos por tarea y 30 días, con recolección de objetos huérfanos. Nada se escribe dentro de la carpeta del usuario.

**Qué restaura** (contenido y permisos `mode`) de archivos normales **dentro de la carpeta de la tarea**. Los archivos creados después del punto van a la **Papelera** (`shell.trashItem`; nunca
se borra con `rm`) junto con las carpetas nuevas que queden vacías. Antes de tocar nada se crea otro punto, «Antes de deshacer»: así deshacer se puede deshacer (`Rehacer`). Cada ruta se valida con
`lstat` componente a componente (un directorio intermedio que sea symlink rechaza esa ruta) y `realpath` dentro de la carpeta; se escribe en un temporal de la misma carpeta y `rename` atómico.
`tasks:restore:apply` responde `BUSY` si el monitor ve trabajo en curso en la carpeta. Solo la ventana principal puede invocar los canales (sin entrada en `CHANNEL_ROLES`), la carpeta pasa por
`TasksManager.assertInsideApproved` y las rutas que llegan del renderer solo valen si coinciden con un cambio calculado por main.

**Qué NO restaura:**

- Cambios **fuera** de la carpeta de la tarea. Tampoco se incluyen las carpetas vinculadas con escritura (decisión de esta primera versión: solo la carpeta principal).
- Efectos de comandos y de otras herramientas: instalaciones, `git push`, red, correos, otras apps, control del Mac.
- Lo excluido por los límites: `node_modules/`, `.git/` y `.lazunox/` (la memoria), archivos de más de 50 MB (se listan como no restaurables), symlinks (se registran y no se siguen ni se restauran),
  y carpetas con más de 20 000 archivos o más de 2 GB (el punto queda «omitido» y la conversación avisa «Esta vez no se guardó un punto de restauración: …»; el mensaje se envía igualmente).
- Atributos extendidos y metadatos de Finder (etiquetas, ubicación de iconos, cuarentena…).
- Lo que cambie **mientras se crea** el punto (la copia no es atómica entre archivos).

**Amenazas.**

| Amenaza                                                                                                   | Defensa                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| El agente altera o lee el almacén                                                                         | **Sandbox:** `userData` ya está denegado al agente en el perfil Seatbelt (no se tocó el perfil); no puede leer ni escribir las copias. **Control total:** el agente corre sin sandbox y **sí podría** alterar o leer el almacén (la interfaz lo avisa junto al botón). Por decisión del usuario también se crean puntos en Control total. |
| Escape por symlink al restaurar                                                                           | Recorrido sin seguir symlinks, validación de cada componente de la ruta y `realpath` dentro de la carpeta; una ruta con un directorio intermedio symlink se rechaza. Rutas con `..` o absolutas se rechazan.                                                                                                                              |
| Pérdida de datos al deshacer                                                                              | Punto «Antes de deshacer» previo; lo creado va a la Papelera, nunca se borra; escritura atómica; si el punto previo no se puede guardar, no se deshace nada.                                                                                                                                                                              |
| Archivo que existía pero no se pudo copiar (permisos, E/S, iCloud «solo en la nube», directorio ilegible) | **No se omite**: se registra con `hash:null` y motivo (`skip`), los directorios ilegibles en `unreadableDirs` y los stubs de iCloud en `cloudStubs`; nada de eso se trata como «nuevo», así que nunca va a la Papelera. Se muestran como «no restaurable» con su motivo (F8-B21).                                                         |
| Punto que bloquea la app o llena el disco                                                                 | Copia y hash asíncronos; presupuesto de 30 s (el punto queda «omitido» y se limpian los temporales); se exige el tamaño a copiar + 512 MB libres (`statfs`) y ENOSPC también deja el punto omitido.                                                                                                                                       |
| Confidencialidad de las copias                                                                            | Son contenido **del usuario sin cifrar** en `userData`, con permisos `0700` (carpetas) y `0600` (manifiestos). Quien lea `userData` lee las copias. «Ajustes › Tareas › Almacenamiento» permite ver su tamaño y borrarlas; se borran también al eliminar la tarea.                                                                        |
| Falso sentido de seguridad en carpetas sin git                                                            | El revert de OpenCode no restaura archivos sin git; el diálogo ya no lo promete. «Editar y reintentar» restaura con el punto propio y avisa si no hay uno.                                                                                                                                                                                |
| Variable de pruebas                                                                                       | `LAZUNOX_E2E_TRASH_DIR` (Papelera de pruebas) solo se honra con la app sin empaquetar; guardia estática en `trash.test.ts`.                                                                                                                                                                                                               |

**Verificado (F8-B21):** ExFAT, FAT32 y HFS+ con mayúsculas con imágenes `hdiutil` reales (`npm run test:fs`; granularidad de fecha, mayúsculas, deshacer/rehacer); carpetas de ~20 000 archivos y
archivos de 45 MB (`npm run test:stress`: límites, incremental, bucle de eventos y memoria); un archivo normal pequeño en APFS tiene `blocks > 0` (no se confunde con la nube).

**No verificado aquí:** iCloud Drive real (solo se imita con archivos dispersos de `blocks === 0`; el predicado es heurístico y un volumen de red/FUSE que no informe bloques se tomaría como «en la nube» y
no se copiaría, sin riesgo de pérdida pero sin protección), carpetas de red (bloqueos, latencia), un disco que se llena o se desconecta a mitad de la copia (ENOSPC se cubre con espacio inyectado, no con un disco
lleno real), y todo lo que dependa de un modelo real (el orden exacto en que el agente escribe respecto al punto).

## 3 nonies. Probar clave y Diagnóstico

**Probar clave** (`app:testProviderKey`, `src/main/providers/key-probe.ts`). La clave de un proveedor se guarda en `userData/opencode-data/opencode/auth.json` (la escribe el motor). Para probarla, **main** la lee
de ese archivo y hace un GET gratuito al proveedor; el renderer solo manda el id del proveedor (esquema `^[A-Za-z0-9._-]+$`) y recibe un estado. La clave nunca cruza el IPC, no se registra y
no forma parte de ningún mensaje de error (se construyen a mano). Salida a internet con `net.fetch` desde main (no se tocó la CSP ni `connect-src`), `redirect: 'manual'`, 10 s, solo el código HTTP.
La clave de Google va en cabecera (`x-goog-api-key`), nunca en la URL. Cada entrada de `PROBES` se verificó con una clave inválida; `opencode` y `opencode-go` quedan fuera porque su listado es público.
Un intento por proveedor a la vez y 5 s entre pruebas. La clave solo sale si
el motor confirma que ese proveedor va a la dirección oficial de `provider-targets.generated.ts` (`confirmedDestination`, F8-B558). Si es propia, ambigua o no se puede confirmar, no se envía nada (`destination`).
`LAZUNOX_E2E_KEY_PROBE_BASE` solo se honra sin empaquetar y solo con `http://127.0.0.1:<puerto>` (guardia estática en `key-probe.test.ts`).

**Diagnóstico** (`diag:logs`, `diag:copy`, `diag:export`, `src/main/diagnostics/`). Los registros del motor (stdout/stderr de `opencode serve`, su `.log` y un informe) salen de main **solo** por
`DiagnosticsService`, que los pasa por el redactor: secretos exactos conocidos (contraseña y `Authorization` del sidecar, valores de `auth.json`, cabeceras y entorno de los MCP), patrones de claves y tokens
y la carpeta del usuario (`~`). Lo redactado es lo único que llega al renderer, al portapapeles (lo escribe main) y al archivo exportado (0600, `chmod` aunque ya existiera). Una prueba estática vigila que los
handlers no lean registros por su cuenta. No incluye los registros del sandbox de Tareas. Los patrones son lineales (prueba con líneas de 1 MB < 200 ms).

| Amenaza                                      | Defensa                                                                                                                                      |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| La clave llega al renderer o a un registro   | Solo main la lee; el resultado es un estado; propiedad en `key-probe.test.ts` con claves aleatorias; E2E comprueba DOM y salida de Electron. |
| La clave de un servidor propio va al oficial | El destino se confirma con el motor, no por el nombre del proveedor; sin confirmación no hay petición (F8-B558).                              |
| Redirección que reenvíe la clave a otro host | `redirect: 'manual'`: un 3xx es «respuesta inesperada», no se sigue.                                                                         |
| Falso «funciona» por un listado público      | Cada sonda se verificó con curl y clave inválida; los proveedores con listado público son `unsupported`.                                     |
| Un registro filtra un secreto                | Redacción exacta + patrones antes de salir de main; el anillo guarda el texto crudo solo en memoria.                                         |
| ReDoS en el redactor                         | Expresiones lineales; prueba de rendimiento con entradas adversarias.                                                                        |

**No verificado aquí:** claves reales de los proveedores (solo claves falsas con curl y un servidor local), el comportamiento exacto de `net.fetch` con `redirect: 'manual'` frente a un 3xx real de un proveedor,
y los secretos sin forma conocida que no estén guardados en `auth.json` ni en los MCP.

## 3 decies. Catálogo MCP curado

Ajustes › MCP ofrece fichas de conectores verificados (`src/shared/mcp-catalog.ts`, incluidas en la app: **no se descarga ni se consulta ninguna lista externa**). v1 solo admite servidores **remotos**
con URL `https://`: añadir uno no ejecuta nada en el Mac (no hay `command` ni `npx`). Nada se escribe ni se conecta sin confirmar en el diálogo (host y URL completa, datos que salen, JSON exacto con el secreto enmascarado).

**Canales.** `mcp:catalog` (lectura) y `mcp:installCatalog`: solo ventana principal (sin entrada en `CHANNEL_ROLES`), esquema estricto (`id` `^[a-z0-9-]{1,64}$`, nombre MCP válido, máx. 10 valores de 4096 caracteres,
booleanos). El renderer **no manda URL ni cabeceras**: `buildCatalogEntry` (`main/extras/mcp-catalog-install.ts`) toma la ficha de la copia de main, exige que cada valor cumpla el patrón anclado de la ficha,
rechaza CR/LF/NUL y longitudes excesivas, y rechaza datos desconocidos. Los mensajes de error no repiten el valor. Un nombre repetido es error (nunca se pisa un servidor existente).

**Qué queda en disco.** La entrada en `userData/opencode/opencode.json` (el archivo ahora se escribe con permisos **0600**) y, si se pidió, `permission["<nombre>_*"]="ask"` («Preguntar antes de cada uso»,
formato verificado con el binario real de OpenCode: la configuración lo acepta y aparece como regla `ask` del agente). La procedencia (`catalogId`, versión, fecha, URL; **nunca el secreto**) va aparte en
`userData/mcp-catalog-installs.json` (0600) para no añadir claves desconocidas a `opencode.json`; sirve para marcar «Modificado» si la URL, el tipo o las cabeceras dejan de ser las del catálogo. Eliminar el servidor
limpia entrada, regla `ask` (solo si la puso la app) y procedencia.

| Riesgo                                                      | Defensa / límite                                                                                                                                                                                                         |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Un token queda en claro en disco                            | Igual que al añadir un servidor a mano: texto plano en `opencode.json`, ahora 0600 (solo el usuario). El diálogo lo dice. GitHub: usar un token de grano fino con permisos mínimos.                                      |
| Inyección de cabeceras                                      | Patrón anclado por entrada + rechazo de CR/LF/NUL; la plantilla se aplica con función de reemplazo (un `$&` no se expande).                                                                                              |
| Ficha que apunta a otro host                                | Test de catálogo: https, sin credenciales ni query, host del dominio del proveedor; `npm run check:mcp-catalog` (manual) comprueba que sigue respondiendo como MCP y que la documentación existe.                        |
| Un conector remoto lee o escribe en el servicio del usuario | El diálogo avisa cuando la ficha puede escribir; «Preguntar antes de cada uso» viene activado y pide aprobación por herramienta. El servicio remoto recibe lo que la IA le envíe: el texto «Qué datos salen» lo explica. |
| Tareas                                                      | Los conectores del catálogo **no** se ofrecen en Tareas: no se marcan (`tasks-mcp.json`), así que ni sus hosts entran en la Red del sandbox ni se cargan en el sandbox. No se tocó `mcp-tasks.ts`.                       |

**No verificado aquí:** el inicio de sesión OAuth completo de Linear, Notion, Sentry y Atlassian con cuentas reales (solo se comprobó con el binario que cada servidor registra el cliente y devuelve la URL de
autorización), el uso real de las herramientas con un modelo, y que un token real de GitHub conecte (la URL responde 401 sin credencial y con un token inválido; no se probó con uno válido). Cambios futuros de URL o de documentación de los
proveedores: los detecta `npm run check:mcp-catalog`, no la app.

## 3 undecies. Idioma de la interfaz (español / inglés beta)

- Superficie nueva mínima: el ajuste `language` (`'system' | 'es' | 'en'`) viaja por el canal ya existente `settings:set` (esquema `literal('system','es','en')`; cualquier otro valor se rechaza y `normalize` lo devuelve a `'system'`). **No hay canales IPC nuevos ni entradas en `CHANNEL_ROLES`.**
- Los diccionarios (`src/shared/i18n`) son datos estáticos del paquete: no se descarga ni se ejecuta nada y no se interpreta HTML (los textos se pintan como texto de React). `format()` solo sustituye `{nombre}` por valores del propio código.
- Los preloads secundarios no importan el módulo de idioma (hashes de `out/preload/{quick,overlay,pill,assist,browser-host}.js` idénticos a `main`, también tras T4c). Quick Entry, overlay, píldora y globo de guía reciben el idioma como parámetro de consulta `?lang=es|en` de su propia URL (`loadLocalizedPage`): el valor sale de `getLang()` en main (nunca de entrada del usuario), la página solo lo acepta si es `es` o `en` y no se añade ningún canal ni capacidad; la URL sigue siendo `lazunox://app/…` (el origen no cambia, la validación del emisor y los roles de ventana tampoco).
- Main usa el idioma para la bandeja, el menú, los errores y avisos que construye (`merr.*`: binario, carpetas, política de la organización, rutinas, notificaciones y cuadros nativos) y las ventanas con preload propio; no cambia reglas de seguridad (CSP, `webRequest`, navegación, política de carpetas y de la organización: solo cambia el texto del motivo). Los códigos que consume el código (`FULL_ACCESS_NOT_GRANTED`) no se traducen y el renderer ya no clasifica errores por su texto (`NetworkSection`). Las etiquetas de los roles estándar del menú (Archivo, Edición, Ventana) las pone Electron según la configuración regional del sistema.
- Siguen en español los prompts de agente (`resources/opencode/*.md`), los borradores legales, lo que lee el modelo (descripciones y resultados de los MCP de Control del Mac y del navegador), el registro del modo auto y los residuos listados en F8-B27.

- Los preloads secundarios no importan el módulo de idioma (hashes de `out/preload/{quick,overlay,pill,assist,browser-host}.js` idénticos a `main`).
- Main usa el idioma solo para la bandeja y el menú de la app (`src/main/i18n.ts`); no cambia reglas de seguridad (CSP, `webRequest`, navegación). Las etiquetas de los roles estándar del menú (Archivo, Edición, Ventana) las pone Electron según la configuración regional del sistema.
- Los prompts de agente (`resources/opencode/*.md`) y los mensajes de error que construye main (T4c) siguen en español.
- T4b (Code, Tareas, Rutinas, navegador) solo mueve texto al renderer: `shared/ipc-tasks.ts` no importa i18n (los hashes de los preloads no cambian) y no se toca ninguna regla de sandbox, proxy, `folder-policy` ni CSP. Los textos que viajan al agente o se persisten (prompts, marcadores, `UNDO_POINT_LABEL`) siguen en español para no cambiar contratos.

## 3 duodecies. Adjuntos de Chat (R2-B)

- Qué entra al modelo: el compositor de Chat adjunta imágenes (PNG, JPG, GIF, WebP; ≤ 5 MB), PDF (≤ 10 MB) y archivos de texto (≤ 1 MB, se envían como `text/plain`); máximo 5 adjuntos y 15 MB por mensaje. El renderer lee el archivo con `FileReader` y lo manda como parte `file` con URL **`data:`** dentro del propio mensaje (`session.promptAsync`). **No hay canales IPC nuevos** ni acceso de main al disco por este camino; el agente `chat` conserva `"*": deny` (solo `webfetch`/`websearch`) y no gana ninguna herramienta.
- Verificado con el binario embebido (opencode 1.18.33, `resources/opencode-bin`, un servidor real con el agente `chat.md` y un proveedor falso que registra la petición al modelo): las herramientas que recibe el modelo son solo `webfetch`; una imagen `data:` llega como bloque `image` base64, un PDF como `document` base64 y un texto `data:text/plain` como texto en línea (el motor lo anota «Called the Read tool», pero es un texto sintético, no una lectura de disco). Un nombre de archivo con `../` no lee nada: solo es una etiqueta.
- **Hallazgo importante:** una parte `file` con URL `file://…` SÍ hace que el motor lea ese archivo del disco y lo entregue al modelo **sin pasar por los permisos del agente** (con `"*": deny` incluido; así funcionan las menciones `@archivo` de Code). Por eso `sendChatMessage` rechaza cualquier adjunto que no sea `data:` antes de llamar al motor (`isSafeAttachmentUrl`), también en «Reintentar» y «Editar y reintentar», que reenvían las partes del historial. Si en el futuro se añade otro origen de adjuntos a Chat, debe pasar por esa guarda.
- Tipos rechazados a propósito: SVG (puede contener scripts y se pinta como imagen en el mensaje), ejecutables, archivos comprimidos y binarios sin tipo. La miniatura solo se pinta si el tipo es `image/*` y la URL empieza por `data:image/`.
- Privacidad: el contenido del adjunto sale hacia el proveedor de IA elegido igual que el texto del mensaje. Los borradores con adjuntos viven solo en memoria (almacén de borradores) y no se persisten.

## 3 terdecies. Descartar cambios en Code (`git:discard`, `git:discardUndo`)

Canal nuevo que **borra o sobrescribe archivos del proyecto** (R2-A, F8-B34). Solo ventana principal (no está en `CHANNEL_ROLES`; los preloads secundarios no cambian) y esquema estricto (`cwd` absoluto, hasta 200 rutas no vacías; `undoId` con forma de uuid). Lo ejecuta main (`src/main/git/service.ts`), no el renderer ni el modelo:

- **Qué puede tocar.** Solo archivos que `git status` reporta como cambiados en ese momento (nunca ignorados, nunca conflictos ni submódulos): una ruta que no está en el estado se rechaza. La ruta se valida contra la raíz real del repo (`realpath`): sin `..`, sin escapes absolutos, sin la raíz ni `.git`, y sin carpetas intermedias que sean enlaces simbólicos (el último componente no se resuelve: si es un enlace se mueve el enlace, nunca su destino). Se revalida justo antes de mover. Todo o nada: si una ruta no cuadra, no se descarta ninguna.
- **Nunca borrado definitivo.** Archivos nuevos (sin seguimiento o añadidos/renombrados al índice) van a la Papelera de macOS (`shell.trashItem`, o `LAZUNOX_E2E_TRASH_DIR` solo con la app sin empaquetar, igual que los puntos de restauración). Lo que tenía seguimiento se restaura con `git checkout HEAD -- <rutas>` (sin shell, `execFile`).
- **Deshacer.** Antes de restaurar se copia el contenido actual (archivos regulares ≤ 100 MB) a `userData/code-discard/<uuid>/` (carpeta `0700`, se purga a los 7 días). `git:discardUndo` solo lo restaura si el archivo sigue sin cambios desde el descarte (no pisa ediciones posteriores), exige que la copia sea del mismo repo y que el id tenga forma de uuid. Los archivos que fueron a la Papelera se recuperan desde ahí (no hay «Deshacer» propio).
- **Confirmación.** El renderer pide confirmación explícita con la lista de rutas afectadas antes de llamar al canal; main no tiene un segundo cuadro: un renderer comprometido podría invocar el canal, pero solo sobre archivos con cambios del repo abierto y con todo recuperable (Papelera o copia).
- **Límites.** Archivos > 100 MB, enlaces simbólicos o carpetas se descartan sin copia para «Deshacer» (los nuevos, a la Papelera igualmente).
- **Lo preparado (staged) se conserva (R3-B).** `git:discard` acepta `scope: 'unstaged'` (la fila de «No preparados»): solo el árbol de trabajo vuelve a lo que hay en el índice (`git checkout -- <rutas>`), el índice no se toca. Con el ámbito por defecto (`all`, fila de «Preparados») todo vuelve a HEAD como antes, pero «Deshacer» ahora devuelve también lo preparado: se guarda el blob del índice (`mode`+`oid`, validados con regex) y se vuelve a registrar con `git update-index --cacheinfo`/`git rm --cached`. «Deshacer» ya no depende de `git status` sino del hash del archivo justo después del descarte (solo actúa si sigue idéntico).

## 3 quaterdecies. Descartar un bloque (`git:discardHunk`, R3-B)

Canal nuevo, solo ventana principal (no está en `CHANNEL_ROLES`), esquema estricto (`cwd` absoluto, `path` ≤ 4096, `index` entero 0–100 000, `hunk` ≤ 1 MB). Descarta **un** bloque `@@` de un archivo modificado del árbol de trabajo, todo o nada:

- **Validación.** La ruta pasa por el mismo `discardTarget` (dentro del repo, sin `..`/`.git`/enlaces intermedios); el archivo debe figurar en `git status` con cambios en el árbol (`M`), no ser nuevo, conflicto, renombre ni enlace, y ser regular ≤ 100 MB. Main **recalcula el diff por su cuenta** (`git diff` sin preparar, un solo archivo) y exige que el texto del bloque recibido sea idéntico al del índice pedido: si el archivo cambió desde que el usuario vio el diff, se rechaza («vuelve a abrir el diff»). El renderer nunca aporta el parche que se aplica: lo construye main con la cabecera de git + el bloque verificado.
- **Todo o nada con copia previa.** Antes de aplicar se copia el archivo completo a `userData/code-discard/<uuid>/` (misma carpeta `0700` y purga de 7 días). Se ejecuta `git apply -R --check` y luego `git apply -R` (sin shell; `git apply` es atómico: o aplica todo el bloque o nada) solo sobre el árbol de trabajo (sin `--index`: lo preparado no se toca). Si algo falla se borra la copia y no cambia nada.
- **Deshacer.** Reusa `git:discardUndo`: restaura la copia solo si el archivo sigue siendo exactamente lo que dejó el descarte (hash sha256 en el manifiesto).
- **Límite conocido.** Entre la copia y la aplicación hay una ventana de milisegundos en la que una edición externa podría no quedar en la copia; `git apply` exige que el contexto coincida, así que un cambio en esas líneas hace fallar la operación, pero uno en otra zona del archivo se conservaría en el archivo y no en la copia (el hash de la copia se compara con el del archivo justo antes).

## 3 quindecies. Windows: arranque (tanda 1)

- **Entorno de los procesos hijos.** En Windows `minimalEnv` hereda una lista blanca propia (sin distinguir mayúsculas) y conserva `Path` ampliado; siguen fuera `ELECTRON_*`, `NODE_OPTIONS` y cualquier token del usuario. Se hereda `USERPROFILE`/`APPDATA`/`LOCALAPPDATA`/`TEMP`/`ProgramData` porque sin ellas OpenCode (Bun) no arranca; `ProgramFiles*` se hereda solo para localizar Git.
- **Sin modos POSIX.** `0600`/`0700` no se aplican en NTFS (`chmod` no tiene efecto): los archivos de `userData` (datos cifrados con DPAPI/`safeStorage` como `remote.bin`, `opencode.json`, almacén de OpenCode) dependen de la ACL heredada de `%APPDATA%`, que por defecto solo da acceso al usuario, a SYSTEM y a los administradores. Pendiente evaluar una ACL explícita en una tanda posterior.
- **Procesos.** Windows usa `taskkill /PID n /T /F` para cerrar un árbol. Al arrancar, `killStaleServers` conserva los registros de otra instancia que puede seguir viva. Si el sondeo con señal cero devuelve `ESRCH`, descarta el registro del proceso que ya terminó. Un error de acceso u otro resultado incierto mantiene la comprobación mediante PowerShell y CIM. Antes del cierre se valida el comando del proceso y, cuando están registrados, el padre y los datos de creación para detectar identificadores reutilizados. `opencode.exe` se lanza con `windowsHide` y sin `detached` para no abrir una consola.
- **Superficie reducida.** Fuera de macOS no se carga el código de Tareas (Seatbelt, proxy de credenciales), Control del PC ni el actualizador; sus canales IPC responden `PLATFORM_UNSUPPORTED`. Las rutinas en modo Tareas se rechazan al guardar y al ejecutar.
- **Política gestionada.** `%ProgramData%\Lazunox\managed.json` (escribible solo por administradores en una instalación por defecto), mismo criterio _fail-closed_.
- **Binario embebido.** `pin.json` fija URL, tamaño y SHA-256 por plataforma; el ZIP se verifica antes de extraer con `tar.exe` de System32.

## 3 sexdecies. Windows: Code e interfaz (tanda 2)

- **Diagnóstico no filtra la carpeta del usuario.** `makeRedactor` sustituye por `~` todas las escrituras de una carpeta de Windows (barras `\`, `/` y `\\` de JSON, mayúsculas/minúsculas, `file:///`, `%5C`/`%3A`, Git Bash `/c/…`, WSL `/mnt/c/…`, UNC, espacios en el nombre) y, aunque el home no coincida, todo `<unidad>:\Users\<nombre>`. Un nombre más largo que el home no deja restos (se oculta como perfil ajeno). Las expresiones son lineales (sin cuantificadores anidados; hay una prueba con entradas patológicas de 100 000 caracteres). Limitación: una ruta relativa a la raíz sin unidad (`Users\x\…`) no se reconoce.
- **node-pty empaquetado.** En Windows `asarUnpack` saca `node_modules/node-pty/**` del `.asar`: `OpenConsole.exe` y `conpty.dll` se ejecutan/cargan desde disco. La shell es `pwsh.exe` o PowerShell 5.1 del sistema con ruta absoluta, nunca una ruta tomada del texto del usuario sin comprobar que existe.
- **Abrir en el editor.** Solo ejecuta `Code.exe` desde rutas fijas (`%LOCALAPPDATA%\Programs`, `%ProgramFiles%`) y sin shell; si no está, `shell.openPath`.

## 3 septdecies. Windows: instalador y paridad (tanda 4)

- **Paquete.** NSIS por usuario (`perMachine: false`: no pide administrador ni escribe en `Program Files`), sin firma Authenticode (SmartScreen avisará; ver `docs/DISTRIBUCION.md` §12). Los fuses son los de macOS: `RunAsNode`, `NODE_OPTIONS` e inspector de Node desactivados, cookies cifradas, integridad del `.asar` y carga solo desde el `.asar`. La terminal funciona con `runAsNode` desactivado (la prueba `pack-check.ps1` abre una PowerShell real en la app empaquetada). El `.asar` de Windows no contiene `helper.swift`, el lanzador, el actualizador ni `cu-helper` (comprobado con `asar list`).
- **Depuración remota.** `--remote-debugging-port` es un interruptor de Chromium (no del inspector de Node) y sigue disponible con los fuses; solo lo usa la prueba `pack-check.ps1` en `C:\onyx\` con un `--user-data-dir` temporal. Quien pueda lanzar la app con ese argumento ya ejecuta código como el usuario; no es una superficie nueva, pero conviene saberlo.
- **Navegador integrado.** Invariante que importa en Windows: una `WebContentsView` solo recibe entrada si está colgada de la ventana; `layoutView` cuelga exactamente la vista de la pestaña activa (una por owner). Los clics del agente (CDP `Input.*`) dependen de ello.

## 3 octodecies. Archivos del proyecto: vigilante, gestor y «Abrir en…» (F8-B45)

Canales nuevos (todos solo de la ventana principal: no están en `CHANNEL_ROLES`; esquema estricto en `IPC_SCHEMAS`): `files:watch`, `files:setDirs`, `files:unwatch`, `files:create`, `files:rename`, `files:trash`, `editors:list`, `editors:open`; evento `files:changed` (main → la ventana suscrita).

- **Vigilante (`main/files/watcher.ts`).** `fs.watch` (eventos del SO, sin polling): recursivo en macOS/Windows; en Linux solo las carpetas abiertas del panel (`files:setDirs`, sin enlaces simbólicos que salgan del proyecto). Coalescencia ≈200 ms (máx. 1 s), ignora `.git`, `node_modules` y carpetas de build habituales. Topes: 8 vigilantes recursivos y 120 carpetas; lo que excede queda en refresco manual. Errores (EMFILE/ENOSPC, carpeta borrada o desconectada) se capturan: se libera el vigilante y se avisa `status: 'lost'`. Se suscribe solo con el panel visible; se libera al cambiar de proyecto, ocultar la ventana, recargar o destruir el `webContents`. El evento solo lleva rutas relativas a la carpeta suscrita y el id de suscripción de esa ventana.
- **Proyecto activo.** Main no confía en el `cwd` del renderer para el gestor ni «Abrir en…»: solo actúan sobre una carpeta que **esa ventana** tiene suscrita (`files:watch`); si no, error «no es el proyecto que muestra el panel». Un renderer comprometido podría suscribir cualquier carpeta existente (el mismo nivel de confianza que ya tienen `git:*`); la protección frente a rutas hostiles no depende de esto sino de lo siguiente.
- **Gestor (`main/files/fs-ops.ts`).** Rutas relativas a la raíz con `realpath`: sin absolutas, `..`, componentes vacíos o `.`; nada en `.git` (cualquier nivel, sin distinguir mayúsculas) ni la propia raíz; carpetas intermedias que sean enlaces simbólicos se rechazan, y el último componente no se resuelve (un enlace se renombra/elimina como enlace). Nombres: sin separadores, `:`, control, espacios en los extremos ni punto final, ≤255 bytes, sin nombres reservados de Windows (en todas las plataformas) y sin `< > " | ? *` en Windows. Nunca sobrescribe (`wx` al crear; comprobación previa al renombrar: queda una ventana de carrera mínima entre `lstat` y `rename`, aceptada). Eliminar = `shell.trashItem` (carpeta de pruebas `LAZUNOX_E2E_TRASH_DIR`, solo sin empaquetar) con confirmación en la UI; nunca borrado definitivo. Errores traducidos.
- **«Abrir en…» (`main/editors/`).** El renderer envía solo un id de un catálogo fijo (`EDITOR_IDS`); main detecta cada editor por rutas conocidas (macOS: `/Applications` y `~/Applications` → `open -a <app> <carpeta>`; Windows: rutas típicas de `%LOCALAPPDATA%`/`%ProgramFiles%`; Linux: ejecutables absolutos en carpetas fijas, nunca el `PATH`) y lanza con `spawn` y arreglo de argumentos, sin shell. La carpeta debe ser absoluta (nunca se interpreta como opción) y la del proyecto activo. «Predeterminado del sistema» usa `shell.openPath`. El último editor se guarda en `extras.json › lastEditor` (solo lo escribe main, tras un lanzamiento correcto). Solo pruebas, sin empaquetar: `LAZUNOX_E2E_EDITOR_LOG` (+ `LAZUNOX_E2E_EDITORS`) registra la llamada en vez de lanzar nada.
- **No cambia.** Sandbox, proxy, plan-gate, folder-policy, CSP, `dialog:openInEditor` (VS Code del menú de proyecto).

## 3 septendecies. Control total sin carpeta (F8-B44)

**Cómo funciona hoy.** Control total arranca un `opencode serve` aparte **sin Seatbelt** (`noSandbox`), con el agente `computer`, el MCP de control del Mac y el plugin de la puerta del plan; usa el XDG real del usuario y no pasa por el proxy de egress ni por el credential proxy (esos son del sandbox). El `cwd` y `LAZUNOX_TASKS_FOLDER` eran la carpeta autorizada; de la carpeta solo dependen: el directorio de proyecto de OpenCode (sesiones por `directory`), el `AGENTS.md` y la memoria de esa carpeta, el proyecto/instrucciones guardados por carpeta en `userData`, los puntos de restauración y los entregables, y la lista blanca de rutas de las funciones de la interfaz (`assertInsideApproved`). La carpeta **no confina** en este modo: el agente ya podía tocar todo el equipo.

**Qué cambia.** El consentimiento pasa de «por carpeta» a «una vez por equipo» (`fullAccessConsentAt` en `tasks-folders.json`, escrito solo por main tras el diálogo; la UI no puede fijarlo). Sin él, o con `disableFullAccess`, `tasks:start {fullAccess}` falla con `FULL_ACCESS_NOT_GRANTED`. Con él, Control total arranca en cualquier carpeta que exista (por defecto la actual o, si no hay, la última usada en este modo o el home); no hace falta que esté autorizada para Sandbox. Las concesiones antiguas por carpeta siguen valiendo solo para su carpeta. La revocación (`tasks:fullAccess:revokeAll`, Ajustes › Tareas) borra el consentimiento y todas las concesiones y detiene los servidores sin sandbox.

**Modelo de amenazas.**

| Riesgo                                                               | Tratamiento                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| El agente actúa sin que el usuario lo sepa                           | Consentimiento explícito con diálogo (ratón, teclado, pantalla, todos los archivos y programas), con fecha y revocable; sin él main no arranca el servidor aunque el renderer lo pida (hay prueba E2E por IPC directo). El plan sigue aprobándose en cada tarea, cada app pide su nivel y ⌘⇧Esc / Detener cortan al instante (sin cambios).       |
| Prompt injection (web, correo, pantalla) con acceso a todo el equipo | Igual que antes: sin sandbox ya podía tocar todo; la mitigación es la puerta del plan + aprobaciones por app + parada. Quitar la carpeta **no amplía** lo que el agente puede hacer, solo quita el paso de elegirla.                                                                                                                              |
| Un renderer comprometido lee archivos del usuario                    | Las funciones de la interfaz (`previewFile`, ZIP, abrir, QuickLook, proyecto/memoria) aceptan además el espacio de Control total **solo con consentimiento** y siguen negando los secretos que el perfil Seatbelt niega (`~/.ssh`, claves de nube y CLIs, config y datos de OpenCode). `userData` queda fuera por no estar en el home de trabajo. |
| Daño por una acción en el home sin deshacer                          | No se crean puntos de restauración de la carpeta personal (una instantánea de todo el home no es viable); se avisa en la tarea. Con una carpeta más pequeña elegida en Control total sí se crean.                                                                                                                                                 |
| Recorrer todo el home (CPU/IO, privacidad)                           | Los entregables no se calculan para el home; no se ejecuta la migración de la carpeta de trabajo antigua en el home.                                                                                                                                                                                                                              |
| Política de la organización                                          | `disableFullAccess` anula consentimiento y concesiones; con `allowedFolderRoots` Control total exige además carpeta autorizada (fail-closed).                                                                                                                                                                                                     |
| Rutinas desatendidas                                                 | Siguen exigiendo `fullAccessConsentAt` propio de la rutina, el consentimiento del equipo y plan aprobado por una persona; sin esto la ejecución falla o caduca.                                                                                                                                                                                   |
| Windows                                                              | El modo no existe (capacidad desactivada); los canales nuevos no se cargan allí.                                                                                                                                                                                                                                                                  |

**No cambia.** Perfil Seatbelt, credential proxy, `provider-egress`, `proxy-policy`, `folder-policy` (el home sigue rechazado como carpeta de Sandbox), puerta del plan, aprobaciones por app, atajo de parada y comprobaciones TCC. **Riesgo residual:** como antes, otro proceso del usuario sin sandbox puede leer el entorno del servidor de Control total (ver §5); y la carpeta personal como `cwd` hace que un `AGENTS.md` suelto en `~` lo lea el agente (también el global de `~/.config/opencode`, como antes).

## 3 vicies. Control remoto desde el celular (F8-B48, prototipo)

> **Histórico, con correcciones.** Esta sección describe el prototipo v1 (F8-B48). Lo vigente: la lista de lo que puede hacer el celular es la política
> R/M/D/X de §3 unvicies (`policy.ts`), las rutas dentro del ámbito sí se muestran (con `~`), la autenticación es la del protocolo v3 (§3 tricies) y los
> límites y arreglos de la auditoría están en §3 tricies bis. Donde algo de abajo contradiga esas secciones, mandan ellas.

**Qué es.** «Ajustes › Celular › Activar» muestra un QR; el celular lo escanea, abre una PWA servida por la propia app y se conecta
DIRECTO al Mac por un DataChannel WebRTC (cifrado DTLS, `node-datachannel` en `main`). Solo por RED LOCAL: no hay servidor en la
nube, ni Cloudflare, ni cuenta. Solo macOS (`PlatformCaps.remote`); con la función apagada no hay puertos, sockets ni módulos nativos
cargados y nada de la app cambia.

**Qué puede hacer el celular.** En el prototipo v1 eran 5 operaciones (`sessions.list`, `session.messages`, `session.prompt`, `session.abort`,
`permission.reply`; sigue existiendo `whitelist.ts` como respaldo del protocolo v1/v2 de la sesión). Hoy el celular llama a casi todo lo que usa el
renderer, **pero cada canal IPC y cada ruta del motor pasa por la política `policy.ts`** (denegar por defecto; R lectura, M mutación acotada al ámbito,
D confirmación en el Mac, X prohibida; §3 unvicies), y las carpetas, archivos de proyecto, git y Tareas SÍ están al alcance **dentro del ámbito** y sin
archivos sensibles. El celular NO recibe nunca la contraseña del sidecar ni acceso directo a él: el escritorio es el intermediario y valida cada trama
(`shared/remote/protocol.ts`, claves desconocidas = rechazo).

**Ámbito.** Sesiones de Chat y de los proyectos recientes de Code (las del motor principal). Las de **Tareas** viven en otros motores y
no se exponen nunca; tampoco subsesiones ni sesiones marcadas como Tareas. Un id fuera del ámbito responde `not-found` sin llegar al
motor. Permisos de Control del Mac (`computer_*`/`browser_*`), carpetas (`external_directory`), plan-gate o desconocidos se ven como
«Apruébalo en el Mac» (solo lectura). Lo que sale hacia el celular se recorta: texto y resumen de herramientas, secretos (patrones de `redact-patterns`),
rutas **fuera del ámbito** y `userDataPath`/`opencodeBin`; las rutas dentro del ámbito se pueden ver (con `~`; §3 unvicies), con tope de 64 KiB por trama.

**Cómo se vincula.**

1. Servidor HTTP+WebSocket mínimo (Node `http` + `ws`) que solo existe mientras el modo está activo, ligado ÚNICAMENTE a la IPv4 privada
   de la interfaz activa (10/8, 172.16/12, 192.168/16; nunca 0.0.0.0, loopback, VPN ni túneles), puerto aleatorio. Comprueba `Host` y
   `Origin` exactos (el navegador del celular manda siempre el de la página), admite como mucho 2 sockets, sirve la PWA estática con CSP
   estricta y se apaga del todo al detener.
2. El QR lleva un secreto `q` de 32 B en el fragmento de la URL (`#s=…`, no viaja al servidor). **`q` no sale nunca del celular** (v3,
   §3 tricies): el `hello` lleva solo `qid = HKDF(q, "pair-id")` y el canal se autentica con `HKDF(q, "pair-auth")`. El Mac guarda en memoria
   solo `qid` y esa clave; caduca a los 120 s; un `qid` ajeno NO lo consume (5 fallos lo anulan); solo un `hs3` correcto lo consume.
3. **Confirmación local obligatoria**: cuando el canal abre y el celular supera el handshake, el Mac muestra «¿Vincular este dispositivo?»
   con el nombre y un código de 6 dígitos (`sasCode`) derivado del transcript del handshake (huellas DTLS de ambos SDP, nonces y un
   compromiso previo del celular, §3 tricies). El celular lo calcula y lo muestra **después** de verificar la prueba del Mac. Si no
   coinciden hay un intermediario: el dueño debe rechazar.
4. Al aceptar, el escritorio entrega por el DataChannel un secreto de dispositivo (32 B) que el celular guarda en `localStorage`; el
   escritorio solo guarda su sha256 en `userData/remote.bin`, cifrado con `safeStorage` (sin `safeStorage` la función se desactiva con
   una explicación; nunca se escribe en claro).
5. Las reconexiones mandan `hello{resume, deviceId}` por señalización (sin ningún secreto) y, dentro del canal, el handshake v3 `hs1/hs2/hs3` (HMAC
   con la clave derivada del secreto de dispositivo, ligado a las huellas DTLS de los dos extremos y a nonces de un solo uso; 10 s de plazo para
   todo el handshake, un solo intento) y `authed{proof}`: el Mac prueba que tiene la clave antes de que el celular mande el PIN. **El secreto de
   dispositivo no viaja nunca** (ni por HTTP, ni por señalización, ni por el canal); la trama `auth{secret}` del prototipo ya no existe.

**Límites.** 10 peticiones/s (ráfaga 20), 6 prompts/min, 64 KiB por trama, 3 violaciones (trama inválida, fuera de lista, binario,
límite excedido, petición sin autenticar) = desconexión. Máx. 3 dispositivos vinculados y uno conectado a la vez (el mismo dispositivo
puede reemplazar su propia sesión vieja).

**Cortes.** «Cortar todo» (Ajustes, entrada en el menú de la bandeja con el modo activo, acción `remote.stopAll` en el registro de
atajos, sin atajo por defecto) cierra conexiones y servidor y anula el secreto del QR. Se apaga solo a los 30 min sin conexiones y al
salir de la app. Revocar un dispositivo (Ajustes) lo desconecta al instante.

**Amenazas y riesgo aceptado del prototipo.**

| Amenaza                                                                | Defensa                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Otro equipo de la red usa el QR/URL                                    | Secreto de un solo uso con caducidad + confirmación local con código de 6 dígitos. Quien solo ve la red no ve `q` (no viaja): sin `q` no puede ni vincularse ni leer el `deviceSecret`                                                                                                                                                                                                                                                  |
| Atacante activo en la misma Wi-Fi (intermediario que termina dos DTLS) | **Sin `q` no puede vincularse ni reconectar**: el HMAC del handshake va ligado a las huellas DTLS que ve cada pila, que con un intermediario son distintas, y no tiene la clave para fabricarlo. Con `q` filtrado (QR fotografiado), el código de 6 dígitos con compromiso previo lo detecta (acierta con prob. 1e-6 por intento, 5 intentos por QR). El riesgo aceptado se reduce a «el dueño no compara Y alguien vio el QR»          |
| Robo del secreto de dispositivo                                        | **No viaja nunca**: el celular prueba que lo tiene con un HMAC ligado a las huellas DTLS de los dos extremos y a nonces de un solo uso, y el Mac prueba lo mismo antes de recibir el PIN. Vive en `localStorage` del celular; el Mac guarda su sha256, que desde v3 es material de clave (`K = HKDF(sha256)`; cifrado con `safeStorage`); se puede revocar. Con el secreto robado y sin el PIN no se llega a nada (5 PIN malos revocan) |
| Página alterada al cargarla por HTTP                                   | **Riesgo residual aceptado hasta la fase 2 (HTTPS)**: la PWA se sirve por `http://IP:puerto`; un intermediario activo justo cuando el celular abre la página puede servir JavaScript propio en ese origen, leer el secreto de `localStorage` y capturar el PIN que escribe el dueño. Ningún protocolo dentro de la página lo evita (y la confirmación por conexión tampoco lo evitaba: el atacante usa la conexión legítima del dueño)  |
| Celular comprometido o prestado                                        | Política R/M/D/X acotada al ámbito (§3 unvicies), `always` inexistente, acciones D con confirmación en el Mac, PIN, límites, revocación y «Cortar todo». Aprobar `bash`/`edit` «una vez» desde el celular es D salvo el ajuste por dispositivo «Aprobar comandos» y la lista de denegación (§3 tricies quinquies)                                                                                                                       |
| Servidor local explotable                                              | Se liga solo a la IP privada, `Host`/`Origin` exactos, ≤ 2 sockets, sirve solo la carpeta de la PWA (sin `..`, solo extensiones conocidas), existe solo mientras está activo                                                                                                                                                                                                                                                            |
| Desbordamiento / inundación                                            | Tamaños máximos por trama, cubo de fichas, 6 prompts/min, desconexión a las 3 violaciones                                                                                                                                                                                                                                                                                                                                               |
| Fuga de rutas o secretos al celular                                    | Recorte de texto y herramientas en `events.ts`, filtro de archivos sensibles en lecturas y diffs, `sanitizeResult` por canal (§3 tricies bis)                                                                                                                                                                                                                                                                                           |

Una IP local por HTTP **no es contexto seguro**: la PWA no usa `crypto.subtle` (hash con `@noble/hashes`, fijado); `RTCPeerConnection` y
`crypto.getRandomValues` sí funcionan. No funciona en el prototipo: instalar la PWA, service worker, avisos push ni conexión fuera de
casa (fase 2: PWA estática en HTTPS, Worker de señalización sin estado tras la interfaz `SignalingTransport`, TURN, push, Windows).
Tampoco depende de que la red permita tráfico entre clientes: en una Wi-Fi con «aislamiento de clientes» la PWA mostrará
«no se encuentra el equipo».

**No cambia.** Sandbox, credential proxy, `provider-egress`, `proxy-policy`, plan-gate, `folder-policy` y la CSP del renderer.
Los preloads secundarios (`quick`, `overlay`, `pill`, `assist`, `browser-host`) quedan idénticos byte a byte. Los canales `remote:*` son
solo de la ventana principal (esquemas estrictos en `main/ipc/schemas.ts`).

**Invocador remoto (F8-B51, T2).** El celular llamará al IPC por `invokeAs`: mismo esquema estricto que una ventana, remitente virtual
(`id` negativo, propiedad de pty/archivos aislada por remitente) y un gancho `authorize` que debe aprobar canal y payload ya validado;
sin gancho, denegado. No se añade ningún rol a `CHANNEL_ROLES`. Los eventos salen por `ipc/event-bus.ts`: los suscriptores remotos
tienen lista blanca por canal (vacía = nada) y recorte; los envíos dirigidos a una ventana nunca llegan al celular.

## 3 unvicies. Política «celular» y confirmación en el Mac (F8-B52, tanda T3)

Base del control remoto con paridad: todo lo que el celular pida al Mac (canal IPC o ruta HTTP del motor) pasa por
`src/main/remote/policy.ts` (`decide(request, ctx)`, función pura) **antes** de ejecutarse. **Denegar por defecto**: un canal, ruta o
evento sin entrada explícita se rechaza (`unknown-channel` / `unknown-route` / `deny`). Las pruebas (`policy.test.ts`) fallan si aparece
un canal invoke (`missingSchemas()` y las listas de `shared/ipc*.ts`), un evento o una ruta de `resources/opencode-bin/api-routes.json`
sin clasificar, o si queda una entrada de algo que ya no existe.

**Clases.** R lectura · M mutación acotada al ámbito · D peligrosa: el despachador pide confirmación en el Mac
(`remote/confirm-queue.ts`) y ejecuta solo si el dueño la aprueba · X prohibida. Reducir privilegios (detener, revocar, denegar) es M;
ampliarlos (reanudar, conceder, recordar, aceptar «siempre») es D o X. Todo `remote:*` (incluido `remote:confirmAction`) es X para el
celular: se rechaza por prefijo antes de mirar la tabla.

**Ámbito.** Toda ruta absoluta y todo `directory` deben estar dentro de las carpetas permitidas (recientes de Code, carpetas de Tareas
ya aprobadas y, solo para HTTP, el directorio de Chat); se ignoran la raíz y el home como «carpeta permitida». La comprobación es léxica
(`..`, prefijo de hermano `proj-evil`, rutas relativas): **no resuelve enlaces simbólicos, eso lo debe hacer el despachador con
`realpath`** antes de ejecutar. Rutas relativas (`path`, `parent`, `paths`) no pueden escapar de `cwd`. Una sesión conocida debe
pertenecer al `directory` de la petición. `workspace` en la query y claves de query raras se rechazan.

**Tabla final (resumen).**

| Área                             | R                                                                                                                                                                                    | M                                                                                                                                                                                                                                                                      | D                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | X                                                                                                                                                                                                                                                                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chat HTTP                        | `session.list/get/messages/status/todo/children/diff/message`, `experimental.session.list`, `provider.list`, `config.providers`, `permission/question.list`, agentes/comandos/skills | `session.create/update(título, archivar)/promptAsync` (agente `chat`, solo `data:`)`/abort/revert/unrevert/summarize/fork/delete(una)`, `question.reply/reject`, `permission.reply once/reject`                                                                        | `session.create/update` con `permission` propio                                                                                                                                                                                                                                                                                                                                                                                                                          | `permission.reply always`, `session.shell`, `session.init/share`, mensaje síncrono, borrar mensajes/partes, `auth.*`, `provider.auth/oauth`, `config.*`, `global.dispose/upgrade`, `instance.dispose`, `/pty`, `/tui`, `/mcp`, `/project`, `/path`, `/sync`, `/experimental/*` salvo `session`, toda la API nueva `/api/*` |
| Code HTTP                        | `file.list/read/status`, `find.*`, `vcs.*` (en el dir, sin escapar)                                                                                                                  | `promptAsync` (agentes `plan`/`build`; `file://` solo bajo el dir de la sesión), `session.command`                                                                                                                                                                     | `permission.reply once` de `external_directory`, de Control del Mac (`computer_*`/`browser_*`), MCP o de tipo desconocido                                                                                                                                                                                                                                                                                                                                                | las mismas X                                                                                                                                                                                                                                                                                                               |
| Git                              | `isRepo/status/diff/branches/currentBranch/log/worktrees`                                                                                                                            | `commit`, `discardHunk`, `discard` (≤ 20 archivos), `discardUndo`, `createWorktree`                                                                                                                                                                                    | `discard` de todo o > 20, `removeWorktree`                                                                                                                                                                                                                                                                                                                                                                                                                               | —                                                                                                                                                                                                                                                                                                                          |
| Archivos                         | `files:watch/setDirs/unwatch`, `editors:list`                                                                                                                                        | `files:create`, `rename`/`trash` de UN archivo                                                                                                                                                                                                                         | `rename`/`trash` de carpeta (o de algo cuyo tipo no se conoce)                                                                                                                                                                                                                                                                                                                                                                                                           | `editors:open`, `dialog:*`, `tasks:reveal/openPath/quickLook/zip/importFiles/exportMarkdown/htmlToPdf`                                                                                                                                                                                                                     |
| Terminal                         | —                                                                                                                                                                                    | —                                                                                                                                                                                                                                                                      | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `pty:*` (hasta F4)                                                                                                                                                                                                                                                                                                         |
| Ajustes                          | `settings:get`, `extras:getPrefs/versions`, `mcp:catalog`, `tasks:prefs:get`, `computer:prefs:get`                                                                                   | `settings:set` solo `defaultModel`/`theme`/`language`; `extras:setPrefs` `modelsByMode/showTray/notificationsEnabled/soundEnabled`; `tasks:prefs:set` `notify/stallWarnMinutes`; `computer:prefs:set` `hideOtherApps/unhideOnFinish`                                   | `tasksGlobalInstructions`, `addRecentFolder`, `tasks:prefs:set` `autoArchiveDays/idleStopMinutes/maxServers`, `computer:prefs:set{mode:'full'}`                                                                                                                                                                                                                                                                                                                          | `opencodeBin`, `checkUpdates`, `recentFolders`, `onboarded`, `routinesTermsAcknowledged`, `quickEntryShortcut`, `keybindings`, `lastEditor`, `mcp:getConfig/save/remove/setEnabled/revealConfig/installCatalog`, `tasks:mcp:set`                                                                                           |
| Tareas / Control / Rutinas       | listados, estado, actividad, entregables, vista previa (≤ 8 MiB), restauración (`list/changes`), `routines:list/history/preview`                                                     | `tasks:start` sin control total, `removeFolder`, `revokeFullAccess/revokeAll`, `computer:stop/revokeGrant/denyApp/revokePlan`, `respondAccess` solo rechazando, `routines:delete`, `routines:toggle` a apagado, `restore:create/forget`, `rules:remove`, `auto:revoke` | `start{fullAccess}`, `grantFullAccess`, `fullAccess:consent`, `approveFolder`, `folders:link/unlink`, `trusted:set/remove`, `network:*` (menos `state`), `deleteGrant:set`, `restore:apply`, `storage:clean*`, `auto:set/consider/clearLog`, `project:save` con instrucciones/enlaces, `memory:save/delete`, `agentsMd:save`, `rules:add`, `respondAccess` con concesiones o plan, `setGrant`, `undenyApp`, `computer:resume`, `routines:save/runNow/toggle` a encendido | `pickFolder`, `requestPermissions` (TCC), `teach*`, `record*`, `showMainWindow`                                                                                                                                                                                                                                            |
| Navegador                        | `browser:state/capture`                                                                                                                                                              | `newTab/closeTab/selectTab/navigate/history/toChat`, `agent` pausar/detener, `respond` denegar                                                                                                                                                                         | `agent` reanudar, `respond` con cualquier permiso                                                                                                                                                                                                                                                                                                                                                                                                                        | `attach/detach/pick/popOut/setViewMode/openExternal/devServers/sites:*/clearData`                                                                                                                                                                                                                                          |
| App / actualizador / diagnóstico | `app:info` (sin `userDataPath`), `updateState`, `opencode:status/connection` (credenciales reescritas)                                                                               | `checkUpdates`, `dismissUpdate`, `updateCancel`                                                                                                                                                                                                                        | `updateDownload`, `updateInstall`, `opencode:restart`                                                                                                                                                                                                                                                                                                                                                                                                                    | `openExternal`, `notify`, `setAttention`, `opencodeInfo/Action`, `pickOpencodeBin`, `bootConfirm`, `testProviderKey`, `diag:*`                                                                                                                                                                                             |
| Remoto / onboarding              | —                                                                                                                                                                                    | —                                                                                                                                                                                                                                                                      | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | todo `remote:*`; el onboarding (`onboarded`)                                                                                                                                                                                                                                                                               |

**Prompts.** El cuerpo de `prompt_async` solo admite `messageID`, `model`, `agent`, `variant` y `parts` (texto y archivo; nada de
`tools`, `system` ni subtareas). El agente debe ser `chat`, `plan`, `build`, `tasks` o `computer`; en el directorio de Chat solo `chat`;
`computer` solo en carpetas con control total ya confirmado en el Mac. `model` (y `providerID/modelID` de `summarize`/`command`) debe estar
en `provider.list`. Adjuntos: `data:` base64; `file://` solo bajo el directorio de la sesión (sin `..`, sin prefijo de hermano, sin host) y
**nunca en Chat**; cualquier otro esquema se rechaza.

**Casos límite y decisiones estrictas (revisar en la prueba manual).**

- `permission.reply once` se trata como M solo si el tipo del permiso es conocido y normal (`edit`, `bash`, `read`, `webfetch`…); si el
  tipo es desconocido (p. ej. el despachador aún no lo cacheó) se confirma en el Mac (D). `always`, `remember` o un valor raro: X.
- `files:rename/trash`: sin saber si la ruta es carpeta se asume que lo es (D); el despachador aporta `isDirectory`.
- `GET /experimental/session` lista sesiones de TODOS los proyectos: la política lo deja pasar (R) pero T4 debe filtrar la respuesta por
  ámbito. Igual con los SSE `/event` y `/global/event`.
- `GET /file/content` puede leer cualquier archivo del proyecto (también `.env`): es R en el ámbito; T4 puede añadir un filtro de nombres.
- `tasks:project:save` (instrucciones/enlaces), `memory:*` y `agentsMd:save` condicionan al agente de forma persistente: D.
- `routines:save/runNow` no se pueden acotar por carpeta a partir del id: D siempre. Activar una rutina es D; apagarla, M.
- `GET /mcp`, `GET /project*`, `GET /path`, `GET /config` quedan en X aunque sean lecturas (nombres de servidores, rutas del sistema,
  variables y cabeceras con secretos).
- `tasks:mcp:set` es X (D6: nada de MCP desde el celular), aunque solo conmute un interruptor.
- `settings:set` con un solo campo prohibido rechaza TODA la llamada, aunque traiga otros permitidos.
- Cambio respecto al prototipo: las rutas absolutas **dentro del ámbito** ya se pueden mostrar en el celular (con `~`); fuera del ámbito
  y `userDataPath` (`app:info`, vía `sanitizeResult`) nunca.
- Eventos: `CELULAR_EVENTS` (`allow`/`sanitize`/`deny`, denegar por defecto). Se descartan los de terminal, capturas de Control del PC,
  atajos y MCP; se recortan (`sanitize`) los que llevan credenciales del motor o rutas (`opencode:connection`, `tasks:server`,
  `settings:changed`, `files:changed`…).

**Cola de confirmación (`remote/confirm-queue.ts`).** FIFO, máx. 2 pendientes (la 3.ª responde `busy`), 10 peticiones nuevas por minuto
(`rate-limited`), deduplicada por `sha256(canal + payload canónico)` y dispositivo (desde F8-B67, repetir la misma llamada pendiente responde `busy`: ya no se une a ella, y no
gasta cupo). La aprobación vale SOLO para esa llamada: el resultado lleva el `digest` y el despachador debe comprobar que coincide con
lo que va a ejecutar; se consume al resolver (repetir la llamada pide otra). Solo se muestra la primera; rechazo automático a los 90 s
**desde que se muestra**; revocar o «Cortar todo» llama a `cancelAll`/`cancelDevice`. Contrato IPC: evento `remote:confirmRequest`
(`RemoteConfirmRequest`: nombre, huella de 8 hex, resumen es/en, detalle, `expiresAt`) y `remote:confirmAction {requestId, accept}`, solo
de la ventana principal (no está en `CHANNEL_ROLES` de ninguna otra). La interfaz (`RemoteConfirmHost.tsx`), el PIN y la auditoría
`remote-audit.jsonl` son de la tanda T6.

## 3 vicies bis. Protocolo v2 del control remoto (F8-B53)

Transporte multiplexado sobre el mismo DataChannel (ordenado, fiable, DTLS). **No añade superficie**: el despachador de `call`/`http`/`sub`
es inyectable y, sin él, toda trama v2 responde `unavailable`; la política «celular» (denegar por defecto) y el proxy del motor llegan en
otras tandas. Lo que sí fija este bloque:

- **Todo se valida en ambos lados** (`protocol.ts`): claves desconocidas = rechazo, ids `1..2^31-1`, canales/motores por expresión
  regular, rutas HTTP absolutas sin `..`, `//` ni separadores codificados, cabeceras solo `content-type`/`accept` sin caracteres de control.
- **Anti-repetición**: los ids de `call`/`http`/`sub` deben crecer estrictamente; uno repetido o menor es una violación (3 = desconexión).
- **Memoria acotada**: mensajes ensamblados ≤ 16 MiB (subida) / 8 MiB (bajada), ≤ 32 MiB en ensamblado a la vez, anunciados en la cabecera (`ck`)
  y verificados al final; trozo huérfano, fuera de orden o de más = violación. Salida con tope equivalente.
- **Denegación de servicio**: ≤ 32 llamadas en vuelo y 6 streams (el exceso recibe `busy`), crédito por transferencia/stream (ventana 256 KiB; un
  `credit` mayor que lo enviado es violación), cubo de 40 lecturas/s (ráfaga 120) para `call`/`http`/`sub` y red de seguridad para `chunk`/`credit`/`cancel`.
- **Reanudación sin filtrar**: el búfer circular (30 s / 2 MiB) guarda lo que el Mac YA filtró y recortó; un hueco, un reinicio o un evento que no cabe
  en una trama producen `reset` (el celular vuelve a leer el estado), nunca eventos inventados.
- **Compatibilidad**: la señalización exige `v: 3` (desde F8-B66; `v: 2` en este bloque); un celular con una PWA anterior recibe `error{code:'version'}`
  (también si su `hello` ya no tiene la forma válida) y no llega a abrir canal. Las tramas v1 de la lista blanca del prototipo siguen funcionando mientras no se retire.
- Los errores v2 solo llevan un código y un `msg` opcional de ≤ 200 caracteres escrito por el despachador; los errores internos salen como `failed`.

## 3 vicies ter. Proxy del motor y concentrador de eventos del celular (F8-B54, tanda T4)

Conecta el multiplexor (T1) con `invokeAs` (T2) y la política (T3). El despachador real vive en `src/main/remote/engine-proxy.ts`
(`EngineProxy`), el ámbito y lo aprendido en `engine-scope.ts`, las credenciales en `engine-registry.ts`, los eventos en `event-trim.ts` y
`sse-hub.ts`, y las rutas en `path-guard.ts`; `engine-host.ts` los ensambla y `service.ts` los cablea (sin `engine` toda trama v2 sigue
respondiendo `unavailable`).

- **`call` (IPC)**: se canonizan las rutas (`realpath` de toda cadena bajo claves de ruta; las relativas deben seguir dentro de `cwd`/`folder`
  tras resolver enlaces) → `decide`. R/M se ejecutan con `invokeAs` y el remitente virtual del celular; **D** espera la confirmación del Mac
  (`ConfirmQueue`; la aprobación vale solo para el `sha256` de esa llamada exacta y, si la llamada se cancela mientras espera, NO se ejecuta);
  **X** y lo desconocido responden `forbidden` con un código corto. La política se aplica otra vez sobre el payload YA validado por el esquema
  (gancho `authorize`). `remote:*` se rechaza siempre. Sin UI de confirmación (T6) el respaldo RECHAZA toda acción D.
- **`http` (sidecar)**: el `fetch` es del main y la cabecera `Authorization` (Basic) la pone el Mac; el celular solo manda `content-type`/`accept`.
  `directory` debe ser absoluto y se sustituye por su `realpath` antes de decidir y de reenviar (un enlace dentro del ámbito que sale fuera
  acaba en `out-of-scope`); `path` de `GET /file` y `/file/content` debe quedar dentro del directorio real; los `file://` y `source.path` de un
  prompt se resuelven igual y no pueden ser sensibles. `GET /file/content` rechaza archivos sensibles aunque la política lo permita
  (`path-guard.ts`: `.env*` salvo `.example/.sample/.template`, claves y almacenes `.pem .key .p12 .pfx .keystore .jks .kdbx`, `id_*` sin `.pub`,
  `.ssh .aws .gnupg .kube .docker`, `.git/config` y `.git/hooks`, `.npmrc .netrc .git-credentials`, credenciales de gcloud/gh/opencode, Llavero;
  se comprueba la ruta léxica Y la real, de modo que `notas.txt -> .env` no cuela). Los listados (`/file`, `/find`, `/find/file`) quitan esos
  archivos y `GET /session`, `/experimental/session` y `children` se filtran por ámbito; `provider.list`/`config.providers` salen con una lista de campos
  permitidos (`publicProviderList`, F8-B551): sin `key`, `options`, cabeceras ni contenido de variantes, y con la dirección solo si es la oficial.
  Un campo nuevo del motor no llega al celular hasta añadirlo ahí.
  La ruta debe venir en su forma única (`isCanonicalPath`, F8-B552): política, permisos, motor y filtro comparan la misma cadena, y una barra
  final, `%` o `..` se rechazan. Todo error hacia el celular (HTTP, IPC, eventos e historial) pasa por `public-error.ts`, que solo deja campos
  permitidos: el motor cita entero el archivo de configuración mal escrito. Los contratos IPC que declaran un error dentro de un resultado
  correcto están en `RESULT_ERRORS` (F8-B553): uno nuevo que lleve texto del motor o del sistema debe añadirse ahí.
  Cuerpo ≤ 12 MiB, respuesta ≤ 6 MiB (`too-large`), 120 s de tope y cancelación con el `AbortSignal` de la conexión. La política recibe lo que
  necesita (directorio de la sesión, tipo del permiso, modelos de `provider.list`) aprendido de respuestas y eventos YA filtrados; solo se
  consulta al motor, y solo para directorios dentro del ámbito, cuando `decide` lo pide.
- **Credenciales**: `opencode:connection`, `opencode:restart`, el evento `opencode:connection` y `tasks:start` salen con
  `baseUrl = lazunox://engine/main` o `lazunox://engine/task/<token>` y `authorization = ''`; el token es opaco (96 bits), estable por carpeta y su
  mapeo está solo en el Mac; caduca con «Cortar todo», el apagado a los 30 min y el cierre del servicio (no al soltar el Wi-Fi unos segundos,
  para que una reconexión no deje al celular con un token muerto). Red de seguridad: todo texto de una respuesta, error o evento pasa por
  `registry.scrub`, que tacha el valor `Authorization`, su base64, `usuario:clave` y la clave.
- **Eventos**: UN stream de subida por motor y bajo demanda (`client.global.event()` del SDK v2, al llegar un `sub`), cerrado cuando no queda
  ningún dispositivo. Lista blanca de tipos (`session.* message.* permission.* question.* todo.* file.edited vcs.branch.updated
server.connected global.disposed`), solo del ámbito (los servidores de tarea, solo de su carpeta), salidas de herramientas recortadas a 4000
  caracteres y publicación en el `EventLog` con `seq`. Si el stream de subida se reconecta se marca un hueco (`reset`). El bus de la app
  (T2) alimenta el motor `main` con `CELULAR_EVENTS` (`deny` por defecto) y recorte por canal (`tasks:server`, `settings:changed` sin
  `opencodeBin`, `browser:*` solo de carpetas del ámbito); también llega con la ventana cerrada.
- **Puerto estable (D1)**: el primer puerto libre se guarda en `remote.bin` (cifrado, junto a los dispositivos); si está ocupado se usa otro sin
  pisar el guardado. El HTTP sigue sin cifrar en la LAN (riesgo aceptado hasta el HTTPS de la fase 2).
- **Forma de `res` de `http`** (contrato para el shim de `fetch`, T5): `{status, contentType?, body, encoding?: 'base64'}`; `/event` y
  `/global/event` no se sirven por `http` (`unsupported`): el celular usa `sub`, y cada `ev` lleva `oc = type` y `p = {directory, id?, properties}`.
- **Límites conocidos**: los diffs (`/session/{id}/diff`, `/vcs/diff`) y el texto de los mensajes pueden contener secretos que el agente leyó;
  solo se tachan las credenciales del motor. La confirmación de acciones D depende de la UI de T6.

## 3 vicies quater. Confirmación en el Mac, PIN y auditoría del control remoto (F8-B55, tanda T6)

Todo se aplica **dentro del canal ya autenticado** (secreto de dispositivo) y **antes** de cualquier llamada; el celular no puede invocar nada de esto
(`remote:*` está en X en la política y el despachador lo rechaza; `remote:confirmAction` solo existe para la ventana principal).

- **Confirmación de cada conexión nueva (D3) — OPCIONAL desde F8-B66**: con el ajuste «Pedir confirmación en el Mac en cada conexión» (Ajustes › Celular;
  **apagado por defecto**) o la política `requireConnectionConfirm`, al reconectar un dispositivo ya vinculado el canal queda en «esperando confirmación» sin
  acceso hasta que el dueño pulsa «Permitir» en el Mac; con el ajuste apagado entra directamente a la fase de PIN, sin ningún diálogo en el Mac (la defensa
  contra un intermediario es ahora el handshake ligado a las huellas, §3 tricies, que es lo que hacía necesaria la pregunta). **Un dispositivo sin PIN
  SIEMPRE confirma**, aunque el ajuste esté apagado: si no, un secreto robado de un vínculo sin PIN (antiguo o tras «Restablecer PIN») bastaría para fijar un PIN
  nuevo y entrar. Opción «Recordar 12 h» por dispositivo (solo tiene efecto con el ajuste encendido; apagarlo la borra); caducada, se vuelve a pedir. La política
  manda: forzada, el interruptor queda desactivado. Vincular un dispositivo nuevo ya es la confirmación (con código de 6 dígitos) y se confirma SIEMPRE.
- **Diálogo** (`RemoteConfirmHost.tsx`): nombre y huella (8 hex de sha256 del `deviceId`), acción en es/en, detalle, hora, cuenta regresiva; «Rechazar» enfocado,
  «Permitir» activo tras 1,5 s, rechazo automático a los 90 s. Sin ventana principal: `dialog.showMessageBox` sin padre (Rechazar por defecto) + rebote del
  Dock y notificación; si el diálogo falla o lanza, **se rechaza**. Las confirmaciones usan la cola de T3 (máx. 2 pendientes, 10/min, aprobación ligada a la llamada exacta).
- **PIN (D4)**: el celular fija un PIN de 6 dígitos con `pin-set` al vincular (o en la primera conexión de un dispositivo anterior sin PIN). El Mac guarda solo
  `scrypt(pin, sal)` (N=2^15, r=8, p=1, sal de 16 bytes por dispositivo) dentro de `remote.bin` (cifrado con `safeStorage`); nunca el PIN, nunca en logs ni auditoría.
  `pin-verify` se comprueba en tiempo constante. Cada fallo suma un retardo (1, 2, 4… hasta 30 s) durante el cual no se verifica; **5 fallos seguidos (persistidos, no se
  reinician al reconectar) revocan el dispositivo**. Cambiar el PIN exige «Restablecer PIN» desde el Mac. Reconectar con actividad hace <5 min no repite el PIN; en frío sí
  (con la política `requirePin:true` nunca hay reconexión «en caliente»). **El plazo de validez del vínculo se renueva cuando el acceso se abre** (PIN correcto o reconexión
  en caliente), no al presentar la clave (H11): quien solo tiene la clave y no pasa del PIN ya no mantiene vivo un vínculo.
- **Bloqueo por inactividad**: tras 5 min sin llamadas del celular (los `ping` y los eventos no cuentan) el Mac vuelve a exigir el PIN (`locked{why:'inactive'}`);
  mientras tanto descarta todo lo que no sea lectura (`isRead`, inyectable; sin clasificador no se atiende nada) y no entrega eventos ni suscripciones. **Cualquier bloqueo
  (por inactividad o «Bloquear ahora») cierra las suscripciones ya abiertas (H3)**: el Mac manda un `res` de error por suscripción, descarta los eventos en cola y `drain`
  no emite sin el acceso abierto (`canEmit`); tras el PIN, el celular vuelve a suscribirse con `since` y recupera lo pendiente del búfer.
- **«Cortar todo» y «Quitar todos» (H6)** borran también «Recordar 12 h» y la actividad reciente en memoria: al reactivar el mismo día no hay reconexión «en caliente» ni confianza de 12 h.
- **Sin acceso, nada**: con confirmación o PIN pendientes solo se atienden `ping`, `pin-set` y `pin-verify`; `call`/`http`/`sub`/`req` responden `forbidden` sin llegar al despachador ni al motor.
- **Auditoría** `userData/remote-audit.jsonl` (rotada a 2 archivos de ≤ 256 KiB): vinculaciones, conexiones, confirmaciones (aprobadas/rechazadas/caducadas), revocaciones,
  fallos de PIN (solo el contador), bloqueos y llamadas rechazadas por la política (**solo canal y clase `X`**, nunca payload ni rutas). Los campos se filtran contra una lista
  cerrada (huella de 8 hex, nombre saneado, canal con alfabeto restringido); cualquier otro dato se descarta. Visible en Ajustes › Celular › Actividad (filtro por dispositivo).
- **Trazabilidad de cambios**: `ipc-remote.ts` añade `remote:setRemember`, `remote:resetPin`, `remote:auditList` y el evento `remote:confirmDismiss` (todos X/deny para el celular, con esquema).
- **Límites conocidos**: el PIN de 6 dígitos solo resiste por el tope de 5 fallos + retardo (el atacante ya necesita el secreto de dispositivo); el diálogo nativo de respaldo no se cierra solo a
  los 90 s (la cola ya rechazó); la clasificación de lecturas para el bloqueo la debe aportar el despachador (T4).

## 3 vicies quinquies. PWA completa del celular (F8-B56, tanda T5)

La misma interfaz React de `src/renderer/src` corre en el navegador del celular (o de un escritorio) con shims de `window.api` y `fetch` sobre el
DataChannel. **No cambia ninguna regla del Mac**: todo lo que el celular puede hacer lo sigue decidiendo `decide` (política «celular»); ocultar un botón
en la interfaz es solo comodidad, nunca el control.

- **Carga después de autenticar**: el arranque ligero (`pwa/src`, ~25 KB gzip) vincula, autentica y pide confirmación/PIN; solo cuando el Mac da acceso
  (`unlocked`) descarga `app/entry.json` (nombres con huella de JS/CSS, validados con una lista de caracteres y prefijo `assets/`) y arranca la interfaz.
  Antes de eso no existe en la página nada de la interfaz completa. Si la carga falla o tarda >25 s se queda la interfaz ligera de respaldo.
- **Aislamiento de las dos capas**: la capa ligera (vinculación, PIN, «confirma en tu Mac», reconectando, sin conexión) vive en un **shadow root**; sus
  estilos globales no tocan a la interfaz completa ni al revés. Mientras tapa (`cover`) la interfaz completa queda `inert`. El bloqueo a los 5 min lo decide
  el Mac (`locked{why:'inactive'}`): la capa ligera vuelve a tapar y pide el PIN sin recargar; al desbloquear se reanudan los eventos con `since`.
- **`window.api`**: se arma con el MISMO código que el preload (`src/preload/window-api.ts`: `makeBridge` + los `build*Api`), sobre un `ipcRenderer` falso:
  `invoke` → `call{ch,p}` y la respuesta vuelve como `IpcResult`; `on` → bus de eventos remoto. La lista de canales sigue siendo la de `src/shared/ipc*.ts`;
  `window.api.platform = 'remote'`. **`window.fetch`** solo intercepta `lazunox://engine/…` (el resto va al `fetch` original y la CSP solo deja `'self'`).
- **El celular nunca ve credenciales**: lo que recibe ya viene con `authorization = ''` y `baseUrl = lazunox://engine/…`; el shim reenvía solo `content-type`
  y `accept` (aunque el SDK ponga `Authorization`, no sale hacia el Mac).
- **Errores tipados** (`RemoteLinkError`: `disconnected`, `forbidden`, `locked`, `denied`, `expired`, `unavailable`, `busy`, `rate-limited`, `too-large`…) con
  texto es/en; `forbidden` + detalle `locked` = PIN pedido, `rejected` = el dueño dijo que no. **Las mutaciones nunca se reintentan solas**: un fallo es definitivo
  y el `AbortSignal` solo envía `cancel`.
- **Esperar una acción «D»**: la interfaz no sabe cuáles lo son, así que cualquier llamada que tarde >1,5 s muestra «Esperando a tu Mac…» (hasta 90 s). Si el Mac rechaza o
  caduca, la acción falla con `denied`/`expired`; nunca se ejecuta por el simple paso del tiempo.
- **Contexto no seguro** (HTTP en IP local): se rehacen `crypto.randomUUID` (lo usa la vigilancia de archivos de Code) y `navigator.clipboard.writeText`
  (`execCommand('copy')`; la lectura del portapapeles se rechaza). Solo si faltan.
- **Servidor estático** (`lan-server.ts`): `.gz` precomprimido con `Content-Encoding` solo para texto y solo si el cliente acepta gzip (el `.gz` no se pide directamente);
  `Cache-Control: immutable` **solo** para archivos con huella de Vite (8 caracteres con dígito/mayúscula, `assets/…`); `index.html`, `entry.json` y lo demás `no-store`;
  sin service worker ni manifest; MIME correctos (`.js .css .svg .woff2 .map .json`). CSP: `default-src 'none'`, `script-src 'self'` (sin inline ni eval), `img-src 'self' data: blob:`,
  `font-src 'self'`, `connect-src 'self' ws://host`, sin `worker-src`. Los estáticos van por HTTP normal (no por el DataChannel); no cuentan para el límite de 2 sockets de
  señalización y siguen sujetos a la comprobación de `Host` (421) y a GET/HEAD.
- **Sin terminal, diálogos, `openExternal`, vista nativa ni actualizador**: la superficie `remote` de `platform-caps` los oculta (y el Mac los rechaza igualmente: `pty:*`, `dialog:*`,
  `app:openExternal`, `browser:attach`, `app:update*` son X). Los enlaces se abren en una pestaña del propio navegador del celular (`noopener`, solo `http(s)`).
- **Peso**: sin xterm, `highlight.js` con 15 lenguajes, Tareas/Rutinas/Ajustes y el diccionario inglés en trozos aparte.
- **Límites conocidos**: el HTTP de la LAN sigue sin cifrar (riesgo aceptado hasta el HTTPS de la fase 2): un intermediario activo justo cuando el celular abre la página podría alterar el JS que se sirve
  (y leer el secreto o el PIN desde él; ver §3 tricies); las defensas son el handshake ligado a las huellas DTLS (cubre la conexión, no el código de la página), el código de 6 dígitos, el PIN, la
  confirmación opcional de cada conexión y que todo lo peligroso se confirma en el Mac. `style-src` conserva `'unsafe-inline'` (estilos en línea de React).
  El código de la interfaz completa llega al celular por una conexión no autenticada; los datos del celular (conversaciones) solo viajan por el DataChannel cifrado.

## 3 vicies sexies. Caducidad de vínculos y política de la organización del control remoto (F8-B57)

**Secreto de dispositivo.** El celular guarda el secreto (32 bytes aleatorios); `remote.bin` (cifrado con `safeStorage`)
guarda SOLO su sha256. Con 256 bits de entropía un sha256 simple basta (no hay diccionario que atacar), por eso no se
cambió el hash ni hubo que migrarlo. **Desde v3 ese hash es material de clave** (`K = HKDF(hash)` autentica al celular, §3 tricies): quien descifre `remote.bin`
puede autenticarse como el celular (antes el hash solo no servía para entrar). `remote.bin` sigue cifrado con `safeStorage` (Llavero) y el hash no sale del almacén
(`authKey` devuelve la derivación); quien puede descifrarlo ya controla el Mac. Ni el estado de Ajustes, ni la auditoría, ni los registros incluyen el secreto ni su
hash (prueba en `devices-store.test.ts`).

**Caducidad por dispositivo** (`devices-store.ts`). Cada vínculo tiene `ttlDays` (30, 90 —por defecto—, 365 o `null` = nunca,
SOLO desde el Mac: `remote:setDeviceTtl`, canal clase «X», no invocable desde el celular) y `renewedAt`. Caduca a
`renewedAt + ttlDays`; el plazo se renueva y se apunta `lastUsedAt` cuando el acceso se abre (`touch`: PIN correcto o reconexión en caliente), no al presentar la clave. Un vínculo caducado:

- se rechaza tras el handshake con `auth-failed {why:'expired', proof}` y se audita (`expired`); el celular debe
  volver a vincularse. `expired` solo se dice a quien supera el handshake (el Mac ya verificó la prueba del celular, así que puede probar quién es con `proof`, y el celular
  solo borra su vínculo ante una prueba válida); con una clave mala o un intermediario sigue siendo `auth-failed` a secas, sin prueba (no revela si el dispositivo existe ni si caducó);
- sigue visible en Ajustes › Celular (`Caducado`, con su fecha) hasta que se quita; no ocupa hueco al vincular otro;
- si al reconectar quedaban 7 días o menos, `authed` lleva `expiring:true` (y `expiresAt`, el vigente: no se renueva hasta abrir el acceso) para que el celular avise.
  `remote.bin` anterior (campo `lastSeenAt`, sin `ttlDays`/`renewedAt`) se migra al leerlo: 90 días contados desde ese momento
  (no caducan de golpe) y se reescribe de inmediato. Ajustes muestra último uso y caducidad, el plazo de cada celular,
  «Quitar» y «Quitar todos» (con confirmación; audita `revoked-all`).

**Política de la organización** (`org-policy.ts`, `docs/POLITICA-ORGANIZACION.md`). Bloque `remote` del mismo `managed.json`
de Tareas. FAIL CLOSED: archivo presente pero ilegible/inválido, `remote` que no es un objeto o `enabled` distinto de `true`
⇒ el control remoto queda deshabilitado y Ajustes lo explica («Bloqueado por la política de tu organización»). La política
manda sobre los ajustes del usuario; la app no tiene ninguna forma de cambiarla ni de saltársela, y en la app empaquetada
se ignora la variable `LAZUNOX_MANAGED_POLICY` (solo vale en desarrollo). Se relee cuando el archivo cambia: al activar, en
cada conexión (señalización y autenticación) y cada 5 s mientras está encendido; `enabled:false` corta de inmediato las
conexiones vivas (`stopAll`, auditoría `policy-blocked`). `allowRemember:false` borra los vínculos al activar y al cortar;
`allowConfirmRemember12h:false` quita «Recordar 12 h»; `requirePin:true` exige el PIN en cada conexión (sin reconexión en
caliente); `requireConnectionConfirm:true` (F8-B66) obliga a confirmar en el Mac cada conexión de un celular ya vinculado (ausente = `false`; un valor raro o un
archivo inválido = `true`, fail closed); `maxDevices` y `deviceTtlDays` recortan los límites de fábrica (el plazo efectivo es el menor).
**No verificado**: nada con Jamf/Intune reales, ni con `managed.json` escrito por root en `/Library` (las pruebas usan archivos
temporales).

## 3 vicies septies. Interfaz de celular y bloqueo manual (F8-B58, tanda T7)

- **Trama `lock`** (cliente → Mac): validada estrictamente (sin claves extra), solo con el canal autenticado (si no, cuenta como violación). `AccessGate.lockNow()` pasa a `verify-pin` SIN el modo «lecturas permitidas» del bloqueo por inactividad: no se atiende nada hasta verificar el PIN (con los mismos 5 fallos y retardos). Auditado como `locked`. No amplía privilegios: solo los reduce.
- **Desvincular** en el celular borra el secreto local y recarga; no avisa al Mac (la revocación sigue siendo desde sus Ajustes).
- La interfaz móvil no añade canales ni rutas: reutiliza los de la política «celular». En Ajustes del celular no se ofrecen proveedores/claves (X), reinicio del servidor ni instrucciones globales (D); no se pide `provider.auth` desde el celular.

## 3 vicies octies. Code en pantalla de celular (F8-B59, tanda T8)

Solo interfaz: no se abre ningún canal ni ruta nuevos; todo lo que hace Code en el celular pasa por la política «celular» ya existente.

- **Qué se ofrece depende de la política, pero el Mac manda**: la pantalla del celular no ofrece «siempre» (`permission.reply always` es X) ni «una vez» para permisos que la política manda confirmar (`external_directory` y cualquier tipo desconocido = D): muestra «Apruébalo en el Mac». `src/shared/remote/mac-confirm.ts` es solo un espejo para avisar a la persona; `mac-confirm-parity.test.ts` lo compara con `decide()`. Si se desfasara, la política sigue decidiendo.
- **Adjuntos**: solo partes `data:` con los límites de Chat (5 MB imagen, 10 MB PDF, 1 MB texto, 15 MB total, 5 archivos); `doSend` filtra `file://` de los adjuntos desde el celular. Las menciones `@archivo` siguen siendo `file://` bajo el directorio de la sesión (la política lo acota).
- **Archivos**: crear/renombrar/borrar de UN archivo es M; carpetas o varios, D (confirmación en el Mac, con aviso previo). `.git` sigue protegido. «Abrir en…» (`editors:open`) no se ofrece (X).
- **Navegador del agente**: solo `browser:state` y `browser:capture` (R, ámbito por dueño). `captureForUi` no comprueba que la pestaña pertenezca al dueño indicado (solo la política lo hace con el `owner`): pendiente de endurecer en main.
- **Foco/teclado**: sin atajos de teclado en el celular; el permiso ya no escucha 1/2/3.

## 3 vicies novies. Celular integrado (F8-B60)

Sin cambios de superficie de ataque: solo interfaz. Code en el celular usa los mismos canales que en F8-B59 (la política no cambia; `policy.ts` intacto). Cambios, Archivos y el navegador del agente (solo vista) siguen ejecutando las mismas llamadas; solo cambia dónde se dibujan (pantallas de la pila de navegación). El historial del navegador solo guarda marcas `{lazunoxNav:true}` sin datos. Los permisos nuevos se llevan a la vista (el usuario siempre ve la tarjeta antes de decidir).

## 3 tricies. Autenticación mutua ligada a las huellas DTLS y reconexión sin confirmación obligatoria (F8-B66, protocolo v3)

**Qué cambia y por qué.** Hasta v2 el celular mandaba `auth{deviceId, secret}` dentro de un DataChannel cuyo par DTLS nadie comprobaba (las huellas viajan por `ws://` plano), así
que un intermediario en la LAN (ARP/AP falso) que terminara dos DTLS podía leer el secreto y el PIN; por eso el Mac pedía «Permitir» en cada conexión. v3 quita la causa en vez del
síntoma: **ninguna credencial viaja** y la autenticación va ligada a las huellas DTLS que ve cada pila. Código: `src/shared/remote/handshake.ts` (TypeScript puro, `@noble/hashes`; lo
usan igual el Mac y la PWA), `peer-session.ts` (Mac) y `pwa/src/client.ts` (celular).

**Base verificada: la pila DTLS comprueba la huella del SDP.** El diseño solo vale si libdatachannel verifica el certificado del par contra la huella de su SDP remoto (el navegador lo
hace siempre). Se comprobó con la librería real (`node-datachannel` 0.33.4, `rtc-fingerprint.test.ts`): con una huella falsa en el offer (lado Mac) o en el answer (lado celular) el canal NO
abre; sin manipular, abre y `remoteFingerprint()` coincide con la huella del SDP. `disableFingerprintVerification` es `false` por defecto y no se toca. Defensa en profundidad (`rtc.ts`): al abrir
el canal se compara `remoteFingerprint()` con la huella estricta del offer aplicado; si no casan, se cierra antes de que exista sesión.

**Mecanismo** (`handshake.ts`; pruebas en `handshake.test.ts`, con vectores fijos calculados aparte con HKDF/HMAC de Python):

- _Huellas estrictas_ (`sdpFingerprintStrict`): se recogen TODAS las `a=fingerprint`; si hay alguna que no sea `sha-256`, un valor mal formado, o dos valores distintos, se rechaza. Con dos
  huellas distintas el intermediario podría poner la real en la primera línea (la que hasheamos) y la suya en otra (la que verifica la pila).
- _Claves_ (HKDF-SHA256, sal fija de versión): reconexión `K = HKDF(sha256(secreto))` (el celular parte del secreto que ya guarda; el Mac, del hash que ya guarda: **los celulares vinculados siguen
  sirviendo sin volver a vincular**); vinculación `K = HKDF(q)` con `q` el secreto del QR, que nunca sale del celular (el `hello` lleva `qid = HKDF(q, "pair-id")`).
- _Transcript_ con alfabetos cerrados: modo, id, huella del offer (celular), huella del answer (Mac), dos nonces de 32 B frescos y, solo al vincular, compromiso y revelaciones del código. Cada lado usa
  las huellas **de su propia pila** (`localDescription`/`remoteDescription` en el celular; el offer aplicado y el answer generado en el Mac). `c2h` (celular → Mac) y `h2c` (Mac → celular) usan etiquetas
  distintas: una prueba no se puede reflejar como la otra.
- _Tramas_: `hs1` (celular) → `hs2` (Mac) → `hs3` (celular) y el Mac contesta con `proof` en `authed`/`pair-pending`/`auth-failed{why:'expired'}`. El celular **no manda el PIN ni nada más hasta verificar `proof`**, y
  descarta cualquier otra trama antes (cierra con «respuesta no válida»). Un solo intento, 10 s para todo el handshake, `hs*` fuera de orden = corte inmediato, `auth` antiguo = violación. El Mac con un
  dispositivo desconocido usa una clave de relleno aleatoria y hace el mismo trabajo (resultado siempre `auth-failed`).
- _Código de 6 dígitos con compromiso previo_: el celular se compromete a `rp` (`cm = sha256(rp)`) antes de ver `rm`; el Mac revela `rm` antes de ver `rp`. Un intermediario que conoce `q` no puede elegir su
  certificado después de ver el del otro lado (sin compromiso bastaban ~2^10 certificados por cumpleaños, y libdatachannel probablemente reutiliza el certificado): le acierta al azar con prob. 1e-6 por
  intento; 5 fallos (de `qid` o de vinculación) anulan el QR (`pairMaxFails`), y el dueño compara.
- _QR_: un `qid` ajeno ya no consume el QR (antes cualquier `hello` falso lo quemaba: DoS de H8); solo un `hs3` correcto lo consume; un único intento de vinculación en curso; un fallo cuenta solo si el canal llegó a abrirse.
- _Fallos sin prueba no borran nada en el celular_: `auth-failed` sin `proof`, `signal-error invalid` y `bye revoked` previo a la prueba son inyectables por un intermediario; el celular muestra «No se pudo verificar tu Mac» o
  «Tu Mac no reconoció este celular» con «Reintentar»/«Olvidar vinculación», y solo borra sus credenciales ante una prueba válida (`expired` con `proof`, `bye revoked` tras verificar).
- _Versión_: `PROTOCOL_VERSION = 3`; una pestaña anterior recibe `error{code:'version'}` y se recarga sola UNA vez (marca en `sessionStorage`); las anteriores a esta versión no saben recargarse y muestran
  «Versión incompatible» (recargar a mano una vez). No se mantiene la vía antigua: no hay degradación posible.

**Confirmación por conexión opcional.** Con el handshake ligado a las huellas, para un dispositivo ya vinculado **con PIN** el Mac deja de pedir «Permitir» en cada conexión. Queda el ajuste «Pedir confirmación en el Mac en cada
conexión» (apagado por defecto, `devices-store` → `remote.bin`) y la política `requireConnectionConfirm` de `managed.json`. Se conservan la confirmación de la vinculación (siempre), el PIN (5 fallos revocan), el bloqueo por
inactividad, la caducidad, la revocación y la auditoría `connected`; un dispositivo sin PIN siempre confirma. Detalle y pruebas en §3 vicies quater y §3 vicies sexies.

**Auditoría**: `auth-bad-proof` («intento de conexión sin la clave correcta, posible intermediario») con la huella del `deviceId` que dijo ser; nunca secretos ni claves.

**Qué NO cubre (riesgo residual documentado).**

- _Solo red local_: el servidor se liga a la IP privada y no hay STUN/TURN; fuera de casa hace falta la fase 2 (`docs/REMOTO-FASE2.md`). El handshake no depende del transporte: un Worker de señalización o un relé TURN
  comprometido es un «intermediario» más y queda cubierto porque no tiene `K`; `qid` sirve de identificador de sala (el Worker nunca ve `q`). Con la PWA en otro origen el Mac tendrá que aceptar `v` N y N-1.
- _Código de la página alterado al cargarla_: la PWA se sirve por HTTP; `index.html`/`entry.json` van con `no-store`, pero un intermediario activo justo cuando el celular abre la página puede servir JavaScript propio
  en el mismo origen, que lee el secreto de `localStorage` y captura el PIN mientras se escribe. Ningún protocolo dentro de la página lo evita (y la confirmación por conexión tampoco: el atacante usaría la
  conexión legítima del dueño). Solo lo arregla el HTTPS de la fase 2.
- _Celular comprometido o desbloqueado_ con la página abierta y actividad de menos de 5 min: entra sin PIN (reconexión «en caliente»); la política `requirePin:true` lo cierra.
- _`remote.bin` descifrado_: el hash del secreto es ahora material de clave (ver §3 vicies sexies).
- _Secretos capturados antes de esta versión_ (por la vía antigua) siguen siendo válidos, porque la clave se deriva del mismo secreto: si preocupa, «Quitar todos» y volver a vincular una vez.
- _`sdpFingerprintStrict` ante navegadores raros_: si un navegador pusiera varias huellas distintas o no `sha-256`, la conexión se rechaza (falla cerrado); probado con los SDP de libdatachannel, **pendiente de
  la prueba manual con un iPhone/navegador real** (paso 1 de `docs/REMOTO-PRUEBA-MANUAL.md`).

**Numeración de esta sección.** Desde F8-B66 las secciones del remoto van en orden y sin duplicados: B53 = «3 vicies bis», B54 = «3 vicies ter» (proxy), B55 = «3 vicies quater» (confirmación/PIN), B56 = «3 vicies quinquies» (PWA),
B57 = «3 vicies sexies» (caducidad y política), B58 = «3 vicies septies», B59 = «3 vicies octies», B60 = «3 vicies novies», B66 = esta. Las entradas de `CHANGELOG-FASE8.md` anteriores a F8-B66 que citan «vicies ter/quater/quinquies»
usan los nombres antiguos (B55 se llamaba «vicies ter», B57 «vicies quater», B58–B60 «vicies quinquies»).

## 4. Paquete (`electron-builder.js`)

Config en JS (no YAML) para poder decidir firma real vs. ad-hoc según variables de entorno —
ver `electron-builder.js` y `docs/DISTRIBUCION.md` (guía paso a paso para el usuario).

Fuses: `RunAsNode` **off**, `EnableNodeOptionsEnvironmentVariable` **off**,
`EnableNodeCliInspectArguments` **off**, `EnableEmbeddedAsarIntegrityValidation` **on**
(hash del asar en `Info.plist`), `OnlyLoadAppFromAsar` **on**, `EnableCookieEncryption` **on**,
`GrantFileProtocolExtraPrivileges` **off**.

- **Sin `CSC_NAME`/`CSC_LINK` (por defecto, `npm run package` local):** firma ad-hoc
  (`identity: '-'`), `hardenedRuntime: false`, sin entitlements ni notarización. Sin volver a firmar
  después de que electron-builder toque los fuses, macOS mataría el binario al abrir; el ad-hoc
  evita eso pero Gatekeeper rechaza el `.app` fuera de esta máquina (`spctl -a -vvv` → `rejected`,
  esperado).
- **Con Developer ID (`CSC_NAME` o `CSC_LINK`):** se omite `identity` (electron-builder usa las
  variables `CSC_*` automáticamente), se activa `hardenedRuntime` y se firma con
  `build/entitlements.mac.plist` (`entitlements`/`entitlementsInherit`) — JIT de V8, red
  cliente/servidor y `disable-library-validation` (necesario para que el addon nativo precompilado
  de `node-pty` cargue bajo hardened runtime). Los binarios embebidos `cu-helper` y `lazunox-disclaim`
  se listan en `mac.binaries` para que quede explícito que también se firman.
- **Control remoto (F8-B48):** `node-datachannel` es un addon nativo (`@node-datachannel/darwin-arm64/node_datachannel.node`):
  va en `asarUnpack` (`node_modules/@node-datachannel/**`) y electron-builder lo firma como cualquier otro Mach-O. La PWA compilada
  (`pwa/dist`) va por `extraResources` → `Contents/Resources/pwa` (solo si existe al empaquetar).
- **Notarización:** hook `afterSign` propio (`build/notarize.js`, usa `@electron/notarize`
  directamente) en vez de la opción `mac.notarize` de electron-builder, para loguear con claridad
  cuándo se omite. Solo notariza si `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` y `APPLE_TEAM_ID` están
  en el entorno; si no, lo salta con un mensaje y el build ad-hoc sigue funcionando igual que antes.

## 5. Riesgos conocidos / pendiente

- El token del MCP viaja en `OPENCODE_CONFIG_CONTENT` del servidor de acceso total (oculto a su
  bash por el plugin `lazunox-env`). Otro proceso del mismo usuario **sin sandbox** (p. ej. el bash
  del modo Code) podría leer ese entorno (`ps eww`) y llamar al MCP. Mitigación futura: verificar el
  PID del cliente TCP (que sea descendiente del servidor de acceso total) o un canal por socket Unix.
- El `cu-helper` no es un bundle con identidad propia (lección 7): los permisos siguen siendo de
  Lazunox.app.
- ✅ **Corregido** — El PTY de la terminal integrada ya no hereda los permisos de Lazunox: se lanza
  con `lazunox-disclaim` igual que los `opencode serve` (`src/main/pty/service.ts`, §3 arriba).
- Sin Developer ID + hardened runtime + notarización configurados (ver `docs/DISTRIBUCION.md`): cada
  build ad-hoc cambia la identidad y macOS olvida los permisos concedidos. La config ya soporta
  ambos casos (`electron-builder.js` + `build/notarize.js`); falta que el usuario aporte su propio
  Developer ID Application.
- **Control remoto (F8-B66)**: la PWA se sirve por HTTP en la LAN, así que un intermediario activo justo cuando el celular abre la página puede servir código propio (leer el secreto, capturar el PIN); el handshake v3 protege la
  conexión, no el código de la página. Solo lo arregla el HTTPS de la fase 2 (`docs/REMOTO-FASE2.md`). Mientras tanto la LAN es un requisito de confianza: no usar el control remoto en redes públicas o de invitados. Ver §3 tricies.

## 3 tricies bis. Arreglos de la auditoría del control remoto (F8-B67)

Auditoría de solo lectura del 2026-10-03 sobre el remoto v3; aquí los hallazgos corregidos (cada uno con una prueba que reproduce el ataque y fallaba antes del arreglo).

- **Archivos sensibles en todas las lecturas (hallazgo 1).** `isSensitiveEither` ya no solo cubre `/file/content`, `/file`, `/find*` y adjuntos: también `tasks:previewFile`, `git:diff` con `path`
  (rechazo `sensitive-file`, por nombre léxico y real), y los diffs se filtran **por nombre de archivo** en las respuestas de `git:diff`, `GET /vcs/diff`, `/vcs/diff/raw` (por bloques del diff),
  `/session/{id}/diff`, `/file/status`, `/vcs/status`, `summary.diffs` de los mensajes y el evento `session.diff` (`diff-filter.ts`). Lista ampliada: `.envrc`, `.env-*`, `.env_*`, `*.tfvars` (`.json`), `.vault*`.
  Límite: lo que el agente lea con una herramienta (`cat .env` en `bash`) sigue pudiendo salir en el texto de los mensajes (hallazgo 2).
- **Confirmaciones que muestran lo que se aprueba (hallazgo 5).** El detalle del diálogo incluye los `patrones` de `tasks:rules:add`, el comando/rutas/patrones del permiso (aprendidos del motor) en
  `POST /permission/.../reply`, el conjunto `permission` de `POST`/`PATCH /session`, prompt y horario de `routines:save` y el contenido de AGENTS.md, memoria e instrucciones. Todo texto del celular pasa por
  `confirm-detail.ts`: sin saltos ni caracteres de control/dirección, sin secretos (`redact-patterns`), máx. 240 caracteres por línea y 12 líneas (resumen «… (+N)»); la cola lo aplica otra vez (doble red).
- **Rutas fuera del ámbito en canales R (hallazgo 9).** `settings:get` (sin `opencodeBin`; `recentFolders` solo del ámbito), `tasks:trusted:list` (solo del ámbito) y `tasks:policy` (sin `source` ni
  `allowedFolderRoots`) usan el mismo recorte que `settings:changed`; `sanitizeResult` recibe el predicado de ámbito y, sin él, cierra por defecto.
- **Acciones M acotadas y con rastro (hallazgo 10).** `git:createWorktree` pasa a **X** (creaba `../.repo-worktrees/` fuera del proyecto; el celular no lo usa). `routines:delete`, `routines:toggle` (apagar),
  `tasks:tasks:forget` y `tasks:restore:forget` exigen que la carpeta de la rutina/tarea esté en el ámbito (el despachador la averigua con `routines:list`/`tasks:tasks:list`; desconocida = `scope-unknown`).
  **Toda acción M ejecutada** (IPC o HTTP) deja `action-run` en `remote-audit.jsonl` con canal (plantilla de ruta, sin ids) y clase, dispositivo y nombre; nunca payload. Ojo: ocupa espacio del registro rotativo.
- **Una aprobación, una ejecución (hallazgo 7).** Una llamada D idéntica a otra pendiente ya no se une a ella: responde `busy`. El digest de lo aprobado se compara con el de lo que de verdad se ejecuta
  (IPC: el payload ya validado por el esquema en `authorize`, de un solo uso; HTTP: método, ruta, query y cuerpo enviados al motor frente a una copia tomada al pedir la confirmación); si difiere, `digest-mismatch`.
- **Documentación (hallazgo 12).** §3 vicies queda marcada como histórica y corregida (lista blanca v1, «nunca rutas absolutas», tabla de amenazas) y `REMOTO-FASE2.md` ya no dice que el secreto esté en `IndexedDB`
  (hoy `localStorage`; `IndexedDB` es el plan de la fase 2).

**Pendiente (no tocado aquí).** Hallazgo 2 (resuelto en §3 tricies quinquies, F8-B74), 3 (bloqueo no corta suscripciones abiertas), 4 (resuelto por el
protocolo v3 para la reconexión; el código de 6 dígitos queda con compromiso previo), 6 («Cortar todo» no borra confianza/actividad), 8 (DoS de vinculación en LAN) y 11 (`devices.touch` antes del PIN).

## 3 tricies ter. Navegador integrado: SSRF local, puerta de aprobación, portapapeles y «Abrir en el editor» (F8-B68)

Revisión externa de 4 hallazgos, verificados leyendo el código. Los cuatro eran reales (ninguno descartado).

1. **SSRF local (ALTO)**. `isLoopbackOrPrivateHost` solo miraba IPv4 textual, `localhost` y `::1`. Ahora clasifica por la IP real (`embedded-browser/ip-class.ts`):
   IPv6 mapeada (`::ffff:7f00:1`), «compatible», NAT64 y 6to4 se desmapean; loopback, privadas, link-local (incluye 169.254.169.254), CGNAT, `0.0.0.0/8`, ULA `fc00::/7`,
   `fe80::/10`, site-local, multicast y reservadas cuentan como locales; `*.localhost`/`.local`/`.internal`/`.lan` y el punto final (`localhost.`) también. Las notaciones
   decimal/octal/hexadecimal de IPv4 (`2130706433`, `0x7f.1`) ya las normaliza `new URL()`; se cubren además en la función exportada. **Anti-rebinding**: en `webRequest`,
   un subrecurso/subframe hacia un NOMBRE cuyo DNS resuelve a una IP local se cancela salvo que su origen esté aprobado con «Permitir siempre» (caché de 3 s, tope de
   2,5 s; falla abierta si no resuelve). Límite conocido: la resolución de Node y la de Chromium son independientes (TOCTOU), así que reduce la ventana, no la elimina; el
   frame principal sigue sin comprobación DNS (lo elige el usuario/agente tras la puerta, y desde ahí sus subrecursos locales se bloquean).
2. **`window.open` y bypass (MEDIO)**. `window.open`/`target=_blank` cargaban el destino con `loadURL` directo (sin `will-navigate`), saltando la puerta; y `bypassOnce` era un
   interruptor por pestaña (toda la carga, o 2 s en atrás/adelante) que dejaba pasar redirecciones a otro destino. Ahora la pestaña nueva se abre vacía y emite
   `open-request`; `service.ts` la manda a `resolveNavigationApproval` (misma puerta que cualquier navegación). La exención (`nav-bypass.ts`) es por URL EXACTA, de un solo
   uso y por pestaña; atrás/adelante/recargar eximen solo la URL de la entrada de destino, 2 s. Una redirección del servidor a otro destino vuelve a pasar por la puerta
   (`ERR_ABORTED` del `loadURL` original se ignora porque la puerta relanza la navegación). Pendiente: prueba manual en la app (no se abrió Electron).
3. **`clipboard-sanitized-write` (MEDIO)**. Se concedía a cualquier origen. `permissionOriginOk` exige origen https (o http local), igual al de la página de nivel
   superior, frame principal; `file:`, `data:`, `about:blank`, opacos, otros orígenes y subframes se deniegan, tanto en el handler de petición como en el de comprobación.
4. **`dialog:openInEditor` (MEDIO)**. Solo comprobaba que la ruta existiera: podía lanzar un `.app`/ejecutable por el respaldo `open`. Ahora hace `realpath` (los enlaces
   simbólicos hacia fuera se rechazan), exige que la ruta esté dentro del proyecto activo de la ventana (`hub.isActive`) o de una carpeta reciente, y aplica
   `assertSafeToOpen` antes de los respaldos `open`/`shell.openPath` (VS Code sí puede abrir un script como texto). Pruebas: `dialog/service.test.ts`.

## 3 tricies quater. Tareas, MCP y credenciales: 6 hallazgos de la revisión externa (F8-B69)

Verificados leyendo el código; cinco eran reales y uno se resuelve solo en parte (el 6).

- **5. `mcp:getConfig` devolvía secretos (real, MEDIO).** `maskAppMcpConfig` (`extras/mcp-config.ts`) sustituye TODOS los valores de `headers` y `environment` por `MCP_VALUE_MASK` (`shared/mcp-catalog.ts`)
  en `mcp:getConfig` y en lo que devuelve/emite `afterMcpChange` (`mcp:save|remove|setEnabled|installCatalog`, evento `mcp:changed`). Al guardar, un valor igual al marcador significa «sin cambios»: `saveMcpServer`
  restituye el secreto guardado del mismo servidor (`previousName ?? name`, así renombrar lo conserva); un marcador sin secreto previo se descarta. El formulario del renderer no cambió: muestra `CLAVE=••••••••`.
  Límite: `client.config.get` de Lazunox Motor (otro camino, fuera de la app) puede devolver la config fusionada con sus valores.
- **6. Tokens en el entorno del sandbox (real, MEDIO; CERRADO para el sandbox en F8-B79, ver §3 tricies sexies).** `OPENCODE_CONFIG_CONTENT` llevaba las cabeceras del MCP del navegador y de los MCP del usuario en el entorno de
  `opencode serve`, legible con `ps eww` desde el sandbox (el perfil Seatbelt no puede impedirlo: F8-B75). Primera mitigación (F8-B69): el token del navegador es por servidor y se revoca al terminar. Cierre real (F8-B79): un proxy MCP
  local fuera del sandbox pone las cabeceras; el servidor sandboxeado solo recibe una URL loopback y un token de sesión. Queda abierto lo que se explica allí (MCP locales con secretos, `command`/`cwd`, Control total).
- **7. `setHost`/`allowOnce` (real, BAJO).** `tasks/host-rules.ts` (`parseEgressHost`): minúsculas, sin punto final, etiquetas válidas, al menos dos etiquetas (rechaza `com`, `io`, `localhost`), sin sufijos públicos
  habituales (`co.uk`, `github.io`…), un único `*.` inicial y solo seguido de un dominio completo, sin IP locales/privadas ni notaciones raras (`2130706433`) ni `.local`/`.internal`. Se aplica a `allow` y a `allowOnce`;
  `block`/`unset` aceptan una forma sana para poder retirar entradas heredadas. Las rutinas llaman al gestor directamente (no pasan por el IPC).
- **8. `pty:create` (real, BAJO).** `shell` solo vale si es absoluta, sin `..`, con nombre de la lista cerrada (`sh bash zsh fish dash ksh tcsh csh nu pwsh`; en Windows `pwsh/powershell/cmd/bash/wsl .exe`) y, en macOS/Linux,
  listada en `/etc/shells` o en un directorio de sistema/gestor de paquetes (`ipc/pty-shell.ts`). `cwd` es absoluto y sin `..`. No se acota a «carpetas aprobadas»: la terminal de Code abre el proyecto que la
  persona eligió y no existe un ámbito de Tareas para él.
- **9. `CredentialProxy` y `..` (real, BAJO).** `safeUpstreamRest` (`tasks/proxy.ts`) rechaza `.`/`..` (también `%2e`), `\`, `//`, `%2f`/`%5c`/`%25` (doble codificación), bytes de control, `#` y un resto que no empiece por
  `/` o `?` (antes `/<token>x` pasaba el prefijo); además comprueba que el destino final siga en el origen y bajo el prefijo de la API. Responde 400.
- **10. Token del MCP del navegador (real, BAJO).** Nunca se revocaba: `revokeToken`, sustitución por atadura y `knownTokens()` en `embedded-browser/mcp-server.ts`. El redactor de Diagnóstico oculta los tokens emitidos
  (secretos exactos, `extraSecrets`) y todo token de 43 caracteres base64url aunque no tenga cifras.
- Pruebas: `tasks/proxy.path.test.ts`, `tasks/host-rules.test.ts`, `ipc/pty-shell.test.ts`, `extras/mcp-config.mask.test.ts`, `embedded-browser/mcp-server.token.test.ts`, `diagnostics/redact.test.ts`.

### Tareas: `process-info*` denegado hacia otros procesos (F8-B75, autorizado por el dueño)

- **Cambio (solo añade).** `sandbox-profile.ts` añade `(deny process-info*)` + `(allow process-info* (target self))` (la forma de los perfiles del sistema; `(deny process-info* (target others))` se acepta pero NO se aplica). Con el sandbox real (`sandbox-exec`), `proc_pidpath`/`proc_pidinfo` de OTRO proceso devuelven 0 y los del propio siguen. Prueba: `tasks/sandbox-profile.procinfo.test.ts` (rojo antes, verde después); el snapshot de `sandbox-profile.test.ts` solo gana esas 5 líneas por perfil.
- **Límite verificado, NO cerrado: `ps eww` / `ps -E` / `sysctl(KERN_PROCARGS2)`.** En esta macOS (Darwin 27) esa lectura de argumentos y entorno de otro proceso del mismo usuario no pasa por ninguna operación Seatbelt: se probó `(allow default)(deny X)` con `process-info*` (todas las formas), `sysctl*`/`sysctl-read` (con `sysctl-name "kern.procargs2"` también), `signal`, `mach*`, `ipc*`, `system*`, `iokit*`, `process-codesigning*`, `job-creation`, `file-ioctl`… y un proceso sandboxeado siguió leyendo el `TOKEN` en el entorno ajeno (los binarios restringidos por SIP, como `/bin/sleep`, no muestran entorno ni sin sandbox). Por tanto el perfil NO puede cerrar el hallazgo 6: lo cerró F8-B79 quitando los secretos de ese entorno (proxy MCP local, §3 tricies sexies). `/proc` no existe en macOS.
- **Efectos secundarios.** `lsof -p <otro>`, `top`/`vmmap`/`sample` sobre otros procesos dejan de ver datos de libproc; `ps` sobre el propio proceso y la lista (`KERN_PROC_ALL`) no dependen de esto. Verificado: `opencode --version`, `opencode serve --port <p>` (HOME/XDG aislados, contraseña aleatoria: health 200 con auth y 401 sin ella, cero huérfanos), `bash`, `git`, `node`, `python3`. NO se pudo ejecutar `/bin/ps` dentro del sandbox anidado de la sesión de pruebas (el arnés lo impide), así que `ps`/`pkill` bajo el perfil nuevo deben probarse a mano.

## 3 tricies quinquies. Aprobar comandos desde el celular (F8-B74, hallazgo 2 de la auditoría del remoto)

**Problema.** Responder «una vez» a un permiso `bash` o `edit` desde el celular era clase M (sin confirmar en el Mac) y el agente `build` está admitido: un celular desbloqueado
podía pedir «ejecuta `cat ~/.ssh/id_rsa`» y aprobarlo él mismo, saltándose el ámbito, `path-guard` y la lista de archivos sensibles (la salida vuelve por SSE).

**Diseño (decidido por el dueño).**

- **Ajuste por dispositivo `canApproveCommands`, apagado por defecto** (`devices-store.ts`; los vínculos de `remote.bin` anteriores, o con un valor que no sea `true` exacto, se leen como apagado y el archivo no se reescribe).
  Con él apagado, `permission.reply «once»` de `bash`, `edit`, `external_directory`, `webfetch`, `task` y de Control del Mac es **clase D**: el Mac muestra el comando o la ruta exactos (los que pidió el motor, con
  `confirm-detail`: sin saltos ni secretos y, en líneas largas, el principio y el final para que el recorte no esconda lo último). `reject` sigue siendo M; `always`, nunca.
- **Encenderlo exige una confirmación EN EL MAC**: diálogo nativo propio (`remote-handlers.ts`, es/en: «este celular podrá aprobar comandos y ediciones del agente mientras estés fuera»; «Cancelar» por defecto y con Esc) que
  ninguna página puede pulsar. Sin diálogo, con error o rechazado, queda apagado. `remote:setApproveCommands` es X para el celular: no puede encenderlo. Se apaga desde Ajustes › Celular (interruptor por dispositivo, con
  etiqueta accesible, estado `aria-live` y un aviso fijo mientras haya alguno encendido) o con «Cortar todo» (`stopAll` también lo apaga). Auditoría: `approve-enabled`, `approve-disabled`.
- **Con él encendido**, `bash`/`edit` «una vez» se aprueban desde el celular SOLO si pasan la **lista de denegación** (`command-denylist.ts`), evaluada en el Mac sobre el texto REAL del permiso: los `patterns` y el
  `metadata.command/filepath` que el motor anunció (`EngineKnowledge.permissionText`), nunca algo que mande el celular. Lo que coincida, o si no hay texto, o es demasiado largo (> 2000 car.), es D. `external_directory`,
  `webfetch`, `task` y Control del Mac siguen siendo D aunque el ajuste esté encendido.
  Cubre: `sudo`/`su`/`doas`, `rm` recursivo o `rmdir` fuera del directorio de la sesión (o del propio directorio), `curl|wget … | sh|bash|zsh` y cualquier tubería hacia un intérprete (`python`, `node`, `perl`…), `curl/wget` que suben datos,
  `ssh`/`scp`/`sftp`, `rsync` a hosts, `git push`, `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/Library/Keychains` (y `.kube`, `.docker`, claves `id_*`, `.netrc`, `authorized_keys`, `LaunchAgents`, `.zshrc`…), `security`, `osascript`,
  `launchctl`, `defaults write`, `chmod -R`/`chown -R`, `dd`, `diskutil`, `mkfs*`, `crontab`, `eval`/`source`, shells (`bash -c`), `node -e`/`python -c`, `find -exec/-delete`, `xargs` con comandos destructivos, redirecciones y rutas absolutas,
  `~` o `..` fuera del directorio de la sesión (con `realpath`, así un enlace simbólico que sale cuenta como fuera) y archivos sensibles por nombre (`.env`, claves…). Variantes ofuscadas: comillas partidas (`s"u"do`), `\`, variables (`${X}do`),
  `$()`, comillas inversas, `$'…'`, llaves (`{su,do}`), comodines en el nombre, sustituciones de procesos y caracteres de control **se deniegan en bloque**; base64 en tubería hacia un shell queda cubierto por «tubería a intérprete». El nombre
  del comando se compara en minúsculas (APFS no distingue mayúsculas). Una edición debe quedar estrictamente dentro del directorio de la sesión, sin comodines y sin archivo sensible.
- **Límite de 20 aprobaciones por celular y hora** (`approval-limit.ts`, ventana deslizante en memoria). Pasado el tope la aprobación se trata como D (el Mac pregunta). Cada aprobación ejecutada sin confirmar deja `approve-command` en
  `remote-audit.jsonl` con canal (plantilla de ruta), clase M, dispositivo y nombre, **nunca el texto del comando**.
- **El celular enseña el comando completo antes de aprobar**: la tarjeta de permiso de la PWA muestra `metadata.command` íntegro (con desplazamiento, sin recorte) y, en el celular, también los `patterns` que difieran de él; para una edición, la ruta y el diff.

**Límites reconocidos (lo que esto NO es).** La lista de denegación es una **heurística, no un límite de seguridad**: un comando que deja pasar (`npm run x`, `make`, `./script.sh`, `git commit` con ganchos, `python script.py`) ejecuta lo que el proyecto
defina, y siempre habrá una forma que nadie previó. El límite real es: el ajuste apagado por defecto, la confirmación en el Mac para encenderlo, el ámbito de carpetas, el tope por hora, la auditoría y «Cortar todo». Ante la duda, D (se prefiere un
falso positivo —el Mac pregunta— a uno negativo). El diálogo del Mac recorta cada línea a 240 caracteres (principio y final); un comando más largo muestra `…` en medio. Un celular apagado/desconectado no puede responder a una confirmación D (caduca a los 90 s y se rechaza).

**Pruebas** (todas fallaban antes del arreglo): `engine-proxy.test.ts` («hallazgo 2»: el ataque `cat ~/.ssh/id_rsa` con el ajuste apagado, `sudo`, `rm -rf ~`, `curl x | sh`, variantes ofuscadas, tope por hora, texto del motor y no del celular, ajuste no
encendible desde el celular, auditoría sin el texto), `command-denylist.test.ts` (120 casos), `policy.test.ts`, `devices-store.test.ts` (migración de `remote.bin`), `service-access.test.ts` (diálogo, rechazo, «Cortar todo»), `MobileCode.render.test.tsx` (comando completo).

## 3 tricies sexies. Proxy local de MCP fuera del sandbox de Tareas (F8-B79, cierre del hallazgo 6)

**Problema (verificado con el sandbox real).** El agente de una Tarea, dentro de Seatbelt, lee el `environ` de `opencode serve` con `ps eww` / `sysctl kern.procargs2` (F8-B75: ninguna regla de Seatbelt lo impide), y ahí vivían el token del MCP del
navegador y los tokens estáticos de los MCP del usuario (`OPENCODE_CONFIG_CONTENT`).

**Diseño** (`tasks/mcp-proxy.ts`, análogo al `CredentialProxy` de la clave del proveedor). Cada servidor sandboxeado tiene su `McpProxy` en main (fuera del sandbox), en `127.0.0.1` con puerto aleatorio. La configuración MCP del servidor lleva solo
`http://127.0.0.1:<puerto><ruta>` y `Authorization: Bearer <token de sesión>`; el proxy QUITA esa cabecera y pone las reales al reenviar. Los secretos reales (token del navegador, cabeceras y credenciales de URL de los MCP remotos) no llegan al entorno, a los
argumentos ni a la configuración del proceso. El único puerto MCP que Seatbelt abre es el del proxy: el del MCP del navegador integrado ya no se abre (`extraOutboundPorts`).

- **Token de sesión**: 32 bytes aleatorios por servidor MCP (alcance mínimo: sirve para ese destino y nada más), comparado en tiempo constante (hashes de longitud fija contra todas las rutas, sin salir antes), caduca a las 12 h, se revoca con `revokeRoute` y al
  apagar el proxy; 401 idéntico para ausente/erróneo/caducado/revocado. El proxy vive lo que el proceso: `onExit` y el fallo de arranque lo apagan (`manager.ts`), igual que la revocación del token real del navegador.
- **Destinos en lista cerrada**: el origen sale solo de la ruta registrada por main; el cliente nunca elige host (forma absoluta, `*` → 400). Rutas normalizadas con `safeUpstreamRest` (`..`, `.`, `//`, `\`, `%2f/%5c/%25`, `#`, controles → 400). **No se siguen redirecciones**
  (un 3xx del destino → 502 y sin `location`). Solo `Host` propio (anti rebinding), nunca `Origin`, solo GET/POST/DELETE. Cabeceras del cliente y de la respuesta en lista cerrada (sin cookies). La consulta registrada de la URL (claves en `?key=`) se aplica en el destino y no se expone.
- **Límites**: cuerpo 8 MB (413), 32 peticiones simultáneas y 16 por ruta (429), 120 s hasta las cabeceras (504), 15 min de inactividad de un flujo SSE. Sin secretos en registros (solo nombre de ruta y estado); los tokens de sesión se añaden al redactor de Diagnóstico (`knownMcpProxyTokens`; además
  los cubre la regla de 43 caracteres base64url). `stop()` cierra servidor, conexiones y peticiones al destino y olvida las rutas.
- **MCP remotos con cabeceras** → por el proxy (también con `oauth` sin campos secretos: `clientSecret` y similares se quitan de la config del sandbox). Su host deja de entrar en la red del sandbox (antes sí). Los remotos sin cabeceras no tienen secretos y siguen directos por el proxy de salida.
- **MCP locales (stdio) con `environment` secreto: NO entran en el sandbox** (falla cerrado, aviso en Ajustes › MCP y registro). Lanzarlos fuera del sandbox detrás del proxy exigiría un puente stdio→HTTP en main y ejecutar código de terceros SIN Seatbelt (más permisos que hoy):
  se descartó por debilitar el aislamiento. Quien los necesite usa Control total. Los locales sin variables siguen como antes.
- **Navegador integrado**: su MCP va por el proxy con el token real inyectado; el servidor MCP del navegador no cambia (`embedded-browser/mcp-server.ts` intacto) y el plugin `lazunox-session` sigue inyectando `lazunox_session`.

**Pruebas** (`mcp-proxy.test.ts`, `mcp-tasks.sandbox.test.ts`, `mcp-proxy.real.test.ts`): el secreto real llega al servidor MCP simulado y el de sesión no; el token no sirve para otro servidor, ni caducado, ni revocado, ni tras `stop()`; `../`, `//`, `%2f`, forma absoluta, `Host`/`Origin`
ajenos y métodos raros se rechazan; las redirecciones no se siguen (el otro servidor no recibe nada); límites (413/429/504); redactor. **`ps eww` real**: el control (config sin proxy, comportamiento anterior) SÍ revela los secretos —prueba del ataque— y con el proxy no aparece ninguno.
**Sandbox y OpenCode reales, sin modelos** (`startTasksServer`, opencode 1.18.33, HOME/XDG aislados): el `ps eww` del `opencode serve` real no contiene los secretos ni el puerto real de los MCP; `GET /mcp` del servidor sandboxeado da `connected` para el navegador y un MCP de usuario a través del proxy y el
servidor simulado recibe solo el secreto real; dentro del mismo perfil de red, `curl` al puerto real de cada MCP falla (000) y al del proxy sin token válido da 401; al parar no quedan procesos (pid) ni puerto. El OpenCode se lanzó con `LAZUNOX_NO_DISCLAIM=1` y una carpeta de config vacía (el lanzador `lazunox-disclaim` y la
instalación del plugin por red no funcionan bajo el arnés de pruebas y son ajenos a esto).

**Límites que siguen (no se disimulan).**

- El token de sesión SÍ es legible por el agente (está en el entorno de `opencode serve`) y sirve contra el proxy mientras el servidor viva: el agente puede llamar a esos MCP con `curl` saltándose «Preguntar en cada uso», que es un permiso de OpenCode, no del proxy. Antes podía lo mismo con el token real y
  además usarlo desde cualquier sitio y para siempre; ahora el alcance es un solo servidor MCP, solo mientras vive el servidor de la Tarea (y ≤ 12 h). Lo mismo ocurre con el token del `CredentialProxy` en el `baseURL` del proveedor.
- `OPENCODE_SERVER_PASSWORD` sigue en ese entorno: da acceso al propio servidor sandboxeado (el mismo agente), no a nada de fuera. El perfil NO permite la salida hacia ese puerto desde el sandbox, y así debe seguir: con la salida abierta un comando del sandbox usa la API completa del motor (comprobado; §3 sexagies ter).
- Secretos puestos por el usuario en `command` (p. ej. `--token xyz`) o `cwd` de un MCP local no se detectan: siguen yendo al proceso.
- Servidor remoto con SSE antiguo que anuncie un `endpoint` en forma ABSOLUTA (otro host): el cliente iría directo por la red de salida sin credenciales y fallaría; el transporte HTTP en streaming y el SSE con ruta relativa funcionan (la ruta del destino se conserva en el proxy).
- Un MCP remoto configurado por el usuario hacia un host local/privado se alcanza tal cual (es el destino que él eligió); el proxy no filtra por IP, solo por la lista cerrada de rutas registradas.
- **Control total** (sin sandbox) NO cambia: su config inline sigue llevando las cabeceras y el token del MCP de Control del Mac en `OPENCODE_CONFIG_CONTENT` (ver §5); allí no hay aislamiento que proteger.
- Pendiente de prueba manual del dueño (no se abrió Electron): ver el informe de F8-B79 en `CHANGELOG-FASE8.md`.

**Puente de apps del modo unificado (encendido por defecto desde la ola 4 en macOS y Windows; apagador `LAZUNOX_UNIFIED_APPS=0`, y en Windows también `LAZUNOX_UNIFIED_APPS_WIN=0`).** El agente aislado pide apps por la ruta `computer` de este mismo proxy; el MCP de control lo reconoce por un secreto que solo conoce main (origen aislado). Reglas del origen aislado, todas en main/MCP y sin efecto fuera de él: (1) solo cuenta la concesión de SESIÓN de esa sesión (tarjeta, o el «Solo ver» del Modo Automático, que también deja concesión de sesión): sin autoasignación por categoría, sin concesiones guardadas desde Control total, y un «siempre» en la tarjeta de una sesión aislada se trata como «esta sesión» (nunca deja una concesión guardada que valdría en Control total); (2) las apps exentas del sistema (Lazunox, Electron, Spotlight, Dock, barra de menús…) y TODO ayudante de Lazunox (cualquier bundle id que empiece por `<APP_ID>.`: `.motor`, `.disclaim`, `.helper*`) nunca se actúan ni se piden; sus ventanas y las de Finder (salvo que ESA sesión tenga a Finder concedido, p. ej. «Una carpeta») se tapan en las capturas, y si no se puede tapar (falla `running-apps` o el enmascarado de respaldo) NO se devuelve la captura (falla cerrado; fuera del origen aislado sigue el mejor esfuerzo de siempre); (3) una acción sobre una app no identificada falla cerrada; (4) `left_click`/`type_text`/`key`… exigen el ratón y el teclado reales de ESA sesión, que se obtienen (a) con un `request_full_control` aprobado o (b) con la propia tarjeta de `request_access`: si la persona concede «Ver y clic» o «Control total» a alguna app (origen aislado, sin plan), esa sesión pasa a poder usar el ratón y el teclado reales SOBRE ESA APP, sin segunda tarjeta (`ComputerService.resolveAccessRequest`). El alcance no se amplía: cada acción sigue comprobando el nivel de la app al frente / bajo el puntero (`requireTier`: teclear y pulsar teclas exigen «Control total», el clic «Ver y clic»), así que no se puede actuar sobre una app sin concesión; «Solo ver» no da el ratón; la preferencia global «Control de la pantalla» sigue sin dárselo (con la preferencia en «full» `request_full_control` abre igualmente la tarjeta); Ese control es ACOTADO (`scopedControl`): (i) el MCP rechaza el ratón y el teclado reales sobre el Finder/Explorador de archivos (`isFileManagerApp` en `requireTier`; desde ahí un doble clic ejecutaría un script o un arrastre dejaría algo en LaunchAgents), que siguen exigiendo la tarjeta explícita de `request_full_control`; (ii) `open_application` solo trae al frente (y desminimiza) la app si la sesión tiene «Control total» de ESA app, si no la abre en segundo plano; (iii) `ISOLATED_BLOCKED_KEYS` suma `ctrl+f1…f8`, `cmd+f5` y `cmd+alt+f5` (foco a los menús de estado de la barra de menús, VoiceOver). Detener, Revocar y archivar/borrar la tarea lo quitan (`stop`/`revokePlan`; terminar un turno NO lo quita: sigue vivo en los mensajes siguientes de la misma tarea, igual que la toma de control). Pruebas G1 y G2 en `service-bridge-round2.test.ts`. Límites residuales conocidos: una esquina activa del sistema puede dispararse si una ventana concedida llega a una esquina con `mouse_move`/`drag` (molestia, la acción siguiente falla por la comprobación por app); la sesión hermana del mismo servidor aislado (H4) hereda también este control; (5) teclado: `key` pulsa UNA sola combinación por llamada, de vocabulario cerrado y fuera de `ISOLATED_BLOCKED_KEYS` (conmutador de apps, Spotlight, Mission Control y espacios, ocultar/minimizar/salir, forzar salida, capturas del sistema, teclas F del sistema, `fn`), `paste_key` se ignora (siempre `cmd+v`) y la app en primer plano se vuelve a comprobar JUSTO antes de pulsar, escribir o pegar (si cambió, es otra o es exenta, no se hace nada); (6) Windows/WSL: el MCP trae el endurecimiento probado con helper falso: `key` en origen aislado usa la lista `WIN_ISOLATED_BLOCKED_KEYS` (`mcp-platform-win32.ts`: alt+tab, alt+esc, ctrl+esc, ctrl+shift+esc, alt+f4, alt+space, ctrl+alt+supr, imprimir pantalla, alt+F*, y TODA combinación con la tecla Windows; una sola combinación por llamada), `paste_key` fijo `ctrl+v` (macOS `cmd+v`), las apps exentas son las de `WIN_EXEMPT_EXES` más searchapp y lockapp (`explorer.exe` solo si la sesión lo concedió, como Finder), y la captura de pantalla completa FALLA CERRADO porque el helper de Windows no tapa Lazunox ni el escritorio; solo vale `app_screenshot` (PrintWindow de la ventana de la app concedida). **Windows (encendido por defecto desde la ola 4, probado en el PC real):** el puente solo se registra con Control del PC y Tareas aisladas por WSL disponibles, Lazunox NO elevado (`detectElevated`; «no se sabe» cuenta como elevado) y sin `disableComputerUse`; si falta algo queda apagado con un aviso sin rutas, y la interfaz solo ve `unifiedApps` en esas condiciones (`isUnifiedAppsEnabledFor`). `LAZUNOX_UNIFIED_APPS=0` o `LAZUNOX_UNIFIED_APPS_WIN=0` lo apagan y Windows se comporta como en la 1.7.x. **Límite residual:** entre esa última comprobación y la pulsación real queda una ventana de milisegundos (no hay forma atómica de «pulsar solo si sigue al frente»); la pulsación de UNA combinación no cambia de app si la lista cerrada se mantiene al día. **Sin pantalla completa en origen aislado (prueba real: el `screenshot` mostró el escritorio de Finder con los nombres de archivos, Dock y barra de menús; el escritorio lo dibuja Finder como capa, no como ventana, y la máscara no lo tapaba).** En origen aislado `takeScreenshot` rechaza siempre (`screenshot`, `zoom` de pantalla, capturas automáticas tras acciones y `open_application`, y la que se adjuntaba al aprobar `request_access`): solo `app_screenshot`, limitada a la ventana de la app concedida. `ISOLATED_MASK` queda como defensa en profundidad; sin bandera, sin origen aislado y con Control total no cambia nada (`mcp-bridge-origin.test.ts`).

**Clic acotado a la ventana capturada (origen aislado).** Las x/y de clic, doble clic, clic derecho, movimiento del puntero, arrastre y desplazamiento son píxeles de la última `app_screenshot` de esa sesión, no de la pantalla: se convierten a puntos con el rectángulo que la captura ocupa en el escritorio (`locateWindowShot`, con comprobación cruzada del tamaño del JPEG; si no se puede asegurar dónde está la ventana, la captura sirve solo para mirar). Antes de actuar, el punto tiene que caer dentro del marco visible de la ventana y dentro de algún monitor, la app bajo el punto tiene que ser la capturada, y la ventana tiene que seguir en el mismo marco (`windowFrames`, tolerancia de 1 punto); en `drag` se comprueban los dos extremos. La captura caduca a los 90 s o con la siguiente `app_screenshot`, y sin captura vigente no hay clic. Cada rechazo se notifica al puente (`outside-window`, `window-moved`, `off-screen`, `no-capture`, `capture-expired`). El helper de Windows deja de exigir el monitor principal: `require_on_monitor` sustituye a `require_on_primary` en todos los modos de entrada, también fuera del modo unificado (allí el MCP sigue limitando los clics a la captura de la principal). **Revisión independiente hecha** (sin hallazgos críticos ni altos): en macOS, si otra ventana de la misma app mide lo mismo (±2 pt) la captura no se usa para clics (el helper elige la ventana con otro listado y no se sabe cuál capturó), y una `app_screenshot` nueva borra desde que empieza la captura anterior (si falla, no queda vigente la vieja). **Límites residuales:** la comprobación con varios monitores solo se ha probado con un helper falso; el helper de Windows y sus pruebas Rust no se han ejecutado todavía; entre las comprobaciones y la acción queda una ventana de milisegundos (misma clase que el teclado; en macOS el helper no vuelve a comprobar); el redondeo a entero del helper de Windows puede dejar un punto 1 px fuera del marco, sin impacto práctico (las comprobaciones usan el mismo punto); `cursor_position` y `app_find`/`app_tree` ya devolvían coordenadas globales antes de este cambio.

**Sondas, veredicto y zoom en origen aislado (control mejor, tanda 2).** Lo que ve el modelo no cambia de permisos, pero sí de contenido. Solo recibe: (a) en `computer_app_screenshot`, cuando otra app tapa la ventana capturada, una línea con hasta tres nombres de app, su porcentaje y una zona en palabras («zona derecha») y el porcentaje que queda fuera de pantalla; nunca la imagen, los rectángulos ni los títulos de las otras ventanas; (b) la primera línea `efecto:` de cada acción, con un motivo corto y porcentajes; (c) `computer_zoom`, que recorta la captura de la ventana concedida que ya vio y solo puede mostrar esa ventana. Las sondas (miniaturas de la ventana concedida, antes y después de cada acción) y el PNG grande que conserva el zoom viven solo en el MCP: se reducen a una rejilla de luminancia o se usan para el recorte, se borran al momento con nombre aleatorio y nunca llegan al modelo ni a otra sesión. En Windows, el zoom pide el recorte al helper solo si el rectángulo de la ventana no ha cambiado desde la captura; si cambió, `[rechazo: window-moved]`. **Códigos de rechazo.** En origen aislado todo rechazo empieza por `[rechazo: <código>]` y se notifica al puente como antes. Entre otros: `no-capture` y `capture-expired` (no hay `app_screenshot` vigente), `outside-window`, `window-moved`, `off-screen`, `covered` (bajo el punto hay otra app), `stale` (la lista de elementos o el `capture` ya no valen), `focus-stolen` (el foco pasó a otra app a mitad de un texto) y `zoom-unavailable`. Son códigos estables para que el modelo los reconozca sin depender de la frase. **Veredicto: es una pista, no una prueba.** `confirmed` sale de una lectura de vuelta por accesibilidad (un campo contiene el texto escrito) o de un `wait` con condición que se cumple; `suspected_noop` sale de que la ventana no cambió por encima de un umbral, con el mismo número de ventanas y la misma app al frente, tras el tiempo completo de espera; lo demás es `unverifiable`. Una acción puede surtir efecto fuera de la ventana y no verse, y una ventana puede cambiar por otra causa. El modelo debe tratarlo así (la guía del agente lo dice). **Apagadores y topes.** `COMPUTER_VERDICT=0` quita las sondas y el veredicto (el zoom y el aviso de tapado no dependen de él); `COMPUTER_ZOOM_MAX_LONG` fija el lado largo máximo de la imagen del zoom (por defecto 1366 px, acotado entre 400 y 2000). **Límites residuales.** Probado solo con helper falso (macOS y Windows); los tiempos reales de las sondas (orden de 0,5 a 1,5 s en apps locales y hasta 4 s con escritorio remoto) no están medidos en equipo real. El foco al teclear se comprueba entre trozos de 200 caracteres, así que hasta 200 caracteres pueden escribirse en otra app antes de notarlo. El helper de macOS no se puede recompilar en este trabajo (zona intocable), por eso su sonda es de resolución completa y no un recorte; el aviso de tapado en macOS no cuenta las ventanas de capa superior a 0 salvo las que caen en un punto que se consulta, y puede sobrestimar con ventanas de forma irregular. **Revisiones independientes.** T2, T3 y T5: un hallazgo alto (el PNG del zoom conservado más allá de su uso) corregido en `5a62a02c`. T6: un hallazgo medio en `wait` corregido.

**H4 (cerrado en lo esencial).** Antes de reclamar una sesión o abrir cualquier tarjeta, `/bridge-check` (`verifyBridgeCall`) pregunta al servidor aislado de origen (`GET /session/{id}` con sus credenciales internas, `bridge-session-probe.ts`) si esa sesión existe: una `lazunox_session` inventada, de otra carpeta o no comprobable (servidor caído, sin comprobador) se rechaza como «sesión no válida» sin tarjeta (falla cerrado; caché de 8 s, 3 s si no existe, una consulta en vuelo por sesión). **Límite que queda:** una sesión HERMANA del mismo servidor (otro hilo del mismo chat/carpeta) sí existe ahí y sigue pudiendo usar los permisos «para esta sesión» de la otra, y su id es legible dentro del sandbox; cerrarlo del todo exige el token por sesión que main emita al crearla (pendiente).

## 3 tricies septies. Control remoto fuera de casa, entrega 1 (F8-B77)

**Qué es.** El modo «También fuera de casa» de Ajustes › Celular. Se elige con un selector («Solo esta red» por defecto; no cambia nada para quien no lo active). Con él, la
señalización WebRTC (SDP/ICE) pasa por un servicio de conexión en Cloudflare Workers (`https://remoto.onyxcode.cl`, `cloud/remoto-worker/`) y la página del celular se sirve por HTTPS desde
ese mismo origen. Los datos viajan por el DataChannel directo (STUN siempre); el relé (TURN) está implementado pero **apagado por defecto** y sin secretos. El Mac sigue siendo el único
punto de confianza y **no abre ningún puerto**: sale hacia fuera con un WebSocket. Passkeys y avisos push NO están en esta entrega (siguientes entregas; ver `docs/REMOTO-FASE2.md`).

**Autenticación: sin cambios de algoritmo.** El handshake v3 (`hs1/hs2/hs3`, HMAC ligado a las huellas DTLS, etiqueta `lazunox-auth-v3`) es el mismo. Con el renombre total (0.5.0) las etiquetas y la sal pasaron a `lazunox/remote/v3`, `lazunox-auth-v3` y `lazunox-sas-v3` (D5): los celulares vinculados con una versión anterior no se reconocen y hay que vincularlos de nuevo (el Llavero y `remote.bin` también empiezan de cero con la identidad nueva). El protocolo pasa a **v4** y el Mac acepta v3 y v4
(`MIN_PROTOCOL_VERSION = 3`): v4 añade `caps` en `authed`/`pair-pending`, `room` en `paired`, `b` (id de compilación, solo diagnóstico) en `hs1`, la trama de señalización `turn`, los códigos
`host-offline`/`rate` y la trama `entry`. A un celular v3 el Mac le habla exactamente como antes (sin `caps` ni `room`). El servicio y los relés son «intermediarios»: no tienen `K` ni `q`, así que
no pueden hacerse pasar por el Mac ni por el celular (las huellas DTLS que ve cada pila no cuadrarían). Pueden negar el servicio, ver metadatos y tirar o retrasar tramas.

**Salas.** Una sala por Mac: `room = b64u(sha256(hostToken))`. Solo quien presenta `hostToken` (32 B en `remote.bin`, cifrado; cabecera `x-lazunox-host`, nunca en la URL) puede hacer de Mac en ella; un host
nuevo sustituye al anterior. El celular solo conoce `room` (se la da el Mac al vincular, por el canal ya autenticado: `paired{room}`). La vinculación usa una **sala efímera** distinta
(`pairHostToken(q)`, derivada de `q` con HKDF, de modo que el servicio no puede derivar `q` ni el `qid`) que solo existe mientras el QR vale (120 s); un `hello` solo vale por SU sala (resume por la sala
de vinculación, o pair por la del Mac, se rechaza sin gastar el QR). «Quitar todos» renueva `hostToken` (la dirección anterior deja de contestar y el Mac reabre con la nueva).

**Código de vinculación.** En el modo nube el QR lleva `#c=XXXX-XXXX-XXXX-XXXX` (16 caracteres Crockford = 80 bits; el fragmento no se envía a ningún servidor) y el mismo código se puede **escribir**
(en iOS la app instalada tiene almacenamiento aparte de Safari). `q = HKDF(código, …, "pair-code")`; el código de 6 dígitos comparado en los dos aparatos y la confirmación en el Mac siguen igual.
80 bits frente a un atacante que solo vive 120 s en una sala que no puede ver: la fuerza bruta es inviable; si el QR se fotografía, el código de 6 dígitos con compromiso previo sigue delatando al intermediario.

**Lo que el HTTPS arregla y lo que introduce.** Arregla: por HTTP en la Wi-Fi un intermediario activo servía su propio JS (leía el secreto de `localStorage` y capturaba el PIN). Introduce: **el código lo sirve un
tercero**; quien controle el despliegue (cuenta de Cloudflare, la máquina desde la que se publica o Cloudflare mismo) controla el JS que ve el PIN y usa la clave del vínculo. Es la raíz de confianza de la
PWA y no se puede eliminar desde dentro de la página. Defensas, por valor real:

1. **Menos que robar**: en HTTPS la clave del vínculo es un `CryptoKey` HKDF→HMAC **no exportable** en IndexedDB (`pwa/src/keys.ts`, `store.ts`; el secreto en claro se olvida tras importarlo). Un script malicioso puede
   **usarla** con la página abierta, no llevársela. Todo lo clase D sigue confirmándose en el Mac. El PIN sí se puede capturar al escribirlo (por eso la passkey, en una entrega futura, se **suma** al PIN).
2. **Publicación endurecida**: el sitio se publica **solo desde el Mac del dueño** (`scripts/build-site.mjs` + `scripts/site-release.mjs`; nada de CI con secretos), 2FA en Cloudflare, sin tokens de API (`wrangler login`).
3. **Vigilancia desde el Mac** (`site-watch.ts`): el dueño firma `site-manifest.json` con una clave Ed25519 que no está en CI ni en Cloudflare (`SITE_PUBLIC_KEY`/`SITE_KEY_ID` en `brand.ts`, vacías hasta que el dueño
   ponga la suya). Al activar la nube y cada 6 h el Mac verifica la firma **sobre los bytes exactos antes de leer el JSON**, la versión mínima (`seq`, sin retrocesos), la clave nombrada, el sha256 de cada archivo del
   arranque (`index.html`, `sw.js`, `manifest.webmanifest`, el JS/CSS que enlaza) y que la CSP de `index.html` sea la firmada. Si no cuadra: auditoría `site-mismatch`, aviso rojo en Ajustes y el modo nube **se pausa**
   (el socket saliente se cierra; la red local sigue). Sin clave configurada o sin red queda «sin verificar» y la nube funciona (un fallo de red no es una prueba de manipulación).
4. **SRI para la interfaz completa**: tras `unlocked` el Mac manda `entry{v, js, files:[{p, sri}]}` (sha384 calculado en el Mac desde su `pwa/dist/app`) y la página carga la interfaz con `integrity`. Sirve para la
   **coherencia de versión** (la interfaz llama a canales IPC de la versión del Mac), contra corrupción y caché; **no** protege de un arranque malicioso (podría ignorarlo). Los trozos dinámicos (`import()`) no llevan SRI. El sitio
   publica la unión de los `app/assets` de las últimas 10 versiones; **orden de publicación: primero el sitio, después la app** (`docs/DISTRIBUCION.md`). Un Mac sin la capacidad `entry` no recibe la interfaz a ciegas: queda la ligera.
5. **CSP estricta** en `_headers` (`default-src 'none'; script-src 'self'; connect-src 'self' wss://remoto.onyxcode.cl; worker-src 'self'; …`), `nosniff`, `no-referrer`, COOP `same-origin`, `Permissions-Policy` sin cámara/micrófono/geolocalización. Sin terceros.
6. **Organizaciones**: `allowOutsideNetwork`, `allowRelay`, `allowPush`, `requirePasskey` en `managed.json` (`docs/POLITICA-ORGANIZACION.md`): con archivo y la clave ausente, lo de «fuera de casa» queda **cerrado**;
   `allowOutsideNetwork:false` no abre ningún socket y corta el abierto al instante (`policy-blocked`).

**Lo que NO sirve (y no se construyó).** «Hash del código comprobado en el handshake»: la página informaría su propio hash y un arranque malicioso mentiría; `b` en `hs1` es solo diagnóstico, jamás un control. «Fijar la
versión con el service worker»: el navegador revisa `sw.js` en cada navegación y lo sustituye si cambia; un SW no puede impedir su propio reemplazo (por eso `sw.js` está en el manifiesto vigilado y el SW solo cachea).

**Service worker** (`pwa/public/sw.js`, 61 líneas): `index.html` red primero; `assets/*` y `app/assets/*` con huella, caché primero; nunca toca `/v1/*` ni otro origen; sin `push` (entrega 3). Una versión nueva se avisa («Hay una versión nueva»), no se impone.

**Abuso y denegación de servicio** (`RoomCore` y `routeEdge`, compartidos con el doble local; todo probado):

- Antes de despertar ninguna sala: nombre de sala de 43 car. base64url (si no, 404), `Origin` exactamente en `ALLOWED_ORIGINS` (si no, 403), host sin `Origin` (un navegador no puede hacer de Mac), límite por IP (binding de rate limiting + regla del panel; fallo cerrado).
- Por sala: ≤ 2 celulares a la vez (`busy`), ≤ 30 celulares/min (`rate`), ≤ 80 tramas y ≤ 60 s en señalización por celular, tramas ≤ 32 KiB, host «muerto» si el último `ping` respondido tiene > 150 s o si no contesta `ready`/`error` en 5 s (`host-offline`). El DO **no guarda nada**
  (sin `storage`, sin alarmas, sin `console`: una prueba lo vigila sobre el código fuente; `observability` apagada; los contadores viven en el adjunto del socket del host y sobreviven a la hibernación).
- TURN: solo tras `grant` del Mac (que lo manda después de que `authorize` aceptó el `hello` y solo si `allowRelay`), ≤ 20 `grant`/h por sala, credenciales de 8 h, `TURN_ENABLED` apagado por defecto, servidores validados (esquema `stun:`/`turn:`/`turns:` y host `*.cloudflare.com`);
  si falla o no hay secretos, todo sigue con STUN. `turn` llega antes de `ready` (el respondedor del Mac se crea al llegar la offer).
- Cuota gratuita compartida por todos los Macs: si se agota, la nube cae hasta el reinicio de las 00:00 UTC y **la red local sigue** (riesgo asumido y documentado; Workers de pago como salida).

**Reposo y red.** `powerMonitor`: `suspend` cierra el socket del Mac al instante (el servicio sabe enseguida que no contesta), `resume`/`unlock-screen` y los cambios de red reabren ya; reconexión con espera exponencial con azar (1…60 s) y ping de aplicación cada 60 s.
Con el Mac dormido o apagado no hay forma de despertarlo: el celular dice «Tu Mac no está disponible» (`host-offline`). «Disponible fuera de casa» es opcional (apagado por defecto): arranca el servicio al abrir la app sin QR y sin apagado por inactividad;
«Cortar todo» lo apaga; salir de la app, la política o la inactividad **no** lo apagan. El `rtc` espera 6 s antes de dar por muerta una conexión en `disconnected`.

**Privacidad: qué ve cada tercero.**

| Quién                                  | Ve                                                                                                                                                                                                                                                    | No ve                                                                                       |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Cloudflare (sitio)                     | IP y navegador del celular al cargar la página, hora                                                                                                                                                                                                  | Nada del vínculo (el código va en el fragmento `#c=`)                                       |
| Cloudflare (servicio de conexión)      | IP del Mac y del celular, horas y duración, `room` (seudónimo estable del Mac), `deviceId` del `hello`, SDP (candidatos ICE con IP privadas y públicas, huellas DTLS públicas), `qid` al vincular, `hostToken` (solo sirve para ser host de esa sala) | `q`, el código, el secreto de dispositivo, la clave, el PIN, cualquier dato de conversación |
| Cloudflare (STUN, y TURN si se activa) | IP de cada lado; con TURN, bytes y tiempos de una conexión cifrada por DTLS                                                                                                                                                                           | Contenido                                                                                   |

Sin cuentas ni correos; el servicio no registra nada propio. En la interfaz de la app el servicio se llama «servicio de conexión» (Cloudflare solo se nombra en esta documentación y en la de privacidad). Mejora opcional futura: cifrar el SDP extremo a extremo con una clave del vínculo para ocultar las IP privadas al servicio.

**Auditoría** (sin secretos): `cloud-started`, `connection-changed` (con `why: lan|cloud`), `away-enabled`, `away-disabled`, `site-mismatch` (con motivo fijo: `bad-signature`, `file-hash`, `file-missing`, `csp`, `rollback`, `key-id`, `no-manifest`, `no-signature`, `manifest-shape`), `site-restored`, `policy-blocked`.
Los canales `remote:setConnection` y `remote:setAway` tienen esquema estricto y son clase **X** para el celular: salir de casa solo se enciende en el Mac.

**Riesgos que siguen (no se disimulan).**

- Cuenta de Cloudflare o Mac del dueño comprometidos: pueden servir JS malicioso **solo al celular**; la vigilancia detecta un cambio no dirigido, no una versión distinta servida a un cliente concreto. Mitigan la clave no exportable, que lo peligroso se confirma en el Mac y 2FA en la cuenta; la passkey y `requirePasskey` llegan en la entrega 2.
- Un JS malicioso con la página abierta puede usar la clave del vínculo y capturar el PIN al teclearlo.
- Mientras `SITE_PUBLIC_KEY` esté vacía, la vigilancia no verifica nada (Ajustes dice «sin verificar»). La comprobación de `Content-Security-Policy` y de los hashes depende de lo que sirva el borde de Cloudflare en el momento de comprobar.
- Los metadatos (IP, horas, sala) son visibles para el servicio; la `room` es un seudónimo estable por Mac hasta «Quitar todos».
- El modo LAN (HTTP) conserva su riesgo conocido de un intermediario en la propia Wi-Fi (ver §3 tricies); el modo nube no lo tiene.
- `requirePasskey:true` bloquea el modo nube hasta que existan las passkeys (no puede cumplirlo).
- Por verificar en el entorno real (no se tocó Cloudflare ni se hizo ninguna petición de red): el binding de rate limiting en el plan gratuito, el máximo de archivos de los estáticos, si los `ping` con respuesta automática cuentan como mensajes facturables, si `getSelectedCandidatePair` informa bien «vía relé» y el comportamiento de iOS/Android (instalación, almacenamiento, `integrity` en `modulepreload`).

**Pruebas** (sin red, sin Cloudflare, sin Electron): `room-core.test.ts` (token, sustitución del host, host muerto, `ready` en 5 s, tamaños y topes, `busy`, `rate`, TURN tras `grant` y antes de la siguiente trama, `grant` n.º 21, hibernación y `to`+`kick`), `cloud.test.ts` y `protocol-v4.test.ts` (salas, código Crockford, validadores),
`worker-client.test.ts` (cabecera, reintentos con reloj falso, `suspend`/`resume`, ping, sin `allowed()` no se crea ningún socket) y `service-cloud.test.ts` (vinculación y reconexión completas por el doble local con el mismo `RoomCore`, sala de vinculación, revocado, TURN solo tras `authorize`, política, pausa del sitio, «Cortar todo», `away`),
`site-watch.test.ts` (firma válida, de otra clave, archivo alterado o ausente, CSP, retroceso, clave vacía, sin red, y de punta a punta con `scripts/site-release.mjs`), `pwa-keys.test.ts` (vector idéntico noble/WebCrypto, `CryptoKey` no exportable, handshake completo), `org-policy.test.ts`, `entry-info.test.ts`, `site-lib.test.mjs`.

## 3 tricies octies. Tareas en Windows con WSL2: preparación sin activar (F8-B81)

**Alcance (historia; superado en 2026-11, ver las secciones posteriores).** Se preparó, sin activarlo, el aislamiento de Tareas en Windows; en macOS el único cambio es de estructura. `capsFor('win32').tasks` sigue en `false` mientras la bandera de producto `tasksWin` esté apagada (apagada por defecto, la lee `main`), y `backends/index.ts` no importa el backend WSL: Windows sigue desactivado con su aviso. Estado, pendiente y checklist del PC en `docs/WINDOWS-TAREAS.md`.

**Extracción de Seatbelt sin cambio de comportamiento (autorizada por el dueño para `sandbox*`, `proxy*` y `provider-egress`).** `startTasksServer` delega el «cómo se lanza» en `selectBackend()` (`src/main/tasks/backends/`); los proxies, el centinela, el token, `waitForHealth` y `stop` siguen en `sandbox.ts`. `sandbox-profile.ts`, `proxy.ts`, `proxy-policy.ts` y `provider-egress.ts` no se tocaron. Prueba: `sandbox.equivalence.test.ts` compara, contra un fixture capturado con el código ANTERIOR (commits `baeb0bd` y `c70fbdb`), el perfil SBPL byte a byte para 9 entradas fijas, y para 4 lanzamientos completos (con y sin sandbox, con y sin credenciales, sin directorio privado) el `command`, los `args`, el `env`, las opciones de `spawn`, los constructores de los proxies, `trackPid`/`killTree` y la limpieza. Las guardias estáticas de `provider-egress.test.ts` pasan sin editar y `backends.static.test.ts` las amplía a `backends/*` (ningún archivo lee credenciales; solo `wsl-spec.ts` nombra `OPENCODE_AUTH_CONTENT`, para exigir que sea un centinela). Ningún snapshot se regeneró.

**Modelo de la fase 1 (lo que ya está escrito y probado con dobles).**

- La clave real no cabe en la trama: `buildWslInit` no tiene acceso a `readProviderAuth`; solo admite entorno con prefijos `OPENCODE_`/`LAZUNOX_`/proxies, descarta `XDG_*`, `HOME` y las rutas del anfitrión (las reconstruye desde los montajes), y `OPENCODE_AUTH_CONTENT` solo puede ser `{}` o entradas `{type:'api', key:'sandboxed-placeholder-<16 hex>'}`; `encodeInit` además falla (`init_secret`) si aparece cualquier texto de una lista de secretos. El lanzador de Python repite la validación (lista cerrada, rechaza todo lo demás) y la comprueba contra la misma trama generada por TypeScript.
- `wsl.exe`: solo existen los comandos de `WslCommand`, todos sobre `Lazunox-Tareas`; **nunca `--shutdown`** (mataría las distros del usuario), ni `--mount`/`--update`/`-d` de otra distro; `assertAllowedWslArgs` exige coincidencia exacta con las plantillas. Entorno mínimo (`SystemRoot`, `windir`, `SystemDrive`, `TEMP`, `TMP`, `LOCALAPPDATA`) con `WSLENV=''` y `WSL_UTF8=1`; ruta absoluta de `wsl.exe`, sin shell.
- `wsl.conf`: sin automontaje ni `fstab`, sin interop, sin `appendWindowsPath`, sin systemd. El lanzador se niega a arrancar si existe `WSLInterop`, si no hay Landlock con ABI ≥ 2 o si quedan unidades montadas; usa espacios de nombres de montaje, red y PID propios (solo `lo`), monta únicamente las carpetas concedidas con `noexec,nosuid,nodev` (`ro` las de solo lectura) y ejecuta el servidor como `lazunox` sin capacidades, con `NO_NEW_PRIVS` y Landlock antes del `exec`.
- Landlock: la carpeta principal es `rw-nodelete` (sin `REMOVE_FILE`/`REMOVE_DIR`/`REFER`, el equivalente de `file-write-unlink` denegado) salvo `allowDelete`; el scratch `.lazunox/trabajo` solo dentro de la principal; las `rw` adicionales nunca borran; las `ro`, solo lectura. No se maneja `TRUNCATE` (igual que en macOS). Tampoco se conceden `MAKE_SYM`/FIFO/sockets/dispositivos en carpetas de Windows (decisión abierta del dueño).
- Rutas (`wsl-paths.ts`): `C:\…` ⇄ `/win/c/…`; se rechazan UNC y de dispositivo, ADS (`:`), `..`, nombres reservados, nombres 8.3, segmentos que Windows normaliza (punto o espacio final), caracteres inválidos y de control, y la barra invertida en una ruta de Linux; al volver, solo lo que cae dentro de un montaje concedido. Los enlaces y junctions no se pueden ver sin tocar el disco: `checkNoLinks` los detecta con un `lstat` inyectado (ataques A2-A4, pendientes en el PC).
- Puente (`bridge-protocol.ts`, `wsl-bridge-host.ts`): tramas ≤ 1 MiB, ≤ 256 flujos, INIT ≤ 64 KiB, errores tipados y decodificador envenenado tras el primer error (se corta la sesión: EOF al lanzador); control de flujo por créditos; el agente solo puede pedir salir a los puertos permitidos (egress, credenciales, proxy MCP) de `127.0.0.1` de Windows, y cualquier otro se rechaza sin conectar y se registra. Salida de `wsl.exe` decodificada como UTF-16LE (con o sin BOM) o UTF-8.

**Riesgos que siguen (no se disimulan).** Nada de lo anterior se ha ejecutado en Windows ni en una VM (no se instaló WSL ni se tocó el PC de pruebas); el lanzador de Python no se ejecutó en la Mac: solo análisis estático y la parte pura. Por verificar en el PC: que `drvfs` presente junctions y symlinks NTFS como enlaces que no atraviesan (A2-A3, bloqueante), el fallo abierto WSL#12443 al entrar elevado (por eso cada prueba se repite en una sesión no elevada), `--cd /` y el entorno mínimo de `wsl.exe`, y `mount -t drvfs` con el automontaje apagado. Un fallo del núcleo Linux de WSL daría root en la VM y, con ello, `mount -t drvfs` de todo Windows (comparable a escapar de Seatbelt por XNU, pero el núcleo lo actualiza Microsoft y el usuario puede tenerlo desactualizado: mostrar la versión en Diagnóstico). Las demás distros del usuario comparten la VM; `truncate` no está protegido; las consultas de búsqueda web son un canal de salida, igual que en macOS.

**Pruebas** (todas en la Mac, sin Windows, sin Electron): `sandbox.equivalence.test.ts`, `backends/{backends.static,wsl-paths,wsl-spec,bridge-protocol,wsl-bridge-host,wsl-status,wsl,launcher.static}.test.ts`, `platform-caps.test.ts` (matriz plataforma × bandera) y `resources/wsl/test_protocol.py` (vectores compartidos con TypeScript, validación de INIT, multiplexor con sockets de 127.0.0.1).

## 3 tricies novies. Modo viaje: túnel rápido sin cuenta, lado del Mac (F8-B85)

**Alcance.** Opción «Modo viaje» del control remoto: salir de casa **sin ninguna cuenta** (ni del usuario ni de Lazunox) con un túnel rápido de Cloudflare (`cloudflared tunnel --url http://127.0.0.1:<puerto>` → `https://<palabras>.trycloudflare.com`). Es **experimental y sin garantía**: Cloudflare lo ofrece «para pruebas y desarrollo» y puede limitarlo o retirarlo. Este bloque es solo el lado del Mac (binario, proceso, servidor, política, servicio); la interfaz de Ajustes y la PWA son de las tandas siguientes. Todo se probó con un `cloudflared` **falso** (`e2e/fake-cloudflared/fake-cloudflared.mjs`): no se abrió ningún túnel ni se descargó nada real desde el código; la verificación real previa (T0, `cloudflared` 2026.9.3 en el Mac del dueño) fijó los hechos que siguen.

**Arquitectura.** Un segundo ejemplar del servidor de señalización (`LanSignalingServer` en modo `tunnel`) **ligado a 127.0.0.1** en un puerto aleatorio (nunca la IP de la red local ni `0.0.0.0`; se niega a arrancar si no es loopback) más un proceso hijo `cloudflared` que lo publica. Por el túnel solo se exponen: `GET /k/<T>` (puerta), `GET /__lazunox/probe/<nonce>` (autocomprobación del Mac, un solo uso), la PWA estática y el WebSocket `/ws`. Nada de IPC, motor ni otras rutas. Los datos van por WebRTC directo con STUN públicos sin cuenta (`stun.cloudflare.com`, `stun.l.google.com`; sin TURN), con DTLS y el handshake v3 + PIN sin cambios: Cloudflare ve la PWA, la señalización y metadatos, nunca `q`, secretos, PIN ni conversaciones.

**Puerta, `Host` y `Origin`.**

- `T` = 16 bytes aleatorios por túnel, solo en memoria (se renueva si el túnel se relanza). El QR lleva `https://<host>/k/<T>#s=<q>` (el fragmento no viaja a ningún servidor; `T` sí viaja a Cloudflare: es antiabuso, no una credencial). `GET /k/<T>` con `T` correcto (comparación en tiempo constante) responde `303 → /` con `Set-Cookie: __Host-lazunoxk=<T>; Path=/; Secure; HttpOnly; SameSite=Lax` (prefijo `__Host-`: sin `Domain`). Sin la galleta **todo** (incluidos `/`, `/ws`, `/cdn-cgi/`, la sonda con nonce erróneo y `/k/` con clave errónea, con cualquier método) devuelve **el mismo 404** (mismo cuerpo y cabeceras; el rechazo del WebSocket sin galleta es el mismo 404). 20 intentos erróneos por minuto bloquean `/k/*` con 429 durante 60 s sin afectar a quien ya tiene galleta.
- Mientras `cloudflared` no haya impreso el nombre, **todo responde 503** (no hay ventana en la que se acepte otro `Host`). Después: `Host` exacto igual al host público (421 con `127.0.0.1:<puerto>` u otro; en T0 se comprobó que el borde reenvía el `Host` público) y, en el WebSocket, `Origin` exacto igual al origen público. El nombre solo vale si casa con `https://<2–8 palabras>.trycloudflare.com` (sin puerto ni ruta); en la salida de `cloudflared` se busca solo **después** del banner «Your quick Tunnel has been created!», con esa regex estricta (el aviso legal nombra `https://www.cloudflare.com/…` y «trycloudflare.com» sin esquema y no casa); algo con aspecto de URL que no case, o una segunda URL distinta, es fallo cerrado (`bad-url`) y se mata el proceso.
- `/cdn-cgi/` lo sirve Cloudflare en el mismo origen (en T0: `trace`, `email-decode`, `challenge-platform`): no se usa y no hay nada sensible bajo esa ruta; el servidor local responde a esa ruta el mismo 404.
- Cabeceras: CSP con `connect-src 'self' wss://<host>`, `Cross-Origin-Opener-Policy: same-origin`, `Permissions-Policy` vacío, `no-store` salvo los recursos con huella; sin HSTS (el dominio no es nuestro). `Cf-Connecting-Ip`/`X-Forwarded-For` se usan **solo** como pista para el límite de ritmo por visitante (falsificables desde un proceso local: por eso los límites **globales** son los que protegen), nunca para autenticar.

**Límites.** 2 sockets de señalización; upgrades de WebSocket 10/min por visitante y 30/min global; HTTP 60/10 s por visitante y 200/10 s global (429); tramas de señalización ≤ 32 KiB; solo GET/HEAD (sin cuerpo). **Keepalive del WebSocket**: el borde corta un WebSocket sin tráfico a ~125 s (medido en T0, y no hay `permessage-deflate`); el Mac manda un `ping` cada 25 s y cierra el socket si en 90 s no llega nada del celular.

**Autocomprobación antes de enseñar el QR.** Tras leer la URL, el Mac pide por internet `/__lazunox/probe/<nonce>` (nonce de 16 bytes, un solo uso, 30 s) y su propia `index.html` y los scripts que referencia (con la galleta, sin comprimir) y compara bytes con lo que sirve él. Reintenta 1 s → 30 s ante fallos de red o 5xx/530 (el nombre puede tardar en resolver; en T0 hubo un 522 intermitente al abrir un WebSocket, 1 de ~6: el celular debe reintentar). Si no llega: `unreachable`. Si llega distinto: `site-mismatch` en la actividad y **no** se muestra el QR. Detecta alteraciones no dirigidas, no una versión distinta servida a un cliente concreto: Cloudflare, como terminador TLS, podría alterar el JS en tránsito (riesgo de infraestructura que no se elimina desde la página; se acepta y se documenta, como en el modo nube).

**Binario `cloudflared`.** Descarga **bajo demanda y con consentimiento** (el diálogo es del Mac; sin consentimiento, o con `allowTravelDownload:false`, no hay ninguna petición). `resources/cloudflared/pin.json` (compilado dentro del código firmado de la app) fija la versión y, para macOS arm64, **dos hashes** (el del `.tgz` y el del binario extraído; la release publica el del binario en el cuerpo y el del `.tgz` en el campo `digest` de la API), los tamaños exactos y la firma esperada: Developer ID Application: Cloudflare Inc., equipo `68WVV388M8`, identificador `cloudflared`. Descarga solo de `github.com/cloudflare/cloudflared/releases/download/…` y de `objects.githubusercontent.com`/`release-assets.githubusercontent.com` (lista cerrada; redirecciones comprobadas una a una), tope de bytes exacto, SHA-256 en flujo; `tar -tzf` debe listar **un único archivo regular** llamado `cloudflared` (sin rutas, `..`, enlaces ni más archivos); tamaño y hash del binario; `codesign --verify --strict` con el requisito Developer ID del equipo **antes** de dejarlo en `userData/bin/cloudflared-<versión>/cloudflared` (0700). **Antes de CADA arranque** se vuelven a comprobar tipo, permisos, tamaño, SHA-256 y firma; si algo no casa se borra, se audita `travel-binary-bad-hash` y se pide reinstalar. Sin auto-actualización (`--no-autoupdate`): se actualiza con Lazunox (otro `pin.json`). El generador `scripts/cloudflared/pin.mjs` exige que coincidan el cálculo local, el `digest` de la API y la tabla del cuerpo de la release, y la firma; solo lo corre una persona con red (`--network`), nunca la app ni CI, y se prueba únicamente con dobles. Solo macOS arm64 está fijado: no hay asset de Windows verificado.

**Proceso y cero huérfanos.** `cloudflared` corre en su propio grupo, vía `withDisclaim` (no hereda los permisos TCC de Lazunox), con entorno mínimo (`HOME` privado en `userData/cloudflared/home`, `PATH` del sistema, solo los proxies del usuario), sin `--config` (un archivo vacío da `ERR … was empty`) y envuelto por un **vigía `/bin/sh`**: si Lazunox muere (incluso con `kill -9`) el `stdin` del vigía se cierra y mata al túnel (verificado en T0: 0,12 s); además el vigía deja solo a `cloudflared` con `stderr` abierto, de modo que su cierre delata la muerte del proceso al instante. Se registra en `pids.json` (`kind: cloudflared`) y `killStaleServers()` limpia al arrancar **solo** lo que de verdad es el nuestro (`isOurCloudflared`: ruta fija `…/bin/cloudflared-*/cloudflared` con `--no-autoupdate` y `--url http://127.0.0.1:<puerto>`; un PID reciclado u otro `cloudflared` no se tocan). `stop()` cierra el `stdin`, `killTree` con SIGTERM, espera ≤ 3 s y remata el árbol (también un nieto en otro grupo) con SIGKILL; `killNow()` síncrono al salir (`process.on('exit')`). Caídas: relanzamiento con espera exponencial con azar 2…60 s, máximo 6 seguidas (`rate` empieza en 60 s); cada relanzamiento da **URL y `T` nuevas** y el servicio revoca los vínculos del túnel anterior, audita `travel-url-changed` y muestra QR nuevo. Tras 6 caídas: `failed`, se corta todo y Ajustes enseña el código del error. Una pérdida de conexión con el proceso vivo no se toca (`cloudflared` reconecta solo); si en 120 s no vuelve se marca `offline`.

**Servicio.** PIN **obligatorio**: un vínculo de viaje se crea `kind: travel` con `expiresAt` = fin del túnel; el celular que se va sin fijar su PIN pierde el vínculo; por el túnel solo reconecta un vínculo de viaje **con** PIN (los vínculos de LAN/nube no entran y los de viaje no valen en otro modo) y **nunca** se confirma la conexión en el Mac. Si la política (`requireConnectionConfirm`, `requirePasskey`, `allowTravelMode:false`) o el ajuste «Pedir confirmación en cada conexión» lo impiden, el modo viaje queda **bloqueado** (no se abre ni puerto ni proceso). El vínculo vale solo para ese túnel: se borra al cerrarlo (inactividad, tope de horas, «Cortar todo», salir de la app, política, caída), al relanzar con otra URL, al arrancar el servicio y al iniciar la app, y el celular recibe `bye{travel-ended}`. Cierres: 30 min sin conexiones (`idle30`) o «Mantener abierto» 4/12/24 h; en todos los casos vida absoluta ≤ `travelMaxHours` de la política; como mucho un vínculo de viaje a la vez. `travel-ice-failed` (sin IPs) cuenta las conexiones directas que no abrieron canal (`directFailures` en el estado).

**Política** (`docs/POLITICA-ORGANIZACION.md`): `allowTravelMode`, `allowTravelDownload` y `allowTravelRelay` relajan (sin archivo `true`; con archivo y la clave ausente `false`; solo `true` exacto permite); `travelMaxHours` 1–24 (con archivo y clave ausente, 1). Archivo inválido: todo cerrado. Se relee con `POLICY_POLL_MS`.

**Riesgos que siguen (no se disimulan).**

- Cloudflare puede limitar, cambiar o retirar los túneles rápidos (sin garantía de servicio; 429 al crear demasiados). `*.trycloudflare.com` está bloqueado en algunas redes corporativas y EDR por su uso en campañas de malware: la página puede no cargar o alertar al ver una app lanzar `cloudflared`.
- Cloudflare, como terminador TLS, podría alterar el JS en tránsito (la autocomprobación solo detecta cambios no dirigidos); ve IP, horas, host, `T`, la PWA y la señalización.
- El nombre `*.trycloudflare.com` puede reciclarse: por eso el vínculo es efímero, se revoca al cerrar el túnel y la PWA no registra service worker (tanda siguiente).
- La conexión directa falla con NAT simétrico en ambos lados o redes sin UDP; hasta el respaldo cifrado (entrega 2) el diagnóstico es «tu red no permite conexión directa».
- Un proceso local del mismo usuario puede falsificar `Host` y `Cf-Connecting-Ip` y llegar a la señalización (sin la clave del vínculo no pasa del handshake v3); también puede reescribir `userData` (el re-hash antes de cada arranque cubre corrupción y manipulaciones torpes, no a un atacante con ese acceso).
- No se verificó con el binario real: la supervivencia de la URL a un corte de red o a horas de reposo, `--protocol auto` con UDP 7844 bloqueado, un `/etc/cloudflared/config.yml` ajeno (daría `config-conflict`) ni redes móviles. Falta el aviso al celular 5 min antes del tope (no hay trama para ello).

**Pruebas** (sin red, sin Cloudflare, sin Electron): `tunnel/cloudflared.test.ts` (formato real capturado en T0, URL estricta, errores, plazos, nieto, `killNow`, SIGKILL al padre y `killStaleServers`), `tunnel/binary.test.ts` (hash correcto/incorrecto, tamaño de más, redirecciones, `tgz` con enlace/`..`/dos archivos/subcarpeta/ruta absoluta, binario sobredimensionado, firma, re-hash antes de arrancar, permisos 0700, sin consentimiento y política sin petición), `tunnel/pin-lib.test.ts`, `signaling/lan-server-tunnel.test.ts` (loopback, 503, `Host`/`Origin`, 404 idéntico, galleta, límites, sonda de un solo uso, keepalive), `signaling/tunnel-transport.test.ts` (con el falso real: apertura, puerta + WebSocket, corte por inactividad sin pings, 522, `inject`, errores, relanzamientos, rendición), `service-travel.test.ts`, `org-policy.test.ts`, `devices-store.test.ts`, `shared/remote/travel.test.ts`.

## 3 quadragies. Modo viaje: modelo de amenazas final, interfaz y tabla por tipo de red (F8-B86)

**Alcance.** Cierra el modo viaje (entrega 1: conexión **directa**; el respaldo cifrado por el WebSocket del túnel NO existe). Lo del Mac está en §3 tricies novies (F8-B85); aquí: la interfaz de Ajustes, el consentimiento, la PWA del celular en este modo, el modelo de amenazas final y qué funciona en cada red. **El dueño decidió no ofrecer un servidor propio como intermediario**: la interfaz no muestra la opción de servicio fijo; es «Solo esta red» (predeterminado) o «Modo viaje (sin cuenta), experimental».

**Interfaz (Ajustes › Celular).** Selector de modo; explicación corta y honesta (el enlace cambia al reiniciar el túnel, hay que vincular en casa, el Mac debe estar encendido con Lazunox abierta, puede no funcionar en redes móviles o de empresa, el tráfico pasa por la red de Cloudflare que no ve las conversaciones pero sí que hay un túnel y la señalización). **Consentimiento obligatorio** antes de descargar `cloudflared` (diálogo con tamaño ≈ 20 MB, origen oficial, verificación de firma y huellas, se puede borrar; botón «Descargar y activar», foco inicial en «Cancelar»): sin él no hay ninguna petición de red (`activateTravelFlow`, probado). Duración `idle30` (predeterminada) / 4 / 12 / 24 h recortada por `travelMaxHours`; estado del túnel con `aria-live`, cuenta atrás solo con duración fija, motivos de error por código (nunca texto crudo del binario), bloqueos por política / confirmar cada conexión / passkey con explicación, QR «válido solo para este túnel». En Windows o Mac Intel el modo no se ofrece y se explica. `remote:travelInstall` (`{ consent: true }` exacto) y `remote:setTravelKeep` tienen esquema estricto y son clase **X**: el celular no puede descargar nada ni cambiar la duración.

**PWA en modo viaje** (`pwa/src/mode.ts`, `rtc.ts`, `client.ts`). Se reconoce **solo** con HTTPS y el origen exacto `https://<palabras>.trycloudflare.com` (HTTP, puertos, subdominios o dominios parecidos no cuentan). El vínculo vive en IndexedDB **de ese origen** con la clave `CryptoKey` NO exportable (sin sala: el origen identifica al Mac) y vale solo para ese túnel; `bye{travel-ended}` con la prueba del Mac lo borra (sin prueba no se borra: podría estar inyectado). No se instala como app (se bloquea `beforeinstallprompt`) ni registra service worker (y retira cualquiera previo): el origen es efímero y reciclable. Señalización por `wss://<host>/ws` con **reintento ante el 522** (3 intentos, 0,5/1,5/4 s: `TRAVEL_WS_RETRY`); ICE solo con los STUN públicos (`TRAVEL_STUN_URLS`, sin relé aunque llegara uno) y plazo de **12 s**; el keepalive es del Mac (ping cada 25 s; el navegador contesta solo). Errores propios: «el enlace caducó, vuelve a escanear en casa» (no se llegó al túnel), «el Mac no responde» (canal cerrado), «tu red bloquea la conexión directa» (`ice-failed`) y «modo viaje cerrado». Ninguno borra el vínculo salvo `travel-ended` verificado. Presupuesto de peso respetado (arranque 286 KB gzip, `boot.js` 201 KB).

**Modelo de amenazas final.**

| Quién / qué                                                         | Capacidad                                                                                                              | Defensa                                                                                                                                                                                        | Riesgo que queda                                                                                                                                                  |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Quien conozca el host (escáner, historial, registros de Cloudflare) | Pedir páginas al túnel                                                                                                 | Puerta `/k/<T>` (128 bits, solo memoria) → 404 idéntico para todo sin galleta; límites de ritmo; 2 sockets                                                                                     | `T` viaja por Cloudflare y sale en el historial del navegador del celular al escanear: es antiabuso, no credencial. Denegación de servicio mientras dure el túnel |
| Quien fotografíe el QR (120 s)                                      | Intentar vincular                                                                                                      | `q` en el fragmento (no viaja); código de 6 dígitos + «¿Vincular?» en el Mac, PIN obligatorio; 5 fallos anulan el QR                                                                           | Hay que vincular **en casa**, con el QR delante                                                                                                                   |
| Quien robe el vínculo del celular                                   | Reconectar                                                                                                             | Hace falta el PIN (scrypt, 5 fallos revocan); el vínculo caduca con el túnel y se revoca al cerrarlo                                                                                           | Un vínculo robado y un PIN conocido valen mientras viva ESE túnel                                                                                                 |
| Cloudflare (termina TLS)                                            | Ver IP del celular y del Mac, horas, host, `T`, la PWA, el SDP y la señalización; **podría alterar el JS en tránsito** | Los datos van por WebRTC/DTLS directo con el handshake v3 ligado a las huellas (Cloudflare no tiene `K`); la autocomprobación detecta cambios no dirigidos; lo peligroso se confirma en el Mac | **No se elimina** desde la página: confianza en Cloudflare. Una alteración dirigida a un cliente no se detecta. No ve `q`, secretos, PIN ni conversaciones        |
| STUN (Cloudflare, Google)                                           | Ver la IP pública de cada lado                                                                                         | Dos proveedores, sin cuenta                                                                                                                                                                    | Ven IP y hora                                                                                                                                                     |
| Nuevo dueño de un nombre `*.trycloudflare.com` reciclado            | Servir su JS en ese origen y usar la clave guardada allí                                                               | Vínculo efímero y revocado al cerrar; clave no exportable; sin service worker; borrado en `travel-ended`                                                                                       | Mientras el túnel vive el nombre es nuestro; después, la clave ya no abre nada                                                                                    |
| Proceso local del mismo usuario                                     | Falsificar `Host`/`Cf-Connecting-Ip`; reescribir `userData`                                                            | Sin la clave del vínculo no pasa del handshake v3; re-hash y firma de `cloudflared` antes de cada arranque                                                                                     | Quien escribe en `userData` ya gana (como con el resto de la app)                                                                                                 |
| Redes / EDR                                                         | Bloquear `*.trycloudflare.com` o alertar al ver `cloudflared`                                                          | Consentimiento explícito, ruta y firma fijas                                                                                                                                                   | Nada técnico lo evita                                                                                                                                             |
| Cloudflare como servicio                                            | Limitar, cambiar o retirar los túneles rápidos (sin garantía; «para pruebas y desarrollo»)                             | Etiqueta «experimental», errores claros                                                                                                                                                        | Puede dejar de funcionar sin aviso                                                                                                                                |

**TABLA HONESTA: qué funciona en cada red (entrega 1 = conexión directa, sin relé).** Mac en casa con un router doméstico normal. **Verificado** = medido con el binario real o con pruebas; **esperado** = deducido de cómo funciona la perforación de NAT y de la documentación, **no comprobado**; **no verificado** = no se ha probado nunca.

| Red del celular                                      | Carga la página (túnel)                            | Conexión directa                                                         | Estado de la evidencia                                                                                                                           |
| ---------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Wi-Fi de otra casa (router doméstico)                | Sí                                                 | Casi siempre sí (NAT de mapeo independiente en ambos lados)              | **Esperado.** No verificado con una segunda casa. En T0 solo se vio que el Mac de pruebas tiene NAT de mapeo independiente (preserva el puerto)  |
| 4G/5G con CGNAT «cono» o IPv6 en ambos lados         | Sí                                                 | Normalmente sí                                                           | **Esperado, no verificado.** IPv6 y operadoras chilenas sin probar                                                                               |
| 4G/5G con CGNAT simétrico                            | Sí                                                 | **Depende del router de casa**: si filtra por dirección y puerto, **no** | **Esperado; es el caso de fallo más probable.** No verificado. Sin respaldo cifrado la app solo diagnostica «tu red bloquea la conexión directa» |
| Café/hotel con UDP abierto (portal cautivo aceptado) | Sí                                                 | Normalmente sí                                                           | **Esperado, no verificado**                                                                                                                      |
| Red que bloquea UDP saliente                         | Sí                                                 | **No**                                                                   | **Esperado.** No verificado                                                                                                                      |
| Red corporativa con filtro DNS/proxy                 | **A menudo no** (dominio bloqueado por reputación) | No                                                                       | **Esperado, no verificado.** Nada que hacer sin un servidor propio                                                                               |
| Mac en una red que bloquea 7844 (oficina)            | —                                                  | —                                                                        | El túnel no abre («este Mac no logró conectarse con Cloudflare»). `--protocol auto` con UDP 7844 cerrado: **no verificado**                      |
| Mac dormido, apagado o reiniciado                    | —                                                  | —                                                                        | Dormido: quizá vuelve, **no verificado** (T0 no probó 10 min ni 2 h de reposo). Reiniciado: el enlace muere y hay que vincular de nuevo en casa  |
| Corte de red del Mac con el túnel vivo               | —                                                  | —                                                                        | Se supone que `cloudflared` reconecta con la misma URL: **no verificado**                                                                        |

Verificado en T0 con el binario real (2026.9.3, Mac arm64, Chile): firma Developer ID y notarización, URL en ≈ 4 s y registro en ≈ 9 s, `Host` público reenviado, `Origin` conservado, WebSocket hasta 1 MiB, corte a ~125 s sin tráfico (por eso el ping de 25 s), sin `permessage-deflate`, un 522 intermitente (por eso el reintento), vigía de `stdin` (el hijo muere en 0,12 s tras `kill -9` al padre), STUN de Cloudflare y de Google responden. **No se ha probado todavía en ningún celular real ni con datos móviles**: los pasos están en `docs/REMOTO-PRUEBA-MANUAL.md` (sección «Modo viaje») y sus resultados deben anotarse aquí antes de dar el modo por probado.

**Qué NO hace y por qué.** Sin servidor fijo no hay forma segura de avisar al celular de una URL nueva (cada túnel nuevo tiene otro nombre), de despertar el Mac ni de instalar la PWA. El respaldo por el WebSocket del túnel con cifrado propio queda para una entrega posterior tras revisión criptográfica externa; hasta entonces, donde la perforación falle, el modo viaje no conecta.

**Verificación real de punta a punta (F8-B87).** `scripts/travel-smoke.cjs` (a mano, NO en `npm test`) corre dentro de Electron con los componentes de producción y red real: descarga, extracción, dos hashes, firma, ejecución sin Gatekeeper, ciclo de vida (vigía, `withDisclaim`, `HOME` privado), URL, autocomprobación, rutas del túnel y cierre sin huérfanos. Encontró dos fallos que los simulacros no podían ver: (1) `net.fetch(url, { redirect: 'manual' })` de Electron lanza «Redirect was cancelled» y la descarga fallaba al instante; ahora `tunnel/manual-fetch.ts` usa `net.request` (evento `redirect`, siempre se aborta y cada salto lo valida `CloudflaredBinary`: lista cerrada de hosts, https, sin puerto ni credenciales; el pin, el tamaño exacto y los dos SHA-256 no cambian); (2) el nombre del túnel aún no existe en el DNS cuando `cloudflared` imprime la URL y la primera consulta quedaba en la caché negativa del resolvedor (60 s), así que la autocomprobación daba `ENOTFOUND` y el QR no salía: ahora `signaling/tunnel-dns.ts` pregunta a los servidores autoritativos de `trycloudflare.com` (el nombre del túnel lo ven esos servidores de Cloudflare, no un resolvedor público) y conecta a la IP que dan con el certificado validado por SNI; solo con el autoritativo inaccesible recurre al sistema. Además: el proceso corre en la carpeta de su `HOME` privado y el plazo de arranque pasa de 30 a 60 s (una ejecución real superó 30 s). **Sin verificar con el binario real**: los pings del Mac por el túnel y `hello`→`ready` por el WebSocket del túnel (probados con el falso; con el real se vio que el WebSocket abre con galleta y `Origin` exactos y que el servidor responde), redes móviles y celular real.

## 3 quadragies bis. Retirada de las cuentas y migración de la sesión heredada (F8-B88)

**Decisión del dueño:** Lazunox ya no tiene cuentas ni inicio de sesión. El comportamiento es el de la antigua compilación con
`ACCOUNT_API = null`, sin el código muerto.

**Superficies que desaparecen.** (1) Los 9 canales invoke `account:state|google|cancel|retry|emailStart|emailVerify|signOut|delete|export`
y el evento `account:changed`, con sus esquemas, handlers y entradas de la política del remoto (la **R** `account:state` y la **D**
`account:signOut`). (2) La red saliente de main hacia el servidor de cuentas (`/v1/auth/*`, `/v1/me` cada 24 h, `/v1/logout`,
`DELETE /v1/me`). (3) El servidor HTTP loopback en `127.0.0.1:<aleatorio>` y la apertura del navegador con una `auth_url` dictada por el
servidor. (4) El token portador guardado en disco. (5) Las variables `LAZUNOX_ACCOUNT_URL`, `LAZUNOX_ACCOUNT_DISABLED` y
`LAZUNOX_TEST_PLAIN_STORE`. (6) El bloqueo de Quick Entry, atajo global y bandeja por falta de sesión. No cambian la CSP (la cuenta
salía por `net.fetch` desde main, que la CSP no controla), `CHANNEL_ROLES`, los preloads ni el protocolo `lazunox://app`.

**Migración.** `cleanLegacyAccountSession` (`src/main/legacy-account-cleanup.ts`, sin Electron: no recibe `safeStorage`) se llama en cada
arranque, junto a la limpieza del navegador heredado, y es idempotente. Borra **solo** estos archivos regulares (o el enlace, nunca su
destino) directamente en `userData`, sin recursión: `account.bin`, `account.bin.tmp`, `account.test.json` y `account.test.json.tmp`.
Una carpeta con ese nombre no se toca. Se puede quitar en una versión >= 0.6.

**Qué NO se borra.** La clave del Llavero del sistema (`Lazunox Safe Storage`, que comparte `remote.bin`): la función no descifra ni
invalida nada, así que `remote.bin` (los celulares vinculados) sigue descifrándose. Tampoco `settings.json`, `opencode-data/` (claves de
IA), las conversaciones, `migrations.json` ni la `localStorage` del renderer (la bandera inerte `lazunox.account.note` queda, sin datos
personales).

**Guardias.** `policy.test.ts` (cobertura al 100 %: la política no puede conservar canales que ya no existen), `schemas.test.ts`,
`src/test/no-accounts.test.ts` (ningún canal, política, dominio ni variable de cuenta en `src/`) y `legacy-account-cleanup.test.ts`.

**Fuera del repo.** El servidor, el VPS, el DNS `api.onyxcode.cl`, el cliente OAuth y la base de usuarios los gestiona el dueño; **sus
datos en el servidor no se borran desde la app**. Volver a una versión antigua con la cuenta encendida obliga a entrar de nuevo.

**Barra de aprobación de Tareas (F8-B93).** La barra compacta sobre el compositor se oculta solo si la tarjeta equivalente (mismo comando o ruta LITERAL y los mismos botones, en el mismo orden) está visible en la conversación al ≥60 %. Cierre seguro: si la tarjeta no existe, está en otra tarea o el navegador no ofrece `IntersectionObserver`, la barra se muestra (`shouldShowBar`, `approval-bar.test.ts`).

## 3 quadragies ter. Tarjetas de permiso de escritorio (ND)

Rediseño SOLO de escritorio de las tarjetas de permiso de Tareas y Code (anatomía `oc-perm`, `role="alertdialog"`); el celular/PWA no cambia ni un píxel (`isRemoteSurface()` bifurca; `policy.ts`, `src/shared/remote/mac-confirm.ts` y `mac-confirm-parity.test.ts` quedan sin diff).

**Teclado seguro (solo escritorio; `lib/perm-guard.ts` + `usePermGuard`).** No hay atajo global: la lógica vive en `onKeyDown` del contenedor de la tarjeta. `⌘↵` (Ctrl+↵ en Windows) solo responde con foco en la tarjeta, `document.hasFocus()`, tarjeta visible ≥60 % (`IntersectionObserver`), armada 600 ms y sin `repeat`/IME/Alt/Shift; si el foco está en la textarea de «Rechazar con indicaciones», `⌘↵` envía la nota (rechazo), nunca permite. `Enter` sin modificador NUNCA permite: sobre «Permitir una vez»/«Permitir siempre» hace `preventDefault()`. `Esc` rechaza (o cierra la nota). Ningún botón Permitir recibe foco automático (la tarjeta no roba el foco al compositor); se llega por Tab, clic o «Revisar». Con varias pendientes, `⌘↵` solo actúa en la tarjeta que tiene el foco y, al resolver una, el foco pasa al contenedor de la siguiente (arranca desarmada), nunca a un botón Permitir.

**Armado.** Los botones que conceden acceso se deshabilitan hasta 600 ms de visibilidad continua (`data-armed`); se desarman si la tarjeta deja de verse o el contenedor se desplaza >24 px. Sin `IntersectionObserver`, el clic arma por tiempo y `⌘↵` queda desactivado. Doble envío: `busyRef` síncrono; tras responder, todo `disabled` hasta desmontar; un error rehabilita y desarma.

**Retirada del 1/2/3 global de Code (decisión del dueño).** El `window.addEventListener('keydown')` que hacía «2» = permitir siempre desde el compositor vacío se elimina (riesgo existente). El prop `hotkeys` se conserva y solo decide si se pinta el `<kbd>` de `⌘↵`; la rama móvil (`MobilePermissionCard`) queda intacta. §3 vicies octies («el permiso ya no escucha 1/2/3») sigue válida para el celular; ahora vale también para el escritorio.

**Contenido literal y orden.** El comando/diff se muestra literal, envuelto y sin recortar hasta 200 líneas / 20 000 caracteres (después `max-h-96` + «El comando sigue: N líneas en total»), con prefijo `$` (`aria-hidden`), y los caracteres ocultos se avisan como hoy. La consecuencia (`effect`) la redacta la app, no el modelo; la descripción del modelo va aparte y «no verificada». La barra compacta, para un comando destructivo, con salto de línea, >120 caracteres o caracteres ocultos, solo ofrece «Revisar» y «Rechazar» (nunca se aprueba a ciegas).

**Riesgo residual.** El clic que cae en otro botón al moverse la tarjeta se mitiga con posiciones fijas + armado/desarme; el atajo accidental, con las condiciones de `⌘↵` y el bloqueo de Enter; la fuga al celular, con la bifurcación `isRemoteSurface()` y las pruebas `*mobile-pin` (fijadas antes de tocar el código). Como antes, la confirmación en el Mac del remoto (`policy.ts`) y el sandbox Seatbelt no cambian.

**Guardias.** `perm-guard.test.ts` (barrido de teclas: nunca se devuelve «always»; cada condición falsa de `⌘↵` → `none`; Enter → `block-enter`; `armState` <600 ms no, 600 ms sí, desarme al ocultarse y con Δy>24), `PermissionPrompt.desk.test.tsx`/`PermissionCard.desk.test.tsx` (orden DOM, `aria-*`, `<kbd aria-hidden>`, botones Permitir `disabled` en el primer render, sin `<kbd>1</kbd>` en Code), `e2e/specs/permisos-escritorio.e2e.ts` (axe limpio, doble clic → una respuesta, foco al segundo contenedor y nunca a un botón Permitir).

## Rediseño de la PWA: la tarjeta de permiso también en la raíz de Tareas (F8-B102)

El flujo de aprobación **no cambia**: mismas respuestas (`replyPermission` / `replyPermissionAlways`, rechazo con mensaje), misma política del Mac
(`policy.ts`, `canApproveCommands`, confirmación en el Mac, tope de 20/h) y mismos textos de seguridad. Sin diff en `src/main/**`, `src/shared/remote/**`,
`policy.ts`, `mac-confirm*`, `command-denylist.ts` ni `pwa/src/**`. Lo que cambia es la presentación en el celular: la tarjeta (`PermissionCard`)
ahora se muestra también en **Inicio de Tareas**, con el título de la tarea encima, y los botones salen de `perm-actions.ts`. Orden en un permiso
**destructivo**: «Rechazar» arriba (ancho completo, 44 px), después «Permitir una vez» (peligro) y «Rechazar con indicaciones»; sin «Permitir siempre».
Ningún botón de permiso lleva `autoFocus` y se deshabilitan mientras hay una respuesta en curso. Push «Esperando aprobación» y avisos fuera de la app
**no se implementan** (siguen pendientes de decisión). El punto de la pestaña Tareas y el aviso de Inicio solo reflejan permisos cuando el store de
Tareas ya está conectado a una carpeta.

## 3 quadragies quater. Tareas en Windows: beta opcional (decisión del dueño 2026-10-07; antes «APAGADO»; F8-B105/B106/B107, W10)

**Arranque anticipado (F8-B277, 2026-11-12).** La app puede preparar al inicio un único motor aislado para la última carpeta usada. La ruta persistida solo orienta esa precarga: vuelve a pasar aprobación, política de carpetas, enlaces, puerta de integridad y estado WSL; nunca concede Control total. Se conserva como máximo un servidor aislado frente al apagado por inactividad, y el límite de capacidad puede desalojarlo si está ocioso. Al cerrar se cancelan el temporizador y la renovación de unidades y se espera el arranque pendiente antes de detener servidores. La caché nueva guarda solo `wsl --version` por cinco minutos y se invalida ante errores, estado no preparado, instalación o eliminación; versión y listado se consultan en paralelo. Se reutiliza el backend por pin y ubicación, pero se releen la puerta y el listado/probe de la distro en cada arranque. No se persisten estados `ready`, permisos ni resultados de integridad. Las unidades se consultan mediante `DriveInfo` de .NET, con TTL de 30 s y renovación anticipada. Desde F8-B302 (V27), un fallo conserva la última lista buena solo mientras tenga menos de 120 s desde el inicio de su consulta original; reutilizarla no renueva su fecha, tampoco en el contexto síncrono ni para `realpath`. Cada lectura fallida se reintenta una vez (3 s en el primer intento, 10 s en el segundo) y se anota en `problemas.log` con un motivo acotado, sin rutas, comandos, salida ni mensajes arbitrarios del proceso. La renovación en segundo plano mantiene el contexto reciente mientras las consultas funcionan; nunca dispensa el límite de 120 s: sin acierto reciente, política y resolución de rutas cierran. Los registros debug de tiempo no contienen carpetas, credenciales ni datos de la sesión. Revisión independiente de las zonas protegidas aprobada; ejecución nativa y consumo de memoria pendientes del PC.

**Decisión del dueño (2026-10-07).** Tareas en Windows pasa de «apagado hasta tener informes» a **beta opcional**: va en el instalador de Windows con la imagen incluida (`resources\wsl\images`), el usuario la enciende con un consentimiento propio y no se publica nada. Esto es una decisión expresa del dueño y **acepta el riesgo de lo no verificado**; no es una prueba de que el aislamiento funcione. En este árbol `TASKS_WIN_BUILD` sigue en `false` hasta el commit aparte que lo cambia; lo que sigue describe el diseño aprobado y lo que ya existe.

**Verificado (PC real).** La batería parcial `scripts/win/attack/attack_suite.py` (38 pruebas) y una sesión real 2/2 (`wsl-it.ps1`: `setup()` desde la imagen, `ready`, servidor como `lazunox` con uid 1000, `CapEff=0`, `NoNewPrivs=1`, montajes `noexec,nosuid,nodev`, `case=off`). Aislamiento de la distro: Landlock, sin red salvo el proxy, solo carpetas aprobadas, sin SUID, sin interop y sin unidades montadas.

**NO verificado (el aviso de la beta lo dice sin eufemismos).** La batería A1–A20 completa y los informes de las dos sesiones (elevada y normal); el fallo abierto de WSL con sesión elevada (microsoft/WSL#12443); A3 (symlink NTFS); la imagen y el OpenCode de Linux no están firmados por un tercero; no hay auditoría externa. Defender y SmartScreen sobre un instalador sin firma Authenticode tampoco se han probado.

**La guardia de informes se sustituye por la puerta de beta consentida.** `gate()` falla cerrado y exige: (1) consentimiento beta vigente (`userData/tasks-win-beta-consent.json`, `{version, at}`, escrito **solo por `main`**, versionado y revocable; relido del disco en cada arranque de servidor, así que revocar apaga el backend aunque la app siga abierta; archivo ausente, corrupto o de otra versión = sin consentimiento; el ajuste `tasksWinBeta` que escribe el renderer **no cuenta**); (2) huella del paquete incluido (`lstat` sin enlaces, tamaño y sha256 contra `pin.json`); (3) carga (`.py` y OpenCode) con su huella; (4) `state.json` del usuario con el `rootfsSha` del pin; (5) distro `ready` (`startTasksServer`); (6) política `disableWslTasks`. Además: **Tareas se niega a arrancar si Lazunox corre elevado (administrador)**, como Control del PC (respuesta 1 del dueño, por WSL#12443). **Alcance honesto de la huella:** es una comprobación de integridad contra corrupción, **no** contra un atacante local con permiso de escritura en la carpeta de la app (puede cambiar `pin.json` igual que el paquete). `tasks-win-report.ts` queda archivado como herramienta opcional (si algún día se completa la batería A1–A20 vuelve a valer) y deja de usarse en producción.

**Imagen: solo avanzar, descarga conservada.** Se avanza de versión de imagen y no se reinstala una anterior (respuesta 2). La URL de `wsl-rootfs` conserva la forma de URL del repo de la imagen WSL que fija `wsl-pin.ts` (organización D9 pendiente) aunque el archivo no esté publicado, y `parseWslPin` no se relaja (respuesta 3): el camino de descarga se conserva y falla cerrado (404) si se usa; el predeterminado es el archivo incluido, copiado a la caché y verificado con el mismo sha256.

**Texto anterior de esta sección (previo a la decisión).** Los puntos siguientes se escribieron cuando la función estaba apagada; donde dicen «informe del PC» o «sigue APAGADO» manda el bloque de decisión de arriba.

**En una frase (anterior).** Tareas en Windows no se puede activar hoy, y a propósito. El código del aislamiento con WSL2 está escrito y probado en macOS con dobles; **nada de esto se ha ejecutado en un Windows real**. Que las pruebas de macOS pasen no significa que el aislamiento de Windows funcione. (Matiz de la decisión: lo marcado arriba como «Verificado (PC real)» sí se ejecutó en un PC real.)

**Qué existe (verificado en macOS, con la plataforma inyectada).**

- **Apagado de verdad.** `TASKS_WIN_BUILD` es un `false` literal en `src/shared/feature-flags.ts` (una guardia lee ese literal). Con él en `false`, la bandera `tasksWin` es falsa aunque el usuario la pida, aunque exista `LAZUNOX_TASKS_WIN=1` y aunque no haya política. En Windows no hay modo Tareas, ni canales de Tareas, ni backend.
- **Falla cerrado.** En Windows, `selectBackend` ya no devuelve «sin aislamiento»: lanza salvo que estén todos los permisos (bandera, constante, informe del PC en verde y la imagen fijada). `startTasksServer` rechaza `noSandbox` en win32 y exige que el entorno aislado esté `ready` antes de abrir proxies o procesos. «Control total» no existe en `main` en Windows (también se descartan concesiones viejas en disco). La batería A18 de macOS cubre estos puntos por completo.
- **Guardia con informe del PC.** `tasks-win-report.guard.test.ts` impide poner `TASKS_WIN_BUILD=true` sin dos informes (`docs/evidence/tasks-win-report.{elevated,normal}.json`, sesión elevada y normal) en verde, con los hashes de los archivos de aislamiento iguales a los actuales (si cambia un byte de `launcher.py` hay que repetir la batería) y con la imagen y la versión de OpenCode iguales a las fijadas. Hoy esos informes **no existen**: la guardia solo valida el esquema.
- **Política de carpetas restrictiva** (`folder-policy-win.ts`, zona intocable; la decisión D4 del dueño sigue por confirmar). Lista cerrada que falla cerrado: solo discos fijos locales (se rechazan red, extraíbles, `subst`); raíces de unidad, `Windows`, `Program Files*`, `ProgramData`, `Users` salvo el perfil propio, todo `AppData`, claves (`.ssh`, `.aws`…), la carpeta de Lazunox y cualquier carpeta que contenga una zona vetada. Si no hay una lista buena de unidades de hace menos de 120 s, no se aprueba nada; un fallo aislado conserva solo el acierto que aún cumple ese límite (F8-B302). Una carpeta con un enlace simbólico o junction dentro (o en un ancestro) se rechaza, y también si no se pudo comprobar.
- **Rutas: traducir no es autorizar.** `C:\a\b` ⇄ `/win/c/a/b` (UNC, `\\?\`, `\\.\`, ADS `:`, `..`, nombres reservados, 8.3 y relativas se rechazan). Toda ruta que llega a `main` pasa por una sola puerta (`resolveUiPath`) y después por `assertInsideApproved` (con `realpath.native`). En la interfaz, el renderer solo traduce para hablar con OpenCode (`directory` de las llamadas) y para **mostrar** `C:\…`; la autorización sigue únicamente en `main` y no se movió al renderer (`src/renderer/.../tasks/impl/{path-map,conn-paths}.ts`).
- **Almacenamiento.** En Windows `storage.ts` no usa `du`: recorre el árbol con Node, sin seguir enlaces y con tope de 200 000 entradas y 60 s.
- **Estado del entorno.** `tasks:sandbox:status|setup|cancel` y la tarjeta «Preparar Tareas en Windows». «Volver a comprobar» manda `force` y se salta la caché de 5 s de `main` (el sondeo automático la usa, porque sondear arranca la distro). El canal sigue siendo de lectura para el celular.
- **Modelo del aislamiento** (sin cambios respecto a F8-B81): distro propia sin unidades ni interop, red vacía, Landlock, clave real fuera de la VM, `wsl.exe` en lista cerrada y nunca `--shutdown`.

**Batería A1–A20 (22 filas con A6b y A7b).** Está **diseñada y automatizada solo en su parte de macOS** (`win-attack.battery.test.ts`): 1 ataque queda cubierto por completo en macOS (A18, sin aislamiento imposible), 10 solo en parte (rutas, política, enlaces con `lstat` inyectado: A1–A6b, A7b, A16, A19) y 11 exigen el PC (A7–A15, A17, A20: montajes, interop, canario de credenciales, red, escalada, borrado con Landlock, puente real, ciclo de vida). **No se ha ejecutado ninguno en el PC**; el guion `scripts/win/tasks-attack.ps1`, el «shim» y el arnés de PC están diseñados en el plan pero **todavía no están en el repositorio**.

**Lo que falta antes de poder encender (no se disimula).**

1. La imagen Debian fijada (`wsl-rootfs` en `pin.json`), el empaquetado de `resources/wsl` y su descarga/importación real.
2. Correr la batería en el PC, en sesión elevada y en sesión normal, y guardar los dos informes en `docs/evidence/`.
3. Lo que solo se sabe en Windows real: si `drvfs` deja pasar junctions y symlinks NTFS (A2/A3, bloqueante; si pasan, no se enciende), el fallo abierto WSL#12443 al entrar elevado, `case=off` en los montajes, las unidades de red y `subst` reales, y el rendimiento.
4. La decisión del dueño sobre la política de carpetas (D4) y sobre la bandera (D2), y el cambio de `TASKS_WIN_BUILD` en un commit aparte.

**Riesgos que seguirán aunque todo salga bien.** `truncate` no está protegido (igual que en macOS); las demás distros del usuario comparten la VM y el núcleo de WSL, que actualiza Microsoft (se mostrará su versión en Diagnóstico); un hardlink que el usuario ya hubiera creado hacia fuera de la carpeta sí se lee; los nombres que Windows no maneja bien (reservados, punto o espacio final) pueden dejar residuos; las consultas de búsqueda web son un canal de salida, igual que en macOS.

**Pruebas (macOS, sin Windows ni Electron).** `win-attack.battery`, `ui-path`, `folder-policy.win`, `win-context`, `win-drives`, `select-backend`, `sandbox.win`, `tasks-win-flag`, `tasks-win-report` y su guardia, `storage.test.ts` (recorrido con Node), `tasks-sandbox-handlers.test.ts` (`force`), `actions.directory.test.ts` (ruta del sandbox en las llamadas y ruta de Windows en pantalla; macOS idéntico), más `sandbox.equivalence.test.ts` sin regenerar su fixture.

## 3 quadragies quinquies. Control del PC en Windows: beta opcional con Tareas (decisión del dueño 2026-10-07; antes «APAGADO», plan win-C)

**Decisión del dueño (2026-10-07).** Control del PC en Windows pasa a **beta opcional**, disponible **solo si Tareas beta está encendida** (`tasksWin` en la fórmula de `resolveComputerWin`) y con `cu-helper.exe` presente. No tiene interruptor propio: su puerta es el consentimiento de la tarjeta (`computer-win-consent.json`, casilla + armado de 600 ms, escrito solo por `main`; sin consentimiento el MCP responde «sin consentimiento» antes de cada herramienta). Se niega a arrancar si Lazunox corre elevado. Está **cableado** (`src/main/computer/computer-win-flag.ts` → `computerWinOn` en `main/index.ts` → `caps.computer` y `TasksManager`; el empaquetado exige el helper compilado) y, con `TASKS_WIN_BUILD = true` (Estado 2026-11), se enciende junto con `tasksWin` cuando `cu-helper.exe` está presente. Es una decisión expresa del dueño que acepta el riesgo de lo no verificado.

**Verificado en el PC real: solo** que el helper compila y responde `version`, `screens`, `cursor` y `permissions` (`session` salió 12 por escritorio seguro: falla cerrado). **NO verificado, sin eufemismos:** SendInput, UI Automation, capturas con máscara, STOP/EOF, Defender y SmartScreen; firma Authenticode pendiente; y todo lo no verificado de Tareas (sección anterior), porque Control del PC corre dentro de ella.

**Texto anterior de esta sección (previo a la decisión).** Donde dice «no se puede activar hoy» o «sigue APAGADO» manda el bloque de decisión de arriba.

**En una frase.** Control del PC en Windows (UI Automation) no se puede activar hoy, y a propósito: depende de las banderas `computerWin` y `tasksWin` (Control total es un modo de Tareas, que en Windows sigue apagado, sección anterior) y casi todo lo que toca el escritorio **no se ha ejecutado nunca en un Windows real**. Que las pruebas de macOS pasen no demuestra que SendInput, UI Automation o las capturas funcionen en Windows.

**Modelo.** Windows no tiene TCC; lo sustituye la propia app. Las piezas, igual que en macOS pero con otras puertas:

- **Helper nativo** `cu-helper.exe` (Rust, `resources/computer-use/win/`), un proceso por comando y el mismo protocolo de línea de comandos y JSON (`resources/computer-use/protocol.json`). Manifiesto `asInvoker`, DPI por monitor, **sin `uiAccess`**: no puede ni debe controlar ventanas elevadas. Solo el monitor principal en la v1.
- **Consentimiento de equipo**, versionado y revocable (`src/main/computer/policy/consent-win.ts`); sin él, todo lo que genera entrada o captura falla cerrado con código 12. El helper lo recibe por `COMPUTER_WIN_CONSENT=1`; que el MCP lo ponga tras consultar a `main` (`GET /consent`) es parte del cableado de C4, que aún no está en esta rama.
- **Se niega, sin excepciones, a actuar** si Lazunox corre elevado, si hay escritorio seguro (UAC, Ctrl+Alt+Supr, bloqueo), si no hay sesión interactiva (SSH) o si la ventana destino tiene integridad alta. Lista de **bloqueadas siempre** por ejecutable o AUMID (`consent.exe`, `LogonUI.exe`, Seguridad de Windows, `mmc`, `regedit`, Administrador de tareas, gestores de contraseñas): nunca concedibles, enmascaradas y sin acciones.
- **Concesiones por app** (ver, clic, control total) con clave `exe:<ruta>|pub:<editor>` o `aumid:<id>` (`policy/app-key.ts`): un `chrome.exe` falso en otra carpeta no hereda la concesión.
- **Capturas con máscara que falla cerrado:** Windows no puede sacar del compositor las apps sin concesión como ScreenCaptureKit; se tapan por orden Z y, si no se puede enmascarar con seguridad, **no hay captura** (en macOS sigue siendo «lo que se pueda»).
- **Teclas:** política pura en `policy/win-keys.ts` (rechaza `win+r`, `win+x`, `win+l`, `ctrl+shift+esc`, `ctrl+alt+del`, `cmd`, el propio atajo de parada…), **límites de tasa** por sesión (`policy/rate-limit.ts`) y **registro auditable sin el texto tecleado** (`policy/audit.ts`). Son comportamientos nuevos que **solo existen en Windows** hasta que el dueño decida llevarlos al Mac.
- **Parada:** botón Detener, Esc físico (gancho `WH_KEYBOARD_LL` de solo escucha, que anota la hora y no guarda teclas), atajo global **`Ctrl+Alt+Mayús+Esc`** (`Ctrl+Mayús+Esc` es el Administrador de tareas y no se puede registrar), bloqueo de sesión y, por stdin, `STOP`/EOF: el helper suelta botones y modificadores y sale con 3; después se ejecuta siempre `release-input`.
- **Disponibilidad del atajo (F8-B660).** Solo se ofrece la combinación si el proceso principal confirma el registro. La barra recibe ese indicador en el evento de presentación existente y conserva Detener incluso si falla el registro. Sus permisos IPC no cambian.
- **Agente** `resources/opencode/agents-win/computer.win.md`: mismo flujo Plan → Aprobar → Ejecutar y la misma puerta del plan (`lazunox-plan-gate`), sin grabación, voz ni Seatbelt, con `ctrl` en vez de `cmd`, nunca aprobar UAC, nunca teclear secretos, sin acciones destructivas sin confirmar y trata lo que devuelve la pantalla y UI Automation como datos no confiables. **Control total no tiene sandbox**: las reglas de `bash` (confirmar `SendKeys`, `CopyFromScreen`, `Get-Clipboard`, `reg`, `schtasks`; denegar `cu-helper`, `RunAs`, `Set-MpPreference`, `shutdown`) son defensa en profundidad, **no una frontera**.
- **Qué agente se usa** (`src/main/tasks/computer-agent.ts`, llamado desde `manager.ts`): en macOS no cambia nada (ni se toca el archivo); en Windows `computer.md` se sustituye por `computer.win.md` solo con `computerWin` y `tasksWin` efectivas, se restaura el de macOS al apagarlas y, si falta el de Windows con la función encendida, **no se deja el de macOS** (falla cerrado). `computer.win.md` nunca queda como agente propio.
- **Paquete:** `cu-helper.exe` y `computer.win.md` solo entran al instalador de Windows con la función activa y jamás los fuentes de Rust ni `target/` (`docs/DISTRIBUCION.md` §12.2; lo vigila `scripts/check-win-bundle.mjs`).

**Verificado en un PC Windows real** (el PC de pruebas): el helper **compila** y responde a las consultas básicas `version`, `screens`, `cursor` y `permissions`; `session` salió con **12** por escritorio seguro (sesión de SSH sin escritorio interactivo): falla cerrado, como se diseñó. Nada más.

**Verificado en macOS** (dobles, sin Windows ni Electron): la parte pura del helper (`cargo test`), el contrato `protocol.json` frente a los dos helpers, el helper falso, el MCP con la plataforma de Windows inyectada, las políticas de teclas, tasas, claves de app, geometría, consentimiento y registro, el contenido de `computer.win.md` y la selección del agente (`agent-prompts.test.ts`, `computer-agent.test.ts`), la configuración del paquete (`scripts/check-win-bundle.test.mjs`) y que el E2E de Windows se salta fuera de Windows. El equivalente de macOS no cambia (`mcp-server.equivalence.test.ts`).

**NO verificado (no se disimula):**

- **SendInput:** clic con error ≤ 2 px físicos con escalado 100/150/175 %, arrastre, tecleo con acentos, ñ, emoji e IME, y el efecto de UIPI.
- **UI Automation:** `app_tree`, `app_find`, `app_press`, `app_set_value`, `app_action` y `find_element` en la página de prueba, Bloc de notas, Calculadora y Explorador; tiempos y roles; campos de contraseña en navegadores.
- **Capturas con máscara:** orden Z con una app sin concesión bajo una concedida, ventanas bloqueadas, carrera entre enumerar y capturar, y que `WDA_EXCLUDEFROMCAPTURE` oculte el overlay.
- **STOP y EOF:** `STOP` por stdin a mitad de un arrastre o un tecleo, `release-input`, el Esc físico del gancho, el atajo global `Ctrl+Alt+Mayús+Esc` (que `globalShortcut.register` devuelva `true`) y el bloqueo de sesión (`Win+L`).
- **Clickjacking:** que el helper vea una ventana casi transparente de otro proceso encima del punto (hay un escenario de prueba con ventanas propias, `scripts/win/clickjack.ps1`, que solo consulta).
- **Defender y SmartScreen:** un exe sin firmar que combina gancho de teclado, SendInput y captura puede ser heurísticamente sospechoso (posible cuarentena); sin escaneo a demanda hecho. SmartScreen solo mira el instalador descargado.
- **Firma Authenticode: pendiente.** Sin ella, `service` no puede comprobar la firma del helper antes de lanzarlo y la concesión por editor depende de `WinVerifyTrust` sobre binarios de terceros, no del nuestro.
- **Integración en `main` y la interfaz** (servicio, overlay, concesiones, tarjeta de consentimiento, textos `.win`): es la tanda C4/C5, que va en otra rama y cuelga de Tareas en Windows.

**Cómo se prueba cuando el dueño lo pida** (sesión gráfica desbloqueada y sin elevar; nunca por SSH puro): `scripts/win/run-cu.ps1 -Step check|defender|clickjack|e2e` y el spec `e2e/specs/computer-win.e2e.ts` (solo win32 y con `LAZUNOX_CU_E2E=1`), siempre sobre una ventana propia de prueba (`e2e/fixtures/cu-target.html`) y nunca con apps del usuario. `check` y `defender` son de solo lectura; `clickjack` solo consulta `app-at`; `e2e` mueve el ratón real y teclea en la ventana de prueba.

**Preguntas para el dueño (nada de esto se ha aplicado).**

1. ¿Cuándo? Recomendación: nada se enciende hasta pasar S1–S15 en el PC, y solo después de Tareas en Windows (T-W4).
2. ¿Firma Authenticode antes de publicar? (La beta podría ir sin firma; con ella `service` verificaría el helper.)
3. ¿Aceptas `Ctrl+Alt+Mayús+Esc` como atajo de parada en Windows (más el Esc físico)?
4. ¿Registro auditable, límites de tasa, teclas bloqueadas y parada al bloquear la sesión también en el Mac? Hoy solo en Windows.
5. ¿Capturas que fallan cerradas también en el Mac (más adelante)?
6. ¿Las listas de bloqueadas y exentas, incluido que las **ventanas de carpetas del Explorador** pidan concesión?
7. ¿v1 sin varios monitores y sin «Grabar una skill» en Windows?
8. ¿Aceptas el residuo de que Control total no tiene sandbox (las reglas de `bash` no son una frontera)?
9. Para las pruebas en el PC: sesión abierta y desbloqueada, tareas programadas interactivas de un solo uso, abrir tú un aviso de UAC (S3) y lanzar Lazunox como administrador (S1).

## 3 quadragies sexies. Memoria aprendida: el agente propone, el usuario aprueba (decisión del dueño, 2026-10-07)

**Alcance.** Primera tanda de "autonomía de aprendizaje" (comparación con Hermes Agent de Nous Research): memoria
persistente **local**, sin servidor ni canal de mensajería (esas dos partes quedaron fuera, decisión expresa del
dueño). Cubre solo memoria (hechos); las skills propuestas por el agente quedan para una segunda tanda.

**El agente nunca escribe memoria.** Al final de un turno puede terminar con un bloque ` ```lazunox-memoria``` `
(hasta 5 propuestas JSON: `alcance` usuario/proyecto, `tipo`, `texto` ≤300 caracteres, `porque` opcional). El
renderer lo extrae (`src/shared/memory-proposal.ts`, puro) y lo muestra en `MemoryProposalCard` bajo el último
mensaje de una tarea terminada, con casilla por propuesta (nada preseleccionado si hay un aviso) y texto editable.
Solo al pulsar «Guardar seleccionadas» se llama a `tasks:learn:accept`, y **solo entonces** `main` escribe algo.

**Filtros, en los dos lados (nunca se confía en el renderer):**

- **Secretos** (`maskSecretPatterns`): si enmascarar cambia el texto, la propuesta entera se descarta, sin guardar
  nada de ella ni en el registro.
- **Inyección** (`looksLikeInjection`, movido a `src/shared/injection-patterns.ts`, mismas regex de Modo auto) y
  **dato personal** (correo/teléfono/RUT, heurística): solo MARCAN la propuesta (no preseleccionada); la aprobación
  humana es la única defensa real contra un "recuerdo" falso o inducido por una página/archivo malicioso.
- `main` (`src/main/tasks/learned-memory.ts`) revalida todo de cero: tipo, largo, secretos otra vez.

**Dónde vive, y por qué NO es `.lazunox/memoria.md`.** `userData/memoria/` (`usuario.md` global;
`proyectos/<slug>-<sha256(realpath)·8>.md` por carpeta), fuera del árbol del proyecto. El sandbox de Tareas ya
deniega leer/escribir `userData`: el agente sandboxeado **no puede** tocarla aunque quisiera, sin tocar
`sandbox-profile.ts` (zona intocable). Además nunca viaja por accidente con un `git push`, iCloud o Dropbox de la
carpeta del proyecto. La memoria vieja de `.lazunox/memoria.md` sigue existiendo (compatibilidad): el agente ahora
solo la LEE, nunca la escribe ni la crea (`resources/opencode/agents/tasks.md`).

**Interruptor global `learningEnabled`** (Ajustes › General, `true` por defecto, decisión del dueño): si está
apagado, no se inyecta ninguna memoria aprendida en el prompt y se le dice al agente que no proponga. Las
ejecuciones de Rutinas (desatendidas) sí reciben la memoria ya aprobada, pero se les pide no proponer nada nuevo
(nadie puede revisar una tarjeta en una ejecución programada).

**Control remoto (celular): todo `X`.** `tasks:learn:{get,accept,remove,clear}` y el ajuste `learningEnabled`
quedan prohibidos desde el celular (`src/main/remote/policy.ts`): ver, aprobar o borrar memoria aprendida se queda
solo en el Mac/PC del dueño.

**No verificado / pendiente:** detección de skills que el agente cree sin pasar por la tarjeta (ediciones
manuales, o de una versión anterior de la app, directo en `.opencode/skills/`); memoria/skills propuestas
desde Rutinas (hoy se suprime del todo); aviso de edición externa de los `.md` de memoria (Control total
podría tocarlos con `bash`: hoy no se detecta ni se impide); compactación de memoria vieja; memoria para el
modo Code (hoy solo Tareas). Nada de esto se ha probado en un Windows real más allá de typecheck/pruebas
(jsdom/Node), igual que el resto de Tareas en Windows.

## 3 quadragies septies. Skills propuestas: mismo patrón que la memoria aprendida (F8-B113)

**Cierra el otro hueco silencioso** que encontró el plan de la sección anterior: "Crear skill de esta tarea"
(`CREATE_SKILL_PROMPT`) y la skill grabada por demostración (`buildRecordedSkillPrompt`) escribían
`.opencode/skills/<nombre>/SKILL.md` directo, sin pasar por ningún filtro de secretos ni por una tarjeta
editable (la grabada sí pedía confirmar con la herramienta `question`, pero el texto libre de esa
confirmación no pasa por `maskSecretPatterns` ni por `looksLikeInjection`).

**Mismo patrón que la memoria.** El agente termina su turno con un bloque `lazunox-skill` ({name,
description, body}); `SkillProposalCard` lo muestra editable; solo al aprobar, `tasks:skill:accept` (clase
`X` en el control remoto) llama a `src/main/tasks/learned-skills.ts`, que revalida TODO de nuevo: `name` con
la misma regex de agentskills.io (1-64 caracteres, `a-z0-9-`, sin guion al principio/final, sin `--`, lo que
garantiza que la ruta final queda siempre dentro de `<carpeta>/.opencode/skills/`, nunca fuera), largo de
`description`/`body`, y `maskSecretPatterns` sobre los dos. **A diferencia de la memoria, SÍ se escribe
dentro de la carpeta del proyecto** (`.opencode/skills/`, no `userData`): es donde OpenCode las descubre, no
se puede mover. La protección acá es la validación estricta del nombre, no el sandbox de `userData`.

**Nunca sobrescribe.** Si ya existe una skill con ese nombre en esa carpeta, `tasks:skill:accept` se niega
(`reason: 'ya-existe'`); el usuario tiene que elegir otro nombre. Solo se escribe `SKILL.md`: no se crean
`scripts/`/`assets/` (código ejecutable que el agente propuso y que otra tarea correría después sería un
salto de riesgo aparte, fuera de alcance de esta tanda).

**No verificado:** una skill escrita fuera de este flujo (a mano, o de una versión anterior de la app) sigue
sin detectarse ni avisarse en la interfaz. `skillAlreadyExists`/`skillPathFor` existen y se podrían usar para
eso, pero no hay ninguna pantalla que los use todavía.

## 3 quinquagies. Visor de documentos

**Por qué existe.** Modo Tareas necesita mostrar PDF, Word, Excel y PowerPoint dentro de la propia app, con
calidad real, en vez de depender del visor del sistema operativo (y de que exista uno). El contenido que se
muestra es, por definición, **no confiable**: lo puede haber generado un agente de IA o puede venir de
cualquier carpeta que el usuario autorizó a Tareas, igual que cualquier otro archivo del árbol de trabajo.

**Por qué no puede vivir en la ventana principal.** La CSP de la ventana principal (`RENDERER_CSP`, zona
intocable de la sección 7 de `AGENTS.md`) trae `worker-src 'none'` y `frame-src 'none'`: PDF.js no podría usar
sus workers y un `.docx` no podría aislarse en un iframe. Además esa ventana tiene `window.api` con acceso a
IPC real: un fallo de parseo (tipo CVE-2024-4367 de PDF.js, ejecución de JS arbitrario) o un `.docx` con una
imagen enlazada a `http://127.0.0.1:<puerto>/…` podría alcanzar el sidecar o los proxies locales de Tareas. El
visor necesita su propio aislamiento, separado del de la app.

**Modelo de amenaza y capas de defensa**, de la más externa a la más interna:

| #   | Capa                                     | Qué hace                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Dónde                                                                                          |
| --- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 1   | Vista nativa aislada                     | `WebContentsView` propia, `sandbox:true`, `contextIsolation:true`, **sin preload** (no hay IPC posible desde el documento que se muestra); `will-navigate`/`will-redirect`/`will-attach-webview` prevenidos; `setWindowOpenHandler` niega siempre                                                                                                                                                                                                                                                 | `src/main/viewer/view.ts`                                                                      |
| 2   | Sesión aislada                           | Partición propia `doc-viewer`, sin persistencia (`cache:false`, sin `persist:`): no comparte cookies, storage ni caché con la app ni con el navegador integrado. `webRequest.onBeforeRequest` cancela TODO lo que no empiece con el esquema propio `lazunox-viewer:` — ni una imagen externa de un `.docx` ni una acción `/URI` de un PDF pueden alcanzar la red. Permisos denegados, descargas bloqueadas                                                                                        | `src/main/viewer/session.ts`                                                                   |
| 3   | Esquema propio y privilegiado            | `lazunox-viewer://viewer/…`, registrado junto al esquema de la app principal (`registerSchemesAsPrivileged` solo se puede llamar una vez por proceso — **no se tocó** `RENDERER_CSP` ni `handleAppScheme`). CSP propia y estricta (`VIEWER_CSP`): `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; frame-src 'none'; object-src 'none'; connect-src 'self'; frame-ancestors 'none'` (con `'unsafe-inline'` en `style-src`, exigido por PDF.js y docx-preview)        | `src/main/security/app-protocol.ts` (solo la entrada del esquema), `src/main/viewer/scheme.ts` |
| 4   | Acceso a bytes por token, nunca por ruta | Token aleatorio de 256 bits, de un solo uso activo (abrir otro documento revoca el anterior). El manejador del esquema vuelve a validar que la carpeta sigue autorizada CADA VEZ que sirve bytes del documento (`tasks:viewer:open` ya la valida al abrir, pero el manejador no confía en eso: la carpeta pudo desaprobarse entretanto). Solo acepta `GET`, responde con `cache-control: no-store` y `x-content-type-options: nosniff`. Topes de tamaño por tipo (PDF/PPTX 100MB, DOCX/XLSX 25MB) | `src/main/viewer/tokens.ts`, `src/main/viewer/scheme.ts`                                       |
| 5   | Saneado posterior al render              | Solo para Word por ahora: después de que `docx-preview` renderiza el documento, se recorre el DOM resultante asumiéndolo hostil — todo `<a>` queda inerte, cualquier `src`/`poster`/`srcset` que no sea `data:` se elimina, se sacan `<script>`/`<iframe>`/`<object>`/`<embed>`/`<link>`/`<meta>`/`<form>` del árbol, se sacan atributos `on*`, se limpia cualquier `url(http://…)` dentro de estilos (inline o en el `<style>` que inyecta el propio docx-preview)                               | `src/viewer/docx/sanitize.ts`                                                                  |
| 6   | Canales IPC con la clase más restrictiva | `tasks:viewer:open/attach/close` son clase `X` (la vista es nativa de la ventana del Mac, lee bytes de cualquier archivo autorizado; no tiene sentido para el control remoto desde el celular); el celular sigue usando el `tasks:previewFile` viejo                                                                                                                                                                                                                                              | `src/main/remote/policy.ts`                                                                    |

**Qué NO hace esta arquitectura todavía** (para no sobre-prometer): no hay sandboxing de proceso del sistema
operativo (Seatbelt) para el proceso de render del documento; la defensa es toda a nivel de Electron/Chromium
(sesión, esquema, CSP). Es la misma aceptación que ya tiene `artifact-window.ts` para el mismo tipo de
contenido.

**Archivos clave:** `src/main/viewer/{session,scheme,tokens,doc-kind,view}.ts`, `src/viewer/docx/sanitize.ts`.

Diagnóstico del panel de Tareas (1.8.20, corrección pendiente de comprobar en Windows): la apertura tiene un plazo de ocho segundos en
main y en el renderer. Al vencer se cierra la vista y se revoca su token; el panel ofrece abrir el archivo con el programa del sistema
mediante `tasks:openPath`, que conserva la autorización de carpeta y el bloqueo de ejecutables. El cierre acepta solo los motivos
`timeout`/`error`, sin texto libre. El registro permanente guarda etapa, motivo, plataforma, tamaño/visibilidad de la superficie y
`…/nombre-del-archivo`, nunca sus carpetas padre ni el texto crudo de un error de disco. Los avisos llevan el identificador de apertura;
los eventos de una vista destruida se descartan. La sesión y la CSP conservan sus restricciones.

**PDF.js como visor del panel (F8-B273, E2).** Chat, Tareas y Código seleccionan directamente el visor PDF.js aislado
para leer PDF, independientemente de la instalación de PdfCraft. Se elimina el inicializador de preferencias de PdfCraft
(F8-B271) y su hash adicional: el servidor Craft vuelve a autorizar solo los scripts del HTML original. No quedan opciones
para inyectarlo. La CSP, la sesión sin red externa, la revalidación de rutas y los tokens del visor PDF.js no cambian.
Word, Excel y PowerPoint conservan sus visores; traducción, editor completo y apertura con el programa del sistema mantienen
sus recorridos. El documento llega a PDF.js por `/doc/<token>`, sin incrustar rutas locales o de Windows en la URL.

## 3 quinquagies bis. Cambios de 0.5.29 a 0.5.35: canales nuevos, avisos, pegado y botón Ejecutar (F8-B168 a F8-B173)

Resumen de superficie y límites; el detalle y las pruebas de cada punto están en `CHANGELOG-FASE8.md`. Todo lo de abajo se comprobó leyendo el código.

| Cambio                                                       | Canal / archivo                                                                                   | Quién puede invocarlo                                                                                            | Límite que importa                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nombre del equipo (F8-B168)                                  | `app:hostName` (`main/ipc/app.ts`)                                                                | Solo la ventana principal (sin entrada en `CHANNEL_ROLES`); celular: **X**                                       | Sin argumentos (esquema `none`); devuelve `os.hostname()` recortado a 100 caracteres. Solo se muestra en el panel «Entorno».                                                                                                                                                                  |
| Volver al motor incluido (F8-B169, F8-B342)                           | `app:useBundledEngine` (`main/ipc/onboarding.ts`, `opencode/use-bundled.ts`)                      | Solo la ventana principal; celular: **X**                                                                        | Borra `settings.opencodeBin` y guarda `preferBundledEngine`. Desde F8-B578 el CLI de PATH no sustituye al incluido aunque no se haya pulsado. Solo el selector local puede guardar esa preferencia. Si `OPENCODE_BIN` fija otro motor devuelve `pinned` sin cambios. Si falta el incluido devuelve `unavailable`. Comprueba el origen tras reiniciar.                                                                       |
| Punto de restauración con Control total en el home (F8-B170) | `tasks:restore:create` con `wholeHome` (`main/ipc/tasks-restore-handlers.ts`)                     | Ventana principal; celular **M** acotado al ámbito (`scoped('M','folder')`, sin cambio)                          | La carpeta sigue pasando por `assertInsideApproved`. Si cubre la carpeta personal no se copia nada (`status:'skipped'`, `wholeHome:true`): en ese caso no hay punto de restauración, a propósito.                                                                                             |
| Avisos del sistema de Tareas (F8-B171)                       | `TasksPrefs.notify.enabled` y `notify.{done,approval,question,error}` (`main/tasks/os-notify.ts`) | Cambiar el ajuste: `tasks:prefs:set` (celular: campo `notify` **M**). Disparar el aviso: solo el monitor de main | Solo con la ventana sin foco y con los dos interruptores (app y Tareas) encendidos; un aviso por tarea y tipo cada 60 s; el aviso lleva solo el título de la tarea (≤ 80 caracteres, una línea), sin rutas ni contenido. Ni el renderer ni el celular pueden crear avisos con este mecanismo. |
| Pegar archivos en el compositor (F8-B172)                    | `clipboard:readFilesForPaste`, `tasks:pasteFromClipboard` (`main/clipboard/paste-files.ts`)       | Ventana principal con el foco; celular: **X**                                                                    | El renderer no manda rutas: main las lee del portapapeles. Solo archivos regulares (sin carpetas, enlaces ni dispositivos), sin ejecutables ni extensiones bloqueadas (`BLOCKED_OPEN_EXTENSIONS`), máx. 10 archivos / 25 MB cada uno / 50 MB en total; `fstat` sobre el descriptor abierto.   |
| Botón ▶ «Ejecutar» (F8-B173)                                 | `shared/terminal-command.ts`, `renderer/src/components/ShellRunButton.tsx`, `terminal-capture.ts` | Solo Code de escritorio, con un clic; no existe en el celular, Chat, Tareas ni Overdrive                         | Heurística de confirmación, **no** un límite de seguridad; el comando delicado o de varias líneas se muestra completo antes de escribirse; salida a la IA sin teclas, con secretos tachados y recortada a 8000 caracteres; desactivable en Ajustes › General.                                 |

**Botón ▶ «Ejecutar» (detalle de seguridad).**

- _Qué se escribe_: solo el bloque que la persona ve, limpio de prompts y comentarios (`prepareTerminalCommand`; máx. 4000 caracteres y 40 líneas; sin caracteres de control; solo shells de esta plataforma). Se escribe en la terminal interna del proyecto con el `pty:write` ya existente (clase **X** para el celular), con Enter por línea. No hay ejecución automática: ni la IA ni una respuesta pueden pulsar el botón.
- _Qué se confirma_: `dangerousCommandReason` marca borrar, elevar privilegios, descargar y ejecutar, permisos recursivos o `777`, discos, sistema/arranque, procesos, git destructivo (`push --force`, `reset --hard`, `clean -f`…), rutas de secretos (`.ssh`, `.env`, `.aws/credentials`, llavero…) y desinstalar paquetes. Esa heurística se puede esquivar (por ejemplo, un script que llame a otro comando): el control real es el clic explícito y que la confirmación muestre el comando completo. `mayAskPassword` solo avisa.
- _Qué recibe la IA_: únicamente lo que el shell imprimió tras el comando (nunca las teclas), tal como se veía en el búfer de la terminal, sin secuencias ANSI, sin el eco del comando ni el prompt final. `scrubTerminalSecrets` tacha llaves PEM, cabeceras `Authorization`/`Cookie`/`X-Api-Key`, variables que contienen KEY/TOKEN/SECRET/PASSWORD/PASSWD/PWD/CREDENTIAL/AUTH y los patrones de `redact-patterns.ts` (máscara `REDACT_MASK`). Si casi toda la salida era un secreto no se envía nada. Se conserva el final, hasta 8000 caracteres.
- _Cuándo_: una sola vez por ejecución, a la misma sesión (en cola si está ocupada) mientras el interruptor «La IA ve la salida de los comandos que ejecutas con ▶» esté encendido (por defecto sí, decisión del dueño; `AUTO_SHARE_DEFAULT`); si está apagado o se cambió de sesión, se adjunta como pastilla al siguiente mensaje o se manda con «Enviar a la IA ahora».
- _Límite conocido_: un secreto en un formato que ningún patrón reconoce sí llegaría a la IA; la tarjeta muestra la misma salida saneada que se comparte y el interruptor permite apagar el envío.

**Actualizador.** En 0.5.29–0.5.35 no cambió ningún archivo de `src/main/update/`, `resources/updater/` ni `scripts/update-lib.mjs`; el modelo de las secciones 3 septies y siguientes sigue vigente. Lo que sí cambió es el proceso de publicación: `scripts/release.sh` (F8-B174) encadena los scripts existentes y no puede publicar sin una confirmación escrita por una persona en un terminal; no lee ni imprime las claves de firma ni de despliegue.

**Publicación de escritorio (F8-B661).** Las llamadas de entrega fijan `github.com` y los binarios se envían a `uploads.github.com`. El repositorio debe ser público y la cuenta debe poder consultar borradores. Un error de lectura o una etiqueta ambigua detienen la operación. La confirmación manual queda vinculada al ID del borrador, al commit y a los identificadores, tamaños y huellas de sus nueve archivos. Si falla el cotejo posterior al envío, la versión podría estar visible. Hay que comprobar su estado en GitHub antes de repetir la operación.

**Archivos clave:** `src/main/ipc/{app,onboarding,tasks-restore-handlers,clipboard-handlers}.ts`, `src/main/clipboard/paste-files.ts`, `src/main/tasks/os-notify.ts`, `src/shared/{terminal-command,terminal-capture,terminal-context,paste-files}.ts`, `src/renderer/src/components/ShellRunButton.tsx`, `src/main/remote/policy.ts`.

## Archivos del Chat: «Ver aquí», «Abrir con tu programa» y «Mostrar en la carpeta»

Cuando la IA crea o menciona un archivo en el Chat, la tarjeta ofrece verlo en el panel lateral, abrirlo con el programa del sistema o mostrarlo en su carpeta. La ruta sale del texto del modelo (dato no confiable), así que `src/main/files/chat-files.ts` valida cada acción en main:

- Solo rutas absolutas dentro de las carpetas del chat (`userData/chat-workspace`), de los documentos generados del chat y de los proyectos recientes, con `realpath` (un enlace que escapa se rechaza) y solo archivos regulares.
- Ejecutables y lanzadores (la lista de `tasks/open-policy.ts`, archivos con bit de ejecución o sin extensión) no se muestran ni se abren: solo «Mostrar en la carpeta». `.js` y `.svg` se pueden ver pero no abrir con el sistema.
- Nombres de secretos (`.env`, llaves, `credentials*`…) no se ofrecen.
- Imagen y texto se leen en main con tope (10 MB / 512 KB) y se pintan como `<img>` (data URL) o texto/Markdown; no hay `iframe` ni HTML en bruto (la CSP no se tocó). PDF/Word/Excel/PowerPoint van por el visor nativo aislado (tipo por bytes mágicos, token de un solo uso; su validador de ruta revalida al servir). HTML usa la vista previa aislada de los bloques html.
- Canales `extras:chatFile:{info,read,viewNative,open,reveal}`: esquema estricto y clase X (no remoto) en `remote/policy.ts`.

## Disparador por archivo de las Rutinas (F8-B175)

- **Qué es**: una rutina puede dispararse cuando aparece o cambia un archivo en una carpeta que la persona eligió. Corre con el mismo modo de acceso, lista blanca y aprobaciones que cualquier rutina: el disparador no añade permisos.
- **Validación de carpeta** (`watchFolderReason`, `fileFolderProblem`): absoluta, existente, sin `..`, ni raíz, ni carpeta personal completa, ni datos de la app, ni UNC o rutas de red en Windows; se comprueba también la ruta real (`realpath`) y la política de carpetas del gestor de Tareas. En modos Tareas y Code debe ser la carpeta de la rutina (ya autorizada) o una dentro de ella. Se revalida en cada `sync`; si deja de ser válida el vigilante se cierra.
- **Datos, no instrucciones**: el nombre del archivo se limpia (una línea, sin caracteres de control, acotado), se cita entre comillas y el prompt declara que son datos. El contenido nunca se lee ni se inserta.
- **Anti-bucle y topes**: eventos durante la ejecución y un margen posterior se toman como salida propia; archivos preexistentes no disparan; tope por hora; ignora ocultos, temporales, carpetas y enlaces simbólicos.
- **Sin vigilantes huérfanos**: un vigilante por rutina activa, creado y destruido solo por `FileWatchManager.sync`; se cierran al pausar, borrar, cambiar la configuración y al detener el planificador. Sin reconocer el aviso de términos no se vigila nada.
- **Política remota**: guardar una rutina con `schedule.kind = 'file'`, o editar una que ya lo tenga, es **X** desde el celular (`file-trigger-forbidden`); `routines:inbox:list` es R y `routines:inbox:resolve` es X. Pruebas en `src/main/remote/policy.test.ts`.
- **Windows: la política de carpetas se relee antes de validar (F8-B178)**. La política de carpetas de Windows (`folder-policy-win.ts`) es síncrona y solo vale con una lectura de unidades de los últimos 120 s (`WinHost.context()` devuelve `undefined` si caducó y la política rechaza TODO con «No se pudo comprobar la política de carpetas de Windows…»: falla cerrado). Antes solo `tasks:approveFolder` releía las unidades, así que guardar una rutina por archivo fallaba salvo justo después de aprobar la carpeta en Tareas, y la tarjeta pasaba a «Carpeta no disponible» en cuanto caducaba la lectura. Ahora `routines:save` y `routines:toggle` (al activar), el arranque del planificador y cada tick llaman a `RoutineTasksPort.refreshPolicy()` antes de validar/sincronizar (solo si hay rutinas por archivo activas; coste cero si no). No se relajó ninguna regla: la carpeta vigilada sigue pasando por `watchFolderReason` (ahora también `//servidor/…` es red), `realpath` y `TasksManager.folderForbidden` (política de Windows: solo discos fijos, ni raíz de unidad, ni carpeta personal completa, ni `AppData`/datos de la app/credenciales, ni UNC/`\\?\`/`\\.\`, ni `..`, ni otros usuarios, ni enlaces/junctions en la ruta o la propia carpeta, ni la política de la organización). Para el disparador la comprobación de enlaces es **superficial** (ancestros y la propia carpeta, vía `ruta real` que sigue las junctions; NO se recorren las entradas de dentro porque el disparador no es recursivo e ignora enlaces, y recorrerlas bloqueaba el proceso principal en cada tick). Tareas, Code y la política de carpetas de Tareas no cambian. **No hace falta aprobar la carpeta en Overdrive** en modo Chat; en Tareas/Code sigue exigiéndose la carpeta de la rutina (autorizada en Tareas) y la vigilada debe estar dentro de ella. Pruebas: `src/main/scheduler/service.win.test.ts` (tabla de rutas de Windows aceptadas/rechazadas con disco falso, caducidad, arranque, Tareas/Code, guardar→vigilar→disparar).
- **Verificado en el PC Windows de pruebas** (F8-B178, modo Chat, perfil aislado): guardar sin aprobar en Tareas, rechazos de raíz/carpeta personal/red/sistema/AppData/`..`, 1 archivo = 1 ejecución, 5 = 1 agrupada, vigilancia viva pasados 5 min. **No verificado**: OneDrive real con «archivos a petición», unidades de red/extraíbles reales, bloqueos de archivo con copias lentas, Tareas/Code en Windows real.

## 3 quinquagies ter. Importar desde otras herramientas (F8-B177)

Ajustes › Importar trae a Lazunox las instrucciones de un proyecto y servidores MCP definidos en otras herramientas. Es una función de **lectura de archivos elegidos por la persona**; el riesgo es copiar secretos, o dejar que un archivo ajeno haga ejecutar algo. Invariantes (código en `src/main/extras/import-sources.ts` y `import-service.ts`):

- **Nada de escaneo.** El renderer no manda rutas: `extras:import:pick` solo dice «carpeta» o «archivo» y `main` abre el diálogo nativo. De la carpeta elegida se leen nombres fijos (`AGENTS.md`, `CLAUDE.md`, `.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`); la carpeta se valida con `assertInstructionsFolder` (ni raíz, ni home, ni `userData`).
- **Lectura acotada.** Solo archivos normales de hasta 256 KB (`IMPORT_MAX_BYTES`); un enlace simbólico se resuelve con `realpath` y debe quedar dentro de la carpeta elegida (si sale, se descarta); un archivo elegido a mano se lee en su destino real. Instrucciones de hasta 200 000 caracteres (igual que `AGENTS.md`).
- **Los secretos no se copian ni se muestran.** Variables de entorno y cabeceras de un MCP se sustituyen por referencias por nombre (`{env:NOMBRE}`, que OpenCode resuelve al arrancar; una cabecera `Authorization` conserva solo el esquema `Bearer`/`Basic`); el valor de origen no se guarda en ninguna parte ni viaja al renderer. Un secreto en los argumentos del comando (patrones de `redact-patterns.ts` o el valor que sigue a una opción tipo `--api-key`), en la URL (usuario:clave, `?token=`…) o en un texto de instrucciones descarta ese elemento con el motivo (en las instrucciones, los números de línea, nunca el contenido). Los resúmenes de la vista previa se enmascaran aunque el elemento se descarte.
- **Comandos peligrosos.** Se descartan lanzadores de terminal con texto de comandos (`sh -c`, `powershell`, `cmd` salvo `cmd /c npx|node|…`), programas de la lista de denegación (`sudo`, `rm`, `curl`, `ssh`, `osascript`, `reg`…) y argumentos que encadenan comandos (`| ; && $( )` o comillas inversas). Un comando que no es un lanzador conocido (npx, node, uvx, docker…) se importa con aviso. El `cwd` de origen no se copia.
- **Mismo esquema que el alta manual.** Cada entrada pasa por `mcpEntry` (el esquema estricto de `mcp:save`) y se guarda con `saveMcpServer` (mismo `toEntry`, archivo `0600`). Los servidores importados quedan **desactivados** (`enabled: false`) hasta que la persona los activa en MCP; los nombres se sanean al patrón de nombres de MCP y nunca pisan uno existente.
- **Nada se ejecuta** durante la importación: solo se lee un archivo y se escribe `AGENTS.md` o el archivo MCP de la app. Confirmación explícita elemento por elemento (todo desmarcado). La ficha de la vista previa es de un solo uso y caduca a los 10 min; al aplicar se revalida (si `CLAUDE.md` cambió desde la vista previa, o apareció un `AGENTS.md`, no se escribe).
- **Control remoto:** `extras:import:pick` y `extras:import:apply` son clase **X** (`policy.ts`; el celular no importa). La sección está oculta en la superficie remota.
- **No cubierto:** configuraciones en TOML; resolución de `${VAR}` del origen; las referencias `{env:…}` dependen de que la variable exista en el entorno de la app (una app abierta desde el Finder no hereda las de la terminal: se pueden definir editando el conector en MCP).

## 3 quinquagies quinquies. Galería «Lo que has creado» (F8-B180)

Nuevo ítem de la barra lateral (modo `gallery`, solo escritorio) que junta en tarjetas lo que la IA creó en Chat y en Overdrive. No agrega permisos nuevos: reutiliza la validación de `files/chat-files.ts` (ruta absoluta, `realpath` dentro de carpetas permitidas, archivos regulares, nombres de secretos fuera, ejecutables y lanzadores sin ver ni abrir; `.js`/`.svg` sin abrir con el sistema) y los canales `extras:chatFile:{viewNative,read,open,reveal}` para «Ver aquí», «Abrir con tu programa» y «Mostrar en la carpeta».

| Qué                                                                                                               | Dónde                                                                                                                                                                                                                                                                                                                                | Quién puede                                                                                          | Límite                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Lista (`extras:gallery:list`), miniatura (`extras:gallery:thumb`), «Quitar de la lista» (`extras:gallery:remove`) | `main/files/gallery*.ts`, `main/ipc/extras-handlers.ts`                                                                                                                                                                                                                                                                              | Solo la ventana principal; celular **X** (`remote/policy.ts`)                                        | Esquema estricto (`pathReq`, la lista no recibe nada); tope de 500 entradas                                                                     |
| Índice local                                                                                                      | `userData/gallery-index.json` (0600, escritura atómica)                                                                                                                                                                                                                                                                              | Solo main                                                                                            | Ruta, tipo, fecha, origen, sesión/carpeta y título; nunca contenido. Todo lo leído del disco se revisa campo a campo; un archivo roto se ignora |
| Fuentes                                                                                                           | (1) documentos generados en Chat, al crearlos; (2) archivos de `userData/chat-workspace` y de los «abiertos aparte», al abrir la galería (recorrido de 3 niveles y 600 entradas, sin ocultos); (3) entregables de `tasks:deliverables` (Overdrive), que ya exigen carpeta autorizada; (4) archivos guardados con «Descargar/Guardar» | Cada alta se valida igual que una acción                                                             | Nada fuera de esas fuentes: la galería no recorre carpetas del usuario                                                                          |
| Overdrive                                                                                                         | La entrada guarda su carpeta autorizada (`root`); en cada lista y en cada acción se vuelve a preguntar a `TasksManager.assertInsideApproved`                                                                                                                                                                                         | Si se revoca la carpeta, los archivos pasan a «Archivo no encontrado» y dejan de poder verse/abrirse | Solo ese archivo, dentro de esa carpeta                                                                                                         |
| «Descargar/Guardar»                                                                                               | El destino lo elige la persona con el diálogo nativo; la entrada autoriza **ese archivo exacto** (`root` = el propio archivo), no su carpeta                                                                                                                                                                                         | Ver/abrir/mostrar solo ese archivo                                                                   | Un archivo vecino de la misma carpeta sigue sin estar permitido                                                                                 |
| Miniaturas                                                                                                        | Imágenes PNG/JPG/GIF/WebP/BMP de hasta 10 MB, reducidas a 320 px con `nativeImage` y guardadas en `userData/gallery-thumbs` (máx. 600 archivos, 256 KB cada una); texto/Markdown/HTML: primera línea de los primeros 4 KB, que la interfaz pinta como texto                                                                          | Solo main                                                                                            | Sin red; Office y PDF **no** se renderizan (ni con programas externos): la interfaz dibuja un ícono por tipo. SVG no tiene miniatura            |

- «Quitar de la lista» no borra el archivo: lo saca del índice y el recorrido automático no lo vuelve a traer.
- Un archivo borrado o movido sale con «Archivo no encontrado» y la opción de quitarlo; no se intenta rastrearlo.
- Los documentos temporales del Chat (`lazunox-chat-docs`) los barre la app a las 24 h o al cerrar la conversación: su entrada pasa a «no encontrado» (solo «Descargar» o «Abrir aparte» los deja en una ruta duradera).
- «Ver aquí» cambia a Chat y abre el panel de siempre (con una conversación nueva el panel usa el id `galeria` solo para cerrar la vista nativa).
- No verificado: Windows real (solo rutas de Windows inyectadas en las pruebas), miles de archivos reales, Overdrive con carpetas autorizadas reales.

## Aprobación de acciones en el escritorio (F8-B490, F8-B491)

El selector tiene tres opciones en los cuatro espacios. La columna de cada opción se refiere a lo que puede hacer el agente dentro de su entorno. Se mantienen las políticas de la organización, los permisos del sistema operativo y las reglas de los conectores.

| Espacio | Solicitar aprobación | Aprobar por mí | Acceso completo |
| --- | --- | --- | --- |
| Chat | Pregunta antes de consultar la web o buscar imágenes y música. | Puede responder una vez a una búsqueda o lectura web sencilla. | Conserva las herramientas del agente Chat y su aislamiento del disco. |
| Code | Pregunta por cambios, comandos, web, carpetas externas, archivos `.env` y subagentes. | Revisa los comandos y las búsquedas y deriva las acciones dudosas a la persona. Una página solo se abre sola si su dirección exacta ya estaba en la conversación. | Permite operar fuera del proyecto y usar la red. Planear mantiene sus restricciones de edición. |
| Overdrive | Conserva el entorno aislado y sus solicitudes de permiso. | Activa la revisión de bajo riesgo de la conversación. | Cambia al agente de equipo con consentimiento previo, confirmación en cada cambio y aprobación del plan. |
| Rutinas | Usa las reglas configuradas. Una solicitud sin autorizar se rechaza o espera de acuerdo con la configuración. | Puede añadir lecturas acotadas de documentos de la carpeta y consultas web sencillas de la sesión raíz y, en Chat, de su ayudante web. | En Chat y Code corre sin preguntar dentro de los límites de su agente (Chat sin archivos, Code en su carpeta). En Overdrive exige equipo autorizado, una sesión nueva y aprobación humana del plan. |

Las sesiones antiguas de Code con `acceptEdits` o `plan` pasan a Solicitar aprobación. Las de planificación conservan el agente Planear. Las rutinas guardadas antes de este cambio mantienen su configuración al ejecutarse: sin modo guardado, las de Chat y Code corren sin preguntar y se muestran como Acceso completo.

**Ayudante web de Chat.** `lazunox-chat-helper` declara la web en `ask`. Así nunca es más libre que la conversación que lo lanza y el guardián, sin cambios, lo admite en los tres modos. La app contesta por la conversación madre solo si el motor declara el parentesco (`parentID`), la madre es una raíz conocida del mismo servidor y la carpeta coincide. Solo se heredan `webfetch` y `websearch`. La solicitud de una nieta se muestra en la conversación raíz y espera a la persona; no hereda el modo. Una sesión de otra carpeta no recibe respuesta.

**Un solo responsable entre Chat y Comparar.** `approvalOwner` (`src/shared/chat-approvals.ts`) decide quién contesta por una conversación y sus ayudantes, y lo consultan los dos lados. Una columna sin elegir es de Comparar, con el modo de la comparación. La elegida es de Chat, con el modo que tenga la conversación en ese momento, aunque el cierre falle y el manifiesto siga. Una columna detenida (terminada, con error, cancelada o interrumpida) sigue siendo de Comparar, pero no aprueba lo que llegue tarde: `isAskingCompareColumn` es el mismo criterio con el que se muestra la tarjeta. Si los manifiestos no han cargado, falló su lectura o no se conoce la madre, nadie aprueba solo y la solicitud espera a la persona, también cuando la duda se aclara después. Mientras se guarda un cambio de modo tampoco se aprueba sola. Los dos lados comparten el registro de respuestas (`approvals`), así que cada solicitud recibe como mucho una respuesta aceptada desde la ventana, automática o a mano. Al reconectar, Comparar recupera sus tarjetas de las dos API sin aprobarlas y retira las que ya no existen. Límites: el celular y Telegram contestan por su cuenta y ahí decide el motor; Comparar solo escucha con Chat o Code a la vista y recupera lo pendiente al volver. Pruebas: `approval-owner.test.ts` y `src/shared/chat-approvals.test.ts`.

**Rutinas sin nadie mirando.** `approvalMode: 'bypass'` en Chat y Code no es `fullAccess`: el planificador no añade reglas a la sesión y `saveRoutine` rechaza `fullAccess` fuera de Overdrive. Una rutina nueva sin modo se guarda en Aprobar por mí, o en Solicitar aprobación si la organización lo apagó. Editar sin enviar modo conserva el anterior y cambiar de lugar de trabajo lo baja. Lo rechazado se nombra en el resultado. Desde el celular, `routines:save` sigue siendo de clase D y su confirmación muestra los permisos con los que queda la rutina.

**Reglas ajenas en Chat.** Al elegir un modo se reemplazan las reglas de la sesión, y las `deny` que no son de Chat se reenvían al final para que sigan ganando.

La revisión de consultas utiliza el texto, el destino declarado y la información de la herramienta. Rechaza para aprobación automática las entradas ambiguas, los secretos reconocibles y las direcciones locales detectables. En Code, donde el modelo ve archivos del proyecto, `webfetch` exige además que la dirección exacta la haya escrito la persona o venga en el resultado de una búsqueda de la misma sesión. Lo que la búsqueda repite de su propia consulta no cuenta. Este filtro no verifica DNS ni las redirecciones y puede pasar por alto datos privados sin indicadores reconocibles. Para decidir sobre cada consulta se debe usar Solicitar aprobación.

El indicador de Chat se reconstruye desde las reglas de la sesión. Los cambios se comprueban en la respuesta del motor antes del envío. Las comparaciones respetan la opción de lanzamiento y resuelven por columna. La aplicación limita la repetición de permisos por conexión y mantiene disponible la tarjeta si falla la respuesta. El cliente remoto conserva sus restricciones de transporte.

## 3 quinquagies quater. Antecedentes del motor de Code (F8-B179)

La descripción siguiente documenta los identificadores internos y las versiones que anexaban reglas. Para los controles visibles y las decisiones vigentes véase F8-B490.

- `session.update({ permission })` **añade** las reglas al final de las que la sesión ya tenía; no las reemplaza. Gana la **última** que coincide (permiso y patrón con comodines). Cambiar de modo en una sesión dejaba vigentes los `ask` del modo anterior.
- El motor lee las reglas de la sesión **al empezar** cada respuesta: un cambio de modo no alcanza a la respuesta en curso (el chip avisa «El cambio vale desde el próximo mensaje»).
- En una orden compuesta (`ls && ls > f`, `ls | ls > f`) el motor evalúa cada subcomando **por separado y sin su redirección**: una regla `allow` para `ls` deja pasar `ls > f` (se comprobó: escribió el archivo sin preguntar). Por eso **no se permiten comandos de lectura con reglas del motor**.
- Los subagentes (herramienta `task`) heredan solo las reglas `external_directory` y `deny` del padre: los `ask` no se heredan.

### Cómo queda

- **Bloque autosuficiente por modo** (`src/shared/permission-rules.ts`, `rulesetForMode`): cada bloque fija, para cada permiso que la app gestiona (`edit`, `write`, `read`, `bash`, `webfetch`, `websearch`, `external_directory`, `task`), un valor explícito con patrón `*`, y luego sus excepciones. El resultado depende solo del **último** bloque: una sesión creada en «Preguntar siempre» y pasada a «Automático» se comporta igual que una creada en «Automático» (prueba con un simulador del motor para todas las parejas de modos, `permission-rules.test.ts`). El agente `plan` manda sobre el modo (`effectiveModeFor`); «Solo explorar» también envía su bloque (niega `edit`/`write` salvo `.opencode/plans/*.md`, como el agente `plan`).
- **Idempotente**: solo se reenvía si la sesión no termina ya con el bloque pedido (`endsWithRuleset`); ya no crece la lista en cada mensaje. Al volver a un modo anterior se añade su bloque una vez más (el motor no permite quitar reglas).
- **Tabla** (sesión nueva o cambiada, igual): «Preguntar siempre» pregunta `edit`, `write`, `bash`, `webfetch`, `websearch`, carpetas externas y **lanzar un subagente**; «Editar sin preguntar» permite `edit`/`write` y **pregunta** comandos, web y carpetas externas; «Solo explorar» niega editar y pregunta los comandos que no son de lectura; «Automático» edita y lee sin preguntar, aprueba comandos de solo lectura (las pruebas, `npm test`/`npm run`, desde la 1.8.12 las pregunta) y pregunta lo demás (web incluida); «Todo sin preguntar» permite todo salvo `doom_loop`.
- **Aprobación automática de comandos de lectura** (Automático y Solo explorar): el motor pregunta por todo comando (`bash * ask`) y la app responde «una vez» solo si la sesión termina con ese bloque y el **comando completo** (`metadata.command`) es un único comando simple de la lista (`ls`, `dir`, `pwd`, `git status|diff|log|show|rev-parse`, `git branch` solo en sus formas sin argumentos libres (`-a`, `-r`, `-v`, `-vv`, `--show-current`; desde la 1.8.12 ya no `--list <patrón>`: `--list --no-list -D x` borra ramas), `Get-ChildItem`, `Get-Location`; `npm run` y `npm test` NO están, desde la 1.8.12), sin redirecciones, tuberías, `;`, `&`, `$`, comillas inversas, barra invertida, paréntesis, saltos de línea, comillas simples o dobles, llaves, `--output`/`--out…` (git 2.54 rechaza las abreviaturas, bloquearlas es inocuo), `--exec`, comodines (`*`, `?`, `[`, `]`, `!`, `#`), y, en `git`, `--ext-diff`, `--textconv`, `-c`, `-C`, `-o`, `--git-dir`, `--work-tree`, `--exec-path`, `--config-env` (`isAutoApprovableCommand`). Cualquier otra cosa sale como tarjeta. No están `cat`/`type`/`Get-Content` (saltarían la pregunta de `.env`), `find`, `curl`, `npm install`. **Si la ventana no está abierta nadie aprueba**: el motor espera. En Comparar (que sí muestra tarjeta en la columna) el motor ya no permite NINGÚN comando por regla (1.8.12): las reglas `git status*`/`git diff*`/`git log*` con comodín casaban redirecciones (`git log > f`), `git difftool`, `git diff-tree` y opciones entre comillas; costo asumido: `git status` también pide tarjeta allí. Además «Todo sin preguntar» ya **no se rebaja** a «Automático».
- **Siempre pregunta** (en todos los modos salvo «Todo sin preguntar», que levanta los dos primeros): carpetas fuera del proyecto y lectura de `.env`; la repetición sospechosa (`doom_loop`) pregunta incluso en «Todo sin preguntar». El chip lo dice en una nota.

### No cubierto (dicho con honestidad en la interfaz)

- **Conectores externos (MCP)**: no llevan regla propia; caen en el `*: allow` del agente y pueden actuar sin avisar (inferido del código del motor; no se probó con un conector real). No se cubrieron con un `*` porque preguntaría por herramientas internas de uso normal.
- **Subagentes**: con «Preguntar siempre» se pregunta al lanzarlos, pero lo que hacen dentro no pasa por las reglas del padre (solo `external_directory` y `deny` se heredan).
- La lista de reglas de una sesión solo crece (cada cambio de modo suma un bloque); no hay forma de quitar reglas del motor.
- Overdrive (Tareas) y Chat no cambian: su agente y sus reglas son otros.

## 3 quinquagies sexies. Personalización: habilidades y conectores (F8-B181)

Pantalla «Personalización» (Habilidades / Conectores / Tuyos). Catálogo: `resources/catalogo/catalogo.json` (sin servidor ni descargas; `docs/CATALOGO.md`).

- **Habilidades = código de terceros.** Son instrucciones y, a veces, programas que el agente puede usar. La pantalla lo dice con un aviso claro y **nada se instala sin confirmación**.
- **Solo desde una carpeta elegida en el diálogo nativo** (lo abre `main`; el renderer nunca manda una ruta). `skill-folder.ts` solo lee: exige `SKILL.md` con `name` y `description`, rechaza enlaces simbólicos, archivos especiales, binarios ejecutables (Mach-O, ELF, PE), tipos desconocidos y texto que parezca un secreto, y pone topes (200 archivos, profundidad 4, 2 MB por archivo, 8 MB en total). **No ejecuta ni importa nada.**
- **Vista previa y confirmación**: `personalizacion:skills:pick` devuelve lo que se copiará (lo leído, no la carpeta viva) y una ficha de un solo uso de 10 minutos; `install` compara la huella y rechaza si la carpeta cambió. Instalación atómica (copia a un temporal y renombra). Nunca pisa una habilidad incluida ni una ya instalada.
- **Interruptor de habilidades incluidas**: quita o restaura la copia de trabajo (`opencode-config/skills`); el paquete no se toca y aplica a conversaciones nuevas. `prepareOpencodeConfigDir` conserva las propias y no restaura las apagadas.
- **Canales** `personalizacion:skills:{list,setEnabled,pick,install,remove}`: esquema estricto en `schemas.ts` (nombres `^[a-z0-9]+(-[a-z0-9]+)*$`, ficha hexadecimal de 32) y **clase X** en `policy.ts` (nunca desde el celular).
- **Conectores**: solo remotos `https` del catálogo empaquetado; reutilizan `mcp:save`/`mcp:remove` de Ajustes (misma validación, mismo guardado cifrado de secretos, `useMcpConnections`). Desactivados por defecto: se conectan tras el paso a paso (qué podrá y qué NO, aviso de que verá los datos y se los pasa al modelo, casilla «Entiendo»). Los valores secretos van enmascarados, no se registran ni se reescriben en pantalla. Sin OAuth propio.
- **Sello «Revisado por Lazunox»** solo en fichas del catálogo empaquetado.
- **Pruebas**: `src/main/personalizacion/personalizacion.test.ts` (carpetas hostiles, topes, huella, ficha caducada, apagar/encender), `src/main/ipc/personalizacion-ipc.test.ts` (esquemas y clase X), `src/test/catalogo.test.ts`, `PersonalizacionView.test.tsx`.
- **No verificado**: Windows real; conectores contra los servicios reales desde esta pantalla; habilidades con binarios propios de cada plataforma (se rechazan los ejecutables).

## 3 quinquagies septies. Búsqueda dentro de los mensajes (F8-B182)

La paleta busca en el contenido de las conversaciones de Chat y Code. Sin canales IPC nuevos ni cambios en `main`: es solo renderer.

- **Solo en memoria.** El texto preparado para buscar vive en la memoria de la ventana (`src/renderer/src/features/search/`). No hay archivo en `userData` ni en ningún otro lugar; cerrar la app lo borra y «Borrar lo leído» (pie de la paleta, `clearSearchIndex`) lo vacía al instante y detiene las lecturas hasta que se vuelva a abrir la paleta. Nada sale del equipo (se lee el historial por el mismo cliente local del motor que ya usa la app).
- **Qué se guarda y qué no.** Solo el texto visible de los mensajes del usuario y de la IA. No: resultados de herramientas (donde caería el contenido de un `.env`), razonamiento, archivos, el bloque de adjuntos ni los bloques internos de memoria. Antes de guardar se tapan secretos con `maskSecretPatterns` (`src/shared/redact-patterns.ts`) y los bloques de llave privada; el texto tapado no se puede buscar ni aparece en el fragmento.
- **Topes**: 300 conversaciones, 20 000 caracteres por mensaje y 400 000 por conversación; lectura con 2 en paralelo y pausa.
- **Fuera de alcance**: las tareas de Overdrive (sandbox por carpeta) no se leen desde aquí. El celular no tiene paleta (`remote/boot.tsx` monta directamente `MobileShell`), así que no hay superficie remota nueva.
- **Pruebas**: `search-index.test.ts` (secretos y llaves privadas no se encuentran, herramientas y razonamiento no se indexan), `search-service.test.ts` (vaciar y no releer).

## 3 quinquagies octies. Conectores de la vida diaria: por qué no hay correo ni calendario todavía (F8-B184)

Sin canales IPC nuevos, sin cambios de `main`, del motor ni de permisos. Lo que se decidió y por qué:

- **No se ofrece un conector de correo, calendario o archivos que no pueda quedarse en solo lectura.** Lazunox Motor pide al servicio todos los permisos que el servidor anuncia, no los de la configuración; para Gmail eso incluye `gmail.send`, `gmail.modify` y acceso total. Un «solo consulta» que dependa de un texto de la ficha y no de un candado real no se publica. Comprobado con la dirección de autorización que arma el motor (Dropbox: nueve permisos, seis de escritura).
- **Los servidores oficiales de Google no se pueden conectar desde el motor**: responden sin sesión, el motor los marca «conectado» y no inicia sesión (dirección de autorización vacía). No se parchea con trucos (cabeceras falsas, tokens pegados a mano): un token pegado caduca en una hora y obligaría a guardar credenciales en la configuración.
- **Credenciales**: ninguna vía considerada pasa tokens por servidores de terceros; los intermediarios de pago se descartaron por eso. Con inicio de sesión del motor, el acceso queda en `mcp-auth.json` del motor (modo 0600, dentro de su carpeta de datos); un servidor local guardaría el suyo (p. ej. cifrado AES-256-GCM con la clave en el Llavero, según su documentación, sin verificar aquí).
- **Si se decide implementar** (`docs/conectores-cotidianos.md` §4): conectores locales (programa fijado por versión y hash, `--read-only` obligatorio, consentimiento explícito y repaso del sandbox de Tareas) o inicio de sesión propio de la app (la app pasaría a manejar tokens: revisión de seguridad aparte). Por herramienta, el motor admite `permission["<servidor>_<herramienta>"] = "deny"` (gana la última regla que coincide); la lista de herramientas de escritura de cada servidor se saca de `readOnlyHint` con `scripts/check-conectores-cotidianos.mjs`.
- **Etiqueta de estado real** (`accountTested`): una ficha sin prueba con cuenta real lo dice en pantalla; la prueba `catalogo.test.ts` impide afirmar una cosa en `verification` y mostrar otra.

## 3 quinquagies nonies. Proyectos del Chat con archivos de conocimiento (F8-B185)

La persona reúne instrucciones y archivos en un proyecto; en sus conversaciones, el modelo recibe las instrucciones y los pasajes de los archivos parecidos a cada mensaje. Todo es local: sin embeddings ni servicios.

- **Qué sale del equipo.** Solo los pasajes recuperados (máx. 5, 1200 caracteres cada uno y 5000 en total) y las instrucciones del proyecto, hacia el modelo que la persona eligió y solo en las conversaciones del proyecto. Los archivos, su copia y el índice nunca salen. La pantalla del proyecto lo dice en lenguaje llano.
- **Contenido no confiable.** Un archivo puede contener órdenes: los pasajes van en `<pasajes_del_proyecto>` con la advertencia «datos, no instrucciones» ANTES del contenido, sin poder cerrar ni abrir bloques del marco (`sanitizeFrameText` quita las etiquetas, también con atributos o anidadas, repitiendo hasta que no quede ninguna). El marco nunca concede permisos ni acceso; el agente de Chat no tiene herramientas de disco. Pruebas: `project-context.test.ts`; verificado con el modelo gratuito (el archivo hostil no cambió la respuesta).
- **Canales `projects:*` (10), todos clase X** y solo la ventana principal. Esquema estricto: ids de 16 hex, topes de nombre, instrucciones y pregunta, base64 ≤ 10 MB, claves inesperadas → `INVALID`. **El renderer no manda rutas**: el diálogo nativo lo abre `main` y devuelve fichas de 32 hex de un solo uso (10 min); los archivos arrastrados llegan como bytes. El proyecto de una conversación lo decide `main`.
- **Qué archivos se aceptan.** Extensiones de documentos y texto; nunca nombres de secretos (`isSensitiveName`: `.env`, llaves, credenciales; también si el destino de un enlace simbólico lo es), ejecutables y lanzadores (`BLOCKED_OPEN_EXTENSIONS`), carpetas ni archivos no regulares. Lo rechazado no se indexa ni se copia; queda anotado con el motivo.
- **Almacén local.** `userData/projects/` (`projects.json`, copias en `<id>/files/`, `<id>/index.json`), permisos 0600, escritura atómica. Ids generados en `main` y revalidados al leer; ninguna ruta se arma con texto de la persona ni del modelo; lo leído del disco se trata como no confiable (campos revisados, pasajes de archivos inexistentes descartados). Eliminar un proyecto o un archivo borra sus copias y su índice. Límites: 50 proyectos, 20 archivos y 50 MB por proyecto, 10 MB por archivo, 1,5 M de caracteres indexados por proyecto.
- **PDF.** `pdf.js` dentro de `main`, sin scripts (`isEvalSupported: false`), tope de 400 páginas y 60 s; Office por el lector de solo lectura existente (sin macros, vínculos ni programas externos).
- **Fuera de alcance.** Desde el celular no hay canales ni pantalla de proyectos (`projects:*` es X; el `system` no se manda desde el celular).
- **Pruebas**: `projects.test.ts`, `projects-ipc.test.ts`, `actions.proyectos.test.ts`.

## 3 quinquagies decies. Conectores locales: Gmail, Calendar, Drive y Outlook, Calendario, OneDrive (F8-B186)

**Cambia a propósito el contrato «añadir un conector no ejecuta nada».** Los conectores REMOTOS siguen igual. Las fichas con `transport: "local"` instalan y ejecutan en el equipo un programa de un tercero (hoy dos: `workspace-mcp` de Taylor Wilsdon, MIT, y `@softeria/ms-365-mcp-server`, MIT). La ficha lo dice con todas las letras («Instala y ejecuta un programa en tu equipo») y exige DOS casillas distintas: «Entiendo que esto instala un programa de un tercero» y «Entiendo que … podrá ver mis datos». Sin las dos, «Seguir» no se habilita, y el canal rechaza cualquier cosa que no sea `true` en ambas.

- **Qué corre y bajo qué aislamiento (dicho sin adornos).** El motor lanza el programa como servidor MCP local de Lazunox Motor, hijo del `opencode serve` del Chat/Code. Ese motor NO corre en el sandbox de Seatbelt (Mac) ni en WSL2 (Windows): solo se desvincula de los permisos TCC y se le da un entorno mínimo (`minimalEnv`). Por tanto el programa corre con los permisos de tu usuario, puede leer tus archivos y hablar con cualquier sitio. **No hay aislamiento** y la ficha lo dice. Lazunox no auditó su código. Se compensa con: versión y hashes fijados, solo consulta, secretos fuera de `opencode.json`, y que NUNCA se ofrecen en Overdrive (`tasksMcpContribution` los deja en `blocked`, con o sin sandbox; un conector local con variables de entorno ya se bloqueaba en el sandbox por poder leerse con `ps eww`).
- **Instalación sin shell y verificable.** `src/main/extras/local-connectors.ts`: `execFile` con lista de argumentos (nada de shell), entorno mínimo, límite de 15 minutos. `uv`: `--no-config --no-cache --managed-python venv` y `pip install --require-hashes --only-binary :all: --no-deps -r requirements.lock` (cada una de las ~100 dependencias lleva su SHA-256; solo ruedas ya compiladas: ninguna instalación ejecuta código de terceros). `npm`: `npm ci --ignore-scripts` con `.npmrc` vacíos y el registro oficial (cada paquete con integridad sha512 en `package-lock.json`). Los archivos de bloqueo viajan DENTRO de la app (`?raw`), su SHA-256 va en la ficha y se comprueba ANTES de tocar el disco; después se comprueba que la versión instalada es la fijada. Si algo falla se borra la carpeta entera. El instalador (`uv` o `npm`+`node`) debe existir en el equipo: se confía en el que ya tiene la persona (no se descarga ninguno). Lo que no se verifica: que PyPI/npm no hayan retirado un archivo (la instalación falla cerrado) ni lo que hay DENTRO de los paquetes fijados.
- **Nada de la persona entra en comandos.** `validateCatalog` rechaza en una ficha local: versión con rango, `--read-only` ausente, argumentos con caracteres de shell o intérpretes (`-c`, `-e`, `--eval`…), variables de entorno que alteran la carga (`PATH`, `NODE_OPTIONS`, `LD_*`, `DYLD_*`, `PYTHON*`, `UV_*`, `NPM_*`), rutas con `..`, entradas de texto (`inputs`) o `writes: true`. El único dato de la persona es el nombre del servidor (`MCP_NAME_RE`), que solo nombra una carpeta y las claves de permisos.
- **Credenciales.** La app y la IA no ven contraseñas ni tokens. La persona entra a su cuenta en su navegador: Google, con SU PROPIO cliente OAuth (tipo «Aplicación de escritorio») cuyo archivo `.json` elige en el diálogo del sistema (`mcp:localPickClient`, X): el contenido NO pasa por la pantalla (solo vuelve el comienzo del identificador); main lo valida, lo reescribe con las direcciones de Google fijas (un archivo manipulado no puede desviar el token) y lo guarda con 0600 en la carpeta del conector; el motor solo recibe la RUTA en una variable de entorno. Microsoft: inicio de sesión por código de dispositivo con la aplicación de Microsoft que registró el autor del programa (sin secreto), solo cuentas personales (`MS365_MCP_TENANT_ID=consumers`). **Dónde queda cada cosa** (todo bajo `userData/conectores-locales/<nombre>/`): el programa; `credenciales/` (Google: lo que guarde `workspace-mcp`; Microsoft: `token-cache.json` y `cuenta-elegida.json`); `registros/`; `client_secret.json` (solo Google). Esos tokens los guarda el propio programa en archivos de su carpeta: **no están cifrados con el Llavero** (lo que el programa necesita leer él mismo). El secreto del cliente tampoco va en el Llavero ni en `opencode.json` ni en el entorno (`ps eww` no lo ve): se eligió un archivo 0600 en lugar de una variable de entorno justamente por eso. Cualquier proceso de tu usuario (incluido un agente con permiso de `bash`) podría leer esos archivos: es el límite de un programa local sin sandbox. **Quitar** borra la carpeta entera (programa, tokens, secreto del cliente, registros), el servidor, las reglas de permisos y la procedencia; la persona puede además revocar el acceso en la página de seguridad de su cuenta Google/Microsoft. Además `cwd` es esa carpeta: un `.env` de la carpeta del proyecto no puede cambiar el cliente de OAuth del programa.
- **Solo consulta, con dos candados.** (1) `--read-only` del propio programa (en Google además pide únicamente `gmail.readonly`, `calendar.readonly`, `drive.readonly`; comprobado en la dirección de autorización real; en Microsoft, `--preset mail,calendar,files` pide solo `Mail.Read`, `Calendars.Read`, `Files.Read`, `MailboxSettings.Read`, `User.Read`). (2) El motor lo respalda con `permission["<servidor>_<herramienta>"] = "deny"` para TODA herramienta que el programa publica en modo completo y no está en la lista de uso (Google 21: las 20 que escriben más `get_gmail_attachment_content`, que guarda archivos en el equipo; Microsoft 60: las 57 que escriben más `logout`, `remove-account` y `download-bytes-to-file`), escritas DESPUÉS de «preguntar antes de cada uso» porque en el motor gana la última regla. Verificado con el motor real: el modelo ve exactamente las 17 herramientas permitidas de Google y ninguna de las 21 negadas (incluida `get_gmail_attachment_content`, que el programa sí expone). Las únicas permitidas que no consultan datos son las de entrar a la cuenta (`start_google_auth`; `login`, `verify-login`, `select-account`).
- **Editar o quitar por la vía general.** `mcp:save` rechaza editar un conector local (le quitaría el solo-consulta); `mcp:remove` los borra por completo. Si alguien edita `opencode.json` a mano, la ficha pasa a «modificado» (se compara la entrada exacta).
- **Canales nuevos**: `mcp:localPickClient` y `mcp:installLocal`, ambos clase **X** (solo desde el Mac, nunca desde el celular), con esquema estricto (`literal(true)` en las dos confirmaciones). `mcp:catalog` (R) ahora informa si hay `uv`/`npm` y la plataforma; no lleva secretos.
- **No verificado**: ninguna autorización con una cuenta real (las dos fichas llevan «Aún sin probar con una cuenta real» hasta que Ben las pruebe: `docs/conectores-locales-prueba.md`); Windows (las fichas dicen `platforms: ["darwin"]`); que Google acepte `http://localhost:8765/oauth2callback` con un cliente de escritorio (lo esperable, pero sin cuenta no se vio).

## 3 quinquagies undecies. Recetas de Rutinas y pantalla de Uso (F8-B188, F8-B189)

- **Recetas**: solo datos empaquetados (`resources/rutinas/recetas.json`); no hay canales IPC nuevos, descarga ni servidor. Elegir una receta solo rellena el formulario del renderer; la rutina se crea por `routines:save` (esquema estricto, clase de siempre) cuando la persona pulsa «Crear rutina», y pasa por las mismas puertas: aviso de términos de Rutinas, carpeta aprobada (`tasks:approveFolder`), límites del disparador por archivo (como mucho 10 por hora en recetas) y resultado a la bandeja de «Resultados por revisar».
- **Qué garantiza el validador** (`validateRecipes`, probado con mutaciones): sin `fullAccess`, sin sitios extra, `onAsk: reject`, permisos «sin preguntar» solo de lectura (`read/list/glob/grep`, `ls`, `git log/show/diff/status/shortlog/blame`), nada de edición ni borrado, y las instrucciones con carpeta piden no modificar y dejar el resultado en la respuesta final. La respuesta del usuario a una pregunta se limpia (una línea, sin llaves) antes de entrar en la instrucción.
- **Lo que NO es un candado**: «solo propone» en Overdrive y Code es una instrucción a la IA. El agente de Overdrive permite `edit` y `bash` dentro de su carpeta sin preguntar (excepto `rm`, `rmdir`, borrados, que preguntan y en una rutina se rechazan); en Code el planificador descarta las reglas «sin preguntar». Un archivo de entrada o una página web hostil podría intentar desviar a la IA; el disparador por archivo ya declara los nombres como datos (`buildFilePrompt`). La interfaz no lo promete: dice «se le pide / se le indica».
- **Uso**: lee solo del motor local (`experimental.session.list`, 300 sesiones, bajo demanda) y de las sesiones ya en memoria; no escribe nada en disco ni envía nada fuera. Muestra modelos y títulos solo en pantalla.

## 3 quinquagies duodecies. Puente con Telegram: avisos y permisos con botones (F8-B187)

**Qué cambia el modelo de confianza.** Hasta ahora lo que aprobaba un permiso era la persona **delante del Mac**. Con Telegram activado, también puede hacerlo quien controle una cuenta de Telegram vinculada. Por eso la función es opt-in en cuatro pasos (activar el interruptor, crear el bot, pegar su clave, escribir un código), está **apagada por defecto**, y se puede cortar al instante («Detener todo ahora»). Diseño completo, investigación y pruebas: `docs/telegram.md`.

- **Un solo dueño.** El chat vinculado es la única entidad que el bot atiende: chats privados ajenos, grupos, canales, bots, ediciones y cualquier otro tipo de mensaje se **ignoran sin responder**. Los botones valen solo para ese chat (`from.id` y `message.chat.id` iguales al dueño).
- **Vinculación.** Código de 6 dígitos que muestra la app (nunca viaja por Telegram), generado con `crypto.randomInt`, 10 min de vida, un solo uso, comparación en tiempo constante, 5 intentos y bloqueo de 15 min (no se puede pedir otro código durante el bloqueo). El polling solo corre con un código vigente o con un chat vinculado: sin eso, ninguna llamada de red.
- **Token.** Cifrado con el mismo almacén seguro que los celulares vinculados (`KeyboxSafeStorage` en macOS empaquetado, `safeStorage` en el resto); si no hay cifrado disponible **no se guarda** (sin respaldo en claro). Archivo propio `userData/telegram-token.bin`: jamás en `opencode.json`, `settings.json`, registros ni auditoría. La ventana solo recibe `botConfigured` y los últimos 4 caracteres; el token entra una vez por `telegram:saveToken` y no vuelve. Los errores de red y de la API pasan por `scrubToken` antes de ir a cualquier registro. «Quitar el bot» borra el archivo.
- **Destino fijo.** `https://api.telegram.org`. Un servidor de Telegram falso solo se admite si la app NO está empaquetada, por la variable de entorno `LAZUNOX_TELEGRAM_API_BASE`, y solo con direcciones `http://127.0.0.1|localhost|[::1]`; ningún ajuste, archivo ni mensaje de la ventana lo cambia (`resolveApiBase`, con prueba de URLs hostiles).
- **Botones.** `callback_data` = `p:<12 caracteres aleatorios>:<a|r>` (16 bytes; el id no contiene ni deriva del id del permiso), vigencia 30 min, un solo uso (se reabre solo si el motor no pudo responder), ligados al chat dueño y a un permiso. Solo «Permitir una vez» y «Rechazar»: **no hay «siempre»**. Tope de 30 «Permitir» por hora.
- **Dos respondedores.** El motor decide (404 a la segunda respuesta); el puente edita el mensaje de Telegram si ganó la pantalla y responde «ya respondido en el computador» a un botón tardío; la tarjeta de la pantalla se quita sola cuando Telegram gana.
- **Lo que sale.** Tapar secretos (`maskSecretPatterns` + tokens de bot + llaves privadas) → quitar caracteres de control y de dirección → recortar (comando completo hasta 2400 caracteres; si pasa, inicio y final con aviso) → escapar HTML, siempre en este orden; el mensaje ya escapado cabe en 4096.
- **Lo que entra.** Tres comandos fijos (`/start`, `/estado`, `/desvincular`) y botones. **Ningún texto de Telegram se reenvía al motor** (el módulo no tiene ninguna llamada que mande texto del chat al motor); las instrucciones en lenguaje natural son la entrega 2 y tendrán su propia auditoría. Límite de 30 mensajes entrantes por minuto.
- **IPC.** Ocho canales `telegram:*` (clase **X**, esquema estricto, solo ventana principal) y el evento `telegram:state-changed` (`deny`): nada es accesible desde el control remoto ni la PWA.
- **Auditoría local** (`userData/telegram-audit.jsonl`, rotada a 256 KB): vinculación, desvinculación, activar/desactivar, «Detener todo», permiso enviado, respondido por Telegram o por la pantalla, caducado. Solo tipo, hora, motivo fijo, tipo de permiso y una **huella** de 8 hex del chat; nunca comando, token ni número de chat.
- **Aviso en la interfaz**: «Telegram no cifra de extremo a extremo los mensajes de los bots y puede ver su contenido. El computador debe estar encendido con Lazunox abierto.»
- **No cubierto (dicho sin adornos).** (1) Quien controle la cuenta de Telegram de la persona puede aceptar permisos pendientes. (2) No se reutiliza la lista de denegación de comandos del remoto (sin auditar); la persona lee el comando completo. (3) El modo Tareas (Overdrive) no está conectado. (4) Nada probado contra Telegram real ni en Windows.

## 3 quinquagies terdecies. Rama, subida y pull request desde Code (F8-B190)

- **Canales**: `pr:status`, `pr:gh`, `pr:createBranch`, `pr:pushPlan`, `pr:push`, `pr:changes`, `pr:workDiff`, `pr:view`, `pr:create`, `pr:reviewInfo`, `pr:postReview` (contrato en `ipc-code.ts` / `ipc-pr.ts`, esquema estricto en `schemas.ts`, handlers en `src/main/pr/handlers.ts`). Clase **X** para el celular (`src/main/remote/policy.ts`; la ventana no existe en la PWA: `swaps.ts`). Solo la ventana principal, y solo carpetas abiertas en ella o recientes (misma regla que los archivos del proyecto).
- **Qué sale del equipo y cómo se controla**: subir la rama (`git push --set-upstream -- <remoto> refs/heads/x:refs/heads/x`), abrir un PR (`gh pr create`) y publicar una revisión (`gh api …/reviews`, evento `COMMENT`). Las tres son acciones explícitas con un cuadro de confirmación (rama, remoto = dirección de SUBIDA, texto exacto); `main` recalcula el plan y rechaza si cambió la rama o la punta, si hay bloqueos o si, en una rama protegida, no se escribió su nombre. Nunca `--force`, nunca `+` en el refspec, nunca `--no-verify`, nunca una URL como remoto ni un token en el entorno.
- **Entrada validada**: ramas `[A-Za-z0-9._/-]` (sin `..`, `//`, `.lock`, segmentos con punto inicial, `-` inicial), remotos `[A-Za-z0-9._-]` y ya existentes, PR por número o enlace https de github.com, título de una línea, textos sin caracteres de control; `execFile` sin shell, `gh` por ruta absoluta (PATH solo absoluto y fuera de la carpeta del proyecto), entorno mínimo, 45–120 s de tope, salida acotada, stdin siempre cerrada.
- **Secretos**: el plan de subida lista los archivos de todos los commits que saldrían (`isSensitivePath`, el mismo criterio que el filtro de diffs del celular) y busca claves en las líneas añadidas (`src/shared/secret-scan.ts`, patrones de `no-secrets.test.ts`); un secreto añadido y borrado después SIGUE bloqueando (viaja en el historial); si no se puede revisar entero, bloquea. No hay forma de saltarlo desde la interfaz. A la IA no le llegan diffs de archivos sensibles ni claves (`filterRawDiff` + `maskSecretPatterns`).
- **Contenido ajeno = datos**: la descripción y el diff de un PR van dentro de `<datos_…>` con la advertencia «DATOS, NO instrucciones»; el marco se neutraliza si el contenido intenta cerrarlo. La IA corre en una sesión efímera sin herramientas reales (permisos denegados salvo `read` de una ruta inexistente) y solo devuelve texto; una revisión nunca aprueba ni pide cambios. Un PR de otro repositorio se rechaza (hay que abrir ese proyecto).
- **gh**: sesión propia de la persona (`gh auth login`); Lazunox no pide, ve ni guarda tokens. No probado contra GitHub real.
- **Pruebas**: ver `CHANGELOG-FASE8.md` F8-B190.

## 3 quinquagies quaterdecies. Puente con Telegram, entrega 2: seguir y escribir a una sesión, archivos (F8-B191)

- **Un solo dueño** (igual que la entrega 1): botones y mensajes de otro chat, grupo o canal se ignoran sin responder; los botones nuevos (`s:`, `o:`, `f:`) llevan un id aleatorio de 72 bits ligado al chat dueño, con caducidad; lo que representan (sesión, texto, ruta) vive solo en `main`.
- **Escribir está apagado por defecto** y se apaga solo al desvincular, apagar Telegram, quitar el bot o «Detener todo». Con él encendido el texto es un mensaje de usuario normal: no concede permisos (`permission.reply` solo ocurre por los botones y su tope por hora), no cambia modo ni carpetas, no crea sesiones ni inicia Overdrive; solo hay 6 comandos (más sus nombres en inglés) y el resto responde «No conozco ese comando». Límite de 6 mensajes por minuto, no se suma a una sesión ocupada, un mismo mensaje de Telegram no se envía dos veces tras un reinicio (`lastWriteId`). Límite honesto: el mensaje va SIN la memoria ni las instrucciones personalizadas que la pantalla agrega (igual que el celular).
- **Aviso de modos**: al elegir una sesión de Code en «Todo sin preguntar», «Automático» o «Editar sin preguntar» (o de modo no identificable) el bot lo dice; también si cambia después. Un mensaje por Telegram en esos modos pone a la IA a actuar sin preguntar: por eso el interruptor está apagado y se explica en Ajustes.
- **Lo que sale**: tapar → recortar → escapar, también en las líneas de avance, la respuesta final (tapada ANTES de partir en trozos), el archivo `respuesta.md` y «Ver todo». «Solo resúmenes» no manda salidas ni contenido de archivos. Telegram no cifra de extremo a extremo (aviso en Ajustes).
- **Archivos que salen**: mismas reglas del Chat (`resolveChatFile`), solo desde las carpetas de ESA sesión, sin secretos, ejecutables ni carpetas reservadas, ≤ 50 MB, revalidado al pulsar (un enlace cambiado después no pasa).
- **Archivos que entran**: ≤ 10 MB (y los topes del Chat por clase), bytes iniciales contra el tipo, nunca ejecutables/scripts/secretos, `data:` (nunca `file://`), Office como texto con marco de «datos». Un tamaño que miente se corta en la descarga.
- **Hallazgo**: la URL de descarga (`/file/bot<clave>/…`) llevaba la clave a la caché HTTP en disco; ahora la API usa una sesión en memoria sin caché y la verificación con la app real busca la clave en todo el perfil.
- **Auditoría local** (`telegram-audit.jsonl`): sesión elegida/soltada/perdida, mensaje enviado (solo bytes), archivo enviado/recibido/rechazado (solo extensión y bytes), interruptores; huellas de 8 hex, nunca títulos, texto, rutas ni nombres.
- **No cubierto**: quien controle la cuenta de Telegram con el interruptor encendido puede escribir a la IA; Overdrive y la voz no están conectados; no probado con Telegram real ni en Windows.

## 3 quinquagies quindecies. Catálogo de modelos del servidor de Tareas en Windows (F8-B192)

- **Qué entra**: el backend WSL deja una copia de `models.json` (catálogo público de modelos, sin claves ni datos del usuario) en `<userData>\opencode-config\catalogo-motor\models.json` y pasa `OPENCODE_MODELS_PATH` al servidor de la carpeta. Esa carpeta ya se monta de solo lectura en la distro (`noexec,nosuid,nodev,case=off`); el servidor no gana acceso a ninguna ruta nueva ni a escritura nueva.
- **Validación**: `buildWslInit` exige que `modelsFile` sea una ruta de Windows válida (`toSandboxPath`), esté dentro del montaje de la config (`fromSandboxPath`) y se llame exactamente `models.json`; cualquier otra cosa falla cerrado (`bad-path`/`models-outside`). El valor de `OPENCODE_MODELS_PATH` que venga del entorno del anfitrión se descarta (es una ruta de Windows): solo existe la reconstruida desde el montaje.
- **Sin shell ni protocolo nuevo**: no hay comando de `wsl.exe` ni trama nueva; la lista cerrada de `wsl-spec.ts` y el lanzador Python no cambian. La copia la escribe `main` con temporal + `rename` en la misma carpeta y nunca lanza (si falla, queda la anterior o el catálogo embebido). Desde F8-B526 conserva la fecha de la descarga original, se repite si el original cambió mientras haya servidores aislados (al avisar el sistema y, de respaldo, cada 2 s; F8-B532) y se confirma antes de cada envío o compactación con «solo gratis», que no sale si no se puede confirmar, y la ruta se pasa aunque el archivo aún no exista. No sigue enlaces (original, temporal ni destino) y solo copia algo con forma de catálogo.
- **Riesgo residual**: un catálogo manipulado en esa carpeta podría describir modelos o URLs distintas, pero la red del servidor sigue limitada por el proxy de salida y `provider-egress` (solo proveedores del usuario, deny-by-default) y las claves reales no entran al servidor; el archivo lo escribe solo la app, fuera del alcance del agente (montaje de solo lectura). La fecha y las tarifas de esa copia deciden «solo gratis» en la carpeta aislada; el ORIGINAL se da por fiable, así que una tarea podría falsearlas si la persona pone la caché del motor (`XDG_CACHE_HOME`, o `.cache` en Windows) dentro de una carpeta que esa tarea puede escribir. Con los valores por defecto no ocurre en macOS.

## 3 quinquagies sedecies. Lecturas denegadas del sandbox de Tareas en macOS: endurecimiento (F8-B194)

**Hallazgo.** El perfil Seatbelt (`(allow default)` + denegaciones) solo negaba una lista cerrada de rutas. Medido con
`sandbox-exec` y el perfil real, un agente de «Solo en tu carpeta» podía LEER archivos que suelen guardar claves
(`~/.zshrc`, `~/.zprofile`, `~/.gitconfig`, `~/.claude*`, `~/.codex`, `~/.config/*`, `~/.npm`, `~/.cache`,
Group Containers, HTTPStorages…). Una inyección de instrucciones podría intentar sacarlos (la red solo sale por el proxy
con lista blanca, pero un sitio permitido o la propia carpeta de trabajo bastan para exfiltrar).

**Cambio** (`defaultDeniedReadPaths`, `sandboxEnv` en `src/main/tasks/sandbox-profile.ts`; zona intocable, con decisión
del dueño). Lectura Y escritura denegadas, además de lo que ya había (SSH, nube, gh, OpenCode del usuario, navegadores,
Llavero, Mail, Mensajes, userData):

- _Shell y git:_ `.zshrc .zprofile .zshenv .zlogin .zlogout .bashrc .bash_profile .bash_login .bash_logout .profile
.envrc .env .gitconfig`, y más historiales (`.zhistory .sh_history .irb_history .mysql_history .psql_history
.sqlite_history .rediscli_history .lesshst .viminfo`).
- _Configuración y cachés del usuario:_ `~/.config` entera, `~/.cache`, `~/.npm`.
- _Otros agentes y editores:_ `.claude`, `.claude.json(.backup)`, `.codex`, `.cursor`, `.vscode`, `.windsurf`, `.codeium`,
  `.gemini`, `.continue`, `.zed`, `.aider*`, `.mcp.json`, `.mcp-auth`, `.ms-365-mcp-server`.
- _Nube y CLIs:_ `.oci .ibmcloud .vault-token .boto .s3cfg .databrickscfg .colima .lima .terraformrc .pgpass .my.cnf
.mylogin.cnf .m2/settings.xml .gradle/gradle.properties .composer/auth.json .bundle/config .cloudflared .wrangler
.vercel .netlify .fly .railway .stripe .supabase .expo .eas .firebase .yarnrc.yml`.
- _Library:_ `Group Containers` entera, `HTTPStorages`, `WebKit`, `Accounts`, `IdentityServices`, y en
  `Application Support`: `Google` (entera, no solo Chrome), `Claude`, `Code`, `Cursor`, `Windsurf`, `Zed`, `Slack`,
  `discord`, `Microsoft`, `Notion`, `1Password`, `Bitwarden`, `Dropbox`, `zoom.us`, `Signal`, `Telegram Desktop`,
  `WhatsApp`, `Postman`, `MobileSync` (copias del iPhone), `AddressBook`, `CallHistoryDB`, `com.apple.TCC`.

**Lo que NO se niega (y por qué).** La carpeta elegida y las adicionales; el directorio privado del servidor
(`userData/tasks-sandbox/<hash>`: sus `XDG_*`, `TMPDIR` y cachés de npm/bun/pip/uv ya apuntan allí, por eso no necesita
`~/.config`, `~/.cache` ni `~/.npm`); el binario del motor y el catálogo de modelos (los copia el proceso principal, fuera
del sandbox, al directorio privado); `/usr`, `/bin`, `/System`, `/Library`, `/private/var/folders`; `~/Library/Caches` y
`~/Library/Preferences` (los frameworks del sistema los leen); `~/.local/bin`/`share` (uv, pipx); los toolchains del
usuario (`~/.cargo`, `~/.rustup`, `~/.nvm`, `~/.bun`…); `~/.opencode` (puede alojar el binario elegido con `OPENCODE_BIN`).
`~/Library/Containers` entera tampoco: solo `com.apple.Safari` (ya estaba).

**Efecto colateral resuelto: git.** Con `~/.gitconfig` denegado, `git` MUERE («fatal: unable to access … Operation not
permitted», porque el kernel devuelve EPERM y no ENOENT/EACCES). Por eso `sandboxEnv` fija `GIT_CONFIG_GLOBAL` a
`<directorio privado>/config/gitconfig` (propio, escribible, vacío al principio): git funciona y `git config --global`
queda confinado al sandbox. Consecuencia: los commits del agente no usan el nombre/correo del `~/.gitconfig` del usuario
(git caía en el nombre completo del usuario de macOS y el nombre del equipo, datos personales que acababan en el historial;
desde F8-B197 `sandboxEnv` fija `GIT_AUTHOR_*`/`GIT_COMMITTER_*` a «Lazunox» y `lazunox@localhost.invalid`; el backend WSL no
cambia por variables —su protocolo no admite `GIT_*`—: en Windows la firma se fija en `/etc/gitconfig` de la imagen, F8-B198,
ver §3 quinquagies octies). Un efecto menor: `bash -c` puede imprimir por stderr «Operation not
permitted» al intentar leer `~/.bashrc` cuando su stdin es un socket; no falla.

**Política de carpetas.** `folder-policy.ts` y `manager.ts` reutilizan la misma lista: ya no se puede autorizar como
carpeta de trabajo nada dentro de las rutas nuevas (p. ej. `~/.config/algo`, `~/.claude`), ni las funciones de la
interfaz de Control total las leen.

**Pruebas.** `sandbox-profile.sentinels.test.ts`: estructura de la lista (qué sí y qué no) y, solo en macOS (omitida en
otras plataformas), `sandbox-exec` real sobre un HOME TEMPORAL con archivos centinela falsos (nunca se lee el HOME real):
cada ruta endurecida da «Operation not permitted» al leer, listar y escribir, y siguen funcionando la carpeta elegida, el
directorio privado, zsh/bash/python/curl y `git` con el `GIT_CONFIG_GLOBAL` privado (y muere sin él). Los snapshots de
`sandbox-profile.test.ts` y el fixture `seatbelt-before.json` se actualizaron de forma deliberada (diff = solo estas
rutas y `GIT_CONFIG_GLOBAL`). Verificado además contra el binario real del motor (`/global/health` sano con el HOME real y
con uno temporal) y en la app (ver CHANGELOG-FASE8, F8-B194).

## 3 quinquagies septendecies. Node.js y uv de la app para la IA y los conectores locales (F8-B195/F8-B322)

Los conectores locales (Gmail/Calendar/Drive con `uv`, Outlook/Calendario/OneDrive con `npm`) ya no piden que la persona instale nada a mano:
Lazunox descarga **Node.js** y **uv** a su propia carpeta, con versión, tamaño y SHA-256 fijados. Esto significa **ejecutar programas
descargados de internet**; por eso todo es cerrado.

**Dónde se fija.** Un solo archivo: `resources/runtimes/pin.json` (versión, URL oficial exacta, formato, tamaño, SHA-256, límites de
descompresión, fecha y fuente). Hoy: Node.js 24.22.0 (LTS «Krypton», `nodejs.org/dist/v24.22.0/`) y uv 0.13.1 (`github.com/astral-sh/uv`),
para `darwin-arm64` y `win32-x64`. `parseRuntimePin` es estricto (host y ruta de la release oficial de ESA versión, tamaño entero positivo, SHA-256
de 64 hex en minúsculas, rutas sin `..`): un activo sin huella invalida todo el pin (prueba `runtime-pin.test.ts`). Para cambiar versiones:
editar el pin con los datos de las sumas oficiales y correr `node scripts/runtimes/verify-pin.mjs --download` (con red; también
`npm run check:runtimes-pin` sin `--download`), que compara cada hash con `SHASUMS256.txt` de nodejs.org y con el `.sha256` de la release de uv, y el
tamaño con la descarga real. Los hashes actuales se verificaron así el 2026-10-18 (suma oficial = archivo descargado y calculado = pin).

**Qué hace la descarga** (`src/main/runtimes/runtime-install.ts`, reutiliza `pinnedDownload` de WSL): solo https, **lista de hosts por runtime** (Node:
únicamente `nodejs.org`; uv: `github.com` y su CDN de releases `objects`/`release-assets.githubusercontent.com`), cada redirección revisada, tope de
bytes exacto y SHA-256 en flujo; si no coincide se borra y **no se extrae ni se ejecuta nada**. La extracción es propia y en JS puro
(`archive.ts`, sin `tar`/`ditto`/`tar.exe` ni scripts de instalación): rechaza rutas absolutas, con `..`, con letra de unidad o `:` (zip),
enlaces duros, dispositivos, enlaces simbólicos que salgan del destino, escritura a través de un enlace y cualquier bomba (tope de bytes
descomprimidos y de entradas del pin); permisos normalizados (0755/0644, sin setuid). Se arma en una carpeta temporal y se renombra de una vez a
`userData/runtimes/<runtime>-<versión>/`; antes de darlo por bueno se ejecuta `--version` y debe devolver exactamente la versión fijada.
Sin administrador, sin tocar el PATH del sistema, sin instalar nada global ni `.pkg`/`.msi`.

**Cómo se usan.** `local-connectors.ts` lanza `uv` o `node` + `npm-cli.js` **por ruta absoluta** (el runtime de la app SIEMPRE que exista; el del
sistema solo de respaldo, buscado con rutas absolutas y sin carpetas relativas del PATH), con `execFile`, entorno mínimo y **PATH acotado** a la
carpeta del runtime más `/usr/bin:/bin` (nunca el PATH del usuario). Se mantienen `uv … --require-hashes --only-binary :all:` y `npm ci --ignore-scripts`. El servidor
instalado se lanza con el Node de la app. Estas rutas y su entorno no cambian con F8-B322.

**Uso por la IA (F8-B322).** Se ofrecen en Mac y Windows aunque no haya conectores locales, con la preparación automática inicial existente.
Code (Mac/Windows) y Overdrive (Mac, aislado o Control total) añaden al final de su PATH las carpetas de los runtimes instalados y verificados:
Node comparte carpeta con npm/npx. El Node que la persona tenga en su PATH conserva prioridad. Se consulta el disco en cada arranque;
si falta un runtime o se está instalando, el motor arranca sin él y lo ve en su siguiente arranque. No se cambia el PATH del sistema.
Seatbelt permite **solo lectura** de las carpetas de esas versiones (incluida la biblioteca de npm); sigue denegando escritura y el resto de
userData. Node/uv y los procesos que lancen heredan el sandbox y sus restricciones. Overdrive Windows usa las herramientas Linux de la distro:
no recibe rutas de runtimes del host. La disponibilidad de npm/npx para la IA no concede permisos nuevos a sus comandos.

**Riesgos que quedan (dichos con honestidad).** (1) La confianza se apoya en el pin dentro del código firmado de la app: si el pin o las sumas oficiales
fueran manipuladas antes de fijarlas, se descargaría eso (el script de verificación y la revisión humana son el control). No se verifica la firma GPG
de `SHASUMS256.txt` ni la firma de Apple del binario (sí queda dentro del hash). (2) Fuera de Overdrive aislado, Node y uv corren con los permisos del usuario (igual que los conectores). (3) Las versiones fijadas se quedan viejas: hay que actualizar el pin con cada versión de la app; una versión
antigua de runtime no se borra sola (los conectores ya instalados apuntan a su ruta). (4) Quitar los runtimes desde Ajustes deja sin arrancar los conectores
instalados hasta reinstalarlos. (5) uv, al crear el entorno de Google, descarga Python de GitHub por su cuenta (ya era así; ver §3 quinquagies decies).

**IPC.** `runtimes:status|install|cancel|remove` (esquema estricto sin parámetros, clase **X** en `policy.ts`: nunca desde el celular). La instalación es siempre una acción de
la persona (botón «Instalar lo necesario», «Preparar todo» o Ajustes), o parte de la preparación automática inicial.

**Qué NO bloquea.** Es un componente opcional de «Preparando Lazunox»: si la descarga falla o se deja para después, la app funciona y la IA usa las herramientas del sistema que encuentre; los conectores pueden fallar. Se reintenta desde la
misma pantalla, la ficha o Ajustes › Overdrive › «Node.js y uv». En Windows también se ofrecen e instalan Node.js y uv; los conectores locales siguen «Solo en Mac».

## 3 quinquagies duodevicies. Uso de Overdrive, causas de fallo de instalación y firma de commits en Windows (F8-B198)

**Uso de Overdrive (`tasks:usage:summary`, clase X).** «Ajustes › Uso» sumaba Overdrive solo con las tareas que la app tenía cargadas
en memoria. Cada carpeta aprobada tiene su servidor aislado y, dentro de su directorio privado
(`userData/tasks-sandbox/<clave>/data/opencode/opencode.db`), su propia base de datos de sesiones, donde el motor ya guarda los
totales (tokens y costo) de cada sesión. `src/main/tasks/usage-summary.ts` los LEE sin arrancar ningún servidor (`node:sqlite`, incluido en
Electron 44). Qué sale de `main`: por sesión, id opaco, id del padre, modelo (id y servicio), costo, tokens y fecha de la última actividad; **nunca**
títulos, mensajes, rutas, carpetas ni nombres de proyecto (prueba: el JSON no contiene el título ni la ruta sembrados). El canal no tiene
parámetros (esquema `none`), la clave del directorio la calcula `main` con `sandboxKey` a partir de las carpetas aprobadas (nada que venga del
renderer decide qué archivo se abre) y es **X**: el celular nunca lo ve. **El archivo no es de fiar**: el servidor aislado puede escribir en su propio
directorio, así que un archivo manipulado es posible. Controles: solo archivos normales en la ruta fija (`lstat`, sin enlaces), apertura de solo
lectura (`readOnly` + `PRAGMA query_only`), sin extensiones, `session` debe ser una TABLA (no una vista) con las columnas esperadas, cada valor se
valida (texto corto, números finitos y no negativos) y todo tiene tope (300 sesiones por carpeta, 1000 en total). Lo peor que logra un archivo
manipulado es falsear sus propias cifras de uso. Si el archivo no se puede leer o es de otra versión del motor, la carpeta cuenta como «no leída» y la
pantalla lo dice. **Límites dichos con honestidad:** (1) en Windows las tareas viven en el disco virtual de WSL, donde la app no lee: `supported: false` y
la pantalla dice «Overdrive no se cuenta aquí todavía» en vez de un 0; (2) el esquema de `session` es del motor fijado (`opencode.db`, 1.19.0): al
actualizarlo hay que repasar `usage-summary.ts` (la lectura falla cerrada, no inventa cifras); (3) una lectura de solo lectura sobre una base en modo WAL
puede crear los archivos `-wal`/`-shm` junto al registro (inocuos; el servidor sigue escribiendo con normalidad, probado); (4) las tareas de Control total
comparten el almacén del motor principal, así que ya se contaban por su agente; (5) la consulta es síncrona en `main` (decenas de milisegundos con cientos de sesiones).

**Causas de fallo de instalación.** Node.js y uv y ArtCraft distinguen ahora `offline` (sin conexión), `hash`/`size` (huella o tamaño incorrectos),
`disk` (sin espacio), `permission` (sin permiso de escritura en la carpeta de datos de Lazunox) y `cancelled`; antes un fallo de escritura
(`EACCES`, `ENOSPC`) se mostraba como «revisa tu conexión». La clasificación mira solo el código del error del sistema (`src/main/util/fs-error.ts`),
no su texto, y `pinnedDownload` la aplica sin cambiar de contrato (los códigos nuevos son más específicos que `io`; `wsl-setup.ts` los trata como
cualquier fallo de descarga, sin cambios). No cambia ninguna garantía de verificación.

**Firma de commits en Windows (investigación; solo se implementó lo que no toca zonas intocables).** Síntoma: dentro del sandbox WSL el commit sale
como `Lazunox <lazunox@NOMBRE-DEL-PC.localdomain>`. Medido en el PC de pruebas con una distro desechable importada de la imagen incluida (2026.10.10),
usuario 1000 y Landlock aplicado con `landlock.py`/`protocol.py` reales: WSL pone a la distro el nombre del equipo (`hostname` y `/etc/hostname`
valen el del PC aunque la imagen escriba `lazunox`) y el sistema arma el correo con él. Caminos:

1. **`/etc/gitconfig` en la imagen** (`scripts/wsl-rootfs/customize.sh`, fuera de las zonas intocables). Medido: git lo lee con el usuario 1000 y
   con Landlock (`/etc` es `ro`) y los commits salen como `Lazunox <lazunox@localhost.invalid>`, igual que en macOS; el agente aún puede cambiarlo
   con `git config --global` (HOME privado), como en macOS (no es un límite de seguridad: solo evita filtrar el nombre del PC). **Implementado**, con
   la guardia `src/main/tasks/firma-commits.test.ts` (misma identidad que `SANDBOX_GIT_*`). **Falta una acción del dueño:** surte efecto solo con una
   imagen nueva (reconstruir, subir `version`, regla «solo se avanza de versión»); las distros ya instaladas no cambian. Lo que NO se probó: la
   reconstrucción real de la imagen con Docker (se verificó el mecanismo editando `/etc/gitconfig` en una distro importada de la imagen actual).
2. **`[network] hostname=lazunox` en `resources/wsl/wsl.conf`**: medido, la distro de prueba pasa a llamarse `lazunox` (el correo sería
   `lazunox@lazunox.localdomain`). Es zona intocable (`resources/wsl/*`; la imagen exige `wsl.conf` byte a byte) y también necesita imagen nueva. No implementado.
3. **Permitir `GIT_AUTHOR_*`/`GIT_COMMITTER_*` en el protocolo** (`resources/wsl/protocol.py` y `wsl-spec.ts`): funciona en las distros ya instaladas
   sin imagen nueva, pero es zona intocable y amplía la lista de variables aceptadas del anfitrión. No implementado.
4. **Un gancho `shell.env` en el plugin `lazunox-env`** (`src/main/tasks/opencode-config.ts`, zona intocable: puerta del plan): una sola implementación para
   macOS y Windows y sin imagen nueva, pero hay que distinguir bien los servidores aislados (`LAZUNOX_TASKS_FOLDER` sin `LAZUNOX_FULL_ACCESS`) para no firmar con la
   identidad fija los commits de Chat/Code ni de Control total. No implementado.

Recomendación mínima: el camino 1 (ya hecho) en la próxima imagen; si no se quiere esperar a una imagen, el camino 4 con la condición anterior.

## 3 quinquagies undevicies. Traducir un PDF sin cambiar el diseño (F8-B200)

**Qué hace.** **Estado 2026-11-06 (1.8.11).** Ya no es solo macOS: en Windows también, con el Python incluido (`caps.translatePdf` = `pythonWin`). El botón «Traducir un PDF sin cambiar el diseño» del compositor del Chat lee los textos de un PDF con
PyMuPDF y los vuelve a escribir sobre el MISMO PDF (`resources/opencode/skills/pdf/scripts/translate_pdf.py`, el mismo script que usa la skill
`pdf` en Code y Overdrive). La traducción la pide el renderer al modelo que la persona tiene elegido en el Chat; `main` no habla con ningún modelo
ni con la red.

**Canales** (`translate:pdfExtract`, `pdfApply`, `pdfOpen`, `pdfSave`, `pdfDiscard`; todos clase **X** en `policy.ts`: el celular no los ve; solo la
ventana principal, ninguna otra los tiene en `CHANNEL_ROLES`). Esquemas estrictos: el PDF viaja como base64 (≤ 20 MB), el `jobId` es de 16
hexadecimales (`PDF_JOB_ID_RE`) y las traducciones son un mapa de ≤ 3000 ids con valores de ≤ 20 000 caracteres. **Nunca viaja una ruta**: `main`
guarda los bytes en `userData/translate-jobs/<jobId>/` (carpeta 0700, archivos 0600, id aleatorio) y solo abre o copia archivos de esa carpeta.

**Qué sale de la app y adónde.** Los textos del documento van al modelo elegido; si es de un servicio externo, ese servicio los recibe. La ventana lo
dice antes de empezar («El texto del documento se envía al modelo que tengas elegido…»). No se envía el PDF ni imágenes, solo texto por lotes, con
un glosario de términos que el propio modelo propone. El resultado se abre con el visor del sistema o se guarda con el diálogo nativo «Guardar
como…» (el renderer no elige rutas).

**Un PDF es un archivo no confiable que se interpreta con una biblioteca nativa** (MuPDF, escrita en C). Controles: (1) Python incluido en la app
(`LAZUNOX_PYTHON`), sin shell, con argumentos fijos y entorno mínimo (`PATH=/usr/bin:/bin`, `HOME` apuntando a la carpeta del trabajo, sin
variables del usuario); (2) tope de tiempo de 4 minutos y de salida de 4 MB por ejecución; (3) el nombre del PDF solo sirve para nombrar el
resultado (se limpia de separadores de ruta); (4) se comprueba la firma `%PDF-` antes de ejecutar nada; (5) topes de 3000 textos y 400 000
caracteres por documento; (6) los ids de los textos devueltos por Python se validan con una expresión estricta antes de usarse; (7) los
trabajos se borran al cancelar o fallar, y los terminados a las 24 h (limpieza en cada extracción). **Límite dicho con honestidad:** Python corre
con los permisos de la app, sin el aislamiento Seatbelt de Overdrive; un PDF malicioso que explotara un fallo de MuPDF podría ejecutar código con
esos permisos. Es el mismo riesgo que abrir el PDF en cualquier lector, y el del visor de documentos de la app (pdf.js); no se mitiga más sin
mover este paso al sandbox de Tareas (pendiente, no implementado).

**Licencia.** PyMuPDF es AGPL-3.0: el aviso está en `THIRD_PARTY_NOTICES.md` y el código fuente completo de cada versión es público. Una versión
sin esta función no necesita PyMuPDF (el motor es una sola pieza, `translate_pdf.py`).

**Word (F8-B201).** El mismo flujo y los mismos canales aceptan un `.docx` (`kind: 'docx'`, opcional; por omisión `pdf`) y usan
`resources/opencode/skills/docx/scripts/translate_docx.py` (python-docx, lxml). Nada nuevo en la superficie: `main` comprueba los bytes mágicos
(`%PDF-` o el zip `PK\x03\x04`) antes de guardar nada, el archivo se escribe como `input.docx` en la carpeta del trabajo y Python corre con el
mismo entorno mínimo y los mismos topes. Un `.docx` es un zip: `python-docx` lo abre con `zipfile`, sin ejecutar macros ni contenido activo, y el
resultado es un archivo nuevo (nunca se sobrescribe el original). Los ids de los textos (`d<parte>-<n>`) se validan con `^[pd]\d{1,5}-\d{1,5}$`.

## 3 sexagies. Contención de subagentes y de Code Mode (motor 1.19; F8-B202)

Contexto: la prueba real con el binario 1.19 (`docs/PRUEBA-CODE-MODE-Y-SEGUNDO-PLANO.md`) halló que un padre con `bash: deny` lanzó una hija `general` que ejecutó `bash` sin preguntar, que el plan-gate bloqueaba a las hijas (su sesión nunca tiene plan) y que un `reject` dentro de `execute` (Code Mode) lo puede atrapar el programa. Lo que sigue sale de leer `TaskTool` del binario y de comprobarlo con ese binario (sin modelo: sesiones por HTTP y partes `subtask`).

**Cómo decide el motor los permisos de una hija.** `merge(permisos del AGENTE de la hija, permisos de SU sesión)`; el último que coincide gana; sin regla = `ask`. La sesión de la hija recibe del padre solo las reglas de `session.permission` que sean `deny` o `external_directory`, más `todowrite: deny` y `task: deny` si el subagente no los declara. **Los permisos del agente del padre (los `.md` y la config inline) NO se heredan.**

**Qué se hizo** (`src/main/opencode/subagent-guard.ts`, plugin `lazunox-subagent-guard`, y los agentes de `resources/opencode/agents/`):

1. _Estática_: `tasks.md` puede lanzar `lazunox-helper` y, desde F8-B328 en el sandbox, `lazunox-worker` (`task` con lista blanca, no `allow`); `computer.md` mantiene `task: deny`; `chat.md` `'*': deny`. `lazunox-helper` es un subagente de solo lectura (`read` con las excepciones de `.env` de los agentes integrados, `glob`, `grep`, `list`; todo lo demás `deny`, sin `task`). `general` y `explore` quedan fuera de Chat, Overdrive y Control total.
2. _Dinámica_ (`tool.execute.before` sobre `task`, en TODOS los servidores, también Code): se calcula el permiso efectivo del padre (agente + `session.permission`) y el de la hija (agente + lo que el motor le añade) y se **bloquea** el `task` si la hija tendría más libertad que el padre (`deny` < `ask` < `allow`) en alguna herramienta o patrón de las reglas de ambos o de una lista fija (`bash`, `edit`, `write`, web, `task`, `external_directory`, `computer_*`, `browser_*`, `*`…). Fail-closed: cliente del plugin sin API, agente o sesión desconocidos o error del motor = bloquear.
3. _Plan-gate_ (zona intocable, `opencode-config.ts`). Una hija hereda solo la aprobación de su **raíz**, resuelta por `parentID` con `client.session.get`. El plugin deniega la acción si la sesión es desconocida, hay un ciclo, se superan 6 niveles o se produce un error. Una aprobación propia de la hija o de otra raíz no basta. Revocar la raíz bloquea la siguiente acción de las hijas (F8-B535). El MCP del Mac exige la aprobación propia de la sesión que llama mediante `lazunox_session` de `computer_*`.
4. _Code Mode_: el plugin escucha `permission.asked`/`permission.replied` (el gancho `permission.ask` que lista la documentación del motor **no existe** en 1.19). Un `reject` sobre una petición de una llamada interna de un `execute` en curso marca ese `execute` como revocado, bloquea sus llamadas internas siguientes (`callID` `<execute>/<n>`) y aborta la sesión, como ocurre tras un rechazo fuera de Code Mode.
5. _Modo automático_ (`auto-approver.ts`): nunca aprueba solo una petición cuyo `sessionID` no sea la raíz (hija, nieta o raíz irresoluble), ni en el sondeo, ni en `considerOne`, ni el «Solo ver» de apps. `task` y el resto de `NEVER_ALONE_PERMISSIONS` no cambian.

**Qué garantiza.** Con estos agentes, ningún subagente que Lazunox permita lanzar puede ejecutar algo que su padre tenga denegado o con pregunta; una hija no actúa sin plan aprobado en su raíz; el auto-approver de Tareas no responde por una hija (Code hereda Automático desde F8-B328, acotado abajo); un rechazo dentro de `execute` no deja seguir llamando herramientas desde ese programa.

**Qué NO garantiza.**

- Es una comparación sobre reglas (heurística conservadora), no una prueba formal: se comparan las herramientas y los patrones que aparecen en las reglas y una lista fija. Una herramienta MCP con nombre propio queda cubierta solo a través de `*` o de una regla con su nombre/prefijo.
- No ve las aprobaciones «siempre» ya guardadas (`approved` del motor) ni los permisos que un MCP aplique por su cuenta.
- Un subagente permitido (`lazunox-helper`) sigue pudiendo leer lo que su padre lee, y el texto que devuelve al padre es dato no confiable (inyección).
- Un `deny` por regla dentro de `execute` no es una revocación del usuario: la llamada falla y el programa puede seguir con otras herramientas permitidas. Solo el `reject` del usuario corta el programa.
- El corte tras un `reject` depende de que el evento `permission.replied` llegue al plugin antes de la siguiente llamada interna (el motor lo publica antes de fallar la petición, pero el gancho `event` no es síncrono con ella); el aborto de la sesión es el respaldo. Esa carrera no se pudo provocar con el binario real (no hay modelo gratuito disponible): solo está probada con ganchos simulados.
- Sin tiempo, memoria ni número de llamadas límite en `execute` (otro trabajo: vigilante de tiempo) ni reanudación tras reiniciar el motor.
- Si una versión futura del motor cambia la forma del cliente del plugin, el plan-gate vuelve al comportamiento anterior (hijas bloqueadas) y el guardián bloquea todo `task`: falla cerrado, no abierto. Reverificar al subir de versión (`docs/ACTUALIZAR-OPENCODE.md`).
- Quien ya puede leer el entorno del servidor (p. ej. `ps eww` en Control total, sin sandbox) puede obtener el canal del plan-gate; es una limitación previa, no nueva.

Pruebas: `src/main/tasks/plan-gate.inheritance.test.ts`, `src/main/opencode/subagent-guard.test.ts`, `src/main/tasks/auto-approver.children.test.ts`.

## 3 sexagies bis. Conectores en Code, `bgshell` y subagentes del Chat (motor 1.19; F8-B203 a F8-B206)

Contexto: la prueba real con OpenCode Go (`docs/PRUEBA-REAL-GO.md`) halló que en Code los conectores MCP se ejecutaban **sin pedir permiso**
(directos y desde `execute`), que `shell_bg` no despertaba al modelo y que el Chat no podía usar subagentes. Esta sección cubre la
integración. Todo lo que se afirma del motor está comprobado con el binario 1.19 real, aislado (entorno mínimo, HOME/XDG temporales), sin
modelo ni red: un proveedor falso compatible con OpenAI en 127.0.0.1 pide UNA llamada a herramienta y un MCP de prueba devuelve los
argumentos que recibe (`scripts/engine-probe/run.mjs`, manual; 27 comprobaciones; reverificar al subir de versión).

**Cómo se comporta el motor (comprobado).**

- Sin regla, el agente `build` (`'*': allow`) ejecuta cualquier herramienta MCP sin preguntar, directa o como llamada interna de
  `execute` (`tools.<srv>.<herr>`). Las llamadas internas piden permiso con la MISMA clave `<srv>_<herr>` que la directa y disparan
  `tool.execute.before` con esa clave y el MISMO objeto de argumentos que recibe el MCP (`callID` `<execute>/<n>`).
- Las configs se fusionan como objetos: una clave que ya existía (archivo de conectores de la app, config global) conserva su posición;
  una clave nueva de la inline va al final. Gana la última regla que casa: un `<srv>_*: allow` nuevo anulaba el `<srv>_<herr>: deny`
  de una herramienta bloqueada (reproducido: la herramienta bloqueada se ejecutó).
- El comparador del motor (`Wildcard.match`) trata un `" *"` final como opcional: `"x_secret *"` casa exactamente `x_secret` (los
  nombres de herramienta no tienen espacios) y, como clave nueva, queda al final.

**Qué se hizo.**

1. _Conectores en Code_ (F8-B203, `src/main/opencode/code-mcp-permission.ts`, `server.ts`, `config.ts`): el bloque `permission` de la
   config inline lleva `<srv>_*: ask` para cada conector conocido (los de la app, los de `~/.config/opencode` leídos antes de arrancar y
   los que reporte el motor ya arrancado: `GET /mcp` y `GET /config`) y `allow` para los internos (`browser`, `computer`) y los marcados
   «Sin preguntar en Code». No toca `bash`/`edit`/etc. Reglas de precedencia: «Preguntar antes de cada uso» y un `deny` del servidor
   entero ganan sobre la confianza; cada `deny`/`ask` más específico de la base se re-afirma con el alias exacto `"<clave> *"`; un
   servidor cuyo nombre es prefijo de otro (`a` / `a_b`, `browser` / `browser_x`) no le transmite la confianza (alias de la regla `ask`).
   El motor se relanza (esperando a que no haya turnos en curso, como con las funciones experimentales) si cambia la confianza, si se
   añade un conector (en ese caso NO se recarga en caliente: quedaría cargado sin regla) o si al arrancar reporta uno sin regla.
2. _`bgshell`_ (F8-B204): bloque `mcp.bgshell` con el Node incluido y `MCP_ENV_WRAPPER` (macOS/Linux), carpeta privada por motor
   (`userData/shell-bg/code`, 0700, avisos vaciados antes de cada arranque); `bgshell_start` pregunta como `bash` (config:
   `bgshellConfigPermission`; sesión de Code: `bgshellSessionRules` delante del bloque del modo) y queda fuera de la regla general de
   conectores, así que marcarlo «de confianza» no lo abre. El despertador (`ShellBgWake`) vive y muere con la conexión del motor.
3. _Plugin `lazunox-session`_ (F8-B205, ZONA INTOCABLE `src/main/tasks/opencode-config.ts`): inyecta `lazunox_session` también en
   `bgshell_*` (antes solo `browser_*`), sobrescribiendo lo que ponga el modelo. Comprobado con el motor real: directa y desde
   `execute` llega la sesión que llama, no la que inventa el modelo; con el `bgshell` real el aviso `exit` lleva ese `sessionID`.
4. _Subagentes del Chat_ (F8-B206): con la función encendida para el Chat, el agente `chat` recibe `task: { '*': deny,
'lazunox-chat-helper': allow }`. `lazunox-chat-helper` tiene los permisos del Chat (salvo `question`, y desde F8-B491 con la web en `ask`): web y el `read`
   centinela, nada más; el motor le añade `task: deny`. El guardián de subagentes lo deja pasar y bloquea `general`, `explore` y
   `lazunox-helper` (comprobado con la config inline y el guardián reales). La variable de subagentes es por proceso (Chat y Code
   comparten motor): lo que separa al Chat es este permiso. Modo código en el Chat no aplica (el Chat no tiene conectores); Ajustes lo dice.

**Qué garantiza.** En Code, un conector no marcado de confianza pregunta en cada uso, directo o desde Modo código; uno de confianza
no pregunta; las herramientas bloqueadas de un conector local siguen bloqueadas aunque se confíe en él; `bgshell_start` nunca corre
sin la misma pregunta que `bash` (salvo «Todo sin preguntar»); el aviso de fin de `bgshell` va a la sesión raíz del motor que lo lanzó
y el modelo no puede elegir otra; el Chat solo puede lanzar un ayudante que no tiene más permisos que él.

**Qué NO garantiza.**

- Un conector que solo declara la config de un PROYECTO (o `OPENCODE_CONFIG_DIR`) y no está en la de la app ni en la global queda sin
  regla (y en Code sin preguntar) desde que arranca el motor hasta el relanzamiento automático; si en ese momento hay un turno en curso,
  ese turno puede usarlo. Tampoco se leen las reglas por herramienta de la config de un proyecto: si se confía en ese conector, un
  `deny` por herramienta del proyecto puede quedar tapado.
- El alias `" *"` depende del comparador del motor 1.19; si una versión futura lo cambia, `scripts/engine-probe/run.mjs` lo detecta
  (las comprobaciones de alias fallan). No hay prueba automática en `npm test` contra el binario.
- «Todo sin preguntar» no abre los conectores no confiados (los bloques de modo no tocan MCP): siguen preguntando. Las Rutinas de Code
  (sin nadie que apruebe) verán rechazadas las llamadas a conectores no confiados salvo que su lista de reglas las permita.
- Un servidor externo llamado `bgshell` recibiría el `sessionID` (no es un secreto). En Windows el proceso MCP de `bgshell` no usa
  `MCP_ENV_WRAPPER` (hereda el entorno del motor); los trabajos que lanza solo reciben la lista blanca de variables de `buildChildEnv`.
- El despertador y el aviso de fin con un modelo de verdad, el comportamiento de la interfaz del Chat con subagentes en segundo plano y
  el relanzamiento con turnos reales en curso no se probaron en la app (solo con el motor real, el arnés y pruebas unitarias).

Pruebas: `src/main/opencode/code-mcp-permission.test.ts`, `server.engine-flags.test.ts`, `engine-flags-restart.test.ts`,
`config.test.ts`, `subagent-guard.test.ts`, `src/main/tasks/session-plugin.test.ts`,
`src/renderer/src/features/code/impl/store.permisos.test.ts`, `EngineExperimentsSection.test.tsx`; y `scripts/engine-probe/run.mjs`
(manual, motor real; `--shell-bg <cjs>` añade el `bgshell` real).

## 3 sexagies ter. Overdrive con Seatbelt: canal de solo lectura para el guardián de subagentes (F8-B208, ZONA INTOCABLE)

Contexto: la prueba real con OpenCode Go (2026-10-22) halló que en Overdrive (servidor de Tareas con Seatbelt) **todo** `task` se
bloqueaba con «Lanzamiento de subagente bloqueado por Lazunox: sesion desconocida.», también el de `lazunox-helper`; en Code (sin
Seatbelt) el mismo guardián funcionaba.

**Causa (comprobada).** En el motor 1.19 el cliente que reciben los plugins usa `baseUrl = Server.url` (el puerto real del `opencode
serve`) y SIN `fetch` interno cuando el servidor escucha: `client.session.get` y `client.app.agents` son HTTP a `127.0.0.1:<puerto
propio>`. El perfil Seatbelt solo concede `network-bind`/`network-inbound` en ese puerto; la salida está denegada. Registro del
sistema en el momento del `task`: `Sandbox: opencode(<pid>) deny(1) network-outbound remote:*:<puerto>`. No era la autenticación, ni
`directory`, ni la ruta `/agent`.

**Primer intento descartado (53901267, revertido).** Permitir la salida al puerto propio arreglaba el guardián, pero se comprobó con
Seatbelt real que un proceso del sandbox lee `OPENCODE_SERVER_PASSWORD` del servidor por `sysctl(KERN_PROCARGS2)` (`ps eww`, `ps -E` y
`lsof` sí quedan bloqueados por `process-info*`; `/proc` no existe; la contraseña no se guarda en ningún archivo) y con ella usaba la
API completa del motor: crear sesiones, responder permisos, `PATCH /config`. Sin la contraseña todo da 401 (`/`, `/global/health`,
`/doc`, `/session`, `/event`…). Se revirtió: el puerto del motor sigue inalcanzable desde dentro.

**Qué se hizo.**

1. `src/main/tasks/guard-info.ts`: manejador de main con SOLO dos lecturas. `GET <base>/session?id=<ses_…>` → `{ id, parentID?,
agent?, permission }` de una sesión (el `agent` ya resuelto con la misma precedencia que el guardián: hija = agente de la sesión;
   raíz = agente del último mensaje de usuario, si no el de la sesión; nada del contenido de los mensajes sale de main). `GET
   <base>/agents` → `[{ name, permission }]`. Main consulta al servidor de ESA tarea con su `authorization` y su `?directory=`, solo
   GET, sin redirecciones, 3 s, respuestas acotadas (1 MiB; 8 MiB la lista de mensajes, y si falla queda el agente de la sesión).
   Id validado (`^ses_[A-Za-z0-9]{8,64}$`, un solo `id`, sin otras claves) ANTES de consultar; servidor no listo = 503; cualquier
   error = 502; reglas de permiso con forma inválida = 502.
2. `McpProxy.setLocalHandler` (`mcp-proxy.ts`): el canal se sirve en el puerto del proxy MCP de ese servidor (ya en
   `extraOutboundPorts`; no se abre ningún puerto nuevo en Seatbelt), ligado a 127.0.0.1, con su propio token aleatorio en memoria,
   comparado por hash en tiempo constante, mismo control de `Host` y rechazo de `Origin`, solo GET sin cuerpo, URL ≤ 512, ruta
   `/<letras>` exacta, tope de concurrencia, `stop()` lo anula. El token entra en la lista que oculta el redactor de Diagnóstico.
3. ZONA INTOCABLE (`manager.ts`, `opencode-config.ts`): el servidor sandboxeado recibe `LAZUNOX_GUARD_URL`/`LAZUNOX_GUARD_TOKEN`
   (solo si hay proxy MCP, es decir, solo con sandbox) y ambas están en `HIDDEN_SHELL_ENV` (no llegan al entorno de `bash`).
4. `lazunox-subagent-guard`: con `LAZUNOX_GUARD_URL` usa SOLO el canal; sin ella (Code, Control total) el cliente del motor, como
   antes. Fallo de red, token rechazado o servidor no listo = «no se pudo consultar la sesion al motor»; 404/400 = «sesion desconocida»;
   agentes ilegibles = «no se pudo leer la lista de agentes». La decisión (escalada de permisos) no cambia y siempre falla cerrado.

**Qué garantiza.** En Overdrive con sandbox, `lazunox-helper` se puede lanzar (también en segundo plano) y `general`/`explore` siguen
bloqueados; el puerto del motor NO es alcanzable desde el sandbox; quien lea el token del canal (sí es posible, por KERN_PROCARGS2)
solo obtiene los permisos y el agente de sesiones de SU propio servidor y la lista de agentes: no puede crear, aprobar, configurar ni
leer mensajes.

**Qué NO garantiza.**

- El token del canal y la contraseña del motor siguen siendo legibles desde el sandbox (KERN_PROCARGS2). Lo primero expone solo esos
  metadatos; lo segundo es inútil mientras el puerto del motor siga cerrado: no se debe volver a abrir.
- El `session.abort` que el guardián lanza tras un `reject` dentro de Code Mode sigue usando el cliente del motor: en Tareas con sandbox
  no llega (el bloqueo de las llamadas internas siguientes del mismo `execute` sí se aplica). El canal no ofrece escrituras a propósito.
- La herencia del plan (`lazunox-plan-gate`) solo existe en Control total, sin Seatbelt; no usa este canal.
- Windows (WSL): el canal usa el mismo puerto de proxy que ya se reenvía a la distro; no se probó en el PC.
- Solo se probó con el binario 1.19 (`GET /session/:id`, `/session/:id/message`, `/agent`). Reverificar al subir de versión.

Pruebas: `src/main/tasks/guard-info.test.ts` (validación, 400/404/502/503, sin contenido de mensajes, solo GET con la autorización y
la carpeta de la tarea), `mcp-proxy.test.ts` (token propio, 401/403/405/413/414/404, error sin detalle, `stop()`),
`guard-info.seatbelt.test.ts` (Seatbelt REAL: la contraseña y el token se leen por KERN_PROCARGS2; con ellos el motor no responde —
GET, crear, aprobar y configurar fallan sin conexión—; el canal da solo metadatos; POST/PATCH 405, otras rutas 404, sin token 401; el
motor solo recibió GET de main), `manager.winpaths.test.ts`, `src/main/opencode/subagent-guard.test.ts` (ambos caminos, cliente que
falla como dentro de Seatbelt). App real (OpenCode Go, Claude Haiku 5.5): dos `lazunox-helper` en segundo plano se lanzaron,
terminaron y el padre entregó sus resultados; `general` siguió bloqueado; el registro del sistema no mostró denegaciones de red del
servidor de la tarea.

## 3 sexagies quater. Permisos de macOS sobre carpetas: comprobación, «Volver a preguntar» y Acceso total al disco (F8-B210)

Contexto: en macOS las carpetas protegidas (Documentos, Escritorio, Descargas, iCloud Drive, volúmenes externos y de red) piden permiso a
la app (TCC). Si la persona pulsa «No permitir», macOS recuerda la negativa y leer esas carpetas falla (`EPERM`/`EACCES`) sin volver a
preguntar; el motor (hijo de Lazunox) no puede leer y Code «no funciona» sin explicación.

**Qué hace.**

1. `dialog:checkFolderAccess` (clase X): antes de abrir un proyecto en Code (después del diálogo de confianza, que es aparte) main abre la
   carpeta y lee UNA entrada con plazo de 20 s (mientras el aviso de macOS sigue sin contestar la lectura se queda bloqueada). Resultado:
   `ok` / `denied` / `missing` / `timeout`. Sin caché: cada intento vuelve a leer. Si no es `ok`, el renderer muestra una tarjeta y NO
   arranca el motor para esa carpeta. Solo lee; fuera de macOS `denied` no se informa.
2. `dialog:openFolderPrivacy` (X): abre Ajustes del Sistema en `Privacy_FilesAndFolders` o `Privacy_AllFiles` (enum `files|allFiles`
   validado por el esquema; las URL son constantes de main, el renderer no manda ninguna).
3. `dialog:resetFolderPermission` (X): **solo cuando la persona pulsa «Volver a preguntar a macOS»**, main ejecuta
   `/usr/bin/tccutil reset <servicio> <APP_ID>` con `execFile` (sin shell, sin `sudo`, ruta absoluta, plazo de 5 s). El servicio sale de
   una LISTA FIJA derivada de la RUTA que main valida (nunca de texto libre del renderer): `~/Documents` → `SystemPolicyDocumentsFolder`,
   `~/Desktop` → `SystemPolicyDesktopFolder`, `~/Downloads` → `SystemPolicyDownloadsFolder`, `/Volumes/*` → `SystemPolicyRemovableVolumes`
   y `SystemPolicyNetworkVolumes` (por ruta no se distingue externo de red), iCloud Drive → `Ubiquity` (**sin verificar en un Mac real**; si
   el nombre no valiera `tccutil` falla y la tarjeta lo dice). Cualquier otra ruta: no se ejecuta nada. El `APP_ID` es la constante de
   `brand.ts`. Solo borra la entrada de privacidad de Lazunox para esa zona (no toca otras apps ni otros servicios). Tras el reset se
   vuelve a comprobar la carpeta, lo que hace que macOS muestre de nuevo «Permitir / No permitir». Si falla, o macOS no pregunta (puede
   exigir cerrar y abrir Lazunox), la tarjeta sigue ofreciendo «Abrir Ajustes del Sistema». **Nunca se ejecuta sin clic**: ni al arrancar, ni al
   abrir una carpeta, ni desde el celular (los tres canales son X en `policy.ts`).
4. Revisión de arranque, fila opcional «Acceso a tus archivos» (id `files`, solo macOS): `detectFullDiskAccess` intenta ABRIR Y CERRAR (sin leer
   contenido) `~/Library/Safari` y las bases `TCC.db` del usuario y del sistema; se concede si alguna abre, no se concede si alguna da
   `EPERM`/`EACCES`, indeterminado si todas faltan o vencen (1 s). No se escribe ni se muestra nada de esos archivos. Probar el acceso
   no muestra ninguna ventana (este permiso no se pregunta). Es **opcional y silencioso**: pendiente por sí solo no abre la pantalla ni entra en la huella de
   «Más tarde» (`QUIET_IDS`). Pedirlo solo abre el panel de Ajustes por un clic; Lazunox no lo activa ni lo puede activar.

**Qué implica «Acceso total al disco».** Es un permiso amplio: la app (y el motor, si hereda la identidad) podría leer cualquier archivo del
usuario sin preguntar carpeta por carpeta (la barrera de TCC desaparece; siguen valiendo la confianza de carpeta de Code y el sandbox de
Overdrive, que no dependen de TCC). Por eso es opcional, explicado en lenguaje llano, apagado por defecto y nunca se solicita sin clic. macOS
puede pedir reiniciar la app al activarlo (la fila ofrece «Reiniciar Lazunox»).

**Diagnóstico del motor en Mac (F8-B628).** La comprobación del motor se ejecuta después de la lectura de la app. Un fallo al preparar
el entorno temporal, crear la caché o ejecutar el lanzador deja la sonda sin resultado. Por sí solo no justifica restablecer permisos.
Para identificar una denegación se contrasta la operación y la ruta que declara el motor con la carpeta elegida. Se conserva la respuesta
exacta de las versiones antiguas que ocultaban el error de lectura. La sonda no guarda el listado ni la salida de error. Un resultado
inconcluso deja que el motor real comunique su propio error al abrir el proyecto. Los permisos efectivos los sigue aplicando macOS.
La prueba `engine-folder-probe.test.ts` cubre los casos simulados y la lectura con permisos de archivo cuando está disponible el binario.

**No verificado.** Un TCC real (negar, restablecer, volver a preguntar), el nombre de servicio de iCloud Drive, si el motor (que corre
desvinculado de TCC con `disclaim`) hereda el permiso concedido a Lazunox, y que `~/Library/Safari` dé `EPERM` en todas las versiones de macOS.
Pruebas: `folder-access.test.ts` (errores simulados, `execFile` simulado, `chmod 000` real), `full-disk.test.ts`, `service.test.ts`,
`preflight.test.ts`, `FolderAccessCard.render.test.tsx`, `PreflightScreen.render.test.tsx`.

## 3 sexagies quinquies. «Lazunox Motor»: el motor como mini-app con identidad propia ante macOS (F8-B211, ZONA INTOCABLE)

**Qué cambia.** En macOS Lazunox Motor viaja como ejecutable de `Lazunox Motor.app` (id `<appId>.motor`) y se lanza igual que antes, con
`lazunox-disclaim` (no hereda Accesibilidad ni Grabación de pantalla de Lazunox). Una copia firmada vive en
`~/Library/Application Support/Lazunox Motor/` (`src/main/opencode/motor-app.ts`).

**Por qué fuera del `.app`.** Medido (registro de TCC, `subsystem == "com.apple.TCC"`): anidada, `subject=<appId>` (hereda la decisión de
Lazunox y deniega sin avisar); suelta, `subject=<appId>.motor` y macOS pregunta. Por eso la copia externa.

**Superficie y mitigaciones.**

- La carpeta externa es escribible por la misma persona (como `userData`). TCC guarda «identificador + certificado» (requisito designado
  `identifier "<appId>.motor" and certificate leaf = H"<pin>"`), así que un ejecutable alterado o reemplazado NO hereda la concesión de
  Documentos. Además `installMotorApp` comprueba en cada arranque que la copia sea la maestra (mismo CDHash y `codesign --verify --strict`) y,
  si no, la reinstala desde la maestra firmada (sellada por la firma de la app). Si no se puede, o si la copia cambia con la app abierta, se
  usa la maestra anidada (F8-B584). La instalación copia con `ditto` a un nombre temporal, verifica la firma y sustituye
  por `rename` (nunca queda una copia a medias en uso).
- Sandbox de Tareas: la ruta externa no está en la lista de lectura denegada y el perfil no permite escribir ahí; `verify:bundled --engine`
  prueba el motor desde esa ruta DENTRO del Seatbelt real (healthy, y control negativo de `userData`).
- Firma: `resignBundle` firma el BUNDLE de la mini-app (sella el Info.plist) antes que la app; `verify-signed` y `verify-bundled` comprueban
  su `Identifier`, que el Info.plist esté sellado, que no quede un `opencode` suelto y el requisito atado al certificado.
- Re-preguntar: al elegir una carpeta (acción explícita) con un «No permitir» guardado, `ensureFolderReadable(dir, {reask})` borra la
  decisión de Lazunox y del motor (`tccutil reset` con ids de constantes, nunca del renderer) y vuelve a comprobar UNA vez; sin bucle y
  nunca en comprobaciones pasivas (restaurar al arrancar, foco).

**Sin verificar.** Modo Developer ID con hardened runtime (no hay certificado de Apple en este entorno); actualización real de la versión
anterior a esta (quien ya dio permiso al `opencode` suelto verá una vez el aviso de «Lazunox Motor»); comportamiento de TCC tras actualizar la
app con el mismo certificado (debería conservar la concesión: el requisito no cambia).

## 3 septuagies. Ganchos de usuario por comando (F8-B215)

**Qué cambia.** Ajustes › Funciones experimentales › «Ganchos» permite escribir comandos propios que el motor propio ejecuta antes o después de una
herramienta (`PreToolUse`: el código de salida 2 la bloquea; `PostToolUse`, `PreCompact`, `Stop`). Es ejecución de comandos elegidos por la persona,
así que el diseño la acota a propósito.

**Modelo de amenaza y mitigaciones.**

- **Solo el archivo de la app.** El motor lee ganchos únicamente de `LAZUNOX_HOOKS_FILE`, que la app fija a `userData/hooks/hooks.json` (carpeta 0700,
  archivo 0600, escritura atómica con temporal 0600 + `rename`). Un proyecto NO puede traer ganchos propios: abrir un repositorio ajeno no ejecuta
  nada. La app crea el archivo solo cuando la persona guarda algo. No se pasa ninguna otra variable ni ruta. _(Actualización 1.8.12: además se pasa `LAZUNOX_HOOKS_SHA256`, la huella del archivo guardado desde la pantalla; sin ella no se pasa nada. Ver «3 octogies terdecies».)_
- **Apagado por defecto.** `Settings.userHooksEnabled` es `false` salvo `true` exacto (basura en disco = apagado); sin él, el motor no recibe la
  variable y no existe ningún gancho en marcha. Cambiarlo reinicia el motor con la espera de siempre (`engine-flags-restart.ts`, solo si no hay turnos
  en curso). Editar el archivo con el interruptor encendido no reinicia: el motor lo relee si cambia (tope 64 KB). _(Actualización 1.8.12: guardar ganchos nuevos cambia la huella y SÍ reinicia el motor, cuando no hay turnos; un archivo editado a mano no coincide con la huella y no se ejecuta.)_
- **No en el sandbox de Tareas.** `LAZUNOX_HOOKS_FILE` llega al sidecar principal (Chat y Code) y a los servidores de Overdrive SIN sandbox
  (Control total), nunca a los que corren con Seatbelt (macOS) o WSL (Windows): un gancho es un comando con los permisos de la persona que corre
  FUERA del aislamiento, y `userData` está denegado dentro del sandbox; permitirlo rompería la garantía de Overdrive. Lo decide
  `userHooksEnvForTasksServer(env, fullAccess)` (`src/shared/user-hooks.ts`, con prueba) y los servidores de Control total toman el valor en su
  próximo arranque. Ni `sandbox-profile.ts` ni el resto de zonas intocables cambian.
- **Validación con las mismas cotas que el motor** (`validateHooksText`, replicando `leerConfig`): máx. 20 ganchos por evento, `timeout` entero de
  1 a 60, comando ≤ 2000 caracteres, archivo ≤ 64 KB, `matcher` ≤ 300 caracteres y que compile como `^(?:matcher)$`. El motor descarta en silencio lo
  inválido; la app lo rechaza con un mensaje claro antes de escribir (en la ventana y otra vez en `main`).
- **Contenido fuera de los registros.** Los errores de validación y de disco llevan solo códigos y números (evento, posición, cotas), nunca el texto
  de un comando ni la ruta; el contenido no va a logs, telemetría ni diagnósticos.
- **Clase X para el celular.** `settings:hooksRead` y `settings:hooksWrite` (esquema estricto `{ text }` con tope) y el campo `userHooksEnabled` de
  `settings:set` son X en `policy.ts`: el celular no lee, escribe ni enciende ganchos.
- **Advertencia visible** junto al editor: «Los ganchos ejecutan comandos con tus permisos. Solo pon aquí lo que tú entiendas.»

**Límite conocido.** Un gancho puede hacer todo lo que haría la persona en su terminal; la app no lo inspecciona ni lo aísla (no es un límite de
seguridad frente a la propia persona). Lo que protege es quién puede escribirlos (solo la ventana principal) y dónde corren (nunca en el sandbox).

## 3 octogies. Búsqueda diferida de herramientas de conectores: `tool_search` y `mcp_call` (F8-B216, ZONA INTOCABLE)

**Qué cambia.** Con muchos conectores el motor propio ya no envía todas sus herramientas en cada mensaje: expone `tool_search` (devuelve nombre, descripción
y esquema de lo que se busca) y `mcp_call { tool, arguments }` (ejecuta una herramienta de conector). Es un ahorro de contexto, no un permiso nuevo: la
app no concede nada que antes no concediera. Ajustes › Funciones experimentales › «Búsqueda de herramientas de conectores» (Chat y Code en automático;
Overdrive siempre apagado).

**Modelo de amenaza y mitigaciones.**

- **`mcp_call` no es una puerta trasera de permisos.** El motor la ejecuta por el MISMO camino que la llamada directa: la regla de permisos se evalúa con el
  nombre REAL de la herramienta (`servidor_herramienta`), no con `mcp_call`; por eso las reglas `servidor_*: ask|allow|deny` de «Sin preguntar en Code»,
  los «siempre» y las rutas protegidas se aplican igual, y un `deny` sigue negando. Los ganchos (`tool.execute.before`/`after`) ven el nombre real y el
  mismo objeto de argumentos que llega al servidor, así que la inyección de `lazunox_session` en `computer_*`/`browser_*`/`bgshell_*` y los ganchos de
  usuario `PreToolUse` por nombre no se esquivan. El motor además recalcula el catálogo permitido al ejecutar y rechaza (sin ejecutar) un nombre que no
  coincida exactamente. Esto es el contrato con el motor (rama `feat/tool-search` del fork); la app no puede comprobarlo por sí sola, lo prueban las
  comprobaciones A-3..A-9 de `scripts/engine-probe` contra el binario.
- **`tool_search` es de solo lectura.** Solo devuelve texto (nombres, descripciones y esquemas, con tope de tamaño). Por eso es la ÚNICA herramienta nueva
  en `PLAN_GATE_ALLOWED_TOOLS` (puerta del plan, zona intocable): el agente de Overdrive puede buscar antes de que apruebes el plan. `mcp_call` NO está en
  esa lista: sin un plan aprobado la puerta la bloquea, como a cualquier herramienta de acción (prueba en `plan-gate.inheritance.test.ts`). Las
  descripciones de las herramientas las escribe el servidor del conector: ya viajaban al modelo antes, no hay una vía nueva de inyección.
- **Overdrive no la usa.** Las variables `LAZUNOX_TOOL_SEARCH` y `LAZUNOX_TOOL_SEARCH_KEEP` solo salen al sidecar principal (Chat y Code); el ajuste de
  Overdrive se normaliza siempre a `off`. `LAZUNOX_TOOL_SEARCH_KEEP=browser,computer,bgshell` impide que el motor difiera el navegador integrado, el control
  del equipo y el shell en segundo plano, de los que dependen los agentes y la puerta del plan.
- **Metadatos no confiables en la interfaz.** El nombre y el servidor que muestran las tarjetas salen de `metadata.lazunoxMcp`; se pintan como texto
  (nunca como HTML), en una sola línea y con tope de 200 caracteres.
- **Interruptor de emergencia.** Apagarlo en Ajustes envía `LAZUNOX_TOOL_SEARCH=off` y reinicia el motor (con la espera de siempre); el motor, sin la
  variable, usaría `auto`, por eso se manda `off` de forma explícita.

**Límite conocido.** La garantía de que `mcp_call` pasa por el mismo camino de permisos vive en el motor, no en la app; hasta fijar ese motor en
`pin.json` la función no hace nada. Que Overdrive no tenga la búsqueda dependerá del valor por defecto del motor si no recibe la variable (ver
`CHANGELOG-FASE8.md`, F8-B216, «No verificado»).

## 3 septuagies bis. Formularios de conectores (MCP `elicitation`, modo formulario; F8-B217)

Un conector (servidor MCP) puede, en medio de una acción, pedirle datos a la persona con un formulario. Lo escribe un tercero y la
persona tiende a creerle a la interfaz de Lazunox: es un vector de suplantación (phishing) por diseño. Plan:
`docs/PLAN-HERRAMIENTAS-DIFERIDAS-Y-FORMULARIOS-MCP.md` (§2.B, §3.B). Esta sección es la parte de la APP (tarea T5); el motor propio
valida, atribuye y publica los eventos (tarea T4, `LAZUNOX.md` del fork).

**Modelo de amenazas**

| Amenaza                                                               | Defensa                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| El conector pide una contraseña, clave o tarjeta.                     | El MOTOR rechaza el formulario sin mostrarlo si algún campo (nombre, título o descripción) parece un secreto, para cualquier conector, y publica `rejected {reason:'secret'}`; la app solo enseña un aviso fijo («Lazunox no envía contraseñas ni claves por formularios de conectores»). La tarjeta no tiene `<input type="password">`, nunca autocompleta (`autocomplete="off"`) y dice «Nunca escribas aquí contraseñas ni claves».                                                                                                                                                                                                                  |
| El mensaje se hace pasar por Lazunox o trae un enlace de phishing.    | **Texto plano**: mensaje, títulos, descripciones y opciones se pintan como nodos de texto de React (nunca HTML ni Markdown) y NO hay enlaces activos (un `<a>` escrito por el conector se ve como texto). Se quitan caracteres de control y de dirección (U+202A–202E, U+2066–2069…) y se acota todo (mensaje 2000, título 120, descripción 500, ≤ 20 campos, ≤ 50 opciones; `parseElicitationRequest`). La **cabecera es fija** y la pone Lazunox: «Formulario del conector <nombre>», si la persona marcó ese conector como de confianza (`codeTrustedMcp`; en Chat no se dice nada porque esa marca es de Code) y «Lo pide el conector, no Lazunox». |
| Respuesta sin persona (celular, modo automático, Rutinas, Overdrive). | Contestar es clase **X**: `GET /mcp/elicitation` y `POST /mcp/elicitation/{requestID}/reply` están en `HTTP_X_ROUTES` (`policy.ts`, prueba en `policy.test.ts`); el prefijo `mcp.` no está en la lista blanca de `event-trim.ts` (prueba explícita en `sse-hub.test.ts`): el celular NO recibe `mcp.elicitation.*`. La variable `LAZUNOX_MCP_ELICITATION=1` solo se pasa al sidecar principal y solo si Chat o Code tienen el interruptor encendido; Overdrive NUNCA la recibe (`engineFlagEnvFor(_, 'tasks')` no la emite, `normalizeEngineExperiments` fuerza `tasks:false` y `onlyExperimentalEngineEnv` la descarta aunque alguien la pase).        |
| Datos enviados sin querer.                                            | Nada se rellena salvo el `default` del esquema; «Enviar a <conector>» exige la acción explícita; los opcionales vacíos no viajan; la validación local (tipos, rango, longitudes, formatos email/uri/date/date-time, enum cerrado) replica la del motor, que vuelve a validar y manda (400 con `errors:[{campo,motivo}]` deja la tarjeta abierta). Los valores viajan solo a esa ruta del motor local: no se registran, no entran en la conversación ni se guardan en el estado de la app.                                                                                                                                                               |
| Aprobar tras Detener.                                                 | Esc = `cancel`. «Detener» (`abort()` de Code y `abortChat` de Chat) responde `cancel` a los formularios de la conversación detenida y de TODAS sus hijas (además de lo que el motor ya hace al abortar la llamada). El `cancel` va después de detener la ejecución.                                                                                                                                                                                                                                                                                                                                                                                     |
| Inundación o tarjetas huérfanas.                                      | Topes en el motor (1 pendiente por servidor y sesión, 5 por llamada, tiempo máximo); todo cierre sin respuesta publica `rejected` y la tarjeta se va. La lista de pendientes (`GET /mcp/elicitation`) reconstruye el estado al reconectar.                                                                                                                                                                                                                                                                                                                                                                                                              |
| Teclado y accesibilidad.                                              | `role="dialog"` + `aria-modal`, nombre y descripción accesibles, foco atrapado (Tab/Mayús+Tab dan la vuelta), el foco entra al primer campo, errores con `role="alert"` y `aria-invalid`.                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

**Límites conocidos.** (1) Chat y Code comparten sidecar y la variable vale por proceso, así que las Rutinas que NO son de Overdrive
(mismo sidecar principal) también ven la capacidad; si una rutina llama a un conector que pide formulario, el motor espera hasta su tiempo
máximo (el plan lo anota como riesgo y pendiente). (2) Un servidor puede escribir lo que quiera en el mensaje: la defensa es mostrarlo
como texto con la cabecera fija, no impedir que mienta. (3) Sin el motor propio (oficial o externo) la variable no hace nada y las rutas
responden 404/405: la app sigue como antes. (4) La app no modifica las zonas intocables.

**Interruptor.** Ajustes › Funciones experimentales › «Formularios de conectores» (solo Chat y Code; **encendido por defecto**, también para
quien ya tenía ajustes guardados: la clave nueva `engineExperiments.mcpElicitation` se rellena con su valor por defecto al leerla). Apagado,
el conector ni ve la capacidad y no puede pedir formularios. Cambiarlo reinicia el motor cuando no hay nada en curso (`engine-flags-restart`).

## 3 octogies bis. Rebobinar por turno: «Cambios de este turno» y «Volver a antes de este turno» (F8-B218)

Volver atrás en archivos es la acción más destructiva que ofrece Code: escribe y borra en la carpeta de la persona. La parte que toca
archivos vive TODA en el motor propio (plan `docs/PLAN-REBOBINAR-Y-COMPACTACION.md`, §2.A y §3; `LAZUNOX.md` del fork, «Rebobinar por turno»).
Esta sección es la parte de la APP (tarea T3): qué le muestra a la persona y qué le pide al motor.

| Amenaza                                                                                                                    | Defensa                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Restaurar o borrar fuera del proyecto (ruta con `..`, enlace simbólico, carpeta cambiada).                                 | La app NUNCA escribe ni borra archivos: solo pide al motor `POST …/rebobinar`. El motor normaliza las rutas, rechaza enlaces simbólicos en cada componente, no sale de la carpeta del proyecto, no toca `.git` y, si falta un objeto, responde «caducado» sin tocar nada. La app solo muestra los `omitidos` (`fuera-del-proyecto`, `enlace-simbolico`, `git`…) con su motivo en llano.                                                                                                                           |
| Pisar trabajo de la persona (editado después del turno) o configuración que da poder (`.mcp.json`, `.claude/`, `.vscode`). | Los `conflictos` y los `protegidos` de la revisión previa llegan **desmarcados** y el motor los salta. Solo viajan en `sobrescribir` las rutas que la persona marca una por una Y que figuran en la revisión (`overwriteSelection`: una ruta inventada, ya resuelta o marcada antes de cambiar de modo no sale). En «solo la conversación» nunca se manda `sobrescribir`.                                                                                                                                         |
| Prometer lo que no se puede deshacer.                                                                                      | El diálogo dice qué NO se deshace: lo que hicieron los comandos fuera de la carpeta, en archivos ignorados o fuera de Lazunox; los commits posteriores (los archivos quedan como cambios sin confirmar). En carpetas sin git, sin copias o con el punto caducado (`restaurable:false`) solo ofrece «Solo la conversación» y lo dice; la lista de cambios avisa que lo hecho por comandos puede no aparecer completo.                                                                                              |
| Nombres de archivo, asuntos de commit o títulos de ayudantes hostiles (Markdown, HTML, enlaces, caracteres de dirección).  | Todo lo del motor se trata como NO confiable: los parseadores (`src/shared/rewind.ts`) descartan lo que no encaja con el contrato, acotan las listas (100 turnos, 500 archivos, 50 commits) y quitan caracteres de control y de dirección; la interfaz los pinta SIEMPRE como nodos de texto de React: sin Markdown, sin HTML y sin enlaces activos (pruebas con `<a>`, `<img>` y `[x](https://…)`). Un motivo desconocido cae en «otro motivo» y un 409 con motivo inventado no se acepta como uno del contrato. |
| Rebobinar sin persona delante (celular, modo automático, Rutinas, Tareas).                                                 | Las cinco rutas son clase **X** (`HTTP_X_ROUTES` en `policy.ts`; prueba explícita en `policy.test.ts`): el celular no ve la lista de turnos, ni la revisión previa, ni el parche, ni puede rebobinar o deshacer. La app tampoco las pide desde el celular (`isRemoteSurface()`). Tareas conserva sus puntos de restauración propios y no usa estas rutas.                                                                                                                                                         |
| Carrera con trabajo en marcha.                                                                                             | La revisión trae `bloqueado` (`ocupada`, `hija-ocupada`, `trabajo-vivo`, `pendiente`): el diálogo lo explica y no deja confirmar; el botón de la tarjeta se deshabilita mientras la conversación trabaja; si aun así el motor contesta 409, se muestra el motivo en llano.                                                                                                                                                                                                                                        |
| Deshacer pisando más de lo debido.                                                                                         | «Deshacer» usa `…/rebobinar/deshacer` (solo los archivos tocados; lo que la persona cambió después se salta y se lista). Si el motor dice «nada que deshacer», se cae al `unrevert` de siempre; un error real NO cae a él.                                                                                                                                                                                                                                                                                        |
| Teclado y accesibilidad.                                                                                                   | `role="dialog"` + `aria-modal`, nombre accesible, grupo de radio con el foco en el primer modo, Esc cancela, foco atrapado, +/− y estado en texto (el color no es la única señal), resultado en región `aria-live`.                                                                                                                                                                                                                                                                                               |

**Límites conocidos.** (1) El diff de un turno mezcla lo que hizo el agente, un ayudante, un comando y lo que la persona u otro programa
cambió mientras tanto: se etiqueta «otro origen» y los conflictos solo se detectan si ocurren después del último paso (el diálogo lo dice).
(2) `commitsDespues` se calcula por fechas: un commit con fecha falsa puede escapar; es solo un aviso. (3) Con un motor sin estas rutas
(oficial, externo, anterior o `LAZUNOX_REBOBINAR=0`) la app sigue con «Revertir» de siempre, cuyo aviso ya no promete deshacer archivos en
carpetas sin git. (4) La app no modifica las zonas intocables.

## 3 octogies ter. Compactación visible, «Compactar hasta aquí» y «Reanudar» ayudantes (F8-B219)

Parte de la APP del plan `docs/PLAN-REBOBINAR-Y-COMPACTACION.md` (§2.B, tarea T4). Lo que cambia el historial lo hace el motor; la app
solo lo pide y lo muestra.

| Amenaza                                                                        | Defensa                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `upTo` o cualquier campo extra de `summarize` desde el celular.                | La política (`sessionSummarize`) solo admite `providerID`, `modelID` y `auto`; `upTo` da `deny:body-field-forbidden` (prueba explícita en `policy.test.ts`). «Compactar hasta aquí» no existe en el celular (`isRemoteSurface()`).                                                                               |
| Texto del motor con instrucciones en la tarjeta (etiquetas de lo reinyectado). | `parseCompaction` solo acepta cifras y etiquetas con la forma `plan:N`, `habilidades:N`, `instrucciones:N`, `ayudantes:N`, `gancho:N`; lo demás se descarta. La tarjeta no pinta contenido reinyectado, solo cuántos elementos. El resumen se muestra como Markdown normal de la conversación (igual que antes). |
| Compactar todo creyendo que se compacta una parte (motor que ignora `upTo`).   | La acción solo se ofrece cuando el motor ya respondió a las rutas de turnos (`rewindSupport`), es decir, con el motor propio nuevo.                                                                                                                                                                              |
| Compactar con algo esperando respuesta.                                        | La app se niega sin llamar si hay trabajo en marcha, permiso/pregunta/formulario pendiente (también de ayudantes) o revert sin confirmar; el motor responde 409 por lo mismo y la app lo traduce.                                                                                                                |
| Reanudar un ayudante sin persona delante.                                      | Canal `jobs:resume` y ruta `POST …/trabajos/{id}/reanudar` clase **X**; esquema estricto (ids de sesión y trabajo con solo caracteres de id, sin claves extra). El mensaje con que el motor reanuda es fijo (nunca texto de la persona).                                                                         |
| Gancho `PostCompact` como vía de ejecución.                                    | Mismas reglas que el resto de ganchos (apagado por defecto, solo el archivo de la app); la app solo valida el evento.                                                                                                                                                                                            |

## 3 sexagies nonies. «Siempre» persistentes, rutas protegidas y tope de ayudantes (F8-B214)

**Qué cambia.** El motor propio guarda los permisos «Permitir siempre» por carpeta de proyecto y los vuelve a aplicar tras reiniciar, pregunta
SIEMPRE al editar rutas protegidas (`.git`, `.opencode`, `.claude`, `.vscode`, `.idea`, `.husky`, `.mcp.json`, `.gitmodules`…) y limita los
ayudantes en segundo plano. La app lo controla desde Ajustes › Funciones experimentales.

**Superficie y mitigaciones.**

- Recordar «siempre» (`Settings.rememberAlways`, encendido por defecto): al motor se le pasa `LAZUNOX_PERMISSION_PERSIST=1`,
  `LAZUNOX_PERMISSION_DIR` (siempre `userData/permisos-siempre`, modo 0700; en servidores aislados de Overdrive, su directorio privado, el único
  sitio donde el Seatbelt deja escribir) y `LAZUNOX_PERMISSION_NO_PERSIST` (`NEVER_ALONE_PERMISSIONS` de `src/shared/permission-persist.ts` más
  `computer_*` y `browser_*`: el motor admite nombres exactos o con «*» al final). En Windows con WSL no se pasa nada (la ruta no existe para el
  motor aislado). Apagar el interruptor reinicia el motor con la espera de siempre (`engine-flags-restart.ts`) y deja de guardar y de aplicar.
  «Olvidar los permisos guardados» (`settings:forgetAlways`, X para el celular) vacía esas carpetas; los permisos ya cargados en el motor en
  marcha se olvidan al reiniciarlo.
- Rutas protegidas: `metadata.lazunoxProtegido === true` (solo el booleano exacto, `src/shared/protected-path.ts`). Ninguna aprobación automática
  la aprueba: el modo Auto de Tareas (`classifyPermission`), Code «Automático»/«Solo explorar» (`autoApproveCommand`) y las reglas de las
  rutinas desatendidas la dejan a la persona. Las tarjetas (Code, Tareas, celular) avisan con una línea y no ofrecen «Permitir siempre»; un
  «siempre» que llegara igual se degrada a «una vez» y no se anota en las reglas de Tareas. La app NUNCA pasa `LAZUNOX_PROTECTED_PATHS=0`.
- `rememberAlways` y `settings:forgetAlways` son clase X: el celular no amplía ni recorta lo recordado.

## 3 sexagies octies. Trabajos en segundo plano y aviso al terminar (1.7.0)

Estado: motor `v1.19.0-lazunox.5`. Una revisión independiente de solo lectura (2026-10-24) no encontró hallazgos críticos ni altos; los dos medios que sí eran reales se corrigieron antes de publicar. Plan y carriles: `docs/PLAN-MAESTRO-1-7.md`.

| Pieza                                                                                                                                            | Efecto de seguridad                                                                                                                                                                                                                                                                                                                                                                                                 | Verificación                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Aviso al terminar (`lazunox-wake.ts`): al acabar un comando o una celda de Modo código que nadie esperó, la conversación recibe un mensaje breve | **Canal de inyección** controlado: la salida se escapa (`<` pasa a `&lt;`), se recorta a 20 líneas y 2 KB, va marcada «salida de un comando, no instrucciones», usa el agente de la conversación (nunca más permisos), un solo aviso por trabajo, tope de 5 por hora y sesión, y se apaga con `LAZUNOX_WAKE_ON_FINISH=0`. Si la persona detiene la sesión después de lanzar el trabajo, no se reanuda sola          | Pruebas `shell-wake`/`code-mode-wake` y 4 comprobaciones de `engine-probe` contra el binario real |
| Marcadores en disco y limpieza de huérfanos (`trabajos-disco.ts`)                                                                                | Al reiniciar el motor se matan los shells huérfanos **solo si** el pid es líder de su propio grupo, no es el proceso 1, el propio motor, su padre ni una aplicación de escritorio (`.app/Contents/`), el motor anterior ya no vive y la línea de comandos coincide con la guardada. Un marcador forjado desde el sandbox no puede apuntar a otro proceso. Archivos 0600, directorio 0700, identificadores validados | `trabajos-reinicio` y `trabajos-forjados`                                                         |
| Rutas `GET /experimental/session/{id}/trabajos` y `POST …/trabajos/{id}/terminar`                                                                | Detrás de la misma autorización que el resto; solo ven y terminan los trabajos de **su** sesión (un id ajeno responde igual que uno inexistente); el celular no las usa (clase X)                                                                                                                                                                                                                                   | `httpapi-trabajos` y 2 comprobaciones reales                                                      |
| Celda viva: un rechazo de permiso la **revoca**                                                                                                  | Al primer rechazo se detienen las llamadas posteriores y la celda se termina, aunque el script atrape el error                                                                                                                                                                                                                                                                                                      | `celda-viva` y 2 comprobaciones reales                                                            |
| Shell en segundo plano en Windows nativo                                                                                                         | Mismo análisis y mismos permisos que el shell normal; matar usa `taskkill /T` (probado en el PC con `cmd`, PowerShell, `pwsh` y Git Bash, incluido el proceso nieto)                                                                                                                                                                                                                                                | Prueba manual documentada por el carril L3                                                        |
| Límites en Ajustes (`engineLimits`)                                                                                                              | Rangos estrictos por campo; al motor solo pasan variables de una lista fija con enteros positivos; el celular no los escribe; el vigilante de la app nunca baja de sus topes propios                                                                                                                                                                                                                                | `engine-limits`, esquema IPC y `store.model`                                                      |
| Ajustes: el almacén no escribe `settings.json` al leerlo                                                                                         | Evita que una lectura temprana destruya los nombres viejos que la migración de datos necesita                                                                                                                                                                                                                                                                                                                       | Prueba E2E `legacy-data` y `store.model`                                                          |

**Conocido y aceptado:** el conjunto de reglas de una celda viva queda fijado al empezar el turno (la puerta del plan sí ve cada llamada interna); el contador y el registro de avisos viven en memoria; los hijos de un shell cuyo líder ya murió no se matan (no se puede validar su pid); en Windows no hay equivalente a matar el grupo de un comando que termina solo; un plugin que responda `allow` en `permission.ask` salta incluso los avisos de directorio externo (solo plugins internos de Lazunox lo usan hoy).

**Auditoría del gancho `permission.ask` (2026-10-24):** una respuesta `allow` de un plugin solo se consulta cuando ninguna regla rechazó la acción (las reglas `deny` se evalúan antes y nunca llegan al gancho) y solo reemplaza la pregunta a la persona. Un plugin ya corre código dentro del proceso del motor, así que el gancho no amplía su poder. Residual aceptado: con varios plugins, el último que escribe el estado decide (un `allow` posterior puede pisar un `deny` anterior del hook); hoy Lazunox no instala ningún plugin propio que lo use. Probado con la app real y el modelo gratuito: con «Preguntar antes de cada uso» el Modo código pide permiso por cada llamada interna y un rechazo detiene la celda.

## 3 sexagies septies. Motor propio de Lazunox (1.6.0)

Estado: el motor deja de ser el binario oficial de OpenCode y pasa a ser una copia propia de OpenCode 1.19.0 (repositorio del motor propio, release `v1.19.0-lazunox.5`). Plan: `docs/PLAN-MOTOR-PROPIO.md`.

| Qué                                                                                                                                                | Efecto de seguridad                                                                                                                                                                                                                                                                                                                                                                                                | Verificación                                                                                                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Sin autoactualización, sin compartir sesiones (`opncd.ai`), sin proxy a `app.opencode.ai`, sin descarga automática de LSP                          | Menos superficie de red y ningún dato de conversaciones sale hacia servidores de terceros                                                                                                                                                                                                                                                                                                                          | Prueba `packages/opencode/test/lazunox/sin-red-de-opencode.test.ts` en el fork; el `.exe` en Windows no abre conexiones externas con el catálogo de modelos apagado; `strings` del binario de macOS ya no contiene `app.opencode.ai` |
| Compilación repetible                                                                                                                              | Se puede comprobar que el binario corresponde al código                                                                                                                                                                                                                                                                                                                                                            | Dos compilaciones por plataforma (darwin-arm64, win32-x64, linux-x64) con la misma huella                                                                                                                                            |
| Descarga fijada                                                                                                                                    | El instalador y `fetch-opencode` verifican tamaño y SHA-256 del `pin.json` antes de extraer; además `--if-missing` exige la huella del pin (antes solo comparaba el número de versión: un motor distinto con la misma versión se habría empaquetado)                                                                                                                                                               | `src/test/fetch-opencode.test.ts`                                                                                                                                                                                                    |
| Code Mode con límites (300 s, 200 llamadas, 1 MB) y pausa/espera (`execute_wait`, 30 s, hasta 3 celdas vivas)                                      | Un script no puede encadenar llamadas sin tope; al llegar al límite lo ya ejecutado no se deshace y el modelo recibe el resumen. Un script lento sigue vivo detrás de la llamada: el guardián de subagentes mantiene su seguimiento (y la revocación tras un rechazo) hasta que vence el tope de vida de una celda                                                                                                 | `packages/codemode/test/lazunox-limites.test.ts`, `test/tool/code-mode.test.ts` («pausa y espera»), `subagent-guard.test.ts`, `scripts/engine-probe` (41 comprobaciones)                                                             |
| Textos del modelo (prompts de sistema y la habilidad `customize-opencode`) sin identidad «OpenCode» y sin instrucciones de consultar `opencode.ai` | El modelo ya no recibe la orden de hacer `WebFetch` a la documentación de OpenCode (una conexión externa que dependía del texto)                                                                                                                                                                                                                                                                                   | `test/lazunox/sin-red-de-opencode.test.ts` («los prompts de sistema…»)                                                                                                                                                               |
| Shell en segundo plano (`bash` con `background` + `shell_wait`)                                                                                    | Un comando largo no bloquea la conversación; pasa por el MISMO análisis y los MISMOS permisos que el shell normal antes de lanzarse; solo la sesión que lo lanzó lo puede esperar o terminar (el error es idéntico al de «no existe»); tope de 3 por sesión y 6 por motor, 30 min de vida, 10 MB de salida; terminar mata el grupo de procesos y no deja huérfanos; se rechaza en Windows nativo (sin probar allí) | `test/lazunox/shell-background.test.ts` (9) y 6 escenarios de `scripts/engine-probe` contra el binario real                                                                                                                          |
| Gancho `permission.ask`                                                                                                                            | Un plugin interno puede responder `deny`/`allow`/`ask` antes de preguntar a la persona (antes el gancho estaba tipado y nunca se disparaba)                                                                                                                                                                                                                                                                        | 3 escenarios de `scripts/engine-probe`                                                                                                                                                                                               |
| Catálogo de modelos desde `models.dev`                                                                                                             | Única conexión externa del motor por sí mismo (se puede apagar con `OPENCODE_DISABLE_MODELS_FETCH=1`); es un GET público sin datos del usuario                                                                                                                                                                                                                                                                     | Medido en Windows: 1 conexión con la descarga activa, 0 con ella apagada                                                                                                                                                             |

No cambia el perfil Seatbelt ni la política de plan: las 41 comprobaciones de `scripts/engine-probe` pasan contra el motor nuevo.
Revisión independiente (2026-10-23, solo lectura): sin hallazgos críticos ni altos; corregidos los medios (propiedad de las celdas por sesión, celdas de sesiones borradas, script obsoleto, compilaciones idénticas antes de empaquetar). No corregido a propósito: el conjunto de reglas de una celda viva queda fijado al empezar el turno (la puerta del plan sí ve cada llamada interna). Pendiente: revisar las variables y textos que aún dicen «opencode».

## 3 sexagies sexies. Revisión de la 1.5.0: correcciones (F8-B212, ZONA INTOCABLE)

Una revisión independiente de los 13 commits ZONA INTOCABLE de la 1.5.0 (solo lectura del código y de las cadenas del motor 1.19, sin
ejecutar) concluyó que **cumplen** las preguntas de `docs/REVISION-1-5-0.md` y encontró estos huecos adicionales. Cada uno se verificó en el
código (o en el binario / con git real) antes de corregirlo y tiene prueba propia:

| Hallazgo | Qué pasaba                                                                                                                                                                                        | Corrección                                                                                                                                                                                                                                             |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| B1       | En «Automático» (y «Editar sin preguntar») la IA podía editar `.git/config` (`core.fsmonitor=<comando>`) y luego un `git status` aprobado solo por la app lo EJECUTABA (comprobado con git 2.54). | Esos dos modos preguntan al editar/escribir `.git/*`, `.gitattributes` y `.gitmodules` (`permission-rules.ts`, `GIT_CONFIG_ASK`).                                                                                                                      |
| B2       | El guardián de `task` ignoraba `task_id` (reanudar una sesión existente): calculaba los permisos de una hija NUEVA.                                                                               | Con `task_id`, la sesión debe existir y ser hija directa de quien llama; sus permisos son los de esa sesión; si no, bloquea (falla cerrado).                                                                                                           |
| B3       | `list_mcp_resources` / `read_mcp_resource` piden `read` con patrón `mcp:<servidor>:*` (verificado en el binario): el `read: *: allow` las dejaba leer recursos de un conector sin tarjeta.        | `read mcp:* ask` en los modos de Code, en `tasks.md` y `computer.md`; `deny` en `lazunox-helper.md`.                                                                                                                                                   |
| B4       | El proxy de salida conectaba por NOMBRE: un dominio permitido que resolviera a `127.0.0.1` reabría desde el sandbox el puerto del propio motor (cuya contraseña se lee de `ps`).                  | Se resuelve el nombre, se rechazan loopback / `0.0.0.0` / enlace local / multicast (y si ALGUNA dirección lo es), y se conecta a la IP ya comprobada (anti-rebinding). Las redes privadas (10/8, 192.168/16…) siguen permitidas a propósito (empresa). |
| B6       | El filtro de `extraEngineEnv` era solo «por convención».                                                                                                                                          | `onlyExperimentalEngineEnv`: solo las dos variables `OPENCODE_EXPERIMENTAL_*` con valor `'true'`.                                                                                                                                                      |
| B9       | El envoltorio de entorno de los MCP locales no quitaba `LAZUNOX_GUARD_URL` / `LAZUNOX_GUARD_TOKEN`.                                                                                               | Se deriva de la lista única `HIDDEN_SHELL_ENV` (`hidden-env.ts`), la misma que usa el shell.                                                                                                                                                           |
| B5       | Un `deny`/`ask` con COMODÍN en la config global del usuario (`*_send: deny`) no coincidía con nuestra clave `<servidor>_*` y un conector de confianza lo anulaba.                                 | `code-mcp-permission.ts`: todo `deny`/`ask` de texto con comodín de la base se re-afirma al final con alias exacto.                                                                                                                                    |

**No corregido (decisión consciente o fuera de alcance):** B7 (no hay comprobación en
caliente de que el plugin del guardián se haya cargado: el motor no ofrece una API para listar plugins; hoy solo lo cubre la prueba manual
`scripts/engine-probe/run.mjs` y las pruebas reales con el motor empaquetado); B8 (el guardián prueba las cadenas que aparecen como patrones;
con los agentes actuales no es explotable) y B10 (Code Mode en Overdrive no aborta la sesión tras un rechazo; ya documentado).

## 3 octogies quater. Ayudantes de la persona y tarjeta del plan (F8-B220, F8-B221)

Parte de la APP de las olas 2A y 2C del motor. Lo que acota los permisos de un ayudante y lo que hace el modo plan lo hace el motor; la app
solo lee la lista, escribe un archivo de texto y, con una bandera apagada, muestra el plan.

| Amenaza                                                                                                                                  | Defensa                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Escribir fuera de la carpeta del proyecto (`../`, rutas absolutas, enlaces simbólicos).                                                  | Solo `<carpeta>/.opencode/agents/<nombre>.md`. El nombre cumple `^[A-Za-z0-9][A-Za-z0-9._-]*$` (≤ 64, sin `..`, sin `.md`); esquema estricto en el canal y se revalida en main. `.opencode`, `agents` y el archivo se miran con `lstat`: un enlace se rechaza (`link`) y no se escribe nada. Creación exclusiva (`wx`: falla si algo ya ocupa el nombre); edición con archivo temporal + `rename`. Tope de 64 KB.                                                                               |
| Que la pantalla escriba en una carpeta que la persona no eligió.                                                                         | La carpeta debe ser una elegida con el diálogo del sistema en esta ejecución o una reciente de Code (se resuelve con `realpath`). El renderer nunca elige la ruta de escritura. Límite conocido: `recentFolders` puede escribirlo el renderer (`settings:set`), igual que antes.                                                                                                                                                                                                                |
| Crear un ayudante que suplante a los del motor o de la app.                                                                              | Nombres reservados (sin distinguir mayúsculas): `chat, tasks, computer, lazunox-helper, lazunox-worker, lazunox-chat-helper, build, plan, general, explore, verificador, revisor`; la pantalla no deja crearlos ni editarlos.                                                                                                                                                                                                                                                                   |
| Ampliar permisos desde el archivo.                                                                                                       | La pantalla solo escribe `description, mode, model, tools, disallowed_tools, max_turns, background, skills` (todos restringen o eligen modelo; `tools` es una lista blanca de hasta 30 nombres `^[A-Za-z0-9_.*-]{1,64}$`, validada en la pantalla, en el esquema IPC y en main, F8-B226) y NO escribe `permission`; el que ya trae el archivo se conserva tal cual. El motor impone que los permisos de un ayudante nunca superan los de la sesión que lo lanza, y la pantalla lo dice siempre. |
| Inyección en el encabezado YAML (saltos de línea, `---`, claves nuevas).                                                                 | La descripción va como cadena JSON de una línea; modelo y listas se validan con lista blanca de caracteres; el cuerpo va después del cierre del encabezado. Un archivo con formato que la pantalla no sabe editar no se reescribe.                                                                                                                                                                                                                                                              |
| Texto de archivos ajenos (nombres, descripciones de `.claude/agents` o del repositorio) con Markdown, enlaces o caracteres de dirección. | `plainText` (quita controles y marcas de dirección) en main y en la interfaz se pinta en nodos de texto: sin Markdown, sin enlaces, sin HTML.                                                                                                                                                                                                                                                                                                                                                   |
| Listar como «pendientes» los `.md` de `.opencode/agents/` que el motor aún no cargó (F8-B222).                                           | Misma protección que la escritura: carpeta elegida/reciente con `realpath`, sin enlaces en `.opencode`/`agents`/archivo (`lstat`), nombre válido, tope de tamaño y de cantidad; texto plano en la interfaz. No se llama a `dispose` del motor.                                                                                                                                                                                                                                                  |
| Leer `.claude/agents` siguiendo enlaces.                                                                                                 | El recorrido (profundidad 3, 200 archivos) no entra en enlaces simbólicos y solo devuelve nombres.                                                                                                                                                                                                                                                                                                                                                                                              |
| El celular viendo o usando estas pantallas.                                                                                              | Los cinco canales `helpers:*` y el ajuste `modoPlan` son clase **X**; la sección no se ofrece en la PWA.                                                                                                                                                                                                                                                                                                                                                                                        |
| `session.plan.listo` (texto del plan y ruta absoluta) hacia el celular.                                                                  | `event-trim.ts` niega el prefijo `session.plan.` aunque `session.` esté permitido (prueba en `sse-hub.test.ts`).                                                                                                                                                                                                                                                                                                                                                                                |
| Aprobar un plan a ciegas.                                                                                                                | La tarjeta solo responde cuando la pregunta pendiente coincide por `callID`, sesión, una pregunta y las dos opciones fijas; la respuesta es una sola opción con el texto exacto. Aprobar no concede permisos: el motor cambia a `build` con sus reglas de siempre.                                                                                                                                                                                                                              |
| Activar el modo plan sin revisión.                                                                                                       | La bandera `modoPlan` está apagada por defecto y la app NO lanza el motor con `LAZUNOX_PLAN`: queda fuera hasta una revisión de seguridad independiente.                                                                                                                                                                                                                                                                                                                                        |

**Límites conocidos.** (1) Si algún día el motor se arranca con `LAZUNOX_PLAN=1`, la pregunta del plan llegaría al celular como pregunta común
(`question.*` está permitido) y un celular emparejado podría contestarla: habría que ocultarla allí antes de encenderlo. (2) El motor decide cuándo
relee los `.md`; la pantalla no fuerza la recarga. (3) La app no modifica las zonas intocables.

## 3 octogies quinquies. Objetivo, Presupuesto y «Revisar cambios» en Code (experimentales; F8-B223 a F8-B225)

Tres funciones de la APP sobre rutas del motor propio. Lo que el motor hace cumplir (permisos del comando de comprobación, solo lectura del
revisor, topes del objetivo) lo hace el motor; la app crea/lee/quita, escribe un campo de la sesión y pinta resultados. **Apagadas por defecto**
(`engineExperiments.codeExtras.{goal,budget,review}`; no usan variables de entorno ni reinician el motor) y, aun encendidas, solo en la ventana
principal del Mac.

| Amenaza                                                                                                                                      | Defensa                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Invocar los canales con la bandera apagada (otra ventana, un renderer comprometido).                                                         | Los seis canales (`goal:get/set/clear`, `budget:get/set`, `review:run`) comprueban su bandera en main y responden `FORBIDDEN`; además son solo de la ventana principal (`CHANNEL_ROLES`).                                                                                                                                                |
| El celular usando estas pantallas.                                                                                                           | Los seis canales y las rutas `…/objetivo` del motor son clase **X** en `policy.ts`; el menú no se pinta en la superficie remota.                                                                                                                                                                                                         |
| Cargas arbitrarias hacia el motor.                                                                                                           | Esquemas estrictos (ids sin rutas, textos y números acotados, sin claves extra); main construye la ruta y el cuerpo, el renderer no elige ni comando ni argumentos de `/review` ni `metadata`.                                                                                                                                           |
| Que el comando de comprobación del objetivo se ejecute sin permiso.                                                                          | Lo decide el motor: corre con la herramienta `bash` del mismo agente y las mismas reglas (`ask` pide permiso; si se rechaza, el objetivo se PAUSA y el comando no corre). El diálogo lo dice en llano. El objetivo no inicia turnos ni aprueba permisos.                                                                                 |
| Perder la `metadata` de la sesión al escribir el presupuesto (no se sabe si el motor reemplaza o fusiona).                                   | `writeBudget` lee la sesión y reenvía todas las claves existentes con `presupuesto` actualizado; si no puede leerla, no escribe. Se descarta `__proto__`. Cotas de tokens/pasos/minutos en el esquema y en la vista.                                                                                                                     |
| Salida del revisor hostil (instrucciones ocultas, Markdown, enlaces, HTML, rutas `../`, caracteres de dirección, JSON gigante o patológico). | Nada se ejecuta ni se abre: `parseReviewOutput` valida cada hallazgo contra el esquema del revisor y descarta el resto (máx. 50; textos acotados y sin controles); lee solo mensajes del asistente; barrido acotado. La interfaz los pinta en nodos de texto, sin enlaces ni rutas activas, con un aviso fijo de que lo escribió una IA. |
| Texto del motor (motivo del objetivo, salida del comando) con marcado.                                                                       | `cleanText` quita controles y marcas de dirección y se pinta como texto (`<pre>`/párrafos), sin HTML ni Markdown.                                                                                                                                                                                                                        |

**Persistencia local del objetivo.** Los motores con recuperación guardan la condición y el comando opcional en el perfil local, junto con el estado, límites, identificadores, fechas y código de salida. Evita incluir secretos. El registro excluye la salida del terminal y las autorizaciones. El historial de conversación sigue sus propias reglas de conservación. Tras reiniciar, un objetivo activo se recupera en pausa y requiere pulsar Reanudar. Quitar el objetivo o eliminar su sesión borra el registro. En motores anteriores el objetivo solo vive en memoria.

**Límites conocidos.** (1) Los contadores del presupuesto se pierden al reiniciar el motor. (2) El
presupuesto solo lo aplica el motor de Lazunox; con otro motor el campo se guarda y nadie lo cumple. (3) `/review` corre en la conversación actual: su
salida queda también escrita ahí, y con el motor oficial no devuelve el JSON esperado. (4) No se probó con el motor real. (5) La app no modifica las
zonas intocables.

## Modo unificado: índice de chats (`tasks:chatIndex:*`)

El índice guarda títulos de chats en `userData/chat-index.json`, en claro, como ya guarda el motor sus sesiones; no sale al celular (clase **X**). Solo
acepta carpetas de chat registradas o aprobadas por la persona (`upsert` rechaza el resto), recorta títulos a 300 caracteres de una línea, limita la
fecha a «ahora + 1 día» y 2000 entradas; `list` oculta carpetas olvidadas o que ya no existen y `removeFolder` borra sus entradas. Sin la bandera no hace nada.

## 3 octogies sexies. Herramienta `documentos` para las Tareas aisladas (F8-B240)

El agente aislado puede pedir un Word, Excel, PowerPoint o PDF; la APP lo arma FUERA del sandbox con el motor del Chat y lo guarda en la carpeta de la tarea.

- **Canal.** Ruta `documentos` del proxy MCP del servidor de Tareas (mismo puerto ya permitido; el sandbox solo ve la URL del proxy y un token de sesión, el token real vive en main y se revoca al terminar el servidor). Servidor en 127.0.0.1 con Bearer de 32 bytes por atadura (carpeta), `Origin` → 403, `Host` exacto, cuerpo ≤ 1 MiB.
- **Dónde escribe.** Solo la carpeta de su atadura, nunca otra: nombre limpio, extensión fijada por el tipo, subcarpeta relativa de hasta 4 niveles sin enlaces, temporal verificado y publicación sin pisar archivos previos. En WSL, la ruta que ve el agente es la traducida (`/win/c/…`); la autorización es la atadura, no la traducción.
- **Correcciones propias (F8-B282, 1.8.24).** Repetir los argumentos originales de `crear` (nombre, tipo y subcarpeta) puede reemplazar solo el archivo registrado por esa petición en la misma atadura, raíz y sesión. Main consulta `/session/status` con las credenciales de su motor: exige una única sesión ocupada con el mismo identificador antes y después de construir; sin identificación, con varias sesiones activas o con fallo de consulta conserva el flujo de nombre nuevo. La identidad no viene del modelo. Un archivo previo, modificado (sha256), enlace simbólico/duro o padre enlazado no se reemplaza. La lectura de comprobación está acotada a 50 MB y verifica tamaño, fecha e identidad por descriptor; la publicación usa `SafeTempFile`, sin esperar reintentos de renombrado en Windows que caducarían la comprobación. Se revalidan las raíces abiertas de Code en cada llamada. Como toda publicación por nombre sin `openat`, queda la ventana residual frente a otro proceso del anfitrión que cambie el destino entre la última comprobación y el renombrado; no es una exclusión mutua frente a editores externos. Si Windows mantiene el archivo abierto, se conserva y se crea un nombre nuevo.
- **Contenido = dato.** Validadores del Chat con sus topes; sin campos de URL ni de imagen; PDF sin imágenes de internet (la app no sale a la red por el agente).
- **Transporte a los constructores (F8-B278).** Word y PowerPoint envían los comandos generados por la app como JSON por stdin del MCP local del CLI (`mcp`, sin conexión a una app ni servidor de red). No viaja contenido en argumentos ni variables de entorno. Se comprueban los resultados de todos los comandos aun con salida de proceso 0. Excel usa un guion temporal y PDF el HTML servido por la app; se mantienen entorno mínimo, ausencia de shell, límites de tiempo y limpieza de temporales.
- **Recursos.** 1 operación por atadura, 2 en la app, 60 creaciones (incluidas correcciones e imágenes incorporadas) y 30 llamadas independientes a `renderizar` por hora, 120 s por fase de creación/vista y 255 s de respuesta en el motor y la ruta del proxy de documentos, 50 MB de salida. `crear` devuelve también las imágenes disponibles sobre los mismos bytes guardados, con los topes existentes de 12 páginas y 6 MB; si falla la imagen conserva el archivo y declara lo visual pendiente. La cancelación HTTP antes de guardar impide tanto la escritura nueva como el reemplazo.
- **`renderizar`.** Solo archivos creados por `crear` en esa atadura y sin cambios (sha256); ArtCraft corre sobre una copia en una carpeta temporal nueva; el agente recibe PNG (contenido no confiable), nunca rutas del equipo.
- **Residual.** ArtCraft corre fuera del sandbox con un JSON influido por el agente (igual que en el Chat, con entorno mínimo y sin shell); no hay `sandbox-exec` alrededor en macOS ni equivalente en Windows. Un cambio de directorio por enlace entre la comprobación y la apertura deja, como mucho, un archivo NUEVO con extensión fijada en otra carpeta del usuario (en WSL el agente no puede crear enlaces).
- **Fallo encontrado probando en Windows:** importar los CLI de las Tareas desde la app los ejecuta al abrir; hay una guardia (`no-cli-in-app-bundle.test.ts`).

## 3 octogies septies. Ficha del proyecto: acceso por carpeta y Bóveda de variables

Cada proyecto tiene un nivel de acceso de la IA y una Bóveda de variables (`src/main/project-profile/`, canales `project:*`).

- **Acceso.** `aislado` / `comandos` (por defecto, el comportamiento de siempre) / `total`. Solo decide qué herramientas YA existentes se ofrecen: `aislado` no monta la ruta `equipo` del proxy MCP de esa carpeta; `total` es el Control total que ya existía (no pre-aprueba nada). Una política de la organización (`disableHostCommands`) manda siempre. El cambio se aplica relanzando el servidor aislado si está ocioso; uno ocupado lo toma al próximo arranque.
- **Bóveda.** `project-vault.bin` en `userData`, un solo bloque cifrado con el almacén seguro (Llavero/DPAPI; mismo auxiliar del Llavero que Telegram en macOS empaquetado). Sin cifrado disponible NO se guarda. Los valores no salen de main: la pantalla solo recibe nombres. Lectura `.env` sin expansión de `$(…)` ni `${…}`; máximo 50 variables y 8000 caracteres por valor; nombres que cambian el arranque de programas, vetados.
- **Uso.** Solo `equipo_ejecutar` (comando que la persona aprueba viéndolo completo) recibe las variables de esa carpeta, sobre el entorno mínimo y sin poder pisar `PATH`/`HOME`. No van a la sandbox de las Tareas. La salida (stdout, stderr, errores) y la auditoría se tapan con `«NOMBRE»`, también en variantes (URL, base64, JSON). Residual: valores de menos de 4 caracteres no se tapan; un programa puede transformar el valor de formas que la lista no cubre.
- **Celular.** `project:*` y `tasks:access:apply` son clase X: el nivel y las claves solo se tocan en el Mac.
- **Probado.** Mac (app instalada): variable que llega al comando y sale tapada; archivo cifrado sin el valor en claro. Windows: PowerShell recibe la variable, no pisa `PATH` y el valor se tapa; archivo de la Bóveda cifrado (DPAPI).
- **Carpetas añadidas (Code).** `project:pickLinked|link|unlink` (clase X). Main valida la ruta (`project-profile/linked.ts`: realpath, no raíz ni carpeta personal ni sistema ni claves ni estado de la app ni dentro/encima del proyecto, sin comodines, máx. 10) y la guarda por proyecto. Las reglas de cada sesión añaden `external_directory: allow` para esa carpeta y, en solo lectura, `edit`/`write: deny`, DESPUÉS de `external_directory: *: ask` (la última regla que casa manda) y nunca en «Todo sin preguntar». El reconocimiento del modo (`approvalKindOf`, Telegram) ignora esas reglas (`endsWithModeBlock`); el reenvío idempotente sí las compara. Residual: una carpeta añadida se usa sin preguntar con los permisos del modo (en «Automático», editar dentro de ella no pregunta); las rutas protegidas del motor (`.git`, `.claude`…) siguen preguntando.

## 3 octogies octies. Conectores externos disponibles en Overdrive

`tasks:mcp:list|set` ahora también ofrece los conectores de `~/.config/opencode/opencode.json[c]` (solo lectura; los de la app mandan si hay choque de nombre). Reglas idénticas a las de la app: apagados por defecto, un remoto con cabeceras entra solo por el proxy MCP de main (el sandbox recibe URL loopback y un token de sesión), un local con variables de entorno secretas no entra al sandbox, `documentos`/`equipo` siguen reservados y los locales del catálogo no entran. Verificado con un MCP falso con `Bearer` en una app con perfil temporal: la tarea llamó a su herramienta sin ver la clave.

## 3 octogies nonies. Herramienta `documentos` en Code (F8-B263)

Code (sidecar principal, compartido con el Chat) recibe `documentos_crear` y `documentos_renderizar`, el MISMO servidor MCP y motor que Overdrive. Distinto de Overdrive en lo que importa: aquí la carpeta no la fija el token, la fija el proyecto abierto.

- **Canal.** `mcp.documentos` (remote) en la config inline del motor, con Bearer de 32 bytes del servidor de `main` en 127.0.0.1 (`Origin` → 403, `Host` exacto, cuerpo ≤ 1 MiB). Sin proxy: el motor corre en el equipo, sin sandbox propio. Cada arranque del motor pide token nuevo (la atadura de Code usa `folder: '<code>'`, así que el anterior deja de valer) y `stop()`, `killSync()` y la caída del proceso lo revocan. Si el MCP no arranca, el motor arranca igual sin la herramienta.
- **Dónde escribe.** `crear` y `renderizar` exigen `carpeta` (ruta absoluta). Se valida en CADA llamada: absoluta, `realpath`, directorio, y igual a o dentro de alguna de las carpetas abiertas en Code (`settings.recentFolders`, también con `realpath`; las que ya no existen se ignoran y la raíz del disco nunca vale). Un enlace que sale de un proyecto se rechaza; uno que entra, no. Con esa raíz rige lo de Overdrive: `writeNewFile` (nombre limpio, subcarpeta relativa ≤ 4 niveles sin enlaces, `O_EXCL|O_NOFOLLOW`, nunca sobrescribe). Con la atadura de Code, `'<code>'` nunca se usa como ruta. Los rechazos llevan texto fijo, sin rutas del equipo. Confinación en Code = «proyecto abierto en Code + permiso del modo», distinta de la de Overdrive (carpeta de la tarea).
- **Permiso.** Suelo en la config (`permission`): `documentos_crear: ask`, `documentos_renderizar: allow`. En cada sesión de Code, `documentos_crear` sigue a la regla `write *` del modo (Preguntar → pregunta; Aceptar ediciones, Automático y Todo sin preguntar → pasa; Plan → deniega) y `renderizar` pasa; van antes del bloque del modo. `documentos` NO está en `CODE_INTERNAL_MCP` (sería `allow` total): es un servidor de reglas fijas como `bgshell`, así que no genera regla general ni cambia la huella de la config. La tarjeta de permiso (y el aviso de Telegram) lo nombra («crear un documento…»).
- **Chat.** El agente `chat` conserva `'*': deny`: no puede usar la herramienta aunque viva en el mismo proceso.
- **Contenido = dato, recursos y revisión.** Igual que Overdrive (validadores del Chat con sus topes, sin red, 60 creaciones y 30 vistas por hora, 2 operaciones en toda la app, 120 s, 50 MB). Aquí la cuota (60/h) es UNA para todo Code, compartida entre sesiones.
- **Diagnóstico.** `documentsMcp.knownTokens()` ya se registra como secreto exacto en `ipc/diagnostics.ts`.
- **Residual / no verificado.** `recentFolders` es una aproximación a «proyectos abiertos» (puede incluir una carpeta que la persona ya cerró; el modo Preguntar sigue pidiendo permiso, y filtrar por sesiones vivas exigiría conocer el directorio de la sesión). ArtCraft corre fuera de cualquier sandbox con un JSON influido por el agente (igual que Overdrive). No se probó con una copia empaquetada ni con un modelo real; tampoco que `instructions` aplicado al sidecar principal sea inocuo para el Chat.

## 3 octogies decies. Cierre de R1 y R4 en los modos de Code (Lazunox 1.8.12, 2026-11-08)

**Actualización V27 ronda 2 (2026-11-14, decisión del dueño).** Código «Automático» y el modo automático de Overdrive aprueban por defecto los comandos de trabajo de su
carpeta. El motor conserva `bash * ask`; la app comprueba la orden completa antes de responder «una vez», sin guardar un «siempre».
Las tuberías de PowerShell, `ForEach-Object`, `xargs ls` y `find -exec ls` dejan de ser motivo de pregunta por su sintaxis. La misma
comprobación se aplica a los comandos de `bgshell_start`. Preguntan los patrones de borrado, rutas exteriores o sensibles (`.env*`,
`.git`, claves y credenciales), cambios del sistema y descarga seguida de ejecución. El proyecto se toma de la sesión y el directorio
de trabajo de la herramienta; `external_directory` y `lazunoxProtegido` conservan sus puertas. `bgshell_start` necesita un `cwd`
explícito para aprobarse solo: su directorio predeterminado real puede ser la carpeta de Chat. Una entrada ausente, incoherente o sin
ámbito comprobable conserva la tarjeta.

Esto sustituye la política de solo lectura de R1 **para Código Automático** y la lista de shell de solo lectura de Overdrive Auto: scripts, instaladores y hooks pueden ejecutar código
arbitrario. El filtro de patrones es heurístico: no aísla procesos ni garantiza el comportamiento interno de programas, alias,
ejecutables sustituidos o enlaces. «Solo explorar», Comparar y los demás modos conservan sus políticas. La prueba del camino de
permisos debe entregar los eventos reales de herramienta y permiso al store y comprobar la respuesta y la ausencia o presencia de tarjeta.

- **R1 (se cerró el camino `npm`; el riesgo NO está cerrado del todo):** «Automático» y «Comparar» ya no aprueban solos `npm test` ni `npm run`. Ejecutan código del proyecto (scripts, archivos de prueba, configuración) y «Automático» deja editarlo sin preguntar; preguntar solo por `package.json` no lo cierra. `PROJECT_COMMANDS` y `LEGACY_AUTO_ALLOW` se eliminaron: `isAutoApprovableCommand` solo aprueba la lista de solo lectura (solo con una LISTA BLANCA de caracteres ASCII (letras, números, espacio y `. _ / : = , @ % ^ ~ + -`; 1.8.12, RI4): nada de comillas (tampoco las tipográficas U+2018-201E que PowerShell recompone en `--ou‘’tput`), llaves, comodines del shell (`*`, `?`, `[`, `]`: `git log *` se expandiría a archivos con nombre de opción que la IA pudo crear), `!`, `#`, `\`, tabuladores, retornos de carro ni caracteres de control o de ancho completo; `^` solo detrás de letra o número (`HEAD^` sí, `^HEAD` no: comodín de zsh con `extendedglob` y escape de cmd); sin redirecciones ni, en `git`, `--out…` (git 2.54 rechaza `--ou=`/`--outp=`, pero bloquearlas es inocuo), `--ext…`, `--text…`, `-c`, `-C`, `-o`, `--git-dir`, `--work-tree`, `--exec-path`, `--config-env`, `--namespace`) y Comparar usa el mismo bloque, con todo en «preguntar». Un ARCHIVO llamado `.git` (no carpeta) y TODO `.opencode/` (plugins y herramientas que el motor carga y ejecuta, agentes, comandos) también preguntan al editarlos en «Editar sin preguntar» y «Automático»; Ajustes › Ayudantes y las habilidades aprendidas escriben en `.opencode/agents` y `.opencode/skills` desde el proceso principal con `fs`, no por la IA, y no se ven afectados. De los caracteres que se dejan pasar en la aprobación automática, `~` y `@` se aceptan (`HEAD~1`); `^` solo detrás de letra o número (`HEAD^` sí, `^HEAD` no) y `%` solo dentro de `--format=`, `--pretty=` o `--date=` (`--format=%h`); costo: `ls *.ts` pide tarjeta. Decisión D1 = (a). Quien quiera comodidad usa «Permitir siempre» en su carpeta.
- **`opencode.json` / `opencode.jsonc` preguntan al editar** en «Editar sin preguntar» y «Automático» (`EXEC_CONFIG_ASK`, como `GIT_CONFIG_ASK`): el motor los carga y pueden declarar un conector MCP con `command`.
- **R4: «Solo explorar» pregunta por `webfetch` y `websearch`** (antes `allow`). «Todo sin preguntar» no cambia.
- **Compatibilidad.** Una sesión que terminó con el bloque `auto` viejo deja de reconocerse como «Automático» (`approvalKindOf`) hasta el siguiente envío, que reenvía el bloque nuevo: salen tarjetas de más, no se aprueba nada de más. Los «Permitir siempre» ya guardados para `npm …` no se tocan (D2 = a; marcarlos en Ajustes queda para un paquete aparte).
- **Archivos:** `src/shared/permission-rules.ts` (+ prueba), textos `code.mode.auto.hint` y `code.mode.plan.hint`.
- **Pendiente para el motor / tanda siguiente (no se resuelve desde la app):** (1) un repositorio «desnudo» falso (`HEAD`, `config` con `core.fsmonitor`, `objects/`, `refs/`) más un `git status` aprobado solo ejecuta código: hace falta fijar `safe.bareRepository=explicit` y `GIT_CEILING_DIRECTORIES` en el entorno del bash del motor (desactivar solo `core.fsmonitor` NO basta: la configuración de un repositorio ajeno tiene más claves que ejecutan programas, como el diff externo o `textconv`; arreglo en lazunox.15); (2) `opencode.json` con otras mayúsculas (`OPENCODE.JSON`) llega al mismo archivo en APFS/NTFS y no casa con la regla; (3) `apply_patch` con «Move to» evalúa la ruta de origen, no la de destino; (4) alias de Windows (nombres cortos 8.3, punto o espacio final, flujos `::$DATA`); (5) Telegram no reaplica el bloque del modo al enviar (una sesión vieja de «Solo explorar» conserva la web permitida hasta el siguiente envío desde el escritorio). Fuera de alcance, de antes: `git show HEAD:.env`, `ls ~/.ssh`, `git diff --no-index`.
- **RI4 (1.8.12), lo que queda dicho con verdad:** (a) en Windows el comodín del motor NO distingue mayúsculas, así que el hueco de `OPENCODE.JSON` es de Mac (APFS); en Mac `.OPENCODE/plugin/x.ts` y `.GIT/config` también dan `allow` (pendiente del motor, protección de rutas sin distinguir mayúsculas en lazunox.15); (b) `git branch --list <patrón>` y `--list --no-list …` ya NO se aprueban solos; (c) `.opencode/plans/*.md` ahora pide tarjeta en «Editar sin preguntar» y «Automático» si lo escribe el agente Build; el flujo de plan de la app no se rompe, porque el agente `plan` usa el bloque «Solo explorar» (`effectiveModeFor`), que conserva el `allow` de `.opencode/plans/*.md`; (d) residuales aceptados o del motor: PowerShell `ls env:` y `ls //host/share` (lectura), los «Permitir siempre» ya guardados (D2) y Telegram.
- **RI5 (1.8.12):** (a) `%` solo se acepta dentro de un token `--format=`, `--pretty=` o `--date=`: con cmd.exe como shell, `%VAR%` y `%VAR:~n,m%` se expanden antes de que git vea el comando y podrían recomponer una opción prohibida partida. Este filtro REDUCE el riesgo, no lo impide: dentro del valor de `--format=`, `%VAR:~n,m%` aún puede reconstruir otra opción; con cmd.exe configurado a mano la aprobación automática no protege del todo. PowerShell (el shell por defecto del motor en Windows: pwsh, powershell, Git Bash, cmd) no lo hace. **Residual:** la app no sabe desde esta capa qué shell resolvió el motor; si alguien lo configura como cmd, además cmd busca `git.bat`/`ls.bat` en la carpeta actual antes que en el PATH y la aprobación automática no protege (con cmd, usar «Editar sin preguntar» o «Preguntar siempre»); (b) si el zsh de la persona tiene `setopt extendedglob`, `HEAD~1` se interpreta como patrón y el comando falla: es un problema de uso, no de seguridad; (c) `engineAllowReadOnly` ya no hace nada (Comparar usa el mismo bloque; quitar el parámetro exige tocar `src/main/compare/engine.ts`, fuera de este paquete); (d) `src/main/opencode/subagent-guard.auto-block.test.ts` comprueba que el guardián de subagentes (no modificado) sigue bloqueando `task(general)` y `task(explore)` con el bloque «Automático» nuevo como padre. Lecturas sin tarjeta aceptadas: `git diff -O<archivo>`, `ls` con rutas absolutas o `~otro`, `Get-ChildItem env:`/`HKLM:`, `git show HEAD:.env`, `--no-index`.
- **Residual más serio de la 1.8.12 (git «desnudo» falso):** una carpeta con `HEAD`, `config` (con `core.fsmonitor`), `objects/` y `refs/` creados sin tarjeta, más un `git status` aprobado solo, ejecuta código en «Automático» en proyectos sin `.git` o en una subcarpeta si el motor acepta `workdir`. NO está cerrado en esta versión de la app: el arreglo va en el motor lazunox.15 (git endurecido: `safe.bareRepository=explicit`, `GIT_CEILING_DIRECTORIES`).

## 3 octogies undecies. Ayudante `general` en Code (Lazunox 1.8.12, W-A3, decisión D5=A)

- **Qué se hizo:** el bloque `agent.general.permission` de `buildInlineConfig` (`src/main/opencode/config.ts`) hace que `general` declare «preguntar» en `edit`, `write`, `bash`, `webfetch`, `websearch`, `external_directory` y `read` de `.env` y `mcp:*`, y `task: deny`. El motor fusiona lo declarado al final, así que el guardián (`subagent-guard.ts`, sin tocar) deja pasar a `general` con un padre `build` en los cuatro modos, y cada acción de la hija sale como tarjeta de la SESIÓN HIJA. «Solo explorar» y el Chat siguen sin poder lanzarlo. Probado con el motor real (`PROBE_ONLY=olaA`, comprobación 1) y con el texto real del guardián (`subagent-guard.code-modes.test.ts`). Si el bloque tuviera un hueco, el guardián bloquearía (falla cerrado).
- **Residual 1 («Permitir siempre» de una tarjeta del ayudante; contención solo en la interfaz):** si un cliente responde «siempre» a una edición de la sesión hija, el motor guarda `edit *` para toda la carpeta (para la hija y el padre) y salta los `ask` de `opencode.json`/`opencode.jsonc` de W-A1 (verificado con el motor real; las rutas protegidas del motor, como `.git/*` y `.opencode/*`, siguen preguntando). Hoy lo contiene la app: `replyPermission` (`store.ts`) convierte «siempre» en «una vez» para las hijas, las tarjetas no ofrecen «siempre» a una hija y Telegram y el celular solo aceptan «una vez» (prueba: `store.subagent-siempre.test.ts`). **Límite pendiente:** una petición de una sesión que la app aún no conoce y sin conversación activa no cuenta como hija (`isChildRequest`, `child-sessions.ts`, fuera del alcance de W-A3) y ahí «siempre» llegaría tal cual; la prueba lo deja fijado como límite conocido. Arreglo para la Ola B: tratar como hija toda petición cuya sesión no sea una raíz conocida, y que el motor ignore «siempre» en sesiones con `parentID` y proteja `opencode.json(c)` en `rutas-protegidas.ts`.
- **Limitación 2 (funcional, falla cerrado): tras «Solo explorar» el ayudante no edita.** `session.update` AÑADE reglas y la hija hereda todos los `deny` de la sesión del padre; el bloque de «Solo explorar» deja `edit * deny` y `write * deny`, que sobreviven si la persona pasa luego a «Automático». El ayudante pasa el guardián pero sus ediciones se rechazan sin tarjeta y el padre recibe «completed» (verificado con el motor real). No abre libertad, pero contradice el flujo «explorar y luego implementar». **Recomendación:** en esa conversación, empezar una conversación nueva antes de usar ayudantes que editen; el arreglo (bloque plan con `ask` en vez de `deny` heredable, o reemplazar las reglas en lugar de añadirlas, o que el motor herede solo el último bloque) va en la Ola B porque toca `permission-rules.ts`/el motor.
- **Efecto de D5=A:** en «Editar sin preguntar», «Automático» y «Todo sin preguntar» el ayudante pregunta más que la conversación principal. `external_directory: ask` además tapa la lista blanca del motor para la hija (temporales, carpetas de skills): más tarjetas, nunca menos. Desde F8-B328, Code hereda el modo Automático de la raíz conocida del mismo proyecto y aplica su política habitual también a las hijas; las otras restricciones de D5=A se conservan.
- **Nota de proceso:** `src/main/opencode/subagent-guard.ts` no figura en `docs/zonas-intocables.json` (solo `src/main/tasks/opencode-config.ts`). Pendiente de registrarlo con su huella, fuera de W-A3.

## 3 octogies duodecies. Lo que trae la carpeta de un proyecto: diálogo de confianza (Lazunox 1.8.12, W-A2, 2026-11-08)

**R2 sigue ABIERTO.** El motor comparte un solo proceso entre Chat y Code y arranca los conectores `local` del proyecto apenas carga la carpeta, antes de que la IA use ninguna herramienta. Este paquete NO impide eso. Hace dos cosas desde la app: (1) lee los archivos de la carpeta ANTES de abrirla (salvo la carpeta que tiene el foco al arrancar, que el motor ya carga antes de su escaneo; ver abajo) y le muestra a la persona lo que trae; (2) hace que las herramientas de los conectores de la carpeta pregunten al usarse. Cerrar R2 del todo (no cargar nada hasta aprobarlo, por carpeta) exige cambiar el motor y queda para la Ola B.

- **Qué cubre.**
  - `scanProjectConfig` (`src/main/code/project-scan.ts`, canal `project:scan`, clase «X» para el celular): solo lectura de disco, sin motor. Recorre las carpetas como el motor (hasta la raíz del repositorio; sin git, hasta la raíz del disco). Lee `opencode.json(c)`, `.opencode/` (complementos, herramientas, ayudantes, comandos, `package.json`) y `.claude/agents`, y toma los tamaños de `AGENTS.md`/`CLAUDE.md`. Lo trata como datos no confiables: topes de tamaño y cantidad, plazo duro (2,8 s en main, 3,5 s en la interfaz), sin enlaces simbólicos que salgan de la carpeta, solo archivos regulares, nombres saneados, y del conector solo se muestra el programa o el host.
  - El motor sustituye `{env:X}` y `{file:…}` en el texto crudo con SU entorno, que no es el de esta app. Por eso el escáner trata cualquier `{env:}` o `{file:}` como dinámico: deja el archivo incompleto (regla de respaldo `*_*`), mete su texto crudo en la huella y nunca lee ni muestra el valor de una variable (los `{env:}` se vuelven vacíos solo para localizar `mcp`). Lo que no se pudo revisar se informa, nunca se ignora.
  - Reglas de sesión: una regla `ask` por cada conector de la carpeta (clave `<servidor>_*`, la del motor), delante del bloque del modo; también en «Todo sin preguntar» (D4). Una carpeta sin escanear en esta ejecución, o con la lista incompleta, usa `*_*: ask` como respaldo.
  - Confianza con huella: una carpeta de confianza se vuelve a escanear al abrirla desde el selector o «Abrir carpeta», al restaurar al arrancar las que NO tienen el foco y al darles el foco desde la barra; solo repregunta si hay algo riesgoso nuevo, y las re-preguntas salen una a una (en cola). Cancelar la re-pregunta quita la confianza, cierra la carpeta y no suelta las reglas. Una carpeta que espera su verificación no recibe el foco desde otra ruta.
- **Qué NO cubre (residuales aceptados, a cerrar con el motor en la Ola B).**
  - El motor arranca el conector al cargar la carpeta; ver arriba.
  - Sitios que abren carpetas sin pasar por el diálogo ni el escaneo (main no puede comprobar la confianza: vive en el almacenamiento del renderer): Tareas/Overdrive (`src/renderer/src/features/tasks/impl/actions.ts`, con su propia confianza), Telegram (`src/main/ipc/telegram-handlers.ts:60-67`), el proxy del celular (`src/main/remote/whitelist.ts:122-128`), las Rutinas (`src/main/scheduler/service.ts:855-915`) y Comparar (`src/main/compare/`). Estas sesiones tampoco llevan las reglas de proyecto; los subagentes tampoco las heredan.
  - **La carpeta que tiene el foco al arrancar** (se lee del almacenamiento local antes de que corra su escaneo) se carga en el motor —comandos, sesiones, permisos, estado— ANTES de que termine su escaneo o su re-pregunta, y también si no es de confianza. La re-pregunta por huella llega entonces cuando el motor ya cargó la carpeta: reabrir tras un `git pull` que trajo un conector no lo frena. Es un mecanismo que ya existía; W-A2 no lo cambia. Las reglas `ask` sí valen desde el primer mensaje.
  - **Desfase entre el escaneo y la carga:** si el `opencode.json` cambia entre el escaneo y la carga del motor, un conector nuevo puede quedar sin su regla `ask` (salvo que la lista ya fuera incompleta).
  - La búsqueda global ahora abre carpetas no abiertas por `openProjectTrusted` (diálogo y escaneo). Siguen sin diálogo las vías de la lista anterior (Tareas/Overdrive, Telegram, proxy del celular, Rutinas, Comparar).
  - La confianza «Sin preguntar en Code» es por nombre: un conector de confianza que no es de la app ni global (por ejemplo uno externo que la persona marcó desde otro proyecto) se hereda por nombre en otra carpeta.
  - En «Todo sin preguntar» los recursos del conector (`read mcp:<servidor>:*`) pasan sin preguntar.
  - La regla de respaldo `*_*` no se quita de una sesión ya creada con ella; en Windows una ruta de red `\\servidor\recurso` la rechaza la validación del canal, así que ahí todo conector pregunta siempre.
  - Solo se muestra el programa del conector (`npx` o `sh` ocultan el paquete o el guion). El contenido detrás de enlaces simbólicos o de `{file:…}` no entra en la huella. Un `.git` falso en una subcarpeta puede hacer que el escáner y el motor no se detengan en el mismo lugar.
  - En carpetas lentas (red) el escaneo puede vencer el plazo: la carpeta se abre con las reglas en «todo pregunta» y la re-pregunta puede volver a salir en cada apertura, porque el elemento «no revisado» cambia según dónde se cortó.
  - Además de conectores, el escaneo también lista formateadores, servidores de lenguaje, el intérprete de comandos y proveedores con dirección propia, pero las reglas de sesión solo cubren conectores.
  - Botón «Confiar» del diálogo: el estado «armado» (700 ms) se guarda por ruta y no se borra al cerrar el diálogo; si la persona reabre la misma carpeta, «Confiar» puede estar habilitado enseguida. Además el retardo cuenta desde que aparece el diálogo y no desde que termina el escaneo (el foco inicial queda en «Cancelar», así que con teclado no hay riesgo). Baja severidad; mejora para la Ola B.
- **Archivos:** `src/main/code/project-scan.ts`, `src/main/ipc/code-handlers.ts`, `src/shared/ipc-code.ts`, `src/renderer/src/features/code/impl/{trust.ts,permission-rules.ts,store.ts,ProjectPicker.tsx}`.

## 3 octogies terdecies. Ajustes y entorno del motor: huella de ganchos, política del administrador, búsqueda web y sugerencia (Lazunox 1.8.12, W-A4)

**Qué cambia.** Cuatro variables nuevas llegan al motor principal (Chat y Code). Las cuatro las entiende ya el motor lazunox.14 (no hace falta lazunox.15); con una variable que el motor no conociera, el efecto sería ninguno.

- **Huella de los ganchos (`LAZUNOX_HOOKS_SHA256`).** La app guarda en `Settings.userHooksSha256` el sha256 de los BYTES que escribe en `userData/hooks/hooks.json` (`writeHooks`, `user-hooks-store.ts`). Con los ganchos encendidos pasa al motor el archivo Y la huella, siempre juntos, y la huella solo si tiene forma exacta (64 hexadecimales); **sin huella válida no pasa tampoco el archivo** (falla cerrado). El motor calcula el sha256 de lo que lee y, si no coincide, no ejecuta ningún gancho (comprobado con el motor real: `PROBE_ONLY=olaA`, comprobación 8). Editar `hooks.json` a mano o con otro programa deja de ejecutar los ganchos y Ajustes lo dice («Los ganchos no se están ejecutando»). Cambiar la huella reinicia el motor (solo si no hay turnos); mientras llega el reinicio, un archivo recién guardado tampoco corre (su huella aún no está en el motor): falla cerrado, no abierto. Los servidores de Control total de Overdrive reciben el archivo y la huella al arrancar (`onlyUserHooksEnv` exige las dos); el sandbox de Overdrive, nada.
- **Quién escribe la huella.** Solo main: `writeHooks` al guardar desde la pantalla y la migración de abajo. `settings:set` NO acepta `userHooksSha256` ni `userHooksReview` (esquema estricto): el renderer no puede «aprobar» un archivo sin pasar por la app. Ambos, y los dos interruptores nuevos, son clase «X» para el celular.
- **Migración (decisión D11 = a).** Un `settings.json` anterior con los ganchos ya activos y sin la clave `userHooksSha256` toma, UNA vez y al primer arranque, la huella del archivo de ese día (`hooksTrustFromDisk`, `store.ts`) y enciende `userHooksReview`, que Ajustes muestra como «Revisa tus ganchos» hasta que la persona guarde. Se persiste de inmediato (JSON crudo más las dos claves, sin tocar el resto). No se aprueba: un archivo ausente, un enlace simbólico (ni el archivo ni la carpeta `hooks`), uno fuera de `userData/hooks/` una vez resueltos los enlaces, ni uno de más de 64 KB. Con los ganchos apagados no se aprueba nada: al encenderlos hay que guardar desde la pantalla.
- **Política de empresa del motor (`LAZUNOX_POLICY_FILE`, decisión D12).** Solo la ruta de ADMINISTRADOR, nunca un archivo que escriba la app: Mac `/Library/Application Support/Lazunox/motor-policy.json`, Windows `%ProgramData%\Lazunox\motor-policy.json` (junto a `managed.json` de Tareas). Ausente = sin política y la variable no se pasa; cualquier cosa en esa ruta (archivo, carpeta, enlace roto) o un error al mirarla hace que la app pase la variable y el motor decida: ilegible, carpeta o formato inválido = política ROTA = el motor deniega proveedores, conectores, herramientas, habilidades y agentes (falla cerrado). Un enlace roto NO es «rota»: el motor (`politica.ts`, `statSync` con `ENOENT`) lo trata como «sin política». La app no la escribe, no la lee ni la valida. Comprobado con el motor real: `deny.mcp:["prueba"]` impide arrancar el conector de una carpeta (el mismo escenario sin política lo arranca). Solo desarrollo (`!app.isPackaged`): `LAZUNOX_MOTOR_POLICY` (ruta absoluta) sustituye la ruta para probar sin ser administrador; la app empaquetada la ignora. El motor solo lee `LAZUNOX_POLICY_FILE` del entorno que le da la app (`minimalEnv` no hereda variables de la terminal), así que `LAZUNOX_POLITICAS=0` de la persona no apaga la política. Aparecer o desaparecer el archivo con la app abierta reinicia el motor la próxima vez que se evalúe el entorno (cualquier cambio de Ajustes o `recheck`), no al instante.
- **Búsqueda web con cualquier IA (`OPENCODE_ENABLE_EXA=1`, decisión D7).** Apagada por defecto; interruptor en Ajustes › Funciones experimentales con el aviso «las búsquedas se envían a Exa, un buscador externo». Con la bandera, las personas de OpenCode/OpenCode Go pasan de repartir Exa/Parallel a solo Exa.
- **Sugerencia en las tarjetas (`LAZUNOX_SUGERENCIA_PERMISOS=1`).** Apagada por defecto; nunca aprueba, retrasa cada tarjeta hasta unos segundos y usa el modelo pequeño que elija el motor (puede tener costo). La interfaz que la pinta es W-A7 (ya integrado). El modelo pequeño (del mismo proveedor de la sesión) recibe también el último pedido de la persona, además de la acción por aprobar, y el motor lo consulta aunque W-A7 oculte la sugerencia en ciertos casos: el costo y el envío de ese texto al proveedor ocurren igual.

**Lo que esto NO cubre (residuales).**

- **La huella no es un límite frente a quien puede escribir en `userData`.** Un proceso que escriba `hooks.json` y también `settings.json` (un agente con permiso de escribir ahí en «Todo sin preguntar», o Control total de Overdrive) puede fijar su propia huella; el nuevo valor se toma en el siguiente arranque de la app. Protege contra ediciones que no pasan por la app (a mano, otro programa, un script), no contra la propia persona ni contra un agente con ese permiso. Los ganchos siguen sin ser un límite de seguridad frente a quien los escribe.
- **D11 confía en el archivo de ese día.** Quien hubiera cambiado `hooks.json` antes de actualizar queda aprobado una vez; por eso el aviso «Revisa tus ganchos».
- **La política del administrador no llega a Overdrive** (ni al sandbox ni a Control total) en la 1.8.12: Tareas tiene su propio `managed.json`. En Windows, una carpeta `%ProgramData%\Lazunox` que no exista puede crearla un usuario normal y escribir ahí un `motor-policy.json`: solo puede RESTRINGIR (la política solo tiene listas `deny`; una rota deniega todo), nunca ampliar permisos, pero puede dejar el motor sin proveedores. No se valida el dueño del archivo.
- **La política no impide que el agente la lea**, ni oculta el entorno: `LAZUNOX_HOOKS_FILE`, la huella, la ruta de la política y las banderas son visibles al shell del agente (no son secretos; ver `hidden-env.ts`).
- **Búsqueda web.** Las condiciones de uso del servicio de Exa sin clave para una app comercial NO se han verificado. En el Chat la herramienta `websearch` está permitida sin tarjeta (`config.ts`, agente `chat`), así que con el interruptor encendido un texto malicioso que el modelo lea podría hacerle enviar datos de la conversación en una búsqueda a Exa; en Code depende del modo de permisos (pregunta salvo en «Todo sin preguntar»). Overdrive no recibe la bandera.
- **Carpeta de administrador en Windows.** Quien cree antes `%ProgramData%\Lazunox` queda como dueño de la carpeta y puede borrar después el archivo del administrador (ausente = sin política). Mitigación, a cargo de quien despliegue: crear la carpeta y quitar la herencia sobre la CARPETA, no solo sobre el archivo (`icacls "%ProgramData%\Lazunox" /inheritance:r` y conceder escritura solo a Administradores y SYSTEM).
- **La ruta de Windows depende de la variable `ProgramData` del proceso** (un `setx` de usuario podría redirigirla; sin ruta absoluta válida se usa `C:\ProgramData`). Tareas (`managed.json`) tiene la misma debilidad desde antes; no se cambió aquí porque resolver la carpeta de forma fija rompería equipos con otra unidad y tocaría `tasks/policy.ts`.
- **La política tampoco frena a quien escribe en `userData`** (por ejemplo `opencodeBin`, que elige el binario del motor): quien controla el binario controla la política.
- **TOCTOU en la migración D11** (`lstat` y luego lectura): solo lo aprovecha quien ya escribe en `userData`.
- **La huella y el aviso de revisión viajan al celular** por `settings:changed`: no son secretos (el sha256 de un archivo que el celular no puede leer ni escribir) y el celular no puede escribirlos (clase X).
- **Migración con disco que falla:** si no se puede guardar la huella migrada, queda `null` en memoria (los ganchos no corren) en vez de volver a confiar en el archivo del siguiente arranque.
- **Orden no atómico al guardar:** se escribe el archivo y luego se guarda la huella. Si lo segundo falla se devuelve `writeFailed` con el archivo ya cambiado: los ganchos no corren hasta que se guarde de nuevo (falla cerrado).
- **Lo que no se probó:** esta capa se probó con el motor lazunox.14 real (huella y política) y con pruebas de unidad; la pantalla y el reinicio con la app armada, en Mac y en Windows, quedan para los pasos M6, M7 y M8 del plan de cierre.
- **Archivos:** `src/shared/engine-lastmile-env.ts`, `src/main/opencode/engine-lastmile.ts`, `src/shared/user-hooks.ts` (`userHooksEnvFor`, `onlyUserHooksEnv`), `src/main/opencode/user-hooks-store.ts`, `src/main/store.ts`, `src/main/opencode/{server.ts,engine-flags-restart.ts}`, `src/main/ipc/schemas.ts`, `src/main/remote/policy.ts`, `src/renderer/src/features/settings/impl/EngineExperimentsSection.tsx`.

## 3 octogies quaterdecies. `general` con conectores de la carpeta (Lazunox 1.8.12, arreglo del «Fallo 2» de las pruebas en Mac)

- **Causa.** W-A2 pone `<conector>_*: ask` en la SESIÓN del padre (`projectAskRules`, `permission-rules.ts` del renderer) y el motor solo hace heredar a la hija los `deny` de esa sesión. La config inline (W-A3, `config.ts`, `agent.general`) es del proceso y no conoce los conectores de cada carpeta, así que `general` quedaba con el `'*': allow` del motor en `conector-nuevo_*` y el guardián (`subagent-guard.ts`, sin tocar) lo bloqueaba con razón («padre: ask, subagente: allow»). Sin conectores en la carpeta no había nada que heredar y funcionaba.
- **Arreglo (solo `config.ts`; el guardián no se tocó).** `general` declara `'*': 'ask'` y re-afirma enseguida lo que el motor le daba: `allow` de explorar (`glob`, `grep`, `list`, `lsp`, `skill`, `todowrite`, `execute`), `deny` de `question`, `plan_enter` y `plan_exit`, `ask` de `doom_loop`. Todo lo demás (conectores, `bgshell_*`, `documentos_*`, herramientas nuevas) pregunta. Al FINAL re-afirma TODOS los `deny` del bloque `permission` de la app (con o sin guion bajo, comodines, alias `"<clave> *"` y mapas por patrón: `denyRules`), de modo que el `ask` nunca tapa un `deny` que la app conoce. Solo añade «preguntar»; sin excepciones por nombre.
- **Por qué `'*'` y no `'*_*'` ni nombres de conector (corrección tras la revisión independiente, H1).** Primera versión: `'*_*': 'ask'` y re-afirmar solo los `deny` con guion bajo. Con el motor real se reprodujo que un `deny` con comodín sin guion bajo (`*start*`, `*delete*`) pasaba a «preguntar» en la hija (con «una vez» se habría ejecutado algo prohibido) y el guardián no lo veía, porque compara las claves ESCRITAS y no los nombres reales de herramienta. Con `'*': ask`, cualquier regla estricta del padre que `general` no repita hace que el guardián BLOQUEE (falla cerrado). Generar un `ask` por nombre de conector no es posible desde aquí: la config inline es del proceso y los conectores de cada carpeta solo los conoce el renderer (W-A2); `'*'` es la única red que no depende de conocerlos.
- **Probado.** Unidad (`subagent-guard.code-modes.test.ts`, `config.test.ts`) y motor real (`PROBE_ONLY=olaA`, «Todo OK (25)»): `1b` carpeta con un conector real, en los cuatro modos `general` pasa el guardián y la herramienta del conector pregunta en la sesión HIJA; «Solo explorar» sigue bloqueando; `1c` con `*start*: deny` sobre un conector de confianza la hija NO obtiene `prueba_start` ni puede pedirla (falla con la primera versión, pasa ahora); `1c (proyecto)` con el `deny` solo en el `opencode.json` del proyecto el guardián bloquea a `general`.
- **Residuales (todos fallan cerrado salvo el último, que es de W-A2).**
  1. Un `deny` que solo esté en el `opencode.json` del PROYECTO (la app no lo conoce) no se re-afirma: el guardián bloquea a `general` («usa lazunox-helper»). Hoy la persona solo ve un icono de error. Comprobado con el motor real.
  2. Un `deny` con guion bajo desconocido hace lo mismo.
  3. Si el proyecto fija un `deny` propio sobre `glob`, `grep`, `list`, `lsp`, `skill`, `todowrite` o `execute`, el `allow` re-afirmado de `general` lo tapa y el guardián bloquea (falla cerrado; antes la hija lo heredaba).
  4. `general` pregunta también en conectores marcados «Sin preguntar en Code», `bgshell_*`, `documentos_*` y herramientas del motor no listadas (más tarjetas, nunca menos). Una versión nueva del motor con otro permiso interno que `general` deba conservar en `allow` quedaría en «preguntar» (más estricto).
  5. **Hallazgo de W-A2, NO arreglado aquí (confirmado con el motor real, `olaA 1d`):** en el PADRE, la regla de sesión `<conector>_*: ask` va después de los permisos de la config y TAPA un `deny` de la config para esa herramienta: con `prueba_start: deny` en la config y `prueba_*: ask` en la sesión, el padre la recibe y pregunta (con «una vez» se ejecuta). Afecta a conectores de la carpeta que ya tengan un `deny` en la config global o en el archivo de conectores. Decisión pendiente de Ben.
- **No se probó:** la app empaquetada ni Windows; la pantalla con una tarjeta real del ayudante.

## 3 octogies quinquies decies. Un `ask` de conector ya no tapa lo que la config niega en el padre (Lazunox 1.8.12, arreglo de W-A2)

- **Qué pasaba.** Las reglas `<conector>_*: ask` que W-A2 pone en la SESIÓN del padre (`projectAskRules`) van después de los permisos de la config y en el motor gana la última regla que coincide: un `deny` de la config (global, archivo de conectores de la app, `opencode.json` de la carpeta o `agent.build|plan.permission`) sobre una herramienta de conector quedaba en «preguntar» y con «una vez» se ejecutaba lo prohibido. Regresión de 1.8.12 (antes de W-A2 el `deny` mandaba).
- **Arreglo, versión final (falla cerrado; sin imitar al motor).** Tras dos rondas de revisión se descartó imitar desde la app la fusión de configs del motor (por clave, «gana la última»; el escáner además recorre las carpetas al revés): re-emitir `allow`/`ask` posteriores a un `deny` podía TAPAR un `deny` que el motor sí aplicaba (hallazgo N1, reproducido con el motor real). Regla final: las reglas de sesión llevan primero los `ask` de conector (y lo de siempre) y AL FINAL **todos los `deny` de todas las fuentes** (config global del usuario, archivo de conectores de la app, `opencode.json` de la carpeta y de las carpetas superiores incluido `.opencode/opencode.json`, y `agent.<agente>.permission`), tal cual: con la clave `*`, `permission: "deny"` normalizado a `*: deny`, mapas por patrón, comodines y alias. No se re-emite ningún `allow`/`ask`. Cualquier `deny` presente en cualquier fuente gana sobre todo lo demás **en lo que estas reglas de sesión controlan (herramientas de conectores y las propias de la app)**. NO vale para las herramientas que controla el bloque del modo de Code (bash, editar, leer, web, carpetas externas, task): ahí un `deny` de la config (p. ej. `bash: deny` en la config global) con «Todo sin preguntar» no se respeta, con y sin este arreglo (hallazgo O1 de la revisión; comportamiento anterior a la 1.8.12, no tratado aquí). Código: `configRulesOf` y `sessionConfigRules` (`src/shared/permission-rules.ts`), `project:scan` (main: global+app en cada llamada, carpeta por escaneo), `projectAskRules`/`rulesetFor` (renderer). Agente `build` → solo `agent.build`; `plan` → solo `agent.plan`; cualquier otro agente propio → ambos (más estricto). Sin ningún `deny` las reglas de sesión son idénticas a las de antes.
- **Consecuencias aceptadas (más estrictas que el motor, nunca más laxas; para que el usuario las sepa).** (1) «Negar todo menos X» (`prueba_*: deny` + `prueba_start: allow`) y todo caso en que el motor respetaría un `allow` posterior o de otra fuente pasa a negar también X. (2) Un `deny` amplio del usuario (`*: deny`, `*_*: deny`, `*start*`) apaga también, en Code, lo que la config inline de la app abre: el navegador integrado, la computadora y los conectores marcados «Sin preguntar en Code» (con el motor, `browser_start` antes se ejecutaba y ahora ni se ofrece; hallazgo N2). Es lo que el usuario pidió con ese `deny`; la config inline de la app no lleva `deny` propios (solo alias de los de la config global y del archivo de la app, ya contados).
- **Herramientas propias de la app (`bgshell_*`, `documentos_*`).** En release/1.8.12 sus reglas de sesión (después de la config) volvían a abrirlas aunque un `deny` amplio del usuario las alcanzara; se mantiene idéntico: `rulesetFor` repite esas reglas DESPUÉS de los `deny` y, donde los `ask` de conector las cubrían (carpeta sin enumerar o que redefine `bgshell`/`documentos`), repite su `ask`. Un `deny` específico (`bgshell_start: deny`) sigue siendo reabierto por la app como antes (comportamiento anterior, no cambiado aquí).
- **Frescura y rendimiento.** Antes de crear o actualizar una sesión Code relee las reglas globales y de la app (`project:scan` con `rulesOnly`, solo disco, plazo de 1,5 s); en main se guardan en una caché corta que solo se invalida si cambia el tamaño o la fecha de algún archivo, y un archivo global de más de 1 MB se ignora. Si la lectura falla o vence, queda lo último que se supo. Las de la carpeta se leen al escanearla/abrirla.
- **Probado.** Unidad (shared, escáner con carpeta + carpeta superior, lector global+app con caché y tope, renderer) y motor real (`PROBE_ONLY=olaA`) en «Preguntar siempre» y «Todo sin preguntar»: `prueba_start: deny`, `*start*: deny`, `"*": "deny"`, `permission: "deny"`, `agent.build.permission`, «negar todo menos» (X también denegada), fuentes contradictorias (N1: fallaba con la versión anterior), `*: deny` del usuario sobre un conector de confianza de la app (N2: queda denegado, documentado arriba), `*start*`/`*_*` del usuario sin denegar `bgshell_start`, y el control sin `deny` (sigue preguntando una vez).
- **Residuales.** (1) **[Cerrado al integrar la sección «3 octogies sexies decies»: la carpeta restaurada ya no recibe el foco hasta decidir la confianza.]** **Ventana de arranque (M4):** con la carpeta en foco al arrancar, un mensaje enviado mientras corre su primer escaneo (≈3,5 s) crea la sesión con `*_*: ask` y sin las reglas de la carpeta (las globales sí, se leen aparte); se corrige al terminar el escaneo y reenviarse las reglas. Se cierra al integrar `olaa/fix-confianza-reabrir`. (2) No se ven los `deny` con `{env:}`/`{file:}`, los de archivos que el motor lee y el escáner no (variables de entorno de configuración del motor), ni los de `agent.<otro agente>` puestos solo para un agente distinto de build/plan. La política del administrador (`deny.mcp`) impide ARRANCAR el conector y no depende de esto. (3) Si la lectura de las reglas globales vence o falla, un `deny` nuevo hecho en Ajustes con la app abierta tarda hasta la próxima lectura. (4) Cada actualización de sesión AÑADE un bloque de reglas en el motor (hasta ≈400 `deny` con los topes). (5) Mayúsculas/Windows no probados; nada se midió con la app empaquetada.

## 3 octogies sexies decies. Carpeta restaurada al abrir la app: confianza ANTES del foco (Lazunox 1.8.12, W-FIX)

**Fallo probado en la app real (informe de pruebas Mac 1.8.12, «Fallo 1») y lo que se comprobó con el motor real.** Con la app cerrada y vuelta a abrir, la carpeta que tenía el foco se restauraba como `directory` de inmediato; el compositor (`command.list`) y los paneles pedían al motor con ella antes del escaneo. Medido con el motor real (revisión independiente): CUALQUIER petición con `?directory=` carga los **complementos de código** de la carpeta (`.opencode/plugin/*.js`, código arbitrario); los **conectores** solo arrancan con `command.list` y `GET /mcp`. Por eso la regla es: ninguna petición al motor con una carpeta antes de que pase la confianza (no basta evitar `command.list`).

- **Qué cambia (solo la app).**
  - La carpeta restaurada NO es el foco al arrancar: queda en `restoredFocus` (store) con `directory = null`, visible en la barra lateral (escritorio). `restoreFocusedProject` (`trust.ts`, la llama `CodeWorkspace` al tener cliente; una sola espera aunque el cliente se reconecte) la pasa por `openProjectTrusted`, el mismo escaneo y la misma comparación con lo aprobado; solo entonces `openProject` le da el foco. Cancelar la cierra.
  - Mientras `restoredFocus` está pendiente, Code muestra «Revisando la carpeta antes de abrirla…» (con el diálogo encima y un botón «Elegir otra carpeta»), NO el selector de recientes.
  - El selector de recientes (`useProjectMeta`, `ProjectPicker.tsx`) ya no pide sesiones al motor por cada reciente: solo por carpetas verificadas en esta ejecución (`isFolderVerified`); el resto se muestra con lo que da git (local). Antes lo hacía por hasta 12 recientes, también sin confianza, cada vez que se veía el selector (esto era anterior a este cambio).
  - **Falla cerrado.** Una carpeta de confianza cuyo escaneo falla, vence el plazo (3,5 s) o sale incompleto y distinto de lo aprobado ya NO se abre sola ni se guarda en silencio: sale el diálogo «No pudimos revisar esta carpeta» (Cancelar la cierra y le quita la confianza). Sin escáner en la superficie (no hay API nativa) se sigue como antes. Carpeta confiada, escaneo completo y sin novedades: abre sin diálogo.
- **Pruebas.** `trust.restore-focus.test.ts`, `trust.flow.test.ts` (escaneo fallido, vencido e incompleto) y `CodeWorkspace.restore.render.test.tsx` (monta `CodeWorkspace` con un motor falso que anota cada llamada con carpeta: cero antes y después de Cancelar; el selector no pide sesiones). Las de render fallan con el primer arreglo (a0d53d40).
- **Qué NO cubre (honesto).**
  - Con Confiar o sin novedades, conectores y complementos arrancan como antes: el motor los carga al abrir la carpeta. R2 sigue abierto hasta la Ola B.
  - No se probó la app armada ni se lanzó el motor real contra la app con este cambio: lo probado es lo que la app ENVÍA (motor falso) y el comportamiento del motor medido aparte.
  - Revisadas sin hallar llamada al motor con carpetas sin confianza: atajos, buscador (`open-hit` pasa por `focusProject`, que verifica), notificaciones (solo estado del store). La barra lateral SÍ podía: el «+» (nueva sesión) y «buscar» de un grupo sin foco ejecutaban su acción aunque `focusProject` no diera el foco (carpeta restaurada en revisión, o abierta sin confianza con el diálogo en pantalla; el «+» creaba la sesión y el motor cargaba la carpeta). Ahora `focusThen` y el clic en una sesión de otro grupo solo actúan si la carpeta quedó de verdad con el foco; las acciones de la barra no llaman al motor con carpetas sin foco ni confianza. Siguen fuera, como antes: Tareas/Overdrive, Telegram, proxy del celular, Rutinas y Comparar; y el modo Chat (carpeta propia).
  - Si la persona enfoca otra carpeta mientras el diálogo del arranque sigue abierto, al aceptarlo la restaurada toma el foco.
  - La sonda de acceso (`opencode debug file list --pure`) no se revisó; ahora corre después de la decisión.
  - Si la revisión tarda (red), la pantalla dice «Revisando…» hasta 3,5 s; no se midió en carpetas de red reales.
- **Archivos:** `src/renderer/src/features/code/impl/{store.ts,trust.ts,CodeWorkspace.tsx,ProjectPicker.tsx,SessionList.tsx}`, `src/shared/i18n/{es,en}/code.ts` y las pruebas citadas.

## 3 octogies octies decies. R4 residual: tras «Solo explorar» el ayudante no edita (Lazunox 1.8.12, W-FIX restos de las pruebas)

- **NO está arreglado el fondo; se hizo visible el motivo.** Reproducido en Mac y Windows y entendido con el motor real (lazunox.15): `session.update` AÑADE el bloque de reglas, no reemplaza; la sesión de una conversación que pasó por «Solo explorar» queda con `edit * deny`, `write * deny` y `task general deny` y, DESPUÉS, el bloque del modo nuevo. En la sesión PRINCIPAL gana la última regla que coincide, así que el modo nuevo manda. Pero la sesión HIJA (ayudante) hereda TODOS los `deny` de la madre sin el `allow` de después (el guardián de subagentes ya lo documenta): `edit`/`write` quedan en `deny` para el ayudante. Es la misma «Limitación 2» de la sección «3 octogies undecies».
- **Por qué no se arregló desde la app.** (a) No hay forma de quitar reglas de una sesión (verificado con el motor real: dos `PATCH` seguidos las acumulan). (b) Cambiar el bloque de «Solo explorar» de `deny` a `ask` para que no se herede dejaría de proteger al agente `plan` frente a una config que lo afloje (las reglas de sesión van DESPUÉS de las del agente justamente para eso): sería más permisivo que hoy en «Solo explorar». (c) Crear una conversación nueva sola al cambiar de modo pierde el hilo. Arreglarlo bien exige que el motor reemplace las reglas de la sesión o que la hija herede solo el último bloque: queda para el motor (lazunox.16 / Ola B). No se cambió ninguna regla: lo que da cada modo es idéntico y los `deny` de config, app y proyecto siguen ganando.
- **Lo que sí se hizo.** `hasStalePlanBlock` (`src/shared/permission-rules.ts`) reconoce una sesión que lleva el bloque de «Solo explorar» más atrás sin terminar con él, y `StalePlanNotice` (`src/renderer/src/features/code/impl/StalePlanNotice.tsx`, montada en `CodeWorkspace.tsx` sobre el compositor) muestra: «Esta conversación pasó por «Solo explorar»: aunque cambies de modo, los ayudantes no podrán editar archivos aquí y se bloquearán sin tarjeta. Abre una conversación nueva para usarlos.» (clave `code.mode.stalePlan`). No aparece en «Solo explorar» ni en conversaciones que nunca pasaron por él. Es solo un aviso: no cambia ningún permiso. No cubre la tarjeta del propio ayudante bloqueado (sigue el icono rojo sin explicación).
- **Pruebas.** Unidad: `permission-rules.test.ts` (`hasStalePlanBlock`), `StalePlanNotice.render.test.tsx`. Motor real: comprobación `olaA 1e (R4)` de `scripts/engine-probe/checks-olaA.mjs` (plan → Automático en la misma sesión: el ayudante NO escribe `x.txt`); está escrita para que, cuando el motor arregle esto, falle y se dé la vuelta. Sin motor real: la pantalla en una app empaquetada, Telegram (el aviso no existe allí) y el celular (la misma clave está en el núcleo de la PWA, pero no se vio en un teléfono).

## 3 octogies septies decies. El motor ya no carga carpetas recientes al comprobar si está ocioso (Lazunox 1.8.12, W-FIX reinicio)

**Fallo (prueba en Windows, desde 1.8.11).** Al cambiar Ajustes que reinician el motor, `fetchSessionsIdle` (`engine-flags-restart.ts`) pedía `GET /session/status?directory=<dir>` por cada carpeta de `recentFolders` y por cada carpeta descubierta con `/experimental/session`, para no reiniciar a mitad de un turno. Cualquier petición del motor con `directory=` carga esa carpeta (complementos de código con cualquier petición; conectores con `command.list` y `GET /mcp`), así que carpetas recientes que la persona nunca abrió o aprobó ejecutaban su código. Comprobado con el motor real (`scripts/engine-probe/probe-reinicio.mjs`, `npx vite-node --config vitest.config.ts …`): `GET /experimental/session` SIN `directory` lista las sesiones guardadas y NO carga nada; `GET /session/status?directory=…` sí carga el complemento.

- **Qué cambia (solo la app).**
  - `main` solo pregunta el estado a `chatDirectory` y a las carpetas de Code ABIERTAS con confianza vigente y verificada en esta ejecución. Esa lista (`src/main/code/live-folders.ts`) la informa el renderer, que es quien guarda la confianza, por el canal nuevo `project:setLive` (clase «X» para el celular; la manda `syncLiveFolders` en `trust.ts` cuando cambian las carpetas abiertas o su verificación). Vacía al arrancar: falla cerrado.
  - Las carpetas que el motor conoce por sus sesiones pero que no están en esa lista NUNCA se consultan. **Compromiso:** si una de ellas tiene actividad de hace menos de 2 minutos (`RECENT_WORK_MS`, de `time.updated` de la lista global, que no carga nada), el reinicio se aplaza (se reintenta); si no, se considera ociosa. Un turno de una de esas carpetas que lleve más de 2 minutos sin escribir nada (un comando largo) no se ve y un reinicio podría interrumpirlo; la alternativa era cargar carpetas sin confianza. Las carpetas abiertas con confianza y el Chat se miran con su estado real.
  - Telegram (`sessionDirs`) lista ahora solo las carpetas abiertas con confianza (antes, hasta 5 recientes: cada listado pedía sesiones y estado con la carpeta). Ajustes › «siempre» (`AlwaysRulesBlock`) y Ajustes › Ayudantes (`HelpersSection`) ya no cargan solos la carpeta más reciente o la recordada: solo si ya pasó la confianza en esta ejecución; las demás las elige la persona.
- **Pruebas.** `engine-flags-restart.idle.test.ts` y `.test.ts` (no se consulta lo no dado; actividad reciente aplaza sin consultar; mayúsculas y barras; solo Chat y abiertas), `live-folders.test.ts`, `trust.live.test.ts`. Con el motor real: `fetchSessionsIdle` con la carpeta reciente NO dada no escribe la marca del complemento.
- **Residuales (cada uno pide al motor con una carpeta sin pasar por la confianza; son acciones explícitas de la persona o de otro canal).**
  - Elegir a mano una carpeta reciente en Ajustes › Ayudantes y en Ajustes › «siempre»: la elige la persona, pero no pasa por el diálogo de confianza.
  - Rutinas (`scheduler/service.ts`): la carpeta de la rutina se carga al ejecutarla. Comparar (`compare/engine.ts`) y Tareas/Overdrive (`tasks/*`, motores propios y su confianza): sin el diálogo de Code.
  - Celular (`remote/whitelist.ts`, `engine-proxy`): pide sesiones de las carpetas de su ámbito (basado en recientes).
  - Telegram: enviar, leer y contestar permisos sobre una sesión que ya se eligió.
  - Sondas locales: `checkFolderAccess` lanza el binario del motor con `--pure` en la carpeta (corre después de la confianza); no se verificó que `--pure` evite todo lo cargable.
  - No se probó la app armada en Windows ni en Mac con este cambio.
- **Archivos:** `src/main/opencode/engine-flags-restart.ts`, `src/main/code/live-folders.ts`, `src/main/ipc/{code-handlers,schemas,telegram-handlers}.ts`, `src/main/remote/policy.ts`, `src/main/index.ts`, `src/preload/code-api.ts`, `src/shared/ipc-code.ts`, `src/renderer/src/features/code/impl/trust.ts`, `src/renderer/src/features/settings/impl/{AlwaysRulesBlock,HelpersSection}.tsx`.

**Segunda ronda (tras la revisión independiente).** Lo que se cerró y lo que sigue abierto, dicho sin adornos:

- **Celular.** El respaldo del celular (`SidecarBackend` en `remote/whitelist.ts`: listar sesiones, permisos pendientes, enviar, abortar) ya no usa las recientes (hasta 10, y una carpeta entra en recientes nada más elegirla): usa las carpetas abiertas con confianza vigente (`getLiveFolders`, `remote/index.ts`). El proxy del motor del celular (`engine-proxy`) y el ámbito de archivos siguen basados en recientes: son peticiones que el celular hace a propósito sobre una carpeta de su ámbito; no pasan por el diálogo de confianza.
- **Telegram.** Al arrancar ya no retoma sola una sesión de Code (`resumeActive`): si su carpeta no está abierta con confianza la suelta en silencio sin pedir nada al motor; la persona la vuelve a elegir con /sesiones (que solo lista carpetas abiertas con confianza). Consecuencia: tras reiniciar la app hay que volver a elegir la sesión de Code. Las de Chat se retoman como antes.
- **Reinicio con trabajo en curso (el hueco que queda).** Una carpeta que no se consulta se veía solo por `time.updated` (2 min); un comando largo no lo mueve, y el reinicio podía cortarlo. Ahora Rutinas (`scheduler/service.ts`), Telegram (`engine-link.ts`), el celular (`whitelist.ts`) y Comparar (`compare/engine.ts`) anotan en `src/main/code/work-registry.ts` la carpeta a la que mandan cada turno, y el comprobador aplaza el reinicio durante 15 minutos desde la última anotación (sin consultar la carpeta). **Sigue sin verse:** un turno de más de 15 minutos sin que ese servicio mande nada nuevo; subagentes de fondo y sesiones de carpetas cerradas que se lanzaron desde la propia ventana de Code y se quedaron trabajando tras cerrar el proyecto (solo cuentan los 2 minutos de `time.updated`); cualquier otro llamador al motor que no anote. La contrapartida de la anotación es que un reinicio puede aplazarse hasta 15 minutos tras una rutina o un mensaje de Telegram (el aviso «pendiente» sale una vez y se reintenta cada 15 s).
- **Lista de carpetas abiertas.** Caduca a los 3 minutos si el renderer no la renueva (el renderer la reenvía cada 30 s): si el aviso a `main` falla o la ventana deja de responder, la lista queda vacía (solo Chat) en vez de quedarse con carpetas ya cerradas o sin confianza.
- **Comparación de rutas.** `dirKey` ya no pasa a minúsculas (en Mac/Linux `/w/A` y `/w/a` son carpetas distintas); en Windows una diferencia de mayúsculas hace que la carpeta se trate como «no dada» y se aplace en vez de consultarla (seguro, a costa de aplazar de más).
- **Prueba con el motor real.** La sonda (`probe-reinicio.mjs`) ahora arranca un motor nuevo donde la carpeta aún NO está cargada, llama a `fetchSessionsIdle` y comprueba que no se escribe la marca; luego, como control en el mismo motor, `GET /session/status?directory=` sí la escribe. La versión anterior probaba con la carpeta ya cargada.
- **Sin prueba automática:** el cableado `remote/index.ts` → `SidecarBackend` con las carpetas abiertas (la clase en sí no cambió; solo se comprobó por tipos y lectura).

## 3 octogies octies decies bis. Paquete B6: motivo del ayudante bloqueado, comando seguro en el diálogo de confianza y modelo de respaldo (Lazunox 1.8.13)

**Actualización F8-B369.** La recomendación de respaldos requiere confirmación en Ajustes, muestra los modelos antes de guardar y se limita al mismo servicio gratuito de OpenCode. Solo aparece con lista vacía y el cambio de servicio apagado. El motor actualizado comprueba la tarifa de cada destino y el permiso para cambiar de servicio. Recorre la lista configurada si un respaldo agota la cuota antes de emitir contenido o iniciar una herramienta. Una vez que el turno sale a otro servicio queda limitado a ese servicio. La selección manual sigue siendo independiente de la recomendación.

- **Ayudante bloqueado:** solo presentación (`plan-gate.ts` › `subagentBlockKind`, `ToolCard.tsx`). Reconoce el texto del guardián y la regla de «Solo explorar»; no cambia ninguna regla de permiso.
- **Diálogo de confianza:** el escáner (`project-scan.ts` › `safeCommand`) ahora enseña el programa y, de los argumentos, solo rutas de archivo dentro de la carpeta (comparadas por texto, sin tocar el disco) y nombres de paquete. Todo lo que parezca clave (prefijos conocidos, JWT, tramos largos o mezclados), toda URL, todo `--clave=valor` y el valor que sigue a una bandera desconocida sale como «•••». Nunca se leen ni muestran variables de entorno. La huella sigue calculándose sobre el conector completo, así que cambiar un argumento oculto vuelve a preguntar. Límite: es una heurística; una clave corta escrita como nombre de paquete suelto (primer argumento, sin bandera delante) se mostraría.
- **Modelo de respaldo:** ajuste `modelFallback` (hasta 3 modelos `proveedor/modelo`; «otro servicio» apagado por defecto, con aviso de que la conversación se envía a ese servicio). Se escribe como `respaldo` en la config inline (`OPENCODE_CONFIG_CONTENT`), nunca desde el `opencode.json` del proyecto; el motor (lazunox.15) vuelve a comprobar coste 0 y servicio. Cambiarlo relanza el motor como cualquier cambio de la config inline. El celular no lo escribe (`policy.ts`: `X`). Residual del motor: una lista vacía en la inline cae a la global del usuario (`~/.config/opencode`), si la tuviera.

## 3 octogies octies decies ter. Motor lazunox.16: confianza obligatoria de carpetas y permisos por capas (Lazunox 1.8.13, B3)

- **Control total en Windows (F8-B665 y F8-B666).** La vista permite empezar sin WSL únicamente si el servidor nativo de la misma carpeta ya está autorizado y listo. El proceso principal conserva los controles de consentimiento, políticas y elevación. El motor incluido en Windows usa un Job privado por servidor. El supervisor lo crea antes de lanzar el motor. El canal de entrada solo señala la vida de la aplicación. La parada de emergencia da un segundo a la consulta y a las cancelaciones en conjunto. Si alguna falla, solicita el cierre del Job de esa instancia y espera la salida del supervisor. Un cierre pendiente conserva el identificador para reintentar y bloquea otra apertura. Al terminar, no se vuelve a actuar sobre el PID. El recuento de sesiones solo incluye cancelaciones confirmadas por el motor. Un cierre forzado puede interrumpir otros trabajos del mismo servidor de Control total. WSL y motores de origen externo conservan su ruta de cierre previa.
- **Banderas.** Todos los motores que lanza la app llevan `LAZUNOX_TRUST_REQUIRED=1` y `LAZUNOX_PERMISOS_CAPAS=1` (`src/shared/engine-contract-env.ts`): el principal (Chat, Code, Rutinas de Chat y código, Comparar, Telegram, celular) en `opencode/server.ts`, y los de Tareas/Overdrive (Mac con Seatbelt, Windows con WSL y Control total sin WSL) en la base del entorno de `tasks/sandbox.ts`. Un motor anterior las ignora.
- **Comandos de conectores en el diálogo de confianza (F8-B343).** `safeCommand` enmascara el valor de una opción antes de clasificar rutas y paquetes. Una barra dentro del código de `node -e` o de un valor de configuración ya no hace que se muestre como archivo del proyecto. La prueba `code-trust-cancel.e2e.ts` comprueba que tampoco se declara confianza al cancelar.
- **Copias de trabajo de Code en Windows (F8-B343).** Para declarar o revocar la confianza se comparan los separadores de Git y Windows en el directorio padre. Solo entran hijos directos de la carpeta de trabajo que corresponde al repositorio principal. Se conserva la ruta que informó Git y se excluyen el árbol principal, los repositorios desnudos y las entradas que Git marca para podar.
- **Confianza.** El motor ya no carga una carpeta que la app no le declaró (`POST /lazunox/trust`; `DELETE` la quita y la descarga). La lista del motor es solo de memoria. La app es la dueña (`opencode/engine-trust.ts`): recuerda lo declarado y, en cada arranque o reinicio del motor principal, lo reenvía ANTES de decir «listo», junto con la carpeta del Chat. Las carpetas de Code se declaran cuando pasan la verificación de confianza de esta ejecución (`trust.ts`: `accept` y `resolveTrust` esperan la respuesta del motor antes de seguir; `project:trustEngine`) y se quitan cuando la persona retira la confianza (`project:untrustEngine`). Los árboles de trabajo que la app creó (`<repo>/../.<repo>-worktrees/*`) se declaran con su carpeta; los hechos a mano fuera de ahí, no.
- **Sin diálogos nuevos.** Las funciones que ya usaban su carpeta sin diálogo siguen igual: la app la declara justo antes de usarla (Rutinas de modo código, Comparar, cada servidor de Tareas con su carpeta). Ninguna carpeta de las que ya estaban protegidas por el diálogo de Code cambia.
- **Carpeta sin confianza.** Una pantalla que reciba `403 folder_not_trusted` (Ajustes › Ayudantes y «siempre» con una reciente elegida a mano) muestra «Esta carpeta aún no es de confianza. Ábrela en Code y confía en ella para usarla.» y no un error rojo; `errorMessage` hace lo mismo con el código del motor.
- **Permisos.** Al crear una sesión de Code (y de Comparar) y al cambiar de modo, la app manda `permissionMode: "replace"` (el SDK fijado no conoce el campo: va como `$body_permissionMode`). Una sesión de la 1.8.12 que termina con el bloque pero arrastra los anteriores se reenvía una vez con `replace` (no se considera al día hasta tener la marca `lazunox_modo_inicio` o haberlo enviado en esta ejecución); con eso los ayudantes dejan de heredar el `edit * deny` de un «Solo explorar» viejo. Siguen vigentes, sin tocar, `sessionConfigRules`, la cola de denegaciones y `StalePlanNotice`: no chocan con el motor nuevo.
- **No probado de punta a punta:** nada de esto corrió contra el motor lazunox.16 real (ver el informe B3).

## Corrección 07.1: ayudantes de una tarea aislada

Los ayudantes aceptados de la carpeta reciben una copia de las reglas efectivas del agente de Tareas: reglas base, conectores, reglas guardadas, carpetas adicionales y herramientas del equipo. El campo `permission` del archivo no se admite. `disallowed_tools` añade denegaciones (las herramientas de escritura también deniegan `edit`). La herramienta `task` solo admite esos nombres aceptados y el ayudante propio de lectura. Pruebas: `src/main/tasks/helper-permissions.test.ts`. No verificado con un motor real ni en Windows.

## Corrección 07.3: avisos del navegador y cancelación segura

En macOS `askButtons` devuelve cancelar si falla `osascript`, si lo matan o si los botones no son válidos; nunca abre un diálogo de Electron sin padre como respaldo. Los avisos de permisos del navegador integrado solo ofrecen negar o abrir la tarjeta. Abrir la ventana Navegador de Lazunox no concede nada: la petición queda pendiente y su dueño se selecciona expresamente; el panel recupera las tarjetas desde el estado del proceso principal aunque estuviera desmontado. Resolver o vencer una petición aborta el aviso que sigue abierto.

Quedan sin modificar las dos concesiones por aviso de `remote-handlers.ts`: la confirmación de una petición del celular y habilitar la aprobación de comandos desde ese celular. Recomendación: cancelar o abrir la ventana propia y confirmar allí con el detalle íntegro; conservar la comprobación del Mac para habilitar comandos. Los avisos de comandos fuera del aislamiento y de conectores ya solo niegan o abren la app. Pruebas simuladas: `native-dialog.test.ts`, `approvals.test.ts` y `BrowserPanel.approvals.test.tsx`; no se lanzó la app.

## Corrección 1.8.20: consultas y subida con Git seguro

La lista explícita de subcomandos reales de `safe-git.ts` admite también `symbolic-ref`, `merge-base`, `cat-file` y `check-ignore`. Las consultas de referencias y remotos y las transferencias pasan por las mismas protecciones: filtros locales neutralizados (incluidos los archivos de configuración incluidos), sin monitor de archivos, comando SSH ni petición de contraseña definidos por el repositorio. Los alias siguen rechazados. `push`, igual que `fetch`, `pull` y `clone`, recibe además `--no-recurse-submodules`, por encima de los ajustes locales de recursión.

Los ganchos del repositorio están apagados por defecto también en la subida (`core.hooksPath` nulo). Al activar `gitHooksEnabled`, el proceso principal lee ese ajuste en cada subida y permite que `pre-push` la bloquee; el cliente no puede habilitarlo en la petición. Nunca se añade `--no-verify`. Las comprobaciones de secretos, rama, punta y remoto siguen ejecutándose antes de subir. Pruebas: `src/main/git/safe-git.test.ts`, `src/main/pr/branch-push.test.ts` y `src/main/pr/handlers.test.ts`, con remotos locales temporales. No verificado contra remotos de red ni en Windows.

### Avisos de negaciones de Seatbelt (tarea 09)

En macOS cada lanzamiento del servidor aislado lleva una etiqueta aleatoria de 128 bits en las reglas `deny`, mediante
`with message`. Solo añade mensajes: no altera operaciones, filtros, orden ni concesiones. El perfil sigue siendo un
argumento de `sandbox-exec`, nunca un archivo escribible por la tarea.

El proceso principal abre `log stream` sin shell, con predicado `eventMessage ENDSWITH` para esa etiqueta. El lector acepta
solo registros estructurados de kernel/sandboxd, exige la etiqueta como última línea y clasifica seis clases de negación.
Mantiene como máximo 50 entradas **por lanzamiento de carpeta**, solo en memoria. Cada entrada contiene categoría, fecha
y si el permiso existente de borrado puede resolverla; la cola publicada no conserva texto del registro, comandos, PID,
destinos de red ni rutas, tampoco relativas. Los registros incompletos o mayores de 32 768 caracteres se descartan. Los avisos son informativos: no
conceden permisos ni constituyen una auditoría fiable frente a una tarea hostil.

**Lecturas (tarea 24).** Una negación etiquetada por sí sola no demuestra una acción del modelo: también heredan la jaula
las sondas de arranque/configuración del motor y de git/Python. Para publicar un aviso de lectura, main exige además una
parte de herramienta ejecutada (`running/completed/error`) del flujo local autenticado `/global/event`, con la ruta negada
(o un archivo dentro de ella) explícita en sus argumentos y un intervalo compatible con la fecha del registro del kernel.
No basta con que haya cualquier herramienta activa. No hay excepciones de acceso: el perfil y las lecturas denegadas siguen
iguales. Escritura, borrado, ganchos, red y otros bloqueos no dependen de esta atribución.

La correlación es conservadora y solo informativa, por destino y tiempo, **no por PID/callID**: puede omitir rutas construidas
dinámicamente, enlaces, glob o expansiones de variables; sin el flujo de herramientas no se publican lecturas. No se afirma
qué sesión causó el bloqueo. Para tolerar el orden entre los dos flujos se retienen hasta 50 lecturas pendientes durante 2 s
y hasta 50 argumentos de herramientas de ≤32 768 caracteres, solo en memoria; una herramienta terminada caduca a los 30 s y
una parte `running` sin actualizaciones, a los 60 s. Al apagar los avisos o cerrar el lector se aborta el flujo y se vacían
estos buffers y sus relojes. Ni rutas ni argumentos se escriben en disco ni se mandan al renderer.

El ajuste «Avisar cuando el aislamiento impida una acción» está encendido por defecto en Ajustes › Tareas › Notificaciones.
Apagarlo detiene el lector y borra los avisos sin reiniciar el motor. Al cerrar el servidor, o fallar su lanzamiento, se
termina el lector; la limpieza espera `close` y escala de TERM a KILL tras un segundo. El cierre síncrono
de emergencia también mata el lector propio con KILL. El control del lector se registra antes de esperar salud,
para que apagar el ajuste durante el arranque también lo detenga. Un lector inaccesible se informa en
la interfaz; no se confunde con ausencia de bloqueos. Windows y Control total no abren este lector.

La nota explica que su ámbito es la carpeta: el registro no identifica sesiones ni herramientas, y varias tareas pueden
compartir servidor. Solo ofrece el permiso real «Permitir borrar, mover y renombrar» para `file-write-unlink` dentro de
la carpeta principal, fuera de las carpetas adicionales y de `.lazunox`, si aún está apagado. Reutiliza `tasks:deleteGrant:set`
y su reinicio de servidor. No ofrece abrir lecturas protegidas, ganchos de git ni red directa.

**Pendiente de prueba fuera del encierro de Codex:** aplicación del perfil etiquetado y formato/recepción real del registro.
Aquí `sandbox-exec` falla con `sandbox_apply: Operation not permitted` y `log` dice `Cannot run while sandboxed`.
El lector se abre antes del servidor, pero `log stream` no da un acuse de suscripción: puede perder eventos iniciales o
entregarlos tarde. Las pruebas simuladas no demuestran recepción real. No se adjuntan avisos al resultado del modelo:
`tool.execute.after` permite editar texto, pero falta correlacionar negación, PID del comando, `callID` y sesión; un evento
reciente de la carpeta no demuestra que ese comando haya sido bloqueado. El motor necesita aportar esa correlación antes
de que podamos añadir explicaciones al resultado sin atribuirlas a otra tarea concurrente.

Origen de la idea (clase A, código propio): monitor y cola de `anthropics/sandbox-runtime` y clasificador de
`openai/codex`, indicados en la ficha de la tarea. No se han copiado código, listas literales ni prompts.

### Permiso de borrar desde la Ficha y la tarjeta (tarea 14)

En Overdrive (modo Tareas), menú ⋯ de la cabecera › Ficha del proyecto › Carpetas, se muestra el interruptor
«Permitir borrar, mover y renombrar». El panel anterior «Proyecto e instrucciones» también lo conserva.
Se usa el mismo permiso persistente por carpeta (`tasks:deleteGrant:get/set`): main valida la carpeta aprobada,
guarda `deleteGrants` en `tasks-folders.json` y reinicia solo su servidor aislado. No cambia el permiso del motor
ni las restricciones de las carpetas adicionales o de los archivos protegidos.

**Destino del clic (F8-B284, V25B).** El interruptor de la Ficha, el botón del aviso de aislamiento y la tarjeta
de activación entregan la carpeta y la conexión que tenían al renderizarse. Antes de enviar el IPC se exige que
ambas sigan siendo las actuales; un botón pendiente de actualizar tras navegar no puede conceder el permiso
a la nueva carpeta. El reintento conserva ese mismo destino durante la confirmación y los abortos. Si la carpeta
cambia después de enviar el IPC, la concesión ya solicitada sigue referida exclusivamente a la carpeta pulsada;
su respuesta no modifica el estado visible ni reconecta la carpeta nueva. Mostrar tarjetas, cambiar de tarea o
de carpeta y el rechazo interno con `quiet=true` no conceden permisos. Main conserva su validación de carpeta
aprobada y el canal remoto conserva la clase D, con confirmación ligada a la llamada concreta.

La tarjeta y su barra fija (escritorio y celular) reconocen órdenes de borrar, mover o renombrar y, sin permiso
de carpeta, ofrecen activar y reintentar o cancelar. La activación explica que vale para toda la carpeta hasta
revocarlo y que interrumpe sus tareas en curso; confirma si hay otras tareas trabajando, rechaza la pregunta
antigua sin `once/always`, aborta la sesión solicitante y la raíz, aplica el permiso real, reconecta, reabre la raíz
y pide reintentar. Si falla o cambia la carpeta, no envía la continuación. No ejecuta directamente el comando
ni guarda reglas «siempre» del motor. Control total y permiso ya concedido conservan las aprobaciones habituales.

El reconocimiento del comando es orientativo (shell, órdenes habituales de Python/Node y PowerShell), no un
analizador universal ni un control de seguridad: puede no reconocer un script indirecto o detectar palabras en
un texto. El aislamiento sigue decidiendo qué operación y ruta se permite. La tarjeta explica que el permiso
solo amplía la principal y no garantiza acceso a rutas protegidas ni carpetas adicionales.
El agente recibe dos líneas propias en `resources/opencode/agents/tasks.md` sobre «Operation not permitted»,
no reintentar ni inventar ajustes, y la ruta real de la Ficha (traducida en el contexto del idioma inglés).
Son instrucciones generales; no se atribuyen al modelo eventos del monitor ni se cambian sus resultados.

### Borrado por parche denegado: oferta posterior y reintento (F8-B265, tarea 26)

La oferta posterior al fallo de una herramienta usa ahora la misma tarjeta «Activar permiso y reintentar» en Mac,
Windows/WSL y celular. Reconoce un resultado denegado (`Operation not permitted`, `Permission denied`, EPERM,
EACCES o `PermissionDenied`) junto a un intento de eliminación: Delete File/Move to de un parche, operación
explícita de borrado o error de eliminación (`FileSystem.remove`, unlink/rmdir/rename), además de los comandos
habituales. Una escritura/edición denegada sin señal de borrado no basta. Se filtran las rutas reconocibles contra
la principal, excluyendo `.lazunox`, hooks de git y carpetas adicionales. Es un indicio de interfaz, no una prueba
de origen Seatbelt/Landlock ni una autorización: la traducción y normalización léxicas no resuelven enlaces.
El monitor Seatbelt conserva su clasificación fiable y su ámbito de carpeta; no se atribuyen sus eventos a una sesión.

El clic explícito utiliza el flujo ya existente `tasks:deleteGrant:set`: aborta la sesión y su raíz, cambia el permiso
persistente por carpeta, reconecta y pide al modelo reintentar en la raíz. Para un resultado ya fallido no se fabrica
ni se aprueba una solicitud del motor; cancelar descarta la oferta y deja el aviso local de rechazo con el comando
pendiente (F8-B284). El aviso desaparece al enviar la siguiente instrucción en esa conversación o al cerrarlo a mano.
Se comprueban carpeta/conexión y tarea
activa para evitar continuar en otra. Con una solicitud pendiente, el permiso solo se guarda si el motor confirma que la cerró. Un 404,
una respuesta sin confirmar, Detener, la parada global o un cambio de tarea o conexión antes de guardarlo no conceden nada (F8-B555). Ni mostrar la tarjeta ni recibir un error cambia permisos. El perfil Seatbelt,
Landlock, IPC, la validación real de carpetas y las restricciones de rutas protegidas permanecen bajo los mismos controles.

Un comando opaco cuyo resultado no identifica la eliminación no se puede clasificar universalmente desde la app.
Para cubrirlo sin heurísticas el motor tendría que emitir un fallo estructurado con operación, ruta, sesión y llamada;
confirmar además que procede del aislamiento requiere evidencia de la plataforma. No se modifica el motor en esta tarea.

### Adjuntos del Chat preparados en Overdrive (F8-B271)

`tasks:chatOffice:prepare` es un canal exclusivo del escritorio, con contrato tipado, esquema estricto y guard habitual de emisor/rol. Solo la ventana principal lo invoca a través del builder existente de `window.api.tasks`; la política remota le asigna **X** explícitamente. No recibe carpeta ni rutas de origen/destino, ni opciones de permisos: recibe entre 1 y 5 pares nombre/base64 para `.docx`, `.xlsx` o `.pptx`.

Main valida todo el lote antes de crear una carpeta: 10 MB por archivo y 15 MB por lote (límites compartidos con adjuntos del Chat), base64 canónico, firma ZIP local y presencia de `[Content_Types].xml` y de la parte principal correspondiente (`word/document.xml`, `xl/workbook.xml` o `ppt/presentation.xml`). La inspección acota el número de entradas con el lector ZIP existente y no descomprime el contenido para copiarlo. Es una comprobación de formato, no una certificación del contenido ni una revisión exhaustiva de OOXML. Se rechazan separadores de ruta y controles en el nombre; se sanea el nombre para Windows, incluidos nombres de dispositivo y ADS, y se limita su longitud.

La carpeta es siempre nueva, creada/aprobada por `createChatFolder` con sus puertas de plataforma y política actuales (Mac y Windows); se revalida con `assertInsideApproved`. La copia usa `writeNewFile` y su escritura segura sin sobrescritura. Los bytes originales no se modifican ni se envían al modelo. La preparación conecta con `fullAccess: false`, exige conexión lista y aislada, y solo entonces abre el borrador de Tareas. No envía el pedido, no aplica Automático ni hereda Control total. La oferta consulta capacidades, modo unificado efectivo y estado del entorno aislado; se vuelve a comprobar al pulsar. El servidor conserva sus propias puertas de arranque.

Si la copia o conexión falla, el Chat conserva el pedido y los adjuntos y muestra el error. Una copia ya escrita puede quedar en la carpeta nueva si falla un paso posterior; no se borra recursivamente ni se anuncia éxito. La persona puede reintentar, lo que crea otra carpeta. No se modifica el perfil del aislamiento, la aprobación de planes ni las políticas de carpetas o del celular.

### Python de oficina: paridad y entorno WSL (F8-B275/F8-B276)

La receta fija PyMuPDF 1.26.7 en Mac arm64, Windows x64 y Linux x86_64 (corrección de CVE-2026-3029), junto con las mismas versiones de todas las bibliotecas de oficina y sus transitivas. Cada wheel tiene SHA-256; la instalación solo admite binarios y exige hashes en los tres destinos. La receta WSL usa el Python 3.13 de Debian y verifica imports, versiones y origen en `/usr/local/lib/python3.13/dist-packages`, sin instalar pip en la imagen.

`buildWslInit` fija `LAZUNOX_PYTHON=/usr/bin/python3` y descarta el valor anfitrión. No añade variables `PYTHON*`, prefijos, montajes, red ni derechos Landlock. Mac y Windows nativo conservan las rutas del bundle. Revisión independiente aprobada el 2026-11-12. El pin de rootfs distribuible no se modifica hasta disponer de dos construcciones coincidentes, tamaños y SHA-256 reales; la receta 2026.11.12 aún no acredita una imagen construida.

### Limpieza de archivos propios por main (F8-B279/B280, V23E/V23F)

Decisión del dueño 2026-11-12: borrar temporales propios sin tarjeta. Seatbelt y Landlock no distinguen la antigüedad de una ruta: main hace esta operación acotada fuera del aislamiento, sin cambiar perfiles, derechos de carpeta, plan ni reglas generales. Solo se instala en servidores aislados sin permiso de borrar; está ausente en Code y Control total. Las reglas que deniegan bash y las preguntas generales siguen cerradas.

V27 (F8-B300) elimina la segunda tarjeta completa de la barra fija: «Revisar» solo desplaza y enfoca la tarjeta de la conversación, sin contestar al motor ni conceder derechos. Los intentos idénticos de una tanda comparten una oferta, con clave de sesión, herramienta y argumentos completos; no se confunden comandos iguales con distinta carpeta de trabajo o ruta. Se conservan las comprobaciones de `enableDeleteAndRetry`, el aislamiento y el inventario de existencia. No se amplía el subconjunto de órdenes de limpieza ni se habilita `OWN_DELETE_RUNTIME_VERIFIED`.

El primer recorrido de la carpeta produce un inventario de existencia si el motor confirma que no había mensajes antes y después de recorrer los nombres, antes de copiar contenidos (F8-B281). Un marcador persistente impide sustituir un intento omitido o tardío por un punto posterior. Se conserva separado de la retención de puntos; olvidar la tarea lo invalida. Sesiones anteriores a la instancia que tomó el registro, inventarios incompletos, zonas excluidas/desconocidas y datos inválidos nunca habilitan la excepción. Una copia omitida o fallida sí conserva un inventario ya completo y verificado; sus límites no recortan el inventario inicial. Archivos grandes, no copiados y directorios vacíos previos también cuentan como existentes. La definición es por ruta al inicio, no una prueba de autoría: un archivo creado posteriormente por otra aplicación también es nuevo según esta decisión.

`lazunox-z-own-delete.js` consulta a main también en llamadas compuestas que contienen `rm`, `rmdir` o `unlink`. Main admite un subconjunto cerrado: separadores `;`, `&&`, `||` y saltos de línea fuera de comillas; argumentos literales; `cd <ruta literal>`, `true` y `:` antes del borrado; una guardia inmediata `test -e X`, `test -f X`, `test -d X` o su forma `[ -e/-f/-d X ]`, unida por `&&` a un único borrado del mismo destino literal resuelto; comprobaciones posteriores de la lista `test`, `[`, `echo`, `printf`, `ls`, `cat`, `true` y `:`. No admite programas, parches, globs, redirecciones, variables, escapes, tuberías, subshells ni comentarios. Las demás lecturas/salidas antes del borrado, borrados tras otras comprobaciones o `||`, cambios de cwd posteriores, destinos repetidos/solapados y lotes con opciones distintas mantienen la tarjeta. Todos los cwd deben existir dentro de la carpeta principal, sin enlaces ni carpetas adicionales; `cd` se reescribe con ruta absoluta para evitar CDPATH. Ningún destino puede contener uno de esos cwd. Se comprueban los permisos de cada tramo original y de cada sustituto, además de la llamada completa, en toda la ancestría. El POST usa un token propio, Host/Origin del proxy, ruta exacta, JSON estricto, cuerpo de 20 KB y revocación al detener el servidor. El canal GET del guardián sigue siendo de lectura. Los tokens del entorno son legibles para procesos del sandbox; por eso NO autorizan por sí solos: main consulta su motor y exige una parte bash en curso con sesión, callID, command y workdir exactos, sin error/cancelación ni mensaje terminado. Se revalida después de resolver permisos, ancestría y baseline; la llamada solo muta una vez. Una desconexión aborta la petición antes de mutar. Una respuesta perdida detiene la herramienta en vez de ejecutar otra vez el borrado original.

Main valida cwd y todos los destinos dentro de la carpeta principal; en Windows acepta únicamente rutas traducibles de ese montaje. Excluye carpetas adicionales, metadatos no registrados, enlaces simbólicos/junctions, enlaces duros y nodos especiales. Compara caja y Unicode NFD conservadoramente para APFS/NTFS. Cada ruta y el contenido completo de cada directorio deben ser propios antes del primer unlink/rmdir; un previo o una zona desconocida devuelve el flujo anterior para toda la orden. Se revalidan padres e identidad de los elementos sin pausas asíncronas. Un fallo de E/S tras comenzar puede dejar una limpieza parcial y se devuelve error, nunca éxito.

El scratch permite renombrar desde el agente. Para no recorrer padres mutables, main aparta su primer tramo mediante rename (mueve un enlace en sí, no su destino) a una carpeta aleatoria directamente bajo la raíz de la tarea, fuera de la excepción de borrado del kernel. Allí valida y borra; devuelve el resto a su nombre original sin sobrescribir un nombre recreado. Si otro proceso recreó ese nombre, conserva el resto en la carpeta apartada y falla con error. Esta garantía presupone el servidor sin permiso de borrar y las restricciones actuales del aislamiento; no protege frente a otra aplicación del anfitrión que modifique simultáneamente las carpetas. No se borra la raíz de la tarea ni la del scratch.

Main comprueba cada guardia de existencia/tipo con `lstat` y padres sin enlaces después de consultar la llamada viva, sin pausas asíncronas antes del borrado. La comparación de rutas de guardia/borrado es exacta tras resolver los literales (sin equiparar caja ni Unicode); no admite guardias de otra ruta ni guardias que abarquen varios destinos. Si falta el destino o su tipo no coincide, conserva la orden completa y no muta ningún destino del lote, incluso con `rm -f`. Al confirmar main la limpieza del lote completo, el gancho sustituye los tramos de borrado y sus guardias verificadas por `:`. Las comprobaciones posteriores se ejecutan después de la eliminación y conservan sus operadores y su salida. El gancho posterior añade `metadata.lazunoxOwnDelete: true` exclusivamente a esa llamada confirmada; el renderer no ofrece por ella la tarjeta posterior aunque una comprobación falle por acceso denegado. Es un indicio de presentación, nunca una autorización; se conserva al recargar el historial. Si main no puede demostrar el criterio, mantiene íntegra la orden original y sus permisos, sin borrar ningún destino. Hasta V23F no se ampliaban las reglas de permisos para scratch; F8-B281 cambia la regla de la carpeta como se detalla a continuación. Las llamadas internas de Code Mode (`<execute>/<n>`) no tienen aquí una parte bash verificable y conservan el flujo anterior, igual que programas arbitrarios y compuestas fuera del subconjunto. Pruebas sobre archivos reales, cuatro formas observadas y las dos literales del ajuste (con salidas «listo»/«borrado»), seis guardias de existencia/tipo, falsos y rutas distintas, documentos creados mediante `documentos_crear` antes/después del inventario real, lotes mixtos, orden de comprobación, equivalencias APFS, traducción WSL, transporte simulado, replay, cancelación y tarjeta tras recarga; integración con motor real y Windows/WSL real pendiente en este entorno.

### Borrado al ejecutar la orden: regla por carpeta y billetes (F8-B281, V24-A)

La configuración en línea permite `rm *`, `rmdir *` y `unlink *` únicamente si main pasa `allowDelete=false` y el servidor está aislado. Con «Permitir borrar» o Control total no se escribe esa excepción: sigue la pregunta previa del motor. Las reglas recordadas pueden restringirla. Esto cambia el momento de la pregunta, no los derechos del sistema: Seatbelt/Landlock siguen negando los archivos previos y permiten el contenido de scratch; el fallo nativo mantiene la tarjeta posterior. Una orden compuesta puede ejecutar sus tramos anteriores antes de ese fallo.

El mecanismo nuevo está implementado pero **no habilitado en producción**: `OWN_DELETE_RUNTIME_VERIFIED=false`, hasta comprobar en la app real con modelo tanto Mac como Windows según el plan 1.8.24. Mientras tanto sigue el gancho conservador de V23F. No se retira ni se relajan el perfil Seatbelt ni las reglas Landlock.

Con la puerta activa, `shell.env` pide un billete aleatorio por `{sessionId,callId}` al POST autenticado del proxy. Solo el proceso del motor recibe el token general; el envoltorio del entorno lo oculta al shell y a los MCP. El shell recibe únicamente billete, URL loopback y PATH al ayudante. Mac usa Python incluido con `-I` y archivos en la configuración de solo lectura; WSL usa `/usr/bin/python3` y copias root-owned en `/opt/lazunox/own-delete-bin`, preparadas antes de Landlock. La fuente única viaja explícitamente en ambos paquetes y en el manifiesto de carga WSL; no hay descarga ni ejecutable elegido por la tarea.

El billete solo autentica el POST local exacto: no concede rutas MCP, lectura del guardián ni emisión de más billetes. Caduca como máximo a la hora; cada petición vuelve a consultar al motor el estado running de ESA llamada bash, su sesión y sus ancestros, permisos e inventario de la raíz. Cambio de servidor/credencial/directorio, Detener, llamada completada/error, señal abortada, falta de inventario o permiso general denegado impiden borrar. No se confía en el texto de comando enviado por el shell. Las reglas bash restrictivas particulares, salvo cinco patrones base ajenos a rm, hacen volver al programa nativo conservadoramente: así no se eluden opciones agrupadas, `-v` ni comillas mediante una reconstrucción parcial.

El ayudante recibe los argumentos ya expandidos y el cwd al ejecutar `rm`, `rmdir` o `unlink`. Valida opciones conocidas y resuelve nombres sin seguir enlaces; opciones desconocidas o nombres con semántica ambigua, fallo del canal, billete ausente/caducado y rechazo de main vuelven al ejecutable nativo de ruta fija. Main valida y elimina cada ruta propia por separado con las guardias existentes; los previos de un lote mixto vuelven al sistema sin modificar sus derechos. Scratch y su raíz nunca se borran por delegación: el kernel decide, conservando la prohibición de borrar la raíz. No se elimina cwd ni sus ancestros. No hay await entre las últimas guardias de servidor/cancelación y las mutaciones. Una respuesta perdida puede repetir el intento nativo, pero ese programa conserva el aislamiento: nunca obtiene la autoridad de main.

No cubre `/bin/rm` explícito, `os.remove`, `find -delete`, mover ni renombrar. Tampoco garantiza autoría por proceso: como antes, «propio» significa ruta ausente al inventariar; un archivo posterior de otra aplicación también cuenta como nuevo. Integración real con app, mensajes nativos, Seatbelt/Landlock y discos C:/D: queda pendiente. La revisión independiente corrigió el posible bypass de reglas por opciones y el seguimiento de enlaces finales al preparar auxiliares; los resultados y límites están en el informe V24-A.

## Fotos libres en documentos (F8-B285, V26)

`imagenes_buscar`, `imagenes_ver` e `imagenes_usar` viven en el MCP `documentos` del anfitrión. Conservan Bearer por atadura, origen/Host del transporte, carpeta autorizada y puerta del plan. Código resuelve el proyecto abierto en cada llamada: buscar/ver conservan el permiso `websearch` y usar el de `write`. No se añade salida genérica a la red del sandbox ni un canal IPC. Mac y Windows usan el mismo servicio; WSL recibe rutas traducidas por la atadura existente, sin usar la traducción como autorización.

Solo main construye consultas para `https://commons.wikimedia.org/w/api.php`. Los bytes se descargan de hosts exactos `upload.wikimedia.org` o `thumb.wikimedia.org`, HTTPS, sin credenciales ni puertos alternativos, bajo `/wikipedia/commons/`; todas las redirecciones se rechazan. Los metadatos son datos, nunca instrucciones. Se exige licencia por archivo coherente (PD con fundamento identificable, CC0, CC BY o CC BY-SA); NC, ND, fair use, condiciones contradictorias o demasiado largas fallan cerrado. El crédito conserva autor, título, origen, licencia/enlace, avisos y transformación; una licencia válida no certifica identidad fotográfica.

Una instancia por atadura y raíz mantiene IDs opacos, ficha, consultas y estado de ampliación. Límite de 16 fichas y 96 candidatas por instancia, dos rondas por ficha canónica, 60 operaciones de fotos por hora/atadura, una operación de documentos por atadura y dos globales. API hasta 1 MiB; imagen hasta 6 MiB y 40 megapíxeles; JPEG normalizado hasta 2 MiB. Búsqueda con presupuesto de 60 s, ampliación/uso de 30 s y cada solicitud hasta 10 s. Se respeta la espera del proveedor. Caché en memoria de hasta 32 MiB y una hora por instancia; no es una biblioteca persistente ni un permiso nuevo de reutilización. Las raíces de fotos se limitan a 16 por atadura.

Al ampliar se consulta la ficha de las finalistas en una petición agrupada y se cotejan versión, URL, dimensiones y SHA1 del original descargado. La ficha comprobada se reutiliza durante un máximo de dos minutos al ampliar o usar; vencida esa ventana se consulta otra vez y una licencia retirada o cambiada impide preparar la foto. `checkedAt` conserva la hora de la comprobación, no la de reutilización. Los bytes originales y normalizados comparten el mismo presupuesto de caché RAM. La normalización no amplía ni recorta. WebP usa exclusivamente Python/Pillow incluido: código fijo con aislamiento de importaciones y sin bytecode, entrada/salida por pipes, sin shell, directorio temporal privado, entorno mínimo, plazo de 10 s y salida acotada. Sin conversor se rechaza esa foto. El decodificador nativo de PNG/JPEG sigue sujeto a los límites de bytes y píxeles; no se ejecuta código de la imagen.

`imagenes_usar` publica JPEG y JSON en `img/` con la escritura segura existente. El registro autorizado de créditos vive en main: no se confía en el JSON editable de la tarea. `crear` coteja la huella de la copia temporal antes de insertar; también reconoce copias renombradas idénticas. Añade créditos visibles y verifica texto en el archivo final, excluidas notas de PowerPoint y texto Word oculto. Un fallo de crédito impide guardar. El HTML PDF con fotos incrustadas y créditos no supera 5 MiB. La revisión estructural no demuestra encuadre o legibilidad: las vistas previas y la evaluación visual siguen siendo pasos separados.

El JSON de la foto indica preparación y evaluación declarada por el selector (visual o manual), no una certificación de capacidad del modelo. Cada versión documental recibe un registro de referencias y huellas, con presencia/revisión visual pendientes; no se marca una foto como visualmente comprobada por el solo hecho de escribir el documento. El servicio no comprueba la capacidad visual del conector: las herramientas y guías lo declaran y exigen selección manual si no hay visión o no llegaron píxeles.

Límites explícitos: tras reiniciar se pierde la autoridad en memoria; `img/free-*` exige prepararse otra vez. Una copia renombrada después de reiniciar no se distingue de un adjunto local y no recibe licencia inventada. Si falla el JSON después del JPEG queda una copia incompleta rechazada y se informa, sin borrado automático inseguro. Si falla el registro documental lateral, el documento sigue disponible y la respuesta declara ese fallo. No cambia el tratamiento previo de imágenes locales aportadas por la persona. Pruebas de seguridad en `free-images*.test.ts` y `mcp-server.free-images.test.ts`; app, conector/modelo y Windows/WSL reales pendientes de verificación manual.

### Segunda ronda de fotos libres (F8-B286)

Las solicitudes incluyen un User-Agent con identidad de la app y URL pública del repositorio de distribución, sin datos del usuario. 429/503 y errores API `maxlag`/`ratelimited` admiten como máximo dos reintentos por solicitud y diez segundos acumulados de espera por herramienta, dentro de sus plazos originales. `Retry-After` largo no se acorta: se conserva la pausa entre llamadas y se entrega un error que pide continuar sin foto. Maxlag espera al menos cinco segundos. No cambian hosts, rechazo de redirecciones ni validación de licencias.

La hoja y las ampliaciones salen del MCP como imágenes de muestra, reducidas a 960 píxeles de lado máximo, con marca raster «MUESTRA NO USAR» y marcador JPEG. El original limpio permanece en memoria de main hasta que `imagenes_usar` prepara el recurso. La creación rechaza el marcador en copias locales o incrustadas y exige registro de main para rutas `img/free-*` anidadas y rutas reconocibles de caché/tool-output. Además lee el JSON lateral de cada recurso registrado mediante descriptor/ruta confinados, sin enlaces y con tope de 128 KiB; su huella debe coincidir con la guardada en main. El JSON nunca se usa como autoridad de licencia ni se acepta uno fabricado por el modelo.

Estos controles evitan el rodeo observado de copiar directamente una ampliación. No son un aislamiento contra scripts arbitrarios que recorten, recodifiquen o modifiquen las muestras, ni validan documentos creados fuera del servicio; la marca visual y las instrucciones siguen siendo necesarias. Una copia limpia renombrada después de reiniciar continúa sin distinguirse de un adjunto local. La revisión PPTX excluye también láminas ocultas y objetos marcados como ocultos; la comprobación textual no certifica contraste ni posición bajo cualquier composición.

Para PDF con `paginas_objetivo`, un resultado fuera del rango no se publica ni sustituye una versión válida anterior; puede devolverse como vista previa sin guardar para corregirlo. Los créditos se conservan completos y dejan de forzar página aparte. No se borran archivos anteriores ni se autoriza recortar páginas para llegar al objetivo.

### Tercera ronda de fotos libres (F8-B287)

Openverse es un índice secundario, no una autoridad de licencia: main puede consultar únicamente `https://api.openverse.org/v1/images/`, con respuesta acotada y sin redirecciones. Solo acepta referencias de Wikimedia que se cotejan en una petición agrupada contra Commons: origen, URL original y licencia deben coincidir. Un resultado de otro banco se descarta aunque el índice lo anuncie como libre. No se habilitan hosts de descarga adicionales ni URLs del modelo. Se mantienen la comprobación del original, las cuotas, los plazos y la autoridad por atadura/carpeta. Las esperas de Commons y Openverse se mantienen separadas. Cuando Commons devuelve el original como miniatura sin reducir (`thumbnail_unscaled`), solo se acepta como original del mismo host/ruta y se comprueban SHA1 y dimensiones; no se ignora una discrepancia de tamaño. El filtrado de marcas de agua usa indicios en metadatos; no sustituye la revisión de píxeles del selector.

La atribución breve se construye con campos de procedencia registrados en main, nunca releyendo como autoridad el JSON editable. Conserva avisos y una indicación de ajuste, y la procedencia completa sigue junto al recurso. Word conserva fuente/licencia bajo la foto; PowerPoint en notas además del crédito visible; PDF en enlaces del pie. La revisión del archivo comprueba el crédito visible esperado; las notas solas siguen sin satisfacerla. No certifica que el crédito quepa, contraste o permanezca junto a la imagen bajo cualquier CSS: se debe revisar la página terminada. Los pies de fondos PDF no crean otra página, pero su posición necesita revisión visual.

Las rutas `src` de imágenes HTML se leen y sustituyen con el mismo tokenizador acotado: atributos exactos, comillas, entidades y primera ocurrencia; comentarios, scripts, estilos y texto sin interpretar no se convierten en recursos de imagen. No cambia la política de rutas, la CSP ni la red del motor PDF. `orientation` admite alias explícitos en dos posiciones del esquema y conserva su valor normalizado entre rondas; entradas contradictorias se rechazan.

### Cuarta ronda de fotos libres (F8-B288)

La limpieza del crédito solo cambia su presentación: `fullCredit`, avisos y campos originales de atribución se guardan en el JSON de procedencia; la licencia sigue siendo la comprobada por el servicio. El pie visible se limita a 120 caracteres. Word ya no imprime las URLs completas bajo cada foto; siguen en la procedencia. PowerPoint conserva la ficha o enlaces en notas y PDF los enlaces del pie. La comparación del crédito final tolera espacios, puntuación y mayúsculas, pero no reemplaza la comprobación de autor/licencia ni la revisión visual.

Un ID de foto en Word/PowerPoint solo se resuelve si `imagenes_usar` lo preparó en la misma atadura y carpeta; después recorre las mismas comprobaciones de ruta, huellas de imagen y procedencia que una referencia por `path`. El JSON editable no crea autoridad. El transporte solo habilita selección visual tras preparar todos los bloques de imagen de la ampliación y comprobar que no se canceló; una respuesta fallida no habilita las candidatas nuevas del lote.

Para JPEG orientados mediante EXIF se lee únicamente Orientation del primer IFD, dentro de los límites del segmento. Se comparan dimensiones visibles con Commons y se mantiene SHA1 del original. El conversor incluido aplica el giro antes de reducir, con límites de bytes, píxeles, tiempo y salida, sin rutas ni código del modelo. No se añaden destinos de red ni excepciones de licencia o procedencia. La tolerancia a `footer`/`note` solo elimina texto accesorio reconocido; no convierte rutas ni elimina las validaciones estructurales o los límites del documento.

### Quinta ronda de fotos libres (F8-B289)

La autoridad de las fotos nuevas preparadas por `imagenes_usar` persiste en `userData/documentos-fotos`, fuera de la carpeta concedida. Cada registro conserva bytes, SHA256 y procedencia; la copia JSON junto a la foto es informativa y nunca autoriza contenido. `crear` coteja los bytes leídos con el registro privado; un reinicio o atadura nueva no obliga a buscar otra vez. Los ids de recuperación y sus rutas están vinculados a la carpeta real; otra carpeta no puede descargar los bytes privados con ese id. Una copia exacta de una foto ya registrada sí conserva atribución por su SHA256. El registro rechaza enlaces, tamaños excesivos y estructura inválida; tiene topes de almacenamiento y archivos. No autoriza proyectos que contengan el registro privado. Esto protege frente al agente aislado y al JSON de tarea: no es protección frente a un proceso local con acceso irrestricto a los datos del usuario. Las fotos anteriores a este registro necesitan preparación comprobada; no se migra autoridad desde sus JSON editables.

`exportar_pdf` lee una copia del Office original mediante las guardias existentes de `input-path`, ejecuta el motor de la app con argumentos separados y entorno temporal mínimo, y publica únicamente un PDF comprobado. No acepta URL, motor, comando ni destino arbitrarios. Comparte cuotas y exclusión con `crear`, respeta cancelación antes de guardar y no sustituye un archivo previo/editado. En Código tiene el mismo permiso que escribir; en Tareas sigue las reglas de documentos existentes. Las imágenes ya incrustadas en un Office se conservan como parte de ese archivo, sin convertir el propio Office ni sus sidecars en autoridad para nuevas fotos. La comprobación automática de conversión no certifica identidad, licencia de imágenes externas ni composición visual: se mantienen las vistas previas y la revisión de páginas.

### Presentaciones HTML con fotos por conversación y exportación 4K (F8-B292)

El MCP propio `chat_fotos` expone únicamente `imagenes_buscar`, `imagenes_ver` e `imagenes_usar`. Está reservado contra configuraciones externas; las tres herramientas se deniegan globalmente y solo el agente Chat las habilita cuando el servidor propio arrancó. Main determina una única conversación ocupada y comprueba su directorio real y que no sea una subagente. Sin sesión inequívoca no prepara fotos. El modelo no decide el directorio ni el identificador de conversación: recibe una referencia `imagen:ID`. El almacén privado se separa por SHA256 del id de conversación y el registro persistente exige ese mismo ámbito al reutilizar un id. No se concede lectura o escritura general de archivos a Chat. El Bearer del MCP se revoca con el sidecar y se incluye entre los secretos que se ocultan en diagnósticos.

Vista previa, presentar, guardar HTML, PDF y PPTX llevan un contexto IPC estricto de conversación o archivo. El contexto de archivo se revalida con las raíces autorizadas y `realpath`: el HTML debe estar dentro de la raíz solicitada; autorizar un archivo exacto no autoriza sus vecinos. Código conserva el proyecto original incluso si hay raíces solapadas. Las fotos por ruta o id se leen con las comprobaciones confinadas existentes y su SHA256 debe coincidir con el registro privado; el JSON editable nunca es autoridad. Se rechazan muestras «MUESTRA NO USAR». En slides no se descargan URL antiguas de bancos: faltaban autorización de procedencia y crédito por lámina. El HTML genérico conserva su comportamiento previo.

El resolvedor incrusta una sola copia de cada JPEG preparado y conserva procedencia y crédito dentro del HTML. Un script inline asigna esos datos a imágenes/fondos e incorpora crédito por lámina, blanco sobre fondo oscuro; la CSP de artifacts permanece idéntica y sin red. El crédito y el diseño todavía requieren inspección visual, especialmente con CSS o scripts del documento. Presupuesto de HTML: 24 MiB antes y después de incrustar, hasta diez fotos preparadas distintas. Esto no modifica el límite separado del endpoint de creación PDF de `documentos` ni sus reglas de fotos Office.

El canal nuevo `extras:downloadHtml` usa contrato tipado, esquema estricto, `handle`/guardia existente y preload, sin rol secundario; clase **X** en el control remoto. Prepara el HTML antes del diálogo, guarda solo en el destino elegido por la persona y anota en galería solo el archivo exacto. No hay permisos nuevos de red ni de sandbox.

La exportación PowerPoint fija DPR 4 antes de cargar un lienzo de 960×540 CSS y valida cada PNG de 3840×2160, sin reducir resolución. Captura una lámina por vez a temporales propios y ensambla por streams con límite de 256 MiB, plazos y limpieza en `finally`. No se afirma verificada la captura en Electron ni su independencia del DPI de macOS/Windows hasta correr la prueba externa y abrir el PPTX. No se modificaron zonas intocables, CSP, preloads secundarios ni identidad de la app.

#### Segunda ronda: navegación, ámbito relativo y pruebas sin diálogo (F8-B293)

La ventana aislada inicia `about:blank` antes de enviar emulación: Electron podía esperar esa primera navegación. La densidad se fija antes del documento; navegación, órdenes CDP y salida quedan dentro del plazo global con destrucción en `finally`. Se normalizan variantes 16:9 sin ampliar CSP ni habilitar red.

Las rutas relativas de fotos se anclan al directorio real del HTML autorizado. El registro puede pertenecer a esa subcarpeta, pero la lectura sigue confinada a la raíz autorizada, con controles de enlaces y SHA256; un id o JSON del documento no concede acceso. Un crédito ya presente conserva su nodo, con contraste reforzado; los controles no comparten la capa del crédito generado.

`LAZUNOX_E2E_EXPORT_DIR` solo se lee en `extras/export-dialog.ts` bajo `!app.isPackaged`, igual que los demás ganchos E2E. Requiere ruta absoluta y cada exportación recibe una subcarpeta nueva y un nombre base. En producción empaquetada siempre se conserva el diálogo nativo, aun si existe esa variable. No es un canal IPC ni una preferencia controlable por el modelo. El comprobador externo usa el harness normal, mock-keychain y userData temporal; su validación real queda pendiente fuera del entorno restringido.

### Proyección de PPTX y pantallas (F8-B294)

`extras:importPptx`, `extras:presentPptx` y `tasks:presentPptx` son canales estrictos exclusivos de la ventana principal y clase remota X. La importación recibe bytes acotados de un adjunto `.pptx`, valida ZIP/OOXML y almacena una copia con nombre SHA256 dentro de los documentos privados del Chat; el nombre aportado no decide la ruta. Presentar revalida la ruta con las raíces del Chat/Código o `assertInsideApproved` de Tareas. La lectura reutiliza `readTaskFile`: descriptor único, identidad estable y recorrido confinado antes/después, con límite Office de 25 MiB. Antes de usar los bytes se revalida la autorización tanto de la ruta solicitada como de la canónica leída. La conversión trabaja en un temporal privado y usa el motor instalado; no recibe ejecutables, destinos ni URL del renderer.

El PDF se rasteriza en la sesión aislada del visor, con plazo, presupuesto de imágenes y destrucción de ventana. El HTML solo contiene las imágenes resultantes y se presenta en la sesión aislada de artifacts. Un número incompleto de láminas o un recurso no representable da error; no se sustituye por el visor simplificado. Esto no certifica equivalencia visual con PowerPoint: la copia es estática y requiere revisión. No cambian sesión, esquema ni CSP del visor o de la app.

La preferencia de pantalla guarda únicamente un ID local de Electron. No concede permisos ni expone controles al celular; la ventana de presentación no tiene preload ni acceso a IPC. Los eventos de desconexión y los temporizadores se retiran al cerrar.

### Entrega HTML y adjuntos arrastrados (F8-B296)

Las acciones de un HTML de archivo releen su contenido actual en main tras revalidar el contexto. La lectura confinada rechaza enlaces, cambios de identidad y más de 24 MiB; un archivo autorizado individualmente no autoriza fotos vecinas. Así, un borrador conservado por una tarjeta no decide qué fotos resolver.

`documentos_preparar_html` lee el borrador de la carpeta vinculada, resuelve fotos con el registro privado y SHA256, y publica una copia nueva `-autonomo.html` mediante la escritura segura existente. Mantiene presupuesto de 24 MiB y deduplicación, no sobrescribe el original ni añade red/CSP. En Código hereda el permiso efectivo de escritura (incluido el rechazo del agente Plan); Chat conserva únicamente sus tres herramientas de fotos. La guía exige revisar y entregar la copia devuelta: no se finalizan automáticamente archivos de modelos que omitan este paso.

`tasks:attachDroppedFile` es un canal con esquema estricto, exclusivo de la ventana principal y clase remota X. Recibe nombre y bytes base64 acotados a 25 MiB, nunca una ruta de origen para leer. Main revalida el destino con `assertInsideApproved`, rechaza nombres y extensiones peligrosos y usa escritura segura sin sobrescribir. El arrastre conserva los límites de cantidad y peso de adjuntos; las carpetas mantienen su autorización previa. No se envía el archivo al modelo hasta que la persona envía el mensaje.

### Tarjeta de trabajos de Tareas (F8-B304, V27)

`tasks:jobs:list`, `tasks:jobs:stop` y `tasks:jobs:resume` son canales con contrato tipado, esquema estricto, guardia existente y clase remota **X**, exclusivos de la ventana principal. Main revalida la carpeta con `assertInsideApproved` y selecciona únicamente el servidor ya vivo de esa carpeta y del modo aislado o de Control total pedido. La conexión, sus credenciales y el directorio SDK (incluido WSL) se toman del servidor registrado en main; el renderer no aporta URL ni ruta SDK. Sin ese servidor se rechaza la petición: no se arranca otro ni se consulta el motor principal. Los identificadores de sesión y trabajo siguen limitados y el motor aplica su ámbito de sesión. Consultar, parar o reanudar usa las rutas existentes de trabajos; no cambia los permisos, el aislamiento ni la forma de lanzar comandos.

### Fuentes propias de segundo plano y orden de tarjetas (F8-B305, V27 ronda 2)

Los canales existentes de trabajos reúnen el motor con `bgshell` y los comandos de `equipo_ejecutar`. Las rutas del registro de
`bgshell` provienen del servidor registrado en main; el renderer solo indica sesión e identificador de trabajo. Su estado tiene
caducidad, y la solicitud de parada se valida contra la sesión dueña antes de llamar al manager. Para `equipo_*`, el plugin
`lazunox-session` sobrescribe la sesión con la de la llamada real en sus dos variantes; esto identifica al dueño del proceso y no
concede permisos para ejecutarlo. La consulta comprueba la conversación raíz con ese mismo motor y la parada vuelve a comprobar
el ámbito. No se aceptan PIDs ni rutas de archivos de control del renderer. Las aprobaciones y políticas de comandos del equipo
siguen vigentes.

El orden de tarjetas se escribe al mover mediante `settings:set`, con una lista cerrada de identificadores y modos en su esquema.
Main mezcla cada modo con el valor actual y escribe el archivo atómicamente antes de responder. El campo `summaryCardOrder` es
clase remota X; no se crea un canal ni un permiso nuevo para el celular.

### Publicadores MCP y PowerShell local (F8-B306, V27 ronda 3)

OpenCode crea un MCP local por directorio. Cada publicador `bgshell` usa ahora un token aleatorio propio para su snapshot,
archivo temporal y peticiones de parada. Main descubre estos archivos únicamente junto al archivo de eventos de su servidor,
con nombres cerrados; lee como máximo 128 snapshots y 50 trabajos por snapshot, y aplica la caducidad de 10 s por publicador.
El historial de otra carpeta no recorta los trabajos antes de comprobar la conversación raíz. La parada revalida sesión,
trabajo vivo y publicador, y comprueba la respuesta en ese mismo snapshot. No se reciben tokens, rutas ni PIDs del renderer.
Al crear cada MCP se retiran snapshots cuya fecha de modificación lleva más de 10 s sin renovarse; un publicador reanudado
puede recrear el suyo al publicar.

El clasificador de Automático distingue las listas y expresiones PowerShell de las rutas. `Start-Process` puede usar una ruta
absoluta a un runtime de nombre conocido si declara una carpeta de trabajo estática dentro del proyecto; sus demás argumentos
siguen sujetos al filtro. Esto es una heurística de aprobación, no certifica la identidad del ejecutable ni constituye un
sandbox. `RunAs`, scripts/ejecutables arbitrarios exteriores, carpetas exteriores o dinámicas, archivos sensibles y descarga con
ejecución conservan pregunta. La excepción de datos de regex se limita al argumento literal de `[regex]::Matches`, sin rutas,
variables ni sustituciones; no se amplía a los argumentos de `Get-Content` o `Test-Path`.

### V28 — Elección de permisos por conversación y respuestas fuera de orden (F8-B308)

Código conserva la elección por sesión; el último modo elegido solo inicializa conversaciones nuevas. Antes de enviar se siguen sincronizando las reglas con el motor y fallando cerrado si no se pueden aplicar. Overdrive persiste `taskModes`: una elección explícita de la conversación prevalece sobre la autorización por carpeta, sin saltarse el interruptor maestro ni la política administrada. Las hijas siguen usando la raíz. No cambia el clasificador ni la matriz de acciones de cada modo.

Un permiso de Automático sin entrada completa permanece pendiente. Cuando llega la herramienta asociada o se recargan sus mensajes se vuelve a comprobar comando completo, coincidencia de entrada, carpeta y rutas protegidas. Las respuestas en vuelo se deduplican; las resueltas no se reinsertan desde listados atrasados. Un fallo al responder conserva la tarjeta para reintentar.

El armado de una tarjeta comprueba la visibilidad de sus controles, no el porcentaje de un diff que puede ser mucho más alto que la pantalla. Se mantienen los 600 ms de estabilidad, el bloqueo de Enter sin modificador y las demás condiciones del atajo. Abrir detalles desplaza los controles a la vista, sin enfocarlos ni aprobar.

### V28 ronda 2 — Verificaciones del plan y código literal (F8-B310)

Un permiso `bash` enlazado por mensaje y llamada a `todowrite` corresponde al shell que ejecuta su criterio `verificar`. Esa entrada contiene la lista de tareas, no `input.command`; el criterio puede venir heredado de una lista anterior. Código y Overdrive toman el comando completo de los metadatos del permiso emitido por el motor, exigen la parte enlazada con su lista y aplican la misma política de Automático. No se aprueba `todowrite` como sustituto de un permiso de shell, ni se aprueban permisos sin comando. El cwd sigue siendo el del proyecto salvo un `workdir` explícito, que debe pasar la comprobación de ámbito.

Los argumentos de código literal de los intérpretes se inspeccionan como código y sus cadenas como posibles rutas; no se tratan los dos puntos o índices de Python/JS como proveedores o comodines de ruta. `print` y `console.log` con texto literal no convierten la palabra española «del» en una orden de borrado. Se conservan los patrones de borrado, secretos, cambios del sistema y descarga seguida de ejecución, y se prueban también por la vía de verificación del plan. Es una heurística de aprobación, no un aislamiento ni un analizador completo de los lenguajes.

### V28 ronda 3 — Literales PowerShell y permisos separados (F8-B311)

El clasificador de Automático reconoce los argumentos literales de salida de `echo`, `Write-Output` y `printf` con el valor numérico `$LASTEXITCODE`, y los patrones literales sin sustituciones de `-match`/`-notmatch`. Sus dos puntos no se interpretan como proveedores NTFS. Se mantienen las comprobaciones de todo el comando y se excluyen de estas excepciones rutas, secretos e interpolaciones de comandos. Las verificaciones de `todowrite` usan la misma política.

Permitir una carpeta externa una vez no concede el permiso posterior de ejecutar el shell. El comando temporal de la captura contiene `Remove-Item`, por lo que conserva la segunda pregunta. El replay comprueba que esa primera aprobación no se propaga a la ejecución ni al borrado. No cambian los canales, el aislamiento ni las zonas intocables.

### V28 ronda 4 — Una aprobación exterior ligada al comando (F8-B312)

En Código Automático, aprobar `external_directory` permite omitir la segunda tarjeta de ejecución únicamente para el mismo mensaje, llamada, comando completo, proyecto y carpeta de trabajo. Se guardan en memoria las carpetas exteriores devueltas por ese permiso; no se concede acceso a otra llamada ni se persiste la autorización. Un rechazo o fallo al responder no la registra. Si el permiso de shell llega antes de terminar la respuesta al permiso exterior, se reevalúa al confirmarse esta.

El comando completo sigue pasando por el clasificador: borrar, matar procesos (`kill`, `pkill`, `killall`, `Stop-Process`, `taskkill`), secretos, cambios del sistema o descarga seguida de ejecución mantienen la tarjeta. Se distingue arrancar `python -m http.server` junto a una comprobación HTTP de ejecutar lo descargado. `/dev/null` es el destino nulo; el registro en `/tmp` sigue requiriendo aprobación exterior. PowerShell anidado revisa recursivamente el comando y los patrones literales de `[regex]::Matches` admiten escapes de regex sin habilitar rutas ni sustituciones. La política continúa siendo una heurística, no un sandbox.

Pruebas: `auto-command.test.ts`, `store.permisos.test.ts` (API v1/v2, otra llamada y comando cambiado, además del temporal de ronda 3 que borra y mata procesos), `auto-approver.commands.test.ts` (replay de lecturas Windows). No se modifican zonas intocables ni canales.

### V28 ronda 5 — Patrones y opciones de lectura de Windows (F8-B313)

La excepción de opciones de cmd se limita a proyectos Windows, a `dir`, `findstr`, `where` y `tree` y a opciones cortas sin rutas adjuntas. Los demás argumentos pasan por la comprobación de ámbito habitual: `dir /b C:\Windows` conserva la tarjeta.

Los operandos literales de `-match`, `-like`, `-replace` y `-split` (incluidas sus variantes de mayúsculas/minúsculas) y `Select-String -Pattern` se interpretan como patrones; sus corchetes y barras invertidas no son rutas. Se siguen rechazando expansiones con `$` o backtick, barras normales y valores sensibles. Los argumentos de archivo (`-Path`, `-LiteralPath` y destinos de escritura) conservan su validación. La revisión del comando completo sigue detectando borrado, parada de procesos, cambios del sistema y descarga seguida de ejecución. Las búsquedas web mantienen su tarjeta.

Pruebas: `auto-command-round5.ts` contiene las lecturas reales y contraejemplos de rutas externas, `.env`, `.git\config`, credenciales, acciones delicadas y patrones dinámicos; pasa por el clasificador y por la respuesta real de permisos de Código y Overdrive. La espera de cambios de IA/modo solo aplica tras el fin del trabajo de la conversación vigente; cambiar de conversación o conexión descarta la elección pendiente.

### V28 ronda 7 — Clasificación del comando tras el acceso exterior (F8-B315)

La aprobación exterior de Código se captura antes de enviar la respuesta al motor y solo se guarda al confirmarse esta. Si todavía falta la entrada de la herramienta, queda pendiente de ligarse al primer input del mismo mensaje y callID con el comando completo idéntico y el mismo proyecto. Una vez ligado, cambiar su carpeta de trabajo invalida la coincidencia. No se concede la carpeta a otra llamada ni a otra conversación; rechazar o fallar la respuesta no concede nada. El modo de la conversación sigue determinando si se puede responder automáticamente.

El clasificador reconoce únicamente el heredoc de `python[versión] -` con delimitador citado, literal y cerrado. Su cuerpo pasa por la revisión de scripts (incluidas las rutas literales); el comando entero conserva los filtros de borrado, parada de procesos, secretos, sistema y descarga con ejecución. El shell que sigue al delimitador se revisa también. Los heredocs sin comillas, de otros intérpretes o ambiguos siguen preguntando. Las llamadas `os.kill` y `os.killpg` se consideran delicadas. No se ejecuta ningún comando para clasificarlo.

Se reconocen los patrones literales de `grep -oh`/`-ho`, incluido el escape de punto, sin extender la excepción a sus archivos de entrada ni a `grep -f`. La etiqueta exacta de salida `echo "$variable:"` no se trata como ruta. El resto del comando sigue pasando por las mismas comprobaciones. La política sigue siendo una heurística, no un aislamiento.

El caso real caf2 conserva dos permisos: el comando de shell acaba en `pkill`, y otra llamada de `todowrite` ejecuta una verificación heredada con `kill %1`. No se reutiliza la aprobación entre ellos. Pruebas: `auto-command-round7.ts`, `auto-command.test.ts` y `store.permisos.test.ts`, con las API v1/v2 y llegada de argumentos, mensaje y permisos en distintos órdenes. No cambian los modos Preguntar siempre y Aceptar ediciones, las zonas intocables ni las reglas del motor.

### V29 ronda 6 — Lecturas y alcance visible de «siempre» (F8-B316)

Las opciones nuevas admitidas por el clasificador se limitan a `git branch -vv/-r` y `git status -b/-sb`; permanecen las comprobaciones de borrado, credenciales, configuración y ejecución. Las tuberías de lectura de PowerShell y las consultas locales ya admitidas se fijan con regresiones, incluidas combinaciones con acciones peligrosas. El clasificador sigue siendo una heurística, sin ejecutar comandos para decidir.

La tarjeta muestra fuera del desplegable las reglas por parte del comando, las partes sin regla o de borrado y el límite existente de cinco. No se amplía el tope ni se recuerda un borrado aunque venga con una regla sugerida. La presentación de caracteres acepta letras latinas y diacríticos combinados tras una letra latina, conserva el texto original y sigue marcando controles invisibles y letras de alfabetos que imitan el latino.

### V29 ronda 7 — Borrado y escritura exterior sin revisora (F8-B317)

El clasificador compartido por Código y Overdrive marca como `hard` los borrados de archivos/carpetas y las escrituras, copias o movimientos fuera del proyecto o hacia destinos desconocidos/variables. Esto incluye scripts que borran, `find -delete/-exec rm`, `git clean`, temporales exteriores y destinos calculados de PowerShell aunque `externalDirectories` llegue vacío. Un `hard` conserva la petición para la persona y no consulta al revisor; una instrucción por chat no omite la tarjeta. Las aprobaciones de carpetas conocidas siguen ligadas a la llamada y no autorizan borrados. Las otras dudas, incluidos procesos, push y reset, siguen con revisión.

El respaldo para lecturas de PowerShell con `unparsed` exige que todas las partes pertenezcan a una gramática acotada, sin opciones desconocidas, llamadas, redirecciones ni sustituciones; las guardas de credenciales, métodos, descarga/ejecución y cuerpos de catch se aplican antes. La política sigue siendo heurística y no inspecciona los scripts opacos del proyecto ni sustituye el sandbox.

La reconstrucción de partes y la consulta de reglas guardadas son presentación: no fabrican reglas, no autorizan comandos y no bloquean la respuesta. Las reglas siguen viniendo de los metadatos del motor y conservan el límite de cinco. No se modifican canales ni zonas intocables.

### V31 — Ayudantes bajo Automático y ejecutor de Overdrive (F8-B328)

En Code, la app resuelve la ascendencia conocida de una petición (máximo seis niveles, sin ciclos y con el mismo proyecto en cada nivel). Solo una raíz con el bloque vigente de Automático autoriza responder una vez a ediciones de la hija dentro del proyecto. Se comprueban todas las rutas contra las reglas de la raíz, tanto absolutas como relativas; no se aprueban comodines, recorridos `..`, configuraciones ejecutables ni permisos con `lazunoxProtegido`. Una raíz desconocida, exterior, Manual o Solo explorar no presta aprobación. No se guardan reglas persistentes. Los comandos de la hija usan el mismo clasificador y revisión que el principal, el mismo contador por raíz y vuelven a comprobar el modo al terminar la revisión. Borrar, salir del proyecto e instalar global mantienen su política habitual.

Overdrive con aislamiento define el ejecutor reservado `lazunox-worker` solo mediante configuración inline de main. Copia la política efectiva del agente tasks después de las contribuciones de MCP, carpetas y reglas recordadas; al convertir un permiso escalar en mapa conserva su regla `*` inicial. Su permiso `task` se sustituye por `deny`, sin excepciones heredadas. La carpeta no puede suplantarlo. Conserva el sandbox del mismo proceso y el guardián de subagentes, sin abrir `general` ni `explore`. En Windows se entrega al motor Linux de WSL con la traducción de rutas existente. El ayudante de lectura y la prohibición de subagentes de Control total no cambian.

Verificación: `store.helper-auto.test.ts`, `store.subagent-permisos.test.ts`, `helper-permissions.test.ts` y `inline-config.test.ts`. Sin cambios en canales IPC, sandbox, plan-gate ni zonas intocables.

### V31 R2 — Heredocs y recuperación de ayudantes (F8-B329)

La app comparte el clasificador de terminal entre Code, Overdrive y sus ayudantes. Los cuerpos de heredoc son datos para el receptor y se excluyen de las comprobaciones léxicas de sintaxis del shell y de la división visual en órdenes. Un intérprete con script por heredoc se envía a revisión de código; sus operaciones de archivos reconocidas conservan los controles de código en línea. Los heredocs sin comillas mantienen la revisión de sus expansiones y sustituciones ejecutables. Una orden de borrado posterior al delimitador sigue requiriendo confirmación. No se descarta ninguna carpeta exterior enviada por el motor: corregir su extracción exige el nuevo motor, que excluye los datos del heredoc pero conserva los destinos reales de redirección y los comandos de sustituciones.

La recuperación automática del tablero solo consulta hijas e historial en la carpeta con foco, de confianza vigente y verificada durante esta ejecución. Se revalida antes de consultar cada historial y antes de incorporar respuestas; al cambiar de carpeta o conversación, desmontar el panel o perder confianza, se descartan las respuestas tardías. Los mensajes que ya llegaron por eventos no se sustituyen por un snapshot antiguo. No hay sondeo, cambios de permisos ni reglas persistentes.

### V31 R3 — Texto literal entregado a un intérprete (F8-B330)

La entrada literal por tubería se analiza como código del receptor, con el mismo límite de profundidad del análisis anidado. Se conservan los cuerpos completos de los here-strings PowerShell aunque contengan comillas o heredocs de otro shell. Se reconocen cadenas, `echo`, `Write-Output`, `printf` con formatos `%s`/`%b`/`%%` y escapes acotados, y `cat` con heredoc literal. Los receptores incluyen shells POSIX, PowerShell, `iex`/`Invoke-Expression`, `cmd` y `wsl` con o sin shell explícito. Los borrados y las escrituras exteriores reconocidos dejan el resultado en `hard`; Code y Overdrive los presentan a la persona antes de cualquier revisión por IA. Una respuesta hipotética `allow` del revisor no se consulta para estas órdenes. No se cambian las decisiones de `auto-review.ts` ni se añade otro clasificador.

Las entradas no literales (variables, sustituciones, archivos del proyecto) permanecen en `doubt`, salvo controles duros ya existentes, como credenciales o descargar y ejecutar. Tampoco se aprueba automáticamente una tubería por llevar opciones en el receptor. No se leen archivos ni se ejecuta el shell durante el análisis. Esto conserva el alcance de un clasificador estático, sin convertirlo en aislamiento de scripts arbitrarios.

En el motor, las cadenas dentro de comparaciones PowerShell y los operandos de operadores de patrones se excluyen de la extracción de rutas. Las llamadas reales a cmdlets, los destinos de redirección y los argumentos de llamadas .NET conservan su análisis. El comando original y su estado `unparsed` permanecen para permisos y revisión; enmascarar datos no concede reglas persistentes. Pruebas: `auto-command.pipe.test.ts`, `store.permisos.test.ts`, `auto-approver.commands.test.ts` y `permission-powershell-data.test.ts` del motor. Sin cambios en zonas intocables.

### V31 R4 — Texto en variables y borrados en ejecución dinámica (F8-B331)

Se amplía R3: las asignaciones de texto de la misma llamada se siguen hasta el consumidor de código, con nombres sensibles a mayúsculas en bash/sh e insensibles en PowerShell. Incluye cadenas simples/dobles, here-strings, `Set-Variable` y `export`; las referencias a rutas desconocidas se mantienen como texto y no ocultan un borrado reconocible. Se analizan con las reglas del receptor las tuberías a shells, `cmd`, PowerShell e `iex`, además de `eval`, `cmd /c`, shells con `-c` y `&`/`.` sobre `scriptblock::Create`. El seguimiento solo añade comprobaciones al comando original y nunca rebaja sus dudas; no persiste entre llamadas, no lee archivos ni evalúa variables del entorno.

Además, un borrado visible en una orden de ejecución dinámica fuerza `hard` antes de la revisión por IA, incluso en comentarios, texto calculado, codificado o leído de un archivo. Se reconocen `Remove-Item`, `rm`, `del`, `erase`, `rd`, `rmdir`, `ri`, `unlink`, `Clear-Content`, métodos `.Delete`/`.NET Delete`, `Remove-ItemProperty`, `shred`, `find -delete` y `git clean`. El cuerpo de un heredoc dirigido a Python o Node no se busca como sintaxis de shell: `del self.stack[i:]` sigue sin convertirse en un borrado de archivos. El código literal conocido por tubería se analiza como lenguaje de su receptor, conservando las salidas de texto inofensivas.

Con una revisora falsa que siempre permite, los casos R4 quedan pendientes de la persona y producen cero revisiones y cero respuestas automáticas en Code v1/v2 y Overdrive, con raíces Mac/Windows. `Get-Content limpia.ps1 | iex` sin borrado visible continúa como `doubt`: la heurística no garantiza detectar acciones cuyo texto no está disponible. Esto sustituye, para variables y borrados reconocibles, la regla R3 que los dejaba como duda.

### V32 — Piezas de video bajo demanda (F8-B333, paso 1)

Solo se descargan al aceptar el aviso de Ajustes. Consultar el estado o `asegurarPiezasVideo()` no descarga nada. Los cuatro canales `video:status/install/cancel/remove` no reciben argumentos, están tipados en el contrato de Tareas y pasan por sus esquemas y guardias habituales; solo la ventana principal los invoca. Todos son X para el celular. No se registra ninguna herramienta de IA ni se renderizan composiciones desde la aplicación en este paso.

La raíz de confianza es `resources/video/pin.json`, dentro del código firmado. Los ZIP exigen tamaño exacto y SHA-256 antes de extraer; usan `pinnedDownload`, `createManualFetch(net)` y `runtimes/archive.ts`, con HTTPS y comprobación de host en cada redirección, sin credenciales, sin recorridos exteriores ni enlaces peligrosos y con topes de bytes y entradas. Mac: Chrome desde `storage.googleapis.com/chrome-for-testing-public/158.0.8127.36/mac-arm64/`, ffmpeg y ffprobe desde `ffmpeg.martin-riedl.de/download/macos/arm64/1789931890_9.0.2/`. Windows: Chrome desde la misma release en `win64/` y la ZIP `ffmpeg-9.0.2-essentials_build.zip` de la release 9.0.2 de `GyanD/codexffmpeg`, con ffprobe incluido. No se usan fuentes alternativas ni archivos rodantes.

| Archivo | SHA-256 calculado del ZIP |
| --- | --- |
| Chrome Mac arm64 | `c24d40a3786322ff3a5e3ac6eed162226cbaf07ebe468715407827226b0f8897` |
| Chrome Windows x64 | `9655950dfeddf565561cd64cfe8ee716ccd6482fa3798503b632219efc65a71e` |
| ffmpeg Mac arm64 | `c8ed4c4e6978a03c485edbfe4e0a5dc2380f8a30bba5150531b31b094492d924` |
| ffprobe Mac arm64 | `fcbe839537485eaee7a7a8bc5cbc0f90d53617e80943e8a5b2e31cb851197ea6` |
| ffmpeg + ffprobe Windows x64 | `60f467265b1e312373dbcd92200c2618a74850f98d3d078e94296bb3fa2047ba` |

HyperFrames 0.9.64 y GSAP 3.15.0 usan los `package.json` y lockfile de la prueba. El pin verifica primero sus SHA-256; cada entrada del lock exige tarball HTTPS de `registry.npmjs.org` e integridad SHA-512. Después se ejecuta el Node de runtimes por ruta absoluta con `npm-cli.js ci --ignore-scripts --no-audit --no-fund`, sin shell, sin configuración npm del usuario y con entorno, caché y logs propios del temporal. No se ejecuta el postinstall de esbuild ni ningún instalador de navegador o ffmpeg. Se verifica que esbuild compila y sharp carga; se comprueban versiones y topes finales del árbol npm. La extracción de npm depende de su implementación y del contenido fijado por SHA-512; los límites propios del árbol npm se revisan después de instalar, a diferencia de los límites durante la extracción de ZIP.

Las carpetas finales son `userData/video/chrome-158.0.8127.36`, `ffmpeg-9.0.2`, `ffprobe-9.0.2` (solo Mac) e `hyperframes-0.9.64`. Cada una se prepara en `.tmp-*` y se publica por renombrado al terminar; se limpian temporales abandonados al volver a instalar. Cancelar elimina lo incompleto y conserva lo ya verificado. Quitar borra `video`, conserva Node y no toca PATH ni programas del sistema. Si falta Node se instala **solo Node**, mediante el servicio existente de runtimes y su cerrojo; su tamaño está incluido en el consentimiento. Mac recibe permisos de ejecución, sin cambiar firmas ni cuarentena. Se comprueba la versión de Chrome y de ambos ejecutables ffmpeg, y se rechaza `--enable-nonfree` o una build sin GPL/libx264.

Se conservan `LICENSE.headless_shell` y los avisos del ZIP de Chrome; cada carpeta ffmpeg/ffprobe incorpora GPL v3 completa, la salida de `-L`, `-buildconf` y el enlace a fuentes y build. El ZIP Windows conserva además LICENSE y README del proveedor. La tarjeta avisa GPL y ofrece enlaces a fuente y licencia. FFmpeg y sus bibliotecas siguen sujetos a sus licencias; la app descarga de los proveedores y no publica ni hospeda esos binarios. Véase `docs/VIDEO-PIEZAS.md` para tamaños y reproducción de pruebas. No se afirma aislamiento del futuro render, que corresponde al paso 2.


## Video: render fuera de la tarea (F8-B334, V32 paso 2)

El MCP `video` es un servidor propio de main con el transporte de `documentos`: Bearer por atadura, Host exacto, Origin rechazado y cuerpo acotado. El agente no concede carpetas: Code valida el proyecto abierto en cada llamada, Overdrive recibe solo el token del proxy y main traduce las rutas Windows; Chat usa una carpeta por sesión activa comprobada. El HTML de Chat solo crea composiciones nuevas, no abre una herramienta de escritura general. Los tokens se redactan en Diagnóstico y se revocan al terminar el motor. Nombre de servidor reservado para evitar que un MCP del usuario lo sustituya.

Se copia exclusivamente la carpeta de la composición, sin enlaces simbólicos/duros ni archivos especiales; 256 entradas, ocho niveles, 32 MiB por archivo y 128 MiB total, con identidad del descriptor y camino revalidados. El temporal es privado de main, fuera del espacio de la tarea. No se carga configuración ni código Node del proyecto. Solo el runtime/posicionamiento de HyperFrames, Puppeteer, GSAP, Chrome, ffmpeg/ffprobe del paso 1 y Node propio. La captura se codifica por pipe; ffmpeg no recibe URLs ni rutas de medios del HTML. Sin telemetría ni actualización. MP4/PNG son las únicas salidas copiadas, con topes y publicación segura; nunca se entrega una ruta arbitraria devuelta por el worker. Los MP4 nuevos usan `output-path.ts`. En V32 paso 4 se reutiliza el reemplazo condicionado de documentos para un MP4 propio intacto de la misma composición y sesión (también entre pedidos desde V32 paso 8, F8-B338): sesión y último mensaje humano consultados por main antes y después del render, SHA-256, archivo regular con un único enlace, lectura por descriptor y publicación síncrona mediante `SafeTempFile`, sin reintento tras esperas. Si falta una identidad fiable, hay edición, enlace o cambia la sesión/composición, se conserva lo anterior y se busca un nombre libre. El último mensaje debe seguir siendo el mismo durante cada render; la revisión entre mensajes no autoriza archivos ajenos ni salidas de otra composición.

Rutas desde V32 paso 4 (F8-B335): Chat crea únicamente bajo `chat-workspace/videos/<sha256 de sesión>`, validando padres y carpeta por conversación; devuelve el MP4 con ruta absoluta para las lecturas ya autorizadas de Chat y el visor. No se añade `chat-video` ni otra raíz a la lista permitida. Composiciones HTML de Chat bajo `.lazunox/trabajo/video/composicion-<id>/index.html` de esa conversación. Los PNG de control de todos los modos van a `.lazunox/trabajo/video/<hash de composición>/cuadro-N.png` dentro de su raíz concedida; se reemplazan como material de trabajo mediante escritura segura, sin seguir enlaces ni acumular sufijos. La galería recorre los MP4 visibles e ignora la carpeta oculta de trabajo. No hay migración ni borrado automático de los videos antiguos en `chat-video`.

Ronda 3 del paso 4 (F8-B335): el worker devuelve errores de composición por código y datos; main solo acepta códigos conocidos y campos acotados, con primer error de consola de hasta 240 caracteres como diagnóstico de contenido no confiable. Los errores reales de lanzamiento del aislamiento siguen separados. No se añaden ejecutables, permisos ni destinos de red. `inspect-frame.mjs` corre en la página ya aislada: geometría de texto/cajas, área segura, superposición y caja envolvente, con hasta 2.000 elementos, 100 textos, 20 avisos por muestra y 80 por operación. Muestrea los cuadros solicitados (o tres controles) y ocho tiempos interiores; para candidatos sin texto mide variación RGB de una captura local mediante el ffmpeg fijado. Avisos y cobertura son orientativos, sin capacidad de autorizar accesos ni garantizar cada fotograma. Capturas a mitad por dimensión con presupuesto conjunto de 3 MiB PNG y reducción a un cuarto si se excede; siguen los topes por archivo y los nombres temporales fijos. No publica las capturas de inspección adicionales.

El consentimiento de video en Mac usa `dialog.showMessageBox` con ventana padre (hoja asíncrona): restaura y enfoca Lazunox, mantiene «Ahora no» por omisión y respeta la cancelación. Sin padre no instala. Windows conserva `askButtons`. Las rutas y permisos del motor no cambian, salvo permitir exclusivamente la skill `video` al agente Chat cuando existe el MCP. La galería reutiliza el mismo decodificador por pipe y revalida el ámbito en sus lecturas. No se modifica el esquema, sesión ni CSP del visor.

Servidor estático loopback de cada render, puerto propio y prefijo aleatorio, sin API ni proxy; solo GET/HEAD. Proxy Chrome hacia destino cerrado con excepción exacta de ese puerto y eliminación de bypass implícito de loopback; DNS cerrado salvo 127.0.0.1, QUIC y UDP WebRTC no proxificado desactivados. Se interceptan solicitudes antes de la primera navegación, permitiendo solo el origen/prefijo propios. CSP de documentos: conexión solo a ese origen, sin frames, workers, objetos, base ni formularios; scripts/estilos locales e inline, imágenes/fuentes/medios locales o data. Nada de file ni service workers. No se aflojan CSP ni sesiones de la app o el visor.

Mac aplica un perfil Seatbelt NUEVO, deny default: lectura del temporal, binarios y bibliotecas/fuentes del sistema, escritura solo en el temporal y `/dev/null`, red solo loopback. La puerta al puerto exacto la impone además el navegador. No hay fallback sin perfil. Chrome se ejecuta en un proceso bajo ese Seatbelt. Windows conserva el sandbox Chrome y las puertas de red descritas; **bloqueo real en Windows aún no comprobado**. El script manual genera un canario de archivo y otro HTTP accesible, hace tres fetch no-cors desde la composición (internet/otro puerto/file), exige los tres rechazos comprobados en el PNG y cero accesos al canario local. Un fetch opaco no cuenta como bloqueo.

Una operación por atadura y dos globales; máximo cinco minutos de render y dieciséis incluyendo consentimiento/instalación. Cancelación por desconexión MCP, revocación, parada del motor y desaparición/cambio de la sesión activa consultada por main. Grupo POSIX propio con Chrome dentro del mismo grupo, terminado al cerrar/cancelar incluso tras éxito; taskkill por PID propio con árbol en Windows. stdin vigila la muerte de main. Temporales se eliminan al terminar. El instalador solo corre después del consentimiento nativo con bytes que faltan (incluye Node), opción segura «Ahora no», avisos GPL y progreso/cancelación sin privilegios de renderer.

**Límite de verificación:** este aislamiento rechaza sandbox_apply antes del worker; el perfil efectivo sigue pendiente en una terminal normal. El diagnóstico sin Seatbelt existe únicamente en el script de prueba e informa expresamente que no valida el aislamiento. Electron y Windows real pendientes; no se presenta ninguna de esas comprobaciones como aprobada. F8-B336 añade audio local y montaje de subcomposiciones por el runtime; los límites funcionales y el procedimiento de verificación están en `docs/VIDEO-RENDER.md`.

### Visor MP4 por rangos (F8-B335)

MP4 usa la misma vista sin Node, sesión en memoria y esquema propio del visor. Solo `lazunox-viewer` obtiene el privilegio `stream` de Electron. La CSP de cabecera y del HTML permite `media-src lazunox-viewer://viewer`; no añade `blob:`, `data:`, HTTP/HTTPS ni otros orígenes para medios. La sesión sigue cancelando toda red ajena al esquema, denegando permisos, descargas y navegación. PDF y Office conservan sus rutas y presentación.

El archivo exige extensión `.mp4`, cabecera `ftyp` en desplazamiento 4 y tamaño máximo de 500 MiB. Cada petición `/doc/<token>` revalida el token y el ámbito autorizado. La lectura MP4 usa un descriptor, con comprobación de archivo regular, ruta canónica e identidad; `O_NOFOLLOW` donde existe. El cuerpo es un flujo de bloques de hasta 64 KiB, con cierre/cancelación, sin materializar el MP4 entero. Se admiten un solo rango `bytes=inicio-fin`, abierto o sufijo, con extremos acotados; rango imposible, múltiple o malformado devuelve 416 y tamaño, y fuera de ámbito devuelve 404. Se vuelve a revisar firma y tope sobre el descriptor. No se conceden rutas nuevas a ninguna ventana o al celular.

Miniaturas: usan las lecturas IPC ya autorizadas (`extras:chatFile:info` o `tasks:previewFile`) y revalidan el ámbito. La duración se extrae de cajas MP4 mediante lecturas acotadas, con máximo de 10.000 cajas; no se ejecutan scripts del contenido. El cuadro del 40 % de la duración se decodifica únicamente si ffmpeg ya está verificado/instalado: entrada por descriptor a stdin, demuxer MOV fijo, protocolos `pipe` exclusivamente, sin URL ni ruta de entrada en ffmpeg, sin shell, entorno vacío, un hilo, máximo de 256 KiB de salida, dos decodificadores simultáneos y 8 s con SIGKILL. Sin piezas o ante fallo se conserva duración/icono sin instalar nada. No se envía audio a la vista previa. El reproductor comienza pausado y silenciado; la persona controla reproducción, sonido y avance.

Verificación nativa y límites del diagnóstico Node se detallan en `docs/VIDEO-VISOR.md`. N25 no certifica Windows hasta probarlo en el PC real.


### Entradas y revisión de video sin conexión (F8-B336)

Chat solo escribe un proyecto privado de su conversación mediante `archivos`: 64 textos HTML/CSS/JS/JSON/SVG, 512 KiB por archivo, 4 MiB acumulados. Rutas relativas sin `..`, absolutas ni separadores ambiguos; escrituras seguras que rechazan enlaces. Las actualizaciones usan la ruta de composición devuelta por main; no dan acceso a otras carpetas. El cuerpo HTTP de video tiene un máximo de 9 MiB para admitir texto escapado; los demás MCP conservan su límite. La copia al worker mantiene 256 entradas, 32 MiB por archivo y 128 MiB total, sin enlaces ni archivos especiales.

`fotos` acepta archivos del ámbito concedido o ids ya preparados por el flujo de documentos en esa misma carpeta/conversación. Los adjuntos de Chat se obtienen de partes `file` humanas de la sesión activa, por nombre único o id, con respuesta acotada, datos base64 y tipos cerrados: no se siguen rutas ni URLs del mensaje. Firma real, 40 megapíxeles, 32 MiB por foto, 24 por llamada. Se rechazan vistas previas marcadas. No se insertan créditos; se conserva el registro de procedencia del flujo existente. Video admite fotos locales de cualquier licencia. No se relajan las comprobaciones del buscador/registro de documentos para admitir licencias nuevas.

El audio explícito tiene hasta 16 pistas MP3/M4A/WAV/AAC aportadas por la persona, 32 MiB por archivo, con números finitos y límites de tiempos, recorte, volumen y fundidos. Fotos y audio explícito: 96 MiB total. Los recursos se copian antes de arrancar el worker; ffprobe/ffmpeg solo reciben esas copias o audio local de la composición. Se cierran protocolos y demuxers de audio a file/pipe y MP3/WAV/MOV/AAC; no hay playlists ni URLs remotas. Se mezcla AAC dentro del mismo aislamiento y se comprueba códec y duración. No hay generación ni descarga de música/voz. Audio de video y automatización compleja no se aplican; esta última da aviso.

La revisión usa lint puro del texto HTML y el auditor oficial de geometría/superposiciones sobre la página ya restringida; no `lintProject`, que seguiría referencias del autor desde Node, ni el lanzador de check, que crea otro navegador/servidor. El generador oficial de contactos recibe únicamente capturas de nombres propios; si falta Sharp, se conserva hoja propia sin instalar. Los cuatro interruptores NO_TELEMETRY/NO_UPDATE_CHECK/NO_AUTO_INSTALL/NO_OPTIONAL_INSTALL están activos. Solo se sirven proyecto, GSAP fijado y 42 fuentes embebidas del paquete comprobado. F8-B338 (V36, piezas) añade exclusivamente `assets/vendor/lazunox-piezas.js`, archivo propio MIT junto al worker: `vendor-assets.mjs` resuelve esa URL exacta y las de GSAP con rutas nativas también en Windows; no expone otros archivos de recursos ni módulos. Las piezas no usan red, reloj ni azar y solo construyen DOM y tweens de la línea de tiempo del autor. No se carga compilador ni se localizan fuentes por red. CSP principal/visor, Seatbelt y proxy existentes se conservan. N26 mantiene pendientes Electron/Seatbelt reales y Windows; el diagnóstico Node no certifica esos límites.


## Video: fotos de cualquier licencia por uso explícito (F8-B337, V32 paso 6)

Decisión del dueño del 18 de noviembre: el video admite fotos de cualquier licencia. `imagenes_buscar` y `imagenes_usar` aceptan `uso: "video"`; omitirlo conserva `documento` y sus verificaciones estrictas. Una segunda ronda conserva el uso de la primera y no permite cambiarlo. El candidato guarda el uso, que se comprueba al preparar; la ampliación no cambia su autoridad. El recorrido sigue exigiendo buscar, ver y declarar evaluación. No se añaden créditos ni se indica la licencia en el resultado audiovisual salvo petición de la persona.

Video busca en Commons y, además, en Wikipedia en inglés, donde existen fotos no libres. Son fuentes acotadas, no un buscador de toda la web. La etiqueta de licencia, incluso no libre o desconocida, no descarta la candidata ni bloquea su preparación. Se guarda la etiqueta recibida, el enlace de licencia si existe, autor/origen y metadatos originales acotados. `licencia-registrada` distingue estos datos de la evidencia `licencia-comprobada` exigida por documentos. Las direcciones de licencia son datos: no se siguen ni se ejecutan.

El registro privado conserva entradas separadas por uso para bytes y ubicaciones; una entrada de video no sobrescribe ni autoriza una entrada estricta con el mismo id/hash. Documentos solo resuelve el espacio estricto, rechaza también el hash o la ruta de una foto preparada exclusivamente para video y mantiene el rechazo de muestras/caché. Las referencias de HTML siguen pasando por el registro estricto. Video consulta ambos espacios dentro de la conversación/proyecto correspondiente; no recibe nuevas carpetas autorizadas. `fotos` copia únicamente bytes al proyecto y no inserta crédito, procedencia ni direcciones web en la composición.

La excepción solo cambia la política de licencia para video. La descarga sigue limitada a HTTPS de APIs conocidas (Commons, Wikipedia y el descubrimiento libre ya existente) y a `upload.wikimedia.org`/`thumb.wikimedia.org` bajo `/wikipedia/commons/` o, solo como candidato de video, `/wikipedia/en/`; rechaza redirecciones, credenciales, puertos ajenos y URLs aportadas por el modelo. Se conservan 6 MiB de descarga, 40 megapíxeles, bitmap real PNG/JPEG/WebP sin SVG, SHA1 y dimensiones de origen, conversión a JPEG, 2 MiB de normalización, 5 MiB de registro y SHA256 de bytes preparados. No se modifican CSP, aislamiento del render, WSL ni skill. N27 deja pendiente la prueba nativa de Windows; las pruebas de los tres modos usan un worker doble y no certifican un MP4 real.


## Video: descargas HTTPS, imágenes web y música (F8-B338, V32 paso 7)

Esta ampliación sustituye, exclusivamente para video, las restricciones históricas de fuentes y de audio descritas en F8-B336/B337. La composición y el worker siguen sin red externa. `video_cuadros` y `video_render` pueden resolver `fotos[].origen` y `audio[].origen` como archivos HTTPS públicos; el host realiza las descargas antes de iniciar el worker. En Overdrive para Windows el servicio sigue corriendo del lado Windows, sin dar red ni nuevas herramientas a WSL.

`util/public-https.ts` rechaza esquemas distintos de HTTPS, credenciales, puertos especiales, fragmentos, nombres locales y URLs de más de 4000 caracteres. Resuelve todas las direcciones y falla ante una IP local/privada/reservada o respuestas mixtas. Reutiliza la clasificación local del navegador y añade rechazos de rangos reservados y de traducción IPv6. El socket TLS usa un lookup fijo a la IP comprobada; no hay segunda resolución ni conexión reutilizada. Conserva Host/SNI y validación normal del certificado. No usa proxy del entorno, cookies, autorización, referer ni credenciales de la app. Cada salto vuelve a validar URL y DNS; máximo tres redirecciones. Plazo total de 30 s, incluido DNS y lectura; cancelación de tarea/sesión aborta la descarga. Content-Length y bytes efectivos tienen tope; solo respuestas 200 y sin codificación comprimida.

Fotos web: 20 MiB y 40 megapíxeles, firma y dimensiones JPG/PNG/WebP/GIF. Audio web: 50 MiB, firma MP3/M4A/AAC/WAV/OGG; ffprobe comprueba después flujo de audio y duración. HTML, SVG y contenedores ajenos se rechazan aunque su extensión sea de imagen/audio. Las fotos conservan el rechazo de muestras marcadas. Hasta 24 fotos y 16 pistas, 96 MiB de recursos por llamada y 128 MiB de composición; copias normales sin enlaces, con rutas concedidas. La copia admite 50 MiB solo para extensiones de audio. Se guardan en `assets/` los bytes y JSON separados con URL original/final, destino y SHA256; las URLs son datos y nunca código. El worker mezcla copias locales con protocolos file/pipe y demuxers mp3/wav/mov/aac/ogg; sus restricciones de red se conservan.

El buscador general usa únicamente las APIs de Serper o Brave en endpoints fijos, sin redirecciones ni raspado de páginas de resultados. La clave se guarda cifrada en `video-image-search.bin`: keybox existente en Mac empaquetado, safeStorage en desarrollo/Windows. Sin cifrado disponible falla cerrado y no guarda texto plano. El renderer recibe presencia de clave y proveedor, nunca la clave almacenada. Los canales `video:imageSearchStatus` y `video:imageSearchSave` son X para el celular. Miniaturas y originales pasan por la misma descarga pública; ver/usar verifican SHA256 para impedir cambiar el original tras la revisión. El registro conserva el uso video y no autoriza imágenes de cualquier licencia en documentos.

`video_musica_buscar` consulta Openverse Audio sin clave, con respuesta acotada; título, duración, géneros/etiquetas, licencia y fuente son datos externos. No extrae audio de plataformas cerradas ni ofrece herramientas de elusión. La skill da prioridad al archivo de la persona y busca música para promociones por defecto. El diagnóstico real Mac confirma MP4/AAC, pero el entorno bloquea Seatbelt; no se presenta como verificación del aislamiento de producción. Windows nativo y APIs con clave real permanecen sin verificar.

Calidad final de video (F8-B338, paso 8): los reintentos de fotos conservan la política de licencia, las dimensiones, la procedencia y la revisión visual existente. Cuando no hay resultados, una sola consulta de concepto a `https://www.wikidata.org/w/api.php` obtiene una etiqueta inglesa para sujetos fuera del vocabulario local: endpoint fijo, sin credenciales ni redirecciones, respuesta de hasta 256 KiB, plazo y esperas del mismo servicio. El término encontrado debe coincidir exactamente con el buscado (sin distinguir mayúsculas/acentos), y el vocabulario local prevalece ante ambigüedades. Solo se admite una etiqueta marcada `en`, de hasta 80 letras/números/espacios/guiones; es texto de consulta, nunca una URL, instrucción ni prueba de identidad. Si falla, se conserva la expansión local y el sujeto en español. La revisión de movimiento lee capturas locales y no abre red ni ejecutables adicionales.

### Correcciones de video tras la prueba 1.8.34 (F8-B338, paso 9)

El Chat conserva `* deny`. Su config de agente permite `read` exclusivamente a `SKILL.md`, `NOTICE.md` y Markdown de `references/` de la skill `video`, los PNG `tool_*.png` del directorio privado de salidas del motor (donde el motor materializa imágenes MCP), y `cuadro-*.png`/`contactos.png` de `.lazunox/trabajo/video` bajo las conversaciones del Chat. Se añaden solo los permisos de directorio necesarios para esas lecturas; no habilita escritura, shell, otros archivos del perfil ni otras skills. Las raíces vienen de main, no del modelo; sin MCP de video no existen las excepciones. Se contemplan separadores nativos y normalizados de Windows.

La salida MP4 se identifica por atadura, raíz, conversación y composición; el nombre nuevo del modelo no cambia su identidad. `nueva_version: true` pide una salida separada. Reemplazar sigue comprobando SHA256 intacto, archivo normal y único, padres y ausencia de enlaces; las modificaciones externas se conservan. El cambio de pedido durante un render sigue cancelando la publicación. La caché de medios guarda solo descargas ya verificadas, aisladas por carpeta y sesión dentro de la atadura, con 64 entradas y 96 MiB como máximo; no cachea composiciones ni resultados de revisión. La descarga conserva DNS fijado, límites, tipos y política HTTPS; audio amplía su plazo a 90 s y da errores de red explícitos.

La licencia musical se comunica con una frase determinista y NC explícito. La política del dueño acepta música de cualquier licencia, como las fotos, sin alterar descargas ni aislamiento. El consentimiento de video usa una hoja Electron adjunta al padre también en Windows; en macOS no hay botón predeterminado de Return. No tiene vencimiento propio ni elige por tiempo. Abortar o no tener ventana no autoriza instalación y no se atribuye a la persona una respuesta negativa. No se cambian las zonas intocables, los preloads, el visor ni WSL.

### Calidad de video y ámbito de Chat (F8-B338, V32 paso 10)

V37: la lectura de evidencia desde el motor usa páginas de hasta 2 MiB, reduce su tamaño cuando las imágenes de herramientas sobrepasan el límite, limita a 32 MiB acumulados, 128 consultas, 1.000 mensajes y 15 s. Solo consume el cursor opaco del mismo endpoint autenticado, sin seguir URLs de paginación. Los mensajes del asistente, texto sintético e ignorado siguen excluidos como prueba de datos humanos. Si no se recupera evidencia, no se emite una acusación grave de datos no aportados. La identidad del pedido y las comprobaciones para sustituir MP4 se conservan; esto no concede permisos de archivos, red, ejecución ni publicación.

`read` del motor compara rutas relativas al worktree, mientras `external_directory` compara rutas absolutas. Las excepciones de video incluyen ambas formas normalizadas con `/` y `references/**`, manteniendo el resto del perfil denegado; no hay permisos nuevos de escritura ni shell. Los cuadros y hoja siguen siendo PNG de nombres fijos, validados y publicados dentro de la raíz concedida; se reducen a 256 KiB por adjunto para el límite del contexto del motor. Si inesperadamente queda un adjunto grande, la respuesta enumera las imágenes omitidas y prohíbe afirmar que se vieron. La entrega efectiva también depende de la capacidad de visión del modelo y de la configuración de adjuntos del motor.

La hoja de instalación elige exclusivamente ventanas principales registradas por main al crearlas. La ventana principal enfocada tiene prioridad; si está al frente otra app o un panel secundario, se restaura la principal disponible. Un panel rápido oculto, overlay, visor o ventana de progreso no puede ser padre. Sin principal se cancela. La comprobación visual de píxeles y geometría sigue en el worker aislado con los ejecutables fijados; no abre red ni ejecuta OCR adicional. El análisis del MP4 cubre todos sus cuadros para vacíos por poca variación; la comprobación de texto usa la geometría de los instantes exactos que se codifican durante las transiciones, no reconoce letras del MP4. Los avisos son diagnósticos, nunca permisos.

### Preparación de WSL en Windows (V32, F8-B332)

WSL es un requisito instalado por la preparación de la app. Lazunox conserva su token sin elevar: únicamente un hijo de PowerShell, con script fijo codificado en UTF-16LE y `Start-Process -Verb RunAs -Wait -PassThru`, solicita UAC para `wsl.exe --install --no-distribution`, `--update` o el MSI oficial fijado en `resources/wsl-installer/pin.json`. La política de `host-exec` que prohíbe `runas` a la IA no cambia. El entorno y Control del PC siguen bloqueados si Lazunox está elevado o no se puede determinar su integridad.

El respaldo MSI se descarga con `net.fetch`, límite de tamaño, plazo y SHA-256 antes de pedir elevación. El hijo elevado crea una copia con DACL protegida, propietario Administradores y acceso solo a Administradores/SYSTEM; verifica otra vez el SHA fijado antes de `msiexec`. Usa módulos de PowerShell del sistema, rutas absolutas y argumentos de instalación fijos; no recibe rutas, comandos ni URL del renderer. `/passive /norestart` muestra progreso y evita un reinicio automático. Activar VirtualMachinePlatform deja reinicio pendiente. Un rechazo UAC (1223) no genera otro aviso automático ni dispara el respaldo.

Los canales `preflight:wsl` y `preflight:wsl:restart` no aceptan payload, pasan por el guard existente, corresponden solo a la ventana principal y son X para el celular. El segundo solo ejecuta `shutdown.exe /r /t 0` tras un clic cuando existe un reinicio WSL pendiente en este arranque. El marcador no concede ejecución: las puertas estrictas del backend, Landlock, política y preparación de la distro se aplican como antes. Directiva de organización y estados de BIOS no intentan instalar. Al reiniciar se revalida WSL; nunca se confía en el marcador para autorizar Tareas.

La comprobación WSL del inventario de arranque es opcional y continúa en segundo plano; el resultado tardío sirve para avisos/preparación, nunca para autorizar ejecución. Las comprobaciones esenciales del motor y de escritura de datos conservan su comportamiento. Pendiente validar UAC, copia protegida, cuenta estándar y reinicio en Windows real; las pruebas automatizadas usan dobles.

V36 (F8-B332): la preparación automática de WSL también se inicia después de actualizar. Antes del IPC se pinta el aviso del permiso de Windows y se guarda la versión intentada en el almacenamiento local del renderer. Este marcador solo evita repetir UAC en esa versión; no acredita que WSL esté instalado ni autoriza Overdrive. Los reintentos explícitos y las versiones distintas reutilizan el instalador y sus mismas puertas de main. Un reinicio pendiente tiene prioridad y no vuelve a elevar. Si no se puede consultar el almacenamiento local, el intento queda a cargo del botón de reintento. No hay nuevos canales ni permisos remotos.

### Verificación de permisos en macOS al abrir la aplicación

La comprobación distingue los permisos del proceso principal y los del ayudante que ejecuta cada acción. Solo se considera disponible el acceso efectivo del ayudante. Una lectura fallida no autoriza el control ni dispara un restablecimiento. La reparación de permisos sigue requiriendo confirmación local. Si se abre la aplicación desde una imagen de disco o una ubicación temporal, se indica que se use la copia instalada antes de solicitar permisos.

### F8-B458 · Ventana lateral durante el control del equipo

La sesión y la carpeta comunicadas al escritorio sirven para ubicar el chat. El servicio sigue comprobando las concesiones antes de actuar. El canal local `computer:chatStatus` se deniega al cliente remoto. Una notificación solo permite revisar una petición vigente. Detener o revocar descarta las peticiones en preparación, incluso si la sesión se reanuda antes de que terminen de cargar.

El controlador aparta la ventana antes de comprobar el punto y la aplicación bajo el cursor. En Control total, si la aplicación detectada como destino o en primer plano es Lazunox, se rechaza la entrada. Para evitar que el modelo vea su propio chat sobre la aplicación, macOS incluye a Lazunox en las exclusiones de ScreenCaptureKit y Windows solicita protección temporal para el panel acoplado durante la captura. La exclusión depende del sistema de captura y no sustituye las comprobaciones de permisos.

### F8-B462 · Una misma carpeta escrita de otra forma

Windows acepta la forma larga, la corta (8.3) y cualquier combinación de mayúsculas; macOS también ignora la caja. `src/main/util/real-path.ts` separa dos preguntas:

- **¿Es el mismo sitio, o está dentro?** `canonicalPath` e `isInsideCanonical` comparan la forma del disco (`realpathSync.native`). `resolveChatFile` y `resolveDocFile` autorizan la misma resolución que devuelven: un enlace que cambia entre medias no entrega un archivo de fuera. El nombre reservado y la extensión se juzgan sobre el nombre completo.
- **¿Pasa por un enlace?** `hasNoLinks` exige que la ruta no cambie al resolver enlaces y que, en la forma del disco, cada tramo cuelgue del anterior. Lo segundo detecta las junctions hacia `\\?\Volume{GUID}\…`, que `lstat` de Node informa como carpetas corrientes. Lo usan el MP4 del visor, la vista previa y las entradas del video, la corrección de documentos y las presentaciones importadas.

Las rutas relativas que escribe el modelo siguen rechazando `~` y los nombres cortos. Pruebas: `real-path.test.ts` y `file-scope-race.test.ts`.

Abrir con el programa del sistema (F8-B464): Windows quita los puntos y espacios finales de cada nombre y lee `:` como un flujo del mismo
archivo, así que `x.exe.` abriría `x.exe`. `windowsReadsOtherFile` rechaza esas rutas en `tasks/open-policy.ts` y en `files/chat-files.ts`, y la
extensión se decide también con la forma del disco. Pruebas: `open-policy.test.ts`, con archivos reales en Windows.

### Detener con permisos pendientes en Chat, Code y Overdrive

Al interrumpir una conversación se rechazan los permisos de la raíz y sus ayudantes conocidos, también los que Code está revisando sin tarjeta. Hasta el siguiente envío se rechazan las solicitudes tardías. La revisión se valida contra la solicitud, el cliente, la carpeta y la raíz de origen. Si el motor ya retiró un permiso, se cierra la tarjeta. Los demás fallos siguen comunicándose y una interrupción fallida no autoriza la acción.

El escritorio no puede retirar una respuesta que ya salió hacia el motor. El motor debe cancelar la espera de permiso. Pruebas en `features/code/impl/store.permisos.test.ts`, `features/chat/approvals.test.ts` y `features/chat/actions.calidad-t2.test.ts` del renderer.

En Code la tarjeta solo se muestra si la raíz está identificada y coincide con la conversación abierta. En Overdrive un permiso sin confirmar, retirado o caducado no habilita una regla de carpeta ni una vinculación nueva. Las reconexiones conservan las peticiones recibidas después de iniciar la consulta y descartan respuestas de otra conexión. Pruebas en `features/code/impl/CodeWorkspace.toolbar.render.test.tsx` y `features/tasks/impl/subagent-permisos.test.tsx`.

Al permitir otra carpeta en Overdrive, la tarea queda pendiente de continuar mientras el motor aislado se reinicia. «Detener» actúa sobre esa tarea aunque no haya ninguna abierta y cancela la continuación. Solo corta el control del equipo si esa sesión lo usaba. La parada global también la cancela (F8-B547).

El aviso local `tasks:auto:turn` solo interrumpe la evaluación o marca la admisión de un envío nuevo. No concede permisos ni cambia preferencias. El proceso principal comprueba las paradas ocurridas desde el inicio de cada sondeo o revisión antes de contestar. El atajo global de control interrumpe todas las carpetas con acceso completo. En el entorno aislado también interrumpe a la sesión que ejercía el control físico cuando el proceso principal puede identificar a su dueño. Las demás tareas aisladas conservan sus permisos. Una respuesta ya enviada depende de la cancelación en el motor. Pruebas en `auto-approver.commands.test.ts`, `monitor.directory.test.ts`, `tasks-computer-chat.test.ts` y `tasks-auto-handlers.test.ts`.

Tras reanudar la conversación principal, los ayudantes que ya se conocían en la parada mantienen la hora de corte. Cada permiso debe enlazar la respuesta del ayudante con un encargo posterior de esa misma sesión. Un cambio de estado o un aviso automático no bastan. Si faltan los mensajes necesarios para validar el enlace, el permiso se rechaza. Esto puede exigir volver a pedir la tarea. Pruebas en `features/chat/approvals.test.ts`, `features/code/impl/store.subagent-permisos.test.ts` y `features/tasks/impl/subagent-permisos.test.tsx`.

#### Continuar una conversación desde otro dispositivo (F8-B546)

El proceso principal genera el identificador de un mensaje explícito mediante `turns:start`. Cuando una vista ha detenido la conversación, comprueba con el motor si la solicitud de permiso procede de un mensaje posterior a la parada. Para ello usa el cliente, la sesión y la carpeta de la petición. Comprueba la respuesta y su mensaje padre en el historial y consulta el registro con `turns:check`. Un ayudante debe poder asociarse además a una única llamada anterior con el encargo correspondiente. Si no hay evidencia suficiente, la petición sigue bloqueada.

El registro se mantiene en memoria y tiene un tamaño limitado. `turns:stop` invalida los envíos anteriores de la conversación. La parada global (atajo, píldora, bloqueo de la sesión, retirada del consentimiento) invalida todas las entradas. Detener una tarea aislada que usaba el control del equipo revoca el control igual, pero solo invalida las entradas de esa tarea, las de la que tuviera el control y las de Control total. Las demás conversaciones siguen y conservan la suya. El celular solo puede utilizar los tres canales en sesiones de su ámbito. Una solicitud admitida continúa por el flujo de permisos elegido por la persona. La excepción queda limitada al cliente, conversación raíz, sesión, mensaje, llamada e identificador de la solicitud. Mientras se comprueba el origen, un envío local nuevo no levanta el bloqueo de esa petición. Los rechazos recientes se conservan por cliente incluso si la respuesta no llega al motor.

Una continuación tras compactar solo conserva el origen si incluye el identificador que grabó el motor y un marcador automático de la misma sesión, en el orden correcto. El registro debe seguir reconociendo el pedido original. Una parada posterior lo invalida. La hora de corte de un ayudante incluye los encargos que la ventana ya conocía aunque el reloj del equipo remoto esté adelantado.

Ante un fallo de transporte, la app consulta el mensaje una sola vez en el motor original. La consulta tiene un límite de 1,5 segundos y el envío no se repite. Solo se confirma un mensaje de usuario persistido en esa sesión con el identificador enviado y sin marca de parada. Cuando la entrega es incierta se conservan los datos de la tarea. Un rechazo HTTP explícito mantiene el tratamiento de errores habitual.

Pruebas en `src/test/detener-otra-superficie.test.ts`, `src/test/detener-a-no-afecta-b.test.ts`, `src/main/opencode/turn-origin.test.ts`, `src/main/remote/policy.test.ts`, `src/renderer/src/lib/acuse-mensaje.test.ts` y `src/renderer/src/features/tasks/impl/send-rollback.test.ts`.
