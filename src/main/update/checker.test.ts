import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CHECK_INTERVAL_MS, type UpdateState } from '@shared/update-check'
import { IDLE_INSTALL } from '@shared/update-install'
import { UpdateChecker, type UpdateCheckerDeps } from './checker'

const T0 = 1_800_000_000_000
const CONFIG = { configured: true, repo: 'o/r', apiBase: 'https://api.github.com', startDelayMs: 8000 }

function release(tag: string, extra: Record<string, unknown> = {}): Response {
  return new Response(
    JSON.stringify({
      tag_name: tag,
      html_url: `https://github.com/o/r/releases/tag/${tag}`,
      draft: false,
      prerelease: false,
      ...extra
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  )
}

let dir: string
let clock: number
let enabled: boolean
let states: UpdateState[]
let timers: Array<{ fn: () => void; ms: number }>
let intervals: Array<{ fn: () => void; ms: number; cleared: boolean }>
let fetchMock: ReturnType<typeof vi.fn>

function make(over: Partial<UpdateCheckerDeps> = {}): UpdateChecker {
  return new UpdateChecker({
    fetch: fetchMock as unknown as UpdateCheckerDeps['fetch'],
    now: () => clock,
    setTimeout: (fn, ms) => timers.push({ fn, ms }),
    setInterval: (fn, ms) => {
      const h = { fn, ms, cleared: false }
      intervals.push(h)
      return h
    },
    clearInterval: (h) => {
      ;(h as { cleared: boolean }).cleared = true
    },
    currentVersion: '1.0.0',
    config: CONFIG,
    isEnabled: () => enabled,
    stateFile: join(dir, 'update-check.json'),
    onState: (s) => states.push(s),
    ...over
  })
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'upd-'))
  clock = T0
  enabled = true
  states = []
  timers = []
  intervals = []
  fetchMock = vi.fn(async () => release('v1.1.0'))
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

describe('UpdateChecker: instalador', () => {
  it('sin instalador: installable=false e install inactivo', async () => {
    const c = make()
    await c.check(false)
    expect(c.getState()).toMatchObject({ installable: false, install: IDLE_INSTALL })
    expect(c.latestTag()).toBe('v1.1.0')
  })
  it('con instalador: refleja installable y el estado de la descarga; latestTag es null si no hay versión nueva', async () => {
    let ok = true
    const install = { ...IDLE_INSTALL, phase: 'downloading' as const, version: '1.1.0', received: 1, total: 4 }
    const c = make({ installer: { installable: () => ok, install: () => install } })
    expect(c.latestTag()).toBeNull()
    await c.check(false)
    expect(c.getState()).toMatchObject({ installable: true, install })
    ok = false
    expect(c.getState().installable).toBe(false)
    fetchMock.mockResolvedValueOnce(release('v1.0.0'))
    await c.check(true)
    expect(c.latestTag()).toBeNull()
  })
})

describe('UpdateChecker', () => {
  it('sin configurar: 0 llamadas y start no programa nada', async () => {
    const c = make({ config: { ...CONFIG, configured: false } })
    c.start()
    expect(timers).toHaveLength(0)
    const s = await c.check(true)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(s).toMatchObject({ configured: false, available: false })
  })

  it('start programa la comprobación tras startDelayMs', async () => {
    const c = make()
    c.start()
    expect(timers).toEqual([{ fn: expect.any(Function), ms: 8000 }])
    timers[0].fn()
    await vi.waitFor(() => expect(c.getState().available).toBe(true))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('revisión periódica: cada 30 min llama a check(false) y respeta el intervalo de 6 h', async () => {
    const c = make()
    c.start()
    expect(intervals).toHaveLength(1)
    expect(intervals[0].ms).toBe(30 * 60 * 1000)
    intervals[0].fn()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(c.getState().checking).toBe(false))
    clock += 30 * 60 * 1000
    intervals[0].fn()
    await Promise.resolve()
    expect(fetchMock).toHaveBeenCalledTimes(1) // aún no pasaron 6 h
    clock += CHECK_INTERVAL_MS
    intervals[0].fn()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  })

  it('start dos veces no acumula temporizadores y stop lo detiene', () => {
    const c = make()
    c.start()
    c.start()
    expect(intervals).toHaveLength(1)
    expect(timers).toHaveLength(1)
    c.stop()
    expect(intervals[0].cleared).toBe(true)
    c.stop() // idempotente
    c.start()
    expect(intervals).toHaveLength(2)
  })

  it('sin configurar: start no crea el temporizador recurrente', () => {
    make({ config: { ...CONFIG, configured: false } }).start()
    expect(intervals).toHaveLength(0)
  })

  it('el temporizador recurrente respeta retryAfter y el ajuste apagado', async () => {
    const c = make()
    c.start()
    enabled = false
    intervals[0].fn()
    await Promise.resolve()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('ajuste apagado: 0 llamadas', async () => {
    enabled = false
    const s = await make().check(true)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(s).toMatchObject({ enabled: false, available: false })
  })

  it('versión nueva: disponible con URL y lastCheck', async () => {
    const s = await make().check(false)
    expect(s).toMatchObject({
      available: true,
      current: '1.0.0',
      latest: { version: '1.1.0', url: 'https://github.com/o/r/releases/tag/v1.1.0' },
      lastCheck: T0,
      checking: false
    })
    expect(states.at(-1)?.checking).toBe(false)
  })

  it('misma versión o prerelease: sin aviso pero con lastCheck', async () => {
    fetchMock.mockResolvedValueOnce(release('v1.0.0'))
    expect(await make().check(false)).toMatchObject({ available: false, latest: null, lastCheck: T0 })
    clock += CHECK_INTERVAL_MS
    fetchMock.mockResolvedValueOnce(release('v2.0.0', { prerelease: true }))
    const c = make()
    expect(await c.check(false)).toMatchObject({ available: false, latest: null })
  })

  it('menos de 24 h: 0 llamadas; pasadas 24 h, vuelve a consultar', async () => {
    await make().check(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    clock += CHECK_INTERVAL_MS - 1
    await make().check(false) // nueva instancia = reinicio de la app
    expect(fetchMock).toHaveBeenCalledTimes(1)
    clock += 1
    await make().check(false)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('manual ignora las 24 h', async () => {
    const c = make()
    await c.check(false)
    clock += 1000
    await c.check(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('cabeceras y opciones exactas, sin Authorization ni Cookie', async () => {
    await make().check(false)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api.github.com/repos/o/r/releases/latest')
    expect(init.headers).toEqual({
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'Lazunox/1.0.0'
    })
    const names = Object.keys(init.headers as object).map((k) => k.toLowerCase())
    expect(names).not.toContain('authorization')
    expect(names).not.toContain('cookie')
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', credentials: 'omit' })
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('429 con retry-after: espera incluso en manual y se persiste', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 429, headers: { 'retry-after': '7200' } }))
    const c = make()
    const s = await c.check(false)
    expect(s).toMatchObject({ available: false, lastCheck: null })
    expect(JSON.parse(readFileSync(join(dir, 'update-check.json'), 'utf8')).retryAfter).toBe(T0 + 7_200_000)
    clock += 3_600_000
    await c.check(true)
    await make().check(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    clock += 3_600_000
    await c.check(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('403 sin cabeceras: 1 h', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 403 }))
    await make().check(false)
    expect(JSON.parse(readFileSync(join(dir, 'update-check.json'), 'utf8')).retryAfter).toBe(T0 + 3_600_000)
  })

  it('404: lastCheck sin aviso', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 404 }))
    expect(await make().check(false)).toMatchObject({ available: false, lastCheck: T0 })
  })

  it('500, red y JSON inválido: retryAfter = ahora + 1 h, sin lastCheck, sin console.error', async () => {
    const err = vi.spyOn(console, 'error')
    for (const r of [
      () => Promise.resolve(new Response('', { status: 500 })),
      () => Promise.reject(new TypeError('fetch failed')),
      () => Promise.resolve(new Response('no json', { status: 200 })),
      () => Promise.resolve(new Response('{"x":1}', { status: 200 }))
    ]) {
      fetchMock.mockImplementationOnce(r)
      const c = make({ stateFile: join(dir, `${Math.random()}.json`) })
      const s = await c.check(false)
      expect(s).toMatchObject({ available: false, lastCheck: null })
    }
    expect(err).not.toHaveBeenCalled()
    fetchMock.mockImplementationOnce(() => Promise.resolve(new Response('', { status: 500 })))
    const c = make()
    await c.check(false)
    expect(JSON.parse(readFileSync(join(dir, 'update-check.json'), 'utf8')).retryAfter).toBe(T0 + 3_600_000)
    await c.check(false)
    expect(fetchMock).toHaveBeenCalledTimes(5) // sin reintento inmediato
  })

  it('rechaza respuestas de más de 256 KB', async () => {
    fetchMock.mockResolvedValueOnce(release('v9.0.0', { body: 'x'.repeat(300 * 1024) }))
    expect(await make().check(false)).toMatchObject({ available: false, latest: null, lastCheck: null })
  })

  it('html_url maliciosa: usa la URL de reserva de github.com', async () => {
    fetchMock.mockResolvedValueOnce(release('v1.1.0', { html_url: 'https://evil.example/x' }))
    const s = await make().check(false)
    expect(s.latest?.url).toBe('https://github.com/o/r/releases/tag/v1.1.0')
  })

  it('reutiliza la comprobación en curso', async () => {
    let resolve!: (r: Response) => void
    fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => (resolve = r)))
    const c = make()
    const a = c.check(false)
    const b = c.check(true)
    expect(a).toBe(b)
    expect(c.getState().checking).toBe(true)
    resolve(release('v1.1.0'))
    await a
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('ajuste apagado durante la petición: el resultado se descarta', async () => {
    let resolve!: (r: Response) => void
    fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => (resolve = r)))
    const c = make()
    const p = c.check(false)
    enabled = false
    resolve(release('v9.0.0'))
    await p
    enabled = true
    expect(c.getState()).toMatchObject({ latest: null, available: false, lastCheck: null })
  })

  it('descartada: available=false; una versión mayor la vuelve a mostrar; persiste al reiniciar', async () => {
    const c = make()
    await c.check(false)
    expect(c.dismiss('1.1.0')).toMatchObject({ available: false, dismissed: '1.1.0' })
    clock += CHECK_INTERVAL_MS
    fetchMock.mockResolvedValueOnce(release('v1.1.0'))
    expect(await c.check(false)).toMatchObject({ available: false, latest: { version: '1.1.0' } })
    clock += CHECK_INTERVAL_MS
    fetchMock.mockResolvedValueOnce(release('v1.2.0'))
    expect(await make().check(false)).toMatchObject({ available: true, latest: { version: '1.2.0' }, dismissed: '1.1.0' })
  })

  it('dismiss ignora versiones ilegibles', () => {
    expect(make().dismiss('basura').dismissed).toBeNull()
  })

  it('tolera JSON corrupto o con tipos raros en el fichero de estado', async () => {
    writeFileSync(join(dir, 'update-check.json'), '{no json')
    expect(make().getState()).toMatchObject({ lastCheck: null, dismissed: null })
    writeFileSync(join(dir, 'update-check.json'), JSON.stringify({ lastCheck: 'x', retryAfter: {}, dismissed: '../../x' }))
    expect(make().getState()).toMatchObject({ lastCheck: null, dismissed: null })
    await make().check(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('UpdateChecker: de 1.9.2 a 2.0.0-rc.1', () => {
  const rc = (prerelease: boolean): Record<string, unknown> => ({
    tag_name: 'v2.0.0-rc.1',
    html_url: 'https://github.com/o/r/releases/tag/v2.0.0-rc.1',
    draft: false,
    prerelease
  })
  const json = (v: unknown): Response => new Response(JSON.stringify(v), { status: 200 })

  // `prerelease: false` = alguien publicó la candidata sin marcarla: la 1.9.2 instalada tampoco la ofrece.
  it.each([true, false])('canal estable: no ofrece la candidata (marcada como prerelease: %s)', async (marcada) => {
    fetchMock.mockImplementation(async () => json(rc(marcada)))
    const c = make({ currentVersion: '1.9.2' })
    expect(await c.check(true)).toMatchObject({ available: false, latest: null, current: '1.9.2' })
    expect(c.latestTag()).toBeNull()
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/releases\/latest$/)
  })

  it('canal beta: la ofrece, y sin él la misma lista no se consulta', async () => {
    fetchMock.mockImplementation(async () => json([rc(true), { ...rc(false), tag_name: 'v1.9.2' }]))
    const c = make({ currentVersion: '1.9.2', channel: () => 'beta' })
    expect(await c.check(false)).toMatchObject({ available: true, latest: { version: '2.0.0-rc.1' } })
  })

  it('desde la candidata: no vuelve a 1.9.2 y sí recibe la 2.0.0 estable', async () => {
    fetchMock.mockImplementation(async () => release('v1.9.2'))
    expect(await make({ currentVersion: '2.0.0-rc.1' }).check(true)).toMatchObject({ available: false, latest: null })
    fetchMock.mockImplementation(async () => release('v2.0.0'))
    const c = make({ currentVersion: '2.0.0-rc.1', stateFile: join(dir, 'rc.json') })
    expect(await c.check(true)).toMatchObject({ available: true, latest: { version: '2.0.0' } })
  })
})

describe('UpdateChecker: versiones que admite el instalador', () => {
  const installer = { installable: () => true, install: () => IDLE_INSTALL }
  const preliminares = [
    ['v2.0.0-rc.3', true],
    ['v2.0.0-rc.3', false],
    ['v2.0.0', true]
  ] as const
  it.each(preliminares)('desde RC2, /latest descarta %s con prerelease=%s', async (tag, prerelease) => {
    fetchMock.mockResolvedValueOnce(release(tag, { prerelease }))
    const c = make({ currentVersion: '2.0.0-rc.2', installer })
    expect(await c.check(true)).toMatchObject({ available: false, latest: null })
    expect(c.latestTag()).toBeNull()
  })
  it.each(preliminares)('beta ofrece solo descarga manual para %s con prerelease=%s', async (tag, prerelease) => {
    fetchMock.mockResolvedValueOnce(Response.json([{ tag_name: tag, prerelease }]))
    const c = make({ currentVersion: '1.9.2', channel: () => 'beta', installer })
    expect(await c.check(true)).toMatchObject({ available: true, installable: false, latest: { version: tag.slice(1) } })
    expect(c.latestTag()).toBe(tag)
    fetchMock.mockResolvedValueOnce(Response.json([{ tag_name: 'v2.0.0', prerelease: false }]))
    expect(await c.check(true)).toMatchObject({ available: true, installable: true, latest: { version: '2.0.0' } })
  })
  it('al volver al canal estable oculta la beta anterior aunque falle la conexión', async () => {
    let beta = true
    const c = make({ currentVersion: '1.9.2', channel: () => (beta ? 'beta' : 'stable'), installer })
    fetchMock.mockResolvedValueOnce(Response.json([{ tag_name: 'v2.0.0-rc.3', prerelease: true }]))
    expect((await c.check(true)).available).toBe(true)
    beta = false
    expect(c.getState()).toMatchObject({ available: false, latest: null })
    fetchMock.mockRejectedValueOnce(new Error('sin red'))
    expect(await c.check(true)).toMatchObject({ available: false, latest: null })
    expect(c.latestTag()).toBeNull()
  })
  it.each(['1.9.2', '2.0.0-rc.3'])('el canal estable ofrece instalar 2.0.0 desde %s', async (currentVersion) => {
    fetchMock.mockResolvedValueOnce(release('v2.0.0'))
    const c = make({ currentVersion, installer })
    expect(await c.check(true)).toMatchObject({ available: true, installable: true, latest: { version: '2.0.0' } })
  })
})

describe('UpdateChecker: canal beta', () => {
  const list = (...tags: string[]): Response =>
    new Response(
      JSON.stringify(
        tags.map((t) => ({
          tag_name: t,
          html_url: `https://github.com/o/r/releases/tag/${t}`,
          draft: false,
          prerelease: t.includes('-')
        }))
      ),
      {
        status: 200
      }
    )
  it('estable (por defecto): pide /releases/latest', async () => {
    const c = make()
    await c.check(false)
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/releases\/latest$/)
  })
  it('beta: pide /releases?per_page=10 y ofrece la prerelease mayor', async () => {
    fetchMock.mockImplementation(async () => list('v1.1.0', 'v1.2.0-beta.1'))
    const c = make({ channel: () => 'beta' })
    await c.check(false)
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/releases\?per_page=10$/)
    expect(c.getState().latest?.version).toBe('1.2.0-beta.1')
    expect(c.latestTag()).toBe('v1.2.0-beta.1')
  })
  it('beta: sin nada mayor no hay aviso; una respuesta que no es lista cuenta como inválida', async () => {
    fetchMock.mockImplementation(async () => list('v0.9.0'))
    const c = make({ channel: () => 'beta' })
    await c.check(false)
    expect(c.getState().latest).toBeNull()
    fetchMock.mockImplementation(async () => release('v2.0.0'))
    const c2 = make({ channel: () => 'beta', stateFile: join(dir, 'otro.json') })
    await c2.check(false)
    expect(c2.getState().latest).toBeNull()
  })
})
