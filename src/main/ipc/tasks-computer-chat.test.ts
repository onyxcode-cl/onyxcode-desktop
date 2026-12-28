/** Del IPC de Overdrive al chat real y a la píldora, sin ventanas ni entrada nativa. */
import { EventEmitter } from 'node:events'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccessRequest, TasksInvokeChannel, TasksRequest } from '@shared/ipc-tasks'
import type { TasksHandler } from './tasks-handle'
import { ControlChatWindow } from '../computer/chat-window'
import { turnOrigins } from '../opencode/turn-origin'
import { wireComputer, type ComputerParts, type ComputerWiringDeps } from './tasks-computer-wiring'

const notices = vi.hoisted(() => [] as EventEmitter[])

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  const area = { x: 0, y: 0, width: 1920, height: 1080 }
  const display = { id: 12, bounds: area, workArea: area }
  return {
    BrowserWindow: class {},
    Notification: class extends EventEmitter {
      show(): void {
        notices.push(this)
      }
    },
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
const { setComputerStopped, setTurn, abort, status } = vi.hoisted(() => ({
  setComputerStopped: vi.fn(),
  setTurn: vi.fn(),
  abort: vi.fn(async () => ({ data: true })),
  status: vi.fn(async () => ({ data: { completa: { type: 'busy' }, inactiva: { type: 'idle' } } }))
}))
vi.mock('../tasks/auto-approver', () => ({ getAutoApprover: () => ({ setComputerStopped, setTurn }) }))
vi.mock('@opencode-ai/sdk/v2/client', () => ({ createOpencodeClient: () => ({ session: { abort, status } }) }))
vi.mock('../extras/prefs', () => ({ extrasPrefs: { get: () => ({ notificationsEnabled: true }) } }))

function setup() {
  const tasks = Object.assign(new EventEmitter(), {
    bridgeServerRef: vi.fn(() => ({ baseUrl: 'http://aislado.invalid', authorization: '', directory: '/win/c/actual' })),
    fullAccessConnections: () => [{ baseUrl: 'http://total.invalid', folder: '/total', authorization: '' }],
    stop: vi.fn()
  })
  const scoped = new Set<string>()
  const computer = Object.assign(new EventEmitter(), {
    init: vi.fn(),
    isolatedController: undefined as ComputerParts['computer']['isolatedController'],
    abortSessions: null as ComputerParts['computer']['abortSessions'],
    dispose: vi.fn(),
    isStopped: vi.fn(() => false),
    cancelPendingAccess: vi.fn(),
    ownConsent: false,
    prefs: { get: () => ({ mode: 'full', hideOtherApps: false }) },
    isPlanApproved: vi.fn((_sessionId?: string) => false),
    isForeground: vi.fn((id?: string, isolated = false) => !isolated || (!!id && scoped.has(id))),
    endLegacyPlan: vi.fn()
  })
  const overlay = {
    setNoteDisplay: vi.fn(),
    setSession: vi.fn(),
    setPromptWaiting: vi.fn(),
    handleAction: vi.fn(),
    showAccessRequest: vi.fn(),
    clearAccessRequest: vi.fn(),
    stopped: vi.fn(),
    serverGone: vi.fn(),
    dispose: vi.fn()
  }
  const original = { x: 100, y: 100, width: 1000, height: 700 }
  let bounds = original
  let minimum = [700, 450]
  let onTop = false
  const win = Object.assign(new EventEmitter(), {
    webContents: { send: vi.fn() },
    isDestroyed: () => false,
    isVisible: (): boolean => true,
    isFocused: () => false,
    isMinimized: () => false,
    isMaximized: () => false,
    isFullScreen: () => false,
    isAlwaysOnTop: () => onTop,
    isContentProtected: () => false,
    setContentProtection: vi.fn(),
    getBounds: () => bounds,
    getNormalBounds: () => bounds,
    getMinimumSize: () => minimum,
    setBounds: (next: Electron.Rectangle) => {
      bounds = next
    },
    setMinimumSize: (w: number, h: number) => {
      minimum = [w, h]
    },
    setAlwaysOnTop: (value: boolean) => {
      onTop = value
    },
    minimize: vi.fn(),
    restore: vi.fn(),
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
  const start = (sessionId = 'raiz', sessionIds = [sessionId], isolated = false) =>
    invoke('computer:session', { active: true, label: 'Informe', folder: '/actual', sessionId, sessionIds, isolated })
  const prompt = (sessionId?: string, visible = true) => invoke('computer:promptVisible', { visible, sessionId })
  const click = (sessionId?: string) =>
    computer.emit('action', { tool: 'click', x: 40.2, y: 80.1, phase: 'start', at: 42 }, undefined, sessionId)
  const targets = () => win.webContents.send.mock.calls.filter(([ch]) => ch === 'app:openTarget').map(([, payload]) => payload)
  const statuses = () => send.mock.calls.filter(([ch]) => ch === 'computer:chatStatus').map(([, payload]) => payload)
  return {
    tasks,
    computer,
    overlay,
    win,
    original,
    scoped,
    send,
    invoke,
    start,
    prompt,
    click,
    targets,
    statuses,
    dispose: binding.dispose
  }
}

const access = (id: string, sessionId: string): AccessRequest => ({
  id,
  sessionId,
  apps: [{ bundleId: 'com.editor', name: 'Editor', icon: 'icono' }]
})

describe('wireComputer y el chat de la tarea', () => {
  let ctx: ReturnType<typeof setup>
  beforeEach(() => {
    notices.length = 0
    status.mockClear()
    abort.mockClear()
    setTurn.mockClear()
    ctx = setup()
  })
  afterEach(() => {
    ctx?.dispose()
    vi.restoreAllMocks()
  })

  it('el atajo global comunica la parada y la reanudación sin depender del renderer', () => {
    setComputerStopped.mockClear()
    ctx.computer.emit('stopped', { at: 43 })
    expect(setComputerStopped).toHaveBeenCalledWith(true)
    ctx.computer.emit('killState', { stopped: false })
    expect(setComputerStopped).toHaveBeenLastCalledWith(false)
  })

  it('el atajo corta al autor de la acción aislada y a Control total, sin difundir los ids ni detener otras tareas', async () => {
    const { start, scoped, click, computer, tasks, win, send } = ctx
    start('primera', ['primera', 'segunda'], true)
    scoped.add('primera')
    scoped.add('segunda')
    click('primera')
    click('segunda')
    computer.emit('action', { tool: 'screenshot', auto: true, at: 42 }, 12, 'primera')
    computer.emit('action', { tool: 'click', phase: 'end', at: 42 }, 12, 'primera')
    const owner = computer.isolatedController?.()
    expect(owner).toEqual({ sessionId: 'segunda', folder: '/actual' })
    computer.emit('stopped', { at: 43 })
    expect(computer.isolatedController?.()).toBeUndefined()
    computer.emit('killState', { stopped: true, stoppedAt: 43 })
    const report = await computer.abortSessions!({ ...owner!, at: 43 })
    expect(report).toEqual({ aborted: 2, failed: 0 })
    expect(status.mock.calls).toEqual([[{ directory: '/total' }]])
    expect(abort).toHaveBeenCalledTimes(2)
    expect(abort).toHaveBeenCalledWith({ sessionID: 'segunda', directory: '/win/c/actual' })
    expect(abort).toHaveBeenCalledWith({ sessionID: 'completa', directory: '/total' })
    expect(setTurn.mock.calls).toEqual([[{ folder: '/actual', fullAccess: false, sessionId: 'segunda', stopped: true }]])
    expect(tasks.stop).not.toHaveBeenCalled()
    expect(win.webContents.send).toHaveBeenCalledWith('computer:isolatedStopped', { at: 43, sessionIds: ['segunda'] })
    expect(send.mock.calls.some(([ch]) => ch === 'computer:isolatedStopped')).toBe(false)
    expect(send).toHaveBeenCalledWith('computer:stopped', { at: 43 })
    expect(send).toHaveBeenCalledWith('computer:killState', { stopped: true, stoppedAt: 43 })
  })

  it('una concesión sin acción identificada y un turno ya terminado no eligen a nadie', () => {
    const { start, scoped, click, computer, invoke } = ctx
    start('primera', ['primera'], true)
    scoped.add('primera')
    expect(computer.isolatedController?.()).toBeUndefined()
    click()
    expect(computer.isolatedController?.()).toBeUndefined()
    click('primera')
    expect(computer.isolatedController?.()?.sessionId).toBe('primera')
    invoke('computer:session', { active: false })
    expect(computer.isolatedController?.()).toBeUndefined()
  })

  it('un fallo al abortar la sesión aislada no derriba su servidor compartido', async () => {
    abort.mockRejectedValueOnce(new Error('sin conexión'))
    const report = await ctx.computer.abortSessions!({ at: 42, folder: '/actual', sessionId: 'segunda' })
    expect(report).toEqual({ aborted: 1, failed: 1 })
    expect(ctx.tasks.stop).not.toHaveBeenCalled()
  })

  it('Detener una tarea aislada retira sus turnos y los del control antes de esperar a nadie, y respeta los demás', async () => {
    turnOrigins.stopAll()
    const [mine, owner, other] = ['primera', 'segunda', 'ajena'].map((id) => turnOrigins.start(id))
    const flying = turnOrigins.start('en-camino', true)
    const reached = turnOrigins.start('completa')
    const stop = ctx.computer.abortSessions!({ at: 42, folder: '/actual', sessionId: 'segunda' }, 'primera')
    expect([turnOrigins.has('primera', mine), turnOrigins.has('segunda', owner), turnOrigins.has('en-camino', flying)]).toEqual([
      false,
      false,
      false
    ])
    await stop
    expect([turnOrigins.has('completa', reached), turnOrigins.has('ajena', other)]).toEqual([false, true])
  })

  it('el atajo invalida todos los envíos aunque una tarea aislada tuviera el control', async () => {
    const id = turnOrigins.start('ajena')
    await ctx.computer.abortSessions!({ at: 42, folder: '/actual', sessionId: 'segunda' })
    expect(turnOrigins.has('ajena', id)).toBe(false)
  })

  it('la parada global invalida los envíos antes de completar la interrupción', async () => {
    const id = turnOrigins.start('ses_1')
    expect(turnOrigins.has('ses_1', id)).toBe(true)
    const abort = ctx.computer.abortSessions!()
    expect(turnOrigins.has('ses_1', id)).toBe(false)
    await abort
  })

  it('vincula la nota al turno que actúa y recupera la barra y el chat antes de pedir una respuesta', () => {
    const { start, click, computer, overlay, win, invoke, prompt } = ctx
    const layout = (layout: 'note' | 'chat' | 'check', sessionId = 'raiz') =>
      invoke('computer:chatLayout', { sessionId, layout, height: 285 })
    start('raiz', ['raiz', 'otra'])
    computer.isPlanApproved.mockReturnValue(true)
    expect(layout('note')).toBe(false)
    click('raiz')
    expect(layout('check', 'otra')).toBe(false)
    expect(layout('note', 'otra')).toBe(false)
    expect(layout('note')).toBe(true)
    expect(win.getBounds()).toMatchObject({ width: 352, height: 285 })
    expect(overlay.setNoteDisplay).toHaveBeenLastCalledWith(12)
    expect(layout('check')).toBe(true)
    prompt('raiz')
    expect(overlay.setNoteDisplay).toHaveBeenLastCalledWith(undefined)
    expect(win.getBounds().height).toBe(1080)
    expect(layout('note')).toBe(false)
    expect(layout('check')).toBe(false)
    prompt('raiz', false)
    expect(layout('note')).toBe(true)
    computer.isStopped.mockReturnValue(true)
    expect(layout('check')).toBe(false)
    expect(layout('note')).toBe(false)
  })

  it('recupera la barra si se oculta la nota y abre el chat desde la barra', () => {
    const { start, click, computer, win, invoke, overlay, statuses } = ctx
    start()
    computer.isPlanApproved.mockReturnValue(true)
    click('raiz')
    expect(invoke('computer:chatLayout', { layout: 'note', sessionId: 'raiz', height: 314 })).toBe(true)
    vi.spyOn(win, 'isVisible').mockReturnValueOnce(false)
    win.emit('hide')
    expect(overlay.setNoteDisplay).toHaveBeenLastCalledWith(undefined)
    win.emit('show')
    expect(overlay.setNoteDisplay).toHaveBeenLastCalledWith(12)
    invoke('computer:showMainWindow', undefined)
    expect(statuses().at(-1)).toEqual({ state: 'active', sessionId: 'raiz', expand: true })
    expect(win.getBounds().height).toBe(1080)
  })

  it('retira la nota al revocar el plan del turno que está actuando', () => {
    const { start, click, computer, win, invoke, original, statuses } = ctx
    start()
    computer.isPlanApproved.mockReturnValue(true)
    click('raiz')
    expect(invoke('computer:chatLayout', { layout: 'note', sessionId: 'raiz', height: 314 })).toBe(true)
    computer.emit('planState', { sessionId: 'otra', approved: false })
    expect(win.getBounds().height).toBe(314)
    computer.emit('planState', { sessionId: 'raiz', approved: false })
    expect(win.getBounds()).toEqual(original)
    expect(statuses().at(-1)).toEqual({ state: 'idle' })
    expect(invoke('computer:chatLayout', { layout: 'check', sessionId: 'raiz' })).toBe(false)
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
    const { prompt, scoped, targets, start, computer, click, statuses } = ctx
    start('aislada', ['aislada'], true)
    prompt('aislada')
    click('aislada')
    expect(targets()).toEqual([])
    scoped.add('aislada')
    prompt('otra')
    computer.emit('foreground', { sessionId: 'aislada' })
    expect(targets()).toEqual([{ mode: 'tasks', id: 'aislada' }])
    expect(statuses()).toEqual([{ state: 'waiting', sessionId: 'aislada' }])
    prompt('aislada', false)
    click('aislada')
    expect(statuses().at(-1)).toEqual({ state: 'active', sessionId: 'aislada' })
  })

  it('ignora el plan de otra tarea y las capturas automáticas y no hereda el control al cambiar de sesión', () => {
    const { start, computer, click, win, overlay, prompt, targets } = ctx
    start()
    computer.isPlanApproved.mockImplementation((id) => id === 'otra')
    click()
    expect(win.isAlwaysOnTop()).toBe(false)
    computer.isPlanApproved.mockImplementation((id) => id === 'raiz')
    computer.emit('action', { tool: 'screenshot', auto: true, at: 1 }, 12)
    expect(overlay.setSession).not.toHaveBeenCalled()
    expect(win.isAlwaysOnTop()).toBe(false)
    click()
    expect(overlay.setSession).toHaveBeenCalledWith(true, 'Informe', 12)
    expect(win.isAlwaysOnTop()).toBe(true)
    start('siguiente')
    click()
    expect(win.isAlwaysOnTop()).toBe(false)
    prompt('raiz')
    prompt()
    expect(targets()).toEqual([
      { mode: 'tasks', id: 'raiz' },
      { mode: 'tasks', id: 'siguiente' }
    ])
  })

  it('deja el chat visible si la tarea solo está trabajando en segundo plano', () => {
    const { start, computer, click, win } = ctx
    computer.isPlanApproved.mockReturnValue(true)
    computer.isForeground.mockReturnValue(false)
    start()
    click()
    expect(win.isAlwaysOnTop()).toBe(false)
    computer.isForeground.mockReturnValue(true)
    click()
    expect(win.isAlwaysOnTop()).toBe(true)
  })

  it.each(['win32', 'darwin'])('protege la ventana solo durante la lectura del escritorio en Windows (%s)', (platform) => {
    const { start, click, computer, win } = ctx
    const original = process.platform
    try {
      Object.defineProperty(process, 'platform', { value: platform })
      computer.ownConsent = platform === 'win32'
      computer.isPlanApproved.mockReturnValue(true)
      start()
      click('raiz')
      expect(win.isAlwaysOnTop()).toBe(true)
      expect(win.setContentProtection).not.toHaveBeenCalled()
      computer.emit('action', { tool: 'screenshot', phase: 'start', at: 7 }, 12, 'raiz')
      expect(win.setContentProtection.mock.calls).toEqual(platform === 'win32' ? [[true]] : [])
      computer.emit('action', { tool: 'screenshot', phase: 'end', at: 8 }, 12, 'raiz')
      expect(win.setContentProtection.mock.calls).toEqual(platform === 'win32' ? [[true], [false]] : [])
    } finally {
      Object.defineProperty(process, 'platform', { value: original })
    }
  })

  it('envía al chat el monitor de captura y convierte los puntos de Windows sin alterar los eventos públicos', () => {
    const action = vi.spyOn(ControlChatWindow.prototype, 'action')
    const { start, computer, click, send, overlay } = ctx
    computer.ownConsent = true
    computer.isPlanApproved.mockReturnValue(true)
    start()
    click()
    expect(action).toHaveBeenCalledWith({ x: 20, y: 40 }, undefined, false, 'raiz', undefined)
    expect(overlay.handleAction).toHaveBeenCalledWith(expect.objectContaining({ tool: 'click' }), 12)
    computer.emit('preparePoint', { x: 100, y: 200 }, 'raiz', { x: 40, y: 80 })
    expect(action).toHaveBeenLastCalledWith({ x: 50, y: 100 }, undefined, false, 'raiz', { x: 20, y: 40 })
    const shot = { tool: 'screenshot', phase: 'end', at: 7 }
    computer.emit('action', shot, 12)
    expect(action).toHaveBeenLastCalledWith(undefined, 12, true, 'raiz', undefined)
    expect(send).toHaveBeenLastCalledWith('computer:action', shot)
    const capture = { tool: 'screenshot', phase: 'start', at: 8 }
    computer.emit('action', capture, 23)
    expect(overlay.handleAction).toHaveBeenLastCalledWith(capture, 23)
  })

  it('prepara el punto en DIP antes del clic, sin simular una acción ni activar la píldora', () => {
    const { computer, start, win, overlay, send, statuses, targets, invoke, original } = ctx
    computer.ownConsent = true
    computer.isPlanApproved.mockReturnValue(true)
    start()
    computer.emit('preparePoint', { x: 3600, y: 300 }, 'otra')
    expect(win.getBounds()).toEqual(original)
    computer.emit('preparePoint', { x: 3600, y: 300 }, 'raiz')
    expect(win.getBounds().x).toBe(0)
    expect(targets()).toEqual([{ mode: 'tasks', id: 'raiz' }])
    expect(overlay.handleAction).not.toHaveBeenCalled()
    expect(overlay.setSession).not.toHaveBeenCalled()
    expect(statuses()).toEqual([])
    expect(send).not.toHaveBeenCalled()
    invoke('computer:session', { active: false })
    expect(win.getBounds()).toEqual(original)
  })

  it('sigue al autor real entre dos tareas ocupadas y omite acciones ambiguas o tardías', () => {
    const { start, click, computer, invoke, overlay, targets, statuses } = ctx
    computer.isPlanApproved.mockReturnValue(true)
    start('primera', ['primera', 'segunda'])
    click()
    click('ajena')
    expect(targets()).toEqual([])
    click('segunda')
    expect(overlay.setSession).toHaveBeenLastCalledWith(true, undefined, 12)
    expect(statuses()).toEqual([{ state: 'active', sessionId: 'segunda' }])
    invoke('computer:showMainWindow', undefined)
    expect(targets().at(-1)).toEqual({ mode: 'tasks', id: 'segunda' })
    click('primera')
    computer.emit('action', { tool: 'screenshot', phase: 'end', at: 12 }, 12, 'segunda')
    expect(targets().at(-1)).toEqual({ mode: 'tasks', id: 'primera' })
    expect(statuses().at(-1)).toEqual({ state: 'active', sessionId: 'primera' })
    start('segunda')
    click('primera')
    expect(statuses().at(-1)).toEqual({ state: 'idle' })
    click('segunda')
    expect(statuses().at(-1)).toEqual({ state: 'active', sessionId: 'segunda' })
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

  it.each(['click', 'action'])('revisar la notificación anterior (%s) recupera su tarjeta y la siguiente sigue pendiente', (event) => {
    const { start, computer, send, overlay, invoke, targets, statuses } = ctx
    start('primera', ['primera', 'segunda'])
    const first = access('1', 'primera')
    const second = access('2', 'segunda')
    computer.emit('requestAccess', first)
    computer.emit('requestAccess', second)
    notices[0]!.emit(event)
    expect(targets().at(-1)).toEqual({ mode: 'tasks', id: 'primera' })
    expect(send).toHaveBeenLastCalledWith('computer:accessRequest', first)
    expect(statuses().at(-1)).toEqual({ state: 'waiting', sessionId: 'primera' })
    expect(overlay.showAccessRequest).toHaveBeenLastCalledWith(expect.objectContaining({ id: '1' }), true)
    invoke('computer:showMainWindow', undefined)
    expect(targets().at(-1)).toEqual({ mode: 'tasks', id: 'primera' })
    computer.emit('requestAccessResolved', { id: '1' })
    expect(send).toHaveBeenLastCalledWith('computer:accessRequest', second)
    expect(targets().at(-1)).toEqual({ mode: 'tasks', id: 'segunda' })
    const count = targets().length
    notices[0]!.emit(event)
    expect(targets()).toHaveLength(count)
  })

  it('Ver chat enfoca la tarea en curso y el panel acoplado se aparta del siguiente clic', () => {
    const { start, computer, click, win, invoke, targets, statuses, original } = ctx
    computer.isPlanApproved.mockReturnValue(true)
    start()
    click()
    expect(win.minimize).not.toHaveBeenCalled()
    expect(win.getBounds()).toEqual({ x: 1500, y: 0, width: 420, height: 1080 })
    invoke('computer:showMainWindow', undefined)
    expect(win.focus).toHaveBeenCalledOnce()
    expect(targets().at(-1)).toEqual({ mode: 'tasks', id: 'raiz' })
    computer.emit('action', { tool: 'click', x: 1700, y: 500, phase: 'start', at: 43 })
    expect(win.getBounds().x).toBe(0)
    expect(statuses()).toEqual([{ state: 'active', sessionId: 'raiz' }])
    invoke('computer:session', { active: false })
    expect(win.getBounds()).toEqual(original)
    expect(win.getMinimumSize()).toEqual([700, 450])
    expect(win.isAlwaysOnTop()).toBe(false)
    expect(statuses().at(-1)).toEqual({ state: 'idle' })
  })

  it('la barra sigue la espera del chat incluso al intercalar una tarjeta de acceso', () => {
    const { start, computer, click, prompt, overlay } = ctx
    computer.isPlanApproved.mockReturnValue(true)
    start()
    click()
    prompt('raiz')
    expect(overlay.setPromptWaiting).toHaveBeenLastCalledWith(true)
    computer.emit('requestAccess', access('1', 'raiz'))
    expect(overlay.setPromptWaiting).toHaveBeenLastCalledWith(false)
    computer.emit('requestAccessResolved', { id: '1' })
    expect(overlay.setPromptWaiting).toHaveBeenLastCalledWith(true)
    prompt('raiz', false)
    expect(overlay.setPromptWaiting).toHaveBeenLastCalledWith(false)
    expect(overlay.setSession).toHaveBeenCalledOnce()
  })

  it('tras Detener ignora acciones tardías y acepta acciones de una nueva sesión al reanudar', () => {
    const { start, computer, click, overlay } = ctx
    computer.isPlanApproved.mockReturnValue(true)
    start()
    click()
    computer.isStopped.mockReturnValue(true)
    computer.emit('stopped', { at: 43 })
    click()
    computer.emit('action', { tool: 'click', phase: 'end', at: 44 })
    expect(overlay.handleAction).toHaveBeenCalledOnce()
    computer.isStopped.mockReturnValue(false)
    start('siguiente')
    click('siguiente')
    expect(overlay.handleAction).toHaveBeenCalledTimes(2)
  })

  it('resolver la tarjeta anterior no cierra la vigente ni oculta una pregunta aún sin responder', () => {
    const { start, computer, overlay, prompt, click, statuses } = ctx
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
    expect(statuses()).toEqual([{ state: 'waiting', sessionId: 'raiz' }])
    prompt('raiz', false)
    click()
    expect(statuses().at(-1)).toEqual({ state: 'active', sessionId: 'raiz' })
  })

  it('no mezcla una pregunta con los permisos de otra tarea y recupera cada conversación en orden', () => {
    const { start, computer, click, prompt, targets, statuses, invoke } = ctx
    computer.isPlanApproved.mockReturnValue(true)
    start('primera', ['primera', 'segunda'])
    click('primera')
    computer.emit('requestAccess', access('1', 'segunda'))
    prompt('primera')
    invoke('computer:showMainWindow', undefined)
    expect(targets().at(-1)).toEqual({ mode: 'tasks', id: 'segunda' })
    computer.emit('requestAccessResolved', { id: '1' })
    expect(targets().at(-1)).toEqual({ mode: 'tasks', id: 'primera' })
    prompt('primera', false)
    expect(statuses()).toEqual([
      { state: 'active', sessionId: 'primera' },
      { state: 'waiting', sessionId: 'segunda' },
      { state: 'waiting', sessionId: 'primera' },
      { state: 'active', sessionId: 'primera' }
    ])
  })

  it.each(['error', 'stopped'])('ignora %s de otra carpeta o del otro modo de la misma carpeta', (reason) => {
    const { start, computer, click, tasks, overlay, win, prompt, statuses } = ctx
    computer.isPlanApproved.mockReturnValue(true)
    start()
    click()
    tasks.emit('server', { folder: '/otra', fullAccess: true, state: reason })
    tasks.emit('server', { folder: '/actual', fullAccess: false, state: reason })
    expect(overlay.serverGone).not.toHaveBeenCalled()
    expect(win.isAlwaysOnTop()).toBe(true)
    prompt('raiz')
    expect(statuses().at(-1)).toEqual({ state: 'waiting', sessionId: 'raiz' })
  })

  it('el cierre del servidor aislado solo retira sus tarjetas y evita reengancharse a ellas al reiniciar', () => {
    const { start, computer, tasks, send, targets, statuses } = ctx
    start('aislada', ['aislada'], true)
    const other = access('1', 'otra')
    computer.emit('requestAccess', other)
    computer.emit('requestAccess', access('2', 'aislada'))
    computer.emit('requestAccess', access('3', 'aislada'))
    tasks.emit('server', { folder: '/actual', fullAccess: true, state: 'error' })
    expect(computer.cancelPendingAccess).not.toHaveBeenCalled()
    tasks.emit('server', { folder: '/actual', fullAccess: false, state: 'error' })
    expect(computer.cancelPendingAccess).toHaveBeenCalledExactlyOnceWith('aislada')
    expect(send).toHaveBeenLastCalledWith('computer:accessRequest', other)
    expect(targets().at(-1)).toEqual({ mode: 'tasks', id: 'otra' })
    expect(statuses().at(-1)).toEqual({ state: 'waiting', sessionId: 'otra' })
    const count = targets().length
    notices[1]!.emit('click')
    notices[2]!.emit('click')
    expect(targets()).toHaveLength(count)
  })

  it('al cerrar el servidor cancela también los permisos de sus tareas que todavía preparan los iconos', () => {
    const { start, computer, tasks } = ctx
    start('primera', ['primera', 'segunda'])
    tasks.emit('server', { folder: '/actual', fullAccess: true, state: 'stopped' })
    expect(computer.cancelPendingAccess.mock.calls).toEqual([['primera'], ['segunda']])
  })

  it('Detener no vuelve a abrir tarjetas al cancelar varias en un orden distinto al de la revisión', () => {
    const { start, computer, targets, statuses } = ctx
    start('primera', ['primera', 'segunda'])
    computer.emit('requestAccess', access('1', 'primera'))
    computer.emit('requestAccess', access('2', 'segunda'))
    notices[0]!.emit('click')
    const count = targets().length
    computer.isStopped.mockReturnValue(true)
    computer.emit('requestAccessResolved', { id: '1' })
    computer.emit('requestAccessResolved', { id: '2' })
    computer.emit('stopped', { at: 43 })
    expect(targets()).toHaveLength(count)
    expect(statuses().at(-1)).toEqual({ state: 'idle' })
  })

  it('una tarjeta sin identificador de tarea no se atribuye al primer chat ocupado', () => {
    const { start, computer, targets, invoke, statuses } = ctx
    start('primera', ['primera', 'segunda'])
    computer.emit('requestAccess', { id: 'sin-origen', apps: [] })
    invoke('computer:showMainWindow', undefined)
    notices[0]!.emit('click')
    expect(targets()).toEqual([])
    expect(statuses()).toEqual([{ state: 'waiting' }])
  })

  it.each(['detener', 'error', 'stopped'])('restaura el chat y descarta acciones y avisos tardíos tras %s', (reason) => {
    const { start, computer, tasks, click, win, prompt, targets, statuses, original } = ctx
    computer.isPlanApproved.mockReturnValue(true)
    start()
    click()
    expect(win.isAlwaysOnTop()).toBe(true)
    computer.emit('requestAccess', access('1', 'raiz'))
    const count = targets().length
    if (reason === 'detener') computer.emit('stopped', { at: 43 })
    else tasks.emit('server', { folder: '/actual', fullAccess: true, state: reason })
    click()
    prompt('raiz')
    notices[0]!.emit('click')
    expect(win.getBounds()).toEqual(original)
    expect(win.isAlwaysOnTop()).toBe(false)
    expect(targets()).toHaveLength(count)
    expect(statuses().at(-1)).toEqual({ state: 'idle' })
  })
})
