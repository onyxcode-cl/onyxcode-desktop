import type { TasksConnection } from '@shared/ipc-tasks'
import { sdkDirOf } from './path-map'
import type { PermissionRequest } from '@opencode-ai/sdk/v2/client'
import { rootOf } from '../../../lib/session-root'
import { useSessions } from '../../../stores/sessions'
import { helperStopTime, laterHelperRequest } from '../../code/impl/child-sessions'
import { heldTurn, isLaterTurn, noteStop } from '../../code/impl/turn-origin'
import type { OpencodeClient } from '../../../lib/opencode'

// Las respuestas pendientes pertenecen a una sola conexión. Al reconectar solo se copian los cortes y cierres.
const cycles = new WeakMap<
  OpencodeClient,
  { stopped: Map<string, symbol>; helperCut: Map<string, { root: string; at: number }>; closed: Set<string> }
>()

export function permissionCycle(client: OpencodeClient) {
  const current = cycles.get(client)
  if (current) return current
  const cycle = {
    stopped: new Map<string, symbol>(),
    helperCut: new Map<string, { root: string; at: number }>(),
    closed: new Set<string>()
  }
  cycles.set(client, cycle)
  return cycle
}

/** El cliente nuevo solo cambia el transporte de las mismas tareas: comparte las paradas, también para un envío que ya las estaba mirando. */
export function sharePermissionCycle(from: OpencodeClient, to: OpencodeClient): void {
  cycles.set(to, permissionCycle(from))
}

export function closeRequest(client: OpencodeClient, id: string): boolean {
  const { closed } = permissionCycle(client)
  if (closed.has(id)) return false
  closed.add(id)
  // Recuerda solo los cierres recientes para filtrar ecos SSE y respuestas fuera de orden.
  if (closed.size > 512) closed.delete(closed.values().next().value!)
  return true
}

export function rejectStopped(client: OpencodeClient, directory: string, requestID: string): void {
  if (!closeRequest(client, requestID)) return
  // El motor nuevo ya elimina la solicitud. El rechazo es redundante y cubre también las versiones anteriores.
  void client.permission.reply({ requestID, directory, reply: 'reject' }).catch(() => undefined)
}

// Una hija reusada puede tener a la vez una petición del encargo nuevo y un eco del anterior.
// No se borra la parada ni se concede acceso automático al recibir un permiso.
export function isStoppedRequest(client: OpencodeClient, request: PermissionRequest): boolean {
  const { stopped, helperCut } = permissionCycle(client)
  const { sessions, messages } = useSessions.getState()
  const id = request.sessionID
  const root = rootOf(sessions, id, 5)
  if (heldTurn(client, request.id)) return true
  if (isLaterTurn(request, root, client)) return false
  if (stopped.has(root)) return true
  const cut = helperCut.get(id)
  if (!cut) return stopped.has(id)
  return cut.root !== root || !laterHelperRequest(request, messages[id], cut.at)
}

// Las solicitudes de las hijas pueden llegar después de un envío nuevo a la raíz.
// Solo se marcan las ya conocidas en esta conexión, incluidas las de primer plano.
export function stopTaskApprovals(client: OpencodeClient, ids: ReadonlySet<string>, mark?: symbol, at = Date.now()): void {
  const { stopped, helperCut } = permissionCycle(client)
  const { sessions, messages } = useSessions.getState()
  for (const id of ids) {
    stopped.set(id, mark ?? Symbol())
    noteStop(id)
  }
  for (const [id, session] of Object.entries(sessions)) {
    if (!session?.parentID) continue
    const root = rootOf(sessions, id, 5)
    if (root === id || !(ids.has(root) || ids.has(id))) continue
    helperCut.set(id, { root, at: helperStopTime(messages[id], id, at) })
  }
}

/** Solo una cadena completa, del mismo motor y carpeta, puede ofrecer acciones de aprobación en el celular. */
export function knownTaskRoot(sessionID: string, conn: TasksConnection | null): string | undefined {
  if (!conn) return
  const { sessions, sessionSource } = useSessions.getState()
  const directory = sdkDirOf(conn, conn.folder)
  let id = sessionID
  for (let depth = 0; depth <= 5; depth++) {
    const session = sessions[id]
    if (!session || session.id !== id || sessionSource[id] !== conn.baseUrl || session.directory !== directory) return
    if (!session.parentID) return id
    id = session.parentID
  }
  return undefined
}

// Un motor anterior puede seguir listando solicitudes rechazadas tras una desconexión.
// Se conservan solo decisiones negativas, sin retener clientes, secretos ni promesas de otra conexión.
const previous = new Map<string, ReturnType<typeof permissionCycle>>()
export function bindPermissionCycle(client: OpencodeClient, conn: TasksConnection): void {
  const key = JSON.stringify([conn.baseUrl, conn.folder, sdkDirOf(conn, conn.folder), !!conn.fullAccess])
  const prior = previous.get(key)
  const next = permissionCycle(client)
  if (prior) {
    for (const [id, token] of prior.stopped) next.stopped.set(id, token)
    for (const [id, cut] of prior.helperCut) next.helperCut.set(id, cut)
    for (const id of prior.closed) next.closed.add(id)
    previous.delete(key)
  }
  previous.set(key, next)
  if (previous.size > 32) previous.delete(previous.keys().next().value!)
}
