import { describe, expect, it } from 'vitest'
import { POSTER_FRACTIONS, POSTER_SAMPLE, edgeEnergy, pickPosterTime, toGray } from './poster'

describe('póster del visor de MP4', () => {
  it('un fondo liso o un degradado suave no tienen contenido; un rótulo sí', () => {
    const flat = new Uint8Array(POSTER_SAMPLE * POSTER_SAMPLE).fill(200)
    expect(edgeEnergy(flat)).toBe(0)
    const gradient = Uint8Array.from({ length: POSTER_SAMPLE * POSTER_SAMPLE }, (_, i) => Math.floor(i / POSTER_SAMPLE) * 2)
    expect(edgeEnergy(gradient)).toBe(0)
    const text = flat.slice()
    for (let x = 8; x < 56; x += 3) text[30 * POSTER_SAMPLE + x] = 20
    expect(edgeEnergy(text)).toBeGreaterThan(1000)
  })
  it('elige el candidato con más contenido; sin contenido no propone póster', () => {
    expect(POSTER_FRACTIONS.every((f) => f >= 0.25 && f <= 0.75)).toBe(true)
    expect(
      pickPosterTime([
        { time: 2, energy: 0 },
        { time: 4, energy: 0 }
      ])
    ).toBeUndefined()
    expect(
      pickPosterTime([
        { time: 2, energy: 10 },
        { time: 4, energy: 900 },
        { time: 6, energy: 900 },
        { time: 8, energy: Number.NaN }
      ])
    ).toBe(4)
  })
  it('convierte RGBA a gris', () => {
    expect([...toGray([255, 255, 255, 255, 0, 0, 0, 255])]).toEqual([255, 0])
  })
})
