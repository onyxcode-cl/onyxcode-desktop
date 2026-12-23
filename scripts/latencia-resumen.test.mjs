import assert from 'node:assert/strict'
import { test } from 'node:test'
import { leer, NO_MEDIDO, percentil, resumir } from './latencia/resumen.mjs'

const turno = (n, base, hitos) =>
  Object.entries(hitos).map(([hito, dt]) => ({
    v: 1,
    proceso: 'aa',
    t: base + dt,
    hito,
    sesion: 1,
    turno: n,
    modo: 'chat',
    ...(hito === 'envio' ? { proveedor: 'openai', modelo: 'pedido' } : {}),
    ...(hito === 'vuelta' ? { proveedor: 'openai', modelo: 'efectivo', n: 1 } : {}),
    ...(hito.startsWith('video_') ? { ms: 500, operacion: 'render' } : {})
  }))
const tramo = (r, grupo, nombre) => r.grupos.find((g) => g.grupo === grupo)?.tramos.find((t) => t.tramo === nombre)

test('medianas por tramo con el modelo declarado por el motor', () => {
  const r = resumir([
    ...turno(1, 1000, { clic: 0, envio: 10, admision: 15, vuelta: 20, primer_texto: 110, primer_visible: 120, fin: 200 }),
    ...turno(2, 5000, { clic: 0, envio: 30, admision: 35, vuelta: 40, primer_texto: 330, primer_visible: 350, fin: 400 })
  ])
  const g = 'chat · openai/efectivo'
  assert.deepEqual(tramo(r, g, 'clic → envío'), { tramo: 'clic → envío', casos: 2, mediana: 20, p90: 28 })
  assert.equal(tramo(r, g, 'envío → 1.er texto').mediana, 200)
  assert.equal(tramo(r, g, 'clic → 1.er texto visible').mediana, 235)
  assert.equal(r.sinRespuesta, 0)
})

test('el acuse HTTP no cuenta como respuesta', () => {
  const r = resumir(turno(1, 0, { clic: 0, envio: 1, admision: 5 }))
  assert.equal(r.sinRespuesta, 1)
  const g = 'chat · openai/pedido [pedido, sin vuelta]'
  assert.equal(tramo(r, g, 'envío → acuse HTTP').mediana, 4)
  assert.equal(tramo(r, g, 'envío → 1.er texto'), undefined)
})

test('video: la tarjeta se mide desde el último MP4 anterior a ella', () => {
  const marcas = turno(1, 0, { clic: 0, envio: 1, vuelta: 2, primera_herramienta: 3, tarjeta_visible: 1000 })
  const mp4 = (t) => ({ ...turno(1, t, { video_mp4: 0 })[0] })
  const r = resumir([...marcas, mp4(400), mp4(900), mp4(2000)])
  assert.equal(tramo(r, 'chat · openai/efectivo', 'MP4 publicado → tarjeta').mediana, 100)
  assert.equal(tramo(r, 'chat · video (render)', 'mp4').casos, 3)
})

test('descarta tramos hacia atrás y líneas ilegibles, y avisa del tope', () => {
  const { marcas, ilegibles } = leer('no json\n{"v":2}\n{"v":1,"t":1,"hito":"tope"}\n\n')
  assert.equal(ilegibles, 2)
  assert.equal(resumir(marcas).tope, true)
  const r = resumir(turno(1, 100, { envio: 10, primer_texto: 5 }))
  assert.equal(r.fueraDeOrden, 1)
  assert.equal(percentil([], 0.5), null)
  assert.match(NO_MEDIDO, /transporte/)
})
