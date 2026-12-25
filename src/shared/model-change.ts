/** Contrato del evento del motor propio; independiente del modo plan y de su bandera. */
import type { ModelRef } from './types'

export interface ModelChanged {
  sessionID: string
  anterior: ModelRef
  nuevo: ModelRef & { variant?: string }
  motivo: string
}

export const sameModel = (a: ModelRef | null | undefined, b: ModelRef | null | undefined): boolean =>
  !!a && !!b && a.providerID === b.providerID && a.modelID === b.modelID

/** Marca del turno cuyo esfuerzo eligió la app. La escribe `freeRequestParts` y la guarda el motor con el mensaje. */
export const AUTO_VARIANT_KEY = 'lazunox_auto_variant'

type SelectionInfo = { model: ModelChanged['nuevo']; variant?: unknown }
type SelectionPart = { type?: unknown; metadata?: unknown; synthetic?: unknown }
export type ModelSelection = { model: ModelRef; variant: string | null }

export const isAutoVariant = (parts: readonly SelectionPart[] | undefined): boolean =>
  !!parts?.some((p) => p.type === 'text' && record(p.metadata) && p.metadata[AUTO_VARIANT_KEY] === true)

/** Esfuerzo con que corrió el turno, lo eligiera quien lo eligiera. El motor lo guarda en model.variant; antes, al nivel superior. */
export const turnVariant = (info: SelectionInfo): string | null =>
  typeof info.variant === 'string' ? info.variant : (info.model.variant ?? null)

/** Modelo y esfuerzo que la persona tenía elegidos en ese turno: un ajuste de la app para un solo turno no es una elección. */
export function modelSelection(info: SelectionInfo, parts?: readonly SelectionPart[]): ModelSelection {
  const { providerID, modelID } = info.model
  const freeOnly =
    info.model.freeOnly || parts?.some((p) => p.type === 'text' && record(p.metadata) && p.metadata.lazunox_free_only === true)
  return {
    model: { providerID, modelID, ...(freeOnly ? { freeOnly: true } : {}) },
    variant: isAutoVariant(parts) ? null : turnVariant(info)
  }
}

/** Mensaje que escribió el motor (cambio de modelo, compactación, continuación), no la persona ni la app. */
const engineMessage = (parts: readonly SelectionPart[]): boolean =>
  parts.length > 0 && parts.every((p) => p.type === 'compaction' || (p.type === 'text' && p.synthetic === true))

/**
 * El motor copia el modelo y el esfuerzo del último pedido con ese modelo en los mensajes y eventos que crea, pero no la marca. Si aquel
 * esfuerzo fue un ajuste de la app, tampoco aquí es una elección. Y «solo gratis» dura hasta que la persona elija otra cosa: un cambio de
 * modelo del motor o una compactación no la retiran.
 */
export function engineSelection(
  selection: ModelSelection,
  messages: readonly { info: { role: string }; parts: readonly SelectionPart[] }[]
): ModelSelection {
  if (!selection.model.freeOnly) {
    const asked = messages.findLast(
      ({ info, parts }) => info.role === 'user' && !!(info as Partial<SelectionInfo>).model && !engineMessage(parts)
    )
    if (asked && modelSelection(asked.info as unknown as SelectionInfo, asked.parts).model.freeOnly)
      selection = { ...selection, model: { ...selection.model, freeOnly: true } }
  }
  if (!selection.variant) return selection
  const origin = messages.findLast(({ info, parts }) => {
    const { model } = info as { model?: ModelRef }
    return info.role === 'user' && !engineMessage(parts) && sameModel(model, selection.model)
  })
  if (!origin || !isAutoVariant(origin.parts)) return selection
  return turnVariant(origin.info as unknown as SelectionInfo) === selection.variant ? { ...selection, variant: null } : selection
}

/** Lo que hay que mostrar y usar al reabrir una conversación, en Code y en Overdrive: el último mensaje de usuario manda. */
export function restoredSelection(messages: readonly { info: { role: string }; parts: readonly SelectionPart[] }[]): ModelSelection | null {
  const last = messages.findLast(({ info }) => info.role === 'user' && !!(info as Partial<SelectionInfo>).model)
  if (!last) return null
  const selection = modelSelection(last.info as unknown as SelectionInfo, last.parts)
  return engineMessage(last.parts) ? engineSelection(selection, messages) : selection
}

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const id = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 200 && v.trim() === v && !/[\s\u0000-\u001f\u007f]/u.test(v)
const keys = (v: Record<string, unknown>, allowed: string[]): boolean => Object.keys(v).every((k) => allowed.includes(k))

/** Rechaza campos ausentes, tipos incorrectos, identificadores vacíos y claves inesperadas. */
export function parseModelChanged(value: unknown): ModelChanged | null {
  if (!record(value) || !keys(value, ['sessionID', 'anterior', 'nuevo', 'motivo']) || !id(value.sessionID)) return null
  const { anterior, nuevo, motivo } = value
  if (!record(anterior) || !keys(anterior, ['providerID', 'modelID']) || !id(anterior.providerID) || !id(anterior.modelID)) return null
  if (!record(nuevo) || !keys(nuevo, ['providerID', 'modelID', 'variant']) || !id(nuevo.providerID) || !id(nuevo.modelID)) return null
  if ('variant' in nuevo && !id(nuevo.variant)) return null
  if (typeof motivo !== 'string' || !motivo.trim() || motivo.length > 4096) return null
  return {
    sessionID: value.sessionID,
    anterior: { providerID: anterior.providerID, modelID: anterior.modelID },
    nuevo: {
      providerID: nuevo.providerID,
      modelID: nuevo.modelID,
      ...(typeof nuevo.variant === 'string' ? { variant: nuevo.variant } : {})
    },
    motivo
  }
}
