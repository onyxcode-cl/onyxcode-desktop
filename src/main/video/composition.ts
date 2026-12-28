/** Copia acotada de contenido no confiable. Nunca se ejecuta ni se carga configuración del proyecto. */
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, opendir, realpath, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { relativeInputPath } from '../documents/input-path'
import { isInside } from '../documents/output-path'
import { hasNoLinks } from '../util/real-path'

export const MAX_COMPOSITION_FILES = 256
export const MAX_COMPOSITION_BYTES = 128 * 1024 * 1024
export const MAX_ASSET_BYTES = 32 * 1024 * 1024
const noFollow = process.platform === 'darwin' ? 0x20000000 : (constants.O_NOFOLLOW ?? 0)
const allowed = /\.(html|js|mjs|css|json|png|jpe?g|webp|gif|svg|woff2?|ttf|otf|mp3|wav|aac|ogg|m4a|mp4|webm)$/i
/** Cuadros y hoja que la propia app deja al revisar: con el index.html en la raíz del proyecto no son parte de la composición ni cambian su huella. */
const reviewFrames = /^\.lazunox[\\/]trabajo[\\/]video[\\/][0-9a-f]{16}$/
/** Carpetas que la app crea para guardar esos cuadros. */
const appFolders = /^\.lazunox(?:[\\/]trabajo(?:[\\/]video)?)?$/
/** Lo que la app pone en la carpeta de la persona: no gasta su presupuesto de archivos. `path` relativo, con los separadores de cualquier sistema. */
export const appEntry = (path: string): 'cuadros' | 'carpeta' | undefined =>
  reviewFrames.test(path) ? 'cuadros' : appFolders.test(path) ? 'carpeta' : undefined
/** Tope de seguridad del recorrido: cuenta todo lo que se encuentra, también lo que se excluye. */
export const MAX_WALK_ENTRIES = 4096
const invalid = (): Error => new Error('La composición debe estar dentro de su carpeta, sin enlaces y con archivos normales.')

/** Sin `dest` solo calcula la huella: comprueba que una versión revisada sigue igual en disco. */
export async function copyComposition(
  root: string,
  input: unknown,
  dest: string | undefined,
  signal: AbortSignal
): Promise<{ entry: string; digest: string }> {
  const files: string[] = []
  const parts = relativeInputPath(input)
  if (parts.at(-1) !== 'index.html') throw new Error('La composición debe ser un index.html relativo a su carpeta.')
  const anchor = await realpath(root)
  let source = anchor
  for (const segment of parts.slice(0, -1)) {
    source = join(source, segment)
    const st = await lstat(source)
    if (!st.isDirectory() || st.isSymbolicLink() || !hasNoLinks(source)) throw invalid()
  }
  const base = source
  let entries = 0
  let walked = 0
  let total = 0
  const walk = async (dir: string, depth: number): Promise<void> => {
    signal.throwIfAborted()
    if (depth > 8) throw new Error('La composición tiene demasiados niveles.')
    if (!hasNoLinks(dir) || !isInside(base, dir)) throw invalid()
    const before = await lstat(dir)
    if (!before.isDirectory() || before.isSymbolicLink()) throw invalid()
    // opendir no lee archivos; la identidad de cada archivo se comprueba DESPUÉS de abrirlo.
    for await (const entry of await opendir(dir)) {
      const name = entry.name
      if (++walked > MAX_WALK_ENTRIES) throw new Error('La carpeta de la composición tiene demasiados elementos.')
      const file = join(dir, name)
      const path = relative(base, file)
      const out = dest && join(dest, path)
      const st = await lstat(file)
      if (st.isSymbolicLink()) throw invalid()
      const own = st.isDirectory() ? appEntry(path) : undefined
      if (own === 'cuadros') continue
      if (!own && ++entries > MAX_COMPOSITION_FILES) throw new Error('La composición supera el límite de 256 entradas.')
      if (st.isDirectory()) {
        if (out) await mkdir(out, { mode: 0o700 })
        await walk(file, depth + 1)
        continue
      }
      if (!st.isFile() || st.nlink !== 1 || !allowed.test(name)) throw invalid()
      if (
        st.size > (/\.(mp3|m4a|wav|aac|ogg)$/i.test(name) ? 50 * 1024 * 1024 : MAX_ASSET_BYTES) ||
        total + st.size > MAX_COMPOSITION_BYTES
      )
        throw new Error('La composición supera el límite de tamaño.')
      const fh = await open(file, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0))
      try {
        const opened = await fh.stat()
        if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== st.dev || opened.ino !== st.ino || opened.size !== st.size)
          throw invalid()
        // Lectura acotada incluso si el archivo crece después del stat.
        const bytes = Buffer.alloc(st.size + 1)
        let count = 0
        while (count < bytes.length) {
          signal.throwIfAborted()
          const chunk = await fh.read(bytes, count, bytes.length - count, count)
          if (!chunk.bytesRead) break
          count += chunk.bytesRead
        }
        const after = await fh.stat()
        if (
          count !== st.size ||
          after.size !== st.size ||
          after.mtimeMs !== opened.mtimeMs ||
          after.ctimeMs !== opened.ctimeMs ||
          !hasNoLinks(dirname(file))
        )
          throw invalid()
        total += count
        // Usa los mismos bytes que llegan al worker. El orden de opendir no es estable.
        files.push(JSON.stringify([path, createHash('sha256').update(bytes.subarray(0, count)).digest('hex')]))
        if (out) await writeFile(out, bytes.subarray(0, count), { flag: 'wx', mode: 0o400 })
      } finally {
        await fh.close()
      }
    }
    const after = await lstat(dir)
    if (after.dev !== before.dev || after.ino !== before.ino || !hasNoLinks(dir)) throw invalid()
  }
  await walk(base, 0)
  const entry = join(dest ?? base, 'index.html')
  if (!(await lstat(entry)).isFile()) throw invalid()
  return { entry, digest: createHash('sha256').update(JSON.stringify(files.sort())).digest('hex') }
}
