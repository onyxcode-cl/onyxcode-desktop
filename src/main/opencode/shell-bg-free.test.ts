/**
 * F8-B522: con un motor que no decide los avisos por turno, el aviso y su nota conservan el «solo gratis» del último pedido de la persona en
 * esa conversación. El motor simulado responde por HTTP con las mismas rutas y formas; `activo` es la regla de su `solo-gratis.ts`.
 */
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { freeRequestParts } from '@shared/free-request'
import { ShellBgWake, createSdkWakeEngine } from './shell-bg-wake'

interface Part {
  type: string
  text?: string
  synthetic?: boolean
  metadata?: Record<string, unknown>
  [k: string]: unknown
}
interface Message {
  info: { id: string; role: string; time: { created: number; completed?: number }; [k: string]: unknown }
  parts: Part[]
}
const MODEL = { providerID: 'p', modelID: 'm' }
const FREE = { ...MODEL, freeOnly: true as const }
const said = (free: boolean, text = 'hazlo'): Part[] => freeRequestParts(free ? FREE : MODEL, [{ type: 'text', text }]) as unknown as Part[]
const started = (job: string): Part => ({
  type: 'tool',
  tool: 'bgshell_start',
  state: { status: 'completed', output: `{"id":"${job}","state":"running"}` }
})

let talks: Record<string, Message[]>
let parents: Record<string, string>
/** Rutas de mensajes que el motor contesta con un error. */
let broken: (url: URL) => boolean
let sent: { path: string; body: { agent?: string; parts: Part[] } }[]
let clock: number
let srv: ReturnType<typeof createServer>
let dir: string
let file: string
let wake: ShellBgWake
let errors: string[]

const push = (id: string, role: 'user' | 'assistant', parts: Part[], extra: Record<string, unknown> = {}): void => {
  clock += 10
  const time = role === 'assistant' ? { created: clock, completed: clock + 1 } : { created: clock }
  ;(talks[id] ??= []).push({ info: { id: `msg_${clock}`, role, time, ...extra }, parts })
}
const ask = (id: string, parts: Part[], agent = 'build'): void => push(id, 'user', parts, { agent, model: MODEL })
const answer = (id: string, ...parts: Part[]): void => push(id, 'assistant', parts, { finish: 'stop' })
const halt = (id: string): void => push(id, 'assistant', [], { error: { name: 'MessageAbortedError' } })
const activo = (id: string): boolean => {
  for (const m of talks[id]!.toReversed()) {
    if (m.info.role !== 'user') continue
    if (m.parts.some((p) => p.type === 'text' && p.metadata?.lazunox_free_only === true)) return true
    if (m.parts.some((p) => p.type !== 'compaction' && (p.type !== 'text' || !p.synthetic))) return false
  }
  return false
}
const notice = (job: string, session: string, startedAt: number): void =>
  appendFileSync(
    file,
    JSON.stringify({
      type: 'exit',
      id: job,
      command: 'x',
      state: 'exited',
      exitCode: 0,
      lastLines: ['ok'],
      sessionID: session,
      startedAt
    }) + '\n'
  )
const polls = async (n = 3): Promise<void> => {
  for (let i = 0; i < n; i++) {
    vi.setSystemTime(Date.now() + 2000)
    await wake.poll()
  }
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(1_800_000_000_000)
  clock = Date.now() - 1_000_000
  talks = {}
  parents = {}
  broken = () => false
  sent = []
  errors = []
  srv = createServer((req, res) => {
    let raw = ''
    req.on('data', (d) => (raw += d))
    req.on('end', () => {
      const url = new URL(req.url!, 'http://x')
      const json = (data: unknown, headers: Record<string, string> = {}): void => {
        res.writeHead(200, { 'content-type': 'application/json', ...headers })
        res.end(JSON.stringify(data))
      }
      if (url.pathname === '/global/health') return json({ healthy: true, version: '1.19.0-lazunox.41' })
      if (url.pathname === '/session/status') return json({})
      const [, id, route] = /^\/session\/([^/]+)(?:\/(.+))?$/.exec(url.pathname)!
      if (!route) return json({ id, directory: '/p', ...(parents[id!] ? { parentID: parents[id!] } : {}) })
      if (req.method === 'GET') {
        if (broken(url)) {
          res.writeHead(503)
          return res.end()
        }
        const all = talks[id!]!
        const end = Number(url.searchParams.get('before') ?? all.length)
        const start = Math.max(0, end - Number(url.searchParams.get('limit')))
        return json(all.slice(start, end), start > 0 ? { 'x-next-cursor': String(start) } : {})
      }
      const body = JSON.parse(raw)
      sent.push({ path: route, body })
      ask(id!, body.parts, body.agent)
      if (route === 'prompt_async') answer(id!, { type: 'text', text: 'visto' })
      json({})
    })
  })
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok))
  dir = mkdtempSync(join(tmpdir(), 'bgfree-'))
  file = join(dir, 'e.jsonl')
  writeFileSync(file, '')
  const engine = createSdkWakeEngine({ baseUrl: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, authorization: 'Basic x' })
  wake = new ShellBgWake({
    eventsFile: file,
    heldFile: file + '.detenidos',
    engine,
    pollMs: 0,
    batchWindowMs: 0,
    onError: (e) => errors.push(e instanceof Error ? e.message : String(e))
  })
})
afterEach(() => {
  wake.stop()
  vi.useRealTimers()
  srv.closeAllConnections()
  srv.close()
  rmSync(dir, { recursive: true, force: true })
})

/** La persona pide algo, el agente lanza un trabajo y el turno acaba (o lo detienen). */
const launched = (id: string, free: boolean, o: { agent?: string; stopped?: boolean; job?: string } = {}): number => {
  ask(id, said(free), o.agent)
  answer(id, started(o.job ?? 'bg_a'))
  const at = clock
  if (o.stopped) halt(id)
  return at
}

describe.each([
  ['Code', 'build'],
  ['Overdrive', 'tasks']
])('aviso por la vía antigua en %s', (_mode, agent) => {
  it.each([true, false])('el turno sigue la elección de la persona (solo gratis: %s)', async (free) => {
    const at = launched('A', free, { agent })
    notice('bg_a', 'A', at)
    await polls()
    expect(sent.map((s) => [s.path, s.body.agent])).toEqual([['prompt_async', agent]])
    expect(sent[0]!.body.parts[0]!.metadata).toMatchObject({ lazunox: 'shell-bg-wake', job: 'bg_a' })
    expect('lazunox_free_only' in sent[0]!.body.parts[0]!.metadata!).toBe(free)
    expect(activo('A')).toBe(free)
  })

  it.each([true, false])('la nota sigue la elección de la persona (solo gratis: %s)', async (free) => {
    const at = launched('A', free, { agent, stopped: true })
    notice('bg_a', 'A', at)
    await polls()
    expect(sent.map((s) => s.path)).toEqual(['message'])
    expect(sent[0]!.body.parts[0]!.metadata).toMatchObject({ note: true })
    expect('lazunox_free_only' in sent[0]!.body.parts[0]!.metadata!).toBe(free)
    expect(activo('A')).toBe(free)
  })
})

describe('de quién es la elección', () => {
  it.each([true, false])('un aviso después de una nota mira el pedido, no la nota (solo gratis: %s)', async (free) => {
    const first = launched('A', free, { stopped: true })
    notice('bg_a', 'A', first)
    await polls()
    const second = launched('A', free, { job: 'bg_b' })
    // Nota de una versión anterior de la app: nunca llevaba la marca.
    ask('A', [{ type: 'text', text: 'aviso viejo', metadata: { lazunox: 'shell-bg-wake', note: true, notices: ['z'] } }])
    notice('bg_b', 'A', second)
    await polls()
    expect(sent.map((s) => s.path)).toEqual(['message', 'prompt_async'])
    expect(sent.map((s) => 'lazunox_free_only' in s.body.parts[0]!.metadata!)).toEqual([free, free])
  })

  it('cada conversación tiene la suya', async () => {
    const a = launched('A', true)
    const b = launched('B', false, { job: 'bg_b' })
    notice('bg_a', 'A', a)
    notice('bg_b', 'B', b)
    await polls()
    expect([activo('A'), activo('B')]).toEqual([true, false])
    expect(sent).toHaveLength(2)
  })

  it('vale el último pedido, también si solo lleva un archivo', async () => {
    const a = launched('A', true)
    ask('A', [{ type: 'file', mime: 'image/png', url: 'data:,' }])
    answer('A', { type: 'text', text: 'ok' })
    const b = launched('B', false, { job: 'bg_b' })
    ask('B', freeRequestParts(FREE, [{ type: 'file', mime: 'image/png', url: 'data:,' }]) as unknown as Part[])
    answer('B', { type: 'text', text: 'ok' })
    notice('bg_a', 'A', a)
    notice('bg_b', 'B', b)
    await polls()
    expect([activo('A'), activo('B')]).toEqual([false, true])
  })

  it('ni el recordatorio de video ni la continuación tras compactar son pedidos de la persona', async () => {
    const at = launched('A', false)
    ask('A', [{ type: 'text', text: 'sigue', metadata: { lazunox: 'video-turn-reminder', lazunox_free_only: true } }])
    ask('A', [{ type: 'compaction' }])
    ask('A', [{ type: 'text', text: 'continúa', synthetic: true }])
    answer('A', { type: 'text', text: 'ok' })
    notice('bg_a', 'A', at)
    await polls()
    expect('lazunox_free_only' in sent[0]!.body.parts[0]!.metadata!).toBe(false)
  })

  it('el trabajo de un ayudante sigue la elección de la conversación principal', async () => {
    parents.H = 'A'
    ask('A', said(true))
    ask('H', [{ type: 'text', text: 'encargo' }])
    answer('H', started('bg_a'))
    const at = clock
    answer('A', { type: 'text', text: 'ok' })
    notice('bg_a', 'H', at)
    await polls()
    expect(sent.map((s) => s.path)).toEqual(['prompt_async'])
    expect(activo('A')).toBe(true)
  })
})

describe('historial', () => {
  /** Turno largo: el pedido de la persona queda varias páginas atrás. */
  const long = (free: boolean): number => {
    ask('A', said(free))
    for (let i = 0; i < 300; i++) answer('A', { type: 'text', text: `paso ${i}` })
    answer('A', started('bg_a'))
    return clock
  }
  it.each([true, false])('encuentra el pedido aunque quede páginas atrás (solo gratis: %s)', async (free) => {
    notice('bg_a', 'A', long(free))
    await polls()
    expect(sent.map((s) => s.path)).toEqual(['prompt_async'])
    expect(activo('A')).toBe(free)
  })

  it.each([
    ['turno', false],
    ['nota', true]
  ])('si no se puede leer el pedido no envía nada: espera y lo entrega una vez al recuperarse (%s)', async (_what, stopped) => {
    const at = long(true)
    if (stopped) halt('A')
    // Falla solo la página donde está el pedido: el historial reciente basta para decidir si despierta, no para saber el límite.
    broken = (url) => url.searchParams.has('before')
    notice('bg_a', 'A', at)
    await polls(4)
    expect(sent).toEqual([])
    expect(errors.length).toBeGreaterThan(0)
    broken = () => false
    vi.setSystemTime(Date.now() + 3_600_000)
    await polls()
    expect(sent.map((s) => s.path)).toEqual([stopped ? 'message' : 'prompt_async'])
    expect(activo('A')).toBe(true)
    await polls()
    expect(sent).toHaveLength(1)
  })
})
