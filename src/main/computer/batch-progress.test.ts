import { describe, it, expect } from 'vitest'
import { BatchJournal } from './batch-progress'

const cursor = (text: string) => /cursor: ([0-9a-f]{16})/.exec(text)?.[1] ?? ''
const steps = [{ tool: 'type_text', args: { text: 'secreto de prueba' } }]
describe('Continuidad local de lotes', () => {
  it('mantiene la posición de una sesión larga, con cambios de agente y sin guardar entradas', () => {
    let time = 0
    const log = new BatchJournal(() => time)
    let current = cursor(log.status('a', true))
    log.observed('a', true)
    const original = current
    for (let i = 0; i < 240; i++) {
      time += 60000
      const last = log.begin('a', true, current, steps)!
      last.attempted = last.returned = last.lastInput = 1
      last.complete = true
      const next = log.status('a', true)
      expect(next).toContain('Lotes registrados: ' + (i + 1) + '.')
      expect(next).not.toContain('secreto')
      expect(cursor(next)).not.toBe(current)
      expect(() => log.begin('a', true, current, steps)).toThrow('No se ejecutó')
      current = cursor(next)
    }
    expect(() => log.begin('a', true, original, steps)).toThrow('No se ejecutó')
    expect(() => log.begin('a', true, undefined, steps)).toThrow('No se ejecutó')
    expect(JSON.stringify(log)).not.toContain('secreto')
  })
  it('aísla sesiones y modos, caduca y pierde cursores anteriores al reiniciar', () => {
    let now = 0
    const log = new BatchJournal(() => now, 2, 500)
    const id = cursor(log.status('a', true))
    expect(() => log.begin('a', false, id, steps)).toThrow()
    expect(() => log.begin('b', true, id, steps)).toThrow()
    expect(() => log.begin(undefined, true, id, steps)).toThrow()
    log.status('b', true)
    log.status('c', true)
    expect(() => log.begin('a', true, id, steps)).toThrow()
    const next = cursor(log.status('c', true))
    now = 501
    expect(() => log.begin('c', true, next, steps)).toThrow()
    expect(() => new BatchJournal().begin('c', true, next, steps)).toThrow()
  })
  it.each([false, true])('un cursor perdido requiere una captura en la misma sesión y modo (%s)', (isolated) => {
    const old = cursor(new BatchJournal().status('a', isolated))
    const log = new BatchJournal()
    expect(() => log.begin('a', isolated, old, steps)).toThrow('No se ejecutó')
    const status = log.status('a', isolated)
    const fresh = cursor(status)
    expect(status).toContain(isolated ? 'app_screenshot con fresh:true' : 'nueva screenshot')
    expect(() => log.begin('a', isolated, undefined, steps)).toThrow('No se ejecutó')
    log.observed('b', isolated)
    log.observed('a', !isolated)
    expect(() => log.begin('a', isolated, fresh, steps)).toThrow('No se ejecutó')
    log.observed('a', isolated)
    expect(() => log.begin('a', isolated, undefined, steps)).toThrow('No se ejecutó')
    expect(log.begin('a', isolated, fresh, steps)?.total).toBe(1)
    expect(() => log.begin('a', isolated, fresh, steps)).toThrow('No se ejecutó')
  })
  it('consultar un cursor nuevo después de reiniciar o caducar no acredita el estado de la pantalla', () => {
    let now = 0
    const log = new BatchJournal(() => now, 2, 100)
    for (const time of [0, 101]) {
      now = time
      const id = cursor(log.status('a', true))
      expect(() => log.begin('a', true, id, steps)).toThrow('app_screenshot')
      expect(() => log.begin('a', true, undefined, steps)).toThrow('app_screenshot')
      log.observed('a', true)
      expect(log.begin('a', true, id, steps)?.total).toBe(1)
    }
  })
  it('distingue una escritura incierta y el primer paso no intentado', () => {
    const log = new BatchJournal()
    const batch = log.begin('a', false, undefined, [...steps, {}, {}])!
    batch.lastInput = batch.returned = batch.uncertainWrite = 1
    batch.attempted = 2
    const text = log.status('a', false)
    expect(text).toContain('Escritura sin comprobar en el paso 1')
    expect(text).toContain('Paso 2 sin resultado seguro')
    expect(text).toContain('sin intentar desde el paso 3')
    expect(text).not.toContain('secreto')
  })
})
