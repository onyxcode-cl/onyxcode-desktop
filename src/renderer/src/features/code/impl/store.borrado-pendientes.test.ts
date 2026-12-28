import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeSession, resetEventIds, sessionCreated, sessionDeleted } from '../../../../../test/fixtures/events'

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  resetEventIds()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Code · borrado durante dos cargas del mismo proyecto', () => {
  it.each(['pregunta', 'formulario'])('una lista anterior al borrado no recupera la tarjeta de %s', async (kind) => {
    const { useCode } = await import('./store')
    const { useServer } = await import('../../../stores/server')
    const directory = '/work/code'
    const root = makeSession('s1', directory)
    const snapshot = { data: [root] }
    const isQuestion = kind === 'pregunta'
    const question = {
      id: 'que_1',
      sessionID: root.id,
      questions: [{ header: 'Destino', question: '¿Dónde?', options: [{ label: 'Aquí', description: 'Esta carpeta' }] }]
    }
    const form = {
      id: 'eli_1',
      sessionID: root.id,
      server: 'crm',
      message: 'Dato',
      fields: [{ name: 'nombre', type: 'string', required: true, maxLength: 50 }],
      expiresAt: Date.now() + 60_000
    }
    const list = vi.fn(async () => snapshot)
    const status = vi.fn(async () => ({ data: {} }))
    const questions = vi.fn(async () => ({ data: isQuestion ? [question] : [] }))
    const forms = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(isQuestion ? [] : [form]))
    const client = {
      session: { list, status },
      permission: { list: async () => ({ data: [] }) },
      question: { list: questions }
    }
    useServer.setState({
      client: client as never,
      connection: { baseUrl: 'http://127.0.0.1:4999', authorization: 'test', chatDirectory: '/chat' } as never
    })
    useCode.setState({ directory })
    const state = () => useCode.getState()
    const cards = () => Object.keys(isQuestion ? state().questions : state().elicitations)
    await state().loadSessions(directory)
    expect(cards()).toEqual([isQuestion ? question.id : form.id])

    // A ya pidió sus tarjetas. La respuesta de estado mantiene abierta la lectura conjunta.
    const waitingA = Promise.withResolvers<void>()
    const statusA = Promise.withResolvers<{ data: Record<string, never> }>()
    status.mockImplementationOnce(() => {
      waitingA.resolve()
      return statusA.promise
    })
    const loadA = state().loadSessions(directory)
    const waitingB = Promise.withResolvers<void>()
    const rootsB = Promise.withResolvers<typeof snapshot>()
    try {
      await waitingA.promise
      expect(questions).toHaveBeenCalledTimes(2)
      expect(forms).toHaveBeenCalledTimes(2)

      // B tomó las raíces antes del borrado, pero la respuesta todavía no ha llegado.
      list.mockImplementationOnce(() => {
        waitingB.resolve()
        return rootsB.promise
      })
      const loadB = state().loadSessions(directory)
      await waitingB.promise
      const deleted = sessionDeleted(root)
      state().applyEvent(deleted.event, deleted.directory)
      expect(state().sessions[root.id]).toBeUndefined()
      expect(state().sessionProject[root.id]).toBeUndefined()
      expect(cards()).toEqual([])

      // B no puede confirmar las tarjetas. La prueba admite que el almacén descarte también las raíces antiguas.
      if (isQuestion) questions.mockRejectedValueOnce(new Error('Sin lista de preguntas'))
      else forms.mockRejectedValueOnce(new Error('Sin lista de formularios'))
      rootsB.resolve(snapshot)
      await loadB
      expect(cards()).toEqual([])
    } finally {
      rootsB.resolve(snapshot)
      statusA.resolve({ data: {} })
      await loadA
    }
    expect(state().sessions[root.id]).toBeUndefined()
    expect(state().sessionProject[root.id]).toBeUndefined()
    expect(state().globalError).toBeFalsy()
    expect(cards()).toEqual([])
  })
})

it.each([true, false])(
  'una lista previa al borrado conserva la sesión reabierta por un evento, con entrada antigua %s',
  async (includesOld) => {
    const { useCode } = await import('./store')
    const { useServer } = await import('../../../stores/server')
    const directory = '/work/code'
    const root = makeSession('s1', directory, { title: 'anterior' })
    const other = makeSession('s2', directory)
    const active = { ...root, title: 'restaurada' }
    const pending = Promise.withResolvers<{ data: (typeof root)[] }>()
    const list = vi.fn(async () => ({ data: [root] })).mockImplementationOnce(() => pending.promise)
    const client = {
      session: { list, status: async () => ({ data: {} }) },
      permission: { list: async () => ({ data: [] }) },
      question: { list: async () => ({ data: [] }) }
    }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([]))
    useServer.setState({
      client: client as never,
      connection: { baseUrl: 'http://127.0.0.1:4999', authorization: 'test', chatDirectory: '/chat' } as never
    })
    useCode.setState({ directory, sessions: { s1: root }, sessionProject: { s1: directory } })
    const state = () => useCode.getState()
    const loading = state().loadSessions(directory)
    expect(list).toHaveBeenCalledOnce()
    for (const event of [sessionDeleted(root), sessionCreated(active)]) state().applyEvent(event.event, event.directory)
    expect(state().sessions.s1).toEqual(active)
    pending.resolve({ data: includesOld ? [root, other] : [other] })
    await loading
    expect(state().sessions.s1).toEqual(active)
    expect(state().sessions.s2).toEqual(other)
    await state().loadSessions(directory)
    expect(state().sessions.s1).toEqual(root)
    expect(state().sessions.s2).toBeUndefined()
  }
)

describe('Code · borrado antes de conocer la sesión', () => {
  it.each(['raíz', 'hija'])('descarta la respuesta que aún contiene la %s borrada por evento', async (kind) => {
    const { useCode } = await import('./store')
    const { useServer } = await import('../../../stores/server')
    const directory = '/work/code'
    const root = makeSession('root', directory)
    const child = kind === 'hija'
    const removed = makeSession('removed', directory, child ? { parentID: root.id } : {})
    const roots = child ? [root] : [root, removed]
    const question = {
      id: 'que_1',
      sessionID: removed.id,
      questions: [{ header: 'Destino', question: '¿Dónde?', options: [{ label: 'Aquí', description: 'Esta carpeta' }] }]
    }
    const form = {
      id: 'eli_1',
      sessionID: removed.id,
      server: 'crm',
      message: 'Dato',
      fields: [{ name: 'nombre', type: 'string', required: true, maxLength: 50 }],
      expiresAt: Date.now() + 60_000
    }

    // La lista de raíces se tomó antes del borrado. Para la hija, las tarjetas ya llegaron y falta conocer su sesión.
    const started = Promise.withResolvers<string>()
    const release = Promise.withResolvers<void>()
    const client = {
      session: {
        list: async () => {
          if (!child) {
            started.resolve('session.list')
            await release.promise
          }
          return { data: roots }
        },
        get: async ({ sessionID }: { sessionID: string }) => {
          started.resolve('session.get/' + sessionID)
          await release.promise
          return { data: removed }
        },
        status: async () => ({ data: {} })
      },
      permission: { list: async () => ({ data: [] }) },
      question: { list: async () => ({ data: child ? [question] : [] }) }
    }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(child ? [form] : []))
    useServer.setState({
      client: client as never,
      connection: { baseUrl: 'http://127.0.0.1:4999', authorization: 'test', chatDirectory: '/chat' } as never
    })
    useCode.setState({ directory })
    const state = () => useCode.getState()
    const loading = state().loadSessions(directory)
    try {
      const waiting = await Promise.race([started.promise, loading.then(() => 'carga terminada')])
      expect(waiting).toBe(child ? 'session.get/' + removed.id : 'session.list')
      expect(state().sessions[removed.id]).toBeUndefined()
      expect(state().sessionProject[removed.id]).toBeUndefined()
      if (child) expect(state().sessionProject[root.id]).toBe(directory)
      const deleted = sessionDeleted(removed)
      state().applyEvent(deleted.event, deleted.directory)
    } finally {
      release.resolve()
      await loading
    }

    expect(state().globalError).toBeFalsy()
    expect(state().sessions[root.id]?.id).toBe(root.id)
    expect(state().sessionProject[root.id]).toBe(directory)
    expect({
      session: state().sessions[removed.id],
      project: state().sessionProject[removed.id],
      questions: Object.keys(state().questions),
      forms: Object.keys(state().elicitations)
    }).toEqual({ session: undefined, project: undefined, questions: [], forms: [] })
  })
})

const dir = '/work/proyecto'
const anterior = makeSession('anterior', dir)
const vigente = makeSession('vigente', dir)
const pregunta = (sessionID: string) => ({
  id: 'que_' + sessionID,
  sessionID,
  questions: [{ header: 'Destino', question: '¿Dónde?', options: [{ label: 'Aquí', description: 'Esta carpeta' }] }]
})

async function cerrarConListaEnVuelo() {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([]))
  const { useCode } = await import('./store')
  const { useServer } = await import('../../../stores/server')
  const state = () => useCode.getState()
  const pedida = Promise.withResolvers<void>()
  const retenida = Promise.withResolvers<{ data: (typeof anterior)[] }>()
  const list = vi.fn(async (_query: { directory: string; roots: boolean }) => ({ data: [vigente] }))
  list.mockImplementationOnce(() => {
    pedida.resolve()
    return retenida.promise
  })
  const questions = vi.fn(async () => ({ data: [pregunta(anterior.id)] }))
  const client = {
    session: { list, status: async () => ({ data: {} }) },
    permission: { list: async () => ({ data: [] }) },
    question: { list: questions }
  }
  useServer.setState({
    client: client as never,
    connection: { baseUrl: 'http://127.0.0.1:4999', authorization: 'test', chatDirectory: '/chat' } as never
  })

  const apertura = state().openProject(dir, { fresh: true })
  await pedida.promise
  expect(list).toHaveBeenCalledWith(
    expect.objectContaining({ directory: dir, roots: true }),
    expect.objectContaining({ signal: expect.any(AbortSignal) })
  )
  expect(state().openDirectories).toEqual([dir])
  expect(state().sessions[anterior.id]).toBeUndefined()
  expect(state().sessionProject[anterior.id]).toBeUndefined()
  expect(questions).not.toHaveBeenCalled()

  state().closeOneProject(dir)
  expect(state().openDirectories).toEqual([])
  expect(state().directory).toBeNull()
  const terminar = async () => {
    retenida.resolve({ data: [anterior] })
    await apertura
  }
  return { state, terminar, list, questions }
}

describe('Code · cierre durante la primera lista de raíces', () => {
  it('no reincorpora una raíz desconocida ni su pregunta al terminar la apertura ya cerrada', async () => {
    const { state, terminar } = await cerrarConListaEnVuelo()
    await terminar()
    expect(state().globalError).toBeFalsy()
    expect(state().openDirectories).toEqual([])
    expect(state().directory).toBeNull()
    expect({ sesiones: state().sessions, proyectos: state().sessionProject, preguntas: state().questions }).toEqual({
      sesiones: {},
      proyectos: {},
      preguntas: {}
    })
  })

  it('cerrar y reabrir la misma carpeta con el mismo cliente conserva las raíces y preguntas de la nueva apertura', async () => {
    const { state, terminar, list, questions } = await cerrarConListaEnVuelo()
    try {
      questions.mockResolvedValue({ data: [pregunta(vigente.id)] })
      await state().openProject(dir, { fresh: true })
      expect(list).toHaveBeenCalledTimes(2)
      expect(state().sessions[vigente.id]).toEqual(vigente)
      expect(state().questions.que_vigente).toMatchObject(pregunta(vigente.id))
    } finally {
      await terminar()
    }
    expect(state().globalError).toBeFalsy()
    expect(state().openDirectories).toEqual([dir])
    expect(state().directory).toBe(dir)
    expect(state().sessions).toEqual({ vigente })
    expect(state().sessionProject).toEqual({ vigente: dir })
    expect(Object.keys(state().questions)).toEqual(['que_vigente'])
    expect(state().questions.que_vigente).toMatchObject(pregunta(vigente.id))
  })
})

it.each([true, false])('una consulta más reciente libera la carga solo al obtener raíces válidas (éxito %s)', async (ok) => {
  const { useCode } = await import('./store')
  const { useServer } = await import('../../../stores/server')
  const roots = Promise.withResolvers<{ data: (typeof anterior)[] }>()
  const list = vi.fn(async () => ({ data: [vigente] })).mockImplementationOnce(() => roots.promise)
  if (!ok) list.mockRejectedValueOnce(new Error('sin conexión'))
  const client = {
    session: { list, status: async () => ({ data: {} }) },
    permission: { list: async () => ({ data: [] }) },
    question: { list: async () => ({ data: [] }) }
  }
  useServer.setState({
    client: client as never,
    connection: { baseUrl: 'http://127.0.0.1:4999', authorization: 'test', chatDirectory: '/chat' } as never
  })
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([]))
  useCode.setState({ directory: dir })
  const state = () => useCode.getState()
  const old = state().loadSessions(dir)
  try {
    await state().loadSessions(dir)
    expect(state().loadingSessionsByDir[dir]).toBe(!ok)
  } finally {
    roots.resolve({ data: [anterior] })
    await old
  }
  expect(state().loadingSessionsByDir[dir]).toBe(false)
  expect(state().sessions).toEqual(ok ? { vigente } : { anterior })
})

it.each(['raíces', 'preguntas'])(
  'tras reconectar, una consulta de %s fallida permite recuperar la tarjeta sin reemplazar raíces nuevas',
  async (falla) => {
    const { useCode } = await import('./store')
    const { useServer } = await import('../../../stores/server')
    const roots = Promise.withResolvers<{ data: (typeof anterior)[] }>()
    const list = vi.fn(async () => ({ data: [vigente] })).mockImplementationOnce(() => roots.promise)
    const questions = vi.fn(async () => ({ data: [pregunta(vigente.id)] }))
    if (falla === 'raíces') list.mockRejectedValueOnce(new Error('sin raíces'))
    else questions.mockRejectedValueOnce(new Error('sin preguntas'))
    const client = {
      session: { list, status: async () => ({ data: {} }) },
      permission: { list: async () => ({ data: [] }) },
      question: { list: questions }
    }
    useServer.setState({
      client: client as never,
      connection: { baseUrl: 'http://127.0.0.1:4999', authorization: 'test', chatDirectory: '/chat' } as never
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([]))
    useCode.setState({ directory: dir })
    const state = () => useCode.getState()
    const old = state().loadSessions(dir)
    try {
      if (falla === 'raíces') await state().resync()
      else await state().loadSessions(dir)
      expect(list).toHaveBeenCalledTimes(2)
      expect(state().questions).toEqual({})
    } finally {
      roots.resolve({ data: [{ ...vigente, title: 'copia vieja' }, anterior] })
      await old
    }
    expect(Object.keys(state().questions)).toEqual(['que_vigente'])
    if (falla === 'preguntas') expect(state().sessions).toEqual({ vigente })
    else expect(state().sessions.anterior).toEqual(anterior)
    expect(state().loadingSessionsByDir[dir]).toBe(false)
  }
)

it('raíces: Code deja de esperar y no toca permisos ni vacía lo visible al vencer el plazo', async () => {
  const { useCode } = await import('./store')
  const { useServer } = await import('../../../stores/server')
  const espera = Promise.withResolvers<{ data: never[] }>()
  const list = vi.fn((_q: unknown, _o?: { signal: AbortSignal }) => espera.promise)
  const permission = { list: vi.fn(async () => ({ data: [] })), reply: vi.fn() }
  const client = { session: { list, status: async () => ({ data: {} }) }, permission, question: { list: async () => ({ data: [] }) } }
  useServer.setState({ client: client as never, connection: null })
  useCode.setState({ directory: dir, sessions: { vigente }, sessionProject: { vigente: dir } })
  vi.useFakeTimers()
  const fin = useCode.getState().loadSessions(dir)
  try {
    await vi.advanceTimersByTimeAsync(14999)
    expect(useCode.getState().loadingSessionsByDir[dir]).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(useCode.getState().loadingSessionsByDir[dir]).toBe(false)
    expect(list.mock.calls[0][1]?.signal.aborted).toBe(true)
    expect(useCode.getState().globalError).toBeTruthy()
  } finally {
    espera.resolve({ data: [] })
    await fin
    vi.useRealTimers()
  }
  expect(useCode.getState().sessions).toEqual({ vigente })
  expect(permission.reply).not.toHaveBeenCalled()
})
it('raíces: Code preserva sesiones creadas o actualizadas durante la consulta', async () => {
  const { useCode } = await import('./store')
  const { useServer } = await import('../../../stores/server')
  const espera = Promise.withResolvers<{ data: (typeof vigente)[] }>()
  const client = {
    session: { list: () => espera.promise, status: async () => ({ data: {} }) },
    permission: { list: async () => ({ data: [] }) },
    question: { list: async () => ({ data: [] }) }
  }
  useServer.setState({ client: client as never, connection: null })
  useCode.setState({ directory: dir, openDirectories: [dir], sessions: { vigente }, sessionProject: { vigente: dir } })
  const fin = useCode.getState().loadSessions(dir)
  const nueva = makeSession('nueva', dir)
  const titulo = { ...vigente, title: 'actualizada' }
  for (const event of [sessionCreated(nueva), sessionCreated(titulo)]) useCode.getState().applyEvent(event.event, event.directory)
  expect(useCode.getState().sessions).toEqual({ vigente: titulo, nueva })
  espera.resolve({ data: [vigente] })
  await fin
  expect(useCode.getState().sessions).toEqual({ vigente: titulo, nueva })
})
