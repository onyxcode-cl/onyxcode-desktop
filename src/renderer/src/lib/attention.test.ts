/** El contador del Dock también suma las conversaciones de Chat con un permiso esperando (una vez, aunque pida dos). */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { chatApprovalRules } from '@shared/chat-approvals'
import { makeSession } from '../../../test/fixtures/events'
import { receiveChatApproval, useChatApprovals } from '../features/chat/approvals'
import { useServer } from '../stores/server'
import { useSessions } from '../stores/sessions'
import { initAttentionBadge } from './attention'

const setAttentionCount = vi.hoisted(() => vi.fn())
vi.mock('./notify', () => ({ sendNotification: vi.fn(), setAttentionCount }))

beforeEach(() => {
  useChatApprovals.setState({ pending: {}, draft: 'auto', saving: null })
  useServer.setState({ connection: { chatDirectory: '/chat' } as never, client: {} as never })
  useSessions.getState().upsertSession(makeSession('chat', '/chat', { permission: chatApprovalRules('manual') }))
})

describe('contador del Dock', () => {
  it('cuenta la conversación de Chat mientras espera y deja de contarla al resolverse', () => {
    const off = initAttentionBadge()
    expect(setAttentionCount).toHaveBeenLastCalledWith(0)
    for (const id of ['uno', 'dos'])
      receiveChatApproval({ id, sessionID: 'chat', permission: 'websearch', patterns: ['pan'], metadata: { query: 'pan' }, always: [] })
    expect(setAttentionCount).toHaveBeenLastCalledWith(1)
    useChatApprovals.setState({ pending: {} })
    expect(setAttentionCount).toHaveBeenLastCalledWith(0)
    off()
  })
})
