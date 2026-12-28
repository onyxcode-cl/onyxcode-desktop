import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_MODEL } from '@shared/types'

const settings: { defaultModel: typeof DEFAULT_MODEL; defaultModelChosen?: boolean } = {
  defaultModel: { providerID: 'openai', modelID: 'gpt-5' } as { providerID: string; modelID: string }
}
const prefs = { modelsByMode: {} as Record<string, { providerID: string; modelID: string }> }
const updateSettings = vi.fn(async (p: { defaultModel: typeof settings.defaultModel }) => {
  settings.defaultModel = p.defaultModel
})
const updatePrefs = vi.fn(async (p: { modelsByMode: typeof prefs.modelsByMode }) => {
  prefs.modelsByMode = p.modelsByMode
})
vi.mock('../../../stores/settings', () => ({ useSettings: { getState: () => ({ settings, update: updateSettings }) } }))
vi.mock('./extras', () => ({ useExtrasPrefs: { getState: () => ({ prefs, update: updatePrefs }) } }))
vi.mock('../../../stores/providers', () => ({ useProviders: { getState: () => ({ loaded: false, providers: [], client: null }) } }))

import { reconcileAfterProviderChange } from './reconcileModels'

const client = (providers: unknown[]): never => ({ config: { providers: async () => ({ data: { providers, default: {} } }) } }) as never
const openai = { id: 'openai', name: 'OpenAI', source: 'custom', models: { 'gpt-5': {} } }
const go = { id: 'opencode-go', name: 'OpenCode Go', source: 'api', models: { [DEFAULT_MODEL.modelID]: {} } }

beforeEach(() => {
  delete settings.defaultModelChosen
  settings.defaultModel = { providerID: 'openai', modelID: 'gpt-5' }
  prefs.modelsByMode = { chat: { providerID: 'openai', modelID: 'gpt-5' } }
  updateSettings.mockClear()
  updatePrefs.mockClear()
})

describe('reconcileAfterProviderChange', () => {
  it.each([true, false])('deshacer recuerda si se eligió la fábrica manualmente (%s)', async (manual) => {
    settings.defaultModel = { ...DEFAULT_MODEL }
    if (manual) settings.defaultModelChosen = true
    const free = { id: 'zeta', source: 'api', models: { libre: { cost: { input: 0, output: 0 } } } }
    const notice = await reconcileAfterProviderChange(client([free]), [DEFAULT_MODEL.providerID], DEFAULT_MODEL.providerID)
    expect(settings.defaultModel).toEqual({ providerID: 'zeta', modelID: 'libre', freeOnly: true })
    await notice!.undo()
    expect(updateSettings).toHaveBeenLastCalledWith({ defaultModel: DEFAULT_MODEL, ...(manual ? {} : { defaultModelChosen: false }) })
  })
  it('solo una desconexión confirmada cambia la elección, permite deshacer y conserva el tope de precio', async () => {
    const freeGo = { ...go, models: { [DEFAULT_MODEL.modelID]: { cost: { input: 0, output: 0 } } } }
    expect(await reconcileAfterProviderChange(client([openai, freeGo]), ['openai'])).toBeNull()
    expect(await reconcileAfterProviderChange(client([freeGo]), null, 'openai')).toBeNull()
    expect(await reconcileAfterProviderChange(client([openai, freeGo]), ['openai'], 'openai')).toBeNull()
    expect(updateSettings).not.toHaveBeenCalled()
    expect(updatePrefs).not.toHaveBeenCalled()
    const n = await reconcileAfterProviderChange(client([freeGo]), ['openai'], 'openai')
    expect(n?.text).toContain('Go')
    expect(settings.defaultModel).toEqual({ ...DEFAULT_MODEL, freeOnly: true })
    expect(prefs.modelsByMode).toEqual({ chat: settings.defaultModel })
    await n!.undo()
    expect(settings.defaultModel).toEqual({ providerID: 'openai', modelID: 'gpt-5' })
    expect(prefs.modelsByMode.chat).toEqual({ providerID: 'openai', modelID: 'gpt-5' })
  })
  it('las elecciones posteriores a la desconexión sobreviven al aviso y a deshacer', async () => {
    const other = { providerID: 'other', modelID: 'latest' }
    const selected = { providerID: 'new', modelID: 'another' }
    const freeGo = { ...go, models: { [DEFAULT_MODEL.modelID]: { cost: { input: 0, output: 0 } } } }
    updateSettings.mockImplementationOnce(async (p) => {
      settings.defaultModel = p.defaultModel
      prefs.modelsByMode.code = other
    })
    const notice = await reconcileAfterProviderChange(client([freeGo]), ['openai'], 'openai')
    expect(prefs.modelsByMode.code).toEqual(other)
    prefs.modelsByMode.chat = selected
    await notice!.undo()
    expect(settings.defaultModel).toEqual({ providerID: 'openai', modelID: 'gpt-5' })
    expect(prefs.modelsByMode).toEqual({ code: other, chat: selected })
  })
  it('si se guardó solo el cambio global, todavía permite deshacerlo', async () => {
    const freeGo = { ...go, models: { [DEFAULT_MODEL.modelID]: { cost: { input: 0, output: 0 } } } }
    updatePrefs.mockRejectedValueOnce(new Error('disk'))
    const notice = await reconcileAfterProviderChange(client([freeGo]), ['openai'], 'openai')
    expect(settings.defaultModel).toEqual({ ...DEFAULT_MODEL, freeOnly: true })
    await notice!.undo()
    expect(settings.defaultModel).toEqual({ providerID: 'openai', modelID: 'gpt-5' })
  })
  it('si falla deshacer el cambio global restaura los modos, avisa y permite reintentar', async () => {
    const freeGo = { ...go, models: { [DEFAULT_MODEL.modelID]: { cost: { input: 0, output: 0 } } } }
    const notice = await reconcileAfterProviderChange(client([freeGo]), ['openai'], 'openai')
    updateSettings.mockRejectedValueOnce(new Error('sin espacio'))
    await expect(notice!.undo()).rejects.toThrow('sin espacio')
    expect(prefs.modelsByMode.chat).toEqual({ providerID: 'openai', modelID: 'gpt-5' })
    expect(settings.defaultModel).toEqual({ ...DEFAULT_MODEL, freeOnly: true })
    await notice!.undo()
    expect(settings.defaultModel).toEqual({ providerID: 'openai', modelID: 'gpt-5' })
  })
  it('si Go no declara el precio no sustituye las elecciones ni escribe', async () => {
    expect(await reconcileAfterProviderChange(client([go]), ['openai'], 'openai')).toBeNull()
    expect(updateSettings).not.toHaveBeenCalled()
    expect(updatePrefs).not.toHaveBeenCalled()
  })
  it('sin cambios no avisa ni escribe', async () => {
    expect(await reconcileAfterProviderChange(client([openai]), ['openai'])).toBeNull()
    expect(updateSettings).not.toHaveBeenCalled()
  })
  it('si el motor falla no lanza', async () => {
    const bad = { config: { providers: async () => Promise.reject(new Error('x')) } } as never
    expect(await reconcileAfterProviderChange(bad, ['openai'], 'openai')).toBeNull()
  })
})
