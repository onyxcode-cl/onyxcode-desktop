/**
 * Sandbox de Tareas (macOS Seatbelt / `sandbox-exec`).
 *
 * Cada carpeta de Tareas tiene su PROPIO `opencode serve` lanzado dentro de
 * `sandbox-exec -p <perfil>` (texto, sin archivo: 1.8.16); todos los procesos hijos (bash, python, textutil…) heredan
 * el perfil (ver `sandbox-profile.ts`: qué se puede escribir/leer/ejecutar).
 *
 * Aislamiento de OpenCode (AUDIT.md S1): el servidor sandboxeado usa sus propios
 * XDG_CONFIG/DATA/CACHE/STATE_HOME en `userData/tasks-sandbox/<hash>/` (DB, logs, binarios de
 * LSP, cachés de npm/bun/pip), así que no puede tocar la config/plugins globales de OpenCode que
 * carga el sidecar principal SIN sandbox. Las credenciales de proveedores se le pasan por
 * `OPENCODE_AUTH_CONTENT` (OpenCode lo prefiere a `auth.json`, verificado en 1.18.32): el
 * `auth.json` PROPIO de la app (`userData/opencode-data/opencode/auth.json`, nunca el del CLI)
 * queda ilegible dentro del sandbox, no se copia a disco y nunca se registra en logs; el plugin
 * `lazunox-env` lo oculta del entorno de bash.
 *
 * En macOS sin `sandbox-exec` se lanza sin sandbox (`sandboxed: false`). En WINDOWS NUNCA: sin la bandera `tasksWin`, sin
 * distro lista, sin pin, sin informe o con `noSandbox`, `startTasksServer` LANZA antes de arrancar ningún proceso (A18).
 */
import { t } from '@shared/i18n'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { app } from 'electron'
import { appAuthFile } from '../opencode/data-dir'
import { resolveOpencodeAsync } from '../opencode/server'
import { engineTrust } from '../opencode/engine-trust'
import { engineContractEnv } from '@shared/engine-contract-env'
import { getFreePort, waitForHealth } from '../util/net'
import { killTree, trackPid, untrackPid, stopWindowsChild } from '../opencode/pids'
import { getOpencodeEnv } from './opencode-config'
import { syncConfigModels } from './models-cache'
import type { SandboxDenial, FolderAccessMode } from '@shared/ipc-tasks'
import { IDENTITY_MAP, type PathMapWire } from '@shared/tasks-path-map'
import { selectBackend, TasksSandboxNotReady, WinBackendUnavailable, type WinBackendProvider } from './backends'
import { detectElevated } from './win-elevation'
import { noneBackend } from './backends/none'
import { SANDBOX_EXEC, seatbeltAvailable, seatbeltProfileText } from './backends/seatbelt'
import type { LaunchedSandbox, SandboxBackend, SandboxDenialControl, SandboxIsolation, SandboxNetworkOptions } from './backends/types'
import { CredentialProxy, EgressProxy, randomToken, type EgressBlockedEvent, type EgressLogEntry } from './proxy'
import { PROVIDER_TARGETS, buildProviderOverride, placeholderAuthContent, type ProviderAuthEntry } from './provider-egress'

export { buildSandboxProfile, defaultDeniedReadPaths, defaultWritablePaths, sandboxKey } from './sandbox-profile'

// El perfil Seatbelt y su escritura viven ahora en `backends/seatbelt.ts` (F8-B81, extracción sin cambios).
export { SANDBOX_EXEC, seatbeltProfileText }
export type { SandboxDenialControl, SandboxIsolation, SandboxNetworkOptions }
const HOST = '127.0.0.1'
const HEALTH_TIMEOUT_MS = 30_000
const KILL_GRACE_MS = 3_000

export function isSandboxAvailable(): boolean {
  return seatbeltAvailable()
}

/**
 * Credenciales de proveedores del usuario (contenido de `auth.json` de OpenCode), PARSEADAS para
 * poder derivar la clave real por proveedor (credential proxy) y una versión centinela (para el
 * entorno del sandbox). NO se registra ni se escribe en ningún sitio.
 */
export function readProviderAuth(file: string = appAuthFile(app.getPath('userData'))): Record<string, ProviderAuthEntry> | null {
  try {
    const raw = readFileSync(file, 'utf8')
    const parsed = JSON.parse(raw) as Record<string, ProviderAuthEntry>
    if (parsed && typeof parsed === 'object') return parsed
    return null
  } catch {
    return null
  }
}

export interface TasksServerHandle {
  setDenialNotices?(enabled: boolean): void
  folder: string
  baseUrl: string
  /** Valor completo del header Authorization (Basic …). */
  authorization: string
  username: string
  sandboxed: boolean
  pid: number | undefined
  version?: string
  /** Últimas líneas de log del proceso. */
  logs: () => string
  /** Se resuelve cuando el proceso termina. */
  exited: Promise<number | null>
  stop: () => Promise<void>
  killSync?: () => void
  /** Puerto del proxy de egress (si el servidor está sandboxeado). */
  egressPort?: number
  /** true si esta instancia arrancó con "Permitir borrar, mover y renombrar" concedido. */
  deleteAllowed: boolean
  /**
   * Cómo ve OpenCode las rutas: `directory` es la carpeta DENTRO del sandbox (la que va en `?directory=`) y `map` traduce
   * entre ambos mundos. En macOS es la identidad. Traducir no autoriza: `assertInsideApproved` sigue siendo la puerta.
   */
  paths: { map: PathMapWire; directory: string }
}

export interface StartTasksServerOptions {
  onDenialControl?: (control: SandboxDenialControl) => void
  onDenialUnavailable?: () => void
  onDenials?: (events: SandboxDenial[]) => void
  denialNotices?: boolean
  corsOrigins?: string[]
  /** Desactivar el sandbox (Control total en macOS; en Windows solo junto con `winFullAccess`). */
  noSandbox?: boolean
  /**
   * Windows: Control total (sin WSL). Solo vale con `noSandbox`, `tasksWin` y Lazunox NO elevado (`isElevated`, inyectable en pruebas;
   * sin saberlo se trata como elevado). Cualquier otro uso de `noSandbox` en win32 sigue lanzando.
   */
  winFullAccess?: boolean
  isElevated?: () => Promise<boolean | null>
  /** Variables de entorno extra para `opencode serve` (p.ej. OPENCODE_CONFIG_CONTENT). */
  extraEnv?: Record<string, string>
  /** Dirs privados + userData (obligatorio para el modo sandbox). */
  isolation?: SandboxIsolation
  /** Si falla el arranque y no se confirmó el cierre del Job, bloquear la sustitución hasta poder cerrarlo. */
  onPendingStop?: (stop: () => Promise<void>, killSync: () => void) => void
  onExit?: (code: number | null) => void
  /** Lista blanca de red EFECTIVA en este instante (se re-evalúa en cada intento de conexión). */
  networkAllowlist?: () => readonly string[]
  networkHostOptions?: (host: string) => { internal: boolean; ports: number[] } | undefined
  onEgressBlocked?: (ev: EgressBlockedEvent) => void
  onEgressLog?: (entry: EgressLogEntry) => void
  /** "Permitir borrar, mover y renombrar" concedido para esta tarea (Seatbelt: `file-write-unlink`). */
  allowDelete?: boolean
  /** Carpetas adicionales del espacio (vinculadas o de confianza) con su modo. */
  extraFolders?: Array<{ path: string; mode: FolderAccessMode }>
  /**
   * Puertos localhost adicionales a permitir en salida (Lote D, B.7): el puerto fijo del MCP del
   * navegador integrado, para que Seatbelt deje conectar desde dentro del sandbox.
   */
  extraOutboundPorts?: number[]
  /** Plataforma efectiva (solo pruebas; por defecto `process.platform`). */
  platform?: string
  /** Bandera efectiva `tasksWin` (Windows). Ausente = apagada. */
  tasksWin?: boolean
  /** Constructor del backend de Windows (lo aporta `main`). Ausente = en Windows no se lanza nada. */
  winBackend?: WinBackendProvider
}

/**
 * Lanza un `opencode serve` dedicado a `folder`, dentro de `sandbox-exec` en macOS.
 * cwd = folder. Resuelve cuando `/global/health` responde.
 */
export async function startTasksServer(folder: string, options: StartTasksServerOptions = {}): Promise<TasksServerHandle> {
  const platform = options.platform ?? process.platform
  const startedAt = performance.now()
  let previous = startedAt
  const timed = (stage: string): void => {
    if (platform !== 'win32') return
    const now = performance.now()
    try {
      console.debug('[tasks-startup]', JSON.stringify({ stage: `server.${stage}`, ms: Math.round(now - previous) }))
    } catch {
      /* el diagnóstico no cambia el resultado */
    }
    previous = now
  }
  // Windows: jamás sin aislamiento (A18). Se decide ANTES de resolver el binario o de abrir ningún puerto.
  if (platform === 'win32' && options.noSandbox) {
    if (options.winFullAccess !== true) throw new Error(t('merr.task.winNoUnsandboxed'))
    if (options.tasksWin !== true) throw new WinBackendUnavailable('flag')
    let elevated: boolean | null = null
    try {
      elevated = await (options.isElevated ?? detectElevated)()
    } catch {
      elevated = null
    }
    if (elevated !== false) throw new WinBackendUnavailable('elevated')
  }
  const engine = await resolveOpencodeAsync()
  const bin = engine?.path
  timed('resolve-binary')
  if (!bin) throw new Error(t('merr.engine.noBinaryShort'))
  if (!existsSync(folder)) throw new Error(t('merr.task.noFolder', { folder }))

  const backend: SandboxBackend = options.noSandbox
    ? noneBackend
    : await selectBackend(platform, { tasksWin: options.tasksWin, win: options.winBackend })
  timed('select-backend')
  if (platform === 'win32' && !options.noSandbox) {
    // Invariante: en Windows solo existe el backend de la distro, y solo con la distro lista (instalada, sana y al día).
    if (backend.id !== 'wsl') throw new Error(t('merr.task.winNoUnsandboxed'))
    const st = await backend.status()
    timed('backend-status')
    if (st.state !== 'ready') throw new TasksSandboxNotReady(st)
  }
  const windowsJob =
    platform === 'win32' && options.noSandbox === true && backend.id === 'none' && app.isPackaged === true && engine.source === 'bundled'
  const sandboxed = backend.id !== 'none'
  const port = await getFreePort()
  timed('port')
  const username = 'tasks'
  const password = randomBytes(24).toString('base64url')
  const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
  const baseUrl = `http://${HOST}:${port}`
  const cors = options.corsOrigins ?? []
  const serveArgs = ['serve', '--port', String(port), '--hostname', HOST, ...cors.flatMap((o) => ['--cors', o])]

  const ocEnv = getOpencodeEnv()
  let isolatedEnv: Record<string, string> = {}
  let outboundPorts: number[] = []
  const egressToken = randomToken()
  const egress = sandboxed
    ? new EgressProxy({
        token: egressToken,
        allowlist: options.networkAllowlist ?? (() => []),
        hostOptions: options.networkHostOptions,
        onBlocked: options.onEgressBlocked,
        onLog: options.onEgressLog
      })
    : null
  const credentialProxies: CredentialProxy[] = []
  if (sandboxed) {
    if (!options.isolation) throw new Error(t('merr.task.noPrivateDir'))
    backend.prepare?.(options.isolation)

    await egress!.start()
    const auth = readProviderAuth()
    const baseUrls: Record<string, string> = {}
    if (auth) {
      for (const [id, entry] of Object.entries(auth)) {
        const target = Object.prototype.hasOwnProperty.call(PROVIDER_TARGETS, id) ? PROVIDER_TARGETS[id] : undefined
        if (!target || !entry || typeof entry.key !== 'string' || !entry.key) continue
        const cred = new CredentialProxy({
          token: randomToken(),
          targetOrigin: target.origin,
          targetPathPrefix: target.pathPrefix,
          key: entry.key
        })
        await cred.start()
        credentialProxies.push(cred)
        baseUrls[id] = cred.baseUrl()
      }
    }
    outboundPorts = [egress!.port, ...credentialProxies.map((c) => c.port), ...(options.extraOutboundPorts ?? [])]
    // `token:x`, no `token@`: Bun 1.3.x no se conecta al proxy con usuario sin contraseña (ver `EgressProxy.checkAuth`).
    const proxyUrl = `http://${egressToken}:x@127.0.0.1:${egress!.port}`
    isolatedEnv = {
      ...(auth ? { OPENCODE_AUTH_CONTENT: placeholderAuthContent(auth) } : {}),
      HTTP_PROXY: proxyUrl,
      HTTPS_PROXY: proxyUrl,
      ALL_PROXY: proxyUrl,
      NO_PROXY: '127.0.0.1,localhost',
      http_proxy: proxyUrl,
      https_proxy: proxyUrl,
      no_proxy: '127.0.0.1,localhost'
    }
    if (Object.keys(baseUrls).length) {
      const override = buildProviderOverride(baseUrls)
      const prevConfig = options.extraEnv?.OPENCODE_CONFIG_CONTENT
      let merged: Record<string, unknown> = override
      if (prevConfig) {
        try {
          const parsed = JSON.parse(prevConfig) as Record<string, unknown>
          // Mezcla por proveedor: el override solo pone `options.baseURL`; no pisa modelos ni otras opciones ya definidos para ese id.
          const prevProviders = (parsed.provider ?? {}) as Record<string, Record<string, unknown>>
          const providers: Record<string, unknown> = { ...prevProviders }
          for (const [id, entry] of Object.entries(override.provider as Record<string, { options: Record<string, unknown> }>)) {
            const prev = prevProviders[id] ?? {}
            providers[id] = { ...prev, options: { ...((prev.options as object | undefined) ?? {}), ...entry.options } }
          }
          merged = { ...parsed, provider: providers }
        } catch {
          merged = override
        }
      }
      options = { ...options, extraEnv: { ...options.extraEnv, OPENCODE_CONFIG_CONTENT: JSON.stringify(merged) } }
    }
  }

  timed('proxies-config')
  const launched: LaunchedSandbox = await backend.launch({
    folder,
    onDenialControl: options.onDenialControl,
    onDenials: options.onDenials,
    onDenialUnavailable: options.onDenialUnavailable,
    denialNotices: options.denialNotices,
    bin,
    ...(windowsJob ? { windowsJob: true } : {}),
    serveArgs,
    serverPort: port,
    isolation: options.isolation,
    configDir: ocEnv.OPENCODE_CONFIG_DIR,
    allowDelete: options.allowDelete === true,
    extraFolders: options.extraFolders,
    outboundPorts,
    baseEnv: {
      ...ocEnv,
      OPENCODE_SERVER_USERNAME: username,
      OPENCODE_SERVER_PASSWORD: password,
      OPENCODE_DISABLE_AUTOUPDATE: '1',
      LAZUNOX_TASKS_FOLDER: folder,
      // Contratos de lazunox.16 (permisos por capas y confianza obligatoria). Va en la base de TODOS los respaldos (Seatbelt, sin aislar y WSL, cuyo
      // filtro de entorno deja pasar `LAZUNOX_*`); la declaración de la carpeta se hace al responder el servidor (abajo).
      ...engineContractEnv()
    },
    proxyEnv: isolatedEnv,
    extraEnv: options.extraEnv
  })
  timed('launch')
  const child = launched.child
  trackPid(child.pid, sandboxed ? 'tasks' : 'tasks-full')
  if (sandboxed) {
    // El motor aislado no baja el catálogo: su copia sigue las descargas del principal mientras viva (`close`: si ni siquiera arrancó).
    const stopSync = syncConfigModels(ocEnv.OPENCODE_CONFIG_DIR)
    child.once('exit', stopSync)
    child.once('close', stopSync)
  }

  const tail: string[] = []
  const log = (d: Buffer | string): void => {
    tail.push(d.toString())
    if (tail.length > 80) tail.splice(0, tail.length - 80)
  }
  child.stdout?.on('data', log)
  child.stderr?.on('data', log)
  child.on('error', (err) => log(`[spawn error] ${err.message}\n`))
  const exited = new Promise<number | null>((resolve) => {
    child.once('exit', async (code) => {
      untrackPid(child.pid)
      // El Job ya retiró el árbol. No volver a buscar un PID que Windows podría haber reutilizado.
      if (!windowsJob) killTree(child.pid, 'SIGKILL') // resto del grupo
      try {
        await launched.dispose()
      } catch {
        log('[tasks] backend cleanup failed\n')
      } finally {
        void egress?.stop()
        void Promise.all(credentialProxies.map((c) => c.stop()))
        try {
          options.onExit?.(code)
        } catch {
          log('[tasks] exit callback failed\n')
        } finally {
          resolve(code)
        }
      }
    })
  })

  const killSync = (): void => {
    if (child.exitCode !== null || child.signalCode !== null) return
    try {
      child.kill('SIGKILL')
    } catch {
      // Al salir Electron también se cierra el canal del supervisor.
    }
  }
  const stop = async (): Promise<void> => {
    if (windowsJob) {
      await stopWindowsChild(child)
      await exited
      return
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      await exited
      return
    }
    const timer = setTimeout(() => killTree(child.pid, 'SIGKILL'), KILL_GRACE_MS)
    killTree(child.pid, 'SIGTERM')
    await exited
    clearTimeout(timer)
  }

  let version: string | undefined
  timed('health-setup')
  try {
    version = await waitForHealth(baseUrl, authorization, child, {
      label: 'opencode (tareas)',
      timeoutMs: HEALTH_TIMEOUT_MS
    })
    timed('health')
  } catch (err) {
    timed('health-failed')
    try {
      await stop()
    } catch (closeError) {
      if (windowsJob && child.exitCode === null && child.signalCode === null) options.onPendingStop?.(stop, killSync)
      throw closeError
    }
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(`${msg}\n${tail.slice(-5).join('').trim()}`)
  }

  // Confianza obligatoria (lazunox.16): este servidor es de UNA carpeta que la persona ya aprobó en Tareas/Overdrive (o que una rutina usa); sin
  // el diálogo de Code, la app la declara en cuanto el servidor responde y ANTES de que nadie le pida nada. En WSL la carpeta es la ruta de la distro.
  const engineDirectory = launched.mounts ? launched.toSandboxPath(folder) : folder
  const declared = await engineTrust.declareOn({ baseUrl, authorization }, engineDirectory)
  timed('declare-trust')
  if (platform === 'win32') {
    try {
      console.debug('[tasks-startup]', JSON.stringify({ stage: 'server.total', ms: Math.round(performance.now() - startedAt) }))
    } catch {
      /* diagnóstico */
    }
  }
  if (declared === 'failed') console.warn(`[tasks] no se pudo declarar la carpeta de confianza al servidor (${folder})`)

  return {
    folder,
    baseUrl,
    authorization,
    username,
    sandboxed,
    pid: child.pid,
    version,
    logs: () => tail.join(''),
    setDenialNotices: launched.setDenialNotices,
    exited,
    stop,
    ...(windowsJob ? { killSync } : {}),
    egressPort: egress?.port,
    deleteAllowed: !sandboxed || options.allowDelete === true,
    paths: launched.mounts
      ? { map: { kind: 'wsl', mounts: launched.mounts }, directory: launched.toSandboxPath(folder) }
      : { map: IDENTITY_MAP, directory: folder }
  }
}
