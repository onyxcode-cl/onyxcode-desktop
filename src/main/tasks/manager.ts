import { videoMcpServer } from '../video'
import { VIDEO_RESPONSE_TIMEOUT_MS } from '../video/mcp-server'
/**
 * Gestor de Tareas: carpetas de Tareas (userData/tasks-folders.json) y un `opencode serve`
 * por carpeta y modo (arranque perezoso, reutilizado, detenido al salir):
 *  - normal: sandboxeado (Seatbelt), sin el agente `computer`;
 *  - Control total (`fullAccess`): SIN sandbox, con el MCP `computer` (control del Mac)
 *    y el agente `computer` (resources/opencode/agents/computer.md).
 *
 * Carpetas adicionales (Lote B): cada espacio puede vincular otras carpetas (`linked`, solo de
 * ese espacio) y el usuario puede marcar carpetas de confianza (`trusted`, todos los espacios).
 * Ambas se pasan al perfil Seatbelt como `extraFolders` (`rw` escribible sin borrado, `ro` sin
 * escritura); el perfil se fija al lanzar el proceso, así que ampliarlas exige reiniciar el
 * servidor sandbox (`restartSandbox`). `applied` compara la firma con la que arrancó.
 */
import { t } from '@shared/i18n'
import { modelFallbackKey } from '@shared/model-fallback'
import { app } from 'electron'
import { EventEmitter } from 'node:events'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { basename, dirname, join, relative, resolve, win32 } from 'node:path'
import { isInside, normalizeDrive, samePath } from '../util/paths'
import { LEGACY_FOLDER_SCRATCH, LEGACY_PROJECT_DIR } from '../migrations/legacy-names'
import {
  CHAT_ID_RE,
  WinChatUnsafe,
  createRealWinChatFs,
  createWinChatDir,
  isValidWinChatFolder,
  removeIfEmptyReal,
  winChatsDir,
  winContainsChats,
  winKey,
  type WinChatFs
} from './chat-folders-win'
import { migrateFolderScratch } from '../migrations/migrate-folder-scratch'
import {
  FULL_ACCESS_NOT_GRANTED,
  type ComputerUseInfo,
  type TasksConnection,
  type TasksDeliverable,
  type TasksFolder,
  type TasksFolderSet,
  type TasksFullAccessState,
  type TasksServerInfo,
  type FolderAccessMode,
  type FolderCheck,
  type LinkedFolder,
  type TrustedFolder
} from '@shared/ipc-tasks'
import { embeddedBrowser } from '../embedded-browser/service'
import { embeddedBrowserMcp } from '../embedded-browser/mcp-server'
import { documentsMcp } from '../documents'
import { activeDocumentSession, DOCUMENTS_RESPONSE_TIMEOUT_MS } from '../documents/mcp-server'
import { DOCUMENTS_ROUTE_NAME } from '../documents/names'
import { hostExecMcp } from '../host-exec'
import { HOST_ROUTE_NAME } from '../host-exec/names'
import { projectProfiles } from '../project-profile'
import { killTree } from '../opencode/pids'
import type { FullAccessServer, FullAccessTarget } from '../computer/abort'
import { sandboxKey, startTasksServer, type TasksServerHandle, type SandboxDenialControl } from './sandbox'
import { ensureTaskPrivateDir } from './private-dir'
import { projectCodeEnv, quarantineEngineUserConfig, sandboxProjectText } from './project-code'
import { NetworkPolicy, type NetworkPolicyState, type NetworkToggleKey } from './proxy-policy'
import { buildInlineConfig } from './inline-config'
import { tasksMcpContribution } from './mcp-tasks'
import { McpProxy } from './mcp-proxy'
import { createOwnDeleteHandler } from './own-delete-handler'
import { createOwnDeleteRuntimeHandler } from './own-delete-runtime'
import { prepareOwnDeleteBin } from './own-delete-runtime-files'
import { bundledPythonEnv } from './python-runtime'
import { appRuntimePathEnv } from '../runtimes/engine-env'
import { minimalEnv } from '../process/child-env'
import { bundledRipgrepPathEnv } from './ripgrep-runtime'

import { deleteEngineMessages } from './own-delete-engine'
import type { DeleteBaseline } from './own-delete'
import { getBridgeSecret } from './bridge-secret'
import { writeUnifiedAppsPrompt } from './unified-apps-prompt'
import { detectElevated } from './win-elevation'
import {
  BRIDGE_ORIGIN_HEADER,
  BRIDGE_ROUTE_NAME,
  BRIDGE_SERVER_HEADER,
  isUnifiedAppsEnabled,
  setUnifiedWinCapsReady
} from '@shared/unified-bridge'
import { ChatIndexStore } from './chat-index'
import type { ChatIndexEntry } from '@shared/ipc-tasks'
import { createGuardInfoHandler, GUARD_PATH_PREFIX } from './guard-info'
import { tasksRules, rulesPermissionConfig } from './rules'
import { gatedConnectorRoute } from './connector-approvals'
import { getBundledOpencodeDir, getOpencodeConfigDir, skillsInlineConfig } from './opencode-config'
import { applyComputerAgent } from './computer-agent'
import type { EgressBlockedEvent } from './proxy'
import { forbiddenFolderReason as folderPolicyReason, parseMountOutput, type MountInfo } from './folder-policy'
import { isComputerUseDisabled, loadManagedPolicy, isHostCommandsDisabled } from './policy'
import { defaultDeniedReadPaths } from './sandbox-profile'
import type { WinBackendProvider } from './backends'
import { isApprovedPath, resolveUiPath } from './ui-path'
import { IDENTITY_MAP, toSandboxOrNull, type PathMapWire } from '@shared/tasks-path-map'
import { onlyExperimentalEngineEnv, toolSearchEnvForTasks } from '@shared/engine-experiments'
import { onlyEngineLimitEnv } from '@shared/engine-limits'
import { onlyPermissionPersistEnv } from '@shared/permission-persist'
import { userHooksEnvForTasksServer } from '@shared/user-hooks'
import { sandboxPermissionDir } from '../opencode/permission-store'
import { createRealWinHost, type WinHost } from './win-context'
import { appAuthFile } from '../opencode/data-dir'
import { sandboxCredentialIds } from './sandbox-credentials'

// Plan 1.8.24 §7: no activar hasta comprobar en la app real de Mac Y Windows.
const OWN_DELETE_RUNTIME_VERIFIED = false

/** Traducción léxica `C:\x` → `/win/c/x` (no depende de los montajes concedidos). */
const WIN_PATH_MAP: PathMapWire = { kind: 'wsl', mounts: [] }

/** Consentimiento de "Control total" registrado en main (AUDIT.md S7). */
interface FullAccessGrant {
  path: string
  grantedAt: number
}

/** Tope del registro de carpetas de chat (modo unificado). */
const MAX_CHAT_FOLDERS = 5000
/** Barrido de carpetas de chat vacías: espera tras crear el gestor, antigüedad mínima y tope de borrados por barrido. */
const PRUNE_DELAY_MS = 20_000
const PRUNE_MIN_AGE_MS = 24 * 3600 * 1000
const PRUNE_MAX_PER_SWEEP = 200

interface Persisted {
  folders: TasksFolder[]
  /** Carpetas con Control total concedido explícitamente (`tasks:grantFullAccess`). */
  fullAccess: FullAccessGrant[]
  /** Carpetas con "Permitir borrar, mover y renombrar" concedido (Seatbelt: `file-write-unlink`). */
  deleteGrants: string[]
  /** Modo unificado: rutas REALES creadas por `createChatFolder` en esta instalación (tope `MAX_CHAT_FOLDERS`, las más viejas se olvidan). */
  chatFolders: string[]
  /** Carpetas adicionales vinculadas a cada espacio (clave: carpeta principal normalizada). */
  linked: Record<string, LinkedFolder[]>
  /** Carpetas de confianza (todos los espacios). */
  trusted: TrustedFolder[]
  /**
   * Consentimiento explícito de Control total, UNA vez por equipo (no por carpeta): fecha (epoch ms) en que el
   * usuario aceptó el diálogo, o ausente si no lo hay. Se retira en Ajustes › Tareas.
   */
  fullAccessConsentAt?: number
  /** Última carpeta de trabajo usada en Control total (por defecto, la carpeta personal). */
  fullAccessDir?: string
  /** Windows: última carpeta usada con aislamiento; solo orienta la precarga, nunca autoriza. */
  lastIsolatedFolder?: string
}

/** Carpeta adicional efectiva de un servidor sandbox (vinculada ∪ de confianza, sin duplicados). */
interface ExtraFolder {
  path: string
  mode: FolderAccessMode
}

/** Integración con computer use (inyectada para no acoplar el gestor a Electron/IPC). */
export interface TasksComputerDeps {
  /** Bloque `mcp.computer` para la config de OpenCode, o null si no está disponible. */
  mcpConfig: () => Promise<Record<string, unknown> | null>
  info: () => Promise<ComputerUseInfo>
  /**
   * URL+token del canal lateral de eventos (mismo que usa el MCP), para el plugin
   * `lazunox-plan-gate` del servidor de acceso total. Null si no está disponible (el servidor arranca
   * igual, pero el agente `computer` no tendría MCP tampoco en ese caso).
   */
  planGateUrl: () => Promise<string | null>
}

const noComputer = (): ComputerUseInfo => ({
  available: false,
  accessibility: false,
  screenRecording: false,
  reason: t('merr.task.onlyFull')
})

function serverKey(folder: string, fullAccess: boolean): string {
  return fullAccess ? `${folder}\u0000full` : folder
}

interface Entry {
  info: TasksServerInfo
  handle?: TasksServerHandle
  denialControl?: SandboxDenialControl
  starting?: Promise<TasksServerHandle>
  /** Instante (ms) en que el servidor quedó listo. */
  startedAt?: number
  /** Última vez que el renderer pidió `start()` para este servidor (uso reciente). */
  lastStartCallAt?: number
  /** Firma (carpetas extra + borrado) con la que arrancó el servidor sandbox. */
  signature?: string
  /** Lista de respaldo y autorización de otro servicio que se leyeron al armar la config inline. */
  fallbackKey?: string
  /** Un solo cierre por carpeta y modo. Los arranques esperan a que termine y vuelven a validar el acceso. */
  stopping?: Promise<void>
  /** Se conserva hasta confirmar la salida, también para un reintento o el cierre de la app. */
  closingHandle?: Pick<TasksServerHandle, 'stop' | 'pid' | 'killSync'>
}

/** Servidor vivo con sus credenciales y marcas de tiempo (monitor de ciclo de vida). */
export interface LiveServer {
  folder: string
  /** Carpeta tal como la ve OpenCode (en Windows, la ruta dentro de la distro; en macOS, `folder`). */
  directory: string
  fullAccess: boolean
  baseUrl: string
  authorization: string
  startedAt: number
  lastStartCallAt: number
  fallbackKey?: string
}

interface ManagerEvents {
  server: [TasksServerInfo]
  networkBlocked: [{ folder: string } & EgressBlockedEvent]
}

// '.lapis' se mantiene junto a '.lazunox' mientras exista el fallback de lectura de memoria de la
// versión anterior de la app (`src/main/tasks/projects.ts`).
const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.opencode',
  LEGACY_FOLDER_SCRATCH,
  '.lazunox',
  LEGACY_PROJECT_DIR,
  '.venv',
  '__pycache__',
  '.DS_Store'
])
const MAX_SCAN_FILES = 5000

function normalizeFolder(p: string, win?: WinHost | null): string {
  if (win) {
    // Windows: `/win/c/x` (ruta de la distro) → `C:\x`; `realpath.native` expande 8.3 y `subst` y quita `\\?\`. Si la ruta es hostil
    // (UNC, ADS, `..`…) se devuelve tal cual: NINGUNA autorización se apoya en esta función, `forbiddenFolderReason` y
    // `assertInsideApproved` vuelven a validarla con `resolveUiPath` y la rechazan.
    const r = resolveUiPath(p, 'win32')
    // Hostil (UNC, `\\.\`, ADS…): solo léxico y SIN tocar disco, para no abrir una conexión SMB ni un dispositivo.
    if (!r.ok) return normalizeDrive(win32.resolve(p), 'win32')
    try {
      return normalizeDrive(win.realpath(r.path), 'win32')
    } catch {
      return normalizeDrive(win32.resolve(r.path), 'win32')
    }
  }
  const abs = resolve(p)
  try {
    return realpathSync(abs)
  } catch {
    return abs
  }
}

/** Tabla de montajes (`/sbin/mount`) en caché 30 s: detecta volúmenes de red sin lanzar el proceso cada vez. */
let mountCache: { at: number; mounts: MountInfo[] } | null = null
const MOUNT_TTL_MS = 30_000

function currentMounts(): MountInfo[] {
  const now = Date.now()
  if (mountCache && now - mountCache.at < MOUNT_TTL_MS) return mountCache.mounts
  let mounts: MountInfo[] = []
  try {
    mounts = parseMountOutput(execFileSync('/sbin/mount', [], { encoding: 'utf8', timeout: 3000 }))
  } catch (err) {
    console.error('[tasks] no se pudo leer /sbin/mount:', err)
    if (mountCache) mounts = mountCache.mounts
  }
  mountCache = { at: now, mounts }
  return mounts
}

/** Token Bearer de un bloque MCP remoto (`headers.Authorization`), o null. */
function bearerOfMcpConfig(cfg: Record<string, unknown> | null): string | null {
  const h = cfg?.headers
  const a = h && typeof h === 'object' ? (h as Record<string, unknown>).Authorization : undefined
  return typeof a === 'string' && a.startsWith('Bearer ') ? a.slice(7) : null
}

export class TasksManager extends EventEmitter<ManagerEvents> {
  private servers = new Map<string, Entry>()
  private readonly removingFolders = new Map<string, Promise<void>>()
  private data: Persisted | null = null
  readonly network = new NetworkPolicy()

  /** Plataforma efectiva (inyectable en pruebas). En `win32` la política de carpetas es la propia de Windows y Control total no existe. */
  private readonly platform: NodeJS.Platform
  /** Solo en win32: contexto de la política (unidades, perfil, enlaces) y `realpath` nativo. */
  private readonly win: WinHost | null
  private readonly winChatFs: WinChatFs | null

  /** El baseline solo se toma cuando el motor confirma que la sesión aún no tiene mensajes. */
  async isPristineSession(folder: string, sessionId: string): Promise<boolean> {
    if (!/^ses_[A-Za-z0-9]{8,64}$/.test(sessionId)) return false
    const h = this.servers.get(serverKey(this.nf(folder), false))?.handle
    if (!h) return false
    const messages = await deleteEngineMessages(
      { baseUrl: h.baseUrl, authorization: h.authorization, directory: h.paths.directory },
      sessionId
    )
    return messages?.length === 0 && this.servers.get(serverKey(this.nf(folder), false))?.handle === h
  }

  constructor(
    private readonly opts: {
      corsOrigins?: string[]
      deleteBaseline?: (folder: string, sessionId: string, created: number) => DeleteBaseline | null
      computer?: TasksComputerDeps
      platform?: NodeJS.Platform
      /** Contexto de Windows (pruebas); por defecto el real. */
      win?: WinHost
      /** Disco de las carpetas de chat de Windows (pruebas); por defecto el real. Solo cuenta con el modo unificado encendido. */
      winChatFs?: WinChatFs
      /** Bandera efectiva `tasksWin` y proveedor del backend de Windows (los trae `main`). Ausentes: en Windows no se lanza nada. */
      tasksWin?: boolean
      winBackend?: WinBackendProvider
      /** Preparación diferida de WSL compartida con la tarjeta, antes de la puerta estricta de ejecución. */
      prepareSandbox?: () => Promise<void>
      /** Bandera efectiva `computerWin` (la trae `main`). Ausente: en Windows el agente `computer` sigue siendo el de macOS y no se usa. */
      computerWin?: boolean
      /** ¿Lazunox corre elevado en Windows? (pruebas); por defecto `detectElevated`. `true`/`null` = elevado/desconocido. */
      isElevated?: () => Promise<boolean | null>
      /** Ids de proveedores con credencial que vería un servidor sandbox al arrancar (pruebas); por defecto se leen de `auth.json` (solo ids). */
      credentialIds?: () => string[]
      /** Variables de entorno de las funciones experimentales del motor (Modo código, subagentes de fondo), ya validadas por `engineFlagEnvFor`. */
      extraEngineEnv?: () => Record<string, string>
      /** «Modelo de respaldo» de los ajustes (el mismo del motor principal); lo trae `main`. Ausente: sin respaldo. */
      modelFallback?: () => unknown
    } = {}
  ) {
    super()
    this.platform = opts.platform ?? process.platform
    this.win = this.platform === 'win32' ? (opts.win ?? createRealWinHost({ userData: app.getPath('userData') })) : null
    this.winChatFs = this.win ? (opts.winChatFs ?? createRealWinChatFs(this.win)) : null
    // Barrido diferido de carpetas de chat vacías y antiguas (no bloquea el arranque; sin bandera no hace nada).
    // Windows: el modo unificado (experimental) exige además Control del PC + Tareas aisladas; el renderer lo lee de `app:info`.
    if (this.platform === 'win32') setUnifiedWinCapsReady(this.unifiedWinCaps())
    if (this.unifiedOn()) {
      const timer = setTimeout(() => {
        try {
          this.pruneEmptyChatFolders()
        } catch {
          /* fallar seguro: se deja todo */
        }
      }, PRUNE_DELAY_MS)
      timer.unref?.()
    }
  }

  /** `normalizeFolder` con la plataforma del gestor. */
  private nf(p: string): string {
    return normalizeFolder(p, this.win)
  }

  private inside(p: string, dir: string): boolean {
    return isInside(p, dir, this.platform)
  }

  /** ¿Existe y es una carpeta? (en Windows, con el disco del contexto). */
  private isDir(p: string): boolean {
    if (this.win) return this.win.isDirectory(p)
    try {
      return existsSync(p) && statSync(p).isDirectory()
    } catch {
      return false
    }
  }

  /**
   * Control total en Windows (decisión del dueño, 2026-10-10): existe SOLO junto a Control del PC (`computerWin`: helper presente) y
   * Tareas (`tasksWin`). Sin ambas banderas jamás se concede ni arranca. Además `startTasksServer` exige que Lazunox no corra elevado.
   */
  private get noFullAccess(): boolean {
    return this.platform === 'win32' && !(this.opts.computerWin === true && this.opts.tasksWin === true)
  }

  /**
   * Relee lo asíncrono de la política de carpetas (unidades de Windows). Se espera en los puntos de entrada asíncronos antes
   * de aprobar, comprobar, vincular o arrancar; en macOS no hace nada.
   */
  async refreshPolicy(): Promise<void> {
    await this.win?.refresh()
  }

  /**
   * Carpetas que nunca se autorizan ni se vinculan (demasiado amplias, del sistema, de red o fuera de las raíces de la
   * política gestionada). Devuelve un motivo accionable o `null`. En Windows: `folder-policy-win` con contexto REAL; sin
   * contexto (unidades sin leer o caducadas) rechaza todo.
   */
  private forbidden(folder: string, shallowLinks = false): string | null {
    const allowedRoots = loadManagedPolicy()?.allowedFolderRoots?.map((r) => this.nf(r))
    const normalized = this.nf(folder)
    if (this.win) {
      let winCtx = this.win.context(allowedRoots)
      // Disparador de Rutinas (`shallowLinks`): solo se vigila la carpeta (sin recursión) y los enlaces de dentro se ignoran, así
      // que se comprueban los ancestros y la propia carpeta, NO los miles de entradas de dentro (se llamaría en cada tick).
      if (shallowLinks && winCtx?.links) winCtx = { ...winCtx, links: { lstat: winCtx.links.lstat, readdir: () => [] } }
      return folderPolicyReason(
        normalized,
        { home: this.win.home(), userData: this.nf(app.getPath('userData')), mounts: [], allowedRoots, win: winCtx },
        'win32'
      )
    }
    return folderPolicyReason(normalized, {
      home: this.nf(homedir()),
      userData: this.nf(app.getPath('userData')),
      mounts: currentMounts(),
      allowedRoots
    })
  }

  networkState(): NetworkPolicyState {
    return this.network.state()
  }

  /** "Permitir esta vez" (tarjeta de bloqueo): no persiste, efecto inmediato (el proxy relee la lista en cada conexión). */
  networkAllowOnce(folder: string, host: string): void {
    this.assertCustomHostsAllowed()
    this.network.allowOnce(this.nf(folder), host)
  }

  /** Política gestionada: con `disableCustomHosts` no se añaden sitios a la red del sandbox. */
  private assertCustomHostsAllowed(): void {
    if (loadManagedPolicy()?.disableCustomHosts) {
      throw new Error(t('merr.task.orgNoHosts'))
    }
  }

  /** "Permitir siempre" / "Mantener bloqueado" para un host (persistido, efecto inmediato). */
  networkSetHost(host: string, decision: 'allow' | 'block' | 'unset'): NetworkPolicyState {
    if (decision === 'allow') this.assertCustomHostsAllowed()
    return this.network.setHostAlways(host, decision)
  }

  networkSetException(entry: import('@shared/ipc-tasks').NetworkHostException): NetworkPolicyState {
    this.assertCustomHostsAllowed()
    return this.network.setException(entry)
  }

  networkSetToggle(key: NetworkToggleKey, value: boolean): NetworkPolicyState {
    return this.network.setToggle(key, value)
  }

  private get file(): string {
    return join(app.getPath('userData'), 'tasks-folders.json')
  }

  /** Modo unificado: índice de chats (`chat-index.json`). Ver `chat-index.ts`. */
  private readonly chatIndex = new ChatIndexStore(() => join(app.getPath('userData'), 'chat-index.json'))

  /**
   * El índice de chats (carpeta, id, título y última actividad; nada del contenido) está SIEMPRE activo: lo usa la barra lateral por carpetas
   * (cada carpeta con sus chats a la vista, también las que no están conectadas) y, con la bandera, el modo unificado. La limpieza de carpetas
   * de chat vacías (`pruneEmptyChatFolders`) sigue siendo solo del modo unificado.
   */
  private chatIndexOn(): boolean {
    return true
  }

  /** ¿Modo unificado encendido en la plataforma efectiva? (Windows: ambas variables.) */
  private unifiedOn(): boolean {
    return isUnifiedAppsEnabled(process.env, this.platform)
  }

  /** Windows: Control del PC (helper) y Tareas aisladas por WSL disponibles. */
  private unifiedWinCaps(): boolean {
    return this.opts.computerWin === true && this.opts.tasksWin === true
  }

  /** ¿Main acepta esta carpeta en el índice? Carpeta de chat registrada o carpeta aprobada por la persona. */
  private isIndexableFolder(folder: string): boolean {
    return this.isRegisteredChatFolder(folder) || this.load().folders.some((f) => f.path === folder)
  }

  /** Entradas del índice cuya carpeta sigue aprobada y existente, de la más reciente a la más antigua. */
  listChatIndex(): ChatIndexEntry[] {
    if (!this.chatIndexOn()) return []
    const ok = new Map<string, boolean>()
    const good = (f: string): boolean => {
      let v = ok.get(f)
      if (v === undefined) {
        v = this.isIndexableFolder(f) && this.isDir(f)
        ok.set(f, v)
      }
      return v
    }
    return this.chatIndex.all().filter((e) => good(e.folder))
  }

  /** Alta/actualización. Rechaza (lanza) carpetas que main no reconoce. */
  upsertChatIndex(entry: ChatIndexEntry): void {
    if (!this.chatIndexOn()) return
    const folder = this.nf(entry.folder)
    if (!this.isIndexableFolder(folder)) throw new Error(t('merr.chat.indexFolder'))
    this.chatIndex.upsert({ ...entry, folder })
  }

  removeChatIndex(folder: string, sessionId?: string): void {
    if (!this.chatIndexOn()) return
    this.chatIndex.remove(this.nf(folder), sessionId)
  }

  private load(): Persisted {
    if (this.data) return this.data
    let data: Persisted = { folders: [], fullAccess: [], deleteGrants: [], chatFolders: [], linked: {}, trusted: [] }
    try {
      if (existsSync(this.file)) {
        const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Persisted>
        if (Array.isArray(raw.folders)) {
          data.folders = raw.folders.filter((f): f is TasksFolder => !!f && typeof f.path === 'string' && typeof f.approvedAt === 'number')
        }
        if (Array.isArray(raw.fullAccess)) {
          data.fullAccess = raw.fullAccess.filter(
            (g): g is FullAccessGrant => !!g && typeof g.path === 'string' && typeof g.grantedAt === 'number'
          )
        }
        if (Array.isArray(raw.deleteGrants)) {
          data.deleteGrants = raw.deleteGrants.filter((p): p is string => typeof p === 'string')
        }
        if (Array.isArray(raw.chatFolders)) {
          data.chatFolders = raw.chatFolders.filter((p): p is string => typeof p === 'string').slice(-MAX_CHAT_FOLDERS)
        }
        const validFolder = (f: unknown): f is LinkedFolder =>
          !!f &&
          typeof (f as LinkedFolder).path === 'string' &&
          typeof (f as LinkedFolder).name === 'string' &&
          ((f as LinkedFolder).mode === 'rw' || (f as LinkedFolder).mode === 'ro') &&
          typeof (f as LinkedFolder).addedAt === 'number'
        if (raw.linked && typeof raw.linked === 'object' && !Array.isArray(raw.linked)) {
          for (const [primary, list] of Object.entries(raw.linked)) {
            if (Array.isArray(list)) data.linked[primary] = list.filter(validFolder)
          }
        }
        if (Array.isArray(raw.trusted)) data.trusted = raw.trusted.filter(validFolder)
        if (typeof raw.fullAccessConsentAt === 'number' && Number.isFinite(raw.fullAccessConsentAt) && raw.fullAccessConsentAt > 0) {
          data.fullAccessConsentAt = raw.fullAccessConsentAt
        }
        if (typeof raw.lastIsolatedFolder === 'string' && raw.lastIsolatedFolder) data.lastIsolatedFolder = raw.lastIsolatedFolder
        if (typeof raw.fullAccessDir === 'string' && raw.fullAccessDir) data.fullAccessDir = raw.fullAccessDir
      }
    } catch (err) {
      console.error('[tasks] tasks-folders.json inválido:', err)
      data = { folders: [], fullAccess: [], deleteGrants: [], chatFolders: [], linked: {}, trusted: [] }
    }
    this.data = data
    return data
  }

  /** true si el usuario concedió "Permitir borrar, mover y renombrar" para esta carpeta. */
  hasDeleteGrant(folder: string): boolean {
    return this.load().deleteGrants.includes(this.nf(folder))
  }

  /** Concede/retira "Permitir borrar, mover y renombrar" y reinicia el servidor sandboxeado si está vivo. */
  async setDeleteGrant(folder: string, allowed: boolean): Promise<void> {
    const f = this.nf(folder)
    const data = this.load()
    const before = data.deleteGrants.includes(f)
    if (allowed && !before) data.deleteGrants.push(f)
    else if (!allowed && before) data.deleteGrants = data.deleteGrants.filter((p) => p !== f)
    else return
    this.save()
    // Reconfigurar: el permiso de borrado vive en el perfil Seatbelt (proceso ya lanzado), así
    // que hace falta relanzar el servidor sandboxeado para que tome efecto.
    await this.restartSandbox(f)
  }

  /**
   * El nivel de acceso de la Ficha del proyecto cambió: las herramientas se reparten al arrancar el servidor, así que un servidor ocioso se
   * relanza para que el cambio valga ya. Uno ocupado no se toca (`later`: vale al próximo arranque); sin servidor no hay nada que hacer.
   */
  /**
   * ¿Un «siempre» que la persona da ahora para esta carpeta debe valer solo en el modo aislado? Sí, salvo que la carpeta esté abierta SOLO
   * en Control total (servidor vivo o arrancando en Control total y ninguno aislado). En la duda, solo aislado (lo seguro).
   */
  alwaysRuleIsolatedOnly(folder: string): boolean {
    const f = this.nf(folder)
    const live = (e: Entry | undefined): boolean => !!e && (!!e.handle || !!e.starting)
    return !(live(this.servers.get(serverKey(f, true))) && !live(this.servers.get(serverKey(f, false))))
  }

  async applyProjectAccess(folder: string): Promise<'restarted' | 'later' | 'none'> {
    const f = this.nf(folder)
    const cur = this.servers.get(serverKey(f, false))
    if (!cur?.handle) return 'none'
    const handle = cur.handle
    if (!(await this.serverIdle(handle, f)) || cur.handle !== handle) return 'later'
    await this.restartSandbox(f)
    return 'restarted'
  }

  /** Reinicia el servidor sandbox de la carpeta si hay uno en marcha. Devuelve true si lo reinició. */
  async restartSandbox(folder: string): Promise<boolean> {
    const f = this.nf(folder)
    const cur = this.servers.get(serverKey(f, false))
    if (!cur?.handle && !cur?.starting) return false
    await this.stopOne(f, false)
    if (this.shuttingDown) return false
    // Una apertura concurrente puede haber tomado el relevo. Comparte su arranque y vuelve a validar la carpeta.
    await this.startServer(f, false, undefined, null)
    return true
  }

  /** Un sondeo antiguo nunca debe reiniciar el servidor que reemplazó al que se consultó. */
  async restartForFallback(server: Pick<LiveServer, 'folder' | 'fullAccess' | 'baseUrl' | 'authorization'>): Promise<boolean> {
    const entry = this.servers.get(serverKey(server.folder, server.fullAccess))
    if (!entry?.handle || entry.handle.baseUrl !== server.baseUrl || entry.handle.authorization !== server.authorization) return false
    if (!this.fallbackChanged(entry)) return false
    // El arranque habitual vuelve a validar políticas y consentimiento, también para Control total.
    await this.startServer(server.folder, server.fullAccess)
    return true
  }

  private fallbackChanged(entry: Entry): boolean {
    return entry.fallbackKey !== undefined && entry.fallbackKey !== modelFallbackKey(this.opts.modelFallback?.())
  }

  private save(): void {
    const file = this.file
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(`${file}.tmp`, JSON.stringify(this.load(), null, 2), 'utf8')
    renameSync(`${file}.tmp`, file)
  }

  listFolders(): TasksFolder[] {
    return (
      [...this.load().folders]
        // Una carpeta de chat registrada que ya no existe en disco (el barrido la borró vacía, o la quitó la persona) no se ofrece ni se
        // restaura como «última carpeta»: reconectarla fallaba con «no se pudo comprobar que esté libre de enlaces».
        .filter((f) => !this.isMissingChatFolder(f.path))
        .sort((a, b) => (b.lastUsedAt ?? b.approvedAt) - (a.lastUsedAt ?? a.approvedAt))
        .map((f) => {
          const entry: TasksFolder = { ...f, fullAccess: this.hasFullAccessGrant(f.path) }
          if (this.isRegisteredChatFolder(f.path)) entry.chat = true
          else delete entry.chat
          return entry
        })
    )
  }

  /** Modo unificado: ¿`folder` figura en el registro de carpetas de chat pero ya no existe en disco? */
  private isMissingChatFolder(folder: string): boolean {
    if (!this.unifiedOn()) return false
    const data = this.load()
    try {
      if (this.winChatFs && this.win) {
        const k = winKey(folder)
        return data.chatFolders.some((p) => winKey(p) === k) && this.winChatFs.lstat(folder) === null
      }
      return data.chatFolders.includes(folder) && !existsSync(folder)
    } catch {
      return false
    }
  }

  /**
   * Modo unificado: ¿es `folder` una carpeta de chat creada por `createChatFolder` en esta instalación? Exige, con la bandera
   * encendida y fuera de Windows: (1) la ruta está en el registro persistente `chatFolders` (la FORMA del nombre no basta: una
   * carpeta del usuario llamada igual no figura ahí), (2) sigue siendo una carpeta real (no un enlace) y su realpath es ella misma,
   * (3) su realpath queda estrictamente DENTRO de `realpath(~/Lazunox/Chats)`. Lo consume la interfaz para decidir (campo `chat`).
   */
  private isRegisteredChatFolder(folder: string): boolean {
    if (!this.unifiedOn()) return false
    const data = this.load()
    if (this.winChatFs && this.win) {
      // Windows: el registro se compara sin distinguir mayúsculas; sin uid/0700 (se confía en la ACL heredada del perfil).
      const k = winKey(folder)
      if (!data.chatFolders.some((p) => winKey(p) === k)) return false
      return isValidWinChatFolder(this.winChatFs, this.win.home(), folder)
    }
    if (!data.chatFolders.includes(folder)) return false
    try {
      const chats = join(realpathSync(homedir()), 'Lazunox', 'Chats')
      if (lstatSync(folder).isSymbolicLink() || !lstatSync(folder).isDirectory()) return false
      const real = realpathSync(folder)
      return real === folder && real.startsWith(chats + '/') && dirname(real) === chats && realpathSync(chats) === chats
    } catch {
      return false
    }
  }

  isApproved(folder: string): boolean {
    const f = this.nf(folder)
    return this.load().folders.some((x) => samePath(x.path, f, this.platform))
  }

  /** Motivo por el que la política de carpetas no admite `folder` (disparadores de Rutinas), o null. */
  folderForbidden(folder: string): string | null {
    return this.forbidden(this.nf(folder), true)
  }

  /**
   * Modo unificado: `~/Lazunox/Chats` y sus ANCESTROS (`~/Lazunox`, el home) no son carpetas de trabajo ni adicionales válidas:
   * re-abrirían las carpetas de todos los chats. Solo con la bandera y fuera de Windows; compara por ruta real.
   */
  private chatsContainerReason(folder: string): string | null {
    if (!this.unifiedOn()) return null
    if (this.win && this.winChatFs) return winContainsChats(this.winChatFs, this.win.home(), folder) ? t('merr.chat.containsChats') : null
    let chats: string
    let real: string
    try {
      chats = join(realpathSync(homedir()), 'Lazunox', 'Chats')
    } catch {
      return null
    }
    try {
      real = realpathSync(folder)
    } catch {
      real = folder
    }
    return real === chats || chats.startsWith(real + '/') ? t('merr.chat.containsChats') : null
  }

  approveFolder(folder: string): TasksFolder {
    const f = this.nf(folder)
    // Windows: la política decide ANTES de tocar el disco (una ruta de red o de dispositivo no debe abrirse para comprobarla).
    const early = this.win ? this.forbidden(f) : null
    if (early) throw new Error(early)
    if (!this.isDir(f)) throw new Error(t('merr.task.notValidFolder', { folder: f }))
    const reason = this.win ? this.chatsContainerReason(f) : (this.forbidden(f) ?? this.chatsContainerReason(f))
    if (reason) throw new Error(reason)
    const data = this.load()
    let entry = data.folders.find((x) => x.path === f)
    if (!entry) {
      entry = { path: f, name: basename(f), approvedAt: Date.now() }
      data.folders.push(entry)
      this.save()
    }
    return entry
  }

  /**
   * Modo unificado: carpeta de trabajo PROPIA de un chat sin carpeta elegida (`~/Lazunox/Chats/<fecha>-<6 aleatorios>`), para que el
   * servidor aislado (que exige una carpeta con escritura) pueda arrancar. Se aprueba con `approveFolder` (misma política que
   * cualquier carpeta, incluidas las raíces de la política gestionada: si no la permite, no se crea nada).
   * Nunca sigue enlaces simbólicos: `~/Lazunox` y `~/Lazunox/Chats` deben ser carpetas normales y el resultado, con realpath, queda dentro.
   * PENDIENTE (a propósito): borrar la carpeta al archivar la tarea si no se creó ningún archivo en ella; por ahora se conservan.
   */
  async createChatFolder(): Promise<TasksFolder> {
    if (!this.unifiedOn()) throw new Error(t('merr.chat.unifiedOff'))
    // Misma condición que `app:info` (falla cerrado): si la política apaga Control del PC, no se crea nada.
    if (isComputerUseDisabled(loadManagedPolicy())) throw new Error(t('merr.chat.computerUseOff'))
    await this.refreshPolicy()
    if (this.win && this.winChatFs) return this.createWinChatFolder(this.win, this.winChatFs)
    const home = homedir()
    const base = join(home, 'Lazunox')
    const chats = join(base, 'Chats')
    const uid = typeof process.getuid === 'function' ? process.getuid() : undefined
    // Carpeta real (lstat no sigue el enlace), nuestra y sin escritura para grupo/otros.
    const safeDir = (dir: string): void => {
      const st = lstatSync(dir)
      if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(t('merr.chat.folderUnsafe'))
      if ((uid !== undefined && st.uid !== uid) || (st.mode & 0o022) !== 0) throw new Error(t('merr.chat.folderUnsafe'))
    }
    // Si ya existen, deben ser seguras; si no existen, se crean más abajo.
    for (const dir of [base, chats]) {
      try {
        lstatSync(dir)
      } catch {
        break // no existe: se creará
      }
      safeDir(dir)
    }
    // Política ANTES de tocar el disco: si no admite ~/Lazunox/Chats no se crea nada.
    const denied = this.forbidden(chats)
    if (denied) throw new Error(denied)
    mkdirSync(base, { recursive: true, mode: 0o700 })
    mkdirSync(chats, { recursive: true, mode: 0o700 })
    safeDir(base)
    safeDir(chats)
    // A prueba de carreras: el realpath debe ser EXACTAMENTE la ruta esperada (un cambio posterior por un enlace no pasa).
    const expectedChats = join(realpathSync(home), 'Lazunox', 'Chats')
    const realChats = realpathSync(chats)
    if (realChats !== expectedChats) throw new Error(t('merr.chat.folderUnsafe'))
    const d = new Date()
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
    for (let i = 0; i < 8; i++) {
      const name = `${stamp}-${randomBytes(4).toString('hex').slice(0, 6)}`
      const dir = join(expectedChats, name)
      try {
        mkdirSync(dir, { mode: 0o700 }) // sin `recursive`: si ya existe, falla y se elige otro id; el modo 0o700 ya es exacto
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue
        throw e
      }
      try {
        if (realpathSync(dir) !== join(expectedChats, name)) throw new Error(t('merr.chat.folderUnsafe'))
        const approved = this.approveFolder(dir)
        const data = this.load()
        if (!data.chatFolders.includes(approved.path)) {
          data.chatFolders.push(approved.path)
          if (data.chatFolders.length > MAX_CHAT_FOLDERS) data.chatFolders = data.chatFolders.slice(-MAX_CHAT_FOLDERS)
          this.save()
        }
        return approved
      } catch (e) {
        // Solo se borra lo recién creado si sigue siendo una carpeta real vacía bajo la ruta esperada (rmdir, nunca recursivo).
        try {
          if (!lstatSync(dir).isSymbolicLink() && realpathSync(dirname(dir)) === expectedChats) rmdirSync(dir)
        } catch {
          /* ya no está o no está vacía: no se toca */
        }
        throw e
      }
    }
    throw new Error(t('merr.chat.folderUnsafe'))
  }

  /** Windows: ver `chat-folders-win.ts` (cadena de ancestros sin enlaces ni junctions, realpath exacto, sin uid/0700). */
  private createWinChatFolder(win: WinHost, fs: WinChatFs): TasksFolder {
    const home = win.home()
    if (!home) throw new Error(t('merr.chat.folderUnsafe'))
    let dir: string
    try {
      dir = createWinChatDir(fs, home, (chats) => this.forbidden(chats, true))
    } catch (e) {
      if (e instanceof WinChatUnsafe) throw new Error(t('merr.chat.folderUnsafe'))
      throw e
    }
    try {
      const approved = this.approveFolder(dir)
      const data = this.load()
      if (!data.chatFolders.includes(approved.path)) {
        data.chatFolders.push(approved.path)
        if (data.chatFolders.length > MAX_CHAT_FOLDERS) data.chatFolders = data.chatFolders.slice(-MAX_CHAT_FOLDERS)
        this.save()
      }
      return approved
    } catch (err) {
      removeIfEmptyReal(fs, dir, winChatsDir(win.realpath(home)))
      throw err
    }
  }

  /**
   * Modo unificado: borra las carpetas de chat creadas por `createChatFolder` que quedaron VACÍAS (la persona nunca escribió nada).
   * Solo con la bandera y fuera de Windows. Una carpeta se borra únicamente si TODO se cumple: está en el registro y
   * `isRegisteredChatFolder` la valida (realpath bajo ~/Lazunox/Chats, no enlace), es del usuario actual, no tiene entradas en el
   * índice de chats, no tiene servidor (conectada/activa), tiene más de 24 h (mtime, birthtime y fecha del id) y `readdir` está
   * vacío. El borrado es `rmdir` (jamás recursivo: si algo apareció dentro, falla y se deja). Cualquier duda: se deja.
   * `now` es inyectable para las pruebas. Devuelve los ids borrados.
   */
  pruneEmptyChatFolders(now: number = Date.now()): string[] {
    if (!this.unifiedOn()) return []
    const removed: string[] = []
    const uid = typeof process.getuid === 'function' ? process.getuid() : undefined
    let indexed: Set<string>
    try {
      indexed = new Set(this.chatIndex.all().map((e) => e.folder))
    } catch {
      return [] // sin poder leer el índice no se borra nada
    }
    const busy = new Set<string>()
    for (const e of this.servers.values()) busy.add(e.info.folder)
    const data = this.load()
    let checked = 0
    for (const f of [...data.chatFolders]) {
      if (removed.length >= PRUNE_MAX_PER_SWEEP || checked >= PRUNE_MAX_PER_SWEEP * 5) break
      checked++
      const id = this.win ? win32.basename(f) : basename(f)
      try {
        if (!this.isRegisteredChatFolder(f) || indexed.has(f) || busy.has(f)) continue
        const m = CHAT_ID_RE.exec(id)
        if (!m) continue
        const idTime = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime()
        if (this.win && this.winChatFs) {
          // Windows: birthtime de NTFS y `rmdir` no recursivo; sin uid (ACL heredada del perfil).
          const ws = this.winChatFs.lstat(f)
          if (!ws || ws.isSymbolicLink() || !ws.isDirectory()) continue
          if (!(now - idTime > PRUNE_MIN_AGE_MS && now - ws.mtimeMs > PRUNE_MIN_AGE_MS && now - ws.birthtimeMs > PRUNE_MIN_AGE_MS)) continue
          if (this.winChatFs.readdir(f).length !== 0) continue
          this.winChatFs.rmdir(f)
          this.forgetChatFolder(data, f)
          removed.push(id)
          continue
        }
        const st = lstatSync(f)
        if (st.isSymbolicLink() || !st.isDirectory()) continue
        if (uid !== undefined && st.uid !== uid) continue
        if (!(now - idTime > PRUNE_MIN_AGE_MS && now - st.mtimeMs > PRUNE_MIN_AGE_MS && now - st.birthtimeMs > PRUNE_MIN_AGE_MS)) continue
        if (readdirSync(f).length !== 0) continue
        rmdirSync(f) // nunca recursivo: si no está vacía, lanza y se deja
        this.forgetChatFolder(data, f)
        removed.push(id)
        console.warn(`[tasks] carpeta de chat vacía eliminada: ${id}`)
      } catch {
        /* esta carpeta se deja; se sigue con las demás */
      }
    }
    return removed
  }

  private forgetChatFolder(data: Persisted, f: string): void {
    data.folders = data.folders.filter((x) => x.path !== f)
    data.fullAccess = data.fullAccess.filter((g) => g.path !== f)
    data.deleteGrants = data.deleteGrants.filter((p) => p !== f)
    data.chatFolders = data.chatFolders.filter((p) => p !== f)
    delete data.linked[f]
    this.save()
    this.network.clearFolder(f)
    tasksRules.removeFolder(f)
  }

  async removeFolder(folder: string): Promise<void> {
    const f = this.nf(folder)
    // La autorización se borra solo tras confirmar la salida de ambos modos. Mientras tanto no se puede reabrir.
    const removing = this.removingFolders.get(f)
    if (removing) return removing
    const pending = this.stopAndRemoveFolder(f).finally(() => this.removingFolders.delete(f))
    this.removingFolders.set(f, pending)
    return pending
  }

  private async stopAndRemoveFolder(f: string): Promise<void> {
    await this.stop(f)
    const data = this.load()
    data.folders = data.folders.filter((x) => x.path !== f)
    data.fullAccess = data.fullAccess.filter((g) => g.path !== f)
    data.deleteGrants = data.deleteGrants.filter((p) => p !== f)
    data.chatFolders = data.chatFolders.filter((p) => p !== f)
    delete data.linked[f]
    this.save()
    try {
      this.chatIndex.remove(f)
    } catch (err) {
      console.error('[tasks] no se pudo limpiar el índice de chats:', err instanceof Error ? err.message : err)
    }
    this.network.clearFolder(f)
    tasksRules.removeFolder(f)
  }

  // ───────────────────────── Carpetas adicionales y de confianza ─────────────────────────

  /**
   * Carpetas extra efectivas del servidor sandbox de `primary`: vinculadas (mandan) ∪ de confianza,
   * sin duplicados. Se descartan las que ya no existen, las que hoy serían rechazadas (política,
   * volumen de red montado después…) y las `rw` contenidas en la principal (ya son escribibles).
   */
  private extraFolders(primary: string): ExtraFolder[] {
    const data = this.load()
    const out = new Map<string, ExtraFolder>()
    const consider = (path: string, mode: FolderAccessMode): void => {
      const p = this.nf(path)
      if (samePath(p, primary, this.platform) || out.has(p)) return
      if (mode === 'rw' && this.inside(p, primary)) return
      if (this.win && this.forbidden(p)) return
      if (!this.isDir(p)) return
      if (this.forbidden(p)) return
      out.set(p, { path: p, mode })
    }
    for (const l of data.linked[primary] ?? []) consider(l.path, l.mode)
    for (const t of data.trusted) consider(t.path, t.mode)
    return [...out.values()].sort((a, b) => a.path.localeCompare(b.path))
  }

  /** Firma del perfil del servidor sandbox: JSON ordenado de las carpetas extra + permiso de borrado. */
  private signatureOf(extras: ExtraFolder[], allowDelete: boolean): string {
    const sorted = [...extras].sort((a, b) => a.path.localeCompare(b.path)).map((e) => ({ path: e.path, mode: e.mode }))
    // Los ids (nunca las claves) de los proveedores con credencial: el servidor sandbox las lee una sola vez al arrancar.
    return JSON.stringify({ extra: sorted, allowDelete, providers: this.credentialIds() })
  }

  /** Ids de proveedores con credencial utilizable en el sandbox (solo nombres). */
  private credentialIds(): string[] {
    try {
      return this.opts.credentialIds ? this.opts.credentialIds() : sandboxCredentialIds(appAuthFile(app.getPath('userData')))
    } catch {
      return []
    }
  }

  /** ¿Cambió el conjunto de proveedores con credencial desde que arrancó el servidor que registró `signature`? */
  private credentialsChanged(signature: string | undefined): boolean {
    if (!signature) return false
    try {
      const was = (JSON.parse(signature) as { providers?: string[] }).providers ?? []
      return JSON.stringify([...was].sort()) !== JSON.stringify(this.credentialIds())
    } catch {
      return false
    }
  }

  /** ¿El servidor no tiene ninguna sesión ocupada? Si no se puede consultar, se asume ocupado (no se reinicia). */
  private async serverIdle(handle: TasksServerHandle, folder: string): Promise<boolean> {
    try {
      const dir = handle.paths?.directory ?? folder
      const res = await fetch(`${handle.baseUrl}/session/status?directory=${encodeURIComponent(dir)}`, {
        headers: { Authorization: handle.authorization },
        signal: AbortSignal.timeout(3000)
      })
      if (!res.ok) return false
      const body = (await res.json()) as Record<string, { type?: string }> | null
      return !!body && typeof body === 'object' && !Array.isArray(body) && Object.values(body).every((v) => v?.type === 'idle')
    } catch {
      return false
    }
  }

  private requireApproved(folder: string): string {
    const f = this.nf(folder)
    if (!this.isApproved(f)) throw new Error(t('merr.task.notAuthorized'))
    return f
  }

  /** Conjunto de carpetas de un espacio; `applied` es false si el servidor sandbox en marcha arrancó con otro. */
  folderSet(folder: string): TasksFolderSet {
    const fp = this.nf(folder)
    // Carpeta de trabajo de Control total sin autorizar para Sandbox: sin carpetas adicionales.
    if (!this.isApproved(fp) && this.fullAccessRoots().includes(fp)) return { primary: fp, linked: [], trusted: [], applied: true }
    const f = this.requireApproved(folder)
    const data = this.load()
    const entry = this.servers.get(serverKey(f, false))
    const live = !!entry?.handle || !!entry?.starting
    const applied = !live || entry?.signature === this.signatureOf(this.extraFolders(f), this.hasDeleteGrant(f))
    return {
      primary: f,
      linked: [...(data.linked[f] ?? [])],
      trusted: [...data.trusted],
      applied
    }
  }

  /** Comprueba si `path` se puede autorizar o vincular (existe, es una carpeta y pasa la política). */
  checkFolder(path: string): FolderCheck {
    const normalized = this.nf(path)
    if (this.win) {
      const early = this.forbidden(normalized)
      if (early) return { ok: false, normalized, reason: early }
    }
    if (!this.isDir(normalized)) return { ok: false, normalized, reason: t('merr.task.notValidFolder', { folder: normalized }) }
    const reason = this.win ? this.chatsContainerReason(normalized) : (this.forbidden(normalized) ?? this.chatsContainerReason(normalized))
    return reason ? { ok: false, normalized, reason } : { ok: true, normalized }
  }

  private assertCheck(path: string): string {
    const c = this.checkFolder(path)
    if (!c.ok) throw new Error(c.reason ?? t('merr.task.notValidFolder', { folder: c.normalized }))
    return c.normalized
  }

  /**
   * Vincula `path` al espacio `folder` (y opcionalmente la marca de confianza). Si `restart` no es
   * false y el servidor sandbox está vivo con otra configuración, lo reinicia (interrumpe sus tareas).
   */
  async linkFolder(
    folder: string,
    path: string,
    mode: FolderAccessMode,
    opts: { trust?: boolean; restart?: boolean } = {}
  ): Promise<TasksFolderSet & { restarted: boolean }> {
    const f = this.requireApproved(folder)
    const p = this.assertCheck(path)
    if (p === f) throw new Error(t('merr.task.mainFolder'))
    if (mode === 'rw' && this.inside(p, f)) throw new Error(t('merr.task.insideMain'))
    const data = this.load()
    const list = (data.linked[f] ??= [])
    const prev = list.find((l) => l.path === p)
    if (prev) {
      prev.mode = mode
    } else {
      list.push({ path: p, name: basename(p), mode, addedAt: Date.now() })
    }
    if (opts.trust) this.upsertTrusted(p, mode)
    this.save()
    return this.applyFolderChange(f, opts.restart)
  }

  /** Quita una carpeta vinculada del espacio. `restart` igual que en `linkFolder`. */
  async unlinkFolder(folder: string, path: string, opts: { restart?: boolean } = {}): Promise<TasksFolderSet & { restarted: boolean }> {
    const f = this.requireApproved(folder)
    const p = this.nf(path)
    const data = this.load()
    const before = data.linked[f] ?? []
    data.linked[f] = before.filter((l) => l.path !== p && l.path !== path)
    if (data.linked[f].length === 0) delete data.linked[f]
    if (data.linked[f]?.length !== before.length) this.save()
    return this.applyFolderChange(f, opts.restart)
  }

  private async applyFolderChange(f: string, restart: boolean | undefined): Promise<TasksFolderSet & { restarted: boolean }> {
    let restarted = false
    if (restart !== false && !this.folderSet(f).applied) restarted = await this.restartSandbox(f)
    return { ...this.folderSet(f), restarted }
  }

  private upsertTrusted(p: string, mode: FolderAccessMode): void {
    const data = this.load()
    const prev = data.trusted.find((t) => t.path === p)
    if (prev) prev.mode = mode
    else data.trusted.push({ path: p, name: basename(p), mode, addedAt: Date.now() })
  }

  trustedList(): TrustedFolder[] {
    return [...this.load().trusted].sort((a, b) => a.addedAt - b.addedAt)
  }

  /** Marca (o cambia el modo de) una carpeta de confianza. Aplica a los servidores al reiniciarlos. */
  setTrusted(path: string, mode: FolderAccessMode): TrustedFolder[] {
    this.upsertTrusted(this.assertCheck(path), mode)
    this.save()
    return this.trustedList()
  }

  removeTrusted(path: string): TrustedFolder[] {
    const p = this.nf(path)
    const data = this.load()
    const before = data.trusted.length
    data.trusted = data.trusted.filter((t) => t.path !== p && t.path !== path)
    if (data.trusted.length !== before) this.save()
    return this.trustedList()
  }

  /** Concesión PREVIA de Control total de esa carpeta (modelo antiguo, por carpeta; sigue valiendo). */
  hasFullAccessGrant(folder: string): boolean {
    if (this.noFullAccess) return false
    // Política gestionada: con `disableFullAccess` ninguna concesión previa vale.
    if (loadManagedPolicy()?.disableFullAccess) return false
    const f = this.nf(folder)
    return this.load().fullAccess.some((g) => g.path === f)
  }

  /** Fecha (epoch ms) del consentimiento de Control total de este equipo, o null. Con `disableFullAccess` no hay. */
  fullAccessConsentAt(): number | null {
    if (this.noFullAccess) return null
    if (loadManagedPolicy()?.disableFullAccess) return null
    return this.load().fullAccessConsentAt ?? null
  }

  /**
   * Carpeta de trabajo por defecto de Control total: la última usada en ese modo si sigue existiendo; si no, la
   * carpeta personal del usuario. El usuario puede cambiarla, pero no hace falta elegir ninguna.
   */
  fullAccessWorkspace(): string {
    const last = this.load().fullAccessDir
    if (last) {
      try {
        if (statSync(last).isDirectory()) return this.nf(last)
      } catch {
        // ya no existe: vuelve al home
      }
    }
    return this.nf(homedir())
  }

  /** Estado de Control total para la UI (diálogo único, carpeta por defecto, bloqueo por política). */
  fullAccessState(): TasksFullAccessState {
    const disabled = this.noFullAccess || loadManagedPolicy()?.disableFullAccess === true
    return {
      consentAt: disabled ? null : (this.load().fullAccessConsentAt ?? null),
      workspace: this.fullAccessWorkspace(),
      home: this.nf(homedir()),
      disabled
    }
  }

  /**
   * Registra el consentimiento explícito de Control total de ESTE EQUIPO (tras el diálogo). Conserva la fecha
   * original si ya existía. Sin carpeta: el agente podrá actuar sobre todo el equipo del usuario.
   */
  grantFullAccessConsent(): number {
    if (this.noFullAccess) throw new Error(t('merr.task.fullAccessUnavailable'))
    if (loadManagedPolicy()?.disableFullAccess) throw new Error(t('merr.task.orgNoFullControl'))
    const data = this.load()
    if (!data.fullAccessConsentAt) {
      data.fullAccessConsentAt = Date.now()
      this.save()
    }
    return data.fullAccessConsentAt
  }

  /**
   * Retira TODO el Control total: el consentimiento del equipo y las concesiones antiguas por carpeta, y detiene
   * todos los servidores sin sandbox. Con esto vuelve a pedirse el diálogo.
   */
  async revokeFullAccessConsent(): Promise<void> {
    const data = this.load()
    delete data.fullAccessConsentAt
    delete data.fullAccessDir
    data.fullAccess = []
    this.save()
    await Promise.all(
      [...this.servers.values()].filter((e) => e.info.fullAccess).map((e) => this.stopOne(e.info.folder, true).catch(() => undefined))
    )
  }

  /**
   * ¿Puede arrancar Control total en `f` (ya normalizada)? Devuelve el motivo si no.
   *  - concesión antigua de esa carpeta (debe seguir autorizada), o
   *  - consentimiento del equipo + una carpeta que existe (la carpeta NO tiene que estar autorizada para Sandbox).
   * Con `allowedFolderRoots` (política) se exige además que la carpeta esté autorizada (que ya pasó esa política).
   */
  fullAccessBlock(f: string): 'notGranted' | 'notDir' | null {
    if (this.noFullAccess) return 'notGranted'
    if (loadManagedPolicy()?.disableFullAccess) return 'notGranted'
    if (this.isApproved(f) && this.hasFullAccessGrant(f)) return null
    if (!this.load().fullAccessConsentAt) return 'notGranted'
    try {
      if (!statSync(f).isDirectory()) return 'notDir'
    } catch {
      return 'notDir'
    }
    if (loadManagedPolicy()?.allowedFolderRoots && !this.isApproved(f)) return 'notGranted'
    return null
  }

  /** ¿Puede arrancar Control total en esa carpeta? (rutinas y UI.) */
  canStartFullAccess(folder: string): boolean {
    return this.fullAccessBlock(this.nf(folder)) === null
  }

  /** Carpetas de trabajo de Control total que la UI puede leer (vista previa, ZIP…): la actual y las de servidores vivos. */
  private fullAccessRoots(): string[] {
    if (!this.fullAccessConsentAt()) return []
    const roots = new Set<string>([this.fullAccessWorkspace()])
    for (const e of this.servers.values()) if (e.info.fullAccess && (e.handle || e.starting)) roots.add(e.info.folder)
    return [...roots]
  }

  /** ¿`real` es la carpeta personal o una que la contiene? (demasiado grande para puntos de restauración o entregables.) */
  coversHome(real: string): boolean {
    return this.inside(this.nf(homedir()), this.nf(real))
  }

  /** Registra la última carpeta de trabajo de Control total (solo si cambió). */
  private rememberFullDir(f: string): void {
    const data = this.load()
    if (data.fullAccessDir === f) return
    data.fullAccessDir = f
    this.save()
  }

  /** Concesión antigua por carpeta (compatibilidad): sigue registrándose si la carpeta está autorizada. */
  grantFullAccess(folder: string): void {
    if (this.noFullAccess) throw new Error(t('merr.task.fullAccessUnavailable'))
    if (loadManagedPolicy()?.disableFullAccess) {
      throw new Error(t('merr.task.orgNoFullControl'))
    }
    const f = this.nf(folder)
    if (!this.isApproved(f)) throw new Error(t('merr.task.notAuthorized'))
    const data = this.load()
    if (!data.fullAccess.some((g) => g.path === f)) {
      data.fullAccess.push({ path: f, grantedAt: Date.now() })
      this.save()
    }
  }

  /** Retira la concesión antigua de esa carpeta y detiene su servidor sin sandbox (el consentimiento del equipo no cambia). */
  async revokeFullAccess(folder: string): Promise<void> {
    const f = this.nf(folder)
    const data = this.load()
    const before = data.fullAccess.length
    data.fullAccess = data.fullAccess.filter((g) => g.path !== f)
    if (data.fullAccess.length !== before) this.save()
    await this.stop(f, true)
  }

  private touch(folder: string): void {
    const entry = this.load().folders.find((x) => x.path === folder)
    if (entry) {
      entry.lastUsedAt = Date.now()
      this.save()
    }
  }

  /** Parada global. Un cierre pendiente permite reintentar sin recuperar credenciales ni apuntar a otro motor. */
  fullAccessConnections(): FullAccessTarget[] {
    const out: FullAccessTarget[] = []
    for (const e of this.servers.values()) {
      if (!e.info.fullAccess) continue
      const { folder } = e.info
      const handle = e.handle ?? e.closingHandle
      if (!handle) continue
      const stopJob = async (): Promise<void> => {
        // Una respuesta tardía nunca debe cerrar el servidor que sustituyó al original.
        if (this.servers.get(serverKey(folder, true)) === e && (e.handle === handle || e.closingHandle === handle)) {
          await this.stopOne(folder, true)
        }
      }
      if (e.handle) {
        const server: FullAccessServer = { folder, baseUrl: e.handle.baseUrl, authorization: e.handle.authorization }
        if (handle.killSync) server.stopJob = stopJob
        out.push(server)
      } else if (handle.killSync) {
        out.push({ retryStop: stopJob })
      }
    }
    return out
  }

  /** Modo unificado (H4): conexión del servidor AISLADO `key` solo si arrancó con el puente de apps y sigue vivo; si no, null. */
  bridgeServerRef(key: string): { baseUrl: string; authorization: string; directory: string } | null {
    const h = this.bridgeServers.has(key) ? this.servers.get(key)?.handle : undefined
    return h ? { baseUrl: h.baseUrl, authorization: h.authorization, directory: h.paths?.directory ?? key } : null
  }

  /** Servidores con proceso vivo (sandbox y Control total), con credenciales y marcas de tiempo. */
  liveServers(): LiveServer[] {
    const out: LiveServer[] = []
    for (const e of this.servers.values()) {
      if (!e.handle) continue
      const startedAt = e.startedAt ?? 0
      out.push({
        folder: e.info.folder,
        directory: e.handle.paths?.directory ?? e.info.folder,
        fullAccess: !!e.info.fullAccess,
        baseUrl: e.handle.baseUrl,
        authorization: e.handle.authorization,
        startedAt,
        fallbackKey: e.fallbackKey,
        lastStartCallAt: e.lastStartCallAt ?? startedAt
      })
    }
    return out
  }

  /**
   * Gancho que se await-ea al inicio de `spawn()` (p.ej. el monitor detiene un servidor ocioso si
   * se alcanzó el máximo). Si lanza, el arranque falla con ese error.
   */
  setBeforeSpawn(fn: ((folder: string, fullAccess: boolean) => Promise<void>) | null): void {
    this.beforeSpawn = fn
  }

  private beforeSpawn: ((folder: string, fullAccess: boolean) => Promise<void>) | null = null

  /** Hosts extra (MCP remotos) por clave de servidor; se suman a la lista blanca del proxy. */
  private serverHosts = new Map<string, string[]>()

  private setInfo(folder: string, fullAccess: boolean, patch: Partial<TasksServerInfo>): void {
    const key = serverKey(folder, fullAccess)
    const entry = this.servers.get(key) ?? { info: { folder, state: 'stopped', sandboxed: false, fullAccess } }
    entry.info = { ...entry.info, ...patch, folder, fullAccess }
    this.servers.set(key, entry)
    this.emit('server', entry.info)
  }

  /**
   * Arranca o reutiliza el servidor de una carpeta ya autorizada.
   * `fullAccess` ⇒ servidor aparte sin sandbox con el MCP de control del computador.
   */
  async start(folder: string, fullAccess = false): Promise<TasksConnection> {
    const generation = ++this.foregroundStarts
    if (this.win && !fullAccess) await this.opts.prepareSandbox?.()
    return this.startServer(folder, fullAccess, undefined, generation)
  }

  private async startServer(
    folder: string,
    fullAccess: boolean,
    warmupGeneration?: number,
    foregroundGeneration: number | null = this.foregroundStarts
  ): Promise<TasksConnection> {
    const at = performance.now()
    const source = warmupGeneration === undefined ? 'foreground' : 'warmup'
    let previous = at
    const mark = (stage: string, total = false): void => {
      const now = performance.now()
      if (this.win) console.debug('[tasks-startup]', JSON.stringify({ stage, source, ms: Math.round(now - (total ? at : previous)) }))
      previous = now
    }
    const checkStartup = (): void => {
      if (this.shuttingDown) throw new Error(t('merr.engine.stoppedAtStart'))
      if (warmupGeneration !== undefined && (this.backgroundStopped || this.foregroundStarts !== warmupGeneration)) {
        throw new Error('warmup-cancelled')
      }
    }
    checkStartup()
    // Windows: sin Control total (decisión de `main`, no solo de la interfaz: A18) y con la política releída al arrancar.
    if (this.noFullAccess && fullAccess) throw new Error(t('merr.task.fullAccessUnavailable'))
    await this.refreshPolicy()
    mark('manager.policy')
    checkStartup()
    const f = this.nf(folder)
    if (this.removingFolders.has(f)) throw new Error(t('merr.task.notAuthorized'))
    if (fullAccess) {
      // Control total: consentimiento del equipo (o concesión antigua de la carpeta); la carpeta no tiene que estar autorizada.
      const block = this.fullAccessBlock(f)
      if (block === 'notDir') throw new Error(t('merr.task.notValidFolder', { folder: f }))
      if (block) throw new Error(`${FULL_ACCESS_NOT_GRANTED}: ${t('merr.task.fullNotGranted')}`)
      this.rememberFullDir(f)
    } else if (!this.isApproved(f)) {
      throw new Error(t('merr.task.notAuthorized'))
    } else if (this.win) {
      // Reescaneo al arrancar (D3): una junction creada DESPUÉS de aprobar la carpeta, o una unidad que dejó de ser local,
      // impide el arranque. Falla cerrado si no se puede comprobar.
      const why = this.forbidden(f)
      if (why) throw new Error(why)
    }
    mark('manager.folder-validation')
    const key = serverKey(f, fullAccess)
    // La salida de un proceso puede demorarse al despertar el equipo. Un cierre por inactividad, reinicio o
    // cambio de ajustes debe terminar antes de reutilizar esta carpeta y modo.
    const live = this.servers.get(key)
    if (live?.stopping) {
      await live.stopping
      return this.startServer(folder, fullAccess, warmupGeneration, foregroundGeneration)
    }
    if (live?.closingHandle) throw new Error(live.info.error || t('merr.engine.stoppedAtStart'))
    // Nunca devolver una conexión que conserve una lista anterior o el permiso revocado para otro servicio.
    if (live?.handle && live.info.state === 'ready' && this.fallbackChanged(live)) {
      const handle = live.handle
      const idle = await this.serverIdle(handle, f)
      checkStartup()
      if (this.servers.get(key) === live && live.handle === handle && this.fallbackChanged(live)) {
        if (!idle) throw new Error(t('merr.engine.fallback.pending'))
        await this.stopOne(f, fullAccess)
      }
      return this.startServer(folder, fullAccess, warmupGeneration, foregroundGeneration)
    }
    // El sandbox lee las credenciales una sola vez: si se conectó (o quitó) un proveedor después de arrancar, un servidor ocioso se
    // reinicia para que lo vea (OpenCode Go aún no llegaba al entorno aislado). Uno ocupado no se toca: `applied` queda en false.
    if (!fullAccess && live?.handle && live.info.state === 'ready' && this.credentialsChanged(live.signature)) {
      const handle = live.handle
      const idle = await this.serverIdle(handle, f)
      checkStartup()
      if (this.servers.get(key) !== live || live.handle !== handle) {
        return this.startServer(folder, fullAccess, warmupGeneration, foregroundGeneration)
      }
      if (idle && this.credentialsChanged(live.signature)) {
        await this.stopOne(f, false)
        return this.startServer(folder, fullAccess, warmupGeneration, foregroundGeneration)
      }
    }
    const existing = this.servers.get(key)
    let handle = existing?.handle
    const reused = !!handle && existing?.info.state === 'ready'
    checkStartup()
    if (!handle || existing?.info.state !== 'ready') {
      handle = await (existing?.starting ?? this.spawn(f, fullAccess))
    }
    const used = this.servers.get(key)
    if (used?.handle !== handle) throw new Error(t('merr.engine.closed'))
    used.lastStartCallAt = Date.now()
    if (this.win && !fullAccess && (warmupGeneration ?? foregroundGeneration) === this.foregroundStarts) {
      this.warmFolder = f
      if (warmupGeneration === undefined && this.load().lastIsolatedFolder !== f) {
        this.load().lastIsolatedFolder = f
        this.save()
      }
    }
    if (warmupGeneration === undefined && foregroundGeneration !== null) this.touch(f)
    mark(reused ? 'manager.reused' : 'manager.ready', true)
    const computerUse = fullAccess && this.opts.computer ? await this.opts.computer.info() : noComputer()
    // También puede haber cambiado mientras se preparaba un arranque o una precarga.
    if (this.servers.get(key)?.handle !== handle) throw new Error(t('merr.engine.closed'))
    if (this.fallbackChanged(used)) return this.startServer(folder, fullAccess, warmupGeneration, foregroundGeneration)
    return {
      folder: f,
      baseUrl: handle.baseUrl,
      authorization: handle.authorization,
      sandboxed: handle.sandboxed,
      version: handle.version,
      directory: handle.paths?.directory ?? f,
      pathMap: handle.paths?.map ?? IDENTITY_MAP,
      fullAccess,
      computerUse: fullAccess && !this.fullAccessMcp.get(key) ? { ...computerUse, available: false } : computerUse
    }
  }

  private warmFolder: string | null = null
  private shuttingDown = false
  private foregroundStarts = 0
  private backgroundStopped = true
  private warmupTimer: ReturnType<typeof setTimeout> | null = null
  private warmupPending: Promise<void> | null = null

  /** Solo Windows: precarga UNA carpeta aislada, tras dar prioridad al arranque de la ventana/motor principal. */
  startBackgroundWarmup(): void {
    if (!this.win || this.opts.tasksWin !== true || !this.opts.winBackend || !this.backgroundStopped) return
    this.backgroundStopped = false
    this.win.startBackgroundRefresh?.()
    const generation = this.foregroundStarts
    this.warmupTimer = setTimeout(() => {
      this.warmupTimer = null
      if (this.backgroundStopped || this.foregroundStarts !== generation) return
      const data = this.load()
      const last =
        data.lastIsolatedFolder ??
        [...data.folders].sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0)).find((f) => (f.lastUsedAt ?? 0) > 0)?.path
      // Un dato persistido no concede permisos. startServer vuelve a validar carpeta, enlaces, política y backend.
      if (!last || !this.isApproved(last)) return
      const pending = this.startServer(last, false, generation)
        .then(
          () => undefined,
          () => {
            console.debug('[tasks-startup]', JSON.stringify({ stage: 'manager.warmup-skipped' }))
          }
        )
        .finally(() => {
          if (this.warmupPending === pending) this.warmupPending = null
        })
      this.warmupPending = pending
    }, 2000)
    this.warmupTimer.unref?.()
  }

  /** Cancela la precarga pendiente y la consulta periódica de unidades; no vuelve a crear procesos al salir. */
  stopBackgroundWarmup(): void {
    this.backgroundStopped = true
    if (this.warmupTimer) clearTimeout(this.warmupTimer)
    this.warmupTimer = null
    this.win?.stopBackgroundRefresh?.()
  }

  /** El monitor conserva como máximo UN servidor aislado de Windows; el límite de capacidad aún puede desalojarlo. */
  keepWarm(folder: string, fullAccess: boolean): boolean {
    return (
      !!this.win &&
      this.opts.tasksWin === true &&
      !fullAccess &&
      this.warmFolder === folder &&
      this.isApproved(folder) &&
      loadManagedPolicy()?.disableWslTasks !== true
    )
  }

  /** true si el servidor de acceso completo de esa clave arrancó con el MCP `computer`. */
  private fullAccessMcp = new Map<string, boolean>()
  /** Claves de servidores aislados que arrancaron con la ruta `computer` del puente de apps (modo unificado; solo con la bandera). */
  private bridgeServers = new Set<string>()

  /**
   * Config inline de OpenCode para cada modo (base + MCP del usuario + reglas recordadas + skills).
   * En sandbox devuelve además el proxy MCP (F8-B79): `spawn()` abre solo su puerto en Seatbelt y lo apaga
   * (con la revocación de los tokens) cuando el proceso termina o no llega a arrancar.
   */
  private async inlineConfig(
    key: string,
    folder: string,
    fullAccess: boolean,
    extras: ExtraFolder[]
  ): Promise<{
    config: Record<string, unknown>
    mcpProxy: McpProxy | null
    browserToken: string | null
    documentsToken: string | null
    videoToken: string | null
    hostToken: string | null
  }> {
    // Proxy MCP FUERA del sandbox (F8-B79): el servidor sandboxeado solo recibe URL loopback + token de sesión; los
    // secretos reales (token del navegador, cabeceras de los MCP del usuario) se quedan en main. Solo en sandbox.
    let mcpProxy: McpProxy | null = null
    try {
      if (!fullAccess) {
        mcpProxy = new McpProxy()
        await mcpProxy.start()
      }
      return await this.buildInlineConfig(key, folder, fullAccess, extras, mcpProxy)
    } catch (err) {
      await mcpProxy?.stop().catch(() => undefined)
      throw err
    }
  }

  private async buildInlineConfig(
    key: string,
    folder: string,
    fullAccess: boolean,
    extras: ExtraFolder[],
    mcpProxy: McpProxy | null
  ): Promise<{
    config: Record<string, unknown>
    mcpProxy: McpProxy | null
    browserToken: string | null
    documentsToken: string | null
    videoToken: string | null
    hostToken: string | null
  }> {
    let browserMcp: Record<string, unknown> | null = null
    let computerMcp: Record<string, unknown> | null = null
    // Idempotente: nos asegura la implementación real del navegador integrado la primera vez que
    // se arranca cualquier servidor de Tareas (sandbox o Control total).
    embeddedBrowserMcp.setApi(embeddedBrowser)
    if (!fullAccess) {
      // Navegador integrado en Sandbox (Lote D, novedad B.7: antes no había navegador aquí).
      // `browser_*` queda con el permiso por defecto ('ask'), como cualquier otra herramienta de acción del sandbox: sin `deny` explícito.
      browserMcp = await embeddedBrowserMcp.configFor({ product: 'tasks', folder, sandboxed: true }).catch(() => null)
      // El agente `computer` vive en el OPENCODE_CONFIG_DIR compartido: ocultarlo en el sandbox (ver buildInlineConfig).
    } else {
      computerMcp = this.opts.computer ? await this.opts.computer.mcpConfig().catch(() => null) : null
      this.selectComputerAgent()
      this.fullAccessMcp.set(key, !!computerMcp)
      // Navegador en Control total (Lote D, B.11): el navegador integrado.
      browserMcp = await embeddedBrowserMcp.configFor({ product: 'tasks', folder, sandboxed: false }).catch(() => null)
    }
    // El token REAL del navegador solo lo conoce main (revocación al terminar): el sandbox ve la ruta del proxy.
    const realBrowserToken = bearerOfMcpConfig(browserMcp)
    if (mcpProxy && browserMcp && typeof browserMcp.url === 'string') {
      try {
        const route = mcpProxy.addRoute({
          name: 'browser',
          url: browserMcp.url,
          headers: realBrowserToken ? { Authorization: `Bearer ${realBrowserToken}` } : undefined
        })
        browserMcp = { ...browserMcp, url: route.url, headers: route.headers }
      } catch (err) {
        console.error('[tasks] el navegador integrado no entra en el sandbox:', err instanceof Error ? err.message : 'error')
        browserMcp = null
      }
    }
    // Herramienta `documentos` (Word, Excel, PowerPoint y PDF con el MISMO motor que el Chat; también en Windows, donde la distro no lo tiene):
    // una ruta más del MISMO proxy (mismo puerto, nada nuevo que abrir). El agente solo recibe la URL del proxy y su token de sesión; el
    // token real y la carpeta autorizada se quedan en main. Si algo falla, el servidor arranca sin ella (los scripts de las skills siguen).
    let documentsCfg: Record<string, unknown> | null = null
    let realDocumentsToken: string | null = null
    if (mcpProxy && !fullAccess) {
      try {
        const real = await documentsMcp
          .configFor({
            folder,
            toAgentPath: this.win ? (p: string) => toSandboxOrNull(WIN_PATH_MAP, p) ?? p : undefined,
            session: async () => {
              const handle = this.servers.get(key)?.handle
              return handle ? activeDocumentSession(handle, handle.paths.directory) : null
            }
          })
          .catch(() => null)
        realDocumentsToken = bearerOfMcpConfig(real)
        if (real && typeof real.url === 'string' && realDocumentsToken) {
          const route = mcpProxy.addRoute({
            name: DOCUMENTS_ROUTE_NAME,
            url: real.url,
            exactPath: true,
            headersTimeoutMs: DOCUMENTS_RESPONSE_TIMEOUT_MS,
            headers: { Authorization: `Bearer ${realDocumentsToken}` }
          })
          documentsCfg = { ...real, url: route.url, headers: route.headers }
        }
      } catch (err) {
        console.error('[tasks] la herramienta de documentos no entra en el sandbox:', err instanceof Error ? err.message : 'error')
        documentsCfg = null
        if (realDocumentsToken) documentsMcp.revokeToken(realDocumentsToken)
        realDocumentsToken = null
      }
    }
    let videoCfg: Record<string, unknown> | null = null
    let realVideoToken: string | null = null
    if (mcpProxy && !fullAccess) {
      try {
        const { videoRequest } = await import('../video/request')
        const real = await videoMcpServer().configFor({
          folder,
          request: async (_root, session) => {
            const handle = this.servers.get(key)?.handle
            return handle ? videoRequest(handle, handle.paths.directory, session) : null
          },
          toAgentPath: this.win ? (p: string) => toSandboxOrNull(WIN_PATH_MAP, p) ?? p : undefined,
          session: async () => {
            const handle = this.servers.get(key)?.handle
            return handle ? activeDocumentSession(handle, handle.paths.directory) : null
          }
        })
        realVideoToken = bearerOfMcpConfig(real)
        if (real && typeof real.url === 'string' && realVideoToken) {
          const route = mcpProxy.addRoute({
            name: 'video',
            url: real.url,
            exactPath: true,
            headersTimeoutMs: VIDEO_RESPONSE_TIMEOUT_MS,
            headers: { Authorization: `Bearer ${realVideoToken}` }
          })
          videoCfg = { ...real, url: route.url, headers: route.headers }
        }
      } catch (error) {
        console.warn('[tasks] video no disponible:', error instanceof Error ? error.message : error)
        if (realVideoToken) videoMcpServer().revokeToken(realVideoToken)
        realVideoToken = null
      }
    }
    // Herramienta `equipo` (nivel 2: UN comando exacto que corre en el equipo, fuera del aislamiento, tras la aprobación de la persona EN MAIN): una ruta
    // más del MISMO proxy. Solo en el servidor aislado y solo si la organización no la apagó (`disableHostCommands`, falla cerrado).
    let hostCfg: Record<string, unknown> | null = null
    let realHostToken: string | null = null
    if (mcpProxy && !fullAccess && !isHostCommandsDisabled(loadManagedPolicy()) && projectProfiles().accessOf(folder) !== 'aislado') {
      try {
        const real = await hostExecMcp.configFor({ folder }).catch(() => null)
        realHostToken = bearerOfMcpConfig(real)
        if (real && typeof real.url === 'string' && realHostToken) {
          const route = mcpProxy.addRoute({
            name: HOST_ROUTE_NAME,
            url: real.url,
            exactPath: true,
            headers: { Authorization: `Bearer ${realHostToken}` },
            // `equipo` no responde hasta que la persona decide en main (y luego corre el comando): el proxy espera lo mismo que el motor.
            headersTimeoutMs: hostExecMcp.responseTimeoutMs()
          })
          hostCfg = { ...real, url: route.url, headers: route.headers }
        }
      } catch (err) {
        console.error('[tasks] la herramienta de comandos del equipo no entra en el sandbox:', err instanceof Error ? err.message : 'error')
        hostCfg = null
        if (realHostToken) hostExecMcp.revokeToken(realHostToken)
        realHostToken = null
      }
    }
    // Puente de apps del modo unificado (solo con LAZUNOX_UNIFIED_APPS=1 y solo en el servidor aislado): una ruta más del MISMO proxy
    // (mismo puerto, nada nuevo que abrir) hacia el MCP de control, que atiende main. El agente solo recibe la URL del proxy y su token de
    // sesión; el token real del MCP de control y el secreto del puente se quedan en main. Si algo falla, el servidor arranca sin apps.
    let bridgeMcp: Record<string, unknown> | null = null
    this.bridgeServers.delete(key)
    // Política gestionada: `disableComputerUse` apaga el puente (falla cerrado: política ilegible = apagado).
    // macOS: con la bandera. Windows (experimental): ambas variables + Control del PC y Tareas aisladas por WSL + Lazunox NO elevado
    // (`detectElevated`; «no se sabe» cuenta como elevado). Si falta algo, el puente queda apagado con un aviso sin rutas.
    const bridgeWanted =
      !!mcpProxy && !fullAccess && this.unifiedOn() && !!this.opts.computer && !isComputerUseDisabled(loadManagedPolicy())
    let bridgeOk = bridgeWanted
    if (bridgeWanted && this.platform === 'win32') {
      let elevated: boolean | null = null
      try {
        elevated = await (this.opts.isElevated ?? detectElevated)()
      } catch {
        elevated = null
      }
      if (!this.unifiedWinCaps() || elevated !== false) {
        console.warn(
          `[tasks] el puente de apps queda apagado en Windows: ${!this.unifiedWinCaps() ? 'falta Control del PC o Tareas aisladas' : 'Lazunox corre elevado o no se pudo comprobar'}`
        )
        bridgeOk = false
      }
    }
    if (mcpProxy && bridgeOk && this.opts.computer) {
      try {
        const real = await this.opts.computer.mcpConfig().catch(() => null)
        const realToken = bearerOfMcpConfig(real)
        if (real && typeof real.url === 'string' && realToken) {
          const route = mcpProxy.addRoute({
            name: BRIDGE_ROUTE_NAME,
            url: real.url,
            exactPath: true,
            headers: { Authorization: `Bearer ${realToken}`, [BRIDGE_ORIGIN_HEADER]: getBridgeSecret(), [BRIDGE_SERVER_HEADER]: key }
          })
          bridgeMcp = { ...real, url: route.url, headers: route.headers }
          this.bridgeServers.add(key)
        }
      } catch (err) {
        console.error('[tasks] el puente de apps no entra en el sandbox:', err instanceof Error ? err.message : 'error')
        bridgeMcp = null
      }
    }
    // MCP del usuario disponibles en Tareas (`mcp-tasks.ts`); sus hosts remotos (sin secretos) entran a la red.
    // Conectores de la persona con «preguntar cada herramienta»: la puerta de main en su ruta (`connector-approvals.ts`), por tarea.
    const c = tasksMcpContribution({
      sandboxed: !fullAccess,
      registerRoute: mcpProxy ? (spec, o) => mcpProxy.addRoute(o?.askEachTool ? gatedConnectorRoute(spec, folder) : spec) : undefined
    })
    if (c.blocked.length) {
      console.warn(`[tasks] MCP no disponibles en el sandbox (secretos en el entorno): ${c.blocked.join(', ')}`)
    }
    // Con `disableCustomHosts` los hosts de MCP remotos no se suman a la red (política gestionada).
    this.serverHosts.set(key, loadManagedPolicy()?.disableCustomHosts ? [] : c.hosts)
    // Permisos "siempre permitir" recordados para esta carpeta (`rules.ts`).
    // «Siempre» de una tarea aislada: los guarda y los pasa main (`tasks-rules.json`, fuera del alcance de la tarea), nunca el motor
    // (su carpeta privada la puede escribir la tarea). Los que el motor guardó antes NO se importan: se descartan una vez (H3).
    // (Seatbelt: con WSL `this.win` existe y la carpeta privada vive en la distro, donde el motor nunca guardó nada.)
    if (!fullAccess && !this.win) {
      tasksRules.discardEngineAlwaysRulesOnce(
        folder,
        sandboxPermissionDir(join(app.getPath('userData'), 'tasks-sandbox', sandboxKey(folder)))
      )
    }
    const modelFallback = this.opts.modelFallback?.()
    const entry = this.servers.get(key)
    if (entry) entry.fallbackKey = modelFallbackKey(modelFallback)
    const config = buildInlineConfig({
      fullAccess,
      allowDelete: this.hasDeleteGrant(folder),
      extras,
      // Skills de la app, solo lectura. En Windows `toSandbox` (abajo) la traduce a `/win/c/…/opencode-config/skills`, la ruta que
      // ve OpenCode dentro de la distro; esa carpeta ya está montada `ro` (`configDir` en `wsl-spec.ts`). No autoriza AppData.
      allowDirs: [join(getOpencodeConfigDir(), 'skills')],
      browserMcp,
      computerMcp,
      bridgeMcp,
      documentsMcp: documentsCfg,
      videoMcp: videoCfg,
      hostMcp: hostCfg,
      // Con el puente de apps, el agente aislado recibe la instrucción de cómo pedirlas (sin puente: nada, prompt idéntico).
      instructions: bridgeMcp ? [writeUnifiedAppsPrompt(getOpencodeConfigDir())].filter((p): p is string => !!p) : undefined,
      mcpContribution: c,
      rulesPermission: rulesPermissionConfig(tasksRules.list(folder), { fullAccess }),
      skills: skillsInlineConfig(),
      modelFallback,
      credentialProviderIds: fullAccess ? undefined : this.credentialIds(),
      // H5: el motor con jaula ignora la config de la carpeta (`projectCodeEnv`); lo que es texto (instrucciones, skills) se le da aquí.
      projectText: fullAccess ? undefined : sandboxProjectText(folder, getOpencodeConfigDir()),
      // Windows: las carpetas vinculadas se conceden con su ruta DENTRO de la distro (`/win/d/…`), no con la de Windows.
      toSandbox: this.win ? (p) => toSandboxOrNull(WIN_PATH_MAP, p) ?? p : undefined
    })
    return {
      config,
      mcpProxy,
      browserToken: realBrowserToken,
      documentsToken: realDocumentsToken,
      videoToken: realVideoToken,
      hostToken: realHostToken
    }
  }

  /** Agente `computer` de la plataforma (solo cambia algo en Windows con `computerWin`+`tasksWin`; `computer-agent.ts`). */
  private selectComputerAgent(): void {
    if (this.platform !== 'win32') return
    try {
      const bundled = getBundledOpencodeDir()
      applyComputerAgent({
        platform: this.platform,
        enabled: this.opts.computerWin === true && this.opts.tasksWin === true,
        agentsDest: join(getOpencodeConfigDir(), 'agents'),
        bundledAgentsDirs: [join(bundled, 'agents')],
        bundledWinAgentsDirs: [join(bundled, 'agents-win'), join(process.resourcesPath ?? '', 'opencode', 'agents-win')]
      })
    } catch (err) {
      console.error('[tasks] no se pudo elegir el agente computer:', err instanceof Error ? err.message : 'error')
    }
  }

  private denialNotices = true

  /** Apaga el lector y borra sus avisos también para servidores ya vivos. */
  setDenialNotices(enabled: boolean): void {
    this.denialNotices = enabled
    for (const e of this.servers.values()) {
      if (e.denialControl) e.denialControl.setEnabled(enabled)
      else e.handle?.setDenialNotices?.(enabled)
    }
    if (!enabled) {
      for (const e of this.servers.values())
        this.setInfo(e.info.folder, e.info.fullAccess ?? false, { denials: [], denialMonitorUnavailable: false })
    }
  }

  private spawn(folder: string, fullAccess: boolean): Promise<TasksServerHandle> {
    const at = performance.now()
    let previous = at
    const mark = (stage: string): void => {
      const now = performance.now()
      if (this.win) console.debug('[tasks-startup]', JSON.stringify({ stage, ms: Math.round(now - previous) }))
      previous = now
    }
    const key = serverKey(folder, fullAccess)
    // Carpetas extra y borrado se fijan AHORA (el perfil Seatbelt no se puede cambiar en caliente);
    // la firma registrada es la de lo realmente usado, para que `applied` sea fiable.
    const extras = fullAccess ? [] : this.extraFolders(folder)
    const allowDelete = fullAccess ? undefined : this.hasDeleteGrant(folder)
    const signature = fullAccess ? '' : this.signatureOf(extras, allowDelete === true)
    // La entrada identifica a ESTE proceso. Una salida tardía nunca debe borrar el servidor que lo reemplazó.
    const entry: Entry = {
      info: { folder, fullAccess, state: 'starting', sandboxed: false, denials: [], denialMonitorUnavailable: false },
      signature
    }
    this.servers.set(key, entry)
    let exited = false
    const planGateUrl =
      fullAccess && this.opts.computer ? this.opts.computer.planGateUrl().catch(() => null) : Promise.resolve<string | null>(null)
    const before = Promise.resolve().then(() => this.beforeSpawn?.(folder, fullAccess))
    const prepared = before.then(() => {
      if (entry.stopping || this.shuttingDown) throw new Error(t('merr.engine.stoppedAtStart'))
      mark('manager.capacity-and-extras')
      // scratch antiguo → `.lazunox/trabajo/` en main y ANTES de lanzar el servidor (Seatbelt no permite renombrar fuera del scratch).
      // Nunca en la carpeta personal (Control total sin carpeta): no se toca nada del home del usuario.
      if (folder !== this.nf(homedir())) migrateFolderScratch(folder, (m, e) => console.warn('[tasks]', m, e ?? ''))
      return Promise.all([this.inlineConfig(key, folder, fullAccess, extras), planGateUrl])
    })
    const starting = prepared.then(([{ config, mcpProxy, browserToken, documentsToken, videoToken, hostToken }, gateUrl]) => {
      mark('manager.config-and-mcp')
      // El token del MCP del navegador vive en el entorno de `opencode serve` (OPENCODE_CONFIG_CONTENT): se
      // revoca en cuanto ese proceso termina o no llega a arrancar (F8-B69, hallazgos 6 y 10).
      const revokeBrowserToken = (): void => {
        if (browserToken) embeddedBrowserMcp.revokeToken(browserToken)
        if (documentsToken) documentsMcp.revokeToken(documentsToken)
        if (videoToken) videoMcpServer().revokeToken(videoToken)
        if (hostToken) hostExecMcp.revokeToken(hostToken) // y detiene lo que esa tarea dejó en segundo plano
        // El proxy MCP muere con el servidor: los tokens de sesión dejan de valer y no queda puerto abierto.
        void mcpProxy?.stop().catch(() => undefined)
      }
      if (entry.stopping || this.shuttingDown) {
        revokeBrowserToken()
        throw new Error(t('merr.engine.stoppedAtStart'))
      }
      // Canal de SOLO LECTURA del guardián de subagentes (F8-B208, `guard-info.ts`): en el puerto del proxy MCP (ya
      // permitido por Seatbelt), con token propio. El puerto del motor sigue cerrado para el sandbox.
      const guard = mcpProxy
        ? mcpProxy.setLocalHandler(
            GUARD_PATH_PREFIX,
            createGuardInfoHandler({
              server: () => {
                const h = this.servers.get(key)?.handle
                return h ? { baseUrl: h.baseUrl, authorization: h.authorization, directory: h.paths.directory } : null
              }
            })
          )
        : null
      const deleteOpts = {
        folder,
        platform: this.platform,
        excluded: extras.map((e) => e.path),
        server: () => {
          const h = this.servers.get(key)?.handle
          return h ? { baseUrl: h.baseUrl, authorization: h.authorization, directory: h.paths.directory } : null
        },
        enabled: () => !!this.servers.get(key)?.handle && !this.hasDeleteGrant(folder),
        baseline: this.opts.deleteBaseline!
      }
      let rmBin: string | undefined
      if (OWN_DELETE_RUNTIME_VERIFIED && !fullAccess && this.platform !== 'win32') {
        const python = bundledPythonEnv().LAZUNOX_PYTHON
        if (python) {
          const source = app.isPackaged
            ? join(process.resourcesPath, 'wsl', 'lzx_rm.py')
            : join(app.getAppPath(), 'resources', 'wsl', 'lzx_rm.py')
          rmBin = prepareOwnDeleteBin(getOpencodeConfigDir(), python, source)
        }
      }
      const runtimeDelete =
        OWN_DELETE_RUNTIME_VERIFIED &&
        !fullAccess &&
        this.opts.deleteBaseline &&
        !this.hasDeleteGrant(folder) &&
        (this.platform === 'win32' || !!rmBin)
          ? createOwnDeleteRuntimeHandler(deleteOpts)
          : null
      const ownDelete =
        mcpProxy && !fullAccess && this.opts.deleteBaseline && !this.hasDeleteGrant(folder)
          ? mcpProxy.setLocalPostHandler(
              '/__lazunox-own-delete',
              runtimeDelete ? runtimeDelete.handle : createOwnDeleteHandler(deleteOpts),
              runtimeDelete?.acceptsTicket
            )
          : null
      const privateIso = {
        privateDir: join(app.getPath('userData'), 'tasks-sandbox', sandboxKey(folder)),
        userData: app.getPath('userData')
      }
      // 1.8.18: antes de escribir NADA en la carpeta privada (permisos guardados, sembrado, perfil), comprobar que es una carpeta real y
      // no un enlace que dejó la tarea; si no se puede garantizar, no se arranca (error claro). Ver `private-dir.ts`.
      // (Seatbelt; con WSL la carpeta privada vive en la distro.)
      const seatbeltIso = fullAccess || this.platform === 'win32' ? undefined : privateIso
      if (seatbeltIso) {
        ensureTaskPrivateDir(seatbeltIso)
        // H5: lo que la tarea dejó en la config global privada del motor (complementos, herramientas, `opencode.json` con MCP locales…) se
        // aparta ANTES de lanzar. Si no se puede garantizar, no se arranca.
        try {
          quarantineEngineUserConfig(seatbeltIso.privateDir)
        } catch (e) {
          console.error('[tasks] no se pudo revisar la config global privada del motor:', e instanceof Error ? e.message : 'error')
          throw new Error(t('merr.task.privateDirUnsafe'))
        }
      }
      // «Recordar mis siempre» solo en Control total (carpeta general, fuera de cualquier jaula). Un servidor aislado NO guarda ni carga
      // «siempre» en el motor: su carpeta privada la escribe la tarea (podría plantar `{bash, "*a*"}`). Sus «siempre» los guarda main al
      // pulsar «Siempre» en la tarjeta de la app (`tasks:rules:add`) y llegan con `rulesPermission`.
      const permDirOverride = fullAccess ? undefined : null
      return startTasksServer(folder, {
        corsOrigins: this.opts.corsOrigins,
        noSandbox: fullAccess,
        // Windows: sin WSL solo con Control total (ya filtrado por `noFullAccess`); `startTasksServer` lo vuelve a exigir.
        winFullAccess: fullAccess && this.platform === 'win32',
        platform: this.platform,
        tasksWin: this.opts.tasksWin,
        winBackend: this.opts.winBackend,
        // Puerto del proxy MCP (F8-B79): único destino MCP local que Seatbelt deja al servidor sandboxeado. El puerto
        // del MCP del navegador integrado YA NO se abre: solo el proxy (con el token real) puede hablarle.
        extraOutboundPorts: mcpProxy ? [mcpProxy.port] : undefined,
        // Estado de OpenCode privado por carpeta (S1): nunca ~/.config|.local/share/opencode.
        isolation: fullAccess ? undefined : privateIso,
        extraEnv: {
          // Solo las dos variables OPENCODE_EXPERIMENTAL_* de `engineFlagEnvFor` (valor 'true', sin secretos). Va PRIMERO para que
          // ninguna clave de abajo (config, puerta del plan, proxys) pueda ser pisada; no toca plan ni permisos ni el perfil Seatbelt.
          ...onlyExperimentalEngineEnv(this.opts.extraEngineEnv?.() ?? {}),
          // Límites de Modo código/shell de fondo (enteros positivos, solo las variables conocidas); mismo filtro de defensa en profundidad.
          ...onlyEngineLimitEnv(this.opts.extraEngineEnv?.() ?? {}),
          // Herramientas propias de la app (control de apps, navegador, shell, documentos) siempre con su esquema a la vista: ver `toolSearchEnvForTasks`.
          ...toolSearchEnvForTasks(),
          // «Recordar mis siempre»: solo Control total (carpeta general). Aislado (Seatbelt o WSL): nada; ver `permDirOverride`.
          ...onlyPermissionPersistEnv(this.opts.extraEngineEnv?.() ?? {}, permDirOverride),
          // Ganchos de usuario: SOLO Control total (sin sandbox). Con sandbox nunca: un gancho es un comando con los permisos de la persona,
          // fuera de lo que Seatbelt/WSL permiten, y userData ni siquiera es legible allí.
          ...userHooksEnvForTasksServer(this.opts.extraEngineEnv?.() ?? {}, fullAccess),
          // Runtimes del Mac al final del PATH. Windows usa las herramientas Linux de la distro, incluso sin runtimes del host.
          ...(this.platform === 'darwin' ? appRuntimePathEnv(minimalEnv(bundledRipgrepPathEnv())) : {}),
          OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
          ...(fullAccess ? { LAZUNOX_FULL_ACCESS: '1' } : {}),
          // Plugin `lazunox-plan-gate` (bash/edit/write/etc. bloqueados hasta aprobar el plan):
          // SOLO en servidores de acceso total; `lazunox-env.js` lo oculta a bash (HIDDEN_SHELL_ENV).
          ...(gateUrl ? { LAZUNOX_PLAN_GATE_URL: gateUrl } : {}),
          // Puente de apps (modo unificado): el plugin de sesión inyecta `lazunox_session` en `computer_*` solo en estos servidores.
          ...(this.bridgeServers.has(key) ? { LAZUNOX_UNIFIED_BRIDGE: '1' } : {}),
          // Canal del guardián (solo sandbox); `lazunox-env.js` lo oculta a bash (HIDDEN_SHELL_ENV).
          ...(guard ? { LAZUNOX_GUARD_URL: guard.url, LAZUNOX_GUARD_TOKEN: guard.token } : {}),
          ...(ownDelete ? { LAZUNOX_OWN_DELETE_URL: ownDelete.url, LAZUNOX_OWN_DELETE_TOKEN: ownDelete.token } : {}),
          ...(ownDelete && runtimeDelete ? { LAZUNOX_OWN_DELETE_RUNTIME: '1', ...(rmBin ? { LAZUNOX_RM_BIN_DIR: rmBin } : {}) } : {}),
          // Solo sandbox: sin esto la búsqueda web de OpenCode alterna entre mcp.exa.ai y
          // search.parallel.ai según el hash de la sesión. Fijar el proveedor deja UN único host
          // (`WEB_SEARCH_HOSTS`) que la lista blanca del proxy de egress puede permitir.
          ...(!fullAccess ? { OPENCODE_WEBSEARCH_PROVIDER: 'exa' } : {}),
          // El servidor también descubre `~/.claude/skills` del usuario y, si allí hay skills con el mismo
          // nombre (docx, pdf, pptx, xlsx), gana una u otra al azar (medido en Control total: el agente usó
          // la `pptx` de otra herramienta en vez de la de la app). Con esto ganan siempre las de la app; las
          // skills del proyecto (`.opencode/skills`) se siguen viendo.
          OPENCODE_DISABLE_EXTERNAL_SKILLS: '1',
          // H5: con jaula, nada «ejecutable» de la carpeta (complementos, herramientas, MCP locales, formateadores, LSP, comandos, agentes
          // de `opencode.json` y `.opencode/`): lo podría haber escrito la tarea y correría dentro del motor con sus secretos (`project-code.ts`).
          ...projectCodeEnv(fullAccess)
        },
        networkAllowlist: fullAccess
          ? undefined
          : () => [
              ...this.network.effectiveAllowlist(folder),
              ...(this.serverHosts.get(key) ?? []),
              // Política gestionada: hosts que la organización permite siempre.
              ...(loadManagedPolicy()?.extraAllowedHosts ?? [])
            ],
        networkHostOptions: fullAccess ? undefined : (host) => this.network.optionsFor(host),
        onEgressLog: fullAccess
          ? undefined
          : (entry) => {
              if (!entry.allowed && entry.reason) console.warn('[tasks] red bloqueada:', entry.reason, entry.host, entry.port)
            },
        allowDelete,
        denialNotices: this.denialNotices,
        onDenialControl: fullAccess
          ? undefined
          : (control) => {
              if (this.servers.get(key) !== entry) return
              entry.denialControl = control
              control.setEnabled(this.denialNotices)
            },
        onDenialUnavailable: fullAccess
          ? undefined
          : () => {
              if (this.denialNotices && this.servers.get(key) === entry)
                this.setInfo(folder, fullAccess, { denialMonitorUnavailable: true })
            },
        onDenials: fullAccess
          ? undefined
          : (denials) => {
              if (this.denialNotices && this.servers.get(key) === entry) this.setInfo(folder, fullAccess, { denials })
            },
        extraFolders: fullAccess ? undefined : extras,
        onEgressBlocked: fullAccess ? undefined : (ev) => this.emit('networkBlocked', { folder, ...ev }),
        onPendingStop: (stop, killSync) => {
          if (!exited && this.servers.get(key) === entry) entry.closingHandle = { stop, killSync, pid: undefined }
        },
        onExit: (code) => {
          exited = true
          revokeBrowserToken()
          if (this.servers.get(key) !== entry) return
          entry.handle = undefined
          entry.closingHandle = undefined
          entry.denialControl = undefined
          if (entry.info.state === 'ready') {
            this.setInfo(folder, fullAccess, { state: 'error', error: t('merr.task.serverEnded', { code: String(code) }) })
          }
        }
      }).catch((err: unknown) => {
        revokeBrowserToken()
        throw err
      })
    })
    entry.starting = starting.then(
      (handle) => {
        mark('manager.server-start')
        entry.starting = undefined
        if (entry.stopping) return handle // Solo lo recibe el cierre pendiente. No publicar una conexión que ya se está cerrando.
        if (exited) {
          const error = t('merr.engine.closed')
          this.setInfo(folder, fullAccess, { state: 'error', error })
          throw new Error(error)
        }
        entry.handle = handle
        handle.setDenialNotices?.(this.denialNotices)
        entry.startedAt = Date.now()
        this.setInfo(folder, fullAccess, {
          state: 'ready',
          sandboxed: handle.sandboxed,
          version: handle.version,
          error: undefined
        })
        console.log(`[tasks] servidor listo ${handle.baseUrl} sandbox=${handle.sandboxed} fullAccess=${fullAccess} (${folder})`)
        return handle
      },
      (err: unknown) => {
        entry.starting = undefined
        entry.denialControl = undefined
        const error = err instanceof Error ? err.message : String(err)
        if (!entry.stopping) this.setInfo(folder, fullAccess, { state: 'error', error })
        throw err
      }
    )
    this.emit('server', entry.info)
    return entry.starting
  }

  /** Detiene el servidor de la carpeta en el modo indicado (ambos si se omite). */
  async stop(folder: string, fullAccess?: boolean): Promise<void> {
    const f = this.nf(folder)
    const modes = fullAccess === undefined ? [false, true] : [fullAccess]
    await Promise.all(modes.map((m) => this.stopOne(f, m)))
  }

  private async stopOne(f: string, fullAccess: boolean): Promise<void> {
    const key = serverKey(f, fullAccess)
    const e = this.servers.get(key)
    if (!e) return
    if (e.stopping) return e.stopping
    e.info = { ...e.info, state: 'stopped' }
    const starting = e.starting
    e.closingHandle ??= e.handle
    e.handle = undefined
    // Registrar el cierre antes de esperar nada, incluso si el arranque aún no ha entregado su proceso.
    e.stopping = Promise.resolve()
      .then(async () => {
        if (starting) e.closingHandle = (await starting.catch(() => undefined)) ?? e.closingHandle
        try {
          await e.closingHandle?.stop()
        } catch (err) {
          this.setInfo(f, fullAccess, { state: 'error', error: err instanceof Error ? err.message : String(err) })
          throw err
        }
        e.closingHandle = undefined
        if (this.servers.get(key) === e) this.setInfo(f, fullAccess, { state: 'stopped' })
      })
      .finally(() => {
        e.stopping = undefined
      })
    return e.stopping
  }

  async stopAll(): Promise<void> {
    // Cierre definitivo de la app. Un reinicio o una apertura en espera no debe crear otro proceso al completarse.
    this.shuttingDown = true
    this.stopBackgroundWarmup()
    await this.warmupPending
    await Promise.all([...this.servers.values()].map((e) => this.stopOne(e.info.folder, !!e.info.fullAccess).catch(() => undefined)))
  }

  /** Mata todo de forma síncrona (process.on('exit')). */
  killAllSync(): void {
    this.stopBackgroundWarmup()
    for (const e of this.servers.values()) {
      e.denialControl?.killSync()
      const server = e.handle ?? e.closingHandle
      if (server?.killSync) server.killSync()
      else if (server?.pid) killTree(server.pid, 'SIGKILL')
    }
  }

  /**
   * Archivos modificados desde `since` en la carpeta principal y en sus carpetas vinculadas `rw`
   * (las de solo lectura no producen entregables). Los de una vinculada llevan `root`.
   */
  deliverables(folder: string, since: number): TasksDeliverable[] {
    const root = this.nf(folder)
    if (!this.isApproved(root)) {
      if (!this.fullAccessRoots().includes(root)) throw new Error(t('merr.task.notAuthorized'))
      // La carpeta personal entera no se recorre (miles de archivos, ~/Library…): sin entregables detectados.
      if (root === this.nf(homedir())) return []
    }
    const out: TasksDeliverable[] = []
    let seen = 0
    const scan = (base: string, linkedRoot?: string): void => {
      const walk = (dir: string, depth: number): void => {
        if (depth > 6 || seen > MAX_SCAN_FILES) return
        let names: string[]
        try {
          names = readdirSync(dir)
        } catch {
          return
        }
        for (const name of names) {
          if (SKIP_DIRS.has(name)) continue
          const full = join(dir, name)
          let st
          try {
            st = statSync(full)
          } catch {
            continue
          }
          seen++
          if (st.isDirectory()) walk(full, depth + 1)
          else if (st.isFile() && st.mtimeMs >= since) {
            out.push({
              path: full,
              relPath: relative(base, full),
              size: st.size,
              mtime: st.mtimeMs,
              ...(linkedRoot ? { root: linkedRoot } : {})
            })
          }
        }
      }
      walk(base, 0)
    }
    scan(root)
    for (const l of this.load().linked[root] ?? []) {
      // La principal ya recorre lo que hay dentro de ella; una vinculada ancestra no se recorre entera.
      if (l.mode !== 'rw' || this.inside(l.path, root) || this.inside(root, l.path) || !existsSync(l.path)) continue
      scan(l.path, l.path)
    }
    return out.sort((a, b) => b.mtime - a.mtime).slice(0, 200)
  }

  /**
   * ¿La ruta está en la carpeta de trabajo de Control total (con consentimiento del equipo)? Aun así se niegan los
   * mismos secretos que el sandbox (`~/.ssh`, claves de nube, config de OpenCode…) a las funciones de la interfaz.
   */
  private insideFullWorkspace(p: string): boolean {
    if (!this.fullAccessRoots().some((r) => this.inside(p, r))) return false
    const home = this.nf(homedir())
    return !defaultDeniedReadPaths(home).some((d) => this.inside(p, d) || this.inside(p, this.nf(d)))
  }

  /** Verifica que una ruta esté dentro de una carpeta de Tareas, vinculada o de confianza (o del espacio de Control total). */
  assertInsideApproved(path: string): string {
    // Windows: UNA puerta de entrada (`resolveUiPath`: rechaza UNC, dispositivos, ADS, `..`, 8.3, reservados) y `/win/c/x`
    // se traduce a `C:\x`. Traducir no autoriza: después se exige pertenecer a una carpeta aprobada.
    let input = path
    if (this.win) {
      const r = resolveUiPath(path, 'win32')
      if (!r.ok) throw new Error(t('merr.task.pathNotAuthorized'))
      input = r.path
    }
    const p = this.nf(input)
    const ok = isApprovedPath(p, this.load(), (a, b) => this.inside(a, b))
    if (!ok && !this.insideFullWorkspace(p)) throw new Error(t('merr.task.pathNotAuthorized'))
    return p
  }
}
