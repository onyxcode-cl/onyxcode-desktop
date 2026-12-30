import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { KeyboxSafeStorage } from '../remote/keybox-storage'
import { TelegramApi } from './api'
import { TelegramService } from './service'
import { TelegramStore } from './store'
import { fakeToken, FakeEngine, MemorySafeStorage } from './test-kit'

let dir: string
const services: TelegramService[] = []
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lzx-telegram-inicio-'))
})
afterEach(() => {
  for (const s of services.splice(0)) s.dispose()
  rmSync(dir, { recursive: true, force: true })
})

// Como en la app empaquetada, hay un receptor de estado desde el inicio.
// Solo se usan una llave efímera de prueba y respuestas en memoria.
function mount(available: boolean) {
  const key = vi.fn(() => (available ? Buffer.alloc(32, 7) : null))
  const store = new TelegramStore(dir, new KeyboxSafeStorage(key, new MemorySafeStorage(false)))
  const onState = vi.fn()
  const fetch = vi.fn(async () => Response.json({ ok: true, result: { is_bot: true, username: 'lzx_test' } }))
  const service = new TelegramService({ store, engine: new FakeEngine(), onState, makeApi: (token) => new TelegramApi({ token, fetch }) })
  services.push(service)
  return { key, store, onState, fetch, service }
}

it.each([true, false])('sin token no consulta el llavero hasta abrir Telegram, con cifrado disponible = %s', async (available) => {
  const { key, store, onState, fetch, service } = mount(available)
  service.init()
  await service.tick()
  expect(key).not.toHaveBeenCalled()
  expect(onState).not.toHaveBeenCalled()
  expect(service.getState()).toMatchObject({ secureStorage: available, botConfigured: false, enabled: false })
  expect(key).toHaveBeenCalledTimes(1)
  expect(fetch).not.toHaveBeenCalled()
  expect(existsSync(store.tokenFile)).toBe(false)
})

it('activar sin haber configurado el bot tampoco consulta el llavero al reabrir', () => {
  const { store, key, service } = mount(true)
  store.save({ enabled: true })
  service.init()
  expect(key).not.toHaveBeenCalled()
  expect(service.getState()).toMatchObject({ enabled: true, phase: 'no-bot', secureStorage: true })
})

it('al guardar sin cifrado disponible falla antes de validar por red o crear un archivo', async () => {
  const { key, store, service, fetch } = mount(false)
  service.init()
  expect(key).not.toHaveBeenCalled()
  expect(await service.saveToken(fakeToken())).toEqual({ ok: false, error: 'no-secure-storage' })
  expect(key).toHaveBeenCalledTimes(1)
  expect(fetch).not.toHaveBeenCalled()
  expect(existsSync(store.tokenFile)).toBe(false)
})

it('guarda cifrado, recupera el token al arrancar e informa del estado sin volver a consultar Telegram', async () => {
  const first = mount(true)
  first.service.init()
  expect(await first.service.saveToken(fakeToken())).toMatchObject({ ok: true })
  expect(first.fetch).toHaveBeenCalledTimes(1)
  expect(readFileSync(first.store.tokenFile).includes(fakeToken())).toBe(false)
  first.service.dispose()
  const next = mount(true)
  next.service.init()
  expect(next.key).toHaveBeenCalledTimes(1)
  expect(next.onState).toHaveBeenCalledWith(expect.objectContaining({ botConfigured: true, secureStorage: true }))
  expect(next.fetch).not.toHaveBeenCalled()
})

it('si falla el llavero al reabrir, conserva el archivo del bot y no indica que está disponible', async () => {
  const first = mount(true)
  expect(first.store.writeToken(fakeToken())).toBe(true)
  const encrypted = readFileSync(first.store.tokenFile)
  const next = mount(false)
  next.service.init()
  expect(next.key).toHaveBeenCalledTimes(1)
  expect(next.service.getState()).toMatchObject({ secureStorage: false, botConfigured: false })
  expect(await next.service.saveToken(fakeToken())).toEqual({ ok: false, error: 'no-secure-storage' })
  expect(next.fetch).not.toHaveBeenCalled()
  expect(readFileSync(first.store.tokenFile)).toEqual(encrypted)
})
