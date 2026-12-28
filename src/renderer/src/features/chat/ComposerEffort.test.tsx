// @vitest-environment jsdom
import { vi } from 'vitest'
vi.hoisted(() => vi.unstubAllGlobals())
vi.mock('../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Provider } from '@opencode-ai/sdk/v2/client'
import { DEFAULT_MODEL, DEFAULT_SETTINGS } from '@shared/types'
import { useLang } from '../../lib/i18n'
import { useProviders } from '../../stores/providers'
import { useSettings } from '../../stores/settings'
import { useExtrasPrefs } from '../settings/preferences'
import { ModelControls } from '../code/impl/ComposerControls'
import { useCode } from '../code/impl/store'
import { TasksComposer } from '../tasks/impl/TasksComposer'
import { useTasks } from '../tasks/impl/store'
import { ChatView } from './ChatView'
import { useChat } from './store'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
Element.prototype.scrollIntoView = () => undefined
const MODEL = { providerID: 'p', modelID: 'm' }
const DEFAULT_ID = `${DEFAULT_MODEL.providerID}/${DEFAULT_MODEL.modelID}`
const MODES = ['Code', 'Overdrive', 'Chat'] as const
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  useLang.setState({ lang: 'es' })
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS, defaultModel: MODEL }, loaded: true })
  useProviders.setState({
    providers: [
      {
        id: 'p',
        name: 'Proveedor',
        models: {
          m: {
            id: 'm',
            name: 'Modelo',
            status: 'active',
            cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
            variants: { medium: {} },
            capabilities: { reasoning: true }
          }
        }
      }
    ] as unknown as Provider[],
    loaded: true,
    loading: false,
    client: null
  })
  useExtrasPrefs.setState((s) => ({ received: true, prefs: { ...s.prefs, modelsByMode: {}, planExecModels: {} } }))
  useCode.setState({ model: MODEL, variant: 'medium', activeSessionID: null, roleModels: {}, directory: null })
  useTasks.setState({ taskModel: MODEL, taskVariant: 'medium', activeTaskId: null })
  useChat.setState({ activeSessionId: null, variants: {}, lastVariant: 'medium' })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

function renderComposer(mode: (typeof MODES)[number]): void {
  act(() =>
    root.render(
      mode === 'Code'
        ? createElement(ModelControls)
        : mode === 'Overdrive'
          ? createElement(TasksComposer, { onSend: vi.fn(), busy: false })
          : createElement(ChatView)
    )
  )
}

function removePrice(): void {
  const provider = useProviders.getState().providers[0]
  const model = { ...provider.models.m }
  Reflect.deleteProperty(model, 'cost')
  useProviders.setState({ providers: [{ ...provider, models: { m: model } }] })
}

describe('esfuerzo junto al modelo en los tres modos', () => {
  it.each(MODES)('%s muestra ambos controles contiguos con el nivel actual', (mode) => {
    renderComposer(mode)
    const effort = host.querySelector<HTMLButtonElement>('[data-testid="effort-picker"]')!
    const model = host.querySelector('[data-model-picker]')!
    expect(effort?.textContent).toBe('Medio')
    const modelContainer = mode === 'Code' ? model.parentElement!.parentElement! : model.parentElement!
    expect(modelContainer.nextElementSibling).toBe(effort.parentElement)
  })

  it.each(['Code', 'Overdrive'] as const)('%s muestra estándar al sustituir el modelo automático por otro gratuito verificado', (mode) => {
    // Al deshacer una desconexión solo se admite una alternativa automática si su tarifa cero está verificada.
    useSettings.setState({ settings: { ...DEFAULT_SETTINGS, defaultModelChosen: false } })
    useCode.setState({ model: null })
    useTasks.setState({ taskModel: null })
    renderComposer(mode)
    expect(host.querySelector('[data-model-picker]')?.textContent).toBe('Modelo')
    expect(host.querySelector('[data-testid="effort-picker"]')?.textContent).toBe('Estándar')
  })

  it.each(['Code', 'Overdrive'] as const)('%s conserva la elección ausente y su esfuerzo aunque haya otro modelo gratuito', (mode) => {
    const missing = { providerID: 'gone', modelID: MODEL.modelID }
    useCode.setState({ model: missing })
    useTasks.setState({ taskModel: missing })
    renderComposer(mode)
    expect(host.querySelector('[data-model-picker]')?.getAttribute('title')).toContain('gone/m')
    expect(host.querySelector('[data-testid="effort-picker"]')).toBeNull()
    if (mode === 'Code') expect(useCode.getState()).toMatchObject({ model: missing, variant: 'medium' })
    else expect(useTasks.getState()).toMatchObject({ taskModel: missing, taskVariant: 'medium' })
  })

  it.each(['Code', 'Overdrive'] as const)('%s conserva la elección ausente ante un sustituto de precio desconocido', (mode) => {
    const missing = { providerID: 'gone', modelID: MODEL.modelID }
    removePrice()
    useCode.setState({ model: missing })
    useTasks.setState({ taskModel: missing })
    renderComposer(mode)
    expect(host.querySelector('[data-model-picker]')?.getAttribute('title')).toContain('gone/m')
    expect(host.querySelector('[data-testid="effort-picker"]')).toBeNull()
  })

  it.each(MODES)('%s espera una tarifa cero verificada para sustituir el automático restablecido', (mode) => {
    const verified = useProviders.getState().providers
    removePrice()
    useSettings.setState({ settings: { ...DEFAULT_SETTINGS, defaultModelChosen: false } })
    useCode.setState({ model: null })
    useTasks.setState({ taskModel: null })
    renderComposer(mode)
    expect(host.querySelector('[data-model-picker]')?.getAttribute('title')).toContain(DEFAULT_ID)
    expect(host.querySelector('[data-testid="effort-picker"]')).toBeNull()

    act(() => useProviders.setState({ providers: verified }))
    expect(host.querySelector('[data-model-picker]')?.textContent).toBe('Modelo')
    expect(host.querySelector('[data-testid="effort-picker"]')?.textContent).toBe(mode === 'Chat' ? 'Medio' : 'Estándar')
  })

  it.each(MODES)('%s conserva el modelo de fábrica elegido a mano aunque haya otro gratuito', (mode) => {
    useSettings.setState({ settings: { ...DEFAULT_SETTINGS, defaultModelChosen: true } })
    useCode.setState({ model: null })
    useTasks.setState({ taskModel: null })
    renderComposer(mode)
    expect(host.querySelector('[data-model-picker]')?.getAttribute('title')).toContain(DEFAULT_ID)
    expect(host.querySelector('[data-testid="effort-picker"]')).toBeNull()
  })

  it('Chat valida el nivel con el modelo visible si el de fábrica no está conectado', () => {
    useSettings.setState({ settings: DEFAULT_SETTINGS, loaded: false })
    useExtrasPrefs.setState({ received: false })
    act(() => root.render(createElement(ChatView)))
    expect(host.querySelector('[data-testid="effort-picker"]')).toBeNull()
    act(() => useSettings.setState({ loaded: true }))
    expect(host.querySelector('[data-testid="effort-picker"]')).toBeNull()
    expect(useChat.getState().lastVariant).toBe('medium')
    act(() => useExtrasPrefs.setState({ received: true }))
    expect(host.querySelector('[data-model-picker]')?.textContent).toBe('Modelo')
    expect(host.querySelector('[data-testid="effort-picker"]')?.textContent).toBe('Medio')
    expect(useChat.getState().lastVariant).toBe('medium')
  })

  it('Code con modelo propio de rol conserva el selector sin esfuerzo', () => {
    useCode.setState({ agent: 'plan', roleModels: { '': { plan: MODEL } } })
    act(() => root.render(createElement(ModelControls)))
    expect(host.querySelector('[data-model-picker]')).not.toBeNull()
    expect(host.querySelector('[data-testid="effort-picker"]')).toBeNull()
  })
})
