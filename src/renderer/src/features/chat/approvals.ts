import { create } from 'zustand'
import type { PermissionRequest, PermissionV2Request } from '@opencode-ai/sdk/v2/client'
import type { ApprovalMode } from '@shared/approval-mode'
import { chatApprovalMode, chatApprovalUpdate, chatNetworkTools, shownChatApproval } from '@shared/chat-approvals'
import { approvalTracker, canApproveChatWeb } from '../../lib/approval-requests'
import { PERMISSION_REPLACE_BODY } from '@shared/permission-rules'
import { t } from '@shared/i18n'
import { useServer } from '../../stores/server'
import { flushPendingDeltas, useSessions, MAIN_SOURCE } from '../../stores/sessions'
import { sameDir } from '../../lib/same-directory'
import { sendNotification } from '../../lib/notify'
import { isLiveColumn } from '../../lib/live-column'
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

/**
 * Conversación de Chat que decide por `id`: ella misma o, si es un ayudante, su madre directa. El parentesco tiene que ser el que dice
 * el motor (`parentID`), con la madre conocida, raíz, del mismo servidor y en la misma carpeta. Ante cualquier duda no hay madre.
 */
export function chatApprovalRoot(id: string): string | undefined {
  if (owned(id)) return id
  const { sessions, sessionSource } = useSessions.getState()
  const child = sessions[id]
  if (!child?.parentID || !owned(child.parentID) || (sessionSource[id] ?? MAIN_SOURCE) !== MAIN_SOURCE) return undefined
  return sameDir(child.directory, sessions[child.parentID].directory) ? child.parentID : undefined
}

/** Conversaciones que la persona siguió desde esta ventana aunque sus reglas no sean las de Chat (el celular no puede cambiarlas). */
const continued = new Set<string>()
export function continueChat(id: string): void {
  continued.add(id)
}

/**
 * Modo con el que se contesta por una conversación raíz. Mientras una rutina corre, contesta el planificador: su sesión no lleva el
 * modo de Chat y queda fuera hasta que la persona escribe en ella (la rutina solo envía el primer mensaje).
 */
function answeringMode(root: string): ApprovalMode | undefined {
  const { sessions, messages } = useSessions.getState()
  const { permission, title } = sessions[root]
  const mode = chatApprovalMode(permission)
  if (mode) return mode
  const byPerson = continued.has(root) || (messages[root] ?? []).filter((m) => m.info.role === 'user').length > 1
  return byPerson || (!permission?.length && !title?.startsWith('⏰')) ? shownChatApproval(permission) : undefined
}

/** Columna de una comparación sin elegir: la contesta su propia vista. La elegida ya es una conversación normal. */
function inLiveCompare(root: string): boolean {
  return isLiveColumn(useSessions.getState().sessions[root])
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
    (st.status[id] ?? 'idle') !== 'idle'
  ) {
    throw new Error(t('code.mode.chat.failed'))
  }
  if (chatApprovalMode(session.permission) === mode) return
  useChatApprovals.setState({ saving: id })
  try {
    const result = await client.session.update({
      sessionID: id,
      directory: connection.chatDirectory,
      permission: chatApprovalUpdate(mode, session.permission),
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
  if (!client || !connection || !chatApprovalRoot(request.sessionID) || useChatApprovals.getState().pending[request.id] !== request) return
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
  if (tracker.resolved(useServer.getState().client, p.id) || !chatNetworkTools.includes(p.permission)) return false
  const root = chatApprovalRoot(p.sessionID)
  // Un ayudante solo consulta la web: buscar fotos o música es de la conversación.
  if (!root || (root !== p.sessionID && p.permission !== 'webfetch' && p.permission !== 'websearch')) return false
  return !!answeringMode(root)
}

/** ¿Se contesta sola? En «Acceso completo» el ayudante no pregunta; la conversación misma no llega aquí porque su agente ya lo permite. */
function answersItself(p: Request, root: string): boolean {
  if (isRemoteSurface() || inLiveCompare(root)) return false
  const mode = answeringMode(root)
  if (mode === 'bypass') return root !== p.sessionID
  return (
    mode === 'auto' &&
    canApproveChatWeb(p, () => {
      flushPendingDeltas()
      return useSessions.getState().messages[p.sessionID]
    })
  )
}

/** Mismo aviso que Code y Overdrive. `sendNotification` calla si la ventana tiene el foco; la lista y el Dock conservan la marca. */
const notified = new Set<string>()
function notifyWaiting(p: Request, root: string): void {
  if (notified.has(p.id) || inLiveCompare(root)) return
  if (notified.size >= 1000) notified.delete(notified.values().next().value!)
  notified.add(p.id)
  const title = t(root === p.sessionID ? 'chat.notify.approval' : 'chat.notify.approvalSub')
  sendNotification(title, useSessions.getState().sessions[root]?.title || t('chat.newConversation'), { mode: 'chat', id: root })
}

export function receiveChatApproval(p: Request, verifiedDirectory = true): void {
  if (p.api === 'v2' && isRemoteSurface()) return
  if (!belongsToChat(p) || useChatApprovals.getState().pending[p.id]) return
  const root = chatApprovalRoot(p.sessionID)!
  useChatApprovals.setState((s) => ({ pending: { ...s.pending, [p.id]: p } }))
  if (!verifiedDirectory || !answersItself(p, root)) return notifyWaiting(p, root)
  void answerChatApproval(p, 'once').then(() => {
    // La respuesta automática no llegó: queda la tarjeta y se avisa como cualquier otra.
    if (useChatApprovals.getState().pending[p.id] === p) notifyWaiting(p, root)
  })
}

/** Conversaciones con un permiso esperando a la persona (la madre, si lo pide su ayudante). */
export function chatsWaiting(pending: ApprovalState['pending']): Set<string> {
  const ids = new Set<string>()
  for (const p of Object.values(pending)) {
    const root = chatApprovalRoot(p.sessionID)
    if (root && !inLiveCompare(root)) ids.add(root)
  }
  return ids
}

/** La lista de conversaciones no trae ayudantes: al reabrir la app se pide la sesión de cada solicitud desconocida. */
async function loadRequestSessions(requests: Request[], directory: string): Promise<void> {
  const { client } = useServer.getState()
  const known = useSessions.getState().sessions
  const missing = new Set(requests.filter((p) => chatNetworkTools.includes(p.permission) && !known[p.sessionID]).map((p) => p.sessionID))
  await Promise.all(
    [...missing].map(async (sessionID) => {
      const result = await Promise.resolve()
        .then(() => client?.session.get({ sessionID, directory }))
        .catch(() => undefined)
      if (client === useServer.getState().client && result?.data?.id === sessionID && result.data.parentID)
        useSessions.getState().upsertSession(result.data)
    })
  )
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
  const open: Request[] = [...(classic ?? []), ...(modern ?? []).map(fromV2)]
  await loadRequestSessions(open, directory)
  if (client !== useServer.getState().client) return
  const server = open.filter(belongsToChat)
  useChatApprovals.setState((s) => ({
    pending: reconcilePending({ before, cur: s.pending, server, inScope: (r) => (r.api === 'v2' ? !!modern : !!classic) })
  }))
  // «Acceso completo» no pregunta tampoco al reabrir: el ayudante se quedaría esperando algo que la persona ya decidió.
  for (const p of server) {
    const root = chatApprovalRoot(p.sessionID)
    if (root && useChatApprovals.getState().pending[p.id] === p && answeringMode(root) === 'bypass' && answersItself(p, root))
      void answerChatApproval(p, 'once')
  }
}
