// @vitest-environment jsdom
import '../../../../../test/jsdom-first'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Provider } from '@opencode-ai/sdk/v2/client'
import type { ModelCost } from '@shared/ai-availability'
import { DEFAULT_SETTINGS } from '@shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const callMock = vi.hoisted(() => vi.fn())
vi.mock('../../../lib/api', () => ({ call: callMock, api: { on: () => () => undefined } }))

import { freeProviders, ModelFallbackBlock } from './ModelFallbackBlock'
import { useSettings } from '../../../stores/settings'
import { applyLangPref } from '../../../lib/i18n'

const model = (id: string, cost?: ModelCost, status = 'active'): unknown => ({
  id,
  name: `Modelo ${id}`,
  status,
  cost
})
const providers = [
  {
    id: 'opencode',
    name: 'OpenCode',
    models: { 'big-free': model('big-free', { input: 0, output: 0 }), caro: model('caro', { input: 1, output: 2 }), sin: model('sin') }
  },
  {
    id: 'otro',
    name: 'Otro',
    models: { gratis: model('gratis', { input: 0, output: 0 }), viejo: model('viejo', { input: 0, output: 0 }, 'deprecated') }
  }
] as unknown as Provider[]

let host: HTMLDivElement
let root: Root
let update: ReturnType<typeof vi.fn>

function mount(
  modelFallback = DEFAULT_SETTINGS.modelFallback,
  defaultModel = DEFAULT_SETTINGS.defaultModel,
  catalog = providers,
  modelsByMode?: Parameters<typeof ModelFallbackBlock>[0]['modelsByMode']
): void {
  update = vi.fn(async () => undefined)
  act(() => useSettings.setState({ settings: { ...DEFAULT_SETTINGS, modelFallback, defaultModel }, update }))
  act(() => root.render(createElement(ModelFallbackBlock, { providers: catalog, modelsByMode })))
}
beforeEach(() => {
  applyLangPref('es')
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('ModelFallbackBlock', () => {
  const current = { providerID: 'opencode', modelID: 'actual' }
  const base = providers[0].models['big-free']
  const candidate = (id: string, image: boolean) => ({
    ...base,
    id,
    name: `Modelo ${id}`,
    capabilities: { ...base.capabilities, toolcall: true, input: { ...base.capabilities?.input, image } }
  })
  const catalog: Provider[] = [
    {
      ...providers[0],
      models: { actual: candidate('actual', true), codigo: candidate('codigo', false), visual: candidate('visual', true) }
    },
    { ...providers[1], models: { externo: candidate('externo', true) } }
  ]
  const zero = { input: 0, output: 0, cache: { read: 0, write: 0 } }
  const router: Provider = {
    ...providers[1],
    id: 'openrouter',
    name: 'OpenRouter',
    source: 'api',
    models: {
      'acme/video:free': { ...candidate('acme/video:free', true), cost: zero },
      'acme/promo': { ...candidate('acme/promo', true), cost: zero },
      'acme/coste:free': { ...candidate('acme/coste:free', true), cost: { ...zero, output: 1 } }
    }
  }

  const otherSwitch = (): HTMLButtonElement =>
    host.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Permitir también modelos de otro servicio"]')!
  const enabledSwitch = (): HTMLButtonElement =>
    host.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Cambiar solo a otro modelo gratuito"]')!

  it('por defecto está encendido y muestra, sin guardar nada, qué modelos usaría el respaldo automático con el modelo actual', () => {
    mount(undefined, current, catalog)
    expect(enabledSwitch().getAttribute('aria-checked')).toBe('true')
    const auto = host.querySelector('[data-testid="model-fallback-auto"]')!
    expect(auto.textContent).toContain('Automático')
    expect(Array.from(auto.querySelectorAll('li'), (li) => li.textContent)).toEqual(['Modelo codigo · Zen', 'Modelo visual · Zen'])
    expect(host.querySelector('button[aria-describedby]')).toBeNull()
    expect(update).not.toHaveBeenCalled()
  })

  it('muestra el automático para el modelo de cada modo, no solo para el predeterminado, y nunca uno de pago', () => {
    const paid = {
      ...catalog[0],
      models: { ...catalog[0].models, caro: { ...candidate('caro', true), cost: { input: 1, output: 2, cache: { read: 0, write: 0 } } } }
    }
    mount(undefined, { providerID: 'otro', modelID: 'externo-de-pago' }, [paid, catalog[1]], { chat: current })
    const groups = Array.from(host.querySelectorAll('[data-testid="model-fallback-auto-group"]'))
    expect(groups).toHaveLength(1)
    expect(groups[0].textContent).toContain('Si falla Modelo actual · Zen:')
    expect(Array.from(groups[0].querySelectorAll('li'), (li) => li.textContent)).toEqual(['Modelo codigo · Zen', 'Modelo visual · Zen'])
    mount(undefined, { providerID: 'otro', modelID: 'externo-de-pago' }, [paid, catalog[1]])
    expect(host.querySelector('[data-testid="model-fallback-auto"]')!.textContent).toContain('no hay otro modelo gratuito')
    expect(update).not.toHaveBeenCalled()
  })

  it('el interruptor lo apaga (y conserva la lista); apagado oculta la lista y «otro servicio»', () => {
    mount({ enabled: true, models: ['opencode/codigo'], otherProvider: false }, current, catalog)
    act(() => enabledSwitch().click())
    expect(update).toHaveBeenLastCalledWith({ modelFallback: { enabled: false, models: ['opencode/codigo'], otherProvider: false } })
    mount({ enabled: false, models: ['opencode/codigo'], otherProvider: true }, current, catalog)
    expect(enabledSwitch().getAttribute('aria-checked')).toBe('false')
    expect(host.textContent).not.toContain('Modelo codigo')
    expect(otherSwitch()).toBeNull()
    expect(host.textContent).not.toContain('se enviará al otro servicio')
  })

  it('no reemplaza listas manuales ni cambia una preferencia de otro servicio', () => {
    mount({ enabled: true, models: ['opencode/codigo'], otherProvider: false }, current, catalog)
    expect(host.textContent).not.toContain('Activar respaldo gratuito')
    expect(host.textContent).toContain('Modelo codigo')
    expect(update).not.toHaveBeenCalled()
    mount({ enabled: true, models: ['opencode/codigo'], otherProvider: true }, current, [...catalog, router])
    expect(host.querySelector('button[aria-describedby]')).toBeNull()
    expect(update).not.toHaveBeenCalled()
  })

  it('solo propone el servicio externo con permiso y espera la aprobación de la lista antes de guardarla', () => {
    const connected = [...catalog, router]
    mount(undefined, current, connected)
    expect(host.textContent).not.toContain('OpenRouter')
    act(() => otherSwitch().click())
    expect(update).toHaveBeenCalledWith({ modelFallback: { enabled: true, models: [], otherProvider: true } })
    mount({ enabled: true, models: [], otherProvider: true }, current, connected)
    const button = host.querySelector<HTMLButtonElement>('button[aria-describedby]')!
    const preview = document.getElementById(button.getAttribute('aria-describedby')!)!
    expect(preview.textContent).toContain('Modelos gratuitos de tus servicios conectados')
    expect(button.textContent).toBe('Usar estos respaldos')
    expect(Array.from(preview.querySelectorAll('li'), (li) => li.textContent)).toEqual([
      'Modelo visual · Zen',
      'Modelo codigo · Zen',
      'Modelo acme/video:free · OpenRouter'
    ])
    expect(update).not.toHaveBeenCalled()
    act(() => button.click())
    expect(update).toHaveBeenCalledWith({
      modelFallback: { enabled: true, models: ['opencode/visual', 'opencode/codigo', 'openrouter/acme/video:free'], otherProvider: true }
    })
  })

  it('permite añadir a mano solo rutas gratuitas de OpenRouter y conserva la lista al revocar el permiso', () => {
    const connected = [...catalog, router, { ...router, id: 'ollama', name: 'IA local' }]
    const models = ['opencode/codigo']
    mount({ enabled: true, models, otherProvider: false }, current, connected)
    const picker = () => host.querySelector<HTMLButtonElement>('[aria-label="Añadir un modelo de respaldo"]')!
    act(() => picker().click())
    expect(host.textContent).not.toContain('OpenRouter')
    act(() => picker().click())
    mount({ enabled: true, models, otherProvider: true }, current, connected)
    act(() => picker().click())
    expect(host.textContent).not.toContain('IA local')
    expect(host.textContent).toContain('Modelo acme/video:free')
    expect(host.textContent).not.toContain('Modelo acme/promo')
    expect(host.textContent).not.toContain('Modelo acme/coste:free')
    const option = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="option"]')).find((b) =>
      b.textContent?.includes('acme/video')
    )
    act(() => option!.click())
    const chosen = [...models, 'openrouter/acme/video:free']
    expect(update).toHaveBeenCalledWith({ modelFallback: { enabled: true, models: chosen, otherProvider: true } })
    mount({ enabled: true, models: chosen, otherProvider: true }, current, connected)
    act(() => otherSwitch().click())
    expect(update).toHaveBeenCalledWith({ modelFallback: { enabled: true, models: chosen, otherProvider: false } })
  })

  it('dice cuándo el automático no tiene alternativa (modelo de pago o único gratuito del servicio)', () => {
    applyLangPref('en')
    mount(undefined, DEFAULT_SETTINGS.defaultModel, catalog)
    expect(host.textContent).toContain('there is no other free model from the same service')
    mount(undefined, { ...current, modelID: 'big-free' })
    expect(host.textContent).toContain('there is no other free model from the same service')
    mount(undefined, current, catalog)
    expect(host.textContent).toContain('If Modelo actual · Zen fails:')
    expect(update).not.toHaveBeenCalled()
  })

  it('solo ofrece modelos de coste 0 declarado, sin retirados ni los ya elegidos', () => {
    const all = freeProviders(providers, [])
    expect(all.flatMap((p) => Object.keys(p.models).map((m) => `${p.id}/${m}`))).toEqual(['opencode/big-free', 'otro/gratis'])
    expect(freeProviders(providers, ['otro/gratis']).map((p) => p.id)).toEqual(['opencode'])
  })

  it('descarta cobros de caché y de contexto largo, y tarifas sin verificar aunque el nombre diga gratis', () => {
    const zero = { input: 0, output: 0 }
    const paid = { ...zero, cache: { read: 0.2, write: 0 } }
    const models = {
      cache: model('cache', paid),
      tiers: model('tiers', { ...zero, tiers: [zero, paid] }),
      largo: model('largo', { ...zero, experimentalOver200K: paid }),
      'duda-free': model('duda-free', { ...zero, unverified: true }),
      gratis: model('gratis', { ...zero, tiers: [zero], experimentalOver200K: zero })
    }
    const choices = freeProviders([{ ...providers[0], models } as Provider], [])
    expect(Object.keys(choices[0].models)).toEqual(['gratis'])
  })

  it('«otro servicio» está apagado por defecto y el aviso solo sale al encenderlo; al encender guarda true', () => {
    mount()
    const sw = otherSwitch()
    expect(sw.getAttribute('aria-checked')).toBe('false')
    expect(host.textContent).not.toContain('se enviará al otro servicio')
    expect(host.textContent).toContain('Automático')
    act(() => sw.click())
    expect(update).toHaveBeenLastCalledWith({ modelFallback: { enabled: true, models: [], otherProvider: true } })
  })

  it('muestra el aviso de privacidad cuando está encendido', () => {
    mount({ enabled: true, models: ['opencode/big-free'], otherProvider: true })
    expect(host.textContent).toContain('se enviará al otro servicio')
    expect(host.textContent).toContain('Modelo big-free')
  })

  it('quitar un modelo guarda la lista sin él', () => {
    mount({ enabled: true, models: ['opencode/big-free', 'otro/gratis'], otherProvider: false })
    const rm = host.querySelector<HTMLButtonElement>('button[aria-label^="Quitar Modelo big-free"]')!
    act(() => rm.click())
    expect(update).toHaveBeenLastCalledWith({ modelFallback: { enabled: true, models: ['otro/gratis'], otherProvider: false } })
  })

  it('con 3 elegidos ya no se ofrece añadir más', () => {
    mount({ enabled: true, models: ['a/x', 'b/y', 'c/z'], otherProvider: false })
    expect(host.querySelector('[aria-label="Añadir un modelo de respaldo"]')).toBeNull()
  })
})
