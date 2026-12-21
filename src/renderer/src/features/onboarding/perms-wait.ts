/**
 * Observa los permisos mientras la persona está en Ajustes del Sistema. Cada petición a macOS requiere
 * un clic en la interfaz. Esta espera solo lee el estado y avisa si cambia o se agota el plazo.
 */
import { permsStage, type MacPermissionState } from '@shared/mac-permissions'

export interface PermsWaitDeps {
  status: () => Promise<MacPermissionState | null>
  /** Anota en el registro de problemas que, tras esperar, siguen faltando permisos. */
  report: () => Promise<void>
  sleep: (ms: number) => Promise<void>
  alive: () => boolean
  /** Una misma etapa puede cambiar las acciones permitidas. La vista compara con el último informe mostrado. */
  onSample: (sample: MacPermissionState) => void
}

export const PERMS_POLL_MS = 2000
export const PERMS_POLL_TRIES = 45

export async function waitForMacPerms(d: PermsWaitDeps): Promise<'ready' | 'timeout' | 'unknown'> {
  let confirmed = false
  for (let i = 0; i < PERMS_POLL_TRIES && d.alive(); i++) {
    const c = await d.status().catch(() => null)
    if (!d.alive()) return 'timeout'
    if (c && c.helperOk !== false) {
      confirmed = true
      d.onSample(c)
      if (permsStage(c) === 'ready') return 'ready'
    } else confirmed = false
    await d.sleep(PERMS_POLL_MS)
  }
  if (!confirmed) return 'unknown'
  if (d.alive()) await d.report().catch(() => undefined)
  return 'timeout'
}
