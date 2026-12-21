import { describe, expect, it } from 'vitest'
import { pickRoutineModel } from './model'

const saved = { providerID: 'openai', modelID: 'gpt-5' }
const go = { id: 'opencode-go', source: 'api', models: { 'deepseek-v4.1-flash': {} } }
const openai = { id: 'openai', source: 'custom', models: { 'gpt-5': {} } }

describe('pickRoutineModel', () => {
  it('mantiene el modelo guardado si sigue disponible', () => {
    expect(pickRoutineModel(saved, { providers: [openai, go], default: {} })).toEqual(saved)
  })
  it('si falta el guardado solo lo sustituye con coste cero verificado', () => {
    expect(pickRoutineModel(saved, { providers: [go], default: {} })).toBeNull()
    const free = { ...go, models: { free: { cost: { input: 0, output: 0 } } } }
    expect(pickRoutineModel(saved, { providers: [free], default: {} })).toEqual({ providerID: 'opencode-go', modelID: 'free' })
  })
  it('sin ninguna IA configurada devuelve null; sin lista cargada, el guardado', () => {
    expect(pickRoutineModel(saved, { providers: [], default: {} })).toBeNull()
    expect(pickRoutineModel(saved, null)).toEqual(saved)
  })
  it('si solo se aceptan modelos gratis exige confirmar la tarifa del modelo guardado en cada ejecución', () => {
    const selected = { ...saved, freeOnly: true as const }
    const catalog = (input: number) => ({
      providers: [{ ...openai, models: { 'gpt-5': { cost: { input, output: 0 } }, alternativo: { cost: { input: 0, output: 0 } } } }],
      default: {}
    })
    expect(pickRoutineModel(selected, null)).toBeNull()
    expect(pickRoutineModel(selected, undefined)).toBeNull()
    expect(pickRoutineModel(selected, { providers: [openai], default: {} })).toBeNull()
    expect(pickRoutineModel(selected, catalog(1))).toBeNull()
    expect(pickRoutineModel(selected, catalog(0))).toEqual(selected)
  })
})
