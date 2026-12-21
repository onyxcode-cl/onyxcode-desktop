/**
 * Backend macOS del MCP de Control del PC (helper Swift `cu-helper`, `screencapture` + ScreenCaptureKit, `sips`, Spotlight).
 * Contratos de comandos, argumentos y mensajes en `mcp-server.equivalence.test.ts` y `mcp-platform-darwin.test.ts`.
 *
 * Solo builtins de Node (es parte del bundle `computer-mcp`).
 */
import { execFile as nodeExecFile, type ChildProcess } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type {
  AppRef,
  CaptureRequest,
  HelperResult,
  PlatformBackend,
  PlatformHost,
  Rect,
  Screen,
  WindowLocation,
  WindowShotResult,
  ZoomWindowRequest,
  ZoomWindowResult
} from './mcp-platform'
import { computeCoverage, locateTarget, type CoverageResult, type StackWindow } from './window-probe'

/** Dependencias sustituibles en pruebas (por defecto, las reales de Node). */
export interface DarwinDeps {
  execFile: typeof nodeExecFile
  existsSync: (p: string) => boolean
  readdirSync: (p: string) => string[]
  statSync: (p: string) => { isDirectory(): boolean }
  /** Sin seguir enlaces simbólicos (lo usa el zoom para comprobar que la entrada es un archivo regular). */
  lstatSync: (p: string) => { isFile(): boolean; isSymbolicLink(): boolean; size: number }
  homedir: () => string
}

const REAL_DEPS: DarwinDeps = {
  execFile: nodeExecFile,
  existsSync,
  readdirSync: (p) => readdirSync(p),
  statSync,
  lstatSync,
  homedir
}

/** Mensaje legible para los códigos de salida nuevos del helper (B.1 del plan Lote C). */
function axExitMessage(code: number): string | null {
  switch (code) {
    case 2:
      return 'Falta el permiso de Accesibilidad para Lazunox (aparece como Lazunox en Ajustes del Sistema).'
    case 6:
      return 'Reconocimiento de voz no autorizado.'
    case 7:
      return 'Esa app no está en ejecución.'
    case 8:
      return 'El elemento cambió (el rol o el título esperados no coinciden): vuelve a pedir app_tree/app_find y usa la referencia (ref) actual.'
    case 9:
      return 'Ese campo es seguro (contraseña u otra entrada protegida): el agente nunca escribe ahí.'
    case 10:
      return 'Ese valor no se puede editar.'
    case 11:
      return 'Esa acción no está permitida.'
    case 12:
      return 'Recurso no disponible.'
    default:
      return null
  }
}

/** Origen aislado: si no se puede tapar lo no concedido, NO hay captura (fallar cerrado; jamás la pantalla completa). */
const ISOLATED_MASK_FAIL_MSG =
  'No se pudo ocultar las apps sin acceso en la captura, así que por seguridad no se devuelve la pantalla. Reintenta en un momento o avisa al usuario.'

/**
 * Herramientas del sistema de macOS. En macOS son las rutas absolutas del sistema, con UNA excepción solo de pruebas: `COMPUTER_TEST_SCREENCAPTURE`
 * (ver abajo). Fuera de macOS este módulo no se usa en producción; ahí (solo pruebas en Linux) `COMPUTER_TEST_BIN_DIR` apunta a una carpeta con
 * `screencapture` y `sips` falsos.
 */
const sysTool = (abs: string): string =>
  process.platform !== 'darwin' && process.env.COMPUTER_TEST_BIN_DIR ? join(process.env.COMPUTER_TEST_BIN_DIR, basename(abs)) : abs
/**
 * Solo pruebas: `COMPUTER_TEST_SCREENCAPTURE` (el kit de pruebas solo la define en macOS) sustituye ÚNICAMENTE a `screencapture` (un script que copia un PNG de prueba), para que
 * las pruebas del MCP no dependan del permiso de Grabación de pantalla del proceso que las lanza ni fotografíen la pantalla real. `main`
 * (`mcpEnv` en service.ts) arma el entorno del MCP con una lista cerrada y NUNCA reenvía esta variable (lo vigila una prueba en
 * service-bridge-round2.test.ts); sin ella es siempre la ruta del sistema. `sips` sigue siendo el real.
 */
const SCREENCAPTURE = process.env.COMPUTER_TEST_SCREENCAPTURE || sysTool('/usr/sbin/screencapture')
const SIPS = sysTool('/usr/bin/sips')

const BUNDLE_ID_RE = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$/

/** Minúsculas y sin acentos, para comparar nombres ("Música" ≈ "musica"). */
const fold = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()

/** Valor entre comillas simples para un predicado de Spotlight (escapa \ y '). */
const mdQuote = (s: string): string => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

interface AppEntry {
  path: string
  /** Nombres con los que se puede pedir: el localizado ("Música") y el del archivo ("Music"). */
  names: string[]
}

export function createDarwinBackend(host: PlatformHost, overrides: Partial<DarwinDeps> = {}): PlatformBackend {
  const deps: DarwinDeps = { ...REAL_DEPS, ...overrides }
  const { config: cfg, log } = host
  const HELPER = cfg.helper
  const MAX_LONG = cfg.maxLong
  const APP_DIRS = [
    '/Applications',
    '/Applications/Utilities',
    '/System/Applications',
    '/System/Applications/Utilities',
    join(deps.homedir(), 'Applications')
  ]

  // ───────────────────────────── helper nativo ─────────────────────────────

  /** Procesos del helper en vuelo (para matarlos si se pulsa Detener a mitad de una acción). */
  const children = new Set<ChildProcess>()
  let captureGeneration = 0

  /** SIGTERM (el helper suelta el botón del ratón si lo tenía pulsado) y SIGKILL a los 300 ms. */
  function killChildren(): void {
    captureGeneration++
    for (const c of children) {
      c.kill('SIGTERM')
      setTimeout(() => c.exitCode === null && c.signalCode === null && c.kill('SIGKILL'), 300).unref()
    }
  }

  function run(cmd: string, args: string[], timeout = 15_000, killSignal: NodeJS.Signals = 'SIGTERM'): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = deps.execFile(cmd, args, { timeout, killSignal, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        children.delete(child)
        if (err) reject(new Error((stderr || err.message).toString().trim()))
        else resolve(stdout.toString())
      })
      children.add(child)
    })
  }

  async function helper(...args: string[]): Promise<string> {
    if (!HELPER || !deps.existsSync(HELPER)) throw new Error(`Helper nativo no encontrado (${HELPER || 'CU_HELPER vacío'})`)
    const flags: string[] = []
    if (cfg.instant) flags.push('--instant')
    if (cfg.typeDelay && Number.isFinite(Number(cfg.typeDelay))) flags.push('--char-delay', String(Number(cfg.typeDelay)))
    return run(HELPER, [...flags, ...args], 30_000)
  }

  /** `cu-keys` vive junto a `cu-helper` (binario aparte: recompilar `cu-helper` cambiaría su firma y macOS olvidaría los permisos). */
  const KEYS_BIN = HELPER ? join(dirname(HELPER), 'cu-keys') : ''

  function keysTool(args: string[], stdin?: string): Promise<string> {
    if (!KEYS_BIN || !deps.existsSync(KEYS_BIN))
      return Promise.reject(new Error(`Herramienta de teclado remoto no encontrada (${KEYS_BIN || 'CU_HELPER vacío'})`))
    return new Promise((resolve, reject) => {
      const child = deps.execFile(KEYS_BIN, args, { timeout: 60_000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
        children.delete(child)
        if (err) reject(new Error((stderr || err.message).toString().trim()))
        else resolve(stdout.toString())
      })
      children.add(child)
      if (stdin !== undefined) child.stdin?.end(stdin, 'utf8')
    })
  }

  /** Ejecuta un comando del sistema con `stdin` (para `pbcopy`). */
  function runWithStdin(cmd: string, args: string[], stdin: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = deps.execFile(cmd, args, { timeout: 10_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        children.delete(child)
        if (err) reject(new Error((stderr || err.message).toString().trim()))
        else resolve(stdout.toString())
      })
      children.add(child)
      child.stdin?.end(stdin, 'utf8')
    })
  }

  /**
   * Pega `text` por el portapapeles. Los clientes remotos (Windows App, AnyDesk…) sincronizan el portapapeles del Mac con RETRASO (sondeo
   * de ~1 s): si se pega o se restaura enseguida, el equipo remoto recibe el texto ANTERIOR. Por eso: se espera `SYNC_MS` tras copiar, se
   * pega, y la restauración del texto previo ocurre más tarde y SOLO si el portapapeles sigue siendo el nuestro (no pisa un pegado posterior).
   * Si no había texto (una imagen, por ejemplo) no se toca al final: vaciarlo la destruiría.
   */
  const PASTE_SYNC_MS = 1000
  const PASTE_RESTORE_MS = 4000
  async function pasteText(text: string, combo: string, beforePress?: () => Promise<void>): Promise<{ restored: boolean }> {
    const before = await run('/usr/bin/pbpaste', [], 5_000).catch(() => '')
    await runWithStdin('/usr/bin/pbcopy', [], text)
    await new Promise((r) => setTimeout(r, PASTE_SYNC_MS))
    // Origen aislado: tras la espera de sincronía (el foco pudo cambiar) se vuelve a comprobar la app; si lanza, no se pega.
    if (beforePress) {
      try {
        await beforePress()
      } catch (err) {
        // El portapapeles quedó con el texto del agente: se restaura antes de rechazar.
        if (before && before !== text) await runWithStdin('/usr/bin/pbcopy', [], before).catch(() => undefined)
        throw err
      }
    }
    await keysTool(['key', combo])
    if (before && before !== text) {
      const t = setTimeout(() => {
        void run('/usr/bin/pbpaste', [], 5_000)
          .then((now) => (now === text ? runWithStdin('/usr/bin/pbcopy', [], before) : undefined))
          .catch(() => undefined)
      }, PASTE_RESTORE_MS)
      t.unref?.()
    }
    return { restored: before.length > 0 && before !== text }
  }

  /** Como `helper()`, pero devuelve también el código de salida (para los mensajes de `axExitMessage`). */
  function helperExit(...args: string[]): Promise<HelperResult> {
    if (!HELPER || !deps.existsSync(HELPER))
      return Promise.reject(new Error(`Helper nativo no encontrado (${HELPER || 'CU_HELPER vacío'})`))
    const flags: string[] = []
    if (cfg.instant) flags.push('--instant')
    if (cfg.typeDelay && Number.isFinite(Number(cfg.typeDelay))) flags.push('--char-delay', String(Number(cfg.typeDelay)))
    return new Promise((resolve, reject) => {
      const child = deps.execFile(HELPER, [...flags, ...args], { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        children.delete(child)
        const code = err && typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code as number) : err ? -1 : 0
        if (code < 0) {
          reject(new Error((stderr || err?.message || '').toString().trim()))
          return
        }
        resolve({ stdout: stdout.toString(), code })
      })
      children.add(child)
    })
  }

  // ───────────────────────────── resolver el nombre de una app ─────────────────────────────
  //
  // `request_access` recibe nombres en lenguaje natural ("Discord", "discord", "Música", o incluso un bundle
  // id). El helper nativo solo conoce las apps EN EJECUCIÓN (y su respaldo con Spotlight falla: filtra por
  // `kMDItemKind == 'Application'`, que en un macOS en español vale "Aplicación", y `==[cd]` no coincide).
  // Aquí se completa, sin recompilar el helper (recompilarlo cambia su firma y macOS olvidaría los permisos
  // TCC): 1) helper (apps abiertas) → 2) bundle id → 3) Spotlight por tipo de contenido (independiente del
  // idioma) → 4) recorrido de las carpetas de aplicaciones. Así también se encuentran apps CERRADAS.

  /** Rutas `.app` que devuelve una consulta de Spotlight (vacío si Spotlight no responde). */
  async function spotlightPaths(query: string): Promise<string[]> {
    try {
      const out = await run('/usr/bin/mdfind', [query], 8_000)
      return out
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.endsWith('.app'))
    } catch {
      return []
    }
  }

  /** Todas las apps que Spotlight conoce, con su nombre localizado (una sola consulta, ~30 ms). */
  async function spotlightApps(): Promise<AppEntry[]> {
    try {
      const out = await run(
        '/usr/bin/mdfind',
        ['-attr', 'kMDItemDisplayName', "kMDItemContentType == 'com.apple.application-bundle'"],
        8_000
      )
      const entries: AppEntry[] = []
      for (const line of out.split('\n')) {
        const m = /^(.+?\.app)\s+kMDItemDisplayName = (.+)$/.exec(line.trim())
        if (m) entries.push({ path: m[1], names: [m[2].trim(), basename(m[1], '.app')] })
      }
      return entries
    } catch {
      return []
    }
  }

  /** Apps instaladas en las carpetas habituales (un nivel de subcarpetas incluido). */
  function scanAppDirs(): AppEntry[] {
    const found: AppEntry[] = []
    const add = (full: string): void => void found.push({ path: full, names: [basename(full, '.app')] })
    for (const dir of APP_DIRS) {
      let entries: string[] = []
      try {
        entries = deps.readdirSync(dir)
      } catch {
        continue
      }
      for (const e of entries) {
        const full = join(dir, e)
        if (e.endsWith('.app')) add(full)
        else if (!e.startsWith('.')) {
          try {
            if (deps.statSync(full).isDirectory()) {
              for (const inner of deps.readdirSync(full)) if (inner.endsWith('.app')) add(join(full, inner))
            }
          } catch {
            // sin permiso o no es carpeta
          }
        }
      }
    }
    return found
  }

  /** Elige la app cuyo nombre coincide: exacto, luego "empieza por", luego "contiene". Prefiere las carpetas habituales. */
  function pickByName(entries: AppEntry[], name: string): string | null {
    const want = fold(name.replace(/\.app$/i, ''))
    if (want.length < 2) return null
    const rank = (p: string): number => (APP_DIRS.some((d) => p.startsWith(`${d}/`)) ? 0 : 1)
    const sorted = [...entries].sort((a, b) => rank(a.path) - rank(b.path))
    const names = (e: AppEntry): string[] => e.names.map(fold)
    return (
      sorted.find((e) => names(e).includes(want))?.path ??
      sorted.find((e) => names(e).some((n) => n.startsWith(want)))?.path ??
      sorted.find((e) => names(e).some((n) => n.includes(want)))?.path ??
      null
    )
  }

  /** Bundle id de un `.app` leyendo su Info.plist. */
  async function appRefFromPath(appPath: string): Promise<AppRef | null> {
    try {
      const id = (
        await run('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', join(appPath, 'Contents', 'Info.plist')], 5_000)
      ).trim()
      return id ? { bundleId: id, name: basename(appPath, '.app') } : null
    } catch {
      return null
    }
  }

  async function resolveApp(name: string): Promise<AppRef & { found: boolean }> {
    const query = name.trim()
    const notFound = { bundleId: '', name: query || name, found: false }
    if (!query) return notFound

    // 1) Apps en ejecución (nombre exacto o parcial), vía el helper nativo.
    try {
      const j = JSON.parse(await helper('resolve-app', query)) as { name?: string; bundleId?: string; found?: boolean }
      if (j.found && j.bundleId) return { bundleId: j.bundleId, name: j.name || query, found: true }
    } catch (err) {
      log('resolve-app:', err instanceof Error ? err.message : err)
    }

    // 2) Bundle id explícito ("com.hnc.Discord").
    if (BUNDLE_ID_RE.test(query)) {
      const [path] = await spotlightPaths(`kMDItemCFBundleIdentifier == ${mdQuote(query)}`)
      const byId = path ? await appRefFromPath(path) : null
      if (byId) return { ...byId, found: true }
    }

    // 3) Spotlight (nombre localizado, sin distinguir mayúsculas ni tildes) y, si no responde,
    // 4) recorrido directo de las carpetas de aplicaciones.
    const path = pickByName(await spotlightApps(), query) ?? pickByName(scanAppDirs(), query)
    const ref = path ? await appRefFromPath(path) : null
    return ref ? { ...ref, found: true } : notFound
  }

  // ───────────────────────────── capturas ─────────────────────────────

  /**
   * Apps relevantes para la tarea ACTUAL de esa sesión (F8-B149), o `null` si no se pudo saber
   * (sin sesión — respaldo legado global, o el canal lateral falló). `null` hace que
   * `nonGrantedBundleIds` vuelva al criterio viejo ("cualquier concesión de siempre").
   */
  async function currentTaskApps(session?: string): Promise<Set<string> | null> {
    if (!session) return null
    try {
      const j = (await host.sideGet(`/task-apps?session=${encodeURIComponent(session)}`)) as { apps?: string[] }
      return new Set(Array.isArray(j.apps) ? j.apps : [])
    } catch {
      return null
    }
  }

  /**
   * Bundle ids de apps con ventana visible que NO quedan visibles: se excluyen de la captura
   * (ScreenCaptureKit las quita del compositor; el modelo nunca las ve). Best-effort: sin canal
   * lateral o si el helper falla, no excluye nada (mejor que romper la captura).
   *
   * Con sesión conocida, "visible" = app de la TAREA ACTUAL (`taskApps`) — no cualquier concesión
   * de siempre: antes, una app concedida en una tarea de hace semanas (p.ej. Discord) quedaba
   * visible SIEMPRE, aunque la tarea de ahora no tuviera nada que ver con ella. Sin sesión (respaldo
   * legado), se mantiene el criterio viejo porque no hay "tarea actual" que consultar.
   */
  async function nonGrantedBundleIds(session?: string, isolated = false): Promise<string[]> {
    // Origen aislado: FALLA CERRADO (sin canal lateral o con un error aquí no hay captura, no la pantalla completa con Lazunox dentro).
    if (!cfg.eventsUrl) {
      if (isolated) throw new Error(ISOLATED_MASK_FAIL_MSG)
      return []
    }
    try {
      const apps = JSON.parse(await helper('running-apps')) as Array<{ bundleId?: string; name?: string }>
      const taskApps = await currentTaskApps(session)
      const results = await Promise.all(
        apps
          .filter((a) => !!a.bundleId)
          .map(async (a) => {
            // ScreenCaptureKit deja ver lo que hay debajo del chat sin ocultárselo a la persona.
            if (cfg.isControlWindow?.(a.bundleId!)) return a.bundleId!
            if (cfg.neverExclude.has(a.bundleId!) && !(isolated && cfg.isolatedMask?.has(a.bundleId!))) return null
            if (taskApps) return taskApps.has(a.bundleId!) ? null : a.bundleId!
            const tier = await host.tierOf({ bundleId: a.bundleId!, name: a.name || a.bundleId! }, session).catch(() => null)
            return tier === null ? a.bundleId! : null
          })
      )
      return results.filter((b): b is string => !!b)
    } catch (err) {
      log('nonGrantedBundleIds:', err instanceof Error ? err.message : err)
      if (isolated) throw new Error(ISOLATED_MASK_FAIL_MSG)
      return []
    }
  }

  // Un monitor desconectado y un permiso ausente pueden producir el mismo error de screencapture.
  // Solo al fallar, consulta el permiso efectivo del helper sin abrir diálogos ni enviar stderr al modelo.
  async function captureFailure(): Promise<Error> {
    const message = 'No se pudo capturar la pantalla.'
    try {
      if (HELPER && deps.existsSync(HELPER)) {
        const status = JSON.parse(await run(HELPER, ['permissions'], 1500, 'SIGKILL'))
        if (status?.screenRecording === false) {
          return new Error(`${message} macOS no concede Grabación de pantalla a Lazunox. Revisa el permiso en Ajustes del Sistema.`)
        }
        if (status?.screenRecording === true) {
          return new Error(`${message} El permiso está activo. Comprueba que el monitor esté conectado y la sesión desbloqueada.`)
        }
      }
    } catch {
      // Un error del diagnóstico no demuestra que falte un permiso.
    }
    return new Error(`${message} No se pudo verificar el permiso de Grabación de pantalla. Revisa el diagnóstico de Lazunox.`)
  }

  async function captureScreen(req: CaptureRequest): Promise<{ width: number; height: number }> {
    const generation = captureGeneration
    // Si Detener interrumpe un proceso, jamás iniciar otro como respaldo o diagnóstico de esa captura.
    const checkActive = (): void => {
      if (generation !== captureGeneration) throw new Error('Captura detenida.')
    }
    const { raw, out, session, screen, isolated } = req
    // F8-B150: si la app en primer plano está en OTRA pantalla, `screen` la trae — sin esto, "-m"
    // capturaba siempre la principal y el modelo se quedaba mirando el escritorio o lo que haya
    // detrás, aunque el sistema diga bien que esa app está en primer plano (confirmado con una tarea
    // real: Notas en un monitor secundario, captura mostrando Brave/el escritorio de la principal).
    const notMain = screen && screen.main !== true && screen.x !== undefined && screen.y !== undefined
    if (cfg.fakeShot) {
      await run('/bin/cp', [cfg.fakeShot, raw])
    } else {
      const exclude = await nonGrantedBundleIds(session, isolated === true)
      checkActive()
      let sckOk = false
      if (exclude.length) {
        try {
          // Se pasa SIEMPRE el id de la pantalla elegida, también si es la principal: sin id el helper captura
          // `SCShareableContent.displays.first`, que no tiene por qué ser la principal (con un monitor vertical a
          // la izquierda, SCK devolvía ESE y la imagen no mostraba ninguna ventana: solo el fondo de pantalla, con
          // la escala de la principal — coordenadas erróneas incluidas).
          const sckArgs = screen?.displayID !== undefined ? [raw, exclude.join(','), String(screen.displayID)] : [raw, exclude.join(',')]
          await helper('screenshot-sck', ...sckArgs)
          sckOk = true
        } catch (err) {
          checkActive()
          log('ScreenCaptureKit no disponible, uso screencapture + enmascarado:', err instanceof Error ? err.message : err)
        }
      }
      if (!sckOk) {
        // -x sin sonido, -C incluye el cursor; -m solo la principal, o -R<x,y,w,h> para otra pantalla.
        const regionFlags = notMain ? ['-R', `${screen!.x},${screen!.y},${screen!.width},${screen!.height}`] : ['-m']
        const captured = await run(SCREENCAPTURE, ['-x', '-C', ...regionFlags, '-t', 'png', raw]).then(
          () => deps.existsSync(raw),
          () => false
        )
        checkActive()
        if (!captured) {
          const error = await captureFailure()
          checkActive()
          throw error
        }
        // Fallback sin ScreenCaptureKit (macOS < 14 o SCK falló): enmascarar a mano las ventanas de
        // las apps no concedidas con un rectángulo negro (mejor que enseñarlas).
        if (exclude.length) {
          try {
            const s = notMain ? screen! : await host.mainScreen()
            checkActive()
            const scale = s.scale || 1
            const originX = notMain ? (screen!.x ?? 0) : 0
            const originY = notMain ? (screen!.y ?? 0) : 0
            const windows = JSON.parse(await helper('windows-of', exclude.join(','))) as Array<{
              x: number
              y: number
              width: number
              height: number
            }>
            // Las ventanas vienen en coordenadas GLOBALES; la imagen capturada arranca en el origen
            // de `s` (0,0 si es la principal) — hay que restarlo antes de escalar a píxeles.
            if (windows.length) {
              checkActive()
              const rects = windows.map(
                (w) => `${(w.x - originX) * scale},${(w.y - originY) * scale},${w.width * scale},${w.height * scale}`
              )
              await run(HELPER, ['mask-regions', raw, raw, ...rects])
            }
          } catch (err) {
            checkActive()
            log('enmascarado de apps no concedidas:', err instanceof Error ? err.message : err)
            // Origen aislado: sin máscara no se devuelve la captura (llevaría Lazunox y otras apps sin conceder).
            if (isolated === true) throw new Error(ISOLATED_MASK_FAIL_MSG)
          }
        }
      }
    }
    checkActive()
    await run(SIPS, ['-Z', String(MAX_LONG), '-s', 'format', 'jpeg', '-s', 'formatOptions', '70', raw, '--out', out])
    checkActive()
    const dims = await run(SIPS, ['-g', 'pixelWidth', '-g', 'pixelHeight', out])
    checkActive()
    const width = Number(/pixelWidth:\s*(\d+)/.exec(dims)?.[1] ?? 0)
    const height = Number(/pixelHeight:\s*(\d+)/.exec(dims)?.[1] ?? 0)
    return { width, height }
  }

  async function windowShot(
    appKey: string,
    raw: string,
    out: string,
    windowIndex: number
  ): Promise<{ width: number; height: number; title?: string }> {
    const { stdout, code } = await helperExit('window-shot', appKey, raw, String(windowIndex))
    if (code !== 0) throw new Error(axExitMessage(code) ?? `window-shot falló (código ${code})`)
    const info = JSON.parse(stdout) as { width: number; height: number; title?: string }
    await run(SIPS, ['-Z', String(MAX_LONG), '-s', 'format', 'jpeg', '-s', 'formatOptions', '70', raw, '--out', out])
    return info
  }

  /** Número finito (los JSON del helper llegan sin validar). */
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

  /** Marcos de `windows-of`, descartando lo que no sea un rectángulo con números reales. */
  async function windowFrames(appKey: string): Promise<Rect[]> {
    const raw = JSON.parse(await helper('windows-of', appKey)) as unknown
    if (!Array.isArray(raw)) return []
    const out: Rect[] = []
    for (const w of raw as Array<Record<string, unknown>>) {
      if (w && num(w.x) && num(w.y) && num(w.width) && num(w.height)) out.push({ x: w.x, y: w.y, width: w.width, height: w.height })
    }
    return out
  }

  /**
   * El helper (`window-shot`) no dice dónde está la ventana, pero `windows-of` sí (mismos puntos globales que los clics). Se elige la
   * ventana igual que `windowShot` del helper (más de 40×40, de mayor a menor área, por índice) y se COMPRUEBA que el PNG intermedio
   * mide `frame × 2` (así captura el helper): si no cuadra, la captura no se usa para clics. No cambia `windowShot` ni el helper.
   */
  async function locateWindowShot(
    appKey: string,
    windowIndex: number,
    shot: WindowShotResult,
    outPath: string,
    jpeg?: { width: number; height: number } | null
  ): Promise<WindowLocation | null> {
    try {
      const frames = (await windowFrames(appKey))
        .filter((f) => f.width > 40 && f.height > 40)
        .sort((a, b) => b.width * b.height - a.width * a.height)
      const frame = Number.isInteger(windowIndex) && windowIndex >= 0 ? frames[windowIndex] : undefined
      if (!frame) return null
      // Ambigüedad: el helper elige su ventana con otro listado (otro orden en los empates, sin filtrar por transparencia). Si otra ventana
      // de la misma app mide lo mismo (±2), no se puede saber cuál se capturó: la captura sirve para mirar, no para clics.
      const sameSize = frames.filter((f) => Math.abs(f.width - frame.width) <= 2 && Math.abs(f.height - frame.height) <= 2)
      if (sameSize.length > 1) return null
      // Comprobación cruzada: el helper captura a frame × 2 (config.width = frame.width * 2).
      if (!num(shot.width) || !num(shot.height)) return null
      if (Math.abs(shot.width - 2 * frame.width) > 2 || Math.abs(shot.height - 2 * frame.height) > 2) return null
      // El JPEG ya leído conserva la proporción del PNG (±1 px de redondeo de sips). El lado largo debe coincidir
      // con el límite de la conversión o, si la imagen es menor y no se amplió, con el original.
      const long = jpeg && Math.max(jpeg.width, jpeg.height)
      if (
        jpeg &&
        Number.isSafeInteger(jpeg.width) &&
        Number.isSafeInteger(jpeg.height) &&
        Math.min(jpeg.width, jpeg.height) > 0 &&
        (long === MAX_LONG || long === Math.min(MAX_LONG, Math.max(shot.width, shot.height))) &&
        Math.abs(jpeg.width * shot.height - jpeg.height * shot.width) <= Math.max(shot.width, shot.height)
      ) {
        return { rect: { ...frame }, frame: { ...frame }, imageWidth: jpeg.width, imageHeight: jpeg.height }
      }
      const dims = await run(SIPS, ['-g', 'pixelWidth', '-g', 'pixelHeight', outPath])
      const imageWidth = Number(/pixelWidth:\s*(\d+)/.exec(dims)?.[1] ?? 0)
      const imageHeight = Number(/pixelHeight:\s*(\d+)/.exec(dims)?.[1] ?? 0)
      if (!(imageWidth > 0) || !(imageHeight > 0)) return null
      return { rect: { ...frame }, frame: { ...frame }, imageWidth, imageHeight }
    } catch {
      return null
    }
  }

  async function zoomImage(req: {
    inPath: string
    outPath: string
    x: number
    y: number
    width: number
    height: number
    scale: number
  }): Promise<{ width: number; height: number }> {
    const { stdout, code } = await helperExit(
      'zoom-image',
      req.inPath,
      req.outPath,
      String(req.x),
      String(req.y),
      String(req.width),
      String(req.height),
      String(req.scale)
    )
    if (code !== 0) throw new Error(axExitMessage(code) ?? `zoom-image falló (código ${code})`)
    return JSON.parse(stdout) as { width: number; height: number }
  }

  /** Sonda: el PNG que escribe `window-shot` tal cual (a `frame × 2`), sin `sips`; solo lo decodifica el MCP. */
  async function probeWindow(appKey: string, windowIndex: number, outPath: string): Promise<{ width: number; height: number }> {
    const { stdout, code } = await helperExit('window-shot', appKey, outPath, String(windowIndex))
    if (code !== 0) throw new Error(axExitMessage(code) ?? `window-shot falló (código ${code})`)
    if (!deps.existsSync(outPath)) throw new Error('window-shot no escribió la imagen')
    const info = JSON.parse(stdout) as { width?: unknown; height?: unknown }
    if (!num(info.width) || !num(info.height)) throw new Error('window-shot no informó del tamaño')
    return { width: info.width, height: info.height }
  }

  /** Zoom: `zoom-image` sobre el PNG conservado (el doble de detalle que el JPEG del modelo) y `sips -Z` si pasa del tope. */
  async function zoomWindow(req: ZoomWindowRequest): Promise<ZoomWindowResult> {
    if (!req.srcPath || !deps.existsSync(req.srcPath)) throw new Error('zoom no disponible: la captura original ya no existe')
    // Defensa en profundidad: el helper corre fuera del sandbox y abriría lo que haya en esa ruta. Solo se acepta un archivo regular
    // (nunca un enlace simbólico) y no vacío.
    let st: ReturnType<DarwinDeps['lstatSync']>
    try {
      st = deps.lstatSync(req.srcPath)
    } catch {
      throw new Error('zoom no disponible: la captura original ya no existe')
    }
    if (st.isSymbolicLink() || !st.isFile() || !(st.size > 0))
      throw new Error('zoom no disponible: la captura original no es un archivo válido')
    const r = req.region
    if (![r.x, r.y, r.width, r.height, req.scale, req.maxLong].every(num) || r.width < 1 || r.height < 1) {
      throw new Error('zoom: región no válida')
    }
    const z = await zoomImage({
      inPath: req.srcPath,
      outPath: req.outPath,
      x: Math.round(r.x),
      y: Math.round(r.y),
      width: Math.round(r.width),
      height: Math.round(r.height),
      scale: req.scale
    })
    if (!num(z.width) || !num(z.height)) throw new Error('zoom-image no informó del tamaño')
    if (Math.max(z.width, z.height) <= req.maxLong) return { width: z.width, height: z.height }
    await run(SIPS, ['-Z', String(Math.round(req.maxLong)), req.outPath])
    const dims = await run(SIPS, ['-g', 'pixelWidth', '-g', 'pixelHeight', req.outPath])
    const width = Number(/pixelWidth:\s*(\d+)/.exec(dims)?.[1] ?? 0)
    const height = Number(/pixelHeight:\s*(\d+)/.exec(dims)?.[1] ?? 0)
    if (!(width > 0) || !(height > 0)) throw new Error('zoom: no se pudo medir el resultado')
    return { width, height }
  }

  /** Nombre que se le da a quien tapa cuando `app-at` no responde a tiempo o no lo identifica (nunca contenido de la ventana). */
  const GENERIC_COVERER = 'otra ventana'
  const APP_AT_TIMEOUT_MS = 1500

  /** Texto seguro para el modelo: sin controles ni saltos de línea y corto. */
  const safeName = (s: string): string =>
    s
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60)

  /** Nombre de la app que de verdad está arriba en un punto (`app-at`), con tope de tiempo; `null` si tarda, falla o no dice nada. */
  async function appNameAt(x: number, y: number, ownKey: string): Promise<string | null> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const raw = await Promise.race([
        helper('app-at', String(Math.round(x)), String(Math.round(y))),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), APP_AT_TIMEOUT_MS)
          timer.unref?.()
        })
      ])
      if (raw === null) return null
      const j = JSON.parse(raw) as { name?: unknown; bundleId?: unknown }
      // Si el punto resulta ser de la propia app capturada no es una tapa (accesibilidad y lista de ventanas discrepan): sin nombre.
      if (typeof j.bundleId === 'string' && j.bundleId === ownKey) return null
      const name = typeof j.name === 'string' && j.name ? j.name : typeof j.bundleId === 'string' ? j.bundleId : ''
      return safeName(name) || null
    } catch {
      return null
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  /**
   * §2.2 sin tocar el helper: `running-apps` (1) + `windows-of` de todas (1) dan las ventanas en orden Z; con eso y la geometría de
   * `window-probe` se calcula cuánto tapan. Solo si tapan ≥ 5 % se pone nombre con `app-at` (≤ 3). En total 2 llamadas sin tapar, ≤ 5 tapada.
   * Ambigüedad (la ventana no aparece una sola vez) o cualquier fallo → `{ known: false }`.
   */
  async function occlusion(appKey: string, frame: Rect, ownFrames: readonly Rect[], screens: readonly Screen[]): Promise<CoverageResult> {
    try {
      const displays = screens
        .filter((s) => num(s.width) && num(s.height) && s.width > 0 && s.height > 0)
        .map((s) => ({ x: s.x ?? 0, y: s.y ?? 0, w: s.width, h: s.height }))
      if (displays.length === 0) return { known: false }
      const apps = JSON.parse(await helper('running-apps')) as unknown
      const ids = new Set<string>([appKey])
      if (Array.isArray(apps))
        for (const a of apps as Array<{ bundleId?: unknown }>) if (typeof a?.bundleId === 'string' && a.bundleId) ids.add(a.bundleId)
      const raw = JSON.parse(await helper('windows-of', [...ids].join(','))) as unknown
      if (!Array.isArray(raw)) return { known: false }
      const near = (a: Rect, b: Rect): boolean =>
        Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1
      const rects: Rect[] = []
      for (const w of raw as Array<Record<string, unknown>>) {
        if (w && num(w.x) && num(w.y) && num(w.width) && num(w.height)) rects.push({ x: w.x, y: w.y, width: w.width, height: w.height })
      }
      // `windows-of` no dice de quién es cada ventana: la clave provisional es su posición (nunca llega al modelo).
      const stack: StackWindow[] = rects.map((r, i) => ({
        rect: { x: r.x, y: r.y, w: r.width, h: r.height },
        app: `#${i}`,
        own: ownFrames.some((f) => near(f, r))
      }))
      const target = { x: frame.x, y: frame.y, w: frame.width, h: frame.height }
      const cov = computeCoverage({ stack, targetIndex: locateTarget(stack, target), frame: target, displays })
      if (!cov.known) return cov
      if (cov.coveredPct < 5) return { ...cov, coveredBy: [] }
      // Nombre de quien de verdad está arriba, en el centro de lo que cada ventana corta de la capturada.
      const named = await Promise.all(
        cov.coveredBy.map(async (c) => {
          const w = stack[Number(c.app.slice(1))]
          const x0 = Math.max(target.x, w.rect.x)
          const y0 = Math.max(target.y, w.rect.y)
          const x1 = Math.min(target.x + target.w, w.rect.x + w.rect.w)
          const y1 = Math.min(target.y + target.h, w.rect.y + w.rect.h)
          const name = await appNameAt((x0 + x1) / 2, (y0 + y1) / 2, appKey)
          return { ...c, app: name ?? GENERIC_COVERER }
        })
      )
      // Varias ventanas de la misma app se suman bajo un solo nombre.
      const merged = new Map<string, { app: string; pct: number; zone: string; top: number }>()
      for (const c of named) {
        const m = merged.get(c.app)
        if (!m) merged.set(c.app, { ...c, top: c.pct })
        else {
          m.pct += c.pct
          if (c.pct > m.top) {
            m.top = c.pct
            m.zone = c.zone
          }
        }
      }
      const coveredBy = [...merged.values()].sort((a, b) => b.pct - a.pct).map(({ app, pct, zone }) => ({ app, pct, zone }))
      return { ...cov, coveredBy }
    } catch (err) {
      log('occlusion:', err instanceof Error ? err.message : err)
      return { known: false }
    }
  }

  async function insertAxText(bundleId: string, ref: string, text: string): Promise<void> {
    const { code } = await helperExit('ax-insert-text', bundleId, ref, text)
    if (code !== 0) throw new Error(axExitMessage(code) ?? `ax-insert-text falló (código ${code})`)
  }

  return {
    id: 'darwin',
    helper,
    helperExit,
    // Solo si `cu-keys` existe junto a `cu-helper`: sin él (build sin swiftc, paquete antiguo) todo sigue como antes, con `cu-helper type`.
    ...(KEYS_BIN && deps.existsSync(KEYS_BIN)
      ? {
          typeKeys: (text: string, layout?: 'mac' | 'us') => keysTool(['type', ...(layout === 'us' ? ['--layout', 'us'] : [])], text),
          pasteText,
          pressKeys: (combos: string, layout?: 'mac' | 'us') => keysTool(['key', ...(layout === 'us' ? ['--layout', 'us'] : []), combos])
        }
      : {}),
    exitMessage: axExitMessage,
    killChildren,
    shutdown: async () => undefined,
    preflight: async () => undefined,
    checkKeys: async (keys) => keys,
    failClosedOnUnknownApp: false,
    parseApp: (json) => {
      const j = (json ?? {}) as { name?: string; bundleId?: string }
      return { bundleId: j.bundleId ?? '', name: j.name || j.bundleId || '' }
    },
    normalizeScreen: (s) => s,
    captureScreen,
    windowShot,
    locateWindowShot,
    windowFrames,
    probeWindow,
    zoomWindow,
    occlusion,
    zoomImage,
    insertAxText,
    resolveApp,
    async openAppKeys() {
      const apps = JSON.parse(await helper('running-apps')) as Array<{ bundleId?: string }>
      return new Set(apps.map((a) => a.bundleId).filter((b): b is string => !!b && !cfg.neverExclude.has(b) && !/lazunox/i.test(b)))
    },
    text: {
      instructions: 'Controla el Mac del usuario. Empieza siempre con screenshot; las coordenadas son píxeles de la última captura.',
      toolDescriptions: {},
      appNotFound: (name) =>
        `No se pudo identificar la app "${name}". Usa el nombre tal como aparece en /Applications (sin ".app") o su bundle id.`,
      noAppsFound: (missing) =>
        `No se pudo identificar ninguna app instalada con esos nombres: ${missing.join(', ')}. ` +
        'Prueba con el nombre tal como aparece en /Applications (sin ".app") o con su bundle id ' +
        '(p.ej. com.apple.Safari, com.hnc.Discord). No hace falta que la app esté abierta. ' +
        'Si de verdad no está instalada, díselo al usuario.'
    }
  }
}
