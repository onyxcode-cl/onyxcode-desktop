/** Con una lista parcial de modelos, la elección de la persona se conserva y el envío espera: no se cambia por otro modelo. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_MODEL } from '@shared/types'
import { useSettings } from '../stores/settings'
import { useProviders } from '../stores/providers'
import { currentAiGate } from './ai-gate'

const cost = { input: 0, output: 0, cache: { read: 0, write: 0 } }
const preinstalled = { id: 'opencode', name: 'OpenCode', source: 'custom', models: { libre: { cost } } }
const zeta = { id: 'zeta', name: 'Zeta', source: 'api', models: { libre: { cost } } }
const acme = { id: 'acme', name: 'Acme', source: 'api', models: { tarde: {} } }
const wanted = { providerID: 'acme', modelID: 'tarde' }
const strict = { strict: true }
const blocked = { effective: null, unavailable: true, gate: { blocked: true, reason: 'model-unavailable' } }
const list = (...providers: unknown[]): void => useProviders.setState({ providers: providers as never, defaults: {}, loaded: true })

beforeEach(() => useProviders.setState({ providers: [], defaults: {}, loaded: false, loading: false, client: null, error: null }))

describe('currentAiGate estricto', () => {
  it('tras deshacer la desconexión solo acepta alternativas gratuitas verificadas, aun con un proveedor de pago disponible', () => {
    const original = useSettings.getState().settings
    try {
      useSettings.setState({ settings: { ...original, defaultModel: DEFAULT_MODEL, defaultModelChosen: false } })
      const auto = { strict: true, automatic: true }
      expect(currentAiGate(DEFAULT_MODEL, auto)).toMatchObject(blocked)
      list(acme, zeta)
      expect(currentAiGate(DEFAULT_MODEL, auto).effective).toEqual({ providerID: 'zeta', modelID: 'libre', freeOnly: true })
      expect(currentAiGate(DEFAULT_MODEL, strict)).toMatchObject(blocked)
      list(acme)
      expect(currentAiGate(DEFAULT_MODEL, auto)).toMatchObject(blocked)
      list({ ...zeta, models: { libre: { cost: { input: 1, output: 2 } } } })
      expect(currentAiGate(DEFAULT_MODEL, auto).effective).toBeNull()
    } finally {
      useSettings.setState({ settings: original })
    }
  })
  it('conserva la elección ausente y la recupera cuando llega la lista completa', async () => {
    const answers = [[zeta], [zeta, acme]]
    const client = { config: { providers: vi.fn(async () => ({ data: { providers: answers.shift(), default: {} } })) } } as never
    expect(currentAiGate(wanted, strict)).toMatchObject({ effective: wanted, gate: { blocked: false } })
    await useProviders.getState().load(client)
    expect(currentAiGate(wanted, strict)).toMatchObject(blocked)
    await useProviders.getState().refresh(client)
    expect(currentAiGate(wanted, strict)).toMatchObject({ effective: wanted, unavailable: false, gate: { blocked: false } })
  })

  it('tampoco cambia de modelo dentro del servicio preinstalado', () => {
    list(preinstalled)
    expect(currentAiGate({ providerID: 'opencode', modelID: 'ausente' }, strict)).toMatchObject(blocked)
  })

  it('primera configuración: sin IA propia pide conectar una, y con una se usa su predeterminado', () => {
    const automatic = { ...strict, automatic: true }
    list(preinstalled)
    expect(currentAiGate(DEFAULT_MODEL, automatic)).toMatchObject({ effective: null, unavailable: false, gate: { reason: 'no-ai' } })
    list(preinstalled, acme)
    expect(currentAiGate({ ...DEFAULT_MODEL }, strict)).toMatchObject(blocked)
    expect(currentAiGate(DEFAULT_MODEL, automatic)).toMatchObject({ effective: wanted, gate: { blocked: false } })
  })

  it('«solo gratis» exige el modelo elegido con tarifa cero', () => {
    list(zeta, acme)
    expect(currentAiGate({ ...wanted, freeOnly: true }, strict)).toMatchObject(blocked)
    const free = { providerID: 'zeta', modelID: 'libre', freeOnly: true as const }
    expect(currentAiGate(free, strict).effective).toEqual(free)
  })

  it('en un paso solo se admite el modelo gratuito de la conversación, nunca un tercero', () => {
    const conversation = { providerID: 'zeta', modelID: 'libre' }
    list(zeta)
    // Un modelo puesto para el paso es una elección aunque coincida con el de fábrica.
    for (const role of [wanted, DEFAULT_MODEL]) {
      expect(currentAiGate(role, { strict: true, conversation }).effective).toEqual(conversation)
      expect(currentAiGate(role, { strict: true, conversation: { ...conversation, modelID: 'otro' } })).toMatchObject(blocked)
    }
  })

  it('sin `strict` se mantiene la sustitución por uno gratuito verificado', () => {
    list(zeta)
    expect(currentAiGate(wanted).effective).toEqual({ providerID: 'zeta', modelID: 'libre' })
  })
})
