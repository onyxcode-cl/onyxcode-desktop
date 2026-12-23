/** Registro privado de main: los textos del modelo y los archivos del proyecto no pueden borrar la nota. */
import { createHash } from 'node:crypto'
import { readFile, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { safeWriteFile } from '../tasks/safe-write'
import { canonicalPath } from '../util/real-path'
let directory: string | undefined
let pending: Promise<unknown> = Promise.resolve()
export function configureVideoReviews(path: string): void {
  directory = path
}
const filename = (directory: string, path: string): string => join(directory, createHash('sha256').update(path).digest('hex') + '.json')
/** Los avisos se guardan y se leen por la forma del disco (mayúsculas, nombres cortos). Sin archivo, vale el texto tal cual. */
function warningsKey(path: string): string {
  try {
    return canonicalPath(path)
  } catch {
    return path
  }
}
export async function saveVideoWarnings(path: string, warnings: readonly string[]): Promise<void> {
  const dir = directory
  if (!dir) return
  const key = warningsKey(path)
  const operation = pending
    .catch(() => undefined)
    .then(async () => {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const note = warnings.slice(0, 3).map((s) => s.slice(0, 240))
      safeWriteFile(dir, filename(dir, key), Buffer.from(JSON.stringify(note)), { replace: true, refuseLinkTarget: true, mode: 0o600 })
    })
  pending = operation
  await operation
}
export async function readVideoWarnings(path: string): Promise<string[]> {
  if (!directory) {
    try {
      const { app } = await import('electron')
      directory = join(app.getPath('userData'), 'video-reviews')
    } catch {
      return []
    }
  }
  await pending.catch(() => undefined)
  try {
    const bytes = await readFile(filename(directory, warningsKey(path)))
    if (bytes.length > 4096) return []
    const entry: unknown = JSON.parse(bytes.toString())
    return Array.isArray(entry) ? entry.filter((s): s is string => typeof s === 'string').slice(0, 3) : []
  } catch {
    return []
  }
}

export const MAX_HISTORY_BYTES = 16384
/** Recorta las claves de avisos (las primeras son las más graves) hasta que el historial quepa. Conserva todos los intentos. */
export function compactHistory(history: unknown): Buffer | null {
  const whole = Buffer.from(JSON.stringify(history))
  if (whole.length <= MAX_HISTORY_BYTES) return whole
  const attempts = (history as { attempts?: unknown } | null)?.attempts
  if (!Array.isArray(attempts)) return null
  for (const [count, length] of [
    [12, 200],
    [8, 100],
    [4, 80],
    [0, 0]
  ] as const) {
    const trimmed = attempts.map((a) =>
      a && typeof a === 'object' && Array.isArray((a as { keys?: unknown }).keys)
        ? { ...a, keys: ((a as { keys: unknown[] }).keys as unknown[]).slice(0, count).map((k) => String(k).slice(0, length)) }
        : a
    )
    const bytes = Buffer.from(JSON.stringify({ ...(history as object), attempts: trimmed }))
    if (bytes.length <= MAX_HISTORY_BYTES) return bytes
  }
  return null
}

/** Historial compacto de intentos de un pedido (para volver a la mejor versión tras reiniciar la app). */
export async function saveVideoHistory(key: string, history: unknown): Promise<void> {
  const dir = directory
  if (!dir) return
  const operation = pending
    .catch(() => undefined)
    .then(async () => {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const file = filename(dir, 'historial:' + key)
      const bytes = compactHistory(history)
      // Nunca dejar en disco una versión anterior: si ni recortado cabe, se borra y se recupera solo lo que hay en memoria.
      if (!bytes) return void (await rm(file, { force: true }))
      safeWriteFile(dir, file, bytes, { replace: true, refuseLinkTarget: true, mode: 0o600 })
    })
  pending = operation
  await operation
}
export async function readVideoHistory(key: string): Promise<{ attempts: unknown[] } | undefined> {
  const dir = directory
  if (!dir) return
  await pending.catch(() => undefined)
  try {
    const bytes = await readFile(filename(dir, 'historial:' + key))
    if (bytes.length > MAX_HISTORY_BYTES) return
    const entry: unknown = JSON.parse(bytes.toString())
    const list = (entry as { attempts?: unknown })?.attempts
    if (!Array.isArray(list)) return
    const valid = list.filter((a): a is Record<string, unknown> => {
      const x = a as Record<string, unknown> | null
      return (
        !!x &&
        typeof x === 'object' &&
        typeof x.n === 'number' &&
        typeof x.composition === 'string' &&
        typeof x.digest === 'string' &&
        typeof x.score === 'number' &&
        typeof x.total === 'number' &&
        Array.isArray(x.keys) &&
        x.keys.every((k) => typeof k === 'string') &&
        (x.clean === undefined || (Array.isArray(x.clean) && x.clean.every((k) => typeof k === 'string')))
      )
    })
    return { attempts: valid.slice(-8) }
  } catch {
    return
  }
}
