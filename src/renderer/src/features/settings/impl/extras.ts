/**
 * Acceso a `window.api.extras` + store de preferencias de extras (atajo, modelos por modo).
 *
 * Exporta `resolveModelForMode(mode)` / `useModeModel(mode)` para que Chat/Code/Tareas usen
 * el modelo configurado por modo (con fallback a `settings.defaultModel`).
 */
import { create } from 'zustand'
import { markFirstStepDone } from '../../../stores/first-steps'
import { t } from '@shared/i18n'
import { DEFAULT_EXTRAS_PREFS, type ExtrasPrefs, type ExtrasPrefsState, type ModelMode } from '@shared/ipc-extras'
import { sameModel } from '@shared/model-change'
import { modelChoice, type ModelRef } from '@shared/types'
import { useSettings } from '../../../stores/settings'

import { getExtras, requireExtras } from '../../../lib/extrasApi'
export { getExtras, requireExtras }

interface ExtrasPrefsStore extends ExtrasPrefsState {
  loaded: boolean
  error: string | null
  init: () => () => void
  update: (patch: Partial<ExtrasPrefs>) => Promise<void>
}

let initCount = 0
let offChanged: (() => void) | null = null

export const useExtrasPrefs = create<ExtrasPrefsStore>((set, get) => ({
  prefs: DEFAULT_EXTRAS_PREFS,
  shortcutError: null,
  loaded: false,
  error: null,
  init: () => {
    const extras = getExtras()
    if (!extras) {
      set({ error: t('settings.extras.bridgeMissing'), loaded: true })
      return () => undefined
    }
    initCount++
    if (initCount === 1) {
      extras
        .invoke('extras:getPrefs')
        .then((s) => set({ ...s, loaded: true, error: null }))
        .catch((err: unknown) => set({ error: String(err), loaded: true }))
      offChanged = extras.on('extras:prefs-changed', (s) => set({ ...s }))
    }
    return () => {
      initCount--
      if (initCount === 0) {
        offChanged?.()
        offChanged = null
      }
    }
  },
  update: async (patch) => {
    const extras = requireExtras()
    const prev = get().prefs
    set({ prefs: { ...prev, ...patch } })
    try {
      const s = await extras.invoke('extras:setPrefs', patch)
      set({ ...s, error: null })
    } catch (err) {
      set({ prefs: prev, error: err instanceof Error ? err.message : String(err) })
    }
  }
}))

/** Resolvedor puro: la elección propia del modo, o el predeterminado global si el modo no tiene. */
export function pickModeModel(modelsByMode: ExtrasPrefs['modelsByMode'], mode: ModelMode, fallback: ModelRef): ModelRef {
  return modelsByMode[mode] ?? fallback
}

/** Copia de `modelsByMode` con la elección del modo cambiada (`null` = borrar el override y volver al predeterminado). */
export function withModeModel(
  modelsByMode: ExtrasPrefs['modelsByMode'],
  mode: ModelMode,
  value: ModelRef | null
): ExtrasPrefs['modelsByMode'] {
  const next = { ...modelsByMode }
  if (value) next[mode] = modelChoice(value)
  else delete next[mode]
  return next
}

/** Modelo efectivo para un modo (override por modo o el predeterminado global). */
export function resolveModelForMode(mode: ModelMode): ModelRef {
  return pickModeModel(useExtrasPrefs.getState().prefs.modelsByMode, mode, useSettings.getState().settings.defaultModel)
}

/**
 * Modelo de una conversación ya abierta. Marcar «usar solo si sigue gratis» en Ajustes también vale para las que usan ese mismo modelo: cada una
 * guarda el suyo desde antes. Elegir a mano uno de pago cambia a la vez el ajuste del modo, así que esa elección no se toca.
 */
export function conversationModel(own: ModelRef | null | undefined, modeModel: ModelRef): ModelRef {
  if (!own) return modeModel
  return !own.freeOnly && modeModel.freeOnly && sameModel(own, modeModel) ? { ...own, freeOnly: true } : own
}

/** Hook reactivo equivalente a `resolveModelForMode`. */
export function useModeModel(mode: ModelMode): ModelRef {
  const override = useExtrasPrefs((s) => s.prefs.modelsByMode[mode])
  const fallback = useSettings((s) => s.settings.defaultModel)
  return override ?? fallback
}

/**
 * Recuerda (o borra, con `null`) el modelo de un modo en `modelsByMode` (extras.json).
 * NUNCA toca `settings.defaultModel`: elegir un modelo en un modo no cambia el predeterminado global.
 */
export function setModeModel(mode: ModelMode, value: ModelRef | null): void {
  // «Primeros pasos › Elige tu IA»: la persona eligió un modelo de verdad.
  if (value) markFirstStepDone('model')
  try {
    const extras = useExtrasPrefs.getState()
    void extras.update({ modelsByMode: withModeModel(extras.prefs.modelsByMode, mode, value) }).catch(() => undefined)
  } catch {
    // sin puente "extras": la elección vale solo para esta sesión de la app
  }
}

/**
 * «Probar un modelo gratuito» en un modo: lo deja también en los otros modos que todavía no tienen una elección propia, para que la persona
 * no tenga que repetirlo en Chat, Code y Overdrive (los modos con elección propia no se tocan).
 */
export function adoptFreeModel(value: ModelRef): void {
  if (value) markFirstStepDone('model')
  try {
    const extras = useExtrasPrefs.getState()
    let next = extras.prefs.modelsByMode
    for (const mode of ['chat', 'code', 'tasks'] as ModelMode[]) {
      if (!next?.[mode]) next = withModeModel(next, mode, { ...value, freeOnly: true })
    }
    void extras.update({ modelsByMode: next }).catch(() => undefined)
  } catch {
    // sin puente "extras": vale solo para esta sesión de la app
  }
}

/** Carga inicial de prefs fuera de React (p.ej. desde App al arrancar). */
export function initExtrasPrefs(): () => void {
  return useExtrasPrefs.getState().init()
}
