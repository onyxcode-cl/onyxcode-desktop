import { app, net } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pin from '../../../resources/wsl-installer/pin.json'
import { detectElevated } from '../tasks/win-elevation'
import { WslInstaller } from './wsl-install'
import { downloadWslMsi } from './wsl-download'
import { elevationScript, encodedPowerShell, wslCommandScript, wslMsiScript } from './wsl-powershell'

const system32 = (): string => join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
const marker = (): string => join(app.getPath('userData'), 'wsl-restart.json')
// LastBootUpTime es estable incluso al reabrir la app y al cambiar el reloj de Windows.
let bootPromise: Promise<string> | null = null
function boot(): Promise<string> {
  bootPromise ??= new Promise<string>((resolve, reject) => {
    execFile(
      join(system32(), 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().Ticks'],
      { timeout: 5_000, windowsHide: true, shell: false },
      (err, stdout) => {
        const value = stdout.trim()
        if (err || !/^\d{15,20}$/.test(value)) reject(new Error('boot time unavailable'))
        else resolve(value)
      }
    )
  }).catch((e: unknown) => {
    bootPromise = null
    throw e
  })
  return bootPromise
}
export async function pendingWslRestart(): Promise<boolean> {
  if (process.platform !== 'win32') return false
  const saved = readPending()
  if (saved === null) return false
  try {
    return saved === (await boot())
  } catch {
    return true
  }
}
function readPending(): string | null {
  try {
    const saved: unknown = JSON.parse(readFileSync(marker(), 'utf8'))
    return typeof saved === 'string' && /^\d+$/.test(saved) ? saved : null
  } catch {
    return null
  }
}
function savePending(value: string | null): void {
  if (value === null) rmSync(marker(), { force: true })
  else writeFileSync(marker(), JSON.stringify(value), { mode: 0o600 })
}
function run(file: string, args: string[], timeout = 20 * 60_000): Promise<number> {
  return new Promise((resolve) =>
    execFile(file, args, { shell: false, windowsHide: true, timeout, maxBuffer: 1024 * 1024 }, (err) =>
      resolve(err ? (typeof err.code === 'number' ? err.code : 1) : 0)
    )
  )
}
function elevate(script: string): Promise<number> {
  const ps = join(system32(), 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return run(ps, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedPowerShell(elevationScript(ps, script))])
}
export function createWslInstaller(o: {
  available: boolean
  policyDisabled: () => boolean
  status: () => Promise<{ state: string; detail?: string }>
}): WslInstaller {
  return new WslInstaller({
    ...o,
    platform: process.platform,
    elevated: () => detectElevated(),
    boot,
    pendingBoot: readPending,
    savePending,
    command: async (mode) => {
      if (!existsSync(join(system32(), 'wsl.exe'))) return 1
      return elevate(wslCommandScript(system32(), mode))
    },
    msi: async () => {
      const asset = pin.assets[process.arch as keyof typeof pin.assets]
      if (!asset) throw new Error('unsupported architecture')
      const dir = await mkdtemp(join(tmpdir(), 'lazunox-wsl-msi-'))
      try {
        const dest = join(dir, 'wsl.msi')
        await downloadWslMsi((url, init) => net.fetch(url, init), asset, dest)
        if (o.policyDisabled()) throw Object.assign(new Error('policy disabled'), { code: 'blocked' })
        const code = await elevate(wslMsiScript(system32(), dest, asset.sha256))
        if (code === 13) throw Object.assign(new Error('WSL hash mismatch'), { code: 'hash' })
        return code
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
  })
}
/** Solo el botón explícito de la preparación; nunca reinicia automáticamente. */
export async function restartForWsl(): Promise<{ ok: boolean }> {
  if (process.platform !== 'win32' || !(await pendingWslRestart())) return { ok: false }
  return { ok: (await run(join(system32(), 'shutdown.exe'), ['/r', '/t', '0'], 5_000)) === 0 }
}
