/** El intento automático de WSL se recuerda por versión; los reintentos explícitos siguen disponibles. */
import type { PreflightReport } from '@shared/preflight'

const ATTEMPT_KEY = 'lazunox.preflight.wslAttemptVersion'

export function needsWslInstall(report: PreflightReport): boolean {
  return (
    report.platform === 'win32' &&
    !report.skipped &&
    report.components.some(
      (c) =>
        c.id === 'sandbox' &&
        !c.ok &&
        c.installable &&
        c.detail !== 'org' &&
        c.detail !== 'restart' &&
        (c.reason === 'needsWsl' || (c.reason === 'needsWsl2' && ['kernel', 'old-wsl'].includes(c.detail ?? '')))
    )
  )
}

export function canAutoInstallWsl(report: PreflightReport): boolean {
  if (!needsWslInstall(report)) return false
  try {
    return localStorage.getItem(ATTEMPT_KEY) !== report.appVersion
  } catch {
    // Sin almacenamiento persistente no se puede garantizar que el UAC no se repita al reabrir. Queda el reintento manual.
    return false
  }
}

/** Se guarda antes del IPC: cerrar la app con UAC abierto tampoco debe volver a pedir permiso en esta versión. */
export function rememberWslAttempt(report: PreflightReport): void {
  if (!needsWslInstall(report)) return
  try {
    localStorage.setItem(ATTEMPT_KEY, report.appVersion)
  } catch {
    /* El reintento manual sigue funcionando incluso si el almacenamiento no está disponible. */
  }
}

/** Deja que React pinte el aviso antes de que el proceso hijo abra el UAC. */
export function afterWslNoticePaint(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(resolve, 0))
    else setTimeout(resolve, 0)
  })
}
