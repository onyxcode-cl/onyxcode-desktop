import type { ModelRef } from '@shared/types'
import { providerLabel } from '../../../lib/provider-label'
import { isFactoryDefault, reconcileChoices, type ModelChoices, type ProviderLike } from '@shared/ai-availability'
import { t } from '@shared/i18n'
import type { OpencodeClient } from '../../../lib/opencode'
import { useProviders } from '../../../stores/providers'
import { useSettings } from '../../../stores/settings'
import { useExtrasPrefs } from './extras'

/** Aviso breve tras reconciliar las elecciones de modelo: `undo` devuelve las elecciones anteriores. */
export interface SwitchNotice {
  text: string
  undo: () => Promise<void>
}

/** Ids de los proveedores cargados ahora (antes de una acción de conexión): del almacén si ya cargó; si no, se piden al motor. */
export async function snapshotProviderIds(client: OpencodeClient): Promise<string[] | null> {
  const st = useProviders.getState()
  if (st.loaded && st.client === client) return st.providers.map((p) => p.id)
  try {
    const res = await client.config.providers()
    return !res.error && res.data ? res.data.providers.map((p) => p.id) : null
  } catch {
    return null
  }
}

function currentChoices(): ModelChoices {
  return {
    defaultModel: useSettings.getState().settings.defaultModel,
    modelsByMode: useExtrasPrefs.getState().prefs.modelsByMode
  }
}

function sameChoice(a: ModelRef | undefined, b: ModelRef | undefined): boolean {
  return a?.modelID === b?.modelID && a?.providerID === b?.providerID && a?.freeOnly === b?.freeOnly
}

/** Solo se aplica la diferencia si la persona no ha cambiado el campo durante la espera ni antes de deshacer. */
async function applyChoices(from: ModelChoices, to: ModelChoices, restoreAutomatic = false) {
  let applied = false
  let failure: unknown
  if (!sameChoice(from.defaultModel, to.defaultModel) && sameChoice(currentChoices().defaultModel, from.defaultModel)) {
    try {
      await useSettings.getState().update({ defaultModel: to.defaultModel, ...(restoreAutomatic ? { defaultModelChosen: false } : {}) })
      applied = true
    } catch (err) {
      // Las elecciones por modo se guardan aparte. Un fallo global no impide restaurarlas.
      failure = err
    }
  }
  const by = { ...currentChoices().modelsByMode }
  let changed = false
  for (const mode of ['chat', 'code', 'tasks'] as const) {
    const before = from.modelsByMode[mode],
      after = to.modelsByMode[mode]
    if (sameChoice(before, after) || !sameChoice(by[mode], before)) continue
    if (after) by[mode] = after
    else delete by[mode]
    changed = true
  }
  if (changed) {
    try {
      await useExtrasPrefs.getState().update({ modelsByMode: by }, { requireSaved: true })
      applied = true
    } catch (err) {
      failure ??= err
    }
  }
  return { applied, failure }
}

/**
 * Tras desconectar con éxito un proveedor (`disconnectedId`): pasa sus elecciones guardadas a un modelo gratuito verificado
 * (`reconcileChoices`), las persiste y devuelve el aviso «Ahora usas …» con la opción de deshacer.
 * Sin `disconnectedId` (al conectar) no lee ni cambia nada.
 * Nunca lanza: si el motor no responde, las elecciones se quedan como estaban.
 */
export async function reconcileAfterProviderChange(
  client: OpencodeClient,
  previousIds: string[] | null,
  disconnectedId?: string,
  onError?: (error: unknown) => void
): Promise<SwitchNotice | null> {
  if (!disconnectedId || !previousIds?.includes(disconnectedId)) return null
  try {
    const res = await client.config.providers()
    if (res.error || !res.data) return null
    const providers = res.data.providers
    const out = reconcileChoices(currentChoices(), providers as unknown as ProviderLike[], res.data.default, previousIds, disconnectedId)
    if (!out.changed) return null
    const restoreAutomatic = isFactoryDefault(out.previous.defaultModel) && !useSettings.getState().settings.defaultModelChosen
    const change = await applyChoices(out.previous, out.choices)
    if (change.failure) onError?.(change.failure)
    if (!change.applied) return null
    const target = out.switchedTo
    if (!target) return null
    const name = providerLabel(target.providerID, providers.find((p) => p.id === target.providerID)?.name)
    return {
      text: t('models.switched.now', { name }),
      undo: async () => {
        const { failure } = await applyChoices(out.choices, out.previous, restoreAutomatic)
        if (failure) throw failure
      }
    }
  } catch {
    return null
  }
}
