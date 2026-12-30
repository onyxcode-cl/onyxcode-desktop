import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TasksConnection, TasksServerInfo } from '@shared/ipc-tasks'

const h = vi.hoisted(() => ({
  start: vi.fn(),
  prompt: vi.fn(),
  summarize: vi.fn(),
  stream: vi.fn(() => () => {}),
  server: (_info: TasksServerInfo) => {}
}))
vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
vi.mock('../bridge', () => ({
  hasTasksBridge: () => false,
  cw: async (channel: string, args: unknown) => {
    if (channel === 'tasks:start') return h.start(args)
    if (channel === 'computer:state') return { stopped: false }
    throw new Error('sin puente')
  },
  onTasks: (channel: string, fn: typeof h.server) => {
    if (channel === 'tasks:server') h.server = fn
    return () => {}
  }
}))
vi.mock('@opencode-ai/sdk/v2/client', async (original) => ({
  ...(await original<typeof import('@opencode-ai/sdk/v2/client')>()),
  createOpencodeClient: () => ({
    session: { promptAsync: h.prompt, summarize: h.summarize },
    config: { providers: async () => ({ data: { providers: [{ id: 'opencode' }] } }) }
  })
}))
vi.mock('../../../lib/opencode', async (original) => ({
  ...(await original<typeof import('../../../lib/opencode')>()),
  startEventStream: h.stream
}))

const model = { providerID: 'opencode', modelID: 'gratis' }
const folder = '/tmp/p'
const att = { name: 'a.txt', relPath: 'a.txt', path: '/tmp/p/a.txt' }
const oldPrompt = vi.fn(async () => ({ data: {} }))
let tasks: typeof import('./store')
let actions: typeof import('./actions')
let settings: typeof import('../../../stores/settings').useSettings
let sessions: typeof import('../../../stores/sessions').useSessions
const state = () => tasks.useTasks.getState()
const conn = (fullAccess = false): TasksConnection => ({
  folder,
  directory: folder,
  fullAccess,
  sandboxed: !fullAccess,
  baseUrl: 'http://new',
  authorization: 'new',
  computerUse: {} as TasksConnection['computerUse']
})
const change = (otherProvider = false) =>
  settings.setState((s) => ({
    settings: { ...s.settings, modelFallback: { enabled: true, models: ['opencode/otro'], otherProvider } }
  }))

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  localStorage.clear()
  tasks = await import('./store')
  actions = await import('./actions')
  ;({ useSettings: settings } = await import('../../../stores/settings'))
  ;({ useSessions: sessions } = await import('../../../stores/sessions'))
  h.start.mockResolvedValue(conn())
  h.prompt.mockResolvedValue({ data: {} })
  h.summarize.mockResolvedValue({ data: {} })
  tasks.syncActivity()
  change(true)
  tasks.useTasks.setState({
    client: {
      session: { promptAsync: oldPrompt },
      config: { providers: async () => ({ data: { providers: [{ id: 'opencode' }] } }) }
    } as never,
    folder,
    activeTaskId: 's1',
    taskModel: model,
    phase: 'ready',
    draft: 'continúa',
    attachments: [att as never],
    conn: { ...conn(), baseUrl: 'http://old', authorization: 'old' }
  })
})

describe('Overdrive: actualizar los respaldos de una tarea abierta', () => {
  it('al rotar el transporte conserva el último pedido confirmado aunque aún falte en pantalla', async () => {
    const { alAceptar, reintentoVigente } = await import('../../../lib/reintento-vigente')
    const anterior = state().client!
    alAceptar(anterior, 's1', 'B')()
    await tasks.refreshTaskFallback(state().conn!)
    const nuevo = state().client!
    expect(nuevo).not.toBe(anterior)
    const a = { info: { sessionID: 's1', id: 'A', role: 'user' } }
    expect(reintentoVigente(nuevo, 's1', [a], 'A')).toBe(false)
    expect(reintentoVigente(tasks.makeClient(conn()), 's1', [a], 'A')).toBe(true)
  })

  it.each([true, false])('revalida tras revocar otro proveedor y envía una sola vez (Control total %s)', async (fullAccess) => {
    tasks.useTasks.setState({ fullAccess, conn: { ...conn(fullAccess), baseUrl: 'http://old' } })
    h.start.mockResolvedValue(conn(fullAccess))
    change()
    await actions.sendToTask('continúa', model)
    expect(h.start).toHaveBeenCalledExactlyOnceWith({ folder, fullAccess })
    expect(oldPrompt).not.toHaveBeenCalled()
    expect(h.prompt).toHaveBeenCalledTimes(1)
    expect(h.prompt.mock.calls[0][0]).toMatchObject({ sessionID: 's1', directory: folder })
    expect(h.prompt.mock.calls[0][0].parts[0].text).toContain(att.relPath)
    expect(h.stream).toHaveBeenCalledTimes(1)
    expect(state()).toMatchObject({ activeTaskId: 's1', draft: '', attachments: [], conn: conn(fullAccess) })
    expect(sessions.getState().directorySource[folder]).toBe('http://new')
  })

  it('con la misma configuración no pide otra conexión', async () => {
    change(true)
    await actions.sendToTask('continúa', model)
    expect(h.start).not.toHaveBeenCalled()
    expect(oldPrompt).toHaveBeenCalledTimes(1)
  })

  it('espera el aviso de la misma carpeta y modo sin tocar una tarea en curso ni perder su borrador', async () => {
    sessions.setState({
      sessions: { s1: { directory: folder }, s2: { directory: folder }, otro: { directory: folder } } as never,
      sessionSource: { s1: 'http://old', s2: 'http://old', otro: 'http://otro' }
    })
    sessions.getState().setStatus('s1', 'busy')
    change()
    await actions.sendToTask('continúa', model)
    const ready = { folder, state: 'ready', fullAccess: false, sandboxed: true } as const
    h.server({ ...ready, folder: '/tmp/otro' })
    h.server({ ...ready, fullAccess: true })
    expect(h.start).not.toHaveBeenCalled()
    sessions.getState().setStatus('s1', 'idle')
    h.server(ready)
    h.server(ready)
    await vi.waitFor(() => expect(state().conn).toEqual(conn()))
    expect(h.start).toHaveBeenCalledTimes(1)
    expect(state()).toMatchObject({ activeTaskId: 's1', draft: 'continúa', attachments: [att] })
    expect(sessions.getState().sessionSource).toEqual({ s1: 'http://new', s2: 'http://new', otro: 'http://otro' })
    expect(h.prompt).not.toHaveBeenCalled()
    expect(oldPrompt).not.toHaveBeenCalled()
  })

  it('con otro turno activo el rechazo de main conserva el borrador y permite reintentar', async () => {
    change()
    h.start.mockRejectedValueOnce(new Error('ocupado'))
    await expect(actions.sendToTask('continúa', model)).rejects.toThrow('ocupado')
    expect(state()).toMatchObject({ sending: false, draft: 'continúa', attachments: [att] })
    expect(oldPrompt).not.toHaveBeenCalled()
    expect(h.prompt).not.toHaveBeenCalled()
    await actions.sendToTask('continúa', model)
    expect(h.prompt).toHaveBeenCalledTimes(1)
  })

  it('descarta una reconexión tardía si se cambia de carpeta', async () => {
    change()
    const opening = Promise.withResolvers<TasksConnection>()
    h.start.mockReturnValueOnce(opening.promise)
    const sending = actions.sendToTask('continúa', model)
    tasks.useTasks.setState({ conn: null, folder: '/tmp/otro' })
    opening.resolve(conn())
    await sending
    expect(state().folder).toBe('/tmp/otro')
    expect(h.stream).not.toHaveBeenCalled()
    expect(h.prompt).not.toHaveBeenCalled()
    expect(oldPrompt).not.toHaveBeenCalled()
  })

  it('un cambio durante la preparación tampoco permite enviar por el servidor obsoleto', async () => {
    const sending = actions.sendToTask('continúa', model)
    change()
    await expect(sending).rejects.toThrow()
    expect(oldPrompt).not.toHaveBeenCalled()
    expect(state()).toMatchObject({ sending: false, draft: 'continúa', attachments: [att] })
  })

  it('si los ajustes cambian durante la reconexión descarta la respuesta anterior', async () => {
    change()
    const pending = Promise.withResolvers<TasksConnection>()
    h.start.mockReturnValueOnce(pending.promise)
    const sending = actions.sendToTask('continúa', model)
    change(true)
    pending.resolve(conn())
    await expect(sending).rejects.toThrow()
    expect(oldPrompt).not.toHaveBeenCalled()
    expect(h.prompt).not.toHaveBeenCalled()
    expect(h.stream).not.toHaveBeenCalled()
    expect(state()).toMatchObject({ sending: false, draft: 'continúa', attachments: [att] })
  })

  it('compacta y consulta por el servidor nuevo sin consumir el compositor', async () => {
    change()
    await actions.compactTask('s1')
    expect(h.summarize).toHaveBeenCalledTimes(1)
    tasks.useTasks.setState({ sideChat: { taskId: 's1', sessionId: 's2' } })
    sessions.setState({ loaded: { s1: true } })
    change(true)
    await actions.sendSideChat('una pregunta')
    expect(h.start).toHaveBeenCalledTimes(2)
    expect(h.prompt).toHaveBeenCalledTimes(1)
    expect(h.prompt.mock.calls[0][0].sessionID).toBe('s2')
    expect(state()).toMatchObject({ draft: 'continúa', attachments: [att] })
  })
})
