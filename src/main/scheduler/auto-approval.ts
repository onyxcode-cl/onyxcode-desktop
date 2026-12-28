import { statSync } from 'node:fs'
import { join } from 'node:path'
import { isRoutineWebRequest } from '@shared/approval-mode'
import { looksLikeInjection } from '@shared/injection-patterns'
import type { RoutineMode } from '@shared/ipc-tasks'
import { isSensitiveEditPath } from '@shared/permission-suggestion'
import { isProtectedPermission } from '@shared/protected-path'
import { resolveChatFile } from '../files/chat-files'
import { isSensitivePath } from '../remote/path-guard'
import { canonicalPath, hasNoLinks } from '../util/real-path'

interface Request {
  permission: string
  patterns: string[]
  metadata?: Record<string, unknown>
}

/** Lectura de un único documento de la carpeta de trabajo. No concede una carpeta ni lee sus bytes. */
function localDocument(path: string, folder: string, directory: string): boolean {
  // En Windows el motor puede nombrar la carpeta dentro de la distro. Solo se acepta su prefijo exacto.
  if (directory.startsWith('/') && path.includes('\\')) return false
  const prefix = directory.replace(/\\/g, '/').replace(/\/+$/, '') + '/'
  if (prefix === '/' || /^[a-z]:\/$/i.test(prefix)) return false
  const raw = path.replace(/\\/g, '/')
  const relative = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw
  if (relative.split('/').some((s) => !/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(s) || /[. ]$/.test(s))) return false
  if (!/\.(?:md|markdown|txt|csv|tsv|pdf|docx|xlsx|pptx)$/i.test(relative)) return false
  if (/secret|token|password|passwd|credencial|credential|contrase[ñn]a|private.?key|api.?key|\.env\b/i.test(relative)) return false
  try {
    const root = canonicalPath(folder)
    const target = join(root, relative)
    if (!hasNoLinks(target) || isSensitivePath(target) || isSensitiveEditPath(target)) return false
    const file = resolveChatFile([root], target)
    return file.canView && !isSensitivePath(file.path) && statSync(file.path).nlink === 1
  } catch {
    return false
  }
}

/** Excepciones de Aprobar por mí para la raíz de una rutina. Nunca comandos, conectores ni escrituras. */
export function isRoutineAutoRequest(p: Request, run: { mode: RoutineMode; folder: string; directory: string }): boolean {
  if (!Array.isArray(p.patterns) || p.patterns.length !== 1 || isProtectedPermission(p.metadata)) return false
  const value = p.patterns[0]
  if (typeof value !== 'string' || !value || value.length > 4096 || looksLikeInjection(value)) return false
  const md = p.metadata ?? {}
  if (typeof md !== 'object' || Array.isArray(md) || looksLikeInjection(JSON.stringify(md))) return false
  if (
    md.command !== undefined ||
    (md.externalDirectories !== undefined && (!Array.isArray(md.externalDirectories) || md.externalDirectories.length))
  )
    return false
  if (p.permission === 'read') {
    if (run.mode === 'chat' || [md.filepath, md.filePath, md.path].some((v) => v !== undefined && v !== value)) return false
    return localDocument(value, run.folder, run.directory)
  }
  if ([md.query, md.url].some((v) => v !== undefined && v !== value)) return false
  return isRoutineWebRequest(p.permission, p.patterns)
}
