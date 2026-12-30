import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindowConstructorOptions, Rectangle } from 'electron'
import { ComputerOverlay } from './overlay'
import { recordProblem } from '../diagnostics/problem-log'

vi.mock('electron', () => ({
  BrowserWindow: vi.fn(function (options: BrowserWindowConstructorOptions) {
    const win = new FakeWindow(options)
    windows.push(win)
    return win
  }),
  screen: {
    getPrimaryDisplay: () => primary,
    getAllDisplays: () => [primary, portrait],
    getDisplayMatching: () => ({ workArea: bounds }),
    getCursorScreenPoint: () => ({ x: 10, y: 10 })
  }
}))
vi.mock('../extras/windows', () => ({
  extrasWindows: new Set(),
  isLangStale: () => false,
  loadLocalizedPage: async () => {},
  preloadPath: (name: string) => `${name}.js`
}))
vi.mock('../ipc/guard', () => ({ registerWindowRole: vi.fn() }))
vi.mock('./service', () => ({ motionDurationMs: () => 0 }))
vi.mock('../diagnostics/problem-log', () => ({ recordProblem: vi.fn() }))

const bounds = { x: 0, y: 0, width: 1280, height: 720 }
const primary = { id: 12, bounds, workArea: bounds, scaleFactor: 1.5 }
const vertical = { x: -1080, y: -160, width: 1080, height: 1920 }
const portrait = { id: 23, bounds: vertical, workArea: { ...vertical, y: -130, height: 1890 }, scaleFactor: 2 }
const windows: FakeWindow[] = []
class FakeWindow extends EventEmitter {
  destroyed = false
  visible = false
  opacity = 1
  bounds = { ...bounds }
  loading = true
  webContents = Object.assign(new EventEmitter(), {
    send: vi.fn(),
    executeJavaScript: vi.fn(async () => 300),
    setWindowOpenHandler: vi.fn(),
    isLoading: () => this.loading
  })
  setAlwaysOnTop = vi.fn()
  setVisibleOnAllWorkspaces = vi.fn()
  setContentProtection = vi.fn()
  setIgnoreMouseEvents = vi.fn()
  constructor(readonly options: BrowserWindowConstructorOptions) {
    super()
  }
  isDestroyed(): boolean {
    return this.destroyed
  }
  destroy(): void {
    this.destroyed = true
  }
  setBounds(value: Rectangle): void {
    this.bounds = value
  }
  getBounds(): Rectangle {
    return this.bounds
  }
  getContentBounds(): Rectangle {
    return this.bounds
  }
  setOpacity(value: number): void {
    this.opacity = value
  }
  getOpacity(): number {
    return this.opacity
  }
  showInactive(): void {
    this.visible = true
  }
  hide(): void {
    this.visible = false
  }
  isVisible(): boolean {
    return this.visible
  }
  isAlwaysOnTop(): boolean {
    return true
  }
}

describe.each(['win32', 'darwin'] as const)('diagnóstico del borde: %s', (platform) => {
  let overlay: ComputerOverlay
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
    windows.length = 0
    vi.mocked(recordProblem).mockClear()
    overlay = new ComputerOverlay()
  })
  afterEach(() => {
    overlay.dispose()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it.each([true, false])('consulta el registro del atajo al abrir la barra (%s)', (registered) => {
    let available = !registered
    overlay = new ComputerOverlay({ shortcutRegistered: () => available })
    available = registered
    overlay.setSession(true, 'Informe')
    const [frame, pill] = windows
    frame.webContents.emit('did-finish-load')
    pill.webContents.emit('did-finish-load')
    expect(pill.webContents.send).toHaveBeenCalledWith('computer:overlay', {
      type: 'show',
      label: 'Informe',
      promptWaiting: false,
      shortcutRegistered: registered
    })
    expect(frame.webContents.send).toHaveBeenCalledWith('computer:overlay', { type: 'show', label: 'Informe' })
  })

  it('mantiene el borde y solo evita duplicar la barra en la pantalla de la nota', () => {
    overlay.handleAction({ tool: 'click', phase: 'start', at: 1 }, primary.id)
    const [frame, pill] = windows
    overlay.setNoteDisplay(primary.id)
    expect(frame.visible).toBe(true)
    expect(pill.visible).toBe(false)
    overlay.handleAction({ tool: 'click', phase: 'start', at: 2 }, portrait.id)
    expect(pill.visible).toBe(true)
    overlay.setNoteDisplay(portrait.id)
    expect(pill.visible).toBe(false)
    overlay.setNoteDisplay()
    expect(pill.visible).toBe(true)
  })

  it('la acción abre el borde, registra geometría real y conserva protección y clics transparentes', () => {
    overlay.handleAction({ tool: 'mouse_move', phase: 'start', at: 0, x: 20, y: 30 })
    const win = windows[0]
    expect(win.options).toMatchObject({ transparent: true, frame: false, resizable: false, focusable: false })
    expect(win.setContentProtection).toHaveBeenCalledWith(true)
    expect(win.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver', 0)
    expect(win.setIgnoreMouseEvents).toHaveBeenCalledWith(true, { forward: true })
    expect(recordProblem).toHaveBeenCalledWith({
      source: 'main',
      level: 'warn',
      message: '[computer:overlay] show:action',
      detail: {
        platform,
        visible: 'true',
        opacity: 1,
        bounds: JSON.stringify(bounds),
        contentBounds: JSON.stringify(bounds),
        displayBounds: JSON.stringify(bounds),
        scaleFactor: 1.5,
        alwaysOnTop: 'true',
        loading: 'true',
        hideOnCapture: 'false'
      }
    })
    // La página puede cargar después de la acción: entrega la cola y deja constancia sin capturar.
    win.loading = false
    win.webContents.emit('did-finish-load')
    expect(win.webContents.send).toHaveBeenCalledWith('computer:overlay', expect.objectContaining({ type: 'show' }))
    expect(recordProblem).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: '[computer:overlay] loaded', detail: expect.objectContaining({ loading: 'false' }) })
    )
    overlay.handleAction({ tool: 'mouse_move', phase: 'end', at: 1 })
    expect(recordProblem).toHaveBeenCalledTimes(2)
  })

  it('sigue el monitor vertical desde la primera captura y calcula la onda con su origen en DIP', () => {
    const windowsDpi = platform === 'win32'
    if (windowsDpi) overlay = new ComputerOverlay({ physicalToDip: ({ x, y }) => ({ x: x / 2, y: y / 2 }) })
    overlay.setSession(true, undefined, portrait.id)
    const [frame, pill] = windows
    expect(frame.getBounds()).toEqual(vertical)
    expect(pill.getBounds()).toMatchObject({ x: -790, y: -126 })
    frame.webContents.emit('did-finish-load')
    const k = windowsDpi ? 2 : 1
    overlay.handleAction({ tool: 'left_click', phase: 'start', at: 1, x: -1050 * k, y: 40 * k }, portrait.id)
    expect(frame.webContents.send).toHaveBeenLastCalledWith(
      'computer:overlay',
      expect.objectContaining({
        action: expect.objectContaining({ x: 30, y: 200 }),
        cursor: { x: 1090, y: 170 }
      })
    )
    overlay.handleAction({ tool: 'key', phase: 'start', at: 2 })
    expect(frame.getBounds()).toEqual(vertical)
    overlay.handleAction({ tool: 'screenshot', phase: 'start', at: 3 }, primary.id)
    expect(frame.getBounds()).toEqual(bounds)
    expect(pill.getBounds()).toMatchObject({ x: 390, y: 4 })
    overlay.handleAction({ tool: 'screenshot', phase: 'end', at: 4 }, portrait.id)
    expect(frame.getBounds()).toEqual(bounds)
  })

  it('respeta la barra arrastrada manualmente y vuelve al principal si el monitor no existe', () => {
    overlay.setSession(true)
    const [frame, pill] = windows
    const moved = { ...pill.getBounds(), x: 220, y: 270 }
    pill.emit('will-move')
    pill.setBounds(moved)
    overlay.handleAction({ tool: 'screenshot', phase: 'start', at: 1 }, portrait.id)
    expect(frame.getBounds()).toEqual(vertical)
    expect(pill.getBounds()).toEqual(moved)
    overlay.handleAction({ tool: 'screenshot', phase: 'start', at: 2 }, 999)
    expect(frame.getBounds()).toEqual(bounds)
    expect(pill.getBounds()).toEqual(moved)
  })

  it('anota la sesión sin su etiqueta y no levanta el borde por una captura automática', () => {
    overlay.handleAction({ tool: 'screenshot', phase: 'start', auto: true, at: 0 })
    expect(windows).toHaveLength(0)
    expect(recordProblem).not.toHaveBeenCalled()
    overlay.setSession(true, 'etiqueta privada')
    expect(recordProblem).toHaveBeenCalledWith(expect.objectContaining({ message: '[computer:overlay] show:session' }))
    expect(JSON.stringify(vi.mocked(recordProblem).mock.calls)).not.toContain('etiqueta privada')
  })

  it('el permiso en el chat no inicia el control y al cerrarlo no anuncia control sin actividad', () => {
    const request = { id: 'req', apps: [], plan: ['Crear un archivo'] }
    overlay.showAccessRequest(request, false)
    expect(windows).toHaveLength(0)
    overlay.setRequestFloating(true)
    const [frame, pill] = windows
    expect(pill.isVisible()).toBe(true)
    pill.webContents.emit('did-finish-load')
    expect(pill.webContents.send).toHaveBeenLastCalledWith('computer:overlay', { type: 'waiting', request, collapsed: false })
    overlay.clearAccessRequest()
    expect(frame.isVisible()).toBe(false)
    expect(pill.isVisible()).toBe(false)
    pill.webContents.send.mockClear()
    overlay.handleAction({ tool: 'mouse_move', phase: 'start', at: 0 })
    expect(pill.isVisible()).toBe(true)
    expect(pill.webContents.send).toHaveBeenCalledWith('computer:overlay', expect.objectContaining({ type: 'show' }))
  })

  it('una pregunta no abre ventanas y mantiene en pausa la barra hasta recibir respuesta', () => {
    overlay.setPromptWaiting(true)
    expect(windows).toHaveLength(0)
    overlay.setSession(true, 'Informe')
    const [frame, pill] = windows
    frame.webContents.emit('did-finish-load')
    pill.webContents.emit('did-finish-load')
    expect(pill.webContents.send).toHaveBeenLastCalledWith('computer:overlay', {
      type: 'show',
      label: 'Informe',
      promptWaiting: true,
      shortcutRegistered: false
    })
    overlay.setPromptWaiting(false)
    expect(pill.webContents.send).toHaveBeenLastCalledWith('computer:overlay', { type: 'promptWaiting', waiting: false })
    overlay.setPromptWaiting(true)
    expect(pill.webContents.send).toHaveBeenLastCalledWith('computer:overlay', { type: 'promptWaiting', waiting: true })
    vi.advanceTimersByTime(11 * 60_000)
    expect(pill.isVisible()).toBe(true)
    expect(frame.webContents.send).toHaveBeenCalledOnce()
    overlay.setPromptWaiting(false)
    vi.advanceTimersByTime(11 * 60_000)
    expect(pill.isVisible()).toBe(false)
  })

  it('un final tardío no reabre la barra durante ni después del cierre', () => {
    overlay.setSession(true)
    const [frame, pill] = windows
    pill.webContents.emit('did-finish-load')
    overlay.stopped()
    overlay.handleAction({ tool: 'mouse_move', phase: 'end', at: 10 })
    expect(pill.webContents.send).toHaveBeenLastCalledWith('computer:overlay', { type: 'stopped' })
    vi.advanceTimersByTime(2100)
    overlay.handleAction({ tool: 'mouse_move', phase: 'end', at: 2200 })
    expect(pill.isVisible()).toBe(false)
    expect(frame.isVisible()).toBe(false)
  })

  it('una solicitud que llega mientras se desvanece el control permanece visible', () => {
    overlay.setSession(true)
    const [frame, pill] = windows
    frame.webContents.emit('did-finish-load')
    pill.webContents.emit('did-finish-load')
    overlay.setSession(false)
    vi.advanceTimersByTime(950)
    expect(frame.webContents.send).toHaveBeenLastCalledWith('computer:overlay', { type: 'hide' })
    frame.webContents.send.mockClear()
    overlay.handleAction({ tool: 'screenshot', auto: true, phase: 'end', at: 950 })
    expect(frame.webContents.send).not.toHaveBeenCalled()
    const request = { id: 'otra', apps: [] }
    overlay.showAccessRequest(request)
    vi.advanceTimersByTime(1000)
    expect(frame.webContents.send).toHaveBeenCalledWith('computer:overlay', expect.objectContaining({ type: 'show' }))
    expect(pill.webContents.send).toHaveBeenLastCalledWith('computer:overlay', { type: 'waiting', request, collapsed: false })
    expect(pill.isVisible()).toBe(true)
  })

  it('plegar un permiso mantiene la señal de espera hasta la resolución y respeta la altura compacta', async () => {
    const request = { id: 'req', apps: [] }
    overlay.setSession(true)
    const [frame, pill] = windows
    frame.webContents.emit('did-finish-load')
    pill.webContents.emit('did-finish-load')
    const compact = pill.getBounds()
    overlay.showAccessRequest(request, false)
    expect(frame.webContents.send).toHaveBeenLastCalledWith('computer:overlay', { type: 'waiting', request })
    expect(pill.webContents.send).toHaveBeenLastCalledWith('computer:overlay', { type: 'waiting', request, collapsed: true })
    expect(pill.getBounds()).toEqual(compact)
    overlay.setRequestFloating(true)
    await vi.advanceTimersByTimeAsync(120)
    expect(pill.getBounds()).toEqual({ ...compact, height: 324 })
    // La segunda medición puede volver cuando la tarjeta ya esté plegada.
    vi.advanceTimersByTime(380)
    overlay.setRequestFloating(false)
    await Promise.resolve()
    expect(pill.getBounds()).toEqual(compact)
    expect(pill.webContents.send).toHaveBeenLastCalledWith('computer:overlay', { type: 'waiting', request, collapsed: true })
    overlay.handleAction({ tool: 'screenshot', auto: true, phase: 'end', at: 1000 })
    vi.advanceTimersByTime(11 * 60_000)
    expect(pill.isVisible()).toBe(true)
    overlay.clearAccessRequest()
    expect(pill.webContents.send).toHaveBeenLastCalledWith('computer:overlay', { type: 'waitingCleared' })
    expect(pill.isVisible()).toBe(true)
  })

  it.each(['action', 'session'] as const)('registra el primer %s tras un permiso flotante, sin repetir por cada movimiento', (trigger) => {
    overlay.showAccessRequest({ id: 'req', apps: [], plan: ['paso privado'] }, true)
    expect(recordProblem).toHaveBeenCalledWith(expect.objectContaining({ message: '[computer:overlay] show:permission' }))
    overlay.handleAction({ tool: 'screenshot', phase: 'start', auto: true, at: 0 })
    expect(recordProblem).toHaveBeenCalledTimes(1)
    if (trigger === 'session') overlay.setSession(true, 'etiqueta privada')
    overlay.handleAction({ tool: 'mouse_move', phase: 'start', at: 1 })
    overlay.handleAction({ tool: 'mouse_move', phase: 'end', at: 2 })
    overlay.handleAction({ tool: 'mouse_move', phase: 'start', at: 3 })
    expect(recordProblem).toHaveBeenCalledTimes(2)
    expect(recordProblem).toHaveBeenLastCalledWith(expect.objectContaining({ message: `[computer:overlay] control:${trigger}` }))
    expect(JSON.stringify(vi.mocked(recordProblem).mock.calls)).not.toContain('privad')
    // Otra sesión puede empezar antes de terminar el desvanecimiento: debe quedar diagnosticada.
    overlay.setSession(false)
    overlay.setSession(true)
    expect(recordProblem).toHaveBeenCalledTimes(3)
    expect(recordProblem).toHaveBeenLastCalledWith(expect.objectContaining({ message: '[computer:overlay] control:session' }))
  })

  it('un error al leer el estado para diagnóstico no interrumpe la acción', () => {
    overlay.setSession(true)
    overlay.serverGone()
    vi.advanceTimersByTime(400)
    const getContentBounds = vi.spyOn(windows[0], 'getContentBounds').mockImplementation(() => {
      throw new Error('ventana cerrándose')
    })
    expect(() => overlay.handleAction({ tool: 'mouse_move', phase: 'start', at: 400 })).not.toThrow()
    expect(getContentBounds).toHaveBeenCalledOnce()
  })
})
