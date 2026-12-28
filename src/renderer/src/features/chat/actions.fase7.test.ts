/**
 * Fase 7 · G3: `syncChatRunStatus` con entradas huérfanas (F7-B10, bug 5 del E2E) e invalidación de `loaded`
 * al reconectar el stream (F7-B14).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeApi } from '../../../../test/setup'
import { makeSession } from '../../../../test/fixtures/events'

// El stream SSE real no se abre: se captura `onOpen` para simular (re)conexiones.
const streamOpts = vi.hoisted(() => ({ onOpen: undefined as (() => void) | undefined }))
vi.mock('../../lib/opencode', async (orig) => ({
  ...(await orig<typeof import('../../lib/opencode')>()),
  startEventStream: (_c: unknown, _h: unknown, o: { onOpen?: () => void }) => {
    streamOpts.onOpen = o.onOpen
    return () => undefined
  }
}))

type Sessions = typeof import('../../stores/sessions')
let S: Sessions
let A: typeof import('./actions')
let server: typeof import('../../stores/server')
const D = '/chat'
const connection = { baseUrl: 'http://127.0.0.1:1', authorization: 'x', username: 'test', chatDirectory: D }

beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  S = await import('../../stores/sessions')
  server = await import('../../stores/server')
  A = await import('./actions')
})

function installServer(over: {
  status?: () => Promise<{ data?: Record<string, { type: string }> }>
  list?: () => Promise<{ data: unknown[] }>
}): void {
  const client = {
    session: {
      status: over.status ?? (() => Promise.resolve({ data: {} })),
      list: over.list ?? (() => Promise.resolve({ data: [] }))
    }
  }
  server.useServer.setState({ client: client as never, connection })
}
const st = (): ReturnType<Sessions['useSessions']['getState']> => S.useSessions.getState()

describe('F7-B10: syncChatRunStatus limpia entradas busy huérfanas', () => {
  it('tras reiniciar el sidecar (la lista ya no tiene la sesión) status[sid] pasa a idle', async () => {
    installServer({ list: () => Promise.resolve({ data: [] }), status: () => Promise.resolve({ data: {} }) })
    st().upsertSession(makeSession('s1', D))
    st().setStatus('s1', 'busy')
    await A.loadChatSessions() // vacía `sessions`
    expect(st().sessions['s1']).toBeUndefined()
    await A.syncChatRunStatus()
    expect(st().status['s1']).toBe('idle')
  })

  it('una entrada huérfana que el servidor sigue reportando busy se conserva', async ({ onTestFinished }) => {
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ estado: 'inactiva' }))
    onTestFinished(() => request.mockRestore())
    installServer({ status: () => Promise.resolve({ data: { s1: { type: 'busy' } } }) })
    st().setStatus('s1', 'busy')
    await A.syncChatRunStatus()
    expect(request).toHaveBeenCalledWith(connection.baseUrl + '/experimental/session/s1/compactacion?directory=%2Fchat', expect.anything())
    expect(st().status['s1']).toBe('busy')
  })

  it('las entradas de un servidor de Tasks no se tocan', async () => {
    installServer({})
    st().upsertSession(makeSession('cw', D), 'http://tasks')
    st().setStatus('cw', 'busy')
    await A.syncChatRunStatus()
    expect(st().status['cw']).toBe('busy')
  })

  it('no degrada a idle una sesión que pasó a busy mientras se pedía el estado', async () => {
    let release!: (v: { data: Record<string, { type: string }> }) => void
    installServer({ status: () => new Promise((r) => (release = r)) })
    st().upsertSession(makeSession('s1', D))
    st().setStatus('s1', 'idle')
    const sync = A.syncChatRunStatus()
    st().setStatus('s1', 'busy') // llega el evento durante la petición
    release({ data: {} }) // la foto del servidor es anterior
    await sync
    expect(st().status['s1']).toBe('busy')
  })

  it('una sesión busy antes de la petición y ausente del servidor sí pasa a idle', async () => {
    installServer({ status: () => Promise.resolve({ data: {} }) })
    st().upsertSession(makeSession('s1', D))
    st().setStatus('s1', 'busy')
    await A.syncChatRunStatus()
    expect(st().status['s1']).toBe('idle')
  })
})

describe('F7-B14: al reconectar el stream, loaded=false salvo la conversación activa', () => {
  beforeEach(({ onTestFinished }) => {
    streamOpts.onOpen = undefined
    const start = fakeApi.on.mock.calls.length
    onTestFinished(server.useServer.getState().init())
    const calls = fakeApi.on.mock.calls.slice(start) as unknown as [string, (c: unknown) => void][]
    const onConn = calls.find((c) => c[0] === 'opencode:connection')?.[1] as (c: unknown) => void
    onConn(connection)
    expect(streamOpts.onOpen).toBeTypeOf('function')
  })

  it('al reabrir el mismo stream no reaparecen las tarjetas de una lectura anterior aunque la nueva falle', async ({ onTestFinished }) => {
    const { useChat } = await import('./store')
    st().upsertSession(makeSession('s1', D))
    let endQuestions!: (value: { data: unknown[] }) => void
    const list = vi
      .fn()
      .mockReturnValueOnce(new Promise((resolve) => (endQuestions = resolve)))
      .mockRejectedValue(new Error('sin red'))
    server.useServer.setState({ client: { question: { list } } as never })
    let endForms!: (response: Response) => void
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(() => new Promise<Response>((resolve) => (endForms = resolve)))
      .mockImplementation(async () => Response.json({}, { status: 404 }))
    onTestFinished(() => request.mockRestore())
    const first = Promise.all([A.loadChatQuestions(), A.loadChatElicitations()])
    await Promise.resolve()
    streamOpts.onOpen!()
    await Promise.resolve()
    expect(list).toHaveBeenCalledTimes(2)
    expect(request).toHaveBeenCalledTimes(2)
    endQuestions({ data: [{ id: 'q1', sessionID: 's1', questions: [] }] })
    endForms(
      Response.json([
        {
          id: 'eli_1',
          sessionID: 's1',
          server: 'crm',
          message: 'Dato',
          fields: [{ name: 'nombre', type: 'string', required: true, maxLength: 50 }],
          expiresAt: Date.now() + 60_000
        }
      ])
    )
    await first
    expect(useChat.getState().questions).toEqual({})
    expect(useChat.getState().elicitations).toEqual({})
  })

  it('invalida las de Chat (origen principal), no la activa ni las de Tasks', async ({ onTestFinished }) => {
    const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([]))
    onTestFinished(() => request.mockRestore())
    const chat = await import('./store')
    for (const [id, src] of [
      ['a', undefined],
      ['b', undefined],
      ['c', 'http://cw']
    ] as const) {
      st().upsertSession(makeSession(id, D), src)
      S.useSessions.setState((s) => ({ loaded: { ...s.loaded, [id]: true } }))
    }
    chat.useChat.getState().setActive('b')
    installServer({})
    streamOpts.onOpen!()
    expect(st().loaded).toEqual({ a: false, b: true, c: true })
  })
})
