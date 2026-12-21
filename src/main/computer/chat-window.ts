import type { BrowserWindow, Display, Point, Rectangle } from 'electron'

/** Solo la geometría del escritorio. Todas las coordenadas que entran aquí son DIP. */
type Monitor = Pick<Display, 'id' | 'workArea' | 'bounds'>
export interface ChatDesktop {
  getAllDisplays(): Monitor[]
  getPrimaryDisplay(): Monitor
  getDisplayNearestPoint(point: Point): Monitor
  getDisplayMatching(rect: Rectangle): Monitor
}

function fits(r: Rectangle, area: Rectangle): boolean {
  return r.x >= area.x && r.y >= area.y && r.x + r.width <= area.x + area.width && r.y + r.height <= area.y + area.height
}

function centered(r: Rectangle, area: Rectangle): Rectangle {
  const width = Math.min(r.width, area.width)
  const height = Math.min(r.height, area.height)
  return { x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2), width, height }
}

function same(a: Rectangle, b: Rectangle): boolean {
  return Math.abs(a.x - b.x) <= 2 && Math.abs(a.y - b.y) <= 2 && Math.abs(a.width - b.width) <= 2 && Math.abs(a.height - b.height) <= 2
}

interface Placement {
  win: BrowserWindow
  original: Rectangle
  placed: Rectangle
  maximized: boolean
}

/**
 * Aparta solo la ventana principal. Las solicitudes se identifican individualmente para
 * que responder a una no tape las demás. Una acción nueva reanuda el control, nunca
 * el mero cierre de una tarjeta (puede haber otra en camino).
 */
export class ControlChatWindow {
  private target?: number
  private moved?: Placement
  private minimized?: BrowserWindow
  private working = false
  private manual = false
  private readonly waiting = new Map<string, string | undefined>()

  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly desktop: ChatDesktop,
    private readonly openTask: (win: BrowserWindow, sessionId: string) => void
  ) {}

  private window(): BrowserWindow | null {
    const win = this.getWindow()
    return win && !win.isDestroyed() ? win : null
  }

  /** La ubicación de un clic o el monitor real de la captura prevalecen sobre el primario. */
  action(point?: Point, displayId?: number, automatic = false, sessionId?: string): void {
    if (automatic && !this.working) return
    const id = point ? this.desktop.getDisplayNearestPoint(point).id : displayId
    const changed = id !== undefined && id !== this.target
    if (id !== undefined) this.target = id
    if (this.working && !changed) return
    const first = !this.working
    this.working = true
    if (this.waiting.size || this.manual) return
    this.arrange(first ? sessionId : undefined)
  }

  readonly displaysChanged = (): void => {
    if (this.working && !this.waiting.size && !this.manual) this.arrange()
  }

  private arrange(sessionId?: string): void {
    const win = this.window()
    if (!win || (win.isMinimized() && this.minimized !== win)) return
    const displays = this.desktop.getAllDisplays()
    const target = displays.find((d) => d.id === this.target) ?? this.desktop.getPrimaryDisplay()
    this.target = target.id
    const bounds = win.getBounds()
    const current = this.desktop.getDisplayMatching(bounds)
    if (this.moved && (this.moved.win !== win || (!win.isMinimized() && !same(bounds, this.moved.placed)))) {
      // El usuario recolocó la ventana. No deshacer su decisión al terminar la sesión.
      this.moved = undefined
    }
    const [minW, minH] = win.getMinimumSize()
    const free = displays.filter((d) => d.id !== target.id && d.workArea.width >= minW && d.workArea.height >= minH)
    const other = free.find((d) => d.id === current.id) ?? free[0]
    if (other && (!win.isFullScreen() || other.id === current.id)) {
      this.restoreMinimized()
      if (!win.isFullScreen() && !fits(bounds, other.workArea)) {
        const home = this.moved ?? { win, original: win.getNormalBounds(), maximized: win.isMaximized(), placed: bounds }
        if (win.isMaximized()) win.unmaximize()
        win.setBounds(centered(home.original, other.workArea), false)
        this.moved = { ...home, placed: win.getBounds() }
      }
      if (sessionId) this.openTask(win, sessionId)
      if (!win.isFocused()) win.showInactive()
      return
    }
    if (!win.isMinimized() && win.isVisible()) {
      this.minimized = win
      win.minimize()
    }
  }

  private restoreMinimized(): void {
    const win = this.minimized
    this.minimized = undefined
    if (win && !win.isDestroyed() && win.isMinimized()) win.restore()
  }

  prompt(key: string, sessionId?: string): void {
    this.waiting.set(key, sessionId)
    this.reveal(sessionId, false)
  }

  answered(key: string): void {
    if (!this.waiting.delete(key) || this.waiting.size) return
    // Si vuelve a actuar, reevalúa la pantalla. Si termina, el chat sigue a la vista.
    this.working = false
  }

  open(sessionId?: string): void {
    this.manual = true
    this.reveal(sessionId ?? Array.from(this.waiting.values()).at(-1), true)
  }

  private reveal(sessionId: string | undefined, focus: boolean): void {
    const win = this.window()
    if (!win) return
    this.minimized = undefined
    if (win.isMinimized()) win.restore()
    if (focus) {
      win.show()
      win.focus()
    } else if (!win.isFocused()) {
      // Mostrar la pregunta sin entregar al chat las teclas dirigidas a la otra app.
      win.showInactive()
      win.moveTop()
    }
    if (sessionId) this.openTask(win, sessionId)
  }

  finish(): void {
    this.waiting.clear()
    this.working = false
    this.manual = false
    this.target = undefined
    this.restoreMinimized()
    const moved = this.moved
    this.moved = undefined
    if (!moved) return
    const { win, original, placed, maximized } = moved
    if (win.isDestroyed() || win.isFullScreen() || win.isMinimized() || !same(win.getBounds(), placed)) return
    const home = this.desktop.getDisplayMatching(original).workArea
    win.setBounds(fits(original, home) ? original : centered(original, home), false)
    if (maximized) win.maximize()
  }
}
