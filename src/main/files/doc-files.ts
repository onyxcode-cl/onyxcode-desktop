/**
 * Archivos de documento que el asistente generó en disco (tarjeta de archivo del modo Code).
 * Todo lo que llega del renderer se valida aquí: ruta absoluta, dentro de la carpeta del proyecto (con `realpath`, así un
 * enlace simbólico que escapa se rechaza), extensión de documento (nunca ejecutables) y archivo regular sin bit de ejecución.
 * El tipo y la identidad se deciden sobre la ruta real: un nombre corto de Windows (`INFORM~1.DOC`) puede ser un `.docx`.
 */
import { lstatSync, realpathSync, statSync } from 'node:fs'
import { basename, extname, isAbsolute } from 'node:path'
import { isHtmlDocName, isShortName } from '@shared/doc-files'
import { assertSafeToOpen } from '../tasks/open-policy'
import { fileVersion } from '../util/file-version'
import { canonicalPath, isInsideCanonical } from '../util/real-path'

export const DOC_FILE_EXTS = ['.xlsx', '.xlsm', '.docx', '.pptx', '.pdf', '.html', '.htm', '.mp4'] as const
const EXTS = new Set<string>(DOC_FILE_EXTS)
/** Extensiones que solo se admiten como nombre corto de una de las anteriores (`.docx` → `.DOC`). */
const ALIAS_EXTS = new Set(['.doc', '.xls', '.ppt'])

export interface DocFileInfo {
  /** Ruta del archivo: la que pidió el renderer, salvo que llegara con la extensión recortada de un nombre corto. */
  path: string
  name: string
  bytes: number
  /** Solo MP4: distingue dos exportaciones a la misma ruta. */
  version?: string
}

export class DocFileError extends Error {}

/** Valida y resuelve; lanza `DocFileError` si no es un documento permitido dentro de `root`. `path` del resultado es la ruta real larga. */
export function resolveDocFile(root: string, path: string): DocFileInfo {
  if (typeof path !== 'string' || !path || path.includes('\0') || !isAbsolute(path)) throw new DocFileError('Ruta inválida')
  const asked = extname(path).toLowerCase()
  if (!EXTS.has(asked) && !ALIAS_EXTS.has(asked)) throw new DocFileError('Tipo de archivo no permitido')
  let real: string
  // Forma del disco: es la que decide la extensión (en Windows `INFORM~1.EXE` esconde el nombre completo) y la contención.
  let canonical: string
  let inside: boolean
  let link: boolean
  try {
    real = realpathSync(path)
    canonical = canonicalPath(real) // a partir de `real`, no de `path`: un enlace cambiado entre medias no separa lo autorizado de lo devuelto
    inside = canonical !== canonicalPath(root) && isInsideCanonical(root, canonical)
    link = lstatSync(path).isSymbolicLink()
  } catch {
    throw new DocFileError('El archivo no existe')
  }
  // La extensión también se comprueba sobre la ruta real (un enlace «a.pdf» hacia «x.sh» se rechaza).
  const ext = extname(canonical).toLowerCase()
  if (!EXTS.has(ext)) throw new DocFileError('Tipo de archivo no permitido')
  // «.doc» solo vale si es el mismo archivo con su nombre corto, no un enlace que apunta a otro.
  if (ALIAS_EXTS.has(asked) && (link || ext.slice(0, 4) !== asked)) throw new DocFileError('Tipo de archivo no permitido')
  // El detector no puede juzgar el nombre de una página que le llega abreviada.
  if (isShortName(path) && /^\.html?$/.test(ext) && !isHtmlDocName(canonical)) throw new DocFileError('No es un documento')
  if (!inside) throw new DocFileError('El archivo está fuera de la carpeta del proyecto')
  const st = statSync(real, { bigint: true })
  if (!st.isFile()) throw new DocFileError('No es un archivo')
  try {
    assertSafeToOpen(canonical)
  } catch {
    throw new DocFileError('Archivo no seguro para abrir')
  }
  return { path: canonical, name: basename(canonical), bytes: Number(st.size), ...(ext === '.mp4' ? { version: fileVersion(st) } : {}) }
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
      // El renderer reconoce su propia ruta y main revalida al abrir. Con la extensión recortada va la larga: el visor elige por ella.
      out.push({ ...info, path: ALIAS_EXTS.has(extname(p).toLowerCase()) ? info.path : p })
    } catch {
      // candidato inválido o inexistente: sin tarjeta
    }
  }
  return out
}
