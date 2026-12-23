/**
 * ¿Quién contesta los permisos de esta conversación, Chat o Comparar? Lo sabe `features/compare/store`, que es solo de escritorio y no puede
 * entrar en el arranque del celular: se registra aquí al cargarse. Hasta entonces, una sesión marcada queda en duda y no se contesta sola.
 */
import { approvalOwner, type ApprovalOwner } from '@shared/chat-approvals'

type Marked = { id: string; metadata?: Record<string, unknown> | undefined }

let decide = (session: Marked): ApprovalOwner => approvalOwner(session, { manifests: {}, loaded: false, loadError: null })

export function setApprovalOwner(next: (session: Marked) => ApprovalOwner): void {
  decide = next
}

export function approvalOwnerOf(session: Marked | undefined): ApprovalOwner {
  return session ? decide(session) : 'unknown'
}
