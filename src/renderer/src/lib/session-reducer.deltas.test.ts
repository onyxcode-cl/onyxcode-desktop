import { describe, expect, it, vi } from 'vitest'
import { assistantMessage, msgUpdated, partDelta, partUpdated, textPart, toolPart } from '../../../test/fixtures/events'
import {
  createBuffers,
  createLoadTracker,
  mergeSnapshot,
  reduceDeltas,
  reduceEvent,
  type ConvSlice,
  type MessageEntry,
  type TextDelta
} from './session-reducer'

const entry = (id: string, parts: MessageEntry['parts'], session = 's'): MessageEntry => ({ info: assistantMessage(id, session), parts })

describe('mergeSnapshot con deltas recibidos durante la carga', () => {
  it.each([false, true])('un fragmento anterior a su parte se incorpora una sola vez con mensaje y otra parte %s', (otra) => {
    const buffers = createBuffers()
    const tracker = createLoadTracker()
    buffers.loading.set('s', tracker)
    let state: ConvSlice = { messages: {}, sessions: {}, errors: {}, status: {} }
    const emit = (ev: Parameters<typeof reduceEvent>[1]) => {
      state = reduceEvent(state, ev, buffers, { accept: () => true, dedupe: true }).slice
    }
    const loaded = entry('m', [textPart('p', 'm', 's', 'Texto uno dos')])
    emit(msgUpdated(loaded.info, '/d').event)
    if (otra) emit(partUpdated(textPart('p2', 'm', 's', 'Otra'), '/d').event)
    const id = { sessionID: 's', messageID: 'm', partID: 'p' }
    emit(partDelta({ ...id, delta: ' uno' }, '/d').event)
    emit(partUpdated(loaded.parts[0], '/d').event)
    expect(state.messages.s[0].parts[0]).toMatchObject({ text: 'Texto uno dos' })
    emit(partDelta({ ...id, delta: ' uno' }, '/d').event)
    const after = mergeSnapshot([loaded], state.messages.s, tracker)
    expect(after[0].parts[0]).toMatchObject({ text: 'Texto uno dos uno' })
    expect(after[0].parts).toHaveLength(otra ? 2 : 1)
  })

  it.each(['parte', 'delta'])('tras la carga conserva la actualización por %s y adopta las partes que aún faltan', (tipo) => {
    const buffers = createBuffers()
    const tracker = createLoadTracker()
    buffers.loading.set('s', tracker)
    let state: ConvSlice = { messages: {}, sessions: {}, errors: {}, status: {} }
    const emit = (ev: Parameters<typeof reduceEvent>[1]) => {
      state = reduceEvent(state, ev, buffers, { accept: () => true, dedupe: true }).slice
    }
    emit(partUpdated(textPart('p', 'm', 's', ''), '/d').event)
    emit(partUpdated(textPart('p2', 'm', 's', 'Otra'), '/d').event)
    emit(partDelta({ sessionID: 's', messageID: 'm', partID: 'p2', delta: ' parte' }, '/d').event)
    const loaded = entry('m', [textPart('p', 'm', 's', 'Hola')])
    state.messages.s = mergeSnapshot([loaded], [], tracker)
    buffers.loading.delete('s')
    if (tipo === 'parte') emit(partUpdated(textPart('p', 'm', 's', 'Hola mundo'), '/d').event)
    else emit(partDelta({ sessionID: 's', messageID: 'm', partID: 'p', delta: ' mundo' }, '/d').event)
    expect(buffers.orphanParts.get('m')?.map((p) => p.id)).toEqual(['p2'])
    emit(msgUpdated(loaded.info, '/d').event)
    expect(state.messages.s[0].parts).toMatchObject([
      { id: 'p', text: 'Hola mundo' },
      { id: 'p2', text: 'Otra parte' }
    ])
    expect(buffers.orphanParts.size + buffers.orphanDeltas.size).toBe(0)
    expect(buffers.orphanAt.parts.size + buffers.orphanAt.deltas.size).toBe(0)
  })

  it('separa identificadores similares y conserva campos, orden, solapes y valores no textuales', () => {
    const t = createLoadTracker()
    const original = textPart('p1', 'm2', 's', 'Hola 🦋', { time: { start: 1 } })
    const intacta = textPart('p100', 'm2', 's', 'fin')
    const m1 = entry('m1', [textPart('p10', 'm1', 's', 'A')])
    const m2 = entry('m2', [intacta, original])
    t.deltas.set('p1\u0000text', [' 🦋', '漢'])
    t.deltas.set('p10\u0000text', ['B'])
    t.deltas.set('p1\u0000time', ['ignorar'])
    t.deltas.set('p1\u0000otro', ['e', '\u0301'])
    // La lectura histórica toma los dos primeros segmentos de la clave, sin fusionar las listas de fragmentos.
    t.deltas.set('p1\u0000text\u0000extra', ['漢', '!'])
    const anterior = [...t.deltas].map(([k, v]) => [k, [...v]])
    const merged = mergeSnapshot([m2, m1], [], t)
    expect(merged.map((m) => m.info.id)).toEqual(['m1', 'm2'])
    expect(merged[0].parts[0]).toMatchObject({ id: 'p10', text: 'AB' })
    expect(merged[1].parts[0]).toBe(intacta)
    expect(merged[1].parts[1]).toEqual({ ...original, text: 'Hola 🦋漢!', otro: 'e\u0301' })
    expect(original).toMatchObject({ text: 'Hola 🦋' })
    expect([...t.deltas]).toEqual(anterior)
  })

  it('respeta bajas, altas y actualizaciones en vivo sin volver a sumar sus deltas', () => {
    const t = createLoadTracker()
    const baja = entry('m3', [textPart('p3', 'm3', 's', 'borrado')])
    const anterior = entry('m2', [textPart('p2', 'm2', 's', 'viejo'), textPart('p4', 'm2', 's', 'fuera')])
    const enVivo = entry('m2', [textPart('p2', 'm2', 's', 'vigente!'), textPart('p1', 'm2', 's', 'nueva')])
    enVivo.info = assistantMessage('m2', 's', { modelID: 'actualizado' })
    const alta = entry('m1', [textPart('p5', 'm1', 's', 'alta')])
    t.removedMessages.add('m3')
    t.removedParts.set('m2', new Set(['p4']))
    t.messages.add('m1')
    t.messages.add('m2')
    t.parts.set('m2', new Set(['p2', 'p1']))
    for (const id of ['p1', 'p2', 'p3', 'p4', 'p5']) t.deltas.set(id + '\u0000text', ['obsoleto'])
    const merged = mergeSnapshot([baja, anterior], [enVivo, alta], t)
    expect(merged).toEqual([alta, { info: enVivo.info, parts: [enVivo.parts[1], enVivo.parts[0]] }])
    expect(merged[1].parts[1]).toBe(enVivo.parts[0])
  })

  it('dos sesiones con el mismo identificador de parte usan registros independientes', () => {
    const buffers = createBuffers()
    const snapshot = (id: string) => [entry('m', [textPart('p', 'm', id, 'inicio')], id)]
    for (const id of ['s', 'otra']) buffers.loading.set(id, createLoadTracker())
    const events = ['s', 'otra', 's'].map(
      (sessionID, i) => partDelta({ sessionID, messageID: 'm', partID: 'p', delta: String(i) }, '/simulada').event as TextDelta
    )
    const current = reduceDeltas(
      { s: snapshot('s'), otra: snapshot('otra') },
      events,
      (e) => e,
      () => buffers
    )
    for (const id of ['s', 'otra']) {
      const merged = mergeSnapshot(snapshot(id), current[id], buffers.loading.get(id)!)
      expect(merged).toEqual(current[id])
      expect(merged[0].parts[0]).toMatchObject({ text: id === 's' ? 'inicio02' : 'inicio1' })
    }
  })

  it('no recorre el registro completo por cada parte del historial', () => {
    const t = createLoadTracker()
    const parts = Array.from({ length: 64 }, (_, i) => textPart('p' + i, 'm', 's', 'x'))
    t.deltas.set('p63\u0000text', ['!'])
    t.deltas.set('p7\u0000text', ['?'])
    const recorridos = vi.spyOn(t.deltas, Symbol.iterator)
    try {
      const result = mergeSnapshot([entry('m', parts)], [], t)
      expect(result[0].parts[63]).toMatchObject({ text: 'x!' })
      expect(result[0].parts[7]).toMatchObject({ text: 'x?' })
      expect(recorridos.mock.calls.length).toBeLessThanOrEqual(1)
    } finally {
      recorridos.mockRestore()
    }
  })
})

describe('adopción de partes al reabrir un mensaje', () => {
  it.each(['mensaje', 'delta'])('conserva la extensión más reciente antes de aplicar el siguiente %s', (primero) => {
    const buffers = createBuffers()
    const tracker = createLoadTracker()
    buffers.loading.set('s', tracker)
    let state: ConvSlice = { messages: {}, sessions: {}, errors: {}, status: {} }
    const emit = (ev: Parameters<typeof reduceEvent>[1]) => {
      state = reduceEvent(state, ev, buffers, { accept: () => true, dedupe: true }).slice
    }
    const nueva = textPart('p', 'm', 's', 'Hola mundo')
    emit(partUpdated(nueva, '/d').event)
    const loaded = entry('m', [textPart('p', 'm', 's', 'Hola')])
    state.messages.s = mergeSnapshot([loaded], [], tracker)
    buffers.loading.delete('s')
    if (primero === 'mensaje') emit(msgUpdated(loaded.info, '/d').event)
    emit(partDelta({ sessionID: 's', messageID: 'm', partID: 'p', delta: '!' }, '/d').event)
    emit(msgUpdated(loaded.info, '/d').event)
    expect(state.messages.s[0].parts).toMatchObject([{ id: 'p', text: 'Hola mundo!' }])
    expect(loaded.parts[0]).toMatchObject({ text: 'Hola' })
    expect(buffers.orphanParts.size + buffers.orphanDeltas.size).toBe(0)
    expect(buffers.orphanAt.parts.size + buffers.orphanAt.deltas.size).toBe(0)
  })

  it.each([
    ['pending', 'running', 'c', true],
    ['running', 'pending', 'c', false],
    ['pending', 'running', 'otra', false],
    ['running', 'completed', 'c', true],
    ['completed', 'running', 'c', false]
  ] as const)('herramienta cargada %s, pendiente %s y llamada %s', (base, pendiente, llamada, avanza) => {
    const buffers = createBuffers()
    const tracker = createLoadTracker()
    buffers.loading.set('s', tracker)
    let state: ConvSlice = { messages: {}, sessions: {}, errors: {}, status: {} }
    const emit = (ev: Parameters<typeof reduceEvent>[1]) => {
      state = reduceEvent(state, ev, buffers, { accept: () => true, dedupe: true }).slice
    }
    const crear = (status: string, call: string) => {
      const input = status === 'pending' ? {} : { valor: 2 }
      return toolPart('p', 'm', 's', 'ejemplo', { status, input, raw: '', time: { start: 1 }, output: 'ok' }, call)
    }
    const antes = crear(base, 'c')
    const recibida = crear(pendiente, llamada)
    emit(partUpdated(recibida, '/d').event)
    const loaded = entry('m', [antes])
    state.messages.s = mergeSnapshot([loaded], [], tracker)
    buffers.loading.delete('s')
    emit(msgUpdated(loaded.info, '/d').event)
    expect(state.messages.s[0].parts).toEqual([avanza ? recibida : antes])
    expect(buffers.orphanParts.size).toBe(0)
  })
})

describe('orden de las partes completas y los fragmentos sin historial', () => {
  const iniciar = () => {
    const buffers = createBuffers()
    const info = assistantMessage('m', 's')
    let state: ConvSlice = { messages: {}, sessions: {}, errors: {}, status: {} }
    const emit = (ev: Parameters<typeof reduceEvent>[1]) => {
      state = reduceEvent(state, ev, buffers, { accept: () => true, dedupe: true }).slice
    }
    return {
      buffers,
      mensaje: () => emit(msgUpdated(info, '/d').event),
      parte: (text: string, end?: number) => emit(partUpdated(textPart('p', 'm', 's', text, { time: { start: 1, end } }), '/d').event),
      delta: (delta: string) => emit(partDelta({ sessionID: 's', messageID: 'm', partID: 'p', delta }, '/d').event),
      partes: () => state.messages.s[0].parts
    }
  }

  it.each([false, true])('la parte incluye el bloque previo sin duplicarlo, carga ya terminada %s', (terminada) => {
    const r = iniciar()
    if (terminada) r.buffers.loading.set('s', createLoadTracker())
    r.mensaje()
    r.delta(' uno')
    if (terminada) r.buffers.loading.delete('s')
    r.parte('Texto uno dos')
    expect(r.partes()).toMatchObject([{ text: 'Texto uno dos' }])
    r.delta(' uno')
    expect(r.partes()).toMatchObject([{ text: 'Texto uno dos uno' }])
  })

  it.each([false, true])('al adoptar, un fragmento posterior puede repetir el sufijo, carga %s', (carga) => {
    const r = iniciar()
    if (carga) r.buffers.loading.set('s', createLoadTracker())
    r.parte('Texto uno')
    r.delta(' uno')
    r.mensaje()
    expect(r.partes()).toMatchObject([{ text: 'Texto uno uno' }])
    r.mensaje()
    expect(r.partes()).toMatchObject([{ text: 'Texto uno uno' }])
  })

  it('una entrega tardía idéntica al sufijo de una parte final no añade contenido al adoptar el mensaje', () => {
    const r = iniciar()
    r.parte('Texto uno', 9)
    r.delta(' uno')
    r.mensaje()
    expect(r.partes()).toMatchObject([{ text: 'Texto uno', time: { end: 9 } }])
  })

  it('una parte que aún no incluye el bloque anterior conserva sus fragmentos', () => {
    const r = iniciar()
    r.mensaje()
    r.delta(' tres')
    r.parte('Texto uno dos')
    expect(r.partes()).toMatchObject([{ text: 'Texto uno dos tres' }])
  })
})
