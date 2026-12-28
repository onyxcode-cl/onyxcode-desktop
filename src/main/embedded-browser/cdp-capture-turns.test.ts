/**
 * Capturas que vencen, fallan, llegan tarde o coinciden en la misma pestaña (F8-B608). El doble imita lo medido en Electron: al contestar
 * una captura, Chromium quita la emulación puesta con `enableDeviceEmulation`, también si contesta tarde.
 */
import type { WebContents } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CdpSession } from './api'
import { cdpSessionFor, detachCdp } from './cdp'
import { computeEmulation, type ViewportEmulation } from './viewport'

const SHOT = 'Page.captureScreenshot'
const SET = 'Emulation.setDeviceMetricsOverride'
const CLEAR = 'Emulation.clearDeviceMetricsOverride'
const DESKTOP = computeEmulation('desktop', 640, 400)

interface Shot {
  n: number
  ok(): void
  fail(): void
}

function page(emulation: ViewportEmulation | null = DESKTOP) {
  const p = {
    emulation,
    /** Emulación de Electron (la de siempre) y la de CDP (solo mientras dura una captura). */
    electron: true,
    cdp: false,
    shots: [] as Shot[],
    /** Capturas en marcha a las que otra les quitó o cambió las dimensiones. */
    disturbed: [] as number[],
    running: new Set<number>(),
    hang: new Set<string>(),
    dead: false,
    detach: (() => undefined) as () => void,
    once: new Map<string, () => void>()
  }
  const touch = (): void => void p.disturbed.push(...p.running)
  const debug = {
    isAttached: () => true,
    attach: () => undefined,
    detach: () => p.detach(),
    removeListener: () => undefined,
    on: (event: string, fn: (e: unknown, reason: string) => void) => {
      if (event === 'detach') p.detach = () => fn({}, 'prueba')
    },
    sendCommand: (method: string) => {
      if (p.dead) throw new Error('destruida')
      if (p.hang.has(method)) return new Promise(() => undefined)
      if (method === SET || method === CLEAR) {
        touch()
        p.cdp = method === SET
      }
      if (method !== SHOT) return Promise.resolve({})
      return new Promise((resolve, reject) => {
        const n = p.shots.length + 1
        const end = (fn: () => void) => () => {
          p.running.delete(n)
          if (p.emulation) p.electron = false
          fn()
        }
        p.running.add(n)
        p.shots.push({ n, ok: end(() => resolve({ data: `foto ${n}` })), fail: end(() => reject(new Error('falló'))) })
      })
    }
  }
  const wc = {
    isDestroyed: () => p.dead,
    once: (e: string, fn: () => void) => p.once.set(e, fn),
    debugger: debug
  } as unknown as WebContents
  const restore = vi.fn(() => {
    touch()
    p.electron = true
  })
  // Como en `service.ts`: cada herramienta pide su propia sesión sobre el mismo `WebContents`.
  const session = (): CdpSession => cdpSessionFor(wc, { viewport: { current: () => p.emulation, restore } })
  const shot = (ms = 100): Promise<string> =>
    session()
      .send<{ data: string }>(SHOT, {}, ms)
      .then(
        (r) => r.data,
        (e: Error) => e.message
      )
  return Object.assign(p, { wc, restore, session, shot })
}
const tick = (ms = 1): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
const settled = { electron: true, cdp: false }

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('una captura', () => {
  it.each(['ok', 'fail'] as const)('termina (%s) con las dimensiones puestas', async (how) => {
    const p = page()
    const r = p.shot()
    await tick()
    expect(p.cdp).toBe(true)
    p.shots[0][how]()
    expect(await r).toBe(how === 'ok' ? 'foto 1' : 'falló')
    expect(p).toMatchObject(settled)
  })

  it('si vence, las dimensiones vuelven en ese momento, y otra vez si Chromium contesta tarde', async () => {
    const p = page()
    const r = p.shot()
    await tick(100)
    expect(await r).toMatch(/tiempo agotado/)
    expect(p).toMatchObject(settled)
    p.shots[0].ok()
    expect(p.electron).toBe(false)
    await tick()
    expect(p).toMatchObject(settled)
  })

  it('si vence antes de poner las dimensiones, no llega a capturar', async () => {
    const p = page()
    p.hang.add(SET)
    const r = p.shot()
    await tick(101)
    expect(await r).toMatch(/tiempo agotado/)
    expect(p.shots).toHaveLength(0)
    expect(p).toMatchObject(settled)
  })

  it('si limpiar se cuelga, las dimensiones vuelven igual cuando vence esa orden', async () => {
    const p = page()
    p.hang.add(CLEAR)
    const r = p.shot()
    await tick()
    p.shots[0].ok()
    await tick(100)
    expect(await r).toMatch(/tiempo agotado/)
    await tick(100)
    expect(p.electron).toBe(true)
  })
})

describe('dos capturas de la misma pestaña', () => {
  it.each(['ok', 'fail'] as const)('la segunda espera a que la primera acabe (%s) y limpie', async (how) => {
    const p = page()
    const [a, b] = [p.shot(), p.shot()]
    await tick()
    expect(p.shots).toHaveLength(1)
    p.shots[0][how]()
    await a
    await tick()
    expect(p.shots).toHaveLength(2)
    expect(p.cdp).toBe(true)
    p.shots[1].ok()
    expect(await b).toBe('foto 2')
    expect(p.disturbed).toEqual([])
    expect(p).toMatchObject(settled)
  })

  it('el plazo cuenta desde que se pide: la que vence esperando no captura después', async () => {
    const p = page()
    const [a, b, c] = [p.shot(300), p.shot(100), p.shot(300)]
    await tick(100)
    expect(await b).toMatch(/tiempo agotado/)
    p.shots[0].ok()
    expect(await a).toBe('foto 1')
    await tick()
    p.shots[1].ok()
    expect(await c).toBe('foto 2')
    expect(p.shots).toHaveLength(2)
    expect(p.disturbed).toEqual([])
    expect(p).toMatchObject(settled)
  })

  it('mientras una vencida no contesta, la nueva se rechaza al momento; cuando contesta, se puede volver a capturar', async () => {
    const p = page()
    const a = p.shot()
    await tick(100)
    await a
    expect(await p.shot()).toMatch(/captura anterior/)
    expect(p.shots).toHaveLength(1)
    p.shots[0].fail()
    await tick()
    const c = p.shot()
    await tick()
    p.shots[1].ok()
    expect(await c).toBe('foto 2')
    // A la vencida sí se le quitan: su foto ya se descartó.
    expect(p.disturbed).not.toContain(2)
    expect(p).toMatchObject(settled)
  })

  it.each([
    ['ya esperaba y la vencida contesta a tiempo', true],
    ['ya esperaba y la vencida no contesta', false]
  ])('la segunda %s', async (_n, answers) => {
    const p = page()
    const a = p.shot(100)
    await tick(50)
    const b = p.shot(100)
    await tick(50)
    await a
    if (answers) p.shots[0].ok()
    await tick()
    if (answers) p.shots[1].ok()
    await tick(50)
    expect(await b).toMatch(answers ? /foto 2/ : /tiempo agotado/)
    expect(p.shots).toHaveLength(answers ? 2 : 1)
    expect(p).toMatchObject(settled)
  })

  it('sin emulación siguen a la vez, como siempre', async () => {
    const p = page(null)
    const [a, b] = [p.shot(), p.shot()]
    await tick()
    expect(p.shots).toHaveLength(2)
    p.shots[1].ok()
    p.shots[0].ok()
    expect(await Promise.all([a, b])).toEqual(['foto 1', 'foto 2'])
    expect(p.restore).not.toHaveBeenCalled()
  })
})

describe('sin bloqueos', () => {
  it('una pestaña atascada no frena a otra', async () => {
    const [p, q] = [page(), page()]
    const a = p.shot()
    await tick(100)
    await a
    const b = q.shot()
    await tick()
    q.shots[0].ok()
    expect(await b).toBe('foto 1')
    expect(q).toMatchObject(settled)
    expect(q.restore).toHaveBeenCalledTimes(1)
  })

  it('las demás órdenes de esa pestaña no esperan a la captura', async () => {
    const p = page()
    void p.shot()
    await tick()
    await expect(p.session().send('DOM.getDocument')).resolves.toEqual({})
  })

  it.each([
    ['se desconecta CDP', (p: ReturnType<typeof page>) => p.detach()],
    ['se cierra la sesión', (p: ReturnType<typeof page>) => detachCdp(p.wc)],
    ['se cae la página', (p: ReturnType<typeof page>) => p.once.get('render-process-gone')!()]
  ])('si %s, la vencida no impide capturar, y su respuesta tardía no toca a la nueva', async (_n, breaks) => {
    const p = page()
    const a = p.shot()
    await tick(100)
    await a
    breaks(p)
    const b = p.shot()
    await tick()
    expect(p.shots).toHaveLength(2)
    p.disturbed.length = 0
    p.shots[0].fail()
    await tick()
    expect(p.disturbed).toEqual([])
    p.shots[1].ok()
    expect(await b).toBe('foto 2')
    expect(p).toMatchObject(settled)
  })

  it('al cerrar la pestaña, ni la que estaba en marcha ni la que esperaba quedan pendientes', async () => {
    const p = page()
    const [a, b] = [p.shot(), p.shot()]
    await tick()
    p.dead = true
    p.shots[0].fail()
    p.once.get('destroyed')!()
    expect(await a).toBe('falló')
    expect(await b).not.toMatch(/foto|agotado/)
    expect(p.shots).toHaveLength(1)
  })
})
