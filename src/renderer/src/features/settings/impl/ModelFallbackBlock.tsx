import { providerLabel, providerRefLabel } from '../../../lib/provider-label'
/**
 * Ajustes › Modelos › «Modelo de respaldo» (paquete B6; encendido por defecto desde motor-respaldo): si el modelo gratuito en uso se queda
 * sin cuota, cae o no empieza a responder, el motor pasa solo a otro modelo GRATUITO. Sin lista propia es automático (el motor elige del
 * mismo servicio, en el orden de `FREE_MODEL_PREFERENCE`; aquí se muestra cuáles serían con el modelo actual); la persona puede elegir hasta 3
 * a mano o apagarlo. «Otro servicio» está apagado por defecto y avisa de que la conversación se manda a otro lado. Lo escrito vive en
 * `Settings.modelFallback` (normalizado en `@shared/model-fallback`) y reinicia el motor cuando no hay turnos en curso.
 */
import { useId, useMemo } from 'react'
import type { Provider } from '@opencode-ai/sdk/v2/client'
import { X } from 'lucide-react'
import { automaticFallbacks, freeOpenRouterFallback, hasZeroCost, suggestedFreeFallbacks, type ModelChoices } from '@shared/ai-availability'
import { MODEL_FALLBACK_MAX, normalizeModelFallback } from '@shared/model-fallback'
import { SANDBOX_PROVIDER_IDS } from '@shared/sandbox-providers'
import { Button } from '../../../components/Button'
import { useT } from '../../../lib/i18n'
import { useSettings } from '../../../stores/settings'
import { ModelSelect } from './ModelSelect'
import { Card, Row, SubTitle, Toggle } from './ui'

/** Solo modelos de coste 0 declarado (el motor lo vuelve a comprobar), sin los ya elegidos ni los retirados. */
export function freeProviders(providers: Provider[], chosen: readonly string[]): Provider[] {
  return providers
    .map((p) => ({
      ...p,
      models: Object.fromEntries(
        Object.entries(p.models).filter(([id, m]) => {
          if (chosen.includes(`${p.id}/${id}`)) return false
          if (p.id === 'openrouter') return freeOpenRouterFallback(p, id)
          return hasZeroCost(m.cost) && m.status !== 'deprecated'
        })
      )
    }))
    .filter((p) => Object.keys(p.models).length > 0)
}

/** Nombre para mostrar de `proveedor/modelo`; si el catálogo no lo trae, el texto tal cual. */
function labelOf(providers: Provider[], ref: string): string {
  const i = ref.indexOf('/')
  const p = providers.find((x) => x.id === ref.slice(0, i))
  const m = p?.models[ref.slice(i + 1)]
  return m ? `${m.name} · ${providerLabel(p?.id ?? ref.slice(0, i), p?.name)}` : providerRefLabel(ref)
}

export function ModelFallbackBlock({
  providers,
  modelsByMode
}: {
  providers: Provider[]
  modelsByMode?: ModelChoices['modelsByMode']
}): React.JSX.Element {
  const t = useT()
  const { settings, update } = useSettings()
  const suggestionsId = useId()
  const current = useMemo(() => normalizeModelFallback(settings.modelFallback), [settings.modelFallback])
  const options = useMemo(() => {
    const services = new Set([settings.defaultModel, ...Object.values(modelsByMode ?? {})].map((ref) => ref?.providerID))
    // La lista compartida por los tres modos debe funcionar también en Overdrive aislado.
    const available = providers.filter((p) => SANDBOX_PROVIDER_IDS.includes(p.id) && (current.otherProvider || services.has(p.id)))
    return freeProviders(available, current.models)
  }, [providers, current, settings.defaultModel, modelsByMode])
  // Con otro servicio permitido, el automático no sirve (se queda en el mismo): se proponen respaldos de los servicios conectados.
  const suggestions = useMemo(
    () =>
      current.models.length || !current.otherProvider
        ? []
        : suggestedFreeFallbacks(providers, settings.defaultModel, modelsByMode, current.otherProvider),
    [current, providers, settings.defaultModel, modelsByMode]
  )
  // El motor elige por el modelo que de verdad se usa en cada turno: se muestra para el predeterminado y para cada modo con modelo propio.
  const automatic = useMemo(() => {
    if (current.models.length) return []
    const seen = new Set<string>()
    return [settings.defaultModel, modelsByMode?.chat, modelsByMode?.code, modelsByMode?.tasks]
      .filter((ref): ref is NonNullable<typeof ref> => !!ref)
      .filter((ref) => {
        const key = `${ref.providerID}/${ref.modelID}`
        return seen.has(key) ? false : (seen.add(key), true)
      })
      .map((ref) => ({ from: `${ref.providerID}/${ref.modelID}`, to: automaticFallbacks(providers, ref) }))
      .filter((g) => g.to.length > 0)
  }, [current, providers, settings.defaultModel, modelsByMode])
  const save = (next: { enabled?: boolean; models?: string[]; otherProvider?: boolean }): void => {
    void update({ modelFallback: normalizeModelFallback({ ...current, ...next }) })
  }
  return (
    <div data-testid="model-fallback">
      <SubTitle>{t('models.fallback.title')}</SubTitle>
      <Card>
        <Row label={t('models.fallback.enabled.label')} description={t('models.fallback.enabled.description')}>
          <Toggle checked={current.enabled !== false} onChange={(v) => save({ enabled: v })} label={t('models.fallback.enabled.label')} />
        </Row>
        {current.enabled !== false && (
          <Row
            label={t('models.fallback.label')}
            description={t('models.fallback.description', { max: MODEL_FALLBACK_MAX })}
            layout="stack-narrow"
          >
            <div className="flex flex-col gap-2">
              {current.models.map((ref) => (
                <div key={ref} className="flex items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 truncate" title={ref}>
                    {labelOf(providers, ref)}
                  </span>
                  <button
                    type="button"
                    className="shrink-0 rounded-md p-1 text-muted hover:bg-hover hover:text-fg"
                    aria-label={t('models.fallback.remove', { model: labelOf(providers, ref) })}
                    onClick={() => save({ models: current.models.filter((m) => m !== ref) })}
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
              {current.models.length === 0 && (
                <div data-testid="model-fallback-auto" className="text-xs leading-5 text-muted">
                  <span>{t(automatic.length ? 'models.fallback.auto' : 'models.fallback.auto.none')}</span>
                  {automatic.map((g) => (
                    <div key={g.from} data-testid="model-fallback-auto-group">
                      <span>{t('models.fallback.auto.for', { model: labelOf(providers, g.from) })}</span>
                      <ol className="list-inside list-decimal wrap-anywhere">
                        {g.to.map((ref) => (
                          <li key={ref}>{labelOf(providers, ref)}</li>
                        ))}
                      </ol>
                    </div>
                  ))}
                </div>
              )}
              {suggestions.length > 0 && (
                <div className="flex w-80 flex-col gap-2 desk:@max-[34rem]:w-full">
                  <div id={suggestionsId} className="text-xs leading-5">
                    <span className="font-medium">{t('models.fallback.suggestions.connected')}</span>
                    <ol className="list-inside list-decimal wrap-anywhere text-muted">
                      {suggestions.map((ref) => (
                        <li key={ref}>{labelOf(providers, ref)}</li>
                      ))}
                    </ol>
                  </div>
                  <Button variant="subtle" size="sm" aria-describedby={suggestionsId} onClick={() => save({ models: suggestions })}>
                    {t('models.fallback.activate.connected')}
                  </Button>
                </div>
              )}
              {current.models.length < MODEL_FALLBACK_MAX && (
                <ModelSelect
                  aria-label={t('models.fallback.add.aria')}
                  className="w-80 desk:@max-[34rem]:w-full"
                  providers={options}
                  value={null}
                  onChange={(v) => v && save({ models: [...current.models, `${v.providerID}/${v.modelID}`] })}
                />
              )}
            </div>
          </Row>
        )}
        {current.enabled !== false && (
          <Row label={t('models.fallback.other.label')} description={t('models.fallback.other.description')}>
            <Toggle checked={current.otherProvider} onChange={(v) => save({ otherProvider: v })} label={t('models.fallback.other.label')} />
          </Row>
        )}
      </Card>
      {current.enabled !== false && current.otherProvider && (
        <p role="note" className="mt-2 text-xs text-warning">
          {t('models.fallback.other.warn')}
        </p>
      )}
    </div>
  )
}
