import type { BrowserWindow, Display, Point, Rectangle } from 'electron'

/** Solo la geometría del escritorio. Todas las coordenadas que entran aquí son DIP. */
type Monitor = Pick<Display, 'id' | 'workArea' | 'bounds'>
export interface ChatDesktop {
  getAllDisplays(): Monitor[]
  getPrimaryDisplay(): Monitor
  getDisplayNearestPoint(point: Point): Monitor
  getDisplayMatching(rect: Rectangle): Monitor
}

const PANEL_WIDTH = 420
const PANEL_MIN = 400
const NOTE_WIDTH = 352
const NOTE_MIN_HEIGHT = 245
const NOTE_MAX_HEIGHT = 440
const NOTE_GAP = 12

function fits(r: Rectangle, area: Rectangle): boolean {
  return r.x >= area.x && r.y >= area.y && r.x + r.width <= area.x + area.width && r.y + r.height <= area.y + area.height
}

function covers(r: Rectangle, point: Point): boolean {
  return point.x >= r.x && point.y >= r.y && point.x < r.x + r.width && point.y < r.y + r.height
}

function centered(r: Rectangle, area: Rectangle): Rectangle {
  const width = Math.min(r.width, area.width)
  const height = Math.min(r.height, area.height)
  return { x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2), width, height }
}

function same(a: Rectangle, b: Rectangle): boolean {
  return Math.abs(a.x - b.x) <= 2 && Math.abs(a.y - b.y) <= 2 && Math.abs(a.width - b.width) <= 2 && Math.abs(a.height - b.height) <= 2
}

interface ActionPoints {
  point?: Point
  from?: Point
}

function obstructs(bounds: Rectangle, { point, from }: ActionPoints): boolean {
  return !!((point && covers(bounds, point)) || (from && covers(bounds, from)))
}

function fitsNote(area: Rectangle): boolean {
  return area.width >= NOTE_WIDTH + 2 * NOTE_GAP && area.height >= NOTE_MIN_HEIGHT + 2 * NOTE_GAP
}

function panel(area: Rectangle, left: boolean, noteHeight?: number): Rectangle {
  if (noteHeight !== undefined) {
    const x = left ? area.x + NOTE_GAP : area.x + area.width - NOTE_WIDTH - NOTE_GAP
    return { x, y: area.y + NOTE_GAP, width: NOTE_WIDTH, height: Math.min(noteHeight, area.height - 2 * NOTE_GAP) }
  }
  const width = Math.min(area.width, Math.max(PANEL_MIN, Math.min(PANEL_WIDTH, Math.floor(area.width / 2))))
  return { x: left ? area.x : area.x + area.width - width, y: area.y, width, height: area.height }
}

interface Placement {
  win: BrowserWindow
  original: Rectangle
  placed: Rectangle
  maximized: boolean
  minWidth: number
  minHeight: number
  onTop: boolean
  docked: boolean
  note: boolean
}

function manualAdjustment(bounds: Rectangle, home: Placement): boolean {
  // Arrastrar la nota no debe sustituir el tamaño normal de la ventana al terminar.
  return !same(bounds, home.placed) && (!home.note || (bounds.width >= home.minWidth && bounds.height >= home.minHeight))
}

function normalBounds(bounds: Rectangle, home: Placement): Rectangle {
  return { ...bounds, width: Math.max(home.minWidth, bounds.width), height: Math.max(home.minHeight, bounds.height) }
}

/**
 * La nota flota en una esquina y el chat en un lateral. Si hay un monitor libre
 * ambos lo prefieren y el chat puede recuperar allí su tamaño normal.
 */
export class ControlChatWindow {
  private target?: number
  private moved?: Placement
  private minimized?: BrowserWindow
  private working = false
  private protection?: { win: BrowserWindow; timer: ReturnType<typeof setTimeout> }
  private activeSessionId?: string
  private reopenTask = false
  private noteHeight?: number
  private avoid: ActionPoints = {}
  private readonly waiting = new Map<string, string | undefined>()

  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly desktop: ChatDesktop,
    private readonly openTask: (win: BrowserWindow, sessionId: string) => void
  ) {}

  get hasPending(): boolean {
    return this.waiting.size > 0
  }

  get pendingSessionId(): string | undefined {
    return Array.from(this.waiting.values()).at(-1)
  }

  /** El modo efectivo puede diferir del pedido si no hay espacio para la nota. */
  get isNote(): boolean {
    if (!this.moved?.note) return false
    const { win } = this.moved
    return this.window() === win && !win.isMinimized() && !win.isFullScreen() && !win.isMaximized()
  }

  setLayout(layout: 'note' | 'chat' | 'flip', height?: number): boolean {
    const win = this.window()
    if (!this.activeSessionId || this.hasPending || !win || win.isFullScreen() || (win.isMinimized() && this.minimized !== win))
      return false
    if (layout === 'flip' && !this.moved?.docked) return false
    if (layout === 'note') {
      const wanted = height !== undefined && Number.isFinite(height) ? Math.ceil(height) : (this.noteHeight ?? 300)
      this.noteHeight = Math.min(NOTE_MAX_HEIGHT, Math.max(NOTE_MIN_HEIGHT, wanted))
    } else if (layout === 'chat') this.noteHeight = undefined
    // Un ajuste de altura del renderer puede llegar entre preparar el punto y ejecutar el clic.
    const before = win.getBounds()
    this.arrange(win, this.avoid, { flip: layout === 'flip' })
    if (win.isMinimized()) return false
    if (layout === 'flip') return before.x !== win.getBounds().x
    return this.isNote === (layout === 'note')
  }

  private window(): BrowserWindow | null {
    const win = this.getWindow()
    return win && !win.isDestroyed() ? win : null
  }

  /** La ubicación de un clic o el monitor real de la captura prevalecen sobre el primario. */
  action(point?: Point, displayId?: number, automatic = false, sessionId?: string, from?: Point): void {
    if (automatic && (!this.working || this.reopenTask || sessionId !== this.activeSessionId)) return
    const win = this.window()
    if (!win || (win.isMinimized() && this.minimized !== win)) return
    const id = point ? this.desktop.getDisplayNearestPoint(point).id : displayId
    const changed = id !== undefined && id !== this.target
    const first = !this.working || this.reopenTask || sessionId !== this.activeSessionId
    if (id !== undefined) this.target = id
    // Al soltar un arrastre entre pantallas vuelve a estar libre la de origen.
    const drag = from || this.avoid.from
    this.avoid = automatic ? {} : { point, from }
    if (!first && !changed && !drag && !this.minimized && !win.isFullScreen() && !obstructs(win.getBounds(), { point })) return
    this.working = true
    this.reopenTask = false
    if (this.activeSessionId !== sessionId) this.noteHeight = undefined
    if (!automatic) this.activeSessionId = sessionId
    this.arrange(win, { point, from })
    if (win.isMinimized()) return
    if (first && sessionId && !this.hasPending) this.openTask(win, sessionId)
    if (!win.isFocused()) win.showInactive()
  }

  readonly displaysChanged = (): void => {
    const win = this.window()
    if (!win || (!this.working && !this.hasPending) || (win.isMinimized() && this.minimized !== win)) return
    this.arrange(win, this.avoid, { displaysChanged: true })
  }

  private arrange(win: BrowserWindow, points: ActionPoints, { displaysChanged = false, flip = false, reveal = false } = {}): void {
    const displays = this.desktop.getAllDisplays()
    const target = displays.find((d) => d.id === this.target) ?? this.desktop.getPrimaryDisplay()
    this.target = target.id
    const bounds = win.getBounds()
    const current = this.desktop.getDisplayMatching(bounds)
    const previous = this.moved?.win === win ? this.moved : undefined
    const [minWidth, minHeight] = win.getMinimumSize()
    const requiredHeight = Math.min(previous?.minHeight ?? minHeight, PANEL_MIN)
    const origin = points.from && this.desktop.getDisplayNearestPoint(points.from)
    const free = displays.filter(({ id, workArea }) => {
      if (id === target.id || id === origin?.id) return false
      return this.noteHeight !== undefined ? fitsNote(workArea) : workArea.width >= PANEL_MIN && workArea.height >= requiredHeight
    })
    const right = free.filter((d) => d.bounds.x >= target.bounds.x + target.bounds.width).sort((a, b) => a.bounds.x - b.bounds.x)
    const other = right[0] ?? free.find((d) => d.id === current.id) ?? free[0]
    // No se fuerza una transición de espacio de macOS para desplazar una ventana a pantalla completa.
    if (win.isFullScreen()) {
      if (!reveal && (current.id === target.id || current.id === origin?.id)) this.minimizeUnlessNeeded(win)
      else this.restoreMinimized()
      return
    }
    // Un cambio de monitor puede recolocar la ventana por sí solo. Solo guardar
    // como nueva posición de retorno un ajuste manual entre acciones o avisos.
    if (previous && !displaysChanged && !win.isMinimized() && manualAdjustment(bounds, previous)) {
      previous.original = normalBounds(win.getNormalBounds(), previous)
      previous.maximized = win.isMaximized()
    }
    const area = (other ?? target).workArea
    const noteHeight = fitsNote(area) ? this.noteHeight : undefined
    const note = noteHeight !== undefined
    const docked = !other || note
    const anchor = previous?.docked && (previous.note ? bounds : previous.placed)
    const wasLeft = !!anchor && fits(anchor, area) && anchor.x + anchor.width / 2 < area.x + area.width / 2
    const left = flip ? !wasLeft : wasLeft
    let side = panel(area, left, noteHeight)
    // Si la persona arrastró la nota, un cambio de contenido solo ajusta su altura.
    if (note && previous?.note && !flip && !displaysChanged) {
      const resized = { ...side, x: bounds.x, y: bounds.y }
      if (fits(resized, area) && !obstructs(resized, points)) side = resized
    }
    if (obstructs(side, points)) side = panel(area, !left, noteHeight)
    const tooSmall = !note && (area.width <= PANEL_MIN || area.height < requiredHeight)
    if (!other && !reveal && (tooSmall || obstructs(side, points))) {
      this.minimizeUnlessNeeded(win)
      return
    }

    this.restoreMinimized()
    if (!previous && !docked && current.id === other.id && (win.isMaximized() || fits(bounds, area))) return
    const home = previous ?? {
      win,
      original: win.getNormalBounds(),
      placed: bounds,
      maximized: win.isMaximized(),
      minWidth,
      minHeight,
      onTop: win.isAlwaysOnTop(),
      docked: false,
      note: false
    }
    const next = docked ? side : fits(home.original, area) ? home.original : centered(home.original, area)
    if (win.isMaximized()) win.unmaximize()
    const width =
      !docked && area.width >= home.minWidth ? home.minWidth : Math.min(home.minWidth, note ? NOTE_WIDTH : PANEL_MIN, area.width)
    const height = Math.min(note ? NOTE_MIN_HEIGHT : area.height, home.minHeight)
    if (width !== minWidth || height !== minHeight) win.setMinimumSize(width, height)
    if (!home.onTop && home.docked !== docked) win.setAlwaysOnTop(docked, 'floating')
    if (!same(win.getBounds(), next)) win.setBounds(next, false)
    this.moved = { ...home, placed: win.getBounds(), docked, note }
  }

  private minimizeUnlessNeeded(win: BrowserWindow): void {
    if (!this.hasPending && !win.isMinimized() && win.isVisible()) {
      this.minimized = win
      win.minimize()
    }
  }

  private restoreMinimized(): void {
    const win = this.minimized
    this.minimized = undefined
    if (win && !win.isDestroyed() && win.isMinimized()) win.restore()
  }

  prompt(key: string, sessionId?: string, focus = false): void {
    this.waiting.delete(key)
    this.waiting.set(key, sessionId)
    this.reveal(sessionId, focus)
  }

  answered(key: string): void {
    if (!this.waiting.delete(key) || this.hasPending) return
    // La tarjeta podía pertenecer a otra tarea. Volver al hilo activo en su siguiente acción.
    this.reopenTask = true
    // Una tarjeta de una tarea aislada puede no ir seguida de ninguna acción de escritorio.
    if (!this.working) this.finish()
  }

  open(sessionId?: string): void {
    this.reveal(sessionId ?? this.pendingSessionId, true)
  }

  private reveal(sessionId: string | undefined, focus: boolean): void {
    const win = this.window()
    if (!win) return
    this.minimized = undefined
    if (win.isMinimized()) win.restore()
    if (this.hasPending || this.noteHeight !== undefined || this.moved?.note) {
      this.noteHeight = undefined
      this.arrange(win, this.avoid, { reveal: true })
    }
    if (focus) {
      win.show()
      win.focus()
    } else if (!win.isFocused()) {
      win.showInactive()
      win.moveTop()
    }
    if (sessionId) this.openTask(win, sessionId)
  }

  /** Windows captura el escritorio. Excluir solo durante la lectura del agente, nunca entre pasos. */
  capture(active: boolean): void {
    if (!active) {
      if (!this.protection) return
      const { win, timer } = this.protection
      this.protection = undefined
      clearTimeout(timer)
      if (!win.isDestroyed()) win.setContentProtection(false)
      return
    }
    const win = this.window()
    if (!win || !this.moved?.docked || win !== this.moved.win || win.isContentProtected()) return
    win.setContentProtection(true)
    // El ayudante podría salir sin enviar el final de captura.
    this.protection = { win, timer: setTimeout(() => this.capture(false), 5000) }
  }

  finish(): void {
    this.capture(false)
    this.waiting.clear()
    this.working = false
    this.activeSessionId = undefined
    this.reopenTask = false
    this.avoid = {}
    this.noteHeight = undefined
    this.target = undefined
    this.restoreMinimized()
    const moved = this.moved
    this.moved = undefined
    if (!moved || moved.win.isDestroyed()) return
    const { win, original, maximized, minWidth, minHeight, docked, onTop } = moved
    const bounds = win.getBounds()
    const manual = manualAdjustment(bounds, moved)
    if (docked && !onTop) win.setAlwaysOnTop(false)
    const [w, h] = win.getMinimumSize()
    if (w !== minWidth || h !== minHeight) win.setMinimumSize(minWidth, minHeight)
    if (win.isFullScreen() || win.isMinimized() || win.isMaximized()) return
    // Conservar un ajuste manual si la ventana aún cabe con sus mínimos normales.
    const restore = manual ? normalBounds(bounds, moved) : original
    const home = this.desktop.getDisplayMatching(restore).workArea
    const next = fits(restore, home) ? restore : centered(restore, home)
    if (!same(win.getBounds(), next)) win.setBounds(next, false)
    if (!manual && maximized) win.maximize()
  }
}
