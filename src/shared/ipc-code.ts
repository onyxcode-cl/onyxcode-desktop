/**
 * Contrato IPC tipado del modo Code: terminal (pty), git y diálogos del sistema.
 *
 * - Los canales invoke responden SIEMPRE envueltos en `IpcResult<T>` (igual que `shared/ipc.ts`).
 * - `window.api.code` (ver `src/preload/code-api.ts`) desenvuelve el resultado y lanza
 *   `Error` si `ok === false`.
 */

import type {
  PrChanges,
  PrCreateRequest,
  PrCreateResult,
  PrGhInfo,
  PrPostReviewRequest,
  PrPostReviewResult,
  PrPushPlan,
  PrPushRequest,
  PrPushResult,
  PrRepoStatus,
  PrReviewInfo,
  PrViewResult,
  PrWorkDiff
} from './ipc-pr'

// ---------------------------------------------------------------------------
// Canales
// ---------------------------------------------------------------------------

export const CODE_CHANNELS = {
  // pty
  ptyCreate: 'pty:create',
  ptyWrite: 'pty:write',
  ptyResize: 'pty:resize',
  ptyKill: 'pty:kill',
  ptyList: 'pty:list',
  ptyAvailable: 'pty:available',
  // git
  gitIsRepo: 'git:isRepo',
  gitStatus: 'git:status',
  gitDiff: 'git:diff',
  gitBranches: 'git:branches',
  gitCurrentBranch: 'git:currentBranch',
  gitWorktrees: 'git:worktrees',
  gitCreateWorktree: 'git:createWorktree',
  gitRemoveWorktree: 'git:removeWorktree',
  gitCommit: 'git:commit',
  gitLog: 'git:log',
  gitDiscard: 'git:discard',
  gitDiscardUndo: 'git:discardUndo',
  gitDiscardHunk: 'git:discardHunk',
  // rama → subir → pull request → revisión (F8-B190; todo lo que sale del equipo lo confirma la persona)
  prStatus: 'pr:status',
  prGh: 'pr:gh',
  prCreateBranch: 'pr:createBranch',
  prPushPlan: 'pr:pushPlan',
  prPush: 'pr:push',
  prChanges: 'pr:changes',
  prWorkDiff: 'pr:workDiff',
  prView: 'pr:view',
  prCreate: 'pr:create',
  prReviewInfo: 'pr:reviewInfo',
  prPostReview: 'pr:postReview',
  // comparar modelos (main orquesta; el renderer solo pasa `{ id, index }`)
  compareList: 'compare:list',
  comparePreflight: 'compare:preflight',
  compareStart: 'compare:start',
  compareCancel: 'compare:cancel',
  compareRetry: 'compare:retry',
  compareDiff: 'compare:diff',
  compareAdopt: 'compare:adopt',
  compareDiscard: 'compare:discard',
  compareClose: 'compare:close',
  compareExportBench: 'compare:exportBench',
  // dialog
  dialogOpenFolder: 'dialog:openFolder',
  dialogRevealInFinder: 'dialog:revealInFinder',
  dialogOpenInEditor: 'dialog:openInEditor',
  dialogCheckFolderAccess: 'dialog:checkFolderAccess',
  dialogOpenFolderPrivacy: 'dialog:openFolderPrivacy',
  dialogResetFolderPermission: 'dialog:resetFolderPermission',
  // qué trae una carpeta (W-A2): lectura de disco, nunca el motor
  projectScan: 'project:scan',
  // carpetas abiertas con confianza vigente (el renderer guarda la confianza; main solo puede preguntar al motor por estas)
  projectSetLive: 'project:setLive',
  // confianza ante el motor (lazunox.16): declarar / quitar una carpeta de confianza
  projectTrustEngine: 'project:trustEngine',
  projectUntrustEngine: 'project:untrustEngine',
  // archivos del proyecto: vigilante, gestor y «Abrir en…»
  filesWatch: 'files:watch',
  filesSetDirs: 'files:setDirs',
  filesUnwatch: 'files:unwatch',
  filesDocInfo: 'files:docInfo',
  filesOpenDoc: 'files:openDoc',
  filesRevealDoc: 'files:revealDoc',
  filesCreate: 'files:create',
  filesRename: 'files:rename',
  filesTrash: 'files:trash',
  editorsList: 'editors:list',
  editorsOpen: 'editors:open'
} as const

export const CODE_EVENTS = {
  ptyData: 'pty:data',
  ptyExit: 'pty:exit',
  filesChanged: 'files:changed',
  /** Manifiesto completo de una comparación cada vez que cambia algo (estado, sesión, métricas). Solo a la ventana principal. */
  compareChanged: 'compare:changed'
} as const

// ---------------------------------------------------------------------------
// Tipos de dominio
// ---------------------------------------------------------------------------

/** Resultado de leer una carpeta antes de abrirla: `denied` = macOS (u otro permiso) no deja leerla; `timeout` = no respondió. */
export type FolderAccess = 'ok' | 'denied' | 'missing' | 'timeout'
/** Resultado de pedir a macOS que vuelva a preguntar por una carpeta. */
export type FolderResetResult = 'reset' | 'failed' | 'unsupported'
/** Qué decisión de macOS se restablece: `all` (Lazunox y su motor, por defecto) o solo `engine` (cuando lo único denegado es el motor). */
export type FolderResetScope = 'all' | 'engine'
/** Panel de Ajustes del Sistema que se abre: Archivos y carpetas, o Acceso total al disco. */
export type FolderPrivacyPane = 'files' | 'allFiles'

/**
 * Qué trae una carpeta de proyecto (W-A2), leído de disco como DATOS no confiables (nunca ejecuta ni carga nada).
 * `mcp` = conector del proyecto; `plugin` = complemento de código (de `plugin`/`plugins`/`tool`/`tools` o nombrado en la config);
 * `package` = `.opencode/package.json`; `formatter`/`lsp` = programa que el motor lanza; `shell` = intérprete de comandos fijado;
 * `provider` = proveedor con dirección propia; `permission` = reglas con `allow`; `instructions` = instrucciones remotas;
 * `agent`/`command` = ayudantes y comandos; `unreviewed` = algo que no se pudo revisar.
 */
export type ProjectScanKind =
  | 'mcp'
  | 'plugin'
  | 'package'
  | 'formatter'
  | 'lsp'
  | 'shell'
  | 'provider'
  | 'permission'
  | 'instructions'
  | 'agent'
  | 'command'
  | 'unreviewed'
export type ProjectScanReason = 'symlink' | 'too-big' | 'not-file' | 'unreadable' | 'parse' | 'truncated' | 'dynamic'

export interface ProjectScanItem {
  /** Identidad estable: kind + nombre + archivo + huella del contenido. */
  id: string
  kind: ProjectScanKind
  /** Nombre para mostrar (saneado: sin saltos ni caracteres de control o de dirección de texto; ≤ 80). */
  name: string
  /** Host, o comando seguro (programa + rutas de la carpeta y nombres de paquete; el resto «•••»). NUNCA variables, cabeceras ni claves. */
  detail?: string
  /** Solo `mcp`: `<servidor saneado>_*`, calculada con el nombre COMPLETO (la que usa el motor). */
  mcpKey?: string
  /** Solo `mcp`: el nombre CRUDO si es un nombre válido de conector (con él se decide «de confianza»; `name` está saneado solo para mostrar). */
  trustName?: string
  /** Solo `mcp`: esta carpeta redefine un conector que la app o la persona ya tienen (nombre conocido). */
  overrides?: string
  /** Archivo, relativo a la carpeta (`../` = carpeta superior). */
  where: string
  /** ¿Cuenta para volver a preguntar si cambia? (conectores, código, programas, instrucciones remotas, lo no revisado). */
  risky: boolean
  reason?: ProjectScanReason
  /**
   * Solo `package`: el contenido es EXACTAMENTE lo que escribe el motor al instalar su complemento (solo `@opencode-ai/plugin` con versión
   * exacta, y sin lockfile o con uno solo del registro de npm). Sigue contando como `risky` en el primer diálogo; solo evita volver a
   * preguntar cuando aparece DESPUÉS de haber confiado (lo creó el propio motor al cargar la carpeta).
   */
  engineGenerated?: boolean
}

export interface ProjectScanResult {
  items: ProjectScanItem[]
  /** sha256 de la lista normalizada. */
  huella: string
  /** `false` si algo impidió enumerar todos los conectores (archivo roto, enlace fuera, tope): las reglas deben ser más amplias. */
  complete: boolean
  /** `AGENTS.md`/`CLAUDE.md` que el motor lee (solo tamaños; para el aviso de W-A8). */
  instructionFiles: Array<{ name: string; bytes: number; where: string }>
  /**
   * Reglas de permiso (todas las acciones, en su orden; `agent` si vienen de `agent.<build|plan>.permission`) del `opencode.json` de la carpeta y de las
   * superiores que el motor lee. Code las usa para mandar DESPUÉS de las reglas `<conector>_*: ask` de la sesión lo que la config niega (gana la última
   * regla que coincide y un `ask` de sesión taparía un `deny` de la config). Ausente = ninguna.
   */
  configRules?: Array<{ permission: string; pattern: string; action: 'allow' | 'ask' | 'deny'; agent?: 'build' | 'plan' }>
  /** Lo mismo de la config global del usuario y del archivo de conectores de la app (las pone `project:scan` en main; valen para cualquier carpeta). */
  globalConfigRules?: Array<{ permission: string; pattern: string; action: 'allow' | 'ask' | 'deny'; agent?: 'build' | 'plan' }>
}

export interface PtyCreateRequest {
  cwd: string
  cols: number
  rows: number
  shell?: string
}
export interface PtyInfo {
  id: string
  pid: number
  cwd: string
}
export interface PtyDataEvent {
  id: string
  data: string
}
export interface PtyExitEvent {
  id: string
  exitCode: number
}

export interface GitFileStatus {
  path: string
  index: string
  workingDir: string
}
export interface GitStatus {
  branch: string | null
  ahead: number
  behind: number
  files: GitFileStatus[]
}
export interface GitWorktree {
  path: string
  branch: string | null
  head: string
}

export interface PtyAvailability {
  available: boolean
  /** Motivo si node-pty no pudo cargarse. */
  error?: string
}

export type GitChangeKind = 'modified' | 'added' | 'deleted' | 'renamed' | 'copied' | 'typechange' | 'untracked' | 'ignored' | 'conflicted'

/** Archivo en `git status`. `index`/`workingDir` son las letras XY de porcelain (`' '` = sin cambios). */
export interface GitFileStatusDetailed extends GitFileStatus {
  /** Ruta original en renombres/copias. */
  origPath?: string
  staged: boolean
  unstaged: boolean
  untracked: boolean
  conflicted: boolean
  kind: GitChangeKind
}

export interface GitStatusDetailed extends GitStatus {
  isRepo: boolean
  /** Raíz del repo (toplevel) o null si no es repo. */
  root: string | null
  /** SHA del HEAD o null si la rama no tiene commits. */
  head: string | null
  detached: boolean
  upstream: string | null
  files: GitFileStatusDetailed[]
}

export interface GitDiffRequest {
  cwd: string
  /** Archivo (relativo a la raíz del repo o absoluto dentro de él). Omitido = todo el repo. */
  path?: string
  /**
   * `true` = solo staged; `false` = solo unstaged + untracked; omitido = todo
   * (staged + unstaged + untracked como diffs de alta completa).
   */
  staged?: boolean
}

export interface GitBranch {
  name: string
  current: boolean
  upstream: string | null
  /** SHA corto. */
  head: string
}

export interface GitWorktreeDetailed extends GitWorktree {
  main: boolean
  bare: boolean
  detached: boolean
  locked: boolean
  prunable: boolean
}

export interface GitCommitResult {
  hash: string
  shortHash: string
  summary: string
}

/** Resultado de descartar cambios de archivos concretos (operación destructiva: ver `git/service.ts`). */
/** Tope de archivos por llamada a `git:discard` (lo comprueba main; la interfaz desactiva «Revertir todo» por encima). */
export const GIT_MAX_DISCARD_FILES = 200

export interface GitDiscardResult {
  /** Archivos con seguimiento devueltos al estado de HEAD. */
  restored: string[]
  /** Archivos nuevos movidos a la Papelera (nunca borrado definitivo). */
  trashed: string[]
  failed: Array<{ path: string; reason: string }>
  /** Identificador para «Rehacer» (restaura el contenido que había), o null si no hay nada que rehacer. */
  undoId: string | null
}
/** Resultado de descartar un solo bloque (hunk) de un archivo modificado. */
export interface GitDiscardHunkResult {
  /** Identificador para «Deshacer» (`git:discardUndo`). */
  undoId: string
}
export interface GitDiscardUndoResult {
  restored: string[]
  failed: Array<{ path: string; reason: string }>
}

// ---- Archivos del proyecto ----

/** Identificador de suscripción: lo elige el renderer (uuid) y solo vale para su propia ventana. */
export const FILES_SUB_ID_RE = /^[A-Za-z0-9_-]{8,64}$/

/** Catálogo FIJO de editores (el renderer solo envía uno de estos ids; main decide qué se ejecuta). */
export const EDITOR_IDS = ['vscode', 'cursor', 'zed', 'sublime', 'webstorm', 'intellij', 'system'] as const
export type EditorId = (typeof EDITOR_IDS)[number]

export interface EditorInfo {
  id: EditorId
  label: string
}
export interface EditorsList {
  editors: EditorInfo[]
  /** Último elegido (si sigue instalado), para ofrecerlo primero. */
  last: EditorId | null
}

/**
 * `recursive`: un solo vigilante recursivo (macOS/Windows). `dirs`: Linux no tiene vigilancia recursiva fiable;
 * solo se vigilan las carpetas abiertas (`files:setDirs`). `none`: sin vigilancia (tope alcanzado o error): queda el refresco manual.
 */
export type FilesWatchMode = 'recursive' | 'dirs' | 'none'

export interface FilesChangedEvent {
  subId: string
  /** Carpetas (relativas a la raíz, `.` = raíz) cuyo contenido cambió; `null` = demasiados cambios, refrescar todo. */
  dirs: string[] | null
  /** `lost`: la vigilancia se perdió (carpeta borrada/desconectada, límite del sistema): usar el refresco manual. */
  status: 'ok' | 'lost'
}

/** Documento generado en disco (tarjeta de archivo del modo Code). */
export interface DocFileInfo {
  path: string
  name: string
  bytes: number
  /** Solo MP4: distingue dos exportaciones a la misma ruta. */
  version?: string
}

export interface FilesOpResult {
  /** Ruta resultante, relativa a la raíz del proyecto (separador `/`). */
  path: string
}

export interface GitLogEntry {
  hash: string
  shortHash: string
  author: string
  email: string
  /** Epoch en milisegundos. */
  date: number
  subject: string
}

// ---------------------------------------------------------------------------
// Comparar modelos lado a lado (main orquesta; el renderer solo pinta y pasa `{ id, index }`)
// ---------------------------------------------------------------------------

export const COMPARE_MODELS_MIN = 2
export const COMPARE_MODELS_MAX = 4

export type CompareMode = 'code' | 'chat'
/**
 * Estado de una columna. `rateLimited` es de cuota (429 / «token rate limit»): con `retryAt` != null hay UN reintento
 * automático programado; con `retryAt` == null ya se agotó (o el motor insistió) y el proveedor queda en pausa hasta `compare:retry`.
 */
export type CompareColumnState = 'queued' | 'starting' | 'running' | 'done' | 'error' | 'rateLimited' | 'cancelled'
/** Modo de permisos de las sesiones de la comparación: mismos valores que Code, salvo «Solo explorar». */
export type ComparePermissionMode = 'manual' | 'acceptEdits' | 'auto' | 'bypass'
export type CompareErrorKind =
  'no-ai' | 'model-not-found' | 'auth' | 'network' | 'quota' | 'context' | 'unavailable' | 'free-price' | 'unknown'

export interface CompareModelRef {
  providerID: string
  modelID: string
  variant?: string
  /** «Solo gratis»: cada envío de la columna, también los reintentos, exige tarifa cero verificada. */
  freeOnly?: true
}

/** `null` = el motor no lo informó (nunca se rellena con 0). `costUsd` también es `null` si el motor da 0. */
export interface CompareMetrics {
  inputTokens: number | null
  outputTokens: number | null
  reasoningTokens: number | null
  cacheReadTokens: number | null
  cacheWriteTokens: number | null
  costUsd: number | null
  /** Mensajes del asistente (sesión y subagentes). */
  llmCalls: number
  /** De `startedAt` al `time.completed` del último mensaje del asistente; `null` mientras no haya ninguno completado. */
  durationMs: number | null
}

export interface CompareDiffStat {
  files: number
  additions: number
  deletions: number
}

export interface CompareColumnManifest {
  /** 0..3 */
  index: number
  model: CompareModelRef
  sessionID: string | null
  /** Solo en `code`. Lo escribe MAIN; el renderer no lo manda nunca. */
  worktree: { path: string; branch: string } | null
  state: CompareColumnState
  adopted: boolean
  /** La copia (worktree) y la sesión ya se borraron con `compare:discard`. */
  discarded: boolean
  /** Epoch ms del envío del prompt (el último, si hubo reintento). */
  startedAt: number | null
  finishedAt: number | null
  metrics: CompareMetrics
  error: { kind: CompareErrorKind; message: string } | null
  /** Epoch ms del reintento automático programado por cuota (cuenta atrás visible). */
  retryAt: number | null
  /** Ya se usó el único reintento automático. */
  retried: boolean
  /** Se cancelo y el motor NO confirmó la parada en 10 s: la copia (worktree) se conserva. */
  stopUnconfirmed: boolean
  /** La app se cerró con la columna en curso (se marca al recuperar). */
  interrupted: boolean
  /** Resumen del diff al terminar (solo `code`). */
  diff: CompareDiffStat | null
}

export interface CompareManifest {
  v: 1
  id: string
  mode: CompareMode
  /** Raíz del repositorio (code) / `null` (chat). */
  cwd: string | null
  baseCommit: string | null
  /** El árbol tenía cambios sin confirmar al crear (no entran en las copias). */
  dirtyAtStart: boolean
  createdAt: number
  /** 200 caracteres como máximo, ya redactado. */
  promptPreview: string
  /** Modo efectivo. */
  permissionMode: ComparePermissionMode
  /** Proveedores con la cola en pausa por cuota (`compare:retry` los reanuda). */
  pausedProviders: string[]
  columns: CompareColumnManifest[]
}

export interface ComparePreflight {
  repo: boolean
  /** Raíz real del repositorio. */
  root: string | null
  head: string | null
  /** Primeros 7 caracteres de `head`. */
  shortHead: string | null
  clean: boolean
  dirtyFiles: number
}

export interface CompareStartRequest {
  /** uuid generado por el renderer. */
  id: string
  mode: CompareMode
  /** Obligatorio en `code`; ausente en `chat`. */
  cwd?: string
  /** 2..4 */
  models: CompareModelRef[]
  /** Texto del usuario (solo texto; sin adjuntos en v1). */
  prompt: string
  permissionMode?: ComparePermissionMode
}

export interface CompareDiffResult {
  files: number
  additions: number
  deletions: number
  patch: string
  /** El parche se recortó a 1 MB solo para mostrarlo; «adoptar» usa siempre el parche entero. */
  truncated: boolean
}

export type CompareAdoptResult =
  { ok: true; files: string[] } | { ok: false; reason: 'conflict' | 'dirty-overlap' | 'empty' | 'symlink' | 'not-ready'; files: string[] }

export interface CompareCloseResult {
  /** `false` si alguna columna no se pudo descartar (parada sin confirmar): el manifiesto y esa copia se conservan. */
  closed: boolean
  kept: number[]
}

// ---------------------------------------------------------------------------
// Contrato
// ---------------------------------------------------------------------------

export interface CodeInvokeContract {
  'pty:create': { req: PtyCreateRequest; res: PtyInfo }
  'pty:write': { req: { id: string; data: string }; res: void }
  'pty:resize': { req: { id: string; cols: number; rows: number }; res: void }
  'pty:kill': { req: { id: string }; res: void }
  'pty:list': { req: void; res: PtyInfo[] }
  'pty:available': { req: void; res: PtyAvailability }

  'git:isRepo': { req: { cwd: string }; res: boolean }
  'git:status': { req: { cwd: string }; res: GitStatusDetailed }
  'git:diff': { req: GitDiffRequest; res: string }
  'git:branches': { req: { cwd: string }; res: GitBranch[] }
  'git:currentBranch': { req: { cwd: string }; res: string | null }
  'git:worktrees': { req: { cwd: string }; res: GitWorktreeDetailed[] }
  'git:createWorktree': { req: { cwd: string; branch: string; base?: string }; res: { path: string; branch: string } }
  'git:removeWorktree': { req: { cwd: string; path: string; force?: boolean }; res: void }
  'git:commit': { req: { cwd: string; message: string; stageAll?: boolean }; res: GitCommitResult }
  'git:log': { req: { cwd: string; n?: number }; res: GitLogEntry[] }
  /** `scope: 'unstaged'` = solo los cambios sin preparar (lo preparado se conserva); por defecto todo vuelve a HEAD. */
  'git:discard': { req: { cwd: string; paths: string[]; scope?: 'all' | 'unstaged' }; res: GitDiscardResult }
  'git:discardHunk': { req: { cwd: string; path: string; index: number; hunk: string }; res: GitDiscardHunkResult }
  'git:discardUndo': { req: { cwd: string; undoId: string }; res: GitDiscardUndoResult }

  'pr:status': { req: { cwd: string }; res: PrRepoStatus }
  'pr:gh': { req: { cwd: string; remote?: string }; res: PrGhInfo }
  'pr:createBranch': { req: { cwd: string; name: string }; res: { branch: string } }
  'pr:pushPlan': { req: { cwd: string; remote: string }; res: PrPushPlan }
  'pr:push': { req: PrPushRequest; res: PrPushResult }
  'pr:changes': { req: { cwd: string; remote: string; base: string }; res: PrChanges }
  'pr:workDiff': { req: { cwd: string; staged?: boolean }; res: PrWorkDiff }
  'pr:view': { req: { cwd: string; remote: string; branch: string }; res: PrViewResult }
  'pr:create': { req: PrCreateRequest; res: PrCreateResult }
  'pr:reviewInfo': { req: { cwd: string; remote: string; ref: string }; res: PrReviewInfo }
  'pr:postReview': { req: PrPostReviewRequest; res: PrPostReviewResult }

  'compare:list': { req: void; res: CompareManifest[] }
  'compare:preflight': { req: { cwd: string }; res: ComparePreflight }
  'compare:start': { req: CompareStartRequest; res: CompareManifest }
  /** Sin `index` cancela todas las columnas. Con `session.abort` y hasta 10 s de espera a que la sesión quede inactiva. */
  'compare:cancel': { req: { id: string; index?: number }; res: void }
  'compare:retry': { req: { id: string; index: number }; res: void }
  'compare:diff': { req: { id: string; index: number }; res: CompareDiffResult }
  /** `force`: aplica aunque haya cambios sin confirmar en los mismos archivos (el parche debe seguir entrando entero). */
  'compare:adopt': { req: { id: string; index: number; force?: boolean }; res: CompareAdoptResult }
  'compare:discard': { req: { id: string; index: number }; res: void }
  'compare:close': { req: { id: string }; res: CompareCloseResult }
  /** Main abre el diálogo de guardado y escribe el lote redactado; `null` si el usuario cancela. */
  'compare:exportBench': { req: { id: string }; res: { path: string } | null }

  'dialog:openFolder': { req: { title?: string; defaultPath?: string } | undefined; res: string | null }
  'dialog:revealInFinder': { req: { path: string }; res: void }
  'dialog:openInEditor': { req: { path: string }; res: { via: 'code' | 'open' } }
  /** Lee una entrada de la carpeta (con tiempo límite) para saber si macOS deja a la app leerla antes de abrir el proyecto. */
  'dialog:checkFolderAccess': {
    req: { path: string }
    /** `cause: 'engine'`: Lazunox sí puede leerla, pero el motor (identidad TCC propia, `lazunox-disclaim`) no. */
    res: { status: FolderAccess; canReset: boolean; cause?: 'app' | 'engine' }
  }
  /** Abre Ajustes del Sistema › Privacidad y seguridad › Archivos y carpetas (solo macOS). */
  'dialog:openFolderPrivacy': { req: { pane?: FolderPrivacyPane } | undefined; res: void }
  /** Lista lo que trae la carpeta (conectores, complementos, ayudantes…) SOLO leyendo archivos; no toca el motor. */
  'project:scan': { req: { path: string; rulesOnly?: boolean }; res: ProjectScanResult }
  /** Informa a main qué carpetas de Code están abiertas con confianza vigente (reemplaza la lista). */
  'project:setLive': { req: { dirs: string[] }; res: void }
  /** La carpeta pasó la confianza de Code en esta ejecución: se declara al motor (y sus árboles de trabajo). `ok:false` = no se pudo; el motor quedó sin enterarse. */
  'project:trustEngine': { req: { dir: string }; res: { ok: boolean } }
  /** La persona quitó la confianza de la carpeta: se le quita al motor, que además la descarga. */
  'project:untrustEngine': { req: { dir: string }; res: { ok: boolean } }
  /** SOLO tras un clic: borra la decisión de privacidad de Lazunox para la zona de esa carpeta (`tccutil reset`, lista fija) para que macOS vuelva a preguntar. */
  'dialog:resetFolderPermission': { req: { path: string; scope?: FolderResetScope }; res: { result: FolderResetResult } }

  'files:watch': { req: { folder: string; subId: string }; res: { mode: FilesWatchMode } }
  'files:setDirs': { req: { subId: string; dirs: string[] }; res: void }
  'files:unwatch': { req: { subId: string }; res: void }
  'files:docInfo': { req: { cwd: string; paths: string[] }; res: DocFileInfo[] }
  'files:openDoc': { req: { cwd: string; path: string }; res: void }
  'files:revealDoc': { req: { cwd: string; path: string }; res: void }
  'files:create': { req: { cwd: string; parent: string; name: string; kind: 'file' | 'dir' }; res: FilesOpResult }
  'files:rename': { req: { cwd: string; path: string; name: string }; res: FilesOpResult }
  'files:trash': { req: { cwd: string; path: string }; res: void }
  'editors:list': { req: { cwd: string }; res: EditorsList }
  'editors:open': { req: { cwd: string; id: EditorId }; res: void }
}

export interface CodeEventContract {
  'pty:data': PtyDataEvent
  'pty:exit': PtyExitEvent
  'files:changed': FilesChangedEvent
  'compare:changed': CompareManifest
}

export type CodeInvokeChannel = keyof CodeInvokeContract
export type CodeEventChannel = keyof CodeEventContract
export type CodeRequest<C extends CodeInvokeChannel> = CodeInvokeContract[C]['req']
export type CodeResponse<C extends CodeInvokeChannel> = CodeInvokeContract[C]['res']

type ChannelValues = (typeof CODE_CHANNELS)[keyof typeof CODE_CHANNELS]
// Garantiza en compilación que CODE_CHANNELS y el contrato coinciden exactamente.
const _cover1: Exclude<CodeInvokeChannel, ChannelValues> extends never ? true : never = true
const _cover2: Exclude<ChannelValues, CodeInvokeChannel> extends never ? true : never = true
void _cover1
void _cover2

export const CODE_INVOKE_CHANNELS = Object.values(CODE_CHANNELS) as readonly CodeInvokeChannel[]

// ---------------------------------------------------------------------------
// API expuesta en `window.api.code`
// ---------------------------------------------------------------------------

export interface CodeApi {
  pty: {
    available(): Promise<PtyAvailability>
    create(req: PtyCreateRequest): Promise<PtyInfo>
    write(id: string, data: string): Promise<void>
    resize(id: string, cols: number, rows: number): Promise<void>
    kill(id: string): Promise<void>
    list(): Promise<PtyInfo[]>
  }
  git: {
    isRepo(cwd: string): Promise<boolean>
    status(cwd: string): Promise<GitStatusDetailed>
    diff(req: GitDiffRequest): Promise<string>
    branches(cwd: string): Promise<GitBranch[]>
    currentBranch(cwd: string): Promise<string | null>
    worktrees(cwd: string): Promise<GitWorktreeDetailed[]>
    createWorktree(cwd: string, branch: string, base?: string): Promise<{ path: string; branch: string }>
    removeWorktree(cwd: string, path: string, force?: boolean): Promise<void>
    commit(cwd: string, message: string, stageAll?: boolean): Promise<GitCommitResult>
    log(cwd: string, n?: number): Promise<GitLogEntry[]>
    discard(cwd: string, paths: string[], scope?: 'all' | 'unstaged'): Promise<GitDiscardResult>
    discardHunk(cwd: string, path: string, index: number, hunk: string): Promise<GitDiscardHunkResult>
    discardUndo(cwd: string, undoId: string): Promise<GitDiscardUndoResult>
  }
  pr: {
    status(cwd: string): Promise<PrRepoStatus>
    gh(cwd: string, remote?: string): Promise<PrGhInfo>
    createBranch(cwd: string, name: string): Promise<{ branch: string }>
    pushPlan(cwd: string, remote: string): Promise<PrPushPlan>
    push(req: PrPushRequest): Promise<PrPushResult>
    changes(cwd: string, remote: string, base: string): Promise<PrChanges>
    workDiff(cwd: string, staged?: boolean): Promise<PrWorkDiff>
    view(cwd: string, remote: string, branch: string): Promise<PrViewResult>
    create(req: PrCreateRequest): Promise<PrCreateResult>
    reviewInfo(cwd: string, remote: string, ref: string): Promise<PrReviewInfo>
    postReview(req: PrPostReviewRequest): Promise<PrPostReviewResult>
  }
  compare: {
    list(): Promise<CompareManifest[]>
    preflight(cwd: string): Promise<ComparePreflight>
    start(req: CompareStartRequest): Promise<CompareManifest>
    cancel(id: string, index?: number): Promise<void>
    retry(id: string, index: number): Promise<void>
    diff(id: string, index: number): Promise<CompareDiffResult>
    adopt(id: string, index: number, force?: boolean): Promise<CompareAdoptResult>
    discard(id: string, index: number): Promise<void>
    close(id: string): Promise<CompareCloseResult>
    exportBench(id: string): Promise<{ path: string } | null>
    onChanged(cb: (m: CompareManifest) => void): () => void
  }
  dialog: {
    openFolder(opts?: { title?: string; defaultPath?: string }): Promise<string | null>
    revealInFinder(path: string): Promise<void>
    openInEditor(path: string): Promise<{ via: 'code' | 'open' }>
    checkFolderAccess(path: string): Promise<{ status: FolderAccess; canReset: boolean; cause?: 'app' | 'engine' }>
    openFolderPrivacy(pane?: FolderPrivacyPane): Promise<void>
    resetFolderPermission(path: string, scope?: FolderResetScope): Promise<{ result: FolderResetResult }>
  }
  project: {
    scan(path: string, rulesOnly?: boolean): Promise<ProjectScanResult>
    setLive(dirs: string[]): Promise<void>
    trustEngine(dir: string): Promise<{ ok: boolean }>
    untrustEngine(dir: string): Promise<{ ok: boolean }>
  }
  files: {
    watch(folder: string, subId: string): Promise<{ mode: FilesWatchMode }>
    setDirs(subId: string, dirs: string[]): Promise<void>
    unwatch(subId: string): Promise<void>
    /** Documentos generados (xlsx, docx, pptx, pdf, html) que existen dentro del proyecto, con su peso real. */
    docInfo(cwd: string, paths: string[]): Promise<DocFileInfo[]>
    openDoc(cwd: string, path: string): Promise<void>
    revealDoc(cwd: string, path: string): Promise<void>
    create(cwd: string, parent: string, name: string, kind: 'file' | 'dir'): Promise<FilesOpResult>
    rename(cwd: string, path: string, name: string): Promise<FilesOpResult>
    trash(cwd: string, path: string): Promise<void>
  }
  editors: {
    list(cwd: string): Promise<EditorsList>
    open(cwd: string, id: EditorId): Promise<void>
  }
  onFilesChanged(cb: (e: FilesChangedEvent) => void): () => void
  /** Salida de todas las terminales de esta ventana. Devuelve función para desuscribir. */
  onPtyData(cb: (e: PtyDataEvent) => void): () => void
  onPtyExit(cb: (e: PtyExitEvent) => void): () => void
}
