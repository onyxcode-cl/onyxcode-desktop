import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { outputView } from '@shared/terminal-capture'
import {
  assistantMessage,
  makeSession,
  resetEventIds,
  sessionCreated,
  statusBusy,
  statusIdle,
  userMessage
} from '../../../../../test/fixtures/events'

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
vi.mock('./panels/terminalRegistry', () => ({}))
const D = '/work/code'
const MODEL = { providerID: 'opencode', modelID: 'nuevo' }
const IMG = { id: 'a1', name: 'captura.png', mime: 'image/png', url: 'data:image/png;base64,AAAA' }
let code: typeof import('./store').useCode
let abort: ReturnType<typeof vi.fn>
let prompt: ReturnType<typeof vi.fn>
let eventId = 0
const state = () => code.getState()
const status = (type: 'busy' | 'idle' | 'retry') =>
  state().applyEvent(
    {
      id: `retry-test-${++eventId}`,
      type: 'session.status',
      properties: { sessionID: 's1', status: { type, attempt: 1, message: 'quota exhausted', next: Date.now() + 900_000 } }
    } as never,
    D
  )
const queued = () => (state().queue.s1 ?? []).map((m) => m.text)
const sent = () => prompt.mock.calls.map(([p]) => p.parts[0].text)

beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  resetEventIds()
  ;({ useCode: code } = await import('./store'))
  const { useServer } = await import('../../../stores/server')
  abort = vi.fn(async () => {
    // Ambos avisos de fin pueden llegar mientras se espera la respuesta de abort.
    status('idle')
    state().applyEvent({ id: `abort-idle-${++eventId}`, type: 'session.idle', properties: { sessionID: 's1' } } as never, D)
    return { data: true }
  })
  prompt = vi.fn(async () => ({ data: {} }))
  useServer.setState({
    client: {
      session: {
        abort,
        promptAsync: prompt,
        update: async (p: { sessionID: string; permission: unknown }) => ({ data: { id: p.sessionID, permission: p.permission } })
      }
    } as never
  })
  code.setState({ directory: D, activeSessionID: 's1' })
  state().applyEvent(sessionCreated(makeSession('s1', D)).event, D)
})

describe('Detener durante la preparación en Code', () => {
  afterEach(() => vi.restoreAllMocks())

  async function pauseMemory() {
    const bridge = await import('../../tasks/bridge')
    const memory = await import('./learned-memory-store')
    vi.spyOn(bridge, 'hasTasksBridge').mockReturnValue(true)
    const release = Promise.withResolvers<Awaited<ReturnType<typeof memory.readCodeLearnedMemory>>>()
    const read = vi.spyOn(memory, 'readCodeLearnedMemory').mockReturnValueOnce(release.promise)
    const sending = state().send('anterior')
    await vi.waitFor(() => expect(read).toHaveBeenCalled())
    return { sending, finish: () => release.resolve({ learnedUser: null, learnedProject: null }) }
  }

  it('un envío detenido mientras se lee la memoria no se despacha ni pisa el siguiente', async () => {
    const { sending, finish } = await pauseMemory()
    expect(state().runState.s1).toBe('busy')
    await state().abort('s1')
    expect(await state().send('nuevo')).toBe(true)
    finish()
    expect(await sending).toBe(false)
    expect(sent()).toEqual(['nuevo'])
    expect(state().runState.s1).toBe('busy')
    expect(state().errors.s1).toBeFalsy()
  })

  it('Detener antes de terminar de resolver el modelo también invalida el envío', async () => {
    const sending = state().send('anterior')
    await state().abort('s1')
    expect(await sending).toBe(false)
    expect(sent()).toEqual([])
    expect(await state().send('nuevo')).toBe(true)
  })

  it('Detener otra sesión conserva el envío', async () => {
    state().applyEvent(sessionCreated(makeSession('s2', D)).event, D)
    const { sending, finish } = await pauseMemory()
    abort.mockResolvedValueOnce({ data: true })
    await state().abort('s2')
    finish()
    expect(await sending).toBe(true)
    expect(sent()).toEqual(['anterior'])
  })

  it('un cambio de cliente durante la preparación impide enviar a cualquiera de los dos', async () => {
    const { useServer } = await import('../../../stores/server')
    const { sending, finish } = await pauseMemory()
    const nuevo = vi.fn()
    useServer.setState({ client: { session: { promptAsync: nuevo } } as never })
    finish()
    expect(await sending).toBe(false)
    expect(prompt).not.toHaveBeenCalled()
    expect(nuevo).not.toHaveBeenCalled()
  })

  it('un comando del servidor en preparación no reanuda la conversación tras Detener', async () => {
    const { useServer } = await import('../../../stores/server')
    const client = useServer.getState().client!
    const command = vi.fn(async () => ({ data: {} }))
    const release = Promise.withResolvers<{ data: ReturnType<typeof makeSession> }>()
    const update = vi.fn(() => release.promise)
    Object.assign(client.session, { command, update })
    const sending = state().runCommand('revisar', '')
    await vi.waitFor(() => expect(update).toHaveBeenCalled())
    await state().abort('s1')
    release.resolve({ data: makeSession('s1', D) })
    expect(await sending).toBe(false)
    expect(command).not.toHaveBeenCalled()
  })
})

describe('Salida de la terminal después de Detener', () => {
  const salida = { directory: D, sessionID: 's1', view: outputView('resultado'), status: 'done' as const, shareOn: true }

  it('conserva la salida para la persona y permite enviarla con el botón explícito', async () => {
    const { deliverCommandOutput } = await import('./ShellRunProvider')
    const { usePendingTerminalOutput } = await import('./terminal-output')
    await state().abort('s1')
    expect(deliverCommandOutput(salida)).toBe('attached')
    expect(usePendingTerminalOutput.getState().byDir[D]?.text).toContain('resultado')
    expect(sent()).toEqual([])
    expect(queued()).toEqual([])
    expect(deliverCommandOutput({ ...salida, force: true })).toBe('sent')
    await vi.waitFor(() => expect(sent()).toHaveLength(1))
  })

  it('una salida en cola no reabre el turno al llegar el reposo de Detener', async () => {
    const { deliverCommandOutput } = await import('./ShellRunProvider')
    status('busy')
    expect(deliverCommandOutput(salida)).toBe('queued')
    await state().abort('s1')
    expect(state().queue.s1[0]).toMatchObject({ held: true })
    expect(await state().send('nuevo')).toBe(true)
    expect(sent()).toEqual(['nuevo'])
  })

  it('el envío automático normal llega a la sesión original', async () => {
    const { deliverCommandOutput } = await import('./ShellRunProvider')
    const send = vi.spyOn(state(), 'send')
    expect(deliverCommandOutput(salida)).toBe('sent')
    expect(send).toHaveBeenCalledWith(expect.any(String), [], [], 's1', true)
    await vi.waitFor(() => expect(sent()).toHaveLength(1))
    expect(sent()[0]).toContain('resultado')
    expect(prompt.mock.calls[0][0].sessionID).toBe('s1')
  })

  it('la salida empezada antes de Detener sigue sin salir tras un mensaje nuevo', async () => {
    const { deliverCommandOutput } = await import('./ShellRunProvider')
    const current = state().terminalShareGuard('s1')
    await state().abort('s1')
    expect(await state().send('nuevo')).toBe(true)
    expect(deliverCommandOutput({ ...salida, current })).toBe('attached')
    expect(queued()).toEqual([])
    expect(sent()).toEqual(['nuevo'])
  })

  it('una reconexión retiene la salida pendiente y la que todavía no llegó', async () => {
    const { deliverCommandOutput } = await import('./ShellRunProvider')
    const { useServer } = await import('../../../stores/server')
    const current = state().terminalShareGuard('s1')
    status('busy')
    expect(deliverCommandOutput({ ...salida, current })).toBe('queued')
    useServer.setState({ client: { ...useServer.getState().client! } as never })
    status('idle')
    expect(state().queue.s1[0]).toMatchObject({ held: true })
    expect(deliverCommandOutput({ ...salida, current })).toBe('attached')
    expect(sent()).toEqual([])
  })

  it('una salida automática no corta un retry y respeta el siguiente reposo', async () => {
    const { deliverCommandOutput } = await import('./ShellRunProvider')
    status('retry')
    expect(deliverCommandOutput(salida)).toBe('queued')
    expect(abort).not.toHaveBeenCalled()
    status('idle')
    await vi.waitFor(() => expect(sent()).toHaveLength(1))
    expect(sent()[0]).toContain('resultado')
  })
})

describe('Código: envío durante la compactación', () => {
  afterEach(() => vi.restoreAllMocks())

  async function paused() {
    const compact = await import('../../../lib/compactacion')
    const done = Promise.withResolvers<Response>()
    const response = (estado: string) => new Response(JSON.stringify({ estado, messageID: 'm1' }))
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response('pausada')).mockReturnValue(done.promise)
    const conn = { baseUrl: 'http://test.invalid', authorization: 'local' }
    compact.eventoCompactacion(conn, D, {
      type: 'message.part.updated',
      properties: { part: { type: 'compaction', sessionID: 's1', messageID: 'm1' } }
    })
    await vi.waitFor(() => expect(compact.faseCompactacion('s1')).toBe('pausada'))
    return { request, finish: () => done.resolve(response('finalizada')) }
  }

  it.each(['antes', 'después'])('respeta FIFO y no duplica el envío si idle llega %s de la confirmación', async (order) => {
    status('busy')
    await state().submit('primero', [], [IMG])
    const { request, finish } = await paused()
    status('retry')
    expect(request).toHaveBeenCalledTimes(1)
    const sending = state().submit('segundo')
    expect(await state().sendNow('tercero')).toBe(false)
    expect(request).toHaveBeenCalledTimes(2)
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({ accion: 'enviar', messageID: 'm1' })
    if (order === 'antes') status('idle')
    expect(abort).not.toHaveBeenCalled()
    expect(prompt).not.toHaveBeenCalled()
    expect(queued()).toEqual(['primero'])
    finish()
    expect(await sending).toBe(true)
    if (order === 'después') {
      status('idle')
      state().applyEvent({ id: 'compact-idle', type: 'session.idle', properties: { sessionID: 's1' } } as never, D)
      expect(state().runState.s1).toBe('busy')
    }
    expect(sent()).toEqual(['primero'])
    expect(prompt.mock.calls[0][0].parts[1]).toMatchObject({ url: IMG.url })
    expect(queued()).toEqual(['segundo'])
    status('busy')
    status('idle')
    await vi.waitFor(() => expect(sent()).toEqual(['primero', 'segundo']))
    expect(queued()).toEqual([])
  })

  it('al cambiar de conversación durante la reanudación no envía el borrador', async () => {
    const { finish } = await paused()
    const sending = state().send('solo en s1')
    code.setState({ activeSessionID: 's2' })
    finish()
    expect(await sending).toBe(false)
    expect(prompt).not.toHaveBeenCalled()
    expect(abort).not.toHaveBeenCalled()
  })

  it('la compactación activa conserva el borrador incluso al forzar el envío en retry', async () => {
    const { iniciarCompactacion } = await import('../../../lib/compactacion')
    const finish = iniciarCompactacion('s1')
    status('retry')
    expect(await state().submit('texto')).toBe(false)
    expect(await state().sendNow('texto')).toBe(false)
    expect(queued()).toEqual([])
    expect(prompt).not.toHaveBeenCalled()
    expect(abort).not.toHaveBeenCalled()
    finish()
  })
})

describe('Código: envío normal durante retry', () => {
  it('elige el modelo nuevo sin esperar y aborta antes de enviar', async () => {
    status('retry')
    state().setModel(MODEL)
    expect(state().model).toEqual(MODEL)
    expect(await state().submit('continúa')).toBe(true)
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1))
    // No es la persona quien detiene: los trabajos en segundo plano de ese turno siguen pudiendo avisar.
    expect(abort).toHaveBeenCalledWith({ sessionID: 's1', directory: D, $query_motivo: 'automatico' })
    expect(abort.mock.invocationCallOrder[0]).toBeLessThan(prompt.mock.invocationCallOrder[0])
    expect(prompt.mock.calls[0][0]).toMatchObject({ sessionID: 's1', model: MODEL })
    expect(queued()).toEqual([])
  })

  it('busy mantiene la cola y no aborta ni envía', async () => {
    status('busy')
    await state().submit('uno', [], [IMG])
    await state().submit('dos')
    expect(queued()).toEqual(['uno', 'dos'])
    expect(state().queue.s1[0].attachments).toEqual([IMG])
    expect(abort).not.toHaveBeenCalled()
    expect(prompt).not.toHaveBeenCalled()
  })

  it('al pasar a retry interrumpe y conserva FIFO, adjuntos y un solo envío por turno', async () => {
    status('busy')
    await state().submit('uno', [], [IMG])
    await state().submit('dos')
    status('retry')
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1))
    expect(sent()).toEqual(['uno'])
    expect(prompt.mock.calls[0][0].parts[1]).toMatchObject({ type: 'file', url: IMG.url })
    expect(queued()).toEqual(['dos'])
    state().applyEvent(statusBusy('s1', D).event, D)
    state().applyEvent(statusIdle('s1', D).event, D)
    await vi.waitFor(() => expect(sent()).toEqual(['uno', 'dos']))
    expect(queued()).toEqual([])
    expect(abort).toHaveBeenCalledTimes(1)
  })

  it('un envío nuevo mientras abort está pendiente queda detrás de los anteriores', async () => {
    let release!: () => void
    abort.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ data: true })
        })
    )
    status('busy')
    await state().submit('uno')
    await state().submit('dos')
    status('retry')
    await state().submit('tres')
    expect(queued()).toEqual(['uno', 'dos', 'tres'])
    release()
    await vi.waitFor(() => expect(sent()).toEqual(['uno']))
    expect(queued()).toEqual(['dos', 'tres'])
    expect(abort).toHaveBeenCalledTimes(1)
  })

  it.each(['abort', 'prompt'])('si falla %s conserva todos los pendientes', async (failure) => {
    if (failure === 'abort') abort.mockResolvedValueOnce({ error: new Error('sin red') })
    else prompt.mockRejectedValueOnce(new Error('sin red'))
    status('busy')
    await state().submit('uno', [], [IMG])
    await state().submit('dos')
    status('retry')
    await vi.waitFor(() => expect(state().errors.s1).toBeTruthy())
    await vi.waitFor(() => expect(queued()).toEqual(['uno', 'dos']))
    expect(state().queue.s1[0].attachments).toEqual([IMG])
    if (failure === 'abort') expect(prompt).not.toHaveBeenCalled()
  })
})

it('session.error conserva statusCode y detalle del proveedor después de idle', () => {
  const error = { name: 'APIError', data: { message: 'Allowance exhausted', statusCode: 429, isRetryable: false } }
  status('busy')
  state().applyEvent({ id: 'quota-error', type: 'session.error', properties: { sessionID: 's1', error } } as never, D)
  status('idle')
  expect(state().errors.s1).toEqual(error)
})

describe('acuse del envío automático de la cola', () => {
  const guardado = (messageID: string) => ({ data: { info: { id: messageID, sessionID: 's1', role: 'user' }, parts: [] } })

  async function preparar() {
    const { useServer } = await import('../../../stores/server')
    const client = useServer.getState().client!
    const message = vi.fn(async ({ messageID }: { messageID: string }) => guardado(messageID))
    Object.assign(client.session, { message })
    status('busy')
    await state().submit('primero', [], [IMG])
    return { message, useServer }
  }

  async function rechazoTardio(http: number) {
    const { useServer } = await preparar()
    const rechazo = Promise.withResolvers<{ error: Error; response: Response }>()
    prompt.mockReturnValueOnce(rechazo.promise)
    await state().submit('segundo')
    status('idle')
    await vi.waitFor(() => expect(sent()).toEqual(['primero']))
    status('busy')
    status('idle')
    await vi.waitFor(() => expect(sent()).toEqual(['primero', 'segundo']))
    status('busy')
    rechazo.resolve({ error: new Error('primer pedido rechazado'), response: new Response(null, { status: http }) })
    await vi.waitFor(() => expect(queued()).toEqual(['primero']))
    return useServer.getState().client!
  }

  it.each([409, 503])('el HTTP %s tardío de A avisa sin dar por terminado B ni adelantar un reintento', async (http) => {
    await rechazoTardio(http)
    expect(state().errors.s1).toBeTruthy()
    expect(state().runState.s1).toBe('busy')
    await state().submit('tercero')
    expect(queued()).toEqual(['primero', 'tercero'])
    expect(sent()).toEqual(['primero', 'segundo'])
    status('idle')
    await vi.waitFor(() => expect(sent()).toEqual(['primero', 'segundo', 'primero']))
    expect(prompt.mock.calls[2][0].messageID).toBe(prompt.mock.calls[0][0].messageID)
    expect(queued()).toEqual(['tercero'])
  })

  it('al cortar la espera de B, el reposo de A se reconoce por su id aunque sea anterior al de B', async () => {
    const client = await rechazoTardio(503)
    const [a, b] = prompt.mock.calls.map(([p]) => p.messageID as string)
    expect(a < b).toBe(true)
    code.setState({ messages: { s1: [{ info: userMessage(b, 's1'), parts: [] }] } })
    const respuesta = assistantMessage('msg_r', 's1', { parentID: a, time: { created: 3, completed: 4 } })
    Object.assign(client.session, {
      status: async () => ({ data: {} }),
      messages: async () => ({ data: [{ info: respuesta, parts: [] }] })
    })
    status('retry')
    await vi.waitFor(() => expect(sent()).toEqual(['primero', 'segundo', 'primero']))
    expect(prompt.mock.calls[2][0].messageID).toBe(a)
    status('idle')
    try {
      await vi.waitFor(() => expect(state().runState.s1).toBe('idle'))
    } finally {
      status('busy')
      status('idle')
    }
  })

  it.each(['excepción', 'sin respuesta'])('el motor guarda y se pierde el acuse (%s), otro reposo no duplica el pedido', async (tipo) => {
    const { message } = await preparar()
    const pedidos: string[] = []
    message.mockImplementation(async ({ messageID }) => {
      if (!pedidos.includes(messageID)) throw new Error('pedido no guardado')
      return guardado(messageID)
    })
    prompt.mockImplementation(({ messageID }: { messageID: string }) => {
      pedidos.push(messageID)
      const error = new TypeError('sin red')
      return tipo === 'excepción' ? Promise.reject(error) : Promise.resolve({ error })
    })
    status('idle')
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
    status('busy')
    status('idle')
    await new Promise((r) => setTimeout(r, 0))
    expect(pedidos).toHaveLength(1)
    expect(pedidos[0]).toMatch(/^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/)
    expect(message).toHaveBeenCalledExactlyOnceWith(
      { sessionID: 's1', directory: D, messageID: pedidos[0] },
      { signal: expect.any(AbortSignal) }
    )
    expect(queued()).toEqual([])
    expect(state().errors.s1).toBeFalsy()
  })

  it.each([true, false])(
    'un reposo durante la lectura deja intacto el siguiente turno con el mismo texto (guardado: %s)',
    async (saved) => {
      const { message } = await preparar()
      const lectura = Promise.withResolvers<ReturnType<typeof guardado>>()
      message.mockReturnValueOnce(lectura.promise)
      prompt.mockRejectedValueOnce(new TypeError('sin red'))
      await state().submit('primero', [], [IMG])
      status('idle')
      await vi.waitFor(() => expect(message).toHaveBeenCalledOnce())
      status('busy')
      status('idle')
      await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2))
      const id = message.mock.calls[0]![0].messageID
      expect(prompt.mock.calls[1][0].messageID).not.toBe(id)
      if (saved) lectura.resolve(guardado(id))
      else lectura.reject(new Error('sin lectura'))
      await new Promise((r) => setTimeout(r, 0))
      if (saved) expect(queued()).toEqual([])
      else expect(state().queue.s1).toMatchObject([{ held: true, text: 'primero' }])
      expect(state().errors.s1).toBeFalsy()
      expect(state().runState.s1).toBe('busy')
    }
  )

  it('si tampoco se puede leer, retiene el texto y el adjunto sin reenviar al siguiente reposo ni al escribir', async () => {
    const { message } = await preparar()
    message.mockRejectedValueOnce(new Error('sin lectura'))
    prompt.mockRejectedValueOnce(new TypeError('sin red'))
    status('idle')
    await vi.waitFor(() => expect(queued()).toEqual(['primero']))
    status('busy')
    status('idle')
    await state().submit('segundo')
    await vi.waitFor(() => expect(sent()).toEqual(['primero', 'segundo']))
    expect(state().queue.s1).toMatchObject([{ text: 'primero', held: true, dir: D, attachments: [IMG] }])
  })

  it.each(['Detener', 'reconexión'])('un acuse tardío tras %s no admite ni reenvía el pedido', async (caso) => {
    const { message, useServer } = await preparar()
    const lectura = Promise.withResolvers<ReturnType<typeof guardado>>()
    message.mockReturnValueOnce(lectura.promise)
    prompt.mockRejectedValueOnce(new TypeError('sin red'))
    status('idle')
    await vi.waitFor(() => expect(message).toHaveBeenCalledOnce())
    const nuevo = vi.fn()
    if (caso === 'Detener') await state().abort('s1')
    else useServer.setState({ client: { session: { promptAsync: nuevo } } as never })
    lectura.resolve(guardado(message.mock.calls[0]![0].messageID))
    await vi.waitFor(() => expect(state().queue.s1).toMatchObject([{ held: true, text: 'primero' }]))
    status('busy')
    status('idle')
    expect(prompt).toHaveBeenCalledOnce()
    expect(nuevo).not.toHaveBeenCalled()
    expect(state().errors.s1).toBeFalsy()
  })
})

it('tras un rechazo HTTP, un mensaje nuevo reintenta primero el pendiente con el mismo identificador', async () => {
  status('retry')
  prompt.mockResolvedValueOnce({ error: new Error('ocupado'), response: new Response(null, { status: 409 }) })
  await state().submit('primero', [], [IMG])
  await vi.waitFor(() => expect(state().runState.s1).toBe('idle'))
  await vi.waitFor(() => expect(queued()).toEqual(['primero']))
  await state().submit('segundo')
  await vi.waitFor(() => expect(sent()).toEqual(['primero', 'primero']))
  const id = prompt.mock.calls[0][0].messageID
  expect(id).toBeTruthy()
  expect(prompt.mock.calls[1][0].messageID).toBe(id)
  expect(queued()).toEqual(['segundo'])
  status('busy')
  status('idle')
  await vi.waitFor(() => expect(sent()).toEqual(['primero', 'primero', 'segundo']))
  expect(prompt.mock.calls[2][0].messageID).not.toBe(id)
})

it.each([500, 503, 504])('distingue el envío rechazado del último turno del historial (%i)', async (statusCode) => {
  const result = { error: { name: 'UnknownError', data: { message: 'Sin guardar' } }, response: new Response(null, { status: statusCode }) }
  const { ErrorDeEnvio } = await import('../../../lib/conversation/errors')
  prompt.mockResolvedValueOnce(result)
  expect(await state().submit('segundo')).toBe(false)
  expect(state().errors.s1).toBeInstanceOf(ErrorDeEnvio)
  expect(sent()).toEqual(['segundo'])
})

it('conserva los datos de cuota del proveedor si no se admitió el pedido', async () => {
  const error = { name: 'APIError', data: { message: 'Failure', statusCode: 429, responseBody: 'Allowance exhausted' } }
  const { ErrorDeEnvio } = await import('../../../lib/conversation/errors')
  prompt.mockResolvedValueOnce({ error, response: new Response(null, { status: 429 }) })
  expect(await state().submit('segundo')).toBe(false)
  const aviso = state().errors.s1
  expect(aviso).toBeInstanceOf(ErrorDeEnvio)
  expect((aviso as Error).cause).toBe(error)
})

it.each(['permisos', 'modelo gratuito'])('el aviso identifica la preparación fallida de %s como envío', async (paso) => {
  const { ErrorDeEnvio } = await import('../../../lib/conversation/errors')
  const { useServer } = await import('../../../stores/server')
  const client = useServer.getState().client!
  const fallo = new TypeError('Failed to fetch')
  if (paso === 'permisos') Object.assign(client.session, { update: vi.fn().mockRejectedValue(fallo) })
  else {
    const modulo = await import('@shared/free-request')
    vi.spyOn(modulo, 'verifyFreeRequest').mockRejectedValueOnce(fallo)
    const gate = await import('../../../lib/ai-gate')
    const modelo = { ...MODEL, freeOnly: true } as const
    vi.spyOn(gate, 'currentAiGate').mockReturnValue({ ...gate.currentAiGate(MODEL), effective: modelo })
    state().setModel(modelo)
  }
  try {
    expect(await state().submit('mensaje nuevo')).toBe(false)
    expect(sent()).toEqual([])
    expect(state().errors.s1).toBeInstanceOf(ErrorDeEnvio)
    expect((state().errors.s1 as Error).cause).toBe(fallo)
  } finally {
    vi.restoreAllMocks()
  }
})
