/**
 * Mensajes que no se enviaron porque su destino dejó de estar (proyecto cerrado, conexión cambiada, rechazo). Quedan en la cola de su
 * conversación marcados `held`: no salen solos, la persona decide. Se guardan en `sessionStorage` (propio de cada ventana) y vuelven al
 * cargar su proyecto, así que sobreviven a recargar; como los borradores, no a cerrar la app. Desde el celular no se guardan.
 */
import { isRemoteSurface } from '../../../lib/platform'
import type { QueuedMessage } from './types'

const KEY = 'code.unsent'
type Queue = Record<string, QueuedMessage[]>

/** Clave de la cola de lo que se escribió para una conversación que no llegó a existir. */
export const newQueueKey = (directory: string | null): string => `:new:${directory ?? ''}`
export const isNewQueueKey = (key: string): boolean => key.startsWith(':new:')

function pick(queue: Queue, keep: (m: QueuedMessage) => boolean): Queue {
  const out: Queue = {}
  for (const [id, list] of Object.entries(queue)) {
    const kept = list.filter(keep)
    if (kept.length) out[id] = kept
  }
  return out
}

function read(): Queue {
  try {
    const raw: unknown = JSON.parse(window.sessionStorage.getItem(KEY) ?? '{}')
    if (!raw || typeof raw !== 'object') return {}
    const lists = Object.fromEntries(Object.entries(raw).filter((e): e is [string, QueuedMessage[]] => Array.isArray(e[1])))
    return pick(
      lists,
      (m) =>
        typeof m?.id === 'string' &&
        typeof m.text === 'string' &&
        typeof m.dir === 'string' &&
        Array.isArray(m.files) &&
        Array.isArray(m.attachments)
    )
  } catch {
    return {}
  }
}

/** Lo guardado antes de recargar cuyo proyecto aún no se ha cargado: se conserva tal cual al volver a guardar. */
let stored: Queue | null = null

/** Entrega, una sola vez, lo que quedó sin enviar en `dir` antes de recargar la ventana. */
export function takeHeld(dir: string): Queue {
  stored ??= read()
  const mine = pick(stored, (m) => m.dir === dir)
  stored = pick(stored, (m) => m.dir !== dir)
  return Object.fromEntries(Object.entries(mine).map(([id, list]) => [id, list.map((m) => ({ ...m, held: true as const }))]))
}

let last = ''
export function saveHeld(queue: Queue): void {
  if (isRemoteSurface()) return
  stored ??= read()
  const held = pick(queue, (m) => !!m.held)
  const all: Queue = { ...stored }
  for (const [id, list] of Object.entries(held)) all[id] = [...(stored[id] ?? []), ...list]
  const text = Object.keys(all).length ? JSON.stringify(all) : ''
  if (text === last) return
  last = text
  try {
    if (!text) window.sessionStorage.removeItem(KEY)
    else window.sessionStorage.setItem(KEY, text)
  } catch {
    // No cabe con los adjuntos: se guarda el texto y se dice cuántos faltan. En memoria siguen completos hasta que se recargue.
    try {
      const slim = Object.fromEntries(
        Object.entries(all).map(([id, list]) => [
          id,
          list.map((m) => ({ ...m, attachments: [], lost: (m.lost ?? 0) + m.attachments.length }))
        ])
      )
      window.sessionStorage.setItem(KEY, JSON.stringify(slim))
    } catch {
      /* sin almacenamiento: queda en memoria */
    }
  }
}
