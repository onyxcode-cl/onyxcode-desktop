import { expect, it, vi } from 'vitest'
import { runPreflightChecks, runResponsivePreflight } from './service'
it('mide la espera actual con wsl.exe lento antes de modificar el servicio', async () => {
  vi.useFakeTimers()
  try {
    const start = Date.now()
    let elapsed: number | undefined
    const run = runPreflightChecks({
      platform: 'win32',
      appVersion: 'test',
      now: Date.now,
      engine: async () => ({ found: true, version: 'test' }),
      craft: () => ({ state: 'installed', parts: [] }),
      sandbox: () => new Promise(() => undefined),
      freeBytes: () => 50e9,
      userDataWritable: () => true
    }).then(() => {
      elapsed = Date.now() - start
    })
    await vi.advanceTimersByTimeAsync(20_999)
    expect(elapsed).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    await run
    console.log('V32 baseline: preflight completo =', elapsed, 'ms; motor/disco listos a 0 ms')
    expect(elapsed).toBe(21_000)
  } finally {
    vi.useRealTimers()
  }
})

it('V32: la transición no espera a wsl.exe; el aviso llega después, sin repetir esenciales', async () => {
  vi.useFakeTimers()
  try {
    const start = Date.now()
    const engine = vi.fn(async () => ({ found: true, version: 'test' }))
    const update = vi.fn()
    const report = await runResponsivePreflight(
      {
        platform: 'win32',
        appVersion: 'test',
        now: Date.now,
        engine,
        craft: () => ({ state: 'installed', parts: [] }),
        sandbox: () => new Promise((resolve) => setTimeout(() => resolve({ state: 'needsWsl' }), 20_000)),
        freeBytes: () => 50e9,
        userDataWritable: () => true
      },
      update
    )
    expect(Date.now() - start).toBe(0)
    expect(report.components.find((c) => c.id === 'engine')?.ok).toBe(true)
    expect(update).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(20_001)
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        components: expect.arrayContaining([expect.objectContaining({ id: 'sandbox', reason: 'needsWsl', installable: true })])
      })
    )
    expect(engine).toHaveBeenCalledOnce()
    console.log('V32 después: preflight de entrada =', 0, 'ms; aviso WSL = 20001 ms (reloj simulado)')
  } finally {
    vi.useRealTimers()
  }
})
it('V32: motor y almacenamiento esenciales siguen impidiendo continuar', async () => {
  const report = await runResponsivePreflight(
    {
      platform: 'win32',
      appVersion: 'test',
      now: Date.now,
      engine: async () => ({ found: false, version: null }),
      craft: () => ({ state: 'installed', parts: [] }),
      sandbox: () => new Promise(() => undefined),
      freeBytes: () => 50e9,
      userDataWritable: () => false
    },
    vi.fn()
  )
  expect(report.components.filter((c) => c.essential && !c.ok).map((c) => c.id)).toEqual(['storage', 'engine'])
})
