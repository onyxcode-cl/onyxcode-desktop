import { describe, expect, it } from 'vitest'
import { historyReads } from './history-reads'
import type { OpencodeClient } from './opencode'
import {
  assistantMessage,
  makeSession,
  msgUpdated,
  partDelta,
  partUpdated,
  resetEventIds,
  textPart,
  userMessage
} from '../../../test/fixtures/events'
import {
  beforeMessage,
  byMessage,
  createBuffers,
  createLoadTracker,
  evictMessages,
  forgetOrphansOf,
  markSeen,
  mergeSnapshot,
  pickEvictions,
  pinClosure,
  reconcileRunStatus,
  ORPHAN_MAX_KEYS,
  ORPHAN_TTL_MS,
  reduceEvent,
  selectSessionsForDirectory,
  type ConvSlice,
  type Effect
} from './session-reducer'

const empty = (): ConvSlice => ({ messages: {}, status: {}, errors: {}, sessions: {} })
const open = { accept: () => true, dedupe: false }
type Ev = Parameters<typeof reduceEvent>[1]
const status = (sessionID: string, type: string, id?: string): Ev =>
  ({ id, type: 'session.status', properties: { sessionID, status: { type } } }) as unknown as Ev

describe('F8-B630 orden del motor', () => {
  it('usa fecha de creación y desempata por ID, también cuando falta una fecha válida', () => {
    const a = { id: 'msg_a', time: { created: 10 } }
    const z = { id: 'msg_z', time: { created: 0 } }
    expect(byMessage(z, a)).toBeLessThan(0)
    expect(byMessage(a, { ...z, time: a.time })).toBeLessThan(0)
    expect(byMessage({ id: 'msg_z' }, a)).toBeGreaterThan(0)
    expect(byMessage(a, { id: 'msg_z', time: { created: NaN } })).toBeLessThan(0)
    expect(byMessage(a, a)).toBe(0)
  })

  it('recorta por posición, conserva la referencia sin marca y usa el ID solo cuando la marca falta en el historial', () => {
    const entries = ['z', 'b', 'a'].map((id) => ({ info: { id } }))
    expect(beforeMessage(entries)).toBe(entries)
    expect(beforeMessage(entries, null)).toBe(entries)
    expect(beforeMessage(entries, 'b')).toEqual([entries[0]])
    expect(beforeMessage(entries, 'z')).toEqual([])
    expect(beforeMessage(entries, 'c')).toEqual(entries.slice(1))
    expect(beforeMessage(entries, 'zz')).toBe(entries)
  })

  it('reubica una fecha corregida sin duplicar el mensaje ni cambiar sus partes', () => {
    const b = createBuffers()
    let s = empty()
    const emit = (event: Ev) => {
      s = reduceEvent(s, event, b, open).slice
    }
    emit(msgUpdated(userMessage('z', 's', { time: { created: 20 } }), '/d').event)
    emit(msgUpdated(assistantMessage('a', 's', { time: { created: 10 } }), '/d').event)
    emit(partUpdated(textPart('p2', 'a', 's', 'segundo'), '/d').event)
    emit(partUpdated(textPart('p1', 'a', 's', 'primero'), '/d').event)
    const previous = s.messages.s
    const changed = msgUpdated(assistantMessage('a', 's', { time: { created: 30 } }), '/d').event
    emit(changed)
    emit(changed)
    expect(previous.map((m) => m.info.id)).toEqual(['a', 'z'])
    expect(s.messages.s.map((m) => m.info.id)).toEqual(['z', 'a'])
    expect(s.messages.s[1].parts).toBe(previous[0].parts)
    expect(s.messages.s[1].parts.map((p) => p.id)).toEqual(['p1', 'p2'])
  })
})

describe('reduceEvent', () => {
  it('devuelve la misma referencia si no hay cambio', () => {
    resetEventIds()
    const b = createBuffers()
    const s = empty()
    // evento desconocido
    expect(reduceEvent(s, { type: 'todo.updated', properties: {} } as unknown as Ev, b, open).slice).toBe(s)
    // delta sobre un mensaje inexistente
    expect(
      reduceEvent(s, partDelta({ sessionID: 'ses', messageID: 'msg_1', partID: 'prt_1', delta: 'x' }, '/d').event, b, open).slice
    ).toBe(s)
    // parte huérfana: no toca el slice, se encola en los buffers
    const r = reduceEvent(s, partUpdated(textPart('prt_1', 'msg_1', 'ses', 'a'), '/d').event, b, open)
    expect(r.slice).toBe(s)
    expect(b.orphanParts.get('msg_1')).toHaveLength(1)
    // ...y se adopta al llegar el mensaje
    const r2 = reduceEvent(s, msgUpdated(userMessage('msg_1', 'ses'), '/d').event, b, open)
    expect(r2.slice).not.toBe(s)
    expect(r2.slice.messages['ses'][0].parts).toHaveLength(1)
    expect(b.orphanParts.has('msg_1')).toBe(false)
  })

  it('emite became-idle solo en la transición busy→idle', () => {
    const b = createBuffers()
    let s = empty()
    const step = (ev: Ev): Effect[] => {
      const r = reduceEvent(s, ev, b, open)
      s = r.slice
      return r.effects
    }
    expect(step(status('s1', 'busy'))).toEqual([])
    expect(step(status('s1', 'idle'))).toEqual([{ type: 'became-idle', sessionID: 's1', prev: 'busy' }])
    expect(s.status['s1']).toBe('idle')
    expect(step(status('s1', 'idle'))).toEqual([])
  })

  it('accept=false no muta ni encola', () => {
    const b = createBuffers()
    const s = empty()
    const no = { accept: () => false, dedupe: false }
    for (const ev of [
      status('s1', 'busy'),
      msgUpdated(assistantMessage('msg_1', 's1'), '/d').event,
      partUpdated(textPart('prt_1', 'msg_1', 's1', 'a'), '/d').event
    ]) {
      const r = reduceEvent(s, ev, b, no)
      expect(r.slice).toBe(s)
      expect(r.effects).toEqual([])
    }
    expect(s).toEqual(empty())
    expect(b.orphanParts.size).toBe(0)
  })

  it('dedupe descarta ids ya vistos', () => {
    const b = createBuffers()
    const dd = { accept: () => true, dedupe: true }
    const first = reduceEvent(empty(), status('s1', 'busy', 'e1'), b, dd)
    expect(first.slice.status['s1']).toBe('busy')
    const s = empty()
    expect(reduceEvent(s, status('s1', 'busy', 'e1'), b, dd).slice).toBe(s)
  })
})

describe('buffers', () => {
  it('son independientes entre instancias', () => {
    const a = createBuffers()
    const b = createBuffers()
    reduceEvent(empty(), partUpdated(textPart('prt_1', 'msg_1', 'ses', 'a'), '/d').event, a, open)
    expect(a.orphanParts.size).toBe(1)
    expect(b.orphanParts.size).toBe(0)
    expect(markSeen(a.seen, 'x')).toBe(true)
    expect(markSeen(b.seen, 'x')).toBe(true)
    expect(markSeen(a.seen, 'x')).toBe(false)
  })

  it('seen expulsa los 500 más antiguos al pasar seenMax', () => {
    const b = createBuffers({ seenMax: 3 })
    for (const id of ['a', 'b', 'c', 'd']) markSeen(b.seen, id)
    expect(b.seen.order).toEqual([])
    expect(markSeen(b.seen, 'a')).toBe(true)
  })
})

describe('selectSessionsForDirectory (pura)', () => {
  // F6-B10: el resultado dependía de useSessions.getState() y las listas memoizadas por
  // `sessions` no se refrescaban al cambiar solo directorySource/sessionSource.
  it('cambia el resultado si solo cambia directorySource o sessionSource', () => {
    const D = '/proj'
    const main = makeSession('main', D)
    const cw = makeSession('cw', D)
    const sessions = { main, cw }
    const sessionSource: Record<string, string> = { cw: 'http://cw' }
    const ids = (directorySource: Record<string, string>, src = sessionSource): string[] =>
      selectSessionsForDirectory({ sessions, sessionSource: src, directorySource }, D).map((s) => s.id)
    expect(ids({})).toEqual(['main'])
    expect(ids({ [D]: 'http://cw' })).toEqual(['cw'])
    expect(ids({}, {}).sort()).toEqual(['cw', 'main'])
  })
})

describe('deltas huérfanos (F6-B2)', () => {
  const text = (s: ConvSlice, sid = 'ses'): string => (s.messages[sid][0].parts[0] as { text: string }).text
  const withMessage = (b: ReturnType<typeof createBuffers>): ConvSlice =>
    reduceEvent(empty(), msgUpdated(assistantMessage('msg_1', 'ses'), '/d').event, b, open).slice
  const delta = (partID: string, d: string): Ev => partDelta({ sessionID: 'ses', messageID: 'msg_1', partID, delta: d }, '/d').event

  it.each([false, true])('al recrear un mensaje durante la carga solo aplica sus fragmentos nuevos (corte %s)', async (cut) => {
    const b = createBuffers()
    const reads = historyReads()
    const info = assistantMessage('msg_1', 'ses')
    const other = assistantMessage('msg_2', 'ses')
    let s = withMessage(b)
    const emit = (ev: Ev) => {
      s = reduceEvent(s, ev, b, open).slice
    }
    await reads.run(
      'ses',
      { buffers: b, client: {} as OpencodeClient, directory: '/d', entries: () => s.messages.ses },
      () => {},
      async (read) => {
        if (cut) emit(partUpdated(textPart('prt_1', info.id, 'ses', 'Texto'), '/d').event)
        emit(delta('prt_1', ' viejo'))
        if (cut) reads.checkpoint('ses')
        emit(partDelta({ sessionID: 'ses', messageID: other.id, partID: 'prt_2', delta: ' aparte' }, '/d').event)
        emit({ type: 'message.removed', properties: { sessionID: 'ses', messageID: info.id } } as Ev)
        emit(msgUpdated(info, '/d').event)
        emit(delta('prt_1', ' nuevo'))
        const merged = read.merge(
          [
            { info, parts: [textPart('prt_1', info.id, 'ses', 'Texto')] },
            { info: other, parts: [textPart('prt_2', other.id, 'ses', 'Otro')] }
          ],
          s.messages.ses
        )
        expect(merged.map((m) => m.parts[0])).toMatchObject([{ text: 'Texto nuevo' }, { text: 'Otro aparte' }])
        read.applied()
      }
    )
    expect(b.orphanDeltas.size + b.orphanAt.deltas.size + b.loading.size).toBe(0)
  })

  it('un delta antes de part.updated no se pierde', () => {
    const b = createBuffers()
    let s = withMessage(b)
    s = reduceEvent(s, delta('prt_1', 'Ho'), b, open).slice
    s = reduceEvent(s, delta('prt_1', 'la'), b, open).slice
    s = reduceEvent(s, partUpdated(textPart('prt_1', 'msg_1', 'ses', ''), '/d').event, b, open).slice
    expect(text(s)).toBe('Hola')
    expect(b.orphanDeltas.size).toBe(0)
  })

  it('al recrear una parte durante la carga conserva los fragmentos de su hermana', () => {
    const b = createBuffers()
    const tracker = createLoadTracker()
    b.loading.set('ses', tracker)
    const s = empty()
    const info = assistantMessage('msg_1', 'ses')
    const part = textPart('prt_1', info.id, 'ses', 'Nueva')
    reduceEvent(s, delta('prt_1', ' viejo'), b, open)
    reduceEvent(s, delta('prt_2', ' vigente'), b, open)
    reduceEvent(s, { type: 'message.part.removed', properties: { sessionID: 'ses', messageID: info.id, partID: part.id } } as Ev, b, open)
    reduceEvent(s, partUpdated(part, '/d').event, b, open)
    const [merged] = mergeSnapshot([{ info, parts: [part, textPart('prt_2', info.id, 'ses', 'Texto')] }], [], tracker)
    expect(merged.parts).toMatchObject([{ text: 'Nueva' }, { text: 'Texto vigente' }])
  })

  it('si part.updated ya incluye el delta, no se duplica', () => {
    const b = createBuffers()
    let s = withMessage(b)
    s = reduceEvent(s, delta('prt_1', 'Ho'), b, open).slice
    s = reduceEvent(s, delta('prt_1', 'la'), b, open).slice
    s = reduceEvent(s, partUpdated(textPart('prt_1', 'msg_1', 'ses', 'Hola'), '/d').event, b, open).slice
    expect(text(s)).toBe('Hola')
    // con solo el primer trozo incluido, añade el resto
    const b2 = createBuffers()
    let s2 = withMessage(b2)
    s2 = reduceEvent(s2, delta('prt_1', 'Ho'), b2, open).slice
    s2 = reduceEvent(s2, delta('prt_1', 'la'), b2, open).slice
    s2 = reduceEvent(s2, partUpdated(textPart('prt_1', 'msg_1', 'ses', 'Ho'), '/d').event, b2, open).slice
    expect(text(s2)).toBe('Hola')
  })

  it('el delta llega antes que el mensaje y la parte: se aplica cuando aparece la parte', () => {
    const b = createBuffers()
    let s = empty()
    s = reduceEvent(s, delta('prt_1', 'xy'), b, open).slice
    s = reduceEvent(s, msgUpdated(assistantMessage('msg_1', 'ses'), '/d').event, b, open).slice
    s = reduceEvent(s, partUpdated(textPart('prt_1', 'msg_1', 'ses', ''), '/d').event, b, open).slice
    expect(text(s)).toBe('xy')
  })

  it('los huérfanos caducan por TTL', () => {
    let t = 1_000
    const b = createBuffers({ now: () => t })
    let s = withMessage(b)
    s = reduceEvent(s, delta('prt_1', 'viejo'), b, open).slice
    t += ORPHAN_TTL_MS + 1
    s = reduceEvent(s, partUpdated(textPart('prt_1', 'msg_1', 'ses', ''), '/d').event, b, open).slice
    expect(text(s)).toBe('')
    expect(b.orphanDeltas.size).toBe(0)
    // partes huérfanas: también caducan
    reduceEvent(empty(), partUpdated(textPart('prt_2', 'msg_9', 'ses', 'a'), '/d').event, b, open)
    expect(b.orphanParts.has('msg_9')).toBe(true)
    t += ORPHAN_TTL_MS + 1
    const r = reduceEvent(empty(), msgUpdated(assistantMessage('msg_9', 'ses'), '/d').event, b, open)
    expect(r.slice.messages['ses'][0].parts).toEqual([])
  })

  it('tope de claves: se descartan las más antiguas', () => {
    const b = createBuffers()
    const s = withMessage(b)
    for (let i = 0; i < ORPHAN_MAX_KEYS + 20; i++) reduceEvent(s, delta(`prt_${i}`, 'x'), b, open)
    expect(b.orphanDeltas.size).toBe(ORPHAN_MAX_KEYS)
    const ids = [...b.orphanDeltas.values()].map((part) => part.id)
    expect(ids).not.toContain('prt_0')
    expect(ids).toContain(`prt_${ORPHAN_MAX_KEYS + 19}`)
    for (let i = 0; i < ORPHAN_MAX_KEYS + 20; i++) {
      reduceEvent(empty(), partUpdated(textPart('p', `m_${i}`, 'ses', 'a'), '/d').event, b, open)
    }
    expect(b.orphanParts.size).toBe(ORPHAN_MAX_KEYS)
    expect(b.orphanAt.parts.size).toBe(ORPHAN_MAX_KEYS)
  })

  it('un nuevo fragmento de la misma clave no revive el texto caducado', () => {
    let now = 0
    const b = createBuffers({ now: () => now })
    const s = withMessage(b)
    reduceEvent(s, delta('prt_1', 'viejo'), b, open)
    now += ORPHAN_TTL_MS + 1
    reduceEvent(s, delta('prt_1', 'nuevo'), b, open)
    const result = reduceEvent(s, partUpdated(textPart('prt_1', 'msg_1', 'ses', ''), '/d').event, b, open)
    expect(text(result.slice)).toBe('nuevo')
  })

  it.each(['sesión', 'mensaje', 'parte'])('al olvidar una %s suelta los fragmentos de esa respuesta y conserva los demás', (scope) => {
    const b = createBuffers()
    const s = withMessage(b)
    reduceEvent(s, delta('prt_1', 'viejo'), b, open)
    const other = partDelta({ sessionID: 'otra', messageID: 'otro', partID: 'prt_2', delta: 'texto' }, '/d').event
    reduceEvent(s, other, b, open)
    if (scope === 'sesión') forgetOrphansOf(b, new Set(['ses']))
    else {
      const properties = { sessionID: 'ses', messageID: 'msg_1', partID: 'prt_1' }
      reduceEvent(s, { type: scope === 'mensaje' ? 'message.removed' : 'message.part.removed', properties } as Ev, b, open)
    }
    expect(b.orphanDeltas.size).toBe(1)
    expect(b.orphanAt.deltas.size).toBe(1)
    const result = reduceEvent(s, partUpdated(textPart('prt_1', 'msg_1', 'ses', 'nuevo'), '/d').event, b, open)
    expect(text(result.slice)).toBe('nuevo')
  })

  it('una parte de otra conversación no adopta ni destruye texto ajeno aunque coincida el ID', () => {
    const b = createBuffers()
    const s = withMessage(b)
    const other = partDelta({ sessionID: 'otra', messageID: 'otro', partID: 'prt_1', delta: 'privado' }, '/d').event
    reduceEvent(s, other, b, open)
    const result = reduceEvent(s, partUpdated(textPart('prt_1', 'msg_1', 'ses', ''), '/d').event, b, open)
    expect(text(result.slice)).toBe('')
    expect(b.orphanDeltas.size).toBe(1)
  })

  it('una parte nueva no renueva las partes vencidas de un mensaje pendiente', () => {
    let now = 0
    const b = createBuffers({ now: () => now })
    reduceEvent(empty(), partUpdated(textPart('a', 'msg_1', 'ses', 'viejo'), '/d').event, b, open)
    now += ORPHAN_TTL_MS + 1
    reduceEvent(empty(), partUpdated(textPart('b', 'msg_1', 'ses', 'nuevo'), '/d').event, b, open)
    const s = withMessage(b)
    expect(s.messages.ses[0].parts.map((p) => p.id)).toEqual(['b'])
  })
})

describe('reconcileRunStatus (F6-B5)', () => {
  it('ausente del servidor -> idle; busy/retry -> se aplica', () => {
    const next = reconcileRunStatus({ a: 'busy', b: 'idle', c: 'retry' }, { b: { type: 'busy' }, c: { type: 'retry' } }, ['a', 'b', 'c'])
    expect(next).toEqual({ a: 'idle', b: 'busy', c: 'retry' })
  })
  it('fuera de ámbito queda intacto', () => {
    const next = reconcileRunStatus({ a: 'busy', out: 'busy' }, {}, ['a'])
    expect(next).toEqual({ a: 'idle', out: 'busy' })
  })
  it('null si no hay cambio (y no muta la entrada)', () => {
    const cur = { a: 'busy' as const, b: 'idle' as const }
    expect(reconcileRunStatus(cur, { a: { type: 'busy' } }, ['a', 'b', 'nueva'])).toBeNull()
    expect(reconcileRunStatus({}, {}, ['a'])).toBeNull()
    const changed = reconcileRunStatus(cur, {}, ['a'])
    expect(changed).toEqual({ a: 'idle', b: 'idle' })
    expect(cur.a).toBe('busy')
  })
})

describe('LRU de messages: primitivas puras', () => {
  const pin = (...ids: string[]): Set<string> => new Set(ids)
  const empty = { candidates: [] as string[], pinned: new Set<string>(), lastAccess: new Map<string, number>(), max: 2 }

  it('pickEvictions: no desaloja si hay ≤ max', () => {
    expect(pickEvictions({ ...empty, candidates: ['a', 'b'], max: 2 })).toEqual([])
    expect(pickEvictions({ ...empty, candidates: [], max: 0 })).toEqual([])
  })
  it('pickEvictions: primero las nunca accedidas', () => {
    const lastAccess = new Map([
      ['a', 5],
      ['c', 9]
    ])
    expect(pickEvictions({ ...empty, candidates: ['a', 'b', 'c'], lastAccess, max: 2 })).toEqual(['b'])
  })
  it('pickEvictions: orden por lastAccess ascendente', () => {
    const lastAccess = new Map([
      ['a', 30],
      ['b', 10],
      ['c', 20],
      ['d', 40]
    ])
    expect(pickEvictions({ ...empty, candidates: ['a', 'b', 'c', 'd'], lastAccess, max: 1 })).toEqual(['b', 'c', 'a'])
  })
  it('pickEvictions: nunca devuelve fijadas y el tope cuenta solo las no fijadas', () => {
    const lastAccess = new Map([
      ['a', 1],
      ['b', 2],
      ['c', 3]
    ])
    expect(pickEvictions({ ...empty, candidates: ['a', 'b', 'c'], pinned: pin('a'), lastAccess, max: 1 })).toEqual(['b'])
    expect(pickEvictions({ ...empty, candidates: ['a', 'b', 'c'], pinned: pin('a', 'b', 'c'), max: 0 })).toEqual([])
  })
  it('evictMessages: misma referencia sin ids o sin coincidencias', () => {
    const s = { messages: { a: [] }, loaded: { a: true }, loadingMessages: {} }
    expect(evictMessages(s, [])).toBe(s)
    expect(evictMessages(s, ['zzz'])).toBe(s)
  })
  it('evictMessages: limpia messages, loaded y loadingMessages juntos y no muta el original', () => {
    const s = { messages: { a: [], b: [] }, loaded: { a: true, b: true }, loadingMessages: { a: false } }
    const r = evictMessages(s, ['a'])
    expect(r).not.toBe(s)
    expect(Object.keys(r.messages)).toEqual(['b'])
    expect(r.loaded).toEqual({ b: true })
    expect(r.loadingMessages).toEqual({})
    expect(Object.keys(s.messages)).toEqual(['a', 'b'])
  })
  it('forgetOrphansOf: filtra por part.sessionID y conserva el resto', () => {
    const b = createBuffers()
    b.orphanParts.set('m1', [textPart('p1', 'm1', 'sA', 'x')])
    b.orphanAt.parts.set('m1', 1)
    b.orphanParts.set('m2', [textPart('p2', 'm2', 'sA', 'x'), textPart('p3', 'm2', 'sB', 'y')])
    b.orphanAt.parts.set('m2', 1)
    b.orphanParts.set('m3', [textPart('p4', 'm3', 'sB', 'z')])
    forgetOrphansOf(b, new Set(['sA']))
    expect(b.orphanParts.has('m1')).toBe(false)
    expect(b.orphanAt.parts.has('m1')).toBe(false)
    expect(b.orphanParts.get('m2')?.map((p) => p.id)).toEqual(['p3'])
    expect(b.orphanParts.get('m3')).toHaveLength(1)
  })
  it('pinClosure: incluye raíz e hijas de las fijadas y no a las demás', () => {
    const sessions = {
      root: makeSession('root', '/d'),
      kid: makeSession('kid', '/d', { parentID: 'root' }),
      grandkid: makeSession('grandkid', '/d', { parentID: 'kid' }),
      sibling: makeSession('sibling', '/d', { parentID: 'root' }),
      other: makeSession('other', '/d')
    }
    expect([...pinClosure(sessions, ['kid'])].sort()).toEqual(['grandkid', 'kid', 'root'])
    expect([...pinClosure(sessions, ['root'])].sort()).toEqual(['grandkid', 'kid', 'root', 'sibling'])
    expect([...pinClosure(sessions, ['other'])]).toEqual(['other'])
  })
})
