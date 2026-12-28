import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionRequest, PermissionRuleset } from '@opencode-ai/sdk/v2/client'
import { MODE_MARK_PERMISSION } from '@shared/permission-rules'
import { chatApprovalMode, chatApprovalRules } from '@shared/chat-approvals'
import { assistantMessage, makeSession, textPart, toolPart, userMessage } from '../../../../test/fixtures/events'
import { useServer } from '../../stores/server'
import { useSessions } from '../../stores/sessions'
import { routeEventToSessions } from '../../stores/eventRouter'
import * as platform from '../../lib/platform'
import { useChat } from './store'
import {
  answerChatApproval,
  chatApprovalRoot,
  chatsWaiting,
  continueChat,
  loadChatApprovals,
  receiveChatApproval,
  resumeChatApprovals,
  selectChatApproval,
  stopChatApprovals,
  useChatApprovals
} from './approvals'
import { abortChat, newChat } from './actions'
import { useCompare } from '../compare/store'
import { mkCol, mkManifest } from '../compare/testkit'
import { sendNotification } from '../../lib/notify'

vi.mock('../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

const dir = '/chat'
const marker = { permission: MODE_MARK_PERMISSION, pattern: 'modo', action: 'allow' } as const
const reply = vi.fn(async () => ({ data: true }))
const replyV2 = vi.fn(async () => ({ data: {} }))
const listV2 = vi.fn(async () => ({ data: { data: [] as unknown[] } }))
const update = vi.fn(async ({ permission }: { permission: PermissionRuleset }) => ({
  data: makeSession('chat', dir, { permission: [marker, ...permission] })
}))
function request(over: Partial<PermissionRequest> = {}): PermissionRequest {
  return {
    id: 'approval',
    sessionID: 'chat',
    permission: 'websearch',
    patterns: ['pan amasado'],
    metadata: { query: 'pan amasado' },
    always: ['*'],
    ...over
  }
}
function open(mode: 'manual' | 'auto' | 'bypass') {
  useSessions.getState().upsertSession(makeSession('chat', dir, { permission: [marker, ...chatApprovalRules(mode)] }))
}
beforeEach(() => {
  vi.clearAllMocks()
  useChat.getState().setActive('chat')
  useChatApprovals.setState({ pending: {}, draft: 'auto', saving: null })
  useServer.setState({
    connection: { chatDirectory: dir } as never,
    client: {
      session: { update },
      permission: { reply, list: async () => ({ data: [request()] }) },
      v2: { session: { permission: { reply: replyV2 } }, permission: { request: { list: listV2 } } }
    } as never
  })
  useSessions.setState({ status: {}, sessions: {}, messages: {}, sessionSource: {} })
  open('auto')
})

describe('aprobación de acciones en Chat', () => {
  it('task_id solo recupera los permisos del encargo nuevo de la misma hija', async () => {
    open('manual')
    useSessions.getState().upsertSession(makeSession('hija', dir, { parentID: 'chat' }))
    const permiso = (id: string, messageID: string) =>
      receiveChatApproval({ ...request({ id, sessionID: 'hija', tool: { messageID, callID: id } }), api: 'v2' })
    await stopChatApprovals('hija')
    useSessions.getState().setStatus('hija', 'idle')
    useSessions.getState().setStatus('hija', 'busy')
    permiso('sin-turno', 'anterior')
    const time = { created: Date.now() + 1 }
    useSessions.setState({
      messages: {
        hija: [
          { info: userMessage('u0', 'hija'), parts: [textPart('t0', 'u0', 'hija', 'Antes')] },
          { info: assistantMessage('anterior', 'hija', { parentID: 'u0' }), parts: [] },
          { info: userMessage('u1', 'hija', { time }), parts: [textPart('t1', 'u1', 'hija', 'Otro encargo')] },
          { info: assistantMessage('actual', 'hija', { time, parentID: 'u1' }), parts: [] }
        ]
      }
    })
    permiso('nuevo', 'actual')
    permiso('tardío', 'anterior')
    await Promise.resolve()
    permiso('sin-turno', 'actual')
    const { pending } = useChatApprovals.getState()
    expect(Object.keys(pending)).toEqual(['nuevo'])
    for (const requestID of ['sin-turno', 'tardío']) expect(replyV2).toHaveBeenCalledWith({ sessionID: 'hija', requestID, reply: 'reject' })
    await answerChatApproval(pending.nuevo!, 'once')
    expect(replyV2).toHaveBeenCalledWith({ sessionID: 'hija', requestID: 'nuevo', reply: 'once' })
    await stopChatApprovals('chat')
    permiso('raíz-detenida', 'actual')
    expect(replyV2).toHaveBeenCalledWith({ sessionID: 'hija', requestID: 'raíz-detenida', reply: 'reject' })
  })

  it.each([true, false])('corte de permisos en Chat y su ayudante aunque falle abort (%s)', async (falla) => {
    open('manual')
    useSessions.getState().upsertSession(makeSession('hija', dir, { parentID: 'chat' }))
    useSessions.getState().upsertSession(makeSession('otra', dir, { permission: chatApprovalRules('manual') }))
    const abort = Promise.withResolvers<{ data: boolean }>()
    Object.assign(useServer.getState().client!.session, { abort: () => abort.promise })
    const previa = request()
    receiveChatApproval(previa)
    receiveChatApproval({ ...request({ id: 'p2', sessionID: 'hija' }), api: 'v2' })
    receiveChatApproval(request({ id: 'p3', sessionID: 'otra' }))
    const parada = abortChat('chat')
    useChat.getState().setActive('otra')
    open('auto')
    receiveChatApproval(request({ id: 'tarde' }))
    await answerChatApproval(previa, 'once')
    if (falla) {
      abort.reject(new Error('no se pudo detener'))
      await expect(parada).rejects.toThrow('no se pudo detener')
    } else {
      abort.resolve({ data: true })
      await parada
    }
    expect(reply).toHaveBeenCalledTimes(2)
    for (const requestID of ['approval', 'tarde']) expect(reply).toHaveBeenCalledWith({ directory: dir, requestID, reply: 'reject' })
    expect(replyV2).toHaveBeenCalledExactlyOnceWith({ sessionID: 'hija', requestID: 'p2', reply: 'reject' })
    expect(Object.keys(useChatApprovals.getState().pending)).toEqual(['p3'])
    await answerChatApproval(useChatApprovals.getState().pending.p3, 'once')
    expect(reply).toHaveBeenLastCalledWith({ directory: dir, requestID: 'p3', reply: 'once' })
  })

  it('corte de permisos quita un 404 y avisa a la raíz de un error real de su ayudante', async () => {
    open('manual')
    useSessions.setState({ errors: {} })
    useSessions.getState().upsertSession(makeSession('hija', dir, { parentID: 'chat' }))
    const p = request({ sessionID: 'hija' })
    receiveChatApproval(p)
    reply.mockRejectedValueOnce(new Error('fallo'))
    await answerChatApproval(p, 'reject')
    expect(useSessions.getState().errors.chat).toBeTruthy()
    expect(useChatApprovals.getState().pending.approval).toBe(p)
    useSessions.setState({ errors: {} })
    reply.mockResolvedValueOnce({ error: { name: 'PermissionNotFoundError' }, response: { status: 404 } } as never)
    await answerChatApproval(p, 'reject')
    expect(useChatApprovals.getState().pending).toEqual({})
    expect(useSessions.getState().errors).toEqual({})
  })
  it('mismo turno, permiso y evento duplicados solo usan una respuesta', async () => {
    const event = { type: 'permission.asked' as const, properties: request() }
    routeEventToSessions(event as never, dir)
    routeEventToSessions(event as never, dir)
    expect(reply).toHaveBeenCalledExactlyOnceWith({ requestID: 'approval', reply: 'once', directory: dir })
    await vi.waitFor(() => expect(useChatApprovals.getState().pending).toEqual({}))
    routeEventToSessions(event as never, dir)
    await loadChatApprovals()
    expect(reply).toHaveBeenCalledTimes(1)
    expect(useChatApprovals.getState().pending).toEqual({})
  })
  it.each([
    { metadata: { query: 'otra' } },
    { metadata: { query: 'pan amasado', lazunoxProtegido: true } },
    { permission: 'webfetch', patterns: ['http://localhost/'], metadata: { url: 'http://localhost/' } },
    { tool: { callID: 'otra', messageID: 'otra' } }
  ])('pide confirmación ante dudas %j', (over) => {
    receiveChatApproval(request(over))
    expect(reply).not.toHaveBeenCalled()
    expect(useChatApprovals.getState().pending.approval).toBeDefined()
  })
  it('el cambio se guarda en el motor sin anexar permisos. El marcador no oculta el valor', async () => {
    for (const mode of ['manual', 'bypass', 'auto'] as const) {
      await selectChatApproval('chat', mode)
      expect(update).toHaveBeenLastCalledWith({
        directory: dir,
        sessionID: 'chat',
        permission: chatApprovalRules(mode),
        $body_permissionMode: 'replace'
      })
      expect(chatApprovalMode(useSessions.getState().sessions.chat.permission)).toBe(mode)
    }
  })
  it('la tarjeta sigue disponible cuando el motor no acepta la respuesta', async () => {
    reply.mockResolvedValueOnce({ data: false })
    receiveChatApproval(request())
    await vi.waitFor(() => expect(useSessions.getState().errors.chat).toBeTruthy())
    expect(useChatApprovals.getState().pending.approval).toBeDefined()
    await answerChatApproval(useChatApprovals.getState().pending.approval, 'reject')
    expect(useChatApprovals.getState().pending).toEqual({})
  })
  it('una sesión externa y una de Rutinas quedan fuera', () => {
    useSessions.getState().upsertSession(makeSession('code', '/otro', { permission: chatApprovalRules('auto') }))
    useSessions.getState().upsertSession(makeSession('routine', dir, { permission: chatApprovalRules('manual').slice(1) }))
    for (const sessionID of ['code', 'routine']) receiveChatApproval(request({ sessionID }))
    expect(reply).not.toHaveBeenCalled()
    expect(useChatApprovals.getState().pending).toEqual({})
  })
  it('al recuperar permisos pendientes no vuelve a dar aprobación automática', async () => {
    await loadChatApprovals()
    expect(reply).not.toHaveBeenCalled()
    const p = useChatApprovals.getState().pending.approval
    expect(p).toBeDefined()
    await answerChatApproval(p, 'reject')
    expect(reply).toHaveBeenCalledWith({ requestID: p.id, directory: dir, reply: 'reject' })
    expect(useChatApprovals.getState().pending).toEqual({})
  })
  it('al reabrir recupera solicitudes v2 sin eventos previos y espera la decisión de la persona', async () => {
    const item = { id: 'pending-v2', sessionID: 'chat', action: 'websearch', resources: ['pan'], metadata: { query: 'pan' } }
    listV2.mockResolvedValueOnce({ data: { data: [item] } })
    await loadChatApprovals()
    expect(listV2).toHaveBeenCalledWith({ location: { directory: dir } })
    const pending = useChatApprovals.getState().pending
    expect(pending.approval).toBeDefined()
    expect(pending[item.id]?.api).toBe('v2')
    expect(replyV2).not.toHaveBeenCalled()
    await answerChatApproval(pending[item.id], 'reject')
    expect(replyV2).toHaveBeenCalledWith({ sessionID: 'chat', requestID: item.id, reply: 'reject' })
  })
  it('el celular no usa las rutas v2 bloqueadas ni aprueba por su cuenta', async () => {
    const remote = vi.spyOn(platform, 'isRemoteSurface').mockReturnValue(true)
    try {
      receiveChatApproval(request())
      receiveChatApproval({ ...request({ id: 'mobile' }), api: 'v2' })
      await loadChatApprovals()
      expect(listV2).not.toHaveBeenCalled()
      expect(reply).not.toHaveBeenCalled()
      expect(replyV2).not.toHaveBeenCalled()
      expect(Object.keys(useChatApprovals.getState().pending)).toEqual(['approval'])
    } finally {
      remote.mockRestore()
    }
  })
  it('el evento v2 se puede contestar desde una sesión manual', async () => {
    open('manual')
    routeEventToSessions(
      { type: 'permission.v2.asked', properties: { id: 'v2', sessionID: 'chat', action: 'websearch', resources: ['pan'] } } as never,
      dir
    )
    expect(replyV2).not.toHaveBeenCalled()
    await answerChatApproval(useChatApprovals.getState().pending.v2, 'once')
    expect(replyV2).toHaveBeenCalledWith({ sessionID: 'chat', requestID: 'v2', reply: 'once' })
  })
  it('al cambiar de borrador no hereda acceso completo', async () => {
    newChat()
    await selectChatApproval(null, 'bypass')
    expect(useChatApprovals.getState().draft).toBe('bypass')
    newChat()
    expect(useChatApprovals.getState().draft).toBe('auto')
  })
})

describe('ayudante web del Chat', () => {
  const child = (over: Parameters<typeof makeSession>[2] = {}) =>
    useSessions.getState().upsertSession(makeSession('ayudante', dir, { parentID: 'chat', ...over }))
  const ask = (over: Partial<PermissionRequest> = {}) => receiveChatApproval(request({ sessionID: 'ayudante', ...over }))
  const waiting = () => [...chatsWaiting(useChatApprovals.getState().pending)]

  it('reanudar la raíz conserva el corte del ayudante de primer plano sin afectar al nuevo', async () => {
    open('auto')
    child()
    const encargo = (id: string, created: number) => {
      const time = { created }
      const parentID = 'pedido-' + id
      const state = { status: 'running', input: { query: 'pan amasado' } }
      return [
        { info: userMessage(parentID, 'ayudante', { time }), parts: [textPart('t-' + id, parentID, 'ayudante', 'Buscar pan')] },
        {
          info: assistantMessage(id, 'ayudante', { parentID, time }),
          parts: [toolPart('p-' + id, id, 'ayudante', 'websearch', state, 'c-' + id)]
        }
      ]
    }
    const antes = encargo('anterior', 1000)
    useSessions.setState({ messages: { ayudante: antes } })
    await stopChatApprovals('chat')
    expect(resumeChatApprovals('chat')).toBe(true)
    useSessions.setState({ messages: { ayudante: [...antes, ...encargo('actual', Date.now() + 1)] } })
    ask({ id: 'válido', tool: { messageID: 'actual', callID: 'c-actual' } })
    ask({ id: 'tardío', tool: { messageID: 'anterior', callID: 'c-anterior' } })
    useSessions.getState().upsertSession(makeSession('nueva', dir, { parentID: 'chat' }))
    ask({ id: 'otra', sessionID: 'nueva' })
    expect(reply).toHaveBeenCalledWith({ requestID: 'tardío', reply: 'reject', directory: dir })
    for (const requestID of ['válido', 'otra']) expect(reply).toHaveBeenCalledWith({ requestID, reply: 'once', directory: dir })
    expect(reply).toHaveBeenCalledTimes(3)
  })

  it.each(['auto', 'bypass'] as const)('en %s la consulta de su ayudante se contesta sola', async (mode) => {
    open(mode)
    child()
    const id = `ayudante-${mode}`
    ask({ id })
    expect(reply).toHaveBeenCalledExactlyOnceWith({ requestID: id, reply: 'once', directory: dir })
    await vi.waitFor(() => expect(useChatApprovals.getState().pending).toEqual({}))
    expect(sendNotification).not.toHaveBeenCalled()
  })
  it('en manual la tarjeta aparece en la conversación madre y se puede contestar', async () => {
    open('manual')
    child()
    ask()
    expect(reply).not.toHaveBeenCalled()
    expect(waiting()).toEqual(['chat'])
    await answerChatApproval(useChatApprovals.getState().pending.approval, 'once')
    expect(reply).toHaveBeenCalledExactlyOnceWith({ requestID: 'approval', reply: 'once', directory: dir })
    expect(waiting()).toEqual([])
  })
  it('en auto una consulta dudosa del ayudante espera a la persona', () => {
    child()
    ask({ permission: 'webfetch', patterns: ['http://localhost/'], metadata: { url: 'http://localhost/' } })
    expect(reply).not.toHaveBeenCalled()
    expect(waiting()).toEqual(['chat'])
  })
  it.each([
    ['otra carpeta', () => child({ directory: '/otro' })],
    ['madre desconocida', () => child({ parentID: 'nadie' })]
  ])('no responde por una sesión con %s', (_name, prepare) => {
    open('bypass')
    prepare()
    expect(chatApprovalRoot('ayudante')).toBeUndefined()
    ask()
    expect(reply).not.toHaveBeenCalled()
  })
  it('una nieta se muestra en su raíz y espera a la persona: no hereda el modo', () => {
    open('bypass')
    useSessions.getState().upsertSession(makeSession('intermedia', dir, { parentID: 'chat' }))
    child({ parentID: 'intermedia' })
    ask()
    expect(reply).not.toHaveBeenCalled()
    expect(waiting()).toEqual(['chat'])
  })
  it('solo hereda la web: música, fotos o comandos de una hija no pasan', () => {
    open('bypass')
    child()
    for (const [i, permission] of ['bash', 'edit', 'image_search'].entries()) ask({ id: `x${i}`, permission })
    expect(reply).not.toHaveBeenCalled()
  })
})

describe('un permiso pendiente en otra conversación', () => {
  it('avisa una vez y marca la conversación, como Code y Overdrive', () => {
    open('manual')
    useChat.getState().setActive('otra')
    receiveChatApproval(request({ id: 'cerrada' }))
    receiveChatApproval(request({ id: 'cerrada' }))
    expect(sendNotification).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.any(String), { mode: 'chat', id: 'chat' })
    expect([...chatsWaiting(useChatApprovals.getState().pending)]).toEqual(['chat'])
  })
})

describe('continuar en Chat la conversación de una rutina', () => {
  const deny = { permission: 'websearch', pattern: '*privado*', action: 'deny' } as const
  const routineRules = [...chatApprovalRules('manual').slice(1), deny]
  beforeEach(() => {
    useSessions.getState().upsertSession(makeSession('chat', dir, { title: '⏰ Noticias', permission: routineRules }))
  })
  it.each(['manual', 'auto', 'bypass'] as const)('admite elegir %s y conserva una prohibición ajena', async (mode) => {
    await selectChatApproval('chat', mode)
    const sent = update.mock.calls[0]![0].permission
    expect(chatApprovalMode(sent)).toBe(mode)
    expect(sent.at(-1)).toEqual(deny)
    expect(chatApprovalMode(useSessions.getState().sessions.chat.permission)).toBe(mode)
  })
  it('mientras corre contesta el planificador; al continuarla, pregunta a la persona', () => {
    receiveChatApproval(request())
    expect(useChatApprovals.getState().pending).toEqual({})
    continueChat('chat')
    receiveChatApproval(request())
    expect(reply).not.toHaveBeenCalled()
    expect(useChatApprovals.getState().pending.approval).toBeDefined()
  })
})

describe('comparación adoptada', () => {
  const column = (adopted: boolean) =>
    useCompare.setState({ loaded: true, manifests: { c1: mkManifest({ id: 'c1' }, [mkCol(0, { sessionID: 'chat', adopted }), mkCol(1)]) } })
  beforeEach(() => {
    const permission = [marker, ...chatApprovalRules('auto')]
    useSessions.getState().upsertSession(makeSession('chat', dir, { permission, metadata: { compare: 'c1' } }))
  })
  it('elegida (con la comparación abierta o ya cerrada) sigue su modo como cualquier conversación', () => {
    column(true)
    receiveChatApproval(request())
    expect(reply).toHaveBeenCalledTimes(1)
    useCompare.setState({ manifests: {} })
    receiveChatApproval(request({ id: 'despues' }))
    expect(reply).toHaveBeenCalledTimes(2)
  })
  it('sin elegir la contesta su columna, no la conversación', () => {
    column(false)
    receiveChatApproval(request({ id: 'columna' }))
    expect(reply).not.toHaveBeenCalled()
    expect(sendNotification).not.toHaveBeenCalled()
  })
})
