import { APP_ID } from '@shared/brand'
import type { ComputerStatus, MacRepairResult } from '@shared/ipc-tasks'

type Service = 'Accessibility' | 'ScreenCapture'
export type RepairScope = 'accessibility' | 'screen' | 'both'
interface RepairDeps {
  status: () => Promise<ComputerStatus>
  confirm: (scope: RepairScope) => Promise<boolean>
  active: () => boolean
  accessibilityGranted: () => boolean
  onAccessibilityReset: () => void
  screenDecision: () => string
  run: (bin: string, args: string[], timeout: number) => Promise<string>
}

// El cliente de TCC es la app responsable. Un ayudante averiado o una discrepancia
// entre procesos no justifican revocar un permiso que alguno de ellos ya tiene.
function pending(s: ComputerStatus, d: RepairDeps): Service[] | null {
  if (!s.helperOk || s.win || s.location || s.macRepairUnavailable) return null
  if (typeof s.accessibility !== 'boolean' || typeof s.screenRecording !== 'boolean') return null
  // El ayudante determina el acceso efectivo. Un desacuerdo nunca autoriza a retirar permisos.
  if (s.accessibility && s.screenRecording) return []
  if (s.macClient) return null
  const services: Service[] = []
  if (!s.accessibility) {
    // La lectura de estado puede haber esperado por la firma mientras el usuario concedía acceso.
    if (d.accessibilityGranted() !== false) return null
    services.push('Accessibility')
  }
  if (s.screenRecording === false) {
    if (!['denied', 'not-determined'].includes(d.screenDecision())) return null
    services.push('ScreenCapture')
  }
  return services
}

/** Una sola confirmación local. No se aceptan identificadores ni servicios del renderer. */
export async function repairMacPermissions(d: RepairDeps): Promise<MacRepairResult> {
  let completed = 0
  try {
    if (!d.active()) return 'unavailable'
    const targets = pending(await d.status(), d)
    if (!targets || !d.active()) return 'unavailable'
    if (!targets.length) return 'ready'
    const scope = targets.length === 2 ? 'both' : targets[0] === 'Accessibility' ? 'accessibility' : 'screen'
    if (!(await d.confirm(scope))) return 'cancelled'
    for (const service of targets) {
      // Puede haber cambiado en Ajustes mientras el diálogo estaba abierto.
      const current = pending(await d.status(), d)
      if (!current || !d.active()) return completed ? 'partial' : 'unavailable'
      if (!current.includes(service)) continue
      await d.run('/usr/bin/tccutil', ['reset', service, APP_ID], 5000)
      completed++
      if (service === 'Accessibility') d.onAccessibilityReset()
    }
    if (completed) return 'reset'
    return pending(await d.status(), d)?.length === 0 ? 'ready' : 'unavailable'
  } catch {
    return completed ? 'partial' : 'failed'
  }
}
