/**
 * «Doctor» de la app: lista de comprobaciones del sistema que dice, en un Mac recién instalado, qué funciona y qué falta
 * (permisos de macOS, herramientas internas, componentes opcionales). Los textos que ve el usuario salen de i18n por `id`;
 * `detail` es técnico (versiones, rutas, códigos) y solo se muestra como pista.
 */
import type { MacPermission, MacPermissionState } from './mac-permissions'

export type DoctorLevel = 'ok' | 'warn' | 'fail' | 'info'

/** Qué botón ofrece la interfaz para arreglarlo (la acción real la hace la interfaz con canales que ya existen). */
export type DoctorFix = 'requestPermissions' | 'installCraft' | 'xcodeSelect'

export type DoctorId =
  'macos' | 'accessibility' | 'screenRecording' | 'controlHelper' | 'keyboardTool' | 'python' | 'craft' | 'git' | 'disk' | 'screens'

export interface DoctorItem {
  id: DoctorId
  level: DoctorLevel
  detail?: string
  fix?: DoctorFix
  /** La app reconoce el permiso pero su ayudante aún no lo tiene. */
  helperMismatch?: boolean
}

export interface DoctorReport {
  items: DoctorItem[]
  /** `fail` = alguna comprobación imprescindible falla; `warn` = funciona con límites; `ok` = todo en orden. */
  overall: 'ok' | 'warn' | 'fail'
  at: number
}

/** La revisión completa y la confirmación de permisos al volver de Ajustes usan el mismo criterio. */
export function macDoctorPermission(id: MacPermission, status: MacPermissionState): DoctorItem {
  if (status[id]) return { id, level: 'ok' }
  if (status.macClient?.[id]) return { id, level: 'fail', helperMismatch: true }
  return { id, level: 'fail', ...(status.location ? {} : { fix: 'requestPermissions' }) }
}

export function doctorOverall(items: readonly DoctorItem[]): DoctorReport['overall'] {
  return items.some((i) => i.level === 'fail') ? 'fail' : items.some((i) => i.level === 'warn') ? 'warn' : 'ok'
}
