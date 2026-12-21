import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { clasificar, resumenActividad } from './clasificar.mjs'
import { agregar } from './agregar.mjs'

const L = (event, value = {}) => JSON.stringify({ ms: 1, event, value })
const base = [L('pedido-enviado'), L('turno', { provider: 'opencode', model: 'm', cost: 0, finish: 'stop' })]
const act = (...extra) => resumenActividad([...base, ...extra].join('\n'))

describe('clasificar', () => {
  it('cuota: evento cuota o 429 en un turno, aunque no haya MP4', () => {
    assert.equal(clasificar({ codigo: 1, act: act(L('cuota', { reason: 'rate limit' })) }).clasificacion, 'bloqueado por cuota/disponibilidad')
    const a = resumenActividad([L('pedido-enviado'), L('turno', { provider: 'o', model: 'm', cost: 0, error: 'Too many requests', status: 429 })].join('\n'))
    assert.equal(clasificar({ codigo: 1, act: a }).clasificacion, 'bloqueado por cuota/disponibilidad')
  })
  it('disponibilidad: bloqueo registrado o 503', () => {
    assert.equal(clasificar({ codigo: 1, act: act(L('bloqueo', { tipo: 'disponibilidad', detalle: 'x' })) }).clasificacion, 'bloqueado por cuota/disponibilidad')
    const a = resumenActividad([L('pedido-enviado'), L('turno', { provider: 'o', model: 'm', error: 'Service Unavailable', status: 503 })].join('\n'))
    assert.equal(clasificar({ codigo: 1, act: a }).clasificacion, 'bloqueado por cuota/disponibilidad')
  })
  it('render rechazado por avisos de composición = falla de generación, no de render', () => {
    const a = act(L('tool', { tool: 'video_render', id: 'a', status: 'error', error: '{"avisos":["cuadro casi vacío"]}' }))
    assert.equal(clasificar({ codigo: 1, act: a }).clasificacion, 'falla de generación')
  })
  it('fallo del renderizador = falla de render', () => {
    const a = act(L('tool', { tool: 'video_render', id: 'a', status: 'error', error: 'Falló el render de video. Revisa la composición' }))
    assert.equal(clasificar({ codigo: 1, act: a }).clasificacion, 'falla de render')
  })
  it('MP4 que no cumple ffprobe = falla de render', () => {
    const r = clasificar({ codigo: 0, act: act(), evaluacion: { mp4: {}, tecnica: { cumple: false, fallos: ['Cantidad de fotogramas incorrecta'] } } })
    assert.equal(r.clasificacion, 'falla de render')
  })
  it('proveedor sin operaciones tras cuatro minutos = «sin respuesta del proveedor» (ni cuota ni falla de generación)', () => {
    const r = clasificar({ codigo: 1, act: act(L('error', 'Proveedor sin operaciones tras cuatro minutos')) })
    assert.equal(r.clasificacion, 'sin respuesta del proveedor')
    assert.notEqual(r.clasificacion, 'falla de generación')
    assert.notEqual(r.clasificacion, 'bloqueado por cuota/disponibilidad')
    // y con el evento nuevo «sin-respuesta»
    assert.equal(clasificar({ codigo: 1, act: act(L('sin-respuesta', { guarda: '4min' })) }).clasificacion, 'sin respuesta del proveedor')
  })
  it('el proveedor no respondió en 100 s = «sin respuesta del proveedor», no bloqueo de disponibilidad', () => {
    const r = clasificar({ codigo: 1, act: act(L('bloqueo', { tipo: 'disponibilidad', detalle: 'El proveedor no respondió en 100 s' })) })
    assert.equal(r.clasificacion, 'sin respuesta del proveedor')
  })
  it('un 503 real del proveedor sigue siendo bloqueo por disponibilidad', () => {
    const a = resumenActividad([L('pedido-enviado'), L('turno', { provider: 'o', model: 'm', error: 'Service Unavailable', status: 503 }), L('error', 'Proveedor sin operaciones tras cuatro minutos')].join('\n'))
    assert.equal(clasificar({ codigo: 1, act: a }).clasificacion, 'bloqueado por cuota/disponibilidad')
  })
  it('tiempo límite con pasos del modelo y sin MP4 = falla de generación (no «sin respuesta»)', () => {
    const a = act(L('avance', { steps: 6 }), L('error', 'Error: Tiempo límite del ensayo agotado (900 s)'))
    const r = clasificar({ codigo: 1, act: a })
    assert.equal(r.clasificacion, 'falla de generación')
  })
  it('equipo suspendido que agota el plazo = falla del banco', () => {
    const r = clasificar({ codigo: 124, act: act(L('error', 'Tiempo límite global')), cierre: { causa: 'tiempo-agotado', suspensionSeg: 900, plazoSeg: 990 } })
    assert.equal(r.clasificacion, 'falla del banco')
  })
  it('congelamiento no detectado = falla del banco con detalle de reloj de pared, nunca de producto', () => {
    const a = act(L('avance', { steps: 2 }), L('error', 'Tiempo límite global'))
    const r = clasificar({ codigo: 137, act: a, cierre: { causa: 'tiempo-agotado', suspensionSeg: 0, plazoSeg: 990, paredSeg: 5081, congelado: true } })
    assert.equal(r.clasificacion, 'falla del banco')
    assert.equal(r.detalle, 'El reloj de pared pasó 5081 s para un plazo de 990 s: el equipo estuvo congelado o suspendido')
  })
  it('sin marca de congelamiento, el mismo cierre no cambia la clasificación', () => {
    const a = act(L('avance', { steps: 2 }), L('error', 'Tiempo límite global'))
    const r = clasificar({ codigo: 137, act: a, cierre: { causa: 'tiempo-agotado', suspensionSeg: 0, plazoSeg: 990, paredSeg: 990.7, congelado: false } })
    assert.equal(r.clasificacion, 'falla de generación')
  })
  it('resumenActividad: pasosObservados cuenta los avances aunque no haya eventos «turno»', () => {
    const a = resumenActividad([L('pedido-enviado'), L('avance', { steps: 1 }), L('avance', { steps: 6 })].join('\n'))
    assert.equal(a.turnos, 0)
    assert.equal(a.pasosObservados, 6)
  })
  it('pedido nunca enviado = falla del banco', () => {
    const a = resumenActividad(L('error', 'No inició el motor'))
    assert.equal(clasificar({ codigo: 1, act: a }).clasificacion, 'falla del banco')
  })
  it('éxito solo con entrega autónoma + técnica + código 0', () => {
    const ev = { entregaAutonoma: true, tecnica: { cumple: true } }
    assert.equal(clasificar({ codigo: 0, act: act(), evaluacion: ev }).clasificacion, 'automático completo')
    assert.notEqual(clasificar({ codigo: 2, act: act(), evaluacion: ev }).clasificacion, 'automático completo')
  })
})

describe('agregar', () => {
  it('«sin respuesta del proveedor» cuenta como ensayo pero no como muestra del modelo', () => {
    const r = (clasificacion) => ({ modelo: 'o/m', modo: 'chat', clasificacion, costeInformadoUSD: 0, duracionEnsayoSeg: 1, llamadasHerramientas: {} })
    const { filas, total } = agregar([r('automático completo'), r('sin respuesta del proveedor'), r('falla de generación')])
    assert.equal(filas[0].medidos, 2)
    assert.equal(filas[0].porClase['sin respuesta del proveedor'], 1)
    assert.equal(total.ensayos, 3)
  })
  it('excluye bloqueos y fallas del banco de la tasa de éxito', () => {
    const r = (clasificacion) => ({ modelo: 'o/m', modo: 'chat', clasificacion, costeInformadoUSD: 0, duracionEnsayoSeg: 1, llamadasHerramientas: { a: 1 } })
    const { filas, total } = agregar([r('automático completo'), r('falla de generación'), r('bloqueado por cuota/disponibilidad'), r('falla del banco')])
    assert.equal(filas[0].medidos, 2)
    assert.equal(filas[0].tasaExito, 0.5)
    assert.equal(total.ensayos, 4)
  })
})
