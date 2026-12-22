/**
 * Recordatorio automático de video (ronda 3 de video-calidad): cuando un turno queda en reposo tras un pedido de video sin
 * MP4 (sin llamar a `video_cuadros` ni `video_render`, o con el trabajo a medias: vista previa sin exportar o exportación
 * bloqueada por avisos), la app manda UNA vez por pedido un mensaje marcado como automático
 * para que el modelo continúe. La decisión es pura (`videoReminderDecision` en `@shared/video-intent`); aquí solo se
 * escuchan los eventos, se comprueba que no haya nada pendiente y se envía con el mismo agente, modelo, nivel, `system`
 * y herramientas que el pedido de la persona (nunca otro modelo ni otra tarifa).
 *
 * Cada modo registra un adaptador (`registerVideoReminderMode`) que dice qué sesiones son suyas y si se puede enviar
 * ahora. Lo que no es seguro decidir se deja sin recordar.
 */
import { VIDEO_REMINDER_KEY, videoReminderDecision, type ReminderMessage } from '@shared/video-intent'
import { catalogFreeCheck, freeRequestParts, verifyFreeRequest } from '@shared/free-request'
import type { OcEvent, OpencodeClient } from './opencode'
import { faseCompactacion } from './compactacion'

/**
 * ¿Puede el recordatorio automático gastar dinero de la persona? `false` (por defecto, conservador): solo se envía si el coste del
 * modelo del pedido es cero VERIFICADO en el catálogo del motor de destino (todas las tarifas), lleve o no el pedido la marca
 * `lazunox_free_only` (quien eligió a mano un modelo gratuito en versiones anteriores no la lleva). Con un modelo de pago, o si el
 * precio no se puede verificar, no se envía (motivos `de-pago` / `sin-precio`) y la persona puede pedir el video de nuevo. Cambiar a
 * `true` lo envía también con modelos de pago, con el mismo modelo y nivel del pedido (un turno más a la tarifa de ese modelo). Vale
 * igual para Chat, Code y Overdrive.
 */
export const REMINDER_PAID_MODELS = false

export interface VideoReminderMode {
  /** Nombre del modo, solo para el registro de decisiones. */
  name: string
  client(): OpencodeClient | null
  /**
   * Opcional: ¿el motor de `client()` es AHORA el que guarda esta conversación? Se pregunta antes de leer el historial:
   * si el motor cambió desde el reposo (Overdrive pasa de Control total a Sandbox al retirar el consentimiento, otra
   * carpeta…), leer la sesión en el motor nuevo da 404. Sin esta función se asume que sí.
   */
  serves?(sessionID: string, directory: string): boolean
  /** ¿Es una conversación raíz de este modo? (`agent` es el del pedido de la persona). */
  owns(sessionID: string, directory: string, agent: string): boolean
  /** ¿Se puede enviar ya? (en reposo, sin formularios, permisos ni preguntas en la interfaz, reglas al día…). */
  ready(sessionID: string, directory: string, agent: string): boolean
  /** Opcional: marca la conversación ocupada en la interfaz al enviar. */
  markBusy?(sessionID: string): void
  /** Opcional: deshace `markBusy` si el motor rechaza el recordatorio o la llamada falla (sin dejar aviso de error). */
  markIdle?(sessionID: string): void
  /**
   * Opcional: ¿está disponible el modelo del PEDIDO (no el que la persona tenga elegido ahora) y lo permite la puerta de IA
   * del modo? Si devuelve `false` no se envía nada.
   */
  modelAllowed?(model: { providerID: string; modelID: string; freeOnly?: true }): boolean
  /**
   * Opcional: envía el recordatorio por el camino normal de envío del modo (Overdrive: punto de restauración, entorno
   * aislado, parada del control, tarifa…). Devuelve `true` solo si el motor aceptó el mensaje; `false` si algún control lo
   * bloqueó sin enviar nada. Sin `send`, el recordatorio sale directo con `promptAsync` (Chat y Code).
   */
  send?(request: VideoReminderRequest): Promise<boolean>
}

/** Recordatorio ya decidido, para un modo que lo envía por su propio camino (`VideoReminderMode.send`). */
export interface VideoReminderRequest {
  sessionID: string
  directory: string
  agent: string
  model: { providerID: string; modelID: string; freeOnly?: true }
  variant?: string
  /** Ese esfuerzo lo puso la app en el pedido: se conserva para este turno, marcado igual. */
  autoVariant?: true
  /** Texto del recordatorio (con su encabezado de mensaje automático). */
  text: string
  /** Marca de la parte de texto: el recordatorio se pinta como nota automática, nunca como texto de la persona. */
  metadata: Record<string, unknown>
  /** Texto del pedido de la persona al que responde: el modo arma con él su `system` igual que en ese pedido. */
  request: string
  /** `system` con que salió el pedido de la persona (si el motor lo guardó). */
  system?: string
}

export interface VideoReminderLog {
  sessionID: string
  mode?: string
  sent: boolean
  reason: string
}

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>

const STORAGE_KEY = 'lazunox.videoReminder.sent'
const MAX_REMEMBERED = 500

export interface VideoReminderOptions {
  /** Espera tras el reposo: deja llegar los últimos eventos (permiso, pregunta, error) antes de decidir. */
  delayMs?: number
  storage?: Storage | null
  onDecision?: (log: VideoReminderLog) => void
  /** Antigüedad máxima del cierre del turno. Un reposo que llega al reconectar o al abrir una conversación vieja no se recuerda. */
  maxAgeMs?: number
  now?: () => number
  /** Solo pruebas: sustituye a `REMINDER_PAID_MODELS`. */
  paidModels?: boolean
}

/** Pedidos ya recordados (sesión:mensaje), persistidos: sobreviven a recargas y reinicios de la app. */
function rememberedSet(storage: Storage | null): { has(key: string): boolean; add(key: string): void } {
  const read = (): string[] => {
    try {
      const v: unknown = JSON.parse(storage?.getItem(STORAGE_KEY) ?? '[]')
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return []
    }
  }
  const memory = new Set(read())
  return {
    has: (key) => memory.has(key) || read().includes(key),
    add: (key) => {
      memory.add(key)
      const list = [...new Set([...read(), key])].slice(-MAX_REMEMBERED)
      try {
        storage?.setItem(STORAGE_KEY, JSON.stringify(list))
      } catch {
        // sin almacenamiento: queda la memoria del proceso y la marca en la propia conversación
      }
    }
  }
}

const sessionOf = (ev: OcEvent): string | undefined => {
  const p = (ev as { properties?: { sessionID?: unknown } }).properties
  return typeof p?.sessionID === 'string' ? p.sessionID : undefined
}

/** Texto que escribió la persona en el pedido (partes de texto no sintéticas), como lo lee la decisión. */
function requestText(messages: readonly ReminderMessage[], requestID: string): string {
  const request = messages.find((m) => m.info.id === requestID)
  return (request?.parts ?? [])
    .filter((p) => p.type === 'text' && p.synthetic !== true && p.ignored !== true && typeof p.text === 'string')
    .map((p) => p.text as string)
    .join('\n')
    .trim()
}

const isIdle = (ev: OcEvent): boolean =>
  ev.type === 'session.idle' || (ev.type === 'session.status' && (ev.properties as { status?: { type?: string } }).status?.type === 'idle')

export function createVideoReminder(modes: () => readonly VideoReminderMode[], opts: VideoReminderOptions = {}) {
  const delayMs = opts.delayMs ?? 1500
  const maxAgeMs = opts.maxAgeMs ?? 120_000
  const now = opts.now ?? Date.now
  const paidModels = opts.paidModels ?? REMINDER_PAID_MODELS
  const sent = rememberedSet(opts.storage === undefined ? (globalThis.localStorage ?? null) : opts.storage)
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Turno con error del motor (cuota, proveedor, red): su reposo no se recuerda. */
  const failed = new Set<string>()
  const running = new Set<string>()
  const log = (l: VideoReminderLog): void => opts.onDecision?.(l)

  const check = async (sessionID: string, directory: string): Promise<void> => {
    if (running.has(sessionID)) return
    running.add(sessionID)
    try {
      await decideAndSend(sessionID, directory)
    } catch (err) {
      log({ sessionID, sent: false, reason: 'fallo: ' + (err instanceof Error ? err.message : String(err)) })
    } finally {
      running.delete(sessionID)
    }
  }

  const decideAndSend = async (sessionID: string, directory: string): Promise<void> => {
    if (faseCompactacion(sessionID)) return log({ sessionID, sent: false, reason: 'compactacion' })
    const candidates = modes().filter((m) => m.serves?.(sessionID, directory) !== false)
    const client = candidates.find((m) => m.client())?.client()
    if (!client) return
    const load = async (): Promise<ReminderMessage[] | null> => {
      const r = await client.session.messages({ sessionID, directory })
      return r.error || !Array.isArray(r.data) ? null : (r.data as unknown as ReminderMessage[])
    }
    const messages = await load()
    if (!messages) return log({ sessionID, sent: false, reason: 'sin-historial' })
    const decision = videoReminderDecision(messages)
    if (!decision.send) return log({ sessionID, sent: false, reason: decision.reason })
    // Solo el turno que acaba de cerrar: nunca una conversación de hace horas que el motor vuelve a anunciar en reposo.
    if (now() - decision.completedAt > maxAgeMs) return log({ sessionID, sent: false, reason: 'antiguo' })
    const mode = candidates.find((m) => m.client() === client && m.owns(sessionID, directory, decision.agent))
    if (!mode) return log({ sessionID, sent: false, reason: 'sin-modo' })
    const key = `${sessionID}:${decision.requestID}`
    if (sent.has(key)) return log({ sessionID, mode: mode.name, sent: false, reason: 'ya-recordado' })
    if (!mode.ready(sessionID, directory, decision.agent)) return log({ sessionID, mode: mode.name, sent: false, reason: 'no-listo' })
    // Lo pendiente en el motor manda aunque la interfaz no lo haya pintado todavía.
    const [permissions, questions] = await Promise.all([
      client.permission.list({ directory }).catch(() => null),
      client.question.list({ directory }).catch(() => null)
    ])
    const pending = (r: { data?: unknown } | null): boolean | null =>
      !r || !Array.isArray(r.data) ? null : r.data.some((x) => (x as { sessionID?: unknown }).sessionID === sessionID)
    const askP = pending(permissions)
    const askQ = pending(questions)
    if (askP !== false || askQ !== false)
      return log({ sessionID, mode: mode.name, sent: false, reason: askP === null || askQ === null ? 'sin-pendientes' : 'pendiente' })
    const model: { providerID: string; modelID: string; freeOnly?: true } = {
      providerID: decision.model.providerID,
      modelID: decision.model.modelID,
      ...(decision.freeOnly ? { freeOnly: true as const } : {})
    }
    if (mode.modelAllowed && !mode.modelAllowed(model))
      return log({ sessionID, mode: mode.name, sent: false, reason: 'modelo-no-disponible' })
    if (model.freeOnly) {
      // La tarifa cero se verifica igual que en un envío de la persona; si no se confirma, no se envía nada.
      await verifyFreeRequest(client, directory, model)
    } else if (!paidModels) {
      // Pedido sin marca gratuita: nunca se gasta dinero. Solo sigue si el catálogo del motor de destino declara coste cero.
      const free = await catalogFreeCheck(client, directory, { ...model, freeOnly: true })
      if (free !== true) return log({ sessionID, mode: mode.name, sent: false, reason: free === null ? 'sin-precio' : 'de-pago' })
      model.freeOnly = true
    }
    // Último control: nada cambió mientras se comprobaba (otro mensaje, otro turno, parada, compactación).
    const again = await load()
    const lastID = (list: readonly ReminderMessage[] | null): string | undefined => list?.[list.length - 1]?.info.id
    if (!again || lastID(again) !== lastID(messages) || faseCompactacion(sessionID) || !mode.ready(sessionID, directory, decision.agent))
      return log({ sessionID, mode: mode.name, sent: false, reason: 'cambio' })
    // Se anota ANTES de enviar: como mucho un recordatorio por pedido, aunque el envío falle o la app se cierre a medias.
    // `has` y `add` van seguidos y sin `await`: otro detector con el mismo almacenamiento no se cuela entre ambos.
    if (sent.has(key)) return log({ sessionID, mode: mode.name, sent: false, reason: 'ya-recordado' })
    sent.add(key)
    if (mode.send) {
      const ok = await mode.send({
        sessionID,
        directory,
        agent: decision.agent,
        model,
        ...(decision.variant ? { variant: decision.variant } : {}),
        ...(decision.autoVariant ? { autoVariant: true as const } : {}),
        text: decision.text,
        metadata: { lazunox: VIDEO_REMINDER_KEY },
        request: requestText(again, decision.requestID),
        ...(decision.system ? { system: decision.system } : {})
      })
      return log({ sessionID, mode: mode.name, sent: ok, reason: ok ? 'enviado' : 'bloqueado' })
    }
    mode.markBusy?.(sessionID)
    let res: { error?: unknown }
    try {
      res = (await client.session.promptAsync({
        sessionID,
        directory,
        agent: decision.agent,
        model: { providerID: model.providerID, modelID: model.modelID },
        ...(decision.variant ? { variant: decision.variant } : {}),
        ...(decision.system ? { system: decision.system } : {}),
        ...(decision.tools ? { tools: decision.tools } : {}),
        parts: freeRequestParts(
          model,
          [{ type: 'text', text: decision.text, metadata: { lazunox: VIDEO_REMINDER_KEY } }],
          decision.autoVariant
        )
      })) as { error?: unknown }
    } catch (err) {
      // Sin respuesta del motor la conversación no puede quedarse «ocupada» y la persona no provocó ningún error.
      mode.markIdle?.(sessionID)
      return log({ sessionID, mode: mode.name, sent: false, reason: 'fallo: ' + (err instanceof Error ? err.message : String(err)) })
    }
    if (res.error) mode.markIdle?.(sessionID)
    log({ sessionID, mode: mode.name, sent: !res.error, reason: res.error ? 'rechazado' : 'enviado' })
  }

  return {
    onEvent(ev: OcEvent, directory: string): void {
      const sessionID = sessionOf(ev)
      if (!sessionID) return
      if (ev.type === 'session.error') {
        failed.add(sessionID)
        clearTimeout(timers.get(sessionID))
        timers.delete(sessionID)
        return
      }
      if (ev.type === 'session.status' && !isIdle(ev)) {
        // Empieza otro turno (de la persona o de otra vía): olvida el error anterior y cualquier comprobación en espera.
        failed.delete(sessionID)
        clearTimeout(timers.get(sessionID))
        timers.delete(sessionID)
        return
      }
      if (!isIdle(ev)) return
      if (failed.delete(sessionID)) return log({ sessionID, sent: false, reason: 'error' })
      clearTimeout(timers.get(sessionID))
      timers.set(
        sessionID,
        setTimeout(() => {
          timers.delete(sessionID)
          void check(sessionID, directory)
        }, delayMs)
      )
    },
    dispose(): void {
      for (const t of timers.values()) clearTimeout(t)
      timers.clear()
    }
  }
}

// ───────────── Registro único para Chat y Code (comparten el motor principal y su stream) ─────────────

const registered: VideoReminderMode[] = []
let shared: ReturnType<typeof createVideoReminder> | null = null

/** Registra un modo. El primero crea el detector y lo engancha al stream de eventos que se le pase. */
export function registerVideoReminderMode(
  mode: VideoReminderMode,
  subscribe: (listener: (ev: OcEvent, directory: string) => void) => () => void
): void {
  if (registered.some((m) => m.name === mode.name)) return
  registered.push(mode)
  if (shared) return
  shared = createVideoReminder(() => registered, {
    onDecision: (l) => {
      if (import.meta.env.DEV) console.info('[video-reminder]', l.mode ?? '-', l.sent ? 'enviado' : l.reason)
    }
  })
  const instance = shared
  try {
    subscribe((ev, dir) => instance.onEvent(ev, dir))
  } catch {
    // Sin stream de eventos (p. ej. un módulo simulado en pruebas): el siguiente modo que se registre lo vuelve a intentar.
    instance.dispose()
    shared = null
  }
}
