import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { agregados, escribir, leer } from './engine-bench/lib.mjs'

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

test('el comparativo distingue el modelo, la API y el esfuerzo de los pasos del agente sin publicar datos del proxy', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lazunox-comparativo-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const peticiones = []
  const args = [fileURLToPath(new URL('./engine-bench/comparativo-agregar.mjs', import.meta.url))]
  for (const motor of ['lazunox', 'opencode2', 'codex']) {
    args.push('--' + motor, join(dir, motor))
    for (const tarea of ['T01', 'T02', 'T03', 'T04', 'T05']) {
      const etiqueta = 'privado-' + motor + tarea
      const modelo = 'privado-astra'
      const proveedor = tarea === 'T05' && motor === 'codex' ? 'privado-otro' : 'proveedor'
      escribir(dir, `${motor}/${tarea}-r1.json`, JSON.stringify({
        modelo: proveedor + '/' + modelo, tarea, nombre: tarea, corrida: { etiqueta, ok: true, tiempo_ms: 100 }
      }))
      const paso = { etiqueta, modelo, razonamiento: 'high', ruta: '/responses?dato=privado', estado: 200, herramientas: 2, entrada: 40, salida: 5 }
      peticiones.push({ ...paso, herramientas: 0, modelo: 'auxiliar', razonamiento: 'low' }, { ...paso, estado: 429, razonamiento: 'medium' })
      if (tarea === 'T03' && motor === 'codex') continue
      peticiones.push(paso)
      if (tarea === 'T02' && motor === 'lazunox') {
        peticiones.push({ ...paso, modelo: 'privado-otro', razonamiento: 'none', ruta: '/chat/completions' })
      }
      if (tarea === 'T03') peticiones.push({ ...paso, razonamiento: motor === 'lazunox' ? null : 'privado' })
      if (tarea === 'T04') peticiones.push({ ...paso, modelo: null, sin_usage: true, entrada: 0, salida: 0 })
    }
  }
  escribir(dir, 'proxy.jsonl', peticiones.map((p) => JSON.stringify(p)).join('\n'))
  execFileSync(process.execPath, [...args, '--proxy', join(dir, 'proxy.jsonl'), '--salida', dir], { timeout: 15000 })
  const tablas = leer(dir, 'tablas.md')
  const json = leer(dir, 'resumen.json')
  const { comparabilidad, resumen } = JSON.parse(json)
  assert.equal(resumen.codex.T01.enviados, 80)
  assert.equal(resumen.codex.T01.pasos, 1)
  assert.equal(comparabilidad.T01.estado, 'coinciden')
  assert.equal(comparabilidad.T02.estado, 'diferencias')
  assert.deepEqual(comparabilidad.T02.diferencias, ['modelo', 'modelo distinto al configurado', 'API', 'esfuerzo'])
  assert.equal(comparabilidad.T03.estado, 'incompleto')
  assert.deepEqual(comparabilidad.T03.faltantes, ['esfuerzo', 'pasos'])
  assert.deepEqual(comparabilidad.T04.faltantes, ['consumo de tokens', 'modelo'])
  assert.deepEqual(comparabilidad.T05.diferencias, ['proveedor o modelo configurado'])
  assert.match(tablas, /T02 .*Chat Completions.*none.*Responses.*high/)
  assert.doesNotMatch(tablas + json, /privado|auxiliar|low|medium/)
})
