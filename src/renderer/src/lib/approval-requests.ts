import type { PermissionRequest, PermissionV2Request } from '@opencode-ai/sdk/v2/client'
import { isRoutineWebRequest } from '@shared/approval-mode'
import { approvalLineage } from '@shared/chat-approvals'
import { isProtectedPermission } from '@shared/protected-path'
import { useServer } from '../stores/server'
import { useSessions } from '../stores/sessions'
import type { OpencodeClient } from './opencode'
import { isRemoteSurface } from './platform'
import type { MessageEntry } from './session-reducer'

export type ApprovalRequest = PermissionRequest & { api?: 'v2' }

export function fromV2(p: PermissionV2Request): ApprovalRequest {
  return {
    api: 'v2',
    id: p.id,
    sessionID: p.sessionID,
    permission: p.action,
    patterns: p.resources,
    always: p.save ?? [],
    metadata: p.metadata ?? {},
    tool: p.source && { messageID: p.source.messageID, callID: p.source.callID }
  }
}

/** El stream, los reintentos y el listado pueden traer el mismo permiso después de contestarlo. */
export function approvalTracker() {
  const closed = new WeakMap<OpencodeClient, Set<string>>()
  const sending = new WeakMap<OpencodeClient, Set<string>>()
  function resolved(client: OpencodeClient | null, id: string): boolean {
    return !!client && !!closed.get(client)?.has(id)
  }
  function finish(client: OpencodeClient | null, id: string): void {
    if (!client) return
    const ids = closed.get(client) ?? new Set<string>()
    ids.add(id)
    if (ids.size > 1024) ids.delete(ids.values().next().value!)
    closed.set(client, ids)
  }
  function begin(client: OpencodeClient, id: string): boolean {
    if (resolved(client, id)) return false
    const ids = sending.get(client) ?? new Set<string>()
    if (ids.has(id)) return false
    ids.add(id)
    sending.set(client, ids)
    return true
  }
  return { resolved, finish, begin, release: (client: OpencodeClient, id: string) => sending.get(client)?.delete(id) }
}

/** Uno solo para Chat y Comparar: aunque los dos llegaran a contestar la misma solicitud (también a mano), sale una respuesta. */
export const approvals = approvalTracker()

/** Solicitudes abiertas de una carpeta en las dos API. Falta la lista de la API que no respondió: de esa no se puede retirar nada. */
export async function listOpenRequests(
  client: OpencodeClient,
  directory: string
): Promise<{ classic?: ApprovalRequest[]; modern?: ApprovalRequest[] }> {
  const [v1, v2] = await Promise.all([
    Promise.resolve()
      .then(() => client.permission.list({ directory }))
      .catch(() => null),
    // El escritorio recupera ambas API incluso al reabrir sin eventos. La política remota excluye las rutas /api/*.
    isRemoteSurface()
      ? null
      : Promise.resolve()
          .then(() => client.v2.permission.request.list({ location: { directory } }))
          .catch(() => null)
  ])
  return {
    classic: Array.isArray(v1?.data) ? v1.data : undefined,
    modern: Array.isArray(v2?.data?.data) ? v2.data.data.map(fromV2) : undefined
  }
}

/** Pide al motor los eslabones que falten hasta la conversación raíz: la lista de conversaciones no trae ayudantes. */
export async function loadApprovalLineage(sessionID: string, directory: string): Promise<void> {
  const { client } = useServer.getState()
  let asked: string | undefined
  for (;;) {
    // Aquí solo se busca el eslabón que falta; si la cadena es de fiar lo decide quien pregunta por la raíz.
    const { missing } = approvalLineage(sessionID, useSessions.getState().sessions, () => true)
    if (!missing || missing === asked) return
    asked = missing
    const result = await Promise.resolve()
      .then(() => client?.session.get({ sessionID: missing, directory }))
      .catch(() => undefined)
    if (client !== useServer.getState().client || result?.data?.id !== missing) return
    // Pudo llegar por el stream mientras se pedía: lo del stream es más reciente.
    if (!useSessions.getState().sessions[missing]) useSessions.getState().upsertSession(result.data)
  }
}

/** Verifica que el recurso de la petición y el de la llamada del modelo sean el mismo. */
export function canApproveChatWeb(p: PermissionRequest, messages: () => MessageEntry[] | undefined): boolean {
  if (isProtectedPermission(p.metadata) || !isRoutineWebRequest(p.permission, p.patterns)) return false
  const field = p.permission === 'webfetch' ? 'url' : 'query'
  if (p.metadata?.[field] !== p.patterns[0] || p.metadata.command !== undefined) return false
  if (!p.tool) return true
  const part = messages()
    ?.find((entry) => entry.info.id === p.tool?.messageID)
    ?.parts.find((part) => part.type === 'tool' && part.callID === p.tool?.callID)
  return part?.type === 'tool' && part.tool === p.permission && part.state.input?.[field] === p.patterns[0]
}
