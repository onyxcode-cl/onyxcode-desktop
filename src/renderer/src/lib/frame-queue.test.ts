import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFrameQueue, FRAME_FALLBACK_MS } from './frame-queue'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('ventana minimizada', () => {
  it('cada vaciado de respaldo desprograma el frame oculto, sin repetir texto al volver', () => {
    vi.useFakeTimers()
    const pending = new Map<number, () => void>()
    let id = 0
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
      pending.set(++id, cb)
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (key: number) => pending.delete(key))
    const output: string[] = []
    const q = createFrameQueue<string>((batch) => output.push(batch.join('')))
    for (const fragment of ['uno', 'dos', 'tres']) {
      q.push(fragment)
      vi.advanceTimersByTime(FRAME_FALLBACK_MS)
      expect(pending.size).toBe(0)
    }
    q.push('visible')
    for (const cb of pending.values()) cb()
    vi.advanceTimersByTime(FRAME_FALLBACK_MS)
    expect(output).toEqual(['uno', 'dos', 'tres', 'visible'])
  })
})
