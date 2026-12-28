import { MAX_ARTIFACT_HTML_BYTES } from '@shared/slides-html'
/**
 * Esquema del payload de CADA canal IPC invoke (renderer → main) y qué ventanas pueden usarlo.
 *
 * - Las tablas están tipadas contra los contratos de `shared/ipc*.ts`: si un canal cambia de
 *   forma o se añade uno nuevo sin esquema, `tsc` falla.
 * - `CHANNEL_ROLES`: por defecto solo la ventana principal puede invocar; Quick Entry y la píldora
 *   del overlay tienen su lista mínima (el overlay a pantalla completa no invoca nada).
 */
import { IPC_INVOKE_CHANNELS, type IpcInvokeChannel, type IpcRequest } from '@shared/ipc'
import { ALWAYS_ID_RE, ALWAYS_LIMITS } from '@shared/engine-always'
import { BUDGET_LIMITS, GOAL_LIMITS } from '@shared/engine-code-extras'
import { ENGINE_LIMIT_SPECS, type EngineLimitKey } from '@shared/engine-limits'
import { MODEL_FALLBACK_MAX, MODEL_FALLBACK_REF_MAX, MODEL_FALLBACK_REF_RE } from '@shared/model-fallback'
import { HELPER_LIMITS, HELPER_NAME_RE } from '@shared/helper-agents'
import { HOOKS_MAX_FILE_BYTES } from '@shared/user-hooks'
import { DIAG_SOURCES } from '@shared/diagnostics'
import { ESPERAS, HITOS_VENTANA, MODOS_LATENCIA, MOTIVOS_RECHAZO } from '@shared/latencia'
import { RATING_ID_RE, RATING_LABEL_RE, RATING_VALUES } from '@shared/ratings'
import { MAX_ATTACHMENTS } from '@shared/attach-classify'
import { OFFICE_MAX_BYTES } from '@shared/attach-office'
import { PASTE_MAX_FILE_BYTES } from '@shared/paste-files'
import { TRANSLATE_CLEAN_HTML_MAX, TRANSLATE_LANGS, TRANSLATE_PDF_MAX_BYTES, TRANSLATE_PDF_MAX_SEGMENTS } from '@shared/translate-pdf'
import { PROJECT_LIMITS } from '@shared/project-knowledge'
import { EXPORT_LIMITS, type ExportDoc } from '@shared/conversation-export'
import { PREFLIGHT_ORDER } from '@shared/preflight'
import { OPENCODE_ACTIONS } from '@shared/opencode-links'
import { CODE_INVOKE_CHANNELS, EDITOR_IDS, FILES_SUB_ID_RE, type CodeInvokeChannel, type CodeRequest } from '@shared/ipc-code'
import { TASKS_INVOKE_CHANNELS, type TasksInvokeChannel, type TasksRequest } from '@shared/ipc-tasks'
import { IPC_EXTRAS_INVOKE_CHANNELS, type IpcExtrasInvokeChannel, type IpcExtrasInvokeContract } from '@shared/ipc-extras'
import {
  FREE_FONTS,
  FREE_SHAPES,
  MAX_DOCX_BLOCKS,
  MAX_DOCX_COLS,
  MAX_DOCX_ITEMS,
  MAX_DOCX_META_CHARS,
  MAX_DOCX_ROWS,
  MAX_DOCX_TEXT_CHARS,
  MAX_BULLET_CHARS,
  MAX_BULLETS_PER_SLIDE,
  MAX_CELL_CHARS,
  MAX_CHART_LABEL_CHARS,
  MAX_CHART_POINTS,
  MAX_COLS_PER_ROW,
  MAX_COLUMN_BULLETS,
  MAX_COLUMN_HEADING_CHARS,
  MAX_EYEBROW_CHARS,
  MAX_FOOTER_CHARS,
  MAX_FREE_ELEMENTS,
  MAX_FREE_TEXT_CHARS,
  MAX_KPI_DELTA_CHARS,
  MAX_KPI_LABEL_CHARS,
  MAX_KPI_VALUE_CHARS,
  MAX_KPIS,
  MAX_TABLE_CELL_CHARS,
  MAX_TABLE_COLS,
  MAX_TABLE_ROWS,
  MAX_NOTE_CHARS,
  MAX_ROWS_PER_SHEET,
  MAX_SHEETS,
  MAX_SLIDES,
  MAX_TITLE_CHARS,
  MAX_XLSX_CHART_TITLE_CHARS,
  MAX_XLSX_CHARTS_PER_SHEET,
  type PptxChartType,
  type PptxFont,
  type PptxFreeShape,
  type PptxLayout,
  type PptxStyle,
  type PptxTheme,
  type PptxTransition,
  type XlsxChartType,
  type XlsxColumnFormat
} from '@shared/chat-doc-spec'
import {
  BROWSER_HOST_EXCLUDED_CHANNELS,
  BROWSER_INVOKE_CHANNELS,
  PICK_LIMITS,
  PICK_STYLE_PROPS,
  type BrowserInvokeChannel,
  type BrowserInvokeContract,
  type PickedElement
} from '@shared/ipc-browser'
import {
  MAX_BRANCH_LEN,
  MAX_PR_BODY,
  MAX_PR_TITLE,
  checkPrBody,
  checkPrTitle,
  isValidBranchName,
  isValidRemoteName,
  parsePrRef
} from '@shared/pr-validate'
import { REMOTE_INVOKE_CHANNELS, type RemoteInvokeChannel, type RemoteInvokeContract } from '@shared/ipc-remote'
import { parseSetTravelKeepRequest, parseTravelInstallRequest } from '@shared/remote/travel'
import { parseEgressHost, isPlainHostToken, parseInternalHost } from '../tasks/host-rules'
import { isAllowedShell } from './pty-shell'
import {
  absPath,
  arr,
  bool,
  literal,
  none,
  num,
  obj,
  optional,
  nullable,
  partial,
  record,
  str,
  tagged,
  ValidationError,
  type Validator
} from './validate'

/** Rol de la ventana que envía (lo asigna main al crearla). */
export type WindowRole = 'main' | 'quick' | 'overlay' | 'pill' | 'assist' | 'browserHost'

const id = str({ max: 200, min: 1 })
const shortText = str({ max: 500 })
const helperName = str({ min: 1, max: HELPER_LIMITS.name, pattern: HELPER_NAME_RE })
const helperAllowedItem = str({ min: 1, max: HELPER_LIMITS.allowedToolName, pattern: /^[A-Za-z0-9_.*-]{1,64}$/ })
const helperItem = str({ min: 1, max: HELPER_LIMITS.toolName, pattern: /^[A-Za-z0-9_][A-Za-z0-9_.:*-]*$/ })
/** Id de sesión de OpenCode (`ses_…`). */
const sessionId = str({ max: 200, min: 1, pattern: /^[A-Za-z0-9_-]+$/ })
const modeFlags = obj({ chat: bool, code: bool, tasks: bool })
/** `settings:set.engineExperiments`: booleanos exactos, todas las claves obligatorias, sin extras. */
const toolSearchMode = literal('auto', 'off')
const engineExperimentsShape = obj({
  codeMode: modeFlags,
  backgroundSubagents: modeFlags,
  toolSearch: obj({ chat: toolSearchMode, code: toolSearchMode, tasks: toolSearchMode }),
  mcpElicitation: modeFlags,
  codeExtras: obj({ goal: bool, budget: bool, review: bool })
})
/**
 * `settings:set.engineLimits`: enteros dentro del rango de cada límite (`engine-limits.ts`), todas las claves opcionales, sin extras.
 * Un objeto vacío = todo por defecto (así «Restablecer» borra lo guardado).
 */
const engineLimitsShape = obj(
  Object.fromEntries(ENGINE_LIMIT_SPECS.map((s) => [s.key, optional(num({ min: s.min, max: s.max, int: true }))])) as Record<
    EngineLimitKey,
    Validator<number | undefined>
  >
)
const modelRef = obj({ providerID: id, modelID: id })
const modelChoice = obj({ providerID: id, modelID: id, freeOnly: optional(literal(true)) })
const cwdReq = obj({ cwd: absPath })
const folderReq = obj({ folder: absPath })
const pathReq = obj({ path: absPath })
/** Memoria aprendida: el id lo genera `newEntryId` en `memory-format.ts` (8 hex). */
const learnedEntryId = str({ max: 8, min: 8, pattern: /^[0-9a-f]{8}$/ })
const learnedScope = literal('usuario', 'proyecto')
const learnedProposal = obj({
  alcance: learnedScope,
  tipo: literal('preferencia', 'convencion', 'decision', 'solucion'),
  texto: str({ max: 300, min: 1 }),
  porque: optional(str({ max: 300 }))
})
/** Comparar modelos: uuid de la comparación, índice de columna (0..3) y modelo con `variant` opcional. */
/** Id de proyecto o de archivo de proyecto: 16 hex que genera `main`. */
const projectId = str({ max: 16, min: 16, pattern: /^[a-f0-9]+$/ })
const compareId = str({ max: 36, min: 36, pattern: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i })
const compareIndex = num({ int: true, min: 0, max: 3 })
const compareModel = obj({
  providerID: str({ max: 200, min: 1 }),
  modelID: str({ max: 200, min: 1 }),
  variant: optional(str({ max: 64, min: 1 })),
  freeOnly: optional(literal(true))
})
const compareModels: Validator<ReturnType<typeof compareModel>[]> = (v, path = '') => {
  const list = arr(compareModel, 4)(v, path)
  if (list.length < 2) throw new ValidationError(`Parámetro "${path}" necesita al menos 2 modelos`)
  return list
}
const openFolderOpts = optional(obj({ title: optional(shortText), defaultPath: optional(absPath) }))
const notifyTarget = obj({ mode: literal('chat', 'code', 'tasks'), id, directory: optional(absPath), fullAccess: optional(bool) })
/**
 * Como `optional(nullable(x))` pero CONSERVANDO `null` (`optional` lo colapsa a `undefined`):
 * necesario cuando `null` significa "quitar" (p.ej. `group: null`).
 */
function optNull<T>(inner: Validator<T>): Validator<T | null | undefined> {
  return (v, path) => (v === undefined ? undefined : v === null ? null : inner(v, path))
}
/** Host (dominio) permitido en la red de una rutina. */
const host = str({ max: 255, min: 1, pattern: /^[a-z0-9.-]+$/i })
/** Nombre de permiso de OpenCode (`bash`, `edit`, `mcp_*`…). */
const permName = str({ max: 200, min: 1, pattern: /^[A-Za-z0-9_*.:-]+$/ })
/** Id hexadecimal corto (tarjeta `request_access`/Teach, grabación de skill). */
const hexId = str({ max: 64, min: 1, pattern: /^[a-f0-9]+$/ })
/** Sitio (eTLD+1) del navegador propio de Tareas. */
const site = str({ max: 253, min: 1, pattern: /^[a-z0-9.-]+$/i })
const pattern = str({ max: 2000, min: 1 })
/** Nombre de archivo simple: sin separadores de ruta, dos puntos ni bytes nulos. */
const fileName = str({ max: 200, min: 1, pattern: /^[^/\\:\0]+$/ })
/** Id de suscripción del vigilante de archivos. */
const filesSubId = str({ max: 64, min: 8, pattern: FILES_SUB_ID_RE })
/** Nombre de una entrada nueva/renombrada (la validación completa, con nombres reservados, la hace main). */
const entryName = str({ max: 400, min: 1 })
const folderMode = literal('rw', 'ro')
/** Grupo de tareas: `null` = sin grupo. */
const group = nullable(str({ max: 80 }))
const links = arr(str({ max: 2048, pattern: /^https?:\/\//i }), 50)
/** Clave del directorio `tasks-sandbox/<key>` (hash hexadecimal). */
const storageKey = str({ max: 64, min: 1, pattern: /^[A-Za-z0-9_-]+$/ })
const hhmm = str({ pattern: /^\d{1,2}:\d{2}$/ })
const schedule = tagged('kind', {
  daily: obj({ kind: literal('daily'), time: hhmm }),
  weekly: obj({ kind: literal('weekly'), day: num({ int: true, min: 0, max: 6 }), time: hhmm }),
  interval: obj({ kind: literal('interval'), hours: num({ min: 0.01, max: 24 * 365 }) }),
  cron: obj({ kind: literal('cron'), expr: str({ max: 200, min: 1 }) }),
  file: obj({
    kind: literal('file'),
    folder: absPath,
    patterns: arr(str({ max: 100 }), 10),
    on: literal('create', 'both'),
    settleSec: num({ int: true, min: 1, max: 120 }),
    maxPerHour: num({ int: true, min: 1, max: 60 })
  })
})
/** Carpeta de trabajo de la terminal: absoluta y sin segmentos `..` (F8-B69). */
const ptyCwd: Validator<string> = (v, path = '') => {
  const s = absPath(v, path)
  if (s.split(/[\\/]+/).includes('..')) throw new ValidationError(`Parámetro "${path}" no admite ".."`)
  return s
}
/** Shell de la terminal: lista cerrada (F8-B69), ver `pty-shell.ts`. */
const ptyShell: Validator<string> = (v, path = '') => {
  const s = absPath(v, path)
  if (!isAllowedShell(s)) throw new ValidationError(`Parámetro "${path}": shell no permitida`)
  return s
}
const ptyCreate = obj({
  cwd: ptyCwd,
  cols: num({ int: true, min: 1, max: 1000 }),
  rows: num({ int: true, min: 1, max: 500 }),
  shell: optional(ptyShell)
})
/** Host de la lista blanca de red de Tareas (F8-B69): sin TLD sueltos, comodines peligrosos ni IP privadas. */
const egressHost: Validator<string> = (v, path = '') => {
  const s = str({ max: 255, min: 1 })(v, path)
  const h = parseEgressHost(s)
  if (h === null)
    throw new ValidationError(
      `Parámetro "${path}": host no permitido (se necesita un dominio completo, sin comodines amplios ni IP privadas)`
    )
  return h
}
const exceptionHost: Validator<string> = (v, path = '') => {
  const s = str({ max: 255, min: 1 })(v, path)
  const h = parseInternalHost(s)
  if (!h) throw new ValidationError(`Parámetro "${path}": sitio inválido`)
  return h
}
const networkSetHost: Validator<{ host: string; decision: 'allow' | 'block' | 'unset' }> = (v, path = '') => {
  const base = obj({ host: str({ max: 255, min: 1 }), decision: literal('allow', 'block', 'unset') })(v, path)
  if (base.decision === 'allow') return { host: egressHost(base.host, path ? `${path}.host` : 'host'), decision: 'allow' }
  // `block`/`unset` solo restan: basta una forma sana (hay entradas heredadas que deben poder retirarse).
  if (!isPlainHostToken(base.host)) throw new ValidationError(`Parámetro "${path ? `${path}.` : ''}host" con formato inválido`)
  return { host: base.host, decision: base.decision }
}
export const mcpName = str({ max: 64, min: 1, pattern: /^[A-Za-z0-9_-]+$/ })
/** Nombre de habilidad (mismo formato que las habilidades propuestas: minúsculas, cifras y guiones). */
export const skillId = str({ max: 64, min: 1, pattern: /^[a-z0-9]+(-[a-z0-9]+)*$/ })
export const mcpEntry = tagged('type', {
  local: obj({
    type: literal('local'),
    command: arr(str({ max: 4096 }), 200),
    environment: optional(record(str({ max: 16_384 }))),
    cwd: optional(str({ max: 4096 })),
    enabled: optional(bool),
    timeout: optional(num({ min: 0, max: 3_600_000 }))
  }),
  remote: obj({
    type: literal('remote'),
    url: str({ max: 4096, pattern: /^https?:\/\//i }),
    headers: optional(record(str({ max: 16_384 }))),
    enabled: optional(bool),
    timeout: optional(num({ min: 0, max: 3_600_000 })),
    oauth: optional((v: unknown, path?: string) =>
      v === false
        ? (false as const)
        : record((x: unknown, p?: string) => (typeof x === 'number' ? num()(x, p) : str({ max: 4096 })(x, p)), 50)(v, path)
    )
  })
})

// ───────────────────────────── Lote D: navegador integrado ─────────────────────────────
const tabId = str({ max: 34, min: 9, pattern: /^t[a-f0-9]{8,32}$/ })
const browserInput = str({ max: 2048 })
const browserOwner = tagged('kind', {
  code: obj({ kind: literal('code'), directory: absPath }),
  tasks: obj({ kind: literal('tasks'), folder: absPath })
})
const browserRectCoord = num({ min: -20_000, max: 20_000 })
const browserRect = obj({ x: browserRectCoord, y: browserRectCoord, width: browserRectCoord, height: browserRectCoord })
const browserDecision = literal('task', 'always', 'deny', 'allow')
const xlsxColumnFormat = literal<XlsxColumnFormat>('currency', 'integer', 'decimal', 'percent')
const xlsxFormulaValue: Validator<number | string> = (v, path = '') => {
  if (typeof v === 'number') return num()(v, path)
  return str({ max: MAX_CELL_CHARS })(v, path)
}
const xlsxFormulaCell = obj({ formula: str({ max: MAX_CELL_CHARS, min: 1 }), value: xlsxFormulaValue })
/** Celda de Excel: texto, número, vacío o una fórmula `{formula,value}` — los límites de verdad (filas/hojas/columnas) ya los exige `isXlsxSpec` en `chat-docs.ts`, esto solo pone un techo razonable al payload IPC. */
const xlsxCell: Validator<string | number | null | { formula: string; value: number | string }> = (v, path = '') => {
  if (v === null) return null
  if (typeof v === 'number') return num()(v, path)
  if (typeof v === 'string') return str({ max: MAX_CELL_CHARS })(v, path)
  return xlsxFormulaCell(v, path)
}
const xlsxChartType = literal<XlsxChartType>('column', 'bar', 'line', 'pie', 'area')
const chartDim = num({ min: 120, max: 1200 })
/** Gráfico nativo de Excel: el formato exacto del rango/celda y los topes los exige `isXlsxSpec` en `chat-docs.ts`; aquí van los mismos límites en forma. */
const xlsxChart = obj({
  type: xlsxChartType,
  range: str({ max: 24, min: 5, pattern: /^[A-Z]{1,3}[1-9][0-9]{0,4}:[A-Z]{1,3}[1-9][0-9]{0,4}$/ }),
  title: optional(str({ max: MAX_XLSX_CHART_TITLE_CHARS })),
  at: optional(str({ max: 9, min: 2, pattern: /^[A-Z]{1,3}[1-9][0-9]{0,4}$/ })),
  width: optional(chartDim),
  height: optional(chartDim)
})
const xlsxData = obj({
  sheets: arr(
    obj({
      name: str({ max: 200, min: 1 }),
      rows: arr(arr(xlsxCell, MAX_COLS_PER_ROW), MAX_ROWS_PER_SHEET),
      columnFormats: optional(arr(nullable(xlsxColumnFormat), MAX_COLS_PER_ROW)),
      charts: optional(arr(xlsxChart, MAX_XLSX_CHARTS_PER_SHEET))
    }),
    MAX_SHEETS
  )
})
const pptxTheme = literal<PptxTheme>('blue', 'green', 'dark', 'warm', 'mono')
const pptxStyle = literal<PptxStyle>('classic', 'editorial', 'geometric', 'minimal')
const pptxLayout = literal<PptxLayout>(
  'cover',
  'section',
  'bullets',
  'closing',
  'stat',
  'steps',
  'two-col',
  'cards',
  'chart',
  'kpis',
  'timeline',
  'quote',
  'agenda',
  'table',
  'free'
)
const pptxChartType = literal<PptxChartType>('bar', 'line', 'pie')
/** El que `categories` y `values` tengan el mismo largo ya lo exige `isPptxSpec` en `chat-docs.ts`; esto solo pone un techo razonable al payload IPC, igual que `xlsxCell` de arriba. */
const pptxChart = obj({
  type: pptxChartType,
  categories: arr(str({ max: MAX_CHART_LABEL_CHARS, min: 1 }), MAX_CHART_POINTS),
  values: arr(num(), MAX_CHART_POINTS)
})
const pptxColumn = obj({
  heading: optional(str({ max: MAX_COLUMN_HEADING_CHARS })),
  bullets: arr(str({ max: MAX_BULLET_CHARS }), MAX_COLUMN_BULLETS)
})
/** Exactamente 2 columnas — `arr()` no expresa un largo fijo, por eso un validador aparte en vez de `arr(pptxColumn, 2)` (eso aceptaría 0 o 1 también). */
const pptxColumns: Validator<[ReturnType<typeof pptxColumn>, ReturnType<typeof pptxColumn>]> = (v, path = '') => {
  if (!Array.isArray(v) || v.length !== 2)
    throw new ValidationError(`Parámetro inválido en "${path || 'req'}": se esperaba un array de exactamente 2 columnas`)
  return [pptxColumn(v[0], `${path}[0]`), pptxColumn(v[1], `${path}[1]`)]
}
/** PCM mono de 16 kHz para `extras:transcribeAudio` (ver `voice-transcribe.ts`, mismo tope ahí:
 * `MAX_SAMPLES`) — `Float32Array` de verdad: `arr(num(), ...)` validaría elemento por elemento hasta
 * 1,9M números por llamada, innecesario cuando el tipo ya garantiza que son todos números. */
const MAX_AUDIO_SAMPLES = 16_000 * 120 // 120 s a 16 kHz
const audioSamples: Validator<Float32Array> = (v, path = '') => {
  if (!(v instanceof Float32Array) || v.length > MAX_AUDIO_SAMPLES)
    throw new ValidationError(`Parámetro inválido en "${path || 'req'}": se esperaba audio PCM (Float32Array) de hasta 120 s`)
  return v
}
const pptxKpi = obj({
  label: str({ max: MAX_KPI_LABEL_CHARS, min: 1 }),
  value: str({ max: MAX_KPI_VALUE_CHARS, min: 1 }),
  delta: optional(str({ max: MAX_KPI_DELTA_CHARS }))
})
/** El largo mínimo (2) ya lo exige `isPptxSpec` en `chat-docs.ts`; esto solo pone un techo razonable al payload IPC, igual que `pptxChart`/`xlsxCell`. */
const pptxKpis = arr(pptxKpi, MAX_KPIS)
/** Mismos límites que `isTableSpec`; que cada fila tenga tantas celdas como columnas lo exige `isPptxSpec`. */
const pptxTable = obj({
  columns: arr(str({ max: MAX_TABLE_CELL_CHARS }), MAX_TABLE_COLS),
  rows: arr(arr(str({ max: MAX_TABLE_CELL_CHARS }), MAX_TABLE_COLS), MAX_TABLE_ROWS)
})
const pptxTransition = literal<PptxTransition>('fade', 'push', 'wipe')
const hexColor = str({ max: 7, min: 7, pattern: /^#[0-9a-fA-F]{6}$/ })
const pptxFont = literal<PptxFont>(...FREE_FONTS)
const freeShape = literal<PptxFreeShape>(...FREE_SHAPES)
const freeAlign = literal('left', 'center', 'right')
const freeX = num({ min: -200, max: 1160 })
const freeY = num({ min: -200, max: 740 })
const freeW = num({ min: 0, max: 1400 })
const freeH = num({ min: 0, max: 900 })
/** Elemento del lienzo libre (`layout:"free"`): texto o forma, con colores hex y valores acotados; el resto de las reglas las exige `isPptxSpec`. */
const pptxFreeElement = tagged('type', {
  text: obj({
    type: literal('text'),
    x: freeX,
    y: freeY,
    w: freeW,
    h: freeH,
    text: str({ max: MAX_FREE_TEXT_CHARS, min: 1 }),
    size: optional(num({ min: 6, max: 260 })),
    color: optional(hexColor),
    bold: optional(bool),
    italic: optional(bool),
    align: optional(freeAlign),
    font: optional(pptxFont),
    spacing: optional(num({ min: -20, max: 40 }))
  }),
  shape: obj({
    type: literal('shape'),
    shape: freeShape,
    x: freeX,
    y: freeY,
    w: freeW,
    h: freeH,
    fill: optional(hexColor),
    fillTo: optional(hexColor),
    angle: optional(num({ min: -360, max: 360 })),
    opacity: optional(num({ min: 0, max: 1 })),
    line: optional(hexColor),
    lineWidth: optional(num({ min: 0, max: 40 })),
    rotate: optional(num({ min: -360, max: 360 })),
    text: optional(str({ max: MAX_FREE_TEXT_CHARS })),
    size: optional(num({ min: 6, max: 260 })),
    color: optional(hexColor),
    bold: optional(bool),
    align: optional(freeAlign),
    font: optional(pptxFont)
  })
})
const pptxPalette = obj({
  bg: hexColor,
  text: hexColor,
  accent: hexColor,
  muted: optional(hexColor),
  accent2: optional(hexColor),
  panel: optional(hexColor),
  edge: optional(hexColor)
})
/** Mismo contrato visual que DocumentIdentity; conserva la validación estricta de claves anidadas. */
const documentIdentity = obj({
  concept: optional(str({ min: 1, max: 500, pattern: /\S/ })),
  palette: optional(pptxPalette),
  fonts: optional(obj({ title: optional(pptxFont), body: optional(pptxFont) })),
  titles: optional(literal('editorial', 'plain', 'bold')),
  cards: optional(literal('square', 'rounded', 'outline')),
  background: optional(literal('plain', 'panel', 'split')),
  rhythm: optional(literal('calm', 'balanced', 'dynamic')),
  photos: optional(literal('contain', 'wide', 'portrait')),
  cover: optional(literal('left', 'center', 'band')),
  headers: optional(literal('plain', 'accent'))
})
const pptxData = obj({
  identity: optional(documentIdentity),
  palette: optional(pptxPalette),
  fonts: optional(obj({ title: optional(pptxFont), body: optional(pptxFont) })),
  theme: optional(pptxTheme),
  style: optional(pptxStyle),
  transition: optional(pptxTransition),
  footer: optional(str({ max: MAX_FOOTER_CHARS })),
  slides: arr(
    obj({
      title: optional(str({ max: MAX_TITLE_CHARS })),
      bullets: optional(arr(str({ max: MAX_BULLET_CHARS }), MAX_BULLETS_PER_SLIDE)),
      layout: optional(pptxLayout),
      chart: optional(pptxChart),
      eyebrow: optional(str({ max: MAX_EYEBROW_CHARS })),
      note: optional(str({ max: MAX_NOTE_CHARS })),
      columns: optional(pptxColumns),
      kpis: optional(pptxKpis),
      table: optional(pptxTable),
      background: optional(hexColor),
      elements: optional(arr(pptxFreeElement, MAX_FREE_ELEMENTS))
    }),
    MAX_SLIDES
  )
})
const docxAlign = literal('left', 'right', 'center', 'justify')
const docxCellAlign = literal('left', 'right', 'center')
const docxText = str({ max: MAX_DOCX_TEXT_CHARS })
const docxMeta = optional(str({ max: MAX_DOCX_META_CHARS }))
/** Documento de Word del Chat: mismos límites que `isDocxSpec` (`shared/chat-doc-spec.ts`); una clave de más rechaza el documento entero. */
const docxBlock = tagged('type', {
  heading: obj({ type: literal('heading'), level: literal<1 | 2 | 3>(1, 2, 3), text: str({ max: MAX_DOCX_TEXT_CHARS, min: 1 }) }),
  paragraph: obj({ type: literal('paragraph'), text: str({ max: MAX_DOCX_TEXT_CHARS, min: 1 }), align: optional(docxAlign) }),
  bullets: obj({
    type: literal('bullets'),
    items: arr((v, path) => (Array.isArray(v) ? arr(docxText, MAX_DOCX_ITEMS)(v, path) : docxText(v, path)), MAX_DOCX_ITEMS)
  }),
  numbered: obj({
    type: literal('numbered'),
    items: arr((v, path) => (Array.isArray(v) ? arr(docxText, MAX_DOCX_ITEMS)(v, path) : docxText(v, path)), MAX_DOCX_ITEMS)
  }),
  table: obj({
    type: literal('table'),
    columns: arr(str({ max: 200 }), MAX_DOCX_COLS),
    rows: arr(
      arr((v, path) => (v === null ? null : typeof v === 'number' ? num()(v, path) : str({ max: 500 })(v, path)), MAX_DOCX_COLS),
      MAX_DOCX_ROWS
    ),
    total_row: optional(bool),
    zebra: optional(bool),
    align: optional(arr(docxCellAlign, MAX_DOCX_COLS)),
    decimals: optional(num({ min: 0, max: 6 })),
    widths_cm: optional(arr(num({ min: 1, max: 40 }), MAX_DOCX_COLS)),
    caption: docxMeta
  }),
  page_break: obj({ type: literal('page_break') })
})
const docxData = obj({
  identity: optional(documentIdentity),
  title: docxMeta,
  subtitle: docxMeta,
  author: docxMeta,
  date: docxMeta,
  header: docxMeta,
  footer: docxMeta,
  page_numbers: optional(bool),
  toc: optional(bool),
  blocks: arr(docxBlock, MAX_DOCX_BLOCKS)
})
const browserProduct = literal('code', 'tasks')
const localOrigin = str({ max: 261, min: 1, pattern: /^(localhost|127\.0\.0\.1|\[::1\]):\d{1,5}$/ })
const browserToChat = obj({
  owner: browserOwner,
  text: str({ max: 20_000 }),
  image: optional(
    obj({
      name: fileName,
      mime: literal('image/jpeg'),
      dataUrl: str({ max: 8 * 1024 * 1024, pattern: /^data:image\/jpeg;base64,/ })
    })
  )
})

/**
 * Contrato de `PickedElement` v2 (evento `browser:picked`, F8-B71). No es un canal invoke (no entra en `IPC_SCHEMAS`): main lo
 * comprueba antes de emitir el evento y los tests fijan que `buildPickedElement` siempre lo cumple.
 */
const pickedStyles: Validator<Record<string, string>> = (v, path) => {
  const rec = record(str({ max: PICK_LIMITS.styleValue }), PICK_LIMITS.styleCount)(v, path)
  for (const k of Object.keys(rec)) {
    if (!(PICK_STYLE_PROPS as readonly string[]).includes(k)) throw new ValidationError(`Estilo no permitido "${k}"`)
  }
  return rec
}
const pickedCoord = num({ min: -20_000, max: 20_000 })
const pickedSize = num({ min: 0, max: 20_000 })
export const PICKED_ELEMENT_SCHEMA: Validator<PickedElement> = obj({
  v: literal(2),
  tag: str({ max: 31, min: 1, pattern: /^[a-z][a-z0-9-]*$/ }),
  role: optional(str({ max: 30, pattern: /^[a-z-]+$/ })),
  name: optional(str({ max: PICK_LIMITS.name })),
  text: optional(str({ max: PICK_LIMITS.text })),
  selector: str({ max: PICK_LIMITS.selector }),
  path: str({ max: PICK_LIMITS.path }),
  html: str({ max: PICK_LIMITS.html }),
  styles: pickedStyles,
  rect: obj({ x: pickedCoord, y: pickedCoord, width: pickedSize, height: pickedSize }),
  viewport: obj({ width: pickedSize, height: pickedSize, dpr: num({ min: 0.1, max: 8 }) }),
  url: str({ max: PICK_LIMITS.url }),
  title: str({ max: PICK_LIMITS.title }),
  image: optional(
    obj({
      mime: literal('image/jpeg'),
      dataUrl: str({ max: Math.ceil((PICK_LIMITS.imageBytes * 4) / 3) + 64, pattern: /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/ }),
      width: num({ min: 1, max: PICK_LIMITS.imageLongSide, int: true }),
      height: num({ min: 1, max: PICK_LIMITS.imageLongSide, int: true })
    })
  ),
  diagnostics: optional(
    obj({
      console: arr(obj({ level: literal('error', 'warning'), text: str({ max: PICK_LIMITS.diagText }) }), PICK_LIMITS.diagEntries),
      network: arr(
        obj({
          method: str({ max: 10, min: 1, pattern: /^[A-Z]+$/ }),
          url: str({ max: PICK_LIMITS.url }),
          status: optional(num({ min: 100, max: 599, int: true })),
          error: optional(str({ max: 100 }))
        }),
        PICK_LIMITS.diagEntries
      ),
      sinceMs: num({ min: 0, max: 24 * 3600 * 1000 })
    })
  ),
  flags: obj({ sensitive: bool, truncated: bool }),
  redactions: num({ min: 0, max: 1_000_000, int: true })
}) as Validator<PickedElement>

const BROWSER_SCHEMAS: { [C in BrowserInvokeChannel]: Validator<BrowserInvokeContract[C]['req']> } = {
  'browser:state': obj({ owner: browserOwner }),
  'browser:attach': obj({ owner: browserOwner, rect: browserRect, visible: bool }),
  'browser:detach': obj({ owner: browserOwner }),
  'browser:newTab': obj({ owner: browserOwner, input: optional(browserInput) }),
  'browser:closeTab': obj({ owner: browserOwner, tabId }),
  'browser:selectTab': obj({ owner: browserOwner, tabId }),
  'browser:navigate': obj({ owner: browserOwner, tabId, input: browserInput }),
  'browser:history': obj({ owner: browserOwner, tabId, action: literal('back', 'forward', 'reload', 'stop') }),
  'browser:agent': obj({ owner: browserOwner, action: literal('pause', 'resume', 'stop') }),
  'browser:pick': obj({ owner: browserOwner, tabId, on: bool }),
  'browser:capture': obj({ owner: browserOwner, tabId }),
  'browser:toChat': browserToChat,
  'browser:respond': obj({ id: hexId, decision: browserDecision }),
  'browser:popOut': obj({ owner: browserOwner, on: bool }),
  'browser:setViewMode': obj({ mode: literal('desktop', 'mobile') }),
  'browser:openExternal': obj({ owner: browserOwner, tabId }),
  'browser:devServers': obj({ directory: absPath }),
  'browser:sites:get': none,
  'browser:sites:setPrefs': obj({ agentEnabled: optional(partial({ code: bool, tasks: bool })) }),
  'browser:sites:remove': obj({ product: browserProduct, site }),
  'browser:sites:undeny': obj({ product: browserProduct, site }),
  'browser:sites:removeLocal': obj({ origin: localOrigin }),
  'browser:clearData': obj({ product: browserProduct })
}

const APP_SCHEMAS: { [C in IpcInvokeChannel]: Validator<IpcRequest<C>> } = {
  'app:info': none,
  'app:hostName': none,
  'app:openExternal': obj({ url: str({ max: 8192, pattern: /^https?:\/\//i }) }),
  'app:notify': obj({ title: str({ max: 300, min: 1 }), body: str({ max: 2000, min: 1 }), target: optional(notifyTarget) }),
  'app:setAttention': obj({ count: num({ int: true, min: 0, max: 999_999 }) }),
  'turns:start': obj({ sessionID: sessionId, fullAccess: optional(bool) }),
  'turns:stop': obj({ sessionID: sessionId }),
  'turns:check': obj({ sessionID: sessionId, messageID: sessionId }),
  'app:opencodeInfo': none,
  'app:relaunch': none,
  'app:opencodeAction': obj({ action: literal(...OPENCODE_ACTIONS) }),
  'app:pickOpencodeBin': none,
  'app:useBundledEngine': none,
  'app:updateState': none,
  'app:checkUpdates': none,
  'app:dismissUpdate': obj({ version: str({ max: 64, min: 1, pattern: /^v?\d+\.\d+\.\d+[0-9A-Za-z.+-]*$/ }) }),
  'app:updateDownload': none,
  'app:updateCancel': none,
  'app:updateInstall': none,
  'app:bootConfirm': none,
  'app:testProviderKey': obj({ providerID: str({ min: 1, max: 200, pattern: /^[A-Za-z0-9._-]+$/ }) }),
  'opencode:connection': none,
  'opencode:status': none,
  'opencode:restart': none,
  'diag:logs': obj({ source: literal(...DIAG_SOURCES), maxLines: optional(num({ int: true, min: 1, max: 5000 })) }),
  'diag:copy': obj({ source: literal(...DIAG_SOURCES) }),
  // Ids de sesión/trabajo del motor (`ses_…`, `sh_…`, `cm_…`): solo caracteres de id; la carpeta es opcional y no se interpreta en main.
  'jobs:list': obj({ sessionID: str({ min: 1, max: 200, pattern: /^[A-Za-z0-9_-]+$/ }), directory: optional(str({ min: 1, max: 4096 })) }),
  'jobs:stop': obj({
    sessionID: str({ min: 1, max: 200, pattern: /^[A-Za-z0-9_-]+$/ }),
    jobId: str({ min: 1, max: 200, pattern: /^[A-Za-z0-9_-]+$/ }),
    directory: optional(str({ min: 1, max: 4096 }))
  }),
  // Ayudantes (Ajustes): la carpeta debe ser una que la persona eligió (lo comprueba main); aquí solo forma y topes. El nombre y los
  // campos se revalidan en main con las mismas reglas (`validateHelperDef`).
  'helpers:pickFolder': none,
  'helpers:list': obj({ directory: absPath }),
  'helpers:read': obj({ directory: absPath, name: helperName }),
  'helpers:save': obj({
    directory: absPath,
    mode: literal('create', 'edit'),
    def: obj({
      name: helperName,
      description: str({ max: HELPER_LIMITS.description }),
      prompt: str({ max: HELPER_LIMITS.prompt }),
      model: str({ min: 1, max: HELPER_LIMITS.model }),
      allowedTools: arr(helperAllowedItem, HELPER_LIMITS.allowedTools),
      disallowedTools: arr(helperItem, HELPER_LIMITS.tools),
      maxTurns: nullable(num({ int: true, min: 1, max: HELPER_LIMITS.maxTurns })),
      background: bool,
      skills: nullable(arr(helperItem, HELPER_LIMITS.skills))
    })
  }),
  'helpers:inspectForeign': obj({ directory: absPath }),
  // Objetivo / Presupuesto / Revisar cambios (Code). Ids como los de `jobs:*`; textos y números acotados; sin claves extra.
  'goal:get': obj({ sessionID: sessionId, directory: optional(str({ min: 1, max: 4096 })) }),
  'goal:set': obj({
    sessionID: sessionId,
    directory: optional(str({ min: 1, max: 4096 })),
    condition: str({ min: 1, max: GOAL_LIMITS.condition }),
    verify: optional(str({ min: 1, max: GOAL_LIMITS.verify })),
    cap: optional(num({ int: true, min: 1, max: GOAL_LIMITS.capMax })),
    resume: optional(bool)
  }),
  'goal:clear': obj({ sessionID: sessionId, directory: optional(str({ min: 1, max: 4096 })) }),
  'budget:get': obj({ sessionID: sessionId, directory: optional(str({ min: 1, max: 4096 })) }),
  'budget:set': obj({
    sessionID: sessionId,
    directory: optional(str({ min: 1, max: 4096 })),
    config: obj({
      tokens: optional(num({ int: true, min: BUDGET_LIMITS.tokens.min, max: BUDGET_LIMITS.tokens.max })),
      steps: optional(num({ int: true, min: BUDGET_LIMITS.steps.min, max: BUDGET_LIMITS.steps.max })),
      minutes: optional(num({ int: true, min: BUDGET_LIMITS.minutes.min, max: BUDGET_LIMITS.minutes.max })),
      continueOnCut: bool
    })
  }),
  // `model` = «proveedor/modelo» tal como lo usa el motor; sin espacios ni saltos de línea.
  'review:run': obj({
    sessionID: sessionId,
    directory: optional(str({ min: 1, max: 4096 })),
    model: optional(str({ min: 3, max: 200, pattern: /^[^\s]+$/ })),
    freeOnly: optional(literal(true))
  }),
  'jobs:resume': obj({
    sessionID: str({ min: 1, max: 200, pattern: /^[A-Za-z0-9_-]+$/ }),
    jobId: str({ min: 1, max: 200, pattern: /^[A-Za-z0-9_-]+$/ }),
    directory: optional(str({ min: 1, max: 4096 }))
  }),
  'clipboard:readFilesForPaste': obj({ scope: literal('images', 'any') }),
  'project:profile': obj({ folder: absPath }),
  'project:setAccess': obj({ folder: absPath, access: literal('aislado', 'comandos', 'total') }),
  'project:setName': obj({ folder: absPath, name: str({ max: 80 }) }),
  'project:vaultSet': obj({ folder: absPath, text: str({ max: 120000 }) }),
  'project:vaultDelete': obj({ folder: absPath, name: str({ max: 64, min: 1 }) }),
  'project:pickLinked': obj({ folder: absPath }),
  'project:link': obj({ folder: absPath, path: absPath, mode: literal('rw', 'ro') }),
  'project:unlink': obj({ folder: absPath, path: absPath }),
  // base64 de ≤ 10 MB (4/3 de OFFICE_MAX_BYTES + margen); el nombre solo decide el formato, nunca es una ruta.
  'attach:extractOffice': obj({
    name: str({ max: 300, min: 1 }),
    base64: str({ max: Math.ceil((OFFICE_MAX_BYTES * 4) / 3) + 16 })
  }),
  // PDF a traducir: base64 de ≤ 20 MB; el nombre solo se usa para nombrar el resultado.
  'translate:pdfExtract': obj({
    name: str({ max: 300, min: 1 }),
    base64: str({ max: Math.ceil((TRANSLATE_PDF_MAX_BYTES * 4) / 3) + 16 }),
    kind: optional(literal('pdf', 'docx', 'xlsx'))
  }),
  'translate:pdfApply': obj({
    jobId: str({ max: 16, min: 16 }),
    translations: record(str({ max: 20_000 }), TRANSLATE_PDF_MAX_SEGMENTS),
    target: literal(...TRANSLATE_LANGS.map((l) => l.code)),
    deliver: optional(bool)
  }),
  'translate:pdfPageImage': obj({ jobId: str({ max: 16, min: 16 }), page: num({ int: true, min: 1, max: 5000 }) }),
  'translate:pdfClean': obj({ jobId: str({ max: 16, min: 16 }), html: str({ max: TRANSLATE_CLEAN_HTML_MAX, min: 1 }) }),
  'translate:pdfOpen': obj({ jobId: str({ max: 16, min: 16 }), clean: optional(bool) }),
  'translate:pdfSave': obj({ jobId: str({ max: 16, min: 16 }), clean: optional(bool) }),
  'translate:pdfDiscard': obj({ jobId: str({ max: 16, min: 16 }) }),
  'diag:export': none,
  'diag:problem': obj({ message: str({ max: 2000 }), stack: optional(str({ max: 4000 })), origin: optional(literal('chat-doc')) }),
  'diag:latency': obj({
    hito: literal(...HITOS_VENTANA),
    t: num({ min: 0 }),
    modo: literal(...MODOS_LATENCIA),
    sesion: optional(str({ min: 1, max: 200 })),
    turno: optional(num({ int: true, min: 0 })),
    n: optional(num({ int: true, min: 0 })),
    aceptado: optional(bool),
    motivo: optional(literal(...MOTIVOS_RECHAZO)),
    espero: optional(literal(...ESPERAS)),
    distinto: optional(bool),
    proveedor: optional(str({ max: 200 })),
    modelo: optional(str({ max: 200 })),
    variante: optional(str({ max: 60 }))
  }),
  'rating:set': obj({
    sessionId: str({ pattern: RATING_ID_RE }),
    messageId: str({ pattern: RATING_ID_RE }),
    value: nullable(literal(...RATING_VALUES)),
    comment: optional(str({ max: 2000 })),
    model: str({ pattern: RATING_LABEL_RE }),
    service: str({ pattern: RATING_LABEL_RE }),
    mode: str({ pattern: RATING_LABEL_RE }),
    durationMs: optional(num({ min: 0, max: 1e12 })),
    tokens: optional(
      obj({
        input: num({ min: 0, max: 1e12 }),
        output: num({ min: 0, max: 1e12 }),
        reasoning: num({ min: 0, max: 1e12 }),
        cacheRead: num({ min: 0, max: 1e12 }),
        cacheWrite: num({ min: 0, max: 1e12 })
      })
    )
  }),
  'rating:list': obj({ sessionId: str({ pattern: RATING_ID_RE }) }),
  'settings:get': none,
  'settings:set': partial({
    defaultModel: modelChoice,
    defaultModelChosen: bool,
    theme: literal('system', 'light', 'dark'),
    sidebarGlass: literal('solid', 'soft', 'glass'),
    summaryCardOrder: partial({
      code: arr(literal('project', 'plan', 'background', 'context', 'changes'), 5),
      tasks: arr(literal('project', 'plan', 'background', 'context', 'changes'), 5)
    }),
    recentFolders: arr(absPath, 50),
    tasksGlobalInstructions: str({ max: 20_000 }),
    userInstructions: str({ max: 4_000 }),
    onboarded: bool,
    routinesTermsAcknowledged: bool,
    checkUpdates: bool,
    learningEnabled: bool,
    language: literal('system', 'es', 'en'),
    engineExperiments: engineExperimentsShape,
    engineLimits: engineLimitsShape,
    rememberAlways: bool,
    gitHooksEnabled: bool,
    userHooksEnabled: bool,
    // 1.8.12: búsqueda web con cualquier IA y sugerencia en las tarjetas de permiso (ambas apagadas por defecto).
    // `userHooksSha256` y `userHooksReview` NO se aceptan desde el renderer: la huella de los ganchos solo la escribe main al guardar el archivo
    // (`user-hooks-store.ts`) o al migrar (`store.ts`); si el renderer pudiera escribirla, «aprobar» un archivo no pasaría por la app.
    webSearchAnyProvider: bool,
    permissionSuggestions: bool,
    // Paquete B6: modelos de respaldo (hasta 3, `proveedor/modelo`) y consentimiento para otro proveedor (apagado por defecto).
    modelFallback: obj({
      // Ausente = encendido (valores guardados antes del interruptor); `normalizeModelFallback` lo resuelve.
      enabled: (value: unknown, path = '') => (value === undefined ? true : bool(value, path)),
      models: arr(str({ min: 3, max: MODEL_FALLBACK_REF_MAX, pattern: MODEL_FALLBACK_REF_RE }), MODEL_FALLBACK_MAX),
      otherProvider: bool
    }),
    // Conectores de confianza en Code (nombres válidos de servidor MCP; tope igual que `MAX_CODE_TRUSTED_MCP`).
    codeTrustedMcp: arr(mcpName, 200),
    modoPlan: bool
    // `opencodeBin` NO se acepta desde el renderer: solo main la escribe, tras validar el binario (`app:pickOpencodeBin`).
  }),
  'settings:addRecentFolder': pathReq,
  'settings:forgetAlways': none,
  'settings:alwaysList': obj({ directory: absPath }),
  'settings:alwaysRevoke': obj({ directory: absPath, id: str({ min: 1, max: ALWAYS_LIMITS.id, pattern: ALWAYS_ID_RE }) }),
  'settings:hooksRead': none,
  // El texto se valida por completo en main (`validateHooksText`); aquí solo el tope de longitud (64 KB en bytes ≤ 64 K caracteres de 1 byte; el resto lo corta la validación).
  'settings:hooksWrite': obj({ text: str({ max: HOOKS_MAX_FILE_BYTES }) })
}

// ── Flujo rama → subir → pull request (F8-B190): lista blanca de caracteres para todo lo que llega a git/gh ──
const prBranch: Validator<string> = (v, path = '') => {
  const s = str({ max: MAX_BRANCH_LEN, min: 1 })(v, path)
  if (!isValidBranchName(s)) throw new ValidationError(`Parámetro "${path}" no es un nombre de rama válido`)
  return s
}
const prRemote: Validator<string> = (v, path = '') => {
  const s = str({ max: 64, min: 1 })(v, path)
  if (!isValidRemoteName(s)) throw new ValidationError(`Parámetro "${path}" no es un nombre de remoto válido`)
  return s
}
const prSha = str({ max: 64, min: 40, pattern: /^[0-9a-f]+$/ })
const prTitle: Validator<string> = (v, path = '') => {
  const s = str({ max: MAX_PR_TITLE, min: 1 })(v, path)
  if (!checkPrTitle(s).ok) throw new ValidationError(`Parámetro "${path}" no es un título válido`)
  return s
}
const prBody: Validator<string> = (v, path = '') => {
  const s = str({ max: MAX_PR_BODY })(v, path)
  if (!checkPrBody(s).ok) throw new ValidationError(`Parámetro "${path}" no es un texto válido`)
  return s
}
const prRef: Validator<string> = (v, path = '') => {
  const s = str({ max: 300, min: 1 })(v, path)
  if (!parsePrRef(s).ok) throw new ValidationError(`Parámetro "${path}" no es un PR válido`)
  return s
}
const prComment = obj({
  path: str({ max: 1024, min: 1 }),
  line: num({ int: true, min: 0, max: 10_000_000 }),
  body: str({ max: 4000, min: 1 })
})

const CODE_SCHEMAS: { [C in CodeInvokeChannel]: Validator<CodeRequest<C>> } = {
  'pty:create': ptyCreate,
  'pty:write': obj({ id, data: str({ max: 1024 * 1024 }) }),
  'pty:resize': obj({ id, cols: num({ int: true, min: 1, max: 1000 }), rows: num({ int: true, min: 1, max: 500 }) }),
  'pty:kill': obj({ id }),
  'pty:list': none,
  'pty:available': none,
  'git:isRepo': cwdReq,
  'git:status': cwdReq,
  'git:diff': obj({ cwd: absPath, path: optional(str({ max: 4096 })), staged: optional(bool) }),
  'git:branches': cwdReq,
  'git:currentBranch': cwdReq,
  'git:worktrees': cwdReq,
  'git:createWorktree': obj({ cwd: absPath, branch: str({ max: 250, min: 1 }), base: optional(str({ max: 250 })) }),
  'git:removeWorktree': obj({ cwd: absPath, path: absPath, force: optional(bool) }),
  'git:commit': obj({ cwd: absPath, message: str({ max: 100_000, min: 1 }), stageAll: optional(bool) }),
  'git:log': obj({ cwd: absPath, n: optional(num({ int: true, min: 1, max: 1000 })) }),
  'git:discard': obj({ cwd: absPath, paths: arr(str({ max: 4096, min: 1 }), 200), scope: optional(literal('all', 'unstaged')) }),
  'git:discardHunk': obj({
    cwd: absPath,
    path: str({ max: 4096, min: 1 }),
    index: num({ int: true, min: 0, max: 100_000 }),
    hunk: str({ max: 1_000_000, min: 1 })
  }),
  'git:discardUndo': obj({ cwd: absPath, undoId: str({ max: 64, min: 1, pattern: /^[0-9a-f-]{36}$/ }) }),
  'pr:status': cwdReq,
  'pr:gh': obj({ cwd: absPath, remote: optional(prRemote) }),
  'pr:createBranch': obj({ cwd: absPath, name: prBranch }),
  'pr:pushPlan': obj({ cwd: absPath, remote: prRemote }),
  'pr:push': obj({
    cwd: absPath,
    remote: prRemote,
    branch: prBranch,
    expectHead: prSha,
    typedBranch: optional(str({ max: MAX_BRANCH_LEN }))
  }),
  'pr:changes': obj({ cwd: absPath, remote: prRemote, base: prBranch }),
  'pr:workDiff': obj({ cwd: absPath, staged: optional(bool) }),
  'pr:view': obj({ cwd: absPath, remote: prRemote, branch: prBranch }),
  'pr:create': obj({
    cwd: absPath,
    remote: prRemote,
    title: prTitle,
    body: prBody,
    base: prBranch,
    draft: bool,
    branch: prBranch,
    expectHead: prSha
  }),
  'pr:reviewInfo': obj({ cwd: absPath, remote: prRemote, ref: prRef }),
  'pr:postReview': obj({
    cwd: absPath,
    remote: prRemote,
    number: num({ int: true, min: 1, max: 9_999_999 }),
    headSha: prSha,
    summary: str({ max: 20_000 }),
    comments: arr(prComment, 30)
  }),
  // Comparar modelos: el renderer solo manda ids e índices; las rutas y las ramas las decide main.
  'compare:list': none,
  'compare:preflight': cwdReq,
  'compare:start': obj({
    id: compareId,
    mode: literal('code', 'chat'),
    cwd: optional(absPath),
    models: compareModels,
    prompt: str({ max: 200_000, min: 1 }),
    permissionMode: optional(literal('manual', 'acceptEdits', 'auto', 'bypass'))
  }),
  'compare:cancel': obj({ id: compareId, index: optional(compareIndex) }),
  'compare:retry': obj({ id: compareId, index: compareIndex }),
  'compare:diff': obj({ id: compareId, index: compareIndex }),
  'compare:adopt': obj({ id: compareId, index: compareIndex, force: optional(bool) }),
  'compare:discard': obj({ id: compareId, index: compareIndex }),
  'compare:close': obj({ id: compareId }),
  'compare:exportBench': obj({ id: compareId }),
  'dialog:openFolder': openFolderOpts,
  'dialog:revealInFinder': pathReq,
  'dialog:openInEditor': pathReq,
  'dialog:checkFolderAccess': pathReq,
  'dialog:openFolderPrivacy': optional(obj({ pane: optional(literal('files', 'allFiles')) })),
  'project:scan': obj({ path: absPath, rulesOnly: optional(bool) }),
  'project:setLive': obj({ dirs: arr(absPath, 24) }),
  'project:trustEngine': obj({ dir: absPath }),
  'project:untrustEngine': obj({ dir: absPath }),
  'dialog:resetFolderPermission': obj({ path: absPath, scope: optional(literal('all', 'engine')) }),
  'files:watch': obj({ folder: absPath, subId: filesSubId }),
  'files:setDirs': obj({ subId: filesSubId, dirs: arr(str({ max: 4096 }), 100) }),
  'files:unwatch': obj({ subId: filesSubId }),
  'files:docInfo': obj({ cwd: absPath, paths: arr(str({ max: 4096, min: 1 }), 40) }),
  'files:openDoc': obj({ cwd: absPath, path: str({ max: 4096, min: 1 }) }),
  'files:revealDoc': obj({ cwd: absPath, path: str({ max: 4096, min: 1 }) }),
  'files:create': obj({ cwd: absPath, parent: str({ max: 4096 }), name: entryName, kind: literal('file', 'dir') }),
  'files:rename': obj({ cwd: absPath, path: str({ max: 4096, min: 1 }), name: entryName }),
  'files:trash': obj({ cwd: absPath, path: str({ max: 4096, min: 1 }) }),
  'editors:list': cwdReq,
  'editors:open': obj({ cwd: absPath, id: literal(...EDITOR_IDS) })
}

const TASKS_SCHEMAS: { [C in TasksInvokeChannel]: Validator<TasksRequest<C>> } = {
  'tasks:pickFolder': none,
  'tasks:listFolders': none,
  'tasks:approveFolder': folderReq,
  'tasks:chatFolder:create': none,
  'tasks:chatIndex:list': none,
  'tasks:chatIndex:upsert': obj({
    folder: absPath,
    sessionId,
    title: str({ max: 300 }),
    updatedAt: num({ int: true, min: 0, max: 8_640_000_000_000_000 })
  }),
  'tasks:chatIndex:remove': obj({ folder: absPath, sessionId: optional(sessionId) }),
  'tasks:removeFolder': folderReq,
  'tasks:start': obj({ folder: absPath, fullAccess: optional(bool) }),
  'tasks:catalog:confirm': none,
  'tasks:jobs:list': obj({
    folder: absPath,
    fullAccess: optional(bool),
    sessionID: str({ min: 1, max: 200, pattern: /^[A-Za-z0-9_-]+$/ })
  }),
  'tasks:jobs:stop': obj({
    folder: absPath,
    fullAccess: optional(bool),
    sessionID: str({ min: 1, max: 200, pattern: /^[A-Za-z0-9_-]+$/ }),
    jobId: str({ min: 1, max: 200, pattern: /^[A-Za-z0-9_-]+$/ })
  }),
  'tasks:jobs:resume': obj({
    folder: absPath,
    fullAccess: optional(bool),
    sessionID: str({ min: 1, max: 200, pattern: /^[A-Za-z0-9_-]+$/ }),
    jobId: str({ min: 1, max: 200, pattern: /^[A-Za-z0-9_-]+$/ })
  }),
  'tasks:grantFullAccess': folderReq,
  'tasks:revokeFullAccess': folderReq,
  'tasks:fullAccess:state': none,
  'tasks:fullAccess:consent': none,
  'tasks:fullAccess:revokeAll': none,
  'tasks:deliverables': obj({ folder: absPath, since: num({ min: 0 }) }),
  'tasks:reveal': pathReq,
  'tasks:openPath': pathReq,
  'tasks:chatOffice:prepare': obj({
    files: (v, path) => {
      const files = arr(
        obj({
          name: str({ min: 1, max: 240, pattern: /^[^\/\\\x00-\x1f]+\.(docx|xlsx|pptx)$/i }),
          base64: str({ min: 4, max: Math.ceil(OFFICE_MAX_BYTES / 3) * 4, pattern: /^[A-Za-z0-9+/]+={0,2}$/ })
        }),
        MAX_ATTACHMENTS
      )(v, path)
      if (!files.length) throw new ValidationError('Se necesita al menos un adjunto Office')
      return files
    }
  }),
  'tasks:importFiles': folderReq,
  'tasks:attachDroppedFile': obj({
    folder: absPath,
    name: str({ min: 1, max: 255, pattern: /^(?!.*[. ]$)[^/\\:<>"|?*\x00-\x1f]+$/ }),
    base64: str({
      max: 4 * Math.ceil(PASTE_MAX_FILE_BYTES / 3),
      pattern: /^[A-Za-z0-9+/]*={0,2}$/
    })
  }),
  'tasks:pasteFromClipboard': folderReq,
  'tasks:reviewFile': pathReq,
  'tasks:previewFile': obj({
    path: absPath,
    maxBytes: optional(num({ int: true, min: 1, max: MAX_ARTIFACT_HTML_BYTES })),
    posters: optional(bool)
  }),
  'tasks:project:get': folderReq,
  'tasks:project:save': obj({
    folder: absPath,
    name: optional(str({ max: 200 })),
    instructions: optional(str({ max: 20_000 })),
    links: optional(links),
    memoryEnabled: optional(bool)
  }),
  'tasks:memory:get': folderReq,
  'tasks:memory:save': obj({ folder: absPath, content: str({ max: 2 * 1024 * 1024 }) }),
  'tasks:memory:delete': folderReq,
  'tasks:learn:get': obj({ folder: optional(absPath) }),
  'tasks:learn:accept': obj({ folder: optional(absPath), proposals: arr(learnedProposal, 20) }),
  'tasks:learn:remove': obj({ alcance: learnedScope, folder: optional(absPath), id: learnedEntryId }),
  'tasks:learn:clear': obj({ alcance: learnedScope, folder: optional(absPath) }),
  'tasks:mem:get': obj({ folder: optional(absPath) }),
  'tasks:mem:accept': obj({ folder: optional(absPath), proposals: arr(learnedProposal, 20) }),
  'tasks:mem:update': obj({
    alcance: learnedScope,
    folder: optional(absPath),
    id: learnedEntryId,
    tipo: optional(literal('preferencia', 'convencion', 'decision', 'solucion')),
    texto: optional(str({ max: 300, min: 1 }))
  }),
  'tasks:mem:remove': obj({ alcance: learnedScope, folder: optional(absPath), id: learnedEntryId }),
  'tasks:mem:clear': obj({ alcance: learnedScope, folder: optional(absPath) }),
  'tasks:mem:forgetAll': none,
  'tasks:instr:get': obj({ folder: absPath }),
  'tasks:instr:save': obj({ folder: absPath, content: str({ max: 200_000 }) }),
  'tasks:skill:accept': obj({
    folder: absPath,
    name: str({ max: 64, min: 1, pattern: /^[a-z0-9]+(-[a-z0-9]+)*$/ }),
    description: str({ max: 1024, min: 1 }),
    body: str({ max: 20_000, min: 1 })
  }),
  'tasks:skill:approved': folderReq,
  'tasks:skill:trust': obj({ folder: absPath, name: str({ max: 64, min: 1, pattern: /^[a-z0-9]+(-[a-z0-9]+)*$/ }) }),
  'tasks:skill:remove': obj({ folder: absPath, name: str({ max: 64, min: 1, pattern: /^[a-z0-9]+(-[a-z0-9]+)*$/ }) }),
  'tasks:learn:pending:list': none,
  'tasks:learn:pending:acceptMemory': obj({ id, proposals: arr(learnedProposal, 20) }),
  'tasks:learn:pending:acceptSkill': obj({
    id,
    name: str({ max: 64, min: 1, pattern: /^[a-z0-9]+(-[a-z0-9]+)*$/ }),
    description: str({ max: 1024, min: 1 }),
    body: str({ max: 20_000, min: 1 })
  }),
  'tasks:learn:pending:discard': obj({ id }),
  'tasks:learn:pending:discardAll': none,
  'tasks:learn:pending:ackDropped': none,
  'tasks:viewer:open': obj({ path: absPath, lang: literal('es', 'en'), theme: literal('light', 'dark'), openingId: compareId }),
  'tasks:presentPptx': pathReq,
  'tasks:viewer:attach': obj({ rect: browserRect, visible: bool }),
  'tasks:viewer:close': obj({ openingId: compareId, reason: optional(literal('timeout', 'error')) }),
  'tasks:network:state': none,
  'tasks:network:setToggle': obj({ key: literal('npmEnabled', 'pypiEnabled', 'webSearchEnabled'), value: bool }),
  'tasks:network:setHost': networkSetHost,
  'tasks:network:setException': obj({ host: exceptionHost, internal: bool, ports: arr(num({ int: true, min: 1, max: 65535 }), 10) }),
  'tasks:network:allowOnce': obj({ folder: absPath, host: egressHost }),
  'tasks:deleteGrant:get': folderReq,
  'tasks:deleteGrant:set': obj({ folder: absPath, allowed: bool }),
  'routines:list': none,
  'routines:save': obj({
    id: optional(id),
    name: str({ max: 200, min: 1 }),
    prompt: str({ max: 100_000, min: 1 }),
    mode: literal('chat', 'tasks', 'code'),
    approvalMode: optional(literal('manual', 'auto', 'bypass')),
    folder: optional(nullable(absPath)),
    model: modelChoice,
    schedule,
    enabled: bool,
    originSessionId: optional(nullable(id)),
    sessionMode: optional(literal('fresh', 'continue')),
    onAsk: optional(literal('reject', 'wait')),
    allow: optional(arr(obj({ permission: permName, pattern }), 50)),
    allowHosts: optional(arr(host, 50)),
    fullAccess: optional(bool),
    fullAccessConsentAt: optNull(num({ min: 0 })),
    onMissed: optional(literal('ask', 'run', 'skip'))
  }),
  'routines:delete': obj({ id }),
  'routines:toggle': obj({ id, enabled: bool }),
  'routines:runNow': obj({ id }),
  'routines:history': (v, p) => optional(obj({ id: optional(id), limit: optional(num({ int: true, min: 1, max: 1000 })) }))(v, p) ?? {},
  'routines:preview': obj({ schedule }),
  'routines:inbox:list': none,
  'routines:inbox:resolve': obj({ id, action: literal('approve', 'dismiss', 'run', 'skip') }),
  'computer:status': none,
  'computer:requestPermissions': none,
  'computer:repairPermissions': none,
  'computer:reportPermsStall': none,
  'computer:guideAppAccess': obj({ pane: literal('screen', 'allFiles') }),
  'computer:winConsent': obj({ action: literal('show', 'check', 'uncheck', 'confirm', 'revoke') }),
  'computer:auditLog': none,
  'computer:stop': none,
  'computer:stopSession': obj({ sessionId }),
  'computer:resume': none,
  'computer:state': none,
  'computer:session': obj({
    active: bool,
    label: optional(str({ max: 500 })),
    sessionId: optional(sessionId),
    folder: optional(absPath),
    isolated: optional(bool),
    sessionIds: optional(arr(sessionId, 128))
  }),
  'computer:grants': none,
  'computer:setGrant': obj({
    bundleId: str({ max: 255, min: 1 }),
    name: str({ max: 255, min: 1 }),
    tier: literal('view', 'click', 'full')
  }),
  'computer:revokeGrant': obj({ bundleId: str({ max: 255, min: 1 }) }),
  'computer:denyApp': obj({ bundleId: str({ max: 255, min: 1 }), name: str({ max: 255, min: 1 }) }),
  'computer:undenyApp': obj({ bundleId: str({ max: 255, min: 1 }) }),
  'tasks:hostExec:respond': obj({ id: hexId, decision: literal('allow', 'deny') }),
  'tasks:hostExec:pending': none,
  'tasks:connector:respond': obj({ id: hexId, decision: literal('allow', 'task', 'deny') }),
  'tasks:connector:pending': none,
  'computer:respondAccess': obj({
    id: str({ max: 100, min: 1 }),
    decisions: arr(
      obj({
        bundleId: str({ max: 255, min: 1 }),
        name: str({ max: 255, min: 1 }),
        decision: literal('view', 'click', 'full', 'deny')
      }),
      20
    ),
    feedback: optional(str({ max: 1000 })),
    approvePlan: optional(bool),
    cancel: optional(bool),
    scope: optional(literal('session', 'always')),
    alsoBlock: optional(bool)
  }),
  'computer:revokePlan': obj({ sessionId }),
  'computer:approvedPlans': none,
  'computer:showMainWindow': none,
  'computer:chatLayout': obj({
    sessionId,
    layout: literal('note', 'chat', 'flip', 'check'),
    height: optional(num({ int: true, min: 245, max: 440 }))
  }),
  'computer:promptVisible': obj({ visible: bool, sessionId: optional(sessionId) }),
  'tasks:keepAwakeState': none,
  'tasks:keepAwakeSetting': obj({ enabled: bool }),
  'tasks:keepAwakeActive': obj({ active: bool }),

  // Lote B: carpetas
  'tasks:folders:get': folderReq,
  'tasks:access:apply': folderReq,
  'tasks:folders:check': pathReq,
  'tasks:folders:link': obj({ folder: absPath, path: absPath, mode: folderMode, trust: optional(bool), restart: optional(bool) }),
  'tasks:folders:unlink': obj({ folder: absPath, path: absPath, restart: optional(bool) }),
  'tasks:trusted:list': none,
  'tasks:trusted:set': obj({ path: absPath, mode: folderMode }),
  'tasks:trusted:remove': pathReq,
  'tasks:policy': none,
  'craft:status': none,
  'craft:install': none,
  'craft:cancel': none,
  'craft:remove': none,
  'runtimes:status': none,
  'runtimes:install': none,
  'runtimes:cancel': none,
  'runtimes:remove': none,
  'video:imageSearchStatus': none,
  'video:imageSearchSave': obj({ provider: literal('serper', 'brave'), key: optional(str({ max: 512, pattern: /^[\x21-\x7e]*$/ })) }),
  'video:status': none,
  'video:install': none,
  'video:cancel': none,
  'video:remove': none,
  'preflight:run': none,
  'preflight:wsl': none,
  'preflight:wsl:restart': none,
  'preflight:trust': none,
  'preflight:trust:remove': none,
  'preflight:fail': obj({ id: literal(...PREFLIGHT_ORDER), code: optional(str({ max: 80 })), message: optional(str({ max: 1000 })) }),
  'doctor:run': none,
  'tasks:sandbox:status': optional(obj({ force: optional(bool) })),
  'tasks:sandbox:setup': none,
  'tasks:sandbox:cancel': none,
  // Lote B: actividad, tareas, preferencias y almacenamiento
  'tasks:activity': none,
  'tasks:viewing': obj({ folder: nullable(absPath), fullAccess: optional(bool) }),
  'tasks:tasks:list': none,
  'tasks:tasks:setMeta': obj({
    sessionId,
    folder: absPath,
    fullAccess: bool,
    title: optional(str({ max: 500 })),
    pinned: optional(bool),
    group: optNull(group)
  }),
  'tasks:tasks:forget': obj({ sessionId }),
  'tasks:prefs:get': none,
  'tasks:prefs:set': partial({
    autoArchiveDays: num({ int: true, min: 0, max: 365 }),
    idleStopMinutes: num({ int: true, min: 0, max: 1440 }),
    stallWarnMinutes: num({ int: true, min: 0, max: 240 }),
    maxServers: num({ int: true, min: 1, max: 12 }),
    sandboxDenialNotices: bool,
    notify: partial({ enabled: bool, done: bool, approval: bool, question: bool, error: bool })
  }),
  'tasks:storage:report': none,
  'tasks:usage:summary': none,
  'tasks:storage:clean': obj({ key: storageKey, scope: literal('cache', 'all') }),
  'tasks:storage:cleanScreenshots': none,
  'tasks:storage:cleanRestorePoints': none,
  // Puntos de restauración
  'tasks:restore:create': obj({ folder: absPath, sessionId, label: shortText }),
  'tasks:restore:list': obj({ folder: absPath, sessionId }),
  'tasks:restore:changes': obj({ folder: absPath, pointId: hexId }),
  'tasks:restore:apply': obj({ folder: absPath, pointId: hexId, paths: optional(arr(str({ max: 4096, min: 1 }), 5000)) }),
  'tasks:restore:forget': obj({ sessionId }),
  // Lote B: proyecto, MCP y permisos recordados
  'tasks:agentsMd:get': folderReq,
  'tasks:agentsMd:save': obj({ folder: absPath, content: str({ max: 200_000 }) }),
  'tasks:mcp:list': none,
  'tasks:mcp:set': obj({ name: mcpName, tasks: optional(bool), askEachTool: optional(bool) }),
  'tasks:rules:list': (v, p) => optional(obj({ folder: optional(absPath) }))(v, p) ?? {},
  'tasks:rules:add': obj({ folder: absPath, permission: permName, patterns: arr(pattern, 50) }),
  'tasks:rules:remove': obj({ id }),
  // Lote B: archivos
  'tasks:zip': obj({ paths: arr(absPath, 500), suggestedName: optional(fileName) }),
  'tasks:quickLook': pathReq,
  'tasks:exportMarkdown': obj({ suggestedName: fileName, content: str({ max: 20 * 1024 * 1024 }) }),
  'tasks:htmlToPdf': pathReq,

  // Lote C: preferencias de computer use
  'computer:prefs:get': none,
  'computer:prefs:set': partial({
    mode: literal('background', 'full'),
    hideOtherApps: bool,
    unhideOnFinish: bool
  }),
  'computer:teachRespond': obj({ id: hexId, action: literal('next', 'exit') }),
  'computer:record:start': obj({ mic: bool }),
  'computer:record:stop': (v, p) => optional(obj({ discard: optional(bool) }))(v, p) ?? {},
  'computer:record:prepare': obj({ id: hexId, folder: absPath, includeTyped: bool }),

  // Lote C: Modo auto (handlers de C3)
  'tasks:auto:state': none,
  'tasks:auto:set': partial({
    enabled: bool,
    folder: obj({ path: absPath, on: bool }),
    task: obj({ sessionId, on: bool }),
    viewApps: arr(str({ max: 255, min: 1, pattern: /^[A-Za-z0-9._-]+$/ }), 100)
  }),
  'tasks:auto:revoke': obj({ id }),
  'tasks:auto:clearLog': none,
  'tasks:auto:consider': obj({
    folder: absPath,
    fullAccess: bool,
    requestId: str({ max: 200, min: 1, pattern: /^[A-Za-z0-9_-]+$/ })
  }),
  'tasks:auto:turn': obj({ folder: absPath, fullAccess: bool, sessionId, stopped: bool }),
  'tasks:auto:personApproved': obj({ sessionId })
}

const exportPart = tagged('kind', {
  text: obj({ kind: literal('text'), text: str({ max: EXPORT_LIMITS.text }) }),
  reasoning: obj({ kind: literal('reasoning'), text: str({ max: EXPORT_LIMITS.text }) }),
  tool: obj({ kind: literal('tool'), tool: str({ max: 100 }), detail: str({ max: EXPORT_LIMITS.detail }) })
})
const exportTurn = obj({
  role: literal('user', 'assistant'),
  at: num({ min: 0, max: 8.64e15 }),
  parts: arr(exportPart, EXPORT_LIMITS.parts),
  files: arr(str({ max: EXPORT_LIMITS.name }), EXPORT_LIMITS.files)
})
/** Conversación a exportar: topes por campo y un tope TOTAL de texto (20 MB) para que un renderer comprometido no agote la memoria. */
const exportDoc: Validator<ExportDoc> = (v, path = '') => {
  const doc = obj({
    title: str({ max: 500 }),
    createdAt: num({ min: 0, max: 8.64e15 }),
    model: str({ max: 200 }),
    turns: arr(exportTurn, EXPORT_LIMITS.turns)
  })(v, path)
  let total = 0
  for (const turn of doc.turns) for (const p of turn.parts) total += p.kind === 'tool' ? p.detail.length : p.text.length
  if (total > 20 * 1024 * 1024) throw new ValidationError(`Parámetro "${path}" demasiado grande`)
  return doc
}
const exportConversationReq = obj({
  format: literal('md', 'pdf'),
  doc: exportDoc,
  options: obj({ reasoning: bool, tools: bool, attachments: bool }),
  lang: literal('es', 'en')
})
const artifactContext = tagged('kind', {
  chat: obj({ kind: literal('chat'), sessionId: str({ min: 1, max: 200, pattern: /^[A-Za-z0-9_-]+$/ }) }),
  file: obj({ kind: literal('file'), path: absPath, root: optional(absPath) })
})
const artifactPayload = obj({ title: str({ max: 500 }), html: str({ max: MAX_ARTIFACT_HTML_BYTES }), context: optional(artifactContext) })
type ExtrasReq<C extends IpcExtrasInvokeChannel> = IpcExtrasInvokeContract[C]['req']
const EXTRAS_SCHEMAS: { [C in IpcExtrasInvokeChannel]: Validator<ExtrasReq<C>> } = {
  'extras:getPrefs': none,
  'extras:setPrefs': partial({
    quickEntryShortcut: str({ max: 100 }),
    modelsByMode: partial({ chat: modelChoice, code: modelChoice, tasks: modelChoice }),
    planExecModels: partial({ plan: modelRef, exec: modelRef }),
    showTray: bool,
    notificationsEnabled: bool,
    soundEnabled: bool,
    keybindings: record(nullable(str({ max: 60 })), 100)
  }),
  'extras:versions': none,
  'extras:openArtifact': artifactPayload,
  'extras:downloadHtml': artifactPayload,
  'extras:downloadHtmlAsPdf': artifactPayload,
  'extras:downloadSlidesAsPptx': artifactPayload,
  'extras:presentSlides': artifactPayload,
  'extras:transcribeAudio': obj({ samples: audioSamples }),
  'extras:chatDoc:open': tagged('kind', {
    pdf: obj({
      kind: literal('pdf'),
      title: str({ max: 500 }),
      html: str({ max: MAX_ARTIFACT_HTML_BYTES }),
      context: optional(artifactContext),
      sessionId: str({ max: 200 }),
      lang: literal('es', 'en'),
      theme: literal('light', 'dark')
    }),
    xlsx: obj({
      kind: literal('xlsx'),
      title: str({ max: 500 }),
      data: xlsxData,
      sessionId: str({ max: 200 }),
      lang: literal('es', 'en'),
      theme: literal('light', 'dark')
    }),
    pptx: obj({
      kind: literal('pptx'),
      title: str({ max: 500 }),
      data: pptxData,
      sessionId: str({ max: 200 }),
      lang: literal('es', 'en'),
      theme: literal('light', 'dark')
    }),
    docx: obj({
      kind: literal('docx'),
      title: str({ max: 500 }),
      data: docxData,
      sessionId: str({ max: 200 }),
      lang: literal('es', 'en'),
      theme: literal('light', 'dark')
    })
  }),
  'extras:chatDoc:attach': obj({ rect: browserRect, visible: bool }),
  'extras:chatDoc:close': obj({ sessionId: str({ max: 200 }) }),
  'extras:chatDoc:openExternal': tagged('kind', {
    pdf: obj({
      kind: literal('pdf'),
      title: str({ max: 500 }),
      html: str({ max: MAX_ARTIFACT_HTML_BYTES }),
      context: optional(artifactContext)
    }),
    xlsx: obj({ kind: literal('xlsx'), title: str({ max: 500 }), data: xlsxData }),
    pptx: obj({ kind: literal('pptx'), title: str({ max: 500 }), data: pptxData }),
    docx: obj({ kind: literal('docx'), title: str({ max: 500 }), data: docxData })
  }),
  'extras:presentPptx': pathReq,
  'extras:importPptx': obj({
    name: str({ min: 1, max: 255, pattern: /\.pptx$/i }),
    base64: str({ min: 4, max: Math.ceil(OFFICE_MAX_BYTES / 3) * 4, pattern: /^[A-Za-z0-9+/]+={0,2}$/ })
  }),
  'extras:chatFile:info': obj({ paths: arr(str({ max: 4096, min: 1 }), 40), posters: optional(bool) }),
  'extras:chatFile:read': pathReq,
  'extras:chatFile:viewNative': obj({ path: absPath, lang: literal('es', 'en'), theme: literal('light', 'dark') }),
  'extras:chatFile:open': pathReq,
  'extras:chatFile:reveal': pathReq,
  'extras:gallery:list': none,
  'extras:gallery:thumb': pathReq,
  'extras:gallery:remove': pathReq,
  'extras:exportConversation': exportConversationReq,
  'extras:downloadChatDoc': tagged('kind', {
    xlsx: obj({ kind: literal('xlsx'), title: str({ max: 500 }), data: xlsxData }),
    pptx: obj({ kind: literal('pptx'), title: str({ max: 500 }), data: pptxData }),
    docx: obj({ kind: literal('docx'), title: str({ max: 500 }), data: docxData })
  }),
  'extras:quickSubmit': obj({ text: str({ max: 100_000 }) }),
  'extras:quickHide': none,
  'extras:quickToggle': none,
  'extras:suspendShortcut': obj({ suspended: bool }),
  'extras:takePendingPrompt': none,
  'extras:import:pick': obj({ source: literal('project-folder', 'mcp-file') }),
  'extras:import:apply': obj({
    token: str({ max: 64, min: 16, pattern: /^[a-f0-9]+$/ }),
    ids: arr(str({ max: 8, min: 2, pattern: /^[im][0-9]{1,4}$/ }), 200)
  }),
  // Proyectos del Chat (F8-B185): ids de 16 hex generados por main; el renderer nunca manda una ruta (diálogo nativo → ficha de 32 hex o bytes en base64).
  'projects:list': none,
  'projects:create': obj({
    name: str({ max: PROJECT_LIMITS.maxNameChars, min: 1 }),
    instructions: optional(str({ max: PROJECT_LIMITS.maxInstructionsChars }))
  }),
  'projects:update': obj({
    id: projectId,
    name: optional(str({ max: PROJECT_LIMITS.maxNameChars, min: 1 })),
    instructions: optional(str({ max: PROJECT_LIMITS.maxInstructionsChars }))
  }),
  'projects:delete': obj({ id: projectId }),
  'projects:pickFiles': obj({ id: projectId }),
  'projects:addPicked': obj({ id: projectId, token: str({ max: 32, min: 32, pattern: /^[a-f0-9]+$/ }) }),
  'projects:addBytes': obj({
    id: projectId,
    name: str({ max: 300, min: 1 }),
    base64: str({ max: Math.ceil((PROJECT_LIMITS.maxFileBytes * 4) / 3) + 16 })
  }),
  'projects:removeFile': obj({ id: projectId, fileId: projectId }),
  'projects:assign': obj({ sessionId, projectId: nullable(projectId) }),
  'projects:context': obj({ sessionId, query: str({ max: 20_000 }), recent: optional(str({ max: 4000 })) }),
  'personalizacion:skills:list': none,
  'personalizacion:skills:setEnabled': obj({ id: skillId, enabled: bool }),
  'personalizacion:skills:pick': none,
  'personalizacion:skills:install': obj({ token: str({ max: 32, min: 32, pattern: /^[a-f0-9]+$/ }) }),
  'personalizacion:skills:remove': obj({ name: skillId }),
  'mcp:getConfig': none,
  'mcp:save': obj({ name: mcpName, entry: mcpEntry, previousName: optional(mcpName) }),
  'mcp:remove': obj({ name: mcpName }),
  'mcp:setEnabled': obj({ name: mcpName, enabled: bool }),
  'mcp:revealConfig': none,
  'mcp:catalog': none,
  'mcp:installCatalog': obj({
    id: str({ max: 64, min: 1, pattern: /^[a-z0-9-]+$/ }),
    name: mcpName,
    inputs: record(str({ max: 4096 }), 10),
    enable: bool,
    askEachUse: bool
  }),
  'mcp:localPickClient': obj({ id: str({ max: 64, min: 1, pattern: /^[a-z0-9-]+$/ }) }),
  'mcp:installLocal': obj({
    id: str({ max: 64, min: 1, pattern: /^[a-z0-9-]+$/ }),
    name: mcpName,
    understandThirdParty: literal(true),
    understandData: literal(true),
    askEachUse: bool
  }),
  // Telegram (F8-B187): el token entra una sola vez por `saveToken` (tope de largo, sin dejar rastro en el esquema); nada vuelve a la ventana salvo el estado.
  'telegram:getState': none,
  'telegram:setEnabled': obj({ enabled: bool }),
  'telegram:saveToken': obj({ token: str({ min: 1, max: 200 }) }),
  'telegram:startLinking': none,
  'telegram:unlink': none,
  'telegram:removeBot': none,
  'telegram:panic': none,
  'telegram:sendTest': none,
  'telegram:setAllowWrite': obj({ enabled: bool }),
  'telegram:setSummariesOnly': obj({ enabled: bool }),
  'telegram:releaseSession': none
}

/** Envuelve un `parseX` estricto de `shared/` (devuelve `null` si es inválido) como validador que lanza `ValidationError`. */
function strictParser<T>(parse: (raw: unknown) => T | null): Validator<T> {
  return (v, path = '') => {
    const out = parse(v)
    if (out === null) throw new ValidationError(`${path || 'valor'}: petición inválida`)
    return out
  }
}

type RemoteReq<C extends RemoteInvokeChannel> = RemoteInvokeContract[C]['req']
const REMOTE_SCHEMAS: { [C in RemoteInvokeChannel]: Validator<RemoteReq<C>> } = {
  'remote:getState': none,
  'remote:start': none,
  'remote:newPairing': none,
  'remote:stop': none,
  'remote:confirmPair': obj({ requestId: str({ max: 64, min: 1, pattern: /^[A-Za-z0-9_-]+$/ }), accept: bool }),
  'remote:revoke': obj({ deviceId: str({ max: 32, min: 32, pattern: /^[0-9a-f]+$/ }) }),
  'remote:confirmAction': obj({
    requestId: str({ max: 64, min: 1, pattern: /^[A-Za-z0-9_-]+$/ }),
    accept: bool,
    remember: optional(bool)
  }),
  'remote:setRemember': obj({ deviceId: str({ max: 32, min: 32, pattern: /^[0-9a-f]+$/ }), remember: bool }),
  'remote:setConfirmEach': obj({ on: bool }),
  'remote:setApproveCommands': obj({ deviceId: str({ max: 32, min: 32, pattern: /^[0-9a-f]+$/ }), on: bool }),
  'remote:resetPin': obj({ deviceId: str({ max: 32, min: 32, pattern: /^[0-9a-f]+$/ }) }),
  'remote:revokeAll': none,
  'remote:setConnection': obj({ connection: literal('lan', 'cloud', 'travel') }),
  'remote:setAway': obj({ on: bool }),
  'remote:travelInstall': strictParser(parseTravelInstallRequest),
  'remote:setTravelKeep': strictParser(parseSetTravelKeepRequest),
  'remote:setDeviceTtl': obj({
    deviceId: str({ max: 32, min: 32, pattern: /^[0-9a-f]+$/ }),
    days: (v: unknown, path?: string) => (v === null ? null : literal(30, 90, 365)(v, path))
  }),
  'remote:auditList': optional(obj({ device: optional(str({ max: 8, min: 8, pattern: /^[0-9a-f]+$/ })) }))
}

/**
 * Validador por canal.
 */
export const IPC_SCHEMAS: Record<string, Validator<unknown>> = {
  ...APP_SCHEMAS,
  ...TASKS_SCHEMAS,
  ...EXTRAS_SCHEMAS,
  ...CODE_SCHEMAS,
  ...BROWSER_SCHEMAS,
  ...REMOTE_SCHEMAS
}

/** Canales que puede invocar cada ventana secundaria (la principal: todos). */
export const CHANNEL_ROLES: Record<Exclude<WindowRole, 'main'>, ReadonlySet<string>> = {
  quick: new Set(['extras:quickSubmit', 'extras:quickHide']),
  // La píldora puede resolver una tarjeta pendiente sin activar la ventana principal
  // (`showInactive`; ver `computer/overlay.ts`).
  pill: new Set(['computer:stop', 'computer:respondAccess', 'computer:showMainWindow']),
  overlay: new Set(),
  // Ventana `assist` (Teach mode y píldora de grabación): responder un paso o terminar/descartar
  // la grabación, sin activar la ventana principal (ver `computer/assist-window.ts`).
  assist: new Set(['computer:teachRespond', 'computer:record:stop']),
  // Ventana «Navegador» aparte (Lote D, B.4): todo `browser:*` salvo Ajustes/`devServers`, que solo
  // tiene sentido desde la ventana principal.
  browserHost: new Set(BROWSER_INVOKE_CHANNELS.filter((c) => !BROWSER_HOST_EXCLUDED_CHANNELS.has(c)))
}

/**
 * Comprobación en tiempo de ejecución (desarrollo): todo canal invoke de los contratos tiene
 * esquema. Las tablas ya están tipadas contra los contratos (tsc falla si falta uno); esto cubre
 * además un canal añadido a una lista sin pasar por el tipo. Devuelve los que faltan.
 */
export function missingSchemas(): string[] {
  const all = [
    ...IPC_INVOKE_CHANNELS,
    ...CODE_INVOKE_CHANNELS,
    ...TASKS_INVOKE_CHANNELS,
    ...IPC_EXTRAS_INVOKE_CHANNELS,
    ...BROWSER_INVOKE_CHANNELS,
    ...REMOTE_INVOKE_CHANNELS
  ]
  return [...new Set<string>(all)].filter((c) => !IPC_SCHEMAS[c])
}
