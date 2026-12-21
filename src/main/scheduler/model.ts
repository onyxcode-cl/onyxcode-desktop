import { resolveModel, type ProviderLike } from '@shared/ai-availability'
import type { ModelRef } from '@shared/types'

/**
 * Modelo con el que se ejecuta una rutina: el guardado en la rutina si el motor aún lo ofrece; si su proveedor ya no está
 * disponible, solo se permite una alternativa con coste cero verificado. `null` = no hay ninguna
 * IA válida. Sin catálogo solo se puede usar el guardado si la rutina no exige coste cero.
 */
export function pickRoutineModel(
  saved: ModelRef,
  data: { providers: ProviderLike[]; default: Record<string, string> } | null | undefined
): ModelRef | null {
  if (!data) return saved.freeOnly ? null : saved
  return resolveModel(saved, data.providers, data.default)
}
