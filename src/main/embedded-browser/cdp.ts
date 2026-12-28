/**
 * Envoltorio de `webContents.debugger` (CDP a nivel de página, Lote D, D1 paso 4).
 *
 * - Adjunta perezosamente (solo cuando se pide el primer comando) y se reconecta sola tras un
 *   `detach` (p.ej. si algo cerró la sesión CDP): el siguiente `send`/`on` vuelve a adjuntar.
 * - Lista blanca estricta: cualquier método fuera de `ALLOWED_CDP` (api.ts) lanza antes de tocar
 *   Electron.
 * - Cada comando tiene un timeout (10 s por defecto, B.6 "Transporte"/D1 paso 4).
 * - `isolatedContext()` da el id del mundo aislado del frame principal con
 *   `Page.createIsolatedWorld`, para `Runtime.evaluate`/`callFunctionOn` sin tocar el `window` de
 *   la página (excepto `evaluate_script`, que D2 decide dirigir al mundo principal solo en loopback).
 * - `onInputSent`: cdp.ts avisa a `surface.ts` justo antes de enviar `Input.*`, para que la
 *   ventana `userActive` (D0 corrección 3) no confunda la propia entrada del agente con la del
 *   usuario real (el evento `input-event` de Electron no distingue una de otra).
 */
import type { WebContents } from 'electron'
import { ALLOWED_CDP, type AllowedCdpMethod, type CdpSession, type PageDialog } from './api'
import { scaleInputParams, type ViewportEmulation } from './viewport'

const PROTOCOL_VERSION = '1.3'
const DEFAULT_TIMEOUT_MS = 10_000
const SHOT = 'Page.captureScreenshot'
const ALLOWED = new Set<string>(ALLOWED_CDP)

/** Turno de las capturas de una pestaña: poner y quitar las dimensiones es de una en una. */
interface Captures {
  /** Se resuelve cuando Chromium contestó a todas las anteriores y se limpió tras ellas. */
  tail: Promise<void>
  pending: number
  /** La que está en marcha venció y Chromium aún no contesta. */
  stuck: boolean
}

const noCaptures = (): Captures => ({ tail: Promise.resolve(), pending: 0, stuck: false })

interface Managed {
  captures: Captures
  attached: boolean
  dialog: PageDialog | null
  sensitive: boolean
  listeners: Map<string, Set<(params: unknown) => void>>
  messageHandler: (event: Electron.Event, method: string, params: unknown) => void
  detachHandler: (event: Electron.Event, reason: string) => void
}

const sessions = new WeakMap<WebContents, Managed>()

function dispatchTo(m: Managed, method: string, params: unknown): void {
  const set = m.listeners.get(method)
  if (!set) return
  for (const fn of set) {
    try {
      fn(params)
    } catch (err) {
      console.error(`[embedded-browser] listener CDP (${method}):`, err)
    }
  }
}

function ensureAttached(wc: WebContents): Managed {
  let m = sessions.get(wc)
  if (!m) {
    m = {
      captures: noCaptures(),
      attached: false,
      dialog: null,
      sensitive: false,
      listeners: new Map(),
      messageHandler: () => undefined,
      detachHandler: () => undefined
    }
    const managed = m
    managed.messageHandler = (_event, method, params) => {
      if (method === 'Page.javascriptDialogOpening') {
        const { type = '', message = '' } = params as Partial<PageDialog>
        managed.dialog = { type, message, sensitive: managed.sensitive }
      } else if (method === 'Page.javascriptDialogClosed') managed.dialog = null
      dispatchTo(managed, method, params)
    }
    managed.detachHandler = (_event, reason) => {
      console.warn(`[embedded-browser] CDP desconectado (${reason}); se readjunta al siguiente comando`)
      managed.attached = false
      managed.captures = noCaptures()
    }
    // Una captura que se quedó en la página caída ya no contesta: no puede retener a las siguientes.
    const gone = (): void => {
      managed.captures = noCaptures()
      wc.once('render-process-gone', gone)
    }
    sessions.set(wc, m)
    wc.once('destroyed', () => detachCdp(wc))
    wc.once('render-process-gone', gone)
  }
  if (!m.attached) {
    if (!wc.debugger.isAttached()) wc.debugger.attach(PROTOCOL_VERSION)
    wc.debugger.on('message', m.messageHandler)
    wc.debugger.on('detach', m.detachHandler)
    m.attached = true
  }
  return m
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string, onExpired?: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`CDP: tiempo agotado (${label})`))
      onExpired?.()
    }, ms)
    p.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      }
    )
  })
}

export interface CdpSessionOptions {
  /** Se llama justo antes de enviar cualquier `Input.*` (marca la ventana `userActive`, ver surface.ts). */
  onInputSent?: () => void
  /** Factor CSS → vista de la emulación de viewport (F8-B46): `Input.*` espera píxeles de vista, el resto de CDP píxeles CSS. */
  inputScale?: () => number
  /** Emulación de viewport puesta con `enableDeviceEmulation`; `restore` la repone. Ver `capture`. */
  viewport?: { current: () => ViewportEmulation | null; restore: () => void }
}

/**
 * Id del mundo aislado del frame principal. Sin caché: el id muere al navegar o recargar. Con el mismo `worldName`, Chromium devuelve
 * el mundo que ya exista en el documento, así que pedirlo cada vez no crea mundos nuevos.
 */
export async function isolatedWorldId(cdp: Pick<CdpSession, 'send'>): Promise<number> {
  await cdp.send('Page.enable')
  const tree = await cdp.send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree')
  const res = await cdp.send<{ executionContextId: number }>('Page.createIsolatedWorld', {
    frameId: tree.frameTree.frame.id,
    worldName: 'lazunox-embedded-browser',
    grantUniveralAccess: false
  })
  return res.executionContextId
}

export function cdpSessionFor(wc: WebContents, opts: CdpSessionOptions = {}): CdpSession {
  /**
   * Con recorte, Chromium quita la emulación de Electron: la foto salía con el ancho del panel, la página se quedaba así y los clics,
   * escalados para 1280 px, caían en otro sitio. Se pone la misma por CDP mientras dura y después se repone la de Electron, también al vencer.
   * Cada herramienta tiene su sesión sobre la misma pestaña: las capturas van por turno para que una no quite las dimensiones de otra.
   */
  const capture = (params: object, timeoutMs: number): Promise<unknown> => {
    const captures = ensureAttached(wc).captures
    const shoot = (): Promise<unknown> => wc.debugger.sendCommand(SHOT, params)
    if (!captures.pending && !opts.viewport?.current()) return withTimeout(shoot(), timeoutMs, SHOT)
    if (captures.stuck) {
      return Promise.reject(new Error('La captura anterior de esta pestaña aún no ha terminado: inténtalo más tarde o usa otra pestaña.'))
    }
    let expired = false
    let running = false
    let emulated = false
    let cleaned = Promise.resolve()
    /** Tras cerrarse la conexión puede haber ya otra captura en marcha: sus dimensiones no se tocan. */
    const othersRunning = (): boolean => {
      const now = sessions.get(wc)?.captures
      return !!now && now !== captures && now.pending > 0
    }
    const clean = (): Promise<void> =>
      (cleaned = cleaned.then(async () => {
        if (othersRunning()) return
        try {
          await withTimeout(wc.debugger.sendCommand('Emulation.clearDeviceMetricsOverride'), timeoutMs, 'limpiar tras la captura')
        } catch {
          // Colgada o sin conexión: se repone igual.
        }
        if (!othersRunning()) opts.viewport?.restore()
      }))
    const turn = captures.tail
    const run = async (): Promise<unknown> => {
      await turn
      if (expired) return undefined
      if (sessions.get(wc)?.captures !== captures) throw new Error('La pestaña se cerró o se reinició antes de la captura.')
      running = true
      const v = opts.viewport?.current()
      if (!v) return shoot()
      emulated = true
      try {
        await wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
          ...v.viewSize,
          deviceScaleFactor: 0,
          mobile: v.screenPosition === 'mobile',
          scale: v.scale
        })
        return expired ? undefined : await shoot()
      } finally {
        // También si contesta tarde: al contestar, Chromium vuelve a quitar la emulación.
        await clean()
      }
    }
    const done = run()
    captures.pending++
    const finished = (): void => {
      captures.pending--
      captures.stuck = false
    }
    captures.tail = done.then(finished, finished)
    return withTimeout(done, timeoutMs, SHOT, () => {
      expired = true
      if (!running) return
      captures.stuck = true
      if (emulated) void clean()
    })
  }
  const send = async <T = unknown>(method: AllowedCdpMethod, params: object = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> => {
    if (!ALLOWED.has(method)) throw new Error(`Método CDP no permitido: ${method}`)
    if (wc.isDestroyed()) throw new Error('La pestaña ya no existe')
    ensureAttached(wc)
    if (method.startsWith('Input.')) opts.onInputSent?.()
    const sent = method.startsWith('Input.') && opts.inputScale ? scaleInputParams(method, params, opts.inputScale()) : params
    if (method === SHOT) return capture(params, timeoutMs) as Promise<T>
    const raw = wc.debugger.sendCommand(method, sent) as Promise<T>
    return withTimeout(raw, timeoutMs, method)
  }
  const on = (event: string, fn: (params: unknown) => void): (() => void) => {
    const m = ensureAttached(wc)
    let set = m.listeners.get(event)
    if (!set) {
      set = new Set()
      m.listeners.set(event, set)
    }
    set.add(fn)
    return () => set?.delete(fn)
  }
  const markSensitive = (on: boolean): void => {
    ensureAttached(wc).sensitive = on
  }
  return {
    send,
    on,
    isolatedContext: () => isolatedWorldId({ send }),
    dialog: () => ensureAttached(wc).dialog,
    markSensitive
  } as CdpSession
}

/** Limpieza en cualquier ruta de error o al cerrar la pestaña (D0 corrección 5: siempre vista+debugger). */
export function detachCdp(wc: WebContents): void {
  const m = sessions.get(wc)
  if (m) {
    try {
      wc.debugger.removeListener('message', m.messageHandler)
      wc.debugger.removeListener('detach', m.detachHandler)
    } catch {
      // wc ya destruido: nada que limpiar.
    }
  }
  try {
    if (!wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach()
  } catch {
    // idem.
  }
  sessions.delete(wc)
}
