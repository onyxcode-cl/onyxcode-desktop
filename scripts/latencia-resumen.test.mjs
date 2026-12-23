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
    ...(hito === 'envio' ? { proveedor: 'openai', modelo: 'modelo-a' } : {}),
    ...(hito === 'vuelta' ? { proveedor: 'openai', modelo: 'modelo-a', n: 1 } : {}),
    ...(hito.startsWith('video_') ? { ms: 500, operacion: 'render' } : {})
  }))
const tramo = (r, grupo, nombre) => r.grupos.find((g) => g.grupo === grupo)?.tramos.find((t) => t.tramo === nombre)

test('medianas por tramo con el modelo declarado por el motor', () => {
  const r = resumir([
    ...turno(1, 1000, { clic: 0, envio: 10, admision: 15, vuelta: 20, primer_texto: 110, primer_visible: 120, fin: 200 }),
    ...turno(2, 5000, { clic: 0, envio: 30, admision: 35, vuelta: 40, primer_texto: 330, primer_visible: 350, fin: 400 })
  ])
  const g = 'chat · openai/modelo-a'
  assert.deepEqual(tramo(r, g, 'clic → envío'), { tramo: 'clic → envío', casos: 2, mediana: 20, p90: 28 })
  assert.equal(tramo(r, g, 'envío → 1.er texto').mediana, 200)
  assert.equal(tramo(r, g, 'clic → 1.er texto visible').mediana, 235)
  assert.equal(r.sinRespuesta, 0)
})

test('el acuse HTTP no cuenta como respuesta', () => {
  const r = resumir(turno(1, 0, { clic: 0, envio: 1, admision: 5 }))
  assert.equal(r.sinRespuesta, 1)
  const g = 'chat · openai/modelo-a [pedido, sin vuelta]'
  assert.equal(tramo(r, g, 'envío → acuse HTTP').mediana, 4)
  assert.equal(tramo(r, g, 'envío → 1.er texto'), undefined)
})

test('video: la tarjeta se mide desde el último MP4 anterior a ella', () => {
  const marcas = turno(1, 0, { clic: 0, envio: 1, vuelta: 2, primera_herramienta: 3, tarjeta_visible: 1000 })
  const mp4 = (t) => ({ ...turno(1, t, { video_mp4: 0 })[0] })
  const r = resumir([...marcas, mp4(400), mp4(900), mp4(2000)])
  assert.equal(tramo(r, 'chat · openai/modelo-a', 'MP4 publicado → tarjeta').mediana, 100)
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

const marca = (turno, hito, t, extra = {}) => ({ v: 1, proceso: 'aa', t, hito, sesion: 1, turno, modo: 'chat', ...extra })
const A = { proveedor: 'opencode', modelo: 'a-free' }
const B = { proveedor: 'opencode', modelo: 'b-free' }

test('los rechazados se cuentan aparte y no entran en las medianas', () => {
  const r = resumir([
    ...turno(1, 0, { clic: 0, envio: 10, admision: 15, vuelta: 20, primer_texto: 110, fin: 200 }),
    ...turno(2, 1000, { clic: 0, envio: 500 }),
    marca(2, 'rechazo', 9000, { motivo: 'http' }),
    ...turno(3, 20000, { clic: 0, envio: 500 }),
    marca(3, 'admision', 29000, { aceptado: false }), // formato anterior
    { v: 1, proceso: 'aa', t: 1, hito: 'rechazo', modo: 'code', motivo: 'previo' }
  ])
  assert.equal(r.turnos, 1)
  assert.equal(r.sinRespuesta, 0)
  assert.deepEqual(r.rechazados, { http: 1, 'sin detalle': 1, previo: 1 })
  assert.equal(tramo(r, 'chat · openai/modelo-a', 'clic → envío').casos, 1)
  assert.equal(tramo(r, 'chat · openai/modelo-a', 'envío → acuse HTTP').mediana, 5)
})

test('se perdió el acuse pero el motor respondió: es un turno aceptado', () => {
  const r = resumir([...turno(1, 0, { envio: 10, vuelta: 20, primer_texto: 110, fin: 200 }), marca(1, 'rechazo', 15, { motivo: 'red' })])
  assert.equal(r.turnos, 1)
  assert.deepEqual(r.rechazados, {})
})

test('lo que esperó por ventana oculta o fuera de vista no se mezcla con la latencia normal', () => {
  const base = { clic: 0, envio: 10, vuelta: 20, primer_texto: 100 }
  const r = resumir([
    ...turno(1, 0, { ...base, primer_visible: 110 }),
    ...turno(2, 1000, base),
    marca(2, 'primer_visible', 61000, { espero: 'oculta' }),
    ...turno(3, 100000, base)
  ])
  const g = 'chat · openai/modelo-a'
  assert.deepEqual(tramo(r, g, 'clic → 1.er texto visible'), { tramo: 'clic → 1.er texto visible', casos: 1, mediana: 110, p90: 110 })
  assert.equal(tramo(r, g, 'clic → 1.er texto visible [esperó: ventana oculta]').mediana, 60000)
  assert.equal(r.nuncaVisible, 1)
})

test('cuota agotada en la primera vuelta: responde B y A no recibe sus tiempos', () => {
  const r = resumir([
    marca(1, 'envio', 0, A),
    marca(1, 'vuelta', 10, { ...A, n: 1 }),
    marca(1, 'primer_texto', 5000, { n: 1 }),
    marca(1, 'cambio_modelo', 5100, { ...B, n: 1, distinto: true }),
    marca(1, 'fin', 5200),
    marca(2, 'envio', 10000, A),
    marca(2, 'vuelta', 10010, { ...A, n: 1 }),
    marca(2, 'primer_texto', 10100, { n: 1 }),
    marca(2, 'fin', 10200)
  ])
  assert.equal(r.conCambioDeModelo, 1)
  assert.deepEqual(tramo(r, 'chat · opencode/a-free', 'envío → 1.er texto'), {
    tramo: 'envío → 1.er texto',
    casos: 1,
    mediana: 100,
    p90: 100
  })
  const g = 'chat · opencode/b-free [turno con cambio de modelo; pedido opencode/a-free]'
  assert.equal(tramo(r, g, 'envío → 1.er texto').mediana, 5000)
  assert.equal(tramo(r, g, 'envío → fin del turno').mediana, 5200)
  assert.equal(tramo(r, g, 'vueltas (n)').mediana, 1)
})

test('respaldo a mitad del trabajo: cada tramo y cada vuelta van a quien los hizo', () => {
  const r = resumir([
    // `envio` llega al archivo después que otros hitos: manda la hora, no el orden de las líneas.
    marca(1, 'primera_herramienta', 100, { n: 1 }),
    marca(1, 'envio', 0, A),
    marca(1, 'vuelta', 10, { ...A, n: 1 }),
    marca(1, 'vuelta', 200, { ...A, n: 2 }),
    marca(1, 'cambio_modelo', 900, { ...B, n: 2, distinto: true }),
    marca(1, 'primer_texto', 800, { n: 2 }),
    marca(1, 'vuelta', 1000, { ...B, n: 3, distinto: true }),
    marca(1, 'fin', 1200)
  ])
  const de = (m) => `chat · opencode/${m} [turno con cambio de modelo; pedido opencode/a-free]`
  assert.equal(tramo(r, de('a-free'), 'envío → 1.ª herramienta').mediana, 100)
  assert.equal(tramo(r, de('a-free'), 'vueltas (n)').mediana, 1)
  assert.equal(tramo(r, de('a-free'), 'envío → 1.er texto'), undefined)
  assert.equal(tramo(r, de('b-free'), 'envío → 1.er texto').mediana, 800)
  assert.equal(tramo(r, de('b-free'), 'vueltas (n)').mediana, 2)
  assert.equal(
    r.grupos.some((g) => g.grupo === 'chat · opencode/a-free'),
    false
  )
})

test('dos modelos sin nombre público también se separan por la marca del cambio', () => {
  const otro = { proveedor: 'otro', modelo: 'otro' }
  const r = resumir([
    marca(1, 'envio', 0, otro),
    marca(1, 'vuelta', 10, { ...otro, n: 1 }),
    marca(1, 'cambio_modelo', 90, { ...otro, n: 1, distinto: true }),
    marca(1, 'primer_texto', 80, { n: 1 })
  ])
  assert.equal(r.conCambioDeModelo, 1)
  assert.equal(
    r.grupos.some((g) => g.grupo === 'chat · otro/otro'),
    false
  )
})
