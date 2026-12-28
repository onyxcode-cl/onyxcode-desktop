import { homedir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { friendlyError } from '@shared/ai-errors'
import { t } from '@shared/i18n'
import { cleanResultErrors, publicError, publicErrorSentence, publicErrorText } from './public-error'

describe('publicError', () => {
  it('el error del proveedor se clasifica igual en el celular, sin cabeceras, metadatos ni cuerpo', () => {
    const api = (data: Record<string, unknown>): unknown => ({
      name: 'APIError',
      data: {
        isRetryable: false,
        responseHeaders: { 'x-cuenta': 'FICTICIO', 'retry-after': '120' },
        metadata: { url: 'https://interno.example/FICTICIO', lazunox_respaldo: 'sin-candidatos' },
        ...data
      }
    })
    const cases: unknown[] = [
      api({ message: 'Unauthorized', statusCode: 401 }),
      api({ message: 'Too many requests', statusCode: 429 }),
      api({ message: 'Bad gateway', statusCode: 502 }),
      api({ message: 'x', statusCode: 429, responseBody: '{"error":"FreeUsageLimitError","cuenta":"FICTICIO"}' }),
      api({ message: '{"error":{"type":"insufficient_quota","cuenta":"FICTICIO"}}' }),
      { name: 'ProviderAuthError', data: { providerID: 'openrouter', message: 'Invalid API key' } },
      { name: 'ContextOverflowError', data: { message: 'too long', responseBody: 'FICTICIO' } },
      { name: 'UnknownError', data: { message: 'Model not found: openrouter/z/uno:free.' } },
      { name: 'UnknownError', data: { message: 'fetch failed: ECONNREFUSED' } },
      { name: 'UnknownError', data: { message: 'Bloqueado: un permiso de la organización lo impide.' } }
    ]
    for (const c of cases) {
      const out = publicError(c)
      expect(JSON.stringify(out)).not.toContain('FICTICIO')
      const { detail: _a, ...before } = friendlyError(c)
      const { detail: _b, ...after } = friendlyError(out)
      expect(after, JSON.stringify(c)).toEqual(before)
      expect(publicError(out), 'aplicarlo dos veces no cambia nada').toEqual(out)
    }
  })

  it('el texto sale sin pila, carpeta personal, direcciones propias ni credenciales', () => {
    const text = publicErrorText(
      `No se pudo abrir ${homedir()}/x en https://FICTICIO-u:FICTICIO-p@interno.example/v1?sig=FICTICIO token=FICTICIO\n    at FICTICIO (archivo.ts:1)`
    )
    expect(text).toMatch(/^No se pudo abrir ~\/x en /)
    expect(text).not.toContain('FICTICIO')
    expect(text).not.toContain('interno.example')
    expect(publicErrorText('Recarga en https://openrouter.ai/credits?x=1')).toBe('Recarga en https://openrouter.ai/credits')
    expect(publicErrorText('bad file reference: "{file:/FICTICIO}" does not exist')).toBe('')
  })

  it('un cuerpo raro no falla ni se reenvía', () => {
    for (const v of [null, 'FICTICIO', 7, ['FICTICIO'], { FICTICIO: 1 }, { name: 'FICTICIO con espacios' }])
      expect(publicError(v)).toEqual({ name: 'UnknownError' })
  })
})

describe('F8-B553: errores dentro de resultados IPC correctos', () => {
  it('un fallo IPC por la configuración se explica; si no queda texto, decide el celular', () => {
    expect(publicErrorSentence('--- JSONC Input ---\nFICTICIO', '')).toBe(t('errors.config.message'))
    expect(publicErrorSentence('{"cuenta":"FICTICIO"}', '')).toBe('')
  })

  const ROTO = 'Config file at /Users/FICTICIO/opencode.json is not valid JSON(C):\n--- JSONC Input ---\n{"apiKey":"FICTICIO"}'
  const config = t('errors.config.message')
  const run = (error?: string): Record<string, unknown> => ({
    id: 'r1',
    status: 'error',
    summary: 'Texto de la persona: JSONC Input y https://interno.example/a',
    files: ['informe.md'],
    ...(error === undefined ? {} : { error })
  })

  it('un error de configuración sale traducido en cada contrato y el resto del resultado no cambia', () => {
    const rutina = { id: 'a', name: 'Rutina', prompt: 'JSONC Input', lastResult: run(ROTO) }
    const limpia = { ...rutina, lastResult: run(config) }
    const cases: Array<[string, unknown, unknown]> = [
      ['opencode:status', { state: 'error', restarts: 2, error: ROTO }, { state: 'error', restarts: 2, error: config }],
      ['tasks:server', { folder: '/p', state: 'error', error: ROTO }, { folder: '/p', state: 'error', error: config }],
      ['routines:runNow', run(ROTO), run(config)],
      ['routines:run', run(ROTO), run(config)],
      ['routines:history', [run(ROTO), run()], [run(config), run()]],
      ['routines:inbox:list', [run(ROTO)], [run(config)]],
      ['routines:inbox', [run(ROTO)], [run(config)]],
      ['routines:list', [rutina, { id: 'b' }], [limpia, { id: 'b' }]],
      ['routines:save', rutina, limpia],
      ['routines:toggle', [rutina], [limpia]],
      ['routines:changed', [rutina], [limpia]],
      [
        'git:discard',
        { restored: ['x'], failed: [{ path: 'a.ts', reason: ROTO }] },
        { restored: ['x'], failed: [{ path: 'a.ts', reason: config }] }
      ]
    ]
    for (const [ch, data, want] of cases) expect(cleanResultErrors(ch, data), ch).toEqual(want)
  })

  it('el estado del motor sale sin las últimas líneas de su registro', () => {
    const out = cleanResultErrors('opencode:status', {
      state: 'error',
      restarts: 0,
      error: 'El motor se cerró (1)\n  "apiKey": "FICTICIO"\n}'
    })
    expect(out).toEqual({ state: 'error', restarts: 0, error: 'El motor se cerró (1)' })
  })

  it('los motivos propios y los avisos accionables se conservan', () => {
    const aviso = 'La rutina se detuvo.\nNo se hizo por falta de permiso: editar archivos.'
    expect(cleanResultErrors('routines:history', [run('Cancelada'), run(aviso)])).toEqual([run('Cancelada'), run(aviso)])
    // La pila se quita sin llevarse el aviso que la app añade al final.
    expect(cleanResultErrors('routines:run', run('Falló\n    at x (/a.js:1:1)\nNo se hizo por falta de permiso.'))).toEqual(
      run('Falló\nNo se hizo por falta de permiso.')
    )
    const failed = [{ path: 'a.ts', reason: `EPERM: operation not permitted, open '${homedir()}/p/a.ts'` }]
    expect(cleanResultErrors('tasks:restore:apply', { restored: 1, failed })).toEqual({
      restored: 1,
      failed: [{ path: 'a.ts', reason: "EPERM: operation not permitted, open '~/p/a.ts'" }]
    })
  })

  it('un canal sin error declarado, o un dato con otra forma, pasa igual', () => {
    const doc = { error: ROTO, reason: ROTO, failed: [{ reason: ROTO }] }
    expect(cleanResultErrors('tasks:previewFile', doc)).toBe(doc)
    for (const ch of ['opencode:status', 'routines:list', 'routines:history', 'git:discard'])
      for (const v of [null, undefined, 'x', 3, []]) expect(cleanResultErrors(ch, v), ch).toEqual(v)
    expect(cleanResultErrors('opencode:status', { state: 'ready', restarts: 0, error: undefined })).toEqual({ state: 'ready', restarts: 0 })
  })

  it('un texto del que no queda nada publicable no llega vacío', () => {
    expect(cleanResultErrors('routines:run', run('{"cuenta":"FICTICIO"}'))).toEqual(run(t('common.error.unknown')))
  })
})
