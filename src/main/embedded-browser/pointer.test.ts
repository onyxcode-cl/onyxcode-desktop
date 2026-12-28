import { beforeEach, describe, expect, it, vi } from 'vitest'

let resting: typeof import('./pointer').isRestingPointer
beforeEach(async () => {
  vi.resetModules()
  resting = (await import('./pointer')).isRestingPointer
})
const A = { x: 500, y: 300 }

describe('entrada del puntero que no es de una persona', () => {
  it('lo que Chromium fabrica al recargar o repintar bajo un puntero quieto no cuenta', () => {
    resting('mouseMove', A)
    expect(['mouseMove', 'mouseLeave', 'mouseEnter', 'mouseMove'].map((t) => resting(t, A))).toEqual([true, true, true, true])
  })

  it('un movimiento de verdad cuenta siempre, aunque sea de un píxel, y también el primero que se ve', () => {
    expect(resting('mouseMove', A)).toBe(false)
    expect(resting('mouseMove', { x: 501, y: 300 })).toBe(false)
    expect(resting('mouseLeave', { x: 501, y: 900 })).toBe(false)
  })

  it('clics, rueda, teclas y toques cuentan aunque el puntero no se mueva', () => {
    resting('mouseMove', A)
    for (const t of ['mouseDown', 'mouseUp', 'mouseWheel', 'keyDown', 'rawKeyDown', 'char', 'touchStart', 'gestureTap'])
      expect(resting(t, A), t).toBe(false)
  })
})
