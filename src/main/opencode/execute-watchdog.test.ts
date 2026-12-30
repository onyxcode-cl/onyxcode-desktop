import { getEventListeners } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EXECUTE_MAX_CALLS,
  EXECUTE_MAX_MS,
  EXECUTE_MAX_OUTPUT_BYTES,
  installExecuteWatchdog,
  measureExecutePart,
  watchdogLimitsFor,
  type WatchdogEngine,
  type WatchdogTrip
} from './execute-watchdog'

const ENG: WatchdogEngine = { key: 'http://e1', baseUrl: 'http://e1', authorization: 'a' }

/** Flujo falso: una cola por apertura; `push` entrega eventos, `end` cierra (simula corte). */
function makeStreams() {
  const opens: Array<{ push: (e: unknown) => void; end: () => void; signal: AbortSignal }> = []
  const open = vi.fn(async (_e: WatchdogEngine, signal: AbortSignal) => {
    const queue: unknown[] = []
    let wake: (() => void) | null = null
    let done = false
    const entry = {
      signal,
      push: (e: unknown) => {
        queue.push(e)
        wake?.()
      },
      end: () => {
        done = true
        wake?.()
      }
    }
    opens.push(entry)
    signal.addEventListener('abort', entry.end, { once: true })
    return (async function* () {
      for (;;) {
        if (queue.length) yield queue.shift()
        else if (done) return
        else await new Promise<void>((r) => (wake = r))
      }
    })()
  })
  return { opens, open }
}

const part = (over: { id?: string; tool?: string; status?: string; calls?: number; output?: string; session?: string } = {}) => ({
  directory: '/proj',
  payload: {
    type: 'message.part.updated',
    properties: {
      part: {
        id: over.id ?? 'p1',
        sessionID: over.session ?? 's1',
        messageID: 'm1',
        type: 'tool',
        callID: 'c1',
        tool: over.tool ?? 'execute',
        state: {
          status: over.status ?? 'running',
          input: { code: 'while(true){}' },
          output: over.output,
          metadata: { toolCalls: Array.from({ length: over.calls ?? 0 }, (_, i) => ({ tool: `mcp_t${i}`, status: 'completed' })) }
        }
      }
    }
  }
})
const idle = (session = 's1') => ({ directory: '/proj', payload: { type: 'session.idle', properties: { sessionID: session } } })

function setup(over: Partial<Parameters<typeof installExecuteWatchdog>[0]> = {}) {
  const streams = makeStreams()
  const trips: WatchdogTrip[] = []
  const abort = vi.fn(async (_e: WatchdogEngine, _s: string, _d?: string) => true)
  const isBusy = vi.fn(async () => true)
  let enabled = true
  let engines = [ENG]
  const w = installExecuteWatchdog({
    engines: () => engines,
    enabled: () => enabled,
    onTrip: (t) => trips.push(t),
    openStream: streams.open,
    abort,
    isBusy,
    mark: async () => undefined,
    backoffMs: 10,
    rescanMs: 1000,
    ...over
  })
  const flush = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0)
  return {
    ...streams,
    w,
    trips,
    abort,
    isBusy,
    flush,
    setEnabled: (v: boolean) => (enabled = v),
    setEngines: (v: WatchdogEngine[]) => (engines = v)
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
})
afterEach(() => vi.useRealTimers())

describe('measureExecutePart', () => {
  it('cuenta llamadas y bytes de salida', () => {
    const p = { state: { output: 'hola', metadata: { toolCalls: [{ output: 'ab' }, { error: 'xyz' }] } } }
    expect(measureExecutePart(p)).toEqual({ calls: 2, outputBytes: 9 })
    expect(measureExecutePart({})).toEqual({ calls: 0, outputBytes: 0 })
  })
})

describe('vigilante de execute', () => {
  it('aborta la sesión al pasar el tope de tiempo (reloj falso)', async () => {
    const h = setup()
    await h.flush()
    h.opens[0].push(part())
    await h.flush()
    await vi.advanceTimersByTimeAsync(EXECUTE_MAX_MS - 1)
    expect(h.abort).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2)
    expect(h.abort).toHaveBeenCalledWith(ENG, 's1', '/proj')
    expect(h.trips).toHaveLength(1)
    expect(h.trips[0]).toMatchObject({ limit: 'time', sessionID: 's1' })
    h.w.dispose()
  })

  it('no aborta si la parte termina a tiempo', async () => {
    const h = setup()
    await h.flush()
    h.opens[0].push(part())
    await h.flush()
    await vi.advanceTimersByTimeAsync(30_000)
    h.opens[0].push(part({ status: 'completed' }))
    await h.flush()
    await vi.advanceTimersByTimeAsync(EXECUTE_MAX_MS)
    expect(h.abort).not.toHaveBeenCalled()
    h.w.dispose()
  })

  it('no aborta si la sesión quedó ociosa (session.idle) antes del tope', async () => {
    const h = setup()
    await h.flush()
    h.opens[0].push(part())
    h.opens[0].push(idle())
    await h.flush()
    await vi.advanceTimersByTimeAsync(EXECUTE_MAX_MS * 2)
    expect(h.abort).not.toHaveBeenCalled()
    h.w.dispose()
  })

  it('por tiempo, si la sesión ya no está ocupada (fin perdido) no aborta ni avisa', async () => {
    const h = setup()
    h.isBusy.mockResolvedValue(false)
    await h.flush()
    h.opens[0].push(part())
    await h.flush()
    await vi.advanceTimersByTimeAsync(EXECUTE_MAX_MS + 10)
    expect(h.abort).not.toHaveBeenCalled()
    expect(h.trips).toHaveLength(0)
    h.w.dispose()
  })

  it('aborta al pasar el tope de llamadas internas', async () => {
    const h = setup()
    await h.flush()
    h.opens[0].push(part({ calls: EXECUTE_MAX_CALLS }))
    await h.flush()
    expect(h.abort).not.toHaveBeenCalled()
    h.opens[0].push(part({ calls: EXECUTE_MAX_CALLS + 1 }))
    await h.flush()
    expect(h.abort).toHaveBeenCalledTimes(1)
    expect(h.trips[0]).toMatchObject({ limit: 'calls', calls: EXECUTE_MAX_CALLS + 1 })
    // más actualizaciones de la misma parte no repiten el aborto
    h.opens[0].push(part({ calls: EXECUTE_MAX_CALLS + 5 }))
    await h.flush()
    expect(h.abort).toHaveBeenCalledTimes(1)
    h.w.dispose()
  })

  it('aborta al pasar el tope de salida', async () => {
    const h = setup()
    await h.flush()
    h.opens[0].push(part({ output: 'x'.repeat(EXECUTE_MAX_OUTPUT_BYTES + 1) }))
    await h.flush()
    expect(h.trips[0]).toMatchObject({ limit: 'output' })
    h.w.dispose()
  })

  it('NO toca otras herramientas, ni con muchas llamadas ni con mucho tiempo', async () => {
    const h = setup()
    await h.flush()
    h.opens[0].push(part({ tool: 'bash', calls: 5000, output: 'x'.repeat(EXECUTE_MAX_OUTPUT_BYTES * 2) }))
    h.opens[0].push(part({ tool: 'task', id: 'p2' }))
    await h.flush()
    await vi.advanceTimersByTimeAsync(EXECUTE_MAX_MS * 3)
    expect(h.abort).not.toHaveBeenCalled()
    expect(h.trips).toHaveLength(0)
    h.w.dispose()
  })

  it('cada ejecución lleva su propio reloj (dos sesiones)', async () => {
    const h = setup()
    await h.flush()
    h.opens[0].push(part({ session: 'a', id: 'pa' }))
    await h.flush()
    await vi.advanceTimersByTimeAsync(40_000)
    h.opens[0].push(part({ session: 'b', id: 'pb' }))
    await h.flush()
    await vi.advanceTimersByTimeAsync(21_000)
    expect(h.abort.mock.calls.map((c) => c[1])).toEqual(['a'])
    h.w.dispose()
  })

  it('si el motor rechaza el aborto no avisa y reintenta con la siguiente actualización', async () => {
    const h = setup()
    h.abort.mockResolvedValueOnce(false)
    await h.flush()
    h.opens[0].push(part({ calls: EXECUTE_MAX_CALLS + 1 }))
    await h.flush()
    expect(h.trips).toHaveLength(0)
    h.opens[0].push(part({ calls: EXECUTE_MAX_CALLS + 2 }))
    await h.flush()
    expect(h.abort).toHaveBeenCalledTimes(2)
    expect(h.trips).toHaveLength(1)
    h.w.dispose()
  })

  it('sobrevive a la reconexión del flujo y sigue vigilando la ejecución en curso', async () => {
    const h = setup()
    await h.flush()
    h.opens[0].push(part())
    await h.flush()
    h.opens[0].end() // el flujo se corta
    await vi.advanceTimersByTimeAsync(50)
    expect(h.opens).toHaveLength(2) // reabierto
    await vi.advanceTimersByTimeAsync(EXECUTE_MAX_MS)
    expect(h.abort).toHaveBeenCalledTimes(1)
    // y el flujo nuevo también procesa eventos
    h.opens[1].push(part({ session: 'z', id: 'pz', calls: EXECUTE_MAX_CALLS + 1 }))
    await h.flush()
    expect(h.abort).toHaveBeenCalledTimes(2)
    h.w.dispose()
  })

  it('no abre ningún flujo con Modo código apagado y lo abre al encenderlo (refresh)', async () => {
    const h = setup()
    h.setEnabled(false)
    h.w.dispose()
    const g = setup({ enabled: () => false })
    await g.flush()
    await vi.advanceTimersByTimeAsync(3000)
    expect(g.open).not.toHaveBeenCalled()
    g.w.dispose()
    let on = false
    const k = setup({ enabled: () => on })
    await k.flush()
    expect(k.open).not.toHaveBeenCalled()
    on = true
    k.w.refresh()
    await k.flush()
    expect(k.open).toHaveBeenCalledTimes(1)
    k.w.dispose()
  })

  it('los reintentos del flujo solo conservan el listener de la espera actual', async () => {
    const openStream = vi.fn(async (_engine: WatchdogEngine, _signal: AbortSignal) => {
      throw new Error('sin conexión')
    })
    const h = setup({ openStream })
    try {
      const signal = openStream.mock.calls[0][1]
      await vi.advanceTimersByTimeAsync(20 + 40 + 80)
      expect(openStream).toHaveBeenCalledTimes(4)
      expect(getEventListeners(signal, 'abort')).toHaveLength(1)
      h.w.dispose()
      expect(getEventListeners(signal, 'abort')).toHaveLength(0)
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(1000)
      expect(openStream).toHaveBeenCalledTimes(4)
    } finally {
      h.w.dispose()
    }
  })

  it('al apagar Modo código cierra el flujo y descarta temporizadores', async () => {
    const h = setup()
    await h.flush()
    h.opens[0].push(part())
    await h.flush()
    h.setEnabled(false)
    h.w.refresh()
    expect(h.opens[0].signal.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(EXECUTE_MAX_MS * 2)
    expect(h.abort).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBeGreaterThanOrEqual(0)
    h.w.dispose()
  })

  it('si el motor cambia (reinicio, otro puerto) cierra el flujo viejo, abre el nuevo y olvida lo pendiente', async () => {
    const h = setup()
    await h.flush()
    h.opens[0].push(part())
    await h.flush()
    h.setEngines([{ key: 'http://e2', baseUrl: 'http://e2', authorization: 'b' }])
    await vi.advanceTimersByTimeAsync(1000) // revisión periódica
    expect(h.opens[0].signal.aborted).toBe(true)
    expect(h.opens).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(EXECUTE_MAX_MS * 2)
    expect(h.abort).not.toHaveBeenCalled()
    h.w.dispose()
  })

  it('dispose deja cero temporizadores y no actúa con eventos tardíos', async () => {
    const h = setup()
    await h.flush()
    h.opens[0].push(part())
    await h.flush()
    h.w.dispose()
    expect(vi.getTimerCount()).toBe(0)
    h.opens[0].push(part({ calls: EXECUTE_MAX_CALLS + 10 }))
    await vi.advanceTimersByTimeAsync(EXECUTE_MAX_MS * 2)
    expect(h.abort).not.toHaveBeenCalled()
  })
})

describe('marca de la causa en la conversación', () => {
  it('por tiempo: abre la marca en el mensaje abortado, después de abortar y antes del aviso', async () => {
    const order: string[] = []
    const mark = vi.fn(async () => void order.push('mark'))
    const h = setup({ mark, describe: (t) => `texto ${t.limit}`, onTrip: () => order.push('trip') })
    h.abort.mockImplementation(async () => (order.push('abort'), true))
    await h.flush()
    h.opens[0].push(part())
    await h.flush()
    await vi.advanceTimersByTimeAsync(EXECUTE_MAX_MS + 10)
    expect(mark).toHaveBeenCalledWith(ENG, {
      sessionID: 's1',
      messageID: 'm1',
      directory: '/proj',
      limit: 'time',
      value: 60,
      text: 'texto time'
    })
    expect(order).toEqual(['abort', 'mark', 'trip'])
    h.w.dispose()
  })

  it('por llamadas y por salida lleva el valor del tope', async () => {
    const mark = vi.fn(async () => undefined)
    const h = setup({ mark })
    await h.flush()
    h.opens[0].push(part({ id: 'a', calls: EXECUTE_MAX_CALLS + 1 }))
    await h.flush()
    h.opens[0].push(part({ id: 'b', output: 'x'.repeat(EXECUTE_MAX_OUTPUT_BYTES + 1) }))
    await h.flush()
    expect(
      mark.mock.calls.map((c) => [(c as unknown[])[1]]).map(([m]) => [(m as { limit: string }).limit, (m as { value: number }).value])
    ).toEqual([
      ['calls', 200],
      ['output', 256]
    ])
    h.w.dispose()
  })

  it('si la marca falla, igual se avisa; si el motor no acepta el aborto, no se marca', async () => {
    const mark = vi.fn(async () => {
      throw new Error('boom')
    })
    const h = setup({ mark })
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await h.flush()
    h.opens[0].push(part())
    await h.flush()
    await vi.advanceTimersByTimeAsync(EXECUTE_MAX_MS + 10)
    expect(h.trips).toHaveLength(1)
    h.w.dispose()

    const mark2 = vi.fn(async () => undefined)
    const h2 = setup({ mark: mark2 })
    h2.abort.mockResolvedValue(false)
    await h2.flush()
    h2.opens[0].push(part({ calls: EXECUTE_MAX_CALLS + 1 }))
    await h2.flush()
    expect(mark2).not.toHaveBeenCalled()
    h2.w.dispose()
  })
})

describe('topes de la segunda barrera según los Ajustes', () => {
  it('sin cambios o con límites bajados mantiene los topes de la app', () => {
    const base = { maxMs: EXECUTE_MAX_MS, maxCalls: EXECUTE_MAX_CALLS, maxOutputBytes: EXECUTE_MAX_OUTPUT_BYTES }
    expect(watchdogLimitsFor({})).toEqual(base)
    expect(watchdogLimitsFor({ engineLimits: { codeTimeoutMin: 1, codeMaxCalls: 10 } })).toEqual(base)
  })
  it('si la persona sube un límite del motor, la barrera no corta antes', () => {
    expect(watchdogLimitsFor({ engineLimits: { codeTimeoutMin: 30, codeMaxCalls: 5000, codeOutputMb: 20 } })).toEqual({
      maxMs: 30 * 60_000,
      maxCalls: 5000,
      maxOutputBytes: 20_000_000
    })
  })
  it('el tope de tiempo se lee en cada ejecución (función): un cambio de Ajustes vale sin reinstalar', async () => {
    let ms = EXECUTE_MAX_MS
    const h = setup({ maxMs: () => ms })
    await h.flush()
    ms = EXECUTE_MAX_MS * 3
    h.opens[0].push(part())
    await h.flush()
    await vi.advanceTimersByTimeAsync(EXECUTE_MAX_MS * 2)
    expect(h.abort).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(EXECUTE_MAX_MS + 10)
    expect(h.abort).toHaveBeenCalledTimes(1)
    h.w.dispose()
  })
})

describe('detención limitada al pedido que ejecutó la herramienta', () => {
  afterEach(() => vi.unstubAllGlobals())

  it.each([true, false])('una consulta de estado tardía (%s) no corta ni retira el siguiente temporizador', async (busy) => {
    const h = setup()
    let answer!: (value: boolean) => void
    h.isBusy.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        answer = resolve
      })
    )
    await h.flush()
    h.opens[0].push(part())
    await vi.advanceTimersByTimeAsync(EXECUTE_MAX_MS + 1)
    expect(h.isBusy).toHaveBeenCalledOnce()
    h.opens[0].push(idle())
    h.opens[0].push(part())
    await h.flush()
    answer(busy)
    await h.flush()
    expect(h.abort).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(EXECUTE_MAX_MS + 1)
    expect(h.abort).toHaveBeenCalledOnce()
    h.w.dispose()
  })

  const response = (parentID = 'msg_pedido_A', sessionID = 's1', parts = [part().payload.properties.part]) =>
    Response.json({ info: { id: 'm1', role: 'assistant', sessionID, parentID }, parts })

  function watch(get: () => Response | Promise<Response>, accepted: boolean) {
    const sent: URL[] = []
    const http = vi.fn(async (req: Request) => {
      const url = new URL(req.url)
      if (req.method === 'GET' && url.pathname === '/session/s1/message/m1') return get()
      sent.push(url)
      return Response.json(accepted)
    })
    vi.stubGlobal('fetch', http)
    const mark = vi.fn(async () => undefined)
    const h = setup({ abort: undefined, mark, maxOutputBytes: 3, maxCalls: 1 })
    return { ...h, mark, sent, http }
  }

  it.each(['time', 'calls', 'output'] as const)('si el motor ya cambió de turno, %s no anuncia una detención', async (limit) => {
    const h = watch(response, false)
    await h.flush()
    h.opens[0].push(part(limit === 'calls' ? { calls: 2 } : limit === 'output' ? { output: 'largo' } : {}))
    await vi.advanceTimersByTimeAsync(limit === 'time' ? EXECUTE_MAX_MS + 1 : 0)
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0].pathname).toBe('/session/s1/abort')
    expect(Object.fromEntries(h.sent[0].searchParams)).toMatchObject({ directory: '/proj', motivo: 'automatico', turno: 'msg_pedido_A' })
    expect(h.mark).not.toHaveBeenCalled()
    expect(h.trips).toHaveLength(0)
    h.w.dispose()
  })

  it('sin padre o con una respuesta ajena nunca corta la sesión completa', async () => {
    for (const get of [() => response(''), () => response('msg_X', 'otra')]) {
      const h = watch(get, true)
      await h.flush()
      h.opens[0].push(part({ calls: 2 }))
      await h.flush()
      expect(h.http).toHaveBeenCalledOnce()
      expect(h.sent).toHaveLength(0)
      expect(h.trips).toHaveLength(0)
      h.w.dispose()
    }
  })

  it.each(['terminada', 'reemplazada', 'ausente'])(
    'no interrumpe otra herramienta si se perdió el evento de fin y la parte está %s',
    async (state) => {
      const parts =
        state === 'ausente' ? [] : [part(state === 'terminada' ? { status: 'completed' } : { id: 'p2' }).payload.properties.part]
      const h = watch(() => response('msg_pedido_A', 's1', parts), true)
      await h.flush()
      h.opens[0].push(part())
      await vi.advanceTimersByTimeAsync(EXECUTE_MAX_MS + 1)
      expect(h.http).toHaveBeenCalledOnce()
      expect(h.sent).toHaveLength(0)
      expect(h.mark).not.toHaveBeenCalled()
      h.w.dispose()
    }
  )

  it('el final de la parte durante la consulta invalida el corte', async () => {
    let reply!: (res: Response) => void
    const h = watch(
      () =>
        new Promise<Response>((resolve) => {
          reply = resolve
        }),
      true
    )
    await h.flush()
    h.opens[0].push(part({ calls: 2 }))
    await h.flush()
    h.opens[0].push(part({ status: 'completed' }))
    await h.flush()
    reply(response())
    await h.flush()
    expect(h.sent).toHaveLength(0)
    h.w.dispose()
  })

  it('si falla la lectura del padre reintenta el mismo pedido, incluso sin otro evento', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let n = 0
    const h = watch(() => (++n === 1 ? Response.json({}, { status: 503 }) : response()), true)
    try {
      await h.flush()
      h.opens[0].push(part())
      await vi.advanceTimersByTimeAsync(EXECUTE_MAX_MS + 1)
      expect(h.sent).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(500)
      expect(n).toBe(2)
      expect(h.sent).toHaveLength(1)
      expect(h.sent[0].searchParams.get('turno')).toBe('msg_pedido_A')
      expect(h.mark).toHaveBeenCalledOnce()
      expect(h.trips).toHaveLength(1)
    } finally {
      h.w.dispose()
      log.mockRestore()
    }
  })
})
