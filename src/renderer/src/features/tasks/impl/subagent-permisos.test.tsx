// @vitest-environment jsdom
/**
 * Tareas: permisos y preguntas de un AYUDANTE (sesión hija). Se ven en la tarea raíz rotulados con su nombre, sin «Siempre»;
 * «Siempre» desde una hija no guarda reglas de la carpeta; la tarea cuenta como «trabajando» mientras sus ayudantes de fondo
 * trabajan; Detener la tarea detiene también a los ayudantes; una tarea sin hijas se comporta como antes.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionRequest } from '@opencode-ai/sdk/v2/client'
import { assistantMessage, sessionCreated, msgUpdated, partUpdated, textPart, userMessage } from '../../../../../test/fixtures/events'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const cw = vi.hoisted(() =>
  vi.fn((...a: unknown[]) => Promise.resolve((a[0] === 'tasks:learn:get' ? { usuario: [], proyecto: [] } : []) as unknown))
)
vi.mock('../bridge', async (orig) => ({ ...(await orig<typeof import('../bridge')>()), cw }))
vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

const FOLDER = '/proj'
const NOW = Date.now()
const sess = (id: string, parentID?: string): never =>
  ({ id, parentID, title: id, directory: FOLDER, time: { created: NOW, updated: NOW } }) as never
const taskPart = {
  id: 'p1',
  sessionID: 'root',
  messageID: 'm1',
  type: 'tool',
  callID: 'c1',
  tool: 'task',
  state: { status: 'completed', input: { description: 'Revisar logs' }, metadata: { sessionId: 'kid', background: true } }
}
const perm = (sessionID: string, over: Partial<PermissionRequest> = {}): PermissionRequest =>
  ({
    id: `perm_${sessionID}`,
    sessionID,
    permission: 'bash',
    patterns: ['npm run build'],
    metadata: { command: 'npm run build' },
    always: ['npm run build'],
    ...over
  }) as PermissionRequest

let S: typeof import('../../../stores/sessions')
let C: typeof import('./store')
let A: typeof import('./actions')
let PP: typeof import('./PermissionPrompt')
let Q: typeof import('./QuestionPrompt')
let H: typeof import('./useTaskStatusOf')
let host: HTMLDivElement
let root: Root
const reply = vi.fn((..._a: unknown[]) => Promise.resolve({ data: true }))
const abort = vi.fn((..._a: unknown[]) => Promise.resolve({ data: true }))

beforeEach(async () => {
  vi.unstubAllGlobals()
  vi.stubGlobal('navigator', { userAgent: 'test', language: 'es', languages: ['es'] })
  vi.resetModules()
  localStorage.clear()
  cw.mockClear()
  reply.mockClear()
  abort.mockClear()
  ;(await import('@shared/i18n')).setLang('es')
  S = await import('../../../stores/sessions')
  C = await import('./store')
  A = await import('./actions')
  PP = await import('./PermissionPrompt')
  Q = await import('./QuestionPrompt')
  H = await import('./useTaskStatusOf')
  ;(window as unknown as { api: { platform: string } }).api = { platform: 'darwin' }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  S.useSessions.setState({
    sessions: { root: sess('root'), kid: sess('kid', 'root') },
    messages: { root: [{ info: { id: 'm1' } as never, parts: [taskPart as never] }] },
    status: {},
    errors: {}
  })
  C.useTasks.setState({
    folder: FOLDER,
    activeTaskId: 'root',
    client: { permission: { reply }, session: { abort } } as never,
    conn: { folder: FOLDER, directory: FOLDER, pathMap: { kind: 'identity' }, baseUrl: 'http://cw1', fullAccess: false } as never
  })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  delete (window as unknown as { api?: unknown }).api
})

describe('permiso de un ayudante en Tareas', () => {
  it.each([
    ['evento', 'hija'],
    ['reconexión', 'hija'],
    ['evento', 'raíz'],
    ['reconexión', 'raíz']
  ])('task_id solo recupera el encargo posterior por %s al detener la %s', async (via, alcance) => {
    const { client, conn } = C.useTasks.getState()
    S.useSessions.setState({ sessionSource: { root: conn!.baseUrl, kid: conn!.baseUrl } })
    const permiso = (id: string, messageID: string) => perm('kid', { id, tool: { messageID, callID: id } })
    const evento = (properties: PermissionRequest) => C.handleEvent({ type: 'permission.asked', properties } as never, FOLDER)
    const encargo = (id: string, created: number) => {
      const time = { created }
      const parentID = 'pedido-' + id
      C.handleEvent(msgUpdated(userMessage(parentID, 'kid', { time }), FOLDER).event, FOLDER)
      C.handleEvent(partUpdated(textPart('texto-' + id, parentID, 'kid', 'Revisar logs'), FOLDER).event, FOLDER)
      C.handleEvent(msgUpdated(assistantMessage(id, 'kid', { time, parentID }), FOLDER).event, FOLDER)
    }
    const entregar = async (...solicitudes: PermissionRequest[]) => {
      if (via === 'evento') return solicitudes.forEach(evento)
      Object.assign(client!.session, {
        list: async () => ({ data: [sess('root')] }),
        status: async () => ({ data: {} }),
        messages: async () => ({ data: [] }),
        todo: async () => ({ data: [] })
      })
      Object.assign(client!, { question: { list: async () => ({ data: [] }) } })
      Object.assign(client!.permission, { list: async () => ({ data: solicitudes }) })
      await C.resync()
    }
    encargo('anterior', 1000)
    if (alcance === 'hija') {
      await A.abortTaskHelper(client!, 'kid', FOLDER, 'root')
      expect(abort).toHaveBeenCalledExactlyOnceWith({ sessionID: 'kid', directory: FOLDER })
    } else {
      Object.assign(client!.session, { promptAsync: async () => ({ data: {} }) })
      C.useTasks.setState({ phase: 'ready' })
      await A.abortTask()
      await A.sendToTask('continúa', { providerID: 'opencode', modelID: 'nuevo' })
      const { permissionCycle } = await import('./permission-cycle')
      expect(permissionCycle(client!).stopped.has('root')).toBe(false)
    }
    S.useSessions.getState().setStatus('kid', 'idle')
    S.useSessions.getState().setStatus('kid', 'busy')
    evento(permiso('cerrado', 'anterior'))
    encargo('actual', Date.now() + 1)
    const nuevo = permiso('nuevo', 'actual')
    await entregar(nuevo, permiso('tardío', 'anterior'), permiso('cerrado', 'actual'))
    expect(C.useTasks.getState().permissions).toEqual({ nuevo })
    for (const requestID of ['cerrado', 'tardío']) expect(reply).toHaveBeenCalledWith({ requestID, directory: FOLDER, reply: 'reject' })
    expect(reply).toHaveBeenCalledTimes(2)
    await A.replyPermission(nuevo.id, 'once')
    expect(reply).toHaveBeenCalledWith({ requestID: nuevo.id, directory: FOLDER, reply: 'once' })
    S.useSessions.getState().setStatus('kid', 'idle')
    await A.abortTask()
    encargo('posterior', Date.now() + 2)
    await entregar(permiso('raíz-detenida', 'posterior'))
    expect(C.useTasks.getState().permissions).toEqual({})
    expect(reply).toHaveBeenCalledWith({ requestID: 'raíz-detenida', directory: FOLDER, reply: 'reject' })
  })

  it('la tarjeta lo rotula con el nombre del ayudante y no ofrece «Siempre»', () => {
    act(() => root.render(createElement(PP.PermissionCard, { request: perm('kid') })))
    expect(host.textContent).toContain('Ayudante «Revisar logs»')
    expect(host.textContent).not.toMatch(/no volver a preguntar/i)
    expect(host.textContent).toContain('Permitir')
  })

  it('la de la propia tarea queda como siempre (sin rótulo de ayudante)', () => {
    act(() => root.render(createElement(PP.PermissionCard, { request: perm('root') })))
    expect(host.textContent).not.toContain('Ayudante')
  })

  it('responder llama al motor con el id y la carpeta del permiso de la hija', async () => {
    await A.replyPermission('perm_kid', 'once')
    expect(reply).toHaveBeenCalledWith({ requestID: 'perm_kid', directory: FOLDER, reply: 'once' })
  })

  it('«Siempre» desde una hija se responde «una vez» y NO guarda ninguna regla de la carpeta', async () => {
    await A.replyPermissionAlways(perm('kid'))
    expect(reply).toHaveBeenCalledTimes(1)
    expect(reply.mock.calls[0]![0]).toMatchObject({ requestID: 'perm_kid', reply: 'once' })
    expect(cw).not.toHaveBeenCalledWith('tasks:rules:add', expect.anything())
  })

  it('«Siempre» desde la propia tarea sigue guardando la regla (sin cambios)', async () => {
    await A.replyPermissionAlways(perm('root'))
    expect(reply.mock.calls[0]![0]).toMatchObject({ requestID: 'perm_root', reply: 'always' })
    expect(cw).toHaveBeenCalledWith('tasks:rules:add', expect.objectContaining({ folder: FOLDER, permission: 'bash' }))
  })

  it('un 404 al responder «Siempre» retira el permiso y no guarda una regla permanente', async () => {
    const pendiente = perm('root')
    C.useTasks.setState({ permissions: { [pendiente.id]: pendiente } })
    reply.mockResolvedValueOnce({ response: { status: 404 }, error: { name: 'NotFoundError' } } as never)
    await A.replyPermissionAlways(pendiente)
    expect(C.useTasks.getState().permissions).toEqual({})
    expect(cw).not.toHaveBeenCalledWith('tasks:rules:add', expect.anything())
  })

  it.each(['detener', 'caducar'])('una carpeta no queda como confiable al %s la petición', async (fin) => {
    const pendiente = perm('root', { permission: 'external_directory', patterns: ['/otra/*'] })
    const conn = { ...C.useTasks.getState().conn!, fullAccess: true }
    C.useTasks.setState({ conn, permissions: { [pendiente.id]: pendiente } })
    if (fin === 'detener') await A.abortTask()
    else reply.mockResolvedValueOnce({ response: { status: 404 }, error: { name: 'NotFoundError' } } as never)
    await A.answerFolderRequest(pendiente, { kind: 'allow', path: '/otra', mode: 'ro', trust: true })
    expect(cw).not.toHaveBeenCalledWith('tasks:trusted:set', expect.anything())
    expect(cw).not.toHaveBeenCalledWith('tasks:folders:link', expect.anything())
    expect(reply).toHaveBeenCalledTimes(1)
  })

  it('un error tipado de permiso ausente limpia la tarjeta y los fallos de red se pueden reintentar', async () => {
    const pendiente = perm('root')
    C.useTasks.setState({ permissions: { [pendiente.id]: pendiente } })
    reply.mockRejectedValueOnce(new Error('Sin conexión'))
    await expect(A.replyPermissionAlways(pendiente)).rejects.toThrow('Sin conexión')
    expect(C.useTasks.getState().permissions[pendiente.id]).toBe(pendiente)
    reply.mockRejectedValueOnce({ _tag: 'PermissionNotFoundError' })
    await A.replyPermissionAlways(pendiente)
    expect(C.useTasks.getState().permissions).toEqual({})
    expect(cw).not.toHaveBeenCalledWith('tasks:rules:add', expect.anything())
  })

  it('una lista atrasada no repone un permiso rechazado ni borra el nuevo de otra sesión', async () => {
    const pendiente = perm('root')
    const otra = perm('otra')
    const list = vi.fn(async () => {
      await A.abortTask()
      C.handleEvent({ type: 'permission.asked', properties: otra } as never, FOLDER)
      return { data: [pendiente] }
    })
    const client = {
      session: {
        abort,
        list: async () => ({ data: [sess('root'), sess('otra')] }),
        status: async () => ({ data: {} }),
        messages: async () => ({ data: [] })
      },
      question: { list: async () => ({ data: [] }) },
      permission: { reply, list }
    }
    C.useTasks.setState({ client: client as never, permissions: { [pendiente.id]: pendiente } })
    await C.resync()
    expect(list).toHaveBeenCalledOnce()
    expect(C.useTasks.getState().permissions).toEqual({ [otra.id]: otra })
    expect(reply).toHaveBeenCalledOnce()
    list.mockResolvedValueOnce({ error: { message: 'sin conexión' } } as never)
    await C.resync()
    expect(list).toHaveBeenCalledTimes(2)
    expect(C.useTasks.getState().permissions).toEqual({ [otra.id]: otra })
  })

  it('el atajo conserva los permisos de las tareas aisladas ajenas al control físico', async () => {
    const on = vi.spyOn(await import('../bridge'), 'onTasks').mockReturnValue(() => undefined)
    try {
      const { conn, client } = C.useTasks.getState()
      const { permissionCycle } = await import('./permission-cycle')
      const otro = perm('otra')
      const propia = perm('kid')
      S.useSessions.setState((s) => ({
        sessions: { ...s.sessions, otra: sess('otra'), distinta: sess('distinta') },
        sessionSource: { root: conn!.baseUrl, kid: conn!.baseUrl, otra: conn!.baseUrl, distinta: 'http://otro' }
      }))
      C.useTasks.setState({ permissions: { [propia.id]: propia, [otro.id]: otro } })
      C.syncActivity()
      const cut = on.mock.calls.find(([channel]) => channel === 'computer:isolatedStopped')![1] as (x: unknown) => void
      cw.mockResolvedValueOnce({ stopped: false, shortcutRegistered: true })
      await C.syncKillState()
      expect(on.mock.calls.filter(([channel]) => channel === 'computer:isolatedStopped')).toHaveLength(1)
      cut({ at: Date.now(), sessionIds: ['root', 'distinta', 'ausente'] })
      expect(C.useTasks.getState().permissions).toEqual({ [otro.id]: otro })
      expect([...permissionCycle(client!).stopped.keys()]).toEqual(['root'])
      expect(reply).toHaveBeenCalledExactlyOnceWith({ requestID: propia.id, directory: FOLDER, reply: 'reject' })
      C.handleEvent({ type: 'permission.asked', properties: perm('root') } as never, FOLDER)
      expect(C.useTasks.getState().permissions).toEqual({ [otro.id]: otro })
      expect(reply).toHaveBeenCalledTimes(2)
    } finally {
      on.mockRestore()
    }
  })

  it('al volver a una carpeta no revive un permiso antiguo aunque su rechazo fallara', async () => {
    const { conn } = C.useTasks.getState()
    const { bindPermissionCycle, permissionCycle, closeRequest } = await import('./permission-cycle')
    const previo = C.useTasks.getState().client!
    bindPermissionCycle(previo, conn!)
    const permiso = perm('root')
    C.useTasks.setState({ permissions: { [permiso.id]: permiso } })
    reply.mockRejectedValueOnce(new Error('desconectado'))
    await A.abortTask()
    const otra = { ...conn!, folder: '/otro', directory: '/otro' }
    const distinto = C.makeClient(otra)
    expect(permissionCycle(distinto).stopped.size).toBe(0)
    expect(permissionCycle(distinto).closed.size).toBe(0)
    const nuevo = C.makeClient(conn!)
    expect(permissionCycle(nuevo).stopped.has('root')).toBe(true)
    expect(permissionCycle(nuevo).closed.has(permiso.id)).toBe(true)
    closeRequest(previo, 'otra-tardía')
    expect(permissionCycle(nuevo).closed.has('otra-tardía')).toBe(false)
    C.useTasks.setState({ client: nuevo })
    C.handleEvent({ type: 'permission.asked', properties: permiso } as never, FOLDER)
    expect(C.useTasks.getState().permissions).toEqual({})
  })

  it('retira el permiso de origen pendiente al saberse que era de una raíz detenida', async () => {
    const { conn } = C.useTasks.getState()
    S.useSessions.setState({ sessionSource: { root: conn!.baseUrl } })
    await A.abortTask()
    const propia = perm('no-listada')
    C.useTasks.setState({ permissions: { [propia.id]: propia } })
    C.handleEvent(sessionCreated(sess('no-listada', 'root'), FOLDER).event, FOLDER)
    expect(C.useTasks.getState().permissions).toEqual({})
    expect(reply).toHaveBeenCalledExactlyOnceWith({ requestID: propia.id, directory: FOLDER, reply: 'reject' })
  })

  it.each([true, false])('la parada global fuera de Overdrive respeta el modo de la carpeta (control %s)', async (fullAccess) => {
    const bridge = await import('../bridge')
    const on = vi.spyOn(bridge, 'onTasks').mockReturnValue(() => undefined)
    try {
      const pendiente = perm('root')
      const conn = { ...C.useTasks.getState().conn!, fullAccess }
      C.useTasks.setState({ conn, permissions: { [pendiente.id]: pendiente } })
      const anterior = Promise.withResolvers<unknown>()
      cw.mockReturnValueOnce(anterior.promise)
      const read = C.syncKillState()
      const kill = on.mock.calls.find(([channel]) => channel === 'computer:killState')![1] as (x: unknown) => void
      kill({ stopped: true, stoppedAt: 135, shortcutRegistered: true })
      anterior.resolve({ stopped: false, shortcutRegistered: true })
      await read
      expect(C.useTasks.getState().controlStoppedAt).toBe(135)
      const tardia = perm('kid', { id: 'perm_despues' })
      C.handleEvent({ type: 'permission.asked', properties: tardia } as never, FOLDER)
      if (!fullAccess) {
        expect(Object.keys(C.useTasks.getState().permissions).sort()).toEqual(['perm_despues', 'perm_root'])
        expect(reply).not.toHaveBeenCalled()
        return
      }
      await A.replyPermissionAlways(pendiente)
      expect(C.useTasks.getState().permissions).toEqual({})
      expect(reply.mock.calls.map(([x]) => (x as { reply: string }).reply)).toEqual(['reject', 'reject'])
      expect(cw).not.toHaveBeenCalledWith('tasks:rules:add', expect.anything())
      kill({ stopped: false, shortcutRegistered: true })
      C.handleEvent({ type: 'permission.asked', properties: pendiente } as never, FOLDER)
      expect(C.useTasks.getState().permissions).toEqual({})
    } finally {
      on.mockRestore()
    }
  })

  it('cerrar una consulta lateral retira su permiso aunque figure en reposo y conserva a la tarea', async () => {
    const padre = perm('root')
    const consulta = perm('kid')
    C.useTasks.setState({
      sideChat: { taskId: 'root', sessionId: 'kid' },
      permissions: { [padre.id]: padre, [consulta.id]: consulta }
    })
    A.closeSideChat()
    expect(abort).toHaveBeenCalledWith({ sessionID: 'kid', directory: FOLDER })
    expect(abort).toHaveBeenCalledTimes(1)
    expect(C.useTasks.getState().permissions).toEqual({ [padre.id]: padre })
    await A.replyPermission(consulta.id, 'once')
    expect(reply).toHaveBeenCalledTimes(1)
    expect(reply).toHaveBeenCalledWith({ requestID: consulta.id, directory: FOLDER, reply: 'reject' })
  })

  it('la pregunta de un ayudante lleva su rótulo', () => {
    const req = { id: 'q1', sessionID: 'kid', questions: [] } as never
    act(() => root.render(createElement(Q.QuestionCard, { request: req })))
    expect(host.textContent).toContain('Pregunta del ayudante «Revisar logs»')
  })

  it('el aviso de aprobación de una hija dice «ayudante» y abre la tarea raíz', async () => {
    const notify = await import('../../../lib/notify')
    C.handleEvent({ type: 'permission.asked', properties: perm('kid') } as never, FOLDER)
    expect(notify.sendNotification).toHaveBeenCalledWith(
      'Un ayudante de una tarea necesita tu aprobación',
      'root',
      expect.objectContaining({ mode: 'tasks', id: 'root' })
    )
  })
})

describe('«trabajando» de la tarea con ayudantes en segundo plano', () => {
  function StatusProbe(): React.JSX.Element {
    const statusOf = H.useTaskStatusOf()
    return createElement('span', null, statusOf(S.useSessions.getState().sessions['root'] as never))
  }

  it('la tarea en reposo con una hija de fondo trabajando figura «running»', () => {
    S.useSessions.setState({ status: { root: 'idle', kid: 'busy' } })
    act(() => root.render(createElement(StatusProbe)))
    expect(host.textContent).toBe('running')
  })

  it('sin hijas (o con la hija en reposo) el estado es el de siempre', () => {
    S.useSessions.setState({ status: { root: 'idle', kid: 'idle' } })
    act(() => root.render(createElement(StatusProbe)))
    expect(host.textContent).not.toBe('running')
    act(() => S.useSessions.setState({ sessions: { root: sess('root') }, messages: {}, status: { root: 'idle' } }))
    act(() => root.render(createElement(StatusProbe)))
    expect(host.textContent).not.toBe('running')
  })

  it('Detener la tarea detiene también a la hija viva, cada una con su sesión', async () => {
    S.useSessions.setState({ status: { root: 'busy', kid: 'busy' } })
    await A.abortTask()
    expect(abort.mock.calls.map((c) => (c[0] as { sessionID: string }).sessionID)).toEqual(['root', 'kid'])
  })

  it('Detener una tarea sin hijas aborta solo esa sesión', async () => {
    S.useSessions.setState({ sessions: { root: sess('root') }, messages: {}, status: { root: 'busy' } })
    await A.abortTask()
    expect(abort).toHaveBeenCalledTimes(1)
  })

  it('Detener retira permisos de raíz e hijas pero conserva otras sesiones y descarta aprobaciones tardías', async () => {
    const hija = perm('kid')
    const otro = perm('otra')
    const raiz = perm('root')
    C.useTasks.setState({
      permissions: { [raiz.id]: raiz, [hija.id]: hija, [otro.id]: otro },
      autoPending: { [hija.id]: true, [otro.id]: true },
      autoNotes: { [raiz.id]: 'nota', [otro.id]: 'otra' }
    })
    const fin = A.abortTask()
    expect(cw).toHaveBeenCalledWith('tasks:auto:turn', { folder: FOLDER, fullAccess: false, sessionId: 'root', stopped: true })
    expect(cw).not.toHaveBeenCalledWith('tasks:auto:turn', expect.objectContaining({ sessionId: 'otra' }))
    expect(C.useTasks.getState().permissions).toEqual({ [otro.id]: otro })
    await fin
    await A.replyPermissionAlways(raiz)
    await A.replyPermission(hija.id, 'once')
    expect(C.useTasks.getState().autoPending).toEqual({ [otro.id]: true })
    expect(C.useTasks.getState().autoNotes).toEqual({ [otro.id]: 'otra' })
    expect(reply.mock.calls.map(([x]) => (x as { reply: string }).reply)).toEqual(['reject', 'reject'])
    expect(cw).not.toHaveBeenCalledWith('tasks:rules:add', expect.anything())
    C.handleEvent({ type: 'permission.asked', properties: perm('kid', { id: 'perm_tarde' }) } as never, FOLDER)
    expect(C.useTasks.getState().permissions).toEqual({ [otro.id]: otro })
    expect(reply).toHaveBeenLastCalledWith(expect.objectContaining({ requestID: 'perm_tarde', reply: 'reject' }))
  })

  it('si el aborto de la raíz falla también intenta detener a la hija y nunca aprueba por descarte', async () => {
    const hija = perm('kid')
    C.useTasks.setState({ permissions: { [hija.id]: hija } })
    S.useSessions.setState({ status: { root: 'busy', kid: 'busy' } })
    abort.mockRejectedValueOnce(new Error('corte local'))
    await A.abortTask()
    expect(abort).toHaveBeenCalledTimes(2)
    expect(C.useTasks.getState().error).toContain('corte local')
    expect(C.useTasks.getState().permissions).toEqual({})
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ requestID: hija.id, reply: 'reject' }))
  })

  it('una respuesta del servidor anterior no borra una solicitud con el mismo id de la conexión nueva', async () => {
    const antes = perm('root')
    const despues = perm('otra', { id: antes.id })
    C.useTasks.setState({ permissions: { [antes.id]: antes } })
    const fin = A.replyPermission(antes.id, 'once')
    C.useTasks.setState({ client: {} as never, permissions: { [despues.id]: despues } })
    await fin
    expect(C.useTasks.getState().permissions).toEqual({ [despues.id]: despues })
  })
})

it('V31: el permiso del ayudante en Overdrive incluye su modelo visible', async () => {
  const { useProviders } = await import('../../../stores/providers')
  useProviders.setState({ providers: [{ id: 'p', models: { modelo: { name: 'Modelo del ayudante' } } }] as never })
  S.useSessions.setState((s) => ({
    messages: { ...s.messages, kid: [{ info: { id: 'a', role: 'assistant', providerID: 'p', modelID: 'modelo' } as never, parts: [] }] }
  }))
  act(() => root.render(createElement(PP.PermissionCard, { request: perm('kid') })))
  expect(host.textContent).toContain('Modelo: Modelo del ayudante')
})
