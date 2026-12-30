/**
 * F8-B546: Detener en una superficie y enviar desde otra. Dos ventanas (Mac y celular) con sus propios almacenes y su código real de
 * detener, enviar y decidir permisos; comparten un motor simulado y el registro real de main. Las llamadas del celular pasan por su política.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message, Part, PermissionRequest } from '@opencode-ai/sdk/v2/client'
import { chatApprovalRules } from '@shared/chat-approvals'
import { REMOTE_SURFACE } from '@shared/platform-caps'
import { decide } from '../main/remote/policy'
import { TurnOrigins } from '../main/opencode/turn-origin'
import type { FolderRequestDecision } from '../renderer/src/features/tasks/impl/actions'
import {
  assistantMessage,
  makeSession,
  msgUpdated,
  partUpdated,
  permAsked,
  sessionCreated,
  statusBusy,
  statusIdle,
  textPart,
  toolPart,
  userMessage,
  type TraceEvent
} from './fixtures/events'

vi.mock('../renderer/src/lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
// Solo se crea otro cliente si vincular la carpeta reinicia el motor. La reconexión y sus almacenes son reales.
vi.mock('@opencode-ai/sdk/v2/client', async (original) => ({
  ...(await original<object>()),
  createOpencodeClient: () => engine({}, () => false)
}))
vi.mock('../renderer/src/lib/opencode', async (original) => ({
  ...(await original<object>()),
  startEventStream: () => () => undefined
}))
vi.mock('../renderer/src/lib/ai-gate', async (original) => ({
  ...(await original<object>()),
  currentAiGate: () => ({ effective: { providerID: 'p', modelID: 'm' }, gate: { blocked: false } })
}))

const DIR = '/trabajo'
const MODEL = { providerID: 'p', modelID: 'm' }
type Mode = 'chat' | 'code' | 'tasks'
interface Surface {
  deliver(ev: TraceEvent): void
  send(): Promise<unknown>
  stop(): Promise<unknown>
  reload(): Promise<unknown>
  approve(p: string | PermissionRequest): Promise<unknown>
  request(id: string): PermissionRequest
  /** Las respuestas de esta ventana no llegan al motor. */
  lose: boolean
  /** Un envío que no pidió la persona en ese momento. */
  automatic?(): Promise<unknown>
  folder?(id: string | PermissionRequest, d: FolderRequestDecision): Promise<unknown>
  fullAccess?(): void
  kill?(stopped: boolean): void
  cards(): string[]
  /** Respuestas que esta ventana mandó al motor. */
  replies: Record<string, string>
}

function propertiesOf({ event }: TraceEvent): PermissionRequest {
  if (event.type !== 'permission.asked') throw new Error('Falta la solicitud')
  return event.properties
}

let main: TurnOrigins
let surfaces: Surface[]
/** Mensajes aceptados por el motor, con el id que traían. */
let sent: string[]
let pending: PermissionRequest[]
let onPrompt: (() => Promise<void>) | null
/** Historial que guarda el motor, reciba o no los eventos cada ventana. */
let history: Record<string, { info: Message; parts: Part[] }[]>
/** Punto de espera al leer la prueba en el motor. */
let onRead: (() => Promise<void>) | null
/** El celular sin conexión con main. */
let offline: boolean
let clock: number
/** Canales de main usados, aparte de los del origen de los turnos, y lo que responden. */
let calls: string[]
let ipc: Record<string, unknown>

/** La interfaz lee `window.api` al cargarse y también al vuelo: hay que ponerla antes de actuar en cada ventana. */
function apiOf(remote: boolean) {
  const listeners = new Map<string, (payload: unknown) => void>()
  return {
    platform: remote ? REMOTE_SURFACE : 'darwin',
    on: (channel: string, listener: (payload: unknown) => void) => {
      listeners.set(channel, listener)
      return () => listeners.delete(channel)
    },
    kill: (stopped: boolean) => {
      const notify = listeners.get('computer:killState')
      if (!notify) throw new Error('Falta la suscripción de parada global')
      notify({ stopped, stoppedAt: Date.now(), shortcutRegistered: true })
    },
    invoke: async (channel: string, payload: { sessionID: string; messageID: string }) => {
      if (!channel.startsWith('turns:')) {
        calls.push(channel)
        return { ok: true, data: (await ipc[channel]) ?? null }
      }
      if (remote && offline) throw new Error('sin conexión')
      const ctx = { allowedDirs: [DIR], chatDirs: [DIR], sessionDir: () => DIR }
      const allowed = decide({ kind: 'ipc', channel, payload }, ctx)
      if (remote && !('allow' in allowed && allowed.allow)) return { ok: false, error: 'política' }
      if (channel === 'turns:start') return { ok: true, data: main.start(payload.sessionID) }
      if (channel === 'turns:check') return { ok: true, data: main.has(payload.sessionID, payload.messageID) }
      main.stop(payload.sessionID)
      return { ok: true, data: undefined }
    }
  }
}

function engine(replies: Record<string, string>, lost: () => boolean) {
  return {
    session: {
      promptAsync: async ({ messageID }: { messageID?: string }) => {
        await onPrompt?.()
        sent.push(messageID ?? `msg_motor${sent.length}`)
        return { data: {} }
      },
      abort: async () => ({ data: true }),
      update: async (a: { sessionID: string; permission: never }) => ({
        data: makeSession(a.sessionID, DIR, { permission: a.permission })
      }),
      list: async () => ({ data: [makeSession('s', DIR)] }),
      status: async () => ({ data: {} }),
      message: async ({ sessionID, messageID, directory }: { sessionID: string; messageID: string; directory: string }) => {
        await onRead?.()
        const data = directory === DIR ? history[sessionID]?.find((m) => m.info.id === messageID) : undefined
        return data ? { data } : { error: { name: 'NotFoundError' } }
      },
      messages: async ({ sessionID }: { sessionID: string }) => ({ data: history[sessionID] ?? [] }),
      get: async ({ sessionID }: { sessionID: string }) => ({
        data: makeSession(sessionID, DIR, sessionID === 'h' ? { parentID: 's' } : {})
      }),
      todo: async () => ({ data: [] })
    },
    permission: {
      list: async () => ({ data: pending }),
      reply: async ({ requestID, reply }: { requestID: string; reply: string }) => {
        if (lost()) throw new Error('sin red')
        replies[requestID] = reply
        return { data: true }
      }
    },
    question: { list: async () => ({ data: [] }) },
    v2: { permission: { request: { list: async () => ({ data: { data: [] } }) } } }
  } as never
}

async function open(mode: Mode, remote: boolean): Promise<Surface> {
  vi.resetModules()
  const api = { ...apiOf(remote), tasks: apiOf(remote) }
  const here = (): void => void ((window as unknown as { api: unknown }).api = api)
  here()
  const replies: Record<string, string> = {}
  const common = { replies, lose: false }
  const client = engine(replies, () => common.lose)
  const { useServer } = await import('../renderer/src/stores/server')
  const { useSessions } = await import('../renderer/src/stores/sessions')
  const act =
    <A extends unknown[], R>(fn: (...a: A) => R) =>
    (...a: A): R => (here(), fn(...a))
  if (mode === 'chat') {
    const { useChat } = await import('../renderer/src/features/chat/store')
    const chat = await import('../renderer/src/features/chat/actions')
    const { answerChatApproval, loadChatApprovals, useChatApprovals } = await import('../renderer/src/features/chat/approvals')
    const { routeEventToSessions } = await import('../renderer/src/stores/eventRouter')
    useServer.setState({ client, connection: { baseUrl: 'http://x', authorization: 'a', chatDirectory: DIR } as never })
    useSessions.getState().upsertSession(makeSession('s', DIR, { permission: chatApprovalRules('manual') }))
    useChat.getState().setActive('s')
    return Object.assign(common, {
      request: (id: string) => useChatApprovals.getState().pending[id] as PermissionRequest,
      deliver: act((ev: TraceEvent) => routeEventToSessions(ev.event, DIR)),
      send: act(() => chat.sendChatMessage('sigue')),
      stop: act(() => chat.abortChat('s')),
      reload: act(() => loadChatApprovals()),
      approve: act((p: string | PermissionRequest) =>
        answerChatApproval(typeof p === 'string' ? useChatApprovals.getState().pending[p] : p, 'once')
      ),
      cards: () => Object.keys(useChatApprovals.getState().pending)
    })
  }
  if (mode === 'code') {
    const { useCode } = await import('../renderer/src/features/code/impl/store')
    const code = useCode.getState
    useServer.setState({ client })
    useCode.setState({ directory: DIR, openDirectories: [DIR], trustedFolders: [DIR] })
    code().applyEvent(sessionCreated(makeSession('s', DIR)).event, DIR)
    code().setModel(MODEL)
    useCode.setState({ activeSessionID: 's', messages: { s: [] }, sessionModels: { s: { model: MODEL, variant: null, requested: true } } })
    return Object.assign(common, {
      request: (id: string) => code().permissions[id] as never,
      deliver: act((ev: TraceEvent) => code().applyEvent(ev.event, DIR)),
      send: act(() => code().send('sigue', [], [], 's')),
      automatic: act(async () => {
        useCode.setState({ runState: { s: 'busy' } })
        code().enqueue('s', 'en cola', [], [])
        // El reposo del turno anterior saca la cola sola.
        here()
        code().applyEvent(statusBusy('s', DIR).event, DIR)
        code().applyEvent(statusIdle('s', DIR).event, DIR)
        await vi.waitFor(() => expect(sent).toHaveLength(1))
      }),
      stop: act(() => code().abort('s')),
      reload: act(() => code().loadSessions(DIR)),
      approve: act((p: string | PermissionRequest) =>
        code().replyPermission(typeof p === 'string' ? code().permissions[p] : (p as never), 'once')
      ),
      cards: () => Object.keys(code().permissions)
    })
  }
  const { useTasks, handleEvent, resync } = await import('../renderer/src/features/tasks/impl/store')
  const tasks = await import('../renderer/src/features/tasks/impl/actions')
  const conn = { folder: DIR, directory: DIR, pathMap: { kind: 'identity' }, baseUrl: 'http://t', fullAccess: false, sandboxed: false }
  useTasks.setState({ client, folder: DIR, activeTaskId: 's', phase: 'ready', conn: conn as never })
  useSessions.getState().upsertSession(makeSession('s', DIR), 'http://t')
  return Object.assign(common, {
    deliver: act((ev: TraceEvent) => handleEvent(ev.event, DIR)),
    send: act(() => tasks.sendToTask('sigue', MODEL)),
    automatic: act(() =>
      tasks.sendVideoReminderToTask({
        sessionID: 's',
        directory: DIR,
        text: 'recordatorio',
        request: 'sigue',
        metadata: {},
        model: MODEL,
        agent: 'tasks'
      } as never)
    ),
    folder: act(async (p: string | PermissionRequest, d: FolderRequestDecision) => {
      await tasks.answerFolderRequest(typeof p === 'string' ? useTasks.getState().permissions[p] : p, d)
      if (useTasks.getState().error) throw new Error(useTasks.getState().error!)
    }),
    request: (id: string) => useTasks.getState().permissions[id],
    fullAccess: () => useTasks.setState({ conn: { ...conn, fullAccess: true } as never }),
    kill: act(api.tasks.kill),
    stop: act(() => tasks.abortTask()),
    reload: act(() => resync()),
    approve: act((p: string | PermissionRequest) => tasks.replyPermission(typeof p === 'string' ? p : p.id, 'once')),
    cards: () => Object.keys(useTasks.getState().permissions)
  })
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 5))
/** Ventanas que ahora mismo reciben los eventos. */
let online: Surface[]
const all = (ev: TraceEvent): void => online.forEach((s) => s.deliver(ev))
/** Un pedido y su respuesta en curso, como los publica el motor. */
function turn(user: string, answer: string, session = 's', text = 'pedido', part: Record<string, unknown> = {}): void {
  const time = { created: ++clock }
  const order = { info: userMessage(user, session, { time }), parts: [textPart(`t-${user}`, user, session, text, part)] }
  const reply = { info: assistantMessage(answer, session, { time, parentID: user }), parts: [] }
  ;(history[session] ??= []).push(order, reply)
  all(msgUpdated(order.info, DIR))
  all(partUpdated(order.parts[0], DIR))
  all(msgUpdated(reply.info, DIR))
}
/** La llamada `task` que hace `answer` en la raíz; `start` es su hora de inicio. */
function task(answer: string, child: string, prompt: string, start = ++clock): void {
  const state = { status: 'running', input: { prompt, task_id: child }, metadata: { sessionId: child }, time: { start } }
  const part = toolPart(`p-${answer}-${child}`, answer, 's', 'task', state)
  history.s.find((m) => m.info.id === answer)!.parts.push(part)
  all(partUpdated(part, DIR))
}
const request = (id: string, answer?: string, session = 's'): TraceEvent => {
  const tool = answer ? { messageID: answer, callID: `c-${id}` } : undefined
  return permAsked({ id, sessionID: session, permission: 'websearch', patterns: ['pan'], tool }, DIR)
}

beforeEach(() => {
  main = new TurnOrigins()
  sent = []
  pending = []
  onPrompt = null
  onRead = null
  offline = false
  history = {}
  calls = []
  ipc = {}
  clock = Date.now() + 1000
  localStorage.clear()
})

it('la excepción solo sirve al mismo cliente, conversación, mensaje y llamada', async () => {
  vi.resetModules()
  const api = apiOf(false)
  ;(window as unknown as { api: unknown }).api = api
  const { noteStop, checkLaterTurn, isLaterTurn } = await import('../renderer/src/features/code/impl/turn-origin')
  const client = engine({}, () => false)
  const other = engine({}, () => false)
  online = []
  noteStop('s')
  turn(main.start('s'), 'msg_r1')
  const request = { id: 'p', sessionID: 's', tool: { messageID: 'msg_r1', callID: 'c' } }
  const done = Promise.withResolvers<boolean>()
  expect(checkLaterTurn(request, 's', { client, directory: DIR, parentOf: () => undefined }, done.resolve)).toBe(true)
  expect(await done.promise).toBe(true)
  expect(isLaterTurn(request, 's', client)).toBe(true)
  expect(isLaterTurn(request, 's', other)).toBe(false)
  expect(isLaterTurn(request, 'otra', client)).toBe(false)
  expect(isLaterTurn({ ...request, sessionID: 'h' }, 's', client)).toBe(false)
  expect(isLaterTurn({ ...request, tool: { ...request.tool, callID: 'b' } }, 's', client)).toBe(false)
  expect(isLaterTurn({ ...request, tool: { ...request.tool, messageID: 'otro' } }, 's', client)).toBe(false)
  noteStop('s')
  expect(isLaterTurn(request, 's', client)).toBe(false)
})

describe.each(['chat', 'code', 'tasks'] as const)('%s: permisos tras Detener en otra superficie', (mode) => {
  describe.each([
    ['Mac', 'celular'],
    ['celular', 'Mac']
  ])('se detiene en %s y se envía desde %s', (stopAt) => {
    let stopper: Surface
    let sender: Surface
    beforeEach(async () => {
      surfaces = [await open(mode, false), await open(mode, true)]
      // Cargar las dos ventanas puede tardar más de un segundo: el reloj del motor sigue yendo por delante de la parada.
      clock = Date.now() + 1000
      ;[stopper, sender] = stopAt === 'Mac' ? surfaces : [surfaces[1], surfaces[0]]
      online = surfaces
      turn('msg_viejo', 'msg_r0')
      await stopper.stop()
      await settle()
    })
    const sendAndRun = async (): Promise<void> => {
      await sender.send()
      expect(sent).toHaveLength(1)
      turn(sent[0], 'msg_r1')
    }

    it('el permiso del turno nuevo queda para la persona en las dos', async () => {
      await sendAndRun()
      all(request('nuevo', 'msg_r1'))
      await settle()
      expect(stopper.replies).toEqual({})
      expect(stopper.cards()).toEqual(['nuevo'])
      expect(sender.cards()).toEqual(['nuevo'])
      await stopper.approve('nuevo')
      expect(stopper.replies).toEqual({ nuevo: 'once' })
    })

    it('se siguen rechazando el del turno detenido y los que no prueban su origen', async () => {
      await sendAndRun()
      all(request('viejo', 'msg_r0'))
      all(request('sin-herramienta'))
      all(request('sin-historial', 'msg_desconocido'))
      await settle()
      expect(stopper.replies).toEqual({ viejo: 'reject', 'sin-herramienta': 'reject', 'sin-historial': 'reject' })
      expect(stopper.cards()).toEqual([])
    })

    it('un turno automático no acredita nada, aunque llegue después del envío', async () => {
      await sendAndRun()
      turn('msg_automatico', 'msg_r2')
      all(request('automático', 'msg_r2'))
      await settle()
      expect(stopper.replies).toEqual({ automático: 'reject' })
    })

    it('detener de nuevo retira lo acreditado y lo que ya se había admitido', async () => {
      await sendAndRun()
      stopper.deliver(request('a', 'msg_r1'))
      await settle()
      expect(stopper.cards()).toEqual(['a'])
      await stopper.stop()
      await settle()
      stopper.deliver(request('b', 'msg_r1'))
      await settle()
      expect(stopper.replies).toEqual({ a: 'reject', b: 'reject' })
      expect(stopper.cards()).toEqual([])
    })

    it('lo admitido deja de valer al detener aunque el rechazo no llegue al motor', async () => {
      await sendAndRun()
      stopper.deliver(request('a', 'msg_r1'))
      await settle()
      const card = stopper.request('a')
      stopper.lose = true
      await stopper.stop()
      await settle()
      stopper.lose = false
      await stopper.approve(card)
      expect(stopper.replies.a).not.toBe('once')
    })

    it('un eco pendiente del turno detenido no se puede aprobar al reanudar aquí', async () => {
      const gate = Promise.withResolvers<void>()
      const reading = Promise.withResolvers<void>()
      onRead = () => {
        reading.resolve()
        return gate.promise
      }
      const old = request('pendiente', 'msg_r0')
      stopper.deliver(old)
      await reading.promise
      await stopper.send()
      expect(sent).toHaveLength(1)
      stopper.deliver(old)
      if (stopper.cards().includes('pendiente')) await stopper.approve('pendiente')
      const early = { ...stopper.replies }
      gate.resolve()
      await settle()
      expect(early).not.toHaveProperty('pendiente', 'once')
      expect(stopper.replies).toEqual({ pendiente: 'reject' })
      expect(stopper.cards()).toEqual([])
    })

    it('un envío posterior a la segunda parada no revalida lo que se estaba comprobando', async () => {
      await sendAndRun()
      const gate = Promise.withResolvers<void>()
      main.has = () => true
      onRead = () => gate.promise
      stopper.deliver(request('entre-paradas', 'msg_r1'))
      const stop = stopper.stop()
      gate.resolve()
      await stop
      await settle()
      expect(stopper.replies).toEqual({ 'entre-paradas': 'reject' })
      expect(stopper.cards()).toEqual([])
    })

    it('un envío que iba de camino al detener no se acredita', async () => {
      onPrompt = async () => {
        await stopper.stop()
        await settle()
      }
      await sendAndRun()
      stopper.deliver(request('simultáneo', 'msg_r1'))
      await settle()
      expect(stopper.replies).toEqual({ simultáneo: 'reject' })
    })

    it('al recuperar la lista de pendientes decide igual', async () => {
      await sendAndRun()
      pending = ['nuevo:msg_r1', 'viejo:msg_r0'].map((x) => {
        const [id, answer] = x.split(':')
        return propertiesOf(request(id, answer))
      })
      await stopper.reload()
      await settle()
      expect(stopper.replies).toEqual({ viejo: 'reject' })
      expect(stopper.cards()).toEqual(['nuevo'])
    })

    it('el ayudante que lanzó el turno nuevo pasa; el que venía del detenido, no', async () => {
      await sendAndRun()
      const helper = (id: string, answer: string): void => {
        all(sessionCreated(makeSession(id, DIR, { parentID: 's' })))
        task(answer, id, 'pedido')
        turn(`msg_u-${id}`, `msg_r-${id}`, id)
      }
      helper('h', 'msg_r1')
      helper('hv', 'msg_r0')
      all(request('ayudante', 'msg_r-h', 'h'))
      all(request('ayudante-viejo', 'msg_r-hv', 'hv'))
      await settle()
      expect(stopper.replies).toEqual({ 'ayudante-viejo': 'reject' })
      expect(stopper.cards()).toEqual(['ayudante'])
    })

    it('sin los eventos del turno nuevo lee la prueba en el motor antes de decidir', async () => {
      online = [sender]
      await sendAndRun()
      all(sessionCreated(makeSession('h', DIR, { parentID: 's' })))
      task('msg_r1', 'h', 'pedido')
      turn('msg_uh', 'msg_rh', 'h')
      stopper.deliver(sessionCreated(makeSession('h', DIR, { parentID: 's' })))
      pending = [request('nuevo', 'msg_r1'), request('ayudante', 'msg_rh', 'h'), request('viejo', 'msg_r0')].map(propertiesOf)
      await stopper.reload()
      await settle()
      expect(stopper.replies).toEqual({ viejo: 'reject' })
      expect(stopper.cards().sort()).toEqual(['ayudante', 'nuevo'])
    })

    it('si el motor no puede dar la prueba, se rechaza', async () => {
      await sendAndRun()
      onRead = () => Promise.reject(new Error('sin red'))
      stopper.deliver(request('sin-prueba', 'msg_r1'))
      await settle()
      expect(stopper.replies).toEqual({ 'sin-prueba': 'reject' })
    })

    it('detener mientras se lee la prueba la invalida, y entretanto no se puede aprobar', async () => {
      await sendAndRun()
      const gate = Promise.withResolvers<void>()
      onRead = () => gate.promise
      stopper.deliver(request('en-curso', 'msg_r1'))
      if (stopper.cards().length) await stopper.approve('en-curso')
      expect(stopper.replies['en-curso']).not.toBe('once')
      const stop = stopper.stop()
      gate.resolve()
      await stop
      await settle()
      expect(stopper.replies).toEqual({ 'en-curso': 'reject' })
      expect(stopper.cards()).toEqual([])
    })

    it('si vuelve a llegar mientras se lee la prueba, no se abre ni se puede aprobar antes de tiempo', async () => {
      all(sessionCreated(makeSession('h', DIR, { parentID: 's' })))
      task('msg_r0', 'h', 'pedido')
      turn('msg_u1', 'msg_h1', 'h')
      await stopper.stop()
      // Esta ventana reanuda: del ayudante solo queda su propio corte.
      await stopper.send()
      const gate = Promise.withResolvers<void>()
      onRead = () => gate.promise
      stopper.deliver(request('eco', 'msg_h1', 'h'))
      turn('msg_u2', 'msg_h2', 'h', 'otro')
      stopper.deliver(request('eco', 'msg_h2', 'h'))
      if (stopper.cards().length) await stopper.approve('eco')
      expect(stopper.replies).toEqual({})
      gate.resolve()
      await settle()
      expect(stopper.replies).toEqual({ eco: 'reject' })
      expect(stopper.cards()).toEqual([])
    })

    it('respondido en otra parte mientras se lee la prueba, no reaparece', async () => {
      await sendAndRun()
      const gate = Promise.withResolvers<void>()
      onRead = () => gate.promise
      stopper.deliver(request('ajeno', 'msg_r1'))
      stopper.deliver({
        event: { id: 'r', type: 'permission.replied', properties: { sessionID: 's', requestID: 'ajeno', reply: 'once' } }
      } as never)
      gate.resolve()
      await settle()
      expect(stopper.replies).toEqual({})
      expect(stopper.cards()).toEqual([])
    })

    it('el mismo ayudante repetido: cada permiso va con su encargo y lo ambiguo se rechaza', async () => {
      all(sessionCreated(makeSession('h', DIR, { parentID: 's' })))
      // El encargo anterior escribe tarde, después de la parada pero antes de la ampliación de la persona.
      task('msg_r0', 'h', 'primero')
      turn('msg_u1', 'msg_h1', 'h', 'primero')
      await sendAndRun()
      task('msg_r1', 'h', 'ampliación')
      turn('msg_u2', 'msg_h2', 'h', 'ampliación')
      // Mismo texto en los dos turnos: no hay forma de saber cuál lo pidió.
      task('msg_r0', 'h', 'repite')
      task('msg_r1', 'h', 'repite')
      turn('msg_u3', 'msg_h3', 'h', 'repite')
      all(request('anterior', 'msg_h1', 'h'))
      all(request('ampliado', 'msg_h2', 'h'))
      all(request('ambiguo', 'msg_h3', 'h'))
      await settle()
      expect(stopper.replies).toEqual({ anterior: 'reject', ambiguo: 'reject' })
      expect(stopper.cards()).toEqual(['ampliado'])
    })

    it('una llamada posterior al encargo no se lo atribuye, aunque pida lo mismo', async () => {
      all(sessionCreated(makeSession('h', DIR, { parentID: 's' })))
      turn('msg_u1', 'msg_h1', 'h')
      await sendAndRun()
      task('msg_r1', 'h', 'pedido')
      all(request('anterior', 'msg_h1', 'h'))
      await settle()
      expect(stopper.replies).toEqual({ anterior: 'reject' })
    })

    if (mode !== 'chat')
      it('lo que sale solo (cola de Code, recordatorio de Overdrive) no se acredita', async () => {
        const start = vi.spyOn(main, 'start')
        await sender.automatic!()
        expect(start).not.toHaveBeenCalled()
        // El id local de la cola solo identifica la entrega. Nunca acredita un envío posterior a Detener.
        expect(sent).toEqual(mode === 'code' ? [expect.stringMatching(/^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/)] : ['msg_motor0'])
        expect(main.has('s', sent[0])).toBe(false)
        turn(sent[0], 'msg_r1')
        stopper.deliver(request('solo', 'msg_r1'))
        await settle()
        expect(stopper.replies).toEqual({ solo: 'reject' })
      })

    it.each(['enlazada', 'sin marca automática', 'orden anterior', 'interrumpida', 'texto ordinario', 'otra sesión', 'orden invertido'])(
      'continuación compactada %s',
      async (caso) => {
        await sendAndRun()
        const marker = 'msg_marcador'
        const time = { created: caso === 'orden invertido' ? 1 : ++clock }
        history.s.push({
          info: userMessage(marker, 's', { time }),
          parts: [{ id: 'prt_m', type: 'compaction', auto: caso !== 'sin marca automática', sessionID: 's', messageID: marker }]
        })
        const metadata = {
          compaction_continue: true,
          lazunox_compactacion: marker,
          lazunox_pedido_original: caso === 'orden anterior' ? 'msg_viejo' : sent[0]
        }
        turn('msg_sigue', 'msg_r2', 's', 'Continúa', { synthetic: caso !== 'texto ordinario', metadata })
        if (caso === 'otra sesión') history.s.find((m) => m.info.id === marker)!.info.sessionID = 'ajena'
        if (caso === 'interrumpida') main.stop('s')
        stopper.deliver(request('compactado', 'msg_r2'))
        await settle()
        if (caso === 'enlazada') {
          expect(stopper.replies).toEqual({})
          expect(stopper.cards()).toEqual(['compactado'])
        } else {
          expect(stopper.replies).toEqual({ compactado: 'reject' })
          expect(stopper.cards()).toEqual([])
        }
      }
    )

    // Los motores anteriores no acreditan el envío, aunque indiquen que la continuación es automática.
    it('tras compactar a mitad de turno falta el enlace del motor y se rechaza', async () => {
      await sendAndRun()
      const metadata = { compaction_continue: true, lazunox_compactacion: 'msg_marcador' }
      turn('msg_sigue', 'msg_r2', 's', 'Continúa', { synthetic: true, metadata })
      stopper.deliver(request('compactado', 'msg_r2'))
      await settle()
      expect(stopper.replies).toEqual({ compactado: 'reject' })
    })
  })

  it('si main no supo de la parada del celular, no hay prueba que valga', async () => {
    surfaces = online = [await open(mode, false), await open(mode, true)]
    turn('msg_viejo', 'msg_r0')
    offline = true
    await surfaces[1].stop()
    offline = false
    await surfaces[0].send()
    turn(sent[0], 'msg_r1')
    surfaces[1].deliver(request('nuevo', 'msg_r1'))
    await settle()
    expect(surfaces[1].replies).toEqual({ nuevo: 'reject' })
  })

  it('la parada global retira la prueba de todos los envíos', async () => {
    surfaces = online = [await open(mode, false), await open(mode, true)]
    await surfaces[0].stop()
    await surfaces[1].send()
    turn(sent[0], 'msg_r1')
    main.stopAll()
    surfaces[0].deliver(request('cortado', 'msg_r1'))
    await settle()
    expect(surfaces[0].replies).toEqual({ cortado: 'reject' })
  })
})

describe('Overdrive: carpeta pedida por un turno enviado desde el celular tras Detener en el Mac', () => {
  const allow = { kind: 'allow', path: '/otra', mode: 'ro' } as const
  let mac: Surface
  beforeEach(async () => {
    surfaces = online = [await open('tasks', false), await open('tasks', true)]
    mac = surfaces[0]
    await mac.stop()
    await surfaces[1].send()
    turn(sent[0], 'msg_r1')
    const tool = { messageID: 'msg_r1', callID: 'c' }
    mac.deliver(permAsked({ id: 'carpeta', sessionID: 's', permission: 'external_directory', patterns: ['/otra/*'], tool }, DIR))
    await settle()
    expect(mac.cards()).toEqual(['carpeta'])
  })

  it('con Acceso completo se permite una vez, sin guardar confianza', async () => {
    await mac.fullAccess!()
    await mac.folder!('carpeta', { ...allow, trust: false })
    expect(mac.replies).toEqual({ carpeta: 'once' })
    expect(calls).not.toContain('tasks:trusted:set')
  })

  it('con Acceso completo se permite siempre y se guarda la confianza', async () => {
    await mac.fullAccess!()
    await mac.folder!('carpeta', { ...allow, trust: true })
    expect(mac.replies).toEqual({ carpeta: 'always' })
    expect(calls).toContain('tasks:trusted:set')
  })

  it('aislada, vincula la carpeta y reanuda con un envío de esta ventana', async () => {
    ipc = { 'tasks:folders:check': { ok: true, normalized: '/otra' }, 'tasks:folders:link': { linked: [], trusted: [], restarted: false } }
    await mac.folder!('carpeta', { ...allow, trust: false })
    expect(mac.replies).toEqual({ carpeta: 'reject' })
    expect(calls).toContain('tasks:folders:link')
    expect(sent).toHaveLength(2)
  })

  it('se puede rechazar', async () => {
    await mac.folder!('carpeta', { kind: 'deny' } as never)
    expect(mac.replies).toEqual({ carpeta: 'reject' })
    expect(calls).not.toContain('tasks:folders:link')
  })

  it('una segunda parada invalida la tarjeta que ya estaba a la vista', async () => {
    const old = mac.request('carpeta')
    await mac.stop()
    expect(mac.cards()).toEqual([])
    calls = []
    await mac.folder!(old, { ...allow, trust: true })
    expect(mac.replies).toEqual({ carpeta: 'reject' })
    expect(calls).toEqual([])
  })

  it('una segunda parada mientras se vincula la carpeta no reanuda la tarea', async () => {
    const link = Promise.withResolvers<unknown>()
    ipc = { 'tasks:folders:check': { ok: true, normalized: '/otra' }, 'tasks:folders:link': link.promise }
    const done = mac.folder!('carpeta', { ...allow, trust: false })
    await vi.waitFor(() => expect(calls).toContain('tasks:folders:link'))
    await mac.stop()
    link.resolve({ linked: [], trusted: [], restarted: false })
    await done
    expect(sent).toHaveLength(1)
  })

  it.each(['ninguna', 'local', 'global', 'estado activo'])('reconexión al vincular una carpeta con parada %s', async (stop) => {
    const start = Promise.withResolvers<unknown>()
    ipc = {
      'tasks:folders:check': { ok: true, normalized: '/otra' },
      'tasks:folders:link': { linked: [], trusted: [], restarted: true },
      'tasks:start': start.promise
    }
    const done = mac.folder!('carpeta', { ...allow, trust: false })
    await vi.waitFor(() => expect(calls).toContain('tasks:start'))
    if (stop === 'local') await mac.stop()
    if (stop === 'global' || stop === 'estado activo') mac.kill!(stop === 'global')
    start.resolve({ folder: DIR, directory: DIR, pathMap: { kind: 'identity' }, baseUrl: 'http://t2', fullAccess: false, sandboxed: false })
    await done
    expect(mac.replies).toEqual({ carpeta: 'reject' })
    expect(sent).toHaveLength(stop === 'local' || stop === 'global' ? 1 : 2)
  })
})
