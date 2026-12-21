import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createClient, startEventStream, type OpencodeClient } from './opencode'

const event = { directory: '/work', payload: { type: 'server.connected', properties: {} } }
const client = createClient({ baseUrl: 'http://localhost:1234', authorization: 'test', username: 'test', chatDirectory: '/work' })
let stop: () => void

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  stop?.()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('el SDK detecta el fin normal del flujo y reconecta una sola vez con el intento anterior cerrado', async () => {
  const fetch = vi.fn(async (_request: Request) => new Response('data: ' + JSON.stringify(event) + '\n\n'))
  vi.stubGlobal('fetch', fetch)
  const onOpen = vi.fn()
  const onError = vi.fn()
  const onEvent = vi.fn()
  stop = startEventStream(client, onEvent, { onOpen, onError })
  await vi.advanceTimersByTimeAsync(0)
  expect(onEvent).toHaveBeenCalledWith(event.payload, event.directory)
  expect(onError).toHaveBeenCalledOnce()
  expect(fetch.mock.calls[0]![0].signal.aborted).toBe(true)
  await vi.advanceTimersByTimeAsync(999)
  expect(fetch).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(onOpen).toHaveBeenCalledTimes(2)
  expect(onEvent).toHaveBeenCalledTimes(2)
  stop()
  expect(vi.getTimerCount()).toBe(0)
})

it('un fallo del SDK se comunica una vez por intento y detener cancela la espera exponencial', async () => {
  const failure = new Error('offline')
  const fetch = vi.fn().mockRejectedValue(failure)
  vi.stubGlobal('fetch', fetch)
  const onError = vi.fn()
  stop = startEventStream(client, vi.fn(), { onError })
  await vi.advanceTimersByTimeAsync(2999)
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(onError).toHaveBeenCalledTimes(2)
  expect(onError).toHaveBeenCalledWith(failure)
  stop()
  expect(vi.getTimerCount()).toBe(0)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('ignora el evento pendiente y el error tardío del motor anterior después de detenerlo', async () => {
  const pending = Promise.withResolvers<void>()
  const stream = async function* (): AsyncGenerator<typeof event> {
    await pending.promise
    yield event
  }
  const subscribe = vi.fn().mockResolvedValue({ stream: stream() })
  const old = { global: { event: subscribe } } as unknown as OpencodeClient
  const onOpen = vi.fn()
  const onError = vi.fn()
  const onEvent = vi.fn()
  stop = startEventStream(old, onEvent, { onOpen, onError })
  await vi.advanceTimersByTimeAsync(0)
  stop()
  subscribe.mock.calls[0]![0].onSseError(new Error('aborted'))
  pending.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(onError).not.toHaveBeenCalled()
  expect(onOpen).not.toHaveBeenCalled()
  expect(onEvent).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})
