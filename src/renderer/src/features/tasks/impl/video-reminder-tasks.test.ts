/**
 * Recordatorio automático de video en Overdrive: adaptador (`video-reminder-tasks.ts`) + núcleo compartido + camino REAL
 * de envío (`sendVideoReminderToTask` → `sendToTaskNow`), con el store de verdad y un motor y un puente simulados.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VIDEO_REMINDER_HEAD, VIDEO_REMINDER_KEY, type ReminderMessage } from '@shared/video-intent'
import type { OcEvent } from '../../../lib/opencode'
import type { VideoReminderLog } from '../../../lib/video-reminder'
import { sandboxProviderNotice, sandboxProviderPendingNotice } from '@shared/sandbox-providers'

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

const SID = 'ses_t'
const DIR = '/tmp/p'
const SOURCE = 'http://tasks'
const pedido = 'hazme un video vertical de 15 segundos de una semilla que se convierte en girasol'
const model = { providerID: 'opencode', modelID: 'gratis-free' }
const FREE = { input: 0, output: 0, cache: { read: 0, write: 0 } }

function conversation(agent = 'tasks', free = true, effort?: 'app' | 'persona'): ReminderMessage[] {
  const metadata = { ...(free ? { lazunox_free_only: true } : {}), ...(effort === 'app' ? { lazunox_auto_variant: true } : {}) }
  return [
    {
      info: { id: 'u1', role: 'user', agent, model: { ...model, ...(effort ? { variant: 'low' } : {}) }, system: 'SISTEMA-ORIGINAL' },
      parts: [{ type: 'text', text: pedido, ...(Object.keys(metadata).length ? { metadata } : {}) }]
    },
    {
      info: { id: 'a1', role: 'assistant', finish: 'stop', time: { completed: Date.now() } },
      parts: [{ type: 'text', text: 'Aquí tienes el HTML de la animación.' }]
    }
  ]
}

interface Opts {
  agent?: string
  providers?: string[]
  free?: boolean
  promptError?: boolean
  controlStopped?: boolean
  permissions?: unknown[]
  /** El pedido no venía marcado como «solo gratuito» (modelo de pago): por defecto no se recuerda (`REMINDER_PAID_MODELS`). */
  unmarked?: boolean
  /** El pedido salió con esfuerzo `low`, puesto por la app o elegido por la persona. */
  effort?: 'app' | 'persona'
}

const idle = { type: 'session.idle', properties: { sessionID: SID } } as OcEvent

async function setup(o: Opts = {}) {
  vi.resetModules()
  localStorage.clear()
  const S = await import('../../../stores/sessions')
  const P = await import('../../../stores/providers')
  const C = await import('./store')
  const R = await import('../../../lib/video-reminder')
  const M = await import('./video-reminder-tasks')
  const prompts: Array<Record<string, unknown>> = []
  const ipc: string[] = []
  const catalogOf = (ids: string[]) =>
    ids.map((id) => ({
      id,
      name: id,
      models: { 'gratis-free': { id: 'gratis-free', name: 'Gratis', cost: o.free === false ? { input: 1, output: 1 } : FREE } }
    }))
  // Catálogo de la app (siempre con el proveedor del pedido) y del motor aislado de la carpeta (puede no tenerlo).
  const catalog = catalogOf(['opencode'])
  const sandboxCatalog = catalogOf(o.providers ?? ['opencode'])
  const client = {
    session: {
      messages: vi.fn(async () => ({ data: conversation(o.agent, !o.unmarked, o.effort) })),
      promptAsync: vi.fn(async (body: Record<string, unknown>) => {
        prompts.push(body)
        return o.promptError ? { error: { name: 'APIError', data: { message: 'rechazado' } } } : { data: undefined }
      })
    },
    permission: { list: vi.fn(async () => ({ data: o.permissions ?? [] })) },
    question: { list: vi.fn(async () => ({ data: [] })) },
    config: { providers: vi.fn(async () => ({ data: { providers: sandboxCatalog, default: {} } })) }
  }
  ;(window as unknown as { api: unknown }).api = {
    tasks: {
      invoke: vi.fn(async (channel: string) => {
        ipc.push(channel)
        if (channel === 'computer:state')
          return { ok: true, data: { stopped: o.controlStopped === true, stoppedAt: o.controlStopped ? 1 : null } }
        if (channel === 'tasks:restore:create') return { ok: true, data: { status: 'ok', id: 'pt1' } }
        return { ok: true, data: channel === 'tasks:catalog:confirm' ? true : null }
      }),
      on: vi.fn(() => () => undefined)
    }
  }
  P.useProviders.setState({ providers: catalog as never, defaults: {}, loaded: true })
  S.useSessions.getState().upsertSession({ id: SID, title: 'Girasol', directory: DIR, time: { created: 1, updated: 1 } } as never, SOURCE)
  S.useSessions.setState((s) => ({
    messages: { ...s.messages, [SID]: conversation(o.agent, !o.unmarked, o.effort) as never },
    loaded: { ...s.loaded, [SID]: true }
  }))
  C.useTasks.setState({
    client: client as never,
    folder: DIR,
    conn: {
      folder: DIR,
      directory: DIR,
      pathMap: { kind: 'identity' },
      baseUrl: SOURCE,
      fullAccess: o.agent === 'computer',
      sandboxed: true
    } as never,
    phase: 'ready',
    activeTaskId: SID
  })
  const logs: VideoReminderLog[] = []
  const mode = M.tasksVideoReminderMode()
  const r = R.createVideoReminder(() => [mode], { delayMs: 10, storage: localStorage, onDecision: (l) => logs.push(l) })
  const settle = async (): Promise<void> => {
    r.onEvent(idle, DIR)
    await vi.waitFor(() => expect(logs.length).toBeGreaterThan(0), { timeout: 3000 })
  }
  return { S, C, M, mode, client, prompts, ipc, logs, settle }
}

beforeEach(() => vi.useRealTimers())
afterEach(() => {
  delete (window as unknown as { api?: unknown }).api
})

describe('Overdrive: recordatorio automático de video', () => {
  it('sale por el camino real: punto de restauración, mismo agente, modelo y tarifa, system rearmado y marca automática', async () => {
    const { S, C, prompts, ipc, logs, settle } = await setup()
    await settle()
    expect(logs.at(-1)).toMatchObject({ mode: 'tasks', sent: true, reason: 'enviado' })
    expect(prompts).toHaveLength(1)
    const body = prompts[0]!
    expect(body).toMatchObject({ sessionID: SID, directory: DIR, agent: 'tasks', model })
    // `system` armado como en el pedido de la persona (instrucciones de video incluidas), no con el texto del recordatorio.
    expect(String(body.system)).toMatch(/video_cuadros/)
    const part = (body.parts as Array<{ text: string; metadata?: Record<string, unknown> }>)[0]!
    expect(part.text.startsWith(VIDEO_REMINDER_HEAD)).toBe(true)
    expect(part.metadata).toEqual({ lazunox: VIDEO_REMINDER_KEY, lazunox_free_only: true })
    // Pasó por la parada del control y por el punto de restauración del envío normal.
    expect(ipc).toContain('computer:state')
    expect(ipc).toContain('tasks:restore:create')
    // Nada del compositor ni de la sesión quedó a medias.
    expect(C.useTasks.getState().sending).toBe(false)
    expect(S.useSessions.getState().errors[SID] ?? null).toBeNull()
  })

  it.each(['app', 'persona'] as const)('repite el esfuerzo del pedido y quién lo eligió (%s)', async (effort) => {
    const { prompts, settle } = await setup({ effort })
    await settle()
    expect(prompts[0]).toMatchObject({ variant: 'low' })
    expect((prompts[0]!.parts as { metadata: unknown }[])[0]!.metadata).toEqual({
      lazunox: VIDEO_REMINDER_KEY,
      lazunox_free_only: true,
      ...(effort === 'app' ? { lazunox_auto_variant: true } : {})
    })
  })

  it('como mucho uno por pedido, también tras recargar (otra instancia con el mismo almacenamiento)', async () => {
    const a = await setup()
    await a.settle()
    expect(a.prompts).toHaveLength(1)
    a.S.useSessions.getState().setStatus(SID, 'idle')
    const R = await import('../../../lib/video-reminder')
    const logs: VideoReminderLog[] = []
    const again = R.createVideoReminder(() => [a.mode], { delayMs: 10, storage: localStorage, onDecision: (l) => logs.push(l) })
    again.onEvent(idle, DIR)
    await vi.waitFor(() => expect(logs.length).toBeGreaterThan(0))
    expect(logs.at(-1)?.reason).toBe('ya-recordado')
    expect(a.prompts).toHaveLength(1)
  })

  it('un control de seguridad del envío lo bloquea (proveedor fuera del entorno aislado): no sale nada ni queda nada a medias', async () => {
    const { S, C, prompts, ipc, logs, settle } = await setup({ providers: ['otro'] })
    // El catálogo del motor aislado no tiene el proveedor del pedido; el de la app sí (si no, ni siquiera estaría listo).
    await settle()
    expect(prompts).toHaveLength(0)
    expect(logs.at(-1)).toMatchObject({ sent: false, reason: expect.stringMatching(/^fallo: /) })
    // Con el pedido marcado como gratuito, la verificación de tarifa del núcleo (catálogo del motor aislado) cierra antes que la
    // comprobación del proveedor del entorno aislado; ambas fallan cerradas y sin tocar nada.
    expect(logs.at(-1)?.reason).toMatch(/^fallo: /)
    expect(ipc).not.toContain('tasks:restore:create')
    expect(S.useSessions.getState().status[SID] ?? 'idle').toBe('idle')
    expect(S.useSessions.getState().errors[SID] ?? null).toBeNull()
    expect(C.useTasks.getState().sending).toBe(false)
  })

  it('el entorno aislado deja de ofrecer el proveedor entre la verificación de tarifa y el envío: lo bloquea el camino de envío', async () => {
    const { S, C, client, prompts, ipc, logs, settle } = await setup()
    const first = client.config.providers.getMockImplementation()!
    let calls = 0
    // La primera lectura del catálogo (verificación del núcleo) lo trae; la del proveedor del entorno aislado, ya sin él.
    client.config.providers.mockImplementation(async (...a: unknown[]) =>
      ++calls <= 1 ? first(...(a as [])) : { data: { providers: [], default: {} } }
    )
    await settle()
    expect(prompts).toHaveLength(0)
    expect([sandboxProviderNotice(), sandboxProviderPendingNotice()].map((m) => 'fallo: ' + m)).toContain(logs.at(-1)?.reason)
    expect(ipc).not.toContain('tasks:restore:create')
    expect(S.useSessions.getState().status[SID] ?? 'idle').toBe('idle')
    expect(S.useSessions.getState().errors[SID] ?? null).toBeNull()
    expect(C.useTasks.getState().sending).toBe(false)
  })

  it('control detenido (⌘⇧Esc) en main: no se envía ni se reanuda', async () => {
    const { prompts, logs, ipc, settle } = await setup({ controlStopped: true })
    await settle()
    expect(prompts).toHaveLength(0)
    expect(logs.at(-1)).toMatchObject({ sent: false, reason: 'bloqueado' })
    expect(ipc).not.toContain('tasks:restore:create')
  })

  it('el motor rechaza el mensaje: la tarea vuelve a reposo, sin aviso de error', async () => {
    const { S, prompts, logs, settle } = await setup({ promptError: true })
    await settle()
    expect(prompts).toHaveLength(1)
    expect(logs.at(-1)).toMatchObject({ sent: false, reason: 'bloqueado' })
    expect(S.useSessions.getState().status[SID]).toBe('idle')
    expect(S.useSessions.getState().errors[SID] ?? null).toBeNull()
  })

  it('tarifa cero no confirmada: nunca se envía (ni con otro modelo)', async () => {
    const { prompts, logs, settle } = await setup({ free: false })
    await settle()
    expect(prompts).toHaveLength(0)
    expect(logs.at(-1)).toMatchObject({ sent: false, reason: expect.stringMatching(/^fallo: /) })
  })

  it('pedido con modelo de pago (sin marca gratuita y catálogo con precio): no gasta dinero sin que la persona lo pida', async () => {
    const { prompts, ipc, logs, settle } = await setup({ unmarked: true, free: false })
    await settle()
    expect(prompts).toHaveLength(0)
    expect(logs.at(-1)).toMatchObject({ sent: false, reason: 'de-pago' })
    expect(ipc).not.toContain('tasks:restore:create')
  })

  it('pedido sin marca pero con modelo de coste cero verificado en el catálogo: sí sale, por el camino real y marcado gratuito', async () => {
    const { prompts, logs, settle } = await setup({ unmarked: true })
    await settle()
    expect(logs.at(-1)).toMatchObject({ sent: true, reason: 'enviado' })
    expect(prompts).toHaveLength(1)
    const part = (prompts[0]!.parts as Array<{ metadata?: Record<string, unknown> }>)[0]!
    expect(part.metadata).toEqual({ lazunox: VIDEO_REMINDER_KEY, lazunox_free_only: true })
  })

  it('la persona empieza a escribir mientras se prepara el recordatorio (punto de restauración): se cancela', async () => {
    const x = await setup()
    const invoke = (window as unknown as { api: { tasks: { invoke: ReturnType<typeof vi.fn> } } }).api.tasks.invoke
    const base = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...rest: unknown[]) => {
      if (channel === 'tasks:restore:create') x.C.useTasks.setState({ draft: 'espera, quiero otra cosa' })
      return base(channel, ...rest)
    })
    await x.settle()
    expect(x.prompts).toHaveLength(0)
    expect(x.logs.at(-1)).toMatchObject({ sent: false, reason: 'bloqueado' })
    expect(x.C.useTasks.getState().draft).toBe('espera, quiero otra cosa')
    expect(x.C.useTasks.getState().sending).toBe(false)
    expect(x.S.useSessions.getState().status[SID] ?? 'idle').toBe('idle')
  })

  it('Control total (agente computer): no es suyo, no se recuerda', async () => {
    const { prompts, logs, settle } = await setup({ agent: 'computer' })
    await settle()
    expect(prompts).toHaveLength(0)
    expect(logs.at(-1)?.reason).toBe('sin-modo')
  })

  it('permiso pendiente en el motor: no se envía', async () => {
    const { prompts, logs, settle } = await setup({ permissions: [{ id: 'p1', sessionID: SID }] })
    await settle()
    expect(prompts).toHaveLength(0)
    expect(logs.at(-1)?.reason).toBe('pendiente')
  })

  it.each([
    ['la tarea sigue ocupada', (x: Awaited<ReturnType<typeof setup>>) => x.S.useSessions.getState().setStatus(SID, 'busy')],
    ['la persona está escribiendo en esta tarea', (x: Awaited<ReturnType<typeof setup>>) => x.C.useTasks.setState({ draft: 'otra cosa' })],
    [
      'permiso pendiente en la interfaz (de un ayudante)',
      (x: Awaited<ReturnType<typeof setup>>) => {
        x.S.useSessions
          .getState()
          .upsertSession({ id: 'hijo', parentID: SID, directory: DIR, time: { created: 1, updated: 1 } } as never, SOURCE)
        x.C.useTasks.setState({ permissions: { p: { id: 'p', sessionID: 'hijo' } as never } })
      }
    ],
    [
      'pregunta pendiente',
      (x: Awaited<ReturnType<typeof setup>>) => x.C.useTasks.setState({ questions: { q: { id: 'q', sessionID: SID } as never } })
    ],
    [
      'tarjeta de acceso pendiente',
      (x: Awaited<ReturnType<typeof setup>>) => x.C.useTasks.setState({ accessRequest: { id: 'r' } as never })
    ],
    ['control detenido en la interfaz', (x: Awaited<ReturnType<typeof setup>>) => x.C.useTasks.setState({ controlStoppedAt: 1 })],
    [
      'tarea interrumpida al cerrar la app',
      (x: Awaited<ReturnType<typeof setup>>) => x.C.useTasks.setState({ interrupted: { [SID]: true } })
    ],
    ['otro envío en curso', (x: Awaited<ReturnType<typeof setup>>) => x.C.useTasks.setState({ sending: true })]
  ])('no listo: %s', async (_l, arrange) => {
    const x = await setup()
    arrange(x)
    await x.settle()
    expect(x.prompts).toHaveLength(0)
    expect(x.logs.at(-1)?.reason).toBe('no-listo')
  })

  it('no es suyo: otra carpeta, una sesión hija o una sesión de otro motor', async () => {
    const x = await setup()
    expect(x.mode.owns(SID, '/otra', 'tasks')).toBe(false)
    expect(x.mode.owns(SID, DIR, 'tasks')).toBe(true)
    x.S.useSessions
      .getState()
      .upsertSession({ id: 'hijo', parentID: SID, directory: DIR, time: { created: 1, updated: 1 } } as never, SOURCE)
    expect(x.mode.owns('hijo', DIR, 'tasks')).toBe(false)
    x.S.useSessions.getState().upsertSession({ id: 'ajena', directory: DIR, time: { created: 1, updated: 1 } } as never, 'http://otro')
    expect(x.mode.owns('ajena', DIR, 'tasks')).toBe(false)
  })

  it('si la conversación cambia en la interfaz durante el envío (otro mensaje), no sale', async () => {
    const x = await setup()
    // El punto de restauración tarda: mientras tanto llega otro mensaje a la tarea.
    const invoke = (window as unknown as { api: { tasks: { invoke: ReturnType<typeof vi.fn> } } }).api.tasks.invoke
    const base = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...rest: unknown[]) => {
      if (channel === 'tasks:restore:create')
        x.S.useSessions.setState((s) => ({
          messages: { ...s.messages, [SID]: [...(s.messages[SID] ?? []), { info: { id: 'u9', role: 'user' }, parts: [] } as never] }
        }))
      return base(channel, ...rest)
    })
    await x.settle()
    expect(x.prompts).toHaveLength(0)
    expect(x.logs.at(-1)).toMatchObject({ sent: false, reason: 'bloqueado' })
    expect(x.S.useSessions.getState().status[SID] ?? 'idle').toBe('idle')
  })
})
