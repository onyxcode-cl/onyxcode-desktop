import { afterEach, describe, expect, it, vi } from 'vitest'
import { acuseMensaje } from './acuse-mensaje'
import type { OpencodeClient } from './opencode'

const pedido = { directory: '/proyecto', sessionID: 'ses_1', messageID: 'msg_1' }
const info = { id: pedido.messageID, sessionID: pedido.sessionID, role: 'user' }
const guardado = { data: { info, parts: [] } }
const sinRed = { error: new TypeError('sin red'), response: undefined }

function preparar() {
  const promptAsync = vi.fn(async () => sinRed)
  const message = vi.fn(async (_pedido: typeof pedido, _opciones: { signal: AbortSignal }): Promise<unknown> => guardado)
  const client = { session: { promptAsync, message } } as unknown as OpencodeClient
  const vigente = vi.fn(() => true)
  const incierto = vi.fn()
  return { destino: { ...pedido, client, vigente, incierto }, promptAsync, message, vigente, incierto }
}

describe('acuse de promptAsync', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('respeta sin consulta el acuse normal y los rechazos HTTP devueltos o lanzados', async () => {
    const { destino, message, incierto } = preparar()
    const ok = { data: {}, response: new Response(null, { status: 204 }) }
    const rechazo = { error: new Error('ocupado'), response: new Response(null, { status: 409 }) }
    await expect(acuseMensaje(Promise.resolve(ok), destino)).resolves.toBe(ok)
    await expect(acuseMensaje(Promise.resolve(rechazo), destino)).resolves.toBe(rechazo)
    await expect(acuseMensaje(Promise.reject(rechazo), destino)).rejects.toBe(rechazo)
    expect(message).not.toHaveBeenCalled()
    expect(incierto).not.toHaveBeenCalled()
  })

  it.each(['excepción', 'sin respuesta'])('recupera el acuse tras %s sin repetir el envío', async (tipo) => {
    const { destino, promptAsync, message, incierto } = preparar()
    if (tipo === 'excepción') promptAsync.mockRejectedValueOnce(sinRed.error)
    await expect(acuseMensaje(promptAsync(), destino)).resolves.toEqual({ data: {} })
    expect(promptAsync).toHaveBeenCalledOnce()
    expect(message).toHaveBeenCalledOnce()
    expect(message).toHaveBeenCalledWith(pedido, { signal: expect.any(AbortSignal) })
    expect(incierto).not.toHaveBeenCalled()
  })

  it.each([
    ['otra sesión', { data: { info: { ...info, sessionID: 'ses_2' } } }],
    ['otro mensaje', { data: { info: { ...info, id: 'msg_2' } } }],
    ['una respuesta', { data: { info: { ...info, role: 'assistant' } } }],
    ['un error del motor', { error: new Error('fallo'), ...guardado }],
    ['una lectura fallida', { response: new Response(null, { status: 404 }), ...guardado }],
    [
      'una parada registrada',
      { data: { info, parts: [{ type: 'text', synthetic: true, ignored: true, metadata: { lazunox_detenido: { tipo: 'pedido' } } }] } }
    ]
  ] as const)('conserva el fallo original al recibir %s', async (_caso, resultado) => {
    const { destino, message, incierto } = preparar()
    message.mockResolvedValueOnce(resultado)
    await expect(acuseMensaje(Promise.resolve(sinRed), destino)).resolves.toBe(sinRed)
    expect(incierto).toHaveBeenCalledOnce()
  })

  it('sin identificador o tras detener no consulta el historial', async () => {
    const { destino, message, vigente, incierto } = preparar()
    await expect(acuseMensaje(Promise.resolve(sinRed), { ...destino, messageID: undefined })).resolves.toBe(sinRed)
    vigente.mockReturnValue(false)
    await expect(acuseMensaje(Promise.reject(sinRed.error), destino)).rejects.toBe(sinRed.error)
    expect(message).not.toHaveBeenCalled()
    expect(incierto).toHaveBeenCalledTimes(2)
  })

  it('Detener o cambiar de cliente durante la consulta impide confirmar el turno', async () => {
    const { destino, message, vigente, incierto } = preparar()
    message.mockImplementationOnce(async () => {
      vigente.mockReturnValue(false)
      return guardado
    })
    await expect(acuseMensaje(Promise.resolve(sinRed), destino)).resolves.toBe(sinRed)
    expect(incierto).toHaveBeenCalledOnce()
  })

  it('si también cae la lectura conserva la excepción del envío', async () => {
    const { destino, message, incierto } = preparar()
    message.mockRejectedValueOnce(new Error('error al leer'))
    await expect(acuseMensaje(Promise.reject(sinRed.error), destino)).rejects.toBe(sinRed.error)
    expect(incierto).toHaveBeenCalledOnce()
  })

  it('aborta la lectura y deja de esperar aunque el transporte ignore la señal', async () => {
    vi.useFakeTimers()
    const { destino, message, incierto } = preparar()
    message.mockReturnValueOnce(new Promise(() => {}))
    const acuse = acuseMensaje(Promise.resolve(sinRed), destino)
    await vi.advanceTimersByTimeAsync(1500)
    expect(message.mock.calls[0]![1].signal.aborted).toBe(true)
    await expect(acuse).resolves.toBe(sinRed)
    expect(incierto).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })
})
