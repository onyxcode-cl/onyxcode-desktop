/** Instalación del requisito de Windows durante la preparación. No eleva la app ni autoriza ejecutar Tareas. */
import type { WslInstallResult } from '@shared/preflight'

export interface WslInstallDeps {
  platform: string
  available: boolean
  policyDisabled: () => boolean
  elevated: () => Promise<boolean | null>
  status: () => Promise<{ state: string; detail?: string }>
  /** Identidad del arranque del SO, persistida para no repetir una instalación pendiente de reinicio. */
  boot: () => string | Promise<string>
  pendingBoot: () => string | null
  savePending: (boot: string | null) => void
  command: (mode: 'install' | 'update') => Promise<number>
  /** Descarga por la red de la app, verifica la huella fijada y solo entonces pide UAC. */
  msi: () => Promise<number>
}

export function wslInstallMode(s: { state: string; detail?: string }): 'install' | 'update' | null {
  if (s.detail === 'org') return null
  if (s.state === 'needsWsl') return 'install'
  if (s.state === 'needsWsl2' && ['kernel', 'old-wsl'].includes(s.detail ?? '')) return 'update'
  return null
}

export class WslInstaller {
  private running: Promise<WslInstallResult> | null = null
  constructor(private readonly d: WslInstallDeps) {}

  install(): Promise<WslInstallResult> {
    this.running ??= this.run()
      .catch((e: unknown): WslInstallResult => ({
        ok: false,
        error:
          (e as { code?: string })?.code === 'hash'
            ? 'wsl-hash'
            : (e as { code?: string })?.code === 'blocked'
              ? 'wsl-blocked'
              : 'wsl-install'
      }))
      .finally(() => {
        this.running = null
      })
    return this.running
  }

  private async run(): Promise<WslInstallResult> {
    const d = this.d
    if (d.platform !== 'win32' || !d.available || d.policyDisabled()) return { ok: false, error: 'wsl-blocked' }
    if ((await d.elevated()) !== false) return { ok: false, error: 'wsl-elevated' }
    const pending = d.pendingBoot()
    let boot: string | null = pending === null ? null : await d.boot()
    if (pending !== null && pending === boot) return { ok: false, error: 'wsl-restart' }
    const before = await d.status()
    if (['ready', 'needsSetup'].includes(before.state) || (before.state === 'broken' && before.detail === 'payload')) {
      d.savePending(null)
      return { ok: true }
    }
    const mode = wslInstallMode(before)
    if (!mode) return { ok: false, error: 'wsl-blocked' }
    boot ??= await d.boot()
    if (d.policyDisabled()) return { ok: false, error: 'wsl-blocked' }
    let code = await d.command(mode)
    // Con credenciales de otra cuenta, la ruta nativa puede terminar sin dejar WSL disponible para esta persona.
    // Se revalida desde Lazunox sin elevar y entonces se usa el MSI por máquina.
    if (code === 0) {
      const after = await d.status()
      if (['ready', 'needsSetup'].includes(after.state)) {
        d.savePending(null)
        return { ok: true }
      }
      if (wslInstallMode(after) === null) return { ok: false, error: 'wsl-blocked' }
      code = 1
    }
    if (code === 1223) return { ok: false, error: 'wsl-uac' }
    if (code !== 0 && code !== 3010 && code !== 1641) {
      if (d.policyDisabled()) return { ok: false, error: 'wsl-blocked' }
      code = await d.msi()
    }
    if (code === 1223) return { ok: false, error: 'wsl-uac' }
    if (code === 3010 || code === 1641) {
      d.savePending(boot)
      return { ok: false, error: 'wsl-restart' }
    }
    if (code !== 0) return { ok: false, error: 'wsl-install' }
    const after = await d.status()
    if (!['ready', 'needsSetup'].includes(after.state)) return { ok: false, error: 'wsl-install' }
    d.savePending(null)
    return { ok: true }
  }
}
