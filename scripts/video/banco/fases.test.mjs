import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { calcularFases, UMBRAL_FASE_SEG } from './fases.mjs'

const T0 = Date.parse('2026-12-19T23:38:08.000Z')

describe('calcularFases (sin red, reloj inyectado)', () => {
  it('normal: preparación y evaluación cortas, sin advertencia', () => {
    const f = calcularFases({
      inicioEnsayoMs: T0,
      ventana: { inicioMs: T0 + 2_000, finMs: T0 + 2_000 + 120_000 },
      finEnsayoMs: T0 + 2_000 + 120_000 + 3_000
    })
    assert.equal(f.preparacion.seg, 2)
    assert.equal(f.ventana.seg, 120)
    assert.equal(f.evaluacion.seg, 3)
    assert.equal(f.totalSeg, 125)
    assert.equal(f.umbralSeg, UMBRAL_FASE_SEG)
    assert.equal(f.congeladoFuera, false)
    assert.deepEqual(f.advertencias, [])
    assert.equal(f.preparacion.inicioISO, '2026-12-19T23:38:08.000Z')
    assert.equal(f.evaluacion.finISO, new Date(T0 + 125_000).toISOString())
  })

  it('preparación lenta: más de 600 s antes de arrancar el supervisor marca congeladoFuera y avisa', () => {
    const f = calcularFases({
      inicioEnsayoMs: T0,
      ventana: { inicioMs: T0 + 700_000, finMs: T0 + 700_000 + 60_000 },
      finEnsayoMs: T0 + 700_000 + 60_000 + 1_000
    })
    assert.equal(f.congeladoFuera, true)
    assert.equal(f.preparacion.seg, 700)
    // Fuera de la ventana = preparación (700 s) + evaluación (1 s).
    assert.deepEqual(f.advertencias, ['El ensayo pasó 701 s fuera de la ventana vigilada (preparación o evaluación); causa no determinada'])
  })

  it('evaluación lenta: más de 600 s después de la ventana marca congeladoFuera y avisa', () => {
    const f = calcularFases({
      inicioEnsayoMs: T0,
      ventana: { inicioMs: T0 + 1_000, finMs: T0 + 1_000 + 990_700 },
      finEnsayoMs: T0 + 1_000 + 990_700 + 4_090_800
    })
    assert.equal(f.congeladoFuera, true)
    assert.equal(f.ventana.seg, 990.7)
    assert.equal(f.evaluacion.seg, 4090.8)
    assert.equal(f.advertencias.length, 1)
    // Fuera de la ventana = preparación (1 s) + evaluación (4090,8 s) = 4091,8 s → 4092 s.
    assert.match(f.advertencias[0], /^El ensayo pasó 4092 s fuera de la ventana vigilada \(preparación o evaluación\); causa no determinada$/)
  })

  it('el umbral exacto no marca (solo por encima de 600 s)', () => {
    const f = calcularFases({ inicioEnsayoMs: T0, ventana: { inicioMs: T0 + 600_000, finMs: T0 + 601_000 }, finEnsayoMs: T0 + 601_000 })
    assert.equal(f.preparacion.seg, 600)
    assert.equal(f.congeladoFuera, false)
  })

  it('sin ventana (el supervisor no arrancó): no hay fases que separar ni advertencias', () => {
    const f = calcularFases({ inicioEnsayoMs: T0, ventana: null, ahora: () => T0 + 5_000 })
    assert.equal(f.totalSeg, 5)
    assert.equal(f.preparacion, null)
    assert.equal(f.congeladoFuera, false)
  })

  it('usa el reloj inyectado cuando no se pasa finEnsayoMs', () => {
    const f = calcularFases({ inicioEnsayoMs: T0, ventana: { inicioMs: T0 + 1_000, finMs: T0 + 11_000 }, ahora: () => T0 + 12_000 })
    assert.equal(f.evaluacion.seg, 1)
    assert.equal(f.totalSeg, 12)
  })
})
