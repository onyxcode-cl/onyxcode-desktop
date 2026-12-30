import { VIDEO_SERVER, videoConfigPermission } from '@shared/video-permissions'
/**
 * Sidecar de OpenCode: lanza `opencode serve` en 127.0.0.1:<puerto libre> con
 * usuario/clave aleatorios (HTTP Basic vía OPENCODE_SERVER_USERNAME/PASSWORD),
 * espera a `/global/health`, reinicia con backoff si se cae y lo mata al salir.
 */
import { t } from '@shared/i18n'
import { appOpencodeConfigEnv, readAppMcpConfig, readAppPermission } from '../extras/mcp-config'
import { getOpencodeEnv } from '../tasks/opencode-config'
import { bundledRipgrepPathEnv } from '../tasks/ripgrep-runtime'
import { embeddedBrowserMcp } from '../embedded-browser/mcp-server'
import { embeddedBrowser } from '../embedded-browser/service'
import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { recordProblem } from '../diagnostics/problem-log'
import { accessSync, constants, existsSync, mkdirSync } from 'node:fs'
import { app } from 'electron'
import { randomBytes } from 'node:crypto'
import { delimiter, join } from 'node:path'
import { getFreePort, waitForHealth } from '../util/net'
import { sleepAbortable } from '../util/async'
import { APP_SLUG, MOTOR_APP_NAME } from '@shared/brand'
import { installedMotorCurrent, motorHomeDir, motorPaths } from './motor-app'
import type { OpencodeConnection, ServerStatus } from '@shared/types'
import { buildInlineConfig } from './config'
import { modelFallbackKey } from '@shared/model-fallback'
import { bearerOf } from '../util/loopback-mcp'
import { CHAT_PHOTOS_SERVER, CODE_BINDING_FOLDER, DOCUMENTS_SERVER, documentsConfigPermission } from '@shared/documents-permissions'
import { codeDocsInstructions } from './code-docs-instructions'
import { pickOpencode, type ResolvedOpencode } from './binary'
import { killPids, killTree, stopWindowsChild, trackPid, untrackPid } from './pids'
import { EXTRA_PATH_DIRS, minimalEnv } from '../process/child-env'
import { catalogFile, waitForCatalog } from './catalog-wait'
import { withDisclaim } from '../process/disclaim'
import { testLauncher } from './test-launcher'
import { settingsStore } from '../store'
import { engineExperimentsFor } from '@shared/engine-experiments'
import { mainFlagsOf } from './engine-flags-restart'
import { ensurePermissionDir, permissionDir } from './permission-store'
import { hooksFile } from './user-hooks-store'
import { engineContractEnv } from '@shared/engine-contract-env'
import { engineTrust } from './engine-trust'
import { LineRing } from '../diagnostics/log-ring'
import { CODE_INTERNAL_MCP } from '@shared/mcp-permissions'
import { MCP_ENV_WRAPPER } from '../tasks/mcp-tasks'
import { runtimesService } from '../runtimes/service'
import { appRuntimePathEnv } from '../runtimes/engine-env'
import { SHELL_BG_SERVER, bgshellConfigPermission, prepareShellBgDirs, shellBgMcpConfig, shellBgPaths } from './shell-bg-mcp'
import { bundledShellBgPath } from './shell-bg-bundled'
import { ShellBgWake, createSdkWakeEngine } from './shell-bg-wake'
import {
  buildCodeMcpPermission,
  cleanServerNames,
  fetchEngineMcpServers,
  permissionFingerprint,
  readGlobalOpencodeConfig
} from './code-mcp-permission'

const HOST = '127.0.0.1'
const HEALTH_TIMEOUT_MS = 30_000
const HEALTH_INTERVAL_MS = 150
const MAX_RESTARTS = 5
/** Si el proceso vivió más que esto, el contador de reinicios se resetea. */
const STABLE_AFTER_MS = 60_000
const KILL_GRACE_MS = 3_000
const KILL_CONFIRM_MS = 2_000

/** Enviar una señal no confirma que el proceso terminó. Solo su salida permite lanzar el siguiente. */
async function stopPosixChild(child: ChildProcess, graceful: boolean): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  await new Promise<void>((resolve, reject) => {
    let timer: NodeJS.Timeout
    let seen: number[] = []
    let forced = false
    function killRemaining(): void {
      if (forced) return
      forced = true
      // Al morir el líder, los descendientes que salieron del grupo pueden quedar huérfanos.
      killTree(child.pid, 'SIGKILL')
      killPids(seen, 'SIGKILL')
    }
    function exited(): void {
      clearTimeout(timer)
      killRemaining()
      resolve()
    }
    function force(): void {
      timer = setTimeout(() => {
        child.off('exit', exited)
        reject(new Error(t('merr.engine.previousStopUnconfirmed')))
      }, KILL_CONFIRM_MS)
      killRemaining()
    }
    child.once('exit', exited)
    if (graceful) {
      timer = setTimeout(force, KILL_GRACE_MS)
      seen = killTree(child.pid, 'SIGTERM')
    } else {
      // Si ya falló el arranque, mantener el cierre inmediato pero esperar también su confirmación.
      force()
    }
  })
}

export interface OpencodeServerOptions {
  /** cwd del proceso y directorio del modo Chat. */
  chatDirectory: string
  /** Orígenes extra permitidos por CORS (p.ej. el dev server de Vite). */
  corsOrigins?: string[]
}

interface ServerEvents {
  status: [ServerStatus]
  connection: [OpencodeConnection]
  /** La config inline que corresponde ya no es la del proceso (p. ej. un conector nuevo sin regla): hay que relanzar en cuanto se pueda. */
  inlineStale: []
}

export class OpencodeServer extends EventEmitter<ServerEvents> {
  private child: ChildProcess | null = null
  private connection: OpencodeConnection | null = null
  /** Binario con el que se lanzó `child` y de dónde salió. */
  private engine: ResolvedOpencode | null = null
  private status: ServerStatus = { state: 'stopped', restarts: 0 }
  private stopping = false
  private stopVersion = 0
  private closing: Promise<void> | null = null
  private startPromise: Promise<OpencodeConnection> | null = null
  private recovery: { controller: AbortController; promise: Promise<OpencodeConnection> } | null = null
  private quitting = false
  private consecutiveFailures = 0
  private readonly logRing = new LineRing()
  /** Contraseña y credencial Basic del sidecar de este arranque: Diagnóstico las oculta de lo que muestra. */
  private secretValues: string[] = []
  /** Servidores MCP que reportaron los motores de esta sesión de la app (externos incluidos); solo crece. */
  private engineMcpServers: string[] = []
  /** Huella de la parte de la config inline que depende de Ajustes y conectores con la que arrancó el proceso actual. */
  private appliedInline: string | null = null
  private appliedFlags: Record<string, string> | null = null

  appliedMainFlags(): Record<string, string> | null {
    return this.getConnection() && this.appliedFlags ? { ...this.appliedFlags } : null
  }
  /** Despertador de `bgshell` (aviso de fin al modelo) del proceso actual; vive y muere con la conexión (F8-B204). */
  private shellBgWake: ShellBgWake | null = null
  private shellBgEventsFile: string | null = null

  getShellBgEventsFile(): string | null {
    return this.shellBgEventsFile
  }
  /** Token real de la herramienta `documentos` de este arranque: se revoca al parar, al caerse el proceso o al relanzar. */
  private videoToken: string | null = null
  private videoApi: { revokeToken(token: string): boolean } | null = null
  private documentsToken: string | null = null
  private chatPhotosToken: string | null = null
  private chatPhotosApi: { revokeToken(token: string): boolean } | null = null
  /** Servidor de `documentos` con el que se emitió ese token (import perezoso: `../documents` arrastra Electron y el motor de documentos). */
  private documentsApi: { revokeToken(token: string): boolean } | null = null

  constructor(private readonly options: OpencodeServerOptions) {
    super()
  }

  getStatus(): ServerStatus {
    return this.status
  }

  /** Últimas líneas del motor SIN redactar: solo para `diagnostics/service.ts`, que redacta antes de devolverlas. */
  recentLog(max?: number): string[] {
    return this.logRing.lines(max)
  }

  /** Secretos del sidecar (contraseña y `Authorization`) para el redactor de Diagnóstico. */
  secrets(): string[] {
    return [...this.secretValues]
  }

  getConnection(): OpencodeConnection | null {
    return this.status.state === 'ready' ? this.connection : null
  }

  /**
   * Bloque `permission` de la config inline (F8-B203): conectores en Code preguntan salvo los internos y los marcados «Sin preguntar
   * en Code». Servidores = los de la app ∪ los de la config global del usuario ∪ los que ya reportó el motor. Nunca lanza.
   */
  codeMcpPermission(): Record<string, unknown> {
    let trusted: string[] = []
    try {
      trusted = settingsStore.get().codeTrustedMcp ?? []
    } catch {
      trusted = []
    }
    let appServers: string[] = []
    try {
      appServers = Object.keys(readAppMcpConfig().servers)
    } catch {
      appServers = []
    }
    const global = readGlobalOpencodeConfig()
    return buildCodeMcpPermission({
      servers: cleanServerNames([...appServers, ...global.servers, ...this.engineMcpServers]),
      trusted,
      internal: CODE_INTERNAL_MCP,
      // Lo que el motor fusiona ANTES de la inline: config global y archivo de conectores de la app (en ese orden).
      base: { ...global.permission, ...readAppPermission() },
      // `bgshell` (F8-B204): `bgshell_start` pregunta como `bash`, el resto pasa; el bloque de modo de cada sesión lo ajusta después.
      // `documentos` (Word/Excel/PowerPoint/PDF): `documentos_crear` pregunta (como escribir un archivo) y `documentos_renderizar` pasa; no es
      // «interno» (eso sería `allow` total). El bloque de modo de cada sesión de Code lo ajusta (`documentsSessionRules`).
      fixed: { ...bgshellConfigPermission(), ...documentsConfigPermission(), ...videoConfigPermission() },
      // chat_fotos ya tiene reglas fijas en documentsConfigPermission. Descubrirlo no debe reordenarlas y forzar un reinicio.
      fixedServers: [SHELL_BG_SERVER, DOCUMENTS_SERVER, CHAT_PHOTOS_SERVER, VIDEO_SERVER]
    })
  }

  /** Subagentes en el Chat (F8-B206): `task` del agente `chat` abierto solo a `lazunox-chat-helper` si la función está encendida. */
  chatSubagents(): boolean {
    try {
      return engineExperimentsFor(settingsStore.get(), 'chat').backgroundSubagents
    } catch {
      return false
    }
  }

  /** Parte «modelo de respaldo» de la huella de la config inline (cambiarla en Ajustes relanza el motor cuando no hay turnos en curso). */
  private fallbackKey(): string {
    try {
      return modelFallbackKey(settingsStore.get().modelFallback)
    } catch {
      return 'sin-respaldo'
    }
  }

  /** Huella de la parte de la config inline que depende de Ajustes y conectores, tal como corresponde AHORA. */
  wantedInlineKey(): string {
    return inlineKey(this.codeMcpPermission(), this.chatSubagents(), this.fallbackKey())
  }

  /** Huella con la que arrancó el proceso actual (`null` si no arrancó). */
  appliedInlineKey(): string | null {
    return this.appliedInline
  }

  /** ¿El proceso en marcha corre con una config inline vieja? */
  inlineStale(): boolean {
    return this.appliedInline !== null && this.appliedInline !== this.wantedInlineKey()
  }

  /** Pide relanzar cuando se pueda (lo atiende `engine-flags-restart.ts`, que espera a que no haya turnos en curso). */
  requestInlineReload(): void {
    this.emit('inlineStale')
  }

  /**
   * Pregunta al motor qué servidores MCP cargó (incluidos los externos de `~/.config/opencode` y del proyecto del Chat) y los suma a
   * los conocidos. Devuelve si con eso la config inline quedó vieja (hay un servidor sin regla).
   */
  async refreshEngineMcpServers(): Promise<boolean> {
    const conn = this.getConnection()
    if (!conn) return false
    const found = await fetchEngineMcpServers(conn, this.options.chatDirectory)
    if (!found || this.getConnection() !== conn) return false
    this.engineMcpServers = cleanServerNames([...this.engineMcpServers, ...found])
    return this.inlineStale()
  }

  /** Motor que está funcionando ahora (no el que tocaría al reiniciar), o null si no hay ninguno listo. */
  getEngine(): ResolvedOpencode | null {
    return this.status.state === 'ready' && this.engine ? { ...this.engine, version: this.connection?.version ?? null } : null
  }

  /** Arranca (o espera el arranque en curso) y resuelve con la conexión lista. */
  start(): Promise<OpencodeConnection> {
    if (this.quitting) return Promise.reject(new Error(t('merr.engine.stoppedAtStart')))
    // Abrir otra ventana o pedir una conexión no adelanta ni duplica la recuperación en curso.
    if (this.recovery) return this.recovery.promise
    if (this.stopping) {
      // Una preparación invalidada debe salir antes de crear el próximo proceso en cualquier plataforma.
      const pending = this.closing ?? this.startPromise?.catch(() => undefined)
      if (pending) {
        const version = this.stopVersion
        return pending.then(() => this.startIfCurrent(version))
      }
      if (this.child) return Promise.reject(new Error(t('merr.engine.previousStopUnconfirmed')))
    }
    if (this.status.state === 'ready' && this.connection) return Promise.resolve(this.connection)
    if (this.startPromise) return this.startPromise
    this.stopping = false
    this.startPromise = this.spawnAndWait().finally(() => {
      this.startPromise = null
    })
    return this.startPromise
  }

  private startIfCurrent(version: number): Promise<OpencodeConnection> {
    if (version !== this.stopVersion) return Promise.reject(new Error(t('merr.engine.stoppedAtStart')))
    return this.start()
  }

  async restart(): Promise<OpencodeConnection> {
    const stopping = this.stop()
    const version = this.stopVersion
    await stopping
    this.consecutiveFailures = 0
    return this.startIfCurrent(version)
  }

  /** Detiene el proceso (SIGTERM y SIGKILL tras un período de gracia). */
  async stop(): Promise<void> {
    this.stopVersion++
    this.stopping = true
    this.cancelRecovery()
    return this.closeCurrent()
  }

  /** Cierre definitivo de la app. Los consumidores tardíos ya no pueden volver a pedir un motor. */
  shutdown(): Promise<void> {
    this.quitting = true
    return this.stop()
  }

  private cancelRecovery(): void {
    this.recovery?.controller.abort()
    this.recovery = null
  }

  /** Limpiar un arranque fallido no equivale a solicitar una parada. Los reintentos siguen vigentes. */
  private async closeCurrent(): Promise<void> {
    if (this.closing) return this.closing
    this.stopShellBgWake()
    this.revokeDocumentsToken()
    const child = this.child
    this.connection = null
    if (child) {
      // Mantener el hijo para killSync y para un reintento si no conseguimos confirmar su salida.
      const stop = process.platform === 'win32' ? stopWindowsChild(child) : stopPosixChild(child, this.stopping)
      this.closing = stop
        .then(() => {
          if (this.child === child) this.child = null
          if (this.stopping) this.setStatus({ state: 'stopped' })
        })
        .catch((err: unknown) => {
          const error = err instanceof Error ? err.message : String(err)
          // Si no se confirmó la salida, bloquear un segundo motor hasta que el cierre tenga éxito.
          this.stopping = true
          console.error('[Lazunox Motor] cierre:', error)
          this.setStatus({ state: 'error', error })
          throw err
        })
        .finally(() => {
          this.closing = null
        })
      return this.closing
    }
    this.setStatus({ state: 'stopped' })
  }

  /** Kill síncrono para `process.on('exit')`. */
  killSync(): void {
    this.stopVersion++
    this.stopping = true
    this.cancelRecovery()
    this.stopShellBgWake()
    this.revokeDocumentsToken()
    if (process.platform === 'win32' && this.child?.stdin) {
      try {
        this.child.kill('SIGKILL')
      } catch {
        // Al salir Electron se cierra igualmente el pipe de vida.
      }
    } else if (this.child) killTree(this.child.pid, 'SIGKILL')
  }

  private async spawnAndWait(): Promise<OpencodeConnection> {
    this.setStatus({ state: 'starting', error: undefined })
    let awaitingHealth = false
    try {
      const engine = await resolveOpencodeAsync()
      if (this.stopping) throw new Error(t('merr.engine.stoppedAtStart'))
      if (!engine) {
        throw new Error(t('merr.engine.noBinary'))
      }
      const bin = engine.path
      mkdirSync(this.options.chatDirectory, { recursive: true })
      const port = await getFreePort()
      const username = APP_SLUG
      const password = randomBytes(24).toString('base64url')
      const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
      const baseUrl = `http://${HOST}:${port}`
      this.secretValues = [password, authorization, authorization.slice('Basic '.length)]

      // Renderer en `lazunox://app` (producción) o el dev server de Vite; sin el origen `null`.
      const cors = this.options.corsOrigins ?? []
      const serveArgs = ['serve', '--port', String(port), '--hostname', HOST, ...cors.flatMap((o) => ['--cors', o])]
      // Sin heredar los permisos TCC de la app (S6) y con entorno mínimo.
      // Solo el motor que incluimos en la app usa el supervisor. No ejecutar nada junto al CLI del usuario.
      const hosted = process.platform === 'win32' && appIsPackaged() && engine.source === 'bundled'
      const launch = withDisclaim(hosted ? join(process.resourcesPath, 'opencode', 'lzx-engine-host.exe') : bin, serveArgs)
      // Solo pruebas: el OpenCode falso `.mjs` se lanza con node en Windows (nunca empaquetado).
      const exec = testLauncher(launch.command, launch.args, { isPackaged: appIsPackaged() })

      // Navegador integrado (Lote D, B.7): si el MCP no arranca, el sidecar arranca igual sin él
      // (`configFor` nunca lanza: devuelve null en ese caso). `setApi` es idempotente (main.ts de
      // D1 no tiene por qué conocer este módulo): cada punto que arranca un servidor de OpenCode
      // se asegura de que el MCP del navegador conoce la implementación real.
      embeddedBrowserMcp.setApi(embeddedBrowser)
      const browserMcp = await embeddedBrowserMcp.configFor({ product: 'code', sandboxed: false, folder: null })
      // Shell en segundo plano (F8-B204): carpetas privadas, con los avisos de un proceso anterior apartados para retomarlos, y bloque `mcp`.
      // Sin Node incluido o sin el `.cjs`, el motor arranca igual sin `bgshell`.
      this.stopShellBgWake()
      const shellBg = prepareMainShellBg()
      // Herramienta `documentos` en Code: carpeta de salida = un proyecto abierto en Code (validada en cada llamada), nunca elegida por el token.
      // Si el MCP no arranca (`configFor` devuelve null), el motor arranca igual sin ella. Un arranque nuevo trae token nuevo: el viejo deja de valer.
      this.revokeDocumentsToken()
      const documents = await this.documentsBlock()
      const chatPhotos = await this.chatPhotosBlock()
      const video = await this.videoBlock()
      // Conectores en Code (F8-B203): reglas por servidor en la config inline. Se anota con qué huella arrancó.
      const permission = this.codeMcpPermission()
      const chatSubagents = this.chatSubagents()
      this.appliedInline = inlineKey(permission, chatSubagents, this.fallbackKey())

      // Usar la misma lectura para arrancar y cotejar la configuración. La marca de Chat solo
      // pertenece a la comparación y nunca se pasa al entorno del hijo.
      const flags = mainFlagsOf(settingsStore.get(), permissionDir(), hooksFile())
      const motorEnv = { ...flags }
      delete motorEnv['chat:subagents']
      if (motorEnv.LAZUNOX_PERMISSION_DIR) ensurePermissionDir(motorEnv.LAZUNOX_PERMISSION_DIR)
      const opencodeEnv = getOpencodeEnv()
      const childEnv = minimalEnv({
        ...opencodeEnv,
        // `rg` incluido al principio del PATH: el motor lo busca ahí y, si no lo halla, intenta bajarlo de internet (1.8.17).
        ...bundledRipgrepPathEnv(),
        ...appOpencodeConfigEnv(),
        ...motorEnv,
        // Contratos de lazunox.16 (permisos por capas y confianza obligatoria de carpetas): siempre encendidos, y DESPUÉS de todo lo demás.
        ...engineContractEnv(),
        OPENCODE_SERVER_USERNAME: username,
        OPENCODE_SERVER_PASSWORD: password,
        OPENCODE_CONFIG_CONTENT: JSON.stringify(
          buildInlineConfig({
            browserMcp,
            bgshellMcp: shellBg?.block ?? null,
            documentsMcp: documents,
            chatPhotosMcp: chatPhotos,
            videoMcp: video,
            videoRead:
              video && opencodeEnv.OPENCODE_CONFIG_DIR && opencodeEnv.XDG_DATA_HOME
                ? {
                    skillDirectory: join(opencodeEnv.OPENCODE_CONFIG_DIR, 'skills', 'video'),
                    toolOutputDirectory: join(opencodeEnv.XDG_DATA_HOME, 'opencode', 'tool-output'),
                    chatDirectory: this.options.chatDirectory
                  }
                : undefined,
            permission,
            chatSubagents,
            modelFallback: settingsStore.get().modelFallback,
            instructions: codeDocsInstructions()
          })
        )
      })
      Object.assign(childEnv, appRuntimePathEnv(childEnv))
      if (this.stopping) throw new Error(t('merr.engine.stoppedAtStart'))
      const child = spawn(exec.command, exec.args, {
        cwd: this.options.chatDirectory,
        env: childEnv,
        // Solo el supervisor recibe un pipe de vida. Su EOF cierra el Job completo incluso ante un cierre de Electron.
        stdio: [hosted ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        // Líder de su propio grupo POSIX: `killTree` mata también MCP/bash (AUDIT.md B3). En Windows
        // `detached` abriría una consola y el supervisor ya agrupa al motor y sus auxiliares.
        detached: process.platform !== 'win32',
        windowsHide: true
      })
      if (hosted) child.stdin?.on('error', (err) => this.log(`[host stdin] ${err.message}`))
      this.child = child
      this.engine = engine
      trackPid(child.pid, 'main')
      const spawnedAt = Date.now()
      child.stdout?.on('data', (d: Buffer) => this.log(d.toString()))
      child.stderr?.on('data', (d: Buffer) => this.log(d.toString()))
      child.on('error', (err) => this.log(`[spawn error] ${err.message}`))
      child.on('exit', (code, signal) => {
        untrackPid(child.pid)
        this.onExit(child, code, signal, spawnedAt)
      })

      let capabilities: string[] = []
      awaitingHealth = true
      const version = await waitForHealth(baseUrl, authorization, child, {
        label: 'opencode serve',
        timeoutMs: HEALTH_TIMEOUT_MS,
        intervalMs: HEALTH_INTERVAL_MS,
        onCapabilities: (list) => (capabilities = list)
      })
      awaitingHealth = false
      if (this.child !== child || this.stopping) throw new Error(t('merr.engine.stoppedAtStart'))

      // Sin caché del catálogo de modelos el motor lo baja al arrancar. Uno anterior se queda con su lista de respaldo si se la piden antes
      // (`catalog-wait.ts`): nadie la consulta hasta que `ready` se emite, así que se espera aquí (con tope). El que lo adopta al llegar
      // no se espera: sin red solo retrasaría el arranque.
      // Con el binario de OPENCODE_BIN o el incluido de pruebas no hay catálogo que esperar (cuenta el motor elegido, no la variable).
      if (!adoptsLateCatalog(engine, capabilities) && !skipsCatalogWait(engine)) {
        const catalog = await waitForCatalog(catalogFile(childEnv))
        if (catalog !== 'present') console.log(`[Lazunox Motor] catálogo de modelos: ${catalog}`)
      }
      if (this.child !== child || this.stopping) throw new Error(t('merr.engine.stoppedAtStart'))

      // Confianza obligatoria (lazunox.16): la lista de carpetas confiables del motor es de memoria y nace vacía. ANTES de decir «listo» (nadie
      // le pide nada hasta entonces) se vuelven a declarar la carpeta del Chat y las que la app ya tenía como confiables.
      const notDeclared = await engineTrust.declareAll({ baseUrl, authorization }, [this.options.chatDirectory])
      if (notDeclared.length) console.warn(`[Lazunox Motor] confianza: no se pudo declarar ${notDeclared.length} carpeta(s) al arrancar`)
      if (this.child !== child || this.stopping) throw new Error(t('merr.engine.stoppedAtStart'))

      const connection: OpencodeConnection = {
        baseUrl,
        authorization,
        username,
        chatDirectory: this.options.chatDirectory,
        version
      }
      this.appliedFlags = flags
      this.connection = connection
      console.log(
        `[Lazunox Motor] listo en ${baseUrl} (v${version ?? '?'}, ${engine.source}) pid=${child.pid}${launch.disclaimed ? ' (TCC desvinculado)' : ''}`
      )
      this.setStatus({ state: 'ready', error: undefined, version })
      if (shellBg) {
        this.startShellBgWake(shellBg.eventsFile, connection)
        this.shellBgEventsFile = shellBg.eventsFile
      }
      this.emit('connection', connection)
      return connection
    } catch (err) {
      if (this.stopping) {
        this.revokeDocumentsToken()
        throw err
      }
      const message = err instanceof Error ? err.message : String(err)
      const tail = this.logRing.tail(5).trim()
      const error = tail ? `${message}\n${tail}` : message
      console.error('[Lazunox Motor] fallo al arrancar:', error)
      const child = this.child
      if (child) {
        // También al vencer el arranque hay que confirmar la salida antes de permitir otro motor.
        await this.closeCurrent()
        if (this.stopping) throw err
      }
      this.revokeDocumentsToken()
      // Si aún vivía al vencer la salud, la limpieza anterior no genera una caída en onExit.
      // Aplica la misma espera y el mismo límite, también en el primer arranque y tras un reinicio manual.
      if (awaitingHealth && child?.pid) this.scheduleRestart(message)
      else if (!this.recovery && this.status.state !== 'error') this.setStatus({ state: 'error', error })
      throw new Error(error)
    }
  }

  /** Vigila los avisos de `bgshell` de ESTE proceso y despierta a la sesión raíz dueña del trabajo (`shell-bg-wake.ts`). */
  private startShellBgWake(eventsFile: string, conn: OpencodeConnection): void {
    this.stopShellBgWake()
    const wake = new ShellBgWake({
      eventsFile,
      heldFile: `${eventsFile}.detenidos`,
      engine: createSdkWakeEngine(conn),
      onError: (err) => console.warn('[Lazunox Motor] bgshell: aviso de fin no entregado:', err instanceof Error ? err.message : err)
    })
    wake.start()
    this.shellBgWake = wake
  }

  /** Bloque `mcp.documentos` del sidecar (y guarda su token para revocarlo); `null` si no arranca: el motor sigue sin la herramienta. */
  private async documentsBlock(): Promise<Record<string, unknown> | null> {
    try {
      const { documentsMcp } = await import('../documents')
      const { activeDocumentSession } = await import('../documents/mcp-server')
      this.documentsApi = documentsMcp
      const block = await documentsMcp.configFor({
        folder: CODE_BINDING_FOLDER,
        code: { roots: () => openCodeFolders() },
        session: async (root) => (this.connection ? activeDocumentSession(this.connection, root) : null)
      })
      this.documentsToken = bearerOf(block)
      return block
    } catch (err) {
      console.warn('[Lazunox Motor] documentos no disponible:', err instanceof Error ? err.message : err)
      return null
    }
  }

  private async chatPhotosBlock(): Promise<Record<string, unknown> | null> {
    try {
      const { chatPhotosMcp } = await import('../documents')
      const { activeChatPhotoSession } = await import('../documents/chat-photos')
      this.chatPhotosApi = chatPhotosMcp
      const block = await chatPhotosMcp.configFor({
        folder: '<chat-fotos>',
        activeSession: async () => (this.connection ? activeChatPhotoSession(this.connection, this.options.chatDirectory) : null)
      })
      this.chatPhotosToken = bearerOf(block)
      return block
    } catch (err) {
      console.warn('[Lazunox Motor] fotos de Chat no disponibles:', err instanceof Error ? err.message : err)
      return null
    }
  }

  private async videoBlock(): Promise<Record<string, unknown> | null> {
    try {
      const { videoMcpServer } = await import('../video')
      const { activeChatPhotoSession } = await import('../documents/chat-photos')
      const { activeDocumentSession } = await import('../documents/mcp-server')
      const { videoRequest, videoAttachment } = await import('../video/request')
      this.videoApi = videoMcpServer()
      const block = await videoMcpServer().configFor({
        folder: '<video-sidecar>',
        media: async (session, origin, kind) =>
          this.connection ? videoAttachment(this.connection, this.options.chatDirectory, session, origin, kind) : null,
        request: async (root, session, chat) =>
          this.connection ? videoRequest(this.connection, chat ? this.options.chatDirectory : root, session) : null,
        code: { roots: () => openCodeFolders() },
        session: async (root) => (this.connection ? activeDocumentSession(this.connection, root) : null),
        chat: {
          directory: this.options.chatDirectory,
          activeSession: async () => (this.connection ? activeChatPhotoSession(this.connection, this.options.chatDirectory) : null)
        }
      })
      this.videoToken = bearerOf(block)
      return block
    } catch (error) {
      console.warn('[Lazunox Motor] video no disponible:', error instanceof Error ? error.message : error)
      return null
    }
  }

  private revokeDocumentsToken(): void {
    if (this.videoToken) this.videoApi?.revokeToken(this.videoToken)
    this.videoToken = null
    if (this.chatPhotosToken) this.chatPhotosApi?.revokeToken(this.chatPhotosToken)
    this.chatPhotosToken = null
    if (this.documentsToken) this.documentsApi?.revokeToken(this.documentsToken)
    this.documentsToken = null
  }

  private stopShellBgWake(): void {
    this.shellBgWake?.stop()
    this.shellBgWake = null
    this.shellBgEventsFile = null
  }

  private onExit(child: ChildProcess, code: number | null, signal: NodeJS.Signals | null, spawnedAt: number): void {
    const cause = this.stopping ? 'stop' : this.child !== child ? 'replaced' : this.closing ? 'cleanup' : 'unexpected'
    console.log(`[Lazunox Motor] proceso terminó code=${code} signal=${signal} cause=${cause} uptimeMs=${Date.now() - spawnedAt}`)
    if (this.child !== child) return // ya reemplazado o detenido intencionalmente
    this.stopShellBgWake()
    this.revokeDocumentsToken()
    this.child = null
    this.connection = null
    if (this.stopping || this.closing) return
    if (Date.now() - spawnedAt > STABLE_AFTER_MS) this.consecutiveFailures = 0
    this.scheduleRestart(t('merr.engine.closed', { code: String(code) }))
  }

  private scheduleRestart(reason: string): void {
    // El mismo fallo puede llegar por exit y por la promesa de arranque rechazada.
    if (this.stopping || this.recovery) return
    this.consecutiveFailures++
    if (this.consecutiveFailures > MAX_RESTARTS) {
      this.setStatus({
        state: 'error',
        error: t('merr.engine.failedRepeatedly', { max: MAX_RESTARTS, reason })
      })
      return
    }
    const failures = this.consecutiveFailures
    const delay = Math.min(1000 * 2 ** (failures - 1), 15_000)
    const version = this.stopVersion
    const previous = this.startPromise
    const controller = new AbortController()
    const promise = sleepAbortable(delay, controller.signal).then(async () => {
      // Una preparación anterior aún puede estar esperando al catálogo. Parar cancela también esa espera.
      if (previous && !controller.signal.aborted) {
        await new Promise<void>((resolve) => {
          const finish = (): void => {
            controller.signal.removeEventListener('abort', finish)
            resolve()
          }
          controller.signal.addEventListener('abort', finish, { once: true })
          void previous.then(finish, finish)
        })
      }
      if (controller.signal.aborted || version !== this.stopVersion) throw new Error(t('merr.engine.stoppedAtStart'))
      this.recovery = null
      this.status = { ...this.status, restarts: this.status.restarts + 1 }
      return this.start()
    })
    this.recovery = { controller, promise }
    void promise.catch((err: unknown) => {
      if (version !== this.stopVersion || failures !== this.consecutiveFailures) return
      this.scheduleRestart(err instanceof Error ? err.message.split('\n')[0] : String(err))
    })
    this.setStatus({ state: 'starting', error: t('merr.engine.retrying', { reason }) })
  }

  private setStatus(patch: Partial<ServerStatus>): void {
    if (patch.state === 'error' && patch.error)
      recordProblem({ source: 'engine', message: patch.error, detail: { reinicios: this.status.restarts } })
    this.status = { ...this.status, ...patch }
    this.emit('status', this.status)
  }

  private log(chunk: string): void {
    if (process.env.OPENCODE_SIDECAR_LOG) process.stdout.write(`[Lazunox Motor] ${chunk}`)
    this.logRing.push(chunk)
  }
}

/** Proyectos abiertos en Code (`recentFolders`): las únicas carpetas donde `documentos_crear` puede escribir. Nunca lanza. */
function openCodeFolders(): string[] {
  try {
    return [...settingsStore.get().recentFolders]
  } catch {
    return []
  }
}

/** Huella de la parte de la config inline que depende de Ajustes y conectores (permisos de conectores y subagentes del Chat). */
function inlineKey(permission: Record<string, unknown>, chatSubagents: boolean, fallback: string): string {
  return `${chatSubagents ? 'chat-task' : 'no-chat-task'}|${permissionFingerprint(permission)}|${fallback}`
}

/**
 * `bgshell` del sidecar principal (F8-B204): `userData/shell-bg/code` (una carpeta por motor), preparada ANTES de cada arranque (0700,
 * avisos anteriores apartados) y su bloque `mcp`. El MCP se lanza con el Node incluido de la app y, en macOS/Linux, con `MCP_ENV_WRAPPER` (no
 * hereda la contraseña del motor ni la config inline). `null` si no se puede ofrecer o algo falla: el motor arranca igual sin él.
 */
function prepareMainShellBg(): { block: Record<string, unknown>; eventsFile: string } | null {
  try {
    const nodePath = runtimesService().bins().node
    const scriptPath = bundledShellBgPath()
    if (!nodePath || !scriptPath) return null
    const paths = shellBgPaths(join(app.getPath('userData'), 'shell-bg', 'code'))
    prepareShellBgDirs(paths)
    const block = shellBgMcpConfig({
      nodePath,
      scriptPath,
      baseDir: paths.baseDir,
      eventsFile: paths.eventsFile,
      ...(process.platform === 'win32' ? {} : { commandPrefix: MCP_ENV_WRAPPER })
    })
    return block ? { block, eventsFile: paths.eventsFile } : null
  } catch (err) {
    console.warn('[Lazunox Motor] bgshell no disponible:', err instanceof Error ? err.message : err)
    return null
  }
}

/**
 * ¿Adopta el catálogo de modelos aunque llegue después de pedirle la lista? El motor no declara esa capacidad por separado: el primero
 * publicado que declara `aviso-turno` ya lo hace, y los anteriores no declaran ninguna. Solo se confía en el incluido: uno elegido a mano
 * puede ser una compilación intermedia. Ante la duda, se espera.
 */
function adoptsLateCatalog(engine: ResolvedOpencode, capabilities: readonly string[]): boolean {
  return engine.source === 'bundled' && capabilities.includes('aviso-turno')
}

/** ¿Se eligió de verdad el binario de `OPENCODE_BIN` o el incluido de pruebas (`LAZUNOX_TEST_BUNDLED_DIR`, nunca en la app empaquetada)? */
function skipsCatalogWait(engine: ResolvedOpencode): boolean {
  if (engine.source === 'env') return true
  return engine.source === 'bundled' && !appIsPackaged() && Boolean(process.env[TEST_BUNDLED_ENV])
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Ruta del asistente, cadena vacía si no eligió ninguna (el incluido o, si falta, el del PATH) o null para usar solo el incluido. */
function configuredBinary(): string | null {
  try {
    const settings = settingsStore.get()
    return settings.preferBundledEngine ? null : settings.opencodeBin
  } catch {
    return ''
  }
}

/** Variable SOLO para tests (se ignora en la app empaquetada): directorio que hace de `Resources/opencode`. */
const TEST_BUNDLED_ENV = 'LAZUNOX_TEST_BUNDLED_DIR'

function appDataDir(): string | null {
  try {
    return motorHomeDir(app.getPath('appData'), process.argv, app.getPath('userData'))
  } catch {
    return null
  }
}

function appIsPackaged(): boolean {
  try {
    return app.isPackaged === true
  } catch {
    return false
  }
}

/** Nombre del binario embebido según la plataforma. */
export function bundledBinaryName(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'opencode.exe' : 'opencode'
}

export interface BundledOptions {
  /** Plataforma (solo tests). */
  platform?: NodeJS.Platform
  isPackaged?: boolean
  resourcesPath?: string
  /** Valor de `LAZUNOX_TEST_BUNDLED_DIR` (por defecto, el de `process.env`). */
  testDir?: string
  /** Carpeta que contiene `Lazunox Motor/` (solo macOS): dónde mira la copia externa de «Lazunox Motor.app». Por defecto `motorHomeDir(...)`. */
  appDataPath?: string
}

/**
 * OpenCode incluido en la app: `<Resources>/opencode/Lazunox Motor.app/Contents/MacOS/opencode` en macOS (con respaldo a
 * `<Resources>/opencode/opencode`) y `<Resources>/opencode/opencode.exe` en Windows, solo si la app está empaquetada y
 * el archivo existe y es ejecutable. En desarrollo es null (el repo vive en ~/Documents y un binario
 * bajo `resources/` fallaría por TCC): allí se usa el CLI del usuario u `OPENCODE_BIN`. Para tests,
 * `LAZUNOX_TEST_BUNDLED_DIR` (honrada ÚNICAMENTE si `!isPackaged`) apunta a un directorio que
 * hace de `Resources/opencode`.
 */
export function bundledOpencodePath(o: BundledOptions = {}): string | null {
  const packaged = o.isPackaged ?? appIsPackaged()
  let candidate: string | null = null
  if (packaged) {
    const res = o.resourcesPath ?? process.resourcesPath
    if (res) {
      candidate = join(res, 'opencode', bundledBinaryName(o.platform))
      // macOS: el motor es el ejecutable de la mini-app «Lazunox Motor» (identidad propia ante TCC: el aviso la nombra y se puede
      // restablecer por id). Orden: la copia EXTERNA vigente (única que TCC evalúa como el motor; la deja `installMotorApp` al arrancar),
      // luego la maestra anidada en la app (funciona, pero TCC la evalúa a nombre de Lazunox) y, si falta (paquete viejo o a medias), el
      // binario suelto de siempre.
      if ((o.platform ?? process.platform) === 'darwin') {
        const appData = o.appDataPath ?? appDataDir()
        const paths = appData ? motorPaths(res, appData) : null
        const nested = join(res, 'opencode', MOTOR_APP_NAME, 'Contents', 'MacOS', 'opencode')
        if (paths && installedMotorCurrent(paths)) candidate = paths.exe
        else if (existsSync(nested) && isExecutable(nested)) candidate = nested
      }
    }
  } else {
    const dir = o.testDir ?? process.env[TEST_BUNDLED_ENV]
    if (dir) {
      candidate = join(dir, bundledBinaryName(o.platform))
      // Solo pruebas, solo Windows: el falso es un `.mjs` (se lanza con node: `test-launcher.ts`), no un `.exe`.
      const mjs = join(dir, 'opencode.mjs')
      if ((o.platform ?? process.platform) === 'win32' && !existsSync(candidate) && existsSync(mjs)) candidate = mjs
    }
  }
  return candidate && existsSync(candidate) && isExecutable(candidate) ? candidate : null
}

/** CLI del usuario: PATH y carpetas habituales. */
function findCliBinary(): string | null {
  const name = bundledBinaryName()
  const dirs = [EXTRA_PATH_DIRS[0], ...(process.env.PATH ?? '').split(delimiter), ...EXTRA_PATH_DIRS.slice(1)]
  for (const dir of dirs) {
    if (!dir) continue
    const candidate = join(dir, name)
    if (existsSync(candidate) && isExecutable(candidate)) return candidate
  }
  return null
}

/** Motor que toca usar: `OPENCODE_BIN` → `settings.opencodeBin` → embebido → CLI del usuario (`pickOpencode`). */
export function resolveOpencode(
  configured: string | null = configuredBinary(),
  bundled: string | null = bundledOpencodePath()
): ResolvedOpencode | null {
  return pickOpencode({
    env: process.env.OPENCODE_BIN,
    configured: configured ?? undefined,
    findCli: () => (configured === null ? null : findCliBinary()),
    bundled,
    isExecutable
  })
}

/** `resolveOpencode` con la firma async que ya usan Tareas (zona intocable), el diagnóstico inicial y los IPC. */
export async function resolveOpencodeAsync(configured: string | null = configuredBinary()): Promise<ResolvedOpencode | null> {
  return resolveOpencode(configured)
}

/** Ruta del binario según `resolveOpencode` (firma histórica). */
export function findOpencodeBinary(configured: string | null = configuredBinary()): string | null {
  return resolveOpencode(configured)?.path ?? null
}
