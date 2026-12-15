import { describe, expect, it, vi } from 'vitest'
import { chatModelInfo } from './model-info'

const { models } = vi.hoisted(() => ({ models: {} as Record<string, unknown> }))
vi.mock('../../stores/providers', () => ({ useProviders: { getState: () => ({ providers: [{ id: 'opencode', models }] }) } }))
vi.mock('../settings/impl/extras', () => ({ resolveModelForMode: () => ({ providerID: 'opencode', modelID: 'a-free' }) }))

describe('modelo de traducción', () => {
  it('usa el sufijo solo si falta la tarifa y respeta la tarifa declarada del modelo de Chat', () => {
    const zero = { input: 0, output: 0 }
    expect(chatModelInfo()).toEqual({ label: 'a-free', free: true })
    models['a-free'] = { name: 'A', cost: { ...zero, unverified: true } }
    expect(chatModelInfo()).toEqual({ label: 'A', free: false })
    models['a-free'] = { name: 'A', cost: { ...zero, experimentalOver200K: { ...zero, input: 1 } } }
    expect(chatModelInfo()?.free).toBe(false)
    models['a-free'] = { name: 'A', cost: zero }
    expect(chatModelInfo()?.free).toBe(true)
  })
})
