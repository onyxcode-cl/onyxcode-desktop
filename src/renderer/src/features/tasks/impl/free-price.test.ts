import { beforeEach, describe, expect, it, vi } from 'vitest'
import { t } from '@shared/i18n'

const cw = vi.hoisted(() => vi.fn())
vi.mock('../bridge', () => ({ cw }))
import { verifyTaskFree } from './free-price'

const model = { providerID: 'prov', modelID: 'm', freeOnly: true as const }
const cost = (input: number) => ({ input, output: 0, cache: { read: 0, write: 0 } })
/** El motor aislado contesta con el precio de su copia, que solo cambia cuando main la confirma. */
let copy = 0
const providers = vi.fn(async () => ({ data: { providers: [{ id: 'prov', models: { m: { id: 'm', cost: cost(copy) } } }] } }))
const client = { config: { providers } } as unknown as Parameters<typeof verifyTaskFree>[1]
const send = (sandboxed = true, m: { providerID: string; modelID: string; freeOnly?: true } = model) =>
  verifyTaskFree({ sandboxed }, client, '/w', m)

beforeEach(() => {
  copy = 0
  providers.mockClear()
  cw.mockReset().mockResolvedValue(true)
})

describe('verifyTaskFree', () => {
  it('pone la copia al día ANTES de preguntar: un modelo que pasó a pago no sale aunque la copia aún dijera gratis', async () => {
    cw.mockImplementation(async () => ((copy = 1), true))
    await expect(send()).rejects.toThrow(t('errors.freePrice'))
    expect(cw).toHaveBeenCalledExactlyOnceWith('tasks:catalog:confirm')
  })
  it('sigue gratis: se envía', async () => {
    await expect(send()).resolves.toBeUndefined()
    expect(providers).toHaveBeenCalledOnce()
  })
  it('si no se confirma (o main no contesta) no se envía y se explica, sin preguntar al motor', async () => {
    cw.mockResolvedValueOnce(false)
    await expect(send()).rejects.toThrow(t('errors.freePrice'))
    cw.mockRejectedValueOnce(new Error('sin puente'))
    await expect(send()).rejects.toThrow(t('errors.freePrice'))
    expect(providers).not.toHaveBeenCalled()
  })
  it('sin el límite no hace nada; sin aislamiento basta con preguntar al motor', async () => {
    cw.mockResolvedValue(false)
    await expect(send(true, { providerID: 'prov', modelID: 'm' })).resolves.toBeUndefined()
    expect(providers).not.toHaveBeenCalled()
    await expect(send(false)).resolves.toBeUndefined()
    expect(cw).not.toHaveBeenCalled()
  })
})
