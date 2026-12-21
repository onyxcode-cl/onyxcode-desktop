import { describe, expect, it, vi } from 'vitest'
import { ScreenReadRecovery } from './screen-read-recovery'
import type { TextMatch, TextReadMode } from './screen-text'

const timeout: TextMatch = { status: 'timeout' }
const result: TextMatch = { status: 'unique', point: { x: 12, y: 18 } }
const yes = async () => true

describe('recuperación de la lectura visual', () => {
  it('cambia al lector rápido tras el primer plazo y vuelve al habitual después de dos minutos', async () => {
    let now = 1
    const service = new ScreenReadRecovery(() => now)
    const read = vi.fn(async (_mode: TextReadMode): Promise<TextMatch> => result).mockResolvedValueOnce(timeout)
    const lookup = () => service.lookup('a', false, 'app', read, yes)
    expect(await lookup()).toEqual(result)
    now += 119_999
    expect(await lookup()).toEqual(result)
    now++
    expect(await lookup()).toEqual(result)
    expect(read.mock.calls.flat()).toEqual(['accurate', 'fast', 'fast', 'accurate'])
  })

  it('respeta la pausa entre capturas, incluso con consultas frecuentes, y permite solo un sondeo al vencimiento', async () => {
    let now = 10
    const service = new ScreenReadRecovery(() => now)
    const read = vi.fn(async (): Promise<TextMatch> => timeout)
    const lookup = () => service.lookup('a', false, 'app', read, yes)
    expect(await lookup()).toEqual(timeout)
    for (let i = 0; i < 50; i++) {
      now += 500
      expect(await lookup()).toEqual({ status: 'paused' })
    }
    expect(read).toHaveBeenCalledTimes(2)
    now += 5000
    expect(await lookup()).toEqual({ status: 'probe-timeout' })
    expect(read).toHaveBeenCalledTimes(3)
    expect(await lookup()).toEqual({ status: 'paused' })
    now += 30_000
    read.mockResolvedValue(result)
    expect(await lookup()).toEqual(result)
    expect(await lookup()).toEqual(result)
    expect(read).toHaveBeenCalledTimes(5)
  })

  it('aísla usuario, modo y aplicación y acota el número de registros', async () => {
    const service = new ScreenReadRecovery(() => 10, 3)
    const read = vi.fn(async () => timeout)
    for (const [session, isolated, app] of [
      ['a', true, 'app'],
      ['b', true, 'app'],
      ['a', false, 'app'],
      ['a', true, 'otra']
    ] as const)
      expect(await service.lookup(session, isolated, app, read, yes)).toEqual(timeout)
    expect(await service.lookup('a', true, 'app', read, yes)).toEqual(timeout)
    expect(read).toHaveBeenCalledTimes(10)
  })

  it.each([0, 1, 2])('si la autorización termina en el control %s, corta sin coordenadas', async (n) => {
    const service = new ScreenReadRecovery()
    const read = vi.fn(async (): Promise<TextMatch> => result).mockResolvedValueOnce(timeout)
    let checks = 0
    const answer = await service.lookup('a', false, 'app', read, async () => checks++ < n)
    expect(answer).toEqual({ status: 'stale' })
    expect(read).toHaveBeenCalledTimes(n)
  })

  it.each(['ambiguous', 'missing', 'unavailable'] as const)('no insiste ni pierde la causa %s', async (status) => {
    const read = vi.fn(async () => ({ status }))
    expect(await new ScreenReadRecovery().lookup('a', false, 'app', read, yes)).toEqual({ status })
    expect(read).toHaveBeenCalledTimes(1)
  })
})
