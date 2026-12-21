import { describe, expect, it } from 'vitest'
import { freeOpenRouterFallback, suggestedFreeFallbacks, type ProviderLike } from './ai-availability'

const zero = { input: 0, output: 0, cache: { read: 0, write: 0 } }
const visual = { cost: zero, capabilities: { toolcall: true, input: { image: true } } }
const tools = { ...visual, capabilities: { toolcall: true, input: { image: false } } }
const builtin = { id: 'opencode', source: 'custom', models: { actual: visual, a: tools, b: visual, c: visual, d: tools } }
const router = {
  id: 'openrouter',
  source: 'api',
  models: { 'openrouter/free': tools, 'acme/imagen:free': visual, 'acme/texto:free': tools }
}
const current = { providerID: 'opencode', modelID: 'actual' }
const routed = { providerID: 'openrouter', modelID: 'acme/imagen:free' }

describe('respaldo gratuito entre servicios conectados', () => {
  it('reserva una plaza externa solo con permiso y prioriza herramientas con visión', () => {
    const list = [router, builtin]
    expect(suggestedFreeFallbacks(list, current)).toEqual(['opencode/b', 'opencode/c', 'opencode/a'])
    expect(suggestedFreeFallbacks(list, current, {}, true)).toEqual(['opencode/b', 'opencode/c', 'openrouter/acme/imagen:free'])
    expect(suggestedFreeFallbacks(list, current, { tasks: routed }, true)).toEqual([
      'opencode/b',
      'opencode/c',
      'openrouter/openrouter/free'
    ])
  })

  it('considera las elecciones de Chat, Code y Overdrive y omite modelos activos de cualquier servicio', () => {
    const missing = { providerID: 'otro', modelID: 'ausente' }
    for (const mode of ['chat', 'code', 'tasks']) {
      expect(suggestedFreeFallbacks([builtin, router], missing, { [mode]: routed }, true)).toEqual([
        'openrouter/openrouter/free',
        'openrouter/acme/texto:free',
        'opencode/actual'
      ])
    }
    expect(suggestedFreeFallbacks([router, builtin], routed, { code: current })).toEqual([
      'openrouter/openrouter/free',
      'openrouter/acme/texto:free'
    ])
  })

  it('no recomienda una IA local ni un proveedor de suscripción con tarifas a cero', () => {
    const list = [builtin, { ...router, id: 'ollama' }, { ...router, id: 'opencode-go' }]
    expect(suggestedFreeFallbacks(list, current, {}, true)).toEqual(['opencode/b', 'opencode/c', 'opencode/a'])
    expect(suggestedFreeFallbacks(list, { ...routed, providerID: 'ollama' }, {}, true)).toEqual([])
  })

  it('requiere conexión guardada al elegir el servicio externo o proponerlo como alternativa', () => {
    for (const source of ['env', 'custom', 'config']) {
      const list = [builtin, { ...router, source }]
      expect(suggestedFreeFallbacks(list, routed, {}, true)).toEqual([])
      expect(suggestedFreeFallbacks(list, current, {}, true)).toEqual(['opencode/b', 'opencode/c', 'opencode/a'])
    }
  })

  it('excluye promociones, rutas alteradas y modelos sin herramientas aunque declaren coste cero', () => {
    const check = (id: string, model: unknown = visual): boolean => freeOpenRouterFallback({ ...router, models: { [id]: model } }, id)
    for (const id of ['acme/promo', 'acme/gratis', 'acme/foo:free:online', 'openrouter/auto', ':free', 'raro id:free']) {
      expect(check(id)).toBe(false)
    }
    const id = routed.modelID
    for (const value of [
      { id: 'otro' },
      { providerID: 'otro' },
      { api: { id: 'acme/modelo-de-pago' } },
      { api: { url: 'http://localhost:3000' } },
      { capabilities: { toolcall: false } },
      { capabilities: {} },
      { status: 'deprecated' }
    ])
      expect(check(id, { ...visual, ...value })).toBe(false)
    expect(freeOpenRouterFallback({ ...router, options: { baseURL: 'https://example.org' } }, id)).toBe(false)
    expect(check(id, { ...visual, api: { id, url: 'https://openrouter.ai/api/v1' } })).toBe(true)
  })

  it('exige coste cero y caché verificada en cada tramo, también para el modelo de origen', () => {
    const absent = { input: 0, output: 0 }
    const charged = { ...zero, cache: { read: 0, write: 0.001 } }
    for (const cost of [
      undefined,
      absent,
      charged,
      { ...zero, unverified: true },
      { ...zero, input: 1 },
      { ...zero, output: 1 },
      { ...zero, tiers: [zero, charged] },
      { ...zero, tiers: [absent] },
      { ...zero, experimentalOver200K: absent },
      { ...zero, experimentalOver200K: charged }
    ]) {
      const provider: ProviderLike = { ...router, models: { [routed.modelID]: { ...visual, cost } } }
      expect(freeOpenRouterFallback(provider, routed.modelID)).toBe(false)
      expect(suggestedFreeFallbacks([builtin, provider], routed, {}, true)).toEqual([])
    }
  })
})
