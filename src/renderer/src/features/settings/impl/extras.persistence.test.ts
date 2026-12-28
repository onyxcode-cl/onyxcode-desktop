import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_EXTRAS_PREFS, type ExtrasPrefs, type ExtrasPrefsState } from '@shared/ipc-extras'
import type { ModelRef } from '@shared/types'

vi.mock('../../../stores/first-steps', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  markFirstStepDone: vi.fn()
}))

const GPT: ModelRef = { providerID: 'opencode-go', modelID: 'gpt-5.6' }
const CLAUDE: ModelRef = { providerID: 'anthropic', modelID: 'claude' }

interface PendingCall {
  channel: string
  payload: unknown
  resolve: (state: ExtrasPrefsState) => void
  reject: (err: Error) => void
}

const testWindow = window
let store: typeof import('./extras')
let calls: PendingCall[]

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

function state(patch: Partial<ExtrasPrefs> = {}): ExtrasPrefsState {
  return { prefs: { ...DEFAULT_EXTRAS_PREFS, ...patch }, shortcutError: null }
}

function prefs(): ExtrasPrefs {
  return store.useExtrasPrefs.getState().prefs
}

/** Puente falso: cada `invoke` queda pendiente hasta que el test lo resuelve o rechaza. */
function installBridge(): void {
  const invoke = vi.fn(
    (channel: string, payload?: unknown) =>
      new Promise<ExtrasPrefsState>((resolve, reject) => {
        calls.push({ channel, payload, resolve, reject })
      })
  )
  vi.stubGlobal('window', { api: { extras: { invoke, on: vi.fn(() => () => undefined) } } })
}

beforeEach(async () => {
  // Módulo nuevo en cada test: ni el estado ni los guardados pendientes pasan de uno a otro.
  vi.resetModules()
  calls = []
  store = await import('./extras')
})

afterEach(() => {
  vi.stubGlobal('window', testWindow)
})

describe('respuestas de IPC retrasadas', () => {
  beforeEach(installBridge)

  it('solo autoriza el automático una vez cargadas ambas preferencias y sin elección propia', async () => {
    const { useSettings } = await import('../../../stores/settings')
    const { DEFAULT_MODEL } = await import('@shared/types')
    const { useProviders } = await import('../../../stores/providers')
    const { currentAiGate } = await import('../../../lib/ai-gate')
    useProviders.setState({
      loaded: true,
      providers: [{ id: 'otro', source: 'api', models: { pago: { cost: { input: 2, output: 8 } } } }] as never
    })
    const off = store.initExtrasPrefs()
    useSettings.setState({ loaded: true })
    const check = (mode: 'code' | 'tasks' | 'chat') =>
      currentAiGate(store.resolveModelForMode(mode), { strict: true, automatic: store.automaticMode(mode) }).effective
    expect(check('code')).toBeNull()
    calls[0].resolve(state({ modelsByMode: { chat: { ...DEFAULT_MODEL } } }))
    await flush()
    expect(check('chat')).toBeNull()
    expect(check('code')).toEqual({ providerID: 'otro', modelID: 'pago' })
    useSettings.setState((s) => ({ settings: { ...s.settings, defaultModelChosen: true } }))
    expect(check('code')).toBeNull()
    expect(check('tasks')).toBeNull()
    off()
  })
  it('una desconexión permite reintentar deshacer con el almacén real si falla la escritura de los modos', async () => {
    const { reconcileAfterProviderChange } = await import('./reconcileModels')
    const client = {
      config: {
        providers: async () => ({
          data: { providers: [{ id: 'other', source: 'api', models: { free: { cost: { input: 0, output: 0 } } } }], default: {} }
        })
      }
    } as never
    store.useExtrasPrefs.setState({ prefs: state({ modelsByMode: { code: CLAUDE } }).prefs })
    const pending = reconcileAfterProviderChange(client, ['anthropic'], 'anthropic')
    await flush()
    const alternative = { providerID: 'other', modelID: 'free', freeOnly: true as const }
    expect(calls[0].payload).toEqual({ modelsByMode: { code: alternative } })
    calls[0].resolve(state({ modelsByMode: { code: alternative } }))
    const notice = await pending
    const first = notice!.undo()
    await flush()
    calls[1].reject(new Error('no se puede guardar'))
    await expect(first).rejects.toThrow('no se puede guardar')
    expect(prefs().modelsByMode.code).toEqual(alternative)
    const retry = notice!.undo()
    await flush()
    expect(calls[2].payload).toEqual({ modelsByMode: { code: CLAUDE } })
    calls[2].resolve(state({ modelsByMode: { code: CLAUDE } }))
    await retry
    expect(prefs().modelsByMode.code).toEqual(CLAUDE)
    expect(store.useExtrasPrefs.getState().error).toBeNull()
  })
  it('si no se pudo abrir el archivo no guarda un mapa incompleto y reintenta la lectura', async () => {
    const off = store.initExtrasPrefs()
    calls[0].reject(new Error('sin lectura'))
    await flush()
    store.setModeModel('chat', GPT)
    await flush()
    expect(calls.map((c) => c.channel)).toEqual(['extras:getPrefs', 'extras:getPrefs'])
    calls[1].resolve(state({ modelsByMode: { code: CLAUDE } }))
    await flush()
    expect(calls[2].payload).toEqual({ modelsByMode: { chat: GPT, code: CLAUDE } })
    calls[2].resolve(state({ modelsByMode: { chat: GPT, code: CLAUDE } }))
    await flush()
    expect(prefs().modelsByMode).toEqual({ chat: GPT, code: CLAUDE })
    off()
  })
  it('un borrado fallido se puede volver a guardar aunque ya esté en blanco en pantalla', async () => {
    store.useExtrasPrefs.setState({ prefs: state({ modelsByMode: { chat: GPT, code: CLAUDE } }).prefs })
    store.setModeModel('chat', null)
    await flush()
    calls[0].reject(new Error('no se pudo guardar'))
    await flush()
    expect(prefs().modelsByMode).toEqual({ code: CLAUDE })
    store.setModeModel('chat', null)
    await flush()
    expect(calls[1].payload).toEqual({ modelsByMode: { code: CLAUDE } })
    calls[1].resolve(state({ modelsByMode: { code: CLAUDE } }))
    await flush()
    expect(store.useExtrasPrefs.getState().error).toBeNull()
  })
  it('guardar otro modo no persiste una selección rechazada', async () => {
    store.setModeModel('chat', GPT)
    await flush()
    calls[0].reject(new Error('sin permiso'))
    await flush()
    store.setModeModel('code', CLAUDE)
    await flush()
    expect(calls[1].payload).toEqual({ modelsByMode: { code: CLAUDE } })
    calls[1].resolve(state({ modelsByMode: { code: CLAUDE } }))
    await flush()
    expect(prefs().modelsByMode).toEqual({ chat: GPT, code: CLAUDE })
    expect(store.useExtrasPrefs.getState().error).toContain('sin permiso')
  })
  it('la carga inicial tardía no borra el modelo recién elegido', async () => {
    const dispose = store.initExtrasPrefs()
    store.setModeModel('chat', GPT)
    await flush()

    const load = calls.find((c) => c.channel === 'extras:getPrefs')
    expect(load).toBeDefined()
    load!.resolve(state({ showTray: false }))
    await flush()

    expect(prefs().modelsByMode.chat).toEqual(GPT)
    // Lo que el usuario no tocó sí se carga del disco.
    expect(prefs().showTray).toBe(false)
    expect(store.useExtrasPrefs.getState().loaded).toBe(true)
    dispose()
  })

  it('la respuesta tardía de otra opción no borra el modelo recién elegido', async () => {
    void store.useExtrasPrefs.getState().update({ showTray: false })
    store.setModeModel('chat', GPT)
    await flush()

    expect(calls[0]).toMatchObject({ channel: 'extras:setPrefs', payload: { showTray: false } })
    calls[0].resolve(state({ showTray: false }))
    await flush()

    expect(prefs().showTray).toBe(false)
    expect(prefs().modelsByMode.chat).toEqual(GPT)
  })

  it('la respuesta de una elección anterior no pisa la más reciente', async () => {
    store.setModeModel('chat', GPT)
    store.setModeModel('chat', CLAUDE)
    await flush()

    calls[0].resolve(state({ modelsByMode: { chat: GPT } }))
    await flush()

    expect(prefs().modelsByMode.chat).toEqual(CLAUDE)
  })
})

describe('errores al guardar', () => {
  beforeEach(installBridge)

  it('una opción que no es de modelo vuelve a su valor anterior y muestra el error', async () => {
    const saving = store.useExtrasPrefs
      .getState()
      .update({ showTray: false })
      .catch(() => undefined)
    expect(prefs().showTray).toBe(false)
    await flush()

    calls[0].reject(new Error('disco lleno'))
    await saving

    expect(prefs().showTray).toBe(true)
    expect(store.useExtrasPrefs.getState().error).toContain('disco lleno')
  })

  it('el rollback de otra opción no borra el modelo recién elegido', async () => {
    void store.useExtrasPrefs
      .getState()
      .update({ showTray: false })
      .catch(() => undefined)
    store.setModeModel('chat', GPT)
    await flush()

    expect(calls[0].payload).toEqual({ showTray: false })
    calls[0].reject(new Error('disco lleno'))
    await flush()

    expect(prefs().showTray).toBe(true)
    expect(prefs().modelsByMode.chat).toEqual(GPT)
  })

  it('si falla el guardado del modelo, sigue en memoria y se muestra el error', async () => {
    store.useExtrasPrefs.setState({ prefs: state({ modelsByMode: { code: CLAUDE } }).prefs })
    store.setModeModel('chat', GPT)
    await flush()

    calls[0].reject(new Error('sin permiso de escritura'))
    await flush()

    expect(prefs().modelsByMode).toEqual({ code: CLAUDE, chat: GPT })
    expect(store.resolveModelForMode('chat')).toEqual(GPT)
    expect(store.useExtrasPrefs.getState().error).toContain('sin permiso de escritura')
  })
})

describe('puente inexistente', () => {
  beforeEach(() => {
    vi.stubGlobal('window', {})
  })

  it('init termina la carga con un error visible y una limpieza inocua', () => {
    const dispose = store.initExtrasPrefs()

    expect(store.useExtrasPrefs.getState().loaded).toBe(true)
    expect(store.useExtrasPrefs.getState().error).toBeTruthy()
    expect(prefs()).toEqual(DEFAULT_EXTRAS_PREFS)
    expect(() => dispose()).not.toThrow()
  })

  it('el modelo elegido vale para la sesión y se muestra el error', async () => {
    expect(() => store.setModeModel('chat', GPT)).not.toThrow()
    await flush()

    expect(prefs().modelsByMode.chat).toEqual(GPT)
    expect(store.resolveModelForMode('chat')).toEqual(GPT)
    expect(store.useExtrasPrefs.getState().error).toBeTruthy()
  })
})
