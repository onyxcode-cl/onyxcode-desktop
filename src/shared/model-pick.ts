/** Cuándo deja de valer el modelo que la persona eligió en una conversación y aún no ha usado. Común a Code y Overdrive. */
import { restoredSelection, sameModel, type ModelSelection } from './model-change'
import { shellBgWakeOf } from './shell-bg-wake-marker'
import type { ModelRef } from './types'
import { videoReminderOf } from './video-intent'

type Part = { type?: unknown; text?: unknown; metadata?: unknown; synthetic?: unknown }
type Entry = { info: { id: string; role: string }; parts: readonly Part[] }

/** Marca del motor en lo que añade una compactación: la continuación y la copia del pedido que reenvía, con el texto de la persona. */
const FROM_COMPACTION = 'lazunox_compactacion'

/** Mensaje de usuario que no escribió la persona: del motor (compactación, continuación, trabajo de fondo) o un aviso de la app. */
const automatic = (parts: readonly Part[]): boolean =>
  (parts.length > 0 && parts.every((p) => p.type === 'compaction' || (p.type === 'text' && p.synthetic === true))) ||
  parts.some((p) => p.synthetic === true && !!(p.metadata as Record<string, unknown> | null | undefined)?.[FROM_COMPACTION]) ||
  !!shellBgWakeOf(parts) ||
  !!videoReminderOf(parts)

/** Último mensaje de usuario, de quien sea (`''` = ninguno): el punto del historial en el que se hizo la elección. */
export const lastUserID = (messages: readonly Entry[] | undefined): string =>
  messages?.findLast((m) => m.info.role === 'user')?.info.id ?? ''

/** La misma elección con el límite «solo gratis» si `limited`. */
export const withLimit = <T extends ModelSelection>(selection: T, limited: boolean | undefined): T =>
  limited && !selection.model.freeOnly ? { ...selection, model: { ...selection.model, freeOnly: true } } : selection

/**
 * Lo que queda de una elección hecha cuando el último mensaje era `since`. `null` = la persona ya envió otro mensaje y manda el historial.
 * Un mensaje automático con el modelo anterior no cambia nada (se devuelve `pick`). Si trae otro modelo, es un cambio pedido con palabras: el
 * motor no lo marca de otra forma. Ese modelo manda, pero no quita «solo gratis».
 * `sending`: al elegir se estaba enviando un mensaje, que lleva el modelo de antes y no cuenta.
 */
export function unusedPick<T extends ModelSelection>(
  messages: readonly Entry[],
  pick: T,
  since: string,
  sending = false
): T | ModelSelection | null {
  let previous: ModelRef | undefined
  let pending = sending
  let changed = false
  for (const { info, parts } of messages) {
    if (info.role !== 'user') continue
    const model = (info as { model?: ModelRef }).model
    if (info.id > since) {
      if (automatic(parts)) {
        if (model && sameModel(pick.model, model)) continue // compactar con lo elegido no lo gasta
        changed ||= !!previous && !!model && !sameModel(previous, model)
      } else if (pending) pending = false
      else return null
    }
    previous = model ?? previous
  }
  const history = changed ? restoredSelection(messages) : null
  return history ? withLimit(history, pick.model.freeOnly) : pick
}
