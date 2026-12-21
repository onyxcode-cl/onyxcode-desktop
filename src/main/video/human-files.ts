/** Solo los archivos nombrados por el mensaje humano, dentro de la carpeta concedida. */
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { join, relative, isAbsolute } from 'node:path'
import { relativeInputPath } from '../documents/input-path'

export async function humanFileText(root: string, request: string): Promise<string> {
  const marker = '\n\nArchivos adjuntos (ya copiados en la carpeta de la tarea):\n'
  const section = request.split(marker).slice(1).join('\n')
  if (!section) return ''
  const anchor = await realpath(root)
  const result: string[] = []
  let total = 0
  for (const match of [...section.matchAll(/^- (.+)$/gm)].slice(0, 24)) {
    try {
      const parts = relativeInputPath(match[1])
      if (!/\.(?:txt|md|csv|tsv|json|html?|xml|rtf|docx|xlsx|pptx|odt|ods|odp)$/i.test(parts.at(-1)!)) continue
      const walk = async () => {
        let path = anchor
        const ids: string[] = []
        for (const [i, part] of parts.entries()) {
          path = join(path, part)
          const st = await lstat(path)
          if (st.isSymbolicLink() || (i < parts.length - 1 ? !st.isDirectory() : !st.isFile() || st.nlink !== 1)) throw Error('enlace')
          ids.push(`${st.dev}:${st.ino}`)
        }
        return { path, ids }
      }
      const before = await walk()
      const path = before.path
      const real = await realpath(path),
        rel = relative(anchor, real)
      if (rel.startsWith('..') || isAbsolute(rel)) continue
      const file = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      try {
        const stat = await file.stat()
        if (
          `${stat.dev}:${stat.ino}` !== before.ids.at(-1) ||
          !stat.isFile() ||
          stat.nlink !== 1 ||
          stat.size > 4 * 1024 * 1024 ||
          total + stat.size > 8 * 1024 * 1024
        )
          continue
        const bytes = Buffer.alloc(stat.size)
        const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
        const after = await file.stat()
        const walked = await walk()
        if (
          bytesRead !== stat.size ||
          walked.ids.join('|') !== before.ids.join('|') ||
          after.size !== stat.size ||
          after.mtimeMs !== stat.mtimeMs
        )
          continue
        total += stat.size
        if (/\.(?:rtf|docx|xlsx|pptx|odt|ods|odp)$/i.test(path)) {
          const { extractOfficeBody } = await import('../files/office-extract')
          const extracted = await extractOfficeBody({ name: parts.at(-1)!, base64: bytes.toString('base64') })
          if (extracted.ok) result.push(extracted.body)
        } else if (!bytes.includes(0)) result.push(bytes.toString('utf8'))
      } finally {
        await file.close()
      }
    } catch {
      /* Un adjunto ausente o no admitido no aporta evidencia. */
    }
  }
  return result.join('\n').slice(0, 1024 * 1024)
}
