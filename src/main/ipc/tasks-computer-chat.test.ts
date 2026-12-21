/** Del IPC de Overdrive al chat real y a la píldora, sin ventanas ni entrada nativa. */
import { EventEmitter } from 'node:events'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccessRequest, TasksInvokeChannel, TasksRequest } from '@shared/ipc-tasks'
import type { TasksHandler } from './tasks-handle'
import { ControlChatWindow } from '../computer/chat-window'
import { wireComputer, type ComputerParts, type ComputerWiringDeps } from './tasks-computer-wiring'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  const area = { x: 0, y: 0, width: 1920, height: 1080 }
  const display = { id: 12, bounds: area, workArea: area }
  return {
    BrowserWindow: class {},
    screen: Object.assign(new EventEmitter(), {
      getAllDisplays: () => [display],
      getDisplayNearestPoint: () => display,
      getDisplayMatching: () => display,
      getPrimaryDisplay: () => display,
      screenToDipPoint: ({ x, y }: Electron.Point) => ({ x: x / 2, y: y / 2 })
    })
  }
})
vi.mock('../computer/service', () => ({ ComputerService: class {} }))
vi.mock('../computer/overlay', () => ({ ComputerOverlay: class {} }))
vi.mock('../computer/assist-window', () => ({ AssistWindow: class {} }))
vi.mock('../computer/recorder', () => ({ SkillRecorder: class {} }))
vi.mock('../tasks/auto-approver', () => ({ getAutoApprover: () => null }))
vi.mock('../extras/prefs', () => ({ extrasPrefs: { get: () => ({ notificationsEnabled: false }) } }))

function setup() {
  const tasks = new EventEmitter()
  const scoped = new Set<string>()
  const computer = Object.assign(new EventEmitter(), {
    init: vi.fn(),
    dispose: vi.fn(),
    ownConsent: false,
    prefs: { get: () => ({ mode: 'full', hideOtherApps: false }) },
    isPlanApproved: vi.fn(() => false),
    isForeground: vi.fn((id?: string, isolated = false) => !isolated || (!!id && scoped.has(id))),
    endLegacyPlan: vi.fn()
  })
  const overlay = {
    setSession: vi.fn(),
    handleAction: vi.fn(),
    showAccessRequest: vi.fn(),
    clearAccessRequest: vi.fn(),
    stopped: vi.fn(),
    serverGone: vi.fn(),
    dispose: vi.fn()
  }
  let minimized = false
  const win = Object.assign(new EventEmitter(), {
    webContents: { send: vi.fn() },
    isDestroyed: () => false,
    isVisible: () => true,
    isFocused: () => false,
    isMinimized: () => minimized,
    getBounds: () => ({ x: 100, y: 100, width: 1000, height: 700 }),
    getMinimumSize: () => [700, 450],
    minimize: () => {
      minimized = true
    },
    restore: () => {
      minimized = false
    },
    showInactive: vi.fn(),
    moveTop: vi.fn(),
    show: vi.fn(),
    focus: vi.fn()
  })
  const parts = {
    computer,
    overlay,
    assist: { dispose: vi.fn() },
    recorder: Object.assign(new EventEmitter(), { dispose: vi.fn() }),
    maybeUnhideApps: vi.fn()
  }
  const handlers = new Map<TasksInvokeChannel, unknown>()
  const send = vi.fn()
  const binding = wireComputer(parts as unknown as ComputerParts, {
    tasks: tasks as unknown as ComputerWiringDeps['tasks'],
    getWindow: () => win as unknown as BrowserWindow,
    send,
    handle: (ch, fn) => handlers.set(ch, fn)
  })
  const invoke = <C extends TasksInvokeChannel>(ch: C, payload: TasksRequest<C>) =>
    (handlers.get(ch) as TasksHandler<C>)(payload, {} as IpcMainInvokeEvent)
  const start = (sessionId = 'raiz') => invoke('computer:session', { active: true, label: 'Informe', sessionId })
  const prompt = (sessionId?: string, visible = true) => invoke('computer:promptVisible', { visible, sessionId })
  const click = () => computer.emit('action', { tool: 'click', x: 40.2, y: 80.1, phase: 'start', at: 42 })
  const targets = () => win.webContents.send.mock.calls.filter(([ch]) => ch === 'app:openTarget').map(([, payload]) => payload)
  return { tasks, computer, overlay, win, scoped, send, invoke, start, prompt, click, targets, dispose: binding.dispose }
}

const access = (id: string, sessionId: string): AccessRequest => ({
  id,
  sessionId,
  apps: [{ bundleId: 'com.editor', name: 'Editor', icon: 'icono' }]
})

describe('wireComputer y el chat de la tarea', () => {
  let ctx: ReturnType<typeof setup>
  beforeEach(() => {
    ctx = setup()
  })
  afterEach(() => {
    ctx?.dispose()
    vi.restoreAllMocks()
  })

  it('filtra avisos ajenos y dirige la pregunta al chat en control sin quitar el foco', () => {
    const { start, prompt, win, targets, invoke } = ctx
    prompt('raiz')
    start()
    prompt('otra')
    expect(targets()).toEqual([])
    prompt('raiz')
    expect(targets()).toEqual([{ mode: 'tasks', id: 'raiz' }])
    expect(win.showInactive).toHaveBeenCalledOnce()
    expect(win.focus).not.toHaveBeenCalled()
    prompt('raiz', false)
    invoke('computer:session', { active: false })
    prompt('raiz')
    expect(targets()).toHaveLength(1)
  })

  it('la preferencia global de Control total no basta para abrir el chat de una sesión aislada', () => {
    const { prompt, scoped, targets } = ctx
    prompt('aislada')
    scoped.add('aislada')
    prompt('otra')
    prompt('aislada')
    expect(targets()).toEqual([{ mode: 'tasks', id: 'aislada' }])
  })

  it('ignora el plan de otra tarea y las capturas automáticas y no hereda el control al cambiar de sesión', () => {
    const { start, computer, click, win, overlay, prompt, targets } = ctx
    start()
    computer.emit('planApproved', { sessionId: 'otra' })
    click()
    expect(win.isMinimized()).toBe(false)
    computer.emit('planApproved', { sessionId: 'raiz' })
    computer.emit('action', { tool: 'screenshot', auto: true, at: 1 }, 12)
    expect(overlay.setSession).not.toHaveBeenCalled()
    expect(win.isMinimized()).toBe(false)
    click()
    expect(overlay.setSession).toHaveBeenCalledWith(true, 'Informe')
    expect(win.isMinimized()).toBe(true)
    start('siguiente')
    click()
    expect(win.isMinimized()).toBe(false)
    prompt('raiz')
    prompt()
    expect(targets()).toEqual([{ mode: 'tasks', id: 'siguiente' }])
  })

  it('deja el chat visible si la tarea solo está trabajando en segundo plano', () => {
    const { start, computer, click, win } = ctx
    computer.isPlanApproved.mockReturnValue(true)
    computer.isForeground.mockReturnValue(false)
    start()
    click()
    expect(win.isMinimized()).toBe(false)
    computer.isForeground.mockReturnValue(true)
    click()
    expect(win.isMinimized()).toBe(true)
  })

  it('envía al chat el monitor de captura y convierte los puntos de Windows sin alterar los eventos públicos', () => {
    const action = vi.spyOn(ControlChatWindow.prototype, 'action')
    const { start, computer, click, send } = ctx
    computer.ownConsent = true
    computer.isPlanApproved.mockReturnValue(true)
    start()
    click()
    expect(action).toHaveBeenCalledWith({ x: 20, y: 40 }, undefined, false, 'raiz')
    const shot = { tool: 'screenshot', phase: 'end', at: 7 }
    computer.emit('action', shot, 12)
    expect(action).toHaveBeenLastCalledWith(undefined, 12, true, 'raiz')
    expect(send).toHaveBeenLastCalledWith('computer:action', shot)
  })

  it('con dos permisos, Ver chat sigue al visible y al responder vuelve al pendiente con su propio hilo', () => {
    const { start, computer, overlay, invoke, targets, win, send } = ctx
    start()
    const first = access('1', 'primera')
    computer.emit('requestAccess', first)
    computer.emit('requestAccess', access('2', 'segunda'))
    expect(win.focus).not.toHaveBeenCalled()
    invoke('computer:showMainWindow', undefined)
    expect(targets().at(-1)).toEqual({ mode: 'tasks', id: 'segunda' })
    expect(win.focus).toHaveBeenCalledOnce()
    computer.emit('requestAccessResolved', { id: '2' })
    expect(targets().at(-1)).toEqual({ mode: 'tasks', id: 'primera' })
    expect(send).toHaveBeenLastCalledWith('computer:accessRequest', first)
    expect(overlay.showAccessRequest).toHaveBeenLastCalledWith({ ...first, apps: [{ bundleId: 'com.editor', name: 'Editor' }] }, true)
    computer.emit('requestAccessResolved', { id: '1' })
    invoke('computer:showMainWindow', undefined)
    expect(targets().at(-1)).toEqual({ mode: 'tasks', id: 'raiz' })
  })

  it('Ver chat restaura la ventana de la tarea en curso y la mantiene visible al reanudar las acciones', () => {
    const { start, computer, click, win, invoke, targets } = ctx
    computer.isPlanApproved.mockReturnValue(true)
    start()
    click()
    expect(win.isMinimized()).toBe(true)
    invoke('computer:showMainWindow', undefined)
    expect(win.isMinimized()).toBe(false)
    expect(win.focus).toHaveBeenCalledOnce()
    expect(targets()).toEqual([{ mode: 'tasks', id: 'raiz' }])
    click()
    expect(win.isMinimized()).toBe(false)
  })

  it('resolver la tarjeta anterior no cierra la vigente ni oculta una pregunta aún sin responder', () => {
    const { start, computer, overlay, prompt, click, win } = ctx
    computer.isPlanApproved.mockReturnValue(true)
    start()
    prompt('raiz')
    computer.emit('requestAccess', access('1', 'raiz'))
    computer.emit('requestAccess', access('2', 'raiz'))
    computer.emit('requestAccessResolved', { id: '1' })
    expect(overlay.clearAccessRequest).not.toHaveBeenCalled()
    computer.emit('requestAccessResolved', { id: '2' })
    expect(overlay.clearAccessRequest).toHaveBeenCalledOnce()
    click()
    expect(win.isMinimized()).toBe(false)
    prompt('raiz', false)
    click()
    expect(win.isMinimized()).toBe(true)
  })

  it.each(['detener', 'error', 'stopped'])('restaura el chat y descarta acciones y avisos tardíos tras %s', (reason) => {
    const { start, computer, tasks, click, win, prompt, targets } = ctx
    computer.isPlanApproved.mockReturnValue(true)
    start()
    click()
    expect(win.isMinimized()).toBe(true)
    if (reason === 'detener') computer.emit('stopped', { at: 43 })
    else tasks.emit('server', { fullAccess: true, state: reason })
    click()
    prompt('raiz')
    expect(win.isMinimized()).toBe(false)
    expect(targets()).toEqual([])
  })
})
