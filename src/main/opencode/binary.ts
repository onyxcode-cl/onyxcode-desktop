/**
 * Detección y validación del binario de OpenCode: `execFile` SIN shell, entorno mínimo, cwd neutro y
 * timeout corto. Nunca instala nada.
 */
import { t } from '@shared/i18n'
import { execFile } from 'node:child_process'
import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { tmpdir } from 'node:os'
import { OPENCODE_SDK_VERSION } from '@shared/opencode-links'
import type { OpencodeInfo, OpencodeSource } from '@shared/types'
import { app } from 'electron'
import { minimalEnv } from '../process/child-env'
import { testLauncher } from './test-launcher'

function appIsPackaged(): boolean {
  try {
    return app.isPackaged === true
  } catch {
    return false
  }
}

const VERSION_TIMEOUT_MS = 5_000
const SEMVER = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/

/** Extrae el primer número de versión de la salida de `--version` (null si no hay). */
export function parseVersion(output: string): string | null {
  return SEMVER.exec(output)?.[0] ?? null
}

/** Compatible = misma versión mayor y menor que el SDK (el parche puede diferir). */
export function isCompatible(version: string | null, sdk: string = OPENCODE_SDK_VERSION): boolean {
  if (!version) return false
  const [a, b] = version.split('.')
  const [c, d] = sdk.split('.')
  return a === c && b === d
}

/** Entorno de la sonda: XDG_* en un temporal para que `--version` no cree carpetas en los datos del CLI del usuario. */
export function probeEnv(): Record<string, string> {
  const root = join(tmpdir(), 'lazunox-version-probe')
  return minimalEnv({
    XDG_DATA_HOME: join(root, 'data'),
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_CACHE_HOME: join(root, 'cache'),
    XDG_STATE_HOME: join(root, 'state')
  })
}

/** Ejecuta `<bin> --version`; devuelve la salida recortada (stdout, o stderr si stdout está vacío). */
export function runVersion(bin: string, timeoutMs = VERSION_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    // Solo pruebas: el falso `.mjs` se ejecuta con node en Windows (nunca empaquetado).
    const exec = testLauncher(bin, ['--version'], { isPackaged: appIsPackaged() })
    execFile(
      exec.command,
      exec.args,
      { env: probeEnv(), cwd: tmpdir(), timeout: timeoutMs, maxBuffer: 64 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) return reject(err)
        resolve((stdout.toString().trim() || stderr.toString().trim()).slice(0, 500))
      }
    )
  })
}

export type BinaryCheck = { ok: true; path: string; output: string; version: string | null } | { ok: false; error: string }

/**
 * Valida un binario elegido por el usuario: ruta absoluta, archivo regular, ejecutable y que
 * `--version` termine bien e imprima algo.
 */
export async function validateOpencodeBin(path: string, timeoutMs = VERSION_TIMEOUT_MS): Promise<BinaryCheck> {
  if (typeof path !== 'string' || !path || path.includes('\0') || !isAbsolute(path)) return { ok: false, error: t('merr.bin.invalidPath') }
  let real: string
  try {
    real = realpathSync(path)
    if (!statSync(real).isFile()) return { ok: false, error: t('merr.bin.notFile') }
  } catch {
    return { ok: false, error: t('merr.bin.notExist') }
  }
  try {
    accessSync(real, constants.X_OK)
  } catch {
    return { ok: false, error: t('merr.bin.notExecutable') }
  }
  try {
    const output = await runVersion(real, timeoutMs)
    if (!output) return { ok: false, error: t('merr.bin.noVersion') }
    return { ok: true, path, output, version: parseVersion(output) }
  } catch {
    return { ok: false, error: t('merr.bin.versionFailed') }
  }
}

/** Binario elegido por la resolución y de dónde sale. */
export interface ResolvedOpencode {
  path: string
  source: OpencodeSource
  /** Solo si ya está en marcha: versión que declaró al arrancar, o null si no dijo ninguna. El archivo del disco puede ser ya otro. */
  version?: string | null
}

export interface PickInput {
  /** `OPENCODE_BIN`. */
  env?: string
  /** `settings.opencodeBin`. */
  configured?: string
  /** Busca el CLI del usuario (PATH y carpetas habituales). Solo se llama si nada anterior sirve. */
  findCli: () => string | null
  /** Binario embebido presente (solo empaquetado), o null. */
  bundled: string | null
  isExecutable: (path: string) => boolean
}

/**
 * Orden de resolución: `OPENCODE_BIN` → `settings.opencodeBin` → embebido → CLI del usuario. Lo que la persona eligió
 * (entorno o ruta) se respeta; un CLI que solo está en el PATH nunca sustituye al embebido, diga la versión que diga: dos
 * motores distintos pueden declarar el mismo número. Sin embebido (desarrollo) se usa el CLI.
 */
export function pickOpencode(i: PickInput): ResolvedOpencode | null {
  if (i.env && i.isExecutable(i.env)) return { path: i.env, source: 'env' }
  if (i.configured && i.isExecutable(i.configured)) return { path: i.configured, source: 'settings' }
  if (i.bundled) return { path: i.bundled, source: 'bundled' }
  const cli = i.findCli()
  return cli ? { path: cli, source: 'cli' } : null
}

/**
 * Estado del binario que la app usa o usaría ahora (`find` inyectado para poder probarlo). Con uno ya en marcha (`version` presente) no se
 * ejecuta nada: `--version` solo se pregunta al que todavía no arrancó.
 */
export async function getOpencodeInfo(find: () => string | ResolvedOpencode | null, bundledAvailable = false): Promise<OpencodeInfo> {
  const found = find()
  if (!found) {
    return { found: false, path: null, source: null, version: null, sdkVersion: OPENCODE_SDK_VERSION, compatible: false, bundledAvailable }
  }
  const { path, source, version: running }: ResolvedOpencode = typeof found === 'string' ? { path: found, source: 'cli' } : found
  let version = running ? parseVersion(running) : null
  if (running === undefined) {
    try {
      version = parseVersion(await runVersion(path))
    } catch {
      version = null
    }
  }
  return { found: true, path, source, version, sdkVersion: OPENCODE_SDK_VERSION, compatible: isCompatible(version), bundledAvailable }
}
