import { create } from 'zustand'
import type { PermissionRequest, PermissionV2Request } from '@opencode-ai/sdk/v2/client'
import type { ApprovalMode } from '@shared/approval-mode'
import { chatApprovalMode, chatApprovalRules, chatNetworkTools } from '@shared/chat-approvals'
import { approvalTracker, canApproveChatWeb } from '../../lib/approval-requests'
import { PERMISSION_REPLACE_BODY } from '@shared/permission-rules'
import { t } from '@shared/i18n'
import { useServer } from '../../stores/server'
import { flushPendingDeltas, useSessions, MAIN_SOURCE } from '../../stores/sessions'
import { sameDir } from '../../lib/same-directory'
import { isRemoteSurface } from '../../lib/platform'
import { reconcilePending } from '../../lib/session-reducer'
import { useChat } from './store'

type Request = PermissionRequest & { api?: 'v2' }
export function fromV2(p: PermissionV2Request): Request {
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

interface ApprovalState {
  draft: ApprovalMode
  pending: Record<string, Request>
  saving: string | null
}

export const useChatApprovals = create<ApprovalState>(() => ({ draft: 'auto', pending: {}, saving: null }))

function owned(id: string): boolean {
  const { sessions, sessionSource } = useSessions.getState()
  const current = sessions[id]
  return (
    !!current &&
    !current.parentID &&
    (sessionSource[id] ?? MAIN_SOURCE) === MAIN_SOURCE &&
    sameDir(current.directory, useServer.getState().connection?.chatDirectory)
  )
}

export async function selectChatApproval(id: string | null, mode: ApprovalMode): Promise<void> {
  const { client, connection } = useServer.getState()
  if (isRemoteSurface()) throw new Error(t('code.mode.chat.failed'))
  if (!id) {
    useChatApprovals.setState({ draft: mode })
    return
  }
  const st = useSessions.getState()
  const session = st.sessions[id]
  if (
    !client ||
    !connection ||
    !owned(id) ||
    useChat.getState().activeSessionId !== id ||
    useChatApprovals.getState().saving ||
    (st.status[id] ?? 'idle') !== 'idle' ||
    (session.permission?.length && !chatApprovalMode(session.permission))
  ) {
    throw new Error(t('code.mode.chat.failed'))
  }
  if (chatApprovalMode(session.permission) === mode) return
  useChatApprovals.setState({ saving: id })
  try {
    const result = await client.session.update({
      sessionID: id,
      directory: connection.chatDirectory,
      permission: chatApprovalRules(mode),
      ...PERMISSION_REPLACE_BODY
    })
    if (
      client !== useServer.getState().client ||
      !owned(id) ||
      result.error ||
      result.data?.id !== id ||
      chatApprovalMode(result.data.permission) !== mode
    )
      throw new Error(t('code.mode.chat.failed'))
    useSessions.getState().upsertSession(result.data)
  } finally {
    useChatApprovals.setState({ saving: null })
  }
}

const tracker = approvalTracker()
export function clearChatApproval(requestID: string): void {
  tracker.finish(useServer.getState().client, requestID)
  useChatApprovals.setState((s) => {
    if (!s.pending[requestID]) return s
    const pending = { ...s.pending }
    delete pending[requestID]
    return { pending }
  })
}

export async function answerChatApproval(request: Request, reply: 'once' | 'reject'): Promise<void> {
  const { client, connection } = useServer.getState()
  if (!client || !connection || !owned(request.sessionID) || useChatApprovals.getState().pending[request.id] !== request) return
  if (!tracker.begin(client, request.id)) return
  try {
    const result =
      request.api === 'v2'
        ? await client.v2.session.permission.reply({ sessionID: request.sessionID, requestID: request.id, reply })
        : await client.permission.reply({ directory: connection.chatDirectory, requestID: request.id, reply })
    if (client !== useServer.getState().client) return
    if (result.error || (request.api !== 'v2' && result.data !== true)) throw new Error(t('code.mode.chat.failed'))
    clearChatApproval(request.id)
  } catch {
    if (client === useServer.getState().client && useChatApprovals.getState().pending[request.id])
      useSessions.getState().setError(request.sessionID, t('code.mode.chat.failed'))
  } finally {
    tracker.release(client, request.id)
  }
}

function belongsToChat(p: PermissionRequest): boolean {
  return (
    !tracker.resolved(useServer.getState().client, p.id) &&
    owned(p.sessionID) &&
    chatNetworkTools.includes(p.permission) &&
    !!chatApprovalMode(useSessions.getState().sessions[p.sessionID]?.permission)
  )
}

export function receiveChatApproval(p: Request, verifiedDirectory = true): void {
  if (p.api === 'v2' && isRemoteSurface()) return
  if (!belongsToChat(p) || useChatApprovals.getState().pending[p.id]) return
  useChatApprovals.setState((s) => ({ pending: { ...s.pending, [p.id]: p } }))
  if (
    !verifiedDirectory ||
    useSessions.getState().sessions[p.sessionID]?.metadata?.compare ||
    isRemoteSurface() ||
    chatApprovalMode(useSessions.getState().sessions[p.sessionID].permission) !== 'auto'
  )
    return
  if (
    canApproveChatWeb(p, () => {
      flushPendingDeltas()
      return useSessions.getState().messages[p.sessionID]
    })
  )
    void answerChatApproval(p, 'once')
}

/** Al reconectar no se vuelve a aprobar ninguna acción, solo se recuperan solicitudes aún abiertas. */
export async function loadChatApprovals(): Promise<void> {
  const { client, connection } = useServer.getState()
  if (!client || !connection) return
  const before = useChatApprovals.getState().pending
  const directory = connection.chatDirectory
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
  if (client !== useServer.getState().client) return
  const classic = Array.isArray(v1?.data) ? v1.data : undefined
  const modern = Array.isArray(v2?.data?.data) ? v2.data.data : undefined
  const server: Request[] = [...(classic ?? []), ...(modern ?? []).map(fromV2)].filter(belongsToChat)
  useChatApprovals.setState((s) => ({
    pending: reconcilePending({ before, cur: s.pending, server, inScope: (r) => (r.api === 'v2' ? !!modern : !!classic) })
  }))
}
