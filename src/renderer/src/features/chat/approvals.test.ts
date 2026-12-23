import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionRequest, PermissionRuleset } from '@opencode-ai/sdk/v2/client'
import { MODE_MARK_PERMISSION } from '@shared/permission-rules'
import { chatApprovalMode, chatApprovalRules } from '@shared/chat-approvals'
import { makeSession } from '../../../../test/fixtures/events'
import { useServer } from '../../stores/server'
import { useSessions } from '../../stores/sessions'
import { routeEventToSessions } from '../../stores/eventRouter'
import * as platform from '../../lib/platform'
import { useChat } from './store'
import { answerChatApproval, loadChatApprovals, receiveChatApproval, selectChatApproval, useChatApprovals } from './approvals'
import { newChat } from './actions'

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
