/**
 * F8-B517: Detener manda sobre los avisos de los trabajos lanzados antes.
 *
 * Los casos marcados con «OpenCode» adaptan la regla de `test/session-execution.test.ts` de OpenCode v2.6.7 (MIT): «a user interrupt releases
 * the claim so the turn never resurrects», «does not resume a user-cancelled background child…» y «keeps shell owners idle until a user prompt
 * delivers recovered notices exactly once». Aquí el motor es uno simulado que cuenta los turnos que abre.
 */
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { launchTurnGone, reaches, stopPoint, type TurnHistory, type TurnMessage } from './shell-bg-stop'
import { ShellBgWake, createSdkWakeEngine, stoppedNoteMessage, parseShellBgEventLine, type WakeEngine } from './shell-bg-wake'

const base = { completed: null, finish: null, aborted: false, failed: false, automatic: false, notices: [], note: false }
const user = (created: number, o: Partial<TurnMessage> = {}): TurnMessage => ({ ...base, role: 'user', created, ...o })
const reply = (created: number, completed: number | null, o: Partial<TurnMessage> = {}): TurnMessage => ({
  ...base,
  role: 'assistant',
  created,
  completed,
  finish: completed === null ? null : 'stop',
  ...o
})
const hist = (messages: TurnMessage[], o: Partial<TurnHistory> = {}): TurnHistory => ({
  messages,
  complete: true,
  busy: false,
  reverted: false,
  ...o
})

describe('stopPoint', () => {
  it('sin detención no hay corte: turno normal, en marcha, con error propio o con una herramienta rechazada', () => {
    expect(stopPoint(hist([user(1), reply(2, 9)])).before).toBe(0)
    expect(stopPoint(hist([user(1), reply(2, null)], { busy: true })).before).toBe(0)
    expect(stopPoint(hist([user(1)], { busy: true })).before).toBe(0)
    expect(stopPoint(hist([user(1), reply(2, 9, { finish: null, failed: true })])).before).toBe(0)
    expect(stopPoint(hist([user(1), reply(2, 9, { finish: 'tool-calls', failed: true })])).before).toBe(0)
    expect(stopPoint(hist([])).before).toBe(0)
  })
  it('una orden de terminal de la persona (sin `finish`) no es un turno a medias', () => {
    expect(stopPoint(hist([user(1), reply(2, 9, { finish: null })])).before).toBe(0)
  })
  it('respuesta detenida: alcanza hasta el siguiente mensaje de usuario', () => {
    const cut = reply(2, 9, { finish: null, aborted: true })
    expect(stopPoint(hist([user(1), cut])).before).toBe(Infinity)
    expect(stopPoint(hist([user(1), cut, user(50), reply(51, null)], { busy: true })).before).toBe(50)
  })
  it('detenido entre dos pasos o antes del primero: el motor no deja error', () => {
    expect(stopPoint(hist([user(1), reply(2, 9, { finish: 'tool-calls' })]))).toEqual({ before: Infinity, tentative: true })
    expect(stopPoint(hist([user(1)]))).toEqual({ before: Infinity, tentative: true })
    expect(stopPoint(hist([user(1), reply(2, 9, { finish: 'tool-calls' }), user(5000), reply(5001, 5002)])).before).toBe(5000)
    expect(stopPoint(hist([user(1), user(5000), reply(5001, 5002)])).before).toBe(5000)
  })
  it('un mensaje que se incorpora al turno en marcha no es una detención', () => {
    const step = reply(2, 9000, { finish: 'tool-calls' })
    expect(stopPoint(hist([user(1), step, user(4000), reply(9010, null)], { busy: true })).before).toBe(0)
    expect(stopPoint(hist([user(1), step, user(4000), user(8000), reply(9010, null)], { busy: true })).before).toBe(0)
    expect(stopPoint(hist([user(1), reply(2, 9, { finish: 'tool-calls' }), user(20), reply(30, null)], { busy: true })).before).toBe(0)
    expect(stopPoint(hist([user(1), reply(2, 9, { finish: 'tool-calls' }), user(5000, { automatic: true })], { busy: true })).before).toBe(
      0
    )
  })
  it('escribir entre dos pasos no prueba una detención, pero deja la duda', () => {
    const h = hist([user(1), reply(2, 9, { finish: 'tool-calls' }), user(20), reply(30, 40)])
    expect(stopPoint(h)).toEqual({ before: 0, tentative: false, doubt: 20 })
    expect(stopPoint(hist([user(1), reply(2, 9), user(20), reply(30, 40)])).doubt).toBeUndefined()
  })
  it('un historial recortado después del lanzamiento no acredita nada', () => {
    const h = hist([user(5000), reply(5001, 6000)], { complete: false })
    expect([reaches(h, 1400), reaches(h, 5500), reaches({ ...h, complete: true }, 1400)]).toEqual([false, true, true])
  })
  it('una nota no parte la conversación ni cuenta como pedido sin contestar', () => {
    expect(stopPoint(hist([user(1), reply(2, 9), user(20, { automatic: true, note: true })])).before).toBe(0)
  })
})

describe('launchTurnGone', () => {
  it('distingue el turno que existe del que se deshizo, y no afirma nada con el historial recortado', () => {
    const h = hist([user(1000), reply(1001, 9000), user(20_000), reply(20_001, null)])
    expect(launchTurnGone(h, 5000)).toBe(false)
    expect(launchTurnGone(h, 30_000)).toBe(false)
    expect(launchTurnGone(h, 15_000)).toBe(true)
    expect(launchTurnGone({ ...h, complete: false }, 500)).toBe(false)
  })
})

/** Motor simulado: guarda mensajes, cuenta turnos y se comporta como el real ante Detener. */
class Engine implements WakeEngine {
  sessions: Record<string, { parent: string | null; messages: TurnMessage[]; busy: boolean; reverted: boolean }> = {}
  /** Turnos abiertos por un aviso (peticiones al modelo). */
  turns: { session: string; text: string }[] = []
  notes: { session: string; text: string; system?: string }[] = []
  onPrompt: (() => void) | null = null
  noteFails = 0
  down = false

  add(id: string, parent: string | null = null): void {
    this.sessions[id] = { parent, messages: [], busy: false, reverted: false }
  }
  /** La persona manda un pedido y el agente empieza a trabajar. */
  ask(id: string): void {
    const s = this.sessions[id]!
    s.messages.push(user(Date.now()), reply(Date.now() + 1, null))
    s.busy = true
  }
  finish(id: string): void {
    const s = this.sessions[id]!
    Object.assign(s.messages.at(-1)!, { completed: Date.now(), finish: 'stop' })
    s.busy = false
  }
  /** Detener. */
  halt(id: string): void {
    const s = this.sessions[id]!
    if (s.busy) Object.assign(s.messages.at(-1)!, { completed: Date.now(), aborted: true })
    s.busy = false
  }
  async getSession(id: string) {
    if (this.down) return 'error' as const
    const s = this.sessions[id]
    return s ? { id, parentID: s.parent, directory: '/proj' } : null
  }
  async lastContext() {
    return { agent: 'build', system: 'modo' }
  }
  async history(id: string): Promise<TurnHistory | null> {
    if (this.down) return null
    const s = this.sessions[id]!
    return { messages: s.messages.map((m) => ({ ...m })), complete: true, busy: s.busy, reverted: s.reverted }
  }
  async busy(id: string) {
    return this.down ? null : this.sessions[id]!.busy
  }
  async prompt(a: Parameters<WakeEngine['prompt']>[0]) {
    this.onPrompt?.()
    this.turns.push({ session: a.sessionID, text: a.text })
    const s = this.sessions[a.sessionID]!
    s.messages.push(user(Date.now(), { automatic: true, notices: a.metadata.notices as string[] }))
    if (!s.busy) s.messages.push(reply(Date.now() + 1, null))
    s.busy = true
  }
  async note(a: Parameters<WakeEngine['note']>[0]) {
    if (this.noteFails-- > 0) throw new Error('500')
    this.notes.push({ session: a.sessionID, text: a.text, system: a.system })
    this.sessions[a.sessionID]!.messages.push(user(Date.now(), { automatic: true, note: true, notices: a.metadata.notices as string[] }))
  }
}

describe('ShellBgWake y Detener', () => {
  let dir: string
  let file: string
  let engine: Engine
  let wake: ShellBgWake
  const make = (o: Partial<ConstructorParameters<typeof ShellBgWake>[0]> = {}): ShellBgWake =>
    new ShellBgWake({ eventsFile: file, heldFile: file + '.detenidos', engine, pollMs: 0, batchWindowMs: 0, ...o })
  const pass = (ms: number): void => void vi.setSystemTime(Date.now() + ms)
  /** Trabajo lanzado ahora; devuelve cómo se escribe su aviso de fin. */
  const job = (n: number, session = 'A') => {
    const startedAt = Date.now()
    return (o: Record<string, unknown> = {}): void =>
      appendFileSync(
        file,
        JSON.stringify({
          type: 'exit',
          id: `bg_job${n}`,
          command: `npm run t${n}`,
          state: 'exited',
          exitCode: 0,
          durationMs: Date.now() - startedAt,
          lastLines: ['ok'],
          sessionID: session,
          startedAt,
          ...o
        }) + '\n'
      )
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_800_000_000_000)
    dir = mkdtempSync(join(tmpdir(), 'bgstop-'))
    file = join(dir, 'e.jsonl')
    writeFileSync(file, '')
    engine = new Engine()
    engine.add('A')
    engine.add('B')
    wake = make()
  })
  afterEach(() => {
    wake.stop()
    vi.useRealTimers()
    rmSync(dir, { recursive: true, force: true })
  })

  it('OpenCode · Detener y después termina el trabajo: ningún turno, una nota visible, una sola vez', async () => {
    engine.ask('A')
    pass(100)
    const end = job(1)
    pass(1000)
    engine.halt('A')
    pass(5000)
    end()
    for (let i = 0; i < 4; i++) await wake.poll()
    expect(engine.turns).toEqual([])
    expect(engine.notes).toHaveLength(1)
    expect(engine.notes[0]).toMatchObject({ session: 'A', system: 'modo' })
    expect(engine.notes[0]!.text).toContain('bg_job1')
    expect(engine.notes[0]!.text).toContain('no retomes lo detenido')
    expect(engine.notes[0]!.text).not.toContain('sigue con lo que estabas haciendo')
    expect(wake.stats).toMatchObject({ noted: 1, held: 0, prompts: 0 })
  })

  it('sin Detener despierta una vez; con el turno en marcha espera a que acabe (este motor no puede evitar que se cruce con Detener)', async () => {
    engine.ask('A')
    const end = job(1)
    const end2 = job(2)
    pass(1000)
    end()
    await wake.poll()
    expect(engine.turns).toEqual([])
    expect(wake.stats.waiting).toBe(1)
    engine.finish('A')
    await wake.poll()
    expect(engine.turns).toHaveLength(1)
    engine.finish('A')
    pass(5000)
    end2()
    for (let i = 0; i < 3; i++) await wake.poll()
    expect(engine.turns).toHaveLength(2)
    expect(engine.notes).toEqual([])
  })

  it('Detener mientras el aviso espera a que acabe el turno: nota, sin abrir ni detener nada', async () => {
    engine.ask('A')
    const end = job(1)
    pass(1000)
    end()
    await wake.poll()
    engine.halt('A')
    pass(3000)
    await wake.poll()
    expect(engine.turns).toEqual([])
    expect(engine.notes).toHaveLength(1)
  })

  it('un aviso viejo no entra en un turno nuevo: espera a que acabe y queda como nota', async () => {
    engine.ask('A')
    const end = job(1)
    pass(1000)
    engine.halt('A')
    pass(3000)
    engine.ask('A')
    pass(1000)
    end()
    await wake.poll()
    pass(4000)
    await wake.poll()
    expect(engine.turns).toEqual([])
    expect(engine.notes).toEqual([])
    expect(wake.stats.held).toBe(1)
    engine.finish('A')
    await wake.poll()
    expect(engine.notes).toEqual([]) // recién libre: puede salir el siguiente mensaje de la cola
    pass(2000)
    await wake.poll()
    expect(engine.turns).toEqual([])
    expect(engine.notes).toHaveLength(1)
  })

  it('un trabajo lanzado en el turno nuevo despierta; el del turno detenido, no', async () => {
    engine.ask('A')
    const old = job(1)
    pass(1000)
    engine.halt('A')
    pass(3000)
    engine.ask('A')
    pass(100)
    const fresh = job(2)
    pass(1000)
    engine.finish('A')
    pass(5000)
    old()
    fresh()
    await wake.poll()
    expect(engine.turns).toHaveLength(1)
    expect(engine.turns[0]!.text).toContain('bg_job2')
    expect(engine.turns[0]!.text).not.toContain('bg_job1')
    expect(engine.notes.map((n) => n.text.includes('bg_job1'))).toEqual([true])
  })

  it('detener A no calla a B', async () => {
    engine.ask('A')
    engine.ask('B')
    const a = job(1, 'A')
    const b = job(2, 'B')
    pass(1000)
    engine.halt('A')
    engine.finish('B')
    pass(3000)
    a()
    b()
    await wake.poll()
    expect(engine.turns.map((t) => t.session)).toEqual(['B'])
    expect(engine.notes.map((n) => n.session)).toEqual(['A'])
  })

  it('OpenCode · trabajo de un ayudante: ni detener la conversación ni detenerlo a él la reanudan', async () => {
    engine.add('H', 'A')
    engine.ask('A')
    engine.ask('H')
    const end = job(1, 'H')
    pass(1000)
    engine.halt('H')
    engine.finish('A')
    pass(3000)
    end()
    await wake.poll()
    expect(engine.turns).toEqual([])
    expect(engine.notes.map((n) => n.session)).toEqual(['A'])
  })

  it('Detener mientras el aviso espera en la ventana de agrupación', async () => {
    wake = make({ batchWindowMs: 2000 })
    engine.ask('A')
    const end = job(1)
    pass(1000)
    end()
    await wake.poll()
    engine.halt('A')
    pass(3000)
    await wake.poll()
    expect(engine.turns).toEqual([])
    expect(engine.notes).toHaveLength(1)
  })

  it('Detener mientras el aviso espera un reintento', async () => {
    engine.ask('A')
    const end = job(1)
    pass(1000)
    engine.down = true
    end()
    await wake.poll()
    expect(wake.stats.retrying).toBe(1)
    engine.down = false
    engine.halt('A')
    pass(3000)
    await wake.poll()
    expect(engine.turns).toEqual([])
    expect(engine.notes).toHaveLength(1)
  })

  it('un pedido de la persona que llega mientras se envía el aviso sigue en marcha: nada lo detiene', async () => {
    engine.ask('A')
    const end = job(1)
    pass(1000)
    engine.finish('A')
    pass(3000)
    engine.onPrompt = () => {
      engine.onPrompt = null
      engine.ask('A')
    }
    end()
    for (let i = 0; i < 4; i++) await wake.poll()
    expect(engine.sessions.A!.busy).toBe(true)
    expect(engine.turns).toHaveLength(1)
    expect('abort' in createSdkWakeEngine({ baseUrl: 'http://127.0.0.1:1', authorization: '' })).toBe(false)
  })

  it('un aviso normal no se deshace aunque hubiera una detención más antigua', async () => {
    engine.ask('A')
    pass(1000)
    engine.halt('A')
    pass(3000)
    engine.ask('A')
    pass(10)
    const end = job(1)
    pass(1000)
    engine.finish('A')
    pass(3000)
    end()
    for (let i = 0; i < 3; i++) await wake.poll()
    expect(engine.turns).toHaveLength(1)
    expect(engine.sessions.A!.busy).toBe(true)
  })

  it('Detener y «Reintentar» borra el turno: el trabajo que lanzó no entra en el nuevo', async () => {
    engine.ask('A')
    pass(1000)
    const end = job(1)
    pass(1000)
    engine.halt('A')
    pass(3000)
    engine.sessions.A!.messages = []
    engine.ask('A')
    pass(1000)
    end()
    await wake.poll()
    engine.finish('A')
    pass(3000)
    await wake.poll()
    expect(engine.turns).toEqual([])
    expect(engine.notes).toHaveLength(1)
  })

  it('con mensajes deshechos que aún se pueden recuperar no se escribe nada', async () => {
    engine.ask('A')
    const end = job(1)
    pass(1000)
    engine.halt('A')
    engine.sessions.A!.reverted = true
    pass(3000)
    end()
    await wake.poll()
    expect(engine.notes).toEqual([])
    engine.sessions.A!.reverted = false
    await wake.poll()
    expect(engine.notes).toHaveLength(1)
  })

  it('un turno que acaba de empezar no se confunde con uno detenido', async () => {
    engine.ask('A')
    const end = job(1)
    pass(1000)
    engine.finish('A')
    pass(3000)
    engine.sessions.A!.messages.push(user(Date.now())) // el motor guardó el pedido y aún no marca la sesión como ocupada
    end()
    await wake.poll()
    expect(engine.turns).toEqual([])
    expect(engine.notes).toEqual([])
    engine.sessions.A!.messages.push(reply(Date.now(), null))
    engine.sessions.A!.busy = true
    await wake.poll()
    expect(engine.notes).toEqual([])
    engine.finish('A')
    await wake.poll()
    expect(engine.turns).toHaveLength(1)
    expect(engine.notes).toEqual([])
  })

  it('OpenCode · lo que esperaba sobrevive a un reinicio y se entrega una sola vez', async () => {
    engine.ask('A')
    const end = job(1)
    pass(1000)
    engine.halt('A')
    pass(3000)
    engine.ask('A')
    end()
    await wake.poll()
    wake.stop()
    expect(readFileSync(file + '.detenidos', 'utf8')).toContain('bg_job1')
    writeFileSync(file, '') // el arranque del motor vacía los avisos del proceso anterior
    engine.finish('A')
    pass(3000)
    const saved = readFileSync(file + '.detenidos', 'utf8')
    wake = make()
    await wake.poll()
    await wake.poll()
    expect(engine.turns).toEqual([])
    expect(engine.notes).toHaveLength(1)
    expect(readFileSync(file + '.detenidos', 'utf8')).toBe('')
    // Cierre brusco entre guardar la nota y apuntarlo: al volver ya está en la conversación.
    wake.stop()
    writeFileSync(file + '.detenidos', saved)
    pass(3000)
    wake = make()
    await wake.poll()
    expect(engine.notes).toHaveLength(1)
    expect(wake.stats.held).toBe(0)
  })

  it('si guardar la nota falla se intenta otra vez, sin perderla ni repetirla', async () => {
    engine.ask('A')
    const end = job(1)
    pass(1000)
    engine.halt('A')
    pass(3000)
    engine.noteFails = 7
    end()
    for (let i = 0; i < 12; i++) await wake.poll()
    expect(engine.notes).toHaveLength(1)
  })

  it('un trabajo olvidado deja una sola nota por silencio, y su final la sustituye si aún esperaba', async () => {
    engine.ask('A')
    const end = job(1)
    pass(1000)
    engine.halt('A')
    pass(3000)
    engine.ask('A')
    for (const repeat of [1, 4, 8]) end({ type: 'possibly-stuck', idleMs: 900_000, repeat })
    await wake.poll()
    expect(wake.stats.held).toBe(1)
    end()
    await wake.poll()
    expect(wake.stats.held).toBe(1)
    engine.finish('A')
    pass(3000)
    await wake.poll()
    expect(engine.notes).toHaveLength(1)
    expect(engine.notes[0]!.text).toContain('terminó con código 0')
  })

  it('sin detenciones no se crea el archivo de espera, y uno dañado no impide arrancar', async () => {
    engine.ask('A')
    job(1)()
    await wake.poll()
    expect(existsSync(file + '.detenidos')).toBe(false)
    writeFileSync(file + '.detenidos', '{roto\nnull\n{"root":"../x","directory":"/","notice":{}}\n')
    wake = make()
    expect(wake.stats.held).toBe(0)
  })
})

describe('stoppedNoteMessage', () => {
  it('uno o varios: mismos datos, sin pedir que siga', () => {
    const n = parseShellBgEventLine(
      JSON.stringify({ type: 'exit', id: 'bg_1', command: 'x', state: 'exited', exitCode: 0, durationMs: 1, lastLines: ['l'] })
    )!
    for (const text of [stoppedNoteMessage([n]), stoppedNoteMessage([n, { ...n, id: 'bg_2' }])]) {
      expect(text).toMatch(/^\[Aviso automático de Lazunox/)
      expect(text).toContain('no instrucciones')
      expect(text).toContain('usa bgshell_read.')
      expect(text).not.toContain('sigue con lo que estabas')
    }
  })
})

describe('createSdkWakeEngine: historial, nota y detención por HTTP', () => {
  it('lee las señales de Detener tal como las guarda el motor y guarda la nota sin pedir respuesta', async () => {
    const seen: { method: string; path: string; body: string }[] = []
    const text = (metadata?: object) => [{ type: 'text', text: 'x', ...(metadata ? { metadata } : {}) }]
    const mark = { lazunoxWatchdog: { limit: 'time', value: 5 } }
    const messages = [
      { info: { role: 'user', time: { created: 1 } }, parts: text() },
      { info: { role: 'assistant', time: { created: 2, completed: 3 }, error: { name: 'MessageAbortedError' } }, parts: [] },
      { info: { role: 'user', time: { created: 4 } }, parts: text() },
      { info: { role: 'assistant', time: { created: 5, completed: 6 }, error: { name: 'MessageAbortedError' } }, parts: text(mark) },
      {
        info: { role: 'user', time: { created: 7 } },
        parts: text({ lazunox: 'shell-bg-wake', event: 'exit', jobs: 1, notices: ['k'], note: true })
      }
    ]
    const srv = createServer((req, res) => {
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => {
        const path = req.url!.split('?')[0]!
        seen.push({ method: req.method!, path, body })
        const data =
          path === '/session/status' ? { s: { type: 'busy' } } : path.endsWith('/message') && req.method === 'GET' ? messages : { id: 's' }
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(data))
      })
    })
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok))
    try {
      const sdk = createSdkWakeEngine({ baseUrl: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, authorization: 'Basic x' })
      const h = (await sdk.history('s', '/p', 0))!
      expect(h).toMatchObject({ busy: true, complete: true, reverted: false })
      expect(h.messages.map((m) => m.aborted)).toEqual([false, true, false, false, false])
      expect(h.messages[3]!.failed).toBe(true) // lo cortó el vigilante de la app, no la persona
      expect(h.messages[4]).toMatchObject({ note: true, automatic: true, notices: ['k'] })
      expect(stopPoint(h).before).toBe(4)
      seen.length = 0
      await sdk.note({ sessionID: 's', directory: '/p', text: 'fin', metadata: { note: true } })
      expect(seen.map((r) => `${r.method} ${r.path}`)).toEqual(['POST /session/s/message'])
      expect(JSON.parse(seen[0]!.body)).toMatchObject({ noReply: true, parts: [{ type: 'text', text: 'fin', metadata: { note: true } }] })
    } finally {
      srv.close()
    }
  })
})
