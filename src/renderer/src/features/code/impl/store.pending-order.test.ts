import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeSession } from '../../../../../test/fixtures/events'
import type { OcEvent } from '../../../lib/opencode'

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

const D = '/work/code'
const sid = 's1'
const baseUrl = 'http://127.0.0.1:4999'
const question = {
  id: 'que_1',
  sessionID: sid,
  questions: [{ header: 'Destino', question: '¿Dónde?', options: [{ label: 'Aquí', description: 'Esta carpeta' }] }]
}
const form = {
  id: 'eli_1',
  sessionID: sid,
  server: 'crm',
  message: 'Dato',
  fields: [{ name: 'nombre', type: 'string', required: true, maxLength: 50 }]
}
let useCode: (typeof import('./store'))['useCode']
let useServer: (typeof import('../../../stores/server'))['useServer']
const state = () => useCode.getState()

beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  ;({ useCode } = await import('./store'))
  ;({ useServer } = await import('../../../stores/server'))
  useCode.setState({ directory: D })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe.each(['pregunta', 'formulario'] as const)('Code · recuperación de %s', (kind) => {
  function setup() {
    const isQuestion = kind === 'pregunta'
    const item = isQuestion ? question : { ...form, expiresAt: Date.now() + 60_000 }
    const cards = () => Object.keys(isQuestion ? state().questions : state().elicitations)
    const questions = vi.fn()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Consulta inesperada'))
    const status = vi.fn()
    const client = {
      session: { list: async () => ({ data: [makeSession(sid, D)] }), status },
      permission: { list: async () => ({ data: [] }) },
      question: { list: questions }
    }
    useServer.setState({ client: client as never, connection: { baseUrl, authorization: 'test', chatDirectory: '/chat' } as never })
    // loadPending espera en conjunto cuatro solicitudes. Retenemos el estado después de tomar la foto de tarjetas.
    async function read(present: boolean, reconnect = false) {
      const started = Promise.withResolvers<void>()
      const wait = Promise.withResolvers<{ data: Record<string, never> }>()
      const list = present ? [item] : []
      questions.mockResolvedValueOnce({ data: isQuestion ? list : [] })
      fetchMock.mockResolvedValueOnce(Response.json(isQuestion ? [] : list))
      status.mockImplementationOnce(() => {
        started.resolve()
        return wait.promise
      })
      const done = reconnect ? state().resync() : state().loadSessions(D)
      await started.promise
      expect(questions).toHaveBeenLastCalledWith({ directory: D }, expect.objectContaining({ signal: expect.any(AbortSignal) }))
      expect(fetchMock).toHaveBeenLastCalledWith(baseUrl + '/mcp/elicitation?directory=' + encodeURIComponent(D), expect.anything())
      return async () => {
        wait.resolve({ data: {} })
        await done
        expect(state().globalError).toBeFalsy()
      }
    }
    const prefix = isQuestion ? 'question' : 'mcp.elicitation'
    const apply = (suffix: string, properties: unknown) =>
      state().applyEvent({ id: 'evt_' + suffix, type: prefix + '.' + suffix, properties } as OcEvent, D)
    const ask = () => apply('asked', item)
    const reply = () =>
      apply(
        'replied',
        isQuestion ? { sessionID: sid, requestID: item.id, answers: [['Aquí']] } : { sessionID: sid, id: item.id, action: 'accept' }
      )
    return { read, cards, ask, reply, id: item.id }
  }

  it('la reconexión con el mismo cliente retira la tarjeta aunque la lista antigua llegue después', async () => {
    const { read, cards } = setup()
    const first = await read(true)
    const second = await read(false, true)
    await second()
    expect(cards()).toEqual([])
    await first()
    expect(cards()).toEqual([])
  })

  it('la lista posterior vacía retira lo que incorporó la primera mientras ambas estaban en vuelo', async () => {
    const { read, cards, id } = setup()
    const first = await read(true)
    const second = await read(false)
    await first()
    expect(cards()).toEqual([id])
    await second()
    expect(cards()).toEqual([])
  })

  it('una consulta tardía vacía no oculta una tarjeta vigente tras reconectar', async () => {
    const { read, cards, id } = setup()
    const initial = await read(true)
    await initial()
    expect(cards()).toEqual([id])
    const first = await read(false)
    const second = await read(true, true)
    await second()
    expect(cards()).toEqual([id])
    await first()
    expect(cards()).toEqual([id])
  })

  it('si se recibe y se contesta durante la lectura no vuelve a aparecer', async () => {
    const { read, cards, ask, reply, id } = setup()
    const finish = await read(true)
    ask()
    expect(cards()).toEqual([id])
    reply()
    expect(cards()).toEqual([])
    await finish()
    expect(cards()).toEqual([])
  })

  it('una respuesta observada antes de mostrar la tarjeta impide recuperarla', async () => {
    const { read, cards, reply } = setup()
    const finish = await read(true)
    reply()
    await finish()
    expect(cards()).toEqual([])
  })

  it('conserva una tarjeta nueva recibida por evento durante una lectura vacía', async () => {
    const { read, cards, ask, id } = setup()
    const finish = await read(false)
    ask()
    await finish()
    expect(cards()).toEqual([id])
  })

  it('descarta la lista del cliente sustituido mientras esperaba el estado', async () => {
    const { read, cards } = setup()
    const finish = await read(true)
    useServer.setState({ client: { ...useServer.getState().client } as never })
    await finish()
    expect(cards()).toEqual([])
  })
})

describe('Code · plazo de recuperación de pendientes', () => {
  it.each(['question.list', 'permission.list', 'session.status'])('termina en 15 s aunque %s ignore la cancelación', async (slow) => {
    const next = { ...question, id: 'que_2' }
    const late = { data: slow === 'session.status' ? {} : [] }
    const transport = Promise.withResolvers<typeof late>()
    // El SDK recibe la señal, pero la petición solo se resuelve cuando la prueba libera el transporte.
    const blocked = vi.fn((_params: { directory: string }, _options?: { signal?: AbortSignal }) => transport.promise)
    const client = {
      session: {
        list: async () => ({ data: [makeSession(sid, D)] }),
        status: slow === 'session.status' ? blocked : async () => ({ data: {} })
      },
      permission: { list: slow === 'permission.list' ? blocked : async () => ({ data: [] }) },
      question: { list: slow === 'question.list' ? blocked : async () => ({ data: [next] }) }
    }
    useServer.setState({ client: client as never, connection: { baseUrl, authorization: 'test', chatDirectory: '/chat' } as never })
    useCode.setState({ questions: { [question.id]: question }, runState: { [sid]: 'busy' } })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json([{ ...form, expiresAt: Date.now() + 60_000 }]))
    const checkCards = () => {
      expect(Object.keys(state().questions)).toEqual([slow === 'question.list' ? question.id : next.id])
      expect(Object.keys(state().elicitations)).toEqual([form.id])
      if (slow === 'session.status') expect(state().runState[sid]).toBe('busy')
    }

    vi.useFakeTimers()
    const finished = vi.fn()
    const loading = state().loadSessions(D).then(finished)
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(blocked).toHaveBeenCalledTimes(1)
      expect(blocked.mock.calls[0]?.[0]).toEqual({ directory: D })
      const signal = blocked.mock.calls[0]?.[1]?.signal
      await vi.advanceTimersByTimeAsync(14_999)
      expect(finished).not.toHaveBeenCalled()
      expect(signal?.aborted).not.toBe(true)
      await vi.advanceTimersByTimeAsync(1)
      expect(finished).toHaveBeenCalledTimes(1)
      expect(state().loadingSessionsByDir[D]).toBe(false)
      expect(state().globalError).toBeFalsy()
      expect(signal).toBeInstanceOf(AbortSignal)
      expect(signal?.aborted).toBe(true)
      checkCards()

      // Una respuesta vacía tardía no retira la pregunta vigente ni convierte una sesión ocupada en inactiva.
      transport.resolve(late)
      await vi.advanceTimersByTimeAsync(0)
      checkCards()
    } finally {
      transport.resolve(late)
      vi.useRealTimers()
      await loading
    }
  })
})

it('Code: una sesión hija pendiente sin respuesta no impide recuperar las tarjetas de la raíz', async () => {
  const hija = makeSession('hija', D)
  hija.parentID = sid
  const espera = Promise.withResolvers<{ data: typeof hija }>()
  const get = vi.fn((_params: unknown, _opts?: { signal: AbortSignal }) => espera.promise)
  const client = {
    session: { list: async () => ({ data: [makeSession(sid, D)] }), status: async () => ({ data: {} }), get },
    permission: { list: async () => ({ data: [] }) },
    question: { list: async () => ({ data: [question, { ...question, sessionID: hija.id, id: 'hija-pregunta' }] }) }
  }
  useServer.setState({ client: client as never, connection: { baseUrl, authorization: 'test', chatDirectory: '/chat' } as never })
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json([]))
  vi.useFakeTimers()
  const done = vi.fn()
  const carga = state().loadSessions(D).then(done)
  try {
    await vi.advanceTimersByTimeAsync(14_999)
    expect(get).toHaveBeenCalledOnce()
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(done).toHaveBeenCalledOnce()
    expect(get.mock.calls[0]?.[1]?.signal.aborted).toBe(true)
    expect(Object.keys(state().questions)).toEqual([question.id])
    espera.resolve({ data: hija })
    await vi.advanceTimersByTimeAsync(0)
    expect(state().sessions[hija.id]).toBeUndefined()
    expect(Object.keys(state().questions)).toEqual([question.id])
  } finally {
    espera.resolve({ data: hija })
    vi.useRealTimers()
    await carga
  }
})
