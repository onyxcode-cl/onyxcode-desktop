/**
 * F8-B518: cada aviso pertenece al turno que lanzó el trabajo. Con un motor que registra las detenciones decide él; con uno que no, decide el
 * escritorio y, ante la duda, deja una nota.
 *
 * El motor simulado sigue `CONTRATO-AVISOS.md` (versión 2): cortes por sesión, claves entregadas y sesiones deshechas.
 */
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PanelJob } from '../background-shell/panel-control'
import type { TurnHistory, TurnMessage } from './shell-bg-stop'
import { ShellBgWake, WakeEngineError, createSdkWakeEngine, type TurnNotice, type TurnNoticeResult, type WakeEngine } from './shell-bg-wake'

interface Msg extends TurnMessage {
  id: string
}
interface Session {
  parent: string | null
  messages: Msg[]
  busy: boolean
  reverted: number | null
}

/** Motor simulado con las dos caras: la que decide por turno (`native`) y la que solo da el historial. */
class Engine implements WakeEngine {
  sessions: Record<string, Session> = {}
  turns: { session: string; keys: string[] }[] = []
  notes: { session: string; keys: string[]; text: string }[] = []
  /** Turnos cancelados sin que la persona lo pidiera. Tiene que seguir en 0. */
  cancelled = 0
  historyReads = 0
  healthFails = 0
  /** Guarda el aviso y corta la respuesta. */
  loseReply = 0
  private ids = new Set<string>()
  /** Por sesión, cuántos mensajes de la persona había al detener: lo lanzado por ellos está detenido, aunque luego se borren. */
  private cuts: Record<string, Set<string>> = {}
  private n = 0
  observer: Parameters<NonNullable<WakeEngine['watch']>>[0] | null = null

  constructor(readonly native: boolean) {
    this.add('A')
    this.add('B')
  }
  add(id: string, parent: string | null = null): void {
    this.sessions[id] = { parent, messages: [], busy: false, reverted: null }
  }
  private push(s: Session, role: 'user' | 'assistant', o: Partial<Msg> = {}): Msg {
    const m: Msg = {
      id: `msg_${++this.n}`,
      role,
      created: Date.now(),
      completed: null,
      finish: null,
      aborted: false,
      failed: false,
      automatic: false,
      notices: [],
      note: false,
      jobs: [],
      ...o
    }
    s.messages.push(m)
    return m
  }
  /** La persona escribe. Si había mensajes deshechos, el motor los borra ahora. Devuelve el id del turno. */
  ask(id: string): string {
    const s = this.sessions[id]!
    if (s.reverted !== null) {
      s.messages = s.messages.slice(0, s.reverted)
      s.reverted = null
      this.observer?.removed(id)
    }
    const turn = this.push(s, 'user').id
    vi.setSystemTime(Date.now() + 1)
    this.push(s, 'assistant')
    s.busy = true
    return turn
  }
  launch(id: string, job: string): void {
    this.sessions[id]!.messages.at(-1)!.jobs!.push(job)
  }
  finish(id: string): void {
    const s = this.sessions[id]!
    Object.assign(s.messages.at(-1)!, { completed: Date.now(), finish: 'stop' })
    s.busy = false
  }
  halt(id: string): void {
    const s = this.sessions[id]!
    if (s.busy) Object.assign(s.messages.at(-1)!, { completed: Date.now(), aborted: true })
    s.busy = false
    const cut = (this.cuts[id] ??= new Set())
    for (const m of s.messages) if (m.role === 'user') cut.add(m.id)
  }
  /** Editar el último mensaje de la persona: queda deshecho hasta que mande el nuevo. */
  edit(id: string): void {
    const s = this.sessions[id]!
    s.reverted = s.messages.findLastIndex((m) => m.role === 'user' && !m.automatic)
  }

  getSession = async (id: string) => {
    const s = this.sessions[id]
    return s ? { id, parentID: s.parent, directory: '/p' } : null
  }
  lastContext = async () => null
  busy = async (id: string) => this.sessions[id]!.busy
  history = async (id: string): Promise<TurnHistory> => {
    this.historyReads++
    const s = this.sessions[id]!
    return { messages: s.messages.map((m) => ({ ...m })), complete: true, busy: s.busy, reverted: s.reverted !== null }
  }
  private open(id: string, keys: string[]): void {
    const s = this.sessions[id]!
    this.turns.push({ session: id, keys })
    this.push(s, 'user', { automatic: true, notices: keys })
    if (!s.busy) this.push(s, 'assistant')
    s.busy = true
  }
  prompt = async (a: Parameters<WakeEngine['prompt']>[0]) => this.open(a.sessionID, a.metadata.notices as string[])
  note = async (a: Parameters<WakeEngine['note']>[0]) => {
    const keys = a.metadata.notices as string[]
    this.notes.push({ session: a.sessionID, keys, text: a.text })
    this.push(this.sessions[a.sessionID]!, 'user', { automatic: true, note: true, notices: keys })
  }
  decides = async () => {
    if (this.healthFails-- > 0) throw new WakeEngineError('failed', 'sin respuesta')
    return this.native
  }
  watch = async (on: Parameters<NonNullable<WakeEngine['watch']>>[0]) => {
    if (this.native) return
    this.observer = on
    on.connected()
  }
  deliver = async (a: TurnNotice): Promise<TurnNoticeResult> => {
    if (!this.native) throw new Error('el motor sin soporte recibió un aviso por turno')
    const s = this.sessions[a.sessionID]!
    const repeated = a.ids.filter((k) => this.ids.has(k))
    if (repeated.length === a.ids.length) return { state: 'repeated' }
    if (repeated.length > 0) return { state: 'wait', repeated }
    if (s.reverted !== null) return { state: 'wait', repeated: [] }
    const keys = a.metadata.notices as string[]
    const stopped = this.cuts[a.origin.sessionID]?.has(a.origin.turn) || (a.origin.sessionID !== a.sessionID && this.cutAfterHelper(a))
    if (stopped && s.busy) return { state: 'wait', repeated: [] }
    for (const k of a.ids) this.ids.add(k)
    if (stopped) await this.note({ sessionID: a.sessionID, directory: '/p', ...a.note })
    else this.open(a.sessionID, keys)
    if (this.loseReply-- > 0) throw new WakeEngineError('failed', 'conexión cortada')
    return { state: stopped ? 'note' : 'turn' }
  }
  /** Turno de la raíz que creó al ayudante. */
  helperTurn: Record<string, string> = {}
  private cutAfterHelper(a: TurnNotice): boolean {
    return this.cuts[a.sessionID]?.has(this.helperTurn[a.origin.sessionID] ?? '') === true
  }
}

let dir: string
let file: string
let engine: Engine
let wake: ShellBgWake
/** Trabajos vivos, como los publica el MCP dos veces por segundo. */
let live: PanelJob[]
const publish = (): void => {
  if (live.length > 0) writeFileSync(`${file}.jobs-${'a'.repeat(24)}.json`, JSON.stringify({ at: Date.now(), jobs: live }))
}
const pass = (ms: number): void => {
  vi.setSystemTime(Date.now() + ms)
  publish()
}
const boot = (o: Partial<ConstructorParameters<typeof ShellBgWake>[0]> = {}): ShellBgWake =>
  new ShellBgWake({ eventsFile: file, heldFile: file + '.detenidos', engine, pollMs: 0, batchWindowMs: 0, ...o })
/** El motor arranca otra vez. `start()` solo abre el seguimiento de la conversación: los ciclos los marca la prueba. */
const restart = (): void => {
  wake?.stop()
  wake = boot()
  wake.start()
}
const polls = async (n = 4): Promise<void> => {
  for (let i = 0; i < n; i++) {
    pass(2000)
    await wake.poll()
  }
}
/** Lanza un trabajo en el turno en marcha; devuelve cómo se escribe su aviso. Un motor sin soporte no dice el turno. */
const launch = (job: string, session: string, turn: string): (() => void) => {
  engine.launch(session, `bg_${job}`)
  const startedAt = Date.now()
  live.push({ id: `bg_${job}`, sessionID: session, command: 'x', state: 'running', startedAt, endedAt: null, exitCode: null })
  publish()
  const line = {
    type: 'exit',
    id: `bg_${job}`,
    command: 'x',
    state: 'exited',
    exitCode: 0,
    durationMs: 1,
    lastLines: ['ok'],
    sessionID: session,
    startedAt,
    ...(engine.native ? { turno: turn } : {})
  }
  return () => appendFileSync(file, JSON.stringify(line) + '\n')
}

beforeEach(() => {
  live = []
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(1_800_000_000_000)
  dir = mkdtempSync(join(tmpdir(), 'bgturn-'))
  file = join(dir, 'e.jsonl')
  writeFileSync(file, '')
})
afterEach(() => {
  wake.stop()
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

describe.each([
  ['motor que decide por turno', true],
  ['motor sin soporte', false]
])('%s', (_name, native) => {
  beforeEach(() => {
    engine = new Engine(native)
    wake = boot()
    wake.start()
  })

  it('sin detener nada, el trabajo despierta su conversación una vez, también tras reiniciar', async () => {
    const end = launch('uno', 'A', engine.ask('A'))
    pass(1000)
    engine.finish('A')
    end()
    await polls()
    engine.finish('A')
    end()
    restart()
    await polls()
    expect(engine.turns).toEqual([{ session: 'A', keys: ['exit:bg_uno'] }])
    expect(engine.notes).toEqual([])
  })

  it('un pedido posterior sin detener ni editar no convierte el aviso en nota', async () => {
    const end = launch('uno', 'A', engine.ask('A'))
    pass(3000)
    engine.finish('A')
    pass(3000)
    engine.ask('A')
    pass(3000)
    engine.finish('A')
    end()
    await polls()
    expect(engine.turns).toHaveLength(1)
    expect(engine.notes).toEqual([])
  })

  describe.each([
    ['lanzado por la conversación', false],
    ['lanzado por un ayudante', true]
  ])('detener, editar y reintentar con un trabajo viejo vivo · %s', (_who, helper) => {
    /** A lanza; la persona detiene B, lo edita y lo reintenta como C (B se borra). */
    const scenario = (): { end: () => void; turnC: string } => {
      const turnA = engine.ask('A')
      let turn = turnA
      if (helper) {
        engine.add('H', 'A')
        engine.helperTurn.H = turnA
        turn = engine.ask('H')
      }
      const end = launch('viejo', helper ? 'H' : 'A', turn)
      pass(3000)
      if (helper) engine.finish('H')
      engine.finish('A')
      pass(3000)
      engine.ask('A')
      pass(3000)
      engine.halt('A')
      pass(3000)
      engine.edit('A')
      pass(3000)
      return { end, turnC: engine.ask('A') }
    }

    it('el aviso tardío deja una sola nota, sin despertar ni cancelar C, aunque se repita y se reinicie', async () => {
      const { end } = scenario()
      end()
      await polls()
      expect(engine.sessions.A!.busy).toBe(true)
      expect(engine.turns).toEqual([])
      if (!native) expect(readFileSync(file + '.pendientes', 'utf8')).toContain('"motivo":"borrado"')
      end()
      restart()
      await polls()
      expect(engine.sessions.A!.busy).toBe(true)
      engine.finish('A')
      await polls()
      end()
      restart()
      await polls()
      expect(engine.turns).toEqual([])
      expect(engine.notes.map((n) => n.keys)).toEqual([['exit:bg_viejo']])
      expect(engine.sessions.A!.messages.some((m) => m.aborted)).toBe(false)
    })

    it('el aviso llega entre editar y reintentar: espera, y no confirma lo deshecho', async () => {
      const turnA = engine.ask('A')
      const end = launch('viejo', 'A', turnA)
      engine.finish('A')
      pass(3000)
      engine.ask('A')
      pass(1000)
      engine.halt('A')
      engine.edit('A')
      const kept = engine.sessions.A!.messages.length
      end()
      await polls()
      restart()
      await polls()
      expect([engine.turns, engine.notes, engine.sessions.A!.messages.length]).toEqual([[], [], kept])
      engine.ask('A')
      pass(3000)
      engine.finish('A')
      await polls()
      expect(engine.turns).toEqual([])
      expect(engine.notes).toHaveLength(1)
    })

    it('los trabajos nuevos de C y los de otra conversación despiertan una vez', async () => {
      const { end, turnC } = scenario()
      const fresh = launch('nuevo', 'A', turnC)
      pass(1000)
      engine.finish('A')
      const other = launch('otro', 'B', engine.ask('B'))
      pass(1000)
      engine.finish('B')
      end()
      fresh()
      other()
      await polls()
      engine.finish('A')
      engine.finish('B')
      await polls()
      expect(engine.turns.map((t) => t.keys[0]).sort()).toEqual(['exit:bg_nuevo', 'exit:bg_otro'])
      expect(engine.notes.map((n) => n.keys)).toEqual([['exit:bg_viejo']])
    })
  })

  it('mensajes deshechos y recuperados: el aviso esperó y despierta', async () => {
    const end = launch('uno', 'A', engine.ask('A'))
    pass(1000)
    engine.finish('A')
    engine.edit('A')
    end()
    await polls()
    expect(engine.turns).toEqual([])
    engine.sessions.A!.reverted = null
    await polls()
    expect(engine.turns).toHaveLength(1)
  })
})

describe('motor que decide por turno', () => {
  beforeEach(() => {
    engine = new Engine(true)
    wake = boot()
  })

  describe('cambio de gestor de avisos', () => {
    const pair = (): void => {
      const turn = engine.ask('A')
      const one = launch('uno', 'A', turn)
      const two = launch('dos', 'A', turn)
      engine.finish('A')
      one()
      two()
    }

    it('si el resto de un envío parcial es rechazado, solo queda nota de lo que faltaba', async () => {
      pair()
      const send = vi
        .spyOn(engine, 'deliver')
        .mockImplementationOnce(async (a) => ({ state: 'wait', repeated: [a.ids[0]!] }))
        .mockRejectedValue(new WakeEngineError('rejected', '400'))
      await polls()
      expect(send).toHaveBeenCalledTimes(2)
      expect(engine.notes.map((n) => n.keys)).toEqual([['exit:bg_dos']])
      expect(engine.turns).toEqual([])
    })

    it('un acuse parcial después de parar no dispara el resto desde la cola antigua', async () => {
      pair()
      const send = vi.spyOn(engine, 'deliver').mockImplementationOnce(async (a) => {
        wake.stop()
        return { state: 'wait', repeated: [a.ids[0]!] }
      })
      await wake.poll()
      expect(send).toHaveBeenCalledTimes(1)
      expect(engine.turns).toEqual([])
    })

    it('un acuse tardío no puede compactar encima de la nueva bandeja', async () => {
      wake.stop()
      const inbox = file + '.pendientes'
      writeFileSync(inbox, '{"entregado":"anterior"}\n'.repeat(4999))
      wake = boot()
      const end = launch('uno', 'A', engine.ask('A'))
      engine.finish('A')
      end()
      let latest = ''
      vi.spyOn(engine, 'deliver').mockImplementationOnce(async () => {
        restart()
        const second = launch('dos', 'A', engine.ask('A'))
        engine.finish('A')
        engine.edit('A')
        second()
        await wake.poll()
        latest = readFileSync(inbox, 'utf8')
        return { state: 'turn' }
      })
      await wake.poll()
      expect(latest).toContain('exit:bg_dos')
      expect(readFileSync(inbox, 'utf8')).toBe(latest)
    })

    it.each(['turno', 'nota'])('parar al consultar el contexto impide emitir %s hasta el reinicio', async (mode) => {
      wake.stop()
      engine = new Engine(false)
      wake = boot()
      const end = launch('uno', 'A', engine.ask('A'))
      pass(1000)
      if (mode === 'turno') engine.finish('A')
      else engine.halt('A')
      end()
      const context = vi.spyOn(engine, 'lastContext').mockImplementationOnce(async () => {
        wake.stop()
        return null
      })
      await polls()
      expect(context).toHaveBeenCalledTimes(1)
      expect(engine.turns).toEqual([])
      expect(engine.notes).toEqual([])
      restart()
      await polls()
      expect(engine.turns.length).toBe(mode === 'turno' ? 1 : 0)
      expect(engine.notes.length).toBe(mode === 'nota' ? 1 : 0)
    })
  })

  describe('avisos de silencio que dejan de estar vigentes', () => {
    const quietJob = (name: string, turno: string) => {
      launch(name, 'A', turno)
      const job = live.at(-1)!
      const base = { id: job.id, command: job.command, sessionID: 'A', turno, startedAt: job.startedAt }
      return (event: 'possibly-stuck' | 'resumed' | 'stopped' | 'exited', episode?: number): void => {
        const done = event === 'stopped' || event === 'exited'
        const exitCode = event === 'exited' ? 0 : null
        const state: PanelJob['state'] = event === 'resumed' ? 'running' : event
        live = live.map((j) => (j.id === job.id ? { ...j, state, endedAt: done ? Date.now() : null, exitCode } : j))
        publish()
        const detail = done
          ? { type: 'exit', state, exitCode, signal: null, durationMs: Date.now() - job.startedAt, lastLines: [] }
          : event === 'resumed'
            ? { type: 'resumed' }
            : { type: 'possibly-stuck', repeat: 1, episode, idleMs: 900_000, quietMs: 900_000, lastLines: [] }
        appendFileSync(file, JSON.stringify({ ...base, ...detail, at: Date.now() }) + '\n')
      }
    }

    it.each(['stopped', 'exited', 'resumed'] as const)('tras espera y %s no se reenvía el atasco antiguo', async (event) => {
      const emit = quietJob('uno', engine.ask('A'))
      engine.finish('A')
      engine.edit('A')
      pass(900_000)
      emit('possibly-stuck')
      const send = vi.spyOn(engine, 'deliver')
      await wake.poll()
      expect(wake.stats.waiting).toBe(1)
      expect(send.mock.calls[0]![0].metadata.notices).toEqual(['possibly-stuck:bg_uno:1'])
      send.mockClear()
      pass(1000)
      emit(event)
      engine.sessions.A!.reverted = null
      await polls()
      const expected = event === 'exited' ? [['exit:bg_uno']] : []
      expect(send.mock.calls.map(([a]) => a.metadata.notices)).toEqual(expected)
      expect(engine.turns.map((t) => t.keys)).toEqual(expected)
      expect(engine.notes).toEqual([])
      expect(wake.stats).toMatchObject({ waiting: 0, retrying: 0, parked: 0, held: 0 })
    })

    it('tras reanudarse distingue otro silencio del mismo trabajo sin duplicar sus reintentos', async () => {
      const emit = quietJob('uno', engine.ask('A'))
      engine.finish('A')
      pass(900_000)
      emit('possibly-stuck')
      await wake.poll()
      engine.finish('A')
      emit('resumed')
      pass(900_000)
      emit('possibly-stuck', 2)
      emit('possibly-stuck', 2)
      engine.loseReply = 1
      await polls()
      expect(engine.turns.map((t) => t.keys)).toEqual([['possibly-stuck:bg_uno:1'], ['possibly-stuck:bg_uno:1:2']])
      expect(wake.stats.duplicates).toBe(2)
    })

    it('una lectura con reanudación y otro silencio conserva solo el nuevo', async () => {
      const emit = quietJob('uno', engine.ask('A'))
      engine.finish('A')
      pass(900_000)
      emit('possibly-stuck')
      emit('resumed')
      pass(900_000)
      emit('possibly-stuck', 2)
      await polls()
      expect(engine.turns.map((t) => t.keys)).toEqual([['possibly-stuck:bg_uno:1:2']])
    })

    it('si se reanuda antes de escribir la nota, esta ya no corresponde', async () => {
      const emit = quietJob('uno', engine.ask('A'))
      pass(900_000)
      emit('possibly-stuck')
      vi.spyOn(engine, 'deliver').mockRejectedValueOnce(new WakeEngineError('rejected', '400'))
      await wake.poll()
      expect(wake.stats.held).toBe(1)
      emit('resumed')
      engine.finish('A')
      await polls()
      expect(engine.notes).toEqual([])
      expect(wake.stats.held).toBe(0)
    })

    it('en una sola lectura la reanudación de uno conserva el atasco de otro del mismo turno', async () => {
      const turn = engine.ask('A')
      const one = quietJob('uno', turn)
      const two = quietJob('dos', turn)
      engine.finish('A')
      pass(900_000)
      one('possibly-stuck')
      two('possibly-stuck')
      pass(1000)
      one('resumed')
      await polls()
      expect(engine.turns.map((t) => t.keys)).toEqual([['possibly-stuck:bg_dos:1']])
      expect(engine.notes).toEqual([])
    })

    it('si se detiene el trabajo durante un envío fallido no se reintenta el atasco al volver la red', async () => {
      wake.stop()
      wake = boot({ batchWindowMs: 60_000 })
      const emit = quietJob('uno', engine.ask('A'))
      engine.finish('A')
      pass(900_000)
      emit('possibly-stuck')
      await wake.poll()
      let entered!: () => void
      let resume!: () => void
      const started = new Promise<void>((resolve) => {
        entered = resolve
      })
      const pending = new Promise<void>((resolve) => {
        resume = resolve
      })
      const send = vi.spyOn(engine, 'deliver').mockImplementationOnce(async () => {
        entered()
        await pending
        throw new WakeEngineError('failed', 'conexión cortada antes de guardar')
      })
      // El temporizador puede enviar mientras el sondeo lee un nuevo evento.
      const flight = wake.flushDue(true)
      await started
      try {
        pass(1000)
        emit('stopped')
        await wake.poll()
      } finally {
        resume()
        await flight
      }
      await wake.flushDue(true)
      expect(send).toHaveBeenCalledTimes(1)
      expect(engine.turns).toEqual([])
      expect(engine.notes).toEqual([])
      expect(wake.stats).toMatchObject({ waiting: 0, retrying: 0, parked: 0, held: 0 })
    })
  })

  it('no lee el historial, y con el turno en marcha el aviso entra en él sin esperar', async () => {
    const end = launch('uno', 'A', engine.ask('A'))
    end()
    await wake.poll()
    expect(engine.turns).toHaveLength(1)
    expect(engine.historyReads).toBe(0)
    expect(wake.stats).toMatchObject({ delivered: 1, prompts: 1, waiting: 0 })
  })

  it('una petición por turno: el detenido queda en nota y el otro despierta', async () => {
    const old = launch('viejo', 'A', engine.ask('A'))
    const old2 = launch('viejo2', 'A', engine.sessions.A!.messages[0]!.id)
    pass(1000)
    engine.halt('A')
    const fresh = launch('nuevo', 'A', engine.ask('A'))
    engine.finish('A')
    old()
    old2()
    fresh()
    await wake.poll()
    expect(engine.notes.map((n) => n.keys)).toEqual([['exit:bg_viejo', 'exit:bg_viejo2']])
    expect(engine.turns.map((t) => t.keys)).toEqual([['exit:bg_nuevo']])
  })

  it('respuesta cortada tras guardar, y un aviso más en el reintento: nada se repite', async () => {
    const turn = engine.ask('A')
    const one = launch('uno', 'A', turn)
    const two = launch('dos', 'A', turn)
    engine.finish('A')
    engine.loseReply = 1
    one()
    await wake.poll()
    expect(wake.stats.retrying).toBe(1)
    two()
    await polls()
    expect(engine.turns.map((t) => t.keys)).toEqual([['exit:bg_uno'], ['exit:bg_dos']])
    expect(wake.stats).toMatchObject({ retrying: 0, waiting: 0 })
  })

  it('el motor rechaza el turno de origen (400): una nota que lo dice, sin insistir ni despertar', async () => {
    const end = launch('uno', 'A', engine.ask('A'))
    engine.finish('A')
    const tries = vi.spyOn(engine, 'deliver').mockRejectedValue(new WakeEngineError('rejected', 'engine 400'))
    end()
    await polls(8)
    expect(tries).toHaveBeenCalledTimes(1)
    expect(engine.turns).toEqual([])
    expect(engine.notes).toHaveLength(1)
    expect(engine.notes[0]!.text).toContain('no se pudo comprobar')
  })

  it('si no se sabe todavía si el motor decide, se espera: no se recurre al historial', async () => {
    const end = launch('uno', 'A', engine.ask('A'))
    engine.halt('A')
    engine.healthFails = 2
    end()
    await polls()
    expect(engine.historyReads).toBe(0)
    expect(engine.notes).toHaveLength(1)
    expect(engine.turns).toEqual([])
  })
})

describe('motor sin soporte', () => {
  beforeEach(() => {
    engine = new Engine(false)
    wake = boot()
    wake.start()
  })

  it('un aviso guardado con turno por un motor más nuevo no se le manda por turno', async () => {
    const turn = engine.ask('A')
    engine.launch('A', 'bg_uno')
    engine.finish('A')
    appendFileSync(
      file,
      JSON.stringify({
        type: 'exit',
        id: 'bg_uno',
        command: 'x',
        state: 'exited',
        exitCode: 0,
        sessionID: 'A',
        turno: turn,
        startedAt: Date.now()
      }) + '\n'
    )
    await polls()
    expect(engine.turns).toHaveLength(1)
  })

  it('el reloj del equipo cambia una hora entre medias: el trabajo se reconoce por su id', async () => {
    const end = launch('uno', 'A', engine.ask('A'))
    pass(1000)
    engine.finish('A')
    pass(3_600_000)
    end()
    await polls()
    expect(engine.turns).toHaveLength(1)
    const late = launch('dos', 'B', engine.ask('B'))
    pass(1000)
    engine.halt('B')
    pass(-3_600_000)
    late()
    await polls()
    expect(engine.turns).toHaveLength(1)
    expect(engine.notes.map((n) => n.session)).toEqual(['B'])
  })

  it('un hueco en el seguimiento solo deja la duda si la persona escribió después', async () => {
    const one = launch('uno', 'A', engine.ask('A'))
    engine.observer!.connected()
    pass(1000)
    engine.finish('A')
    one()
    await polls()
    expect(engine.turns).toHaveLength(1)
    const two = launch('dos', 'B', engine.ask('B'))
    engine.observer!.connected()
    pass(3000)
    engine.finish('B')
    pass(3000)
    engine.ask('B')
    pass(3000)
    engine.finish('B')
    two()
    await polls()
    expect(engine.turns).toHaveLength(1)
    expect(engine.notes.map((n) => n.session)).toEqual(['B'])
    expect(engine.notes[0]!.text).toContain('no se pudo comprobar')
    expect(engine.notes[0]!.text).not.toContain('detuvo')
  })
})

describe('createSdkWakeEngine con un motor por HTTP', () => {
  let handler: (req: IncomingMessage, res: ServerResponse, body: string) => void
  let srv: ReturnType<typeof createServer>
  let sdk: WakeEngine
  const json = (res: ServerResponse, data: unknown, headers: Record<string, string> = {}): void => {
    res.writeHead(200, { 'content-type': 'application/json', ...headers })
    res.end(JSON.stringify(data))
  }
  beforeEach(async () => {
    wake = { stop() {} } as unknown as ShellBgWake
    vi.useRealTimers()
    srv = createServer((req, res) => {
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => handler(req, res, body))
    })
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok))
    sdk = createSdkWakeEngine({ baseUrl: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, authorization: 'Basic x' })
  })
  afterEach(() => {
    srv.closeAllConnections()
    srv.close()
  })

  it('reconoce el soporte y manda el aviso con los campos del contrato', async () => {
    let sent: Record<string, unknown> = {}
    const answers: unknown[] = [
      { estado: 'turno', messageID: 'm' },
      { estado: 'nota', messageID: 'm', motivo: 'detenido' },
      { estado: 'repetido' },
      { estado: 'espera', motivo: 'revertida' },
      { estado: 'espera', motivo: 'parcial', repetidos: ['k'] }
    ]
    handler = (req, res, body) => {
      if (req.url!.startsWith('/global/health')) return json(res, { healthy: true, version: 'x', capacidades: ['aviso-turno'] })
      expect(req.url).toMatch(/^\/session\/A\/prompt_async\?directory=/)
      sent = JSON.parse(body)
      json(res, answers.shift())
    }
    expect(await sdk.decides!()).toBe(true)
    const notice: TurnNotice = {
      sessionID: 'A',
      directory: '/p',
      ids: ['k', 'l'],
      origin: { sessionID: 'H', turn: 'msg_1' },
      text: 'despierta',
      metadata: { a: 1 },
      note: { text: 'nota', metadata: { note: true } },
      synthetic: false
    }
    const got: TurnNoticeResult[] = []
    for (let i = 0; i < 5; i++) got.push(await sdk.deliver!(notice))
    expect(got).toEqual([
      { state: 'turn' },
      { state: 'note' },
      { state: 'repeated' },
      { state: 'wait', repeated: [] },
      { state: 'wait', repeated: ['k'] }
    ])
    expect(sent).toEqual({
      parts: [{ type: 'text', text: 'despierta', metadata: { a: 1 } }],
      aviso: { ids: ['k', 'l'], sessionID: 'H', turno: 'msg_1', nota: { text: 'nota', metadata: { note: true } } }
    })
  })

  it.each([{ estado: ['turno'] }, { estado: 'constructor' }])('un estado de entrega desconocido no confirma el aviso %j', async (data) => {
    handler = (_req, res) => json(res, data)
    const send = sdk.deliver!({
      sessionID: 'A',
      directory: '/p',
      ids: ['k'],
      origin: { sessionID: 'A', turn: 'm' },
      text: 'despierta',
      metadata: {},
      note: { text: 'nota', metadata: {} },
      synthetic: false
    })
    await expect(send).rejects.toMatchObject({ reason: 'failed' })
  })

  it('el motor publicado no anuncia nada: sin soporte. Un error no se toma por «no»', async () => {
    let fail = true
    handler = (_req, res) => {
      if (!fail) return json(res, { healthy: true, version: '1.19.0-lazunox.41' })
      res.writeHead(503)
      res.end()
    }
    await expect(sdk.decides!()).rejects.toThrow()
    fail = false
    expect(await sdk.decides!()).toBe(false)
  })

  it('404 es «ya no existe»; otro error se reintenta', async () => {
    let status = 404
    handler = (_req, res) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end('{"name":"x"}')
    }
    const a = {
      sessionID: 'A',
      directory: '/p',
      ids: ['k'],
      origin: { sessionID: 'A', turn: 'm' },
      text: '',
      metadata: {},
      synthetic: false
    }
    const send = (): Promise<unknown> => sdk.deliver!({ ...a, note: { text: '', metadata: {} } })
    await expect(send()).rejects.toMatchObject({ reason: 'not-found' })
    status = 400
    await expect(send()).rejects.toMatchObject({ reason: 'rejected' })
    status = 500
    await expect(send()).rejects.toMatchObject({ reason: 'failed' })
  })

  it('sigue el historial por páginas hasta la respuesta que lanzó el trabajo', async () => {
    const all = Array.from({ length: 1500 }, (_, i) => ({
      info: { id: `m${i}`, role: i % 2 ? 'assistant' : 'user', time: { created: i * 10, completed: i * 10 + 5 }, finish: 'stop' },
      parts:
        i === 101
          ? [{ type: 'tool', tool: 'bgshell_start', state: { status: 'completed', output: '{"id":"bg_abc","state":"running"}' } }]
          : [{ type: 'text', text: 'x' }]
    }))
    let pages = 0
    handler = (req, res) => {
      const url = new URL(req.url!, 'http://x')
      if (url.pathname === '/session/status') return json(res, {})
      if (!url.pathname.endsWith('/message')) return json(res, { id: 'A', directory: '/p' })
      pages++
      const end = Number(url.searchParams.get('before') ?? all.length)
      const start = Math.max(0, end - Number(url.searchParams.get('limit')))
      json(res, all.slice(start, end), start > 0 ? { 'x-next-cursor': String(start) } : {})
    }
    // El reloj cambió: la hora del aviso es posterior a todo.
    const h = (await sdk.history('A', '/p', -1, ['bg_abc']))!
    expect(h.messages.find((m) => m.jobs?.includes('bg_abc'))?.created).toBe(1010)
    expect(h.complete).toBe(false)
    expect(h.messages[0]!.created).toBeLessThanOrEqual(1010)
    expect(pages).toBe(8)
    const whole = (await sdk.history('A', '/p', -1, ['bg_no_esta']))!
    expect([whole.complete, whole.messages.length]).toEqual([true, 1500])
  })

  it('avisa de los mensajes borrados al confirmar lo deshecho, no de los que borra una compactación', async () => {
    const event = (type: string, properties: unknown): string => `data: ${JSON.stringify({ payload: { type, properties } })}\n\n`
    handler = (req, res) => {
      if (req.url!.startsWith('/global/health')) return json(res, { healthy: true, version: 'x' })
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(event('server.connected', {}))
      res.write(event('message.removed', { sessionID: 'compactada', messageID: 'm' }))
      res.write(event('session.updated', { info: { id: 'editada', revert: { messageID: 'm' } } }))
      res.write(event('message.removed', { sessionID: 'editada', messageID: 'm' }))
      res.write(event('session.updated', { info: { id: 'editada' } }))
      res.write(event('message.removed', { sessionID: 'editada', messageID: 'n' }))
      res.write(event('fin', {}))
    }
    const seen: string[] = []
    const stop = new AbortController()
    const done = sdk.watch!({ connected: () => seen.push('conectado'), removed: (id) => seen.push(id) }, stop.signal)
    await vi.waitFor(() => expect(seen.length).toBeGreaterThanOrEqual(2))
    await new Promise((r) => setTimeout(r, 50))
    stop.abort()
    await done
    expect(seen).toEqual(['conectado', 'editada'])
  })
})
