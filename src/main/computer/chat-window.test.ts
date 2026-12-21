import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, Point, Rectangle } from 'electron'
import { ControlChatWindow, type ChatDesktop } from './chat-window'

const main = { id: 71, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 26, width: 1920, height: 990 } }
const left = {
  id: 12,
  bounds: { x: -1080, y: -300, width: 1080, height: 1920 },
  workArea: { x: -1080, y: -280, width: 1080, height: 1850 }
}
const right = {
  id: 76,
  bounds: { x: 1920, y: 0, width: 1600, height: 900 },
  workArea: { x: 1920, y: 0, width: 1600, height: 860 }
}
const home = { x: 50, y: 50, width: 1280, height: 800 }
const sidebar = { x: 1500, y: 26, width: 420, height: 990 }

function fixture(dual = true) {
  const screens = dual ? [main, left] : [main]
  const at = (p: Point) => screens.find(({ bounds: b }) => p.x >= b.x && p.y >= b.y && p.x < b.x + b.width && p.y < b.y + b.height) ?? main
  const desktop: ChatDesktop = {
    getAllDisplays: () => screens,
    getPrimaryDisplay: () => screens[0]!,
    getDisplayMatching: (r) => at({ x: r.x + r.width / 2, y: r.y + r.height / 2 }),
    getDisplayNearestPoint: at
  }
  const state = {
    minimized: false,
    focused: false,
    destroyed: false,
    visible: true,
    bounds: home,
    maximized: false,
    full: false,
    min: [820, 560],
    onTop: false
  }
  const win = {
    isMinimized: () => state.minimized,
    isContentProtected: vi.fn(() => false),
    setContentProtection: vi.fn(),
    isFocused: () => state.focused,
    isDestroyed: () => state.destroyed,
    isVisible: () => !state.minimized && state.visible,
    isFullScreen: () => state.full,
    isMaximized: () => state.maximized,
    isAlwaysOnTop: () => state.onTop,
    setAlwaysOnTop: vi.fn((next: boolean) => {
      state.onTop = next
    }),
    getMinimumSize: () => state.min,
    setMinimumSize: vi.fn((width: number, height: number) => {
      state.min = [width, height]
    }),
    getNormalBounds: () => state.bounds,
    getBounds: () => (state.maximized ? main.workArea : state.bounds),
    setBounds: vi.fn((r: Rectangle) => {
      expect(r.width).toBeGreaterThanOrEqual(state.min[0]!)
      expect(r.height).toBeGreaterThanOrEqual(state.min[1]!)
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

  it('prefiere el monitor libre a la derecha y sigue el cambio de objetivo incluso después de Ver chat', () => {
    const { control, screens, state, win } = fixture()
    screens.push(right)
    control.action()
    expect(state.bounds).toEqual({ x: 2080, y: 30, width: 1280, height: 800 })
    control.open('tarea')
    control.action({ x: 2010, y: 85 })
    expect(state.bounds).toEqual(home)
    expect(win.focus).toHaveBeenCalledOnce()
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

  it('selecciona la tarea que toma el relevo en la misma pantalla e ignora finales tardíos de otra', () => {
    const { control, win, state, openTask } = fixture()
    control.action(undefined, main.id, false, 'a')
    control.action(undefined, main.id, false, 'b')
    control.action(undefined, left.id, true, 'a')
    expect(state.bounds.x).toBeLessThan(0)
    expect(openTask).toHaveBeenCalledTimes(2)
    expect(openTask).toHaveBeenLastCalledWith(win, 'b')
    expect(win.setBounds).toHaveBeenCalledOnce()
  })

  it('excluye el lateral durante la captura y revierte solo la protección activada por el controlador', () => {
    const { control, win } = fixture(false)
    control.action()
    control.capture(true)
    expect(win.setContentProtection).toHaveBeenLastCalledWith(true)
    control.capture(false)
    expect(win.setContentProtection).toHaveBeenLastCalledWith(false)
    control.capture(true)
    control.finish()
    expect(win.setContentProtection).toHaveBeenLastCalledWith(false)
    win.isContentProtected.mockReturnValue(true)
    control.action()
    control.capture(true)
    control.finish()
    expect(win.setContentProtection).toHaveBeenCalledTimes(4)
  })

  it('deja libres ambos extremos de un arrastre antes de actuar y recupera el lateral al terminar', () => {
    const { control, state } = fixture(false)
    control.action()
    control.action({ x: 950, y: 180 }, undefined, false, 'tarea', { x: 1700, y: 270 })
    expect(state.bounds.x).toBe(0)
    control.action({ x: 1800, y: 180 }, undefined, false, 'tarea', { x: 20, y: 270 })
    expect(state.minimized).toBe(true)
    control.action({ x: 1800, y: 180 }, undefined, true, 'tarea')
    expect(state.minimized).toBe(false)
    expect(state.bounds.x).toBe(0)
  })

  it('acopla a la derecha sin tomar el teclado y conserva el lado hasta que el siguiente clic vaya a quedar tapado', () => {
    const { control, win, state } = fixture(false)
    control.action()
    expect(state.bounds).toEqual(sidebar)
    expect(state.min).toEqual([400, 560])
    expect(state.onTop).toBe(true)
    control.action({ x: 1499, y: 26 })
    control.action({ x: 1510, y: 20 })
    expect(win.setBounds).toHaveBeenCalledOnce()
    control.action({ x: 1500, y: 26 })
    expect(state.bounds).toEqual({ ...sidebar, x: 0 })
    control.action({ x: 1600, y: 50 })
    control.action()
    control.displaysChanged()
    expect(win.setBounds).toHaveBeenCalledTimes(2)
    control.action({ x: 60, y: 300 })
    expect(state.bounds).toEqual(sidebar)
    expect(win.minimize).not.toHaveBeenCalled()
    expect(win.focus).not.toHaveBeenCalled()
    control.finish()
    expect(state.min).toEqual([820, 560])
    expect(state.onTop).toBe(false)
    expect(state.bounds).toEqual(home)
  })

  it('evita desde el primer punto el borde derecho y respeta el área útil con escala alta', () => {
    const { control, screens, state, win } = fixture(false)
    screens[0] = { ...main, workArea: { x: 60, y: 10, width: 810, height: 492 } }
    state.bounds = { x: 60, y: 10, width: 810, height: 492 }
    state.min = [810, 492]
    state.onTop = true
    control.action({ x: 820, y: 250 })
    expect(state.bounds).toEqual({ x: 60, y: 10, width: 405, height: 492 })
    expect(win.setBounds).toHaveBeenCalledOnce()
    control.finish()
    expect(state.min).toEqual([810, 492])
    expect(state.bounds).toEqual(screens[0]!.workArea)
    expect(win.setAlwaysOnTop).not.toHaveBeenCalled()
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

  it('restituye el mínimo y la flotación aunque el usuario haya recolocado o minimizado el panel', () => {
    const { control, state, win } = fixture(false)
    control.action()
    const manual = { x: 100, y: 80, width: 900, height: 650 }
    state.bounds = manual
    control.finish()
    expect(state.bounds).toEqual(manual)
    expect(state.min).toEqual([820, 560])
    expect(state.onTop).toBe(false)
    control.action()
    state.minimized = true
    control.finish()
    expect(win.restore).not.toHaveBeenCalled()
    expect(state.min).toEqual([820, 560])
    expect(state.onTop).toBe(false)
  })

  it('conserva como destino el ajuste manual anterior a una tarjeta que vuelve a acoplar el chat', () => {
    const { control, state } = fixture(false)
    control.action()
    const manual = { x: 100, y: 100, width: 925, height: 600 }
    state.bounds = manual
    control.prompt('permiso', 'activa')
    expect(state.bounds).toEqual(sidebar)
    control.answered('permiso')
    control.finish()
    expect(state.bounds).toEqual(manual)
  })

  it('pasa al lateral y vuelve al monitor libre sin perder la posición original al desconectar y reconectar', () => {
    const { control, state, screens } = fixture()
    control.action()
    screens.pop()
    // Al desconectar el monitor el sistema puede colocar la ventana de oficio.
    state.bounds = { x: 10, y: 80, width: 1080, height: 800 }
    control.displaysChanged()
    expect(state.bounds).toEqual(sidebar)
    expect(state.onTop).toBe(true)
    screens.push(left)
    control.displaysChanged()
    expect(state.bounds.x).toBeLessThan(0)
    expect(state.bounds.width).toBe(1080)
    expect(state.min).toEqual([820, 560])
    expect(state.onTop).toBe(false)
    control.finish()
    expect(state.bounds).toEqual(home)
  })

  it('restaura una ventana maximizada y funciona si se destruye antes del cierre', () => {
    const { control, state, win } = fixture(false)
    state.maximized = true
    control.action()
    expect(state.maximized).toBe(false)
    expect(state.bounds).toEqual(sidebar)
    control.finish()
    expect(state.maximized).toBe(true)
    expect(state.bounds).toEqual(home)
    expect(state.min).toEqual([820, 560])
    control.action()
    state.destroyed = true
    control.finish()
    expect(win.maximize).toHaveBeenCalledTimes(1)
  })

  it('libera el monitor de origen de un arrastre incluso si está a pantalla completa', () => {
    const { control, state } = fixture()
    state.full = true
    control.action({ x: -780, y: 480 }, undefined, false, 'tarea', { x: 300, y: 300 })
    expect(state.minimized).toBe(true)
    control.finish()
    expect(state.minimized).toBe(false)
  })

  it('respeta la pantalla completa y permite recuperar la ventana cuando no cabe un lateral', () => {
    const { control, screens, state, win } = fixture()
    state.full = true
    control.action()
    expect(state.minimized).toBe(true)
    expect(win.setBounds).not.toHaveBeenCalled()
    control.prompt('pregunta', 'tarea')
    expect(state.minimized).toBe(false)
    control.answered('pregunta')
    control.finish()
    state.full = false
    screens.pop()
    screens[0] = { ...main, workArea: { ...main.workArea, width: 720 } }
    control.action({ x: 370, y: 510 })
    expect(state.minimized).toBe(true)
    control.open('tarea')
    expect(state.minimized).toBe(false)
    expect(win.focus).toHaveBeenCalledOnce()
  })

  it('usa un monitor libre estrecho con los mínimos temporales y recupera los normales', () => {
    const { control, screens, state } = fixture()
    screens[1] = { ...left, workArea: { ...left.workArea, width: 640 } }
    control.action()
    expect(state.minimized).toBe(false)
    expect(state.bounds.width).toBe(640)
    expect(state.bounds.x).toBe(-1080)
    expect(state.min).toEqual([400, 560])
    control.finish()
    expect(state.min).toEqual([820, 560])
    expect(state.bounds).toEqual(home)
  })

  it('acopla antes de la primera acción y restaura solo al responder la última solicitud aislada', () => {
    const { control, state, win, openTask } = fixture(false)
    control.prompt('acceso', 'una')
    control.prompt('pregunta', 'otra')
    expect(state.bounds).toEqual(sidebar)
    expect(control.pendingSessionId).toBe('otra')
    expect(win.focus).not.toHaveBeenCalled()
    control.answered('pregunta')
    expect(control.hasPending).toBe(true)
    expect(control.pendingSessionId).toBe('una')
    control.open()
    expect(openTask).toHaveBeenLastCalledWith(win, 'una')
    control.answered('acceso')
    expect(control.hasPending).toBe(false)
    expect(state.bounds).toEqual(home)
    expect(state.onTop).toBe(false)
    expect(state.min).toEqual([820, 560])
    control.action(undefined, undefined, true)
    expect(state.bounds).toEqual(home)
  })

  it('mantiene el chat visible durante solicitudes simultáneas y no cambia su tarea por acciones de fondo', () => {
    const { control, state, win, openTask } = fixture(false)
    control.action()
    control.prompt('acceso', 'tarea')
    control.prompt('pregunta', 'tarea')
    control.answered('acceso')
    control.action({ x: 1600, y: 300 }, undefined, false, 'otra')
    expect(openTask).toHaveBeenLastCalledWith(win, 'tarea')
    expect(state.minimized).toBe(false)
    expect(win.focus).not.toHaveBeenCalled()
    control.answered('pregunta')
    expect(state.bounds.width).toBe(420)
    control.finish()
    expect(state.bounds).toEqual(home)
  })

  it('permite revisar una notificación con foco y vuelve al hilo en control con la siguiente acción real', () => {
    const { control, win, openTask } = fixture(false)
    control.action(undefined, main.id, false, 'activa')
    control.prompt('acceso', 'otra', true)
    expect(win.focus).toHaveBeenCalledOnce()
    expect(openTask).toHaveBeenLastCalledWith(win, 'otra')
    control.answered('acceso')
    control.action(undefined, main.id, true, 'activa')
    expect(openTask).toHaveBeenLastCalledWith(win, 'otra')
    control.action(undefined, main.id, false, 'activa')
    expect(openTask).toHaveBeenLastCalledWith(win, 'activa')
    expect(win.setBounds).toHaveBeenCalledOnce()
    expect(win.focus).toHaveBeenCalledOnce()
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
})
