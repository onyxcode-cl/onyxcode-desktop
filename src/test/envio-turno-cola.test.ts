/**
 * F8-B521: un envío que se adelanta a la cola sale solo. Los demás esperan a que acabe ESE turno, aunque el reposo del turno cortado llegue
 * antes, después o repetido, y la cola nunca queda atascada. El motor simulado guarda los turnos y emite `busy` e `idle` como el real; cada
 * caso decide cuándo llega cada aviso. Usamos el entorno Node de setup.ts para que Request y AbortSignal sean compatibles en el SDK.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOpencodeClient } from '@opencode-ai/sdk/v2/client'
import { assistantMessage, makeSession, resetEventIds, sessionCreated, textPart, userMessage } from './fixtures/events'

vi.mock('../renderer/src/lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

const D = '/proyecto/uno'
const MODEL = { providerID: 'p', modelID: 'm' }
type Info = { id: string; role: string; parentID?: string; time: { created: number; completed?: number }; error?: unknown }

let useCode: typeof import('../renderer/src/features/code/impl/store').useCode
let useServer: typeof import('../renderer/src/stores/server').useServer
let sent: string[]
let ops: string[]
let history: Info[]
/** Lo que el motor contesta en `/session/status`. */
let state: 'busy' | 'idle'
let onAbort: () => Promise<unknown> | unknown
let onPrompt: (text: string) => Promise<unknown> | unknown
let events = 0

const status = (type: 'busy' | 'idle'): void =>
  useCode
    .getState()
    .applyEvent({ id: `e${++events}`, type: 'session.status', properties: { sessionID: 's1', status: { type } } } as never, D)
const idleEvent = (): void =>
  useCode.getState().applyEvent({ id: `e${++events}`, type: 'session.idle', properties: { sessionID: 's1' } } as never, D)
/** El motor avisa del reposo con los dos eventos. */
const idle = (): void => {
  status('idle')
  idleEvent()
}
const user = (id: string): void => void history.push(userMessage(id, 's1') as never)
const answer = (parentID: string, error?: string): void =>
  void history.push(
    assistantMessage(`${parentID}z`, 's1', {
      parentID,
      time: { created: 1, completed: 2 },
      ...(error ? { error: { name: error } } : {})
    } as never) as never
  )
const queue = (): string[] => (useCode.getState().queue.s1 ?? []).map((m) => m.text)
const settle = (ms = 60): Promise<void> => new Promise((r) => setTimeout(r, ms))
/** El turno del último pedido empieza y acaba con normalidad. */
const runTurn = (): void => {
  status('busy')
  answer(history.findLast((m) => m.role === 'user')!.id)
  state = 'idle'
  idle()
}

beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  globalThis.sessionStorage?.clear()
  resetEventIds()
  sent = []
  ops = []
  history = []
  state = 'busy'
  user('msg_1')
  onAbort = () => {
    answer('msg_1', 'MessageAbortedError')
    state = 'idle'
  }
  onPrompt = () => undefined
  ;({ useCode } = await import('../renderer/src/features/code/impl/store'))
  ;({ useServer } = await import('../renderer/src/stores/server'))
  useServer.setState({ client: newClient() })
  useCode.setState({ directory: D, activeSessionID: 's1', agent: 'build', openDirectories: [D], trustedFolders: [D] })
  useCode.getState().applyEvent(sessionCreated(makeSession('s1', D)).event, D)
  useCode.getState().setModel(MODEL)
  useCode.setState({
    activeSessionID: 's1',
    runState: { s1: 'busy' },
    messages: { s1: [{ info: userMessage('msg_1', 's1'), parts: [textPart('p1', 'msg_1', 's1', 'original')] }] }
  })
  useCode.getState().enqueue('s1', 'primero')
  useCode.getState().enqueue('s1', 'segundo')
})
afterEach(() => {
  useServer.setState({ client: null })
  vi.restoreAllMocks()
})

function newClient(recorte?: Response) {
  return createOpencodeClient({
    baseUrl: 'http://local.invalid',
    fetch: (async (req: Request) => {
      const path = new URL(req.url).pathname
      if (path === '/session/status') return Response.json(state === 'busy' ? { s1: { type: 'busy' } } : {})
      if (path === '/session' && req.method === 'GET') return Response.json([makeSession('s1', D)])
      if (path.endsWith('/message')) return Response.json(history.map((info) => ({ info, parts: [] })))
      if (path.endsWith('/abort')) {
        ops.push('abort')
        return ((await onAbort()) as Response) ?? Response.json(true)
      }
      if (path.endsWith('/prompt_async')) {
        const text = (await req.json()).parts.find((p: { type: string }) => p.type === 'text').text as string
        ops.push(text)
        const reply = await onPrompt(text)
        if (reply) return reply as Response
        sent.push(text)
        user(`msg_${history.length + 1}`)
        return new Response(null, { status: 204 })
      }
      if (path.endsWith('/revert')) {
        ops.push('revert')
        if (recorte) return recorte
        const { messageID } = await req.json()
        return Response.json(makeSession('s1', D, { revert: { messageID } }))
      }
      if (path.endsWith('/unrevert')) {
        ops.push('unrevert')
        return Response.json(makeSession('s1', D))
      }
      if (req.method === 'PATCH') return Response.json({ ...makeSession('s1', D), permission: (await req.json()).permission })
      return Response.json([])
    }) as typeof fetch
  })
}

const VIA: Record<string, { text: string; rest: string[]; go: () => Promise<boolean> }> = {
  'Enviar ahora desde la cola': {
    text: 'segundo',
    rest: ['primero'],
    go: () => useCode.getState().sendQueuedNow('s1', useCode.getState().queue.s1[1].id)
  },
  'Enviar ahora desde la caja': { text: 'urgente', rest: ['primero', 'segundo'], go: () => useCode.getState().sendNow('urgente') },
  'editar y reintentar': { text: 'editado', rest: ['primero', 'segundo'], go: () => useCode.getState().editAndRetry('msg_1', 'editado') }
}
const rejected = (code = 503): Response => Response.json({ name: 'UnknownError', data: { message: 'No se guardó.' } }, { status: code })

it.each(['sin marca', 'parcial'])('una sesión %s tras editar conserva el historial y los pendientes', async (caso) => {
  const marca = caso === 'parcial' ? { revert: { messageID: 'msg_1', partID: 'p1' } } : {}
  useServer.setState({ client: newClient(Response.json(makeSession('s1', D, marca))) })
  const original = useCode.getState().messages.s1
  expect(await useCode.getState().editAndRetry('msg_1', 'editado')).toBe(false)
  await settle()
  expect(ops).toEqual(['abort', 'revert'])
  expect(useCode.getState().messages.s1).toBe(original)
  expect(queue()).toEqual(['primero', 'segundo'])
})

describe.each(Object.entries(VIA))('%s', (_name, { text, rest, go }) => {
  /** Tras el envío: solo salió el elegido; al acabar su turno sale el siguiente, y así hasta vaciar la cola. */
  const drains = async (): Promise<void> => {
    await settle()
    expect([sent, queue()]).toEqual([[text], rest])
    for (let n = 1; n <= rest.length; n++) {
      runTurn()
      await vi.waitFor(() => expect(sent).toEqual([text, ...rest.slice(0, n)]))
      await settle()
      expect([sent, queue()]).toEqual([[text, ...rest.slice(0, n)], rest.slice(n)])
    }
    runTurn()
    await settle()
    expect([sent.length, useCode.getState().runState.s1]).toEqual([1 + rest.length, 'idle'])
  }

  const stop = onAbortDefault
  const MOMENTS: Record<string, () => void> = {
    'antes de que responda abort': () => {
      onAbort = async () => {
        stop()
        idle()
        await settle(10)
      }
    },
    'justo después de abort': () => {
      onAbort = () => {
        stop()
        setTimeout(idle, 0)
      }
    },
    'con el pedido nuevo en vuelo': () => {
      onPrompt = async (sentText) => {
        if (sentText === text) idle()
        await settle(5)
      }
    },
    'con el pedido nuevo ya aceptado': () => {
      onPrompt = (sentText) => void (sentText === text && setTimeout(idle, 20))
    },
    'dos veces, antes y después de aceptarlo': () => {
      onAbort = () => {
        stop()
        idle()
      }
      onPrompt = (sentText) => {
        if (sentText !== text) return
        setTimeout(idle, 5)
        setTimeout(idle, 25)
      }
    },
    nunca: () => undefined
  }
  it.each(Object.keys(MOMENTS))('el reposo del turno cortado llega %s', async (when) => {
    MOMENTS[when]()
    expect(await go()).toBe(true)
    await drains()
  })

  it('el turno nuevo empieza y acaba antes de que se confirme el envío', async () => {
    onPrompt = async (sentText) => {
      if (sentText !== text) return
      user('msg_5')
      runTurn()
      await settle(5)
      history.pop() // el pedido lo vuelve a anotar el motor simulado al contestar
      history.pop()
    }
    expect(await go()).toBe(true)
    await vi.waitFor(() => expect(sent).toEqual([text, rest[0]]))
    await settle()
    expect([sent, queue()]).toEqual([[text, rest[0]], rest.slice(1)])
  })

  it('el turno nuevo acaba y sus avisos se pierden: lo acredita su respuesta', async () => {
    onPrompt = (sentText) =>
      void (
        sentText === text &&
        setTimeout(() => {
          answer(history.findLast((m) => m.role === 'user')!.id)
          idle() // el del turno cortado, con el nuevo ya terminado y sin `busy`
        }, 10)
      )
    expect(await go()).toBe(true)
    await vi.waitFor(() => expect(sent).toEqual([text, rest[0]]))
    await settle()
    expect(queue()).toEqual(rest.slice(1))
  })

  it('no llega ningún aviso: la cola sigue al reconectar', async () => {
    expect(await go()).toBe(true)
    await useCode.getState().loadSessions(D)
    await settle()
    expect([sent, queue()]).toEqual([[text], rest]) // aceptado, sin empezar
    answer(history.findLast((m) => m.role === 'user')!.id)
    await useCode.getState().loadSessions(D)
    await vi.waitFor(() => expect(sent).toEqual([text, rest[0]]), { timeout: 3000 })
  })

  it('el motor falla antes de empezar el turno: la cola sigue', async () => {
    onPrompt = (sentText) => {
      if (sentText !== text) return
      const error = { name: 'UnknownError', data: { message: 'x' } }
      setTimeout(
        () => useCode.getState().applyEvent({ id: 'err', type: 'session.error', properties: { sessionID: 's1', error } } as never, D),
        10
      )
    }
    expect(await go()).toBe(true)
    await vi.waitFor(() => expect(sent).toEqual([text, rest[0]]))
  })

  it('con abort rechazado al terminar el turno, solo Enviar ahora se adelanta a la cola', async () => {
    onAbort = () => {
      state = 'idle'
      return rejected(500)
    }
    if (text === 'editado') {
      // La edición exige una parada confirmada. El reposo posterior libera los pendientes, sin recortar el historial.
      const messages = useCode.getState().messages.s1
      expect(await go()).toBe(false)
      expect(ops).toEqual(['abort'])
      expect(useCode.getState().messages.s1).toBe(messages)
      expect(useCode.getState().errors.s1).toBeTruthy()
      expect([sent, queue()]).toEqual([[], rest])
      idle()
      await vi.waitFor(() => expect(sent).toEqual([rest[0]]))
      runTurn()
      await vi.waitFor(() => expect(sent).toEqual(rest))
      expect(queue()).toEqual([])
      return
    }
    expect(await go()).toBe(true)
    await drains()
  })

  it('envío rechazado: no se pierde, no se repite, se ve el motivo y la cola sigue', async () => {
    onPrompt = (sentText) => (sentText === text ? rejected() : undefined)
    expect(await go()).toBe(false)
    await vi.waitFor(() => expect(sent).toEqual([rest[0]]))
    await settle()
    expect(ops.filter((op) => op === text)).toHaveLength(1)
    if (text === 'editado') expect(ops).toEqual(['abort', 'revert', text, 'unrevert', rest[0]])
    expect(JSON.stringify(useCode.getState().errors.s1)).toContain('No se guardó.')
    expect(queue()).toEqual(text === 'segundo' ? ['segundo'] : rest.slice(1))
    idle() // el del turno cortado
    await settle()
    expect(sent).toEqual([rest[0]])
  })

  it('envío rechazado con el turno viejo todavía en marcha: la cola espera a su reposo', async () => {
    if (text === 'editado') return // editar espera antes al reposo del motor
    onAbort = () => rejected(500)
    onPrompt = (sentText) => (sentText === text ? rejected() : undefined)
    expect(await go()).toBe(false)
    await settle()
    expect([sent, useCode.getState().runState.s1]).toEqual([[], 'busy'])
    state = 'idle'
    idle()
    await vi.waitFor(() => expect(sent).toEqual([rest[0]]))
  })

  it('proyecto cerrado a mitad: no sale nada y todo queda sin enviar', async () => {
    onAbort = () => {
      stop()
      useCode.getState().closeOneProject(D)
    }
    expect(await go()).toBe(false)
    await settle()
    expect([sent, [...queue()].sort()]).toEqual([[], ['primero', 'segundo']])
    expect(useCode.getState().queue.s1.every((m) => m.held)).toBe(true)
  })

  it('Detener antes de que el motor confirme el turno nuevo: la cola sigue', async () => {
    expect(await go()).toBe(true)
    await useCode.getState().abort('s1')
    await vi.waitFor(() => expect(sent).toEqual([text, rest[0]]))
    await settle()
    expect(queue()).toEqual(rest.slice(1))
  })
})

function onAbortDefault(): void {
  answer('msg_1', 'MessageAbortedError')
  state = 'idle'
}

describe('dos «Enviar ahora» seguidos', () => {
  it.each(['antes', 'después'])('salen los dos, en orden y una vez, y la cola espera (reposo %s)', async (when) => {
    onAbort = async () => {
      onAbortDefault()
      if (when === 'antes') idle()
      else setTimeout(idle, 0)
      await settle(5)
    }
    onPrompt = () => settle(5)
    useCode.getState().enqueue('s1', 'tercero')
    const [, second, third] = useCode.getState().queue.s1
    const s = useCode.getState()
    expect(
      await Promise.all([s.sendQueuedNow('s1', third.id), s.sendQueuedNow('s1', second.id), s.sendQueuedNow('s1', second.id)])
    ).toEqual([true, true, false])
    await settle()
    // Un solo corte: el segundo no detiene al primero, que se acaba de aceptar.
    expect([ops, queue()]).toEqual([['abort', 'tercero', 'segundo'], ['primero']])
    runTurn()
    await vi.waitFor(() => expect(sent).toEqual(['tercero', 'segundo', 'primero']))
  })

  it('si se rechazan los dos, la cola sigue', async () => {
    onPrompt = (text) => (text.startsWith('u') ? rejected() : undefined)
    const s = useCode.getState()
    expect(await Promise.all([s.sendNow('u1'), s.sendNow('u2')])).toEqual([false, false])
    await vi.waitFor(() => expect(sent).toEqual(['primero']))
    expect([ops, queue()]).toEqual([['abort', 'u1', 'u2', 'primero'], ['segundo']])
  })

  it('con el primero ya trabajando, el segundo sí lo interrumpe', async () => {
    expect(await useCode.getState().sendNow('u1')).toBe(true)
    status('busy')
    expect(await useCode.getState().sendNow('u2')).toBe(true)
    idle()
    await settle()
    expect([ops, queue()]).toEqual([
      ['abort', 'u1', 'abort', 'u2'],
      ['primero', 'segundo']
    ])
  })
})
