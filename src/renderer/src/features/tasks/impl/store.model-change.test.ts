import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UserMessage } from '@opencode-ai/sdk/v2/client'
import type { OcEvent } from '../../../lib/opencode'
import type { MessageEntry } from '../../../stores/sessions'
import { assistantMessage, makeSession, nextEventId, textPart, userMessage } from '../../../../../test/fixtures/events'
import { parseModelChanged } from '@shared/model-change'

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
let C: typeof import('./store')
let A: typeof import('./actions')
let S: (typeof import('../../../stores/sessions'))['useSessions']
let prefs: (typeof import('../../settings/preferences'))['useExtrasPrefs']
let settings: (typeof import('../../../stores/settings'))['useSettings']
const D = '/work/tasks'
const engine = 'http://tasks.test'
const old = { providerID: 'p', modelID: 'old' }
const next = { providerID: 'p', modelID: 'new' }
const payload = (sessionID = 's1') => ({ sessionID, anterior: old, nuevo: next, motivo: 'La persona pidió seguir con Nuevo visible' })
const event = (properties: unknown): OcEvent => ({ id: nextEventId(), type: 'session.modelo.cambiado', properties }) as unknown as OcEvent
const apply = (properties: unknown = payload(), directory = D) => C.handleEvent(event(properties), directory)
const messages = vi.fn(async (_args: unknown): Promise<{ data: MessageEntry[] }> => ({ data: [] }))
const promptAsync = vi.fn(async (_args: unknown) => ({ data: {} }))
const history = (synthetic: boolean, variant?: string): MessageEntry[] => [
  { info: userMessage('m1', 's1', { model: old }), parts: [] },
  {
    info: { ...userMessage('m2', 's1', { model: next }), ...(variant ? { variant } : {}) } as UserMessage,
    parts: [{ ...textPart('p2', 'm2', 's1', 'La persona pidió seguir con Nuevo visible'), synthetic } as never]
  },
  { info: assistantMessage('m3', 's1', { providerID: 'p', modelID: 'old' }), parts: [] }
]

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  localStorage.clear()
  C = await import('./store')
  A = await import('./actions')
  ;({ useSessions: S } = await import('../../../stores/sessions'))
  ;({ useExtrasPrefs: prefs } = await import('../../settings/preferences'))
  ;({ useSettings: settings } = await import('../../../stores/settings'))
  const { useProviders } = await import('../../../stores/providers')
  useProviders.setState({
    loaded: true,
    providers: [
      {
        id: 'p',
        name: 'Proveedor',
        models: {
          old: { id: 'old', name: 'Anterior' },
          new: { id: 'new', name: 'Nuevo visible' }
        }
      }
    ] as never
  })
  messages.mockResolvedValue({ data: [] })
  C.useTasks.setState({
    folder: D,
    activeTaskId: 's1',
    taskModel: old,
    taskVariant: 'low',
    phase: 'ready',
    conn: { folder: D, directory: D, pathMap: { kind: 'identity' }, baseUrl: engine, fullAccess: false, sandboxed: false } as never,
    client: { session: { messages, promptAsync, todo: async () => ({ data: [] }), status: async () => ({ data: {} }) } } as never
  })
  S.setState({
    sessions: { s1: makeSession('s1', D), s2: makeSession('s2', D), child: { ...makeSession('child', D), parentID: 's1' } },
    sessionSource: { s1: engine, s2: engine, child: engine }
  })
})

it.each([false, true])('activación de video en Overdrive con control total %s', async (fullAccess) => {
  const conn = C.useTasks.getState().conn!
  C.useTasks.setState({ conn: { ...conn, fullAccess } })
  await A.sendToTask('Genera un reel de un faro al amanecer')
  expect(promptAsync).toHaveBeenCalledTimes(1)
  const { system } = promptAsync.mock.calls[0][0] as { system?: string }
  if (fullAccess) expect(system ?? '').not.toContain('video_render')
  else {
    expect(system).toContain('video_render')
    expect(system).toContain('Omite carpeta')
  }
})

describe('cambio de modelo pedido con palabras en Overdrive', () => {
  it('comprueba la tarifa del motor de la tarea aunque el catálogo del escritorio siga a cero', async () => {
    const { useProviders } = await import('../../../stores/providers')
    const catalog = (output: number) => [{ id: 'p', models: { old: { cost: { input: 0, output } } } }]
    useProviders.setState({ providers: catalog(0) as never })
    const providers = vi
      .fn()
      .mockResolvedValueOnce({ data: { providers: catalog(1) } })
      .mockResolvedValue({ data: { providers: catalog(0) } })
    C.useTasks.setState({
      taskModel: { ...old, freeOnly: true },
      draft: 'genera un video',
      client: { ...C.useTasks.getState().client, config: { providers } } as never
    })
    await expect(A.sendToTask('genera un video')).rejects.toThrow(/gratuito|free/)
    expect(promptAsync).not.toHaveBeenCalled()
    expect(C.useTasks.getState()).toMatchObject({ sending: false, draft: 'genera un video' })
    await A.sendToTask('genera un video')
    expect(providers).toHaveBeenCalledWith({ directory: D })
    expect(promptAsync.mock.calls[0][0]).toMatchObject({
      model: old,
      parts: [{ type: 'text', text: 'genera un video', metadata: { lazunox_free_only: true } }]
    })
  })
  it('valida el contrato confirmado sin variante y actualiza solo esa tarea sin cambiar preferencias', async () => {
    expect(parseModelChanged(payload())).toEqual(payload())
    const beforePrefs = prefs.getState().prefs
    const beforeSettings = settings.getState().settings
    apply()
    expect(C.currentTasksModel()).toEqual(next)
    expect(C.currentTasksVariant()).toBeUndefined()
    expect(C.useTasks.getState().taskModels.s2).toBeUndefined()
    expect(prefs.getState().prefs).toBe(beforePrefs)
    expect(settings.getState().settings).toBe(beforeSettings)
    await A.sendToTask('dale', C.currentTasksModel())
    expect(promptAsync).toHaveBeenCalledWith(expect.objectContaining({ sessionID: 's1', model: next }))
    expect(promptAsync.mock.calls[0][0]).not.toHaveProperty('variant')
  })
  it('aplica el esfuerzo del nuevo modelo cuando lo incluye el evento del motor', async () => {
    apply({ ...payload(), nuevo: { ...next, variant: 'high' } })
    expect(C.currentTasksVariant()).toBe('high')
    await A.sendToTask('dale')
    expect(promptAsync).toHaveBeenCalledWith(expect.objectContaining({ sessionID: 's1', model: next, variant: 'high' }))
  })
  it('no transfiere el esfuerzo de la tarea a otro modelo seleccionado solo para este envío', async () => {
    await A.sendToTask('dale', next)
    expect(promptAsync).toHaveBeenCalledWith(expect.objectContaining({ model: next }))
    expect(promptAsync.mock.calls[0][0]).not.toHaveProperty('variant')
  })
  it('si el modelo deja de estar disponible no envía con otro gratuito, y al reaparecer sale con su esfuerzo', async () => {
    const { useProviders } = await import('../../../stores/providers')
    const gone = { providerID: 'gone', modelID: 'old' }
    const free = { id: 'p', models: { old: { cost: { input: 0, output: 0 } } } }
    useProviders.setState({ providers: [free] as never })
    C.useTasks.setState({ taskModel: gone, taskVariant: 'high', draft: 'dale' })
    await expect(A.sendToTask('dale')).rejects.toThrow('«old»')
    expect(promptAsync).not.toHaveBeenCalled()
    expect(C.useTasks.getState()).toMatchObject({ sending: false, draft: 'dale' })
    expect(C.currentTasksModel()).toEqual(gone)
    expect(C.currentTasksVariant()).toBe('high')
    useProviders.setState({ providers: [free, { id: 'gone', models: { old: {} } }] as never })
    await A.sendToTask('dale')
    expect(promptAsync).toHaveBeenCalledTimes(1)
    expect(promptAsync).toHaveBeenCalledWith(expect.objectContaining({ model: gone, variant: 'high' }))
  })
  it('el esfuerzo elegido sin el modelo disponible sigue siendo suyo y no pasa al que se elija después', async () => {
    const { useProviders } = await import('../../../stores/providers')
    const gone = { providerID: 'gone', modelID: 'old' }
    useProviders.setState({ providers: [{ id: 'p', models: { old: { cost: { input: 0, output: 0 } } } }] as never })
    C.useTasks.setState({ taskModel: gone, taskVariant: null })
    C.setTaskVariant('high')
    expect(C.currentTasksModel()).toEqual(gone)
    expect(C.currentTasksVariant()).toBe('high')
    await expect(A.sendToTask('dale')).rejects.toThrow('«old»')
    expect(promptAsync).not.toHaveBeenCalled()
    C.setTaskModel(old)
    expect(C.currentTasksModel()).toEqual(old)
    expect(C.currentTasksVariant()).toBeUndefined()
    await A.sendToTask('dale')
    expect(promptAsync).toHaveBeenCalledTimes(1)
    expect(promptAsync).toHaveBeenCalledWith(expect.objectContaining({ model: old }))
    expect(promptAsync.mock.calls[0][0]).not.toHaveProperty('variant')
  })
  it('si falta el modelo guardado, conserva el borrador y espera una elección antes de usar uno de pago', async () => {
    const { useProviders } = await import('../../../stores/providers')
    useProviders.setState({ providers: [{ id: 'p', models: { new: { cost: { input: 1, output: 0 } } } }] as never })
    C.useTasks.setState({ taskModel: { providerID: 'opencode', modelID: 'retirado' }, taskVariant: 'high', draft: 'dale' })
    await expect(A.sendToTask('dale')).rejects.toThrow('retirado')
    expect(promptAsync).not.toHaveBeenCalled()
    expect(C.useTasks.getState()).toMatchObject({ sending: false, draft: 'dale' })
    C.setTaskModel(next)
    await A.sendToTask('dale')
    expect(promptAsync).toHaveBeenCalledWith(expect.objectContaining({ model: next }))
    expect(promptAsync.mock.calls[0][0]).not.toHaveProperty('variant')
  })
  it('otra tarea y un ayudante no mueven el selector ni el aviso de la activa', async () => {
    apply(payload('s2'))
    apply(payload('child'))
    expect(C.currentTasksModel()).toEqual(old)
    expect(C.currentTasksVariant()).toBe('low')
    expect(C.useTasks.getState().modelChanges.s1).toBeUndefined()
    await A.openTask('s2')
    expect(C.currentTasksModel()).toEqual(next)
    await A.sendToTask('sigue')
    expect(promptAsync).toHaveBeenCalledWith(expect.objectContaining({ sessionID: 's2', model: next }))
  })
  it('ignora otra carpeta, otro motor, sesiones desconocidas y payloads inválidos', () => {
    const state = C.useTasks.getState()
    apply(payload(), '/other')
    apply(payload('unknown'))
    for (const bad of [null, {}, { ...payload(), nuevo: { modelID: 'new' } }, { ...payload(), extra: true }]) apply(bad)
    S.setState({ sessionSource: { s1: 'main' } })
    apply()
    expect(C.useTasks.getState()).toBe(state)
  })
  it('no duplica eventos con el mismo id', () => {
    const ev = event(payload())
    C.handleEvent(ev, D)
    C.handleEvent(ev, D)
    expect(C.useTasks.getState().modelChanges.s1).toHaveLength(1)
  })
  it.each([true, false])('al reabrir manda el mensaje posterior a la elección (sintético: %s)', async (synthetic) => {
    messages.mockResolvedValue({ data: history(synthetic).slice(0, 1) })
    await A.openTask('s1')
    C.setTaskModel(old)
    messages.mockResolvedValue({ data: history(synthetic) })
    await A.openTask('s1')
    expect(C.currentTasksModel()).toEqual(next)
    expect(C.currentTasksVariant()).toBeUndefined()
    await A.sendToTask('continúa')
    expect(promptAsync).toHaveBeenCalledWith(expect.objectContaining({ model: next }))
  })
  it('recupera también la variante guardada en el mensaje del usuario', async () => {
    messages.mockResolvedValue({ data: history(true, 'high') })
    await A.openTask('s1')
    expect(C.currentTasksVariant()).toBe('high')
  })
  it.each(['event', 'manual'] as const)('un snapshot en vuelo no pisa una elección posterior (%s) ni cambia otra tarea', async (kind) => {
    let resolve!: (value: { data: MessageEntry[] }) => void
    messages.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r
        })
    )
    const opening = A.openTask('s1')
    if (kind === 'event') apply()
    else {
      C.setTaskModel(next)
      C.setTaskVariant('high')
    }
    await A.openTask('s2')
    resolve({ data: history(true).slice(0, 1) })
    await opening
    expect(C.useTasks.getState().taskModel).toBeNull()
    expect(C.useTasks.getState().taskModels.s1).toEqual({ model: next, variant: kind === 'event' ? null : 'high' })
  })
  it('un evento durante la reapertura sigue visible al terminar el historial', async () => {
    let resolve!: (value: { data: MessageEntry[] }) => void
    messages.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r
        })
    )
    const opening = A.openTask('s1')
    apply()
    resolve({ data: history(true).slice(0, 1) })
    await opening
    expect(C.currentTasksModel()).toEqual(next)
  })
  it('la elección manual posterior manda en el siguiente envío', async () => {
    apply()
    C.setTaskModel(old)
    C.setTaskVariant('high')
    await A.sendToTask('dale')
    expect(promptAsync).toHaveBeenCalledWith(expect.objectContaining({ model: old, variant: 'high' }))
  })
  it('traduce la carpeta Windows a la ruta del motor antes de admitir el evento', () => {
    C.useTasks.setState({ folder: 'C:\\Work', conn: { ...C.useTasks.getState().conn!, folder: 'C:\\Work', directory: D } })
    apply()
    expect(C.currentTasksModel()).toEqual(next)
  })
  it('cerrar la carpeta limpia elecciones y avisos; una tarea nueva vuelve al modelo del modo', () => {
    apply()
    A.newTask()
    expect(C.useTasks.getState().taskModel).toBeNull()
    C.clearFolder()
    expect(C.useTasks.getState().taskModels).toEqual({})
    expect(C.useTasks.getState().modelChanges).toEqual({})
  })
})

describe('modelo elegido sin enviar en Overdrive', () => {
  const entry = (id: string, model = old, sid = 's1', parts: unknown[] = [textPart(`p-${id}`, id, sid, 'hola')]): MessageEntry => ({
    info: userMessage(id, sid, { model }),
    parts: parts as never
  })
  let log: Record<string, MessageEntry[]>
  const sent = (): unknown => promptAsync.mock.calls.at(-1)?.[0]
  const freeInSettings = (): void =>
    prefs.setState((s) => ({ prefs: { ...s.prefs, modelsByMode: { ...s.prefs.modelsByMode, tasks: { ...old, freeOnly: true } } } }))
  /** Ir a otra tarea y volver, como al pulsarlas en la lista. */
  const goAndBack = async (): Promise<void> => {
    await A.openTask('s2')
    await A.openTask('s1')
  }
  beforeEach(async () => {
    log = { s1: [entry('m1')], s2: [entry('n1', old, 's2')] }
    messages.mockReset()
    messages.mockImplementation(async (args) => ({ data: log[(args as { sessionID: string }).sessionID] ?? [] }))
    await A.openTask('s1')
    expect(C.currentTasksModel()).toEqual(old)
  })

  it('ir a otra tarea y volver lo conserva con su esfuerzo, y el siguiente envío lo usa sin tocar la vecina', async () => {
    C.setTaskModel(next)
    C.setTaskVariant('high')
    await A.openTask('s2')
    expect(C.currentTasksModel()).toEqual(old)
    await A.sendToTask('para la vecina')
    expect(sent()).toMatchObject({ sessionID: 's2', model: old })
    S.getState().setStatus('s2', 'idle')
    await A.openTask('s1')
    expect(C.currentTasksModel()).toEqual(next)
    expect(C.currentTasksVariant()).toBe('high')
    await goAndBack()
    await A.sendToTask('sigue')
    expect(sent()).toMatchObject({ sessionID: 's1', model: next, variant: 'high' })
  })
  it('un esfuerzo elegido para el mismo modelo también se conserva', async () => {
    C.setTaskVariant('high')
    await goAndBack()
    expect(C.currentTasksVariant()).toBe('high')
  })
  it('una vez enviado, el mensaje siguiente desde otro dispositivo vuelve a mandar', async () => {
    C.setTaskModel(next)
    log.s1 = [...log.s1, entry('m2', next)]
    await goAndBack()
    expect(C.currentTasksModel()).toEqual(next)
    log.s1 = [...log.s1, entry('m3', old)]
    await goAndBack()
    expect(C.currentTasksModel()).toEqual(old)
    // Ya usada: tampoco revive si el historial se acorta al rebobinar.
    log.s1 = [entry('m1')]
    await goAndBack()
    expect(C.currentTasksModel()).toEqual(old)
  })
  it('un cambio de modelo del motor posterior sustituye la elección', async () => {
    C.setTaskModel({ providerID: 'p', modelID: 'otro' })
    apply()
    expect(C.currentTasksModel()).toEqual(next)
    log.s1 = [...log.s1, entry('m2', next, 's1', [{ ...textPart('p2', 'm2', 's1', 'del motor'), synthetic: true }])]
    await goAndBack()
    expect(C.currentTasksModel()).toEqual(next)
  })
  it.each(['selector', 'Ajustes'] as const)(
    'un cambio de modelo del motor no quita «solo gratis» (%s), tampoco al reabrir',
    async (from) => {
      if (from === 'selector') C.setTaskModel({ ...old, freeOnly: true })
      else freeInSettings()
      apply()
      expect(C.currentTasksModel()).toEqual({ ...next, freeOnly: true })
      log.s1 = [...log.s1, entry('m2', next, 's1', [{ ...textPart('p2', 'm2', 's1', 'del motor'), synthetic: true }])]
      await goAndBack()
      expect(C.currentTasksModel()).toEqual({ ...next, freeOnly: true })
      // La persona sí lo quita, eligiendo otra cosa.
      C.setTaskModel(next)
      await goAndBack()
      expect(C.currentTasksModel()).toEqual(next)
    }
  )
  it('si después envió sin ese límite (p. ej. desde el celular), un cambio de modelo del motor no lo recupera', async () => {
    C.setTaskModel({ ...old, freeOnly: true })
    // Simula también el cambio explícito de preferencia. Sin él, el tope del modo sigue vigente.
    prefs.setState((s) => ({ prefs: { ...s.prefs, modelsByMode: { tasks: old } } }))
    S.setState((s) => ({ messages: { ...s.messages, s1: [entry('m1'), entry('m2')] } }))
    apply()
    expect(C.currentTasksModel()).toEqual(next)
  })
  it('sin quitar el límite del modo, otro mensaje no autoriza pasar a una opción de pago', () => {
    C.setTaskModel({ ...old, freeOnly: true })
    S.setState((s) => ({ messages: { ...s.messages, s1: [entry('m1'), entry('m2')] } }))
    apply()
    expect(C.currentTasksModel()).toEqual({ ...next, freeOnly: true })
  })
  it('«solo gratis» de Ajustes alcanza a las tareas que usan ese modelo, abiertas o no, y a ninguna otra', async () => {
    log.s3 = [entry('o1', next, 's3')]
    await A.openTask('s2')
    await A.openTask('s3')
    await A.openTask('s1')
    freeInSettings()
    expect(C.currentTasksModel()).toEqual({ ...old, freeOnly: true })
    expect(C.taskSelection('s2')).toEqual({ model: { ...old, freeOnly: true }, variant: null })
    expect(C.taskSelection('s3')).toEqual({ model: next, variant: null })
    expect(C.taskSelection('desconocida')).toBeNull()
  })
  it('sin haber leído el historial no da la elección de otra tarea: espera, y si no se puede leer, lanza', async () => {
    C.setTaskModel(next)
    messages.mockRejectedValueOnce(new Error('sin conexión')).mockRejectedValueOnce(new Error('sin conexión'))
    await A.openTask('s2')
    await expect(C.readyTaskSelection('s2')).rejects.toThrow()
    const limited = { metadata: { lazunox_free_only: true } }
    log.s2 = [entry('n1', old, 's2', [{ ...textPart('p1', 'n1', 's2', 'hola'), ...limited }])]
    expect(await C.readyTaskSelection('s2')).toEqual({ model: { ...old, freeOnly: true }, variant: null })
    expect(C.currentTasksModel()).toEqual({ ...old, freeOnly: true })
  })
  describe('mensajes de usuario que escribe el motor (src/session/{compaction,prompt}.ts y tool/plan.ts)', () => {
    const text = (id: string, over: object): unknown => ({ ...textPart(`p-${id}`, id, 's1', 'texto del motor'), ...over })
    const marker = entry('m2', old, 's1', [{ id: 'c2', messageID: 'm2', sessionID: 's1', type: 'compaction', auto: true }])
    const seguir = { synthetic: true, metadata: { compaction_continue: true, lazunox_compactacion: 'm2' } }
    const aviso = { synthetic: true, metadata: { lazunoxSigue: true } }
    it.each([
      ['compactación manual', [marker]],
      ['compactación automática con continuación', [marker, entry('m3', old, 's1', [text('m3', seguir)])]],
      ['trabajo de fondo o tarea programada', [entry('m2', old, 's1', [text('m2', aviso)])]]
    ])('%s con el modelo de antes: la elección sigue y se usa', async (_name, added) => {
      C.setTaskModel(next)
      log.s1 = [...log.s1, ...added]
      await goAndBack()
      expect(C.currentTasksModel()).toEqual(next)
      await A.sendToTask('sigue')
      expect(sent()).toMatchObject({ sessionID: 's1', model: next })
    })
    it('un cambio de modelo pedido con palabras manda aunque no llegara su evento, también si después compacta', async () => {
      const otro = { providerID: 'p', modelID: 'otro' }
      C.setTaskModel(otro)
      log.s1 = [...log.s1, entry('m2', next, 's1', [text('m2', aviso)]), entry('m3', next, 's1', [text('m3', seguir)])]
      await goAndBack()
      expect(C.currentTasksModel()).toEqual(next)
    })
  })
  it('elegido mientras carga el historial, no se pierde al volver', async () => {
    let resolve!: (value: { data: MessageEntry[] }) => void
    messages.mockImplementationOnce(() => new Promise((r) => (resolve = r)))
    const opening = A.openTask('s1')
    C.setTaskModel(next)
    resolve({ data: [entry('m1'), entry('m2')] })
    await opening
    await goAndBack()
    expect(C.currentTasksModel()).toEqual(next)
  })
  it('elegido con el historial sin poder leerse, no se pierde al volver', async () => {
    S.setState({ messages: {}, loaded: {} })
    messages.mockRejectedValueOnce(new Error('sin conexión'))
    await A.openTask('s1')
    C.setTaskModel(next)
    await goAndBack()
    expect(C.currentTasksModel()).toEqual(next)
    log.s1 = [...log.s1, entry('m2', old)]
    await goAndBack()
    expect(C.currentTasksModel()).toEqual(old)
  })
  it('elegido mientras se prepara un envío, vale para el siguiente aunque ese mensaje llegue después', async () => {
    let ready!: (value: unknown) => void
    const { client } = C.useTasks.getState()
    const providers = vi.fn(() => new Promise((r) => (ready = r)))
    C.useTasks.setState({ taskModel: { ...old, freeOnly: true }, client: { ...client, config: { providers } } as never })
    const { useProviders } = await import('../../../stores/providers')
    const catalog = [{ id: 'p', models: { old: { cost: { input: 0, output: 0 } }, new: { cost: { input: 0, output: 0 } } } }]
    useProviders.setState({ providers: catalog as never })
    const sending = A.sendToTask('primero')
    await vi.waitFor(() => expect(providers).toHaveBeenCalled())
    C.setTaskModel(next)
    ready({ data: { providers: catalog } })
    await sending
    expect(sent()).toMatchObject({ model: old })
    S.getState().setStatus('s1', 'idle')
    log.s1 = [...log.s1, entry('m2', old)]
    await goAndBack()
    expect(C.currentTasksModel()).toEqual(next)
    // Se usa (m3) y luego llega otro desde otro dispositivo, todo por eventos.
    log.s1 = [...log.s1, entry('m3', next), entry('m4', old)]
    await goAndBack()
    expect(C.currentTasksModel()).toEqual(old)
  })
  it('una tarea sin mensajes conserva la elección hasta el primero', async () => {
    log.s1 = []
    S.setState((s) => ({ messages: { ...s.messages, s1: [] } }))
    C.setTaskModel(next)
    await goAndBack()
    expect(C.currentTasksModel()).toEqual(next)
    log.s1 = [entry('m1', old)]
    await goAndBack()
    expect(C.currentTasksModel()).toEqual(old)
  })
  it('al reiniciar la app manda el historial', async () => {
    C.setTaskModel(next)
    C.setTaskVariant('high')
    vi.resetModules()
    const store = await import('./store')
    const actions = await import('./actions')
    const { client, conn } = C.useTasks.getState()
    store.useTasks.setState({ folder: D, phase: 'ready', conn, client })
    await actions.openTask('s1')
    expect(store.currentTasksModel()).toEqual(old)
    expect(store.currentTasksVariant()).toBeUndefined()
  })

  describe('con cada tarea en su carpeta', () => {
    const bodies: { url: string; model?: unknown }[] = []
    const realWindow = window
    let net: { mockRestore(): void }
    beforeEach(() => {
      bodies.length = 0
      const invoke = vi.fn(async (channel: string, req?: { folder?: string }) =>
        channel === 'tasks:start'
          ? {
              ok: true,
              data: {
                folder: req!.folder,
                directory: req!.folder,
                pathMap: { kind: 'identity' },
                baseUrl: `http://127.0.0.1:1${req!.folder}`,
                authorization: 'prueba',
                fullAccess: false,
                sandboxed: false
              }
            }
          : { ok: true, data: null }
      )
      vi.stubGlobal('window', { ...realWindow, api: { ...realWindow.api, tasks: { invoke, on: () => () => undefined } } })
      // Motor simulado: ninguna petición sale del proceso.
      net = vi.spyOn(globalThis, 'fetch').mockImplementation(async (req) => {
        const input = req as Request
        const { pathname } = new URL(input.url)
        const sid = /session\/([^/]+)\/message$/.exec(pathname)?.[1]
        if (pathname.endsWith('/event')) return new Promise(() => undefined)
        if (pathname.endsWith('/prompt_async')) bodies.push({ url: pathname, ...((await input.json()) as object) })
        const list = /\/(session|permission|question|todo)$/.test(pathname)
        return Response.json(sid ? (log[sid] ?? []) : list ? [] : {})
      })
    })
    afterEach(() => {
      C.clearFolder()
      vi.stubGlobal('window', realWindow)
      net.mockRestore()
    })
    it.each(['otra carpeta', 'cerrarla'] as const)('volver a la suya (%s) conserva la elección hasta que se usa', async (via) => {
      C.setTaskModel(next)
      C.setTaskVariant('high')
      if (via === 'cerrarla') C.clearFolder()
      else {
        await C.connectFolder('/work/otra', false)
        await A.openTask('s2')
        expect(C.useTasks.getState().taskModel).toEqual(old)
      }
      await C.connectFolder(D, false)
      expect(C.useTasks.getState()).toMatchObject({ phase: 'ready', error: null })
      const opening = A.openTask('s1')
      expect(C.useTasks.getState()).toMatchObject({ taskModel: next, taskVariant: 'high' })
      await opening
      expect(C.useTasks.getState()).toMatchObject({ taskModel: next, taskVariant: 'high' })
      await A.sendToTask('sigue')
      expect(bodies).toEqual([expect.objectContaining({ url: expect.stringContaining('/s1/'), model: next, variant: 'high' })])
      log.s1 = [...log.s1, entry('m2', old)]
      await C.connectFolder('/work/otra', false)
      await C.connectFolder(D, false)
      await A.openTask('s1')
      expect(C.useTasks.getState()).toMatchObject({ taskModel: old, taskVariant: null })
    })
  })
})

describe('esfuerzo automático de un pedido de video en Overdrive', () => {
  const pedido = 'hazme un video vertical de 15 segundos de un faro'
  beforeEach(async () => {
    const { useProviders } = await import('../../../stores/providers')
    const tight = { id: 'old', name: 'Anterior', limit: { context: 200_000, output: 32_000 }, variants: { low: {}, high: {} } }
    useProviders.setState({ loaded: true, providers: [{ id: 'p', name: 'Proveedor', models: { old: tight } }] as never })
    const { client } = C.useTasks.getState()
    const create = async () => ({ data: makeSession('nueva', D) })
    C.useTasks.setState({ client: { ...client, session: { ...client!.session, create } } as never })
  })
  /** Lo que el motor guarda de ese envío: el modelo con su esfuerzo y las partes tal cual. */
  const saved = (id: string): MessageEntry => {
    const body = promptAsync.mock.calls.at(-1)![0] as { variant?: string; parts: { text: string }[] }
    return {
      info: userMessage(id, 's1', { model: { ...old, ...(body.variant ? { variant: body.variant } : {}) } }),
      parts: body.parts.map((p, i) => ({ ...textPart(`${id}-${i}`, id, 's1', p.text), ...p }) as never)
    }
  }
  const last = (): unknown => promptAsync.mock.calls.at(-1)![0]
  /** Envía con la tarea en reposo: un turno en curso descarta el envío en silencio. */
  const send = async (text: string): Promise<void> => {
    S.getState().setStatus('s1', 'idle')
    const before = promptAsync.mock.calls.length
    await A.sendToTask(text)
    expect(promptAsync).toHaveBeenCalledTimes(before + 1)
  }

  it('al reabrir no aparece como elección, ni lo hereda el siguiente mensaje ni una tarea nueva', async () => {
    C.useTasks.setState({ taskVariant: null })
    await send(pedido)
    expect(last()).toMatchObject({ variant: 'low' })
    const first = saved('m1')
    const engine = { ...saved('m3'), parts: [{ ...textPart('p3', 'm3', 's1', 'sigue'), synthetic: true } as never] }
    for (const history of [[first], [first, { info: assistantMessage('m2', 's1'), parts: [] }, engine]]) {
      messages.mockResolvedValue({ data: history })
      await A.openTask('s1')
      expect(C.currentTasksModel()).toEqual(old)
      expect(C.currentTasksVariant()).toBeUndefined()
      await send('gracias, ahora ordena la carpeta')
      expect(last()).not.toHaveProperty('variant')
    }
    await A.continueInNewTask('s1')
    expect(last()).toMatchObject({ sessionID: 'nueva' })
    expect(C.useTasks.getState().taskVariant).toBeNull()
  })
  it('el mismo nivel elegido por la persona sí se conserva', async () => {
    await send(pedido)
    messages.mockResolvedValue({ data: [saved('m1')] })
    await A.openTask('s1')
    expect(C.currentTasksVariant()).toBe('low')
    await send('gracias, ahora ordena la carpeta')
    expect(last()).toMatchObject({ variant: 'low' })
  })
  it('el evento del motor que repite ese nivel tampoco lo vuelve una elección', async () => {
    C.useTasks.setState({ taskVariant: null })
    await send(pedido)
    S.setState((s) => ({ messages: { ...s.messages, s1: [saved('m1')] } }))
    apply({ sessionID: 's1', anterior: next, nuevo: { ...old, variant: 'low' }, motivo: 'La persona lo pidió' })
    expect(C.currentTasksModel()).toEqual(old)
    expect(C.currentTasksVariant()).toBeUndefined()
  })
})
