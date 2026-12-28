// @vitest-environment jsdom
/** «Solo gratis» bloqueado en Overdrive: explicación con «Reintentar», y el reenvío conserva la marca. */
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mount, type Mounted } from '../../../../../test/dom-render'
import { assistantMessage, textPart, userMessage } from '../../../../../test/fixtures/events'
import { confirmDialog } from '../../../components/ConfirmDialog'
import { useLang } from '../../../lib/i18n'
import { useProviders } from '../../../stores/providers'
import { useSessions } from '../../../stores/sessions'
import { useTasks } from './store'
import { TaskConversation } from './TaskConversation'

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
vi.mock('../../../components/ConfirmDialog', () => ({ confirmDialog: vi.fn(async () => true) }))

const model = { providerID: 'p', modelID: 'm', freeOnly: true as const }
const message = 'Lazunox no envió la solicitud: no pudo actualizar las tarifas y no sabe si este modelo sigue siendo gratuito.'
const entries = [
  { info: userMessage('m1', 's1', { model }), parts: [textPart('p1', 'm1', 's1', 'ordena la carpeta')] },
  { info: assistantMessage('m2', 's1', { error: { name: 'UnknownError', data: { message } } as never }), parts: [] }
]
let mounted: Mounted | undefined
const promptAsync = vi.fn(async (_p: unknown) => ({ data: {} }))
const revert = vi.fn(async (_p: unknown) => ({ data: { id: 's1', revert: { messageID: 'm1' } } }))

beforeEach(() => {
  useLang.setState({ lang: 'es' })
  const tasks = {
    on: () => () => undefined,
    invoke: async (channel: string) => (channel === 'tasks:catalog:confirm' ? { ok: true, data: true } : { ok: false, error: channel })
  }
  ;(window as unknown as { api: unknown }).api = { on: () => () => undefined, invoke: async () => [], tasks }
  const catalog = [{ id: 'p', models: { m: { cost: { input: 0, output: 0 } } } }]
  useProviders.setState({ loaded: true, providers: catalog as never })
  useTasks.setState({
    client: {
      config: { providers: async () => ({ data: { providers: catalog } }) },
      session: {
        revert,
        unrevert: async () => ({}),
        promptAsync,
        messages: async () => ({ data: [] }),
        get: async () => ({}),
        children: async () => ({ data: [] }),
        todo: async () => ({ data: [] }),
        status: async () => ({ data: {} })
      }
    } as never,
    folder: '/work/tasks',
    activeTaskId: 's1',
    phase: 'ready',
    taskModel: model,
    taskVariant: null,
    conn: { folder: '/work/tasks', directory: '/work/tasks', pathMap: { kind: 'identity' }, baseUrl: 'http://x' } as never
  })
  useSessions.setState({ loaded: { s1: true }, messages: { s1: entries } })
})
afterEach(() => mounted?.unmount())

it('«Reintentar» confirma y reenvía el pedido original con «solo gratis»', async () => {
  mounted = mount(<TaskConversation entries={entries} busy={false} permissions={[]} taskId="s1" />)
  const alert = mounted.host.querySelector('[role="alert"]')!
  expect(alert.textContent).toContain('No se envió: no se pudo confirmar que sea gratis')
  expect(promptAsync).not.toHaveBeenCalled()
  const button = [...alert.querySelectorAll('button')].find((b) => b.textContent === 'Reintentar')!
  await act(async () => button.click())
  await act(async () => void (await vi.waitFor(() => expect(promptAsync).toHaveBeenCalledTimes(1))))
  expect(confirmDialog).toHaveBeenCalledTimes(1)
  expect(revert).toHaveBeenCalledWith(
    expect.objectContaining({ sessionID: 's1', messageID: 'm1' }),
    expect.objectContaining({ signal: expect.any(AbortSignal) })
  )
  expect(promptAsync.mock.calls[0][0]).toMatchObject({
    model: { providerID: 'p', modelID: 'm' },
    parts: [{ type: 'text', text: expect.stringContaining('ordena la carpeta'), metadata: { lazunox_free_only: true } }]
  })
})
