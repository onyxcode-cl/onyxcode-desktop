/**
 * Servicio de la revisión de arranque: AGREGA las comprobaciones que ya existen (motor, ArtCraft, permisos y ubicación de la app,
 * ayudante, entorno aislado, disco) en un `PreflightReport`, sin duplicarlas. Todo lo que toca el sistema entra por `PreflightDeps`
 * (se prueba sin Electron). Solo mira el disco y procesos locales: nada de red, y cada comprobación tiene su plazo para que el total
 * no se quede esperando para siempre. Nunca lanza: una comprobación que se rompe NO bloquea la app (se anota y se da por buena).
 */
import type { PreflightComponent, PreflightReport } from '@shared/preflight'
import { SANDBOX_APPROX_BYTES, DISK_FACTOR, permissionsComponent } from '@shared/preflight'
import type { MacPermissionState } from '@shared/mac-permissions'
import type { CraftPart } from '../office/craft/craft-install'
import type { TrustState } from './trust'

export const CHECK_TIMEOUT_MS = 1500
/** El ejecutable embebido de Windows pesa más de 150 MB y puede tardar varios segundos en cargar. */
export const ENGINE_CHECK_TIMEOUT_MS = 5_500
/** Dos intentos de 2 s del ayudante y el tiempo de propagación de la concesión. */
const MAC_PERMISSIONS_TIMEOUT_MS = 5_000

export type AppPlacement = 'translocated' | 'volume' | 'elsewhere' | null

export interface CraftCheck {
  state: 'unsupported' | 'installed' | 'missing'
  /** Versión del pin actual. */
  version?: string
  /** Bytes que faltan por descargar (solo `missing`). */
  sizeBytes?: number
  parts: CraftPart[]
}

/** Node.js y uv de la app (conectores locales). Solo disco. */
export interface RuntimesCheck {
  /** Esta plataforma ofrece conectores locales (si no, no se pinta ni se descarga nada). */
  offered: boolean
  ready: boolean
  /** Hay algo instalado pero dañado o de otra versión. */
  broken: boolean
  /** Bytes que faltan por descargar. */
  sizeBytes: number
  version?: string
}

export interface PreflightDeps {
  platform: string
  appVersion: string
  now: () => number
  /** Motor de agentes: ¿está y ejecuta (`--version`)? */
  engine: () => Promise<{ found: boolean; version: string | null }>
  craft: () => CraftCheck
  /** Node.js y uv de la app; ausente = no aplica. */
  runtimes?: () => RuntimesCheck
  /** Solo macOS: «Confiar en la firma de la app». `hidden` = la pieza no corresponde (no macOS, build sin la firma fijada). */
  trust?: () => Promise<TrustState>
  /** Entorno aislado de Tareas (solo Windows con WSL); `null` = no aplica. */
  sandbox?: () => Promise<{ state: string; detail?: string } | null>
  /** Ayudante de control (`cu-helper`): solo si esta plataforma ofrece Control del PC. */
  helperPresent?: () => boolean
  /** Solo macOS: permisos, y dónde corre la app. */
  mac?: {
    status: () => Promise<MacPermissionState | null>
    placement: () => AppPlacement
  }
  /** Solo macOS: ¿tiene la app «Acceso total al disco»? (solo lectura, sin pedir nada). Opcional y silencioso. */
  fullDisk?: () => Promise<'granted' | 'denied' | 'unknown'>
  freeBytes: () => number | null
  userDataWritable: () => boolean
  /** Un fallo inesperado de una comprobación (se anota en el registro de problemas). */
  onCheckError?: (id: string, err: unknown) => void
  timeoutMs?: number
}

/** Los dos comandos locales de WSL corren en paralelo con tope de 20 s. Se conserva su resultado también si llega tarde al renderer. */
export const SANDBOX_TIMEOUT_MS = 21_000

/** Incluye el requisito WSL y la distro; BIOS, organización y reinicio pendiente conservan su aviso. */
export const sandboxInstallable = (s: { state: string; detail?: string }): boolean =>
  s.detail !== 'org' &&
  s.detail !== 'restart' &&
  (s.state === 'needsWsl' || s.state === 'needsWsl2' || s.state === 'needsSetup' || (s.state === 'broken' && s.detail === 'payload'))
const SANDBOX_IGNORED = new Set(['unsupported', 'policyDisabled'])

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout>
  const t = new Promise<typeof TIMED_OUT>((r) => {
    timer = setTimeout(() => r(TIMED_OUT), ms)
    timer.unref?.()
  })
  return Promise.race([p, t]).finally(() => clearTimeout(timer))
}
const TIMED_OUT = Symbol('timeout')

/** Piezas dañadas en una línea (`wordcraft:truncated, web-gridcraft:no-mark`) para el informe. */
export function craftPartsDetail(parts: CraftPart[]): string {
  const bad = parts.filter((p) => p.problem !== null).map((p) => `${p.name}:${p.problem}`)
  return bad.length ? `piezas: ${bad.join(', ')}` : ''
}

function craftComponent(c: CraftCheck): PreflightComponent | null {
  if (c.state === 'unsupported') return null
  if (c.state === 'installed') return { id: 'craft', essential: false, ok: true, installable: true, version: c.version }
  const total = c.parts.length
  const bad = c.parts.filter((p) => p.problem !== null)
  return {
    id: 'craft',
    // Opcional: sin ArtCraft se puede chatear y programar; se instala cuando la persona quiere documentos con diseño (aquí o en Ajustes).
    essential: false,
    ok: false,
    installable: true,
    // `missing` = no hay nada (primer uso); `incomplete` = hay piezas pero faltan o están dañadas.
    reason: total > 0 && bad.length < total ? 'incomplete' : 'missing',
    sizeBytes: c.sizeBytes,
    version: c.version,
    detail: craftPartsDetail(c.parts)
  }
}

function runtimesComponent(r: RuntimesCheck): PreflightComponent | null {
  if (!r.offered) return null
  // Opcional: sin Node.js y uv todo funciona salvo los conectores locales de correo, calendario y archivos; se reintenta cuando se quiera.
  if (r.ready) return { id: 'runtimes', essential: false, ok: true, installable: true, ...(r.version ? { version: r.version } : {}) }
  return {
    id: 'runtimes',
    essential: false,
    ok: false,
    installable: true,
    reason: r.broken ? 'broken' : 'missing',
    sizeBytes: r.sizeBytes,
    ...(r.version ? { version: r.version } : {})
  }
}

export async function runPreflightChecks(
  d: PreflightDeps,
  deferPermissions?: (task: Promise<MacPermissionState | null>) => void
): Promise<PreflightReport> {
  const ms = d.timeoutMs ?? CHECK_TIMEOUT_MS
  const out: PreflightComponent[] = []
  const guard = async <T>(id: string, fn: () => T | Promise<T>, limit = ms): Promise<T | null> => {
    try {
      const r = await withTimeout(Promise.resolve().then(fn), limit)
      if (r === TIMED_OUT) {
        d.onCheckError?.(id, new Error(`la comprobación tardó más de ${limit} ms`))
        return null
      }
      return r
    } catch (err) {
      d.onCheckError?.(id, err)
      return null
    }
  }

  // La consulta sigue en curso después del plazo de arranque. Si termina mientras se comprueba
  // el resto, su respuesta ya entra en el primer informe y no se envía un aviso aparte.
  let mac: MacPermissionState | null | undefined
  const permissions = d.mac
    ? guard('perms', d.mac.status, d.timeoutMs ?? MAC_PERMISSIONS_TIMEOUT_MS).then((state) => {
        mac = state
        return state
      })
    : null
  const [engine, craft, runtimes, sandbox, trust, free, writable] = await Promise.all([
    guard('engine', d.engine, d.timeoutMs === undefined ? ENGINE_CHECK_TIMEOUT_MS : ms),
    guard('craft', d.craft),
    d.runtimes ? guard('runtimes', d.runtimes) : Promise.resolve(null),
    d.sandbox ? guard('sandbox', d.sandbox, Math.max(ms, SANDBOX_TIMEOUT_MS)) : Promise.resolve(null),
    d.trust ? guard('trust', d.trust, Math.max(ms, 3000)) : Promise.resolve(null),
    guard('disk', d.freeBytes),
    guard('storage', d.userDataWritable),
    permissions && deferPermissions ? withTimeout(permissions, ms) : permissions
  ])
  const fullDisk = d.fullDisk ? await guard('files', d.fullDisk, Math.max(ms, 3000)) : null
  const helper = d.helperPresent ? await guard('helper', d.helperPresent) : null

  // Carpeta de datos: si no se puede escribir, nada se instala ni se guarda.
  out.push({
    id: 'storage',
    essential: true,
    ok: writable !== false,
    ...(writable === false ? { reason: 'not-writable', installable: false } : { installable: false })
  })

  // Motor: presente Y respondiendo (`--version`). Una comprobación rota se da por buena para no bloquear sin motivo.
  if (engine) {
    const ok = engine.found && engine.version !== null
    out.push({
      id: 'engine',
      essential: true,
      ok,
      installable: false,
      ...(engine.version ? { version: engine.version } : {}),
      ...(ok ? {} : { reason: engine.found ? 'not-responding' : 'not-found' })
    })
  } else out.push({ id: 'engine', essential: true, ok: true, installable: false, detail: 'comprobación no disponible' })

  const cc = craft ? craftComponent(craft) : null
  if (cc) out.push(cc)

  const rc = runtimes ? runtimesComponent(runtimes) : null
  if (rc) out.push(rc)

  const sc = sandbox ? sandboxComponent(sandbox) : null
  if (sc) out.push(sc)

  // Confiar en la firma (solo macOS con la firma fijada): no descarga nada; pide la contraseña del usuario una vez.
  if (trust && trust !== 'hidden') {
    out.push({
      id: 'trust',
      essential: false,
      ok: trust === 'trusted' || trust === 'external',
      installable: trust === 'untrusted',
      ...(trust === 'trusted' ? {} : { reason: trust === 'untrusted' ? 'missing' : trust })
    })
  }

  // Disco: avisa si no alcanza para lo que falte instalar (ArtCraft ×4, Node.js y uv ×6, entorno aislado ×1); no bloquea la app, solo la instalación.
  const need = out.reduce((n, c) => (!c.ok && c.installable ? n + (c.sizeBytes ?? 0) * (DISK_FACTOR[c.id] ?? 1) : n), 0)
  const freeBytes = typeof free === 'number' ? free : null
  const diskOk = need === 0 || freeBytes === null || freeBytes >= need
  out.push({
    id: 'disk',
    essential: false,
    ok: diskOk,
    installable: false,
    ...(diskOk
      ? {}
      : { reason: 'low-space', detail: `libres ${Math.round((freeBytes ?? 0) / 1e6)} MB, hacen falta ${Math.ceil(need / 1e6)} MB` })
  })

  if (d.helperPresent && helper !== null)
    out.push({ id: 'helper', essential: false, ok: helper, installable: false, ...(helper ? {} : { reason: 'not-found' }) })

  if (d.mac) {
    if (helper !== false && permissions && mac === undefined) deferPermissions?.(permissions)
    out.push(permissionsComponent(helper === false ? null : (mac ?? null)))
    const place = d.mac.placement()
    out.push({ id: 'location', essential: false, ok: place === null, installable: false, ...(place ? { reason: place } : {}) })
  }

  // Opcional y silencioso: `ok` solo si está concedido; si no se pudo saber, queda pendiente con `unknown`.
  if (d.fullDisk) {
    out.push({
      id: 'files',
      essential: false,
      ok: fullDisk === 'granted',
      installable: false,
      ...(fullDisk === 'granted' ? {} : { reason: fullDisk === 'denied' ? 'denied' : 'unknown' })
    })
  }

  return { at: d.now(), platform: d.platform, appVersion: d.appVersion, components: out, freeBytes }
}

/** Informe de «no hace falta revisar» (pruebas automáticas): la pantalla no se muestra. */
export function skippedReport(d: Pick<PreflightDeps, 'platform' | 'appVersion' | 'now'>): PreflightReport {
  return { at: d.now(), platform: d.platform, appVersion: d.appVersion, components: [], freeBytes: null, skipped: true }
}

/** Dónde corre la app en macOS: translocada, desde un volumen, fuera de Aplicaciones o normal. */
export function placementOf(o: {
  execPath: string
  home: string
  packaged: boolean
  platform: string
  classify: (p: string, plat: string) => 'translocated' | 'volume' | null
}): AppPlacement {
  if (o.platform !== 'darwin') return null
  const c = o.classify(o.execPath, o.platform)
  if (c) return c
  if (!o.packaged) return null
  return o.execPath.startsWith('/Applications/') || o.execPath.startsWith(`${o.home}/Applications/`) ? null : 'elsewhere'
}

/** Detalle de un fallo de instalación para «Copiar detalle» (la redacción la hace quien lo sirve). */
export function failureDetail(o: {
  id: string
  code?: string
  message?: string
  platform: string
  arch: string
  appVersion: string
  componentDetail?: string
}): string {
  return [
    `Componente: ${o.id}`,
    `Motivo: ${o.code ?? 'desconocido'}`,
    o.message ? `Mensaje: ${o.message}` : '',
    o.componentDetail ? `Detalle: ${o.componentDetail}` : '',
    `App: ${o.appVersion}`,
    `Sistema: ${o.platform} ${o.arch}`
  ]
    .filter(Boolean)
    .join('\n')
}

/** El inventario informa; esta pieza opcional nunca autoriza ejecutar Tareas. */
function sandboxComponent(sandbox: { state: string; detail?: string }): PreflightComponent | null {
  if (SANDBOX_IGNORED.has(sandbox.state)) return null
  const ok = sandbox.state === 'ready'
  const installable = sandboxInstallable(sandbox)
  return {
    id: 'sandbox',
    essential: false,
    ok,
    installable,
    ...(ok ? {} : { reason: sandbox.state, sizeBytes: installable ? SANDBOX_APPROX_BYTES : undefined }),
    ...(sandbox.detail ? { detail: sandbox.detail } : {})
  }
}

/** WSL y el ayudante de macOS pueden terminar después, sin repetir motor ni permisos. */
export async function runResponsivePreflight(d: PreflightDeps, update: (report: PreflightReport) => void): Promise<PreflightReport> {
  const sandbox =
    d.sandbox &&
    withTimeout(Promise.resolve().then(d.sandbox), SANDBOX_TIMEOUT_MS).catch((e: unknown) => {
      d.onCheckError?.('sandbox', e)
      return null
    })
  let deferred: Promise<MacPermissionState | null> | undefined
  const base = await runPreflightChecks({ ...d, sandbox: undefined }, (task) => {
    deferred = task
  })
  let current = base
  const publish = (components: PreflightComponent[]): void => {
    const next = { ...current, components }
    current = next
    setTimeout(() => update(next), 0).unref?.()
  }
  void deferred?.then((state) => {
    if (!state || state.helperOk === false) return
    publish(current.components.map((c) => (c.id === 'perms' ? permissionsComponent(state) : c)))
  })
  void sandbox?.then((late) => {
    if (late === TIMED_OUT) {
      d.onCheckError?.('sandbox', new Error('WSL timeout'))
      return
    }
    const component = late ? sandboxComponent(late) : null
    if (!component) return
    const components = [...current.components, component]
    const need = components.reduce((n, c) => n + (!c.ok && c.installable ? (c.sizeBytes ?? 0) * (DISK_FACTOR[c.id] ?? 1) : 0), 0)
    publish(
      components.map((c) =>
        c.id === 'disk' && base.freeBytes !== null && base.freeBytes < need ? { ...c, ok: false, reason: 'low-space' } : c
      )
    )
  })
  return base
}
