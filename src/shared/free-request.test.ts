import { describe, expect, it, vi } from 'vitest'
import { isChoiceUnavailable, reconcileChoices, resolveModel } from './ai-availability'
import { freeRequestParts, verifyFreeRequest } from './free-request'
import { modelSelection } from './model-change'
import { chooseRoleModel } from './plan-exec-models'

const manual = { providerID: 'opencode', modelID: 'principal' }
const protectedModel = { ...manual, freeOnly: true as const }
const zero = { input: 0, output: 0 }
const paid = { input: 0, output: 1 }
const catalog = (cost: unknown) => [
  { id: 'opencode', source: 'custom', models: { principal: { cost }, otro: { cost: zero } } },
  { id: 'opencode-go', source: 'api', models: { tercero: { cost: zero } } }
]

describe('la intención de usar solo modelos gratuitos acompaña al turno', () => {
  it.each([undefined, null, paid, { ...zero, unverified: true }, { ...zero, tiers: [paid] }])(
    'no cambia de cuenta ni de modelo si pierde la tarifa verificada (%j)',
    (rate) => {
      expect(resolveModel(protectedModel, catalog(rate), {})).toBeNull()
      expect(isChoiceUnavailable(protectedModel, catalog(rate))).toBe(true)
      expect(resolveModel(manual, catalog(rate), {})).toEqual(manual)
    }
  )

  it('necesita catálogo y respeta la decisión al cambiar el modelo por rol y conectar otra cuenta', () => {
    expect(resolveModel(protectedModel, null, {})).toBeNull()
    expect(resolveModel(protectedModel, catalog(zero), {})).toEqual(protectedModel)
    expect(resolveModel(manual, catalog(paid), {}, protectedModel)).toBeNull()
    for (const agent of ['build', 'plan'] as const) {
      const config = { exec: manual, plan: manual }
      expect(chooseRoleModel({ config, agent, conversation: protectedModel, override: config }).model).toEqual(protectedModel)
    }
    const saved = { defaultModel: protectedModel, modelsByMode: { code: protectedModel } }
    const result = reconcileChoices(saved, catalog(paid), {}, ['opencode'])
    expect(result.previous).toEqual(saved)
    expect(result.changed).toBe(false)
  })

  it('vuelve a leer la tarifa del destino al enviar y bloquea cuando esta cambia o la consulta falla', async () => {
    const providers = vi
      .fn()
      .mockResolvedValueOnce({ data: { providers: catalog(zero) } })
      .mockResolvedValueOnce({ data: { providers: catalog(paid) } })
      .mockRejectedValueOnce(new Error('sin conexión'))
      .mockResolvedValueOnce({ error: 'fallo', data: { providers: catalog(zero) } })
    const client = { config: { providers } }
    await verifyFreeRequest(client, '/proyecto', manual)
    expect(providers).not.toHaveBeenCalled()
    const send = () => verifyFreeRequest(client, '/proyecto', protectedModel)
    await expect(send()).resolves.toBeUndefined()
    expect(providers).toHaveBeenCalledWith({ directory: '/proyecto' })
    for (let i = 0; i < 3; i++) await expect(send()).rejects.toThrow(/gratuito|free/)
  })

  it('conserva el texto, los metadatos y la elección del usuario al reabrir un turno', () => {
    const text = { type: 'text' as const, text: 'Mi idea', metadata: { origin: 'user' } }
    const input = [text, text]
    const parts = freeRequestParts(protectedModel, input)
    expect(parts).toEqual([{ ...text, metadata: { origin: 'user', lazunox_free_only: true } }, text])
    expect(modelSelection({ model: manual }, parts).model).toEqual(protectedModel)
    expect(freeRequestParts(manual, input)).toBe(input)
    expect(modelSelection({ model: manual }, input).model).toEqual(manual)
  })

  it('adjunta un marcador invisible al enviar solo archivos', () => {
    const file = { type: 'file' as const, mime: 'image/png', url: 'data:image/png;base64,AA' }
    const parts = freeRequestParts(protectedModel, [file])
    expect(parts).toEqual([file, { type: 'text', text: '', synthetic: true, ignored: true, metadata: { lazunox_free_only: true } }])
    expect(modelSelection({ model: manual }, parts).model).toEqual(protectedModel)
  })
})

it('marca el esfuerzo puesto por la app junto a la tarifa o por separado, sin tocar el texto', () => {
  const text = { type: 'text' as const, text: 'Mi idea', metadata: { origin: 'user' } }
  expect(freeRequestParts(manual, [text])).toEqual([text])
  expect(freeRequestParts(manual, [text], true)).toEqual([{ ...text, metadata: { origin: 'user', lazunox_auto_variant: true } }])
  expect(freeRequestParts(protectedModel, [text], true)).toEqual([
    { ...text, metadata: { origin: 'user', lazunox_free_only: true, lazunox_auto_variant: true } }
  ])
})
