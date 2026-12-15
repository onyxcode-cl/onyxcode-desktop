import { expect, it, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { deferredStore } from './deferred-store'

it('comparte una carga y mantiene la suscripción al cambiar de pantalla', async () => {
  const store = createStore(() => ({ id: 'inicial' }))
  const fetch = vi.fn(async () => store)
  const deferred = deferredStore(fetch, (m) => m, { id: '' })
  const changed = vi.fn()
  const off = deferred.whenLoaded((module) => module.subscribe(changed))
  expect(fetch).not.toHaveBeenCalled()
  expect(deferred.current()).toBeUndefined()
  await Promise.all([deferred.load(), deferred.load()])
  expect(fetch).toHaveBeenCalledOnce()
  expect(deferred.current()).toBe(store)
  store.setState({ id: 'segunda' })
  expect(changed).toHaveBeenCalledOnce()
  off()
  store.setState({ id: 'tercera' })
  expect(changed).toHaveBeenCalledOnce()
})

it('permite reintentar la descarga y respeta un desmontaje anterior a su resolución', async () => {
  const store = createStore(() => ({ id: 'inicial' }))
  const fetch = vi.fn(async () => store).mockRejectedValueOnce(new Error('sin red'))
  const deferred = deferredStore(fetch, (m) => m, { id: '' })
  const attach = vi.fn(() => vi.fn())
  const off = deferred.whenLoaded(attach)
  await expect(deferred.load()).rejects.toThrow('sin red')
  const retry = deferred.load()
  off()
  await expect(retry).resolves.toBe(store)
  expect(attach).not.toHaveBeenCalled()
  const detach = vi.fn()
  deferred.whenLoaded(() => detach)()
  expect(detach).toHaveBeenCalledOnce()
})
