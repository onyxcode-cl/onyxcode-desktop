/** Una conversación creada por una rutina se continúa en Chat: recibe el modo que muestra el selector y el mensaje sale. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionRuleset } from '@opencode-ai/sdk/v2/client'
import type { OpencodeClient } from '../../lib/opencode'
import { chatApprovalMode, chatApprovalRules } from '@shared/chat-approvals'
import { makeSession } from '../../../../test/fixtures/events'
import * as aiGate from '../../lib/ai-gate'
import { useServer } from '../../stores/server'
import { useSessions } from '../../stores/sessions'
import { useSettings } from '../../stores/settings'
import { sendChatMessage } from './actions'
import { useChat } from './store'

vi.mock('../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

const CHAT = '/data/chat-workspace'
const deny = { permission: 'websearch', pattern: '*privado*', action: 'deny' } as const
const promptAsync = vi.fn(async () => ({ data: undefined }))
const update = vi.fn(async ({ permission }: { permission: PermissionRuleset }) => ({
  data: makeSession('r1', CHAT, { title: '⏰ Noticias', permission })
}))

beforeEach(() => {
  vi.clearAllMocks()
  useServer.setState({
    client: { session: { promptAsync, update } } as unknown as OpencodeClient,
    connection: { baseUrl: 'http://x', authorization: 'a', chatDirectory: CHAT } as never
  })
  useSettings.setState({ settings: { ...useSettings.getState().settings, defaultModel: { providerID: 'p', modelID: 'm' } } })
  vi.spyOn(aiGate, 'currentAiGate').mockReturnValue({ effective: { providerID: 'p', modelID: 'm' }, gate: { blocked: false } } as never)
  useSessions.setState({ status: {}, sessions: {}, messages: {}, sessionSource: {}, errors: {} })
})

describe('continuar en Chat la conversación de una rutina', () => {
  it.each([
    ['con reglas de rutina', [...chatApprovalRules('manual').slice(1), deny], 'manual'],
    ['sin reglas (Acceso completo o anterior al selector)', undefined, 'auto']
  ] as const)('%s envía y queda en un modo reconocido', async (_name, permission, mode) => {
    useSessions.getState().upsertSession(makeSession('r1', CHAT, { title: '⏰ Noticias', permission: permission as never }))
    useChat.getState().setActive('r1')
    expect(await sendChatMessage('sigue con lo de ayer')).toBe(true)
    expect(promptAsync).toHaveBeenCalledOnce()
    const sent = update.mock.calls[0]![0].permission
    expect(chatApprovalMode(sent)).toBe(mode)
    expect(sent.some((r) => r.action === 'allow')).toBe(false)
    if (permission) expect(sent.at(-1)).toEqual(deny)
  })
})
