import { describe, expect, it } from 'vitest'
import { sandboxProviderNotice } from './sandbox-providers'
import { NO_AI_ERROR, friendlyError, redactSecrets } from './ai-errors'
import { getLang, setLang, translate } from './i18n'

const CAPTURE =
  'ProviderModelNotFoundError: Model not found: opencode-go/deepseek-v4.1-flash. Did you mean: deepseek-v4.1-flash?\n    at <anonymous> (/$bunfs/root/chunk.js:1:1)'

describe('friendlyError', () => {
  it('la cadena exacta de la captura es model-not-found con el id del modelo', () => {
    const f = friendlyError({ name: 'UnknownError', data: { message: CAPTURE } })
    expect(f.kind).toBe('model-not-found')
    expect(f.title).toBe('El modelo elegido no está disponible')
    expect(f.message).toBe('“opencode-go/deepseek-v4.1-flash” no pertenece a ninguna IA conectada. Elige otro modelo o conecta una IA.')
    expect(f.action).toBe('connect')
    expect(f.detail).toContain('at <anonymous>')
    expect(f.message).not.toContain('at <anonymous>')
  })

  it('ProviderAuthError usa el nombre del proveedor', () => {
    const f = friendlyError(
      { name: 'ProviderAuthError', data: { providerID: 'acme', message: 'x' } },
      { providerNames: { acme: 'Acme IA' } }
    )
    expect(f.kind).toBe('auth')
    expect(f.message).toContain('de Acme IA')
    expect(f.action).toBe('connect')
  })

  it.each([401, 403])('APIError %i es auth', (statusCode) => {
    const f = friendlyError({ name: 'APIError', data: { message: 'nope', statusCode, isRetryable: false } })
    expect(f.kind).toBe('auth')
    expect(f.title).toBe('La IA rechazó la conexión')
    expect(f.detail).toContain(`statusCode: ${statusCode}`)
  })

  it.each([429, 402])('APIError %i es cuota', (statusCode) => {
    expect(friendlyError({ name: 'APIError', data: { message: 'x', statusCode, isRetryable: true } }).kind).toBe('quota')
  })

  it.each([
    { name: 'APIError', data: { action: { reason: 'free_tier_limit' }, statusCode: 429 } },
    { action: { reason: 'free_tier_limit' } },
    { name: 'APIError', data: { message: 'Too Many Requests', responseBody: '{"error":{"type":"FreeUsageLimitError"}}' } },
    { name: 'FreeUsageLimitError' },
    new Error('Free usage exceeded, subscribe to Go'),
    'Free usage limit reached.'
  ])('identifica cuota gratuita por señal explícita y propone opciones gratuitas (%#)', (err) => {
    const result = friendlyError(err)
    expect(result.kind).toBe('quota')
    expect(result.title).toContain('cuota gratuita')
    expect(result.message).toContain('otro modelo gratuito')
    expect(result.message).toContain('respaldo automático de Ajustes › Modelos')
    expect(result.message).not.toContain('activar el respaldo')
    expect(result.message).toContain('renueve la cuota')
    expect(JSON.stringify(result)).not.toMatch(/unos minutos|subscribe|suscripción|clave|revisa tu plan/i)
  })

  it('muestra los minutos indicados por el proveedor sin filtrar datos del rechazo ni prometer una hora de desbloqueo', () => {
    const result = friendlyError({
      name: 'APIError',
      data: {
        statusCode: 429,
        message: 'Free usage exceeded, subscribe to Go',
        action: { reason: 'free_tier_limit', link: 'https://example.com/private-account' },
        responseHeaders: { 'Retry-After': ' 3661 ', authorization: 'privado' },
        responseBody: '{"error":{"type":"FreeUsageLimitError","account":"private-account"}}'
      }
    })
    expect(result.message).toContain('El servicio pidió esperar 62 min')
    expect(JSON.stringify(result)).not.toMatch(/subscribe|private-account|privado|authorization|Retry-After|3661/)
  })

  it.each(['0', '-5', '20s', '1e3', '1.5', '60, 90', 'Wed, 21 Oct 2015 07:28:00 GMT', '9'.repeat(50), '90\nsecreto'])(
    'omite las esperas en segundos inválidas o no positivas (%#)',
    (header) => {
      const result = friendlyError({ data: { message: 'Free usage exceeded', responseHeaders: { 'retry-after': header } } })
      expect(result.message).toContain('renueve la cuota')
      expect(JSON.stringify(result)).not.toContain('secreto')
    }
  )

  it('mantiene el flujo de acceso, cobro y cuota general separado del uso gratuito', () => {
    for (const statusCode of [401, 403]) {
      const err = friendlyError({ data: { statusCode, message: 'Free usage exceeded' } })
      expect(err).toMatchObject({ kind: 'auth', action: 'connect' })
    }
    for (const data of [
      { statusCode: 402, message: 'Free usage exceeded' },
      { statusCode: 429, message: 'Rate limit reached' },
      { statusCode: 429, message: 'GoUsageLimitError', action: { reason: 'account_rate_limit' } }
    ]) {
      expect(friendlyError({ data })).toMatchObject({ kind: 'quota', message: translate('es', 'errors.quota.message'), action: 'retry' })
    }
  })

  it('ofrece salidas gratuitas también en inglés y en el aviso del reintento', () => {
    const lang = getLang()
    try {
      setLang('en')
      const result = friendlyError({ message: 'Free usage exceeded', responseHeaders: { 'RETRY-AFTER': '60' } })
      expect(result.message).toContain('wait 1 min')
      expect(result.message).toContain('another free model')
      expect(translate('en', 'chat.msg.retryFree')).toContain('automatic fallback in Settings › Models')
      expect(translate('es', 'chat.msg.retryFree')).toContain('respaldo automático de Ajustes › Modelos')
    } finally {
      setLang(lang)
    }
  })

  it('dice lo que pasó con el respaldo según la marca del motor (probado y agotado, sin candidato, o sin marca)', () => {
    const quota = (metadata?: Record<string, string>) =>
      friendlyError({
        name: 'APIError',
        data: { message: 'Free usage exceeded, subscribe to Go', statusCode: 429, action: { reason: 'free_tier_limit' }, metadata }
      })
    const tried = quota({ lazunox_respaldo: 'agotado', lazunox_respaldo_modelos: 'opencode/muse-ember-1.1-free, openrouter/x/y:free' })
    expect(tried.kind).toBe('quota')
    expect(tried.message).toContain('También se probó el respaldo gratuito (muse-ember-1.1-free, openrouter/x/y:free) y tampoco respondió')
    expect(tried.message).not.toContain('cambia solo a otro modelo')
    const none = quota({ lazunox_respaldo: 'sin-candidatos' })
    expect(none.message).toContain('no hay otro modelo gratuito del mismo servicio')
    expect(quota().message).toContain('respaldo automático de Ajustes › Modelos')
    // marcas raras o sin modelos no inventan un intento
    expect(quota({ lazunox_respaldo: 'agotado' }).message).toContain('respaldo automático de Ajustes › Modelos')
    expect(quota({ lazunox_respaldo: 'otra' }).message).toContain('respaldo automático de Ajustes › Modelos')
  })

  it('texto de cuota y de clave inválida', () => {
    expect(friendlyError('Rate limit exceeded').kind).toBe('quota')
    expect(friendlyError('Invalid API key provided').kind).toBe('auth')
  })

  it.each(['Token refresh failed', 'OAuth callback timeout', 'Login cancelled', 'Failed to initiate device authorization'])(
    'fallos de inicio de sesión del motor («%s») son auth con acción conectar',
    (msg) => {
      const f = friendlyError(new Error(msg))
      expect(f.kind).toBe('auth')
      expect(f.action).toBe('connect')
    }
  )

  it('servicio del modelo caído (modelo gratuito): mensaje llano, reintentar y el detalle técnico se conserva', () => {
    const casos: unknown[] = [
      { name: 'UnknownError', data: { message: 'AI_APICallError: Upstream request failed: Endpoint is unavailable' } },
      new Error('Service Unavailable'),
      { name: 'APIError', data: { message: 'x', statusCode: 503 } },
      { name: 'APIError', data: { message: 'Bad Gateway', statusCode: 502 } },
      'Model is overloaded, try later'
    ]
    for (const c of casos) {
      const f = friendlyError(c)
      expect(f.kind).toBe('unavailable')
      expect(f.message).toBe('El servicio de este modelo no responde ahora. Prueba con otro modelo o vuelve a intentarlo en un rato.')
      expect(f.title).not.toBe('Algo salió mal')
      expect(f.action).toBe('retry')
      expect(f.detail).toBeTruthy()
    }
    expect(friendlyError(casos[0]).detail).toContain('Endpoint is unavailable')
    // No tapa otros fallos: sin conexión y límites siguen siendo lo suyo.
    expect(friendlyError(new Error('fetch failed ECONNREFUSED')).kind).toBe('network')
    expect(friendlyError({ name: 'X', data: { message: 'm', statusCode: 429 } }).kind).toBe('quota')
  })

  it('ECONNREFUSED es de red', () => {
    const f = friendlyError(new Error('connect ECONNREFUSED 127.0.0.1:443'))
    expect(f.kind).toBe('network')
    expect(f.title).toBe('Sin conexión')
  })

  it('ContextOverflowError', () => {
    const f = friendlyError({ name: 'ContextOverflowError', data: { message: 'too big' } })
    expect(f.kind).toBe('context')
    expect(f.action).toBe('compact')
  })

  it('acciones: reintentar en fallos pasajeros (429, red, desconocido), conectar en credenciales', () => {
    expect(friendlyError({ name: 'APIError', data: { message: 'x', statusCode: 429 } }).action).toBe('retry')
    expect(friendlyError(new Error('connect ECONNREFUSED 127.0.0.1:443')).action).toBe('retry')
    expect(friendlyError(new Error('algo raro\n  at x (y.js:1:1)')).action).toBe('retry')
    expect(friendlyError({ name: 'APIError', data: { message: 'x', statusCode: 401 } }).action).toBe('connect')
  })

  it('el aviso de sandbox pasa intacto y sin detalle', () => {
    const f = friendlyError(sandboxProviderNotice())
    expect(f.kind).toBe('unknown')
    expect(f.message).toBe(sandboxProviderNotice())
    expect(f.detail).toBeNull()
  })

  it('un error desconocido con pila se oculta tras un mensaje genérico', () => {
    const f = friendlyError({ name: 'UnknownError', data: { message: 'TypeError: boom\n    at x (/a.js:1:1)' } })
    expect(f.title).toBe('Algo salió mal')
    expect(f.message).toContain('Ocurrió un error inesperado')
    expect(f.detail).toContain('boom')
  })

  it('redacta claves y no incluye cabeceras', () => {
    const f = friendlyError({
      name: 'APIError',
      data: {
        message: 'bad sk-abcdefghijkl1234',
        statusCode: 500,
        isRetryable: false,
        responseHeaders: { authorization: 'Bearer zzzz' },
        responseBody: 'token_ABCDEFGHIJ99'
      }
    })
    expect(f.detail).not.toContain('sk-abcdefghijkl1234')
    expect(f.detail).not.toContain('token_ABCDEFGHIJ99')
    expect(f.detail).not.toContain('Bearer')
    expect(redactSecrets('mi key-12345678 fin')).toBe('mi … fin')
  })

  it('redactSecrets también oculta los patrones de Diagnóstico', () => {
    for (const [text, secret] of [
      ['Bearer abcDEF123456xyz', 'abcDEF123456xyz'],
      ['api_key=Zm9vYmFyMTIz', 'Zm9vYmFyMTIz'],
      ['https://x.example/?key=SECRETVALUE99', 'SECRETVALUE99'],
      ['clave AIzaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q', 'AIzaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q'],
      ['ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789']
    ])
      expect(redactSecrets(text)).not.toContain(secret)
    expect(redactSecrets('Modelo fake-model no encontrado')).toBe('Modelo fake-model no encontrado')
  })

  it('recorta el detalle a 2000 caracteres', () => {
    const f = friendlyError({
      name: 'APIError',
      data: { message: 'x', statusCode: 500, isRetryable: false, responseBody: 'a'.repeat(5000) }
    })
    expect(f.detail!.length).toBe(2000)
  })

  it('errores crudos del sistema se traducen por patrón, sea cual sea la herramienta que los produjo', () => {
    const casos: Array<[string, RegExp]> = [
      ["EPERM: operation not permitted, open '/Users/x/a.txt'", /no hay permiso/],
      ["EACCES: permission denied, mkdir '/var/x'", /no hay permiso/],
      ["ENOENT: no such file or directory, scandir '/tmp/nada'", /No se encontró un archivo o carpeta/],
      ['write failed: ENOSPC: no space left on device', /No hay espacio libre/],
      ['EMFILE: too many open files, watch', /demasiados abiertos/],
      ["EEXIST: file already exists, mkdir 'out'", /Ya existe un archivo o carpeta/],
      ['Unexpected token < in JSON at position 0', /formato que no se pudo leer/]
    ]
    for (const [raw, esperado] of casos) {
      for (const err of [new Error(raw), { name: 'UnknownError', data: { message: `${raw}\n    at x (/a.js:1:1)` } }]) {
        const f = friendlyError(err)
        expect(f.message).toMatch(esperado)
        expect(f.message).not.toMatch(/E[A-Z]{3,6}\b|JSON|Unexpected/)
        expect(f.detail).toContain(raw.split('\n')[0])
        expect(f.action).toBe('retry')
      }
    }
  })

  it('un error HTTP con código no se confunde con un fallo de archivos', () => {
    const f = friendlyError({ name: 'APIError', data: { message: 'permission denied', statusCode: 500 } })
    expect(f.message).not.toMatch(/archivo o carpeta/)
  })

  it('NO_AI_ERROR', () => {
    const f = friendlyError(NO_AI_ERROR)
    expect(f.kind).toBe('no-ai')
    expect(f.action).toBe('connect')
    expect(f.title).toBe('Aún no conectaste ninguna IA')
  })
})

it.each([
  'The user has specified a rule which prevents you from using this specific tool call. [{"permission":"doom_loop","pattern":"texto-repetido","action":"deny"}]',
  'La respuesta se detuvo porque estaba repitiendo lo mismo sin avanzar. Pide que continúe desde el último punto útil.'
])('V28: el corte de repetición se explica sin reglas internas: %s', (message) => {
  const error = friendlyError({ name: 'UnknownError', data: { message } })
  expect(error.kind).toBe('unknown')
  expect(error.message).toContain('sin avanzar')
  expect(error.detail).toBeNull()
  expect(JSON.stringify(error)).not.toMatch(/doom_loop|texto-repetido|specified a rule/)
})

describe('«solo gratis»: el envío bloqueado se explica y se puede reintentar', () => {
  const unverified =
    'Lazunox detuvo la solicitud antes de enviarla porque no pudo verificar que el modelo siga siendo gratuito. Elige otro modelo gratuito o selecciona uno de pago manualmente.'
  const stale =
    'Lazunox no envió la solicitud: no pudo actualizar las tarifas y no sabe si este modelo sigue siendo gratuito. Reintenta en un momento o selecciona otro modelo manualmente.'

  it.each([
    ['A', unverified, /could not verify/],
    ['B', stale, /could not update prices/]
  ])('mensaje %s del motor, en el idioma activo', (_, message, english) => {
    const error = { name: 'UnknownError', data: { message } }
    const before = getLang()
    try {
      setLang('es')
      expect(friendlyError(error)).toMatchObject({ kind: 'free-price', message, action: 'retry', detail: null })
      expect(friendlyError(message).title).toBe('No se envió: no se pudo confirmar que sea gratis')
      setLang('en')
      const f = friendlyError(error)
      expect(f).toMatchObject({ kind: 'free-price', action: 'retry' })
      expect(f.message).toMatch(english)
      expect(friendlyError(f.message).kind).toBe('free-price')
    } finally {
      setLang(before)
    }
  })

  it('la comprobación previa de la app y el nombre del error también se reconocen', () => {
    expect(friendlyError(new Error(translate('es', 'errors.freePrice'))).kind).toBe('free-price')
    expect(friendlyError(new Error(translate('en', 'errors.freePrice'))).kind).toBe('free-price')
    expect(friendlyError({ name: 'ProviderCostNotFreeError', data: {} }).kind).toBe('free-price')
  })

  it('F8-B553: un error de configuración sin texto se explica, también dentro de un mensaje o como error de la sesión', () => {
    const before = getLang()
    try {
      for (const lang of ['es', 'en'] as const) {
        setLang(lang)
        expect(friendlyError({ name: 'ConfigJsonError' })).toEqual({
          kind: 'unknown',
          title: translate(lang, 'errors.config.title'),
          message: translate(lang, 'errors.config.message'),
          detail: 'ConfigJsonError',
          action: 'retry'
        })
      }
    } finally {
      setLang(before)
    }
    // Con detalle (en el Mac) no cambia.
    expect(friendlyError({ name: 'ConfigJsonError', data: { message: 'línea 3' } }).message).toBe('línea 3')
  })
})
