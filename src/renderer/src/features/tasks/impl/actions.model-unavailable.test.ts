/** Overdrive: si el modelo elegido falta en la lista, no sale nada con otro y el borrador espera hasta que reaparece. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

const SID = 'ses_modelo'
const DIR = '/tmp/modelo'
const SOURCE = 'http://tasks'
const chosen = { providerID: 'opencode', modelID: 'ausente' }
const file = { name: 'a.txt', relPath: 'a.txt', path: `${DIR}/a.txt`, size: 4, mtime: 1 }
const free = { cost: { input: 0, output: 0 } }

async function setup() {
  vi.resetModules()
  localStorage.clear()
  const invoke = vi.fn(async (channel: string) => ({
    ok: true,
    data: channel === 'tasks:restore:create' ? { status: 'ok', id: 'pt1' } : null
  }))
  ;(window as unknown as { api: unknown }).api = {
    invoke: async () => ({ ok: true, data: null }),
    tasks: { invoke, on: () => () => undefined }
  }
  const { useTasks, setTaskVariant } = await import('./store')
  const { useSessions } = await import('../../../stores/sessions')
  const { useProviders } = await import('../../../stores/providers')
  const { editAndRetry, sendToTask } = await import('./actions')
  const catalog = (models: object): void =>
    useProviders.setState({ providers: [{ id: 'opencode', source: 'custom', models }] as never, defaults: {}, loaded: true })
  const session = {
    promptAsync: vi.fn(async (_body: unknown) => ({})),
    abort: vi.fn(async () => ({})),
    revert: vi.fn(async () => ({}))
  }
  useSessions.getState().upsertSession({ id: SID, directory: DIR, time: { created: 1, updated: 1 } } as never, SOURCE)
  useTasks.setState({
    client: { session } as never,
    folder: DIR,
    conn: { folder: DIR, directory: DIR, baseUrl: SOURCE, fullAccess: false, sandboxed: false } as never,
    phase: 'ready',
    activeTaskId: SID,
    taskModel: chosen,
    taskVariant: null,
    draft: 'mi tarea',
    attachments: [file]
  })
  catalog({ libre: free })
  return { useTasks, useSessions, setTaskVariant, editAndRetry, sendToTask, catalog, session, invoke }
}

let x: Awaited<ReturnType<typeof setup>>
beforeEach(async () => void (x = await setup()))
afterEach(() => {
  delete (window as unknown as { api?: unknown }).api
})

it('conserva modelo, borrador y adjuntos, y los envía cuando el modelo reaparece', async () => {
  await expect(x.sendToTask('mi tarea')).rejects.toThrow('ausente')
  expect(x.session.promptAsync).not.toHaveBeenCalled()
  expect(x.useTasks.getState()).toMatchObject({ taskModel: chosen, draft: 'mi tarea', attachments: [file], sending: false })
  x.catalog({ libre: free, ausente: {} })
  await x.sendToTask('mi tarea')
  expect(x.session.promptAsync).toHaveBeenCalledTimes(1)
  expect(x.session.promptAsync.mock.calls[0][0]).toMatchObject({ sessionID: SID, model: chosen })
  expect(JSON.stringify(x.session.promptAsync.mock.calls[0][0])).toContain(file.relPath)
  expect(x.useTasks.getState()).toMatchObject({ draft: '', attachments: [] })
})

it('cambiar el esfuerzo no guarda otro modelo como elección', () => {
  x.setTaskVariant('high')
  expect(x.useTasks.getState()).toMatchObject({ taskModel: chosen, taskVariant: 'high' })
})

it('«Editar y reintentar» no detiene la tarea ni restaura archivos si el modelo falta', async () => {
  x.useSessions.getState().setStatus(SID, 'busy')
  await expect(x.editAndRetry(SID, 'msg_1', 'otra vez')).rejects.toThrow('ausente')
  expect(x.session.abort).not.toHaveBeenCalled()
  expect(x.session.revert).not.toHaveBeenCalled()
  expect(x.invoke.mock.calls.map(([channel]) => channel)).not.toContain('tasks:restore:apply')
  expect(x.useTasks.getState().sending).toBe(false)
  expect(x.useSessions.getState().status[SID]).toBe('busy')
})
