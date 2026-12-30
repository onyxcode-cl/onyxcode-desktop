// @vitest-environment jsdom
import { vi } from 'vitest'

vi.hoisted(() => vi.unstubAllGlobals())
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { OpencodeClient } from '../lib/opencode'
import { useProviders } from '../stores/providers'
import { useServer } from '../stores/server'

const bus = vi.hoisted(() => ({
  event: new Set<(e: { type: string }) => void>(),
  reconnect: new Set<() => void>(),
  file: new Set<() => void>(),
  remote: false
}))
vi.mock('../stores/server', async () => {
  const { create } = await import('zustand')
  return {
    useServer: create(() => ({ client: null })),
    onOpencodeEvent: (l: (e: { type: string }) => void) => (bus.event.add(l), () => bus.event.delete(l)),
    onStreamReconnect: (l: () => void) => (bus.reconnect.add(l), () => bus.reconnect.delete(l))
  }
})
vi.mock('../lib/api', () => ({
  api: { on: (ch: string, l: () => void) => (ch === 'opencode:catalog' && bus.file.add(l), () => bus.file.delete(l)) }
}))
vi.mock('../lib/platform', async (original) => ({ ...(await original<object>()), isRemoteSurface: () => bus.remote }))
import { CATALOG_POLL_MS, watchCatalog } from './catalog-watch'

const answer = (input: number, extra: object = {}) => ({
  data: {
    providers: [{ id: 'p', name: 'P', source: 'api', models: { m: { id: 'm', name: 'M', cost: { input, output: 0, ...extra } } } }],
    default: { p: 'm' }
  }
})
const providersCall = vi.fn()
const client = { config: { providers: providersCall } } as unknown as OpencodeClient
const cost = (): { input: number; stale?: boolean } => useProviders.getState().providers[0]!.models.m!.cost as never
const flush = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0)
let stop = (): void => undefined

beforeEach(async () => {
  vi.useFakeTimers()
  bus.remote = false
  providersCall.mockReset().mockResolvedValue(answer(0))
  useProviders.setState({ providers: [], defaults: {}, loaded: false, loading: false, client: null, error: null })
  useServer.setState({ client })
  await useProviders.getState().load(client)
  providersCall.mockClear()
  stop = watchCatalog()
})
afterEach(() => {
  stop()
  expect(bus.event.size + bus.reconnect.size + bus.file.size).toBe(0)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('la lista de modelos sigue al motor', () => {
  it('un aviso de catálogo nuevo actualiza el precio sin mostrar una carga', async () => {
    const loading: boolean[] = []
    const off = useProviders.subscribe((s) => loading.push(s.loading))
    providersCall.mockResolvedValue(answer(3))
    for (const l of bus.event) l({ type: 'models-dev.refreshed' })
    await flush()
    off()
    expect(cost().input).toBe(3)
    expect(loading).toEqual([false])
  })

  it('otros avisos no la consultan, y una respuesta igual no vuelve a dibujar', async () => {
    const before = useProviders.getState().providers
    for (const l of bus.event) l({ type: 'session.idle' })
    await flush()
    expect(providersCall).not.toHaveBeenCalled()
    for (const l of bus.reconnect) l()
    await flush()
    expect(providersCall).toHaveBeenCalledTimes(1)
    expect(useProviders.getState().providers).toBe(before)
  })

  it('una tarifa que caduca sin aviso se ve en un minuto; en el celular, al volver a la app', async () => {
    providersCall.mockResolvedValue(answer(0, { stale: true }))
    await vi.advanceTimersByTimeAsync(CATALOG_POLL_MS)
    expect(cost().stale).toBe(true)
    stop()
    bus.remote = true
    stop = watchCatalog()
    providersCall.mockClear()
    await vi.advanceTimersByTimeAsync(CATALOG_POLL_MS * 3)
    expect(providersCall).not.toHaveBeenCalled()
    window.dispatchEvent(new Event('focus'))
    window.dispatchEvent(new Event('focus'))
    await flush()
    expect(providersCall).toHaveBeenCalledTimes(1)
  })

  it('recuperar el foco justo antes del sondeo hace una sola consulta y deja la siguiente a un minuto', async () => {
    await vi.advanceTimersByTimeAsync(CATALOG_POLL_MS - 1)
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(1)
    expect(providersCall).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(CATALOG_POLL_MS - 2)
    expect(providersCall).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    window.dispatchEvent(new Event('focus'))
    expect(providersCall).toHaveBeenCalledTimes(2)
  })

  it('oculta no sondea, pero atiende avisos y al volver pronto conserva el plazo desde el último aviso', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(CATALOG_POLL_MS * 3)
    expect(providersCall).not.toHaveBeenCalled()
    for (const l of bus.file) l()
    await flush()
    for (const l of bus.reconnect) l()
    await flush()
    expect(providersCall).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(3000)
    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(CATALOG_POLL_MS - 3001)
    expect(providersCall).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(providersCall).toHaveBeenCalledTimes(3)
    stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('un aviso durante la consulta la repite una vez; un fallo conserva la lista', async () => {
    let release = (_: unknown): void => undefined
    providersCall.mockReturnValueOnce(new Promise((ok) => (release = ok))).mockResolvedValue(answer(5))
    for (let i = 0; i < 4; i++) for (const l of bus.event) l({ type: 'models-dev.refreshed' })
    release(answer(3))
    await flush()
    expect(providersCall).toHaveBeenCalledTimes(2)
    expect(cost().input).toBe(5)
    providersCall.mockRejectedValue(new Error('sin conexión'))
    for (const l of bus.event) l({ type: 'models-dev.refreshed' })
    await flush()
    expect(cost().input).toBe(5)
    expect(useProviders.getState().error).toBeNull()
  })

  it('un aviso durante la primera carga no se pierde: esa lista pudo salir antes del cambio', async () => {
    useProviders.setState({ providers: [], loaded: false, client: null })
    let release = (_: unknown): void => undefined
    providersCall.mockReturnValueOnce(new Promise((ok) => (release = ok))).mockResolvedValue(answer(0))
    const first = useProviders.getState().load(client)
    for (const l of bus.event) l({ type: 'models-dev.refreshed' })
    for (const l of bus.file) l()
    expect(providersCall).toHaveBeenCalledTimes(1)
    release(answer(0, { stale: true }))
    await first
    await flush()
    expect(cost().stale).toBeUndefined()
    expect(providersCall).toHaveBeenCalledTimes(2)
  })

  it('tampoco si esa carga falla, ni durante una recarga pedida a mano', async () => {
    useProviders.setState({ providers: [], loaded: false, client: null })
    let release = (_: unknown): void => undefined
    const held = (): void => void providersCall.mockReturnValueOnce(new Promise((ok) => (release = ok)))
    held()
    void useProviders.getState().load(client)
    for (const l of bus.event) l({ type: 'models-dev.refreshed' })
    release({ error: 'aún no' })
    await flush()
    expect(useProviders.getState()).toMatchObject({ loaded: true, loading: false, error: null })
    held()
    void useProviders.getState().load(client, true)
    providersCall.mockResolvedValue(answer(3))
    for (const l of bus.event) l({ type: 'models-dev.refreshed' })
    release(answer(0))
    await flush()
    expect(cost().input).toBe(3)
  })

  it('sin una lista a la vista ni en camino, el aviso no la pide', async () => {
    useProviders.setState({ providers: [], loaded: false, client: null })
    for (const l of bus.event) l({ type: 'models-dev.refreshed' })
    await flush()
    expect(providersCall).not.toHaveBeenCalled()
  })

  it('un cambio del archivo del catálogo se consulta al momento; el celular no lo escucha', async () => {
    providersCall.mockResolvedValue(answer(3))
    for (const l of bus.file) l()
    await flush()
    expect(cost().input).toBe(3)
    expect(providersCall).toHaveBeenCalledTimes(1)
    stop()
    bus.remote = true
    stop = watchCatalog()
    expect(bus.file.size).toBe(0)
  })

  it('la respuesta de un motor anterior no pisa la del actual', async () => {
    let release = (_: unknown): void => undefined
    providersCall.mockReturnValueOnce(new Promise((ok) => (release = ok)))
    for (const l of bus.event) l({ type: 'models-dev.refreshed' })
    const other = { config: { providers: vi.fn().mockResolvedValue(answer(7)) } } as unknown as OpencodeClient
    await useProviders.getState().load(other)
    release(answer(1))
    await flush()
    expect(cost().input).toBe(7)
  })
})
