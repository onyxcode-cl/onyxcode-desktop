import { describe, expect, it, vi } from 'vitest'
import type { PreflightId, Runtime } from '@shared/preflight'
import { runInstall, type InstallApi } from './preflight-run'
import { failureKey, hintKey, sizeParts } from './preflight-view'
import { en } from '@shared/i18n/en'
import { es } from '@shared/i18n/es'

function harness(over: Partial<InstallApi> = {}) {
  const log: string[] = []
  const runtime: Array<[PreflightId, Runtime | null]> = []
  const details: Record<string, string> = {}
  const api: InstallApi = {
    craftInstall: vi.fn(async () => (log.push('craft'), { ok: true })),
    craftProgress: vi.fn(async () => 42),
    runtimesInstall: vi.fn(async () => (log.push('runtimes'), { ok: true })),
    runtimesProgress: vi.fn(async () => 55),
    trustInstall: vi.fn(async () => (log.push('trust'), { ok: true })),
    sandboxSetup: vi.fn(async () => log.push('sandbox')),
    sandboxStatus: vi.fn(async () => ({ state: 'ready', setup: null })),
    fail: vi.fn(async (id, code) => ({ detail: `detalle ${id} ${code}` })),
    sleep: async () => undefined,
    alive: () => true,
    ...over
  }
  const ev = {
    onRuntime: (id: PreflightId, rt: Runtime | null) => void runtime.push([id, rt]),
    onDetail: (id: PreflightId, d: string) => void (details[id] = d)
  }
  return { api, ev, log, runtime, details }
}

describe('Node.js y uv en la preparación', () => {
  it('se instalan entre ArtCraft y el entorno aislado, en el orden del plan', async () => {
    const h = harness()
    const out = await runInstall(['craft', 'runtimes', 'sandbox'], h.api, h.ev)
    expect(h.log).toEqual(['craft', 'runtimes', 'sandbox'])
    expect(out.map((o) => o.ok)).toEqual([true, true, true])
    expect(h.runtime).toContainEqual(['runtimes', null])
  })
  it('un fallo de la descarga NO bloquea el resto: queda el motivo real y sigue con el entorno aislado', async () => {
    const h = harness({ runtimesInstall: async () => ({ ok: false, error: 'hash', message: 'x' }) })
    const out = await runInstall(['runtimes', 'sandbox'], h.api, h.ev)
    expect(out[0]).toEqual({ id: 'runtimes', ok: false, code: 'hash', message: 'x' })
    expect(out[1]).toEqual({ id: 'sandbox', ok: true })
    expect(h.runtime).toContainEqual(['runtimes', { state: 'failed', error: 'hash' }])
    expect(h.api.fail).toHaveBeenCalledWith('runtimes', 'hash', 'x')
  })
  it('si el IPC ni responde, el motivo es «download» (nunca un fallo mudo) y se puede reintentar', async () => {
    const h = harness({ runtimesInstall: async () => undefined })
    const out = await runInstall(['runtimes'], h.api, h.ev)
    expect(out[0]).toMatchObject({ id: 'runtimes', ok: false, code: 'download' })
    expect(es[failureKey('runtimes', 'download')]).toBeTruthy()
    expect(en[failureKey('runtimes', 'download')]).toBeTruthy()
  })
  it('informa el porcentaje real de la descarga', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let ticks = 0
    const h = harness({
      runtimesInstall: async () => (await gate, { ok: true }),
      runtimesProgress: async () => (ticks++ === 1 ? (release(), 90) : 10),
      sleep: () => new Promise((r) => setTimeout(r, 0))
    })
    await runInstall(['runtimes'], h.api, h.ev)
    const pcts = h.runtime.filter(([, rt]) => rt?.state === 'downloading' && rt.pct !== undefined).map(([, rt]) => rt?.pct)
    expect(pcts).toContain(10)
    expect(pcts).toContain(90)
  })
})

describe('instalación en orden con progreso', () => {
  it('instala ArtCraft y luego el entorno aislado, y limpia el estado de cada uno al terminar', async () => {
    const h = harness()
    const out = await runInstall(['craft', 'sandbox'], h.api, h.ev)
    expect(h.log).toEqual(['craft', 'sandbox'])
    expect(out).toEqual([
      { id: 'craft', ok: true },
      { id: 'sandbox', ok: true }
    ])
    expect(h.runtime.at(-1)).toEqual(['sandbox', null])
    expect(h.runtime).toContainEqual(['craft', null])
    expect(h.api.fail).not.toHaveBeenCalled()
  })
  it('informa el porcentaje real de la descarga de ArtCraft', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let ticks = 0
    const h = harness({
      craftInstall: async () => (await gate, { ok: true }),
      craftProgress: async () => (ticks++ === 1 ? (release(), 80) : 30),
      sleep: () => new Promise((r) => setTimeout(r, 0))
    })
    await runInstall(['craft'], h.api, h.ev)
    const pcts = h.runtime.filter(([, rt]) => rt?.state === 'downloading' && rt.pct !== undefined).map(([, rt]) => rt?.pct)
    expect(pcts).toContain(30)
    expect(pcts).toContain(80)
  })
  it('un fallo de ArtCraft deja el motivo real, lo anota y sigue con el siguiente', async () => {
    const h = harness({ craftInstall: async () => ({ ok: false, error: 'disk', message: 'Espacio insuficiente' }) })
    const out = await runInstall(['craft', 'sandbox'], h.api, h.ev)
    expect(out[0]).toEqual({ id: 'craft', ok: false, code: 'disk', message: 'Espacio insuficiente' })
    expect(h.runtime).toContainEqual(['craft', { state: 'failed', error: 'disk' }])
    expect(h.api.fail).toHaveBeenCalledWith('craft', 'disk', 'Espacio insuficiente')
    expect(h.details.craft).toBe('detalle craft disk')
    expect(out[1]).toEqual({ id: 'sandbox', ok: true })
  })
  it('si el IPC ni responde se informa «download», nunca un fallo sin motivo', async () => {
    const h = harness({ craftInstall: async () => undefined })
    const [r] = await runInstall(['craft'], h.api, h.ev)
    expect(r).toMatchObject({ ok: false, code: 'download' })
  })
  it('entorno aislado: espera a que termine la instalación en main y toma el código de su fallo', async () => {
    const states = [
      { state: 'needsSetup', setup: { running: true, pct: 10 } },
      { state: 'needsSetup', setup: { running: true, pct: 60 } },
      { state: 'needsSetup', setup: { running: false, pct: 0, error: 'no-space' } }
    ]
    const h = harness({ sandboxStatus: async () => states.shift() ?? { state: 'needsSetup', setup: null } })
    const [r] = await runInstall(['sandbox'], h.api, h.ev)
    expect(r).toEqual({ id: 'sandbox', ok: false, code: 'no-space', message: undefined })
    expect(h.runtime).toContainEqual(['sandbox', { state: 'downloading', pct: 60 }])
    expect(h.api.fail).toHaveBeenCalledWith('sandbox', 'no-space', undefined)
  })
  it('entorno aislado que termina listo', async () => {
    const states = [
      { state: 'needsSetup', setup: { running: true, pct: 90 } },
      { state: 'ready', setup: null }
    ]
    const h = harness({ sandboxStatus: async () => states.shift() ?? { state: 'ready', setup: null } })
    expect((await runInstall(['sandbox'], h.api, h.ev))[0]).toEqual({ id: 'sandbox', ok: true })
  })
  it('si la pantalla se cierra no sigue instalando', async () => {
    let alive = true
    const h = harness({ craftInstall: async () => ((alive = false), { ok: true }), alive: () => alive })
    const out = await runInstall(['craft', 'sandbox'], h.api, h.ev)
    expect(out).toHaveLength(1)
  })
})

describe('textos de la pantalla', () => {
  it('cada fallo tiene un motivo legible, para ArtCraft y para el entorno aislado', () => {
    expect(failureKey('craft', 'disk')).toBe('settings.craft.error.disk')
    expect(failureKey('craft', 'hash')).toBe('settings.craft.error.hash')
    expect(failureKey('craft', undefined)).toBe('settings.craft.error.generic')
    // F8-B198: cada causa tiene su motivo, también para Node.js y uv; ninguna de las otras culpa a la conexión.
    expect(failureKey('craft', 'permission')).toBe('settings.craft.error.permission')
    expect(failureKey('craft', 'offline')).toBe('settings.craft.error.offline')
    expect(failureKey('runtimes', 'permission')).toBe('settings.runtimes.error.permission')
    expect(failureKey('runtimes', 'offline')).toBe('settings.runtimes.error.offline')
    expect(failureKey('runtimes', 'disk')).toBe('settings.runtimes.error.disk')
    expect(failureKey('runtimes', 'cancelled')).toBe('settings.runtimes.error.cancelled')
    expect(failureKey('sandbox', 'offline')).toBe('tasks.sandbox.error.offline')
    expect(failureKey('sandbox', 'no-space')).toBe('tasks.sandbox.error.no-space')
    expect(failureKey('sandbox', 'rarisimo')).toBe('tasks.sandbox.error.generic')
    expect(failureKey('engine', 'x')).toBe('preflight.error.engine')
  })
  it('hint por componente y motivo, y genérico para lo desconocido; nada si está listo', () => {
    const c = (o: object) => ({ id: 'craft' as const, essential: true, ok: false, installable: true, ...o })
    expect(hintKey(c({ reason: 'incomplete' }))).toBe('preflight.hint.craft.incomplete')
    expect(hintKey(c({ id: 'perms', essential: false, reason: 'restart' }))).toBe('preflight.hint.perms.restart')
    expect(hintKey(c({ id: 'perms', essential: false, reason: 'both-adhoc' }))).toBe('preflight.hint.perms.both-adhoc')
    expect(hintKey(c({ id: 'perms', essential: false, reason: 'accessibility-adhoc' }))).toBe('preflight.hint.perms.accessibility-adhoc')
    expect(hintKey(c({ id: 'sandbox', reason: 'needsWsl' }))).toBe('tasks.sandbox.needsWsl.body')
    expect(hintKey(c({ id: 'helper', essential: false, reason: 'x' }))).toBe('preflight.hint.generic.optional')
    expect(hintKey(c({ ok: true }))).toBeNull()
  })
  it('tamaños: MB por debajo de 1 GB y GB con un decimal por encima', () => {
    expect(sizeParts(300e6)).toEqual({ key: 'preflight.size.mb', n: '300' })
    expect(sizeParts(2.3e9, 'en-US')).toEqual({ key: 'preflight.size.gb', n: '2.3' })
    expect(sizeParts(2.3e9, 'es')).toEqual({ key: 'preflight.size.gb', n: '2,3' })
    expect(sizeParts(10)).toEqual({ key: 'preflight.size.mb', n: '1' })
  })
  it('todas las claves de la pantalla existen en español e inglés', () => {
    const keys = Object.keys(es).filter((k) => k.startsWith('preflight.') || k.startsWith('settings.diag.components.'))
    expect(keys.length).toBeGreaterThan(40)
    for (const k of keys) expect(en, k).toHaveProperty([k])
  })
})

describe('instalar solo lo marcado y reintentar por componente (F8-B197)', () => {
  it('instala únicamente los ids que recibe: lo desmarcado ni se toca', async () => {
    const h = harness()
    const out = await runInstall(['runtimes'], h.api, h.ev)
    expect(h.log).toEqual(['runtimes'])
    expect(out.map((o) => o.id)).toEqual(['runtimes'])
    expect(h.api.craftInstall).not.toHaveBeenCalled()
    expect(h.api.sandboxSetup).not.toHaveBeenCalled()
  })
  it('reintentar un componente fallido no vuelve a instalar los que ya salieron bien', async () => {
    const h = harness({ craftInstall: vi.fn(async () => ({ ok: false, error: 'download' })) })
    const first = await runInstall(['craft', 'runtimes'], h.api, h.ev)
    expect(first.map((o) => o.ok)).toEqual([false, true])
    const retry = harness()
    const second = await runInstall(['craft'], retry.api, retry.ev)
    expect(second).toEqual([{ id: 'craft', ok: true }])
    expect(retry.api.runtimesInstall).not.toHaveBeenCalled()
  })
  it('una lista vacía no instala nada', async () => {
    const h = harness()
    expect(await runInstall([], h.api, h.ev)).toEqual([])
    expect(h.runtime).toEqual([])
  })
})

describe('«Confiar en la firma» en la preparación', () => {
  it('se instala al final y no descarga nada', async () => {
    const h = harness()
    const out = await runInstall(['craft', 'trust'], h.api, h.ev)
    expect(h.log).toEqual(['craft', 'trust'])
    expect(out.map((o) => o.ok)).toEqual([true, true])
  })
  it('cancelar el aviso de macOS NO es un fallo: no se anota, la pieza vuelve a «Falta tu clic» y el resto sigue', async () => {
    const cancelled: PreflightId[] = []
    const h = harness({ trustInstall: async () => ({ ok: false, error: 'cancelled' }) })
    const out = await runInstall(['trust', 'craft'], h.api, { ...h.ev, onCancelled: (id) => void cancelled.push(id) })
    expect(cancelled).toEqual(['trust'])
    expect(h.api.fail).not.toHaveBeenCalled()
    expect(h.runtime).not.toContainEqual(['trust', { state: 'failed', error: 'cancelled' }])
    expect(h.runtime.at(-1)).toEqual(['craft', null])
    expect(out.map((o) => o.code)).toEqual(['cancelled', undefined])
  })
  it('si macOS lo rechaza: falla con su motivo, se anota y se puede reintentar', async () => {
    const h = harness({ trustInstall: async () => ({ ok: false, error: 'failed', message: 'x' }) })
    await runInstall(['trust'], h.api, h.ev)
    expect(h.api.fail).toHaveBeenCalledWith('trust', 'failed', 'x')
    expect(h.runtime).toContainEqual(['trust', { state: 'failed', error: 'failed' }])
  })
})

describe('V32: WSL se instala antes de la distro', () => {
  it('permiso aceptado: continúa con la distro; el arranque sigue comprobando su aislamiento', async () => {
    const h = harness({
      sandboxPrerequisite: async () => {
        h.log.push('wsl')
        return { ok: true }
      }
    })
    expect(await runInstall(['sandbox'], h.api, h.ev)).toEqual([{ id: 'sandbox', ok: true }])
    expect(h.log).toEqual(['wsl', 'sandbox'])
  })
  it.each(['wsl-uac', 'wsl-restart', 'wsl-install', 'wsl-hash'] as const)(
    '%s: no inicia distro, conserva mensaje en ambos idiomas y permite reintentar',
    async (error) => {
      const h = harness({ sandboxPrerequisite: async () => ({ ok: false, error }) })
      expect(await runInstall(['sandbox'], h.api, h.ev)).toEqual([{ id: 'sandbox', ok: false, code: error }])
      expect(h.api.sandboxSetup).not.toHaveBeenCalled()
      expect(es[failureKey('sandbox', error)]).toBeTruthy()
      expect(en[failureKey('sandbox', error)]).toBeTruthy()
    }
  )
})
