/** Cada servidor conserva sus propias conversaciones. Ningún cambio se envía al agente. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AutoModeState, TasksConnection } from '@shared/ipc-tasks'
import { makeSession } from '../../../../../test/fixtures/events'
import { useSessions } from '../../../stores/sessions'
import { cancelFullAccess, selectTaskApproval, sendToTask, setAccessMode } from './actions'
import { fullAccessFor, useTasks } from './store'
import { taskApprovalMode, useUnified } from './unified'

const h = vi.hoisted(() => ({ cw: vi.fn(), connect: vi.fn(), load: vi.fn(), confirm: vi.fn() }))
vi.mock('../../../components/ConfirmDialog', () => ({ confirmDialog: h.confirm }))
vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
vi.mock('../bridge', async (orig) => ({ ...(await orig<typeof import('../bridge')>()), cw: h.cw }))
vi.mock('./store', async (orig) => ({ ...(await orig<typeof import('./store')>()), connectFolder: h.connect, loadTask: h.load }))

const folder = '/work/project'
const workspace = '/work'
const info = { workspace, home: workspace, disabled: false, consentAt: null }
const connection = (location: string, fullAccess: boolean): TasksConnection => ({
  folder: location,
  directory: location,
  baseUrl: fullAccess ? 'http://full' : 'http://isolated',
  authorization: '',
  fullAccess,
  sandboxed: !fullAccess,
  computerUse: { available: true, accessibility: true, screenRecording: true }
})
const initialAuto = (): AutoModeState => ({
  settings: { enabled: false, folders: [], tasks: [], viewApps: [] },
  policyDisabled: false,
  log: []
})
const create = vi.fn(async () => ({ data: makeSession('new', folder) }))
const promptAsync = vi.fn(async () => ({ data: {} }))
const client = {
  session: { create, promptAsync },
  config: { providers: vi.fn(async () => ({ data: { providers: [{ id: 'opencode' }] } })) }
}
const currentMode = () => taskApprovalMode(useTasks.getState(), useUnified.getState())
const writes = () => h.cw.mock.calls.filter(([channel]) => channel === 'tasks:auto:set').map(([, req]) => req)
const attach = (path: string, fullAccess: boolean) => {
  useTasks.setState({
    folder: path,
    conn: connection(path, fullAccess),
    fullAccess,
    phase: 'ready',
    activeTaskId: null,
    returnTask: null,
    client: client as never,
    attachments: [],
    elements: []
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  useUnified.setState({ on: true, loaded: true, lastAuto: false, wantAuto: false })
  useTasks.setState({ ...useTasks.getInitialState(), autoMode: initialAuto(), folders: [{ path: folder, name: 'project', approvedAt: 1 }] })
  useSessions.setState(useSessions.getInitialState())
  h.connect.mockImplementation(attach)
  h.cw.mockImplementation(async (channel: string, req?: { enabled?: boolean; task: { sessionId: string; on: boolean } }) => {
    if (channel === 'tasks:fullAccess:state') return info
    if (channel === 'tasks:fullAccess:consent') return { ...info, consentAt: 1 }
    if (channel === 'tasks:auto:set') {
      const { settings } = useTasks.getState().autoMode!
      return {
        ...initialAuto(),
        settings: {
          ...settings,
          enabled: req?.enabled ?? settings.enabled,
          taskModes: { ...settings.taskModes, [req!.task.sessionId]: req!.task.on }
        }
      }
    }
    return null
  })
})

describe('Cambio de servidor y aprobación de Overdrive', () => {
  it.each(['manual', 'auto'] as const)('volver a %s reabre el hilo aislado y deja el hilo de Acceso completo intacto', async (mode) => {
    attach(folder, false)
    useSessions.getState().upsertSession(makeSession('source', folder), 'http://isolated')
    const files = [{ name: 'x', relPath: 'x', path: folder + '/x', size: 1, mtime: 0 }]
    useTasks.setState({ activeTaskId: 'source', draft: 'texto sin enviar', attachments: files })
    await selectTaskApproval('bypass')
    expect(useTasks.getState().pendingFullAccess).toBe(folder)
    expect(h.connect).not.toHaveBeenCalled()
    expect(fullAccessFor(folder)).toBe(false)
    await setAccessMode(true, true)
    expect(h.cw).toHaveBeenCalledWith('tasks:fullAccess:consent')
    expect(h.connect).toHaveBeenCalledWith(folder, true)
    expect(useTasks.getState()).toMatchObject({ activeTaskId: null, draft: '', attachments: [] })
    expect(currentMode()).toBe('bypass')
    expect(writes()).toEqual([])
    useSessions.getState().upsertSession(makeSession('computer', folder), 'http://full')
    useTasks.setState({ activeTaskId: 'computer', draft: 'solo en acceso completo' })

    await selectTaskApproval(mode)
    expect(h.cw).toHaveBeenCalledWith('tasks:revokeFullAccess', { folder })
    expect(h.connect).toHaveBeenLastCalledWith(folder, false)
    expect(fullAccessFor(folder)).toBe(false)
    expect(h.load).toHaveBeenCalledWith('source', true)
    expect(useTasks.getState()).toMatchObject({ activeTaskId: 'source', draft: 'texto sin enviar', attachments: files })
    expect(useSessions.getState().sessions.computer).toBeDefined()
    expect(writes()).toEqual([{ ...(mode === 'auto' ? { enabled: true } : {}), task: { sessionId: 'source', on: mode === 'auto' } }])
    expect(currentMode()).toBe(mode)

    await selectTaskApproval('bypass')
    await setAccessMode(true, true)
    expect(useTasks.getState()).toMatchObject({ activeTaskId: 'computer', draft: 'solo en acceso completo', attachments: [] })
    expect(create).not.toHaveBeenCalled()
    expect(promptAsync).not.toHaveBeenCalled()
  })

  it('con el consentimiento ya dado, pasar a sin aislamiento se confirma igual', async () => {
    attach(folder, false)
    h.cw.mockImplementation(async (channel: string) => (channel === 'tasks:fullAccess:state' ? { ...info, consentAt: 1 } : null))
    h.confirm.mockResolvedValueOnce(false)
    await selectTaskApproval('bypass')
    expect(h.confirm).toHaveBeenCalledOnce()
    expect(h.connect).not.toHaveBeenCalled()
    expect(fullAccessFor(folder)).toBe(false)
    h.confirm.mockResolvedValueOnce(true)
    await selectTaskApproval('bypass')
    expect(h.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ danger: true, focusCancel: true }))
    expect(h.connect).toHaveBeenCalledWith(folder, true)
  })

  it('en el modo antiguo el consentimiento es único: volver a sin aislamiento no pregunta otra vez', async () => {
    useUnified.setState({ on: false })
    attach(folder, false)
    h.cw.mockImplementation(async (channel: string) => (channel === 'tasks:fullAccess:state' ? { ...info, consentAt: 1 } : null))
    await selectTaskApproval('bypass')
    expect(h.confirm).not.toHaveBeenCalled()
    expect(h.connect).toHaveBeenCalledWith(folder, true)
  })

  it('cancelar durante la comprobación no concede acceso', async () => {
    await selectTaskApproval('bypass')
    const pending = setAccessMode(true, true)
    cancelFullAccess()
    await pending
    expect(h.cw).not.toHaveBeenCalledWith('tasks:fullAccess:consent')
    expect(h.connect).not.toHaveBeenCalled()
    expect(useTasks.getState().pendingFullAccess).toBeNull()
  })

  it('no cambia la tarea si se navega durante la comprobación', async () => {
    attach(folder, false)
    const pending = selectTaskApproval('bypass')
    attach('/other', false)
    await pending
    expect(useTasks.getState()).toMatchObject({ pendingFullAccess: null, folder: '/other' })
    expect(h.connect).not.toHaveBeenCalled()
  })

  it('si main bloquea Acceso completo no solicita ni registra el consentimiento', async () => {
    h.cw.mockResolvedValueOnce({ ...info, disabled: true })
    await selectTaskApproval('bypass')
    expect(useTasks.getState().pendingFullAccess).toBeNull()
    expect(h.cw).not.toHaveBeenCalledWith('tasks:fullAccess:consent')
    expect(h.connect).not.toHaveBeenCalled()
  })

  it('la carpeta personal no pasa a ser una carpeta autorizada al volver a Aprobar por mí', async () => {
    attach(workspace, true)
    await selectTaskApproval('auto')
    expect(h.connect).not.toHaveBeenCalled()
    expect(useTasks.getState()).toMatchObject({ folder: null, conn: null, fullAccess: false })
    expect(currentMode()).toBe('auto')
    expect(writes()).toEqual([])
  })

  it('una conversación con aprobación manual tiene prioridad sobre su carpeta automática', async () => {
    attach(folder, false)
    useTasks.setState({
      activeTaskId: 'one',
      autoMode: { ...initialAuto(), settings: { enabled: true, tasks: ['two'], folders: [folder], viewApps: [] } }
    })
    expect(currentMode()).toBe('auto')
    await selectTaskApproval('manual')
    expect(writes()).toEqual([{ task: { sessionId: 'one', on: false } }])
    expect(currentMode()).toBe('manual')
    expect(useTasks.getState().autoMode?.settings.tasks).toEqual(['two'])
  })
})

describe('Primer mensaje', () => {
  it.each([true, false])('la elección se guarda solo para el ID nuevo antes de enviar, con puente de apps %s', async (on) => {
    useUnified.setState({ on })
    attach(folder, false)
    await selectTaskApproval('auto')
    expect(writes()).toEqual([])
    await sendToTask('hola', { providerID: 'opencode', modelID: 'x' })
    expect(writes()).toEqual([{ enabled: true, task: { sessionId: 'new', on: true } }])
    const save = h.cw.mock.calls.findIndex(([channel]) => channel === 'tasks:auto:set')
    expect(h.cw.mock.invocationCallOrder[save]).toBeLessThan(promptAsync.mock.invocationCallOrder[0]!)
    expect(currentMode()).toBe('auto')
    expect(useUnified.getState().wantAuto).toBe(false)
  })

  it.each([true, false])('ni la preferencia anterior ni Acceso completo (%s) reactivan el interruptor apagado', async (full) => {
    useUnified.setState({ lastAuto: true })
    attach(folder, full)
    expect(currentMode()).toBe(full ? 'bypass' : 'manual')
    await sendToTask('hola', { providerID: 'opencode', modelID: 'x' })
    expect(writes()).toEqual([{ task: { sessionId: 'new', on: false } }])
    expect(useTasks.getState().autoMode?.settings.enabled).toBe(false)
  })
})
