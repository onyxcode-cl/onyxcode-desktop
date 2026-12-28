/**
 * Permisos y preguntas de sesiones HIJAS (subagentes): llegan con el `sessionID` de la hija mientras la raíz figura `idle`.
 * La conversación raíz los muestra, responde contra la hija correcta, «siempre» no amplía nada y cuenta como «ocupada».
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  assistantMessage,
  makeSession,
  msgUpdated,
  partUpdated,
  permAsked,
  resetEventIds,
  sessionCreated,
  statusBusy,
  statusIdle,
  textPart,
  type TraceEvent,
  userMessage,
  toolPart
} from '../../../../../test/fixtures/events'
import { rulesetFor } from './permission-rules'

const sendNotification = vi.hoisted(() => vi.fn())
vi.mock('../../../lib/notify', () => ({ sendNotification, setAttentionCount: vi.fn() }))

type Store = typeof import('./store')
let useCode: Store['useCode']
let useServer: (typeof import('../../../stores/server'))['useServer']
const D = '/work/code'

beforeEach(async () => {
  vi.resetModules()
  sendNotification.mockClear()
  resetEventIds()
  ;({ useCode } = await import('./store'))
  ;({ useServer } = await import('../../../stores/server'))
  useCode.setState({ directory: D })
})

const st = (): ReturnType<Store['useCode']['getState']> => useCode.getState()
const apply = (te: TraceEvent): void => st().applyEvent(te.event, te.directory)

function install(): {
  reply: ReturnType<typeof vi.fn>
  v2reply: ReturnType<typeof vi.fn>
  abort: ReturnType<typeof vi.fn>
  update: ReturnType<typeof vi.fn>
} {
  const reply = vi.fn(() => Promise.resolve({ data: true }))
  const v2reply = vi.fn(() => Promise.resolve({ data: true }))
  const abort = vi.fn(() => Promise.resolve({ data: true }))
  const update = vi.fn(() => Promise.resolve({ data: {} }))
  useServer.setState({
    client: {
      permission: { reply, list: () => Promise.resolve({ data: [] }) },
      v2: { session: { permission: { reply: v2reply } } },
      session: { abort, update, status: () => Promise.resolve({ data: {} }) },
      question: { list: () => Promise.resolve({ data: [] }) }
    } as never
  })
  return { reply, v2reply, abort, update }
}

/** Raíz abierta con un subagente de fondo («Revisar logs») como sesión hija. */
function openWithHelper(): void {
  apply(sessionCreated(makeSession('root', D, { title: 'Mi proyecto', permission: rulesetFor('manual') })))
  apply(sessionCreated(makeSession('kid', D, { parentID: 'root', title: 'Revisar logs (@explore subagent)' })))
  apply(msgUpdated(userMessage('m1', 'root'), D))
  apply(
    partUpdated(
      toolPart('p1', 'm1', 'root', 'task', {
        status: 'completed',
        input: { description: 'Revisar logs', subagent_type: 'explore', background: true },
        metadata: { sessionId: 'kid', background: true }
      }),
      D
    )
  )
  useCode.setState({ activeSessionID: 'root' })
}

const ask = (
  id: string,
  sessionID: string,
  permission = 'bash',
  command = 'npm run build',
  tool?: { messageID: string; callID: string }
): void =>
  st().applyEvent(
    {
      type: 'permission.asked',
      properties: { id, sessionID, permission, patterns: [command], metadata: { command }, always: [command], tool }
    } as never,
    D
  )

describe('reconexión de ayudantes', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function engine(permissions: string[], questions: string[] = [], forms: string[] = []) {
    install()
    const client = useServer.getState().client!
    const get = vi.fn(async ({ sessionID }: { sessionID: string }) => ({
      data: makeSession(sessionID, sessionID === 'ajena' ? '/otro' : D, { parentID: sessionID.startsWith('nieta') ? 'madre' : 'root' })
    }))
    Object.assign(client.session, { list: async () => ({ data: [makeSession('root', D)] }), get })
    Object.assign(client.permission, {
      list: async () => ({
        data: permissions.map((sessionID) => ({ id: 'p_' + sessionID, sessionID, permission: 'edit', patterns: ['a'], always: [] }))
      })
    })
    Object.assign(client.question, {
      list: async () => ({ data: questions.map((sessionID) => ({ id: 'q_' + sessionID, sessionID, questions: [] })) })
    })
    useServer.setState({ connection: { baseUrl: 'http://motor.invalid', authorization: 'test', chatDirectory: '/chat' } as never })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json(
        forms.map((sessionID) => ({
          id: 'eli_' + sessionID,
          sessionID,
          server: 'crm',
          message: 'Dato',
          fields: [{ name: 'nombre', type: 'string', required: true, maxLength: 50 }],
          expiresAt: Date.now() + 60_000
        }))
      )
    )
    return get
  }

  it('recupera preguntas y formularios sin permiso y el formulario que comparte hija con un permiso', async () => {
    const get = engine(['ambos'], ['pregunta', 'ajena'], ['formulario', 'ambos', 'ajena'])
    await st().loadSessions(D)
    expect(Object.keys(st().questions)).toEqual(['q_pregunta'])
    expect(Object.keys(st().elicitations).sort()).toEqual(['eli_ambos', 'eli_formulario'])
    expect(st().permissions.p_ambos?.sessionID).toBe('ambos')
    expect(st().sessions.ajena).toBeUndefined()
    expect(get).toHaveBeenCalledTimes(4)
  })

  it('conserva a las dos nietas que recuperan a la vez a la misma madre', async () => {
    const get = engine(['nieta1', 'nieta2'])
    await st().loadSessions(D)
    expect(Object.keys(st().permissions).sort()).toEqual(['p_nieta1', 'p_nieta2'])
    expect(st().sessions.madre?.parentID).toBe('root')
    expect(get.mock.calls.filter(([request]) => request.sessionID === 'madre')).toHaveLength(1)
  })
})

describe('permisos de un subagente (sesión hija)', () => {
  it('al reanudar la raíz Auto rechaza permisos nuevos del turno detenido y admite los del encargo siguiente', async () => {
    const { reply } = install()
    ;(await import('./permission-rules')).setFolderMcp(D, { items: [], complete: true, globalConfigRules: [] })
    const root = makeSession('root', D, { permission: rulesetFor('auto') })
    Object.assign(useServer.getState().client!.session, { command: async () => ({ data: {} }), update: async () => ({ data: root }) })
    apply(sessionCreated(root))
    apply(sessionCreated(makeSession('kid', D, { parentID: 'root' })))
    useCode.setState({ activeSessionID: 'root', sessionPermissionModes: { root: 'auto' } })
    function turn(id: string, created: number) {
      const time = { created }
      const messageID = 'a_' + id
      const callID = 'c_' + id
      apply(msgUpdated(userMessage(id, 'kid', { time }), D))
      apply(partUpdated(textPart('t_' + id, id, 'kid', 'Revisa la carpeta'), D))
      apply(msgUpdated(assistantMessage(messageID, 'kid', { parentID: id, time }), D))
      apply(partUpdated(toolPart('b_' + id, messageID, 'kid', 'bash', { status: 'running', input: { command: 'ls -la' } }, callID), D))
      return { messageID, callID }
    }
    const old = turn('antes', Date.now() - 100)
    await st().abort()
    expect(await st().runCommand('revisa', '')).toBe(true)
    ask('tardío', 'kid', 'bash', 'ls -la', old)
    ask('actual', 'kid', 'bash', 'ls -la', turn('después', Date.now() + 1))
    apply(sessionCreated(makeSession('nueva', D, { parentID: 'root' })))
    ask('otra', 'nueva', 'bash', 'ls -la')
    expect(reply).toHaveBeenCalledWith({ requestID: 'tardío', reply: 'reject', directory: D })
    for (const requestID of ['actual', 'otra']) expect(reply).toHaveBeenCalledWith({ requestID, reply: 'once', directory: D })
    expect(reply).toHaveBeenCalledTimes(3)
  })

  it('task_id permite otro encargo tras Detener sin reabrir permisos del anterior', async () => {
    const { reply } = install()
    openWithHelper()
    const permiso = (id: string, messageID: string) => apply(permAsked({ id, sessionID: 'kid', tool: { messageID, callID: id } }, D))
    await st().abortHelper(useServer.getState().client, 'kid', D, 'root')
    apply(statusIdle('kid', D))
    apply(statusBusy('kid', D))
    permiso('sin-turno', 'anterior')
    apply(msgUpdated(userMessage('u0', 'kid'), D))
    apply(partUpdated(textPart('t0', 'u0', 'kid', 'Antes'), D))
    apply(msgUpdated(assistantMessage('anterior', 'kid', { parentID: 'u0' }), D))
    const time = { created: Date.now() + 1 }
    apply(msgUpdated(userMessage('aviso', 'kid', { time }), D))
    apply(partUpdated(textPart('ta', 'aviso', 'kid', 'Aviso', { synthetic: true }), D))
    apply(msgUpdated(assistantMessage('automático', 'kid', { parentID: 'aviso', time }), D))
    permiso('sintético', 'automático')
    apply(msgUpdated(userMessage('u1', 'kid', { time }), D))
    apply(partUpdated(textPart('t1', 'u1', 'kid', 'Otro encargo'), D))
    apply(msgUpdated(assistantMessage('actual', 'kid', { parentID: 'u1', time }), D))
    permiso('nuevo', 'actual')
    permiso('tardío', 'anterior')
    permiso('sin-turno', 'actual')
    expect(Object.keys(st().permissions)).toEqual(['nuevo'])
    for (const requestID of ['sin-turno', 'sintético', 'tardío']) {
      expect(reply).toHaveBeenCalledWith({ requestID, reply: 'reject', directory: D })
    }
    await st().replyPermission(st().permissions.nuevo!, 'once')
    expect(reply).toHaveBeenCalledWith({ requestID: 'nuevo', reply: 'once', directory: D })
  })

  it('detener una hija deja activa a su hermana y detener la raíz respeta el otro proyecto', async () => {
    const { reply } = install()
    openWithHelper()
    useCode.setState({ openDirectories: [D, '/otro'] })
    apply(sessionCreated(makeSession('hermana', D, { parentID: 'root' })))
    apply(sessionCreated(makeSession('otra', '/otro', { permission: rulesetFor('manual') })))
    apply(sessionCreated(makeSession('ajena', '/otro', { parentID: 'otra' })))
    await st().abortHelper(useServer.getState().client, 'kid', D, 'root')
    ask('p_hermana', 'hermana')
    expect(st().permissions.p_hermana?.sessionID).toBe('hermana')
    await st().abort()
    apply(permAsked({ id: 'p_ajena', sessionID: 'ajena' }, '/otro'))
    expect(st().sessionProject.ajena).toBe('/otro')
    expect(st().permissions.p_ajena?.sessionID).toBe('ajena')
    expect(reply).toHaveBeenCalledTimes(1)
    expect(reply).toHaveBeenCalledWith({ requestID: 'p_hermana', reply: 'reject', directory: D })
  })

  it('el permiso de la hija queda guardado con el sessionID de la hija y se atribuye a la conversación raíz', async () => {
    install()
    openWithHelper()
    useCode.setState({ activeSessionID: null })
    ask('perm_kid', 'kid')
    expect(st().permissions['perm_kid']?.sessionID).toBe('kid')
    // El Dock y la lista cuentan la raíz, no la hija.
    expect(st().unread['root']).toBe(true)
    expect(st().unread['kid']).toBeUndefined()
    const { selectCodeAttentionCount } = await import('./store')
    expect(selectCodeAttentionCount(st())).toBe(1)
  })

  it('«una vez» responde contra el permiso de la hija, en el directorio de la hija', async () => {
    const { reply } = install()
    openWithHelper()
    ask('perm_kid', 'kid')
    await st().replyPermission(st().permissions['perm_kid']!, 'once')
    expect(reply).toHaveBeenCalledWith({ requestID: 'perm_kid', reply: 'once', directory: D })
    expect(st().permissions['perm_kid']).toBeUndefined()
  })

  it('detener la conversación rechaza los permisos pendientes de ella y de sus ayudantes (no se pueden aprobar después)', async () => {
    const { reply, abort } = install()
    openWithHelper()
    ask('perm_root', 'root')
    ask('perm_kid', 'kid')
    await st().abort()
    expect(abort).toHaveBeenCalled()
    expect(reply).toHaveBeenCalledWith({ requestID: 'perm_root', reply: 'reject', directory: D })
    expect(reply).toHaveBeenCalledWith({ requestID: 'perm_kid', reply: 'reject', directory: D })
    expect(st().permissions['perm_root']).toBeUndefined()
    expect(st().permissions['perm_kid']).toBeUndefined()
  })

  it('«rechazar» llega tal cual', async () => {
    const { reply } = install()
    openWithHelper()
    ask('perm_kid', 'kid')
    await st().replyPermission(st().permissions['perm_kid']!, 'reject')
    expect(reply).toHaveBeenCalledWith({ requestID: 'perm_kid', reply: 'reject', directory: D })
  })

  it('«siempre» desde una hija se envía como «una vez» y no toca las reglas de la raíz ni de la hija', async () => {
    const { reply, update } = install()
    openWithHelper()
    const before = JSON.stringify(st().sessions['root']?.permission)
    ask('perm_kid', 'kid')
    await st().replyPermission(st().permissions['perm_kid']!, 'always')
    expect(reply).toHaveBeenCalledTimes(1)
    expect(reply).toHaveBeenCalledWith({ requestID: 'perm_kid', reply: 'once', directory: D })
    expect(update).not.toHaveBeenCalled()
    expect(JSON.stringify(st().sessions['root']?.permission)).toBe(before)
  })

  it('«siempre» desde la propia raíz sigue siendo «siempre» (comportamiento de siempre)', async () => {
    const { reply } = install()
    openWithHelper()
    ask('perm_root', 'root')
    await st().replyPermission(st().permissions['perm_root']!, 'always')
    expect(reply).toHaveBeenCalledWith({ requestID: 'perm_root', reply: 'always', directory: D })
  })

  it('el protocolo v2 también degrada «siempre» a «una vez» en una hija', async () => {
    const { v2reply } = install()
    openWithHelper()
    st().applyEvent(
      {
        type: 'permission.v2.asked',
        properties: { id: 'perm_v2', sessionID: 'kid', action: 'bash', resources: ['ls'], metadata: {}, save: ['ls'] }
      } as never,
      D
    )
    await st().replyPermission(st().permissions['perm_v2']!, 'always')
    expect(v2reply).toHaveBeenCalledWith({ sessionID: 'kid', requestID: 'perm_v2', reply: 'once' })
  })

  it('el modo Automático aprueba el mismo comando de lectura de una hija y de la raíz', () => {
    const { reply } = install()
    apply(sessionCreated(makeSession('root', D, { permission: rulesetFor('auto') })))
    apply(sessionCreated(makeSession('kid', D, { parentID: 'root' })))
    useCode.setState({ activeSessionID: 'root' })
    ask('perm_kid', 'kid', 'bash', 'ls -la')
    expect(reply).toHaveBeenCalledWith({ requestID: 'perm_kid', reply: 'once', directory: D })
    // La misma orden en la raíz sí se aprueba (comportamiento previo, sin cambios).
    ask('perm_root', 'root', 'bash', 'ls -la')
    expect(reply).toHaveBeenCalledWith({ requestID: 'perm_root', reply: 'once', directory: D })
  })

  it('aviso nativo: de una hija dice «ayudante», abre la raíz y no se manda con la raíz abierta y enfocada', () => {
    install()
    openWithHelper()
    useCode.setState({ activeSessionID: null })
    ask('perm_kid', 'kid')
    expect(sendNotification).toHaveBeenCalledWith('Un ayudante de Code necesita tu aprobación', 'Mi proyecto', {
      mode: 'code',
      id: 'root',
      directory: D
    })
    sendNotification.mockClear()
    useCode.setState({ activeSessionID: 'root', unread: {} })
    ask('perm_kid2', 'kid')
    expect(sendNotification).not.toHaveBeenCalled()
  })

  it('la pregunta de una hija se guarda con su sessionID y se atribuye a la raíz', () => {
    install()
    openWithHelper()
    useCode.setState({ activeSessionID: null })
    st().applyEvent({ type: 'question.asked', properties: { id: 'q1', sessionID: 'kid', questions: [] } } as never, D)
    expect(st().questions['q1']?.sessionID).toBe('kid')
    expect(sendNotification).toHaveBeenCalledWith('Un ayudante de Code tiene una pregunta para ti', 'Mi proyecto', {
      mode: 'code',
      id: 'root',
      directory: D
    })
  })
})

describe('«ocupado» de la raíz con ayudantes en segundo plano', () => {
  it('la raíz idle con una hija de fondo trabajando figura ocupada', async () => {
    install()
    openWithHelper()
    apply(statusIdle('root', D))
    apply(statusBusy('kid', D))
    const { selectCodeRunOf, selectCodeBackgroundBusyRoots, liveHelperCount } = await import('./store')
    expect(st().runState['root']).toBe('idle')
    expect(selectCodeRunOf(st(), 'root')).toBe('busy')
    expect(selectCodeBackgroundBusyRoots(st())).toEqual(['root'])
    expect(liveHelperCount(st(), 'root')).toBe(1)
    apply(statusIdle('kid', D))
    expect(selectCodeRunOf(st(), 'root')).toBe('idle')
    expect(liveHelperCount(st(), 'root')).toBe(0)
  })

  it('una sesión sin hijas se comporta exactamente igual que antes', async () => {
    install()
    apply(sessionCreated(makeSession('solo', D)))
    const { selectCodeRunOf, liveHelperCount } = await import('./store')
    expect(selectCodeRunOf(st(), 'solo')).toBeUndefined()
    apply(statusBusy('solo', D))
    expect(selectCodeRunOf(st(), 'solo')).toBe('busy')
    apply(statusIdle('solo', D))
    expect(selectCodeRunOf(st(), 'solo')).toBe('idle')
    expect(liveHelperCount(st(), 'solo')).toBe(0)
    expect(selectCodeRunOf(st(), null)).toBeUndefined()
  })

  it('Detener la raíz detiene también a los ayudantes vivos (cada uno contra su propia sesión)', async () => {
    const { abort } = install()
    openWithHelper()
    apply(statusIdle('root', D))
    apply(statusBusy('kid', D))
    await st().abort()
    const ids = abort.mock.calls.map((c) => (c[0] as { sessionID: string }).sessionID)
    expect(ids).toEqual(['root', 'kid'])
  })

  it('Detener una conversación sin ayudantes aborta solo esa sesión', async () => {
    const { abort } = install()
    apply(sessionCreated(makeSession('solo', D)))
    useCode.setState({ activeSessionID: 'solo' })
    apply(statusBusy('solo', D))
    await st().abort()
    expect(abort).toHaveBeenCalledTimes(1)
    expect((abort.mock.calls[0]![0] as { sessionID: string }).sessionID).toBe('solo')
  })
})
