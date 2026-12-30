/**
 * Lógica pura de los permisos de macOS (Accesibilidad y Grabación de pantalla) y de la ubicación de la app. Sin Electron ni React:
 * la comparten el proceso principal (estado, registro de problemas) y la interfaz (bienvenida, asistente, Ajustes).
 */
/** Dónde corre la app: `translocated` = App Translocation de macOS (abierta desde Descargas o un .dmg), `volume` = desde un volumen montado. */
export type AppLocation = 'translocated' | 'volume'

/**
 * ¿La app corre desde un sitio donde macOS no guarda bien los permisos ni deja actualizarla? Solo mira la ruta del ejecutable
 * (`process.execPath`). `null` = ubicación normal (o no es macOS). Los desarrollos (`node_modules/electron`) no coinciden.
 */
export function classifyAppLocation(execPath: string, platform: string = process.platform): AppLocation | null {
  if (platform !== 'darwin') return null
  if (execPath.includes('/AppTranslocation/')) return 'translocated'
  if (execPath.startsWith('/Volumes/')) return 'volume'
  return null
}

export interface MacPermissionState {
  accessibility: boolean
  screenRecording: boolean
  helperOk?: boolean
  location?: AppLocation
  adhoc?: boolean
  macClient?: { accessibility: boolean; screenRecording: boolean }
  macRepairUnavailable?: true
}

/** No se puede deducir que hace falta reiniciar solo porque el permiso de pantalla todavía no consta. */
export type PermsStage = 'ready' | 'screen' | 'pending'

export function permsStage(s: MacPermissionState): PermsStage {
  if (s.helperOk === false || !s.accessibility) return 'pending'
  return s.screenRecording ? 'ready' : 'screen'
}

export type MacPermission = 'accessibility' | 'screenRecording'

/** Pedir solo lo que falta a ambos procesos. La autorización efectiva sigue siendo la del ayudante. */
export function nextMacPermission(s: MacPermissionState): MacPermission | null {
  if (s.helperOk === false || s.location) return null
  if (s.accessibility === false && !s.macClient?.accessibility) return 'accessibility'
  if (s.screenRecording === false && !s.macClient?.screenRecording) return 'screenRecording'
  return null
}

export function permissionIssue(s: MacPermissionState): string | undefined {
  if (s.helperOk === false) return 'unknown'
  const stage = permsStage(s)
  if (stage === 'ready') return undefined
  const missing = stage === 'screen' ? 'screen' : s.screenRecording ? 'accessibility' : 'both'
  const different = (!s.accessibility && s.macClient?.accessibility) || (!s.screenRecording && s.macClient?.screenRecording)
  if (different) return missing + '-helper'
  return s.adhoc ? missing + '-adhoc' : missing
}

/** Datos para el registro de problemas cuando tras la espera siguen faltando permisos (sin rutas ni datos personales). */
export function permsStallDetail(
  s: MacPermissionState & { helperOk: boolean },
  location: AppLocation | null
): Record<string, string | number> {
  return {
    helperOk: s.helperOk ? 'sí' : 'no',
    accessibility: s.accessibility ? 'sí' : 'no',
    screenRecording: s.screenRecording ? 'sí' : 'no',
    ...(s.macClient
      ? {
          appAccessibility: s.macClient.accessibility ? 'sí' : 'no',
          appScreenRecording: s.macClient.screenRecording ? 'sí' : 'no'
        }
      : {}),
    ...(s.adhoc ? { firma: 'ad hoc' } : {}),
    ubicacion: location ?? 'normal'
  }
}
