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
  received: boolean
  error: string | null
  init: () => () => void
  update: (patch: Partial<ExtrasPrefs>, options?: { selectedMode?: ModelMode; requireSaved?: boolean }) => Promise<void>
}

type Picks = Partial<Record<ModelMode, { value: ExtrasPrefs['modelsByMode'][ModelMode] }>>

const MODES: ModelMode[] = ['chat', 'code', 'tasks']

let initCount = 0
let offChanged: (() => void) | null = null
/** Últimas prefs recibidas del proceso principal, sin elecciones pendientes ni fallidas. */
let confirmed: ExtrasPrefs | null = null
let initial: Promise<void> | undefined
const pending = new Set<Partial<ExtrasPrefs>>()
let revision = 0
/** Última elección por modo aún sin confirmar (en curso o fallida): manda sobre cualquier respuesta o eco. */
const picks: Picks = {}
/** Escrituras de una en una: cada una parte de lo ya confirmado. */
let queue: Promise<void> = Promise.resolve()

function withPicks(prefs: ExtrasPrefs, chosen: Picks): ExtrasPrefs {
  if (!Object.keys(chosen).length) return prefs
  const modelsByMode = { ...prefs.modelsByMode }
  for (const mode of MODES) {
    const pick = chosen[mode]
    if (pick?.value) modelsByMode[mode] = pick.value
    else if (pick) delete modelsByMode[mode]
  }
  return { ...prefs, modelsByMode }
}

/** Las respuestas y avisos del proceso principal pueden llegar mientras quedan ediciones pendientes. */
function visible(base: ExtrasPrefs): ExtrasPrefs {
  let prefs = base
  for (const patch of pending) prefs = { ...prefs, ...patch }
  return withPicks(prefs, picks)
}

export const useExtrasPrefs = create<ExtrasPrefsStore>((set, get) => {
  const accept = (s: ExtrasPrefsState): void => {
    confirmed = s.prefs
    revision++
    set({ ...s, received: true, prefs: visible(s.prefs), error: Object.keys(picks).length ? get().error : null })
  }
  return {
    prefs: DEFAULT_EXTRAS_PREFS,
    shortcutError: null,
    loaded: false,
    received: false,
    error: null,
    init: () => {
      const extras = getExtras()
      if (!extras) {
        set({ error: t('settings.extras.bridgeMissing'), loaded: true })
        return () => undefined
      }
      if (++initCount === 1) {
        const seen = revision
        offChanged = extras.on('extras:prefs-changed', accept)
        initial = extras
          .invoke('extras:getPrefs')
          .then((s) => {
            if (seen === revision) accept(s)
          })
          .catch((err: unknown) => {
            if (seen === revision) set({ error: String(err) })
          })
          .finally(() => {
            if (initCount) set({ loaded: true })
          })
      }
      return () => {
        if (--initCount === 0) {
          revision++
          offChanged?.()
          offChanged = null
          initial = undefined
        }
      }
    },
    update: (patch, { selectedMode, requireSaved } = {}) => {
      const prev = get().prefs
      confirmed ??= prev
      const { modelsByMode, ...rest } = patch
      const mine: Picks = {}
      // withModeModel copia solo la elección modificada. Una elección fallida de otro modo sigue siendo local.
      if (modelsByMode)
        for (const mode of MODES) {
          if (selectedMode === mode || modelsByMode[mode] !== prev.modelsByMode[mode]) mine[mode] = { value: modelsByMode[mode] }
        }
      // Una conciliación automática solo se anuncia cuando el disco la confirma.
      const previous = { ...picks }
      Object.assign(picks, mine)
      pending.add(rest)
      set({ prefs: visible(confirmed) })
      const extras = getExtras()
      const load = initial
      const write = queue.then(async () => {
        try {
          if (!extras) throw new Error(t('settings.extras.bridgeMissing'))
          // Al arrancar, completa las preferencias de los demás modos antes de reemplazar el mapa del disco.
          if (load && modelsByMode) {
            await load
            if (!get().received) {
              const seen = revision
              const latest = await extras.invoke('extras:getPrefs')
              if (seen === revision) accept(latest)
              if (!get().received) throw new Error(t('settings.extras.bridgeMissing'))
            }
          }
          const body = modelsByMode ? { ...rest, modelsByMode: withPicks(confirmed ?? prev, mine).modelsByMode } : rest
          const state = await extras.invoke('extras:setPrefs', body)
          pending.delete(rest)
          for (const mode of MODES) if (mine[mode] && mine[mode] === picks[mode]) delete picks[mode]
          accept(state)
        } catch (err) {
          pending.delete(rest)
          if (requireSaved) {
            for (const mode of MODES) {
              if (!mine[mode] || mine[mode] !== picks[mode]) continue
              if (previous[mode]) picks[mode] = previous[mode]
              else delete picks[mode]
            }
          }
          set({ prefs: visible(confirmed ?? prev), error: err instanceof Error ? err.message : String(err) })
          if (requireSaved) throw err
        }
      })
      queue = write.catch(() => undefined)
      return write
    }
  }
})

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

// La intención se determina por el origen, no por los identificadores, que pueden coincidir con los de fábrica.
export function automaticMode(mode: ModelMode): boolean {
  const extra = useExtrasPrefs.getState()
  const settings = useSettings.getState()
  return extra.received && settings.loaded && !extra.prefs.modelsByMode[mode] && !settings.settings.defaultModelChosen
}
export function useAutomaticMode(mode: ModelMode): boolean {
  const modeDefault = useExtrasPrefs((s) => s.received && !s.prefs.modelsByMode[mode])
  const globalDefault = useSettings((s) => s.loaded && !s.settings.defaultModelChosen)
  return modeDefault && globalDefault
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
    void extras
      .update({ modelsByMode: withModeModel(extras.prefs.modelsByMode, mode, value) }, { selectedMode: mode })
      .catch(() => undefined)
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
