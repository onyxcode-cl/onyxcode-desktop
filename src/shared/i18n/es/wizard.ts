export const wizard = {
  'wizard.header': 'Conectar tu IA · Paso {step} de {total}',
  'wizard.skip': 'Saltar',
  'wizard.back': 'Atrás',
  'wizard.tryExample': 'Probar con un ejemplo',
  'wizard.sampleTask': 'Crea en el Escritorio una carpeta llamada «Mi primera tarea» y dentro un archivo de texto con un saludo.',
  'wizard.start': 'Empezar',
  'wizard.continue': 'Continuar',
  'wizard.stepTitle.bundled': 'Todo listo para empezar',
  'wizard.stepTitle.install': 'Falta el programa de la IA',
  'wizard.stepTitle.auth': 'Conecta tu IA',
  'wizard.stepTitle.model': 'Elige tu modelo',
  'wizard.stepTitle.modes': 'Cómo puedes usarlo',
  'wizard.stepTitle.modes.win': 'Cómo puedes usarlo',
  'wizard.stepTitle.permissions': 'Permisos de tu Mac',
  'wizard.fullControl': 'Control total del Mac',
  'wizard.fullControl.win': 'Control total del PC',
  'wizard.fullControlShort': 'Control total',
  'wizard.connectTasksNotice':
    'Cualquiera de estos servicios sirve en todos los modos. Solo {tasks} con «Una carpeta» exige Go o los modelos gratuitos; para usar otro servicio ahí, elige {fullControl}.',
  'wizard.connectTasksNotice.win': 'Cualquiera de estos servicios sirve en todos los modos.',
  'wizard.connectTermsNotice': 'Debes respetar los términos de los servicios de IA que conectes, incluidos Zen y Go si los utilizas.',

  'wizard.opencode.bundledLead': '{app} incluye su propio motor (Lazunox Motor): no tienes que instalar nada.',
  'wizard.opencode.included': 'Incluido: Lazunox Motor{version}',
  'wizard.opencode.starting': 'Iniciando Lazunox Motor…',
  'wizard.opencode.running': 'Lazunox Motor está en marcha.',
  'wizard.opencode.externalStarting': 'Iniciando el motor externo…',
  'wizard.opencode.externalRunning': 'El motor externo está en marcha.',
  'wizard.opencode.externalInstall': 'Cómo instalar una herramienta externa compatible',
  'wizard.opencode.ownCliHint': 'Si ya tienes un programa externo compatible, puedes elegirlo aquí.',
  'wizard.opencode.useMyCli': 'Usar un programa que ya tengo…',
  'wizard.opencode.retry': 'Reintentar',
  'wizard.opencode.leadFound': '{app} detectó un motor externo en este Mac.',
  'wizard.opencode.leadFound.win': '{app} detectó un motor externo en este PC.',
  'wizard.opencode.leadMissing':
    'Para recuperar Lazunox Motor en este Mac, vuelve a instalar {app}. También puedes elegir un programa externo compatible.',
  'wizard.opencode.leadMissing.win':
    'Para recuperar Lazunox Motor en este PC, vuelve a instalar {app}. También puedes elegir un programa externo compatible.',
  'wizard.opencode.searching': 'Buscando Lazunox Motor…',
  'wizard.opencode.foundTitle': 'Motor externo encontrado{version}',
  'wizard.opencode.versionSuffix': ' (versión {version})',
  'wizard.opencode.versionMismatch': 'Esta versión de {app} se probó con Lazunox Motor {sdk}. Con otra versión puede haber diferencias.',
  'wizard.opencode.notFound': 'No se encontró Lazunox Motor.',
  'wizard.opencode.installHint':
    'Este comando instala la herramienta externa que figura abajo. {app} solo copia el comando. Revísalo antes de pegarlo en Terminal.',
  'wizard.opencode.installHint.win':
    'Este comando instala la herramienta externa que figura abajo y requiere Node.js. {app} solo copia el comando. Revísalo antes de pegarlo en PowerShell.',
  'wizard.opencode.copied': 'Comando copiado',
  'wizard.opencode.copyInstall': 'Copiar comando de instalación',
  'wizard.opencode.openDocs': 'Abrir instrucciones',
  'wizard.opencode.pickBinary': 'Elegir el programa…',

  'wizard.auth.lead': 'Para responder, la IA necesita un modelo. Puedes empezar ahora mismo, sin cuenta ni tarjeta.',
  'wizard.auth.freeTitle': 'Empezar gratis',
  'wizard.auth.free': 'Gratis',
  'wizard.auth.freeChosen': 'Modelo gratuito elegido',
  'wizard.auth.freeDescription':
    'Sin cuenta, sin clave y sin tarjeta. El servicio de IA puede cambiar la disponibilidad y los límites de uso. Puedes elegir otro modelo en Ajustes › Modelos.',
  'wizard.auth.freeUse': 'Usar el modelo gratuito',
  'wizard.auth.freeUnavailable': 'Ahora mismo no hay modelos gratuitos disponibles. Prueba otro servicio o inténtalo más tarde.',
  'wizard.auth.paid': 'Con suscripción',
  'wizard.auth.goConnected': 'Go conectado',
  'wizard.auth.goDescription':
    'Suscripción de pago con modelos abiertos para programar. Úsala solo si ya la tienes: copia tu clave de acceso y pégala aquí. Se guarda solo para {app}, en un lugar protegido de tu equipo.',
  'wizard.auth.getKey': 'Obtener mi clave de acceso',
  'wizard.auth.learnGo': 'Conocer Go',
  'wizard.auth.otherTitle': 'Otro servicio de IA',
  'wizard.auth.otherDescription': 'Usa la clave de acceso de otro servicio de IA, o inicia sesión con tu cuenta.',
  'wizard.auth.waitingServer': 'Esperando a que la IA termine de iniciar… Si tarda mucho, cierra y vuelve a abrir {app}.',
  'wizard.auth.catalogError': 'No se pudo cargar la lista de servicios de IA: {error}',
  'wizard.auth.loadingProviders': 'Cargando servicios de IA…',
  'wizard.auth.noOthers': 'No hay otros servicios de IA disponibles ahora mismo.',
  'wizard.auth.providerConnected': '{name} conectado',

  'wizard.model.lead':
    'Es el modelo (el «cerebro») que responderá en tus chats y tareas cuando no elijas otro. Puedes cambiarlo cuando quieras en Ajustes › Modelos.',
  'wizard.model.default': 'Modelo predeterminado',

  'wizard.modes.lead': 'Cambias de modo desde la barra lateral (⌃Tab recorre los cuatro).',
  'wizard.modes.lead.win': 'Cambias de modo desde la barra lateral (Ctrl+Tab recorre los tres).',
  'wizard.modes.chat': 'Conversaciones generales con el modelo, sin tocar tus archivos.',
  'wizard.modes.code': 'Un agente de programación que trabaja sobre la carpeta de tu proyecto.',
  'wizard.modes.tasks': 'Trabajo autónomo sobre tus documentos y carpetas, con permisos que tú apruebas.',
  'wizard.modes.routines': 'Tareas programadas que se ejecutan solas a la hora que elijas.',

  'wizard.permissions.lead': '{app} no pide ningún permiso especial de macOS al empezar.',
  'wizard.permissions.intro': 'Solo si activas «{mode}» en una tarea, macOS te pedirá dos permisos:',
  'wizard.permissions.accessibility': 'Accesibilidad',
  'wizard.permissions.accessibilityHint': '(mover el ratón, hacer clic y escribir) y',
  'wizard.permissions.screen': 'Grabación de pantalla',
  'wizard.permissions.screenHint': '(ver lo que hay en pantalla).',
  'wizard.permissions.review': 'Puedes revisarlos o quitarlos en Ajustes del Sistema › Privacidad y seguridad.',
  'wizard.stepTitle.setup': 'Todo listo',
  'wizard.setup.lead':
    'Las herramientas que faltan se terminan de instalar solas mientras usas {app}. Lo que dejaste para más tarde (como los permisos) lo activas desde Ajustes › Diagnóstico › «Instalar o activar piezas». Ya puedes empezar.',
  'wizard.setup.lead.win':
    'Las herramientas que faltan se terminan de instalar solas mientras usas {app}. Si algo queda pendiente, lo ves en Ajustes › Diagnóstico › «Instalar o activar piezas». Ya puedes empezar.',
  'wizard.welcome.title': 'Bienvenido a {app}',
  'wizard.welcome.tagline': 'Un asistente de IA que conversa contigo y hace tareas en tu propio computador.',
  'wizard.welcome.madeBy': 'Hecho por {maker}',
  'wizard.perms.restart.title': '¿Ya activaste Grabación de pantalla?',
  'wizard.perms.restart.body':
    'Si macOS te pidió volver a abrir {app}, guarda tu trabajo y reinicia la app. Si aún está desactivado, usa «Dar permisos».',
  'wizard.perms.restart.button': 'Reiniciar {app}',
  'wizard.perms.location.translocated':
    '{app} está corriendo desde un lugar temporal de macOS (App Translocation), así que los permisos no se guardan bien. Mueve {app} a la carpeta Aplicaciones, ciérrala y ábrela desde ahí.',
  'wizard.perms.location.volume':
    '{app} está corriendo desde el instalador (.dmg). Arrastra {app} a la carpeta Aplicaciones, expulsa el instalador, ciérrala y ábrela desde Aplicaciones.',
  'wizard.perms.help.toggle': 'Los permisos no se activan',
  'wizard.perms.help.previous': 'Si ya diste permiso, macOS podría estar reconociendo una versión anterior de {app}.',
  'wizard.perms.help.intro':
    'Abre {app} desde Aplicaciones. Si el interruptor ya está activo, vuelve a abrir la app. Tras una actualización, macOS puede conservar el permiso de una firma anterior.',
  'wizard.perms.help.repair':
    'Si sigue igual, revisa qué permisos de {app} se pueden restablecer. Verás una confirmación antes de cambiar nada.',
  'wizard.perms.help.review': 'Reparar permisos…',
  'wizard.perms.confirm.title': '¿Restablecer los permisos pendientes de {app}?',
  'wizard.perms.confirm.both': 'Accesibilidad y Grabación de pantalla',
  'wizard.perms.confirm.accessibility': 'Accesibilidad',
  'wizard.perms.confirm.screen': 'Grabación de pantalla',
  'wizard.perms.confirm.detail':
    'Se borrará la decisión de macOS sobre {permissions} solo para {app}. Tendrás que autorizar el acceso de nuevo. Los demás permisos y las otras aplicaciones se conservan.',
  'wizard.perms.confirm.reset': 'Restablecer',
  'wizard.perms.result.working': 'Comprobando los permisos pendientes…',
  'wizard.perms.result.reset': 'Se restablecieron los permisos que seguían pendientes. Revisa el acceso actual en Privacidad y seguridad.',
  'wizard.perms.result.partial': 'Solo se restableció Accesibilidad. Revisa qué permisos siguen pendientes en Privacidad y seguridad.',
  'wizard.perms.result.unavailable':
    'No se restableció ningún permiso. Vuelve a la ventana de {app} y revisa los permisos. Si hace falta, abre la app desde Aplicaciones.',
  'wizard.perms.result.failed':
    'macOS no pudo restablecer el permiso. En Privacidad y seguridad, quita {app} de la lista del permiso pendiente y vuelve a añadirla desde Aplicaciones.',
  'wizard.perms.result.busy': 'Hay otra solicitud en curso. Termínala antes de volver a intentarlo.',
  'wizard.perms.help.restart': 'Reiniciar {app}',
  'preflight.laterHint': 'Lo que dejes para más tarde lo instalas o activas desde Ajustes › Diagnóstico › «Instalar o activar piezas».',
  'settings.diag.components.open': 'Instalar o activar piezas',
  'preflight.step.install': 'Paso {n} de {total} · Instalar lo necesario',
  'preflight.step.perms': 'Paso {n} de {total} · Permisos de macOS',
  'preflight.acceptAll': 'Aceptar todo e instalar',
  'preflight.acceptAll.subtitle': 'Un clic y {app} descarga e instala todo lo que necesita. Si prefieres, elige qué instalar.',
  'preflight.acceptAll.size':
    'Se descargarán unos {size} en total, de GitHub y nodejs.org; se comprueba que sean auténticos y no pide contraseña de administrador.',
  'preflight.acceptAll.size.win':
    'Se descargarán unos {size} en total, de GitHub y nodejs.org; se comprueba que sean auténticos. Lazunox pide permiso de administrador solo para instalar o actualizar WSL.',
  'preflight.firstRun.subtitle':
    '{app} prepara automáticamente las herramientas que faltan. Aquí puedes ver su avance y continuar mientras terminan.',
  'preflight.acceptAll.progress': 'Listas {done} de {total}',
  'preflight.custom.show': 'Elegir qué instalar',
  'preflight.custom.hide': 'Volver al botón único',
  'preflight.state.click': 'Falta tu clic',
  'preflight.perms.title': 'Permisos de macOS',
  'preflight.perms.intro':
    'Accesibilidad deja que {app} mueva el ratón y escriba por ti; Grabación de pantalla, que vea lo que hay en pantalla. Acceso a tus archivos es opcional. Cada botón abre el panel correcto de Ajustes del Sistema.',
  'preflight.perms.note':
    'Los permisos de macOS se activan a mano, cuando los necesites. Puedes dejarlos para más tarde: se piden al usar «Control total» o desde Ajustes › Diagnóstico.',
  'preflight.c.trust': 'Confiar en la firma de {app}',
  'preflight.hint.trust.missing':
    'Permite que macOS confíe en este certificado para firmar código. Puede ayudar a conservar los permisos al actualizar {app}. macOS puede pedirte la contraseña.',
  'preflight.hint.trust.denied': 'macOS tiene una regla que rechaza esta firma. Puedes revisarla en Acceso a Llaveros.',
  'preflight.hint.trust.custom': 'Este certificado tiene reglas propias. Para conservarlas, revísalas en Acceso a Llaveros.',
  'preflight.hint.trust.unknown': 'No pudimos leer la confianza de la firma. Vuelve a comprobarla desde Ajustes › Diagnóstico.',
  'preflight.error.trust': 'No pudimos confirmar el cambio. Vuelve a comprobarlo desde Ajustes › Diagnóstico.',
  'preflight.size.zero': 'No se descarga nada: solo se registra la firma y macOS te pide tu contraseña una vez.',
  'settings.diag.trust.title': 'Confianza en la firma de {app}',
  'settings.diag.trust.desc':
    'El certificado de {app} tiene permiso para firmar código. Al actualizar, macOS puede pedirte que vuelvas a conceder algunos permisos.',
  'settings.diag.trust.remove': 'Quitar confianza en la firma de {app}',
  'settings.diag.trust.removing': 'Quitando…',
  'settings.diag.trust.failed': 'No pudimos confirmar el cambio. Vuelve a comprobar la firma.',
  'preflight.title': 'Preparando {app}',
  'preflight.subtitle.blocking': 'Falta algo imprescindible para que {app} funcione. Aquí puedes arreglarlo.',
  'preflight.subtitle.optional':
    'Ya puedes usar {app}. Queda algo pendiente que no es imprescindible: resuélvelo ahora o déjalo para más tarde (también está en Ajustes › Diagnóstico).',
  'preflight.subtitle.optional.pick':
    'Ya puedes usar {app}. Esto es opcional: marca lo que quieras e instálalo ahora, o déjalo para más tarde (también está en Ajustes › Diagnóstico).',
  'preflight.checking': 'Revisando tu equipo…',
  'preflight.size': 'Se descargarán unos {size}.',
  'preflight.size.none': 'No hay nada marcado: no se descargará nada.',
  'preflight.size.mb': '{n} MB',
  'preflight.size.gb': '{n} GB',
  'preflight.install': 'Instalar lo marcado',
  'preflight.installing': 'Instalando…',
  'preflight.retry': 'Reintentar',
  'preflight.recheck': 'Revisar de nuevo',
  'preflight.copy': 'Copiar detalle',
  'preflight.copied': 'Detalle copiado',
  'preflight.continueAnyway': 'Más tarde',
  'preflight.continue': 'Continuar',
  'preflight.continueBackground': 'Continuar mientras termina',
  'preflight.cannotSkip': 'No se puede omitir: sin esto {app} no funciona.',
  'preflight.allReady': 'Todo listo.',
  'preflight.engine.pick': 'Elegir motor…',
  'preflight.perms.grant': 'Dar permisos',
  'preflight.perms.showApp': 'Mostrar {app}',
  'preflight.perms.guide':
    'Si {app} no aparece en la lista, pulsa «Mostrar {app}» y arrastra la app desde Finder. Revisa la selección al volver.',
  'preflight.state.ready': 'Listo',
  'preflight.state.missing': 'Falta',
  'preflight.state.downloading': 'Instalando…',
  'preflight.state.failed': 'No se pudo',
  'preflight.state.pending': 'Pendiente',
  'preflight.progress': '{pct} %',
  'preflight.version': 'versión {v}',
  'preflight.c.storage': 'Carpeta de datos',
  'preflight.c.disk': 'Espacio en disco',
  'preflight.c.engine': 'Motor de agentes',
  'preflight.c.craft': 'Diseñador de documentos (ArtCraft)',
  'preflight.c.runtimes': 'Node.js y uv (para conectar tu correo y calendario)',
  'preflight.c.sandbox': 'Entorno aislado de Overdrive',
  'preflight.c.helper': 'Ayudante de control del equipo',
  'preflight.c.perms': 'Permisos de macOS',
  'preflight.c.files': 'Acceso a tus archivos (opcional)',
  'preflight.hint.files.denied':
    'Permite que {app} lea tus carpetas sin preguntar carpeta por carpeta (Documentos, Escritorio, Descargas…). Es un permiso amplio: puedes dejarlo apagado y {app} te preguntará carpeta por carpeta. Tras activarlo, macOS puede pedir reiniciar {app}.',
  'preflight.hint.files.unknown':
    'No se pudo comprobar el Acceso total al disco. Es opcional: si lo dejas apagado, {app} te preguntará carpeta por carpeta.',
  'preflight.files.open': 'Abrir Ajustes del Sistema',
  'preflight.files.restart': 'Reiniciar {app}',
  'preflight.c.location': 'Ubicación de la app',
  'preflight.hint.engine.not-found':
    'No se encontró el motor que viene con la app. Reinstala {app} desde el instalador o elige un motor ya instalado.',
  'preflight.hint.engine.not-responding': 'El motor está pero no responde. Reinstala {app} desde el instalador o elige otro motor.',
  'preflight.hint.craft.missing':
    'Opcional, para crear y ver Word, Excel, PowerPoint y PDF con buen diseño. Se descarga de GitHub (unos {mb} MB) y se verifica antes de usarlo.',
  'preflight.hint.craft.incomplete':
    'Hay piezas que faltan o están dañadas; se vuelven a descargar (unos {mb} MB) y se verifican antes de usarlas.',
  'preflight.hint.runtimes.missing':
    'Dos programas pequeños que usan los conectores de correo, calendario y archivos. Se descargan una sola vez (unos {mb} MB) de nodejs.org y github.com y se comprueba que son los archivos auténticos antes de usarlos. No pide contraseña de administrador. Sin ellos todo lo demás funciona.',
  'preflight.hint.runtimes.broken':
    'Hay piezas que faltan o están dañadas; se vuelven a descargar (unos {mb} MB) de nodejs.org y github.com y se verifican antes de usarlas.',
  'preflight.hint.sandbox.needsSetup':
    'Opcional, solo para Overdrive. Se prepara una sola vez (unos 2 GB de disco), con lo que ya trae la app.',
  'preflight.hint.sandbox.broken': 'Opcional, solo para Overdrive. El entorno está dañado; se vuelve a preparar con lo que trae la app.',
  'preflight.hint.sandbox.other':
    'Necesita activar funciones de Windows (WSL o virtualización). Los pasos están en Overdrive; puedes continuar y hacerlo después.',
  'preflight.hint.helper.not-found': 'No se encontró el ayudante de control de {app}. Reinstala la app para poder controlar el equipo.',
  'preflight.hint.perms.both':
    'Revisa primero Control de dispositivos y acceso a los datos (Accesibilidad) y después Grabación de pantalla. Cada clic revisa solo un permiso.',
  'preflight.hint.perms.accessibility': 'Revisa Control de dispositivos y acceso a los datos (Accesibilidad) en Privacidad y seguridad.',
  'preflight.hint.perms.both-adhoc':
    'Esta copia de {app} tiene una firma local que cambia al compilar. Aunque los interruptores aparezcan activos, macOS puede reconocer la versión anterior. Revisa primero Control de dispositivos y acceso a los datos (Accesibilidad) y luego Grabación de pantalla.',
  'preflight.hint.perms.accessibility-adhoc':
    'Esta copia de {app} tiene una firma local que cambia al compilar. Revisa Control de dispositivos y acceso a los datos (Accesibilidad) para esta versión.',
  'preflight.hint.perms.screen': 'Accesibilidad lista. Revisa Grabación de pantalla para {app}.',
  'preflight.hint.perms.screen-adhoc':
    'Accesibilidad lista. La firma local de {app} cambia al compilar. Revisa Grabación de pantalla para esta versión.',
  'preflight.hint.perms.both-helper':
    'La app y el ayudante de control detectan permisos distintos. Concede solo el que falte. Si ambos ya están activos, cierra y vuelve a abrir {app} desde Aplicaciones.',
  'preflight.hint.perms.accessibility-helper':
    'La app reconoce Accesibilidad, pero el ayudante aún no puede controlar el equipo. Revisa el acceso de esta copia.',
  'preflight.hint.perms.screen-helper':
    'La app reconoce Grabación de pantalla, pero el ayudante aún no tiene acceso a la pantalla. Revisa el acceso de esta copia.',
  'preflight.hint.perms.unknown': 'No se pudieron comprobar los permisos. Pulsa «Revisar de nuevo».',
  'preflight.hint.location.translocated':
    '{app} corre desde un lugar temporal de macOS, así que los permisos no se guardan bien. Muévela a Aplicaciones y ábrela desde ahí.',
  'preflight.hint.location.volume':
    '{app} corre desde el instalador (.dmg). Arrástrala a Aplicaciones, expulsa el instalador y ábrela desde ahí.',
  'preflight.hint.location.elsewhere':
    '{app} no está en la carpeta Aplicaciones. Arrástrala allí y ábrela desde ahí: así macOS recuerda los permisos y puede actualizarla.',
  'preflight.hint.disk.low-space':
    'No hay espacio libre suficiente para instalar lo que falta. Libera espacio en el disco o déjalo para más tarde.',
  'preflight.hint.storage.not-writable':
    '{app} no puede escribir en su carpeta de datos. Revisa los permisos de tu usuario sobre esa carpeta y pulsa «Reintentar».',
  'preflight.hint.generic.essential': 'Falta este componente y {app} lo necesita.',
  'preflight.hint.generic.optional': 'Este aviso no impide usar {app}.',
  'preflight.error.engine': 'No se pudo reiniciar el motor. Reinstala {app} desde el instalador.',
  'autoinstall.running': 'Preparando herramientas… {pct} %',
  'autoinstall.waiting': 'No se pudo descargar. {app} lo reintenta solo en unos minutos.',
  'autoinstall.offline': 'Sin internet. {app} prepara las herramientas cuando vuelva la conexión.',
  'autoinstall.nodisk': 'No hay espacio suficiente para preparar las herramientas. Libera espacio y pulsa «Reintentar».',
  'autoinstall.hide': 'Ocultar aviso',
  'autoinstall.state.running': 'Preparando… {pct} %',
  'preflight.failed.title': 'No se pudo instalar «{name}»',
  'settings.diag.components.title': 'Estado de componentes',
  'settings.diag.components.desc': 'Qué está listo y qué falta para que {app} funcione. También sale en el informe exportado.',
  'settings.diag.components.recheck': 'Revisar de nuevo',
  'settings.diag.components.checking': 'Revisando…',
  'settings.diag.components.error': 'No se pudo revisar los componentes.',
  'wizard.auth.engineFailed': 'La IA no pudo iniciar. Pulsa «Reintentar»; si sigue igual, reinstala {app}.',
  'wizard.setup.permsLater':
    'Permisos de macOS: solo si usas «{mode}», {app} te los pedirá en ese momento. No tienes que hacer nada ahora.',
  'wizard.example.title': 'Probar con un ejemplo',
  'wizard.example.body': 'Mira cómo funciona con una tarea de ejemplo ya escrita: «{sample}» Solo tendrás que enviarla.',
  'wizard.welcome.start': 'Empezar',
  'wizard.welcome.step': 'Paso 1 de {total}',
  'wizard.welcome.greetingNote': 'Son unos pasos cortos: instalar lo necesario y conectar tu IA. Puedes empezar gratis.',
  'wizard.welcome.greetingNote.connect': 'Ahora vamos a conectar tu IA. Puedes empezar gratis.',
  'wizard.welcome.greetingNote.perms':
    'Son unos pasos cortos: instalar lo necesario, activar los permisos (solo en Mac) y conectar tu IA. Puedes empezar gratis.',
  'wizard.auth.moreWays': 'Otras formas de conectar',
  'preflight.wsl.notice': 'Lazunox va a instalar WSL para Overdrive. Windows te pedirá permiso',
  'preflight.wsl.uac':
    'No se concedió permiso para instalar WSL. Pulsa «Reintentar» y acepta el aviso de Windows; si pide una clave de administrador, necesitas a quien la tenga. Puedes seguir usando Lazunox; Overdrive queda pendiente. Como último recurso, instala WSL desde la Tienda de Microsoft o ejecuta «wsl --install --no-distribution» en una terminal de administrador.',
  'preflight.wsl.error':
    'Windows no pudo instalar o actualizar WSL. Pulsa «Reintentar». Puedes seguir usando Lazunox; Overdrive queda pendiente. Como último recurso, instala WSL desde la Tienda de Microsoft o ejecuta «wsl --install --no-distribution» (o «wsl --update») en una terminal de administrador.',
  'preflight.wsl.hash': 'La descarga de WSL no coincide con el archivo oficial esperado y se descartó sin ejecutarla. Pulsa «Reintentar».',
  'preflight.wsl.blocked':
    'La preparación de WSL no está permitida en este equipo. Revisa el aviso del entorno aislado o consulta a tu administrador.',
  'preflight.wsl.restart':
    'WSL necesita reiniciar Windows para terminar. Guarda tu trabajo antes de reiniciar. Al abrir Lazunox después del reinicio, el entorno aislado se prepara solo.',
  'preflight.wsl.restartNow': 'Reiniciar ahora',
  'preflight.wsl.later': 'Más tarde'
} as const
