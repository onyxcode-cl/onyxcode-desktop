/**
 * Archivos de documento que el asistente generó en disco (tarjeta de archivo del modo Code).
 * Todo lo que llega del renderer se valida aquí: ruta absoluta, dentro de la carpeta del proyecto (con `realpath`, así un
 * enlace simbólico que escapa se rechaza), extensión de documento (nunca ejecutables) y archivo regular sin bit de ejecución.
 */
import { realpathSync, statSync } from 'node:fs'
import { basename, extname, isAbsolute } from 'node:path'
import { assertSafeToOpen } from '../tasks/open-policy'
import { canonicalPath, isInsideCanonical } from '../util/real-path'

export const DOC_FILE_EXTS = ['.xlsx', '.xlsm', '.docx', '.pptx', '.pdf', '.html', '.htm', '.mp4'] as const
const EXTS = new Set<string>(DOC_FILE_EXTS)

export interface DocFileInfo {
  /** Ruta del archivo (la misma que pidió el renderer). */
  path: string
  name: string
  bytes: number
}

export class DocFileError extends Error {}

/** Valida y resuelve; lanza `DocFileError` si no es un documento permitido dentro de `root`. `path` del resultado es la ruta real. */
export function resolveDocFile(root: string, path: string): DocFileInfo {
  if (typeof path !== 'string' || !path || path.includes('\0') || !isAbsolute(path)) throw new DocFileError('Ruta inválida')
  if (!EXTS.has(extname(path).toLowerCase())) throw new DocFileError('Tipo de archivo no permitido')
  let real: string
  // Forma del disco: es la que decide la extensión (en Windows `INFORM~1.EXE` esconde el nombre completo) y la contención.
  let canonical: string
  let inside: boolean
  try {
    real = realpathSync(path)
    canonical = canonicalPath(real) // a partir de `real`, no de `path`: un enlace cambiado entre medias no separa lo autorizado de lo devuelto
    inside = canonical !== canonicalPath(root) && isInsideCanonical(root, canonical)
  } catch {
    throw new DocFileError('El archivo no existe')
  }
  // La extensión también se comprueba sobre la ruta real (un enlace «a.pdf» hacia «x.sh» se rechaza).
  if (!EXTS.has(extname(canonical).toLowerCase())) throw new DocFileError('Tipo de archivo no permitido')
  if (!inside) throw new DocFileError('El archivo está fuera de la carpeta del proyecto')
  const st = statSync(real)
  if (!st.isFile()) throw new DocFileError('No es un archivo')
  try {
    assertSafeToOpen(canonical)
  } catch {
    throw new DocFileError('Archivo no seguro para abrir')
  }
  return { path: real, name: basename(real), bytes: st.size }
}

/** Información de los candidatos que sí son válidos (los demás se omiten en silencio). Máximo 40. */
export function docFilesInfo(root: string, paths: string[]): DocFileInfo[] {
  const out: DocFileInfo[] = []
  const seen = new Set<string>()
  for (const p of paths.slice(0, 40)) {
    try {
      const info = resolveDocFile(root, p)
      if (seen.has(info.path)) continue
      seen.add(info.path)
      out.push({ ...info, path: p }) // el renderer reconoce su propia ruta; main revalida al abrir
    } catch {
      // candidato inválido o inexistente: sin tarjeta
    }
  }
  return out
}
