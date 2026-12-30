// @vitest-environment jsdom
/**
 * F8-B547: permitir otra carpeta reinicia el motor aislado y la tarea continúa sola. Mientras tanto la conexión no tiene tarea activa y se
 * pinta el inicio: «Detener» debe seguir a la vista y evitar el reenvío. La vista, los almacenes y la reconexión son reales; el motor y main, no.
 */
import { act, createElement } from 'react'
import { FULL_ACCESS_NOT_GRANTED } from '@shared/ipc-tasks'
import { REMOTE_SURFACE } from '@shared/platform-caps'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { click, mount, typeInto, type Mounted } from '../../../../../test/dom-render'
import { makeSession, permAsked, statusIdle } from '../../../../../test/fixtures/events'
import { pickedElement } from '../../../../../test/fixtures/element'

type Call = Record<string, unknown>
const bus = vi.hoisted(() => ({ engine: (_url: string): unknown => null }))
vi.mock('@opencode-ai/sdk/v2/client', async (original) => ({
  ...(await original<object>()),
  createOpencodeClient: ({ baseUrl }: { baseUrl: string }) => bus.engine(baseUrl)
}))
vi.mock('../../../lib/opencode', async (original) => ({ ...(await original<object>()), startEventStream: () => () => undefined }))
vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
vi.mock('../../../lib/ai-gate', async (original) => ({
  ...(await original<object>()),
  currentAiGate: (model: unknown) => ({ effective: model, gate: { blocked: false } }),
  useAiGate: (model: unknown) => ({ effective: model, gate: { blocked: false }, avail: 'available' })
}))

/** `TasksWorkspace.reconexion.wsl.test.tsx` repite todos los casos con la conexión de Windows: la app ve `C:\\…` y el motor, `/win/c/…`. */
const WSL = 'vistaWsl' in globalThis
const PLATFORM = WSL ? 'win32' : 'darwin'
const DIR = WSL ? 'C:\\trabajo' : '/trabajo'
const THIRD = WSL ? 'C:\\tercera' : '/tercera'
const OTHER = WSL ? 'C:\\otra' : '/otra'
/** Una carpeta de prueba con el nombre que le da la app en cada sistema. */
const disk = (folder: string): string => (WSL ? folder.replace('/', 'C:\\') : folder)
/** La misma carpeta, como la nombra el motor. */
const seen = (folder: string): string => (WSL ? folder.replace('C:\\', '/win/c/') : folder)
const SEEN = seen(DIR)
const SANDBOX_READY = { backend: 'wsl', state: 'ready', setup: null }
/** Reabierta sin historial, la tarea sale con el modelo del modo, que es del proveedor `opencode-go`. */
const PROVIDERS = { providers: [{ id: 'opencode-go', models: {} }] }
/** Cada arranque real estrena dirección. Una repetida heredaría las paradas del caso anterior. */
let round = 0
const connection = (name: string, folder = DIR) => ({
  folder,
  directory: seen(folder),
  pathMap: WSL ? { kind: 'wsl', mounts: [{ win: folder, linux: seen(folder) }] } : { kind: 'identity' },
  baseUrl: `http://${name}/${round}`,
  authorization: 'a',
  fullAccess: false,
  sandboxed: false
})

// El puente se instala antes de cargar los módulos. Se cargan una vez y cada caso parte del estado inicial de los almacenes.
const listeners = new Map<string, Set<(payload: unknown) => void>>()
const invoke = async (name: string, payload?: Call) => {
  calls.push([name, payload])
  const answer = ipc[name]
  return { ok: true, data: (await (typeof answer === 'function' ? answer(payload) : answer)) ?? null }
}
const on = (name: string, listener: (payload: unknown) => void) => {
  const set = listeners.get(name) ?? new Set()
  listeners.set(name, set.add(listener))
  return () => set.delete(listener)
}
let calls: Array<[string, Call | undefined]> = []
/** Respuestas de main. Una promesa pendiente retiene ese paso. */
let ipc: Record<string, unknown> = {}
;(window as unknown as { api: unknown }).api = {
  platform: PLATFORM,
  ...(WSL ? { capsFlags: { tasksWin: true } } : {}),
  invoke,
  on,
  tasks: { invoke, on }
}
const { setLang, t } = await import('@shared/i18n')
setLang('es')
const { UI_LABELS } = await import('@shared/labels')
const S = await import('../../../stores/sessions')
const C = await import('./store')
const A = await import('./actions')
const { useSettings } = await import('../../../stores/settings')
const { permissionCycle, stopTaskApprovals } = await import('./permission-cycle')
const U = await import('./unified-state')
const { TasksWorkspace } = await import('./TasksWorkspace')
const sidebarModule = await import('./SidebarSections')
const { FolderGroups } = await import('./FolderGroups')
const { FolderMenu } = await import('./FolderMenu')
const { openTasksTarget } = await import('../../../app/tasks-runtime')
const access = await import('../../code/impl/folder-access')
const { useUi } = await import('../../../stores/ui')
let view: Mounted
/** Envíos y paradas que recibió cada motor, en orden. */
let engineLog: string[]
let prompts: Call[]
let onPrompt: Promise<unknown> | null
let onProviders: unknown
/** Respuesta del motor al cierre de un permiso, y la de su parada. */
let onReply: () => unknown
let onAbort: (() => Promise<unknown>) | null
/** Respuesta del motor a la lectura del último turno de `s`. */
let onTurnRead: (() => Promise<unknown>) | null
let releaseRead: (() => void) | null = null
/** Lo que guarda el motor de la tarea `s`. */
let history: Array<ReturnType<typeof entry>>

const flush = (): Promise<void> => act(async () => void (await new Promise((r) => setTimeout(r, 0))))
const until = async (check: () => void): Promise<void> => {
  await vi.waitFor(async () => {
    await flush()
    check()
  })
}
const entry = (id: string, parentID?: string) => ({
  info: { id, sessionID: 's', role: parentID ? 'assistant' : 'user', ...(parentID ? { parentID } : {}), time: { created: 1 } },
  parts: []
})
const channel = (name: string) => calls.filter(([c]) => c === name)
const stopButton = () => view.host.querySelector<HTMLButtonElement>('button[aria-label="Detener"]')
const sendButton = () => view.host.querySelector<HTMLButtonElement>('button[aria-label="Enviar"]')
const box = () => view.host.querySelector<HTMLTextAreaElement>('textarea[data-kb-composer]')
const button = (text: string) => view.qa<HTMLButtonElement>('button').find((b) => b.textContent?.trim() === text) ?? null
const emit = (name: string, payload: unknown): void => act(() => listeners.get(name)?.forEach((l) => l(payload)))

function engine(baseUrl: string) {
  const name = new URL(baseUrl).hostname
  return {
    session: {
      promptAsync: async (call: Call) => {
        engineLog.push(`envío ${call.sessionID} ${name}`)
        prompts.push(call)
        return (await onPrompt) ?? { data: {} }
      },
      abort: async ({ sessionID }: { sessionID: string }) => {
        engineLog.push(`parada ${sessionID} ${name}`)
        return (await onAbort?.()) ?? { data: true }
      },
      list: async () => ({ data: [makeSession('s', SEEN, { title: 'Informe' }), makeSession('otra', SEEN, { title: 'Otra tarea' })] }),
      status: async () => ({ data: {} }),
      messages: async ({ sessionID, limit }: { sessionID: string; limit?: number }) => {
        if (sessionID === 's' && onTurnRead) return onTurnRead()
        return { data: sessionID === 's' ? history.slice(limit ? -limit : 0) : [] }
      },
      message: async ({ messageID }: { messageID: string }) => ({ data: history.find((m) => m.info.id === messageID) }),
      get: async ({ sessionID }: { sessionID: string }) => ({ data: makeSession(sessionID, SEEN) }),
      todo: async () => ({ data: [] }),
      create: async () => ({ data: makeSession('nueva', SEEN) })
    },
    permission: { list: async () => ({ data: [] }), reply: async () => onReply() },
    question: { list: async () => ({ data: [] }) },
    config: {
      providers: async () => {
        engineLog.push(`proveedores ${name}`)
        return { data: await onProviders }
      }
    },
    provider: { list: async () => ({ data: { all: [], connected: [] } }) },
    app: { agents: async () => ({ data: [] }) },
    mcp: { status: async () => ({ data: {} }) }
  }
}

beforeEach(async () => {
  localStorage.clear()
  round++
  S.useSessions.setState(S.useSessions.getInitialState(), true)
  C.useTasks.setState(C.useTasks.getInitialState(), true)
  U.useUnified.setState(U.useUnified.getInitialState(), true)
  engineLog = []
  prompts = []
  calls = []
  onPrompt = null
  onTurnRead = null
  onReply = () => ({ data: true })
  onAbort = null
  history = []
  onProviders = PROVIDERS
  bus.engine = engine
  ipc = {
    'tasks:folders:check': { ok: true, normalized: OTHER },
    'tasks:folders:link': { linked: [], trusted: [], restarted: true },
    'tasks:start': connection('t2'),
    'tasks:restore:create': { status: 'ok' },
    'tasks:restore:list': [],
    'tasks:listFolders': [{ path: DIR, approvedAt: 1 }],
    'tasks:learn:get': { usuario: [], proyecto: [] },
    'tasks:learn:pending:list': { items: [] },
    'routines:list': [],
    'computer:stop': { stopped: true },
    'computer:stopSession': { stopped: false },
    // En Windows, las tareas aisladas esperan a que el entorno esté listo.
    ...(WSL ? { 'tasks:sandbox:setup': SANDBOX_READY, 'tasks:sandbox:status': SANDBOX_READY } : {})
  }
  const conn = connection('t1')
  view = mount(createElement(TasksWorkspace))
  await flush()
  act(() => {
    S.useSessions.getState().upsertSession(makeSession('s', SEEN, { title: 'Informe' }), conn.baseUrl)
    S.useSessions.getState().upsertSession(makeSession('otra', SEEN, { title: 'Otra tarea' }), conn.baseUrl)
    S.useSessions.setState({ status: { s: 'busy' }, messages: { s: [] }, loaded: { s: true } })
    C.useTasks.setState({
      client: engine(conn.baseUrl) as never,
      conn: conn as never,
      folder: DIR,
      folders: [{ path: DIR } as never],
      phase: 'ready',
      activeTaskId: 's',
      taskModels: { s: { model: { providerID: 'p', modelID: 'm' }, variant: null } as never },
      taskModel: { providerID: 'p', modelID: 'm' },
      error: null
    })
  })
  act(() =>
    C.handleEvent(
      permAsked({ id: 'carpeta', sessionID: 's', permission: 'external_directory', patterns: [`${seen(OTHER)}/*`] }, SEEN).event,
      SEEN
    )
  )
  await until(() => expect(button('Permitir')).toBeTruthy())
  calls = []
})
afterEach(async () => {
  // Una lectura que el caso dejó sin contestar no debe retener nada en el siguiente.
  releaseRead?.()
  releaseRead = null
  await flush()
  view.unmount()
})

/** La persona permite la carpeta y el paso `name` de main queda retenido hasta soltarlo. */
async function allowAndHold(name: string, answer: unknown = ipc[name]): Promise<() => Promise<void>> {
  const hold = Promise.withResolvers<unknown>()
  ipc[name] = hold.promise
  click(button('Permitir'))
  await until(() => expect(channel(name)).toHaveLength(1))
  return async () => {
    hold.resolve(typeof answer === 'function' ? answer() : answer)
    await flush()
  }
}
const settled = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await flush()
}

it('sin detener, la tarea continúa una sola vez y Detener no se pierde en ningún paso', async () => {
  const link = await allowAndHold('tasks:folders:link')
  // El agente cierra el turno rechazado antes de que main termine de vincular.
  act(() => C.handleEvent(statusIdle('s', SEEN).event, SEEN))
  expect(stopButton()?.disabled).toBe(false)
  const start = Promise.withResolvers<unknown>()
  const restore = Promise.withResolvers<unknown>()
  const accepted = Promise.withResolvers<unknown>()
  ipc['tasks:start'] = start.promise
  ipc['tasks:restore:create'] = restore.promise
  onPrompt = accepted.promise
  await link()
  await until(() => expect(C.useTasks.getState()).toMatchObject({ phase: 'starting', activeTaskId: null }))
  expect(view.host.querySelector('h1')).toBeTruthy()
  expect(stopButton()?.disabled).toBe(false)
  expect(sendButton()).toBeNull()
  start.resolve(connection('t2'))
  await until(() => expect(channel('tasks:restore:create')).toHaveLength(1))
  expect(C.useTasks.getState()).toMatchObject({ activeTaskId: 's', sending: true })
  expect(stopButton()?.disabled).toBe(false)
  restore.resolve({ status: 'ok' })
  await until(() => expect(prompts).toHaveLength(1))
  expect(stopButton()?.disabled).toBe(false)
  accepted.resolve(null)
  await settled()
  expect(engineLog).toEqual(['envío s t2'])
  expect(S.useSessions.getState().status.s).toBe('busy')
  expect(stopButton()?.disabled).toBe(false)
  act(() => C.handleEvent(statusIdle('s', SEEN).event, SEEN))
  expect(stopButton()).toBeNull()
  expect(sendButton()).toBeTruthy()
})

it.each([false, true])('Detener desde el inicio cancela el reenvío (modo unificado: %s)', async (on) => {
  act(() => U.useUnified.setState({ on, loaded: true }))
  const start = await allowAndHold('tasks:start')
  await until(() => expect(C.useTasks.getState().activeTaskId).toBeNull())
  click(stopButton())
  await flush()
  expect(stopButton()).toBeNull()
  await start()
  await settled()
  expect(engineLog).toEqual([])
  expect(C.useTasks.getState()).toMatchObject({ phase: 'ready', folderResume: null, error: null })
  // Es la parada de esta tarea: la global solo la decide main si esa sesión tenía el control.
  expect(channel('computer:stop')).toEqual([])
  expect(channel('computer:stopSession')).toEqual(on ? [['computer:stopSession', { sessionId: 's' }]] : [])
  expect(sendButton()).toBeTruthy()
})

it('Detener mientras main vincula la carpeta no reenvía y deja la app conectada al motor nuevo', async () => {
  const link = await allowAndHold('tasks:folders:link')
  act(() => C.handleEvent(statusIdle('s', SEEN).event, SEEN))
  click(stopButton())
  await link()
  await settled()
  expect(engineLog).toEqual(['parada s t1'])
  expect(C.useTasks.getState()).toMatchObject({ phase: 'ready', conn: { baseUrl: `http://t2/${round}` }, folderResume: null })
})

it('Detener mientras se prepara el reenvío lo descarta', async () => {
  const restore = await allowAndHold('tasks:restore:create')
  click(stopButton())
  await restore()
  await settled()
  expect(engineLog).toEqual(['parada s t2'])
  expect(C.useTasks.getState()).toMatchObject({ activeTaskId: 's', sending: false, draft: '' })
})

it('Detener con el reenvío en camino vuelve a parar la tarea al aceptarse', async () => {
  const accepted = Promise.withResolvers<unknown>()
  onPrompt = accepted.promise
  click(button('Permitir'))
  await until(() => expect(prompts).toHaveLength(1))
  click(stopButton())
  await flush()
  accepted.resolve(null)
  await settled()
  expect(engineLog).toEqual(['envío s t2', 'parada s t2', 'parada s t2'])
})

it.each(['tasks:folders:link', 'tasks:start', 'tasks:restore:create'])('la parada global durante %s cancela el reenvío', async (step) => {
  const go = await allowAndHold(step)
  emit('computer:killState', { stopped: true, stoppedAt: Date.now(), shortcutRegistered: true })
  await go()
  await settled()
  expect(prompts).toEqual([])
  expect(C.useTasks.getState()).toMatchObject({ phase: 'ready', conn: { baseUrl: `http://t2/${round}` } })
})

it('Nueva tarea durante la reconexión no enseña el Detener de la anterior ni vuelve a ella', async () => {
  act(() => C.useTasks.setState({ draft: 'mi borrador' }))
  const start = await allowAndHold('tasks:start')
  act(() => A.newTask())
  expect(stopButton()).toBeNull()
  await start()
  await settled()
  expect(prompts).toEqual([])
  expect(C.useTasks.getState()).toMatchObject({ activeTaskId: null, draft: 'mi borrador' })
  typeInto(box(), 'otro pedido')
  expect(sendButton()?.disabled).toBe(false)
})

it('abrir otra tarea no enseña ni hereda la parada de la que se reanudaba', async () => {
  const start = await allowAndHold('tasks:start')
  await act(() => A.openTask('otra'))
  expect(stopButton()).toBeNull()
  await start()
  await settled()
  expect(engineLog).toEqual([])
  expect(C.useTasks.getState().activeTaskId).toBe('otra')
})

it.each([
  ['sin detener, continúa', false, false],
  ['Detener la cancela sin error', true, false],
  ['Detener la cancela sin error en el modo unificado', true, true]
])('volver a abrir la misma tarea durante la reconexión conserva la continuación y su Detener: %s', async (_name, stop, on) => {
  const rejected: unknown[] = []
  const listen = (err: unknown): void => void rejected.push(err)
  process.on('unhandledRejection', listen)
  try {
    act(() => U.useUnified.setState({ on, loaded: true }))
    const start = await allowAndHold('tasks:start')
    await act(() => A.openTask('s'))
    expect(C.useTasks.getState()).toMatchObject({ activeTaskId: 's', client: null })
    expect(stopButton()?.disabled).toBe(false)
    if (stop) {
      click(stopButton())
      await settled()
      expect(stopButton()).toBeNull()
    }
    await start()
    await settled()
    expect(rejected).toEqual([])
    expect(engineLog).toEqual(stop ? [] : ['envío s t2'])
    expect(C.useTasks.getState()).toMatchObject({ phase: 'ready', error: null })
  } finally {
    process.off('unhandledRejection', listen)
  }
})

it.each([true, false])(
  'la continuación automática no se lleva lo que la persona tenía sin enviar (con reinicio: %s)',
  async (restarted) => {
    const file = { name: 'notas.txt', path: '/trabajo/notas.txt', relPath: 'notas.txt' }
    ipc['tasks:folders:link'] = { linked: [], trusted: [], restarted }
    act(() => C.useTasks.setState({ draft: 'mi borrador', attachments: [file as never] }))
    act(() => C.handleEvent(statusIdle('s', SEEN).event, SEEN))
    click(button('Permitir'))
    await until(() => expect(prompts).toHaveLength(1))
    await settled()
    expect(JSON.stringify(prompts[0].parts)).not.toMatch(/mi borrador|notas\.txt/)
    expect(C.useTasks.getState()).toMatchObject({ draft: 'mi borrador', attachments: [file], sending: false })
  }
)

it('si el motor rechaza la continuación se ve el error y el borrador sigue igual', async () => {
  onPrompt = Promise.resolve({ error: { name: 'UnknownError', data: { message: 'no la acepto' } } })
  act(() => C.useTasks.setState({ draft: 'mi borrador' }))
  click(button('Permitir'))
  await until(() => expect(view.host.textContent).toContain('no la acepto'))
  await settled()
  expect(prompts).toHaveLength(1)
  expect(stopButton()).toBeNull()
  expect(C.useTasks.getState()).toMatchObject({ draft: 'mi borrador', sending: false, folderResume: null })
})

it.each([false, true])('mientras el motor aislado contesta qué proveedores tiene, Detener evita el reenvío (pulsado: %s)', async (stop) => {
  const providers = Promise.withResolvers<unknown>()
  ipc['tasks:start'] = { ...connection('t2'), sandboxed: true }
  onProviders = providers.promise
  click(button('Permitir'))
  await until(() => expect(C.useTasks.getState()).toMatchObject({ activeTaskId: 's', sending: true }))
  await until(() => expect(engineLog).toContain('proveedores t2'))
  expect(stopButton()?.disabled).toBe(false)
  if (stop) click(stopButton())
  await flush()
  providers.resolve(PROVIDERS)
  await settled()
  expect(engineLog.filter((l) => !l.startsWith('proveedores'))).toEqual([stop ? 'parada s t2' : 'envío s t2'])
  expect(channel('tasks:restore:create')).toHaveLength(stop ? 0 : 1)
  expect(C.useTasks.getState()).toMatchObject({ sending: false, error: null })
})

it.each([
  ['contesta', false],
  ['falla', true]
])('dos reinicios de la misma carpeta: si el primero %s después del segundo, no lo reemplaza ni reenvía', async (_name, fails) => {
  const release = await allowAndHold('tasks:start', fails ? () => Promise.reject(new Error('ya no vale')) : connection('t2'))
  ipc['tasks:start'] = connection('t3')
  await act(() => C.connectFolder(DIR, false))
  const latest = C.useTasks.getState()
  expect(latest).toMatchObject({ phase: 'ready', conn: { baseUrl: `http://t3/${round}` } })
  await release()
  await settled()
  expect(C.useTasks.getState()).toMatchObject({ phase: 'ready', error: null })
  expect(C.useTasks.getState().client).toBe(latest.client)
  expect(C.useTasks.getState().conn).toBe(latest.conn)
  expect(prompts).toEqual([])
})

it('cambiar de carpeta durante la reconexión retira Detener y no reenvía a la carpeta nueva', async () => {
  const start = await allowAndHold('tasks:start')
  ipc['tasks:start'] = connection('t3', THIRD)
  await act(() => C.connectFolder(THIRD, false))
  expect(stopButton()).toBeNull()
  await start()
  await settled()
  expect(engineLog).toEqual([])
  expect(C.useTasks.getState()).toMatchObject({ folder: THIRD, activeTaskId: null })
})

it('Detener otra tarea abierta no cancela la continuación de la que se está vinculando', async () => {
  const req = C.useTasks.getState().permissions.carpeta
  const link = Promise.withResolvers<unknown>()
  ipc['tasks:folders:link'] = link.promise
  // La tarjeta también se puede contestar desde fuera de su conversación.
  act(() => {
    C.useTasks.setState({ activeTaskId: 'otra' })
    S.useSessions.setState({ status: {} })
  })
  void A.answerFolderRequest(req, { kind: 'allow', path: OTHER, mode: 'ro', trust: false })
  await until(() => expect(channel('tasks:folders:link')).toHaveLength(1))
  expect(stopButton()).toBeNull()
  act(() => S.useSessions.setState({ status: { otra: 'busy' } }))
  click(stopButton())
  link.resolve({ linked: [], trusted: [], restarted: true })
  await settled()
  expect(engineLog).toEqual(['parada otra t1', 'envío s t2'])
})

it('si el motor no vuelve a arrancar, se ve el error y no queda un Detener sin efecto', async () => {
  ipc['tasks:start'] = () => Promise.reject(new Error('no arranca'))
  click(button('Permitir'))
  await until(() => expect(C.useTasks.getState().phase).toBe('error'))
  await settled()
  expect(stopButton()).toBeNull()
  expect(view.host.textContent).toContain('no arranca')
  expect(engineLog).toEqual([])
})

it('en el celular el inicio también enseña Detener mientras la tarea está por continuar', async () => {
  const { api } = window as unknown as { api: { platform: string } }
  api.platform = REMOTE_SURFACE
  try {
    act(() => C.useTasks.setState({ folderResume: { taskId: 's' }, activeTaskId: null, client: null, conn: null, phase: 'starting' }))
    expect(stopButton()?.disabled).toBe(false)
    expect(sendButton()).toBeNull()
    click(stopButton())
    await flush()
    expect(stopButton()).toBeNull()
    expect(C.useTasks.getState().folderResume).toBeNull()
  } finally {
    api.platform = PLATFORM
  }
})

it('una conexión corriente sin nada pendiente no enseña Detener', async () => {
  const start = Promise.withResolvers<unknown>()
  ipc['tasks:start'] = start.promise
  act(() => void C.connectFolder(DIR, false))
  await flush()
  expect(C.useTasks.getState().phase).toBe('starting')
  expect(stopButton()).toBeNull()
  start.resolve(connection('t2'))
  await settled()
  expect(stopButton()).toBeNull()
})

/** Cambiar los respaldos durante el arranque deja la conexión pendiente de renovarse: el envío estrena otro cliente. */
let fallbacks = 0
const changeFallback = (): void =>
  act(() =>
    useSettings.setState((s) => ({
      settings: { ...s.settings, modelFallback: { enabled: true, models: [`p/respaldo-${++fallbacks}`], otherProvider: false } } as never
    }))
  )

it.each([
  ['proveedores', true],
  ['punto de restauración', true],
  ['punto de restauración', false]
])('si el envío estrena cliente, Detener durante %s también lo cancela (pulsado: %s)', async (step, stop) => {
  const wait = Promise.withResolvers<unknown>()
  const first = await allowAndHold('tasks:start', { ...connection('t2'), sandboxed: true })
  changeFallback()
  ipc['tasks:start'] = { ...connection('t3'), sandboxed: true }
  if (step === 'proveedores') onProviders = wait.promise
  else ipc['tasks:restore:create'] = wait.promise
  await first()
  await until(() => {
    if (step === 'proveedores') expect(engineLog).toContain('proveedores t3')
    else expect(channel('tasks:restore:create')).toHaveLength(1)
  })
  expect(C.useTasks.getState()).toMatchObject({ activeTaskId: 's', sending: true, conn: { baseUrl: `http://t3/${round}` } })
  expect(stopButton()?.disabled).toBe(false)
  if (stop) click(stopButton())
  await flush()
  wait.resolve(step === 'proveedores' ? PROVIDERS : { status: 'ok' })
  await settled()
  expect(engineLog.filter((l) => !l.startsWith('proveedores'))).toEqual([stop ? 'parada s t3' : 'envío s t3'])
  expect(C.useTasks.getState()).toMatchObject({ sending: false, folderResume: null, error: null })
})

it.each([
  ['un acuse', { data: {} }],
  ['un rechazo', { error: { name: 'UnknownError', data: { message: 'llegó tarde' } } }]
])('%s tardío del envío detenido no toca el turno que otra superficie empezó después', async (_name, answer) => {
  const ack = Promise.withResolvers<unknown>()
  onPrompt = ack.promise
  ipc['turns:start'] = 'msg_a'
  ipc['turns:stop'] = true
  ipc['turns:check'] = (p: Call) => p.messageID === 'msg_b'
  click(button('Permitir'))
  await until(() => expect(prompts).toHaveLength(1))
  expect(prompts[0].messageID).toBe('msg_a')
  click(stopButton())
  await flush()
  // B entra desde el celular: el motor ya trabaja en él y pide un permiso.
  history = [entry('msg_a'), entry('msg_b'), entry('msg_b1', 'msg_b')]
  act(() => S.useSessions.getState().setStatus('s', 'busy'))
  const ask = permAsked({ id: 'permiso-b', sessionID: 's', tool: { messageID: 'msg_b1', callID: 'c' } }, SEEN)
  act(() => C.handleEvent(ask.event, SEEN))
  await until(() => expect(C.useTasks.getState().permissions['permiso-b']).toBeTruthy())
  const stops = channel('turns:stop').length
  ack.resolve(answer)
  await settled()
  expect(engineLog).toEqual(['envío s t2', 'parada s t2'])
  expect(channel('turns:stop')).toHaveLength(stops)
  expect(C.useTasks.getState().permissions['permiso-b']).toBeTruthy()
  expect(S.useSessions.getState().status.s).toBe('busy')
  expect(S.useSessions.getState().errors.s ?? null).toBeNull()
})

it('un acuse tardío sin otro turno repite la parada', async () => {
  const ack = Promise.withResolvers<unknown>()
  onPrompt = ack.promise
  ipc['turns:start'] = 'msg_a'
  click(button('Permitir'))
  await until(() => expect(prompts).toHaveLength(1))
  click(stopButton())
  await flush()
  history = [entry('msg_a'), entry('msg_a1', 'msg_a')]
  ack.resolve({ data: {} })
  await settled()
  expect(engineLog).toEqual(['envío s t2', 'parada s t2', 'parada s t2'])
})

it.each([
  ['otra tarea', () => A.openTask('otra'), 'otra'],
  ['Nueva tarea', async () => A.newTask(), null]
])('pasar a %s mientras se guarda el punto de restauración descarta la continuación', async (_name, go, active) => {
  act(() => C.useTasks.setState({ draft: 'mi borrador' }))
  const restore = await allowAndHold('tasks:restore:create')
  await act(go)
  await restore()
  await settled()
  expect(prompts).toEqual([])
  expect(channel('turns:start')).toEqual([])
  expect(C.useTasks.getState()).toMatchObject({ activeTaskId: active, draft: 'mi borrador', sending: false, error: null })
  expect(S.useSessions.getState().status.s ?? 'idle').toBe('idle')
})

const LATE = { error: { name: 'UnknownError', data: { message: 'llegó tarde' } } }

/** Envío A detenido desde aquí, con su respuesta y la lectura del último turno en manos de la prueba. */
async function stopInFlight(turnID: string | null) {
  const ack = Promise.withResolvers<unknown>()
  onPrompt = ack.promise
  ipc['turns:start'] = turnID
  ipc['turns:stop'] = true
  ipc['turns:check'] = (p: Call) => p.messageID === 'msg_b'
  click(button('Permitir'))
  await until(() => expect(prompts).toHaveLength(1))
  click(stopButton())
  await flush()
  history = [entry('msg_a')]
  const read = Promise.withResolvers<unknown>()
  const reads = vi.fn(() => read.promise)
  onTurnRead = reads
  releaseRead = () => read.resolve({ data: [] })
  return { ack, read, reads }
}
/** B entra desde el celular y main da por buena su solicitud de permiso. */
async function laterTurnAsks(): Promise<void> {
  history = [entry('msg_a'), entry('msg_b'), entry('msg_b1', 'msg_b')]
  act(() => S.useSessions.getState().setStatus('s', 'busy'))
  const ask = permAsked({ id: 'permiso-b', sessionID: 's', tool: { messageID: 'msg_b1', callID: 'c' } }, SEEN)
  act(() => C.handleEvent(ask.event, SEEN))
  await until(() => expect(C.useTasks.getState().permissions['permiso-b']).toBeTruthy())
}
const finished = (): Promise<void> =>
  vi.waitFor(
    async () => {
      await flush()
      expect(C.useTasks.getState().sending).toBe(false)
    },
    { timeout: 4000 }
  )

describe.each([
  ['acuse', { data: {} }],
  ['rechazo', LATE]
])('el %s de un envío detenido tarda y hay que saber qué turno corre', (kind, answer) => {
  const untouched = (stops: number): void => {
    expect(engineLog).toEqual(['envío s t2', 'parada s t2'])
    expect(channel('turns:stop')).toHaveLength(stops)
    expect(C.useTasks.getState().permissions['permiso-b']).toBeTruthy()
    expect(S.useSessions.getState().status.s).toBe('busy')
    expect(S.useSessions.getState().errors.s ?? null).toBeNull()
  }
  const stoppedAgain = (): void => {
    if (kind === 'acuse') expect(engineLog).toEqual(['envío s t2', 'parada s t2', 'parada s t2'])
    else {
      expect(S.useSessions.getState().status.s).toBe('idle')
      expect(JSON.stringify(S.useSessions.getState().errors.s)).toContain('llegó tarde')
    }
  }

  it.each(['devuelve todavía A', 'falla', 'no contesta e ignora la señal'])(
    'la lectura %s: el permiso validado de B basta para no tocarlo',
    async (how) => {
      const { ack, read, reads } = await stopInFlight('msg_a')
      ack.resolve(answer)
      await until(() => expect(reads).toHaveBeenCalled())
      await laterTurnAsks()
      const stops = channel('turns:stop').length
      if (how === 'devuelve todavía A') read.resolve({ data: [entry('msg_a')] })
      if (how === 'falla') read.reject(new Error('sin red'))
      await finished()
      await settled()
      untouched(stops)
      expect(reads).toHaveBeenCalledTimes(1)
    }
  )

  it('los eventos de B que llegan durante la lectura también cuentan', async () => {
    const { ack, read, reads } = await stopInFlight('msg_a')
    ack.resolve(answer)
    await until(() => expect(reads).toHaveBeenCalled())
    act(() => {
      S.useSessions.getState().setStatus('s', 'busy')
      S.useSessions.setState({ messages: { s: [entry('msg_a'), entry('msg_b')] as never } })
    })
    read.resolve({ data: [entry('msg_a')] })
    await finished()
    await settled()
    expect(engineLog).toEqual(['envío s t2', 'parada s t2'])
    expect(S.useSessions.getState().status.s).toBe('busy')
  })

  it('A salió sin id: el permiso validado de B también basta', async () => {
    const { ack } = await stopInFlight(null)
    await laterTurnAsks()
    const stops = channel('turns:stop').length
    ack.resolve(answer)
    await finished()
    await settled()
    untouched(stops)
  })

  it.each([
    ['devuelve A', 'msg_a'],
    ['no contesta e ignora la señal', 'msg_a'],
    ['no hace falta porque A salió sin id', null]
  ])('sin B, la lectura %s: Detener se mantiene, con una lectura y 1,5 s como mucho', async (how, turnID) => {
    const { ack, read, reads } = await stopInFlight(turnID)
    act(() => S.useSessions.getState().setStatus('s', 'busy'))
    if (how === 'devuelve A') read.resolve({ data: [entry('msg_a')] })
    const from = performance.now()
    ack.resolve(answer)
    await finished()
    const took = performance.now() - from
    await settled()
    stoppedAgain()
    expect(reads).toHaveBeenCalledTimes(turnID ? 1 : 0)
    expect(took).toBeLessThan(2400)
  })
})

it('un permiso acreditado de otra tarea no protege a esta: la parada se repite', async () => {
  const { ack } = await stopInFlight(null)
  act(() => stopTaskApprovals(C.useTasks.getState().client!, new Set(['otra'])))
  const asked = entry('msg_o1', 'msg_b')
  history = [{ ...asked, info: { ...asked.info, sessionID: 'otra' } }]
  const ask = permAsked({ id: 'permiso-otra', sessionID: 'otra', tool: { messageID: 'msg_o1', callID: 'c' } }, SEEN)
  act(() => C.handleEvent(ask.event, SEEN))
  await until(() => expect(C.useTasks.getState().permissions['permiso-otra']).toBeTruthy())
  ack.resolve({ data: {} })
  await finished()
  await settled()
  expect(engineLog).toEqual(['envío s t2', 'parada s t2', 'parada s t2'])
  expect(C.useTasks.getState().permissions['permiso-otra']).toBeTruthy()
})

it('si B también se detiene aquí, su permiso deja de contar y la parada se repite', async () => {
  const { ack } = await stopInFlight(null)
  await laterTurnAsks()
  await act(() => A.abortTask())
  expect(C.useTasks.getState().permissions['permiso-b']).toBeUndefined()
  ack.resolve({ data: {} })
  await finished()
  await settled()
  expect(engineLog).toEqual(['envío s t2', 'parada s t2', 'parada s t2', 'parada s t2'])
})

it.each([
  ['otra tarea', async () => A.openTask('otra')],
  ['Nueva tarea', async () => A.newTask()],
  ['otra tarea y volver', async () => A.openTask('otra').then(() => A.openTask('s'))]
])('pasar a %s mientras se comprueba la carpeta descarta la continuación', async (_name, go) => {
  act(() => C.useTasks.setState({ draft: 'mi borrador' }))
  const step = await allowAndHold('tasks:folders:check')
  await act(go)
  await step()
  await settled()
  expect(prompts).toEqual([])
  expect(channel('turns:start')).toEqual([])
  // La carpeta se permitió igualmente: solo se pierde la continuación.
  expect(channel('tasks:folders:link')).toHaveLength(1)
  expect(C.useTasks.getState()).toMatchObject({ phase: 'ready', draft: 'mi borrador', folderResume: null, error: null })
})

it('volver a la tarea antes de que termine el punto de restauración no recupera la continuación descartada', async () => {
  const restore = await allowAndHold('tasks:restore:create')
  await act(() => A.openTask('otra').then(() => A.openTask('s')))
  await restore()
  await settled()
  expect(prompts).toEqual([])
  expect(channel('turns:start')).toEqual([])
})

const FILE = { name: 'notas.txt', path: '/trabajo/notas.txt', relPath: 'notas.txt' }
/** Lo que la persona tiene en la caja sin haber pulsado Enviar. */
function unsent(draft = 'mi borrador') {
  act(() => {
    C.useTasks.setState({ draft, attachments: [FILE as never] })
    A.addPickedElement(pickedElement())
  })
  const { attachments, elements } = C.useTasks.getState()
  expect(elements).toHaveLength(1)
  return { draft, attachments, elements }
}
/** La tarea en reposo y sin la tarjeta de carpeta. */
const resting = (over: Record<string, unknown> = {}): void =>
  act(() => {
    S.useSessions.setState({ status: {} })
    C.useTasks.setState({ permissions: {}, ...over } as never)
  })

if (WSL) {
  describe('Inicio de Overdrive en Windows sin WSL', () => {
    const api = (window as unknown as { api: { capsFlags: { tasksWin: boolean; computerWin?: boolean } } }).api
    const flags = api.capsFlags
    const missing = { ...SANDBOX_READY, state: 'needsWsl' }
    const native = () => ({ ...connection('nativo'), fullAccess: true, directory: DIR, pathMap: { kind: 'identity' } })

    beforeEach(async () => {
      api.capsFlags = { tasksWin: true, computerWin: true }
      ipc['tasks:sandbox:setup'] = missing
      resting({ activeTaskId: null, draft: 'prueba', conn: { ...connection('aislado'), sandboxed: true } })
      await until(() => expect(view.q('[data-kind="needsWsl"]')).toBeTruthy())
    })
    afterEach(() => {
      api.capsFlags = flags
    })

    it('solo habilita el primer envío al consentir y recibir la conexión nativa de esa carpeta', async () => {
      resting({ folder: null, folders: [], conn: null, client: null, phase: 'idle' })
      const info = { workspace: DIR, home: DIR, disabled: false, consentAt: null }
      ipc['tasks:fullAccess:state'] = info
      ipc['tasks:fullAccess:consent'] = () => (ipc['tasks:fullAccess:state'] = { ...info, consentAt: 1 })
      const start = Promise.withResolvers<unknown>()
      ipc['tasks:start'] = start.promise
      expect(box()?.disabled).toBe(true)
      await act(() => A.selectTaskApproval('bypass'))
      expect(sendButton()?.disabled).toBe(true)
      expect(channel('tasks:start')).toHaveLength(0)
      click(button(t('tasksComputer.full.allow')))
      await until(() => expect(channel('tasks:start')).toHaveLength(1))
      expect(channel('tasks:fullAccess:consent')).toHaveLength(1)
      expect(channel('tasks:start')[0][1]).toEqual({ folder: DIR, fullAccess: true })
      expect(box()?.disabled).toBe(true)
      expect(prompts).toHaveLength(0)
      start.resolve(native())
      await until(() => expect(box()?.disabled).toBe(false))
      typeInto(box(), 'pedido de prueba')
      click(sendButton())
      await until(() => expect(prompts).toHaveLength(1))
      expect(prompts[0]).toMatchObject({ directory: DIR, sessionID: 'nueva' })
      expect(channel('turns:start').map(([, p]) => p)).toEqual([{ sessionID: 'nueva', fullAccess: true }])
    })

    it('no permite enviar desde una preferencia, una conexión anterior o tras la parada global', () => {
      const ready = { ...C.useTasks.getState(), fullAccess: true, conn: native() }
      for (const patch of [
        { conn: null },
        { client: null },
        { folder: OTHER },
        { fullAccess: false },
        { conn: connection('aislado') },
        { conn: { ...native(), sandboxed: true } },
        { conn: { ...native(), directory: SEEN } },
        { conn: { ...native(), pathMap: connection('aislado').pathMap } },
        { phase: 'error' },
        { pendingFullAccess: DIR },
        { changingApproval: true },
        { controlStoppedAt: 1 },
        { fullAccessInfo: { disabled: true } },
        { policy: { disableWslTasks: true } },
        { policy: { disableFullAccess: true } }
      ]) {
        resting({ ...ready, ...patch })
        expect(sendButton()?.disabled).toBe(true)
      }
      expect(prompts).toHaveLength(0)
      expect(channel('tasks:start')).toHaveLength(0)
    })

    it('sin la capacidad de Control del PC no acepta ni una conexión nativa previa', () => {
      api.capsFlags = { tasksWin: true, computerWin: false }
      resting({ fullAccess: true, conn: native() })
      expect(box()?.disabled).toBe(true)
      expect(sendButton()?.disabled).toBe(true)
    })

    it('mantiene los bloqueos de política, integridad y preparación en curso', () => {
      resting({ fullAccess: true, conn: native() })
      for (const state of ['needsWsl', 'needsWsl2', 'needsVirtualization', 'needsSetup']) {
        emit('tasks:sandbox:progress', { ...missing, state })
        expect(sendButton()?.disabled).toBe(false)
      }
      for (const state of ['policyDisabled', 'unsupported', 'broken']) {
        emit('tasks:sandbox:progress', { ...missing, state })
        expect(sendButton()?.disabled).toBe(true)
      }
      emit('tasks:sandbox:progress', { ...missing, detail: 'org' })
      expect(sendButton()?.disabled).toBe(true)
      emit('tasks:sandbox:progress', { ...missing, setup: { running: true, phase: 'installing', pct: 20 } })
      expect(sendButton()?.disabled).toBe(true)
      emit('tasks:sandbox:progress', { ...missing, setup: { running: false, phase: 'verifying', pct: 0, error: 'bad-hash' } })
      expect(sendButton()?.disabled).toBe(true)
    })
  })
}

const askDelete = (): void => {
  resting({ deleteGrant: false })
  ipc['tasks:deleteGrant:set'] = true
  ipc['tasks:deleteGrant:get'] = true
  const ask = permAsked({ id: 'borrar', sessionID: 's', permission: 'bash', patterns: ['rm notas.txt'] }, SEEN)
  act(() => C.handleEvent(ask.event, SEEN))
}
const askNetwork = (): void => resting({ networkBlocked: { s: [{ host: 'ejemplo.test', port: 443, at: 1, resolved: 'once' }] } })
const CONTINUATIONS: Array<[string, () => void, () => string, RegExp]> = [
  ['permitir otra carpeta', () => undefined, () => 'Permitir', /Ya tienes acceso a/],
  ['permitir borrar', askDelete, () => t('tasksComputer.delete.enableRetry'), /./],
  ['permitir un sitio', askNetwork, () => t('tasksComputer.net.retry'), /ya tienes acceso a ejemplo\.test/],
  ['continuar una tarea interrumpida', () => resting({ interrupted: { s: true } }), () => t('tasks.interrupted.continue'), /./]
]

describe.each(CONTINUATIONS)('%s no envía ni vacía lo que hay en la caja', (name, prepare, label, message) => {
  const press = async (): Promise<void> => {
    prepare()
    await until(() => expect(button(label())).toBeTruthy())
    click(button(label()))
  }

  it('si el motor acepta la continuación', async () => {
    const mine = unsent()
    await press()
    await until(() => expect(prompts).toHaveLength(1))
    await settled()
    expect(prompts[0]).toMatchObject({ sessionID: 's', parts: [{ type: 'text', text: expect.stringMatching(message) }] })
    expect(prompts[0].parts).toHaveLength(1)
    expect(JSON.stringify(prompts[0].parts)).not.toMatch(/mi borrador|notas\.txt|data-testid/)
    expect(C.useTasks.getState()).toMatchObject({ ...mine, sending: false, error: null })
    // Es de la persona: al pulsar Enviar sale todo, una vez, y la caja queda vacía.
    act(() => S.useSessions.setState({ status: {} }))
    await flush()
    click(sendButton())
    await until(() => expect(prompts).toHaveLength(2))
    await settled()
    expect(JSON.stringify(prompts[1].parts)).toMatch(/mi borrador.*notas\.txt.*data-testid/s)
    expect(C.useTasks.getState()).toMatchObject({ draft: '', attachments: [], elements: [] })
  })

  it.each(['mi borrador', ''])('si el motor la rechaza se ve el error y no se cuela el texto de la app (borrador: «%s»)', async (draft) => {
    const rejected: unknown[] = []
    const listen = (err: unknown): void => void rejected.push(err)
    process.on('unhandledRejection', listen)
    try {
      const mine = unsent(draft)
      onPrompt = Promise.resolve({ error: { name: 'UnknownError', data: { message: 'no la acepto' } } })
      await press()
      await until(() => expect(view.host.textContent).toContain('no la acepto'))
      await settled()
      expect(prompts).toHaveLength(1)
      expect(C.useTasks.getState()).toMatchObject({ ...mine, sending: false })
      expect(rejected).toEqual([])
      // Una tarea interrumpida que no llegó a continuar se puede volver a continuar.
      if (name.startsWith('continuar')) expect(button(label())).toBeTruthy()
    } finally {
      process.off('unhandledRejection', listen)
    }
  })

  it('con doble clic sale una sola vez', async () => {
    const mine = unsent()
    prepare()
    await until(() => expect(button(label())).toBeTruthy())
    const target = button(label())
    // Dos clics reales sobre el mismo botón, con su pintado en medio.
    click(target)
    click(target)
    await until(() => expect(prompts).toHaveLength(1))
    await settled()
    expect(prompts).toHaveLength(1)
    expect(C.useTasks.getState()).toMatchObject(mine)
  })
})

it.each([
  ['el reintento de red', () => A.retryAfterNetworkAllow('s', 'ejemplo.test')],
  ['continuar en una tarea nueva', () => A.continueInNewTask('s')]
])('%s sale sin lo que hay en la caja', async (_name, go) => {
  resting()
  const mine = unsent()
  await act(go)
  await settled()
  expect(prompts).toHaveLength(1)
  expect(prompts[0].parts).toHaveLength(1)
  expect(JSON.stringify(prompts[0].parts)).not.toMatch(/mi borrador|notas\.txt|data-testid/)
  // La continuación se queda a la vista en la tarea que la recibe.
  expect(C.useTasks.getState()).toMatchObject({ ...mine, activeTaskId: prompts[0].sessionID })
})

it.each([
  ['otra tarea', () => A.openTask('otra')],
  ['Nueva tarea', async () => A.newTask()]
])('pasar a %s mientras se reabre la tarea no desvía el reintento de red', async (_name, go) => {
  resting({ activeTaskId: 'otra' })
  const mine = unsent()
  const read = Promise.withResolvers<unknown>()
  onTurnRead = () => read.promise
  releaseRead = () => read.resolve({ data: [] })
  let retry: Promise<void> | undefined
  act(() => void (retry = A.retryAfterNetworkAllow('s', 'ejemplo.test')))
  await flush()
  await act(go)
  read.resolve({ data: [] })
  await act(async () => void (await retry))
  await settled()
  expect(prompts.filter((p) => p.sessionID !== 's')).toEqual([])
  expect(C.useTasks.getState()).toMatchObject(mine)
})

it('cambiar a Control total y continuar tampoco se lleva lo que hay en la caja: queda con la tarea de origen', async () => {
  const asked = entry('msg_1')
  const answered = entry('msg_2', 'msg_1')
  history = [
    { ...asked, parts: [{ id: 'p0', type: 'text', text: 'encargo' }] as never },
    {
      info: { ...answered.info, time: { created: 2, completed: 3 } as never },
      parts: [{ id: 'p1', type: 'text', text: 'Hace falta\n[[LAZUNOX:NEEDS_FULL_CONTROL]]' }] as never
    }
  ]
  ipc['tasks:learn:pending:list'] = { items: [] }
  ipc['tasks:fullAccess:state'] = { consentAt: 1, workspace: DIR, disabled: false }
  ipc['tasks:start'] = { ...connection('t2'), fullAccess: true }
  resting()
  act(() => S.useSessions.setState({ messages: { s: history as never } }))
  const mine = unsent()
  await until(() => expect(button(t('tasksComputer.escalate.switch'))).toBeTruthy())
  click(button(t('tasksComputer.escalate.switch')))
  await until(() => expect(prompts).toHaveLength(1))
  await settled()
  expect(prompts[0].parts).toHaveLength(1)
  expect(JSON.stringify(prompts[0].parts)).not.toMatch(/mi borrador|notas\.txt|data-testid/)
  // Es un envío de Control total: main debe saberlo para que toda parada del control lo alcance.
  expect(channel('turns:start').map(([, p]) => p)).toEqual([{ sessionID: 'nueva', fullAccess: true }])
  expect(C.useTasks.getState().returnTask).toMatchObject({ activeTaskId: 's', ...mine })
  // Al volver al entorno aislado reaparece todo en su tarea.
  ipc['tasks:start'] = connection('t3')
  act(() => S.useSessions.setState({ status: {} }))
  await act(() => A.setAccessMode(false))
  await settled()
  expect(C.useTasks.getState()).toMatchObject({ activeTaskId: 's', ...mine, error: null })
  expect(prompts).toHaveLength(1)
})

it.each([
  ['la misma carpeta', DIR, true],
  ['otra carpeta', THIRD, false]
])('reconectar con %s: los adjuntos y elementos son de su carpeta', async (_name, folder, kept) => {
  const mine = unsent()
  ipc['tasks:start'] = connection('t3', folder)
  await act(() => C.connectFolder(folder, false))
  await settled()
  expect(C.useTasks.getState()).toMatchObject(kept ? mine : { attachments: [], elements: [] })
})

const sendingMark = () => view.host.querySelector('button[aria-label="Enviando…"], [data-testid="restore-saving"]')

it.each([
  ['Detener', 's', async () => click(stopButton())],
  ['la parada global', 's', async () => emit('computer:killState', { stopped: true, stoppedAt: Date.now(), shortcutRegistered: true })],
  ['Nueva tarea', null, async () => A.newTask()]
])('tras %s durante el punto de restauración la caja vuelve enseguida y el siguiente mensaje sale una vez', async (_name, active, go) => {
  const mine = unsent()
  const restore = await allowAndHold('tasks:restore:create')
  expect(sendButton()).toBeNull()
  await act(go)
  await settled()
  // El punto sigue sin contestar: lo cancelado no se enseña como si se estuviera enviando.
  expect(sendingMark()).toBeNull()
  expect(stopButton()).toBeNull()
  expect(sendButton()?.disabled).toBe(false)
  expect(box()?.disabled).toBe(false)
  expect(C.useTasks.getState()).toMatchObject({ ...mine, activeTaskId: active, sending: false, error: null })
  expect(prompts).toEqual([])
  ipc['tasks:restore:create'] = { status: 'ok' }
  click(sendButton())
  await until(() => expect(prompts).toHaveLength(1))
  await restore()
  await settled()
  expect(prompts).toHaveLength(1)
  expect(prompts[0].sessionID).toBe(active ?? 'nueva')
  expect(JSON.stringify(prompts[0].parts)).toMatch(/mi borrador.*notas\.txt.*data-testid/s)
})

it('un envío de la persona sí espera su punto de restauración y no se cancela al cambiar de tarea', async () => {
  resting()
  unsent()
  const restore = Promise.withResolvers<unknown>()
  ipc['tasks:restore:create'] = restore.promise
  await flush()
  click(sendButton())
  await until(() => expect(channel('tasks:restore:create')).toHaveLength(1))
  await act(() => A.openTask('otra'))
  await settled()
  expect(prompts).toEqual([])
  expect(C.useTasks.getState().sending).toBe(true)
  restore.resolve({ status: 'ok' })
  await until(() => expect(prompts).toHaveLength(1))
  await settled()
  expect(engineLog).toEqual(['envío s t1'])
})

/** Aviso de main al parar el control. `requestedBy`: se detuvo solo esa tarea aislada. */
const killState = (requestedBy?: string): void =>
  emit('computer:killState', { stopped: true, stoppedAt: Date.now(), shortcutRegistered: true, ...(requestedBy ? { requestedBy } : {}) })
/** El agente vuelve a pedir la carpeta en la conexión actual y la persona la permite. */
async function allowAgain(id: string): Promise<void> {
  act(() =>
    C.handleEvent(permAsked({ id, sessionID: 's', permission: 'external_directory', patterns: [`${seen(OTHER)}/*`] }, SEEN).event, SEEN)
  )
  await until(() => expect(button('Permitir')).toBeTruthy())
  click(button('Permitir'))
}

describe('parada mientras se comprueba la carpeta, antes de que nazca la continuación', () => {
  it.each([
    ['la parada global', undefined],
    ['detener esta misma tarea desde otra superficie', 's']
  ])('%s la descarta: la carpeta se permite, pero no se reenvía', async (_name, requestedBy) => {
    act(() => C.useTasks.setState({ draft: 'mi borrador' }))
    const check = await allowAndHold('tasks:folders:check')
    expect(C.useTasks.getState().folderResume).toBeNull()
    killState(requestedBy)
    await check()
    await settled()
    expect(prompts).toEqual([])
    expect(channel('turns:start')).toEqual([])
    expect(channel('tasks:folders:link')).toHaveLength(1)
    expect(stopButton()).toBeNull()
    expect(C.useTasks.getState()).toMatchObject({ phase: 'ready', draft: 'mi borrador', folderResume: null, error: null })
  })

  it('la parada global también la descarta con la confirmación de interrumpir otra tarea abierta', async () => {
    const { ConfirmDialogHost } = await import('../../../components/ConfirmDialog')
    const dialog = mount(createElement(ConfirmDialogHost))
    try {
      act(() => S.useSessions.setState({ status: { s: 'busy', otra: 'busy' } }))
      click(button('Permitir'))
      const confirm = () => dialog.qa<HTMLButtonElement>('button').find((b) => b.textContent?.trim() === t('tasks.act.interruptContinue'))
      await until(() => expect(confirm()).toBeTruthy())
      expect(channel('tasks:folders:check')).toEqual([])
      killState()
      click(confirm()!)
      await until(() => expect(channel('tasks:folders:link')).toHaveLength(1))
      await settled()
      expect(prompts).toEqual([])
    } finally {
      dialog.unmount()
    }
  })

  it('la parada global vale aunque el control ya estuviera parado de antes', async () => {
    ipc['computer:state'] = { stopped: true, stoppedAt: 1, shortcutRegistered: true }
    await act(() => C.refreshKillState())
    const check = await allowAndHold('tasks:folders:check')
    killState()
    await check()
    await settled()
    expect(prompts).toEqual([])
  })

  it.each([
    ['detener otra tarea aislada', () => killState('otra')],
    ['reanudar el control', () => emit('computer:killState', { stopped: false, stoppedAt: null, shortcutRegistered: true })],
    [
      'leer una parada antigua',
      async () => {
        ipc['computer:state'] = { stopped: true, stoppedAt: 1, shortcutRegistered: true }
        await act(() => C.refreshKillState())
        expect(C.useTasks.getState().controlStoppedAt).toBe(1)
      }
    ]
  ])('%s no la descarta', async (_name, go) => {
    const check = await allowAndHold('tasks:folders:check')
    await go()
    await check()
    await settled()
    expect(engineLog).toEqual(['envío s t2'])
  })

  it.each([
    ['en la misma tarea', async () => undefined],
    ['tras abrir otra y volver', async () => A.openTask('otra').then(() => A.openTask('s'))],
    ['tras volver a conectar la carpeta', async () => C.connectFolder(DIR, false).then(() => A.openTask('s'))]
  ])('una parada ya pasada no se hereda al permitir de nuevo una carpeta %s', async (_name, reopen) => {
    const check = await allowAndHold('tasks:folders:check')
    killState()
    await check()
    await settled()
    expect(prompts).toEqual([])
    ipc['tasks:folders:check'] = { ok: true, normalized: OTHER }
    ipc['tasks:start'] = connection('t3')
    await act(() => A.openTask('s'))
    await act(reopen)
    ipc['tasks:start'] = connection('t4')
    await allowAgain('carpeta-2')
    await settled()
    expect(engineLog).toEqual(['envío s t4'])
    expect(C.useTasks.getState()).toMatchObject({ activeTaskId: 's', folderResume: null, error: null })
  })
})

describe('parada desde otra superficie con algo sin enviar en la caja, y reinicio del motor', () => {
  it.each([
    ['tasks:folders:check', 'la parada global', undefined, false],
    ['tasks:folders:check', 'detener esta tarea', 's', false],
    ['tasks:folders:check', 'detener otra tarea', 'otra', true],
    ['tasks:folders:link', 'la parada global', undefined, false],
    ['tasks:folders:link', 'detener esta tarea', 's', false],
    ['tasks:folders:link', 'detener otra tarea', 'otra', true],
    ['tasks:start', 'la parada global', undefined, false],
    ['tasks:start', 'detener esta tarea', 's', false],
    ['tasks:start', 'detener otra tarea', 'otra', true],
    ['tasks:restore:create', 'la parada global', undefined, false],
    ['tasks:restore:create', 'detener esta tarea', 's', false],
    ['tasks:restore:create', 'detener otra tarea', 'otra', true]
  ] as const)('durante %s, %s: la caja queda igual', async (step, _name, requestedBy, continues) => {
    const mine = unsent()
    const release = await allowAndHold(step)
    killState(requestedBy)
    await flush()
    await release()
    await settled()
    expect(C.useTasks.getState()).toMatchObject({ phase: 'ready', draft: mine.draft, folderResume: null, sending: false, error: null })
    expect(C.useTasks.getState().attachments).toEqual(mine.attachments)
    expect(C.useTasks.getState().elements).toEqual(mine.elements)
    expect(prompts).toHaveLength(continues ? 1 : 0)
    expect(JSON.stringify(prompts)).not.toMatch(/mi borrador|notas\.txt|data-testid/)
    // Lo de la persona sale después, una vez y completo, al motor nuevo.
    act(() => S.useSessions.setState({ status: {} }))
    await act(() => A.openTask('s'))
    await until(() => expect(sendButton()?.disabled).toBe(false))
    click(sendButton())
    await until(() => expect(prompts).toHaveLength(continues ? 2 : 1))
    await settled()
    expect(JSON.stringify(prompts.at(-1)!.parts)).toMatch(/mi borrador.*notas\.txt.*data-testid/s)
    expect(engineLog.at(-1)).toBe('envío s t2')
    expect(C.useTasks.getState()).toMatchObject({ draft: '', attachments: [], elements: [] })
  })
})

describe('permitir borrar se cancela como permitir otra carpeta', () => {
  const ENABLE = t('tasksComputer.delete.enableRetry')
  /** La orden que el aislamiento ya negó: no hay permiso que cerrar. */
  const deniedTool = (): void => {
    askDelete()
    resting()
    const answered = entry('msg_2', 'msg_1')
    const part = {
      id: 'orden',
      type: 'tool',
      sessionID: 's',
      messageID: 'msg_2',
      callID: 'c1',
      tool: 'bash',
      state: {
        status: 'error',
        input: { command: 'rm notas.txt' },
        error: 'rm: notas.txt: Operation not permitted',
        time: { start: 1, end: 2 }
      }
    }
    history = [entry('msg_1'), { info: { ...answered.info, time: { created: 2, completed: 3 } as never }, parts: [part] as never }]
    act(() => S.useSessions.setState({ messages: { s: history as never } }))
  }
  const offer = async (prepare = askDelete): Promise<void> => {
    prepare()
    await until(() => expect(button(ENABLE)).toBeTruthy())
  }
  /** Pulsa la tarjeta y retiene un paso: el cierre del permiso, la parada del turno o una respuesta de main. */
  const enableAndHold = async (step: string, prepare = askDelete): Promise<() => Promise<void>> => {
    await offer(prepare)
    const hold = Promise.withResolvers<unknown>()
    let reached = false
    const answer = ipc[step]
    // Un caso que falla a medias no deja la espera viva para el siguiente.
    releaseRead = () => hold.reject(new Error('caso terminado'))
    if (step === 'cierre') onReply = () => ((reached = true), hold.promise)
    else if (step === 'parada')
      onAbort = () => {
        reached = true
        return hold.promise as Promise<unknown>
      }
    else ipc[step] = hold.promise
    click(button(ENABLE))
    await until(() => expect(reached || channel(step).length > 0).toBe(true))
    return async () => {
      onAbort = null
      hold.resolve(step === 'cierre' || step === 'parada' ? { data: true } : answer)
      await settled()
    }
  }
  const GRANT = 'tasks:deleteGrant:set'
  const BEFORE = ['cierre', 'parada']
  const AFTER = [GRANT, 'tasks:start', 'tasks:restore:create']
  const kill = (): void => emit('computer:killState', { stopped: true, stoppedAt: Date.now(), shortcutRegistered: true })
  const reconnected = () => ({ phase: 'ready', conn: { baseUrl: `http://t2/${round}` }, folderResume: null, sending: false, error: null })

  it.each([
    ['permiso pendiente', askDelete],
    ['orden ya denegada', deniedTool]
  ])('sin detener, Detener se ve en cada paso y se reintenta una sola vez: %s', async (_name, prepare) => {
    const mine = unsent()
    const grant = await enableAndHold(GRANT, prepare)
    act(() => C.handleEvent(statusIdle('s', SEEN).event, SEEN))
    expect(stopButton()?.disabled).toBe(false)
    const start = Promise.withResolvers<unknown>()
    const restore = Promise.withResolvers<unknown>()
    ipc['tasks:start'] = start.promise
    ipc['tasks:restore:create'] = restore.promise
    await grant()
    expect(C.useTasks.getState()).toMatchObject({ phase: 'starting', activeTaskId: null })
    expect(stopButton()?.disabled).toBe(false)
    start.resolve(connection('t2'))
    await until(() => expect(channel('tasks:restore:create')).toHaveLength(1))
    expect(stopButton()?.disabled).toBe(false)
    restore.resolve({ status: 'ok' })
    await until(() => expect(prompts).toHaveLength(1))
    await settled()
    expect(engineLog.filter((l) => l.startsWith('envío'))).toEqual(['envío s t2'])
    expect(channel(GRANT)).toEqual([[GRANT, { folder: DIR, allowed: true }]])
    expect(C.useTasks.getState()).toMatchObject({ ...mine, activeTaskId: 's', folderResume: null, error: null })
  })

  it.each([
    ['ya no existe (404)', () => ({ error: { name: 'NotFoundError' }, response: { status: 404 } })],
    ['responde sin confirmar', () => ({ data: false })],
    ['falla', () => ({ error: { name: 'UnknownError', data: { message: 'sin respuesta' } } })],
    ['se corta', () => Promise.reject(new Error('sin respuesta'))]
  ])('si el cierre del permiso %s no se autoriza ni se reabre nada, y se dice', async (_name, answer) => {
    const mine = unsent()
    await offer()
    onReply = answer
    click(button(ENABLE))
    await settled()
    expect(channel(GRANT)).toEqual([])
    expect(channel('tasks:start')).toEqual([])
    expect(engineLog).toEqual([])
    expect(C.useTasks.getState()).toMatchObject({ ...mine, activeTaskId: 's', folderResume: null, conn: { baseUrl: `http://t1/${round}` } })
    expect(C.useTasks.getState().error).toBeTruthy()
  })

  const CANCEL: Array<[string, () => unknown]> = [
    ['Detener', () => click(stopButton())],
    ['la parada global', kill],
    ['Nueva tarea', () => act(() => A.newTask())],
    ['otra tarea', () => act(() => A.openTask('otra'))],
    ['ida y vuelta', () => act(async () => (await A.openTask('otra'), await A.openTask('s')))]
  ]
  describe.each(CANCEL)('%s', (name, cancel) => {
    /** Dónde queda la persona: donde estaba al cancelar. Desde el inicio, en el inicio. */
    const seat = (step = ''): string | null => {
      if (name === 'Nueva tarea') return null
      if (name === 'otra tarea') return 'otra'
      return step === 'tasks:start' && name !== 'ida y vuelta' ? null : 's'
    }

    it.each(BEFORE)('antes de guardar el permiso (%s) no autoriza, no reinicia ni reintenta', async (step) => {
      const mine = unsent()
      const go = await enableAndHold(step)
      await cancel()
      await go()
      expect(channel(GRANT)).toEqual([])
      expect(channel('tasks:start')).toEqual([])
      expect(prompts).toEqual([])
      expect(C.useTasks.getState()).toMatchObject({ ...mine, activeTaskId: seat(), folderResume: null })
    })

    it.each(AFTER)('con el permiso ya guardado (%s) conecta con el motor nuevo y no reintenta', async (step) => {
      const mine = unsent()
      const go = await enableAndHold(step)
      await cancel()
      await go()
      expect(prompts).toEqual([])
      expect(channel('tasks:start')).toHaveLength(1)
      expect(C.useTasks.getState()).toMatchObject({ ...reconnected(), ...mine, deleteGrant: true, activeTaskId: seat(step) })
    })
  })

  it.each([GRANT, 'tasks:start'])('Detener una orden ya denegada durante %s tampoco la reintenta', async (step) => {
    const go = await enableAndHold(step, deniedTool)
    expect(stopButton()?.disabled).toBe(false)
    click(stopButton())
    await go()
    expect(prompts).toEqual([])
    expect(C.useTasks.getState()).toMatchObject(reconnected())
  })

  it.each([...BEFORE, ...AFTER])('la parada de otra tarea durante %s no la cancela', async (step) => {
    const go = await enableAndHold(step)
    const { client } = C.useTasks.getState()
    if (client) act(() => stopTaskApprovals(client, new Set(['otra'])))
    await go()
    await until(() => expect(prompts).toHaveLength(1))
    expect(prompts[0].sessionID).toBe('s')
  })

  it.each([...BEFORE, GRANT])('una parada de esta tarea hecha desde otra lista durante %s la cancela', async (step) => {
    const go = await enableAndHold(step)
    act(() => stopTaskApprovals(C.useTasks.getState().client!, new Set(['s'])))
    await go()
    expect(prompts).toEqual([])
    expect(channel(GRANT)).toHaveLength(step === GRANT ? 1 : 0)
  })

  it('una parada hecha desde otra lista mientras se reabre la tarea también la cancela', async () => {
    const start = await enableAndHold('tasks:start')
    const read = Promise.withResolvers<unknown>()
    let reads = 0
    onTurnRead = () => (reads++, read.promise)
    releaseRead = () => read.resolve({ data: [] })
    await start()
    await until(() => expect(reads).toBeGreaterThan(0))
    act(() => stopTaskApprovals(C.useTasks.getState().client!, new Set(['s'])))
    read.resolve({ data: [] })
    await settled()
    expect(prompts).toEqual([])
    expect(C.useTasks.getState()).toMatchObject(reconnected())
  })

  it.each([
    ['guardó el permiso pero no pudo reiniciar', true],
    ['no guardó el permiso', false]
  ])('si main %s, no se reintenta y solo se reconecta cuando hace falta', async (_name, saved) => {
    const mine = unsent()
    await offer()
    ipc['tasks:deleteGrant:get'] = saved
    ipc[GRANT] = Promise.reject(new Error('no arrancó'))
    click(button(ENABLE))
    await until(() => expect(C.useTasks.getState().error).toBe(saved ? t('tasksComputer.delete.restartError') : 'no arrancó'))
    await settled()
    expect(prompts).toEqual([])
    expect(channel('tasks:start')).toHaveLength(saved ? 1 : 0)
    expect(C.useTasks.getState()).toMatchObject({
      ...mine,
      phase: 'ready',
      activeTaskId: 's',
      deleteGrant: saved,
      folderResume: null,
      conn: { baseUrl: `http://${saved ? 't2' : 't1'}/${round}` }
    })
  })

  it.each([...BEFORE, GRANT])('si la conexión cambia durante %s no se reintenta por ella', async (step) => {
    const mine = unsent()
    const go = await enableAndHold(step)
    // Cambian los modelos de respaldo: misma carpeta y tarea, otro cliente.
    const next = connection('t9')
    act(() => C.useTasks.setState({ conn: next as never, client: engine(next.baseUrl) as never }))
    await go()
    expect(prompts).toEqual([])
    expect(channel(GRANT)).toHaveLength(step === GRANT ? 1 : 0)
    // Guardado el permiso, main ya cerró ese motor: hay que conectar con el nuevo.
    expect(C.useTasks.getState()).toMatchObject({
      ...mine,
      phase: 'ready',
      conn: { baseUrl: `http://${step === GRANT ? 't2' : 't9'}/${round}` }
    })
  })

  it('otra carpeta abierta mientras se guarda el permiso no se toca', async () => {
    const go = await enableAndHold(GRANT)
    ipc['tasks:start'] = connection('t3', THIRD)
    await act(() => C.connectFolder(THIRD, false))
    await go()
    expect(prompts).toEqual([])
    expect(channel('tasks:start')).toHaveLength(1)
    expect(C.useTasks.getState()).toMatchObject({ folder: THIRD, phase: 'ready', activeTaskId: null })
  })

  it('cancelado, se puede volver a pedir y sale una vez', async () => {
    const go = await enableAndHold('parada')
    click(stopButton())
    await go()
    expect(channel(GRANT)).toEqual([])
    // La persona retoma la tarea y el agente vuelve a pedir permiso.
    typeInto(box(), 'sigue')
    click(sendButton())
    await until(() => expect(prompts).toHaveLength(1))
    history = [entry('msg_9')]
    act(() => {
      S.useSessions.setState({ messages: { s: history as never } })
      const ask = permAsked({ id: 'borrar2', sessionID: 's', permission: 'bash', patterns: ['rm notas.txt'] }, SEEN)
      permissionCycle(C.useTasks.getState().client!).stopped.clear()
      C.handleEvent(ask.event, SEEN)
    })
    await until(() => expect(button(ENABLE)).toBeTruthy())
    click(button(ENABLE))
    await until(() => expect(prompts).toHaveLength(2))
    await settled()
    expect(channel(GRANT)).toHaveLength(1)
    expect(prompts).toHaveLength(2)
  })

  it.each([...BEFORE, ...AFTER])('la parada otra lista D3: detener otra tarea aislada durante %s no la cancela', async (step) => {
    const go = await enableAndHold(step)
    emit('computer:killState', { stopped: true, stoppedAt: Date.now(), shortcutRegistered: true, requestedBy: 'otra' })
    await go()
    await until(() => expect(prompts).toHaveLength(1))
  })
  it.each([...BEFORE, ...AFTER])('la parada otra lista D3: detener esta tarea durante %s la cancela', async (step) => {
    const go = await enableAndHold(step)
    emit('computer:killState', { stopped: true, stoppedAt: Date.now(), shortcutRegistered: true, requestedBy: 's' })
    await go()
    expect(prompts).toEqual([])
  })

  it.each(
    [...BEFORE, ...AFTER].flatMap((step) => [
      [step, 'la parada global', undefined, false] as const,
      [step, 'detener esta tarea', 's', false] as const,
      [step, 'detener otra tarea', 'otra', true] as const
    ])
  )('durante %s, %s con algo sin enviar: la caja queda igual y sale después completa', async (step, _name, requestedBy, continues) => {
    const mine = unsent()
    const go = await enableAndHold(step)
    killState(requestedBy)
    await go()
    if (continues) await until(() => expect(prompts).toHaveLength(1))
    await settled()
    expect(channel(GRANT)).toHaveLength(continues || AFTER.includes(step) ? 1 : 0)
    expect(prompts).toHaveLength(continues ? 1 : 0)
    expect(JSON.stringify(prompts)).not.toMatch(/mi borrador|notas\.txt|data-testid/)
    expect(C.useTasks.getState()).toMatchObject({ ...mine, phase: 'ready', folderResume: null, sending: false, error: null })
    act(() => S.useSessions.setState({ status: {} }))
    await act(() => A.openTask('s'))
    await until(() => expect(sendButton()?.disabled).toBe(false))
    click(sendButton())
    await until(() => expect(prompts).toHaveLength(continues ? 2 : 1))
    await settled()
    expect(JSON.stringify(prompts.at(-1)!.parts)).toMatch(/mi borrador.*notas\.txt.*data-testid/s)
    expect(C.useTasks.getState()).toMatchObject({ draft: '', attachments: [], elements: [] })
  })
})

describe('cancelar «Permitir otra carpeta» deja a la persona donde estaba', () => {
  const kill = (requestedBy?: string): void =>
    emit('computer:killState', { stopped: true, stoppedAt: Date.now(), shortcutRegistered: true, ...(requestedBy ? { requestedBy } : {}) })
  const CANCEL: Array<[string, () => unknown, string | null]> = [
    ['Detener', () => click(stopButton()), 's'],
    ['la parada global', () => kill(), 's'],
    ['Nueva tarea', () => act(() => A.newTask()), null],
    ['otra tarea', () => act(() => A.openTask('otra')), 'otra'],
    ['ida y vuelta', () => act(async () => (await A.openTask('otra'), await A.openTask('s'))), 's']
  ]

  it.each(
    CANCEL.flatMap(([name, cancel, seat]) =>
      ['tasks:folders:check', 'tasks:folders:link'].map((step) => [name, step, cancel, seat] as const)
    )
  )('%s durante %s', async (name, step, cancel, seat) => {
    const mine = unsent()
    const go = await allowAndHold(step)
    await cancel()
    const start = Promise.withResolvers<unknown>()
    ipc['tasks:start'] = start.promise
    // El motor deja en reposo la tarea que se detuvo.
    if (name === 'Detener') act(() => C.handleEvent(statusIdle('s', SEEN).event, SEEN))
    await go()
    // Detener antes de vincular no llega a tocar el motor. Lo demás termina de conectar con el nuevo.
    const restarts = name === 'Detener' && step === 'tasks:folders:check' ? 0 : 1
    expect(channel('tasks:start')).toHaveLength(restarts)
    // Nadie ha reabierto nada a mano: ni durante el reinicio ni después se pierde la tarea que se estaba viendo.
    expect(C.useTasks.getState()).toMatchObject({ activeTaskId: seat, phase: restarts ? 'starting' : 'ready' })
    start.resolve(connection('t2'))
    await settled()
    const engineNow = restarts ? 't2' : 't1'
    expect(C.useTasks.getState()).toMatchObject({
      ...mine,
      activeTaskId: seat,
      phase: 'ready',
      conn: { baseUrl: `http://${engineNow}/${round}` },
      folderResume: null,
      sending: false,
      error: null
    })
    expect(prompts).toEqual([])
    expect(stopButton()).toBeNull()
    // Lo que la persona tenía escrito sale una vez, completo y en esa tarea.
    act(() => S.useSessions.setState({ status: {} }))
    await flush()
    click(sendButton())
    await until(() => expect(prompts).toHaveLength(1))
    await settled()
    expect(engineLog.filter((l) => l.startsWith('envío'))).toEqual([`envío ${seat ?? 'nueva'} ${engineNow}`])
    expect(JSON.stringify(prompts[0].parts)).toMatch(/mi borrador.*notas\.txt.*data-testid/s)
  })

  it.each([
    ['desde otra lista', () => act(() => stopTaskApprovals(C.useTasks.getState().client!, new Set(['otra'])))],
    ['con el control del equipo', () => kill('otra')]
  ])('Detener otra tarea %s no cancela: continúa una vez en la suya', async (_name, stop) => {
    const mine = unsent()
    const go = await allowAndHold('tasks:folders:link')
    await stop()
    await go()
    await until(() => expect(prompts).toHaveLength(1))
    await settled()
    expect(engineLog.filter((l) => l.startsWith('envío'))).toEqual(['envío s t2'])
    expect(C.useTasks.getState()).toMatchObject({ ...mine, activeTaskId: 's', error: null })
  })

  it.each([true, false])(
    'si la conexión cambia mientras se vincula, solo se conecta con el motor nuevo si main lo reinició (%s)',
    async (restarted) => {
      const mine = unsent()
      ipc['tasks:folders:link'] = { linked: [], trusted: [], restarted }
      const go = await allowAndHold('tasks:folders:link')
      const next = connection('t9')
      act(() => C.useTasks.setState({ conn: next as never, client: engine(next.baseUrl) as never }))
      await go()
      await settled()
      expect(prompts).toEqual([])
      expect(C.useTasks.getState()).toMatchObject({
        ...mine,
        activeTaskId: 's',
        phase: 'ready',
        conn: { baseUrl: `http://${restarted ? 't2' : 't9'}/${round}` }
      })
    }
  )

  it('otra carpeta abierta mientras se vincula no se toca', async () => {
    const go = await allowAndHold('tasks:folders:link')
    ipc['tasks:start'] = connection('t3', THIRD)
    await act(() => C.connectFolder(THIRD, false))
    await go()
    await settled()
    expect(prompts).toEqual([])
    expect(channel('tasks:start')).toHaveLength(1)
    expect(C.useTasks.getState()).toMatchObject({ folder: THIRD, phase: 'ready', activeTaskId: null })
  })
})

describe.each([
  ['agregar', 'tasks:folders:link', () => A.linkFolder(disk('/extra'), 'rw')],
  ['quitar', 'tasks:folders:unlink', () => A.unlinkFolder(disk('/extra'))]
] as const)('%s una carpeta desde el panel deja a la persona donde esté al terminar', (_name, step, run) => {
  const OTHER = disk('/tercera')
  /** Conexiones que main tiene retenidas, por orden de petición. */
  let held: Array<() => void>
  let holding: boolean
  let done: Promise<unknown>
  /** Cada arranque estrena motor: `t2`, `t3`… el aislado y `f2`, `f3`… el de Control total. */
  const serve = (): void => {
    let n = 1
    held = []
    holding = false
    ipc['tasks:start'] = ({ folder, fullAccess }: { folder: string; fullAccess: boolean }) => {
      const conn = { ...connection(`${fullAccess ? 'f' : 't'}${++n}`, folder), fullAccess }
      if (!holding) return conn
      return new Promise((resolve) => held.push(() => resolve(conn)))
    }
    ipc['tasks:fullAccess:state'] = { consentAt: 1, disabled: false, workspace: DIR }
  }
  const letGo = async (i = 0): Promise<void> => {
    held[i]()
    await settled()
  }
  /** Pulsa en el panel y retiene la respuesta de main, que ya habrá reiniciado el motor aislado al contestar. */
  const start = async (restarted = true): Promise<() => Promise<void>> => {
    const hold = Promise.withResolvers<unknown>()
    ipc[step] = hold.promise
    act(() => void (done = run()))
    await until(() => expect(channel(step)).toHaveLength(1))
    return async () => {
      hold.resolve({ primary: DIR, linked: [], trusted: [], applied: true, restarted })
      await settled()
    }
  }
  const at = () => {
    const { folder, fullAccess, activeTaskId, conn, phase, draft, attachments, elements, error } = C.useTasks.getState()
    return { folder, fullAccess, activeTaskId, engine: conn && new URL(conn.baseUrl).hostname, phase, draft, attachments, elements, error }
  }
  const starts = () => channel('tasks:start').map(([, p]) => p)
  const sends = () => engineLog.filter((l) => l.startsWith('envío'))
  beforeEach(() => {
    serve()
    resting()
  })

  it.each([
    ['se queda en su tarea', () => undefined, 's'],
    ['abre otra tarea', () => act(() => A.openTask('otra')), 'otra'],
    ['pulsa Nueva tarea', () => act(() => A.newTask()), null],
    ['va a otra y vuelve', () => act(async () => (await A.openTask('otra'), await A.openTask('s'))), 's']
  ])('misma carpeta: %s', async (_case, go, seat) => {
    const mine = unsent()
    const finish = await start()
    await go()
    holding = true
    await finish()
    expect(at()).toMatchObject({ ...mine, activeTaskId: seat, phase: 'starting' })
    await letGo()
    await done
    expect(at()).toMatchObject({ ...mine, activeTaskId: seat, phase: 'ready', engine: 't2', error: null })
    expect(starts()).toHaveLength(1)
    expect(sends()).toEqual([])
    click(sendButton())
    await until(() => expect(prompts).toHaveLength(1))
    await settled()
    expect(sends()).toEqual([`envío ${seat ?? 'nueva'} t2`])
  })

  it('cambia de tarea mientras arranca el motor nuevo', async () => {
    const mine = unsent()
    const finish = await start()
    holding = true
    await finish()
    await act(() => A.openTask('otra'))
    await letGo()
    expect(at()).toMatchObject({ ...mine, activeTaskId: 'otra', engine: 't2' })
  })

  it('sin reinicio no se reconecta', async () => {
    const mine = unsent()
    await (
      await start(false)
    )()
    expect(at()).toMatchObject({ ...mine, activeTaskId: 's', engine: 't1' })
    expect(starts()).toEqual([])
  })

  it.each([false, true])('otra carpeta abierta, todavía conectando: %s', async (connecting) => {
    const finish = await start()
    holding = connecting
    act(() => void C.connectFolder(OTHER, false))
    await settled()
    if (!connecting) await act(() => A.openTask('otra'))
    const mine = unsent('para la tercera')
    await finish()
    if (connecting) await letGo()
    expect(at()).toMatchObject({ ...mine, folder: OTHER, activeTaskId: connecting ? null : 'otra', engine: 't2', phase: 'ready' })
    expect(starts()).toHaveLength(1)
    expect(sends()).toEqual([])
  })

  it('otra carpeta y vuelta: usa el motor nuevo y conserva la tarea', async () => {
    const finish = await start()
    await act(() => C.connectFolder(OTHER, false))
    await act(() => C.connectFolder(DIR, false))
    await act(() => A.openTask('otra'))
    const mine = unsent()
    await finish()
    expect(at()).toMatchObject({ ...mine, folder: DIR, activeTaskId: 'otra', engine: 't4', phase: 'ready' })
  })

  it('abrir una tarea de esta carpeta desde otra, con la conexión a medias', async () => {
    const finish = await start()
    await act(() => C.connectFolder(OTHER, false))
    holding = true
    act(() => void A.openTaskAnywhere({ sessionId: 'otra', folder: DIR, fullAccess: false }))
    await settled()
    await finish()
    for (let i = 0; i < held.length; i++) await letGo(i)
    expect(at()).toMatchObject({ folder: DIR, activeTaskId: 'otra', phase: 'ready' })
  })

  it('pasa a Control total: no se le devuelve al entorno aislado', async () => {
    unsent()
    const finish = await start()
    await act(() => A.setAccessMode(true))
    await act(() => A.openTask('otra'))
    const mine = unsent('en control total')
    await finish()
    expect(at()).toMatchObject({ ...mine, fullAccess: true, activeTaskId: 'otra', engine: 'f2' })
    expect(starts()).toHaveLength(1)
  })

  it.each([false, true])('Control total y vuelta: cada modo recupera lo suyo, con la vuelta a medias: %s', async (connecting) => {
    const isolated = unsent('en el aislado')
    const finish = await start()
    await act(() => A.setAccessMode(true))
    await act(() => A.openTask('otra'))
    const full = unsent('en control total')
    holding = connecting
    act(() => void A.setAccessMode(false))
    await settled()
    await finish()
    holding = false
    // La respuesta anterior puede llegar antes o después de la nueva.
    for (const free of held.splice(0)) {
      free()
      await settled()
    }
    expect(at()).toMatchObject({ ...isolated, fullAccess: false, activeTaskId: 's', phase: 'ready', engine: 't4', error: null })
    await act(() => A.setAccessMode(true))
    await settled()
    expect(at()).toMatchObject({ ...full, fullAccess: true, activeTaskId: 'otra' })
    expect(sends()).toEqual([])
  })

  it('empieza en Control total y pasa al aislado: conecta con el motor que main reinició', async () => {
    await act(() => A.setAccessMode(true))
    const finish = await start()
    await act(() => A.setAccessMode(false))
    const mine = unsent()
    await finish()
    expect(at()).toMatchObject({ ...mine, fullAccess: false, activeTaskId: 's', engine: 't4', phase: 'ready' })
  })

  describe('con «Permitir otra carpeta» en tasks:start', () => {
    /** La tarea vuelve sola en cuanto arranque el motor; el panel sigue esperando a main. */
    const both = async (): Promise<() => Promise<void>> => {
      if (step === 'tasks:folders:link') {
        // Los dos usan el mismo canal: el panel espera y el permiso contesta enseguida.
        const hold = Promise.withResolvers<unknown>()
        const answer = { linked: [], trusted: [], restarted: true }
        ipc[step] = ({ path }: { path: string }) => (path === disk('/extra') ? hold.promise : answer)
        ipc['tasks:folders:check'] = ({ path }: { path: string }) => ({ ok: true, normalized: path })
        act(() => void (done = run()))
        await until(() => expect(channel(step)).toHaveLength(1))
        holding = true
        await allow()
        return async () => {
          hold.resolve(answer)
          await settled()
        }
      }
      const finish = await start()
      holding = true
      await allow()
      return finish
    }
    const allow = async (): Promise<void> => {
      act(() =>
        C.handleEvent(
          permAsked({ id: 'carpeta2', sessionID: 's', permission: 'external_directory', patterns: [`${seen(disk('/otra'))}/*`] }, SEEN)
            .event,
          SEEN
        )
      )
      await until(() => expect(button('Permitir')).toBeTruthy())
      click(button('Permitir'))
      await until(() => expect(held).toHaveLength(1))
      expect(stopButton()?.disabled).toBe(false)
    }
    const freeAll = async (): Promise<void> => {
      holding = false
      for (const free of held.splice(0)) {
        free()
        await settled()
      }
    }

    it('sin detener, continúa una sola vez y con el motor nuevo', async () => {
      const mine = unsent()
      const finish = await both()
      await finish()
      expect(stopButton()?.disabled).toBe(false)
      await freeAll()
      expect(sends()).toEqual(['envío s t3'])
      expect(at()).toMatchObject({ ...mine, activeTaskId: 's', engine: 't3', error: null })
    })

    it.each(['antes', 'después'])('Detener %s de que termine el panel no reenvía nada', async (when) => {
      const mine = unsent()
      const finish = await both()
      if (when === 'antes') click(stopButton())
      await finish()
      if (when === 'después') click(stopButton())
      await freeAll()
      expect(sends()).toEqual([])
      expect(stopButton()).toBeNull()
      expect(C.useTasks.getState().folderResume).toBeNull()
      expect(at()).toMatchObject({ ...mine, engine: 't3', phase: 'ready', error: null })
    })
  })
})

describe('vale la última navegación, conteste antes la que conteste', () => {
  /** Arranques pedidos a main, en orden. Cada uno contesta cuando lo diga el caso. */
  let held: Array<{ folder: string; full: boolean; ok: () => void; fail: () => void; refuse: (err: Error) => void }>
  let sidebar: Mounted
  const ONE = disk('/uno')
  const TWO = disk('/dos')
  const PROMPT = 'el último pedido de la tarea'
  const at = () => {
    const { folder, fullAccess, activeTaskId, phase, draft, attachments, elements } = C.useTasks.getState()
    return { folder, fullAccess, activeTaskId, phase, draft, attachments, elements }
  }
  const sends = () => engineLog.filter((l) => l.startsWith('envío'))
  /** Contestan en este orden. Los que no se nombran siguen pendientes. */
  const answer = async (...order: Array<number | [number, 'error']>): Promise<void> => {
    for (const one of order) {
      const [i, how] = Array.isArray(one) ? one : [one, 'ok']
      held[i][how === 'error' ? 'fail' : 'ok']()
      await settled()
    }
  }
  /** Pulsa la tarea en «Fijadas» de la barra lateral. */
  const pin = (id: string, folder: string, fullAccess = false): void => {
    act(() =>
      C.useTasks.setState({
        taskMeta: { [id]: { sessionId: id, folder, fullAccess, pinned: true, title: `Fijada ${id}`, updatedAt: 1 } } as never
      })
    )
    click([...sidebar.host.querySelectorAll('button')].find((b) => b.textContent?.includes(`Fijada ${id}`)) ?? null)
  }
  const goOn = async (folder: string): Promise<void> => {
    ipc['tasks:pickFolder'] = folder
    act(() => void A.continueInOtherFolder())
    await settled()
  }
  const { SidebarSections } = sidebarModule
  /**
   * Mientras conecta o cambia de modo la caja está bloqueada y nadie puede teclear en ella. El texto solo puede llegar por otra vía, como
   * un dictado que termina o «Añadir al chat» del navegador, y por eso se deja en el almacén.
   */
  const lands = (text: string): void => {
    expect(box()?.disabled).toBe(true)
    act(() => C.useTasks.setState({ draft: text }))
  }

  beforeEach(async () => {
    held = []
    let n = 1
    ipc['tasks:start'] = ({ folder, fullAccess }: { folder: string; fullAccess: boolean }) => {
      const conn = { ...connection(`${fullAccess ? 'f' : 't'}${++n}`, folder), fullAccess }
      return new Promise((resolve, reject) =>
        held.push({
          folder,
          full: fullAccess,
          ok: () => resolve(conn),
          fail: () => reject(new Error(`no arrancó ${folder}`)),
          refuse: reject
        })
      )
    }
    ipc['tasks:fullAccess:state'] = { consentAt: 1, disabled: false, workspace: DIR }
    ipc['tasks:listFolders'] = [DIR, ONE, TWO].map((path) => ({ path, approvedAt: 1 }))
    resting()
    const asked = {
      info: { id: 'msg_1', sessionID: 's', role: 'user', time: { created: 1 } },
      parts: [{ id: 'p1', type: 'text', text: PROMPT }]
    }
    act(() => {
      S.useSessions.setState({ messages: { s: [asked] as never } })
      C.useTasks.setState({ folders: [DIR, ONE, TWO].map((path) => ({ path })) as never })
    })
    sidebar = mount(createElement(SidebarSections))
    await flush()
  })
  afterEach(async () => {
    held.forEach((h) => h.ok())
    await settled()
    sidebar.unmount()
  })

  const ORDERS: Array<[string, number[]]> = [
    ['contesta antes la primera', [0, 1]],
    ['contesta antes la última', [1, 0]],
    ['la primera no contesta', [1]]
  ]
  const PLACES: Array<[string, string, boolean]> = [
    ['misma carpeta', ONE, false],
    ['otra carpeta', TWO, false],
    ['misma carpeta en otro modo', ONE, true]
  ]
  const FIRST: Array<[string, () => unknown]> = [
    ['abrir A', () => pin('a', ONE)],
    ['seguir en otra carpeta', () => goOn(ONE)]
  ]
  const CASES = FIRST.flatMap(([first, go]) =>
    PLACES.flatMap(([place, folder, full]) => ORDERS.map(([order, seq]) => [first, place, order, go, folder, full, seq] as const))
  )

  it.each(CASES)('%s y luego abrir B: %s, %s', async (_first, _place, _order, go, folder, full, seq) => {
    act(() => C.useTasks.setState({ draft: 'mi borrador' }))
    await go()
    pin('b', folder, full)
    await settled()
    expect(held).toHaveLength(2)
    await answer(...seq)
    expect(at()).toMatchObject({ folder, fullAccess: full, activeTaskId: 'b', phase: 'ready', draft: 'mi borrador' })
    expect(sends()).toEqual([])
  })

  it.each(CASES.filter(([, , , , , full]) => !full))(
    '%s y luego seguir en otra carpeta: %s, %s',
    async (_first, _place, _order, go, folder, _full, seq) => {
      await go()
      // Lo pide desde la tarea que está viendo, ya sin conexión.
      act(() => C.useTasks.setState({ activeTaskId: 's' }))
      await goOn(folder)
      expect(held).toHaveLength(2)
      await answer(...seq)
      expect(at()).toMatchObject({ folder, activeTaskId: null, phase: 'ready', draft: PROMPT })
    }
  )

  it.each([
    ['Nueva tarea', () => act(() => A.newTask()), null],
    ['otra tarea de la lista', () => act(() => A.openTask('otra')), 'otra']
  ])('abrir A y pulsar %s antes de que conecte', async (_name, go, seat) => {
    act(() => C.useTasks.setState({ draft: 'mi borrador' }))
    pin('a', ONE)
    await go()
    await answer(0)
    expect(at()).toMatchObject({ folder: ONE, activeTaskId: seat, phase: 'ready', draft: 'mi borrador' })
  })

  it('seguir en otra carpeta no pisa lo que la persona escribe mientras conecta', async () => {
    await goOn(ONE)
    act(() => C.useTasks.setState({ draft: 'algo nuevo' }))
    await answer(0)
    expect(at()).toMatchObject({ folder: ONE, activeTaskId: null, draft: 'algo nuevo' })
  })

  it.each([
    ['la última falla y la primera llega tarde', [[1, 'error'], 0]],
    ['la primera llega y la última falla', [0, [1, 'error']]]
  ] as Array<[string, Array<number | [number, 'error']>]>)('%s: se ve el error de la última y no se abre ninguna', async (_name, seq) => {
    act(() => C.useTasks.setState({ draft: 'mi borrador' }))
    pin('a', ONE)
    pin('b', TWO)
    await answer(...seq)
    expect(at()).toMatchObject({ folder: TWO, activeTaskId: null, phase: 'error', draft: 'mi borrador' })
    expect(C.useTasks.getState().error).toContain(`no arrancó ${disk('/dos')}`)
  })

  it.each([[[[0, 'error'], 1]], [[1, [0, 'error']]]] as Array<[Array<number | [number, 'error']>]>)(
    'si falla la primera, la última se abre igual: %j',
    async (seq) => {
      pin('a', ONE)
      pin('b', ONE)
      await answer(...seq)
      expect(at()).toMatchObject({ folder: ONE, activeTaskId: 'b', phase: 'ready' })
      expect(C.useTasks.getState().error).toBeNull()
    }
  )

  it.each(ORDERS)('los adjuntos de la carpeta actual se quedan al reabrir dos tareas suyas: %s', async (_name, seq) => {
    const mine = unsent()
    act(() => C.useTasks.setState({ phase: 'error', conn: null, client: null }))
    pin('a', DIR)
    pin('b', DIR)
    await answer(...seq)
    expect(at()).toMatchObject({ ...mine, folder: DIR, activeTaskId: 'b', phase: 'ready' })
  })

  it('quien esperaba la primera termina aunque main no conteste nunca', async () => {
    let done = false
    act(() => void A.openTaskAnywhere({ sessionId: 'a', folder: ONE, fullAccess: false }).then(() => (done = true)))
    await settled()
    pin('b', TWO)
    await settled()
    expect(done).toBe(true)
  })

  it.each([ONE, TWO])('el índice de chats: abrir A y luego B en %s', async (folder) => {
    const { openIndexedChat } = await import('./chatIndexOpen')
    const { useChatIndex } = await import('./chatIndex')
    const chat = (sessionId: string, where: string) => ({ sessionId, folder: where, title: sessionId, updatedAt: 1 }) as never
    act(() => void openIndexedChat(chat('a', ONE)))
    act(() => void openIndexedChat(chat('b', folder)))
    await settled()
    expect(useChatIndex.getState().opening).toMatchObject({ sessionId: 'b' })
    await answer(...held.map((_, i) => i).reverse())
    expect(at()).toMatchObject({ folder, activeTaskId: 'b', phase: 'ready' })
    expect(useChatIndex.getState()).toMatchObject({ opening: null, error: null })
  })

  it.each([
    [
      'un aviso',
      async () => void (await import('../../../app/tasks-runtime')).openTasksTarget({ id: 'a', directory: ONE, fullAccess: false })
    ],
    [
      'un chat del índice',
      async () => void (await import('./chatIndexOpen')).openIndexedChat({ sessionId: 'a', folder: ONE, title: 'a', updatedAt: 1 } as never)
    ]
  ])('%s y luego una fijada de la misma carpeta', async (_name, go) => {
    await act(go)
    await settled()
    pin('b', ONE)
    await answer(1, 0)
    expect(at()).toMatchObject({ folder: ONE, activeTaskId: 'b', phase: 'ready' })
    expect((await import('./chatIndex')).useChatIndex.getState().error).toBeNull()
  })

  describe('lo que se espera antes de conectar', () => {
    it.each([
      ['aprobar una carpeta nueva', 'tasks:approveFolder', { path: disk('/nueva'), approvedAt: 1 }],
      ['soltar una carpeta', 'tasks:folders:check', { ok: true, normalized: ONE }]
    ])('%s y abrir B mientras main contesta', async (name, step, value) => {
      const hold = Promise.withResolvers<unknown>()
      ipc[step] = hold.promise
      act(() => {
        if (name.startsWith('aprobar')) {
          C.useTasks.setState({ pendingApproval: disk('/nueva') })
          void A.approvePending()
        } else void A.dropFolder(ONE)
      })
      await settled()
      pin('b', TWO)
      await answer(0)
      hold.resolve(value)
      await settled()
      expect(held).toHaveLength(1)
      expect(at()).toMatchObject({ folder: TWO, activeTaskId: 'b', phase: 'ready' })
      expect(C.useTasks.getState().pendingApproval).toBeNull()
    })

    it('el texto de «Seguir en otra carpeta» no aparece en otra carpeta que se apruebe después', async () => {
      ipc['tasks:approveFolder'] = { path: disk('/tercera'), approvedAt: 1 }
      await goOn(disk('/nueva'))
      expect(C.useTasks.getState().pendingApproval).toBe(disk('/nueva'))
      ipc['tasks:pickFolder'] = disk('/tercera')
      await act(() => A.chooseFolder())
      act(() => void A.approvePending())
      await settled()
      await answer(0)
      expect(at()).toMatchObject({ folder: disk('/tercera'), phase: 'ready', draft: '' })
    })
  })

  describe('cambio de modo', () => {
    it.each(ORDERS)('pasar a Control total y abrir B en el aislado: %s', async (_name, seq) => {
      const mine = unsent()
      act(() => void A.setAccessMode(true))
      await settled()
      pin('b', DIR)
      await settled()
      await answer(...seq)
      expect(at()).toMatchObject({ ...mine, folder: DIR, fullAccess: false, activeTaskId: 'b', phase: 'ready' })
      expect(C.useTasks.getState().changingApproval).toBe(false)
    })

    it('pasar a Control total y abrir una tarea de otra carpeta: el texto la acompaña', async () => {
      unsent()
      act(() => void A.setAccessMode(true))
      await settled()
      pin('b', ONE)
      await answer(1, 0)
      expect(at()).toMatchObject({
        folder: ONE,
        fullAccess: false,
        activeTaskId: 'b',
        phase: 'ready',
        draft: 'mi borrador',
        attachments: []
      })
    })

    it('volver al aislado y abrir otra tarea antes de que conecte: ni se cambia de tarea ni se pierde lo del aislado', async () => {
      const mine = unsent('en el aislado')
      act(() => void A.setAccessMode(true))
      await settled()
      await answer(0)
      act(() => void A.setAccessMode(false))
      await settled()
      await act(() => A.openTask('otra'))
      await answer(1)
      expect(at()).toMatchObject({ ...mine, fullAccess: false, activeTaskId: 'otra', phase: 'ready' })
    })

    it.each([
      ['abrir otra tarea', () => act(() => A.openTask('otra')), 'otra'],
      ['pulsar Nueva tarea', () => act(() => A.newTask()), null]
    ])('%s mientras se retira el Control total no deja la app sin conexión', async (_name, go, seat) => {
      act(() => void A.setAccessMode(true))
      await settled()
      await answer(0)
      const revoke = Promise.withResolvers<unknown>()
      ipc['tasks:revokeFullAccess'] = revoke.promise
      act(() => void A.setAccessMode(false))
      await settled()
      await go()
      revoke.resolve(null)
      await settled()
      await answer(1)
      expect(at()).toMatchObject({ folder: DIR, fullAccess: false, phase: 'ready' })
      if (seat === null) expect(at().activeTaskId).toBeNull()
    })
  })

  describe('con un motor que se reinicia', () => {
    it('el panel termina mientras A conecta y luego se abre B', async () => {
      const hold = Promise.withResolvers<unknown>()
      ipc['tasks:folders:unlink'] = hold.promise
      act(() => void A.unlinkFolder(disk('/extra')))
      await until(() => expect(channel('tasks:folders:unlink')).toHaveLength(1))
      act(() => C.useTasks.setState({ phase: 'error', conn: null, client: null }))
      const mine = unsent()
      pin('a', DIR)
      hold.resolve({ primary: DIR, linked: [], trusted: [], applied: true, restarted: true })
      await settled()
      expect(held).toHaveLength(2)
      pin('b', DIR)
      await answer(2, 1, 0)
      expect(at()).toMatchObject({ ...mine, folder: DIR, activeTaskId: 'b', phase: 'ready' })
    })

    it('el panel termina mientras A conecta, y el arranque de A no contesta: A se abre con el nuevo', async () => {
      const hold = Promise.withResolvers<unknown>()
      ipc['tasks:folders:unlink'] = hold.promise
      act(() => void A.unlinkFolder(disk('/extra')))
      await until(() => expect(channel('tasks:folders:unlink')).toHaveLength(1))
      act(() => C.useTasks.setState({ phase: 'error', conn: null, client: null }))
      pin('a', DIR)
      hold.resolve({ primary: DIR, linked: [], trusted: [], applied: true, restarted: true })
      await settled()
      await answer(1)
      expect(at()).toMatchObject({ folder: DIR, activeTaskId: 'a', phase: 'ready' })
    })

    it.each([
      ['Detener', () => click(stopButton()), null],
      ['abrir B', () => pin('b', DIR), 'b']
    ])('la continuación de «Permitir otra carpeta» en tasks:start se cancela con %s', async (_name, cancel, seat) => {
      const mine = unsent()
      act(() =>
        C.handleEvent(
          permAsked({ id: 'carpeta3', sessionID: 's', permission: 'external_directory', patterns: [`${seen(disk('/otra'))}/*`] }, SEEN)
            .event,
          SEEN
        )
      )
      await until(() => expect(button('Permitir')).toBeTruthy())
      click(button('Permitir'))
      await until(() => expect(held).toHaveLength(1))
      expect(stopButton()?.disabled).toBe(false)
      cancel()
      await answer(...held.map((_, i) => i).reverse())
      expect(sends()).toEqual([])
      expect(stopButton()).toBeNull()
      expect(at()).toMatchObject({ ...mine, folder: DIR, activeTaskId: seat, phase: 'ready' })
    })
  })

  describe('con comprobaciones de carpeta en espera', () => {
    /** Lecturas de carpeta pedidas a macOS, en orden. Cada una contesta cuando lo diga el caso. */
    let checks: Array<{ dir: string; end: (status?: string) => Promise<void> }>
    let resets: string[]
    const api = (window as unknown as { api: Record<string, unknown> }).api
    const NEW = disk('/nueva')
    const pending = () => C.useTasks.getState().pendingApproval
    const card = () => view.host.textContent?.includes(t('code.folderAccess.title'))
    const startAll = async (): Promise<void> => {
      for (let i = 0; i < held.length; i++) await answer(i)
    }
    const run = (go: () => unknown) => async (): Promise<void> => {
      act(() => void go())
      await settled()
    }
    const list = (dir: string) => run(() => A.selectFolderChecked(dir))
    const drop = (dir: string) => run(() => A.dropFolder(dir))
    const choose = (dir: string | null) =>
      run(() => {
        ipc['tasks:pickFolder'] = dir
        return A.chooseFolder()
      })
    const WAYS: Array<[string, (dir: string) => () => Promise<void>]> = [
      ['de la lista', list],
      ['soltada', drop],
      ['del selector', choose]
    ]

    beforeEach(() => {
      checks = []
      resets = []
      ipc['tasks:folders:check'] = ({ path }: { path: string }) => ({ ok: true, normalized: path })
      api.code = {
        git: { status: () => undefined },
        dialog: {
          checkFolderAccess: (dir: string) =>
            new Promise((resolve) =>
              checks.push({
                dir,
                end: async (status = 'granted') => {
                  resolve({ status, canReset: false })
                  await settled()
                }
              })
            ),
          resetFolderPermission: async (dir: string) => (resets.push(dir), { result: 'reset' })
        }
      }
    })
    afterEach(async () => {
      for (const c of checks) await c.end()
      delete api.code
      act(() => access.setBlockedFolder(null))
    })

    const PAIRS = WAYS.flatMap(([a, one]) =>
      WAYS.flatMap(([b, two]) =>
        [
          ['contesta antes la primera', [0, 1]],
          ['contesta antes la última', [1, 0]]
        ].map(([order, seq]) => [a, b, order, one, two, seq] as [string, string, string, typeof list, typeof list, number[]])
      )
    )
    it.each(PAIRS)('una %s y luego otra %s: %s', async (_a, _b, _order, one, two, seq) => {
      act(() => C.useTasks.setState({ draft: 'mi borrador' }))
      await one(ONE)()
      await two(TWO)()
      expect(checks.map((c) => c.dir)).toEqual([ONE, TWO])
      for (const i of seq) await checks[i].end()
      await startAll()
      expect(at()).toMatchObject({ folder: TWO, activeTaskId: null, phase: 'ready', draft: 'mi borrador' })
    })

    it.each([
      ['la primera', [0, 1]],
      ['la última', [1, 0]]
    ])('dos soltadas que main aún valida: contesta antes %s', async (_name, seq) => {
      const valid: Array<() => void> = []
      ipc['tasks:folders:check'] = ({ path }: { path: string }) =>
        new Promise((resolve) => valid.push(() => resolve({ ok: true, normalized: path })))
      await drop(ONE)()
      await drop(TWO)()
      for (const i of seq) {
        valid[i]()
        await settled()
      }
      for (const c of checks) await c.end()
      await startAll()
      expect(at()).toMatchObject({ folder: TWO, phase: 'ready' })
    })

    it.each([
      ['conocida', ONE, [0, 1]],
      ['conocida', ONE, [1, 0]],
      ['nueva', disk('/antes'), [0, 1]],
      ['nueva', disk('/antes'), [1, 0]]
    ])('una %s y luego otra sin aprobar: se pide aprobar la última (%s, %j)', async (_name, first, seq) => {
      await choose(first)()
      await choose(NEW)()
      for (const i of seq) await checks[i].end()
      await startAll()
      expect(pending()).toBe(NEW)
      expect(at()).toMatchObject({ folder: DIR, activeTaskId: 's' })
    })

    it.each([[[0, 1]], [[1, 0]]])('una sin aprobar y luego una conocida: no queda la pregunta de la primera (%j)', async (seq) => {
      await choose(NEW)()
      await list(ONE)()
      for (const i of seq) await checks[i].end()
      await startAll()
      expect(at()).toMatchObject({ folder: ONE, phase: 'ready' })
      expect(pending()).toBeNull()
    })

    it('comprobar una y pedir «Seguir en otra carpeta» en una sin aprobar', async () => {
      await list(ONE)()
      await goOn(NEW)
      await checks[0].end()
      await startAll()
      expect(pending()).toBe(NEW)
      expect(at()).toMatchObject({ folder: DIR, activeTaskId: 's' })
    })

    it.each([[[0, 1]], [[1, 0]]])('si macOS niega la primera, no deja su tarjeta sobre la última (%j)', async (seq) => {
      await list(ONE)()
      await list(TWO)()
      for (const i of seq) await checks[i].end(i === 0 ? 'denied' : 'granted')
      await startAll()
      expect(at()).toMatchObject({ folder: TWO, phase: 'ready' })
      expect(access.getBlockedFolder()).toBeNull()
      expect(card()).toBe(false)
    })

    it.each([[[0, 1]], [[1, 0]]])('si macOS niega la última, queda su tarjeta y no se va a la primera (%j)', async (seq) => {
      await list(ONE)()
      await list(TWO)()
      for (const i of seq) await checks[i].end(i === 1 ? 'denied' : 'granted')
      await startAll()
      expect(access.getBlockedFolder()).toMatchObject({ dir: TWO, reason: 'denied' })
      expect(card()).toBe(true)
      expect(at()).toMatchObject({ folder: DIR, activeTaskId: 's' })
    })

    it('una abandonada que macOS niega tarde no deja tarjeta sobre la tarea que se abrió', async () => {
      await list(ONE)()
      pin('b', TWO)
      await answer(0)
      await checks[0].end('denied')
      expect(at()).toMatchObject({ folder: TWO, activeTaskId: 'b' })
      expect(access.getBlockedFolder()).toBeNull()
    })

    it.each([
      ['main la rechaza', () => ({ ok: false, reason: 'carpeta prohibida' })],
      [
        'main falla',
        () => {
          throw new Error('carpeta prohibida')
        }
      ]
    ])('una soltada y abandonada: %s tarde y no se ve su error en la última', async (_name, reply) => {
      const hold = Promise.withResolvers<void>()
      ipc['tasks:folders:check'] = () => hold.promise.then(reply)
      await drop(ONE)()
      pin('b', TWO)
      await answer(0)
      hold.resolve()
      await settled()
      expect(at()).toMatchObject({ folder: TWO, activeTaskId: 'b', phase: 'ready' })
      expect(C.useTasks.getState().error).toBeNull()
    })

    it('control: una soltada que main rechaza sí dice por qué', async () => {
      ipc['tasks:folders:check'] = { ok: false, reason: 'carpeta prohibida' }
      await drop(ONE)()
      expect(C.useTasks.getState().error).toBe('carpeta prohibida')
    })

    describe('cancelar el selector no cuenta', () => {
      const CANCEL: Array<[string, () => Promise<void>]> = [
        ['Elegir carpeta', choose(null)],
        ['Seguir en otra carpeta', () => goOn(null as never)]
      ]
      it.each(CANCEL)('%s: la carpeta que se comprobaba se abre igual', async (_name, cancel) => {
        await list(ONE)()
        await cancel()
        await checks[0].end()
        await startAll()
        expect(at()).toMatchObject({ folder: ONE, phase: 'ready' })
      })
      it.each(CANCEL)('%s: la tarea que se abría se abre igual', async (_name, cancel) => {
        pin('a', ONE)
        await cancel()
        await answer(0)
        expect(at()).toMatchObject({ folder: ONE, activeTaskId: 'a', phase: 'ready' })
      })
      it.each(CANCEL)('%s: la tarea nueva sigue delante con su texto', async (_name, cancel) => {
        act(() => A.newTask())
        act(() => C.useTasks.setState({ draft: 'para la nueva' }))
        await cancel()
        expect(at()).toMatchObject({ folder: DIR, activeTaskId: null, phase: 'ready', draft: 'para la nueva' })
      })
    })

    describe('aprobar una carpeta que main tarda en registrar', () => {
      let grant: PromiseWithResolvers<unknown>
      beforeEach(async () => {
        grant = Promise.withResolvers()
        ipc['tasks:approveFolder'] = () => grant.promise
        act(() => C.useTasks.setState({ pendingApproval: NEW }))
        await run(() => A.approvePending())()
      })
      it.each([['antes'], ['después']])('y soltar una conocida: main contesta %s', async (when) => {
        await drop(ONE)()
        if (when === 'antes') {
          grant.resolve({ path: NEW, approvedAt: 1 })
          await settled()
        }
        await checks[0].end()
        grant.resolve({ path: NEW, approvedAt: 1 })
        await settled()
        await startAll()
        expect(at()).toMatchObject({ folder: ONE, phase: 'ready' })
        expect(pending()).toBeNull()
      })
      it.each([
        ['la registra', () => grant.resolve({ path: NEW, approvedAt: 1 })],
        ['falla', () => grant.reject(new Error('no se pudo'))]
      ])('y soltar otra sin aprobar: main %s y no se cierra la pregunta de la última', async (_name, end) => {
        await drop(disk('/otra-nueva'))()
        await checks[0].end()
        end()
        await settled()
        await startAll()
        expect(pending()).toBe(disk('/otra-nueva'))
        expect(at()).toMatchObject({ folder: DIR, activeTaskId: 's' })
      })
    })

    describe('algo anterior termina de conectar mientras se comprueba la última', () => {
      it.each([
        ['una fijada', () => pin('a', ONE)],
        [
          'un aviso',
          async () => void (await import('../../../app/tasks-runtime')).openTasksTarget({ id: 'a', directory: ONE, fullAccess: false })
        ],
        [
          'un chat del índice',
          async () =>
            void (await import('./chatIndexOpen')).openIndexedChat({ sessionId: 'a', folder: ONE, title: 'a', updatedAt: 1 } as never)
        ],
        ['«Seguir en otra carpeta»', () => goOn(ONE)]
      ])('%s', async (_name, go) => {
        await go()
        await settled()
        await list(TWO)()
        await answer(0)
        await checks[0].end()
        await startAll()
        expect(at()).toMatchObject({ folder: TWO, activeTaskId: null, phase: 'ready' })
      })

      it('un aviso antiguo no pisa el texto que llega ni la carpeta elegida después', async () => {
        const { openTasksTarget } = await import('../../../app/tasks-runtime')
        act(() => void openTasksTarget({ id: 'a', directory: ONE, fullAccess: true }))
        await settled()
        await list(TWO)()
        await checks[0].end()
        lands('lo que escribo')
        await answer(1, 0)
        expect(at()).toMatchObject({ folder: TWO, fullAccess: false, activeTaskId: null, phase: 'ready', draft: 'lo que escribo' })
      })
    })

    it.each([['antes'], ['después']])('retirar el Control total y elegir una carpeta: main contesta %s que macOS', async (when) => {
      act(() => void A.setAccessMode(true))
      await settled()
      await answer(0)
      act(() => C.useTasks.setState({ draft: 'mi borrador' }))
      const revoke = Promise.withResolvers<unknown>()
      ipc['tasks:revokeFullAccess'] = revoke.promise
      act(() => void A.setAccessMode(false))
      await settled()
      await list(ONE)()
      if (when === 'antes') {
        revoke.resolve(null)
        await settled()
      }
      await checks[0].end()
      revoke.resolve(null)
      await settled()
      for (let i = 1; i < held.length; i++) await answer(i)
      expect(at()).toMatchObject({ folder: ONE, fullAccess: false, phase: 'ready', draft: 'mi borrador' })
      expect(C.useTasks.getState().changingApproval).toBe(false)
    })
  })

  describe('el botón + de un grupo', () => {
    let groups: Mounted
    const plus = (folder: string): void =>
      click(groups.host.querySelector(`button[aria-label="${t('tasks.groups.newIn', { name: folder.slice(disk('/').length) })}"]`))
    beforeEach(async () => {
      groups = mount(createElement(FolderGroups))
      await settled()
    })
    afterEach(() => groups.unmount())

    it('empieza una tarea en su carpeta con lo que había escrito', async () => {
      act(() => C.useTasks.setState({ draft: 'mi borrador' }))
      plus(ONE)
      await answer(0)
      expect(at()).toMatchObject({ folder: ONE, activeTaskId: null, phase: 'ready', draft: 'mi borrador' })
    })
    it.each(ORDERS)('+ y luego abrir B: %s', async (_name, seq) => {
      plus(ONE)
      pin('b', ONE)
      await answer(...seq)
      expect(at()).toMatchObject({ folder: ONE, activeTaskId: 'b', phase: 'ready' })
    })
    it.each(ORDERS)('abrir A y luego +: %s', async (_name, seq) => {
      pin('a', ONE)
      plus(ONE)
      await answer(...seq)
      expect(at()).toMatchObject({ folder: ONE, activeTaskId: null, phase: 'ready' })
    })
    it.each(ORDERS)('+ en una y luego + en otra: %s', async (_name, seq) => {
      plus(ONE)
      plus(TWO)
      await answer(...seq)
      expect(at()).toMatchObject({ folder: TWO, activeTaskId: null, phase: 'ready' })
    })
    it('si no conecta, se ve el error, se conserva el texto y otro + vuelve a intentarlo', async () => {
      act(() => C.useTasks.setState({ draft: 'mi borrador' }))
      plus(ONE)
      await answer([0, 'error'])
      expect(at()).toMatchObject({ folder: ONE, activeTaskId: null, phase: 'error', draft: 'mi borrador' })
      expect(view.host.textContent).toContain(`no arrancó ${disk('/uno')}`)
      plus(ONE)
      await answer(1)
      expect(at()).toMatchObject({ folder: ONE, activeTaskId: null, phase: 'ready', draft: 'mi borrador' })
      expect(C.useTasks.getState().error).toBeNull()
    })
    it.each([[[[0, 'error'], 1]], [[1, [0, 'error']]]] as Array<[Array<number | [number, 'error']>]>)(
      'si falla y la persona ya se fue, su error no la sigue: %j',
      async (seq) => {
        plus(ONE)
        pin('b', TWO)
        await answer(...seq)
        expect(at()).toMatchObject({ folder: TWO, activeTaskId: 'b', phase: 'ready' })
        expect(C.useTasks.getState().error).toBeNull()
      }
    )
    it('termina de conectar mientras se comprueba una carpeta soltada después', async () => {
      const hold = Promise.withResolvers<unknown>()
      ipc['tasks:folders:check'] = hold.promise
      plus(ONE)
      act(() => void A.dropFolder(TWO))
      await answer(0)
      hold.resolve({ ok: true, normalized: TWO })
      await settled()
      for (let i = 1; i < held.length; i++) await answer(i)
      expect(at()).toMatchObject({ folder: TWO, activeTaskId: null, phase: 'ready' })
    })
  })

  describe('el borrador al cambiar de modo', () => {
    /** Con algo sin enviar en el aislado, pasa a Control total y pide volver. Falta que conteste el arranque 1. */
    const goBack = async () => {
      const mine = unsent('en el aislado')
      act(() => void A.setAccessMode(true))
      await settled()
      await answer(0)
      expect(at()).toMatchObject({ fullAccess: true, draft: '' })
      act(() => void A.setAccessMode(false))
      await settled()
      return mine
    }

    it('control: al volver reaparece lo que había en el aislado', async () => {
      const mine = await goBack()
      await answer(1)
      expect(at()).toMatchObject({ ...mine, fullAccess: false, activeTaskId: 's' })
    })
    it('el texto que llega mientras vuelve no se pisa, y lo anterior no se pierde', async () => {
      const mine = await goBack()
      lands('escrito mientras')
      await answer(1)
      expect(at()).toMatchObject({ ...mine, draft: 'en el aislado\n\nescrito mientras', fullAccess: false, activeTaskId: 's' })
    })
    it('lo mismo si además abre otra tarea', async () => {
      const mine = await goBack()
      lands('escrito mientras')
      act(() => void A.openTask('otra'))
      await answer(1)
      expect(at()).toMatchObject({ ...mine, draft: 'en el aislado\n\nescrito mientras', fullAccess: false, activeTaskId: 'otra' })
    })
    it('el texto que llega mientras se pasa a Control total se queda en Control total', async () => {
      const mine = unsent('en el aislado')
      act(() => void A.setAccessMode(true))
      await settled()
      lands('para Control total')
      await answer(0)
      expect(at()).toMatchObject({ fullAccess: true, draft: 'para Control total', attachments: [] })
      expect(C.useTasks.getState().returnTask).toMatchObject({ ...mine, activeTaskId: 's' })
    })
    it('si main niega el Control total, el texto que llegó se suma a lo que había', async () => {
      const mine = unsent('en el aislado')
      act(() => void A.setAccessMode(true))
      await settled()
      lands('escrito mientras')
      held[0].refuse(new Error(FULL_ACCESS_NOT_GRANTED))
      await settled()
      await answer(1)
      expect(at()).toMatchObject({ ...mine, draft: 'en el aislado\n\nescrito mientras', fullAccess: false, activeTaskId: 's' })
    })
    it('si el aislado no arranca al volver, lo que había allí queda en la caja y sigue tras reintentar', async () => {
      const { draft, attachments, elements } = await goBack()
      await answer([1, 'error'])
      expect(at()).toMatchObject({ draft, attachments, elements, fullAccess: false, phase: 'error' })
      act(() => void A.selectFolderChecked(DIR))
      await settled()
      await answer(2)
      expect(at()).toMatchObject({ draft, attachments, elements, fullAccess: false, phase: 'ready' })
    })
    it('si Control total no arranca y se reintenta, lo del aislado reaparece al volver', async () => {
      const mine = unsent('en el aislado')
      act(() => void A.setAccessMode(true))
      await settled()
      await answer([0, 'error'])
      act(() => void A.selectFolderChecked(DIR))
      await settled()
      await answer(1)
      expect(at()).toMatchObject({ fullAccess: true, phase: 'ready', draft: '' })
      act(() => void A.setAccessMode(false))
      await settled()
      await answer(2)
      expect(at()).toMatchObject({ ...mine, fullAccess: false, activeTaskId: 's' })
    })
    it('si la tarea ya no está al volver, lo que había sin enviar no se pierde', async () => {
      const mine = await goBack()
      bus.engine = (url: string) => {
        const e = engine(url)
        return { ...e, session: { ...e.session, list: async () => ({ data: [makeSession('otra', SEEN)] }) } }
      }
      await answer(1)
      expect(at()).toMatchObject({ ...mine, fullAccess: false, phase: 'ready' })
    })
    it('abrir una tarea de otra carpeta con texto recién llegado: viajan los dos textos', async () => {
      unsent('en el aislado')
      act(() => void A.setAccessMode(true))
      await settled()
      lands('escrito mientras')
      pin('b', ONE)
      await answer(1, 0)
      expect(at()).toMatchObject({ folder: ONE, activeTaskId: 'b', draft: 'en el aislado\n\nescrito mientras', attachments: [] })
    })
  })

  it('mientras cambia de modo la caja, adjuntar y enviar están bloqueados, y al terminar se liberan', async () => {
    act(() => void A.setAccessMode(true))
    await settled()
    expect(C.useTasks.getState().changingApproval).toBe(true)
    expect(box()?.disabled).toBe(true)
    expect(sendButton()?.disabled ?? true).toBe(true)
    expect(attachItem()?.getAttribute('aria-disabled')).toBe('true')
    await answer(0)
    expect(box()?.disabled).toBe(false)
    typeInto(box(), 'ahora sí')
    expect(at().draft).toBe('ahora sí')
  })

  /** «Adjuntar archivo o imagen» del menú +, abierto si hace falta. */
  const attachItem = (): HTMLButtonElement | null => {
    const find = () =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) =>
        b.textContent?.includes(t('code.composer.attach'))
      ) ?? null
    if (!find()) click(view.host.querySelector('[data-composer-box] button[aria-haspopup="menu"]'))
    return find()
  }

  describe('adjuntos que llegan tarde', () => {
    type Reply = { files?: unknown[]; rejected?: unknown[]; fail?: string }
    const LATE = { path: `${DIR}/tarde.txt`, relPath: 'tarde.txt', size: 1, mtime: 1 }
    let answers: Array<(reply?: Reply) => Promise<void>>
    let inserted: string[]
    const paths = () => at().attachments.map((a) => a.path)
    const hold = (shape: (r: Reply) => unknown) => () =>
      new Promise((resolve, reject) =>
        answers.push(async (r = { files: [LATE] }) => {
          if (r.fail) reject(new Error(r.fail))
          else resolve(shape(r))
          await settled()
        })
      )
    const attach = async (): Promise<void> => {
      click(attachItem())
      await settled()
    }
    /** Pega con texto corto: main mira si en el portapapeles hay archivos. */
    const paste = async (): Promise<void> => {
      expect(box()?.disabled).toBe(false)
      const e = new Event('paste', { bubbles: true, cancelable: true })
      Object.assign(e, { clipboardData: { types: ['text/plain'], items: [], files: [], getData: () => 'texto pegado' } })
      act(() => void box()!.dispatchEvent(e))
      await settled()
    }
    const WAYS: Array<[string, () => Promise<void>]> = [
      ['adjuntar', attach],
      ['pegar', paste]
    ]
    const show = async (id: string): Promise<void> => {
      act(() => void A.openTask(id))
      await settled()
    }
    /** Lo mismo que pulsarla en «Fijadas», donde una tarea ya cargada sale con su propio título. */
    const reopen = (id: string, folder: string): void => act(() => void A.openTaskAnywhere({ sessionId: id, folder, fullAccess: false }))
    /** Vuelve a la tarea A desde donde esté y contesta los arranques que pida. */
    const backTo = async (id: string, folder = DIR): Promise<void> => {
      const from = held.length
      reopen(id, folder)
      await settled()
      for (let i = from; i < held.length; i++) await answer(i)
    }

    beforeEach(() => {
      answers = []
      inserted = []
      ipc['tasks:importFiles'] = hold((r) => r.files ?? [])
      ipc['tasks:pasteFromClipboard'] = hold((r) => ({ files: r.files ?? [], rejected: r.rejected ?? [] }))
      document.execCommand = ((_c: string, _u: boolean, text: string) => inserted.push(text) > 0) as never
    })
    afterEach(async () => {
      for (const a of answers) await a({})
      delete (document as unknown as Record<string, unknown>).execCommand
    })

    describe.each(WAYS)('%s', (_way, start) => {
      it('control: sin moverse se añade una vez, sin repetir y sin tocar el resto', async () => {
        const mine = unsent()
        await start()
        await answers[0]()
        await start()
        await answers[1]()
        expect(at()).toMatchObject({ draft: mine.draft, elements: mine.elements, activeTaskId: 's' })
        expect(paths()).toEqual([FILE.path, LATE.path])
        expect(inserted).toEqual([])
      })
      it('control: cancelar o no tener archivos no añade nada', async () => {
        await start()
        await answers[0]({})
        expect(paths()).toEqual([])
      })

      it('pasar a otra tarea: no llega a ella, y espera en la suya', async () => {
        await start()
        await show('otra')
        await answers[0]()
        expect(paths()).toEqual([])
        await show('s')
        expect(paths()).toEqual([LATE.path])
        await show('otra')
        await show('s')
        expect(paths()).toEqual([LATE.path])
      })
      it('ir a otra tarea y volver antes de que conteste', async () => {
        await start()
        await show('otra')
        await show('s')
        await answers[0]()
        expect(paths()).toEqual([LATE.path])
      })

      it.each([
        ['conectada', true],
        ['aún conectando', false]
      ])('pasar a otra carpeta (%s): no llega a ella, y espera en la suya', async (_name, ready) => {
        await start()
        pin('b', ONE)
        await settled()
        if (ready) await answer(0)
        await answers[0]()
        if (!ready) await answer(0)
        expect(at()).toMatchObject({ folder: ONE, activeTaskId: 'b', phase: 'ready', attachments: [] })
        await backTo('s')
        expect(at()).toMatchObject({ folder: DIR, activeTaskId: 's', phase: 'ready' })
        expect(paths()).toEqual([LATE.path])
      })
      it.each([
        ['ya en ella', true],
        ['aún conectando', false]
      ])('ir a otra carpeta y volver: contesta %s', async (_name, ready) => {
        await start()
        pin('b', ONE)
        await answer(0)
        reopen('s', DIR)
        await settled()
        if (ready) await answer(1)
        await answers[0]()
        if (!ready) await answer(1)
        expect(at()).toMatchObject({ folder: DIR, activeTaskId: 's', phase: 'ready' })
        expect(paths()).toEqual([LATE.path])
      })

      it.each([
        ['ya en Control total', true],
        ['mientras cambia', false]
      ])('cambiar de modo: contesta %s y espera en el aislado con lo que había', async (_name, ready) => {
        const mine = unsent()
        await start()
        act(() => void A.setAccessMode(true))
        await settled()
        if (ready) await answer(0)
        await answers[0]()
        if (!ready) await answer(0)
        expect(at()).toMatchObject({ fullAccess: true, phase: 'ready', draft: '', attachments: [], elements: [] })
        act(() => void A.setAccessMode(false))
        await settled()
        await answer(1)
        expect(at()).toMatchObject({ draft: mine.draft, elements: mine.elements, fullAccess: false, activeTaskId: 's' })
        expect(paths()).toEqual([FILE.path, LATE.path])
      })
      it('cambiar de modo y volver antes de que conteste', async () => {
        await start()
        act(() => void A.setAccessMode(true))
        await settled()
        await answer(0)
        act(() => void A.setAccessMode(false))
        await settled()
        await answer(1)
        await answers[0]()
        expect(at()).toMatchObject({ fullAccess: false, activeTaskId: 's' })
        expect(paths()).toEqual([LATE.path])
      })

      it('desde una tarea nueva, abrir otra: no llega a ella, y espera en la nueva', async () => {
        act(() => A.newTask())
        await start()
        await show('otra')
        await answers[0]()
        expect(paths()).toEqual([])
        act(() => A.newTask())
        await settled()
        expect(at().activeTaskId).toBeNull()
        expect(paths()).toEqual([LATE.path])
      })
      it('desde una tarea nueva: contesta mientras se abre otra de la misma carpeta, que aún no está delante', async () => {
        act(() => A.newTask())
        await start()
        act(() => C.useTasks.setState({ phase: 'error', conn: null, client: null }))
        reopen('otra', DIR)
        await settled()
        await answers[0]()
        await answer(0)
        expect(at()).toMatchObject({ activeTaskId: 'otra', phase: 'ready', attachments: [] })
        act(() => A.newTask())
        await settled()
        expect(paths()).toEqual([LATE.path])
      })
      it.each([
        ['y quedarse en ella', false],
        ['y empezar otra nueva', true]
      ])('desde una tarea nueva, enviar %s: es de la que se envió', async (_name, again) => {
        act(() => A.newTask())
        act(() => C.useTasks.setState({ draft: 'primer mensaje' }))
        await start()
        click(sendButton())
        await until(() => expect(at().activeTaskId).toBe('nueva'))
        if (again) act(() => A.newTask())
        await answers[0]()
        expect(paths()).toEqual(again ? [] : [LATE.path])
        if (again) await show('nueva')
        expect(paths()).toEqual([LATE.path])
        expect(prompts).toHaveLength(1)
      })
      it('desde una tarea nueva, si el envío se rechaza el archivo sigue siendo de la nueva', async () => {
        act(() => A.newTask())
        act(() => C.useTasks.setState({ draft: 'primer mensaje' }))
        await start()
        onPrompt = Promise.resolve({ error: { name: 'x', data: { message: 'rechazado' } } })
        click(sendButton())
        await settled()
        expect(prompts).toHaveLength(1)
        await answers[0]()
        expect(at()).toMatchObject({ activeTaskId: null, draft: 'primer mensaje' })
        expect(paths()).toEqual([LATE.path])
      })
      it('desde una tarea nueva, cambiar de modo: el borrador pasa entero, y lo que llega tarde también', async () => {
        act(() => A.newTask())
        const mine = unsent()
        await start()
        act(() => void A.setAccessMode(true))
        await settled()
        await answers[0]()
        await answer(0)
        expect(at()).toMatchObject({ draft: mine.draft, elements: mine.elements, fullAccess: true, activeTaskId: null })
        expect(paths()).toEqual([FILE.path, LATE.path])
      })

      it('el panel reinicia el motor mientras tanto: sigue siendo la misma tarea', async () => {
        const link = Promise.withResolvers<unknown>()
        ipc['tasks:folders:unlink'] = link.promise
        await start()
        act(() => void A.unlinkFolder(disk('/extra')))
        link.resolve({ primary: DIR, linked: [], trusted: [], applied: true, restarted: true })
        await settled()
        await answers[0]()
        await answer(0)
        expect(at()).toMatchObject({ activeTaskId: 's', phase: 'ready' })
        expect(paths()).toEqual([LATE.path])
      })

      it('si falla tarde, el error no aparece en la otra tarea', async () => {
        await start()
        await show('otra')
        await answers[0]({ fail: 'no se pudo copiar' })
        expect(view.host.textContent).not.toContain('no se pudo copiar')
        expect(inserted).toEqual([])
      })
    })

    it('control: si falla sin moverse, el error se ve', async () => {
      await attach()
      await answers[0]({ fail: 'no se pudo copiar' })
      expect(view.host.textContent).toContain('no se pudo copiar')
    })
    it('pegar sin archivos inserta el texto donde se pegó, no en la otra tarea', async () => {
      await paste()
      await answers[0]({})
      expect(inserted).toEqual(['texto pegado'])
      await paste()
      await show('otra')
      await answers[1]({})
      expect(inserted).toEqual(['texto pegado'])
    })
    it('los rechazos del pegado no aparecen en la otra tarea', async () => {
      await paste()
      await answers[0]({ rejected: [{ name: 'raro.bin', reason: 'blockedType' }] })
      expect(view.host.textContent).toContain('raro.bin')
      await paste()
      await show('otra')
      await answers[1]({ rejected: [{ name: 'ajeno.bin', reason: 'blockedType' }] })
      expect(view.host.textContent).not.toContain('ajeno.bin')
    })

    describe('soltar un archivo', () => {
      const dropOne = async (): Promise<void> => {
        ipc['tasks:attachDroppedFile'] = hold((r) => (r.files ?? [LATE])[0])
        const { attachDroppedFiles } = await import('./drop-files')
        act(() => void attachDroppedFiles([{ name: 'tarde.txt', size: 1, arrayBuffer: async () => new ArrayBuffer(1) } as File]))
        await until(() => expect(answers).toHaveLength(1))
      }
      it('y cambiar de modo desde una tarea nueva: llega al borrador, que pasó con la persona', async () => {
        act(() => A.newTask())
        await dropOne()
        act(() => void A.setAccessMode(true))
        await settled()
        await answer(0)
        await answers[0]()
        expect(at()).toMatchObject({ fullAccess: true, activeTaskId: null })
        expect(paths()).toEqual([LATE.path])
      })
      it('desde una tarea nueva que se envía, y empezar otra: no llega a la segunda', async () => {
        act(() => A.newTask())
        act(() => C.useTasks.setState({ draft: 'primer mensaje' }))
        await dropOne()
        click(sendButton())
        await until(() => expect(at().activeTaskId).toBe('nueva'))
        act(() => A.newTask())
        await answers[0]()
        expect(paths()).toEqual([])
      })
    })
  })

  /** Micrófono, grabadora y transcripción ficticios. La persona usa el botón de siempre; `heard` contesta la transcripción pendiente. */
  describe('dictado que termina tarde', () => {
    const api = (window as unknown as { api: Record<string, unknown> }).api
    const SAID = 'lo dictado'
    let pending: Array<PromiseWithResolvers<string>>
    let released: number
    const mic = (label: string) => view.host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
    const frame = () => act(async () => void (await new Promise((r) => requestAnimationFrame(() => setTimeout(r)))))
    const record = async (): Promise<void> => {
      expect(mic(UI_LABELS.voiceStart)?.disabled).toBe(false)
      click(mic(UI_LABELS.voiceStart))
      await settled()
    }
    const stopRecording = async (): Promise<void> => {
      click(mic(UI_LABELS.voiceStop))
      await settled()
    }
    /** Graba y suelta: queda «Transcribiendo». */
    const dictate = async (): Promise<void> => {
      const n = pending.length
      await record()
      await stopRecording()
      expect(pending).toHaveLength(n + 1)
      expect(mic(UI_LABELS.voiceTranscribing)?.disabled).toBe(true)
    }
    const heard = async (text = SAID, i = 0): Promise<void> => {
      pending[i].resolve(text)
      await settled()
      await frame()
    }
    const type = (text: string): void => {
      expect(box()?.disabled).toBe(false)
      typeInto(box(), text)
    }
    const show = async (id: string): Promise<void> => {
      act(() => void A.openTask(id))
      await settled()
    }
    const reopen = async (id: string, folder: string, fullAccess = false): Promise<void> => {
      const from = held.length
      act(() => void A.openTaskAnywhere({ sessionId: id, folder, fullAccess }))
      await settled()
      for (let i = from; i < held.length; i++) await answer(i)
    }

    beforeEach(() => {
      pending = []
      released = 0
      vi.stubGlobal(
        'MediaRecorder',
        class {
          state = 'inactive'
          mimeType = 'audio/webm'
          ondataavailable: ((e: unknown) => void) | null = null
          onstop: (() => void) | null = null
          start(): void {
            this.state = 'recording'
          }
          stop(): void {
            this.state = 'inactive'
            this.ondataavailable?.({ data: new Blob(['ficticio']) })
            this.onstop?.()
          }
        }
      )
      vi.stubGlobal(
        'AudioContext',
        class {
          decodeAudioData = async () => ({ sampleRate: 16_000, getChannelData: () => new Float32Array(1) })
          close = async () => undefined
        }
      )
      Object.defineProperty(Blob.prototype, 'arrayBuffer', { configurable: true, value: async () => new ArrayBuffer(1) })
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => released++ }] }) }
      })
      api.extras = {
        on: () => () => undefined,
        transcribeAudio: () => {
          const p = Promise.withResolvers<string>()
          pending.push(p)
          return p.promise
        }
      }
      type('de A')
    })
    afterEach(async () => {
      pending.forEach((p) => p.resolve(''))
      await settled()
      delete api.extras
      delete (navigator as unknown as Record<string, unknown>).mediaDevices
      vi.unstubAllGlobals()
    })

    it('control: sin moverse entra una vez, con foco y cursor detrás, y no se envía solo', async () => {
      await dictate()
      await heard()
      expect(at().draft).toBe('de A lo dictado')
      expect(document.activeElement).toBe(box())
      expect(box()?.selectionStart).toBe('de A lo dictado'.length)
      expect(mic(UI_LABELS.voiceStart)?.disabled).toBe(false)
      expect(sends()).toEqual([])
    })
    it('control: si no se oyó nada, no cambia nada', async () => {
      await dictate()
      await heard('  ')
      expect(at().draft).toBe('de A')
    })
    it('lo tecleado mientras transcribe no se pisa', async () => {
      await dictate()
      type('de A y más texto')
      await heard()
      expect(at().draft).toBe('de A y más texto lo dictado')
    })
    it('entra donde está el cursor al llegar', async () => {
      await dictate()
      type('antes después')
      act(() => box()!.setSelectionRange(5, 5))
      await heard()
      expect(at().draft).toBe('antes lo dictado después')
    })
    it('lo que añade otra función mientras transcribe no se pisa', async () => {
      await dictate()
      act(() => C.useTasks.setState((s) => ({ draft: `${s.draft}\nelemento añadido` })))
      await heard()
      expect(at().draft).toBe('de A\nelemento añadido lo dictado')
    })
    it('lo borrado mientras transcribe no vuelve', async () => {
      await dictate()
      type('')
      await heard()
      expect(at().draft).toBe(SAID)
    })
    it('enviar mientras transcribe: el mensaje enviado no vuelve a la caja, y lo dictado queda sin enviar', async () => {
      await dictate()
      click(sendButton())
      await until(() => expect(prompts).toHaveLength(1))
      await settled()
      expect(at().draft).toBe('')
      await heard()
      expect(at().draft).toBe(SAID)
      expect(prompts).toHaveLength(1)
    })

    it('pasar a otra tarea: no escribe en ella ni mueve su cursor, y espera en la suya', async () => {
      await dictate()
      await show('otra')
      type('de B')
      act(() => box()!.setSelectionRange(1, 1))
      await heard()
      expect(at()).toMatchObject({ activeTaskId: 'otra', draft: 'de B' })
      expect(box()?.selectionStart).toBe(1)
      await show('s')
      expect(at().draft).toBe('de A lo dictado')
      await show('otra')
      await show('s')
      expect(at().draft).toBe('de A lo dictado')
      expect(sends()).toEqual([])
    })
    it('ir a otra tarea y volver antes de que termine: entra una vez, en la caja de la suya', async () => {
      await dictate()
      await show('otra')
      type('nuevo')
      await show('s')
      await heard()
      expect(at()).toMatchObject({ activeTaskId: 's', draft: 'de A lo dictado' })
    })
    it('empezar a grabar en una tarea y soltar en otra: es de donde empezó', async () => {
      await record()
      await show('otra')
      type('de B')
      await stopRecording()
      await heard()
      expect(at().draft).toBe('de B')
      await show('s')
      expect(at().draft).toBe('de A lo dictado')
    })
    it('dos dictados, uno por tarea: cada uno va a la suya', async () => {
      await dictate()
      await show('otra')
      await heard()
      type('de B')
      await dictate()
      await heard('lo segundo', 1)
      expect(at().draft).toBe('de B lo segundo')
      await show('s')
      expect(at().draft).toBe('de A lo dictado')
    })

    // Al cambiar de carpeta, de modo o a «Nueva tarea» la caja se desmonta: lo que se transcribe termina y espera en su borrador.
    it.each([
      ['conectada', true],
      ['aún conectando', false]
    ])('pasar a otra carpeta (%s): no escribe en ella y espera en la suya', async (_name, ready) => {
      await dictate()
      pin('b', ONE)
      await settled()
      if (ready) await answer(0)
      await heard()
      if (!ready) await answer(0)
      expect(at()).toMatchObject({ folder: ONE, activeTaskId: 'b', phase: 'ready', draft: '' })
      type('de B')
      await reopen('s', DIR)
      expect(at()).toMatchObject({ folder: DIR, activeTaskId: 's', phase: 'ready' })
      expect(at().draft).toBe('de A lo dictado')
      expect(sends()).toEqual([])
    })
    it('ir a otra carpeta y volver antes de que termine: entra una vez y no pisa lo escrito', async () => {
      await dictate()
      pin('b', ONE)
      await answer(0)
      type('de B')
      await reopen('s', DIR)
      await heard()
      expect(at()).toMatchObject({ folder: DIR, activeTaskId: 's' })
      expect(at().draft).toBe('de A lo dictado')
    })

    it.each([
      ['ya en Control total', true],
      ['mientras cambia', false]
    ])('cambiar de modo: contesta %s y no entra en el otro modo', async (_name, ready) => {
      await dictate()
      act(() => void A.setAccessMode(true))
      await settled()
      if (ready) {
        await answer(0)
        type('de Control total')
      }
      await heard()
      if (!ready) await answer(0)
      expect(at()).toMatchObject({ fullAccess: true, phase: 'ready', draft: ready ? 'de Control total' : '' })
      type('')
      act(() => void A.setAccessMode(false))
      await settled()
      await answer(1)
      expect(at()).toMatchObject({ fullAccess: false, activeTaskId: 's' })
      expect(at().draft).toBe('de A lo dictado')
    })
    it('cambiar de modo y volver antes de que termine: entra una vez, tras lo que había', async () => {
      await dictate()
      act(() => void A.setAccessMode(true))
      await settled()
      await answer(0)
      act(() => void A.setAccessMode(false))
      await settled()
      await answer(1)
      await heard()
      expect(at()).toMatchObject({ fullAccess: false, activeTaskId: 's' })
      expect(at().draft).toBe('de A lo dictado')
    })

    it('desde una tarea nueva, abrir otra: no escribe en ella', async () => {
      act(() => A.newTask())
      await settled()
      await dictate()
      await show('otra')
      type('de B')
      await heard()
      expect(at()).toMatchObject({ activeTaskId: 'otra', draft: 'de B' })
    })
    it('desde una tarea nueva, enviarla y empezar otra: no escribe en la segunda', async () => {
      act(() => A.newTask())
      await settled()
      await dictate()
      click(sendButton())
      await until(() => expect(at().activeTaskId).toBe('nueva'))
      act(() => A.newTask())
      await settled()
      await heard()
      expect(at()).toMatchObject({ activeTaskId: null, draft: '' })
      expect(prompts).toHaveLength(1)
    })

    it('si se cambia de tarea justo al llegar, el foco no se mueve en la otra', async () => {
      const frames: Array<() => void> = []
      await dictate()
      const real = window.requestAnimationFrame
      vi.stubGlobal('requestAnimationFrame', (run: () => void) => frames.push(run))
      pending[0].resolve(SAID)
      await settled()
      expect(at().draft).toBe('de A lo dictado')
      await show('otra')
      act(() => box()!.blur())
      act(() => frames.forEach((run) => run()))
      expect(document.activeElement).not.toBe(box())
      vi.stubGlobal('requestAnimationFrame', real)
    })

    it.each(['grabando', 'transcribiendo'])('cerrar la vista %s: suelta el micrófono y no escribe nada', async (when) => {
      await (when === 'grabando' ? record() : dictate())
      view.unmount()
      act(() => C.useTasks.setState({ draft: 'escrito después' }))
      if (when === 'transcribiendo') await heard()
      expect(released).toBeGreaterThan(0)
      expect(at().draft).toBe('escrito después')
      view = mount(createElement(TasksWorkspace))
      await settled()
      expect(at().draft).toBe('escrito después')
      expect(pending).toHaveLength(when === 'grabando' ? 0 : 1)
    })

    describe('A, B, A y B otra vez, sin borrar ni enviar', () => {
      const LATE = { path: `${DIR}/tarde.txt`, relPath: 'tarde.txt', size: 1, mtime: 1 }
      let file: PromiseWithResolvers<unknown[]>
      const paths = () => at().attachments.map((a) => a.path)
      const sent = () =>
        prompts.map((p) => [p.sessionID as string, (p as unknown as { parts: Array<{ text: string }> }).parts[0].text] as [string, string])
      const sendIt = async (): Promise<void> => {
        act(() => S.useSessions.setState({ status: {} }))
        const n = prompts.length
        click(sendButton())
        await until(() => expect(prompts).toHaveLength(n + 1))
        await settled()
      }
      const LATES: Array<[string, () => Promise<void>, () => Promise<void>, string, string[]]> = [
        ['un dictado', dictate, () => heard(), 'de A lo dictado', []],
        [
          'un adjunto',
          async () => {
            click(attachItem())
            await settled()
          },
          async () => {
            file.resolve([LATE])
            await settled()
          },
          'de A',
          [LATE.path]
        ]
      ]
      beforeEach(() => {
        file = Promise.withResolvers()
        ipc['tasks:importFiles'] = () => file.promise
      })
      afterEach(() => file.resolve([]))

      it('control: sin nada pendiente, el texto y los adjuntos acompañan a la persona a otra tarea, como siempre', async () => {
        act(() => C.useTasks.setState({ attachments: [LATE] as never }))
        await show('otra')
        expect(at()).toMatchObject({ draft: 'de A', attachments: [LATE] })
        act(() => A.newTask())
        expect(at()).toMatchObject({ draft: 'de A', attachments: [LATE] })
        await show('s')
        expect(at()).toMatchObject({ draft: 'de A', attachments: [LATE] })
      })
      it('enviar en A y pasar a B antes de que se acepte: A queda vacía y B conserva lo suyo', async () => {
        await dictate()
        await show('otra')
        await heard()
        type('de B')
        await show('s')
        const accept = Promise.withResolvers<unknown>()
        onPrompt = accept.promise
        act(() => S.useSessions.setState({ status: {} }))
        click(sendButton())
        await until(() => expect(prompts).toHaveLength(1))
        await show('otra')
        accept.resolve({ data: {} })
        await settled()
        expect(at().draft).toBe('de B')
        await show('s')
        expect(at().draft).toBe('')
        expect(sent()).toEqual([['s', 'de A lo dictado']])
      })
      it.each([
        [
          'el + de otra carpeta',
          async () => {
            const groups = mount(createElement(FolderGroups))
            await settled()
            click(groups.host.querySelector(`button[aria-label="${t('tasks.groups.newIn', { name: 'uno' })}"]`))
            await settled()
            groups.unmount()
          },
          ''
        ],
        [
          'un chat del índice',
          async () => {
            const { openIndexedChat } = await import('./chatIndexOpen')
            act(() => void openIndexedChat({ sessionId: 'b', folder: ONE, title: 'b', updatedAt: 1 } as never))
            await settled()
          },
          ''
        ],
        [
          '«Seguir en otra carpeta…»',
          () => {
            // El motor ficticio devuelve un historial vacío al volver a la tarea.
            const asked = {
              info: { id: 'msg_1', sessionID: 's', role: 'user', time: { created: 1 } },
              parts: [{ id: 'p1', type: 'text', text: PROMPT }]
            }
            act(() => S.useSessions.setState({ messages: { s: [asked] as never } }))
            return goOn(ONE)
          },
          PROMPT
        ]
      ])('ir a otra carpeta con %s: lo dictado se queda en A', async (_name, go, there) => {
        await dictate()
        await show('otra')
        await heard()
        await show('s')
        expect(at().draft).toBe('de A lo dictado')
        await go()
        await answer(0)
        expect(at()).toMatchObject({ folder: ONE, phase: 'ready', draft: there })
        await reopen('s', DIR)
        expect(at()).toMatchObject({ folder: DIR, activeTaskId: 's', draft: 'de A lo dictado' })
      })
      it('si el motor rechaza el envío de A con la persona en B, el texto sigue en A', async () => {
        await dictate()
        await show('otra')
        await heard()
        await show('s')
        const accept = Promise.withResolvers<unknown>()
        onPrompt = accept.promise
        act(() => S.useSessions.setState({ status: {} }))
        click(sendButton())
        await until(() => expect(prompts).toHaveLength(1))
        await show('otra')
        accept.resolve({ error: { name: 'x', data: { message: 'rechazado' } } })
        await settled()
        expect(at().draft).toBe('')
        await show('s')
        expect(at().draft).toBe('de A lo dictado')
      })

      describe.each(LATES)('%s pendiente en A', (_name, start, land, inA, files) => {
        it.each([
          ['llega estando en B', true],
          ['llega ya de vuelta en A', false]
        ])('%s: cada caja conserva lo suyo', async (_when, inB) => {
          await start()
          await show('otra')
          expect(at()).toMatchObject({ draft: '', attachments: [] })
          type('de B')
          if (inB) await land()
          expect(at()).toMatchObject({ draft: 'de B', attachments: [] })
          await show('s')
          if (!inB) await land()
          expect(box()?.value).toBe(inA)
          expect(paths()).toEqual(files)
          await show('otra')
          expect(box()?.value).toBe('de B')
          expect(paths()).toEqual([])
          await show('s')
          expect(box()?.value).toBe(inA)
          expect(paths()).toEqual(files)
          expect(prompts).toEqual([])
        })
        it('sin nada escrito en A, y contesta ya de vuelta: tampoco pasa a B', async () => {
          type('')
          await start()
          await show('otra')
          await show('s')
          await land()
          const mine = at()
          await show('otra')
          expect(at()).toMatchObject({ draft: '', attachments: [] })
          await show('s')
          expect(at()).toMatchObject({ draft: mine.draft, attachments: mine.attachments })
          expect(mine.draft + paths().join()).not.toBe('')
        })
        it('tampoco pasa a «Nueva tarea», y cada una conserva lo suyo', async () => {
          await start()
          await show('otra')
          await land()
          await show('s')
          act(() => A.newTask())
          await settled()
          expect(at()).toMatchObject({ activeTaskId: null, draft: '', attachments: [] })
          type('de la nueva')
          await show('s')
          expect(box()?.value).toBe(inA)
          expect(paths()).toEqual(files)
          act(() => A.newTask())
          await settled()
          expect(at()).toMatchObject({ draft: 'de la nueva', attachments: [] })
        })
        it('B en otra carpeta: ida y vuelta dos veces', async () => {
          await start()
          await show('otra')
          await land()
          await show('s')
          expect(box()?.value).toBe(inA)
          await reopen('b', ONE)
          expect(at()).toMatchObject({ folder: ONE, activeTaskId: 'b', phase: 'ready', draft: '', attachments: [] })
          type('de B')
          await reopen('s', DIR)
          expect(box()?.value).toBe(inA)
          expect(paths()).toEqual(files)
          await reopen('b', ONE)
          expect(at()).toMatchObject({ activeTaskId: 'b', draft: 'de B', attachments: [] })
        })
        it('al vaciarse la caja de A vuelve lo de siempre: el texto acompaña a la persona', async () => {
          await start()
          await show('otra')
          await land()
          await show('s')
          act(() => S.useSessions.setState({ status: {} }))
          await sendIt()
          await show('otra')
          type('viaja')
          await show('s')
          expect(at().draft).toBe('viaja')
        })
        it('enviar en B manda solo lo de B, y luego en A solo lo de A', async () => {
          await start()
          await show('otra')
          type('de B')
          await land()
          await show('s')
          await show('otra')
          await sendIt()
          expect(sent()).toEqual([['otra', 'de B']])
          expect(at()).toMatchObject({ draft: '', attachments: [] })
          await show('s')
          expect(box()?.value).toBe(inA)
          await sendIt()
          expect(sent()[1][0]).toBe('s')
          expect(sent()[1][1].startsWith(inA)).toBe(true)
          expect(sent()[1][1].includes('tarde.txt')).toBe(files.length > 0)
          expect(sent()[1][1]).not.toContain('de B')
          expect(at()).toMatchObject({ draft: '', attachments: [] })
        })
      })

      describe('ir a una tarea nueva con el selector de carpetas', () => {
        const CHAT = disk('/chat-nuevo')
        let menu: Mounted
        /** Abre el menú de la barra lateral, pulsa la opción y contesta el motor si hace falta. */
        const choose = async (option: string, host = menu.host): Promise<void> => {
          const from = held.length
          click(host.querySelector('button[aria-haspopup="listbox"]'))
          click(host.querySelector(option))
          await settled()
          for (let i = from; i < held.length; i++) await answer(i)
        }
        const PLACES: Array<[string, string, string | null, string]> = [
          ['otra carpeta', `button[title=${JSON.stringify(ONE)}]:not([aria-haspopup])`, ONE, ONE],
          ['Sin carpeta', '[data-testid="unified-no-folder"]', null, CHAT]
        ]
        /** Envía desde la caja y deja que se cree la carpeta del chat si no hay ninguna. */
        const sendNew = async (): Promise<void> => {
          const from = held.length
          const n = prompts.length
          act(() => S.useSessions.setState({ status: {} }))
          click(sendButton())
          await settled()
          for (let i = from; i < held.length; i++) await answer(i)
          await until(() => expect(prompts).toHaveLength(n + 1))
          await settled()
        }
        beforeEach(async () => {
          ipc['tasks:chatFolder:create'] = { path: CHAT, name: 'chat', approvedAt: 1, chat: true }
          act(() => {
            U.useUnified.setState({ on: true, loaded: true })
            C.useTasks.setState({
              folders: [DIR, ONE, TWO].map((path) => ({ path, name: path.slice(disk('/').length), approvedAt: 1 })) as never
            })
          })
          menu = mount(createElement(FolderMenu, { variant: 'row' }))
          await settled()
        })
        afterEach(() => menu.unmount())

        it.each(PLACES)(
          'control, %s: sin nada pendiente el texto va con la persona y se envía allí',
          async (_place, option, folder, dir) => {
            await choose(option)
            expect(at()).toMatchObject({ folder, activeTaskId: null, draft: 'de A', attachments: [] })
            await sendNew()
            expect(at()).toMatchObject({ folder: dir, activeTaskId: 'nueva', draft: '' })
            expect(sent()).toEqual([['nueva', 'de A']])
          }
        )

        describe('A está en la carpeta automática de un chat', () => {
          /** Lo que recibió el motor, entero. */
          const parts = () => prompts.map((p) => [p.sessionID, (p as unknown as { parts: unknown[] }).parts])
          const text = (value: string) => [{ type: 'text', text: value }]
          const fresh = async (): Promise<void> => {
            act(() => A.newTask())
            await settled()
          }
          let copies: Array<PromiseWithResolvers<unknown>> = []
          // Una copia sin contestar no debe quedar pendiente para el siguiente caso.
          afterEach(async () => {
            copies.forEach((c) => c.reject(new Error('fin del caso')))
            copies = []
            await settled()
          })
          const drop = async (): Promise<PromiseWithResolvers<unknown>> => {
            const from = held.length
            const copy = Promise.withResolvers<unknown>()
            copies.push(copy)
            ipc['tasks:attachDroppedFile'] = () => copy.promise
            const { attachDroppedFiles } = await import('./drop-files')
            const doc = { name: 'tarde.txt', size: 1, arrayBuffer: async () => new ArrayBuffer(1) }
            act(() => void attachDroppedFiles([doc as never]))
            await settled()
            for (let i = from; i < held.length; i++) await answer(i)
            return copy
          }
          const DROPPED = { path: `${CHAT}/tarde.txt`, relPath: 'tarde.txt', size: 1, mtime: 1 }
          beforeEach(() => {
            // Como lo guarda main: las dos son automáticas, la de A y la que se cree después.
            const folders = [...C.useTasks.getState().folders.map((f) => ({ ...f, chat: f.path === DIR })), ipc['tasks:chatFolder:create']]
            ipc['tasks:listFolders'] = folders
            act(() => C.useTasks.setState({ folders: folders as never }))
          })

          it('control: sin nada pendiente el texto de A va con la persona a «Nueva tarea» y se envía allí', async () => {
            await fresh()
            expect(at()).toMatchObject({ folder: null, activeTaskId: null, draft: 'de A' })
            await sendNew()
            expect(parts()).toEqual([['nueva', text('de A')]])
          })
          it.each([
            ['termina con A delante', false],
            ['termina antes de salir de la nueva', true]
          ])('AUD579: dictar en una nueva sin carpeta, ir a A y volver con «Nueva tarea» (%s)', async (_name, early) => {
            type('')
            await fresh()
            expect(at()).toMatchObject({ folder: null, activeTaskId: null })
            type('privado sin carpeta')
            await dictate()
            if (early) await heard()
            await reopen('s', DIR)
            if (!early) await heard()
            expect(at().activeTaskId).toBe('s')
            // Si terminó antes de salir, es texto normal y va con la persona, como siempre.
            expect(at().draft).toBe(early ? 'privado sin carpeta lo dictado' : '')
            if (early) return
            type('de A')
            await fresh()
            expect(at()).toMatchObject({ folder: null, activeTaskId: null })
            expect(box()?.value).toBe('privado sin carpeta lo dictado')
            await sendNew()
            expect(parts()).toEqual([['nueva', text('privado sin carpeta lo dictado')]])
            expect(at()).toMatchObject({ activeTaskId: 'nueva', draft: '', attachments: [] })
            await reopen('s', DIR)
            expect(box()?.value).toBe('de A')
            await sendIt()
            expect(parts()[1]).toEqual(['s', text('de A')])
          })
          it('lo dictado en la nueva llega cuando ya se ha vuelto a ella: entra una vez', async () => {
            type('')
            await fresh()
            type('privado sin carpeta')
            await dictate()
            await reopen('s', DIR)
            type('de A')
            await fresh()
            expect(box()?.value).toBe('privado sin carpeta')
            await heard()
            expect(box()?.value).toBe('privado sin carpeta lo dictado')
            await reopen('s', DIR)
            expect(box()?.value).toBe('de A')
          })
          it('enviar la nueva mientras transcribe: lo dictado es de la tarea creada, no de la siguiente nueva', async () => {
            type('')
            await fresh()
            type('privado sin carpeta')
            await dictate()
            await sendNew()
            expect(parts()).toEqual([['nueva', text('privado sin carpeta')]])
            await heard()
            expect(at()).toMatchObject({ activeTaskId: 'nueva', draft: SAID })
          })
          it.each([
            ['con A delante', false],
            ['ya de vuelta en la nueva', true]
          ])('soltar un archivo en una nueva sin carpeta, ir a A y volver con «Nueva tarea»: llega %s', async (_name, back) => {
            type('')
            await fresh()
            type('privado sin carpeta')
            const copy = await drop()
            expect(at()).toMatchObject({ folder: CHAT, activeTaskId: null, draft: 'privado sin carpeta', attachments: [] })
            await reopen('s', DIR)
            expect(at()).toMatchObject({ activeTaskId: 's', draft: '', attachments: [] })
            type('de A')
            const land = async (): Promise<void> => {
              copy.resolve(DROPPED)
              await settled()
            }
            if (!back) await land()
            expect(at()).toMatchObject({ activeTaskId: 's', draft: 'de A', attachments: [] })
            const from = held.length
            await fresh()
            for (let i = from; i < held.length; i++) await answer(i)
            if (back) await land()
            expect(at()).toMatchObject({ folder: CHAT, activeTaskId: null, draft: 'privado sin carpeta', attachments: [DROPPED] })
            await sendNew()
            const [[id, sentParts]] = parts() as Array<[string, Array<{ text: string }>]>
            expect(id).toBe('nueva')
            expect(sentParts).toHaveLength(1)
            expect(sentParts[0].text.startsWith('privado sin carpeta')).toBe(true)
            expect(sentParts[0].text).toContain('tarde.txt')
            expect(sentParts[0].text).not.toContain('de A')
            await reopen('s', DIR)
            expect(at()).toMatchObject({ draft: 'de A', attachments: [] })
          })
          it('«Nueva tarea» otra vez con un archivo por llegar no se lleva el texto a otro sitio ni pierde el archivo', async () => {
            type('')
            await fresh()
            type('privado sin carpeta')
            const copy = await drop()
            await fresh()
            copy.resolve(DROPPED)
            await settled()
            expect(at()).toMatchObject({ folder: CHAT, activeTaskId: null, draft: 'privado sin carpeta', attachments: [DROPPED] })
          })
          it.each(LATES)(
            '%s pendiente en A y «Nueva tarea»: la nueva envía solo lo suyo y A lo conserva',
            async (_late, start, land, inA, files) => {
              await start()
              await fresh()
              expect(at()).toMatchObject({ folder: null, activeTaskId: null, draft: '', attachments: [] })
              await land()
              expect(at()).toMatchObject({ folder: null, draft: '', attachments: [] })
              type('privado sin carpeta')
              await sendNew()
              expect(parts()).toEqual([['nueva', text('privado sin carpeta')]])
              await reopen('s', DIR)
              expect(box()?.value).toBe(inA)
              expect(paths()).toEqual(files)
            }
          )
          it('un dictado en el que no se oyó nada no separa el texto normal', async () => {
            await dictate()
            await heard('  ')
            await show('otra')
            expect(at().draft).toBe('de A')
          })
          it('cerrar Overdrive mientras transcribe sigue cancelando el dictado', async () => {
            await dictate()
            view.unmount()
            await heard()
            expect(at().draft).toBe('de A')
            view = mount(createElement(TasksWorkspace))
            await settled()
            expect(at().draft).toBe('de A')
          })
          it('salir mientras aún se graba lo cancela y suelta el micrófono', async () => {
            type('')
            await fresh()
            type('privado sin carpeta')
            await record()
            await reopen('s', DIR)
            expect(released).toBe(1)
            expect(pending).toHaveLength(0)
          })
        })

        describe.each(LATES)('%s pendiente en A', (_late, start, land, inA, files) => {
          const aIsWhole = async (): Promise<void> => {
            await reopen('s', DIR)
            expect(at()).toMatchObject({ folder: DIR, activeTaskId: 's' })
            expect(box()?.value).toBe(inA)
            expect(paths()).toEqual(files)
          }
          it.each(PLACES)('A, B, A cuando llegó, %s: la nueva envía solo lo suyo y A lo conserva', async (_place, option, folder, dir) => {
            await start()
            await show('otra')
            await land()
            await show('s')
            expect(box()?.value).toBe(inA)
            await choose(option)
            expect(at()).toMatchObject({ folder, activeTaskId: null })
            // Se añade a lo que haya, sin borrar nada.
            type(at().draft + 'de la nueva')
            await sendNew()
            expect(sent()).toEqual([['nueva', 'de la nueva']])
            expect(at()).toMatchObject({ folder: dir, activeTaskId: 'nueva', draft: '', attachments: [] })
            await aIsWhole()
          })
          it.each(PLACES)('%s, volver a A y otra vez allí sin enviar: cada una conserva lo suyo', async (_place, option, folder) => {
            await start()
            await show('otra')
            await land()
            await show('s')
            await choose(option)
            type('de la nueva')
            await aIsWhole()
            await choose(option)
            expect(at()).toMatchObject({ folder, activeTaskId: null, draft: 'de la nueva', attachments: [] })
            await sendNew()
            expect(sent()).toEqual([['nueva', 'de la nueva']])
            expect(at()).toMatchObject({ activeTaskId: 'nueva', draft: '', attachments: [] })
            await aIsWhole()
          })
          it.each(PLACES)(
            '%s: tras enviar la nueva, lo que se escribe en ella acompaña a la persona, como siempre',
            async (_place, option) => {
              await start()
              await show('otra')
              await land()
              await show('s')
              await choose(option)
              type('de la nueva')
              await aIsWhole()
              await choose(option)
              await sendNew()
              type('normal')
              act(() => A.newTask())
              await settled()
              expect(at()).toMatchObject({ activeTaskId: null, draft: 'normal' })
            }
          )
          it('soltar una carpeta o cambiar la de trabajo en Control total: tampoco se lleva lo de A', async () => {
            act(() => C.useTasks.setState({ fullAccess: true, conn: { ...C.useTasks.getState().conn!, fullAccess: true } }))
            await start()
            await show('otra')
            await land()
            await show('s')
            ipc['tasks:folders:check'] = { ok: true, normalized: ONE }
            act(() => void A.dropFolder(ONE))
            await settled()
            await answer(0)
            expect(at()).toMatchObject({ folder: ONE, fullAccess: true, activeTaskId: null, draft: '', attachments: [] })
            await reopen('s', DIR, true)
            expect(box()?.value).toBe(inA)
            expect(paths()).toEqual(files)
            ipc['tasks:pickFolder'] = TWO
            act(() => void A.changeFullWorkspace())
            await settled()
            await answer(2)
            expect(at()).toMatchObject({ folder: TWO, fullAccess: true, activeTaskId: null, draft: '', attachments: [] })
            await reopen('s', DIR, true)
            expect(box()?.value).toBe(inA)
            expect(paths()).toEqual(files)
          })
          it('«Agregar carpeta» de la barra lateral: la nueva envía solo lo suyo y A lo conserva', async () => {
            await start()
            await show('otra')
            await land()
            await show('s')
            const groups = mount(createElement(FolderGroups))
            await settled()
            ipc['tasks:pickFolder'] = ONE
            click([...groups.host.querySelectorAll('button')].find((b) => b.textContent?.trim() === t('tasks.groups.addFolder')) ?? null)
            await settled()
            await answer(0)
            groups.unmount()
            expect(at()).toMatchObject({ folder: ONE, activeTaskId: null })
            type(at().draft + 'de la nueva')
            await sendNew()
            expect(sent()).toEqual([['nueva', 'de la nueva']])
            await aIsWhole()
          })
          it.each(PLACES)(
            'A es una tarea nueva, y desde el inicio se elige %s: cada una conserva lo suyo',
            async (_place, option, folder) => {
              act(() => A.newTask())
              await settled()
              await start()
              await show('otra')
              await land()
              act(() => A.newTask())
              await settled()
              expect(box()?.value).toBe(inA)
              await choose(option, view.host)
              expect(at()).toMatchObject({ folder, activeTaskId: null })
              type(at().draft + 'de la nueva')
              await sendNew()
              expect(sent()).toEqual([['nueva', 'de la nueva']])
              await choose(`button[title=${JSON.stringify(DIR)}]:not([aria-haspopup])`)
              expect(at()).toMatchObject({ folder: DIR, activeTaskId: null })
              expect(box()?.value).toBe(inA)
              expect(paths()).toEqual(files)
            }
          )
          it('preparar en Overdrive un documento del Chat: no pisa lo de A', async () => {
            const { prepareOfficeTask } = await import('./chat-office')
            const doc = { path: `${ONE}/doc.docx`, relPath: 'doc.docx', size: 1, mtime: 1 }
            ipc['app:info'] = { unifiedApps: true }
            ipc['tasks:sandbox:status'] = WSL ? SANDBOX_READY : { state: 'ready', backend: 'seatbelt' }
            ipc['tasks:chatOffice:prepare'] = { folder: { path: ONE, name: 'uno', approvedAt: 1 }, files: [doc] }
            await start()
            await show('otra')
            await land()
            await show('s')
            ipc['tasks:start'] = { ...connection('office', ONE), sandboxed: true }
            await act(() => prepareOfficeTask('del Chat', []))
            expect(at()).toMatchObject({ folder: ONE, activeTaskId: null, draft: 'del Chat', attachments: [doc] })
            ipc['tasks:start'] = connection('vuelta')
            await reopen('s', DIR)
            expect(at().activeTaskId).toBe('s')
            expect(box()?.value).toBe(inA)
            expect(paths()).toEqual(files)
          })
          it('abrir desde un aviso una tarea de otra carpeta: tampoco se lleva lo de A', async () => {
            await start()
            await show('otra')
            await land()
            await show('s')
            act(() => void openTasksTarget({ id: 'b', directory: ONE, fullAccess: false }))
            await settled()
            await answer(0)
            expect(at()).toMatchObject({ folder: ONE, activeTaskId: 'b', draft: '', attachments: [] })
            await aIsWhole()
          })
          it.each(PLACES)('%s con lo de A aún por llegar: no entra en la nueva', async (_place, option, folder) => {
            await start()
            await choose(option)
            expect(at()).toMatchObject({ folder, activeTaskId: null, draft: '', attachments: [] })
            await land()
            expect(at()).toMatchObject({ folder, activeTaskId: null, draft: '', attachments: [] })
            await reopen('s', DIR)
            expect(at()).toMatchObject({ activeTaskId: 's', draft: inA })
            expect(paths()).toEqual(files)
          })
        })

        describe('retirar el Control total en Ajustes o quitar la carpeta abierta', () => {
          let dialog: Mounted
          /** Lo que recibió el motor, entero. */
          const parts = () => prompts.map((p) => [p.sessionID, (p as unknown as { parts: unknown[] }).parts])
          const text = (value: string) => [{ type: 'text', text: value }]
          const listed = (...paths: string[]) =>
            paths.map((path) => ({ path, name: path.slice(disk('/').length), approvedAt: 1, fullAccess: at().fullAccess && path === DIR }))
          const confirm = async (label: string): Promise<void> => {
            await settled()
            const found = [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button, [role="dialog"] button')]
            const yes = found.find((b) => b.textContent?.trim() === label)
            expect(yes).toBeTruthy()
            click(yes ?? null)
            await settled()
          }
          const inFull = (): void => {
            C.rememberFullAccess(DIR, true)
            act(() => C.useTasks.setState({ fullAccess: true, conn: { ...C.useTasks.getState().conn!, fullAccess: true } }))
          }
          /** Ajustes ocupa el sitio de Overdrive. `meanwhile` pasa con la retirada pedida y main sin contestar. */
          const inSettings = async (label: string, name: string, meanwhile?: () => Promise<void>): Promise<void> => {
            const from = held.length
            const hold = Promise.withResolvers<void>()
            ipc[name] = () =>
              hold.promise.then(() => {
                ipc['tasks:fullAccess:state'] = { consentAt: null, disabled: false, workspace: DIR }
                return ipc['tasks:fullAccess:state']
              })
            ipc['tasks:listFolders'] = listed(...C.useTasks.getState().folders.map((f) => f.path))
            view.unmount()
            const { TasksSection } = await import('../../settings/impl/TasksSection')
            const settings = mount(createElement(TasksSection))
            await settled()
            click([...settings.host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) ?? null)
            await confirm(label)
            expect(channel(name)).toHaveLength(1)
            await meanwhile?.()
            hold.resolve()
            await settled()
            for (let i = from; i < held.length; i++) await answer(i)
            settings.unmount()
            view = mount(createElement(TasksWorkspace))
            await settled()
          }
          const removed = (): void => {
            ipc['tasks:removeFolder'] = () => void (ipc['tasks:listFolders'] = listed(ONE, TWO))
          }
          /** Cómo, si A estaba en Control total, dónde queda la persona y la retirada. */
          const WAYS: Array<[string, boolean, string | null, (meanwhile?: () => Promise<void>) => Promise<void>]> = [
            [
              'Ajustes, Revocar el de la carpeta',
              true,
              DIR,
              (meanwhile) => inSettings(t('tasksSettings.work.revoke'), 'tasks:revokeFullAccess', meanwhile)
            ],
            [
              'Ajustes, Retirar consentimiento',
              true,
              DIR,
              (meanwhile) => inSettings(t('tasksSettings.full.revoke'), 'tasks:fullAccess:revokeAll', meanwhile)
            ],
            [
              'Ajustes, Retirar consentimiento sin la carpeta autorizada',
              true,
              null,
              async (meanwhile) => {
                act(() => C.useTasks.setState({ folders: listed(ONE, TWO) as never }))
                await inSettings(t('tasksSettings.full.revoke'), 'tasks:fullAccess:revokeAll', meanwhile)
              }
            ],
            ...[false, true].map((full): [string, boolean, null, () => Promise<void>] => [
              `quitar la carpeta en la barra lateral (${full ? 'Control total' : 'aislado'})`,
              full,
              null,
              async () => {
                removed()
                const groups = mount(createElement(FolderGroups))
                await settled()
                click(
                  groups.host.querySelector(`button[aria-label="${t('tasks.groups.removeAria', { name: DIR.slice(disk('/').length) })}"]`)
                )
                await confirm(t('tasksSettings.remove'))
                groups.unmount()
              }
            ]),
            [
              'quitar la carpeta en el selector',
              false,
              null,
              async () => {
                removed()
                click(menu.host.querySelector('button[aria-haspopup="listbox"]'))
                click(
                  menu.host.querySelector(
                    `button[aria-label="${t('tasksComputer.menu.removeAria', { name: DIR.slice(disk('/').length) })}"]`
                  )
                )
                await confirm(t('tasksSettings.remove'))
              }
            ]
          ]
          const inConsent = (): void => {
            C.rememberFullAccess(DIR, true)
            ipc['tasks:fullAccess:state'] = { consentAt: 1, disabled: false, workspace: DIR }
          }
          /** Elige la carpeta de A en el selector. */
          const goDir = () => choose(`button[title=${JSON.stringify(DIR)}]:not([aria-haspopup])`)
          const newWithLate = async (
            start: () => Promise<void>,
            land: () => Promise<void>,
            draft: string,
            files: string[]
          ): Promise<void> => {
            act(() => A.newTask())
            await settled()
            await start()
            await show('otra')
            await land()
            act(() => A.newTask())
            await settled()
            expect(box()?.value).toBe(draft)
            expect(paths()).toEqual(files)
          }
          /** A sigue en su modo: para volver a Control total hay que concederlo otra vez. */
          const backToA = async (full: boolean): Promise<void> => {
            if (full) inConsent()
            await reopen('s', DIR, full)
          }
          const newIsClean = async (folder: string | null): Promise<void> => {
            expect(at()).toMatchObject({ folder, fullAccess: false, activeTaskId: null, draft: '', attachments: [] })
            type('de la nueva')
            await sendNew()
            expect(parts()).toEqual([['nueva', text('de la nueva')]])
            expect(at()).toMatchObject({ folder: folder ?? CHAT, fullAccess: false, activeTaskId: 'nueva', draft: '', attachments: [] })
          }
          const flags = api.capsFlags
          beforeEach(async () => {
            // En Windows, Ajustes solo muestra el consentimiento si el control del PC está activo.
            if (WSL) api.capsFlags = { tasksWin: true, computerWin: true }
            const { ConfirmDialogHost } = await import('../../../components/ConfirmDialog')
            dialog = mount(createElement(ConfirmDialogHost))
          })
          afterEach(() => {
            dialog.unmount()
            if (WSL) api.capsFlags = flags
          })

          describe.each(WAYS)('%s', (_way, full, folder, withdraw) => {
            beforeEach(() => {
              if (full) inFull()
            })
            it('control: sin nada pendiente el texto va con la persona y se envía una vez, entero', async () => {
              await withdraw()
              expect(at()).toMatchObject({ folder, fullAccess: false, activeTaskId: null, draft: 'de A' })
              await sendNew()
              expect(parts()).toEqual([['nueva', text('de A')]])
            })
            it('un archivo normal de A no se envía a otra carpeta', async () => {
              act(() => C.useTasks.setState({ attachments: [LATE] as never }))
              await withdraw()
              expect(at().draft).toBe('de A')
              await sendNew()
              if (!folder) expect(parts()).toEqual([['nueva', text('de A')]])
            })
            it.each(LATES)(
              '%s que llegó tarde a A: la nueva envía solo lo suyo y A lo conserva',
              async (_late, start, land, inA, files) => {
                await start()
                await show('otra')
                await land()
                await show('s')
                expect(box()?.value).toBe(inA)
                await withdraw()
                await newIsClean(folder)
                await reopen('s', DIR)
                expect(at()).toMatchObject({ folder: DIR, activeTaskId: 's' })
                expect(box()?.value).toBe(inA)
                expect(paths()).toEqual(files)
                await sendIt()
                expect(prompts[1].sessionID).toBe('s')
                expect(sent()[1][1].startsWith(inA)).toBe(true)
                expect(sent()[1][1]).not.toContain('de la nueva')
              }
            )
            it('un archivo pedido en A que llega después: no entra en la nueva y espera en A', async () => {
              const [, start, land, inA, files] = LATES[1]
              await start()
              await withdraw()
              await land()
              await newIsClean(folder)
              await backToA(full)
              expect(box()?.value).toBe(inA)
              expect(paths()).toEqual(files)
            })
            it('un dictado que sigue transcribiendo: no entra en la nueva', async () => {
              await dictate()
              await withdraw()
              await heard()
              // Abrir Ajustes cierra Overdrive y lo cancela, como siempre. Al quitar la carpeta espera en A.
              const cancelled = view.host.isConnected && _way.startsWith('Ajustes')
              if (cancelled) return expect(at()).toMatchObject({ folder, activeTaskId: null, draft: 'de A' })
              await newIsClean(folder)
              await backToA(full)
              expect(box()?.value).toBe('de A lo dictado')
            })
            it.each(LATES)(
              '%s que llegó tarde a una tarea nueva: su texto sigue con la persona y no pasa a otra',
              async (_late, start, land, inA, files) => {
                await newWithLate(start, land, inA, files)
                await withdraw()
                // Es la misma tarea sin enviar. Los archivos solo sirven en su carpeta.
                const kept = folder ? files : []
                expect(at()).toMatchObject({ folder, fullAccess: false, activeTaskId: null, draft: inA })
                expect(paths()).toEqual(kept)
                await sendNew()
                expect(prompts).toHaveLength(1)
                expect(sent()[0][0]).toBe('nueva')
                if (kept.length) expect(sent()[0][1]).toContain('tarde.txt')
                else expect(parts()).toEqual([['nueva', text(inA)]])
              }
            )
            it('lo de esa tarea nueva no pasa a otra tarea y sigue en ella al volver', async () => {
              const [, start, land, inA, files] = LATES[0]
              await newWithLate(start, land, inA, files)
              await withdraw()
              await reopen('b', ONE)
              expect(at()).toMatchObject({ folder: ONE, activeTaskId: 'b', draft: '', attachments: [] })
              await (folder ? goDir() : choose('[data-testid="unified-no-folder"]'))
              expect(at()).toMatchObject({ folder, activeTaskId: null, draft: inA })
            })
            if (!folder)
              it('sin su carpeta, los archivos de la tarea nueva esperan en ella y salen al volver a agregarla', async () => {
                const [, start, land, inA, files] = LATES[1]
                await newWithLate(start, land, inA, files)
                await withdraw()
                expect(at()).toMatchObject({ folder: null, draft: inA, attachments: [] })
                type('')
                if (full) inConsent()
                act(() => C.useTasks.setState({ folders: listed(DIR, ONE, TWO) as never }))
                await goDir()
                expect(at()).toMatchObject({ folder: DIR, fullAccess: full, activeTaskId: null })
                expect(paths()).toEqual(files)
              })
          })

          describe.each(WAYS)('%s: la tarea nueva y sus archivos', (_way, full, folder, withdraw) => {
            const goBack = async (): Promise<void> => {
              if (full) inConsent()
              act(() => C.useTasks.setState({ folders: listed(DIR, ONE, TWO) as never }))
              await goDir()
            }
            const noFolder = () => choose('[data-testid="unified-no-folder"]')
            const goThere = () => (folder ? goDir() : noFolder())
            /** Una tarea nueva con texto y un archivo que ya se ve. */
            const newWithFile = async (draft = 'texto normal'): Promise<void> => {
              if (full) inFull()
              act(() => A.newTask())
              await settled()
              type(draft)
              const [, start, land] = LATES[1]
              await start()
              await land()
              expect(at()).toMatchObject({ folder: DIR, activeTaskId: null, draft })
              expect(paths()).toEqual([LATE.path])
            }
            /** El último envío, entero: a la tarea nueva, con el texto delante y el archivo solo si le toca. */
            const sendsNew = async (draft: string, file: boolean): Promise<void> => {
              const n = prompts.length
              await sendNew()
              expect(prompts).toHaveLength(n + 1)
              const [id, sentParts] = parts()[n] as [string, Array<{ text: string }>]
              expect(id).toBe('nueva')
              expect(sentParts).toHaveLength(1)
              if (file) {
                expect(sentParts[0].text.startsWith(draft)).toBe(true)
                expect(sentParts[0].text.split('tarde.txt').length).toBeGreaterThan(1)
              } else expect(sentParts).toEqual(text(draft))
            }

            it('un archivo normal: sigue si se queda en la carpeta, y si no espera en ella', async () => {
              await newWithFile()
              await withdraw()
              expect(at()).toMatchObject({ folder, fullAccess: false, activeTaskId: null, draft: 'texto normal' })
              expect(paths()).toEqual(folder ? [LATE.path] : [])
              await sendsNew('texto normal', !!folder)
            })
            it('un archivo normal no se ve ni se envía en otra carpeta', async () => {
              await newWithFile()
              await withdraw()
              await reopen('b', ONE)
              expect(at()).toMatchObject({ folder: ONE, activeTaskId: 'b', attachments: [], elements: [] })
              act(() => S.useSessions.setState({ status: {} }))
              type('de b')
              await sendIt()
              expect(parts()).toEqual([['b', text('de b')]])
            })
            if (folder)
              it('tras quedarse en la carpeta, el texto normal sigue acompañando a otra tarea', async () => {
                await newWithFile()
                await withdraw()
                await show('s')
                expect(at()).toMatchObject({ activeTaskId: 's', draft: 'texto normal' })
              })
            if (folder)
              it('un archivo normal, y la persona se va mientras vuelve a conectar: espera en la nueva de esa carpeta', async () => {
                await newWithFile()
                C.rememberFullAccess(DIR, false)
                const from = held.length
                act(() => void A.leaveRevokedFolder(DIR))
                await settled()
                await reopen('b', ONE)
                await settled()
                expect(held.length).toBeGreaterThan(from)
                expect(at()).toMatchObject({ folder: ONE, activeTaskId: 'b', attachments: [] })
                type('')
                await goDir()
                expect(at()).toMatchObject({ folder: DIR, fullAccess: false, activeTaskId: null })
                expect(paths()).toEqual([LATE.path])
              })
            if (!folder) {
              it('un archivo normal vuelve con su carpeta, con el texto que se llevó, y se envía entero', async () => {
                await newWithFile()
                await withdraw()
                expect(paths()).toEqual([])
                await goBack()
                expect(at()).toMatchObject({ folder: DIR, fullAccess: full, activeTaskId: null, draft: 'texto normal' })
                expect(paths()).toEqual([LATE.path])
                await sendsNew('texto normal', true)
              })
              it('un archivo normal vuelve aunque el texto ya se enviara sin carpeta, y no se repite', async () => {
                await newWithFile()
                await withdraw()
                await sendsNew('texto normal', false)
                await goBack()
                expect(at()).toMatchObject({ folder: DIR, activeTaskId: null, draft: '' })
                expect(paths()).toEqual([LATE.path])
              })
            }
            if (full && !folder)
              it('un archivo de Control total no aparece en el aislado de la misma carpeta', async () => {
                await newWithFile()
                await withdraw()
                type('')
                C.rememberFullAccess(DIR, false)
                act(() => C.useTasks.setState({ folders: listed(DIR, ONE, TWO) as never }))
                await goDir()
                expect(at()).toMatchObject({ folder: DIR, fullAccess: false, activeTaskId: null })
                expect(paths()).toEqual([])
              })

            // Abrir Ajustes cancela el dictado, así que allí ya no espera nada.
            if (!_way.startsWith('Ajustes'))
              it('en el destino solo falta por llegar un dictado: no se junta con el texto de la de origen', async () => {
                await noFolder()
                type('')
                await dictate()
                await reopen('b', ONE)
                if (full) C.rememberFullAccess(DIR, true)
                await reopen('s', DIR, full)
                type('')
                act(() => A.newTask())
                await settled()
                type('para la carpeta')
                await withdraw()
                expect(at()).toMatchObject({ folder: null, activeTaskId: null, draft: '' })
                await heard('de voz')
                expect(at()).toMatchObject({ folder: null, activeTaskId: null, draft: 'de voz' })
                await sendsNew('de voz', false)
                await goBack()
                expect(at()).toMatchObject({ folder: DIR, fullAccess: full, activeTaskId: null, draft: 'para la carpeta' })
                await sendsNew('para la carpeta', false)
              })

            /** En el destino ya espera otra tarea nueva, con o sin su dictado. */
            describe.each([
              ['con su dictado ya en la caja', true, true],
              ['con su dictado recién llegado', true, false],
              ['con el dictado por llegar', false, false]
            ])('en el destino ya espera otra nueva %s', (_when, early, seen) => {
              const waitingThere = async (): Promise<void> => {
                if (!folder) await noFolder()
                else act(() => A.newTask())
                await settled()
                type('privado')
                await dictate()
                await reopen('b', ONE)
                if (early) await heard('de voz')
                if (seen) {
                  await goThere()
                  expect(box()?.value).toBe('privado de voz')
                  await reopen('b', ONE)
                }
                type('')
                if (full) C.rememberFullAccess(DIR, true)
                await reopen('s', DIR, full)
                type('')
                act(() => A.newTask())
                await settled()
                expect(at()).toMatchObject({ folder: DIR, fullAccess: full, activeTaskId: null, draft: '' })
              }
              const lands = async (): Promise<void> => {
                // Abrir Ajustes cancela el dictado que aún transcribe.
                if (!early) await heard('de voz')
                const cancelled = !early && _way.startsWith('Ajustes')
                expect(at()).toMatchObject({
                  folder,
                  fullAccess: false,
                  activeTaskId: null,
                  draft: cancelled ? 'privado' : 'privado de voz'
                })
                expect(paths()).toEqual([])
                await sendsNew(cancelled ? 'privado' : 'privado de voz', false)
              }
              it('delante queda la que esperaba, y la de origen vuelve entera con su sitio', async () => {
                await waitingThere()
                type('para la carpeta')
                const [, start, land] = LATES[1]
                await start()
                await land()
                await withdraw()
                await lands()
                await (folder ? (inConsent(), reopen('s', DIR, true).then(() => act(() => A.newTask()))) : goBack())
                await settled()
                expect(at()).toMatchObject({ folder: DIR, fullAccess: full, activeTaskId: null, draft: 'para la carpeta' })
                expect(paths()).toEqual([LATE.path])
                await sendsNew('para la carpeta', true)
              })
              it('lo que aún está por llegar a la de origen espera en ella', async () => {
                await waitingThere()
                type('para la carpeta')
                const [, start, land] = LATES[1]
                await start()
                await withdraw()
                await land()
                await lands()
                await (folder ? (inConsent(), reopen('s', DIR, true).then(() => act(() => A.newTask()))) : goBack())
                await settled()
                expect(at()).toMatchObject({ folder: DIR, fullAccess: full, activeTaskId: null, draft: 'para la carpeta' })
                expect(paths()).toEqual([LATE.path])
              })
            })
          })
          describe('el selector de modo deja sin carpeta y allí ya espera otra nueva', () => {
            const toIsolated = async (): Promise<void> => {
              act(() => S.useSessions.setState({ status: {} }))
              act(() => void A.setAccessMode(false))
              await settled()
            }
            /** Una sin carpeta con su dictado, y la persona en Control total de una carpeta sin autorizar para el aislado. */
            beforeEach(async () => {
              await choose('[data-testid="unified-no-folder"]')
              type('privado')
              await dictate()
              await reopen('b', ONE)
              await heard('de voz')
              await choose('[data-testid="unified-no-folder"]')
              expect(box()?.value).toBe('privado de voz')
              await reopen('b', ONE)
              C.rememberFullAccess(DIR, true)
              await reopen('s', DIR, true)
              act(() => C.useTasks.setState({ folders: listed(ONE, TWO) as never }))
              expect(at()).toMatchObject({ folder: DIR, fullAccess: true, activeTaskId: 's', draft: '' })
            })
            it('desde la tarea A: sale la que esperaba, se envía sola y A conserva lo suyo', async () => {
              type('para A')
              await toIsolated()
              expect(at()).toMatchObject({ folder: null, activeTaskId: null, draft: 'privado de voz' })
              await sendNew()
              expect(parts()).toEqual([['nueva', text('privado de voz')]])
              await reopen('s', DIR, true)
              expect(at()).toMatchObject({ activeTaskId: 's', draft: 'para A' })
            })
            it('desde otra nueva con un archivo: sale la que esperaba, y esa vuelve entera con el selector', async () => {
              act(() => A.newTask())
              await settled()
              type('para la carpeta')
              const [, start, land] = LATES[1]
              await start()
              await land()
              await toIsolated()
              expect(at()).toMatchObject({ folder: null, activeTaskId: null, draft: 'privado de voz', attachments: [] })
              inConsent()
              const from = held.length
              act(() => void A.setAccessMode(true))
              await settled()
              await answer(from)
              expect(at()).toMatchObject({ folder: DIR, fullAccess: true, activeTaskId: null, draft: 'para la carpeta' })
              expect(paths()).toEqual([LATE.path])
              await sendNew()
              expect(prompts).toHaveLength(1)
              expect(sent()[0][1]).toContain('tarde.txt')
              expect(sent()[0][1]).not.toContain('privado')
              await choose('[data-testid="unified-no-folder"]')
              expect(at()).toMatchObject({ folder: null, activeTaskId: null, draft: 'privado de voz', attachments: [] })
            })
          })
          it.each(WAYS.filter(([way]) => way.startsWith('Ajustes')))(
            '%s: si mientras contesta main se abre una tarea de otra carpeta, la persona se queda en ella',
            async (_way, _full, _folder, withdraw) => {
              inFull()
              await withdraw(async () => {
                pin('b', ONE)
                await settled()
              })
              expect(at()).toMatchObject({ folder: ONE, activeTaskId: 'b', phase: 'ready', draft: 'de A' })
            }
          )
          it('Retirar consentimiento y, mientras contesta main, abrir otra carpeta en Control total: se queda en ella, aislada', async () => {
            inFull()
            await inSettings(t('tasksSettings.full.revoke'), 'tasks:fullAccess:revokeAll', async () => {
              pin('b', ONE, true)
              await settled()
              held[0].refuse(new Error(FULL_ACCESS_NOT_GRANTED))
              await settled()
            })
            expect(held.map((h) => [h.folder, h.full])).toEqual([
              [ONE, true],
              [ONE, false]
            ])
            expect(at()).toMatchObject({ folder: ONE, fullAccess: false, phase: 'ready', draft: 'de A' })
          })
          it.each([
            ['Retirar consentimiento', () => inSettings(t('tasksSettings.full.revoke'), 'tasks:fullAccess:revokeAll')],
            ['Revocar el de la carpeta', () => inSettings(t('tasksSettings.work.revoke'), 'tasks:revokeFullAccess')],
            ['quitar la carpeta', () => act(() => A.forgetFolder(DIR))]
          ])('%s con texto de A esperando en el aislado: sigue en A, y lo escrito después va con la persona', async (way, withdraw) => {
            act(() => void A.setAccessMode(true))
            await settled()
            await answer(0)
            expect(at()).toMatchObject({ fullAccess: true, activeTaskId: null, draft: '' })
            type('en Control total')
            ipc['tasks:removeFolder'] = null
            await withdraw()
            expect(at()).toMatchObject({ folder: way === 'quitar la carpeta' ? null : DIR, fullAccess: false, draft: 'en Control total' })
            await sendNew()
            expect(parts()).toEqual([['nueva', text('en Control total')]])
            await reopen('s', DIR)
            expect(box()?.value).toBe('de A')
          })
          it('si en el otro modo no esperaba nada, lo escrito después sigue yendo con la persona a A', async () => {
            type('')
            act(() => void A.setAccessMode(true))
            await settled()
            await answer(0)
            await inSettings(t('tasksSettings.full.revoke'), 'tasks:fullAccess:revokeAll')
            type('normal')
            await show('s')
            expect(at()).toMatchObject({ activeTaskId: 's', draft: 'normal' })
          })
          describe.each([
            ['del aislado a Control total', false],
            ['de Control total al aislado', true]
          ])('cambiar de modo con el selector desde una tarea nueva, %s', (_dir, full) => {
            /** Pide el cambio. Falta que conteste el arranque. */
            const change = async (to = !full): Promise<number> => {
              const from = held.length
              // Con una tarea en marcha el cambio se aplaza.
              act(() => S.useSessions.setState({ status: {} }))
              act(() => void A.setAccessMode(to))
              await settled()
              expect(held.length).toBe(from + 1)
              return from
            }
            const bodies = () => prompts.map((p) => [p.sessionID, (p as unknown as { parts: Array<{ text: string }> }).parts])
            /** Otra tarea del modo nuevo envía solo lo suyo, y la nueva conserva y envía lo que le llegó. */
            const eachItsOwn = async (draft: string, files: string[], mode = !full): Promise<void> => {
              await show('otra')
              expect(at()).toMatchObject({ activeTaskId: 'otra', fullAccess: mode, draft: '', attachments: [] })
              type('de otra')
              act(() => S.useSessions.setState({ status: {} }))
              click(sendButton())
              await until(() => expect(prompts).toHaveLength(1))
              await settled()
              expect(bodies()).toEqual([['otra', text('de otra')]])
              act(() => A.newTask())
              await settled()
              expect(at()).toMatchObject({ folder: DIR, fullAccess: mode, activeTaskId: null })
              expect(box()?.value).toBe(draft)
              expect(paths()).toEqual(files)
              await sendNew()
              const [id, sentParts] = bodies()[1] as [string, Array<{ text: string }>]
              expect(id).toBe('nueva')
              expect(sentParts).toHaveLength(1)
              if (files.length) {
                expect(sentParts[0].text.startsWith(draft)).toBe(true)
                expect(sentParts[0].text).toContain('tarde.txt')
              } else expect(sentParts).toEqual(text(draft))
              expect(sentParts[0].text).not.toContain('de otra')
              expect(at()).toMatchObject({ activeTaskId: 'nueva', draft: '', attachments: [] })
              await show('otra')
              expect(at()).toMatchObject({ draft: '', attachments: [] })
            }
            beforeEach(() => {
              if (full) inFull()
            })

            it('control: sin nada pendiente el texto y los archivos van con la persona, también a otra tarea, y se envían enteros', async () => {
              act(() => A.newTask())
              act(() => C.useTasks.setState({ attachments: [LATE] as never }))
              await answer(await change())
              expect(at()).toMatchObject({ fullAccess: !full, activeTaskId: null, draft: 'de A', attachments: [LATE] })
              await show('otra')
              expect(at()).toMatchObject({ draft: 'de A', attachments: [LATE] })
              act(() => S.useSessions.setState({ status: {} }))
              click(sendButton())
              await until(() => expect(prompts).toHaveLength(1))
              expect(prompts[0].sessionID).toBe('otra')
              expect(sent()[0][1].startsWith('de A')).toBe(true)
              expect(sent()[0][1]).toContain('tarde.txt')
            })
            it.each(LATES)('%s que ya había llegado', async (_late, start, land, inA, files) => {
              await newWithLate(start, land, inA, files)
              await answer(await change())
              expect(at()).toMatchObject({ fullAccess: !full, activeTaskId: null, draft: inA })
              expect(paths()).toEqual(files)
              await eachItsOwn(inA, files)
            })
            it.each(LATES)('%s que llega después de cambiar', async (_late, start, land, inA, files) => {
              act(() => A.newTask())
              await settled()
              await start()
              await answer(await change())
              await show('otra')
              expect(at()).toMatchObject({ draft: '', attachments: [] })
              await land()
              expect(at()).toMatchObject({ draft: '', attachments: [] })
              await eachItsOwn(inA, files)
            })
            it.each(LATES)('%s que llega mientras cambia', async (_late, start, land, inA, files) => {
              act(() => A.newTask())
              await settled()
              await start()
              const i = await change()
              expect(at().phase).toBe('starting')
              await land()
              await answer(i)
              await settled()
              expect(at()).toMatchObject({ fullAccess: !full, activeTaskId: null, draft: inA })
              expect(paths()).toEqual(files)
              await eachItsOwn(inA, files)
            })
            it.each(LATES)('%s que ya había llegado, y se abre otra tarea mientras cambia', async (_late, start, land, inA, files) => {
              await newWithLate(start, land, inA, files)
              const i = await change()
              act(() => void A.openTask('otra'))
              await settled()
              await answer(i)
              expect(at()).toMatchObject({ activeTaskId: 'otra', draft: '', attachments: [] })
              await eachItsOwn(inA, files)
            })
            it.each(LATES)('%s, cambiar de modo y volver: sigue en la nueva', async (_late, start, land, inA, files) => {
              await newWithLate(start, land, inA, files)
              await answer(await change())
              await answer(await change(full))
              expect(at()).toMatchObject({ fullAccess: full, activeTaskId: null, draft: inA })
              expect(paths()).toEqual(files)
              await eachItsOwn(inA, files, full)
            })
            it.each(LATES)(
              '%s de una tarea A: cambiar de modo no se lo lleva, y sale entero al volver a A',
              async (_late, start, land, inA, files) => {
                await start()
                await show('otra')
                await land()
                await show('s')
                await answer(await change())
                expect(at()).toMatchObject({ fullAccess: !full, activeTaskId: null, draft: '', attachments: [] })
                type('de la nueva')
                await sendNew()
                expect(parts()).toEqual([['nueva', text('de la nueva')]])
                await answer(await change(full))
                expect(at()).toMatchObject({ fullAccess: full, activeTaskId: 's' })
                expect(box()?.value).toBe(inA)
                expect(paths()).toEqual(files)
                await sendIt()
                expect(prompts[1].sessionID).toBe('s')
                expect(sent()[1][1].startsWith(inA)).toBe(true)
                expect(sent()[1][1]).not.toContain('de la nueva')
              }
            )
            /** La tarea A con algo que le llegó tarde, y delante. */
            const lateInA = async (start: () => Promise<void>, land: () => Promise<void>): Promise<void> => {
              await start()
              await show('otra')
              await land()
              await show('s')
            }
            /** A envía lo suyo entero, una vez y solo a A. */
            const sendsA = async (inA: string, files: string[]): Promise<void> => {
              expect(at()).toMatchObject({ fullAccess: full, activeTaskId: 's', draft: inA })
              expect(paths()).toEqual(files)
              act(() => S.useSessions.setState({ status: {} }))
              await sendIt()
              expect(prompts).toHaveLength(1)
              expect(prompts[0].sessionID).toBe('s')
              const [[, sentParts]] = bodies() as [[string, Array<{ text: string }>]]
              expect(sentParts).toHaveLength(1)
              if (files.length) {
                expect(sentParts[0].text.startsWith(inA)).toBe(true)
                expect(sentParts[0].text).toContain('tarde.txt')
              } else expect(sentParts).toEqual(text(inA))
            }
            it.each(LATES)('%s de A, cambiar de modo, pasar por otra carpeta y volver a A', async (_late, start, land, inA, files) => {
              await lateInA(start, land)
              await answer(await change())
              await reopen('b', ONE)
              expect(at()).toMatchObject({ activeTaskId: 'b', draft: '', attachments: [] })
              await reopen('s', DIR, full)
              await sendsA(inA, files)
            })
            it.each(LATES)('%s de A, cambiar de modo y volver a A desde la lista', async (_late, start, land, inA, files) => {
              await lateInA(start, land)
              await answer(await change())
              await reopen('s', DIR, full)
              await sendsA(inA, files)
            })
            it.each(LATES)('%s de A, y se va a otra carpeta mientras cambia', async (_late, start, land, inA, files) => {
              await lateInA(start, land)
              await change()
              await reopen('b', ONE)
              await settled()
              expect(at()).toMatchObject({ folder: ONE, activeTaskId: 'b', draft: '', attachments: [] })
              await reopen('s', DIR, full)
              await sendsA(inA, files)
            })
            it.each([
              ['pasando por otra carpeta', true],
              ['desde la lista', false]
            ])('texto normal de A: cambiar de modo y volver %s no lo pierde ni lo repite', async (_how, away) => {
              await answer(await change())
              if (away) {
                await reopen('b', ONE)
                expect(at()).toMatchObject({ activeTaskId: 'b', draft: '' })
              }
              await reopen('s', DIR, full)
              await sendsA('de A', [])
            })
            it('texto normal de A: al volver con el selector se abre A antes de que conecte, y no se repite', async () => {
              await answer(await change())
              const i = await change(full)
              act(() => void A.openTask('s'))
              await answer(i)
              await sendsA('de A', [])
            })
            it('la nueva espera en este modo mientras A vuelve en el otro: cada una conserva lo suyo', async () => {
              const [, start, land] = LATES[0]
              await answer(await change())
              await start()
              await show('otra')
              await land()
              act(() => A.newTask())
              await settled()
              expect(at()).toMatchObject({ activeTaskId: null, draft: 'lo dictado' })
              await answer(await change(full))
              expect(at()).toMatchObject({ activeTaskId: 's', draft: 'de A' })
              await reopen('b', ONE)
              if (box()?.value) type('')
              await reopen('otra', DIR, !full)
              expect(at()).toMatchObject({ activeTaskId: 'otra', draft: '' })
              act(() => A.newTask())
              await settled()
              await sendNew()
              expect(parts()).toEqual([['nueva', text('lo dictado')]])
            })
            if (!full)
              it.each(LATES)('%s de A, main rechaza el cambio y mientras tanto se abrió otra', async (_late, start, land, inA, files) => {
                await lateInA(start, land)
                const i = await change()
                act(() => void A.openTask('otra'))
                held[i].refuse(new Error(FULL_ACCESS_NOT_GRANTED))
                await settled()
                await answer(i + 1)
                expect(at().attachments).toEqual([])
                expect(at().draft).toBe('')
                await show('s')
                await sendsA(inA, files)
              })
            else
              it.each(LATES)(
                '%s de una nueva sin autorización para el aislado: al volver a Control total, texto y archivos juntos',
                async (_l, start, land, inA, files) => {
                  act(() => C.useTasks.setState({ folders: listed(ONE, TWO) as never }))
                  await newWithLate(start, land, inA, files)
                  act(() => void A.setAccessMode(false))
                  await settled()
                  expect(at()).toMatchObject({ folder: null, draft: inA, attachments: [] })
                  await answer(await change(true))
                  expect(at()).toMatchObject({ folder: DIR, fullAccess: true, activeTaskId: null, draft: inA })
                  expect(paths()).toEqual(files)
                  await eachItsOwn(inA, files, true)
                }
              )
            if (full)
              describe('main rechaza volver a Control total', () => {
                /** A, con un archivo ya visible, espera en Control total y la persona está en el aislado. */
                beforeEach(async () => {
                  await LATES[1][1]()
                  await LATES[1][2]()
                  expect(paths()).toEqual([LATE.path])
                  await answer(await change())
                  expect(at()).toMatchObject({ fullAccess: false, activeTaskId: null, draft: '', attachments: [] })
                })
                const refused = async (before?: () => void, after?: () => void): Promise<void> => {
                  const i = await change(true)
                  if (before) act(before)
                  held[i].refuse(new Error(FULL_ACCESS_NOT_GRANTED))
                  await settled()
                  if (after) act(after)
                  await answer(i + 1)
                  expect(at()).toMatchObject({ folder: DIR, fullAccess: false, attachments: [] })
                }
                /** Envía lo de A entero una vez, y después ya no queda en ningún sitio. */
                const sendsOnce = async (): Promise<void> => {
                  const n = prompts.length
                  expect(at()).toMatchObject({ fullAccess: true, activeTaskId: 's', draft: 'de A' })
                  expect(paths()).toEqual([LATE.path])
                  act(() => S.useSessions.setState({ status: {} }))
                  click(sendButton())
                  await until(() => expect(prompts).toHaveLength(n + 1))
                  await settled()
                  const [id, sentParts] = bodies()[n] as [string, Array<{ text: string }>]
                  expect(id).toBe('s')
                  expect(sentParts).toHaveLength(1)
                  expect(sentParts[0].text.startsWith('de A')).toBe(true)
                  expect(sentParts[0].text.split('de A')).toHaveLength(2)
                  expect(sentParts[0].text).toContain('tarde.txt')
                  expect(sentParts[0].text).not.toContain('del aislado')
                  expect(at()).toMatchObject({ draft: '', attachments: [] })
                  await reopen('b', ONE)
                  await reopen('s', DIR, true)
                  expect(at()).toMatchObject({ activeTaskId: 's', draft: '', attachments: [] })
                }
                it.each([
                  ['una vez', 1],
                  ['dos veces', 2]
                ])('%s: al autorizarlo, A recupera su texto y su archivo', async (_times, times) => {
                  for (let n = 0; n < times; n++) {
                    await refused()
                    expect(at()).toMatchObject({ activeTaskId: null, draft: '' })
                  }
                  await answer(await change(true))
                  await sendsOnce()
                })
                it('se vuelve a A desde la lista', async () => {
                  await refused()
                  await reopen('s', DIR, true)
                  await sendsOnce()
                })
                it('se pasa antes por otra carpeta', async () => {
                  await refused()
                  await reopen('b', ONE)
                  expect(at()).toMatchObject({ activeTaskId: 'b', draft: '', attachments: [] })
                  await reopen('s', DIR, true)
                  await sendsOnce()
                })
                it('lo escrito en el aislado no se mezcla con A y se envía solo', async () => {
                  type('del aislado')
                  await refused()
                  expect(at()).toMatchObject({ activeTaskId: null, draft: 'del aislado' })
                  await sendNew()
                  expect(parts()).toEqual([['nueva', text('del aislado')]])
                  await answer(await change(true))
                  await sendsOnce()
                })
                it('lo escrito en el aislado sin enviar espera allí mientras A vuelve', async () => {
                  type('del aislado')
                  await refused()
                  await answer(await change(true))
                  expect(at()).toMatchObject({ activeTaskId: 's', draft: 'de A' })
                  await answer(await change(false))
                  expect(at()).toMatchObject({ fullAccess: false, activeTaskId: null, draft: 'del aislado', attachments: [] })
                  await answer(await change(true))
                  await sendsOnce()
                })
                it.each([
                  ['antes del rechazo', true],
                  ['tras el rechazo', false]
                ])('se abre otra tarea mientras conecta, %s: no recibe nada de A', async (_when, early) => {
                  const open = () => void A.openTask('otra')
                  await refused(early ? open : undefined, early ? undefined : open)
                  // Al rechazarlo se reconecta y se cierra la que se hubiera abierto antes, como siempre.
                  expect(at()).toMatchObject({ activeTaskId: early ? null : 'otra', draft: '' })
                  if (early) await show('otra')
                  expect(at()).toMatchObject({ activeTaskId: 'otra', draft: '', attachments: [] })
                  type('de otra')
                  act(() => S.useSessions.setState({ status: {} }))
                  click(sendButton())
                  await until(() => expect(prompts).toHaveLength(1))
                  await settled()
                  expect(bodies()).toEqual([['otra', text('de otra')]])
                  await answer(await change(true))
                  await sendsOnce()
                })
              })
            it('si main no lo permite o no arranca, lo de la nueva sigue siendo suyo', async () => {
              const [, start, land, inA, files] = LATES[0]
              await newWithLate(start, land, inA, files)
              const i = await change()
              if (full) await answer([i, 'error'])
              else {
                held[i].refuse(new Error(FULL_ACCESS_NOT_GRANTED))
                await settled()
                await answer(i + 1)
              }
              expect(at()).toMatchObject({ fullAccess: false, activeTaskId: null, draft: inA })
              await show('otra')
              expect(at()).toMatchObject({ draft: '', attachments: [] })
              act(() => A.newTask())
              expect(at()).toMatchObject({ activeTaskId: null, draft: inA })
            })
            if (full)
              it.each(LATES)(
                '%s, y la carpeta no está autorizada para el aislado: el texto sigue en la nueva',
                async (_late, start, land, inA, files) => {
                  act(() => C.useTasks.setState({ folders: listed(ONE, TWO) as never }))
                  await newWithLate(start, land, inA, files)
                  act(() => void A.setAccessMode(false))
                  await settled()
                  expect(at()).toMatchObject({ folder: null, fullAccess: false, draft: inA, attachments: [] })
                  await reopen('b', ONE)
                  expect(at()).toMatchObject({ activeTaskId: 'b', draft: '', attachments: [] })
                }
              )
          })
          describe('el selector de modo sin carpeta, o con otra tarea nueva esperando', () => {
            const toFull = async (): Promise<void> => {
              const from = held.length
              act(() => S.useSessions.setState({ status: {} }))
              act(() => void A.setAccessMode(true))
              await settled()
              await answer(from)
            }
            const noFolder = async (): Promise<void> => {
              type('')
              await choose('[data-testid="unified-no-folder"]')
              expect(at()).toMatchObject({ folder: null, activeTaskId: null, draft: '' })
              type('privado')
            }
            it.each([
              ['antes de cambiar', true],
              ['después', false]
            ])('dictado en una nueva sin carpeta que llega %s: sigue en ella en Control total', async (_when, early) => {
              await noFolder()
              await dictate()
              if (early) {
                await reopen('b', ONE)
                await heard()
                await choose('[data-testid="unified-no-folder"]')
                expect(box()?.value).toBe('privado lo dictado')
              }
              await toFull()
              if (!early) await heard()
              await settled()
              expect(at()).toMatchObject({ folder: DIR, fullAccess: true, activeTaskId: null, draft: 'privado lo dictado' })
              await show('otra')
              expect(at()).toMatchObject({ draft: '', attachments: [] })
              act(() => A.newTask())
              await sendNew()
              expect(parts()).toEqual([['nueva', text('privado lo dictado')]])
            })
            it('lo pedido sin carpeta no entra en la tarea de Control total que reaparece', async () => {
              inFull()
              act(() => C.useTasks.setState({ folders: listed(ONE, TWO) as never }))
              act(() => S.useSessions.setState({ status: {} }))
              act(() => void A.setAccessMode(false))
              await settled()
              expect(at()).toMatchObject({ folder: null, draft: '' })
              type('privado')
              await dictate()
              await toFull()
              expect(at()).toMatchObject({ folder: DIR, fullAccess: true, activeTaskId: 's', draft: 'de A' })
              await heard()
              expect(at()).toMatchObject({ activeTaskId: 's', draft: 'de A' })
              await choose('[data-testid="unified-no-folder"]')
              expect(at()).toMatchObject({ folder: null, activeTaskId: null, draft: 'privado lo dictado' })
            })
            it('si en el otro modo ya esperaba otra tarea nueva, cada una conserva lo suyo', async () => {
              const [, start, land, inA, files] = LATES[0]
              await newWithLate(start, land, inA, files)
              // A Control total sin el selector: la del aislado se queda esperando.
              await reopen('b', DIR, true)
              expect(at()).toMatchObject({ fullAccess: true, activeTaskId: 'b', draft: '' })
              act(() => A.newTask())
              await settled()
              type('de la segunda')
              const from = held.length
              act(() => void A.setAccessMode(false))
              await settled()
              await answer(from)
              expect(at()).toMatchObject({ fullAccess: false, activeTaskId: null, draft: inA })
              await sendNew()
              expect(parts()).toEqual([['nueva', text(inA)]])
              await reopen('b', DIR, true)
              act(() => A.newTask())
              await settled()
              expect(at()).toMatchObject({ fullAccess: true, activeTaskId: null, draft: 'de la segunda' })
            })
          })
          it('quitar otra carpeta no mueve a la persona ni su texto', async () => {
            ipc['tasks:removeFolder'] = () => void (ipc['tasks:listFolders'] = listed(DIR, TWO))
            await act(() => A.forgetFolder(ONE))
            expect(at()).toMatchObject({ folder: DIR, activeTaskId: 's', draft: 'de A' })
          })
          it('si main no puede quitar la carpeta, todo sigue donde estaba', async () => {
            ipc['tasks:removeFolder'] = () => Promise.reject(new Error('no se pudo'))
            await act(() => A.forgetFolder(DIR))
            expect(at()).toMatchObject({ folder: DIR, activeTaskId: 's', draft: 'de A' })
            expect(C.useTasks.getState().error).toContain('no se pudo')
          })
        })
      })
    })
  })

  describe('una tarea nueva con adjuntos, sin tarea activa ni nada en espera, cambia de modo', () => {
    beforeEach(() => {
      act(() => A.newTask())
      expect(C.useTasks.getState()).toMatchObject({ activeTaskId: null, returnTask: null })
    })
    it('el borrador, los adjuntos y los elementos pasan juntos, y vuelven juntos', async () => {
      const mine = unsent()
      act(() => void A.setAccessMode(true))
      await settled()
      await answer(0)
      expect(at()).toMatchObject({ ...mine, fullAccess: true, activeTaskId: null, phase: 'ready' })
      act(() => void A.setAccessMode(false))
      await settled()
      await answer(1)
      expect(at()).toMatchObject({ ...mine, fullAccess: false, activeTaskId: null, phase: 'ready' })
    })
    it('si el motor no arranca siguen en la caja, también al reintentar', async () => {
      const mine = unsent()
      act(() => void A.setAccessMode(true))
      await settled()
      await answer([0, 'error'])
      expect(at()).toMatchObject({ ...mine, phase: 'error' })
      act(() => void A.selectFolderChecked(DIR))
      await settled()
      await answer(1)
      expect(at()).toMatchObject({ ...mine, fullAccess: true, phase: 'ready' })
    })
    it('si main niega el Control total siguen en el aislado', async () => {
      const mine = unsent()
      act(() => void A.setAccessMode(true))
      await settled()
      held[0].refuse(new Error(FULL_ACCESS_NOT_GRANTED))
      await settled()
      await answer(1)
      expect(at()).toMatchObject({ ...mine, fullAccess: false, activeTaskId: null, phase: 'ready' })
    })
    it('si la carpeta no está autorizada para el aislado, los archivos esperan en ella', async () => {
      act(() => void A.setAccessMode(true))
      await settled()
      await answer(0)
      const { draft, attachments, elements } = unsent()
      act(() => C.useTasks.setState({ folders: [] }))
      act(() => void A.setAccessMode(false))
      await settled()
      expect(at()).toMatchObject({ folder: null, draft, attachments: [], elements: [] })
      act(() => void A.setAccessMode(true))
      await settled()
      await answer(1)
      expect(at()).toMatchObject({ folder: DIR, fullAccess: true, activeTaskId: null, draft, attachments, elements })
    })
    it('si se va a otra carpeta mientras cambia, los adjuntos no la siguen', async () => {
      unsent()
      act(() => void A.setAccessMode(true))
      await settled()
      pin('b', ONE)
      await answer(1, 0)
      expect(at()).toMatchObject({ folder: ONE, activeTaskId: 'b', draft: 'mi borrador', attachments: [], elements: [] })
    })
  })

  describe('«Volver a preguntar a macOS» que contesta tarde', () => {
    const api = (window as unknown as { api: Record<string, unknown> }).api
    let checked: string[]
    let reads: Array<(status?: string) => Promise<void>>
    let holdReads: boolean
    let reset: PromiseWithResolvers<{ result: string }>
    const cardFor = (dir: string, owner: 'tasks' | 'code' = 'tasks') =>
      act(() => access.setBlockedFolder({ dir, reason: 'denied', canReset: true, cause: 'app', owner }))
    const askAgain = async (): Promise<void> => {
      click(button(t('code.folderAccess.askAgain')))
      await settled()
    }
    const finish = async (result = 'reset'): Promise<void> => {
      reset.resolve({ result })
      await settled()
      for (let i = 0; i < held.length; i++) await answer(i)
    }

    beforeEach(() => {
      checked = []
      reads = []
      holdReads = false
      reset = Promise.withResolvers()
      act(() => useUi.setState({ mode: 'tasks' }))
      api.code = {
        git: { status: () => undefined },
        dialog: {
          checkFolderAccess: (dir: string) => {
            checked.push(dir)
            if (!holdReads) return Promise.resolve({ status: 'granted', canReset: false })
            return new Promise((resolve) =>
              reads.push(async (status = 'granted') => {
                resolve({ status, canReset: true })
                await settled()
              })
            )
          },
          resetFolderPermission: () => reset.promise
        }
      }
    })
    afterEach(async () => {
      reset.resolve({ result: 'reset' })
      for (const end of reads) await end()
      await settled()
      delete api.code
      act(() => access.setBlockedFolder(null))
    })

    it('control: sin moverse, comprueba otra vez y abre la carpeta', async () => {
      cardFor(ONE)
      await askAgain()
      await finish()
      expect(checked).toEqual([ONE])
      expect(at()).toMatchObject({ folder: ONE, phase: 'ready' })
      expect(access.getBlockedFolder()).toBeNull()
    })

    const MOVES: Array<[string, () => unknown, Record<string, unknown>, string | null]> = [
      ['abrir otra tarea', () => act(() => A.openTask('otra')), { folder: DIR, activeTaskId: 'otra' }, null],
      ['Nueva tarea', () => act(() => A.newTask()), { folder: DIR, activeTaskId: null }, null],
      ['abrir una tarea de otra carpeta', () => pin('b', TWO), { folder: TWO, activeTaskId: 'b' }, null],
      ['elegir otra carpeta', () => act(() => void A.selectFolderChecked(TWO)), { folder: TWO }, null],
      ['cerrar la tarjeta', () => click(button(t('code.ui.cancel'))), { folder: DIR, activeTaskId: 's' }, null],
      ['cambiar a Control total', () => act(() => void A.setAccessMode(true)), { folder: DIR, fullAccess: true }, null],
      ['pasar a Code', () => act(() => useUi.getState().setMode('code')), { folder: DIR, activeTaskId: 's' }, null],
      ['aparecer otra tarjeta', () => cardFor(TWO), { folder: DIR, activeTaskId: 's' }, TWO],
      ['aparecer una de Code', () => cardFor(TWO, 'code'), { folder: DIR, activeTaskId: 's' }, TWO]
    ]
    it.each(MOVES.flatMap((m) => ['reset', 'failed'].map((r) => [m[0], r, m[1], m[2], m[3]] as const)))(
      '%s mientras se borra la decisión (%s): no vuelve a la carpeta ni toca otro aviso',
      async (_name, result, go, place, left) => {
        cardFor(ONE)
        await askAgain()
        await go()
        await settled()
        await finish(result)
        expect(checked).not.toContain(ONE)
        expect(held.map((h) => h.folder)).not.toContain(ONE)
        expect(at()).toMatchObject({ phase: 'ready', ...place })
        expect(access.getBlockedFolder()?.dir ?? null).toBe(left)
      }
    )

    it.each([
      ['abrir una tarea de otra carpeta', () => pin('b', TWO), { folder: TWO, activeTaskId: 'b' }, null],
      ['pasar a Code', () => act(() => useUi.getState().setMode('code')), { folder: DIR, activeTaskId: 's' }, null],
      ['aparecer una de Code', () => cardFor(TWO, 'code'), {}, TWO]
    ] as Array<[string, () => unknown, Record<string, unknown>, string | null]>)(
      '%s mientras macOS vuelve a preguntar',
      async (_name, go, place, left) => {
        holdReads = true
        cardFor(ONE)
        await askAgain()
        await finish()
        expect(checked).toEqual([ONE])
        await go()
        await settled()
        await reads[0]()
        for (let i = 0; i < held.length; i++) await answer(i)
        if (!left) expect(held.map((h) => h.folder)).not.toContain(ONE)
        expect(at()).toMatchObject(place)
        expect(access.getBlockedFolder()?.dir ?? null).toBe(left)
      }
    )
  })
})
