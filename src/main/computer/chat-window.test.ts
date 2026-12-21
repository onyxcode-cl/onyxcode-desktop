import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, Rectangle } from 'electron'
import { ControlChatWindow, type ChatDesktop } from './chat-window'

const main = { id: 71, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 26, width: 1920, height: 990 } }
const left = {
  id: 12,
  bounds: { x: -1080, y: -300, width: 1080, height: 1920 },
  workArea: { x: -1080, y: -280, width: 1080, height: 1850 }
}
const home = { x: 50, y: 50, width: 1280, height: 800 }

function fixture(dual = true) {
  const screens = dual ? [main, left] : [main]
  const desktop: ChatDesktop = {
    getAllDisplays: () => screens,
    getPrimaryDisplay: () => main,
    getDisplayMatching: (r) => (r.x < 0 && screens.includes(left) ? left : main),
    getDisplayNearestPoint: (p) => (p.x < 0 && screens.includes(left) ? left : main)
  }
  const state = { minimized: false, focused: false, destroyed: false, visible: true, bounds: home, maximized: false, full: false }
  const win = {
    isMinimized: () => state.minimized,
    isFocused: () => state.focused,
    isDestroyed: () => state.destroyed,
    isVisible: () => !state.minimized && state.visible,
    isFullScreen: () => state.full,
    isMaximized: () => state.maximized,
    getMinimumSize: () => [820, 560],
    getNormalBounds: () => state.bounds,
    getBounds: () => state.bounds,
    setBounds: vi.fn((r: Rectangle) => {
      state.bounds = r
    }),
    unmaximize: vi.fn(() => {
      state.maximized = false
    }),
    maximize: vi.fn(() => {
      state.maximized = true
    }),
    minimize: vi.fn(() => {
      state.minimized = true
    }),
    restore: vi.fn(() => {
      state.minimized = false
    }),
    showInactive: vi.fn(() => {
      state.visible = true
    }),
    show: vi.fn(() => {
      state.visible = true
    }),
    moveTop: vi.fn(),
    focus: vi.fn()
  }
  const openTask = vi.fn()
  const control = new ControlChatWindow(() => win as unknown as BrowserWindow, desktop, openTask)
  return { control, win, state, openTask, screens }
}

describe('Ventana de chat durante el control del equipo', () => {
  it('mantiene visible el chat en la pantalla vertical libre y al terminar vuelve a su sitio', () => {
    const { control, win, state, openTask } = fixture()
    control.action({ x: 452, y: 211 }, undefined, false, 'tarea')
    expect(openTask).toHaveBeenCalledWith(win, 'tarea')
    expect(state.bounds).toEqual({ x: -1080, y: 245, width: 1080, height: 800 })
    expect(win.minimize).not.toHaveBeenCalled()
    expect(win.focus).not.toHaveBeenCalled()
    control.action({ x: 300, y: 12 }, undefined, false, 'tarea')
    expect(openTask).toHaveBeenCalledTimes(1)
    expect(win.setBounds).toHaveBeenCalledTimes(1)
    control.finish()
    expect(state.bounds).toEqual(home)
  })
  it('no cambia la pantalla que el usuario eligió si está libre, ni vuelve a moverla en cada paso', () => {
    const { control, win } = fixture()
    control.action({ x: -10, y: -40 })
    control.action()
    expect(win.setBounds).not.toHaveBeenCalled()
    expect(win.showInactive).toHaveBeenCalledTimes(1)
    control.finish()
    expect(win.setBounds).not.toHaveBeenCalled()
  })
  it('sigue el monitor real de la captura sin iniciar el control por una captura automática', () => {
    const { control, state } = fixture()
    control.action(undefined, main.id, true)
    expect(state.bounds).toEqual(home)
    control.action()
    expect(state.bounds.x).toBeLessThan(0)
    control.action(undefined, left.id, true)
    expect(state.bounds.x).toBeGreaterThan(0)
    control.finish()
    expect(state.bounds).toEqual(home)
  })
  it('respeta una ubicación manual posterior y las ventanas minimizadas a mano', () => {
    const { control, state, win } = fixture()
    control.action()
    const manual = { ...state.bounds, y: 115 }
    state.bounds = manual
    control.finish()
    expect(state.bounds).toEqual(manual)
    state.minimized = true
    control.action()
    control.finish()
    expect(win.restore).not.toHaveBeenCalled()
  })
  it('vuelve de una minimización propia y conserva la ubicación original al desconectar y reconectar', () => {
    const { control, state, screens } = fixture()
    control.action()
    screens.pop()
    control.displaysChanged()
    expect(state.minimized).toBe(true)
    screens.push(left)
    control.displaysChanged()
    expect(state.minimized).toBe(false)
    control.finish()
    expect(state.bounds).toEqual(home)
  })
  it('restaura una ventana maximizada y funciona si se destruye antes del cierre', () => {
    const { control, state, win } = fixture()
    state.maximized = true
    control.action()
    expect(state.maximized).toBe(false)
    control.finish()
    expect(state.maximized).toBe(true)
    control.action()
    state.destroyed = true
    control.finish()
    expect(win.maximize).toHaveBeenCalledTimes(1)
  })
  it('evita desplazar una ventana a pantalla completa o comprimirla más que el mínimo', () => {
    const { control, screens, state } = fixture()
    state.full = true
    control.action()
    expect(state.minimized).toBe(true)
    control.finish()
    state.full = false
    screens[1] = { ...left, workArea: { ...left.workArea, width: 640 } }
    control.action()
    expect(state.minimized).toBe(true)
    control.finish()
    expect(state.minimized).toBe(false)
  })
  it('recupera el chat ante un permiso y lo mantiene visible hasta la acción posterior a la última respuesta', () => {
    const { control, state, win, openTask } = fixture(false)
    control.action()
    expect(state.minimized).toBe(true)
    control.prompt('acceso', 'tarea')
    control.prompt('pregunta', 'tarea')
    expect(state.minimized).toBe(false)
    expect(openTask).toHaveBeenCalledWith(win, 'tarea')
    expect(win.focus).not.toHaveBeenCalled()
    control.answered('acceso')
    control.action()
    expect(state.minimized).toBe(false)
    control.answered('pregunta')
    control.action(undefined, undefined, true)
    expect(state.minimized).toBe(false)
    control.action()
    expect(state.minimized).toBe(true)
    control.finish()
    expect(state.minimized).toBe(false)
  })
  it('trae una ventana oculta o detrás sin robar teclado y Ver chat le da el foco', () => {
    const { control, state, win, openTask } = fixture(false)
    state.visible = false
    control.prompt('permiso', 'otra')
    expect(win.showInactive).toHaveBeenCalled()
    expect(win.moveTop).toHaveBeenCalled()
    expect(state.visible).toBe(true)
    expect(win.focus).not.toHaveBeenCalled()
    control.open()
    expect(win.focus).toHaveBeenCalled()
    expect(openTask).toHaveBeenLastCalledWith(win, 'otra')
  })
  it('Ver chat funciona incluso si no hay pregunta y el usuario recupera el teclado', () => {
    const { control, win, openTask } = fixture(false)
    control.action()
    control.open('activa')
    expect(win.restore).toHaveBeenCalledOnce()
    expect(win.focus).toHaveBeenCalledOnce()
    expect(openTask).toHaveBeenCalledWith(win, 'activa')
    control.finish()
    expect(win.restore).toHaveBeenCalledOnce()
  })
})
