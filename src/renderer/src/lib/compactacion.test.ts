import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  desconectarCompactaciones,
  eventoCompactacion,
  faseCompactacion,
  iniciarCompactacion,
  pausarCompactacion,
  prepararEnvioCompactado,
  reanudarCompactacion,
  recuperarCompactaciones,
  reconectarCompactaciones
} from './compactacion'

const conn = { baseUrl: 'http://localhost:3210/', authorization: 'local' }
const id = 'ses_1'
const marker = 'msg_1'
const request = vi.fn<typeof fetch>()
const respuesta = (estado: string, messageID = marker) => Response.json({ estado, messageID })
const evento = (type: string, properties: object) => eventoCompactacion(conn, '/a b', { type, properties })
const comenzar = (sessionID = id, messageID = marker) =>
  evento('message.part.updated', { part: { type: 'compaction', sessionID, messageID } })
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  request.mockReset()
  vi.stubGlobal('fetch', request)
})

afterEach(() => {
  desconectarCompactaciones(conn)
  vi.unstubAllGlobals()
})

async function pausar() {
  request.mockResolvedValueOnce(respuesta('activa')).mockResolvedValueOnce(respuesta('pausada'))
  comenzar()
  await tick()
  await pausarCompactacion(id)
  expect(faseCompactacion(id)).toBe('pausada')
}

it('el envío no adelanta al resumen, aunque terminen los eventos antes de liberarse la sesión', async () => {
  const manual = iniciarCompactacion(id)
  expect(faseCompactacion(id)).toBe('activa')
  expect(await prepararEnvioCompactado(id)).toBe(false)
  await pausar()
  manual()
  const cierre = Promise.withResolvers<Response>()
  request.mockReturnValueOnce(cierre.promise)
  const entrega = vi.fn()
  const enviar = async () => {
    if (await prepararEnvioCompactado(id)) entrega()
  }
  const primero = enviar()
  expect(faseCompactacion(id)).toBe('reanudando')
  await enviar()
  comenzar()
  evento('session.compacted', { sessionID: id })
  evento('session.idle', { sessionID: id })
  expect(faseCompactacion(id)).toBe('reanudando')
  expect(entrega).not.toHaveBeenCalled()
  cierre.resolve(respuesta('finalizada'))
  await primero
  expect(entrega).toHaveBeenCalledOnce()
  expect(faseCompactacion(id)).toBeUndefined()
  expect(request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual(
    ['estado', 'pausar', 'enviar'].map((accion) => ({ accion, messageID: marker }))
  )
  expect(request.mock.calls[0]?.[0]).toBe('http://localhost:3210/experimental/session/ses_1/compactacion?directory=%2Fa%20b')
})

it('la pausa solo afecta al marcador correcto, y reanudar sin enviar mantiene el bloqueo hasta completar', async () => {
  await pausar()
  expect(await prepararEnvioCompactado('otra')).toBe(true)
  request.mockResolvedValueOnce(respuesta('activa'))
  expect(await reanudarCompactacion(id)).toBe(true)
  evento('message.updated', { info: { role: 'assistant', sessionID: id, summary: true, parentID: marker, finish: 'stop' } })
  expect(faseCompactacion(id)).toBe('activa')
  expect(await prepararEnvioCompactado(id)).toBe(false)
  evento('session.compacted', { sessionID: id })
  expect(faseCompactacion(id)).toBeUndefined()
})

it('una caída, un error del motor o un marcador de otra conversación nunca confirma el envío', async () => {
  await pausar()
  request.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(respuesta('pausada'))
  expect(await prepararEnvioCompactado(id)).toBe(false)
  expect(faseCompactacion(id)).toBe('pausada')
  request.mockResolvedValueOnce(respuesta('finalizada', 'otro')).mockResolvedValueOnce(respuesta('pausada'))
  expect(await prepararEnvioCompactado(id)).toBe(false)
  request.mockResolvedValueOnce(respuesta('error')).mockResolvedValueOnce(respuesta('inactiva'))
  expect(await prepararEnvioCompactado(id)).toBe(false)
  expect(faseCompactacion(id)).toBeUndefined()
})

it.each(['reanudar', 'enviar'])(
  'al perder el acuse, otro intento de %s no libera el editor si el motor sigue compactando',
  async (modo) => {
    await pausar()
    request.mockRejectedValueOnce(new Error('sin respuesta')).mockRejectedValueOnce(new Error('sin estado'))
    expect(await reanudarCompactacion(id)).toBe(false)
    expect(faseCompactacion(id)).toBe('pausada')
    request.mockResolvedValueOnce(respuesta('error')).mockResolvedValueOnce(respuesta('activa'))
    expect(await (modo === 'enviar' ? prepararEnvioCompactado(id) : reanudarCompactacion(id))).toBe(false)
    expect(faseCompactacion(id)).toBe('activa')
    expect(await prepararEnvioCompactado(id)).toBe(false)
    evento('session.compacted', { sessionID: id })
    expect(await prepararEnvioCompactado(id)).toBe(true)
  }
)
it('un error sin estado verificable conserva el borrador y espera reconexión o cierre', async () => {
  await pausar()
  request.mockResolvedValueOnce(respuesta('error')).mockRejectedValueOnce(new Error('sin red'))
  expect(await prepararEnvioCompactado(id)).toBe(false)
  expect(faseCompactacion(id)).toBe('pausada')
  request.mockResolvedValueOnce(respuesta('activa'))
  reconectarCompactaciones(conn)
  await tick()
  expect(faseCompactacion(id)).toBe('activa')
  expect(await prepararEnvioCompactado(id)).toBe(false)
})
it('el cierre que llega antes del error permite editar sin repetir el envío', async () => {
  await pausar()
  const cierre = Promise.withResolvers<Response>()
  request.mockReturnValueOnce(cierre.promise)
  const envio = prepararEnvioCompactado(id)
  evento('session.compacted', { sessionID: id })
  cierre.resolve(respuesta('error'))
  expect(await envio).toBe(false)
  expect(faseCompactacion(id)).toBeUndefined()
  expect(request).toHaveBeenCalledTimes(3)
})

it('ignora confirmaciones tardías de la conexión anterior', async () => {
  await pausar()
  const cierre = Promise.withResolvers<Response>()
  request.mockReturnValueOnce(cierre.promise)
  const enviar = prepararEnvioCompactado(id)
  desconectarCompactaciones(conn)
  comenzar(id, 'msg_nuevo')
  cierre.resolve(respuesta('finalizada'))
  expect(await enviar).toBe(false)
  expect(faseCompactacion(id)).toBe('activa')
})

it('recupera la pausa al reconectar y libera una espera cuyo cierre no llegó por eventos', async () => {
  request.mockResolvedValueOnce(respuesta('activa')).mockResolvedValueOnce(respuesta('pausada'))
  comenzar()
  reconectarCompactaciones(conn)
  await tick()
  expect(faseCompactacion(id)).toBe('pausada')
  request.mockResolvedValueOnce(respuesta('inactiva'))
  reconectarCompactaciones(conn)
  await tick()
  expect(faseCompactacion(id)).toBeUndefined()
})

it('al reabrir descubre una pausa sin recibir otra vez el marcador e ignora un estado obsoleto', async () => {
  request.mockResolvedValueOnce(respuesta('pausada')).mockResolvedValueOnce(respuesta('activa', 'otro'))
  recuperarCompactaciones(conn, '/a b', { [id]: { type: 'busy' }, otra: { type: 'busy' }, libre: { type: 'idle' } })
  evento('session.idle', { sessionID: 'otra' })
  await tick()
  expect(faseCompactacion(id)).toBe('pausada')
  expect(faseCompactacion('otra')).toBeUndefined()
  expect(request).toHaveBeenCalledTimes(2)
})

it('un motor anterior bloquea la edición durante el resumen y no recibe un aborto como pausa', async () => {
  request.mockResolvedValueOnce(new Response(null, { status: 404 }))
  comenzar()
  await tick()
  await pausarCompactacion(id)
  expect(request).toHaveBeenCalledOnce()
  expect(faseCompactacion(id)).toBe('activa')
  evento('session.status', { sessionID: id, status: { type: 'idle' } })
  expect(faseCompactacion(id)).toBeUndefined()
  const terminar = iniciarCompactacion(id)
  terminar()
  expect(faseCompactacion(id)).toBeUndefined()
})
