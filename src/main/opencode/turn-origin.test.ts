import { describe, expect, it } from 'vitest'
import { TurnOrigins } from './turn-origin'

describe('origen de los turnos (F8-B546)', () => {
  it('crea ids con el formato del motor, únicos y en orden', () => {
    const turns = new TurnOrigins()
    const before = Date.now()
    const ids = Array.from({ length: 50 }, () => turns.start('ses_1'))
    for (const id of ids) expect(id).toMatch(/^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/)
    expect(new Set(ids.map((id) => id.slice(0, 16))).size).toBe(50)
    expect([...ids].sort()).toEqual(ids)
    // Los 48 bits bajos de `hora * 0x1000 + contador`, como `Identifier.create` del motor.
    const low = Number(BigInt.asUintN(48, BigInt(before) * 0x1000n) / 0x1000n)
    expect(Math.floor(parseInt(ids[0].slice(4, 16), 16) / 0x1000) - low).toBeLessThan(1000)
  })

  it('una parada retira lo anterior de esa conversación y no toca las demás', () => {
    const turns = new TurnOrigins()
    const a = turns.start('ses_1')
    const other = turns.start('ses_2')
    turns.stop('ses_1')
    const b = turns.start('ses_1')
    expect([turns.has('ses_1', a), turns.has('ses_1', b), turns.has('ses_2', other)]).toEqual([false, true, true])
    expect(turns.has('ses_2', b)).toBe(false)
    turns.stopAll()
    expect([turns.has('ses_1', b), turns.has('ses_2', other)]).toEqual([false, false])
  })

  it('parar el control desde una tarea retira lo suyo y todo lo de Control total, nada más', () => {
    const turns = new TurnOrigins()
    const a = turns.start('a')
    const b = turns.start('b')
    const f = turns.start('f', true)
    // Una conversación que pasó por Control total sigue contando como tal hasta que se detiene.
    const f2 = turns.start('f')
    turns.stopControl(['a'])
    expect([turns.has('a', a), turns.has('b', b), turns.has('f', f), turns.has('f', f2)]).toEqual([false, true, false, false])
    const again = turns.start('f')
    turns.stopControl([])
    expect([turns.has('f', again), turns.has('b', b)]).toEqual([true, true])
  })

  it('la memoria está acotada y olvida lo más antiguo', () => {
    const turns = new TurnOrigins()
    const first = turns.start('ses_1')
    const many = Array.from({ length: 64 }, () => turns.start('ses_1'))
    expect([turns.has('ses_1', first), turns.has('ses_1', many[0])]).toEqual([false, true])
    for (let i = 0; i < 512; i++) turns.start(`otra_${i}`)
    expect(turns.has('ses_1', many[63])).toBe(false)
  })
})
