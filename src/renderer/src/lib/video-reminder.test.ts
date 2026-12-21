import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VIDEO_REMINDER_HEAD, VIDEO_REMINDER_KEY, type ReminderMessage } from '@shared/video-intent'
import {
  REMINDER_PAID_MODELS,
  createVideoReminder,
  type VideoReminderLog,
  type VideoReminderMode,
  type VideoReminderRequest
} from './video-reminder'
import type { OcEvent, OpencodeClient } from './opencode'

const SID = 'ses_1'
const DIR = '/tmp/chat'
const pedido = 'hazme un video cuadrado de 10 segundos con la oferta de la semana'
const model = { providerID: 'opencode', modelID: 'gratis-free' }

function conversation(extra: ReminderMessage[] = []): ReminderMessage[] {
  return [
    {
      info: { id: 'u1', role: 'user', agent: 'chat', model, system: 'SISTEMA' },
      parts: [{ type: 'text', text: pedido, metadata: { lazunox_free_only: true } }]
    },
    { info: { id: 'a1', role: 'assistant', finish: 'stop', time: { completed: 1 } }, parts: [{ type: 'text', text: 'Aquí va el HTML.' }] },
    ...extra
  ]
}

function fakeClient(opts: { messages?: () => ReminderMessage[]; permissions?: unknown[]; questions?: unknown[]; free?: boolean } = {}) {
  const prompts: Array<Record<string, unknown>> = []
  const client = {
    session: {
      messages: vi.fn(async () => ({ data: (opts.messages ?? (() => conversation()))() })),
      promptAsync: vi.fn(async (body: Record<string, unknown>) => {
        prompts.push(body)
        return { data: undefined }
      })
    },
    permission: { list: vi.fn(async () => ({ data: opts.permissions ?? [] })) },
    question: { list: vi.fn(async () => ({ data: opts.questions ?? [] })) },
    config: {
      providers: vi.fn(async () => ({
        data: {
          providers: [
            {
              id: 'opencode',
              models: { 'gratis-free': { cost: opts.free === false ? { input: 1, output: 1 } : { input: 0, output: 0 } } }
            }
          ]
        }
      }))
    }
  }
  return { client: client as unknown as OpencodeClient, prompts }
}

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const m = new Map<string, string>()
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) }
}

const idle: OcEvent = { type: 'session.idle', properties: { sessionID: SID } } as OcEvent
const busy: OcEvent = { type: 'session.status', properties: { sessionID: SID, status: { type: 'busy' } } } as OcEvent
const failure: OcEvent = { type: 'session.error', properties: { sessionID: SID, error: { name: 'APIError' } } } as OcEvent

/** Reloj de las pruebas: los turnos de ejemplo cierran en los milisegundos 1 a 3. */
const clock = { now: 5 }

function setup(
  o: Parameters<typeof fakeClient>[0] = {},
  mode: Partial<VideoReminderMode> = {},
  storage = memoryStorage(),
  extra: { paidModels?: boolean } = {}
) {
  const { client, prompts } = fakeClient(o)
  const logs: VideoReminderLog[] = []
  const m: VideoReminderMode = { name: 'chat', client: () => client, owns: () => true, ready: () => true, ...mode }
  const r = createVideoReminder(() => [m], { delayMs: 10, storage, onDecision: (l) => logs.push(l), now: () => clock.now, ...extra })
  const settle = async (): Promise<void> => {
    await vi.advanceTimersByTimeAsync(20)
    await vi.runAllTimersAsync()
  }
  return { r, prompts, logs, settle, storage, client }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('recordatorio automático de video (enganche)', () => {
  it('envía un recordatorio marcado, con el mismo agente, modelo, system y marca gratuita', async () => {
    const { r, prompts, settle } = setup()
    r.onEvent(idle, DIR)
    await settle()
    expect(prompts).toHaveLength(1)
    const body = prompts[0]!
    expect(body).toMatchObject({ sessionID: SID, directory: DIR, agent: 'chat', model, system: 'SISTEMA' })
    const part = (body.parts as Array<{ text: string; metadata: Record<string, unknown> }>)[0]!
    expect(part.text.startsWith(VIDEO_REMINDER_HEAD)).toBe(true)
    expect(part.metadata).toEqual({ lazunox: VIDEO_REMINDER_KEY, lazunox_free_only: true })
  })

  it('no envía a un turno antiguo que el motor vuelve a anunciar en reposo (reconexión, conversación vieja)', async () => {
    const { r, prompts, logs, settle } = setup()
    clock.now = 10 * 60_000
    try {
      r.onEvent(idle, DIR)
      await settle()
    } finally {
      clock.now = 5
    }
    expect(prompts).toHaveLength(0)
    expect(logs.at(-1)).toMatchObject({ sent: false, reason: 'antiguo' })
  })
  it('si el motor conectado ya no guarda la sesión (Overdrive tras retirar Control total), ni siquiera lee su historial', async () => {
    const { client, prompts } = fakeClient()
    const logs: VideoReminderLog[] = []
    const m: VideoReminderMode = { name: 'tasks', client: () => client, serves: () => false, owns: () => true, ready: () => true }
    const r = createVideoReminder(() => [m], {
      delayMs: 10,
      storage: memoryStorage(),
      onDecision: (l) => logs.push(l),
      now: () => clock.now
    })
    r.onEvent(idle, DIR)
    await vi.advanceTimersByTimeAsync(20)
    await vi.runAllTimersAsync()
    expect(client.session.messages).not.toHaveBeenCalled()
    expect(prompts).toHaveLength(0)
  })

  it('como mucho uno por pedido: un segundo reposo, y otra instancia con el mismo almacenamiento (reinicio), no reenvían', async () => {
    const storage = memoryStorage()
    const a = setup({}, {}, storage)
    a.r.onEvent(idle, DIR)
    await a.settle()
    a.r.onEvent(idle, DIR)
    await a.settle()
    expect(a.prompts).toHaveLength(1)
    const b = setup({}, {}, storage)
    b.r.onEvent(idle, DIR)
    await b.settle()
    expect(b.prompts).toHaveLength(0)
    expect(b.logs.at(-1)?.reason).toBe('ya-recordado')
  })

  it('tras recargar sin almacenamiento, la marca en la propia conversación basta', async () => {
    const withReminder = (): ReminderMessage[] =>
      conversation([
        { info: { id: 'u2', role: 'user', agent: 'chat', model }, parts: [{ type: 'text', text: VIDEO_REMINDER_HEAD + '\nx' }] },
        { info: { id: 'a2', role: 'assistant', finish: 'stop', time: { completed: 3 } }, parts: [{ type: 'text', text: 'Ok' }] }
      ])
    const { r, prompts, logs, settle } = setup({ messages: withReminder }, {}, memoryStorage())
    r.onEvent(idle, DIR)
    await settle()
    expect(prompts).toHaveLength(0)
    expect(logs.at(-1)?.reason).toBe('ya-recordado')
  })

  it('no envía tras un error del motor (cuota, proveedor, red)', async () => {
    const { r, prompts, logs, settle } = setup()
    r.onEvent(failure, DIR)
    r.onEvent(idle, DIR)
    await settle()
    expect(prompts).toHaveLength(0)
    expect(logs.at(-1)?.reason).toBe('error')
  })

  it('no envía si la persona escribe otra vez antes de decidir', async () => {
    const { r, prompts, settle } = setup()
    r.onEvent(idle, DIR)
    r.onEvent(busy, DIR)
    await settle()
    expect(prompts).toHaveLength(0)
  })

  it.each([
    ['un permiso pendiente en el motor', { permissions: [{ id: 'p', sessionID: SID }] }, 'pendiente'],
    ['una pregunta pendiente en el motor', { questions: [{ id: 'q', sessionID: SID }] }, 'pendiente']
  ])('no envía con %s', async (_l, o, reason) => {
    const { r, prompts, logs, settle } = setup(o)
    r.onEvent(idle, DIR)
    await settle()
    expect(prompts).toHaveLength(0)
    expect(logs.at(-1)?.reason).toBe(reason)
  })

  it('no envía si el modo no está listo (formulario, reglas desfasadas, celular) ni si no es suyo', async () => {
    const a = setup({}, { ready: () => false })
    a.r.onEvent(idle, DIR)
    await a.settle()
    expect(a.prompts).toHaveLength(0)
    expect(a.logs.at(-1)?.reason).toBe('no-listo')
    const b = setup({}, { owns: () => false })
    b.r.onEvent(idle, DIR)
    await b.settle()
    expect(b.prompts).toHaveLength(0)
  })

  it('no envía si la tarifa cero no se confirma (nunca cambia de tarifa)', async () => {
    const { r, prompts, logs, settle } = setup({ free: false })
    r.onEvent(idle, DIR)
    await settle()
    expect(prompts).toHaveLength(0)
    expect(logs.at(-1)?.reason).toMatch(/^fallo/)
  })

  it('no envía si la conversación cambió mientras se comprobaba', async () => {
    let calls = 0
    const messages = (): ReminderMessage[] =>
      ++calls === 1
        ? conversation()
        : conversation([{ info: { id: 'u9', role: 'user', agent: 'chat', model }, parts: [{ type: 'text', text: 'otra cosa' }] }])
    const { r, prompts, logs, settle } = setup({ messages })
    r.onEvent(idle, DIR)
    await settle()
    expect(prompts).toHaveLength(0)
    expect(logs.at(-1)?.reason).toBe('cambio')
  })

  it('con `send` propio (Overdrive): no usa promptAsync y entrega el pedido, el modelo con su tarifa y la marca automática', async () => {
    const send = vi.fn(async (_req: VideoReminderRequest) => true)
    const { r, prompts, logs, settle } = setup({}, { send })
    r.onEvent(idle, DIR)
    await settle()
    expect(prompts).toHaveLength(0)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![0]).toMatchObject({
      sessionID: SID,
      directory: DIR,
      agent: 'chat',
      model: { ...model, freeOnly: true },
      request: pedido,
      system: 'SISTEMA',
      metadata: { lazunox: VIDEO_REMINDER_KEY }
    })
    expect(send.mock.calls[0]![0].text.startsWith(VIDEO_REMINDER_HEAD)).toBe(true)
    expect(logs.at(-1)).toMatchObject({ sent: true, reason: 'enviado' })
  })

  it('con `send` propio bloqueado por un control: queda «bloqueado» y no se reintenta en el siguiente reposo ni tras reiniciar', async () => {
    const storage = memoryStorage()
    const send = vi.fn(async (_req: VideoReminderRequest) => false)
    const a = setup({}, { send }, storage)
    a.r.onEvent(idle, DIR)
    await a.settle()
    a.r.onEvent(idle, DIR)
    await a.settle()
    expect(send).toHaveBeenCalledTimes(1)
    expect(a.logs.at(-1)?.reason).toBe('ya-recordado')
    expect(a.logs.some((l) => l.reason === 'bloqueado' && !l.sent)).toBe(true)
    const b = setup({}, { send }, storage)
    b.r.onEvent(idle, DIR)
    await b.settle()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('con `send` propio que lanza (p. ej. control detenido): se registra el fallo y no hay segundo intento', async () => {
    const send = vi.fn(async (_req: VideoReminderRequest): Promise<boolean> => {
      throw new Error('control detenido')
    })
    const { r, logs, settle } = setup({}, { send })
    r.onEvent(idle, DIR)
    await settle()
    r.onEvent(idle, DIR)
    await settle()
    expect(send).toHaveBeenCalledTimes(1)
    expect(logs.some((l) => l.reason === 'fallo: control detenido')).toBe(true)
  })
})

const unmarked = (): ReminderMessage[] => [
  { info: { id: 'u1', role: 'user', agent: 'chat', model, system: 'SISTEMA' }, parts: [{ type: 'text', text: pedido }] },
  { info: { id: 'a1', role: 'assistant', finish: 'stop', time: { completed: 1 } }, parts: [{ type: 'text', text: 'Aquí va el HTML.' }] }
]

describe('recordatorio automático de video: coste, errores y atomicidad', () => {
  it('por defecto no se envía con un modelo de pago, lleve o no la marca gratuita: motivo `de-pago`', async () => {
    expect(REMINDER_PAID_MODELS).toBe(false)
    const { r, prompts, logs, settle } = setup({ messages: unmarked, free: false })
    r.onEvent(idle, DIR)
    await settle()
    expect(prompts).toHaveLength(0)
    expect(logs.at(-1)).toMatchObject({ sent: false, reason: 'de-pago' })
  })

  it('pedido SIN marca pero con modelo de coste cero verificado en el catálogo (elección manual de versiones anteriores): sí se envía, marcado gratuito', async () => {
    const { r, prompts, settle } = setup({ messages: unmarked })
    r.onEvent(idle, DIR)
    await settle()
    expect(prompts).toHaveLength(1)
    const part = (prompts[0]!.parts as Array<{ metadata: Record<string, unknown> }>)[0]!
    expect(part.metadata).toEqual({ lazunox: VIDEO_REMINDER_KEY, lazunox_free_only: true })
  })

  it('pedido sin marca y precio imposible de verificar (catálogo caído): no se envía, motivo `sin-precio`', async () => {
    const { r, prompts, logs, settle, client } = setup({ messages: unmarked })
    ;(client.config as { providers: unknown }).providers = vi.fn(async () => {
      throw new Error('red')
    })
    r.onEvent(idle, DIR)
    await settle()
    expect(prompts).toHaveLength(0)
    expect(logs.at(-1)).toMatchObject({ sent: false, reason: 'sin-precio' })
  })

  it('con la constante cambiada (`paidModels: true`) el modelo de pago sí recibe el recordatorio, con su mismo modelo', async () => {
    const { r, prompts, settle } = setup({ messages: unmarked, free: false }, {}, memoryStorage(), { paidModels: true })
    r.onEvent(idle, DIR)
    await settle()
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toMatchObject({ model })
  })

  it('la puerta de IA se evalúa sobre el modelo del pedido: si no está disponible no se envía', async () => {
    const modelAllowed = vi.fn(() => false)
    const { r, prompts, logs, settle } = setup({}, { modelAllowed })
    r.onEvent(idle, DIR)
    await settle()
    expect(modelAllowed).toHaveBeenCalledWith({ ...model, freeOnly: true })
    expect(prompts).toHaveLength(0)
    expect(logs.at(-1)?.reason).toBe('modelo-no-disponible')
  })

  it.each([
    ['el motor devuelve {error}', async () => ({ error: { name: 'APIError' } }), 'rechazado'],
    [
      'la llamada lanza (red caída)',
      async () => {
        throw new Error('red caída')
      },
      'fallo: red caída'
    ]
  ])('si %s la conversación no queda «ocupada» y no se anota ningún error', async (_l, promptAsync, reason) => {
    let status = 'idle'
    const markBusy = vi.fn(() => void (status = 'busy'))
    const markIdle = vi.fn(() => void (status = 'idle'))
    const x = setup({}, { markBusy, markIdle })
    ;(x.client.session as { promptAsync: unknown }).promptAsync = vi.fn(promptAsync)
    x.r.onEvent(idle, DIR)
    await x.settle()
    expect(markBusy).toHaveBeenCalledTimes(1)
    expect(markIdle).toHaveBeenCalledTimes(1)
    expect(status).toBe('idle')
    expect(x.logs.at(-1)).toMatchObject({ sent: false, reason })
  })

  it('«una vez por pedido» es atómico: dos detectores con el mismo almacenamiento y latencia real envían una sola vez', async () => {
    const storage = memoryStorage()
    const slow = <T>(v: T): Promise<T> => new Promise((res) => setTimeout(() => res(v), 50))
    const mk = () => {
      const x = setup({}, {}, storage)
      const c = x.client.session as { messages: unknown }
      const orig = c.messages as () => Promise<unknown>
      c.messages = vi.fn(async () => slow(await orig()))
      return x
    }
    const a = mk()
    const b = mk()
    a.r.onEvent(idle, DIR)
    b.r.onEvent(idle, DIR)
    await a.settle()
    await vi.advanceTimersByTimeAsync(500)
    expect(a.prompts.length + b.prompts.length).toBe(1)
  })
})
