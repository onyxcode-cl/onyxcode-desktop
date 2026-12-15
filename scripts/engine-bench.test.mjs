import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { agregados } from './engine-bench/lib.mjs'

test('la cuota baja la resolución y conserva la medida de calidad y de tokens', () => {
  const ok = { ok: true, tokens: { enviados: 80, salida: 20 }, tiempo_ms: 60000 }
  const resultado = agregados({
    T01: { corridas: [ok, { ...ok, ok: false }, { cuota: true }] },
    T02: { omitida: 'sin entorno', corridas: [ok] }
  })
  assert.deepEqual(resultado, {
    intentos: 3,
    bloqueos_cuota: 1,
    tasa_resolucion: 1 / 3,
    corridas: 2,
    exitos: 1,
    tasa_exito: 0.5,
    tokens_por_exito_med: 100,
    minutos_p90: 1
  })
})

test('distingue cero respuestas por cuota de una tanda sin intentos', () => {
  const agotada = agregados({ T01: { corridas: [{ cuota: true }] } })
  assert.equal(agotada.tasa_resolucion, 0)
  assert.equal(agotada.tasa_exito, null)
  assert.equal(agregados({}).tasa_resolucion, null)
})

test('comparar recupera los dos bloqueos de la línea base gratuita anterior al cambio', () => {
  const ruta = 'linea-base/real-lazunox9-2026-10-25.json'
  const salida = execFileSync(process.execPath, ['run.mjs', '--comparar', ruta, ruta], {
    cwd: fileURLToPath(new URL('./engine-bench/', import.meta.url)),
    encoding: 'utf8',
    timeout: 15000
  })
  assert.match(salida, /16\/18 .*bloqueos por cuota 2 → 16\/18 .*bloqueos por cuota 2/)
  assert.match(salida, /Éxito sin bloqueos de cuota: 16\/16 → 16\/16/)
})
