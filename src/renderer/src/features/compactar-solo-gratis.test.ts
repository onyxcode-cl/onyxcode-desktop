/**
 * «Compactar» usa la elección vigente de la conversación, con su límite: la misma que el siguiente envío (F8-B531). Se comprueba la petición
 * que sale (`session.summarize` o el `POST` de «Compactar hasta aquí») en Chat, Code y Overdrive. M cobra o no según `price`; B y C cobran.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelRef } from '@shared/types'
import type { MessageEntry } from '../stores/sessions'
import { makeSession, textPart, userMessage } from '../../../test/fixtures/events'

vi.mock('../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

const D = '/work'
const ENGINE = 'http://motor.test'
const M = { providerID: 'p', modelID: 'm' }
const B = { providerID: 'p', modelID: 'b' }
const C = { providerID: 'p', modelID: 'c' }
const free = (m: ModelRef): ModelRef => ({ ...m, freeOnly: true })
/** Elegido a mano sin el límite: el motor no debe heredar el del turno anterior. */
const noLimit = (m: ModelRef): object => ({ ...m, freeOnly: false })

const summarize = vi.fn(async (_args: unknown) => ({ data: true }))
const promptAsync = vi.fn(async (_args: unknown) => ({ data: {} }))
const history = vi.fn(async (_args: unknown): Promise<{ data: MessageEntry[] }> => ({ data: [] }))
const readCatalog = vi.fn()
const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response('true'))

/** Un turno ya hecho con ese modelo, con o sin la marca «solo gratis». */
const turn = (sid: string, model: ModelRef, id = `m-${sid}`): MessageEntry[] => [
  {
    info: userMessage(id, sid, { model: { providerID: model.providerID, modelID: model.modelID } }),
    parts: [{ ...textPart(`p-${id}`, id, sid, 'hola'), ...(model.freeOnly ? { metadata: { lazunox_free_only: true } } : {}) } as never]
  }
]

let useProviders: (typeof import('../stores/providers'))['useProviders']
let useExtrasPrefs: (typeof import('./settings/preferences'))['useExtrasPrefs']
let prefs: typeof import('./settings/preferences')
let useSessions: (typeof import('../stores/sessions'))['useSessions']

const catalog = (output: number) => {
  const cost = { input: 0, output }
  const paid = { cost: { input: 1, output: 2 } }
  return [{ id: 'p', name: 'Proveedor', models: { m: { id: 'm', cost }, b: { id: 'b', ...paid }, c: { id: 'c', ...paid } } }]
}
/** Cambia la tarifa de M en el motor y, salvo que se diga lo contrario, en la lista de la ventana. */
const price = (output: number, window = true): void => {
  if (window) useProviders.setState({ loaded: true, providers: catalog(output) as never })
  readCatalog.mockResolvedValue({ data: { providers: catalog(output) } })
}

const client = {
  config: { providers: readCatalog },
  session: {
    summarize,
    promptAsync,
    messages: history,
    todo: async () => ({ data: [] }),
    status: async () => ({ data: {} }),
    revert: async () => ({ data: makeSession('s1', D, { revert: { messageID: 'm-s1' } }) }),
    unrevert: async () => ({ data: makeSession('s1', D) }),
    delete: async () => ({ data: true }),
    create: async () => ({ data: makeSession('nueva', D) }),
    update: async ({ sessionID, permission }: { sessionID: string; permission?: never }) => ({
      data: makeSession(sessionID, D, { permission })
    })
  }
}

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  localStorage.clear()
  vi.stubGlobal('fetch', fetchMock)
  ;({ useProviders } = await import('../stores/providers'))
  prefs = await import('./settings/preferences')
  ;({ useExtrasPrefs } = prefs)
  ;({ useSessions } = await import('../stores/sessions'))
  // Lo que hace `update` con el puente de la app.
  const update = async (patch: object): Promise<void> =>
    useExtrasPrefs.setState({ prefs: { ...useExtrasPrefs.getState().prefs, ...patch } })
  useExtrasPrefs.setState({ update } as never)
  const { useServer } = await import('../stores/server')
  useServer.setState({ client: client as never, connection: { baseUrl: ENGINE, authorization: 'a', chatDirectory: D } as never })
  price(0)
})

/** Cuerpo de cada petición de resumen que salió, por el SDK o por `fetch`. */
const sent = (): unknown[] => [
  ...summarize.mock.calls.map(([a]) => {
    const { providerID, modelID, $body_freeOnly } = a as Record<string, unknown>
    return { providerID, modelID, ...($body_freeOnly === undefined ? {} : { freeOnly: $body_freeOnly }) }
  }),
  ...fetchMock.mock.calls
    .filter(([url]) => String(url).includes('/summarize'))
    .map(([, init]) => {
      const { providerID, modelID, freeOnly } = JSON.parse(init.body as string)
      return { providerID, modelID, ...(freeOnly === undefined ? {} : { freeOnly }) }
    })
]
const prompts = (): unknown[] =>
  promptAsync.mock.calls.map(([a]) => {
    const { model, parts } = a as { model: ModelRef; parts: { metadata?: Record<string, unknown> }[] }
    return { ...model, ...(parts.some((p) => p.metadata?.lazunox_free_only) ? { freeOnly: true } : {}) }
  })

interface Mode {
  /** Abre s1, con un turno ya hecho con `model`. */
  open(model: ModelRef): Promise<void>
  /** Elige en el selector del compositor. */
  pick(model: ModelRef): void
  compact(sid?: string): Promise<unknown>
  send(): Promise<unknown>
  explained(sid?: string): unknown
}

async function chat(): Promise<Mode> {
  const actions = await import('./chat/actions')
  const { useChat } = await import('./chat/store')
  return {
    open: async (model) => {
      prefs.setModeModel('chat', model)
      useSessions.setState({ sessions: { s1: makeSession('s1', D) }, messages: { s1: turn('s1', model) }, loaded: { s1: true } })
      useChat.getState().setActive('s1')
    },
    pick: (model) => actions.setChatModel(model),
    compact: (sid = 's1') => actions.compactChat(sid),
    send: () => actions.sendChatMessage('sigue').catch(() => false),
    explained: (sid = 's1') => useSessions.getState().errors[sid]
  }
}

async function code(upTo = false): Promise<Mode> {
  const { useCode } = await import('./code/impl/store')
  ;(await import('./code/impl/permission-rules')).setFolderMcp(D, { items: [], complete: true })
  return {
    open: async (model) => {
      prefs.setModeModel('code', model)
      history.mockImplementation(async (a) => ({ data: turn((a as { sessionID: string }).sessionID, model) }))
      useCode.setState({
        directory: D,
        sessions: { s1: makeSession('s1', D), s2: makeSession('s2', D) },
        sessionProject: { s1: D, s2: D },
        rewindSupport: { s1: true, s2: true }
      })
      await useCode.getState().selectSession('s1')
    },
    pick: (model) => useCode.getState().setModel(model),
    compact: (sid = 's1') => (upTo ? useCode.getState().compactUpTo(sid, `m-${sid}`) : useCode.getState().compactSession(sid)),
    send: () => useCode.getState().send('sigue'),
    explained: () => useCode.getState().globalError
  }
}

async function overdrive(): Promise<Mode> {
  const actions = await import('./tasks/impl/actions')
  const { setTaskModel, useTasks } = await import('./tasks/impl/store')
  return {
    open: async (model) => {
      prefs.setModeModel('tasks', model)
      history.mockImplementation(async (a) => ({ data: turn((a as { sessionID: string }).sessionID, model) }))
      useTasks.setState({
        folder: D,
        phase: 'ready',
        conn: { folder: D, directory: D, pathMap: { kind: 'identity' }, baseUrl: ENGINE, fullAccess: false, sandboxed: false } as never,
        client: client as never
      })
      useSessions.setState({
        sessions: { s1: makeSession('s1', D), s2: makeSession('s2', D) },
        sessionSource: { s1: ENGINE, s2: ENGINE }
      })
      await actions.openTask('s1')
    },
    pick: (model) => setTaskModel(model),
    compact: (sid = 's1') => actions.compactTask(sid),
    send: () => actions.sendToTask('sigue').catch(() => false),
    explained: (sid = 's1') => useSessions.getState().errors[sid]
  }
}

const settingsKey = { Chat: 'chat', Code: 'code', 'Code, hasta aquí': 'code', Overdrive: 'tasks' } as const

describe.each([
  ['Chat', chat],
  ['Code', () => code()],
  ['Code, hasta aquí', () => code(true)],
  ['Overdrive', overdrive]
] as const)('Compactar en %s', (name, start) => {
  let mode: Mode
  beforeEach(async () => {
    mode = await start()
    await mode.open(M)
  })
  const inCode = name.startsWith('Code')
  const idle = async (): Promise<void> => {
    if (inCode) (await import('./code/impl/store')).useCode.setState({ runState: { s1: 'idle' } })
    else useSessions.getState().setStatus('s1', 'idle')
  }
  /** Llega un mensaje a la conversación abierta. */
  const arrive = async (sid: string, added: MessageEntry[]): Promise<void> => {
    const add = <T extends { messages: Record<string, unknown[]> }>(s: T): object => ({
      messages: { ...s.messages, [sid]: [...(s.messages[sid] ?? []), ...added] }
    })
    if (inCode) (await import('./code/impl/store')).useCode.setState(add as never)
    else useSessions.setState(add as never)
  }
  const inSettings = (model: ModelRef): void => prefs.setModeModel(settingsKey[name], model)

  it.each(['selector', 'Ajustes'])(
    'tras un turno sin filtro, activar «Solo gratis» en %s impide compactar si M ya cobra',
    async (where) => {
      if (where === 'selector') mode.pick(free(M))
      else inSettings(free(M))
      price(1)
      await mode.compact()
      expect(sent()).toEqual([])
      expect(mode.explained()).toBeTruthy()
      // El siguiente envío se detiene por lo mismo.
      await mode.send()
      expect(prompts()).toEqual([])
    }
  )
  it.each(['selector', 'Ajustes'])('con «Solo gratis» en %s y M aún gratis, el resumen lleva el límite, como el envío', async (where) => {
    if (where === 'selector') mode.pick(free(M))
    else inSettings(free(M))
    await mode.send()
    expect(prompts()).toEqual([free(M)])
    await idle()
    await mode.compact()
    expect(sent()).toEqual([free(M)])
  })
  it('manda la tarifa del motor aunque la lista de la ventana siga a cero, y una que no se puede leer tampoco vale', async () => {
    mode.pick(free(M))
    price(1, false)
    await mode.compact()
    readCatalog.mockResolvedValue({ error: new Error('sin red') })
    await mode.compact()
    expect(sent()).toEqual([])
    expect(mode.explained()).toBeTruthy()
  })
  it('elegir B sin enviar compacta con B, no con el modelo del último turno', async () => {
    mode.pick(B)
    await mode.compact()
    expect(sent()).toEqual([noLimit(B)])
  })
  it.each([
    ['otro', B],
    ['el mismo', M]
  ])('elegir a mano %s modelo de pago después de un turno «solo gratis» lo dice al motor', async (_, model) => {
    await mode.open(free(M))
    price(1)
    mode.pick(model)
    await mode.compact()
    expect(sent()).toEqual([noLimit(model)])
  })
  it('si no consta que la persona quitó el límite en esta conversación, no se le dice al motor', async () => {
    // Elegido antes de que llegara un pedido con el límite, por ejemplo desde el celular.
    mode.pick(B)
    await arrive('s1', turn('s1', free(M), 'z'))
    await mode.compact()
    expect(sent()).toEqual([B])
    // Una continuación o una compactación del motor no son un pedido: la elección sigue sin usar.
    await idle()
    mode.pick(B)
    const engine = turn('s1', M, 'zz')
    engine[0].parts = [{ ...engine[0].parts[0], synthetic: true, metadata: { compaction_continue: true } } as never]
    await arrive('s1', engine)
    await idle()
    await mode.compact()
    expect(sent()).toEqual([B, noLimit(B)])
  })
  it('un modelo que puso la app y no la persona no levanta el límite', async () => {
    await mode.open(free(M))
    // Como la reconciliación al conectar o quitar una cuenta: cambia el ajuste, no pasa por el selector.
    await useExtrasPrefs.getState().update({ modelsByMode: { [settingsKey[name]]: B } })
    await mode.compact()
    for (const s of sent()) expect(s).not.toHaveProperty('freeOnly', false)
  })
  it('sin el límite, un modelo que pasó a cobrar sigue compactando', async () => {
    price(1)
    await mode.compact()
    expect(sent()).toEqual([M])
  })
  it('al reabrir, el límite del último turno se conserva', async () => {
    await mode.open(free(M))
    price(1)
    await mode.compact()
    expect(sent()).toEqual([])
  })
})

describe.each([
  ['Code', () => code()],
  ['Code, hasta aquí', () => code(true)],
  ['Overdrive', overdrive]
] as const)('Compactar en %s una conversación que no está a la vista', (name, start) => {
  it('usa la elección de esa conversación y su límite, no los de la abierta', async () => {
    const mode = await start()
    await mode.open(M)
    mode.pick(free(M))
    if (name === 'Overdrive') await (await import('./tasks/impl/actions')).openTask('s2')
    else await (await import('./code/impl/store')).useCode.getState().selectSession('s2')
    mode.pick(B)
    price(1)
    await mode.compact('s1')
    expect(sent()).toEqual([])
    await mode.compact('s2')
    expect(sent()).toEqual([noLimit(B)])
  })
})

describe('Code: modelo propio de Planear o Hacer', () => {
  it.each([false, true])('compacta con el modelo que muestra el selector y usaría el envío (hasta aquí: %s)', async (upTo) => {
    const mode = await code(upTo)
    await mode.open(M)
    const { useCode } = await import('./code/impl/store')
    // Una conversación recién empezada: nadie pidió en ella un modelo por su nombre.
    useCode.setState({ sessionModels: {}, model: null })
    useCode.getState().setRoleModel('exec', C)
    await mode.compact()
    expect(sent()).toEqual([C])
    useCode.setState({ runState: { s1: 'idle' } })
    await mode.send()
    expect(prompts()).toEqual([C])
  })
  it('elegir otro modelo en Ajustes con una conversación abierta: lo que se ve es lo que sale', async () => {
    const mode = await code()
    await mode.open(B)
    prefs.setModeModel('code', free(M))
    const { useCode } = await import('./code/impl/store')
    const shown = (): ModelRef => prefs.conversationModel(useCode.getState().model, prefs.resolveModelForMode('code'))
    expect(shown()).toEqual(free(M))
    // Tampoco reaparece la anterior al ir a otra conversación y volver.
    await useCode.getState().selectSession('s2')
    await useCode.getState().selectSession('s1')
    expect(shown()).toEqual(free(M))
    await mode.compact()
    expect(sent()).toEqual([free(M)])
    useCode.setState({ runState: { s1: 'idle' } })
    await mode.send()
    expect(prompts()).toEqual([free(M)])
  })
})

describe('Overdrive: los demás envíos que partían del historial', () => {
  let mode: Mode
  let actions: typeof import('./tasks/impl/actions')
  beforeEach(async () => {
    mode = await overdrive()
    actions = await import('./tasks/impl/actions')
    await mode.open(M)
  })
  const attempts = {
    'Continuar en una tarea nueva': () => actions.continueInNewTask('s1'),
    'Editar y reintentar': () => actions.editAndRetry('s1', 'm-s1', 'otra vez'),
    'Consulta lateral': () => {
      actions.openSideChat('s1')
      return actions.sendSideChat('¿qué hiciste?')
    }
  }
  describe.each(Object.keys(attempts) as (keyof typeof attempts)[])('%s', (name) => {
    it.each(['selector', 'Ajustes'])('respeta «Solo gratis» activado en %s', async (where) => {
      if (where === 'selector') mode.pick(free(M))
      else prefs.setModeModel('tasks', free(M))
      price(1)
      await attempts[name]().catch(() => undefined)
      expect(prompts()).toEqual([])
      price(0)
      await attempts[name]()
      expect(prompts()).toEqual([free(M)])
    })
    it('usa B si se eligió sin enviar', async () => {
      mode.pick(B)
      await attempts[name]()
      expect(prompts()).toEqual([B])
    })
  })
  it('sin elección ni historial, el motor decide el modelo del resumen; con «Solo gratis» el límite viaja', async () => {
    const { useTasks } = await import('./tasks/impl/store')
    useSessions.setState({ messages: {} })
    useTasks.setState({ taskModel: null, taskModels: {} })
    await mode.compact()
    expect(sent()).toEqual([{}])
    prefs.setModeModel('tasks', free(M))
    await mode.compact()
    expect(sent()).toEqual([{}, free(M)])
  })
})

describe('Code: la elección es de cada conversación', () => {
  let mode: Mode
  let useCode: (typeof import('./code/impl/store'))['useCode']
  const s2: Record<string, ModelRef> = {}
  beforeEach(async () => {
    mode = await code()
    ;({ useCode } = await import('./code/impl/store'))
    await mode.open(M)
    // s1 siguió con M; s2, con lo que diga cada prueba.
    s2.model = C
    history.mockImplementation(async (a) => {
      const { sessionID } = a as { sessionID: string }
      return { data: sessionID === 'nueva' ? [] : turn(sessionID, sessionID === 's2' ? s2.model : M) }
    })
  })
  /** Abre s2 con la lectura del historial retenida. */
  const openHeld = (): { opening: Promise<void>; release: () => void } => {
    let release = (): void => undefined
    const held = new Promise<void>((ok) => (release = ok))
    const read = history.getMockImplementation()!
    history.mockImplementationOnce(async (a) => held.then(() => read(a)))
    return { opening: useCode.getState().selectSession('s2'), release }
  }

  it.each(['enviar', 'compactar'])(
    '%s antes de que cargue el historial usa el modelo de esa conversación, no el de la anterior',
    async (what) => {
      mode.pick(B)
      const { opening, release } = openHeld()
      const done = what === 'enviar' ? mode.send() : mode.compact('s2')
      release()
      await Promise.all([opening, done])
      expect([...prompts(), ...sent()]).toEqual([C])
    }
  )
  it.each(['enviar', 'compactar'])('%s antes de que cargue una conversación «solo gratis» que ya cobra no sale', async (what) => {
    s2.model = free(M)
    price(1)
    mode.pick(B)
    const { opening, release } = openHeld()
    const done = what === 'enviar' ? mode.send() : mode.compact('s2')
    release()
    await Promise.all([opening, done])
    expect([...prompts(), ...sent()]).toEqual([])
  })
  it('si el historial no se pudo leer, se vuelve a leer antes de enviar; mientras falle no sale nada y se explica', async () => {
    mode.pick(B)
    const read = history.getMockImplementation()!
    history.mockRejectedValue(new Error('sin red'))
    await useCode.getState().selectSession('s2')
    expect(await mode.send()).toBe(false)
    await mode.compact('s2')
    expect([...prompts(), ...sent()]).toEqual([])
    expect(useCode.getState().errors.s2).toBeTruthy()
    history.mockImplementation(read)
    await mode.send()
    expect(prompts()).toEqual([C])
  })

  const engineChanges = (nuevo: ModelRef): void =>
    useCode
      .getState()
      .applyEvent({ type: 'session.modelo.cambiado', properties: { sessionID: 's1', anterior: M, nuevo, motivo: 'pedido' } } as never, D)
  it('un cambio de modelo del motor no quita «solo gratis» sin enviar, tampoco al salir y volver', async () => {
    mode.pick(free(M))
    engineChanges(B)
    await mode.send()
    expect(prompts()).toEqual([]) // B cobra
    history.mockImplementation(async (a) => {
      const { sessionID } = a as { sessionID: string }
      const change = turn(sessionID, B, `n-${sessionID}`)
      change[0].parts = [{ ...change[0].parts[0], synthetic: true } as never]
      return { data: [...turn(sessionID, M), ...change] }
    })
    await useCode.getState().selectSession('s2')
    await useCode.getState().selectSession('s1')
    expect(useCode.getState().model).toEqual(free(B))
    await mode.send()
    expect(prompts()).toEqual([])
  })
  it('sin el límite, el cambio de modelo del motor se usa tal cual', async () => {
    engineChanges(B)
    await mode.send()
    expect(prompts()).toEqual([B])
  })

  it.each([
    ['otro modelo', B],
    ['«solo gratis»', free(M)]
  ])('bifurcar conserva %s elegido sin enviar', async (_, model) => {
    ;(client.session as Record<string, unknown>).fork = async () => ({ data: makeSession('copia', D) })
    mode.pick(model)
    useCode.getState().setVariant('high')
    await useCode.getState().forkSession('s1')
    expect(useCode.getState()).toMatchObject({ activeSessionID: 'copia', model, variant: 'high' })
    await mode.send()
    expect(prompts()).toEqual([model])
  })
  it.each([
    ['build', 'exec'],
    ['plan', 'plan']
  ] as const)('con modelos propios de Planear y Hacer, el elegido sin enviar en %s sigue al ir a otra y volver', async (agent, role) => {
    await useExtrasPrefs.getState().update({ planExecModels: { plan: free(C), exec: C } })
    // Empezada aquí con el modelo del paso: el selector cambia el del paso, no el de la conversación.
    history.mockImplementation(async (a) => ({ data: turn((a as { sessionID: string }).sessionID, C) }))
    useCode.setState((s) => ({ sessionModels: { s1: { ...s.sessionModels.s1, requested: false, unusedSince: undefined } }, agent }))
    useCode.getState().setRoleModel(role, B)
    await useCode.getState().selectSession('s2')
    await useCode.getState().selectSession('s1')
    useCode.setState({ agent })
    await mode.send()
    expect(prompts()).toEqual([B])
    // Ya usado, vuelve a mandar el historial.
    history.mockImplementation(async (a) => {
      const { sessionID } = a as { sessionID: string }
      return { data: [...turn(sessionID, B, 'n1'), ...turn(sessionID, M, 'n2')] }
    })
    await useCode.getState().selectSession('s2')
    await useCode.getState().selectSession('s1')
    expect(useCode.getState().sessionModels.s1).toMatchObject({ model: M, requested: true })
  })
  it('el modelo del paso elegido en una conversación nueva no pasa a la siguiente', async () => {
    await useCode.getState().selectSession(null)
    useCode.setState({ model: M })
    useCode.getState().setRoleModel('exec', C)
    await mode.send()
    expect(prompts()).toEqual([C])
    await useCode.getState().selectSession(null)
    useCode.setState({ model: M })
    expect(useCode.getState().roleModels['']).toBeUndefined()
    expect(useCode.getState().roleModels.nueva).toBeTruthy()
  })

  describe('un mensaje en cola sale con lo elegido al salir, no al encolar', () => {
    beforeEach(() => {
      mode.pick(M)
      useCode.setState({ runState: { s1: 'busy' } })
      useCode.getState().enqueue('s1', 'en cola')
    })
    // Con la conversación trabajando, el selector pregunta antes; Ajustes cambia en el acto.
    const inSettings = (model: ModelRef): void => prefs.setModeModel('code', model)
    const finish = async (): Promise<void> => {
      useCode.getState().applyEvent({ type: 'session.idle', properties: { sessionID: 's1' } } as never, D)
      await new Promise((ok) => setTimeout(ok, 20))
    }
    it('con otro modelo', async () => {
      inSettings(B)
      await finish()
      expect(prompts()).toEqual([B])
    })
    it('con «solo gratis»', async () => {
      inSettings(free(M))
      await finish()
      expect(prompts()).toEqual([free(M)])
    })
    it('con «solo gratis» y M ya cobra: no sale, sigue en la cola y se explica', async () => {
      inSettings(free(M))
      price(1)
      await finish()
      expect(prompts()).toEqual([])
      expect(useCode.getState().queue.s1).toHaveLength(1)
      expect(useCode.getState().errors.s1).toBeTruthy()
    })
    it('con otra conversación delante', async () => {
      inSettings(free(M))
      await useCode.getState().selectSession('s2')
      mode.pick(B)
      await finish()
      expect(prompts()).toEqual([free(M)])
    })
  })
})

describe('Overdrive aislado: con «Solo gratis» se confirma antes la copia del catálogo (F8-B532)', () => {
  let mode: Mode
  let actions: typeof import('./tasks/impl/actions')
  const confirm = vi.fn(async (): Promise<unknown> => true)
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'tasks:catalog:confirm') return { ok: true, data: await confirm() }
    return channel === 'tasks:auto:set' ? { ok: true, data: null } : { ok: false, error: `sin ${channel}` }
  })
  beforeEach(async () => {
    confirm.mockReset().mockResolvedValue(true)
    vi.stubGlobal('window', { ...window, api: { ...window.api, tasks: { invoke, on: () => () => undefined } } })
    mode = await overdrive()
    actions = await import('./tasks/impl/actions')
    await mode.open(M)
    const { useTasks } = await import('./tasks/impl/store')
    useTasks.setState((s) => ({ conn: { ...s.conn!, sandboxed: true } }))
  })
  const paths = {
    Enviar: () => actions.sendToTask('sigue'),
    Compactar: () => actions.compactTask('s1'),
    'Continuar en una tarea nueva': () => actions.continueInNewTask('s1'),
    'Editar y reintentar': () => actions.editAndRetry('s1', 'm-s1', 'otra vez'),
    'Consulta lateral': () => {
      actions.openSideChat('s1')
      return actions.sendSideChat('¿qué hiciste?')
    }
  }
  const out = (): unknown[] => [...prompts(), ...sent()]
  /** El error que recibe quien lo pidió (el compositor lo muestra) o el que queda en la conversación. */
  const run = async (name: keyof typeof paths): Promise<string> => {
    const thrown = await Promise.resolve(paths[name]()).then(
      () => null,
      (err: unknown) => err
    )
    const seen = thrown ?? useSessions.getState().errors.s1
    return seen instanceof Error ? seen.message : JSON.stringify(seen ?? null)
  }
  describe.each(Object.keys(paths) as (keyof typeof paths)[])('%s', (name) => {
    it('si no se confirma, o main no contesta, no sale nada y se ve el motivo', async () => {
      const { t } = await import('@shared/i18n')
      mode.pick(free(M))
      confirm.mockResolvedValue(false)
      expect(await run(name)).toContain(t('errors.freePrice'))
      confirm.mockRejectedValue(new Error('sin respuesta'))
      expect(await run(name)).toContain(t('errors.freePrice'))
      expect(out()).toEqual([])
    })
    it('la tarifa se pregunta después de confirmar: si la copia nueva cobra, no sale', async () => {
      mode.pick(free(M))
      confirm.mockImplementation(async () => (price(1, false), true))
      await run(name)
      expect(confirm).toHaveBeenCalled()
      expect(out()).toEqual([])
    })
    it('confirmada y gratis, sale con el límite', async () => {
      mode.pick(free(M))
      await run(name)
      expect(out()).toEqual([free(M)])
    })
    it('un modelo de pago elegido a mano sale igual, sin confirmar nada', async () => {
      mode.pick(B)
      confirm.mockResolvedValue(false)
      await run(name)
      expect(out()).toEqual([name === 'Compactar' ? noLimit(B) : B])
      expect(confirm).not.toHaveBeenCalled()
    })
  })
})
