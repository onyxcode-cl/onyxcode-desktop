/** F8-B32 (H6): tareas «Interrumpidas» (último mensaje del asistente sin `time.completed`) y sin falsos positivos. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeSession } from '../../../../../test/fixtures/events'

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
vi.mock('../bridge', () => ({ cw: vi.fn(async () => undefined) }))

const D = '/proj'
const SRC = 'http://cw'

let useSessions: (typeof import('../../../stores/sessions'))['useSessions']
let store: typeof import('./store')
let util: typeof import('./util')

const msg = (id: string, role: 'user' | 'assistant', time: Record<string, number>, extra: Record<string, unknown> = {}) =>
  ({ info: { id, role, sessionID: 's', time, ...extra }, parts: [] }) as never

beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  ;({ useSessions } = await import('../../../stores/sessions'))
  store = await import('./store')
  util = await import('./util')
})

describe('endedMidTurn', () => {
  it('true si el último mensaje del asistente no tiene completed ni error', () => {
    expect(util.endedMidTurn([msg('1', 'user', { created: 1 }), msg('2', 'assistant', { created: 2 })])).toBe(true)
  })
  it('false si está completo, con error/aborto o sin asistente', () => {
    expect(util.endedMidTurn([msg('2', 'assistant', { created: 2, completed: 3 })])).toBe(false)
    expect(util.endedMidTurn([msg('2', 'assistant', { created: 2 }, { error: { name: 'MessageAbortedError' } })])).toBe(false)
    expect(util.endedMidTurn([msg('1', 'user', { created: 1 })])).toBe(false)
    expect(util.endedMidTurn(undefined)).toBe(false)
  })
})

describe('taskStatus con interrumpida', () => {
  const base = { waiting: false, error: null, entries: [] }
  it('muestra «interrumpida» solo si la sesión no está ocupada', () => {
    expect(util.taskStatus({ ...base, run: 'idle', interrupted: true })).toBe('interrupted')
    expect(util.taskStatus({ ...base, run: 'busy', interrupted: true })).toBe('running')
  })
})

describe('scanInterrupted', () => {
  function setup(statusOf: Record<string, 'busy' | 'idle'>) {
    const now = Date.now()
    for (const id of ['cortada', 'completa', 'ocupada']) {
      useSessions.getState().upsertSession(makeSession(id, D, { time: { created: now - 5000, updated: now - 1000 } }), SRC)
    }
    useSessions.setState({ status: statusOf })
    const data: Record<string, unknown[]> = {
      cortada: [msg('u1', 'user', { created: 1 }), msg('a1', 'assistant', { created: 2 })],
      completa: [msg('u1', 'user', { created: 1 }), msg('a1', 'assistant', { created: 2, completed: 3 })],
      ocupada: [msg('u1', 'user', { created: 1 }), msg('a1', 'assistant', { created: 2 })]
    }
    const client = { session: { messages: vi.fn(async ({ sessionID }: { sessionID: string }) => ({ data: data[sessionID] })) } }
    store.useTasks.setState({
      client: client as never,
      folder: D,
      conn: { baseUrl: SRC, folder: D } as never,
      permissions: {},
      questions: {}
    })
    return client
  }

  it('marca la cortada y no la completa ni la que sigue ocupada', async () => {
    const client = setup({ ocupada: 'busy' })
    await store.scanInterrupted(client as never, D)
    expect(Object.keys(store.useTasks.getState().interrupted)).toEqual(['cortada'])
    // la ocupada ni siquiera se consulta
    expect(client.session.messages).not.toHaveBeenCalledWith(expect.objectContaining({ sessionID: 'ocupada' }))
  })

  it('se quita la marca al volver a estar ocupada y solo se revisa una vez por servidor', async () => {
    const client = setup({})
    await store.scanInterrupted(client as never, D)
    const calls = client.session.messages.mock.calls.length
    await store.scanInterrupted(client as never, D)
    expect(client.session.messages.mock.calls.length).toBe(calls)
    expect(store.useTasks.getState().interrupted.cortada).toBe(true)
    useSessions.getState().setStatus('cortada', 'busy')
    expect(store.useTasks.getState().interrupted.cortada).toBeUndefined()
  })

  it('solo pide el último mensaje, incluso si el servidor devuelve más y hay un turno posterior', async () => {
    const client = setup({ ocupada: 'busy', completa: 'busy' })
    client.session.messages.mockResolvedValueOnce({ data: [msg('a1', 'assistant', { created: 1 }), msg('u2', 'user', { created: 2 })] })
    await store.scanInterrupted(client as never, D)
    expect(client.session.messages).toHaveBeenCalledWith({ sessionID: 'cortada', directory: D, limit: 1 })
    expect(store.useTasks.getState().interrupted).toEqual({})
    expect(useSessions.getState().messages.cortada).toBeUndefined()
  })

  it('revisa como máximo doce recientes en grupos de tres sin duplicar consultas en curso', async () => {
    const client = setup({})
    const now = Date.now()
    for (let i = 0; i < 18; i++) {
      useSessions.getState().upsertSession(makeSession('t' + i, D, { time: { created: now - 500, updated: now - i } }), SRC)
    }
    const gate = Promise.withResolvers<void>()
    let active = 0
    let peak = 0
    client.session.messages.mockImplementation(async () => {
      peak = Math.max(peak, ++active)
      await gate.promise
      active--
      return { data: [] }
    })
    const scan = store.scanInterrupted(client as never, D)
    useSessions.getState().upsertSession(makeSession('nueva', D, { time: { created: now, updated: now + 1 } }), SRC)
    const again = store.scanInterrupted(client as never, D)
    expect(client.session.messages).toHaveBeenCalledTimes(3)
    gate.resolve()
    await Promise.all([scan, again])
    expect(peak).toBe(3)
    expect(client.session.messages).toHaveBeenCalledTimes(12)
    expect(client.session.messages.mock.calls.map(([q]) => q.sessionID)).toEqual(Array.from({ length: 12 }, (_, i) => 't' + i))
  })

  it('reintenta en la siguiente sincronización solo la lectura fallida', async () => {
    const client = setup({ ocupada: 'busy' })
    client.session.messages.mockRejectedValueOnce(new Error('corte'))
    await store.scanInterrupted(client as never, D)
    expect(store.useTasks.getState().interrupted).toEqual({})
    await store.scanInterrupted(client as never, D)
    expect(client.session.messages.mock.calls.map(([q]) => q.sessionID)).toEqual(['cortada', 'completa', 'cortada'])
    expect(store.useTasks.getState().interrupted).toEqual({ cortada: true })
  })

  it('excluye permisos y preguntas de ayudantes, y el plan pendiente del equipo', async () => {
    const client = setup({})
    useSessions.getState().upsertSession(makeSession('hija', D, { parentID: 'cortada' }), SRC)
    store.useTasks.setState({
      permissions: { p: { sessionID: 'hija' } as never },
      questions: { q: { sessionID: 'completa' } as never },
      accessRequest: { id: 'r', sessionId: 'ocupada', apps: [], plan: ['paso'] }
    })
    await store.scanInterrupted(client as never, D)
    expect(client.session.messages).not.toHaveBeenCalled()
  })

  it.each(['permiso', 'pregunta', 'ayudante', 'usuario', 'completado', 'conexión', 'archivada'] as const)(
    'descarta la lectura desactualizada al cambiar el estado durante la consulta (%s)',
    async (kind) => {
      const client = setup({ completa: 'busy', ocupada: 'busy' })
      useSessions.getState().upsertSession(makeSession('hija', D, { parentID: 'cortada' }), SRC)
      const scan = store.scanInterrupted(client as never, D)
      expect(client.session.messages).toHaveBeenCalledTimes(1)
      if (kind === 'permiso') store.useTasks.setState({ permissions: { p: { sessionID: 'hija' } as never } })
      if (kind === 'pregunta') store.useTasks.setState({ questions: { q: { sessionID: 'cortada' } as never } })
      if (kind === 'ayudante') useSessions.getState().setStatus('hija', 'busy')
      if (kind === 'usuario') useSessions.setState({ messages: { cortada: [msg('u2', 'user', { created: 4 })] } })
      if (kind === 'completado') useSessions.setState({ messages: { cortada: [msg('a1', 'assistant', { created: 2, completed: 4 })] } })
      if (kind === 'conexión') store.useTasks.setState((s) => ({ conn: { ...s.conn! } }))
      if (kind === 'archivada')
        useSessions.getState().upsertSession(makeSession('cortada', D, { time: { created: 1, updated: 2, archived: 3 } }), SRC)
      await scan
      expect(store.useTasks.getState().interrupted).toEqual({})
    }
  )
})
