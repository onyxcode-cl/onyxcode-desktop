import { afterEach, describe, expect, it } from 'vitest'
import { setLang, t } from './i18n'
import { MODEL_FALLBACK_MAX } from './model-fallback'
import { DEFAULT_MODEL } from './types'
import {
  admitsFreeOnly,
  aiAvailability,
  automaticFallbacks,
  FREE_MODEL_PREFERENCE,
  firstFreeModel,
  hasZeroCost,
  isChoiceUnavailable,
  isConfiguredProvider,
  isVerifiedFreeChoice,
  priceStatus,
  reconcileChoices,
  resolveModel,
  sendGate,
  suggestedFreeFallbacks,
  type ProviderLike
} from './ai-availability'

const verified = { cost: { input: 0, output: 0 } }
const go: ProviderLike = { id: 'opencode-go', source: 'api', models: { 'deepseek-v4.1-flash': {}, 'other-go': {} } }
const free: ProviderLike = { id: 'opencode', source: 'custom', models: { 'fake-free-model': verified } }
const other: ProviderLike = { id: 'acme', source: 'api', models: { 'acme-1': {}, 'acme-2': {} } }
const saved = { providerID: 'opencode-go', modelID: 'deepseek-v4.1-flash' }
const defaults = { 'opencode-go': 'other-go', acme: 'acme-2' }

describe('tarifas de modelos gratuitos', () => {
  const zero = { input: 0, output: 0, cache: { read: 0, write: 0 } }
  const paid = { ...zero, cache: { read: 0, write: 0.001 } }

  it('acepta la tarifa base antigua y las tarifas con todos los tramos a cero', () => {
    expect(hasZeroCost({ input: 0, output: 0 })).toBe(true)
    expect(hasZeroCost({ ...zero, tiers: [zero], experimentalOver200K: zero, unverified: false })).toBe(true)
    expect(hasZeroCost(undefined)).toBe(false)
  })

  it.each([
    undefined,
    { ...zero, input: 1 },
    { ...zero, output: 1 },
    { ...zero, cache: { read: 0.01, write: 0 } },
    paid,
    { ...zero, tiers: [zero, { ...zero, output: 1 }] },
    { ...zero, tiers: [paid] },
    { ...zero, experimentalOver200K: { ...zero, input: 1 } },
    { ...zero, experimentalOver200K: paid },
    { ...zero, unverified: true }
  ])('la oferta gratuita descarta tarifas con cobros o sin verificar (%#)', (cost) => {
    const modelID = 'ling-3.1-flash-free'
    const provider = { ...free, models: { [modelID]: { cost, capabilities: { toolcall: true, input: { image: true } } } } }
    expect(firstFreeModel([provider])).toBeNull()
    expect(firstFreeModel([{ ...provider, models: { ...provider.models, otro: { cost: zero } } }])).toEqual({
      providerID: free.id,
      modelID: 'otro'
    })
    expect(resolveModel({ providerID: free.id, modelID: 'ausente' }, [provider], {})).toBeNull()
    // Una elección manual sigue disponible, sin presentar un precio dudoso como gratuito.
    const wanted = { providerID: free.id, modelID }
    expect(resolveModel(wanted, [provider], {})).toEqual(wanted)
    expect(sendGate('free-only', wanted, false, [provider])).toEqual({ blocked: false, reason: null, freeNote: false })
  })
})

describe('recomendación del servicio gratuito', () => {
  const visual = { ...verified, capabilities: { toolcall: true, input: { image: true } } }
  const tools = { ...verified, capabilities: { toolcall: true, input: { image: false } } }
  const text = { ...verified, capabilities: { toolcall: false, input: { image: false } } }
  const missing = { providerID: free.id, modelID: 'retirado' }

  it.each([
    [tools, visual],
    [verified, tools],
    [text, verified],
    [{ ...verified, capabilities: { toolcall: false, input: { image: true } } }, tools]
  ])('prioriza herramientas y revisión de imágenes antes del orden histórico (%#)', (lower, higher) => {
    const modelID = 'ling-3.1-flash-free'
    const provider = { ...free, models: { [modelID]: lower, nuevo: higher } }
    const recommended = { providerID: free.id, modelID: 'nuevo' }
    expect(firstFreeModel([provider])).toEqual(recommended)
    expect(resolveModel(missing, [provider], {})).toEqual(recommended)
    const explicit = { providerID: free.id, modelID }
    expect(resolveModel(explicit, [provider], {})).toEqual(explicit)
  })

  it('omite candidatos retirados y conserva el orden de preferencia a igualdad de capacidades', () => {
    const models = { nuevo: visual, 'hy4-flash-free': visual, 'muse-ember-1.1-free': { ...visual, status: 'deprecated' } }
    expect(firstFreeModel([{ ...free, models }])?.modelID).toBe('hy4-flash-free')
    expect(firstFreeModel([{ ...free, models: { texto: text } }])?.modelID).toBe('texto')
  })

  it('conserva el predeterminado de otro servicio al sustituir dentro de ese servicio', () => {
    const provider = { ...other, models: { nuevo: visual, 'acme-2': tools } }
    expect(firstFreeModel([provider])).toBeNull()
    expect(resolveModel({ ...missing, providerID: other.id }, [provider], defaults)?.modelID).toBe('acme-2')
  })

  const current = { providerID: free.id, modelID: 'actual' }

  it('sugiere hasta tres respaldos del mismo servicio con herramientas y en el orden del selector', () => {
    const models = { actual: visual, extra: tools, 'deepseek-v4.1-flash-free': tools, nuevo: visual, 'hy4-flash-free': visual }
    const providers = [
      { ...other, models: { externo: visual } },
      { ...free, models }
    ]
    expect(suggestedFreeFallbacks(providers, current)).toEqual([
      'opencode/hy4-flash-free',
      'opencode/nuevo',
      'opencode/deepseek-v4.1-flash-free'
    ])
    // El respaldo automático del motor ordena solo por preferencia y luego por catálogo (sin agrupar por imágenes).
    expect(automaticFallbacks(providers, current)).toEqual([
      'opencode/hy4-flash-free',
      'opencode/deepseek-v4.1-flash-free',
      'opencode/extra'
    ])
  })

  it('excluye del respaldo modelos sin herramientas confirmadas, retirados o de tarifa dudosa', () => {
    const models = {
      actual: visual,
      texto: text,
      desconocido: verified,
      viejo: { ...visual, status: 'deprecated' },
      sinTarifa: { capabilities: visual.capabilities },
      incierto: { ...visual, cost: { ...verified.cost, unverified: true } },
      cache: { ...visual, cost: { ...verified.cost, cache: { read: 1, write: 0 } } },
      'id inválido': visual,
      util: tools
    }
    expect(suggestedFreeFallbacks([{ ...free, models }], current)).toEqual(['opencode/util'])
  })

  it('reconoce la elección por modo sin proponer como respaldo los modelos ya elegidos', () => {
    const models = { actual: visual, otro: tools, respaldo: tools }
    const byMode = { chat: current, code: { ...current, modelID: 'otro' } }
    expect(suggestedFreeFallbacks([{ ...free, models }], missing, byMode)).toEqual(['opencode/respaldo'])
    expect(suggestedFreeFallbacks([{ ...free, models }], missing, { chat: missing })).toEqual([])
  })

  it('exige una elección gratuita vigente del servicio preinstalado', () => {
    const models = { actual: visual, respaldo: tools }
    expect(suggestedFreeFallbacks([{ ...other, models }], { ...current, providerID: other.id })).toEqual([])
    expect(suggestedFreeFallbacks([{ ...free, models }], missing)).toEqual([])
    for (const actual of [{}, { ...verified, status: 'deprecated' }, { cost: { input: 0, output: 1 } }]) {
      expect(suggestedFreeFallbacks([{ ...free, models: { ...models, actual } }], current)).toEqual([])
    }
  })
})

describe('disponibilidad de IA', () => {
  it('el gratuito preinstalado no cuenta como configurado', () => {
    expect(isConfiguredProvider(free)).toBe(false)
    expect(isConfiguredProvider(go)).toBe(true)
  })

  it('sin cargar: unknown, se envía el modelo pedido tal cual y no bloquea', () => {
    expect(aiAvailability(null)).toBe('unknown')
    const eff = resolveModel(saved, null, {})
    expect(eff).toEqual(saved)
    expect(sendGate('unknown', eff).blocked).toBe(false)
  })

  it('vacío: none, modelo null y bloquea', () => {
    expect(aiAvailability([])).toBe('none')
    const eff = resolveModel(saved, [], {})
    expect(eff).toBeNull()
    expect(sendGate('none', eff)).toEqual({ blocked: true, reason: 'no-ai', freeNote: false })
  })

  it('solo gratuito: free-only, el guardado de Go no existe y bloquea; ofrece el gratuito', () => {
    expect(aiAvailability([free])).toBe('free-only')
    const eff = resolveModel(saved, [free], {})
    expect(eff).toBeNull()
    expect(sendGate('free-only', eff).blocked).toBe(true)
    expect(firstFreeModel([free])).toEqual({ providerID: 'opencode', modelID: 'fake-free-model' })
    expect(firstFreeModel([go])).toBeNull()
    // Prefiere los que se sabe que responden, aunque no sean el primero del catálogo.
    const many = { ...free, models: { 'ling-3.0-flash-fin-free': verified, 'big-pickle': verified, 'muse-ember-1.1-free': verified } }
    expect(firstFreeModel([many])).toEqual({ providerID: 'opencode', modelID: 'muse-ember-1.1-free' })
    // Un modelo obsoleto nunca se elige, ni siquiera si es el preferido o el primero.
    const retired = { ...verified, status: 'deprecated' }
    const dep = { ...free, models: { 'exo-free': retired, 'muse-ember-1.1-free': retired, 'big-pickle': verified } }
    expect(firstFreeModel([dep])).toEqual({ providerID: 'opencode', modelID: 'big-pickle' })
    const noPref = { ...free, models: { 'otro-free': verified, 'zeta-free': verified } }
    expect(firstFreeModel([noPref])).toEqual({ providerID: 'opencode', modelID: 'otro-free' })
    expect(firstFreeModel(null)).toBeNull()
  })

  it('gratuito elegido explícitamente: envía con nota suave', () => {
    const wanted = { providerID: 'opencode', modelID: 'fake-free-model' }
    const eff = resolveModel(wanted, [free], {})
    expect(eff).toEqual(wanted)
    expect(sendGate('free-only', eff)).toEqual({ blocked: false, reason: null, freeNote: false })
    expect(sendGate('free-only', eff, false, [free]).freeNote).toBe(true)
  })

  it('Go con modelo guardado inválido no autoriza un sustituto de tarifa desconocida', () => {
    const wanted = { providerID: 'opencode-go', modelID: 'no-existe' }
    expect(aiAvailability([free, go])).toBe('ready')
    expect(resolveModel(wanted, [free, other, go], defaults)).toBeNull()
    expect(wanted.modelID).toBe('no-existe')
  })

  it('modelo guardado válido se respeta', () => {
    expect(resolveModel(saved, [go, other], defaults)).toEqual(saved)
  })

  it('otro proveedor configurado sin Go: usa su predeterminado', () => {
    expect(resolveModel(saved, [free, other], defaults)).toEqual({ providerID: 'acme', modelID: 'acme-2' })
    expect(sendGate('ready', { providerID: 'acme', modelID: 'acme-2' })).toEqual({ blocked: false, reason: null, freeNote: false })
  })
})

describe('elección explícita que falta (F8-B42)', () => {
  const luna = { providerID: 'opencode-go', modelID: 'gpt-5.6-luna' }
  const goWithoutLuna: ProviderLike = { id: 'opencode-go', source: 'api', models: { 'deepseek-v4.1-flash': {}, 'other-go': {} } }
  const goWithLuna: ProviderLike = { id: 'opencode-go', source: 'api', models: { 'deepseek-v4.1-flash': {}, 'gpt-5.6-luna': {} } }

  it('modelo elegido ausente de la lista cargada: no disponible si no hay sustituto verificado', () => {
    expect(isChoiceUnavailable(luna, [goWithoutLuna])).toBe(true)
    expect(resolveModel(luna, [goWithoutLuna], defaults)).toBeNull()
  })

  it('modelo presente: disponible', () => {
    expect(isChoiceUnavailable(luna, [goWithLuna])).toBe(false)
  })

  it('proveedor sin clave (no está en la lista): no disponible, la elección no cambia', () => {
    const anthropic = { providerID: 'anthropic', modelID: 'claude-x' }
    expect(isChoiceUnavailable(anthropic, [goWithLuna])).toBe(true)
    expect(anthropic).toEqual({ providerID: 'anthropic', modelID: 'claude-x' })
  })

  it('lista aún sin cargar: nunca no disponible', () => {
    expect(isChoiceUnavailable(luna, null)).toBe(false)
  })

  it('sin IA configurada (vacío o solo gratuito): no aplica, manda el aviso de «conecta una IA»', () => {
    expect(isChoiceUnavailable(luna, [])).toBe(false)
    expect(isChoiceUnavailable(luna, [free])).toBe(false)
  })

  it('el predeterminado de fábrica nunca elegido sí puede sustituirse (usuario nuevo con otra IA)', () => {
    expect(isChoiceUnavailable(DEFAULT_MODEL, [other])).toBe(false)
  })

  it('con la elección no disponible el envío se bloquea con motivo propio, sin freeNote', () => {
    expect(sendGate('ready', null, true)).toEqual({ blocked: true, reason: 'model-unavailable', freeNote: false })
    expect(sendGate('ready', luna, false).blocked).toBe(false)
  })
})

describe('reconcileChoices', () => {
  const freeGo = { ...go, models: { 'deepseek-v4.1-flash': verified, 'other-go': verified } }
  const gpt = { providerID: 'openai', modelID: 'gpt-5' }
  const openai: ProviderLike = { id: 'openai', source: 'custom', models: { 'gpt-5': {} } }
  const base = { defaultModel: gpt, modelsByMode: { chat: gpt, code: { providerID: 'opencode-go', modelID: 'other-go' } } }
  it('conectar una cuenta o recibir una lista incompleta no autoriza a cambiar las elecciones', () => {
    for (const previous of [null, [], ['openai']]) {
      for (const providers of [[openai, freeGo], [freeGo]]) {
        expect(reconcileChoices(base, providers, defaults, previous)).toMatchObject({ changed: false, choices: base, switchedTo: null })
      }
    }
  })
  it('si Go ya estaba conectado no toca la elección explícita', () => {
    expect(reconcileChoices(base, [openai, go], defaults, ['openai', 'opencode-go']).changed).toBe(false)
  })
  it('solo mueve las elecciones de la cuenta desconectada a una alternativa protegida', () => {
    const r = reconcileChoices(base, [freeGo], defaults, ['openai', 'opencode-go'], 'openai')
    expect(r.choices.defaultModel).toEqual({ providerID: 'opencode-go', modelID: 'other-go', freeOnly: true })
    expect(r.choices.modelsByMode.chat).toEqual(r.choices.defaultModel)
    expect(r.choices.modelsByMode.code).toEqual(base.modelsByMode.code)
    expect(r.previous).toEqual(base)
  })
  it('una desconexión no implica aceptar cambios para otras cuentas ni «solo gratis»', () => {
    const limited = { ...gpt, freeOnly: true as const }
    const third = { providerID: 'otra', modelID: 'sin-listar' }
    const x = { defaultModel: third, modelsByMode: { chat: limited, code: gpt, tasks: third } }
    expect(reconcileChoices(x, [freeGo], defaults, null, 'openai').changed).toBe(false)
    expect(reconcileChoices(x, [freeGo, openai], defaults, ['openai'], 'openai').changed).toBe(false)
    const after = reconcileChoices(x, [freeGo], defaults, ['openai'], 'openai')
    expect(after.choices).toEqual({
      ...x,
      modelsByMode: { chat: limited, code: { ...base.modelsByMode.code, freeOnly: true }, tasks: third }
    })
  })
  it('conectar Go o perder un proveedor no lleva a pago el predeterminado ni las elecciones de cada modo', () => {
    const ref = { providerID: 'opencode', modelID: 'retirado' }
    const paid = { ...go, models: { [saved.modelID]: { cost: { input: 1, output: 0 } } } }
    for (const defaultModel of [ref, saved]) {
      const choices = { defaultModel, modelsByMode: { code: ref, tasks: ref } }
      expect(reconcileChoices(choices, [paid], defaults, ['opencode']).changed).toBe(false)
      expect(reconcileChoices(choices, [paid], defaults, ['opencode', 'opencode-go'], 'opencode').changed).toBe(false)
    }
  })
  it('sin lista cargada o sin IA configurada no cambia nada', () => {
    expect(reconcileChoices(base, null, defaults, []).changed).toBe(false)
    expect(reconcileChoices(base, [free], defaults, []).changed).toBe(false)
  })
  it('si Go no tiene DEFAULT_MODEL tampoco reescribe la selección', () => {
    const g2: ProviderLike = { id: 'opencode-go', source: 'api', models: { 'other-go': verified } }
    expect(reconcileChoices(base, [openai, g2], defaults, ['openai']).choices).toEqual(base)
  })
})

describe('modelo gratuito guardado que el catálogo ya no trae (reinicio con catálogo recortado)', () => {
  const freeList: ProviderLike = { id: 'opencode', source: 'custom', models: { 'big-pickle': verified, 'muse-ember-1.1-free': verified } }
  const savedFree = { providerID: 'opencode', modelID: 'otro-modelo-free' }

  it('sin IA configurada sigue usando el gratuito (no «Aún no conectaste ninguna IA»)', () => {
    const eff = resolveModel(savedFree, [freeList], {})
    expect(eff).toEqual({ providerID: 'opencode', modelID: 'muse-ember-1.1-free' })
    const gate = sendGate(aiAvailability([freeList]), eff, false, [freeList])
    expect(gate).toEqual({ blocked: false, reason: null, freeNote: true })
  })

  it('prefiere otro gratuito verificado del mismo proveedor aunque exista otra cuenta configurada', () => {
    expect(resolveModel(savedFree, [freeList, other], defaults)).toEqual({ providerID: 'opencode', modelID: 'muse-ember-1.1-free' })
  })
  it.each([
    {},
    { cost: { input: 1, output: 0 } },
    { cost: { ...verified.cost, unverified: true } },
    { cost: { ...verified.cost, tiers: [{ input: 0, output: 1 }] } },
    { cost: { ...verified.cost, cache: { read: 1, write: 0 } } }
  ])('el nombre no autoriza al sustituto con tarifa %j y se admite si se elige expresamente', (model) => {
    const catalog = { ...freeList, models: { 'otro-free': model } }
    expect(resolveModel(savedFree, [catalog, go], defaults)).toBeNull()
    const explicit = { providerID: 'opencode', modelID: 'otro-free' }
    expect(resolveModel(explicit, [catalog, go], defaults)).toEqual(explicit)
  })
  it('salta un predeterminado de pago y un modelo obsoleto para encontrar una opción gratuita', () => {
    const models = { 'acme-2': { cost: { input: 1, output: 0 } }, old: { ...verified, status: 'deprecated' }, safe: verified }
    expect(resolveModel(savedFree, [go, { ...other, models }], defaults)).toEqual({ providerID: 'acme', modelID: 'safe' })
  })

  it('el predeterminado de fábrica sigue sin sustituirse por uno gratuito a escondidas', () => {
    expect(resolveModel(DEFAULT_MODEL, [freeList], {})).toBeNull()
  })

  it('proveedor gratuito sin modelos vigentes: sigue sin haber ninguno', () => {
    expect(resolveModel(savedFree, [{ ...freeList, models: { x: { status: 'deprecated' } } }], {})).toBeNull()
  })
})

describe('respaldo automático y preferencia (motor-respaldo)', () => {
  const tool = { ...verified, capabilities: { toolcall: true } }
  it('la preferencia empieza por modelos con entregas y no nombra retirados ni sin datos a favor', () => {
    expect(FREE_MODEL_PREFERENCE.slice(0, 2)).toEqual(['muse-ember-1.1-free', 'hy4-flash-free'])
    // Con cuota agotada en los primeros, el motor sigue por esta lista: un modelo que ya entregó no puede depender del orden del catálogo.
    expect(FREE_MODEL_PREFERENCE.slice(2)).toEqual(['deepseek-v4.1-flash-free', 'iceman-free', 'flint-v1.1-free'])
    for (const sinEntregas of ['ling-3.1-flash-free', 'mimo-v2.6-flash-free', 'nemotron-3.5-lightning-free', 'big-pickle'])
      expect(FREE_MODEL_PREFERENCE).not.toContain(sinEntregas)
  })
  it('lista automática: mismo servicio, gratis verificados con herramientas, sin el actual, por preferencia y hasta 3', () => {
    const models = {
      'zeta-free': tool,
      'hy4-flash-free': tool,
      'muse-ember-1.1-free': tool,
      'sin-herramientas': verified,
      caro: { cost: { input: 1, output: 1 }, capabilities: { toolcall: true } },
      viejo: { ...tool, status: 'deprecated' },
      'flint-v1.1-free': tool
    }
    const providers = [
      { ...free, models },
      { ...other, models: { 'acme-free': tool } }
    ]
    const current = { providerID: 'opencode', modelID: 'hy4-flash-free' }
    expect(automaticFallbacks(providers, current)).toEqual([
      'opencode/muse-ember-1.1-free',
      'opencode/flint-v1.1-free',
      'opencode/zeta-free'
    ])
    // nunca desde un modelo de pago o desconocido
    expect(automaticFallbacks(providers, { providerID: 'opencode', modelID: 'caro' })).toEqual([])
    expect(automaticFallbacks(providers, { providerID: 'acme', modelID: 'acme-1' })).toEqual([])
  })
})

describe('textos del respaldo en Ajustes', () => {
  afterEach(() => setLang('es'))
  // El tope de MODEL_FALLBACK_MAX es el de la lista elegida a mano. El automático depende del motor (3 el fijado, hasta 12 por cuota uno
  // posterior): no se promete un número y la lista mostrada se presenta como «los primeros».
  it.each([
    ['es', /^Puedes elegir hasta 3 modelos gratuitos a mano/, /primeros/, /Lazunox prueba hasta/],
    ['en', /^You can choose up to 3 free models yourself/, /first/, /Lazunox tries up to/]
  ] as const)('%s: el límite de 3 se refiere a la elección propia', (lang, chosen, first, promise) => {
    setLang(lang)
    const description = t('models.fallback.description', { max: MODEL_FALLBACK_MAX })
    expect(description).toMatch(chosen)
    expect(description).not.toMatch(promise)
    expect(t('models.fallback.auto')).toMatch(first)
  })
})

describe('priceStatus: el precio que muestra un selector', () => {
  const zero = { input: 0, output: 0, cache: { read: 0, write: 0 } }
  const list = (cost?: object, id = 'p'): ProviderLike[] => [{ id, source: 'api', models: { m: { ...(cost ? { cost } : {}) } } }]
  it.each([
    ['cero vigente', zero, 'free'],
    ['de pago', { ...zero, input: 3 }, 'paid'],
    ['cobra solo la caché', { ...zero, cache: { read: 0.1, write: 0 } }, 'paid'],
    ['caducado', { ...zero, stale: true }, 'unknown'],
    ['sin respaldo del catálogo', { ...zero, unverified: true }, 'unknown'],
    ['sin tarifa', undefined, 'unknown']
  ] as const)('%s', (_, cost, status) => {
    const ref = { providerID: 'p', modelID: 'm' }
    expect(priceStatus(list(cost), ref)).toBe(status)
    expect(isVerifiedFreeChoice(list(cost), ref)).toBe(status === 'free')
    // Con «solo gratis» sale lo confirmado. Lo caducado llega al motor, que lo renueva o lo detiene.
    const asked = status === 'free' || !!(cost && 'stale' in cost)
    expect(admitsFreeOnly(list(cost), ref)).toBe(asked)
    expect(isChoiceUnavailable({ ...ref, freeOnly: true }, list(cost))).toBe(!asked)
    expect(resolveModel({ ...ref, freeOnly: true }, list(cost), {})).toEqual(asked ? { ...ref, freeOnly: true } : null)
    // Sin el límite se puede elegir cualquiera.
    expect(isChoiceUnavailable(ref, list(cost))).toBe(false)
  })
  it('un modelo ausente no tiene precio, y una ruta de OpenRouter sin garantía no figura gratis', () => {
    expect(priceStatus(list(zero), { providerID: 'p', modelID: 'otro' })).toBeNull()
    expect(priceStatus(null, { providerID: 'p', modelID: 'm' })).toBeNull()
    expect(priceStatus(list(zero, 'openrouter'), { providerID: 'openrouter', modelID: 'm' })).toBe('unknown')
  })
})
