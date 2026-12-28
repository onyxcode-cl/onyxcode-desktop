import { describe, expect, it } from 'vitest'
import { lastUserID, unusedPick } from './model-pick'
import { SHELL_BG_WAKE_KEY } from './shell-bg-wake-marker'
import { VIDEO_REMINDER_KEY } from './video-intent'

const A = { providerID: 'p', modelID: 'a' }
const B = { providerID: 'p', modelID: 'b' }
const user = (id: string, model: object, ...parts: object[]) => ({ info: { id, role: 'user', model }, parts })
const said = { type: 'text', text: 'hola' }
const engine = (metadata?: object) => ({ type: 'text', text: 'del motor', synthetic: true, ...(metadata ? { metadata } : {}) })
const first = user('m1', A, said)
const marker = user('m2', A, { type: 'compaction', auto: true }, engine({ lazunox_free_only: true }))

const pick = { model: { providerID: 'p', modelID: 'elegido' }, variant: 'high' }
const free = { ...pick, model: { ...pick.model, freeOnly: true as const } }

describe('unusedPick', () => {
  it.each([
    ['nada nuevo', []],
    ['compactación', [marker]],
    ['continuación tras compactar', [marker, user('m3', A, engine({ compaction_continue: true, lazunox_compactacion: 'm2' }))]],
    [
      'reenvío del pedido tras compactar',
      [marker, user('m3', A, engine({ lazunox_reenvio: 'm2', lazunox_compactacion: 'm2' }), said, { type: 'file' })]
    ],
    ['tarea programada', [user('m2', A, engine({ lazunoxSigue: true }))]],
    ['resultado de un ayudante', [user('m2', { ...A, variant: 'high' }, engine())]],
    ['aviso de un comando de fondo', [user('m2', A, { ...said, metadata: { lazunox: SHELL_BG_WAKE_KEY } })]],
    ['recordatorio de video', [user('m2', A, { ...said, metadata: { lazunox: VIDEO_REMINDER_KEY } })]],
    ['una respuesta', [{ info: { id: 'm2', role: 'assistant' }, parts: [said] }]]
  ])('%s con el modelo de antes: la elección sigue', (_name, added) => {
    expect(unusedPick([first, ...added], pick, 'm1')).toBe(pick)
  })
  it.each([
    ['un mensaje de la persona', [user('m2', A, said)]],
    ['solo un archivo', [user('m2', A, { type: 'file' })]],
    ['su mensaje con contexto añadido por la app', [user('m2', A, said, engine())]],
    ['su mensaje, ya detenido', [user('m2', A, said, engine({ lazunox_detenido: { tipo: 'pedido' } }))]],
    ['su mensaje después de una compactación', [marker, user('m3', A, said)]]
  ])('%s: manda el historial', (_name, added) => {
    expect(unusedPick([first, ...added], pick, 'm1')).toBeNull()
  })
  it.each([
    ['sola', []],
    ['seguida de una compactación', [user('m3', B, { type: 'compaction' })]]
  ])('un cambio de modelo pedido con palabras (%s) manda sin quitar «solo gratis»', (_name, added) => {
    const messages = [first, user('m2', B, engine({ lazunoxSigue: true })), ...added]
    expect(unusedPick(messages, pick, 'm1')).toEqual({ model: B, variant: null })
    expect(unusedPick(messages, free, 'm1')).toEqual({ model: { ...B, freeOnly: true }, variant: null })
  })
  it('compactar con lo elegido lo conserva, también si después se reenvía el pedido con el modelo de antes', () => {
    const own = user('m2', pick.model, { type: 'compaction' })
    const again = user('m3', A, engine({ lazunox_reenvio: 'm2', lazunox_compactacion: 'm2' }), said)
    expect(unusedPick([first, own], pick, 'm1')).toBe(pick)
    expect(unusedPick([first, own, again], pick, 'm1')).toBe(pick)
    expect(unusedPick([first, own, user('m3', B, engine({ lazunoxSigue: true }))], pick, 'm1')).toEqual({ model: B, variant: null })
  })
  it('lo anterior a la elección no cuenta, tampoco si el último mensaje se deshizo', () => {
    expect(unusedPick([first, user('m2', B, engine())], pick, 'm2')).toBe(pick)
    expect(unusedPick([first], pick, 'm2')).toBe(pick)
  })
  it('perdona solo el mensaje que se estaba enviando', () => {
    expect(unusedPick([first, user('m2', A, said), user('m3', A, engine())], pick, 'm1', true)).toBe(pick)
    expect(unusedPick([first, user('m2', A, said), user('m3', A, said)], pick, 'm1', true)).toBeNull()
  })
  it('lastUserID incluye los automáticos y admite un historial vacío', () => {
    expect([lastUserID(undefined), lastUserID([]), lastUserID([first, marker])]).toEqual(['', '', 'm2'])
  })
})
