/**
 * Preguntas con opciones del agente de Chat (herramienta `question`): carga desde el servidor, eventos
 * asked/replied/rejected, responder y omitir.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpencodeClient } from '../../lib/opencode'
import { makeSession, sessionDeleted } from '../../../../test/fixtures/events'

vi.mock('../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

const CHAT = '/data/chat-workspace'
const Q = [{ header: 'Formato', question: '¿Cuál prefieres?', options: [{ label: 'A', description: 'a' }], multiple: false }]

async function setup(list: unknown[] = []) {
  const question = {
    list: vi.fn(() => Promise.resolve({ data: list })),
    reply: vi.fn(() => Promise.resolve({ data: true })),
    reject: vi.fn(() => Promise.resolve({ data: true }))
  }
  const { useServer } = await import('../../stores/server')
  useServer.setState({
    client: { question } as unknown as OpencodeClient,
    connection: { baseUrl: 'http://x', authorization: 'a', chatDirectory: CHAT } as never
  })
  const { useSessions } = await import('../../stores/sessions')
  useSessions.getState().upsertSession(makeSession('s1', CHAT))
  useSessions.getState().upsertSession(makeSession('code1', '/otro'))
  const { useChat } = await import('./store')
  const actions = await import('./actions')
  const { routeEventToSessions } = await import('../../stores/eventRouter')
  return { question, useChat, actions, routeEventToSessions }
}

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
})

describe('preguntas del Chat', () => {
  it('question.asked de una sesión de Chat queda pendiente; replied la limpia', async () => {
    const { useChat, routeEventToSessions } = await setup()
    routeEventToSessions({ type: 'question.asked', properties: { id: 'q1', sessionID: 's1', questions: Q } } as never, CHAT)
    expect(Object.keys(useChat.getState().questions)).toEqual(['q1'])
    routeEventToSessions({ type: 'question.replied', properties: { sessionID: 's1', requestID: 'q1', answers: [['A']] } } as never, CHAT)
    expect(useChat.getState().questions).toEqual({})
  })

  it('question.rejected la limpia y una pregunta de Code no entra al Chat', async () => {
    const { useChat, routeEventToSessions } = await setup()
    routeEventToSessions({ type: 'question.asked', properties: { id: 'q2', sessionID: 's1', questions: Q } } as never, CHAT)
    routeEventToSessions({ type: 'question.asked', properties: { id: 'qc', sessionID: 'code1', questions: Q } } as never, '/otro')
    expect(Object.keys(useChat.getState().questions)).toEqual(['q2'])
    routeEventToSessions({ type: 'question.rejected', properties: { sessionID: 's1', requestID: 'q2' } } as never, CHAT)
    expect(useChat.getState().questions).toEqual({})
  })

  it.each(['reinicio', 'recarga'] as const)('ignora preguntas de una respuesta tardía tras %s', async (cambio) => {
    const { question, useChat, actions } = await setup()
    const { useServer } = await import('../../stores/server')
    let terminar!: (value: { data: unknown[] }) => void
    question.list.mockReturnValueOnce(new Promise((resolve) => (terminar = resolve)))
    const anterior = actions.loadChatQuestions()
    await Promise.resolve()
    expect(question.list).toHaveBeenCalledTimes(1)
    const actual = { id: 'q2', sessionID: 's1', questions: Q }
    if (cambio === 'reinicio') {
      const server = useServer.getState()
      useServer.setState({ connection: { ...server.connection! }, client: { ...server.client! } as OpencodeClient })
      useChat.getState().addQuestion(actual)
    } else {
      question.list.mockResolvedValueOnce({ data: [actual] })
      await actions.loadChatQuestions()
    }
    terminar({ data: [{ id: 'q1', sessionID: 's1', questions: Q }] })
    await anterior
    expect(Object.keys(useChat.getState().questions)).toEqual(['q2'])
  })

  it('una lista vacía posterior retira lo traído por la anterior y conserva lo recibido por evento', async () => {
    const { question, useChat, actions } = await setup([{ id: 'anterior', sessionID: 's1', questions: Q }])
    const primera = actions.loadChatQuestions()
    await Promise.resolve()
    let terminar!: (value: { data: unknown[] }) => void
    question.list.mockReturnValueOnce(new Promise((resolve) => (terminar = resolve)))
    const segunda = actions.loadChatQuestions()
    useChat.getState().addQuestion({ id: 'evento', sessionID: 's1', questions: Q })
    await primera
    expect(Object.keys(useChat.getState().questions).sort()).toEqual(['anterior', 'evento'])
    terminar({ data: [] })
    await segunda
    expect(Object.keys(useChat.getState().questions)).toEqual(['evento'])
  })

  it('si falla la segunda carga sigue siendo útil la primera de la misma conexión', async () => {
    const { question, useChat, actions } = await setup()
    let terminar!: (value: { data: unknown[] }) => void
    question.list.mockReturnValueOnce(new Promise((resolve) => (terminar = resolve)))
    const primera = actions.loadChatQuestions()
    question.list.mockRejectedValueOnce(new Error('sin respuesta'))
    await actions.loadChatQuestions()
    terminar({ data: [{ id: 'q1', sessionID: 's1', questions: Q }] })
    await primera
    expect(Object.keys(useChat.getState().questions)).toEqual(['q1'])
  })

  it('un evento confirma una pregunta ya vista por la primera lista mientras se espera una segunda vacía', async () => {
    const { question, useChat, actions, routeEventToSessions } = await setup([{ id: 'q1', sessionID: 's1', questions: Q }])
    const primera = actions.loadChatQuestions()
    await Promise.resolve()
    let terminar!: (value: { data: unknown[] }) => void
    question.list.mockReturnValueOnce(new Promise((resolve) => (terminar = resolve)))
    const segunda = actions.loadChatQuestions()
    await primera
    expect(useChat.getState().questions.q1).toBeDefined()
    routeEventToSessions({ type: 'question.asked', properties: { id: 'q1', sessionID: 's1', questions: Q } } as never, CHAT)
    terminar({ data: [] })
    await segunda
    expect(Object.keys(useChat.getState().questions)).toEqual(['q1'])
  })

  it('una pregunta recibida y respondida durante la lectura no reaparece', async () => {
    const { useChat, actions, routeEventToSessions } = await setup([{ id: 'q1', sessionID: 's1', questions: Q }])
    const carga = actions.loadChatQuestions()
    routeEventToSessions({ type: 'question.asked', properties: { id: 'q1', sessionID: 's1', questions: Q } } as never, CHAT)
    expect(useChat.getState().questions.q1).toBeDefined()
    routeEventToSessions({ type: 'question.replied', properties: { requestID: 'q1', sessionID: 's1', answers: [['A']] } } as never, CHAT)
    await carga
    expect(useChat.getState().questions).toEqual({})
  })

  it.each([{ data: {} }, { data: [null] }, { data: [{ id: 'sin-sesion' }] }])(
    'una lista ilegible no elimina la pregunta vigente (%j)',
    async ({ data }) => {
      const { useChat, question, actions } = await setup()
      useChat.getState().addQuestion({ id: 'q1', sessionID: 's1', questions: Q })
      question.list.mockResolvedValueOnce({ data } as { data: unknown[] })
      await actions.loadChatQuestions()
      expect(Object.keys(useChat.getState().questions)).toEqual(['q1'])
    }
  )

  it('loadChatQuestions reconstruye desde el servidor (solo sesiones de Chat)', async () => {
    const { useChat, actions } = await setup([
      { id: 'q1', sessionID: 's1', questions: Q },
      { id: 'qc', sessionID: 'code1', questions: Q }
    ])
    useChat.getState().addQuestion({ id: 'viejo', sessionID: 's1', questions: Q })
    await actions.loadChatQuestions()
    expect(Object.keys(useChat.getState().questions)).toEqual(['q1'])
  })

  it('replyChatQuestion envía las respuestas y limpia; rejectChatQuestion también', async () => {
    const { question, useChat, actions } = await setup()
    const q = { id: 'q1', sessionID: 's1', questions: Q }
    useChat.getState().addQuestion(q)
    await actions.replyChatQuestion(q, [['A']])
    expect(question.reply).toHaveBeenCalledWith({ requestID: 'q1', answers: [['A']], directory: CHAT })
    expect(useChat.getState().questions).toEqual({})
    useChat.getState().addQuestion(q)
    await actions.rejectChatQuestion(q)
    expect(question.reject).toHaveBeenCalledWith({ requestID: 'q1', directory: CHAT })
    expect(useChat.getState().questions).toEqual({})
  })

  it('si el servidor rechaza la respuesta, la pregunta sigue pendiente y el error sube a la tarjeta', async () => {
    const { question, useChat, actions } = await setup()
    question.reply.mockResolvedValueOnce({ error: { message: 'boom' } } as never)
    const q = { id: 'q1', sessionID: 's1', questions: Q }
    useChat.getState().addQuestion(q)
    await expect(actions.replyChatQuestion(q, [['A']])).rejects.toThrow()
    expect(Object.keys(useChat.getState().questions)).toEqual(['q1'])
  })
})

it('Chat cierra la lectura a los 15 s aunque el transporte ignore la señal y descarta su respuesta tardía', async () => {
  const { question, useChat, actions } = await setup()
  const anterior = { id: 'anterior', sessionID: 's1', questions: Q }
  const actual = { id: 'actual', sessionID: 's1', questions: Q }
  useChat.getState().addQuestion(anterior)
  let signal: AbortSignal | undefined
  let responder!: (value: { data: unknown[] }) => void
  const lenta = new Promise<{ data: unknown[] }>((resolve) => (responder = resolve))
  question.list.mockImplementationOnce((_params?: unknown, options?: { signal?: AbortSignal }) => {
    signal = options?.signal
    return lenta
  })
  const terminada = vi.fn()
  const fallida = vi.fn()
  vi.useFakeTimers()
  try {
    const primera = actions.loadChatQuestions().then(terminada, fallida)
    await vi.advanceTimersByTimeAsync(14_999)
    expect(signal?.aborted).toBe(false)
    expect(terminada).not.toHaveBeenCalled()
    expect(fallida).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(signal?.aborted).toBe(true)
    expect(terminada).toHaveBeenCalledTimes(1)
    expect(fallida).not.toHaveBeenCalled()
    await primera
    expect(useChat.getState().questions).toEqual({ anterior })

    question.list.mockResolvedValueOnce({ data: [actual] })
    await actions.loadChatQuestions()
    expect(useChat.getState().questions).toEqual({ actual })
    responder({ data: [anterior] })
    await vi.advanceTimersByTimeAsync(0)
    expect(useChat.getState().questions).toEqual({ actual })
  } finally {
    responder({ data: [] })
    vi.useRealTimers()
  }
})

it('raíces: el plazo de Chat mantiene el historial e ignora una lista tardía', async () => {
  const { actions, useChat } = await setup()
  const { useServer } = await import('../../stores/server')
  const { useSessions } = await import('../../stores/sessions')
  const inicio = useSessions.getState().sessions
  const espera = Promise.withResolvers<{ data: never[] }>()
  const list = vi.fn((_q: unknown, _o?: { signal: AbortSignal }) => espera.promise)
  useServer.setState({ client: { session: { list } } as never })
  vi.useFakeTimers()
  const fin = actions.loadChatSessions()
  try {
    await vi.advanceTimersByTimeAsync(14999)
    expect(useChat.getState().listLoading).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(useChat.getState().listLoading).toBe(false)
    expect(useChat.getState().listError).toBeTruthy()
    expect(list.mock.calls[0][1]?.signal.aborted).toBe(true)
  } finally {
    espera.resolve({ data: [] })
    await fin
    vi.useRealTimers()
  }
  expect(useSessions.getState().sessions).toEqual(inicio)
})
it('raíces: un error antiguo de Chat no tapa la lista nueva', async () => {
  const { actions, useChat } = await setup()
  const { useServer } = await import('../../stores/server')
  const espera = Promise.withResolvers<{ data: never[] }>()
  const list = vi.fn(async () => ({ data: [] as never[] })).mockImplementationOnce(() => espera.promise)
  useServer.setState({ client: { session: { list } } as never })
  const vieja = actions.loadChatSessions()
  await actions.loadChatSessions()
  espera.reject(new Error('error viejo'))
  await vieja
  expect(useChat.getState().listError).toBeNull()
  expect(useChat.getState().listLoading).toBe(false)
})

it('raíces: una baja confirmada por el motor cierra el chat activo incluso tras fallar la lista', async () => {
  const { useChat, routeEventToSessions } = await setup()
  useChat.getState().setActive('s1')
  useChat.getState().setListState({ listLoading: false, listError: 'red' })
  routeEventToSessions(sessionDeleted(makeSession('s1', CHAT)).event, CHAT)
  expect(useChat.getState().activeSessionId).toBeNull()
})

it.each([true, false])(
  'raíces: solo se cierra la selección hecha al recargar si la lista completa confirma que se borró, fallo=%s',
  async (fallo) => {
    const { actions, useChat } = await setup()
    const { useServer } = await import('../../stores/server')
    const espera = Promise.withResolvers<{ data: never[] }>()
    useServer.setState({ client: { session: { list: () => espera.promise } } as never })
    expect(useChat.getState().activeSessionId).toBeNull()
    const carga = actions.loadChatSessions()
    useChat.getState().setActive('s1')
    if (fallo) espera.reject(new Error('desconexión'))
    else espera.resolve({ data: [] })
    await carga
    expect(useChat.getState().activeSessionId).toBe(fallo ? 's1' : null)
  }
)
