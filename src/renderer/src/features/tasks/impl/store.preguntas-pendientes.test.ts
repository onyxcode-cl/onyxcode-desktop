/** Las listas de Overdrive pueden terminar después que otra lectura o que un evento del mismo motor. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { QuestionRequest } from '@opencode-ai/sdk/v2/client'
import type { TasksConnection } from '@shared/ipc-tasks'
import { makeSession } from '../../../../../test/fixtures/events'

const transport = vi.hoisted(() => ({
  create: vi.fn(),
  open: vi.fn(),
  ipc: vi.fn()
}))
vi.mock('@opencode-ai/sdk/v2/client', async (original) => ({ ...(await original<object>()), createOpencodeClient: transport.create }))
vi.mock('../../../lib/opencode', async (original) => ({ ...(await original<object>()), startEventStream: transport.open }))
vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
vi.mock('../bridge', async (original) => ({ ...(await original<object>()), cw: transport.ipc, onTasks: () => () => undefined }))

// La restauración de compactaciones usa fetch fuera del SDK y no interviene en las preguntas.
vi.mock('../../../lib/compactacion', async (original) => ({ ...(await original<object>()), recuperarCompactaciones: vi.fn() }))

const folder = '/proyecto'
const sessionID = 'tarea'
const pregunta = (id: string): QuestionRequest => ({
  id,
  sessionID,
  questions: [{ header: 'Formato', question: '¿Qué formato prefieres?', options: [{ label: 'PDF', description: 'Documento' }] }]
})
const q = pregunta('q')
const otra = pregunta('otra')
type Lista = { data: QuestionRequest[] } | { error: { message: string } }
let C: typeof import('./store')
let A: typeof import('./actions')

beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  transport.ipc.mockReset().mockImplementation(async (name) => (name === 'tasks:learn:get' ? { usuario: [], proyecto: [] } : []))
  transport.open.mockReset().mockReturnValue(() => undefined)
  transport.create.mockReset()
  C = await import('./store')
  A = await import('./actions')
})

function conectar() {
  const conn: TasksConnection = {
    baseUrl: 'http://motor',
    folder,
    authorization: '',
    sandboxed: true,
    fullAccess: false,
    computerUse: { available: false, accessibility: false, screenRecording: false }
  }
  const list = vi.fn<(query: { directory: string }) => Promise<Lista>>()
  const client = {
    session: {
      list: async () => ({ data: [makeSession(sessionID, folder)] }),
      status: async () => ({ data: { [sessionID]: { type: 'busy' } } }),
      messages: async () => ({ data: [] })
    },
    permission: { list: async () => ({ data: [] }) },
    question: { list, reply: vi.fn(async () => ({ data: true })), reject: vi.fn(async () => ({ data: true })) }
  }
  C.useTasks.setState({ client: client as never, conn, folder, activeTaskId: null, phase: 'ready' })
  // Retener la respuesta solo cuando resync ya consultó la lista, una vez pasadas las otras lecturas.
  const retener = async (inicio = C.resync) => {
    const solicitada = Promise.withResolvers<string>()
    const respuesta = Promise.withResolvers<Lista>()
    list.mockImplementationOnce(({ directory }) => {
      solicitada.resolve(directory)
      return respuesta.promise
    })
    const fin = inicio()
    expect(await solicitada.promise).toBe(folder)
    return async (resultado: Lista | Error) => {
      if (resultado instanceof Error) respuesta.reject(resultado)
      else respuesta.resolve(resultado)
      await fin
      expect(C.useTasks.getState().error).toBeNull()
    }
  }
  return { retener, client, conn }
}

function llega(p: QuestionRequest): void {
  C.handleEvent({ id: 'evento_' + p.id, type: 'question.asked', properties: p }, folder)
  expect(C.useTasks.getState().questions[p.id]).toMatchObject(p)
}
const visibles = () => Object.keys(C.useTasks.getState().questions).sort()

describe('Overdrive: preguntas pendientes durante la recarga', () => {
  it('una lista válida vacía quita la pregunta antigua sin eventos nuevos', async () => {
    const { retener } = conectar()
    llega(q)
    const terminar = await retener()
    await terminar({ data: [] })
    expect(visibles()).toEqual([])
  })

  it('conserva la pregunta que llega por evento durante la lista y retira la antigua', async () => {
    const { retener } = conectar()
    llega(otra)
    const terminar = await retener()
    llega(q)
    await terminar({ data: [] })
    expect(visibles()).toEqual(['q'])
  })

  it.each(['replied', 'rejected'] as const)('question.%s durante la lista impide restaurar una tarjeta ausente', async (tipo) => {
    const { retener } = conectar()
    const terminar = await retener()
    const properties = { sessionID, requestID: q.id }
    if (tipo === 'replied') C.handleEvent({ id: 'r', type: 'question.replied', properties: { ...properties, answers: [['PDF']] } }, folder)
    else C.handleEvent({ id: 'r', type: 'question.rejected', properties }, folder)
    await terminar({ data: [q, otra] })
    expect(visibles()).toEqual(['otra'])
  })

  it.each(['reply', 'reject'] as const)('la lista no reabre una pregunta tras %s local confirmado', async (metodo) => {
    const { retener, client } = conectar()
    llega(q)
    const terminar = await retener()
    if (metodo === 'reply') await A.replyQuestion(q.id, [['PDF']])
    else await A.rejectQuestion(q.id)
    expect(client.question[metodo]).toHaveBeenCalledOnce()
    expect(visibles()).toEqual([])
    await terminar({ data: [q] })
    expect(visibles()).toEqual([])
  })

  it.each(['rechazo de promesa', 'error del SDK'])('conserva lo visible ante %s', async (tipo) => {
    const { retener } = conectar()
    llega(q)
    const terminar = await retener()
    await terminar(tipo === 'error del SDK' ? { error: { message: 'sin datos' } } : new Error('sin respuesta'))
    expect(visibles()).toEqual(['q'])
  })

  it('la lista antigua no pisa la segunda válida que terminó antes', async () => {
    const { retener } = conectar()
    const primera = await retener()
    const segunda = await retener()
    await segunda({ data: [q] })
    expect(visibles()).toEqual(['q'])
    await primera({ data: [] })
    expect(visibles()).toEqual(['q'])
  })

  it('una lista aplicada mientras otra espera no es un evento nuevo', async () => {
    const { retener } = conectar()
    const primera = await retener()
    const segunda = await retener()
    await primera({ data: [q] })
    expect(visibles()).toEqual(['q'])
    await segunda({ data: [] })
    expect(visibles()).toEqual([])
  })

  it('si la segunda falla, la primera sigue siendo válida en la misma apertura', async () => {
    const { retener } = conectar()
    const primera = await retener()
    const segunda = await retener()
    await segunda(new Error('sin respuesta'))
    await primera({ data: [q] })
    expect(visibles()).toEqual(['q'])
  })

  it.each(['válida', 'fallida'])(
    'al reabrirse el flujo con el mismo cliente, la consulta anterior caduca aunque la nueva sea %s',
    async (tipo) => {
      const { retener, conn, client } = conectar()
      transport.ipc.mockImplementation(async (name) =>
        name === 'tasks:start' ? conn : name === 'tasks:learn:get' ? { usuario: [], proyecto: [] } : []
      )
      transport.create.mockReturnValue(client)
      // connectOnce carga por su cuenta. El primer evento del flujo provoca otra carga por onOpen.
      const primera = await retener(() => C.reconnectFolder(folder, false))
      expect(transport.open).toHaveBeenCalledOnce()
      const hooks = transport.open.mock.calls[0][2] as { onOpen: () => void }
      const segunda = await retener(() => {
        const cierre = Promise.withResolvers<void>()
        const off = C.useTasks.subscribe((s) => {
          if (!s.listLoading) {
            off()
            cierre.resolve()
          }
        })
        hooks.onOpen()
        return cierre.promise
      })
      await segunda(tipo === 'válida' ? { data: [q] } : new Error('sin respuesta'))
      const esperado = tipo === 'válida' ? ['q'] : []
      expect(visibles()).toEqual(esperado)
      await primera({ data: [otra] })
      expect(visibles()).toEqual(esperado)
    }
  )

  it('al cambiar de cliente se descarta la respuesta del anterior', async () => {
    const { retener, conn, client } = conectar()
    const terminar = await retener()
    C.useTasks.setState({ client: { ...client } as never, conn: { ...conn, baseUrl: 'http://otro' } })
    llega(q)
    await terminar({ data: [otra] })
    expect(visibles()).toEqual(['q'])
  })
})

it('Overdrive: al terminar de leer permisos aún se consultan las preguntas si falló la recarga de la apertura', async () => {
  const { retener, conn, client } = conectar()
  transport.ipc.mockImplementation(async (name) =>
    name === 'tasks:start' ? conn : name === 'tasks:learn:get' ? { usuario: [], proyecto: [] } : []
  )
  transport.create.mockReturnValue(client)
  const retenida = Promise.withResolvers<void>()
  const soltar = Promise.withResolvers<void>()
  vi.spyOn(client.permission, 'list').mockImplementationOnce(async () => {
    retenida.resolve()
    await soltar.promise
    return { data: [] }
  })

  // La recarga inicial no ha solicitado preguntas cuando se abre el flujo sobre el mismo cliente.
  const primera = C.reconnectFolder(folder, false)
  await retenida.promise
  expect(client.question.list).not.toHaveBeenCalled()
  expect(transport.open).toHaveBeenCalledOnce()
  const hooks = transport.open.mock.calls[0][2] as { onOpen: () => void }
  const segunda = await retener(() => {
    const cierre = Promise.withResolvers<void>()
    const off = C.useTasks.subscribe((s) => {
      if (!s.listLoading) {
        off()
        cierre.resolve()
      }
    })
    hooks.onOpen()
    return cierre.promise
  })
  await segunda(new Error('sin respuesta'))
  expect(client.question.list).toHaveBeenCalledOnce()
  expect(visibles()).toEqual([])

  // La consulta que queda por hacer se enviará ya en la nueva apertura.
  client.question.list.mockResolvedValueOnce({ data: [q] })
  soltar.resolve()
  await primera
  expect(C.useTasks.getState().error).toBeNull()
  expect({ consultas: client.question.list.mock.calls.length, visibles: visibles() }).toEqual({ consultas: 2, visibles: ['q'] })
})

it('Overdrive: a los 15 s libera la recarga aunque el transporte ignore la señal y conteste tarde', async () => {
  const iniciada = Promise.withResolvers<AbortSignal | undefined>()
  const tardia = Promise.withResolvers<Lista>()
  vi.useFakeTimers()
  try {
    const { client } = conectar()
    llega(q)
    client.question.list.mockImplementationOnce((_query, opciones?: { signal?: AbortSignal }) => {
      iniciada.resolve(opciones?.signal)
      return tardia.promise
    })
    const terminada = vi.fn()
    const primera = C.resync().then(terminada)
    const signal = await iniciada.promise
    await vi.advanceTimersByTimeAsync(14_999)
    expect(signal?.aborted).not.toBe(true)
    expect(terminada).not.toHaveBeenCalled()
    expect(C.useTasks.getState().listLoading).toBe(true)

    await vi.advanceTimersByTimeAsync(1)
    expect(C.useTasks.getState().listLoading).toBe(false)
    expect(terminada).toHaveBeenCalledOnce()
    expect(signal?.aborted).toBe(true)
    await primera
    expect(C.useTasks.getState().questions).toEqual({ q })
    expect(C.useTasks.getState().error).toBeNull()

    client.question.list.mockResolvedValueOnce({ data: [otra] })
    await C.resync()
    const vigentes = C.useTasks.getState().questions
    expect(vigentes).toEqual({ otra })

    tardia.resolve({ data: [q] })
    await vi.advanceTimersByTimeAsync(0)
    expect(client.question.list).toHaveBeenCalledTimes(2)
    expect(C.useTasks.getState().questions).toBe(vigentes)
    expect(visibles()).toEqual(['otra'])
    expect(C.useTasks.getState()).toMatchObject({ listLoading: false, error: null })
  } finally {
    tardia.resolve({ data: [] })
    vi.useRealTimers()
  }
})

it.each(['estado', 'permisos'])('Overdrive: si no llega la lista de %s, recupera las preguntas sin esperar más de 15 s', async (lenta) => {
  const { client } = conectar()
  const espera = Promise.withResolvers<{ data: never[] }>()
  const lentaFn = vi.fn((_query: unknown, _options?: { signal: AbortSignal }) => espera.promise)
  if (lenta === 'estado') Object.assign(client.session, { status: lentaFn })
  else Object.assign(client.permission, { list: lentaFn })
  client.question.list.mockResolvedValueOnce({ data: [otra] })
  vi.useFakeTimers()
  const carga = C.resync()
  try {
    await vi.advanceTimersByTimeAsync(14_999)
    expect(client.question.list).not.toHaveBeenCalled()
    expect(C.useTasks.getState().listLoading).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(C.useTasks.getState().listLoading).toBe(false)
    expect(lentaFn.mock.calls[0]?.[1]?.signal.aborted).toBe(true)
    expect(visibles()).toEqual(['otra'])
    expect(C.useTasks.getState().error).toBeNull()
  } finally {
    espera.resolve({ data: [] })
    vi.useRealTimers()
    await carga
  }
})

it('raíces: Overdrive conserva la lista y deja de esperar sin aceptar una respuesta fuera de plazo', async () => {
  const { client, conn } = conectar()
  const { useSessions } = await import('../../../stores/sessions')
  const raiz = makeSession(sessionID, folder)
  useSessions.getState().upsertSession(raiz, conn.baseUrl)
  const espera = Promise.withResolvers<{ data: never[] }>()
  const list = vi.fn((_q: unknown, _o?: { signal: AbortSignal }) => espera.promise)
  Object.assign(client.session, { list })
  client.question.list.mockResolvedValue({ data: [q] })
  vi.useFakeTimers()
  const fin = C.resync()
  try {
    await vi.advanceTimersByTimeAsync(14999)
    expect(C.useTasks.getState().listLoading).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(C.useTasks.getState().listLoading).toBe(false)
    expect(C.useTasks.getState().error).toBeTruthy()
    expect(list.mock.calls[0][1]?.signal.aborted).toBe(true)
  } finally {
    espera.resolve({ data: [] })
    await fin
    vi.useRealTimers()
  }
  expect(useSessions.getState().sessions[sessionID]).toEqual(raiz)
})
it('raíces: Overdrive no publica el fallo tardío de otra carpeta', async () => {
  const { client } = conectar()
  const espera = Promise.withResolvers<{ data: never[] }>()
  Object.assign(client.session, { list: () => espera.promise })
  const fin = C.resync()
  conectar()
  C.useTasks.setState({ folder: '/otra', listLoading: true, error: null })
  espera.reject(new Error('error viejo'))
  await fin
  expect(C.useTasks.getState()).toMatchObject({ listLoading: true, error: null })
})

it('raíces: Overdrive limpia el error al volver a cargar sin borrar avisos ajenos', async () => {
  const { client } = conectar()
  client.question.list.mockResolvedValue({ data: [] })
  vi.spyOn(client.session, 'list').mockRejectedValueOnce(new Error('corte'))
  await C.loadMoreTasks()
  expect(C.useTasks.getState().error).toBe('corte')
  await C.loadMoreTasks()
  expect(C.useTasks.getState().error).toBeNull()
  C.useTasks.setState({ error: 'otro aviso' })
  await C.loadMoreTasks()
  expect(C.useTasks.getState().error).toBe('otro aviso')
})
it('raíces: paginar no impide reconciliar preguntas si falla la primera lista', async () => {
  const { client } = conectar()
  client.question.list.mockResolvedValue({ data: [q] })
  const espera = Promise.withResolvers<{ data: never[] }>()
  vi.spyOn(client.session, 'list').mockImplementationOnce(() => espera.promise)
  const carga = C.resync()
  await C.loadMoreTasks()
  espera.reject(new Error('desconectada'))
  await carga
  expect(C.useTasks.getState().questions).toEqual({ q })
  expect(C.useTasks.getState().error).toBeNull()
})

it('raíces: una segunda página fallida no anula una primera válida durante la recarga', async () => {
  const { client } = conectar()
  client.question.list.mockResolvedValue({ data: [q] })
  const espera = Promise.withResolvers<{ data: never[] }>()
  const lista = vi.spyOn(client.session, 'list').mockImplementationOnce(() => espera.promise)
  const carga = C.resync()
  await C.loadMoreTasks()
  lista.mockRejectedValueOnce(new Error('sin segunda página'))
  await C.loadMoreTasks()
  espera.reject(new Error('sin primera lista'))
  await carga
  expect(C.useTasks.getState().questions).toEqual({ q })
  expect(client.question.list).toHaveBeenCalledOnce()
})

it('raíces: una búsqueda solicitada mientras la recarga espera otra página permite sincronizar una sola vez', async () => {
  const { client } = conectar()
  client.question.list.mockResolvedValue({ data: [q] })
  const espera = Promise.withResolvers<{ data: never[] }>()
  const busqueda = Promise.withResolvers<{ data: never[] }>()
  vi.spyOn(client.session, 'list')
    .mockRejectedValueOnce(new Error('sin primera lista'))
    .mockImplementationOnce(() => espera.promise)
    .mockImplementationOnce(() => busqueda.promise)
  const carga = C.resync()
  const pagina = C.loadMoreTasks()
  await new Promise((resolve) => setTimeout(resolve, 0))
  const ultima = C.loadMoreTasks(true)
  espera.reject(new Error('sin página'))
  await pagina
  busqueda.resolve({ data: [] })
  await Promise.all([ultima, carga])
  expect(client.question.list).toHaveBeenCalledOnce()
  expect(C.useTasks.getState().questions).toEqual({ q })
})

it('raíces: si falla la sincronización, paginar después no oculta el error ni resuelve permisos', async () => {
  const { client } = conectar()
  client.question.list.mockResolvedValue({ data: [q] })
  vi.spyOn(client.session, 'list').mockRejectedValueOnce(new Error('sin sincronizar'))
  await C.resync()
  expect(C.useTasks.getState().error).toBe('sin sincronizar')
  await C.loadMoreTasks()
  expect(client.question.list).not.toHaveBeenCalled()
  expect(C.useTasks.getState().error).toBe('sin sincronizar')
  await C.resync()
  expect(C.useTasks.getState().error).toBeNull()
  expect(client.question.list).toHaveBeenCalledOnce()
})

it.each([true, false])('raíces: al fallar recarga y paginación queda el aviso hasta sincronizar, recarga primero=%s', async (primero) => {
  const { client } = conectar()
  client.question.list.mockResolvedValue({ data: [q] })
  const a = Promise.withResolvers<{ data: never[] }>()
  const b = Promise.withResolvers<{ data: never[] }>()
  vi.spyOn(client.session, 'list')
    .mockImplementationOnce(() => a.promise)
    .mockImplementationOnce(() => b.promise)
  const recarga = C.resync()
  const pagina = C.loadMoreTasks()
  if (primero) {
    a.reject(new Error('recarga'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    b.reject(new Error('página'))
  } else {
    b.reject(new Error('página'))
    await pagina
    a.reject(new Error('recarga'))
  }
  await Promise.all([recarga, pagina])
  expect(C.useTasks.getState().error).toBeTruthy()
  await C.loadMoreTasks()
  expect(client.question.list).not.toHaveBeenCalled()
  expect(C.useTasks.getState().error).toBeTruthy()
  await C.resync()
  expect(C.useTasks.getState().error).toBeNull()
  expect(client.question.list).toHaveBeenCalledOnce()
})
