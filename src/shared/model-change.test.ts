import { describe, expect, it } from 'vitest'
import { AUTO_VARIANT_KEY, modelSelection, parseModelChanged, restoredSelection, turnVariant } from './model-change'

const valid = {
  sessionID: 'ses_1',
  anterior: { providerID: 'p', modelID: 'old' },
  nuevo: { providerID: 'q', modelID: 'new', variant: 'high' },
  motivo: 'Lo pidió la persona'
}

describe('session.modelo.cambiado', () => {
  it('valida proveedor, modelo y esfuerzo opcional sin mutar el evento', () => {
    expect(parseModelChanged(valid)).toEqual(valid)
    const noVariant = { ...valid, nuevo: { providerID: 'q', modelID: 'new' } }
    expect(parseModelChanged(noVariant)).toEqual(noVariant)
  })
  it.each([
    null,
    [],
    {},
    { ...valid, sessionID: '' },
    { ...valid, sessionID: 'x'.repeat(201) },
    { ...valid, sessionID: 'a\nb' },
    { ...valid, anterior: null },
    { ...valid, anterior: [] },
    { ...valid, anterior: { providerID: 'p' } },
    { ...valid, anterior: { ...valid.anterior, variant: 'high' } },
    { ...valid, nuevo: { ...valid.nuevo, providerID: 3 } },
    { ...valid, nuevo: { ...valid.nuevo, modelID: ' ' } },
    { ...valid, nuevo: { ...valid.nuevo, variant: null } },
    { ...valid, nuevo: { ...valid.nuevo, variant: '' } },
    { ...valid, nuevo: { ...valid.nuevo, extra: true } },
    { ...valid, motivo: undefined },
    { ...valid, motivo: '' },
    { ...valid, motivo: 'x'.repeat(4097) },
    { ...valid, extra: true }
  ])('ignora un payload mal formado (%#)', (payload) => {
    expect(parseModelChanged(payload)).toBeNull()
  })
})

describe('esfuerzo que la app puso para un solo turno', () => {
  const model = { providerID: 'p', modelID: 'm' }
  const other = { providerID: 'p', modelID: 'otro' }
  const user = (variant: string | undefined, part: object, m = model) => ({
    info: { role: 'user', model: { ...m, ...(variant ? { variant } : {}) } },
    parts: [{ type: 'text', text: 'x', ...part }]
  })
  const auto = { metadata: { [AUTO_VARIANT_KEY]: true } }
  const engine = { synthetic: true }
  const answer = { info: { role: 'assistant', model }, parts: [] }
  const compaction = { info: { role: 'user', model: { ...model, variant: 'low' } }, parts: [{ type: 'compaction' }] }

  it.each([
    ['elección explícita', [user('low', {})], 'low'],
    ['ajuste de la app', [user('low', auto)], null],
    ['ajuste y luego elección', [user('low', auto), answer, user('low', {})], 'low'],
    ['elección y luego ajuste', [user('high', {}), answer, user('low', auto)], null],
    ['continuación del motor tras un ajuste', [user('low', auto), answer, user('low', engine)], null],
    ['compactación tras un ajuste', [user('low', auto), answer, compaction], null],
    ['continuación del motor tras una elección', [user('low', {}), answer, user('low', engine)], 'low'],
    ['el ajuste fue en un pedido más antiguo', [user('low', auto), answer, user('low', {}), user('low', engine)], 'low'],
    ['el motor cambió a otro modelo', [user('low', auto), answer, user('low', engine, other)], 'low'],
    ['el motor puso otro esfuerzo', [user('low', auto), answer, user('high', engine)], 'high'],
    ['sin esfuerzo', [user(undefined, {})], null]
  ])('%s', (_, messages, variant) => {
    expect(restoredSelection(messages)).toEqual({ model: messages.at(-1)!.info.model.modelID === 'otro' ? other : model, variant })
  })
  it.each([
    ['compactar', [user(undefined, { metadata: { lazunox_free_only: true } }), answer, compaction], true],
    [
      'continuación del motor con otro modelo',
      [user(undefined, { metadata: { lazunox_free_only: true } }), user(undefined, engine, other)],
      true
    ],
    [
      'la persona eligió después sin restricción',
      [user(undefined, { metadata: { lazunox_free_only: true } }), user(undefined, {}), compaction],
      false
    ]
  ])('«solo gratis» al reabrir: %s', (_, messages, freeOnly) => {
    expect(restoredSelection(messages)!.model.freeOnly === true).toBe(freeOnly)
  })
  it('sin mensajes de usuario no hay nada que restaurar', () => {
    expect(restoredSelection([])).toBeNull()
    expect(restoredSelection([answer])).toBeNull()
  })
  it('el esfuerzo real del turno se puede leer aunque no sea una elección', () => {
    const { info, parts } = user('low', auto)
    expect(turnVariant(info)).toBe('low')
    expect(modelSelection(info, parts)).toEqual({ model, variant: null })
  })
})
