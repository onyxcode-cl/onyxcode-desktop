/** Cambio de cuenta: el modelo en memoria de Code se descarta cuando cambia el conjunto de proveedores. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

type Store = typeof import('./store')
let useCode: Store['useCode']
let codeSendModel: Store['codeSendModel']
let useProviders: (typeof import('../../../stores/providers'))['useProviders']
const gpt = { providerID: 'openai', modelID: 'gpt-5' }
const prov = (id: string, models: object = {}): never => ({ id, name: id, models }) as never
const openai = prov('openai', { 'gpt-5': {} })
const other = prov('opencode-go', { libre: { cost: { input: 0, output: 0 } } })
const connect = (...providers: never[]): void => useProviders.setState({ loaded: true, providers })

beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  ;({ useCode, codeSendModel } = await import('./store'))
  ;({ useProviders } = await import('../../../stores/providers'))
})

describe('modelo en memoria de Code', () => {
  it('se conserva mientras los proveedores no cambian y se descarta al conectar otro', () => {
    useProviders.setState({ loaded: true, providers: [prov('openai')] })
    useCode.setState({ model: gpt, variant: 'high' })
    useProviders.setState({ providers: [prov('openai')] })
    expect(useCode.getState().model).toEqual(gpt)
    useProviders.setState({ providers: [prov('openai'), prov('opencode-go')] })
    expect(useCode.getState().model).toBeNull()
    expect(useCode.getState().variant).toBeNull()
  })

  it.each([true, false])('un borrador con esfuerzo elegido conserva ambos sin su servicio y los recupera (recordar: %s)', (remember) => {
    connect(openai)
    useCode.getState().setModel(gpt, remember)
    useCode.getState().setVariant('high')
    connect(other)
    expect(useCode.getState()).toMatchObject({ model: gpt, variant: 'high' })
    // Bloqueado: no sale con el gratuito que sí está.
    expect(codeSendModel(useCode.getState())).toMatchObject({ choice: { model: gpt }, effective: null })
    connect(openai, other)
    expect(useCode.getState()).toMatchObject({ model: gpt, variant: 'high' })
    expect(codeSendModel(useCode.getState())).toMatchObject({ effective: gpt, keepVariant: true })
  })

  it('un borrador conserva el modelo del selector sin esfuerzo, también si el compositor lo vuelve a fijar', () => {
    connect(openai)
    useCode.getState().setModel(gpt)
    useCode.getState().setModel({ ...gpt }, false)
    connect(other)
    expect(useCode.getState()).toMatchObject({ model: gpt, variant: null })
  })

  it('el modelo que fija el compositor sin elección de la persona se descarta', () => {
    connect(openai)
    useCode.getState().setModel(gpt, false)
    connect(other)
    expect(useCode.getState().model).toBeNull()
    // Tampoco hereda la marca de una elección anterior distinta.
    useCode.getState().setModel(gpt)
    useCode.getState().setModel({ providerID: 'opencode-go', modelID: 'libre' }, false)
    connect(openai)
    expect(useCode.getState().model).toBeNull()
  })

  it('la elección de un borrador no reaparece tras abrir una conversación', async () => {
    connect(openai)
    useCode.getState().setModel(gpt)
    useCode.getState().setVariant('high')
    // Como al crearla desde el borrador: hereda su elección, y ahí sí se conserva.
    useCode.setState({ sessionModels: { s1: { model: useCode.getState().model!, variant: 'high', requested: false } } })
    await useCode.getState().selectSession('s1')
    connect(other)
    expect(useCode.getState()).toMatchObject({ activeSessionID: 's1', model: gpt, variant: 'high' })
    // Al borrarla queda su modelo en memoria, pero ya no es una elección del borrador.
    useCode.setState({ activeSessionID: null, sessionModels: {} })
    connect(openai)
    expect(useCode.getState()).toMatchObject({ model: null, variant: null })
    // Ni en un borrador nuevo con el mismo modelo automático.
    await useCode.getState().selectSession(null)
    useCode.getState().setModel(gpt, false)
    connect(other)
    expect(useCode.getState().model).toBeNull()
  })
})
