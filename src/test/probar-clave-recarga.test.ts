/**
 * F8-B558: guardar una clave y probarla, con el motor recargado y sin recargar. Son reales el guardado de Ajustes con su cliente, el
 * manejador de main y la prueba; el motor es un doble en loopback y el envío al proveedor solo se anota.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createOpencodeClient } from '@opencode-ai/sdk/v2/client'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

const sent: string[] = []
const state = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => state.userData },
  net: {
    isOnline: () => true,
    fetch: async (url: string) => {
      sent.push(url)
      return new Response('', { status: 200 })
    }
  }
}))
type Handler = (payload: { providerID: string }) => Promise<unknown>
const handlers = new Map<string, Handler>()
// El puente existe antes de importar la interfaz, que lo toma al cargar.
const bridge = vi.hoisted(() => {
  const api: { invoke?: unknown } = {}
  Object.assign(globalThis, { window: { api } })
  return api
})
bridge.invoke = async (channel: string, payload: { providerID: string }) => {
  try {
    return { ok: true, data: await handlers.get(channel)!(payload) }
  } catch (err) {
    return { ok: false, code: 'ERROR', error: String(err) }
  }
}
vi.mock('../main/ipc/handle', async (original) => ({
  ...(await original<object>()),
  handle: (_ipc: unknown, channel: string, fn: Handler) => handlers.set(channel, fn)
}))

import { saveProviderKey } from '../renderer/src/features/settings/impl/providerCatalog'
import { useKeyTests } from '../renderer/src/features/settings/impl/useKeyTest'

// Main tiene su propio proyecto de tipos: aquí solo se declara lo que se usa.
const { registerProviderHandlers } = await vi.importActual<{ registerProviderHandlers: (ipcMain: never, server: never) => void }>(
  '../main/ipc/providers'
)
const { appAuthFile } = await vi.importActual<{ appAuthFile: (userData: string) => string }>('../main/opencode/data-dir')

const KEY = 'FICTICIA-123'
let root = ''
let server: Server
let baseUrl = ''
/** Lo guardado y lo que el motor tiene cargado: hasta recargar, el catálogo sale como `custom`, sin la clave ni la configuración. */
let saved: Record<string, unknown> = {}
let own: Record<string, string> = {}
let loaded: { keys: string[]; own: Record<string, string> }
let disposeFails = false

const catalog = (): unknown => ({
  all: [
    { id: 'groq', npm: '@ai-sdk/groq' },
    { id: 'openai', npm: '@ai-sdk/openai' }
  ].map(({ id, npm }) => ({
    id,
    source: loaded.keys.includes(id) ? 'api' : 'custom',
    options: loaded.own[id] ? { baseURL: loaded.own[id] } : {},
    models: { m: { api: { id: 'm', url: '', npm } } }
  }))
})
const reload = (): void => void (loaded = { keys: Object.keys(saved), own: { ...own } })

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'lzx-clave-'))
  state.userData = root
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (d: Buffer) => (body += d.toString()))
    req.on('end', () => {
      const path = new URL(req.url!, 'http://x').pathname
      const reply = (value: unknown, status = 200): void =>
        void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
      if (req.method === 'PUT' && path.startsWith('/auth/')) {
        saved[path.slice('/auth/'.length)] = JSON.parse(body)
        writeFileSync(appAuthFile(root), JSON.stringify(saved))
        return reply(true)
      }
      if (req.method === 'POST' && path === '/global/dispose') {
        if (disposeFails) return reply({ name: 'UnknownError', data: { message: 'x' } }, 500)
        reload()
        return reply(true)
      }
      if (req.method === 'GET' && path === '/provider') return reply(catalog())
      reply({}, 404)
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  mkdirSync(dirname(appAuthFile(root)), { recursive: true })
})
afterAll(async () => {
  await new Promise((done) => server.close(done))
  rmSync(root, { recursive: true, force: true })
})

beforeEach(() => {
  saved = {}
  own = {}
  disposeFails = false
  reload()
  sent.length = 0
  useKeyTests.setState({ entries: {} })
  // Cada caso estrena la prueba: no hereda la espera de 5 s entre intentos.
  registerProviderHandlers({} as never, { getConnection: () => ({ baseUrl, authorization: 'Basic x' }) } as never)
})

const client = (): ReturnType<typeof createOpencodeClient> => createOpencodeClient({ baseUrl })
const save = (id: string): Promise<void> => saveProviderKey(client(), id, KEY)
async function probe(id: string): Promise<string> {
  await useKeyTests.getState().run(id)
  const entry = useKeyTests.getState().entries[id]
  return entry?.phase === 'done' ? entry.result.status : `${entry?.phase}`
}

it('guardar recarga el motor: la clave se prueba y va al destino oficial', async () => {
  await save('groq')
  expect(await probe('groq')).toBe('ok')
  expect(sent.map((u) => new URL(u).host)).toEqual(['api.groq.com'])
})

it('guardada sin recargar no se envía; tras recargar, la misma clave se prueba', async () => {
  await client().auth.set({ providerID: 'groq', auth: { type: 'api', key: KEY } })
  expect(await probe('groq')).toBe('destination')
  expect(sent).toEqual([])
  reload()
  registerProviderHandlers({} as never, { getConnection: () => ({ baseUrl, authorization: 'Basic x' }) } as never)
  expect(await probe('groq')).toBe('ok')
  expect(sent).toHaveLength(1)
})

it('si la recarga falla, la clave queda guardada y no se envía', async () => {
  disposeFails = true
  await save('openai')
  expect(saved).toHaveProperty('openai')
  expect(await probe('openai')).toBe('destination')
  expect(sent).toEqual([])
})

it('con dirección propia no se envía ni antes ni después de recargar', async () => {
  own = { groq: 'https://interno.invalid/v1' }
  await client().auth.set({ providerID: 'groq', auth: { type: 'api', key: KEY } })
  expect(await probe('groq')).toBe('destination')
  reload()
  registerProviderHandlers({} as never, { getConnection: () => ({ baseUrl, authorization: 'Basic x' }) } as never)
  expect(await probe('groq')).toBe('destination')
  expect(sent).toEqual([])
  // El motor sí estaba recargado: otro proveedor sin dirección propia se prueba.
  await save('openai')
  expect(await probe('openai')).toBe('ok')
})

it('ni el resultado ni el estado de la pantalla llevan la clave', async () => {
  await save('groq')
  expect(await probe('groq')).toBe('ok')
  expect(JSON.stringify(useKeyTests.getState())).not.toContain(KEY)
})
