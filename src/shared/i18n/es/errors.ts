export const errors = {
  'errors.freePrice': 'No pudimos confirmar que este modelo siga siendo gratuito. Elige otro modelo gratuito o vuelve a intentarlo.',
  'errors.freeGuard.title': 'No se envió: no se pudo confirmar que sea gratis',
  'errors.freeGuard.unverified':
    'Lazunox detuvo la solicitud antes de enviarla porque no pudo verificar que el modelo siga siendo gratuito. Elige otro modelo gratuito o selecciona uno de pago manualmente.',
  'errors.freeGuard.stale':
    'Lazunox no envió la solicitud: no pudo actualizar las tarifas y no sabe si este modelo sigue siendo gratuito. Reintenta en un momento o selecciona otro modelo manualmente.',
  'errors.noAi.title': 'Aún no conectaste ninguna IA',
  'errors.noAi.body':
    'Para enviar mensajes necesitas conectar una IA: usa el modelo gratuito o conecta tu suscripción o la clave de acceso de otro servicio. Solo toma un minuto.',
  'errors.yourAi': 'tu IA',
  'errors.loop.title': 'La respuesta se estaba repitiendo',
  'errors.loop.message': 'La respuesta se detuvo porque repetía lo mismo sin avanzar. Pide que continúe desde el último punto útil.',
  'errors.context.title': 'La conversación es demasiado larga',
  'errors.context.message': 'Compáctala o empieza una conversación nueva para seguir.',
  'errors.modelNotFound.title': 'El modelo elegido no está disponible',
  'errors.modelNotFound.fallbackId': 'el modelo',
  'errors.modelNotFound.message': '“{id}” no pertenece a ninguna IA conectada. Elige otro modelo o conecta una IA.',
  'errors.auth.title': 'La IA rechazó la conexión',
  'errors.auth.message': 'La clave o la sesión de {provider} no es válida o caducó. Vuelve a conectarla en Ajustes › Modelos.',
  'errors.quota.title': 'Límite de uso alcanzado',
  'errors.quota.message': 'Tu IA alcanzó su límite de uso o de cuota. Espera unos minutos o revisa tu plan.',
  'errors.freeQuota.title': 'Se agotó la cuota gratuita de este modelo',
  'errors.freeQuota.wait': 'El servicio pidió esperar {minutes} min antes de volver a usar este modelo.',
  'errors.freeQuota.unknownWait': 'Para volver a usar este modelo, espera a que el servicio renueve la cuota.',
  'errors.freeQuota.options':
    'Puedes elegir otro modelo gratuito. El respaldo automático de Ajustes › Modelos cambia solo a otro modelo gratuito cuando pasa esto.',
  'errors.freeQuota.fallbackTried':
    'También se probó el respaldo gratuito ({models}) y tampoco respondió. Espera a que se renueve la cuota o elige otro modelo.',
  'errors.freeQuota.fallbackNone':
    'El respaldo automático está encendido, pero no hay otro modelo gratuito del mismo servicio que usar. Espera a que se renueve la cuota o elige otro modelo.',
  'errors.network.title': 'Sin conexión',
  'errors.network.message': 'No se pudo contactar con la IA. Revisa tu conexión a internet e inténtalo de nuevo.',
  'errors.unavailable.title': 'El modelo no responde ahora',
  'errors.unavailable.message': 'El servicio de este modelo no responde ahora. Prueba con otro modelo o vuelve a intentarlo en un rato.',
  'errors.system.permission':
    'No se pudo acceder a un archivo o carpeta porque no hay permiso. Revisa que esté dentro de la carpeta elegida o dale acceso a la app y vuelve a intentarlo.',
  'errors.system.missing': 'No se encontró un archivo o carpeta que hacía falta. Revisa que siga en su lugar y vuelve a intentarlo.',
  'errors.system.noSpace': 'No hay espacio libre en el disco. Libera espacio y vuelve a intentarlo.',
  'errors.system.busy':
    'Otro programa está usando el archivo o hay demasiados abiertos a la vez. Ciérralos o espera un momento y vuelve a intentarlo.',
  'errors.system.exists': 'Ya existe un archivo o carpeta con ese nombre. Elige otro nombre o quita el que sobra y vuelve a intentarlo.',
  'errors.system.unreadable': 'La respuesta llegó incompleta o con un formato que no se pudo leer. Vuelve a intentarlo.',
  'errors.config.title': 'Hay un problema en la configuración',
  'errors.config.message':
    'No se pudo usar la configuración de Lazunox o de esta carpeta. Revísala en tu computador y vuelve a intentarlo.',
  'errors.unknown.title': 'Algo salió mal',
  'errors.unknown.message':
    'Ocurrió un error inesperado. Vuelve a intentarlo; si sigue pasando, abre «Ver detalle» y compártelo con soporte.'
} as const
