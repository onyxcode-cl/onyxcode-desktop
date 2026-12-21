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
const note = { x: 1556, y: 38, width: 352, height: 300 }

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
  it('solo acepta cambios durante el control de una tarea y limita la nota al contenido sin tomar el teclado', () => {
    const { control, state, win } = fixture(false)
    expect(control.isNote).toBe(false)
    expect(control.setLayout('note')).toBe(false)
    expect(state.bounds).toEqual(home)
    control.action()
    expect(control.setLayout('note')).toBe(false)
    control.action(undefined, main.id, false, 'tarea')
    expect(state.bounds).toEqual(sidebar)
    expect(control.setLayout('note')).toBe(true)
    expect(control.isNote).toBe(true)
    expect(state.bounds).toEqual(note)
    expect(state.min).toEqual([352, 245])
    expect(state.onTop).toBe(true)
    control.setLayout('note', 12)
    expect(state.bounds.height).toBe(245)
    control.setLayout('note', 335.3)
    expect(state.bounds.height).toBe(336)
    control.setLayout('note', 900)
    expect(state.bounds.height).toBe(440)
    win.setBounds.mockClear()
    control.setLayout('note', 440)
    expect(win.setBounds).not.toHaveBeenCalled()
    expect(win.focus).not.toHaveBeenCalled()
    expect(win.show).not.toHaveBeenCalled()
    control.finish()
    expect(control.setLayout('note')).toBe(false)
    expect(control.isNote).toBe(false)
    expect(state.bounds).toEqual(home)
    expect(state.min).toEqual([820, 560])
    expect(state.onTop).toBe(false)
  })

  it('cambia de lado, conserva el lado al expandir y vuelve a la nota solo cuando se pide', () => {
    const { control, state, win } = fixture(false)
    control.action(undefined, main.id, false, 'tarea')
    control.setLayout('note')
    expect(control.setLayout('flip')).toBe(true)
    expect(state.bounds).toEqual({ ...note, x: 12 })
    control.setLayout('note', 360)
    expect(state.bounds).toEqual({ ...note, x: 12, height: 360 })
    expect(control.setLayout('chat')).toBe(true)
    expect(state.bounds).toEqual({ ...sidebar, x: 0 })
    expect(state.min).toEqual([400, 560])
    expect(control.isNote).toBe(false)
    expect(control.setLayout('flip')).toBe(true)
    expect(state.bounds).toEqual(sidebar)
    control.setLayout('note')
    control.open('tarea')
    expect(control.isNote).toBe(false)
    expect(state.bounds).toEqual(sidebar)
    expect(win.focus).toHaveBeenCalledOnce()
    control.action(undefined, main.id, false, 'tarea')
    expect(state.bounds).toEqual(sidebar)
    control.setLayout('note')
    expect(state.bounds).toEqual(note)
  })

  it('reserva el lateral para todas las confirmaciones y acepta la nota al reanudar la tarea', () => {
    const { control, state, win, openTask } = fixture(false)
    control.action(undefined, main.id, false, 'activa')
    control.setLayout('note')
    control.prompt('acceso', 'otra')
    control.prompt('pregunta', 'otra')
    expect(control.isNote).toBe(false)
    expect(state.bounds).toEqual(sidebar)
    control.answered('acceso')
    expect(control.setLayout('note', 338)).toBe(false)
    expect(state.bounds).toEqual(sidebar)
    control.answered('pregunta')
    expect(control.setLayout('note', 338)).toBe(true)
    control.action(undefined, main.id, true, 'activa')
    expect(openTask).toHaveBeenLastCalledWith(win, 'otra')
    control.action(undefined, main.id, false, 'activa')
    expect(openTask).toHaveBeenLastCalledWith(win, 'activa')
    expect(state.bounds).toEqual({ ...note, height: 338 })
    expect(win.focus).not.toHaveBeenCalled()
    control.action(undefined, main.id, false, 'nueva')
    expect(control.isNote).toBe(false)
    expect(state.bounds).toEqual(sidebar)
  })

  it('al crecer evita el punto preparado, deja libres ambos extremos del arrastre y mantiene la protección de captura', () => {
    const { control, state, win } = fixture(false)
    control.action(undefined, main.id, false, 'tarea')
    control.setLayout('note')
    control.action({ x: 1620, y: 380 }, undefined, false, 'tarea')
    expect(state.bounds).toEqual(note)
    control.setLayout('note', 400)
    expect(state.bounds).toEqual({ ...note, x: 12, height: 400 })
    control.action({ x: 980, y: 240 }, undefined, false, 'tarea', { x: 44, y: 220 })
    expect(state.bounds.x).toBe(note.x)
    control.action({ x: 1620, y: 90 }, undefined, false, 'tarea', { x: 44, y: 220 })
    expect(state.minimized).toBe(true)
    expect(control.isNote).toBe(false)
    expect(control.setLayout('note', 310)).toBe(false)
    expect(state.minimized).toBe(true)
    control.action({ x: 1620, y: 90 }, undefined, true, 'tarea')
    expect(state.minimized).toBe(false)
    expect(state.bounds).toEqual({ ...note, x: 12, height: 310 })
    control.capture(true)
    expect(win.setContentProtection).toHaveBeenLastCalledWith(true)
    control.finish()
    expect(win.setContentProtection).toHaveBeenLastCalledWith(false)
    expect(state.bounds).toEqual(home)
  })

  it('prefiere el monitor libre para la nota y recupera el tamaño normal al abrir el chat allí', () => {
    const { control, screens, state } = fixture()
    control.action(undefined, main.id, false, 'tarea')
    const free = state.bounds
    const floating = { x: -364, y: -268, width: 352, height: 402 }
    expect(control.setLayout('flip')).toBe(false)
    expect(control.setLayout('note', 402)).toBe(true)
    expect(state.bounds).toEqual(floating)
    expect(state.onTop).toBe(true)
    expect(control.setLayout('flip')).toBe(true)
    expect(state.bounds).toEqual({ ...floating, x: -1068 })
    screens.pop()
    control.displaysChanged()
    expect(control.isNote).toBe(true)
    expect(state.bounds).toEqual({ ...note, height: 402 })
    screens.push(left)
    control.displaysChanged()
    expect(state.bounds).toEqual(floating)
    control.setLayout('chat')
    expect(control.isNote).toBe(false)
    expect(state.bounds).toEqual(free)
    expect(state.min).toEqual([820, 560])
    expect(state.onTop).toBe(false)
    control.setLayout('note')
    control.prompt('acceso', 'tarea')
    expect(state.bounds).toEqual(free)
    expect(control.isNote).toBe(false)
    control.finish()
    expect(state.bounds).toEqual(home)
  })

  it('deja libre la pantalla de origen mientras dura un arrastre entre monitores', () => {
    const { control, state } = fixture()
    control.action(undefined, left.id, false, 'tarea')
    expect(state.bounds).toEqual(home)
    control.setLayout('note')
    expect(state.bounds).toEqual(note)
    control.action({ x: -720, y: 320 }, undefined, false, 'tarea', { x: 1700, y: 190 })
    expect(state.bounds).toEqual({ ...note, x: -364, y: -268 })
    control.action({ x: -720, y: 320 }, undefined, true, 'tarea')
    expect(state.bounds).toEqual(note)
    control.finish()
    expect(state.bounds).toEqual(home)
  })

  it('Ver chat expande incluso si el último intento de abrir el lateral tuvo que apartarlo', () => {
    const { control, state, screens } = fixture(false)
    screens[0] = { ...main, workArea: { ...main.workArea, width: 720 } }
    control.action(undefined, main.id, false, 'tarea')
    control.setLayout('note')
    control.action({ x: 370, y: 510 }, undefined, false, 'tarea')
    expect(control.setLayout('chat')).toBe(false)
    expect(state.minimized).toBe(true)
    control.open('tarea')
    expect(control.isNote).toBe(false)
    expect(state.minimized).toBe(false)
    expect(state.bounds.width).toBe(400)
  })

  it('respeta el área útil, el mínimo de la nota y la petición explícita de ver el chat aunque no quepa el panel', () => {
    const { control, screens, state } = fixture(false)
    screens[0] = { ...main, workArea: { x: 60, y: 15, width: 815, height: 330 } }
    state.bounds = screens[0]!.workArea
    state.min = [815, 330]
    control.action(undefined, main.id, false, 'tarea')
    expect(control.setLayout('note', 440)).toBe(true)
    expect(state.bounds).toEqual({ x: 511, y: 27, width: 352, height: 306 })
    screens[0] = { ...main, workArea: { x: 60, y: 15, width: 815, height: 240 } }
    control.displaysChanged()
    expect(control.isNote).toBe(false)
    control.prompt('permiso', 'otra')
    expect(state.minimized).toBe(false)
    expect(state.bounds).toEqual({ x: 468, y: 15, width: 407, height: 240 })
  })

  it('respeta la pantalla completa y el minimizado manual al recibir medidas de la nota', () => {
    const { control, state, win } = fixture(false)
    control.action(undefined, main.id, false, 'tarea')
    control.setLayout('note')
    state.full = true
    expect(control.setLayout('note', 427)).toBe(false)
    expect(control.isNote).toBe(false)
    control.action(undefined, main.id, false, 'tarea')
    expect(state.minimized).toBe(true)
    state.full = false
    control.action(undefined, main.id, true, 'tarea')
    expect(state.minimized).toBe(false)
    expect(state.bounds).toEqual(note)
    state.minimized = true
    expect(control.setLayout('chat')).toBe(false)
    control.finish()
    expect(win.restore).toHaveBeenCalledOnce()
    expect(state.min).toEqual([820, 560])
    expect(state.onTop).toBe(false)
  })

  it('recupera el tamaño de la ventana maximizada incluso si se arrastró la nota', () => {
    const { control, state } = fixture(false)
    state.maximized = true
    control.action(undefined, main.id, false, 'tarea')
    control.setLayout('note')
    state.bounds = { ...note, x: 800, y: 300 }
    control.setLayout('note', 400)
    expect(state.bounds).toEqual({ ...note, x: 800, y: 300, height: 400 })
    state.bounds = { ...state.bounds, y: 200 }
    control.finish()
    expect(state.bounds).toEqual(home)
    expect(state.maximized).toBe(true)
    expect(state.min).toEqual([820, 560])
  })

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
