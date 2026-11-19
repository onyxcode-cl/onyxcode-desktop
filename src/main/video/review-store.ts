/** Registro privado de main: los textos del modelo y los archivos del proyecto no pueden borrar la nota. */
import { createHash } from 'node:crypto'
import { readFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { safeWriteFile } from '../tasks/safe-write'
let directory: string | undefined
let pending: Promise<unknown> = Promise.resolve()
export function configureVideoReviews(path: string): void {
  directory = path
}
const filename = (directory: string, path: string): string => join(directory, createHash('sha256').update(path).digest('hex') + '.json')
export async function saveVideoWarnings(path: string, warnings: readonly string[]): Promise<void> {
  const dir = directory
  if (!dir) return
  const operation = pending
    .catch(() => undefined)
    .then(async () => {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const note = warnings.slice(0, 3).map((s) => s.slice(0, 240))
      safeWriteFile(dir, filename(dir, path), Buffer.from(JSON.stringify(note)), { replace: true, refuseLinkTarget: true, mode: 0o600 })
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
    const bytes = await readFile(filename(directory, path))
    if (bytes.length > 4096) return []
    const entry: unknown = JSON.parse(bytes.toString())
    return Array.isArray(entry) ? entry.filter((s): s is string => typeof s === 'string').slice(0, 3) : []
  } catch {
    return []
  }
}
