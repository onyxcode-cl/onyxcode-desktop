import type { Session } from '@opencode-ai/sdk/v2/client'
import type { OcEvent } from '../../../lib/opencode'
import { byMessage, createBuffers, reduceEvent, type MessageEntry } from '../../../lib/session-reducer'
import type { CodeState } from './store'

/** La vista y la exportación comparten la lista ya recortada. Tras un fallo solo se acepta el prefijo conocido. */
export function visibleRevertID(state: Pick<CodeState, 'sessions' | 'localRetryCuts' | 'messages'>, sid: string): string | undefined {
  const mark = state.sessions[sid]?.revert
  if (!mark) return undefined
  const cut = state.localRetryCuts[sid]
  if (mark.partID || cut?.id !== mark.messageID) return mark.messageID
  if (cut.pending) return undefined
  const entries = state.messages[sid]
  if (!entries) return mark.messageID
  // Si la fila de corte sigue ausente, un evento tardío puede ser la primera fila oculta.
  // Usar su posición en la lista cronológica evita comparar por ID con una fila que ya no está.
  return entries.find((row) => row.info.id === cut.id || byMessage(row.info, cut) >= 0)?.info.id
}

/**
 * Mientras se reenvía, el tramo recortado no forma parte ni de la vista ni de una exportación.
 * Conservar solo referencias, aplicar al tramo sus eventos y descartarlo al aceptar el envío.
 */
export function retryHistory(sessionID: string, entries: MessageEntry[], from: string) {
  const hidden = new Map<string, MessageEntry>()
  const cut = entries.findIndex((e) => e.info.id === from)
  const boundary = cut >= 0 ? entries[cut].info : { id: from }
  for (let i = Math.max(0, cut); i < entries.length; i++) {
    if (cut >= 0 || entries[i].info.id >= from) hidden.set(entries[i].info.id, entries[i])
  }
  const buffers = createBuffers()
  return {
    boundary,
    /** Los eventos de otros mensajes siguen el camino habitual. El store ya deduplicó el evento. */
    consume(event: OcEvent): boolean {
      let id: string
      switch (event.type) {
        case 'message.removed':
          hidden.delete(event.properties.messageID)
          return false
        case 'message.updated':
          id = event.properties.info.id
          break
        case 'message.part.updated':
          id = event.properties.part.messageID
          break
        case 'message.part.removed':
        case 'message.part.delta':
          id = event.properties.messageID
          break
        default:
          return false
      }
      const row = hidden.get(id)
      if (!row) return false
      const { slice } = reduceEvent({ messages: { [sessionID]: [row] }, sessions: {}, status: {}, errors: {} }, event, buffers, {
        accept: (id) => id === sessionID,
        dedupe: false
      })
      hidden.set(id, slice.messages[sessionID][0])
      return true
    },
    restore(visible: MessageEntry[]) {
      if (!hidden.size) return visible
      const current = new Set(visible.map((entry) => entry.info.id))
      const missing = [...hidden.values()].filter((entry) => !current.has(entry.info.id))
      return missing.length ? [...visible, ...missing].sort((a, b) => byMessage(a.info, b.info)) : visible
    }
  }
}

/** Una reapertura exige la misma conexión, la misma sesión y exactamente el recorte que se intentó sustituir. */
export function sameRetryCut(session: Session | undefined, original: Session, messageID: string) {
  return (
    !!session &&
    session.id === original.id &&
    session.projectID === original.projectID &&
    session.directory === original.directory &&
    !!original.time?.created &&
    session.time?.created === original.time.created &&
    session.revert?.messageID === messageID &&
    !session.revert.partID &&
    (!original.revert?.snapshot || session.revert.snapshot === original.revert.snapshot)
  )
}
