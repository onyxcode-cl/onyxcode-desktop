import assert from 'node:assert/strict'
import { test } from 'node:test'
import { estadoDeSpec, seleccionarSpecs, tandaFallida, totalVitest } from './tandas-lib.mjs'

const specs = ['boot.e2e.ts', 'lru.e2e.ts', 'otro.e2e.mjs']

test('--specs acepta nombre con o sin extensión y avisa de lo que no existe', () => {
  assert.deepEqual(seleccionarSpecs(specs, ['boot', 'lru.e2e.ts']).elegidos, ['boot.e2e.ts', 'lru.e2e.ts'])
  const r = seleccionarSpecs(specs, ['inexistente'])
  assert.deepEqual(r.elegidos, [])
  assert.deepEqual(r.sinCoincidencia, ['inexistente'])
})

test('un spec con código 0 y 0 pruebas ejecutadas NO es aprobado', () => {
  assert.equal(estadoDeSpec({ code: 0, aprobadas: 0, falladas: 0, omitidas: 0 }), 'sin_pruebas')
  assert.equal(estadoDeSpec({ code: 0, aprobadas: 0, falladas: 0, omitidas: 3 }), 'omitido')
  assert.equal(estadoDeSpec({ code: 0, aprobadas: 2, falladas: 0, omitidas: 1 }), 'aprobado')
  assert.equal(estadoDeSpec({ code: 1, aprobadas: 2, falladas: 1, omitidas: 0 }), 'fallado')
  assert.equal(estadoDeSpec({ code: 0, aprobadas: 2, falladas: 1, omitidas: 0 }), 'fallado')
  assert.equal(estadoDeSpec({ agotado: true, code: 0, aprobadas: 5, falladas: 0, omitidas: 0 }), 'agotado')
})

test('TOTAL de la suite unitaria cuenta tandas agotadas o caídas como fallo', () => {
  const ok = { tanda: 'a', archivos: 2, aprobadas: 10, falladas: 0, omitidas: 0, agotada: false, codigo: 0 }
  assert.equal(totalVitest([ok]).ok, true)
  const agotada = { ...ok, tanda: 'b', aprobadas: 0, agotada: true, codigo: null }
  const caida = { ...ok, tanda: 'c', aprobadas: 0, codigo: 137, sinInforme: true }
  const r = totalVitest([ok, agotada, caida])
  assert.equal(r.ok, false)
  assert.deepEqual(r.tandasFallidas, ['b', 'c'])
  assert.equal(tandaFallida({ ...ok, falladas: 1 }), true)
  assert.equal(totalVitest([]).ok, false)
})
