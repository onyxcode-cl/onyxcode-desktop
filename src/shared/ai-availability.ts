/**
 * Lógica pura: ¿hay alguna IA conectada?, ¿qué modelo se usa «de verdad» y se puede enviar?
 * Sin React, sin IPC y sin el SDK (tipos mínimos): se prueba con `ai-availability.test.ts`.
 */
import { FREE_MODEL_PREFERENCE, MODEL_FALLBACK_MAX, normalizeModelFallback } from './model-fallback'
import { GENERATED_PROVIDER_TARGETS } from './provider-targets.generated'
import { DEFAULT_MODEL, modelChoice, type ModelRef } from './types'

/** Proveedor reducido a lo que hace falta aquí (compatible con el `Provider` del SDK). */
export interface ProviderLike {
  id: string
  source: string
  models: Record<string, unknown>
}

interface ModelRate {
  input: number
  output: number
  cache?: { read: number; write: number }
}

export interface ModelCost extends ModelRate {
  tiers?: readonly ModelRate[]
  experimentalOver200K?: ModelRate
  /** El motor rellenó la ficha con ceros por falta de una tarifa conocida. */
  unverified?: boolean
  /** El precio publicado es cero, pero caducó sin poder renovarse: el motor no envía con «solo gratis» hasta confirmarlo. */
  stale?: boolean
}

function zeroRate(rate: ModelRate): boolean {
  return rate?.input === 0 && rate.output === 0 && (rate.cache === undefined || (rate.cache?.read === 0 && rate.cache.write === 0))
}

/** Una tarifa base a cero no descarta cobros de caché o de contextos más largos. */
export function hasZeroCost(cost: ModelCost | undefined): boolean {
  return (
    !!cost &&
    cost.unverified !== true &&
    zeroRate(cost) &&
    (cost.tiers === undefined || (Array.isArray(cost.tiers) && cost.tiers.every(zeroRate))) &&
    (cost.experimentalOver200K === undefined || zeroRate(cost.experimentalOver200K))
  )
}

/** Proveedor gratuito preinstalado en el servidor de OpenCode. */
export const FREE_PROVIDER_ID = 'opencode'
/** Proveedor preferido (mismo criterio que `sortProviders`). */
export const PREFERRED_PROVIDER_ID = 'opencode-go'

/**
 * ¿Cuenta como proveedor configurado por el usuario? Un servidor recién instalado ya «conecta» el
 * proveedor gratuito `opencode` (origen `custom`, sin clave): eso no cuenta, o el asistente no
 * aparecería nunca a un usuario nuevo.
 */
export function isConfiguredProvider(p: { id: string; source: string }): boolean {
  return !(p.id === FREE_PROVIDER_ID && p.source === 'custom')
}

/** `unknown` = aún sin cargar; `none` = ningún proveedor; `free-only` = solo el gratuito; `ready` = hay alguna IA configurada. */
export type AiAvailability = 'unknown' | 'none' | 'free-only' | 'ready'

export function aiAvailability(providers: ProviderLike[] | null): AiAvailability {
  if (providers === null) return 'unknown'
  if (providers.some(isConfiguredProvider)) return 'ready'
  return providers.length > 0 ? 'free-only' : 'none'
}

export function hasModel(providers: ProviderLike[], ref: ModelRef): boolean {
  const p = providers.find((x) => x.id === ref.providerID)
  return !!p && Object.prototype.hasOwnProperty.call(p.models, ref.modelID)
}

/**
 * ¿La elección explícita del usuario falta en la lista ya cargada? Solo cuenta con alguna IA configurada y para un modelo que el
 * usuario eligió: el predeterminado de fábrica (nunca tocado) sí puede sustituirse por el de la IA que sí tiene (`resolveModel`).
 */
export function isChoiceUnavailable(wanted: ModelRef, providers: ProviderLike[] | null, explicit = false): boolean {
  if (wanted.freeOnly) return !admitsFreeOnly(providers, wanted)
  if (providers === null || aiAvailability(providers) !== 'ready') return false
  if (!explicit && isFactoryDefault(wanted)) return false
  return !hasModel(providers, wanted)
}

/** El predeterminado de fábrica: vale como «automático», porque no consta que nadie lo eligiera. */
export function isFactoryDefault(ref: ModelRef): boolean {
  return ref.providerID === DEFAULT_MODEL.providerID && ref.modelID === DEFAULT_MODEL.modelID
}

/** ¿El catálogo marca este modelo como obsoleto? (el servidor lo rechaza: «Model … has been deprecated»). */
const isDeprecated = (m: unknown): boolean => typeof m === 'object' && m !== null && (m as { status?: unknown }).status === 'deprecated'

/** Ids de los modelos vigentes de un proveedor (sin los obsoletos), en el orden del catálogo. */
function liveModelIds(p: ProviderLike): string[] {
  return Object.keys(p.models).filter((id) => !isDeprecated(p.models[id]))
}

/** Modelo predeterminado de un proveedor: el que indica `defaults` si existe y está vigente; si no, el primero vigente. */
function defaultOf(p: ProviderLike, defaults: Record<string, string>): ModelRef | null {
  const d = defaults[p.id]
  if (d && Object.prototype.hasOwnProperty.call(p.models, d) && !isDeprecated(p.models[d])) return { providerID: p.id, modelID: d }
  const first = liveModelIds(p)[0]
  return first ? { providerID: p.id, modelID: first } : null
}

/** Los catálogos antiguos sin tarifa permiten la elección manual. Solo se ofrece como gratis una tarifa comprobada. */
function verifiedFree(model: unknown): boolean {
  const cost = (model as { cost?: ModelCost } | undefined)?.cost
  return !isDeprecated(model) && hasZeroCost(cost) && cost?.stale !== true
}

/** Comprueba la elección exacta, sin cambiar de cuenta, ruta ni modelo. */
export function isVerifiedFreeChoice(providers: ProviderLike[] | null, ref: ModelRef): boolean {
  const provider = providers?.find((p) => p.id === ref.providerID)
  if (!provider || !Object.hasOwn(provider.models, ref.modelID)) return false
  return provider.id === 'openrouter' ? freeOpenRouterFallback(provider, ref.modelID) : verifiedFree(provider.models[ref.modelID])
}

/**
 * ¿Se puede pedir este modelo con «solo gratis»? Con la tarifa caducada decide el motor, que la renueva antes de enviar o no envía y lo
 * explica: solo él marca `stale`, así que tiene esa barrera. Para afirmar que es gratis o elegirlo por la persona, `isVerifiedFreeChoice`.
 */
export function admitsFreeOnly(providers: ProviderLike[] | null, ref: ModelRef): boolean {
  const provider = providers?.find((p) => p.id === ref.providerID)
  const model = provider && Object.hasOwn(provider.models, ref.modelID) ? (provider.models[ref.modelID] as { cost?: ModelCost }) : null
  if (!provider || !model?.cost?.stale) return isVerifiedFreeChoice(providers, ref)
  const { stale: _, ...cost } = model.cost
  return isVerifiedFreeChoice([{ ...provider, models: { [ref.modelID]: { ...model, cost } } }], ref)
}

export type PriceStatus = 'free' | 'paid' | 'unknown'

/** Lo que un selector puede decir del precio. `free` solo con una tarifa cero confirmada y vigente; `null` si el modelo no está. */
export function priceStatus(providers: ProviderLike[] | null, ref: ModelRef): PriceStatus | null {
  const provider = providers?.find((p) => p.id === ref.providerID)
  if (!provider || !Object.hasOwn(provider.models, ref.modelID)) return null
  if (isVerifiedFreeChoice([provider], ref)) return 'free'
  const cost = (provider.models[ref.modelID] as { cost?: ModelCost } | undefined)?.cost
  // Sin tarifa, caducada, o a cero sin que el servicio garantice que el destino no cobra.
  return !cost || cost.unverified || cost.stale || hasZeroCost(cost) ? 'unknown' : 'paid'
}

/** La entrada de imágenes permite revisar capturas y fotogramas. Dentro de cada grupo se conserva el orden histórico. */
function rankedFreeIds(p: ProviderLike, toolsOnly = false): string[] {
  const visual: string[] = []
  const tools: string[] = []
  const unknown: string[] = []
  const withoutTools: string[] = []
  for (const id of new Set([...FREE_MODEL_PREFERENCE, ...Object.keys(p.models)])) {
    if (!Object.hasOwn(p.models, id) || !verifiedFree(p.models[id])) continue
    const caps = (p.models[id] as { capabilities?: { toolcall?: boolean; input?: { image?: boolean } } }).capabilities
    if (caps?.toolcall === true) {
      if (caps.input?.image === true) visual.push(id)
      else tools.push(id)
    } else if (caps?.toolcall === false) withoutTools.push(id)
    else unknown.push(id)
  }
  return toolsOnly ? [...visual, ...tools] : [...visual, ...tools, ...unknown, ...withoutTools]
}

function freeReplacement(p: ProviderLike, defaults: Record<string, string>): ModelRef | null {
  const builtin = p.id === FREE_PROVIDER_ID
  const ids = builtin ? rankedFreeIds(p) : Object.keys(p.models).filter((id) => verifiedFree(p.models[id]))
  const id = !builtin && ids.includes(defaults[p.id]) ? defaults[p.id] : ids[0]
  return id ? { providerID: p.id, modelID: id } : null
}

/**
 * Una elección disponible se respeta independientemente del precio. Si desaparece, no conocemos su
 * tarifa anterior. Solo se sustituye por una alternativa con coste cero verificado. El predeterminado
 * de fábrica conserva el arranque con la primera IA configurada. No persiste nada.
 */
export function resolveModel(
  wanted: ModelRef,
  providers: ProviderLike[] | null,
  defaults: Record<string, string>,
  /** Al planear o ejecutar, se prefiere el modelo de la conversación si está disponible y es gratuito. */
  conversation?: ModelRef,
  freeAlternativesOnly = false
): ModelRef | null {
  const protectedChoice = conversation?.freeOnly ? conversation : wanted
  if (protectedChoice.freeOnly) return admitsFreeOnly(providers, protectedChoice) ? protectedChoice : null
  if (providers === null) return freeAlternativesOnly ? null : wanted
  if (hasModel(providers, wanted)) return wanted
  if (freeAlternativesOnly) {
    const free = configuredAlternative(providers, defaults, false)
    return free && isVerifiedFreeChoice(providers, free) ? { ...free, freeOnly: true } : null
  }
  if (conversation && verifiedFree(providers.find((p) => p.id === conversation.providerID)?.models[conversation.modelID])) {
    return conversation
  }
  const factory = !conversation && isFactoryDefault(wanted)
  const original = providers.find((p) => p.id === wanted.providerID)
  if (!factory && original) {
    const sameProvider = freeReplacement(original, defaults)
    if (sameProvider) return sameProvider
  }
  return configuredAlternative(providers, defaults, factory)
}

function configuredAlternative(providers: ProviderLike[], defaults: Record<string, string>, factory: boolean): ModelRef | null {
  const configured = providers
    .filter(isConfiguredProvider)
    .sort((a, b) => (a.id === PREFERRED_PROVIDER_ID ? -1 : b.id === PREFERRED_PROVIDER_ID ? 1 : a.id.localeCompare(b.id)))
  for (const p of configured) {
    const m = factory ? defaultOf(p, defaults) : freeReplacement(p, defaults)
    if (m) return m
  }
  return null
}

/**
 * Modelos gratuitos de OpenCode que se prefieren, en orden. Vive en `model-fallback.ts` (lo comparte el respaldo automático del motor);
 * ahí está de dónde sale el orden y su fecha. El catálogo gratuito cambia y a veces un modelo cae («Model is unavailable»): elegir solo
 * «el primero» dejaba al usuario nuevo esperando en «Pensando…».
 */
export { FREE_MODEL_PREFERENCE }

/**
 * Los PRIMEROS que prueba el respaldo AUTOMÁTICO del motor con `current` (criterio de `automaticos` de `respaldo.ts`): 3 modelos de tarifa
 * cero verificada, con herramientas, vigentes y del MISMO servicio, por `FREE_MODEL_PREFERENCE` y luego en el orden del catálogo. El motor
 * fijado no pasa de ahí; uno posterior puede seguir hasta 12 si el rechazo es por cuota. Vacío si el modelo actual no es gratuito verificado
 * (el motor nunca conmuta desde uno de pago). Solo para mostrarlo en Ajustes.
 */
export function automaticFallbacks(providers: ProviderLike[], current: ModelRef): string[] {
  const p = providers.find((x) => x.id === current.providerID)
  if (!p || !isVerifiedFreeChoice(providers, current)) return []
  const rank = (id: string): number => {
    const i = FREE_MODEL_PREFERENCE.indexOf(id)
    return i < 0 ? Number.MAX_SAFE_INTEGER : i
  }
  return Object.keys(p.models)
    .map((id, i) => ({ id, i }))
    .filter(({ id }) => {
      if (id === current.modelID) return false
      const tools = (p.models[id] as { capabilities?: { toolcall?: boolean } }).capabilities?.toolcall === true
      return tools && (p.id === 'openrouter' ? freeOpenRouterFallback(p, id) : verifiedFree(p.models[id]))
    })
    .sort((a, b) => rank(a.id) - rank(b.id) || a.i - b.i)
    .slice(0, MODEL_FALLBACK_MAX)
    .map(({ id }) => `${p.id}/${id}`)
}

/** «Probar un modelo gratuito» aplica el mismo criterio que la sustitución dentro del servicio preinstalado. */
export function firstFreeModel(providers: ProviderLike[] | null): ModelRef | null {
  const p = providers?.find((x) => x.id === FREE_PROVIDER_ID)
  return p ? freeReplacement(p, {}) : null
}

/** OpenRouter requiere una conexión guardada, una ruta gratuita explícita y tarifas completas, también para contextos largos. */
export function freeOpenRouterFallback(provider: ProviderLike & { options?: Record<string, unknown> }, id: string): boolean {
  if (provider.id !== 'openrouter' || provider.source !== 'api' || !Object.hasOwn(provider.models, id)) return false
  if (id !== 'openrouter/free' && !/^[\w.-]+(?:\/[\w.-]+)*:free$/.test(id)) return false
  const model = provider.models[id] as {
    id?: string
    providerID?: string
    api?: { id?: string; url?: string }
    capabilities?: { toolcall?: boolean }
    cost?: ModelCost
  }
  const cost = model?.cost
  if (!cost?.cache || !verifiedFree(model) || model.capabilities?.toolcall !== true) return false
  if (cost.tiers?.some((tier) => !tier.cache) || (cost.experimentalOver200K && !cost.experimentalOver200K.cache)) return false
  // Un alias de catálogo puede apuntar a un modelo de pago o a una dirección configurada a mano.
  if (model.id !== undefined && model.id !== id) return false
  if (model.providerID !== undefined && model.providerID !== provider.id) return false
  if (model.api?.id !== undefined && model.api.id !== id) return false
  const target = GENERATED_PROVIDER_TARGETS.openrouter
  if (!target) return false
  const endpoint = target.origin + target.pathPrefix
  return [provider.options?.baseURL, model.api?.url].every(
    (url) => url === undefined || url === '' || url === endpoint || url === endpoint + '/'
  )
}

/** El modelo global y los de cada modo son elecciones activas. Solo una autorización explícita reserva plaza para otro servicio. */
export function suggestedFreeFallbacks(
  providers: ProviderLike[],
  current: ModelRef,
  byMode?: ModelChoices['modelsByMode'],
  otherProvider = false
): string[] {
  const builtin = providers.find((p) => p.id === FREE_PROVIDER_ID)
  const router = providers.find((p) => p.id === 'openrouter')
  const choices = [current, byMode?.chat, byMode?.code, byMode?.tasks].filter((ref): ref is ModelRef => !!ref)
  const active = new Set(choices.map(({ providerID, modelID }) => `${providerID}/${modelID}`))
  const primary = choices.find(({ providerID, modelID }) =>
    providerID === builtin?.id
      ? Object.hasOwn(builtin.models, modelID) && verifiedFree(builtin.models[modelID])
      : router && providerID === router.id && freeOpenRouterFallback(router, modelID)
  )
  if (!primary) return []
  const ranked = (p?: ProviderLike) => {
    if (!p) return []
    const models = rankedFreeIds(p, true)
      .filter((id) => p !== router || freeOpenRouterFallback(p, id))
      .map((id) => `${p.id}/${id}`)
      .filter((ref) => !active.has(ref))
    return normalizeModelFallback({ models }).models
  }
  const isBuiltin = primary.providerID === FREE_PROVIDER_ID
  const same = ranked(isBuiltin ? builtin : router)
  if (otherProvider !== true) return same
  const extra = ranked(isBuiltin ? router : builtin)
  if (!extra.length) return same
  return [...same.slice(0, MODEL_FALLBACK_MAX - 1), ...extra].slice(0, MODEL_FALLBACK_MAX)
}

export interface SendGate {
  blocked: boolean
  reason: 'no-ai' | 'model-unavailable' | null
  /** Se envía con un modelo gratuito porque no hay ninguna IA conectada: mostrar la nota suave. */
  freeNote: boolean
}

/** Decide si se puede enviar (`unavailable` = la elección explícita falta, ver `isChoiceUnavailable`). Con `unknown` nunca bloquea (se envía el modelo pedido tal cual). */
export function sendGate(
  avail: AiAvailability,
  effective: ModelRef | null,
  unavailable = false,
  providers: ProviderLike[] | null = null
): SendGate {
  // El modelo elegido no está: no se envía con otro a escondidas; hay que elegir uno disponible.
  if (unavailable) return { blocked: true, reason: 'model-unavailable', freeNote: false }
  if (avail === 'unknown') return { blocked: false, reason: null, freeNote: false }
  if (effective === null) return { blocked: true, reason: 'no-ai', freeNote: false }
  const freeNote = avail === 'free-only' && verifiedFree(providers?.find((p) => p.id === effective.providerID)?.models[effective.modelID])
  return { blocked: false, reason: null, freeNote }
}

// ───────────── Reconciliar las elecciones guardadas al cambiar de proveedor ─────────────

/** Modos con modelo propio (`modelsByMode`); mismo conjunto que `ModelMode` de `ipc-extras`. */
export type ChoiceMode = 'chat' | 'code' | 'tasks'

/** Elecciones explícitas del usuario: el predeterminado global (settings.json) y el de cada modo (extras.json). */
export interface ModelChoices {
  defaultModel: ModelRef
  modelsByMode: Partial<Record<ChoiceMode, ModelRef>>
}

export interface ReconcileOutcome {
  /** Elecciones ya reconciliadas (las mismas de entrada si `changed` es false). */
  choices: ModelChoices
  /** Las de entrada, para «Deshacer». */
  previous: ModelChoices
  changed: boolean
  /** Modelo gratuito al que pasaron las elecciones afectadas (para el aviso «Ahora usas …»), o `null` si nada cambió. */
  switchedTo: ModelRef | null
}

const copyChoices = (c: ModelChoices): ModelChoices => {
  const modelsByMode: ModelChoices['modelsByMode'] = {}
  for (const mode of Object.keys(c.modelsByMode) as ChoiceMode[]) {
    const ref = c.modelsByMode[mode]
    if (ref) modelsByMode[mode] = modelChoice(ref)
  }
  return { defaultModel: modelChoice(c.defaultModel), modelsByMode }
}

/**
 * Reconcilia las elecciones explícitas tras desconectar un proveedor (`disconnectedId`). Pura: no persiste.
 *
 * - Solo actúa si el proveedor constaba antes y ya no está: conectar otro o recibir un catálogo parcial no cambia nada.
 * - Solo toca las elecciones de ese proveedor, nunca las de terceros ni las marcadas «solo gratis».
 * - El destino es siempre gratuito verificado; si no lo hay, o no queda ninguna IA configurada, no se toca nada.
 */
export function reconcileChoices(
  choices: ModelChoices,
  providers: ProviderLike[] | null,
  defaults: Record<string, string>,
  previousIds: readonly string[] | null,
  disconnectedId?: string
): ReconcileOutcome {
  const previous = copyChoices(choices)
  const unchanged: ReconcileOutcome = { choices, previous, changed: false, switchedTo: null }
  if (!disconnectedId || !previousIds?.includes(disconnectedId)) return unchanged
  if (providers === null || providers.some((p) => p.id === disconnectedId) || aiAvailability(providers) !== 'ready') return unchanged

  const free = configuredAlternative(providers, defaults, false)
  if (!free || !isVerifiedFreeChoice(providers, free)) return unchanged
  // Se ha autorizado desconectar una cuenta, no aceptar posibles cobros futuros en otra.
  const target: ModelRef = { ...free, freeOnly: true }

  const affected = (ref: ModelRef | undefined): boolean => !!ref && ref.providerID === disconnectedId && !ref.freeOnly
  const next = copyChoices(choices)
  let changed = false
  if (affected(choices.defaultModel)) {
    next.defaultModel = target
    changed = true
  }
  // Se asigna el modelo gratuito en vez de borrar la elección: el predeterminado global puede ser de pago.
  for (const mode of Object.keys(choices.modelsByMode) as ChoiceMode[]) {
    if (!affected(choices.modelsByMode[mode])) continue
    next.modelsByMode[mode] = { ...target }
    changed = true
  }

  return changed ? { choices: next, previous, changed, switchedTo: target } : unchanged
}
