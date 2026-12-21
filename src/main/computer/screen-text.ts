import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { windowsReaderScript } from './screen-text-win'

// Programa fijo. Recibe solo la imagen ya autorizada por stdin, nunca la consulta,
// argumentos del agente, un nombre de archivo, el entorno del MCP ni acceso a la pantalla.
export type TextReadMode = 'accurate' | 'fast'

const macReaderScript = (mode: TextReadMode) => `
ObjC.import('Foundation')
ObjC.import('Vision')
function run() {
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
  const request = $.VNRecognizeTextRequest.alloc.init
  request.recognitionLevel = ${mode === 'fast' ? 1 : 0}
  ${mode === 'fast' ? 'request.recognitionLanguages = $(["es-ES","en-US"])' : ''}
  request.usesLanguageCorrection = false
  const handler = $.VNImageRequestHandler.alloc.initWithDataOptions(data, $.NSDictionary.dictionary)
  if (!handler.performRequestsError($.NSArray.arrayWithObject(request), null)) return 'null'
  const lines = request.results
  if (lines.count > 350) return 'null'
  const output = []
  for (let i=0; i < lines.count; i++) {
    const line = lines.objectAtIndex(i)
    const item = line.topCandidates(1).firstObject
    const box = line.boundingBox
    output.push({text: ObjC.unwrap(item.string), x: box.origin.x, y: 1-box.origin.y-box.size.height,
      width: box.size.width, height: box.size.height})
  }
  return JSON.stringify(output)
}
`

const MAX_BYTES = 12 * 1024 * 1024
const MAX_PIXELS = 16 * 1024 * 1024
type Point = { x: number; y: number }
export type TextMatch = { status: 'unique'; point: Point } | { status: 'missing' | 'ambiguous' | 'unavailable' | 'timeout' }
const unavailable = { status: 'unavailable' } as const

const readerTimeout = Symbol('tiempo de lectura agotado')

async function readLines(image: Buffer, mode: TextReadMode): Promise<unknown> {
  const windows = process.platform === 'win32'
  if (!windows && process.platform !== 'darwin') return null
  const root = process.env.SystemRoot || 'C:\\Windows'
  const exe = windows ? join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : '/usr/bin/osascript'
  const args = windows
    ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', windowsReaderScript]
    : ['-l', 'JavaScript', '-e', macReaderScript(mode)]
  return new Promise((resolve) => {
    const reader = execFile(
      exe,
      args,
      {
        windowsHide: true,
        // En Mac el respaldo usa un algoritmo distinto, dentro de un presupuesto conjunto de 3,5 s.
        timeout: windows ? 3500 : mode === 'fast' ? 2000 : 1500,
        killSignal: 'SIGKILL',
        maxBuffer: 512 * 1024,
        env: windows
          ? {
              SystemRoot: root,
              WINDIR: root,
              TEMP: process.env.TEMP,
              TMP: process.env.TMP,
              USERPROFILE: process.env.USERPROFILE,
              LOCALAPPDATA: process.env.LOCALAPPDATA
            }
          : { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, LANG: 'en_US.UTF-8' }
      },
      (error, text) => {
        // No reintentar respuestas inválidas, desbordamientos ni fallos de permisos.
        if (error)
          return resolve(
            error.killed && error.signal === 'SIGKILL' && error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? readerTimeout : null
          )
        try {
          resolve(JSON.parse(text))
        } catch {
          resolve(null)
        }
      }
    )
    // Al vencer el plazo puede cerrarse stdin antes de llegar el resultado del hijo.
    // El callback de execFile determina si se agotó el tiempo.
    reader.stdin?.on('error', () => {})
    reader.stdin?.end(windows ? image.toString('base64') : image)
  })
}

// Exactitud de línea completa. Conservar acentos, puntuación y cifras evita
// confundir operaciones diferentes. Nunca devolver al agente el resto de las líneas.
const normalize = (text: string): string => text.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase()

export async function locateText(
  image: Buffer,
  width: number,
  height: number,
  label: string,
  { mode = 'accurate', read = readLines }: { mode?: TextReadMode; read?: typeof readLines } = {}
): Promise<TextMatch> {
  const wanted = normalize(label)
  if (
    wanted.length < 2 ||
    wanted.length > 200 ||
    !image.length ||
    image.length > MAX_BYTES ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width * height > MAX_PIXELS
  )
    return unavailable
  const rows = await read(image, mode).catch(() => null)
  if (rows === readerTimeout) return { status: 'timeout' }
  if (!Array.isArray(rows) || rows.length > 350) return unavailable
  let point: Point | undefined
  for (const row of rows) {
    if (!row || typeof row.text !== 'string' || !row.text.trim() || row.text.length > 256) return unavailable
    const { x, y, width: w, height: h } = row
    if (![x, y, w, h].every(Number.isFinite) || x < -1e-6 || y < -1e-6 || w <= 0 || h <= 0 || x + w > 1.000001 || y + h > 1.000001)
      return unavailable
    if (normalize(row.text) !== wanted) continue
    if (point) return { status: 'ambiguous' }
    point = { x: Math.floor((x + w / 2) * width), y: Math.floor((y + h / 2) * height) }
    if (point.x < 0 || point.y < 0 || point.x >= width || point.y >= height) return unavailable
  }
  return point ? { status: 'unique', point } : { status: 'missing' }
}
