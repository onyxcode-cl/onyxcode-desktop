/**
 * Detector de documentos generados en disco (Excel, Word, PowerPoint, PDF, HTML) en un turno del asistente de Code.
 * Función pura: devuelve rutas CANDIDATAS (absolutas, sin duplicados); main comprueba que existen, que están dentro del
 * proyecto y que son documentos (`files:docInfo`). Fuentes: herramientas de escritura/edición, salida (y redirecciones) de
 * comandos y rutas mencionadas en el texto del asistente.
 */
import type { Part } from '@opencode-ai/sdk/v2/client'

const EXT = 'xlsx|xlsm|docx|pptx|pdf|html|htm|mp4'
/**
 * El nombre corto 8.3 de Windows recorta la extensión a tres letras: `Informe anual.docx` puede llegar como `INFORM~7.DOC`. Solo se propone
 * con la forma `~número`; main decide con la ruta real si detrás hay un documento admitido (un `.doc` de verdad no lo es).
 */
const ALIAS_EXT = '(?<=~\\d{1,6}\\.)(?:doc|xls|ppt)(?![\\w\\\\/])'
const EXT_END = `(?:(?:${EXT})(?![\\w])|${ALIAS_EXT})`
const SHORT_NAME = /^(?=[^.]{2,8}(?:\.|$))[^. ]*~\d{1,6}(?:\.[^. ]{1,3})?$/
/** Ruta absoluta (posix o con unidad de Windows) que termina en una extensión de documento; admite espacios y acentos. */
const ABS_RE = new RegExp(`(?:(?<![\\w/.~:-])\\/|(?<![\\w])[A-Za-z]:[\\\\/])[^\\n"'\`<>|*?]{0,300}?\\.${EXT_END}`, 'gi')
/** Palabra suelta (sin espacios) con extensión de documento: sirve para rutas relativas en la salida de un comando. */
const TOKEN_RE = new RegExp(`[^\\s"'\`<>|*?:()\\[\\]{},;]+\\.${EXT_END}`, 'gi')
/** Destino de una redirección o de `-o`/`--output` en el texto de un comando. */
const REDIR_RE = new RegExp(`(?:\\s>>?|\\s-o|\\s--(?:output|outfile|out|to))[\\s=]+["']?([^\\s"'<>|;&]+\\.${EXT_END})`, 'gi')

const WRITE_TOOLS = new Set(['write', 'edit', 'multiedit'])
const PATCH_TOOLS = new Set(['patch', 'apply_patch'])

/** Los nombres MCP pueden llevar el prefijo del servidor. */
export const isDocumentTool = (name: string): boolean =>
  /(?:^|_)(?:documentos_(?:crear|renderizar|exportar_pdf|preparar_html)|video_render)$/.test(name)

const isAbs = (p: string): boolean => p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p)
/** Un `.html` solo cuenta como documento si su nombre dice que lo es (el `index.html` de una web no merece tarjeta). */
const HTML_DOC_NAME = /presenta|slide|deck|diapositiv|keynote|informe|report|propuesta|pitch|resumen|brochure/i
const baseName = (p: string): string => p.split(/[\\/]/).pop() ?? ''
/** ¿El último nombre de la ruta tiene la forma de un nombre corto de Windows? */
export const isShortName = (p: string): boolean => SHORT_NAME.test(baseName(p))
export const isHtmlDocName = (p: string): boolean => HTML_DOC_NAME.test(baseName(p))
const isDocPath = (p: string): boolean => {
  // Un nombre corto no conserva ni la extensión entera ni el nombre: esas dos reglas las aplica main sobre la ruta real.
  const alias = /^[A-Za-z]:/.test(p) && isShortName(p)
  if (alias && /\.(?:doc|xls|ppt)$/i.test(p)) return true
  if (!new RegExp(`\\.(?:${EXT})$`, 'i').test(p)) return false
  if (/\.html?$/i.test(p)) return alias || isHtmlDocName(p)
  return true
}

/** Normaliza `.` y `..` y las barras repetidas (sin tocar el disco). */
export function normalizeAbs(p: string): string {
  const win = /^[A-Za-z]:/.test(p)
  const sep = win ? '\\' : '/'
  const drive = win ? p.slice(0, 2) : ''
  const parts = (win ? p.slice(2) : p).split(/[\\/]+/)
  const out: string[] = []
  for (const s of parts) {
    if (!s || s === '.') continue
    if (s === '..') out.pop()
    else out.push(s)
  }
  return drive + sep + out.join(sep)
}

/** Resuelve una ruta (absoluta o relativa al proyecto) a absoluta normalizada; `null` si es relativa y no hay proyecto. */
function resolvePath(p: string, root: string | null): string | null {
  const clean = p.trim().replace(/^file:\/\//, '')
  if (!clean || clean.includes('\0')) return null
  if (isAbs(clean)) return normalizeAbs(clean)
  if (!root || clean.startsWith('~')) return null
  return normalizeAbs(`${root}/${clean}`)
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

/** Rutas de archivo que nombra un parche (`*** Add/Update File:`, `+++ b/…`). */
function patchPaths(patch: string): string[] {
  const out: string[] = []
  for (const m of patch.matchAll(/^\*{3} (?:Add|Update|Move to) File:\s*(.+)$/gm)) out.push(m[1].trim())
  for (const m of patch.matchAll(/^\+{3} (?:b\/)?(.+)$/gm)) out.push(m[1].trim())
  return out
}

function scanText(text: string, relative: boolean, add: (p: string) => void): void {
  for (const m of text.matchAll(ABS_RE)) add(m[0])
  if (!relative) return
  // Sin las rutas absolutas ya vistas: «/a/Mis Docs/final.pdf» no debe leerse además como «final.pdf» relativo.
  for (const m of text.replace(ABS_RE, ' ').matchAll(TOKEN_RE)) {
    const tok = m[0]
    if (isAbs(tok) || tok.startsWith('~') || /^[a-z]+:\/\//i.test(tok)) continue
    add(tok)
  }
}

export interface DocScanInput {
  /** Partes de los mensajes del asistente del turno, en orden. */
  parts: readonly Part[]
  /** Carpeta del proyecto (para resolver rutas relativas). */
  root: string | null
}

/** Rutas absolutas candidatas a documento generado en el turno, sin duplicados y en orden de aparición. */
export function detectDocFiles({ parts, root }: DocScanInput): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  const add = (raw: string, base = root): void => {
    const abs = resolvePath(raw, base)
    if (!abs || !isDocPath(abs) || seen.has(abs)) return
    seen.add(abs)
    found.push(abs)
  }
  for (const p of parts) {
    if (p.type === 'text') {
      if (!p.synthetic && !p.ignored) scanText(p.text, false, add)
      continue
    }
    if (p.type !== 'tool' || p.state.status !== 'completed') continue
    const input = (p.state.input ?? {}) as Record<string, unknown>
    const tool = p.tool
    if (isDocumentTool(tool)) {
      // MCP también puede terminar con un mensaje de error: exigimos el marcador de éxito de la herramienta.
      // Crear devuelve la ruta efectiva (incluye subcarpeta y nombre sin colisiones), no se reconstruye desde `nombre`.
      const output = str(p.state.output)
      if (tool.endsWith('video_render')) {
        try {
          const result = JSON.parse(output)
          if (typeof result.ruta === 'string' && typeof result.bytes === 'number' && result.bytes > 0)
            add(result.ruta, str(input.carpeta) || root)
        } catch {
          /* salida fallida */
        }
      } else if (
        tool.endsWith('documentos_crear') ||
        tool.endsWith('documentos_exportar_pdf') ||
        tool.endsWith('documentos_preparar_html')
      ) {
        const created = /(?:^|\n)Documento creado:\s*(.+?)\s*\(\d+(?:[.,]\d+)?\s*KB\)/.exec(output)
        if (created) add(created[1])
      } else if (/^Vista previa:\s*\d+\s/.test(output)) {
        add(str(input.ruta), str(input.carpeta) || root)
      }
    } else if (WRITE_TOOLS.has(tool)) {
      const f = str(input.filePath) || str(input.path) || str(input.file_path)
      if (f) add(f)
    } else if (PATCH_TOOLS.has(tool)) {
      for (const f of patchPaths(str(input.patchText) || str(input.patch))) add(f)
    } else if (tool === 'bash') {
      const cmd = str(input.command)
      for (const m of cmd.matchAll(REDIR_RE)) add(m[1])
      scanText(str(p.state.output), true, add)
    }
  }
  return found
}
