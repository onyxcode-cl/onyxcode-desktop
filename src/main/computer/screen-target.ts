import type { Screen } from './mcp-platform'

type Point = { x: number; y: number }
type ScreenControl = {
  role: string
  title?: string
  description?: string
  identifier?: string
  enabled: boolean
  width: number
  height: number
  x: number
  y: number
  screenPoint: Point
}

// Los rectángulos de pantalla usan límites semiabiertos. El píxel siguiente puede ser de otro monitor.
export function insideImage(x: number, y: number, width: number, height: number): boolean {
  return x >= 0 && y >= 0 && x < width && y < height
}

export function sameScreen(a: Screen, b: Screen): boolean {
  return (
    a.displayID === b.displayID &&
    !!a.main === !!b.main &&
    a.width === b.width &&
    a.height === b.height &&
    (a.x ?? 0) === (b.x ?? 0) &&
    (a.y ?? 0) === (b.y ?? 0) &&
    a.scale === b.scale
  )
}

export function actionable(control: ScreenControl): boolean {
  return control?.enabled === true && validControl(control)
}

export function validControl(control: ScreenControl): boolean {
  // Los datos de AX/UIA llegan como JSON. Una fila incompleta no debe descartar los demás botones.
  return (
    typeof control?.enabled === 'boolean' &&
    typeof control.role === 'string' &&
    !!control.role &&
    [control.title, control.description, control.identifier].every((v) => v == null || typeof v === 'string') &&
    [control.width, control.height, control.x, control.y, control.screenPoint?.x, control.screenPoint?.y].every(Number.isFinite) &&
    control.width > 1 &&
    control.height > 1 &&
    insideImage(control.screenPoint.x - control.x, control.screenPoint.y - control.y, control.width, control.height)
  )
}

/** El índice sirve para elegir en la lista original. Nunca se reutiliza por posición en una lista nueva. */
export function sameControl(before: ScreenControl, now: ScreenControl): boolean {
  return (
    actionable(now) &&
    now.role === before.role &&
    now.identifier === before.identifier &&
    now.title === before.title &&
    now.description === before.description &&
    now.screenPoint.x === before.screenPoint.x &&
    now.screenPoint.y === before.screenPoint.y &&
    now.x === before.x &&
    now.y === before.y &&
    now.width === before.width &&
    now.height === before.height
  )
}
