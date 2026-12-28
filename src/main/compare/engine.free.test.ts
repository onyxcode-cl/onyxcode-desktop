/** «Solo gratis» en Comparar: el cliente real del motor, con un transporte simulado que publica tarifas y cuenta los envíos. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSdkEngine } from './engine'
import { errorText, isQuotaError } from './rate-limit'

vi.mock('../code/work-registry', () => ({ noteWork: () => undefined }))

const COSTS = { gratis: { input: 0, output: 0 }, pago: { input: 1, output: 2 }, desconocida: undefined }
let costs: Record<string, unknown> = { ...COSTS }
const sent: { model: unknown; parts: { metadata?: unknown }[] }[] = []

vi.stubGlobal('fetch', async (input: Request | string | URL, init?: RequestInit) => {
  const req = input instanceof Request ? input : new Request(input, init)
  if (req.url.includes('/config/providers')) {
    const models = Object.fromEntries(Object.entries(costs).map(([id, cost]) => [id, { id, cost }]))
    return Response.json({ providers: [{ id: 'p', name: 'P', models }], default: {} })
  }
  sent.push(JSON.parse(await req.text()))
  return new Response(null, { status: 204 })
})

afterEach(() => {
  sent.length = 0
  costs = { ...COSTS }
})

const send = (modelID: string, freeOnly?: true): Promise<void> =>
  createSdkEngine({ baseUrl: 'http://motor.invalid', authorization: 'x' }).prompt({
    sessionID: 's',
    directory: '/w',
    agent: 'chat',
    model: { providerID: 'p', modelID, ...(freeOnly ? { freeOnly } : {}) },
    text: 'hola'
  })

describe('Comparar con «solo gratis»', () => {
  it('envía el modelo gratuito con la marca que obliga al motor a exigir tarifa cero en cada llamada', async () => {
    await send('gratis', true)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.model).toEqual({ providerID: 'p', modelID: 'gratis' })
    expect(sent[0]!.parts[0]!.metadata).toEqual({ lazunox_free_only: true })
  })
  it.each(['pago', 'desconocida', 'no-existe'])(
    'no envía nada con tarifa %s, y el fallo no se toma por un límite de uso que reintentar',
    async (id) => {
      const err = await send(id, true).catch((e: unknown) => e)
      expect(sent).toEqual([])
      expect(isQuotaError(err)).toBe(false)
      expect(errorText(err)).toContain('siga siendo gratuito')
    }
  )
  it('un reintento vuelve a comprobar la tarifa', async () => {
    await send('gratis', true)
    costs.gratis = COSTS.pago
    await expect(send('gratis', true)).rejects.toThrow()
    expect(sent).toHaveLength(1)
  })
  it('sin la restricción se respeta la elección de pago', async () => {
    await send('pago')
    expect(sent).toHaveLength(1)
    expect(sent[0]!.parts[0]!.metadata).toBeUndefined()
  })
})
