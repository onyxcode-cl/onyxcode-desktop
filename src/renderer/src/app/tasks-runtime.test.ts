import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TasksConnection } from '@shared/ipc-tasks'
import { makeSession, userMessage } from '../../../test/fixtures/events'
import { useTasks } from '../features/tasks/impl/store'
import { useSessions } from '../stores/sessions'
import { openTasksTarget } from './tasks-runtime'

const connectFolder = vi.hoisted(() => vi.fn<typeof import('../features/tasks/impl/store').connectFolder>())
vi.mock('../features/tasks/impl/store', async (original) => ({
  ...(await original<typeof import('../features/tasks/impl/store')>()),
  connectFolder
}))

const local = {
  folder: 'C:\\Proyecto',
  directory: '/win/c/Proyecto',
  fullAccess: false,
  sandboxed: true,
  baseUrl: 'http://local.test',
  authorization: '',
  computerUse: { available: false, accessibility: false, screenRecording: false }
} satisfies TasksConnection
const other = { ...local, directory: local.folder, fullAccess: true, sandboxed: false, baseUrl: 'http://otro.test' }
const previous = { providerID: 'p', modelID: 'manual' }
const saved = { providerID: 'p', modelID: 'guardado' }
const messages = vi.fn(async ({ sessionID }: { sessionID: string }) => ({
  data: [{ info: { ...userMessage('m', sessionID, { model: saved }), variant: 'high' }, parts: [] }]
}))

function connected(conn: TasksConnection): void {
  useTasks.setState({
    conn,
    folder: conn.folder,
    fullAccess: conn.fullAccess,
    phase: 'ready',
    activeTaskId: null,
    client: { session: { messages, todo: async () => ({ data: [] }), status: async () => ({ data: {} }) } } as never
  })
}

beforeEach(() => {
  localStorage.clear()
  connectFolder.mockReset()
  messages.mockClear()
  useSessions.setState(useSessions.getInitialState())
  useTasks.setState(useTasks.getInitialState())
  connected(local)
  useTasks.setState({ activeTaskId: 'anterior', taskModel: previous, taskVariant: 'low', unseen: { raiz: true, otra: true } })
  useSessions.setState({
    sessions: {
      raiz: makeSession('raiz', local.directory),
      ayudante: makeSession('ayudante', local.directory, { parentID: 'raiz' })
    },
    sessionSource: { raiz: local.baseUrl, ayudante: local.baseUrl }
  })
})

describe('abrir la conversación del control de pantalla', () => {
  it('abre la raíz del ayudante por la ruta del motor y recupera su modelo y esfuerzo', async () => {
    await openTasksTarget({ id: 'ayudante' })
    expect(connectFolder).not.toHaveBeenCalled()
    expect(messages).toHaveBeenCalledExactlyOnceWith({ sessionID: 'raiz', directory: local.directory }, { signal: expect.any(AbortSignal) })
    expect(useTasks.getState()).toMatchObject({ activeTaskId: 'raiz', taskModel: saved, taskVariant: 'high' })
    expect(useTasks.getState().unseen).toEqual({ otra: true })
  })

  it('si ya está activa, conserva la elección manual y el hilo en curso sin recargarlo', async () => {
    useTasks.setState({ activeTaskId: 'raiz' })
    useSessions.setState({ status: { raiz: 'busy' } })
    await openTasksTarget({ id: 'ayudante' })
    expect(connectFolder).not.toHaveBeenCalled()
    expect(messages).not.toHaveBeenCalled()
    expect(useTasks.getState()).toMatchObject({ activeTaskId: 'raiz', taskModel: previous, taskVariant: 'low' })
    expect(useTasks.getState().unseen).toEqual({ otra: true })
  })

  it('cambia al servidor que indica la actividad aunque la carpeta sea la misma y los metadatos sean antiguos', async () => {
    const task = { sessionId: 'raiz', title: 'Tarea', folder: other.folder, fullAccess: true }
    useSessions.setState({ sessionSource: { raiz: other.baseUrl } })
    useTasks.setState({
      activity: { at: 2, tasks: [{ ...task, state: 'question', since: 1 }], servers: [] },
      taskMeta: { raiz: { ...task, fullAccess: false, updatedAt: 1 } }
    })
    connectFolder.mockImplementationOnce(async () => (connected(other), true))
    await openTasksTarget({ id: 'ayudante' })
    expect(connectFolder).toHaveBeenCalledExactlyOnceWith(other.folder, true)
    expect(messages).toHaveBeenCalledExactlyOnceWith({ sessionID: 'raiz', directory: other.directory }, { signal: expect.any(AbortSignal) })
  })

  it.each([
    ['otro servidor', local.directory, other.baseUrl],
    ['otra carpeta', '/otra', local.baseUrl],
    ['origen desconocido', local.directory, undefined]
  ] as const)('no pide la tarea a la conexión abierta sin identificar al propietario (%s)', async (_, directory, source) => {
    useSessions.setState({ sessions: { raiz: makeSession('raiz', directory) }, sessionSource: source ? { raiz: source } : {} })
    await openTasksTarget({ id: 'raiz' })
    expect(connectFolder).not.toHaveBeenCalled()
    expect(messages).not.toHaveBeenCalled()
    expect(useTasks.getState()).toMatchObject({ activeTaskId: 'anterior', taskModel: previous, unseen: { raiz: true } })
  })

  it('usa la carpeta de los metadatos y descarta el destino si al conectar se perdió el Control total', async () => {
    useTasks.setState({ taskMeta: { otra: { sessionId: 'otra', folder: '/otra', fullAccess: true, title: 'Otra', updatedAt: 1 } } })
    connectFolder.mockImplementationOnce(async () => (connected({ ...local, folder: '/otra', directory: '/otra' }), true))
    await openTasksTarget({ id: 'otra' })
    expect(connectFolder).toHaveBeenCalledExactlyOnceWith('/otra', true)
    expect(messages).not.toHaveBeenCalled()
    expect(useTasks.getState().activeTaskId).toBeNull()
  })

  it('si llega otro aviso durante la sincronización, respeta la selección más reciente', async () => {
    const sync = Promise.withResolvers<void>()
    connectFolder.mockImplementationOnce(async () => {
      connected(other)
      useSessions.getState().upsertSession(makeSession('reciente', other.directory), other.baseUrl)
      await sync.promise
      return true
    })
    const first = openTasksTarget({ id: 'primera', directory: other.folder, fullAccess: true })
    await openTasksTarget({ id: 'reciente' })
    sync.resolve()
    await first
    expect(messages).toHaveBeenCalledExactlyOnceWith(
      { sessionID: 'reciente', directory: other.directory },
      { signal: expect.any(AbortSignal) }
    )
    expect(useTasks.getState().activeTaskId).toBe('reciente')
  })

  it('si dos avisos esperan al mismo servidor, el primero no abre su tarea al terminar antes', async () => {
    const start = Promise.withResolvers<void>()
    connectFolder.mockImplementation(async () => {
      useTasks.setState({ conn: null, activeTaskId: null, phase: 'starting' })
      await start.promise
      connected(other)
      return true
    })
    const first = openTasksTarget({ id: 'primera', directory: other.folder, fullAccess: true })
    const second = openTasksTarget({ id: 'reciente', directory: other.folder, fullAccess: true })
    start.resolve()
    await Promise.all([first, second])
    expect(messages).toHaveBeenCalledExactlyOnceWith(
      { sessionID: 'reciente', directory: other.directory },
      { signal: expect.any(AbortSignal) }
    )
    expect(useTasks.getState().activeTaskId).toBe('reciente')
  })
})
