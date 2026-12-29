import { describe, expect, it, vi } from 'vitest'
import type { OpencodeClient } from './opencode'
import { revertirParaReintento } from './revertir-para-reintento'

const pedido = { directory: '/proyecto', sessionID: 'ses_1', messageID: 'msg_1' }
const sesion = { id: pedido.sessionID }
const marca = { messageID: pedido.messageID }
const recortada = { ...sesion, revert: marca }

function preparar(data: unknown) {
  const revert = vi.fn(async () => ({ data, response: new Response(null, { status: 200 }) }))
  const get = vi.fn(async (): Promise<{ data: unknown }> => ({ data: recortada }))
  const unrevert = vi.fn(async () => ({ data: sesion }))
  const client = { session: { revert, get, unrevert } } as unknown as OpencodeClient
  const destino = { ...pedido, client, incierto: vi.fn(), restaurada: vi.fn() }
  return { destino, revert, get, unrevert }
}

describe('recorte antes de editar y reintentar', () => {
  it('admite el mensaje completo de la sesión solicitada sin exigir una copia de archivos', async () => {
    const { destino, revert, get, unrevert } = preparar(recortada)
    await expect(revertirParaReintento(destino)).resolves.toBe(recortada)
    expect(revert).toHaveBeenCalledExactlyOnceWith(pedido, { signal: expect.any(AbortSignal) })
    expect(get).not.toHaveBeenCalled()
    expect(unrevert).not.toHaveBeenCalled()
    expect(destino.incierto).not.toHaveBeenCalled()
  })

  it.each([
    ['sin sesión', undefined],
    ['sin marca', sesion],
    ['de otra sesión', { ...recortada, id: 'ses_2' }],
    ['de otro mensaje', { ...sesion, revert: { messageID: 'msg_2' } }],
    ['parcial', { ...sesion, revert: { ...marca, partID: 'prt_1' } }],
    ['con parte inválida', { ...sesion, revert: { ...marca, partID: '' } }]
  ] as const)('bloquea el envío ante una respuesta %s y respeta un recorte posterior', async (_caso, data) => {
    const { destino, revert, get, unrevert } = preparar(data)
    await expect(revertirParaReintento(destino)).rejects.toThrow()
    expect(revert).toHaveBeenCalledOnce()
    expect(get).not.toHaveBeenCalled()
    expect(unrevert).not.toHaveBeenCalled()
    expect(destino.incierto).toHaveBeenCalledOnce()
    expect(destino.restaurada).not.toHaveBeenCalled()
  })

  it.each([undefined, 'prt_1', ''])('tras perder el acuse solo deshace el recorte completo (parte %s)', async (partID) => {
    const { destino, revert, get, unrevert } = preparar(undefined)
    const error = new Error('sin red')
    revert.mockRejectedValueOnce(error)
    get.mockResolvedValueOnce({ data: { ...sesion, revert: { ...marca, partID } } })
    await expect(revertirParaReintento(destino)).rejects.toBe(error)
    expect(revert).toHaveBeenCalledOnce()
    expect(get).toHaveBeenCalledOnce()
    expect(unrevert).toHaveBeenCalledTimes(partID === undefined ? 1 : 0)
    expect(destino.restaurada).toHaveBeenCalledTimes(partID === undefined ? 1 : 0)
    expect(destino.incierto).toHaveBeenCalledTimes(partID === undefined ? 0 : 1)
  })
})
