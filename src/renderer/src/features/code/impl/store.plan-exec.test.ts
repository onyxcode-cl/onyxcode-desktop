/** D2: el modelo de cada mensaje sale según el agente (planear / ejecutar), con aviso si el elegido ya no está. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { statusIdle, makeSession, resetEventIds, sessionCreated } from '../../../../../test/fixtures/events'

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

type Store = typeof import('./store')
let useCode: Store['useCode']
let useServer: (typeof import('../../../stores/server'))['useServer']
let useProviders: (typeof import('../../../stores/providers'))['useProviders']
let useExtrasPrefs: (typeof import('../../settings/preferences'))['useExtrasPrefs']
const D = '/work/code'
const conv = { providerID: 'openai', modelID: 'gpt-5-mini' }
const strong = { providerID: 'anthropic', modelID: 'big' }
const cheap = { providerID: 'deepseek', modelID: 'cheap' }
const prov = (id: string, models: string[]): never =>
  ({ id, name: id, models: Object.fromEntries(models.map((m) => [m, { id: m, name: m }])) }) as never

beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  resetEventIds()
  ;({ useCode } = await import('./store'))
  ;({ useServer } = await import('../../../stores/server'))
  ;({ useProviders } = await import('../../../stores/providers'))
  ;({ useExtrasPrefs } = await import('../../settings/preferences'))
  useCode.setState({ directory: D })
  ;(await import('./permission-rules')).setFolderMcp(D, { items: [], complete: true })
  useProviders.setState({
    loaded: true,
    providers: [prov('openai', ['gpt-5-mini']), prov('anthropic', ['big']), prov('deepseek', ['cheap'])]
  })
  const promptAsync = vi.fn(() => Promise.resolve({ data: {} }))
  const client = {
    session: {
      create: (a: { directory: string }) => Promise.resolve({ data: makeSession('new', a.directory) }),
      update: (a: { sessionID: string; permission?: unknown }) => Promise.resolve({ data: { id: a.sessionID, permission: a.permission } }),
      promptAsync,
      list: () => Promise.resolve({ data: [] }),
      status: () => Promise.resolve({ data: {} }),
      messages: () => Promise.resolve({ data: [] }),
      todo: () => Promise.resolve({ data: [] })
    },
    permission: { list: () => Promise.resolve({ data: [] }) },
    question: { list: () => Promise.resolve({ data: [] }) }
  }
  useServer.setState({ client: client as never })
  ;(globalThis as { __pa?: unknown }).__pa = promptAsync
  useCode.getState().applyEvent(sessionCreated(makeSession('s1', D)).event, D)
  useCode.setState({ activeSessionID: 's1', model: conv })
})

const sent = (): { agent: string; model?: { providerID: string; modelID: string }; variant?: string }[] =>
  ((globalThis as { __pa?: { mock: { calls: unknown[][] } } }).__pa?.mock.calls ?? []).map((c) => c[0] as never)

describe('modelo para planear y para ejecutar en Code', () => {
  it('sin ajustes: siempre el modelo de la conversación', async () => {
    await useCode.getState().send('hola', [])
    const done = statusIdle('s1', D)
    useCode.getState().applyEvent(done.event, done.directory)
    useCode.getState().setAgent('plan')
    await useCode.getState().send('plan', [])
    expect(sent().map((c) => c.model)).toEqual([conv, conv])
  })

  it('Planear sale con el de planear y al pasar a Hacer con el de ejecutar (proveedores distintos)', async () => {
    useExtrasPrefs.setState({ prefs: { ...useExtrasPrefs.getState().prefs, planExecModels: { plan: strong, exec: cheap } } })
    useCode.getState().setAgent('plan')
    await useCode.getState().send('planifica', [])
    const done = statusIdle('s1', D)
    useCode.getState().applyEvent(done.event, done.directory)
    useCode.getState().setAgent('build')
    await useCode.getState().send('hazlo', [])
    expect(sent().map((c) => [c.agent, c.model])).toEqual([
      ['plan', strong],
      ['build', cheap]
    ])
  })

  it('el esfuerzo (variant) de la conversación no se manda con otro modelo', async () => {
    useExtrasPrefs.setState({ prefs: { ...useExtrasPrefs.getState().prefs, planExecModels: { exec: cheap } } })
    useCode.setState({ variant: 'high' })
    await useCode.getState().send('hazlo', [])
    expect(sent()[0]!.variant).toBeUndefined()
  })

  it('cambiarlo en la conversación gana a los ajustes y no los toca', async () => {
    useExtrasPrefs.setState({ prefs: { ...useExtrasPrefs.getState().prefs, planExecModels: { exec: cheap } } })
    useCode.getState().setRoleModel('exec', strong)
    await useCode.getState().send('hazlo', [])
    expect(sent()[0]!.model).toEqual(strong)
    expect(useExtrasPrefs.getState().prefs.planExecModels).toEqual({ exec: cheap })
  })

  it('si falta el de ejecutar y el de la conversación puede cobrar, espera al cambio en el selector del paso', async () => {
    useCode.getState().setRoleModel('exec', { providerID: 'opencode', modelID: 'retirado' })
    expect(await useCode.getState().send('hazlo', [])).toBe(false)
    expect(sent()).toEqual([])
    expect(useCode.getState().errors.s1).toContain('retirado')
    useCode.getState().setRoleModel('exec', strong)
    expect(await useCode.getState().send('hazlo', [])).toBe(true)
    expect(sent()[0]!.model).toEqual(strong)
  })
  it('si faltan el del paso y el de la conversación, no busca un tercero gratuito', async () => {
    useCode.getState().setModel(conv, false)
    useProviders.setState({ providers: [{ id: 'otro', source: 'api', models: { libre: { cost: { input: 0, output: 0 } } } }] as never })
    expect(useCode.getState().model).toEqual(conv)
    useCode.getState().setRoleModel('exec', strong)
    expect(await useCode.getState().send('hazlo', [])).toBe(false)
    expect(sent()).toEqual([])
    expect(useCode.getState().errors.s1).toContain(strong.modelID)
    expect(useCode.getState().roleNotices.s1).toBeUndefined()
  })
  it('el modelo explícito del paso disponible funciona aunque falte el de la conversación', async () => {
    useCode.setState({ model: { providerID: 'opencode', modelID: 'retirado' } })
    useCode.getState().setRoleModel('exec', strong)
    expect(await useCode.getState().send('hazlo', [])).toBe(true)
    expect(sent()[0]!.model).toEqual(strong)
  })
  it('si el elegido ya no existe: se envía con el gratuito de la conversación y queda un aviso', async () => {
    // Como el selector: sin constar en la conversación, el cambio de servicios la devolvería al modelo del modo.
    useCode.getState().setModel(conv, false)
    useProviders.setState({ providers: [{ id: 'openai', models: { 'gpt-5-mini': { cost: { input: 0, output: 0 } } } }] as never })
    expect(useCode.getState().model).toEqual(conv)
    useExtrasPrefs.setState({
      prefs: { ...useExtrasPrefs.getState().prefs, planExecModels: { exec: { providerID: 'gone', modelID: 'x' } } }
    })
    const ok = await useCode.getState().send('hazlo', [])
    expect(ok).toBe(true)
    expect(sent()[0]!.model).toEqual(conv)
    expect(useCode.getState().roleNotices['s1']).toMatchObject({ role: 'exec', wanted: { providerID: 'gone' }, used: conv })
    // Al volver a estar disponible, el aviso se va.
    useProviders.setState({ providers: [prov('openai', ['gpt-5-mini']), prov('gone', ['x'])] })
    await useCode.getState().send('otra', [])
    expect(sent()[1]!.model).toEqual({ providerID: 'gone', modelID: 'x' })
    expect(useCode.getState().roleNotices['s1']).toBeUndefined()
  })
})
