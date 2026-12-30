import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { InstallErrorCode } from '@shared/update-install'
import { compareSemver, parseSemver } from '@shared/update-check'

/** Carpeta de trabajo del actualizador dentro de userData. */
export function updateDir(userData: string): string {
  return join(userData, 'update')
}

/**
 * Marcadores de arranque que lee swap.sh: `booting-<ver>` (PID de esta app) al empezar y `boot-ok-<ver>`
 * cuando la ventana principal cargó Y el renderer lo confirmó. Sin el lock de instancia única no se
 * escribe nada. En un build de prueba, `failBoot` impide escribir `boot-ok` (rollback forzado).
 */
export class BootMarkers {
  private isLoaded = false
  private isConfirmed = false
  private written = false

  constructor(
    private readonly dir: string,
    private readonly version: string,
    private readonly pid: number,
    private readonly failBoot = false
  ) {}

  begin(): void {
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 })
      writeFileSync(join(this.dir, `booting-${this.version}`), `${this.pid}\n`, { mode: 0o600 })
    } catch (err) {
      console.warn('[update] no se pudo escribir el marcador de arranque:', err)
    }
  }

  loaded(): void {
    this.isLoaded = true
    this.maybeWrite()
  }

  confirmed(): void {
    this.isConfirmed = true
    this.maybeWrite()
  }

  private maybeWrite(): void {
    if (this.written || !this.isLoaded || !this.isConfirmed) return
    if (this.failBoot) return
    this.written = true
    try {
      writeFileSync(join(this.dir, `boot-ok-${this.version}`), `${this.pid}\n`, { mode: 0o600 })
    } catch (err) {
      console.warn('[update] no se pudo escribir boot-ok:', err)
    }
  }
}

export interface SwapResult {
  version: string
  ok: boolean
  rolledBack: boolean
  error: string
}

export function swapErrorCode(result: SwapResult): InstallErrorCode | null {
  if (result.ok) return null
  if (result.error === 'restore-failed') return 'restore-failed'
  return result.rolledBack ? 'rolled-back' : 'install'
}

// La ausencia de archivo es normal tras consumir el resultado. Un fallo de lectura no lo es.
type SwapRecord = SwapResult | 'unreadable' | 'pending' | 'abandoned' | null

// La señal 0 solo consulta si existe el proceso. Un permiso insuficiente o un PID reutilizado
// no autorizan a quitar la marca. Si acaba entre la lectura y la consulta, manda el resultado nuevo.
function checkWriter(dir: string, text: string, pid: unknown): SwapRecord {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid < 2 || pid > 0x7fffffff) return 'unreadable'
  try {
    process.kill(pid, 0)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
      const latest = readFileSync(join(dir, 'result.json'), 'utf8')
      return latest === text ? 'abandoned' : parseRecord(latest)
    }
  }
  return 'pending'
}

export function readSwapRecord(dir: string): SwapRecord {
  let text: string
  try {
    text = readFileSync(join(dir, 'result.json'), 'utf8')
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'unreadable'
  }
  return parseRecord(text, dir)
}

function parseRecord(text: string, dir?: string): SwapRecord {
  try {
    const raw = JSON.parse(text) as Record<string, unknown>
    const { version, ok, rolledBack, error } = raw
    if (
      typeof version !== 'string' ||
      version.length > 64 ||
      !parseSemver(version) ||
      typeof ok !== 'boolean' ||
      typeof rolledBack !== 'boolean' ||
      typeof error !== 'string' ||
      error.length > 64
    )
      return 'unreadable'
    if (ok && (rolledBack || error !== '')) return 'unreadable'
    if (
      !ok &&
      !['swap-pending', 'restore-failed', 'pid-timeout', 'backup-failed', 'boot-timeout', 'replace-failed', 'swap-error'].includes(error)
    )
      return 'unreadable'
    if (error === 'swap-pending') {
      if (rolledBack) return 'unreadable'
      return dir ? checkWriter(dir, text, raw.swapPid) : 'pending'
    }
    return { version, ok, rolledBack, error }
  } catch {
    return 'unreadable'
  }
}

/** Solo resultados definitivos. Para decidir si se puede limpiar o reemplazar, usar readSwapRecord. */
export function readSwapResult(dir: string): SwapResult | null {
  const record = readSwapRecord(dir)
  return typeof record === 'string' ? null : record
}

export function clearSwapResult(dir: string): void {
  try {
    rmSync(join(dir, 'result.json'), { force: true })
  } catch {
    // En Windows puede seguir abierto brevemente. Se vuelve a leer al iniciar.
  }
}

/** Tras un fallo de restauración, otro intento podría sobrescribir result.json y desproteger el único respaldo. */
export function hasRecoveryBackup(appPath: string | null, win: boolean): boolean {
  if (!appPath) return true
  const prefix = win ? '.lazunox.bak-' : '.lazunox.app.bak-'
  try {
    return readdirSync(dirname(appPath)).some((name) => name.toLowerCase().startsWith(prefix))
  } catch {
    // Si no podemos descartar que siga ahí, la recuperación requiere intervención manual.
    return true
  }
}

/**
 * Limpieza al iniciar. Si esta versión YA había arrancado bien en una sesión anterior (existe su
 * `boot-ok`), se borran las copias de seguridad y restos de intentos fallidos junto a la .app, los
 * marcadores de otras versiones, los stagings antiguos y los scripts copiados. Nunca lanza.
 */
export function cleanupAfterBoot(o: {
  dir: string
  /** macOS: ruta de la .app. Windows: carpeta de instalación (…\Lazunox). */
  appPath: string | null
  version: string
  /** Por defecto `darwin` (compatibilidad); en Windows se limpian las carpetas hermanas `.Lazunox.(bak|failed|staging)-<ver>`. */
  platform?: 'darwin' | 'win32'
}): { removed: string[] } {
  const removed: string[] = []
  const rm = (p: string): void => {
    try {
      rmSync(p, { recursive: true, force: true })
      removed.push(p)
    } catch {
      /* se reintenta en el próximo inicio */
    }
  }
  try {
    if (!existsSync(join(o.dir, `boot-ok-${o.version}`))) return { removed }
    // Una marca histórica no acredita que el último intento haya recuperado la app.
    const pending = readSwapRecord(o.dir)
    if (typeof pending === 'string' || (pending && swapErrorCode(pending) === 'restore-failed')) return { removed }
    if (o.platform === 'win32') {
      // Solo corre en Windows, donde las funciones de `node:path` ya son las de win32 (en las pruebas, las del sistema).
      if (o.appPath && basename(o.appPath).toLowerCase() === 'lazunox') {
        const parent = dirname(o.appPath)
        for (const n of readdirSync(parent)) {
          if (/^\.Lazunox\.(bak|failed|staging)-[0-9A-Za-z.+-]{1,64}$/.test(n)) rm(join(parent, n))
        }
      }
    } else if (o.appPath && basename(o.appPath) === 'Lazunox.app') {
      const parent = dirname(o.appPath)
      for (const n of readdirSync(parent)) {
        if (/^\.Lazunox\.app\.(bak|failed)-[0-9A-Za-z.+-]{1,64}$/.test(n)) rm(join(parent, n))
      }
    }
    for (const n of readdirSync(o.dir)) {
      const m = /^(booting|boot-ok)-(.+)$/.exec(n)
      if (m && m[2] !== o.version) rm(join(o.dir, n))
    }
    const cur = parseSemver(o.version)
    const staging = join(o.dir, 'staging')
    if (existsSync(staging)) {
      for (const n of readdirSync(staging)) {
        const v = parseSemver(n)
        if (!cur || !v || compareSemver(v, cur) <= 0) rm(join(staging, n))
      }
    }
    const run = join(o.dir, 'run')
    if (existsSync(run)) for (const n of readdirSync(run)) rm(join(run, n))
  } catch {
    /* sin limpieza esta vez */
  }
  return { removed }
}
