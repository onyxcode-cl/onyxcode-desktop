import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { artSource } from './art'

// Registra las órdenes de dibujo, sin necesitar un navegador ni una implementación nativa de Canvas en CI.
const draw = runInNewContext(artSource + '\ndrawArt', {}, { timeout: 500 })
const colors = ['#16122B', '#FFF7E9', '#C0F350', '#915AFF']

function frame(kind: string, t: number, opacity = 0.45) {
  const points: number[] = []
  const stack: number[] = []
  function record(...values: number[]) {
    points.push(...values)
  }
  function gradient(...values: number[]) {
    record(...values)
    return { addColorStop: (at: number) => record(at) }
  }
  const context = {
    globalAlpha: opacity,
    save() {
      stack.push(this.globalAlpha)
    },
    restore() {
      this.globalAlpha = stack.pop()!
    },
    createLinearGradient: gradient,
    createRadialGradient: gradient,
    scale: record,
    rotate: record,
    translate: record,
    beginPath: record,
    clip: record,
    moveTo: record,
    lineTo: record,
    bezierCurveTo: record,
    quadraticCurveTo: record,
    arc: record,
    fill: record,
    stroke: record,
    fillRect: record
  }
  let peak = 0
  draw(
    new Proxy(context, {
      set(target, key, value) {
        if (key === 'globalAlpha') peak = Math.max(peak, value)
        return Reflect.set(target, key, value)
      }
    }),
    kind,
    840,
    755,
    t,
    colors
  )
  expect(stack).toHaveLength(0)
  expect(context.globalAlpha).toBe(opacity)
  expect(peak).toBeLessThanOrEqual(opacity)
  expect(points.every(Number.isFinite)).toBe(true)
  return points
}

it.each(['espectro', 'modulos', 'recortes', 'particulas', 'reticula'])(
  '%s respeta la opacidad y se puede evaluar fuera de orden',
  (kind) => {
    const later = frame(kind, 4.25)
    expect(later.length).toBeGreaterThan(0)
    expect(frame(kind, 0)).not.toEqual(later)
    expect(frame(kind, 4.25)).toEqual(later)
    expect(frame(kind, 2, 0)).toHaveLength(0)
  }
)
