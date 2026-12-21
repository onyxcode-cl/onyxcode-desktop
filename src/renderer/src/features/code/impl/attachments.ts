import { classifyFile } from '@shared/attach-classify'
import { t } from '@shared/i18n'
import { toChatAttachment } from '../../../lib/attachments'
import { mentionMime } from './mention-mime'
import type { FileAttachment } from './types'

let seq = 0

/** El motor abre la URL con fileURLToPath. La ruta de origen y el texto de la mención siguen siendo literales. */
export function codeMentionPart(directory: string, relative: string, start: number) {
  const drive = /^[a-z]:[/\\]/i.test(directory)
  const unc = directory.startsWith('\\\\') || directory.startsWith('//')
  const windows = drive || unc
  const base = directory.replace(windows ? /[/\\]+$/ : /\/+$/, '')
  const path = base + '/' + relative
  const segments = (windows ? path.replaceAll('\\', '/') : path).split('/')
  // Conservar la unidad (C:) o el servidor UNC. En POSIX la barra inversa pertenece al nombre.
  const prefix = unc ? 'file:' : drive ? 'file:///' : 'file://'
  const url = prefix + segments.map((s, i) => (drive && i === 0 ? s : encodeURIComponent(s.toWellFormed()))).join('/')
  const value = '@' + relative
  return {
    type: 'file' as const,
    mime: mentionMime(relative),
    filename: segments.at(-1) ?? relative,
    url,
    source: { type: 'file' as const, path, text: { value, start, end: start + value.length } }
  }
}

/** Adjuntos de escritorio: los archivos que necesitan herramientas se comparten por referencia, sin leer sus bytes. */
export async function toCodeAttachment(file: File): Promise<FileAttachment> {
  const classified = classifyFile(file)
  if (classified && classified.kind !== 'office') return toChatAttachment(file)
  const paths = (window as Window & { lzxPaths?: { forFile: (file: File) => string } }).lzxPaths
  const path = paths?.forFile(file) || undefined
  seq += 1
  return {
    id: `att-ref-${Date.now()}-${seq}`,
    name: file.name || t('code.composer.fileDefault'),
    mime: file.type || 'application/octet-stream',
    url: '',
    reference: { path }
  }
}

/** La referencia es texto normal: el motor abrirá la ruta solo si decide usar una herramienta. */
export function codeAttachmentPart(
  a: FileAttachment
): { type: 'text'; text: string } | { type: 'file'; mime: string; filename: string; url: string } {
  if (a.reference) {
    return {
      type: 'text',
      text: a.reference.path
        ? t('code.composer.fileReference', { name: a.name, path: a.reference.path })
        : t('code.composer.fileReferenceNoPath', { name: a.name })
    }
  }
  return { type: 'file', mime: a.mime, filename: a.name, url: a.url }
}
