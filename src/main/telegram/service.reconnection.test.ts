import { getEventListeners } from 'node:events'
import { expect, it, vi } from 'vitest'
import { TelegramApi } from './api'
import { createEngineLink } from './engine-link'
import { TelegramService } from './service'
import { EMPTY_PERSISTED, TelegramStore } from './store'
import { fakeToken, MemorySafeStorage } from './test-kit'

const event = vi.hoisted(() =>
  vi.fn(async (_opts: { signal: AbortSignal }) => {
    throw new Error('motor sin conexión')
  })
)
vi.mock('@opencode-ai/sdk/v2/client', () => ({ createOpencodeClient: () => ({ global: { event } }) }))

it('el motor y el sondeo de Telegram liberan las esperas vencidas y se detienen sin reintentos pendientes', async () => {
  const token = fakeToken()
  const store = new TelegramStore('', new MemorySafeStorage())
  vi.spyOn(store, 'load').mockReturnValue({ ...EMPTY_PERSISTED, enabled: true, ownerChatId: 42 })
  vi.spyOn(store, 'readToken').mockReturnValue(token)
  const api = new TelegramApi({ token, fetch: vi.fn().mockRejectedValue(new Error('sin conexión')) })
  const poll = vi.spyOn(api, 'getUpdates')
  const engine = createEngineLink({
    getConnection: async () => ({ baseUrl: 'http://localhost', authorization: '', username: 'test', chatDirectory: '/chat' })
  })
  const service = new TelegramService({ store, engine, makeApi: () => api })
  vi.useFakeTimers()
  try {
    service.init()
    await vi.advanceTimersByTimeAsync(1000 + 2000 + 4000)
    expect(event).toHaveBeenCalledTimes(4)
    expect(poll).toHaveBeenCalledTimes(4)
    const signals = [event.mock.calls[0][0].signal, poll.mock.calls[0][1]!]
    expect(signals.map((s) => getEventListeners(s, 'abort').length)).toEqual([1, 1])
    service.dispose()
    expect(signals.map((s) => getEventListeners(s, 'abort').length)).toEqual([0, 0])
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    service.dispose()
    vi.useRealTimers()
    vi.restoreAllMocks()
  }
})
