import { describe, expect, it } from 'vitest'
import { SHELL_BG_WAKE_HEAD, SHELL_BG_WAKE_KEY } from './shell-bg-wake-marker'
import { lastRetryRequest } from './user-request'
import { VIDEO_REMINDER_HEAD, VIDEO_REMINDER_KEY } from './video-intent'

const sessionID = 's1'
const user = (id: string, ...parts: object[]) => ({ info: { role: 'user', sessionID, id }, parts })
const synthetic = (metadata = {}) => ({ type: 'text', text: 'nota interna', synthetic: true, metadata })
const text = { type: 'text', text: 'pedido' }
const file = { type: 'file' }
const earlier = user('m1', text)
const request = user('m2', text, file)
const empty = user('m3', synthetic({ lazunox_respuesta_vacia: 'aviso' }))
const copy = user('m4', synthetic({ lazunox_compactacion: 'c1', lazunox_pedido_original: 'm2' }), text, file)
const passive = user('m7', { ...text, metadata: { lazunox: SHELL_BG_WAKE_KEY, note: true } })

describe('F8-B629 último pedido para Reintentar', () => {
  it('no atraviesa una compactación manual después de un pedido ya resuelto', () => {
    const answer = { info: { role: 'assistant', sessionID, id: 'ok', parentID: 'm2' }, parts: [text] }
    const compact = user('c1', { type: 'compaction', auto: false })
    expect(lastRetryRequest([request, answer, compact], sessionID)).toBeUndefined()
    expect(lastRetryRequest([request, answer, compact, passive], sessionID)).toBeUndefined()
    expect(lastRetryRequest([request, answer, compact, user('m8', text)], sessionID)?.info.id).toBe('m8')
  })

  it('permite reintentar el pedido que agotó el contexto solo si su identificador coincide', () => {
    const info = { role: 'assistant', sessionID, id: 'err', parentID: 'm2', error: { name: 'ContextOverflowError' } }
    const compact = user('c1', { type: 'compaction', auto: false })
    const failed = { info, parts: [] }
    expect(lastRetryRequest([request, failed, compact], sessionID)).toBe(request)
    expect(lastRetryRequest([earlier, failed, compact], sessionID)).toBeUndefined()
    expect(lastRetryRequest([request, user('c1', { type: 'compaction', auto: true }), copy], sessionID)).toBe(request)
  })

  it('resuelve el error de contexto de una copia hasta su pedido, sin saltar otro pedido ni aceptar copias ajenas', () => {
    const info = { role: 'assistant', sessionID, id: 'err', parentID: 'm4', error: { name: 'ContextOverflowError' } }
    const auto = user('c1', { type: 'compaction', auto: true })
    const compact = user('c2', { type: 'compaction', auto: false })
    const failed = { info, parts: [] }
    const wrong = user('m4', synthetic({ lazunox_compactacion: 'c1', lazunox_pedido_original: 'm1' }), text)
    expect(lastRetryRequest([earlier, request, auto, copy, failed, compact], sessionID)).toBe(request)
    expect(lastRetryRequest([earlier, request, auto, wrong, failed, compact], sessionID)).toBeUndefined()
    expect(lastRetryRequest([earlier, auto, copy, failed, compact], sessionID)).toBeUndefined()
    expect(lastRetryRequest([request, auto, { ...copy, info: { ...copy.info, id: 'm5' } }, failed, compact], sessionID)).toBeUndefined()
  })

  it.each([
    ['continuaciones y nota de fondo pasiva', [empty, user('m4', synthetic()), passive]],
    [
      'copias encadenadas con el mismo origen',
      [copy, user('m6', synthetic({ lazunox_compactacion: 'c2', lazunox_pedido_original: 'm2' }), text)]
    ],
    ['compactación y copia con adjunto', [user('c1', { type: 'compaction' }), copy, empty]],
    ['aviso tras la cancelación', [user('m5', synthetic({ lazunox_detenido: { tipo: 'aviso' } }))]]
  ] as const)('elige el original tras %s', (_, notes) => {
    expect(lastRetryRequest([earlier, request, ...notes], sessionID)).toBe(request)
  })

  it.each([
    ['aviso de fondo activo', { ...text, metadata: { lazunox: SHELL_BG_WAKE_KEY } }],
    ['aviso de fondo sintético activo', synthetic({ lazunox: SHELL_BG_WAKE_KEY, note: false })],
    ['recordatorio de video', { ...text, metadata: { lazunox: VIDEO_REMINDER_KEY } }],
    ['encabezado de fondo pegado', { ...text, text: SHELL_BG_WAKE_HEAD + ' ejemplo' }],
    ['encabezado de video pegado', { ...text, text: VIDEO_REMINDER_HEAD + ' ejemplo' }]
  ] as const)('no atraviesa un turno distinto o dudoso (%s), aunque después haya continuaciones y una nota pasiva', (_, part) => {
    const entries = [request, user('m4', part), empty, passive]
    expect(lastRetryRequest(entries, sessionID)).toBeUndefined()
    const next = user('m9', text)
    expect(lastRetryRequest([...entries, next], sessionID)).toBe(next)
  })

  it.each([
    ['archivo', [file, synthetic({ lazunox_free_only: true })]],
    ['pedido detenido por la persona', [text, synthetic({ lazunox_detenido: { tipo: 'pedido' } })]],
    ['subtarea', [{ type: 'subtask' }]]
  ] as const)('respeta el último pedido con %s', (_, parts) => {
    const latest = user('m2', ...parts)
    expect(lastRetryRequest([earlier, latest, empty], sessionID)).toBe(latest)
  })

  it('un elemento seleccionado en el navegador puede viajar como único texto sintético', () => {
    const element = user('m2', { ...synthetic(), text: 'elemento' })
    expect(lastRetryRequest([earlier, element, empty], sessionID, (value) => value === 'elemento')).toBe(element)
  })

  it.each([
    ['solo avisos', [empty]],
    ['sin el original de la copia', [earlier, copy]],
    ['carga incompleta', [earlier, user('m2'), empty]],
    ['archivo de otra sesión', [earlier, user('m2', { ...file, sessionID: 's2' })]],
    ['parte de otro mensaje', [earlier, user('m2', { ...file, messageID: 'm1' })]]
  ] as const)('no elige otro pedido si hay %s', (_, entries) => {
    expect(lastRetryRequest(entries, sessionID)).toBeUndefined()
  })
})
