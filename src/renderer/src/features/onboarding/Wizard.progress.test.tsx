// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/types'
import type { Provider } from '@opencode-ai/sdk/v2/client'
import type { OpencodeClient } from '../../lib/opencode'

vi.mock('../../lib/api', () => ({
  api: { on: () => () => undefined },
  call: vi.fn(async () => ({ found: true, source: 'bundled', compatible: true }))
}))
vi.mock('../settings', async () => ({
  ...(await import('../settings/impl/providerCatalog')),
  ProviderKeyForm: () => null,
  useProviderConnect: vi.fn(() => ({ busy: false, notice: null }))
}))

import { OnboardingGate } from './Wizard'
import { useProviderConnect } from '../settings'
import { useSettings } from '../../stores/settings'
import { useProviders } from '../../stores/providers'
import { useServer } from '../../stores/server'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
const update = vi.fn(async () => undefined)
const list = vi.fn()
const click = async (text: string): Promise<void> => {
  const button = [...host.querySelectorAll('button')].find((b) => b.textContent === text)!
  expect(button.disabled).toBe(false)
  await act(async () => button.click())
}

beforeEach(() => {
  vi.unstubAllGlobals()
  update.mockClear()
  vi.mocked(useProviderConnect).mockClear()
  list.mockReset().mockResolvedValue({ data: { all: [], connected: [] } })
  useSettings.setState({ loaded: true, settings: { ...DEFAULT_SETTINGS, onboarded: false }, update })
  useProviders.setState({ loaded: true, loading: false, providers: [], load: vi.fn(async () => undefined) })
  useServer.setState({
    status: { state: 'ready', restarts: 0 },
    error: null,
    client: { provider: { list, auth: async () => ({ data: {} }) } } as unknown as OpencodeClient
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Conectar la IA conserva el último paso del recorrido', () => {
  it('una sola consulta confirma la conexión y al volver atrás se conserva aunque falle la recarga', async () => {
    await act(async () => root.render(<OnboardingGate total={3} />))
    const changed = vi.mocked(useProviderConnect).mock.calls.at(-1)![1]
    const provider = { id: 'p', name: 'Ejemplo', source: 'api' }
    list.mockClear().mockResolvedValue({ data: { all: [provider], connected: [provider.id] } })
    await act(changed)
    expect(list).toHaveBeenCalledTimes(1)
    expect(useProviders.getState().load).toHaveBeenCalledWith(useServer.getState().client, true)
    expect(host.textContent).toContain('Ejemplo conectado')

    await click('Continuar')
    list.mockClear().mockRejectedValueOnce(new Error('sin conexión'))
    await click('Atrás')
    expect(list).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('sin conexión')
    expect(host.textContent).toContain('Ejemplo conectado')
    list.mockResolvedValueOnce({ data: { all: [provider], connected: [] } })
    await click('Reintentar')
    expect(list).toHaveBeenCalledTimes(2)
    expect(host.textContent).not.toContain('sin conexión')
    expect(host.textContent).not.toContain('Ejemplo conectado')
  })

  it('activa el uso gratuito aunque antes se hubiera elegido ese mismo modelo manualmente', async () => {
    const model = { providerID: 'opencode', modelID: 'modelo' }
    const provider = { id: model.providerID, source: 'custom', models: { modelo: { cost: { input: 0, output: 0 } } } }
    useProviders.setState({ providers: [provider as unknown as Provider] })
    useSettings.setState({ settings: { ...DEFAULT_SETTINGS, defaultModel: model } })
    await act(async () => root.render(<OnboardingGate total={3} />))
    await click('Usar el modelo gratuito')
    const defaultModel = { ...model, freeOnly: true } as const
    expect(update).toHaveBeenCalledWith({ defaultModel })
    act(() => useSettings.setState({ settings: { ...DEFAULT_SETTINGS, defaultModel } }))
    expect(host.textContent).toContain('Modelo gratuito elegido')
  })

  it.each([2, 3, 4])('mantiene Paso %s en cuentas, modelo, modos y cierre, también al volver atrás', async (total) => {
    await act(async () => root.render(<OnboardingGate total={total} />))
    const expectProgress = (): void => {
      expect(host.querySelector('[data-testid="onboarding-progress"]')?.textContent).toBe(`Conectar tu IA · Paso ${total} de ${total}`)
      const bar = host.querySelector('[role="progressbar"]')!
      expect(bar.getAttribute('aria-valuenow')).toBe(String(total))
      expect(bar.getAttribute('aria-valuemax')).toBe(String(total))
    }
    expectProgress()
    const titles = new Set([host.querySelector('h2')?.textContent])
    for (let i = 0; i < 3; i++) {
      await click('Continuar')
      titles.add(host.querySelector('h2')?.textContent)
      expectProgress()
    }
    expect(titles.size).toBe(4)
    await click('Atrás')
    expectProgress()
    await click('Continuar')
    expectProgress()
    await click('Saltar')
    expect(update).toHaveBeenCalledWith({ onboarded: true })
  })
})

it('V32: muestra el asistente a 1 s con proveedores o motor informativo lentos', async () => {
  vi.useFakeTimers()
  try {
    useServer.setState({ status: { state: 'starting', restarts: 0 }, client: null })
    await act(async () => root.render(<OnboardingGate total={3} />))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })
    expect(host.querySelector('[role="dialog"]')).not.toBeNull()
    expect(host.textContent).toContain('Conecta tu IA')
  } finally {
    vi.useRealTimers()
  }
})
