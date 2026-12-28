import type { Session } from '@opencode-ai/sdk/v2/client'
import type { OcEvent } from '../../../lib/opencode'
import { byId, createBuffers, reduceEvent, type MessageEntry } from '../../../lib/session-reducer'

/**
 * Mientras se reenvía, el tramo recortado no forma parte ni de la vista ni de una exportación.
 * Conservar solo referencias, aplicar al tramo sus eventos y descartarlo al aceptar el envío.
 */
export function retryHistory(sessionID: string, entries: MessageEntry[], from: string) {
  const hidden = new Map<string, MessageEntry>()
  for (let i = entries.length - 1; i >= 0 && entries[i].info.id >= from; i--) hidden.set(entries[i].info.id, entries[i])
  const buffers = createBuffers()
  return {
    from,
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
      return missing.length ? [...visible, ...missing].sort((a, b) => byId(a.info, b.info)) : visible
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
