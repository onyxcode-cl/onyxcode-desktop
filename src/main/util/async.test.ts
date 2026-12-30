import { getEventListeners } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { sleepAbortable } from './async'

afterEach(() => vi.useRealTimers())

it('una señal ya cancelada resuelve sin programar una espera', async () => {
  vi.useFakeTimers()
  const signal = AbortSignal.abort()
  const done = sleepAbortable(500, signal)
  expect(vi.getTimerCount()).toBe(0)
  expect(getEventListeners(signal, 'abort')).toHaveLength(0)
  await done
})

it('cada espera retira solo su propio listener, tanto al vencer como al cancelar', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const { signal } = controller
  const first = sleepAbortable(10, signal, { unref: true })
  const second = sleepAbortable(1000, signal)
  expect(getEventListeners(signal, 'abort')).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(10)
  await first
  expect(getEventListeners(signal, 'abort')).toHaveLength(1)
  controller.abort()
  await second
  expect(getEventListeners(signal, 'abort')).toHaveLength(0)
  expect(vi.getTimerCount()).toBe(0)
})
