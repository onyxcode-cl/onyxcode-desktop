import { expect, it } from 'vitest'
import { sceneReviewTimes } from './scene-review'

it('revisa cada escena de duración desigual sin tomar los cortes ni los huecos', () => {
  const scenes = [
    { start: 0, end: 1 },
    { start: 1, end: 17 },
    { start: 19, end: 19.2 },
    { start: 19.2, end: 20 }
  ]
  expect(sceneReviewTimes(scenes)).toEqual([0.5, 9, 19.1, 19.6])
})

it('incluye la apertura y el cierre en una toma larga y evita repeticiones en una breve', () => {
  expect(sceneReviewTimes([{ start: 4, end: 120 }])).toEqual([4.5, 62, 119.5])
  expect(sceneReviewTimes([{ start: 0, end: 1 }])).toEqual([0.5])
})

it('admite décimas consecutivas con cortes entre fotogramas y elige cuadros reales a 30 fps', () => {
  const scenes = [
    { start: 0.2, end: 0.3 },
    { start: 0.3, end: 0.4 },
    { start: 0.41, end: 0.51 }
  ]
  const times = sceneReviewTimes(scenes)
  expect(times).toHaveLength(scenes.length)
  times.forEach((t, i) => {
    expect(t).toBeGreaterThan(scenes[i]!.start)
    expect(t).toBeLessThan(scenes[i]!.end)
    expect(t * 30).toBeCloseTo(Math.round(t * 30))
  })
})

it('mantiene los dos extremos y cubre las seis escenas aunque ambas tomas extremas sean largas', () => {
  const scenes = Array.from({ length: 6 }, (_, i) => ({ start: i * 10, end: i * 10 + 10 }))
  expect(sceneReviewTimes(scenes)).toEqual([0.5, 15, 25, 35, 45, 59.5])
})

it('reparte hasta seis cuadros por orden de escena y valida incluso los intervalos omitidos', () => {
  const scenes = Array.from({ length: 60 }, (_, i) => ({ start: i, end: i + 1 }))
  expect(sceneReviewTimes(scenes)).toEqual([0.5, 12.5, 24.5, 35.5, 47.5, 59.5])
  expect(() => sceneReviewTimes([...scenes, { start: 60, end: 61 }])).toThrow('60')
  scenes[1]!.end = 2.1
  expect(() => sceneReviewTimes(scenes)).toThrow('solaparlas')
})

it('rechaza intervalos vacíos, invertidos, desordenados, demasiado cortos o fuera del video', () => {
  expect(() => sceneReviewTimes([])).toThrow()
  for (const [start, end] of [
    [NaN, 1],
    [0, Infinity],
    [-1, 2],
    [2, 2],
    [2, 1],
    [0, 0.099],
    [0, 120.01]
  ])
    expect(() => sceneReviewTimes([{ start, end }])).toThrow()
  expect(() =>
    sceneReviewTimes([
      { start: 3, end: 4 },
      { start: 0, end: 3 }
    ])
  ).toThrow()
})
