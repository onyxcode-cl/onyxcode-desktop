// @vitest-environment jsdom
import { vi } from 'vitest'

vi.hoisted(() => vi.unstubAllGlobals())
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { OpencodeClient } from '../../../lib/opencode'

const bus = vi.hoisted(() => ({ change: new Set<() => void>() }))
vi.mock('../../../app/catalog-watch', () => ({
  onCatalogChange: (l: () => void) => (bus.change.add(l), () => bus.change.delete(l))
}))
import { useProviderCatalog } from './providerCatalog'

type View = ReturnType<typeof useProviderCatalog>
const seen: View[] = []
const now = (): View => seen.at(-1)!
const ids = (): string[] | undefined => now().catalog?.all.map((p) => p.id)
function Probe(): null {
  seen.push(useProviderCatalog(client))
  return null
}

const list = vi.fn()
const client = { provider: { list, auth: vi.fn(async () => ({ data: {} })) } } as unknown as OpencodeClient
const answer = (...ids: string[]) => ({ data: { all: ids.map((id) => ({ id, name: id })), connected: [], default: {} } })
const notify = (): void => bus.change.forEach((l) => l())
const wait = (ms: number): Promise<unknown> => act(() => vi.advanceTimersByTimeAsync(ms))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
const open = (): Promise<void> => act(async () => root.render(<Probe />))

beforeEach(() => {
  vi.useFakeTimers()
  list.mockReset().mockResolvedValue(answer('a'))
  seen.length = 0
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => root.unmount())
  expect(bus.change.size).toBe(0)
  vi.useRealTimers()
})

it('un catálogo que llega tarde añade sus servicios sin volver a abrir la pantalla ni mostrar una carga', async () => {
  await open()
  await wait(0)
  expect(ids()).toEqual(['a'])
  seen.length = 0
  list.mockResolvedValue(answer('a', 'nuevo'))
  notify()
  notify()
  await wait(200)
  expect(ids()).toEqual(['a', 'nuevo'])
  expect(list).toHaveBeenCalledTimes(2)
  expect(seen.some((v) => v.loading)).toBe(false)
})

it('si esa consulta falla se conserva la lista, sin error', async () => {
  await open()
  await wait(0)
  list.mockRejectedValue(new Error('sin conexión'))
  notify()
  await wait(200)
  expect(now()).toMatchObject({ error: null, loading: false })
  expect(ids()).toEqual(['a'])
})

it('un aviso con la primera consulta en vuelo gana a la respuesta anterior al cambio', async () => {
  let release = (_: unknown): void => undefined
  list.mockReturnValueOnce(new Promise((ok) => (release = ok))).mockResolvedValue(answer('a', 'nuevo'))
  await open()
  notify()
  await wait(200)
  await act(async () => release(answer('a')))
  expect(ids()).toEqual(['a', 'nuevo'])
  expect(now().loading).toBe(false)
})
