import { create } from 'zustand'
import type { ApprovalMode } from '@shared/approval-mode'
import { approvalLineage, chatApprovalMode, chatApprovalUpdate, chatNetworkTools, shownChatApproval } from '@shared/chat-approvals'
import {
  approvals,
  canApproveChatWeb,
  listOpenRequests,
  loadApprovalLineage,
  type ApprovalRequest as Request
} from '../../lib/approval-requests'
import { PERMISSION_REPLACE_BODY } from '@shared/permission-rules'
import { t } from '@shared/i18n'
import { permissionClosed } from '../../lib/permission-closed'
import { useServer } from '../../stores/server'
import { flushPendingDeltas, useSessions, MAIN_SOURCE } from '../../stores/sessions'
import { sameDir } from '../../lib/same-directory'
import { sendNotification } from '../../lib/notify'
import { approvalOwnerOf } from '../../lib/live-column'
import { isRemoteSurface } from '../../lib/platform'
import { reconcilePending } from '../../lib/session-reducer'
import { helperStopTime, laterHelperRequest } from '../code/impl/child-sessions'
import { checkLaterTurn, heldTurn, isLaterTurn, noteStop } from '../code/impl/turn-origin'
import { useChat } from './store'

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

const lineageOf = (id: string): ReturnType<typeof approvalLineage> => approvalLineage(id, useSessions.getState().sessions, sameDir)

/**
 * Conversación de Chat que decide por `id`: ella misma o la raíz de la que cuelga su ayudante. El parentesco tiene que ser el que dice el
 * motor (`parentID`), con toda la cadena conocida, en la misma carpeta y del mismo servidor. Ante cualquier duda no hay raíz.
 */
export function chatApprovalRoot(id: string): string | undefined {
  const { root } = lineageOf(id)
  return root && owned(root) && (useSessions.getState().sessionSource[id] ?? MAIN_SOURCE) === MAIN_SOURCE ? root : undefined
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

const ownerOf = (root: string): ReturnType<typeof approvalOwnerOf> => approvalOwnerOf(useSessions.getState().sessions[root])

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

export function clearChatApproval(requestID: string): void {
  approvals.finish(useServer.getState().client, requestID)
  useChatApprovals.setState((s) => {
    if (!s.pending[requestID]) return s
    const pending = { ...s.pending }
    delete pending[requestID]
    return { pending }
  })
}

// Una respuesta vieja no puede abrir una tarjeta ni autorizar al ayudante de una conversación detenida.
const stopped = new WeakMap<object, Map<string, number>>()
const isStopped = (root: string, p: Request): boolean => {
  const client = useServer.getState().client
  if (heldTurn(client, p.id)) return true
  if (isLaterTurn(p, root, client)) return false
  const ids = client && stopped.get(client)
  if (ids?.has(root)) return true
  const at = ids?.get(p.sessionID)
  return at !== undefined && !laterHelperRequest(p, useSessions.getState().messages[p.sessionID], at)
}
export function resumeChatApprovals(root: string): boolean {
  const client = useServer.getState().client
  return !!client && !!stopped.get(client)?.delete(root)
}
export async function stopChatApprovals(id: string, client = useServer.getState().client): Promise<void> {
  if (!client || client !== useServer.getState().client) return
  const ids = stopped.get(client) ?? new Map<string, number>()
  const at = Date.now()
  const { messages } = useSessions.getState()
  ids.set(id, helperStopTime(messages[id], id, at))
  noteStop(id)
  // Reanudar la raíz no debe autorizar ecos de sus ayudantes, incluidos los que no tienen trabajo en segundo plano.
  if (owned(id)) {
    for (const session of Object.values(useSessions.getState().sessions)) {
      if (session.parentID && chatApprovalRoot(session.id) === id) ids.set(session.id, helperStopTime(messages[session.id], session.id, at))
    }
  }
  stopped.set(client, ids)
  const mine = Object.values(useChatApprovals.getState().pending).filter((p) => {
    const root = waitingRoot(p)
    return root && (root === id || p.sessionID === id)
  })
  await Promise.allSettled(mine.map((p) => answerChatApproval(p, 'reject')))
}

export async function answerChatApproval(request: Request, reply: 'once' | 'reject'): Promise<void> {
  const { client, connection } = useServer.getState()
  const root = waitingRoot(request)
  if (!client || !connection || !root || useChatApprovals.getState().pending[request.id] !== request) return
  const canceled = isStopped(root, request)
  if (canceled && reply !== 'reject') return
  if (!approvals.begin(client, request.id)) return
  try {
    const result =
      request.api === 'v2'
        ? await client.v2.session.permission.reply({ sessionID: request.sessionID, requestID: request.id, reply })
        : await client.permission.reply({ directory: connection.chatDirectory, requestID: request.id, reply })
    if (client !== useServer.getState().client) return
    if (permissionClosed(result)) return clearChatApproval(request.id)
    if (result.error || (request.api !== 'v2' && result.data !== true)) throw new Error(t('code.mode.chat.failed'))
    clearChatApproval(request.id)
  } catch (err) {
    if (client !== useServer.getState().client || !useChatApprovals.getState().pending[request.id]) return
    if (permissionClosed(err)) return clearChatApproval(request.id)
    if (canceled || isStopped(root, request)) clearChatApproval(request.id)
    useSessions.getState().setError(root, t('code.mode.chat.failed'))
  } finally {
    approvals.release(client, request.id)
  }
}

/** De una conversación detenida aquí: se rechaza, salvo que venga de un envío posterior hecho desde otra superficie. */
function settleStopped(p: Request, root: string, admit: (p: Request) => void): void {
  const { client, connection } = useServer.getState()
  const decide = (later: boolean): void => {
    const current = useChatApprovals.getState().pending[p.id]
    if (!current || client !== useServer.getState().client || current.sessionID !== p.sessionID) return
    if (later && isLaterTurn(current, root, client)) admit(current)
    else void answerChatApproval(current, 'reject')
  }
  const parentOf = (id: string): string | undefined => useSessions.getState().sessions[id]?.parentID
  if (!client || !connection || !checkLaterTurn(p, root, { client, directory: connection.chatDirectory, parentOf }, decide)) decide(false)
}

function belongsToChat(p: Request): boolean {
  if (approvals.resolved(useServer.getState().client, p.id) || !chatNetworkTools.includes(p.permission)) return false
  const root = chatApprovalRoot(p.sessionID)
  // Un ayudante solo consulta la web: buscar fotos o música es de la conversación.
  if (!root || (root !== p.sessionID && p.permission !== 'webfetch' && p.permission !== 'websearch')) return false
  return !!answeringMode(root)
}

/** Conversación que espera por esta solicitud. Las de una columna sin elegir se guardan, pero las muestra y contesta su propia vista. */
export function waitingRoot(p: Request): string | undefined {
  const root = belongsToChat(p) ? chatApprovalRoot(p.sessionID) : undefined
  return root && ownerOf(root) !== 'compare' ? root : undefined
}

/** ¿Se contesta sola? En «Acceso completo» el ayudante no pregunta; la conversación misma no llega aquí porque su agente ya lo permite. */
function answersItself(p: Request, root: string): boolean {
  // Con el modo cambiándose no se sabe cuál vale. El ayudante de un ayudante se muestra en su raíz, pero no hereda su modo.
  if (isRemoteSurface() || ownerOf(root) !== 'chat' || useChatApprovals.getState().saving === root) return false
  if (lineageOf(p.sessionID).depth > 1) return false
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
  if (notified.has(p.id) || ownerOf(root) === 'compare') return
  if (notified.size >= 1000) notified.delete(notified.values().next().value!)
  notified.add(p.id)
  const title = t(root === p.sessionID ? 'chat.notify.approval' : 'chat.notify.approvalSub')
  sendNotification(title, useSessions.getState().sessions[root]?.title || t('chat.newConversation'), { mode: 'chat', id: root })
}

/** Solicitud de una sesión cuya cadena de madres aún no se conoce completa. */
function isOrphan(p: Request): boolean {
  return (
    !approvals.resolved(useServer.getState().client, p.id) && chatNetworkTools.includes(p.permission) && !!lineageOf(p.sessionID).missing
  )
}

/** Se guarda sin decidir y se piden las sesiones que faltan. Al conocerlas espera a la persona en su conversación: no se aprueba a posteriori. */
const orphans = new Set<string>()
function holdOrphan(p: Request): void {
  orphans.add(p.id)
  useChatApprovals.setState((s) => ({ pending: { ...s.pending, [p.id]: p } }))
  const directory = useServer.getState().connection?.chatDirectory
  if (directory) void loadApprovalLineage(p.sessionID, directory)
}
useSessions.subscribe((s, prev) => {
  if (!orphans.size || s.sessions === prev.sessions) return
  for (const id of [...orphans]) {
    const p = useChatApprovals.getState().pending[id]
    if (p && isOrphan(p)) continue
    orphans.delete(id)
    if (!p) continue
    const root = waitingRoot(p)
    // Objeto nuevo: la tarjeta y el contador del Dock solo miran este almacén.
    useChatApprovals.setState(({ pending: { [id]: _, ...rest } }) => ({ pending: belongsToChat(p) ? { ...rest, [id]: p } : rest }))
    if (root && isStopped(root, p)) settleStopped(p, root, (now) => notifyWaiting(now, root))
    else if (root) notifyWaiting(p, root)
  }
})

export function receiveChatApproval(p: Request, verifiedDirectory = true): void {
  if (p.api === 'v2' && isRemoteSurface()) return
  if (useChatApprovals.getState().pending[p.id]) return
  if (verifiedDirectory && isOrphan(p)) return holdOrphan(p)
  if (!belongsToChat(p)) return
  const root = chatApprovalRoot(p.sessionID)!
  useChatApprovals.setState((s) => ({ pending: { ...s.pending, [p.id]: p } }))
  const decide = (now: Request): void => decideChatApproval(now, root, verifiedDirectory)
  if (isStopped(root, p) && waitingRoot(p)) return settleStopped(p, root, decide)
  decide(p)
}

function decideChatApproval(p: Request, root: string, verifiedDirectory: boolean): void {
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
    const root = waitingRoot(p)
    if (root) ids.add(root)
  }
  return ids
}

/** Al reconectar no se vuelve a aprobar ninguna acción, solo se recuperan solicitudes aún abiertas. */
export async function loadChatApprovals(): Promise<void> {
  const { client, connection } = useServer.getState()
  if (!client || !connection) return
  const before = useChatApprovals.getState().pending
  const directory = connection.chatDirectory
  const { classic, modern } = await listOpenRequests(client, directory)
  if (client !== useServer.getState().client) return
  const open = [...(classic ?? []), ...(modern ?? [])]
  await Promise.all(open.filter((p) => chatNetworkTools.includes(p.permission)).map((p) => loadApprovalLineage(p.sessionID, directory)))
  if (client !== useServer.getState().client) return
  const server = open.filter((p) => belongsToChat(p) || isOrphan(p))
  for (const p of server) if (isOrphan(p)) orphans.add(p.id)
  useChatApprovals.setState((s) => ({
    pending: reconcilePending({ before, cur: s.pending, server, inScope: (r) => (r.api === 'v2' ? !!modern : !!classic) })
  }))
  // «Acceso completo» no pregunta tampoco al reabrir: el ayudante se quedaría esperando algo que la persona ya decidió.
  for (const p of server) {
    const root = chatApprovalRoot(p.sessionID)
    if (!root || useChatApprovals.getState().pending[p.id] !== p) continue
    const resume = (now: Request): void => {
      if (answeringMode(root) === 'bypass' && answersItself(now, root)) void answerChatApproval(now, 'once')
    }
    if (isStopped(root, p)) settleStopped(p, root, resume)
    else resume(p)
  }
}
