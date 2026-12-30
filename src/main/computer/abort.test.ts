/** SDK real. Solo se sustituye el transporte, sin sockets, credenciales ni procesos del equipo. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { abortFullAccessSessions, abortIsolatedSession, type FullAccessServer } from './abort'

const server = (n: number): FullAccessServer => ({
  baseUrl: 'http://127.0.0.1:' + (9000 + n),
  folder: '/privado/' + n,
  authorization: 'prueba-privada'
})
const busy = { type: 'busy' }
const idle = { type: 'idle' }
const json = (value: unknown, status = 200): Response => Response.json(value, { status })

function transport(respond: (url: URL) => Response | Promise<Response>): string[] {
  const calls: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const req = new Request(input, init)
    const url = new URL(req.url)
    calls.push([req.method, url.port, url.pathname, url.searchParams.get('directory')].join(' '))
    return respond(url)
  })
  return calls
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.restoreAllMocks()
})

it('suma las confirmaciones de servidores simultáneos, incluidos uno sin actividad y otro con reintentos', async () => {
  const statuses = [{ a: busy, b: idle }, { c: busy, d: { type: 'retry', attempt: 1, message: 'prueba', next: 1 } }, { e: idle }]
  const calls = transport((url) => (url.pathname === '/session/status' ? json(statuses[Number(url.port) - 9001]) : json(true)))
  const stop = vi.fn(async () => undefined)
  const reached = vi.fn()
  expect(await abortFullAccessSessions([server(1), server(2), server(3)], stop, reached)).toEqual({ aborted: 3, failed: 0 })
  expect(calls.filter((c) => c.startsWith('POST')).sort()).toEqual([
    'POST 9001 /session/a/abort /privado/1',
    'POST 9002 /session/c/abort /privado/2',
    'POST 9002 /session/d/abort /privado/2'
  ])
  expect(reached).toHaveBeenCalledWith(['a'])
  expect(reached).toHaveBeenCalledWith(['c', 'd'])
  expect(reached).toHaveBeenCalledWith([])
  expect(stop).not.toHaveBeenCalled()
})

it.each([
  ['false', () => json(false)],
  ['texto', () => json('true')],
  ['sin cuerpo', () => new Response(null, { status: 204 })],
  ['error HTTP', () => json({ error: 'privado' }, 400)],
  ['JSON inválido', () => new Response('{privado', { headers: { 'content-type': 'application/json' } })]
] as const)('sin una confirmación explícita (%s) detiene el servidor y no suma la sesión', async (_, reply) => {
  transport((url) => (url.pathname === '/session/status' ? json({ ses_privada: busy }) : reply()))
  const stop = vi.fn(async () => undefined)
  expect(await abortFullAccessSessions([server(1)], stop)).toEqual({ aborted: 0, failed: 1 })
  expect(stop).toHaveBeenCalledExactlyOnceWith(server(1))
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toMatch(/privad|127\.0\.0\.1/)
})

it('pide una sola parada ante el primer fallo, aunque haya otras respuestas pendientes, y conserva las confirmadas', async () => {
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  const calls = transport(async (url) => {
    if (url.pathname === '/session/status') return json({ a: busy, b: busy, c: busy, d: busy })
    if (url.pathname === '/session/a/abort') return json(false)
    await pending
    return url.pathname === '/session/b/abort' ? json(true) : json({ error: 'privado' }, 500)
  })
  const stop = vi.fn(async () => pending)
  const result = abortFullAccessSessions([server(1)], stop)
  try {
    await vi.waitFor(() => expect(stop).toHaveBeenCalledExactlyOnceWith(server(1)))
    expect(calls.filter((c) => c.startsWith('POST'))).toHaveLength(4)
  } finally {
    release()
  }
  expect(await result).toEqual({ aborted: 1, failed: 1 })
  expect(stop).toHaveBeenCalledTimes(1)
})

it('cuenta una vez cada servidor fallido y omite los datos de los errores aunque falle también la parada', async () => {
  transport((url) => {
    if (url.port === '9001') throw new Error('transporte privado')
    if (url.port === '9002') return json({ error: 'texto privado' }, 500)
    if (url.port === '9003') return json(false)
    return url.pathname === '/session/status' ? json({ a: busy }) : json(true)
  })
  const stop = vi.fn(async () => {
    throw new Error('parada privada')
  })
  expect(await abortFullAccessSessions([server(1), server(2), server(3), server(4)], stop)).toEqual({ aborted: 1, failed: 3 })
  expect(stop).toHaveBeenCalledTimes(3)
  expect(stop).not.toHaveBeenCalledWith(server(4))
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toMatch(/privad|127\.0\.0\.1/)
})

it('el servidor aislado recibe solo el aborto de la sesión pedida y rechaza también un false', async () => {
  const calls = transport(() => json(false))
  expect(await abortIsolatedSession({ ...server(1), directory: '/win/c/prueba' }, 'ses_1')).toEqual({ aborted: 0, failed: 1 })
  expect(calls).toEqual(['POST 9001 /session/ses_1/abort /win/c/prueba'])
})
