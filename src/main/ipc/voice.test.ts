import { describe, expect, it } from 'vitest'
import { IPC_SCHEMAS } from './schemas'

const voice = IPC_SCHEMAS['extras:transcribeAudio']
const samples = new Float32Array([0.2, -0.3])

describe('contrato de dictado', () => {
  it('acepta grabaciones completas y limita su duración a dos minutos', () => {
    expect(voice({ samples })).toEqual({ samples })
    expect(() => voice({ samples: new Float32Array(16_000 * 120 + 1) })).toThrow()
  })
  it('rechaza datos que no son PCM y órdenes de transcripción parcial', () => {
    expect(() => voice({ samples: [0.2] })).toThrow()
    expect(() => voice({ samples, stream: { id: '60fbdb60-b0ed-453d-8dbc-ee5db80a0444', action: 'start' } })).toThrow()
  })
})
