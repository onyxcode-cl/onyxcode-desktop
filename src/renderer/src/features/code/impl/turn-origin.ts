/**
 * Permisos de un turno iniciado desde otra superficie tras Detener en esta (F8-B546). Común a Chat, Code y Overdrive.
 *
 * La marca de «detenida» de esta ventana no se quita: solo se exceptúa, solicitud a solicitud, la que demuestra venir de un envío
 * explícito posterior a la última parada. La prueba la guarda main (`main/opencode/turn-origin.ts`). Sin ella se rechaza como siempre.
 */
import type { Message, Part } from '@opencode-ai/sdk/v2/client'
import { api } from '../../../lib/api'
import type { OpencodeClient } from '../../../lib/opencode'
import { laterHelperRequest } from './child-sessions'

interface Request {
  id: string
  sessionID: string
  tool?: { messageID: string; callID: string }
}
type Entry = { info: Message; parts: Part[] }
/** De dónde se lee la prueba: el cliente y la carpeta de la propia solicitud. */
interface Source {
  client: OpencodeClient
  directory: string
  parentOf: (sessionID: string) => string | undefined
}

const MAX = 512
/** Última parada pedida aquí, por sesión. `noted`: main confirmó que retiró lo anterior; si no llegó a saberlo, no hay prueba válida. */
const stops = new Map<string, { at: number; noted: Promise<boolean> }>()
/** Solicitudes ya comprobadas. Una parada posterior de su conversación o de su ayudante las retira. */
const admitted = new Map<string, { root: string; sessionID: string; client: symbol; tool: string }>()
const clients = new WeakMap<OpencodeClient, symbol>()
const checking = new WeakMap<OpencodeClient, Set<string>>()
const denied = new WeakMap<OpencodeClient, Map<string, true>>()

// Una lista atrasada puede repetir la misma petición después de que un envío local quite la parada.
// Cada cliente conserva el bloqueo hasta verificar el origen, incluso si cambia el detalle de la herramienta.
export function heldTurn(client: OpencodeClient | null | undefined, id: string): boolean {
  return !!client && (checking.get(client)?.has(id) === true || denied.get(client)?.has(id) === true)
}
const toolKey = (p: Request) => JSON.stringify([p.tool?.messageID, p.tool?.callID])
export const stopMarker = (id: string): unknown => stops.get(id)

function put<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > MAX) map.delete(map.keys().next().value!)
}

/** Solo para un envío que pidió la persona. Sin respuesta de main sale igual, sin acreditar. `fullAccess`: lo alcanza toda parada del control. */
export async function startTurn(sessionID: string, fullAccess = false): Promise<{ messageID?: string }> {
  try {
    const r = await api.invoke('turns:start', fullAccess ? { sessionID, fullAccess } : { sessionID })
    return r?.ok && r.data ? { messageID: r.data } : {}
  } catch {
    return {}
  }
}

/** Se llama al marcar la parada, antes de abortar. */
export function noteStop(sessionID: string): void {
  const noted = (async () => (await api.invoke('turns:stop', { sessionID }))?.ok === true)().catch(() => false)
  put(stops, sessionID, { at: Date.now(), noted })
  for (const [id, p] of admitted) if (p.root === sessionID || p.sessionID === sessionID) admitted.delete(id)
}

export function isLaterTurn(request: Request, root: string, client?: OpencodeClient | null): boolean {
  const entry = admitted.get(request.id)
  return (
    !!entry &&
    !!client &&
    entry.client === clients.get(client) &&
    entry.root === root &&
    entry.sessionID === request.sessionID &&
    entry.tool === toolKey(request)
  )
}

/** ¿Main ya acreditó, para esta conexión, un turno de la conversación posterior a su última parada? Solo informa: no admite nada nuevo. */
export function laterTurnAdmitted(client: OpencodeClient, root: string): boolean {
  const token = clients.get(client)
  return !!token && [...admitted.values()].some((p) => p.root === root && p.client === token)
}

/** El mensaje tal como lo tiene el motor. No sirve la copia de la ventana: puede faltar o estar atrasada tras perder los eventos. */
async function read({ client, directory }: Source, sessionID: string, messageID: string): Promise<Entry | undefined> {
  const m = (await client.session.message({ sessionID, messageID, directory })).data
  return m?.info.id === messageID && m.info.sessionID === sessionID ? m : undefined
}

/**
 * Llamada `task` de la madre que hizo ESTE encargo. Con `task_id` la misma hija recibe varios: cuentan las que empezaron antes de que
 * existiera y piden lo mismo. Si queda más de una no se sabe de cuál viene, y no se atribuye a ninguna.
 */
function callOf(order: Entry, calls: readonly Entry[]): Entry | undefined {
  const texts = order.parts.flatMap((p) => (p.type === 'text' && !p.synthetic ? [p.text] : []))
  const found = calls.flatMap((m) =>
    m.parts
      .filter((p) => {
        if (p.type !== 'tool' || p.tool !== 'task' || !('metadata' in p.state) || !('time' in p.state)) return false
        const { input, metadata, time } = p.state
        const prompt = input.prompt
        return (
          metadata?.sessionId === order.info.sessionID &&
          time.start <= order.info.time.created &&
          typeof prompt === 'string' &&
          !!prompt &&
          texts.some((text) => text.endsWith(prompt))
        )
      })
      .map(() => m)
  )
  return found.length === 1 ? found[0] : undefined
}

/** Una continuación automática no es un envío de la persona. Si el motor guardó el enlace completo,
 * valida el pedido y el marcador en la misma conversación antes de preguntar por el id original. */
async function originalAfterCompaction(source: Source, root: string, id: string): Promise<string | undefined> {
  const next = await read(source, root, id)
  if (next?.info.role !== 'user') return
  const links = next.parts.flatMap((p) =>
    p.type === 'text' && p.synthetic && !p.ignored && p.metadata?.compaction_continue === true && !p.metadata.lazunox_detenido
      ? [p.metadata]
      : []
  )
  if (links.length !== 1 || next.parts.some((p) => p.type === 'text' && (p.metadata?.lazunox_detenido || !p.synthetic))) return
  const { lazunox_pedido_original: original, lazunox_compactacion: marker } = links[0]
  if (typeof original !== 'string' || typeof marker !== 'string' || !original || !marker || new Set([id, original, marker]).size !== 3)
    return
  const [order, mark] = await Promise.all([read(source, root, original), read(source, root, marker)])
  if (order?.info.role !== 'user' || mark?.info.role !== 'user') return
  if (!(order.info.time.created < mark.info.time.created && mark.info.time.created < next.info.time.created)) return
  if (!mark.parts.some((p) => p.type === 'compaction' && p.auto === true)) return
  if (order.parts.some((p) => p.type === 'compaction' || (p.type === 'text' && p.metadata?.lazunox_detenido))) return
  return original
}

/** Mensaje de la raíz del que sale la solicitud. La de un ayudante sube, encargo a encargo, por las llamadas que lo lanzaron. */
async function turnOf(p: Request, root: string, stoppedAt: number, source: Source): Promise<string | undefined> {
  if (!p.tool) return undefined
  let sessionID = p.sessionID
  let answer = await read(source, sessionID, p.tool.messageID)
  for (let depth = 0; depth <= 5; depth++) {
    if (answer?.info.role !== 'assistant' || answer.info.summary) return undefined
    if (sessionID === root) return answer.info.parentID
    const order = await read(source, sessionID, answer.info.parentID)
    const request = { sessionID, tool: { messageID: answer.info.id, callID: p.tool.callID } }
    const cut = Math.max(stoppedAt, stops.get(sessionID)?.at ?? 0)
    const parent = source.parentOf(sessionID)
    if (!order || !parent || !laterHelperRequest(request, [order, answer], cut)) return undefined
    answer = callOf(order, (await source.client.session.messages({ sessionID: parent, directory: source.directory })).data ?? [])
    sessionID = parent
  }
  return undefined
}

/**
 * Comprueba una solicitud de una conversación detenida aquí. Falso = no hay nada que consultar y se rechaza ya. Verdadero = `done`
 * dirá si es de un envío posterior; hasta entonces sigue contando como detenida y no se puede aprobar.
 */
export function checkLaterTurn(p: Request, root: string, source: Source, done: (later: boolean) => void): boolean {
  const stop = stops.get(root)
  const own = stops.get(p.sessionID)
  const pending = checking.get(source.client) ?? new Set<string>()
  if (pending.has(p.id)) return true
  if (denied.get(source.client)?.has(p.id)) return false
  if (!stop || !p.tool?.messageID || !p.tool.callID || typeof source.client.session?.message !== 'function') return false
  pending.add(p.id)
  checking.set(source.client, pending)
  const token = clients.get(source.client) ?? Symbol()
  clients.set(source.client, token)
  const ask = async (): Promise<boolean> => {
    // Primero la parada: preguntar antes de que main la conozca daría por bueno el turno que se está deteniendo.
    if (!(await stop.noted)) return false
    const messageID = await turnOf(p, root, stop.at, source)
    if (!messageID) return false
    let r = await api.invoke('turns:check', { sessionID: root, messageID })
    if (r?.ok && r.data === false && stops.get(root) === stop && stops.get(p.sessionID) === own) {
      const original = await originalAfterCompaction(source, root, messageID)
      if (!original || stops.get(root) !== stop || stops.get(p.sessionID) !== own) return false
      r = await api.invoke('turns:check', { sessionID: root, messageID: original })
    }
    // Todo lo anterior esperó: solo vale si entretanto no se detuvo otra vez.
    return r?.ok === true && r.data === true && stops.get(root) === stop && stops.get(p.sessionID) === own
  }
  void ask()
    .catch(() => false)
    .then((later) => {
      pending.delete(p.id)
      later = later && stops.get(root) === stop && stops.get(p.sessionID) === own
      if (later) put(admitted, p.id, { root, sessionID: p.sessionID, client: token, tool: toolKey(p) })
      else {
        const closed = denied.get(source.client) ?? new Map<string, true>()
        put(closed, p.id, true)
        denied.set(source.client, closed)
      }
      done(later)
    })
  return true
}
