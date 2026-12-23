import type { PermissionRequest } from '@opencode-ai/sdk/v2/client'
import { isRoutineWebRequest } from '@shared/approval-mode'
import { isProtectedPermission } from '@shared/protected-path'
import type { OpencodeClient } from './opencode'
import type { MessageEntry } from './session-reducer'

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
