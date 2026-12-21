import { EventEmitter } from 'node:events'
import type { Rectangle } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssistWindow } from './assist-window'

const windows: FakeWindow[] = []
vi.mock('../e2e-headless', () => ({ E2E_HEADLESS: false }))
const load = vi.fn(async () => {})
vi.mock('electron', () => ({
  BrowserWindow: vi.fn(function () {
    const win = new FakeWindow()
    windows.push(win)
    return win
  }),
  screen: {}
}))
vi.mock('../extras/windows', () => ({
  extrasWindows: new Set(),
  isLangStale: () => false,
  loadLocalizedPage: () => load(),
  preloadPath: (name: string) => name
}))
vi.mock('../ipc/guard', () => ({ registerWindowRole: vi.fn() }))

class FakeWindow {
  webContents = Object.assign(new EventEmitter(), {
    send: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    // did-finish-load ya emitido, Electron todavía está terminando de actualizar su estado.
    isLoadingMainFrame: () => true
  })
  setAlwaysOnTop = vi.fn()
  setVisibleOnAllWorkspaces = vi.fn()
  setContentProtection = vi.fn()
  setIgnoreMouseEvents = vi.fn()
  setFocusable = vi.fn()
  showInactive = vi.fn()
  destroy = vi.fn()
  isDestroyed = () => this.destroy.mock.calls.length !== 0
  private bounds!: Rectangle
  setBounds(value: Rectangle): void {
    this.bounds = { ...value, y: Math.max(24, value.y) }
  }
  getContentBounds(): Rectangle {
    return this.bounds
  }
}

describe('marca temporal de Overdrive', () => {
  let assist: AssistWindow
  const point = { x: -1300, y: 40 }

  beforeEach(() => {
    vi.useFakeTimers()
    windows.length = 0
    assist = new AssistWindow()
  })
  afterEach(() => {
    assist.dispose()
    vi.useRealTimers()
  })

  it('corrige la posición si el sistema ajustó la ventana, deja pasar los clics y desaparece tras 4 segundos', async () => {
    expect(await assist.showPoint(point, () => true)).toBe(true)
    const win = windows[0]
    expect(win.setFocusable).toHaveBeenCalledWith(false)
    expect(win.setIgnoreMouseEvents).toHaveBeenCalledWith(true)
    expect(win.setContentProtection).toHaveBeenCalledWith(true)
    expect(win.webContents.send).toHaveBeenCalledWith('computer:assist', { type: 'point', x: 48, y: 16 })
    expect(win.showInactive).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(3999)
    expect(win.isDestroyed()).toBe(false)
    vi.advanceTimersByTime(1)
    expect(win.isDestroyed()).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reemplaza la marca anterior y cierra al revocarse el permiso o pulsar Detener', async () => {
    let valid = true
    await assist.showPoint(point, () => valid)
    await assist.showPoint(point, () => valid)
    expect(windows[0].isDestroyed()).toBe(true)
    valid = false
    vi.advanceTimersByTime(200)
    expect(windows[1].isDestroyed()).toBe(true)
    await assist.showPoint(point, () => true)
    assist.clearTeach()
    expect(windows[2].isDestroyed()).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('no reaparece al terminar una carga pendiente después de Detener', async () => {
    let release!: () => void
    load.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        })
    )
    const pending = assist.showPoint(point, () => true)
    assist.clearTeach()
    expect(await pending).toBe(false)
    release()
    expect(windows[0].showInactive).not.toHaveBeenCalled()
    expect(windows[0].isDestroyed()).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('una página bloqueada vence sin retener el turno de la persona', async () => {
    load.mockImplementationOnce(() => new Promise<void>(() => {}))
    const pending = assist.showPoint(point, () => true)
    vi.advanceTimersByTime(1800)
    expect(await pending).toBe(false)
    expect(windows[0].isDestroyed()).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rechaza una marca fuera del área visible o sin permiso', async () => {
    expect(await assist.showPoint(point, () => false)).toBe(false)
    expect(windows).toHaveLength(0)
    expect(await assist.showPoint({ x: 150, y: 10 }, () => true)).toBe(false)
    expect(windows[0].isDestroyed()).toBe(true)
    expect(windows[0].showInactive).not.toHaveBeenCalled()
  })
})
