/** Preferencias compartidas por los modos. Este punto de entrada no registra vistas de Ajustes. */
import type { ModelMode } from '@shared/ipc-extras'
import { sameModel } from '@shared/model-change'
import type { ModelRef } from '@shared/types'
import { isRemoteSurface } from '../../lib/platform'
import { setModeModel as saveModeModel } from './impl/extras'

export { adoptFreeModel, conversationModel, initExtrasPrefs, resolveModelForMode, useExtrasPrefs, useModeModel } from './impl/extras'

/** Conversación de un modo y su último mensaje que decide el límite (`lastLimitMessage`). */
interface PickPlace {
  id: string | null
  last: string | null
}

const openPlace: Partial<Record<ModelMode, () => PickPlace>> = {}
const picks = new Map<string, { model: ModelRef; last: string | null }>()

/** Cada modo dice qué conversación está abierta cuando la persona elige un modelo en su selector. */
export function trackModelPicks(mode: ModelMode, open: () => PickPlace): void {
  openPlace[mode] = open
}

/** Elección en el selector de un modo: se recuerda para el modo y, en memoria, para la conversación abierta. */
export function setModeModel(mode: ModelMode, value: ModelRef | null): void {
  saveModeModel(mode, value)
  const place = openPlace[mode]?.()
  if (value && place?.id) picks.set(`${mode}:${place.id}`, { model: value, last: place.last })
}

/**
 * ¿Consta que la persona eligió este modelo, sin «solo gratis», en esta conversación y aún no lo ha usado? Lo deducido del historial, lo que
 * cambió la app o lo elegido antes de reiniciar no cuenta. El celular solo puede añadir el límite (`remote/policy.ts`).
 */
export function chosenWithoutLimit(mode: ModelMode, { id, last }: PickPlace, model: ModelRef | null | undefined): boolean {
  const pick = picks.get(`${mode}:${id}`)
  return !isRemoteSurface() && !!pick && !pick.model.freeOnly && !model?.freeOnly && sameModel(pick.model, model) && pick.last === last
}
