/**
 * PRUEBA (rama `exp/craft-office-pruebas`): instalación bajo demanda de `deckcraft-cli` (PowerPoint), `wordcraft-cli` (Word) y
 * `gridcraft-cli` (Excel), con verificación estricta (tamaño exacto, SHA-256 y firma). El pin (`resources/craft/pin.json`, dentro del código firmado
 * de la app) fija, por programa y plataforma, URL de GitHub Releases, TAMAÑO EXACTO y SHA-256. En macOS además el equipo de Apple que
 * debe firmar el binario (Developer ID «Learning Machines LLC», DJ6XS33FX8). Nada se ejecuta sin verificar: descarga (https, ≤5 saltos,
 * tope de bytes) → SHA-256 → descomprimir en carpeta temporal (`ditto` en macOS, `tar.exe` en Windows) → en macOS `codesign --verify
 * --strict` + equipo → renombrado atómico dentro de `userData/bin/craft-<versión>/`. Se instalan todos juntos (un solo botón); si alguno
 * ya estaba, solo se baja el que falta. Plataformas: darwin-arm64, darwin-x64, win32-x64, win32-arm64.
 *
 * Además, las versiones WEB (sitios estáticos con motor wasm) de GridCraft, DeckCraft y WordCraft (`pin.web`): un zip para todas las
 * plataformas, sin firma de Apple/Windows (la integridad la dan tamaño + SHA-256), sin enlaces simbólicos, que se instala en
 * `craft-<versión>/web/<programa>/` y que la app muestra en su panel.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync,
  writeFileSync
} from 'node:fs'
import { join, normalize, sep } from 'node:path'
import { cleanStaleCraft } from './craft-clean'
import { OfficeError, downloadVerified, parseTeamId, realRun, toOfficeError, type FetchLike, type RunFile } from '../download'

export interface CraftPinAsset {
  url: string
  size: number
  sha256: string
  /** Ruta del binario dentro del zip. */
  bin: string
  /** Solo macOS: equipo de Apple que firma el binario. En Windows la integridad la dan tamaño + SHA-256. */
  signature?: { teamId: string; authority: string }
}
/** Versión web de un programa: un zip para todas las plataformas. */
export interface CraftWebAsset {
  url: string
  size: number
  sha256: string
  /** Carpeta raíz dentro del zip (contiene `index.html`); al instalar se renombra a `web/<programa>`. */
  dir: string
}
export interface CraftPin {
  version: string
  /** Programas a instalar (`deckcraft`, `wordcraft`, `gridcraft`), con sus descargas por plataforma. */
  tools: Record<string, Record<string, CraftPinAsset>>
  /** Versiones web por programa (`gridcraft`, `deckcraft`, `wordcraft`). Opcional: sin ella no hay panel web. */
  web?: Record<string, CraftWebAsset>
}
export type CraftStatus =
  | { state: 'unsupported'; reason: string }
  | { state: 'missing'; version: string; sizeBytes: number }
  | { state: 'installed'; version: string; bin: string; bins: Record<string, string> }

export type CraftProgress = { phase: 'download' | 'verify' | 'copy' | 'done'; done?: number; total?: number }

export interface CraftDeps {
  /** `userData/bin`. */
  binDir: string
  pin: CraftPin | null
  platform?: string
  arch?: string
  fetch?: FetchLike
  run?: RunFile
  freeBytes?: () => number
}

const TOOL_RE = /^[a-z]+$/
/** `tar.exe` del propio Windows (bsdtar, Windows 10+): ruta absoluta para no ejecutar nada que esté en el directorio actual. */
const WIN_TAR = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')

/** Nombre de carpeta de un zip web: una sola ruta de primer nivel, sin separadores, `..` ni letra de unidad. */
const webDirOk = (s: unknown): s is string =>
  typeof s === 'string' && s !== '' && s !== '.' && !/[/\\]/.test(s) && !s.includes('..') && !/^[A-Za-z]:/.test(s)

function parseWeb(raw: unknown): Record<string, CraftWebAsset> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const web: Record<string, CraftWebAsset> = {}
  for (const [name, v] of Object.entries(raw as Record<string, unknown>)) {
    const a = v as Partial<CraftWebAsset> | null
    const prefix = `https://github.com/storytold/${name}/releases/download/`
    if (
      !TOOL_RE.test(name) ||
      !a ||
      typeof a.url !== 'string' ||
      !a.url.startsWith(prefix) ||
      !Number.isInteger(a.size) ||
      (a.size as number) <= 0 ||
      typeof a.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(a.sha256) ||
      !webDirOk(a.dir)
    )
      return null
    web[name] = a as CraftWebAsset
  }
  return Object.keys(web).length > 0 ? web : null
}

export function parseCraftPin(raw: unknown): CraftPin | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as { version?: unknown; tools?: unknown; web?: unknown }
  if (typeof o.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(o.version) || !o.tools || typeof o.tools !== 'object') return null
  const tools: CraftPin['tools'] = {}
  for (const [name, t] of Object.entries(o.tools as Record<string, unknown>)) {
    const assetsRaw = (t as { assets?: unknown } | null)?.assets
    if (!TOOL_RE.test(name) || !assetsRaw || typeof assetsRaw !== 'object') return null
    const prefix = `https://github.com/storytold/${name}/releases/download/`
    const assets: Record<string, CraftPinAsset> = {}
    for (const [k, v] of Object.entries(assetsRaw as Record<string, unknown>)) {
      const a = v as Partial<CraftPinAsset> | null
      // La firma de Apple es obligatoria en macOS; en Windows es opcional (si viene, debe ser válida).
      const sig = a?.signature
      const sigOk = sig == null ? !k.startsWith('darwin-') : /^[A-Z0-9]{10}$/.test(sig.teamId ?? '')
      if (
        !a ||
        typeof a.url !== 'string' ||
        !a.url.startsWith(prefix) ||
        !Number.isInteger(a.size) ||
        (a.size as number) <= 0 ||
        typeof a.sha256 !== 'string' ||
        !/^[0-9a-f]{64}$/.test(a.sha256) ||
        typeof a.bin !== 'string' ||
        !a.bin ||
        a.bin.includes('..') ||
        a.bin.startsWith('/') ||
        a.bin.startsWith('\\') ||
        /^[A-Za-z]:/.test(a.bin) ||
        !sigOk
      )
        return null
      assets[k] = a as CraftPinAsset
    }
    tools[name] = assets
  }
  if (Object.keys(tools).length === 0) return null
  const web = o.web === undefined ? undefined : parseWeb(o.web)
  if (o.web !== undefined && !web) return null
  return { version: o.version, tools, ...(web ? { web } : {}) }
}

/**
 * Ruta del `pin.json` probando las raíces válidas en orden: la de la app (`app.getAppPath()`: `app.asar` empaquetado o la raíz del
 * repo con `npm run dev`) y la que se deduce del código compilado (`out/main` → raíz del repo; es lo que ocurre si Electron se
 * lanza sobre `out/main/index.js`, como hacen los E2E). Si ninguna lo tiene devuelve la primera: `loadCraftPin` falla cerrado.
 */
export function resolveCraftPinPath(roots: readonly string[], exists: (p: string) => boolean = existsSync): string {
  const candidates = roots.map((r) => join(r, 'resources', 'craft', 'pin.json'))
  return candidates.find((c) => exists(c)) ?? candidates[0]!
}

export function loadCraftPin(path: string): CraftPin | null {
  try {
    return parseCraftPin(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    return null
  }
}

const platOf = (d: CraftDeps): string => d.platform ?? process.platform
const platformKey = (d: CraftDeps): string => `${platOf(d)}-${d.arch ?? process.arch}`
const assetOf = (d: CraftDeps, tool: string): CraftPinAsset | null => d.pin?.tools[tool]?.[platformKey(d)] ?? null
const webAssetOf = (d: CraftDeps, prog: string): CraftWebAsset | null => d.pin?.web?.[prog] ?? null
const dirFor = (d: CraftDeps): string | null => (d.pin ? join(d.binDir, `craft-${d.pin.version}`) : null)
const markerOf = (dir: string, tool: string): string => join(dir, `installed-${tool}.json`)

/** Por qué una pieza instalada no vale (la marca sola no basta: puede faltar el archivo, estar truncado o ser de otro pin). */
export type CraftPartProblem = 'no-mark' | 'stale' | 'no-file' | 'truncated'
export interface CraftPart {
  /** `deckcraft`, `wordcraft`… (CLI) o `web-gridcraft`… (versión web). */
  name: string
  kind: 'cli' | 'web'
  /** `null` = la pieza está bien instalada. */
  problem: CraftPartProblem | null
  /** Bytes que se descargarían para repararla. */
  sizeBytes: number
}

/** Factor de espacio libre exigido respecto de lo que se descarga (zip + descompresión + copia). Lo usan el instalador y la revisión de arranque. */
export const CRAFT_DISK_FACTOR = 4

function readMark(path: string): { sha256?: string; binSize?: number; web?: { files: number; bytes: number } } {
  try {
    const o = JSON.parse(readFileSync(path, 'utf8')) as unknown
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as never) : {}
  } catch {
    // Marca ilegible (instalaciones muy antiguas): se acepta como antes; lo que manda es que el archivo exista y no esté vacío.
    return {}
  }
}

function inspectCli(d: CraftDeps, tool: string): { problem: CraftPartProblem | null; bin: string | null } {
  const dir = dirFor(d)
  const asset = assetOf(d, tool)
  if (!dir || !asset) return { problem: 'no-mark', bin: null }
  const bin = join(dir, normalize(asset.bin))
  // Marca propia del programa; la de la primera versión de la prueba (`installed.json`) valía solo para deckcraft.
  const mark = markerOf(dir, tool)
  const legacy = tool === 'deckcraft' && existsSync(join(dir, 'installed.json'))
  if (!existsSync(mark) && !legacy) return { problem: 'no-mark', bin: null }
  const m = existsSync(mark) ? readMark(mark) : {}
  if (typeof m.sha256 === 'string' && m.sha256 !== asset.sha256) return { problem: 'stale', bin: null }
  try {
    const st = statSync(bin)
    if (!st.isFile()) return { problem: 'no-file', bin: null }
    if (st.size === 0 || (typeof m.binSize === 'number' && st.size !== m.binSize)) return { problem: 'truncated', bin: null }
  } catch {
    return { problem: 'no-file', bin: null }
  }
  return { problem: null, bin }
}

function binOf(d: CraftDeps, tool: string): string | null {
  return inspectCli(d, tool).bin
}

/** Archivos y bytes de un árbol (sin seguir enlaces). */
function treeStats(path: string): { files: number; bytes: number } {
  const st = lstatSync(path)
  if (!st.isDirectory()) return { files: 1, bytes: st.size }
  let files = 0
  let bytes = 0
  for (const n of readdirSync(path)) {
    const r = treeStats(join(path, n))
    files += r.files
    bytes += r.bytes
  }
  return { files, bytes }
}

/** El recorrido del sitio web se repite como mucho una vez por minuto y carpeta (se vacía al instalar o quitar). */
const webCheckCache = new Map<string, { at: number; ok: boolean }>()
const WEB_CHECK_TTL_MS = 60_000
/** Olvida el recorrido guardado (la revisión explícita de «Revisar de nuevo» y las pruebas). */
export function clearCraftCheckCache(): void {
  webCheckCache.clear()
}

function inspectWeb(d: CraftDeps, prog: string): CraftPartProblem | null {
  const dir = dirFor(d)
  const asset = webAssetOf(d, prog)
  if (!dir || !TOOL_RE.test(prog) || !asset) return 'no-mark'
  const mark = markerOf(dir, `web-${prog}`)
  if (!existsSync(mark)) return 'no-mark'
  const m = readMark(mark)
  if (typeof m.sha256 === 'string' && m.sha256 !== asset.sha256) return 'stale'
  const web = join(dir, 'web', prog)
  try {
    const idx = statSync(join(web, 'index.html'))
    if (!idx.isFile()) return 'no-file'
    if (idx.size === 0) return 'truncated'
  } catch {
    return 'no-file'
  }
  if (m.web && typeof m.web.files === 'number' && typeof m.web.bytes === 'number') {
    const hit = webCheckCache.get(web)
    if (hit && Date.now() - hit.at < WEB_CHECK_TTL_MS) return hit.ok ? null : 'truncated'
    let ok = false
    try {
      const s = treeStats(web)
      ok = s.files === m.web.files && s.bytes === m.web.bytes
    } catch {
      ok = false
    }
    webCheckCache.set(web, { at: Date.now(), ok })
    if (!ok) return 'truncated'
  }
  return null
}

/** Ruta de la versión web de un programa (`<craft-versión>/web/<programa>`) si está instalada, íntegra y con su marca. */
export function craftWebDir(d: CraftDeps, programa: string): string | null {
  const dir = dirFor(d)
  if (!dir || !TOOL_RE.test(programa) || !webAssetOf(d, programa)) return null
  return inspectWeb(d, programa) === null ? join(dir, 'web', programa) : null
}

/** Estado pieza a pieza (3 CLI + 4 webs): qué está bien y qué falta o está dañado. Solo mira el disco, sin red. */
export function craftInspect(d: CraftDeps): CraftPart[] {
  if (!d.pin) return []
  const parts: CraftPart[] = []
  for (const t of Object.keys(d.pin.tools)) {
    const asset = assetOf(d, t)
    if (!asset) continue
    parts.push({ name: t, kind: 'cli', problem: inspectCli(d, t).problem, sizeBytes: asset.size })
  }
  for (const [p, asset] of Object.entries(d.pin.web ?? {}))
    parts.push({ name: `web-${p}`, kind: 'web', problem: inspectWeb(d, p), sizeBytes: asset.size })
  return parts
}

export function craftStatus(d: CraftDeps): CraftStatus {
  if (platOf(d) !== 'darwin' && platOf(d) !== 'win32')
    return { state: 'unsupported', reason: 'Solo disponible en macOS y Windows por ahora' }
  if (!d.pin || Object.keys(d.pin.tools).some((t) => !assetOf(d, t)))
    return { state: 'unsupported', reason: 'No hay descarga fijada para esta plataforma' }
  const bins: Record<string, string> = {}
  let missing = 0
  for (const t of Object.keys(d.pin.tools)) {
    const b = binOf(d, t)
    if (b) bins[t] = b
    else missing += assetOf(d, t)!.size
  }
  for (const [p, asset] of Object.entries(d.pin.web ?? {})) if (!craftWebDir(d, p)) missing += asset.size
  if (missing > 0) return { state: 'missing', version: d.pin.version, sizeBytes: missing }
  return { state: 'installed', version: d.pin.version, bin: bins.deckcraft ?? Object.values(bins)[0], bins }
}

async function verifyBinary(run: RunFile, bin: string, teamId: string): Promise<void> {
  const v = await run('/usr/bin/codesign', ['--verify', '--strict', bin])
  if (v.code !== 0) throw new OfficeError('signature', `La firma no es válida: ${v.stderr.trim().slice(0, 200)}`)
  const out = await run('/usr/bin/codesign', ['-dvv', bin])
  const team = parseTeamId(`${out.stdout}\n${out.stderr}`)
  if (team !== teamId) throw new OfficeError('signature', `Firmada por un equipo distinto al esperado (${team ?? 'ninguno'})`)
}

/** `true` si hay un enlace simbólico en el árbol (sin seguirlos). */
function hasSymlink(path: string): boolean {
  const st = lstatSync(path)
  if (st.isSymbolicLink()) return true
  if (!st.isDirectory()) return false
  return readdirSync(path).some((n) => hasSymlink(join(path, n)))
}

type InstallItem = { kind: 'cli'; tool: string; asset: CraftPinAsset } | { kind: 'web'; prog: string; asset: CraftWebAsset }

/** Instala (o reutiliza) los programas y sus versiones web. Devuelve las rutas de los binarios por programa. */
export async function installCraft(
  d: CraftDeps,
  onProgress: (p: CraftProgress) => void = () => undefined,
  signal?: AbortSignal
): Promise<Record<string, string>> {
  try {
    return await installCraftInner(d, onProgress, signal)
  } catch (e) {
    // Un fallo suelto de `fs` (carpeta sin permiso, disco lleno) sale con su causa real, no como «falló la descarga».
    throw toOfficeError(e)
  }
}

async function installCraftInner(
  d: CraftDeps,
  onProgress: (p: CraftProgress) => void,
  signal?: AbortSignal
): Promise<Record<string, string>> {
  const st = craftStatus(d)
  if (st.state === 'unsupported') throw new OfficeError('unsupported', st.reason)
  if (st.state === 'installed') return st.bins
  const final = dirFor(d)!
  const run = d.run ?? realRun
  const fetchFn = d.fetch ?? ((u, i) => fetch(u, i))
  const isWin = platOf(d) === 'win32'
  // Primero los CLI, después las versiones web (solo las que falten).
  const items: InstallItem[] = [
    ...Object.keys(d.pin!.tools)
      .filter((t) => !binOf(d, t))
      .map((t): InstallItem => ({ kind: 'cli', tool: t, asset: assetOf(d, t)! })),
    ...Object.entries(d.pin!.web ?? {})
      .filter(([p]) => !craftWebDir(d, p))
      .map(([p, asset]): InstallItem => ({ kind: 'web', prog: p, asset }))
  ]
  const total = items.reduce((n, it) => n + it.asset.size, 0)
  mkdirSync(d.binDir, { recursive: true, mode: 0o700 })
  const free = d.freeBytes ? d.freeBytes() : statfsSync(d.binDir).bavail * statfsSync(d.binDir).bsize
  if (free < total * CRAFT_DISK_FACTOR)
    throw new OfficeError('disk', `Espacio insuficiente: hacen falta unos ${Math.ceil((total * CRAFT_DISK_FACTOR) / 1e6)} MB libres`)
  mkdirSync(final, { recursive: true, mode: 0o700 })
  let before = 0
  for (const it of items) {
    const asset = it.asset
    const work = mkdtempSync(join(d.binDir, '.craft-tmp-'))
    const zip = join(work, 'craft.zip')
    const stage = join(work, 'stage')
    try {
      await downloadVerified(
        fetchFn,
        asset.url,
        zip,
        asset,
        (done) => onProgress({ phase: 'download', done: before + done, total }),
        signal
      )
      onProgress({ phase: 'copy', done: before + asset.size, total })
      mkdirSync(stage, { mode: 0o700 })
      const x = isWin ? await run(WIN_TAR, ['-xf', zip, '-C', stage]) : await run('/usr/bin/ditto', ['-x', '-k', zip, stage])
      if (x.code !== 0) throw new OfficeError('copy', `No se pudo descomprimir: ${x.stderr.trim().slice(0, 200)}`)
      if (it.kind === 'cli') {
        const bin = join(stage, normalize(it.asset.bin))
        if (!normalize(bin).startsWith(stage + sep) || !existsSync(bin) || !statSync(bin).isFile())
          throw new OfficeError('copy', 'El archivo descargado no contiene el programa esperado')
        onProgress({ phase: 'verify', done: before + asset.size, total })
        if (!isWin) {
          if (!it.asset.signature) throw new OfficeError('signature', 'Falta la firma esperada para este programa')
          await verifyBinary(run, bin, it.asset.signature.teamId)
        }
        // Cada zip trae UNA carpeta de primer nivel: se mueve entera al destino (renombrado atómico en el mismo disco).
        const top = normalize(it.asset.bin).split(sep)[0]
        rmSync(join(final, top), { recursive: true, force: true })
        renameSync(join(stage, top), join(final, top))
        writeFileSync(
          markerOf(final, it.tool),
          JSON.stringify({
            version: d.pin!.version,
            sha256: asset.sha256,
            binSize: statSync(join(final, normalize(it.asset.bin))).size,
            installedAt: new Date().toISOString()
          })
        )
      } else {
        const root = join(stage, it.asset.dir)
        if (!existsSync(root) || !statSync(root).isDirectory()) throw new OfficeError('copy', 'El zip web no contiene la carpeta esperada')
        if (hasSymlink(root)) throw new OfficeError('copy', 'El zip web contiene enlaces simbólicos; no se instala')
        if (!existsSync(join(root, 'index.html')) || !statSync(join(root, 'index.html')).isFile())
          throw new OfficeError('copy', 'El zip web no contiene index.html')
        onProgress({ phase: 'verify', done: before + asset.size, total })
        mkdirSync(join(final, 'web'), { recursive: true, mode: 0o700 })
        rmSync(join(final, 'web', it.prog), { recursive: true, force: true })
        renameSync(root, join(final, 'web', it.prog))
        webCheckCache.delete(join(final, 'web', it.prog))
        writeFileSync(
          markerOf(final, `web-${it.prog}`),
          JSON.stringify({
            version: d.pin!.version,
            sha256: asset.sha256,
            web: treeStats(join(final, 'web', it.prog)),
            installedAt: new Date().toISOString()
          })
        )
      }
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
    before += asset.size
  }
  onProgress({ phase: 'done', done: total, total })
  const after = craftStatus(d)
  // Solo con la instalación completa y verificada: se quitan versiones viejas y temporales abandonados (nunca falla la instalación).
  if (after.state === 'installed') cleanStaleCraft({ binDir: d.binDir, currentDir: final, now: Date.now() })
  return (after as Extract<CraftStatus, { state: 'installed' }>).bins
}

export function removeCraft(d: CraftDeps): void {
  const dir = dirFor(d)
  webCheckCache.clear()
  if (dir && existsSync(dir) && statSync(dir).isDirectory()) rmSync(dir, { recursive: true, force: true })
}
