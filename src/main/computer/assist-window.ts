/**
 * Ventana "assist": modo guía, marca temporal y píldora de grabación.
 * Estas funciones viven fuera de la píldora de control. Su preload
 * (`src/preload/pill.ts`) solo tiene 3 canales y no se toca (ver plan Lote C §A.4). Esta ventana
 * tiene su propio rol (`assist`), preload (`src/preload/assist.ts`) y página
 * (`src/renderer/overlay/assist.{html,ts,css}`).
 *
 * Ventanas independientes (misma página, distinta franja por el hash de la URL):
 * - `#teach`: globo 340×170 px junto al punto que señala el paso (+24, ajustado al `workArea`).
 * - `#point`: anillo temporal sin foco que deja pasar los clics.
 * - `#record`: píldora 360×56 px arriba al centro, bajo la píldora de control (`overlay.ts`).
 *
 * Mismo endurecimiento que la píldora de control: sin marco, transparente, siempre encima por
 * encima incluso del overlay y la píldora (`relativeLevel: 2`), protegida contra capturas,
 * `showInactive` (nunca roba el foco) y `acceptFirstMouse` (el primer clic ya cuenta).
 */
import { BrowserWindow, screen } from 'electron'
import { E2E_HEADLESS } from '../e2e-headless'
import type { AssistMessage, SkillRecordingState, TeachStep } from '@shared/ipc-tasks'
import { extrasWindows, isLangStale, loadLocalizedPage, preloadPath } from '../extras/windows'
import { registerWindowRole } from '../ipc/guard'

const TEACH_W = 340
const TEACH_H = 170
/** Desplazamiento del globo respecto al punto señalado (esquina superior izquierda). */
const TEACH_OFFSET = 24
const RECORD_W = 360
const RECORD_H = 56
/** Debajo de la píldora de control (que mide 84 px de alto y empieza a 4 px del borde). */
const RECORD_TOP = 96

function loadAssistPage(win: BrowserWindow, hash: '#teach' | '#record' | '#point'): Promise<void> {
  return loadLocalizedPage(win, `overlay/assist.html${hash}`)
}

export class AssistWindow {
  private teachWin: BrowserWindow | null = null
  private recordWin: BrowserWindow | null = null
  private disposed = false
  private pointWin: BrowserWindow | null = null
  private cancelPointLoad: (() => void) | null = null
  private pointTimer: ReturnType<typeof setInterval> | null = null

  /** La marca se cierra sola. Nunca activa una app, intercepta un clic ni espera al usuario. */
  async showPoint(point: { x: number; y: number }, valid: () => boolean): Promise<boolean> {
    if (this.disposed || !valid()) return false
    this.clearPoint()
    const size = 96
    const win = this.create(size, size)
    this.pointWin = win
    let shown = false
    const cancelled = new Promise<false>((resolve) => {
      this.cancelPointLoad = () => resolve(false)
    })
    const deadline = setTimeout(() => {
      if (this.pointWin === win) this.clearPoint()
    }, 1800)
    try {
      win.setFocusable(false)
      win.setIgnoreMouseEvents(true)
      win.setBounds({ x: point.x - size / 2, y: point.y - size / 2, width: size, height: size })
      const loaded = await Promise.race([loadAssistPage(win, '#point').then(() => true), cancelled])
      if (!loaded || this.pointWin !== win || win.isDestroyed() || !valid()) return false
      this.cancelPointLoad = null
      // El sistema puede ajustar los límites junto a la barra de menú. Usa siempre el centro real del elemento.
      const bounds = win.getContentBounds()
      const x = point.x - bounds.x
      const y = point.y - bounds.y
      if (x < 0 || y < 0 || x >= bounds.width || y >= bounds.height) return false
      // loadAssistPage ya resolvió did-finish-load. isLoadingMainFrame puede seguir en true
      // durante ese evento y dejar el mensaje esperando una segunda carga que nunca llegará.
      win.webContents.send('computer:assist', { type: 'point', x, y } satisfies AssistMessage)
      if (E2E_HEADLESS) win.setOpacity(0)
      win.showInactive()
      const until = performance.now() + 4000
      this.pointTimer = setInterval(() => {
        if (win.isDestroyed() || performance.now() >= until || !valid()) this.clearPoint()
      }, 200)
      shown = true
      return true
    } finally {
      clearTimeout(deadline)
      if (!shown && this.pointWin === win) this.clearPoint()
    }
  }

  private clearPoint(): void {
    this.cancelPointLoad?.()
    this.cancelPointLoad = null
    if (this.pointTimer) clearInterval(this.pointTimer)
    this.pointTimer = null
    const win = this.pointWin
    this.pointWin = null
    if (win && !win.isDestroyed()) win.destroy()
  }

  /** Muestra (o mueve) el globo de Teach junto al punto del paso. */
  showTeach(step: TeachStep): void {
    if (this.disposed) return
    const win = this.ensureTeach()
    this.positionTeach(win, step.x, step.y)
    win.showInactive()
    this.post(win, { type: 'teach', step })
  }

  /** Fin de Teach mode (el agente terminó o el usuario pulsó "Salir de la guía"). */
  clearTeach(): void {
    this.clearPoint()
    if (this.disposed) return
    const win = this.teachWin
    if (!win || win.isDestroyed()) return
    this.post(win, { type: 'teachClear' })
    win.hide()
  }

  /** Píldora "Grabando · N pasos · mm:ss · 🎙" (o la oculta si `state.active` es falso). */
  showRecording(state: SkillRecordingState): void {
    if (this.disposed) return
    if (!state.active) {
      const win = this.recordWin
      if (win && !win.isDestroyed()) win.hide()
      return
    }
    const win = this.ensureRecord()
    win.showInactive()
    this.post(win, { type: 'recording', state })
  }

  dispose(): void {
    this.disposed = true
    this.clearPoint()
    for (const w of [this.teachWin, this.recordWin]) if (w && !w.isDestroyed()) w.destroy()
    this.teachWin = null
    this.recordWin = null
  }

  // ───────────────────────────── posición ─────────────────────────────

  private positionTeach(win: BrowserWindow, x?: number, y?: number): void {
    const display = typeof x === 'number' && typeof y === 'number' ? screen.getDisplayNearestPoint({ x, y }) : screen.getPrimaryDisplay()
    const wa = display.workArea
    const rawLeft = typeof x === 'number' ? x + TEACH_OFFSET : wa.x + (wa.width - TEACH_W) / 2
    const rawTop = typeof y === 'number' ? y + TEACH_OFFSET : wa.y + (wa.height - TEACH_H) / 2
    const left = Math.min(Math.max(rawLeft, wa.x), wa.x + wa.width - TEACH_W)
    const top = Math.min(Math.max(rawTop, wa.y), wa.y + wa.height - TEACH_H)
    win.setBounds({ x: Math.round(left), y: Math.round(top), width: TEACH_W, height: TEACH_H })
  }

  // ───────────────────────────── ventanas ─────────────────────────────

  /** Ventana vigente; si se cargó con otro idioma y no se ve, se descarta para recrearla. */
  private reusable(win: BrowserWindow | null): win is BrowserWindow {
    if (!win || win.isDestroyed()) return false
    if (win.isVisible() || !isLangStale(win)) return true
    win.destroy()
    return false
  }

  private ensureTeach(): BrowserWindow {
    if (this.reusable(this.teachWin)) return this.teachWin!
    const win = this.create(TEACH_W, TEACH_H)
    win.on('closed', () => {
      if (this.teachWin === win) this.teachWin = null
    })
    void loadAssistPage(win, '#teach').catch((err) => console.error('[computer] assist (teach):', err))
    this.teachWin = win
    return win
  }

  private ensureRecord(): BrowserWindow {
    if (this.reusable(this.recordWin)) return this.recordWin!
    const win = this.create(RECORD_W, RECORD_H)
    const wa = screen.getPrimaryDisplay().workArea
    win.setBounds({
      x: Math.round(wa.x + (wa.width - RECORD_W) / 2),
      y: Math.round(wa.y + RECORD_TOP),
      width: RECORD_W,
      height: RECORD_H
    })
    win.on('closed', () => {
      if (this.recordWin === win) this.recordWin = null
    })
    void loadAssistPage(win, '#record').catch((err) => console.error('[computer] assist (record):', err))
    this.recordWin = win
    return win
  }

  private create(width: number, height: number): BrowserWindow {
    const win = new BrowserWindow({
      width,
      height,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      acceptFirstMouse: true,
      webPreferences: {
        preload: preloadPath('assist'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        spellcheck: false,
        backgroundThrottling: false
      }
    })
    extrasWindows.add(win)
    registerWindowRole(win.webContents, 'assist')
    // Por encima del overlay (nivel 0) y de la píldora de control (nivel 1): el globo de Teach y
    // la píldora de grabación nunca deben quedar tapados por ellos.
    win.setAlwaysOnTop(true, 'screen-saver', 2)
    if (process.platform === 'darwin') {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    }
    // Excluida de las capturas: el agente nunca ve su propio globo de Teach ni la píldora de grabación.
    win.setContentProtection(true)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    return win
  }

  private post(win: BrowserWindow, msg: AssistMessage): void {
    if (win.isDestroyed()) return
    if (win.webContents.isLoadingMainFrame()) {
      win.webContents.once('did-finish-load', () => {
        if (!win.isDestroyed()) win.webContents.send('computer:assist', msg)
      })
      return
    }
    win.webContents.send('computer:assist', msg)
  }
}
