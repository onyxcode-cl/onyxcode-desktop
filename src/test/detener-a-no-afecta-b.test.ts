/**
 * Detener la conversación A (`s`) no toca a B (`b`), tampoco al parar el control del equipo. El motor es simulado; las ventanas, el
 * servicio de control, su cableado en main y el registro de turnos son los reales. Arnés derivado de detener-otra-superficie.test.ts.
 * F8-B546: Detener en una superficie y enviar desde otra. Dos ventanas (Mac y celular) con sus propios almacenes y su código real de
 * detener, enviar y decidir permisos; comparten un motor simulado y el registro real de main. Las llamadas del celular pasan por su política.
 */
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message, Part, PermissionRequest } from '@opencode-ai/sdk/v2/client'
import { chatApprovalRules } from '@shared/chat-approvals'
import { rulesetFor } from '../renderer/src/features/code/impl/permission-rules'
import { REMOTE_SURFACE } from '@shared/platform-caps'
import { decide } from '../main/remote/policy'
import { turnOrigins as main } from '../main/opencode/turn-origin'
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

const electron = vi.hoisted(() => ({ dir: '', shortcut: null as null | (() => void) }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  const area = { x: 0, y: 0, width: 1920, height: 1080 }
  const display = { id: 1, bounds: area, workArea: area }
  return {
    app: { getPath: () => electron.dir, getAppPath: () => electron.dir, isPackaged: false },
    BrowserWindow: class {},
    Notification: class extends EventEmitter {
      show(): void {}
    },
    globalShortcut: { register: (_: string, fn: () => void) => ((electron.shortcut = fn), true), unregister: () => undefined },
    powerMonitor: new EventEmitter(),
    shell: {},
    systemPreferences: { isTrustedAccessibilityClient: () => true, getMediaAccessStatus: () => 'granted' },
    screen: Object.assign(new EventEmitter(), {
      getAllDisplays: () => [display],
      getDisplayNearestPoint: () => display,
      getDisplayMatching: () => display,
      getPrimaryDisplay: () => display
    })
  }
})
vi.mock('../main/computer/overlay', () => ({ ComputerOverlay: class {} }))
vi.mock('../main/computer/assist-window', () => ({ AssistWindow: class {} }))
vi.mock('../main/computer/recorder', () => ({ SkillRecorder: class {} }))
vi.mock('../main/tasks/auto-approver', () => ({ getAutoApprover: () => null }))
vi.mock('../main/extras/prefs', () => ({ extrasPrefs: { get: () => ({ notificationsEnabled: false }) } }))
vi.mock('../renderer/src/lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
// Solo se crea otro cliente si vincular la carpeta reinicia el motor. La reconexión y sus almacenes son reales.
vi.mock('@opencode-ai/sdk/v2/client', async (original) => ({
  ...(await original<object>()),
  createOpencodeClient: ({ baseUrl }: { baseUrl: string }) => (baseUrl.startsWith('http://main-') ? mainClient(baseUrl) : nextClient())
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
  send(id?: string): Promise<unknown>
  stop(id?: string): Promise<unknown>
  reconnect(): Promise<unknown>
  /** «Detener» de una tarea aislada: también para el control si lo usaba. */
  stopIsolated?(id?: string): Promise<unknown>
  listen?(): Promise<unknown>
  emit?(channel: string, payload: unknown): void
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
  /** Tarea que Overdrive va a continuar al terminar de permitir una carpeta. */
  resume?(taskId?: string): string | undefined
  /** Lo que hay en la caja de Overdrive sin enviar; con texto, lo escribe. */
  box?(draft?: string): unknown
  cards(): string[]
  /** Respuestas que esta ventana mandó al motor. */
  replies: Record<string, string>
}

function propertiesOf({ event }: TraceEvent): PermissionRequest {
  if (event.type !== 'permission.asked') throw new Error('Falta la solicitud')
  return event.properties
}

/** Sesiones que cada ventana pidió abortar al motor. */
let aborted: string[]
/** Lo mismo desde main, por servidor, y los servidores que no responden. */
let mainAborted: string[]
let mainFails: Set<string>
let control: Awaited<ReturnType<typeof startControl>> | null
const mainClient = (baseUrl: string): never => {
  const answer = <T>(data: T) => (mainFails.has(baseUrl) ? Promise.reject(new Error('sin respuesta')) : Promise.resolve({ data }))
  return {
    session: {
      abort: ({ sessionID }: { sessionID: string }) => (mainAborted.push(`${baseUrl.slice(12)}:${sessionID}`), answer(true)),
      status: () => answer({ total: { type: 'busy' }, reposo: { type: 'idle' } })
    }
  } as never
}
let nextClient: () => never
let codeList: ReturnType<typeof makeSession>[] | null = null
let failPrompt: boolean
/** Modo de aprobación con el que nacen A y B. */
let approval: 'manual' | 'auto' | 'bypass' = 'manual'
const PARENT: Record<string, string> = { h: 's', hb: 'b' }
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
    emit: (channel: string, payload: unknown) => listeners.get(channel)?.(payload),
    invoke: async (channel: string, payload: { sessionID: string; messageID: string }) => {
      if (control && /^computer:(stop|stopSession|resume|state)$/.test(channel)) {
        const verdict = decide({ kind: 'ipc', channel, payload }, { allowedDirs: [DIR], chatDirs: [DIR], sessionDir: () => DIR })
        if (remote && !('allow' in verdict && verdict.allow)) return { ok: false, error: 'política' }
        return { ok: true, data: (await control.invoke(channel, payload)) ?? null }
      }
      if (!channel.startsWith('turns:')) {
        calls.push(channel)
        return { ok: true, data: (await ipc[channel]) ?? null }
      }
      if (remote && offline) throw new Error('sin conexión')
      const ctx = { allowedDirs: [DIR], chatDirs: [DIR], sessionDir: () => DIR }
      const allowed = decide({ kind: 'ipc', channel, payload }, ctx)
      if (remote && !('allow' in allowed && allowed.allow)) return { ok: false, error: 'política' }
      if (channel === 'turns:start')
        return { ok: true, data: main.start(payload.sessionID, (payload as { fullAccess?: boolean }).fullAccess) }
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
        if (failPrompt) throw new Error('sin red')
        sent.push(messageID ?? `msg_motor${sent.length}`)
        return { data: {} }
      },
      abort: async ({ sessionID }: { sessionID: string }) => (aborted.push(sessionID), { data: true }),
      update: async (a: { sessionID: string; permission: never }) => ({
        data: makeSession(a.sessionID, DIR, { permission: a.permission })
      }),
      list: async () => ({
        data:
          codeList ??
          ['s', 'b', 'h', 'hb'].map((id) =>
            makeSession(id, DIR, PARENT[id] ? { parentID: PARENT[id] } : { permission: chatApprovalRules(approval) })
          )
      }),
      status: async () => ({ data: {} }),
      message: async ({ sessionID, messageID, directory }: { sessionID: string; messageID: string; directory: string }) => {
        await onRead?.()
        const data = directory === DIR ? history[sessionID]?.find((m) => m.info.id === messageID) : undefined
        return data ? { data } : { error: { name: 'NotFoundError' } }
      },
      messages: async ({ sessionID }: { sessionID: string }) => ({ data: history[sessionID] ?? [] }),
      get: async ({ sessionID }: { sessionID: string }) => ({
        data: makeSession(sessionID, DIR, PARENT[sessionID] ? { parentID: PARENT[sessionID] } : { permission: chatApprovalRules(approval) })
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
  const fresh = (): never => engine(replies, () => common.lose)
  const client = fresh()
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
    for (const id of ['s', 'b']) useSessions.getState().upsertSession(makeSession(id, DIR, { permission: chatApprovalRules(approval) }))
    for (const id of ['h', 'hb']) useSessions.getState().upsertSession(makeSession(id, DIR, { parentID: PARENT[id] }))
    useChat.getState().setActive('s')
    return Object.assign(common, {
      request: (id: string) => useChatApprovals.getState().pending[id] as PermissionRequest,
      deliver: act((ev: TraceEvent) => routeEventToSessions(ev.event, DIR)),
      send: act((id: string = 's') => (useChat.getState().setActive(id), chat.sendChatMessage('sigue'))),
      stop: act((id: string = 's') => chat.abortChat(id)),
      reconnect: act(async () => {
        useServer.setState({ client: fresh(), connection: { baseUrl: 'http://y', authorization: 'b', chatDirectory: DIR } as never })
        await loadChatApprovals()
      }),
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
    for (const id of ['s', 'b', 'h', 'hb'])
      code().applyEvent(
        sessionCreated(
          makeSession(
            id,
            DIR,
            PARENT[id] ? { parentID: PARENT[id] } : approval === 'manual' ? {} : { permission: rulesetFor(approval) as never }
          )
        ).event,
        DIR
      )
    code().setModel(MODEL)
    useCode.setState({
      activeSessionID: 's',
      messages: { s: [], b: [] },
      sessionModels: { s: { model: MODEL, variant: null, requested: true }, b: { model: MODEL, variant: null, requested: true } }
    })
    return Object.assign(common, {
      request: (id: string) => code().permissions[id] as never,
      deliver: act((ev: TraceEvent) => code().applyEvent(ev.event, DIR)),
      send: act((id: string = 's') => code().send('sigue', [], [], id)),
      automatic: act(async () => {
        useCode.setState({ runState: { s: 'busy' } })
        code().enqueue('s', 'en cola', [], [])
        // El reposo del turno anterior saca la cola sola.
        here()
        code().applyEvent(statusBusy('s', DIR).event, DIR)
        code().applyEvent(statusIdle('s', DIR).event, DIR)
        await vi.waitFor(() => expect(sent).toHaveLength(1))
      }),
      stop: act((id: string = 's') => code().abort(id)),
      reconnect: act(async () => {
        useServer.setState({ client: fresh() })
        await code().loadSessions(DIR)
      }),
      reload: act(() => code().loadSessions(DIR)),
      approve: act((p: string | PermissionRequest) =>
        code().replyPermission(typeof p === 'string' ? code().permissions[p] : (p as never), 'once')
      ),
      cards: () => Object.keys(code().permissions)
    })
  }
  const { useTasks, handleEvent, resync, makeClient, syncKillState } = await import('../renderer/src/features/tasks/impl/store')
  const tasks = await import('../renderer/src/features/tasks/impl/actions')
  const conn = { folder: DIR, directory: DIR, pathMap: { kind: 'identity' }, baseUrl: 'http://t', fullAccess: false, sandboxed: false }
  nextClient = fresh
  useTasks.setState({ client: makeClient(conn as never), folder: DIR, activeTaskId: 's', phase: 'ready', conn: conn as never })
  for (const id of ['s', 'b', 'h', 'hb'])
    useSessions.getState().upsertSession(makeSession(id, DIR, PARENT[id] ? { parentID: PARENT[id] } : {}), 'http://t')
  return Object.assign(common, {
    deliver: act((ev: TraceEvent) => handleEvent(ev.event, DIR)),
    send: act((id: string = 's') => (useTasks.setState({ activeTaskId: id }), tasks.sendToTask('sigue', MODEL))),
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
    resume: (taskId?: string) => {
      if (taskId) useTasks.setState({ folderResume: { taskId } })
      return useTasks.getState().folderResume?.taskId
    },
    box: (draft?: string) => {
      if (draft) useTasks.setState({ draft, attachments: [{ name: 'n.txt', path: `${DIR}/n.txt`, relPath: 'n.txt' }] as never })
      const s = useTasks.getState()
      return [s.draft, s.attachments.map((f) => f.relPath)]
    },
    stop: act((id: string = 's') => (useTasks.setState({ activeTaskId: id }), tasks.abortTask())),
    stopIsolated: act((id: string = 's') => (useTasks.setState({ activeTaskId: id }), tasks.stopIsolatedTask())),
    listen: act(() => syncKillState()),
    emit: act(api.tasks.emit),
    reconnect: act(async () => {
      nextClient = fresh
      useTasks.setState({ client: makeClient(conn as never) })
      await resync()
    }),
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
  const part = toolPart(`p-${answer}-${child}`, answer, PARENT[child], 'task', state)
  history[PARENT[child]].find((m) => m.info.id === answer)!.parts.push(part)
  all(partUpdated(part, DIR))
}
const request = (id: string, answer?: string, session = 's'): TraceEvent => {
  const tool = answer ? { messageID: answer, callID: `c-${id}` } : undefined
  return permAsked({ id, sessionID: session, permission: 'websearch', patterns: ['pan'], tool }, DIR)
}

beforeEach(() => {
  main.stopAll()
  control = null
  mainAborted = []
  mainFails = new Set()
  aborted = []
  codeList = null
  approval = 'manual'
  failPrompt = false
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

/** Continuación automática que guarda el motor tras compactar `order`; devuelve el id de la respuesta. */
function compacted(session: string, order: string, n: string): string {
  const marker = `msg_marca-${n}`
  const time = { created: ++clock }
  const mark = {
    info: userMessage(marker, session, { time }),
    parts: [{ id: `cp-${n}`, sessionID: session, messageID: marker, type: 'compaction', auto: true } as never]
  }
  ;(history[session] ??= []).push(mark)
  all(msgUpdated(mark.info, DIR))
  turn(`msg_sigue-${n}`, `msg_rc-${n}`, session, 'Continúa', {
    synthetic: true,
    metadata: { compaction_continue: true, lazunox_compactacion: marker, lazunox_pedido_original: order }
  })
  return `msg_rc-${n}`
}
const ask = (id: string, answer: string, session: string): TraceEvent => request(id, answer, session)
const once = (s: Surface): string[] => Object.keys(s.replies).filter((id) => s.replies[id] === 'once')

describe.each(['chat', 'code', 'tasks'] as const)('%s: detener A no toca B', (mode) => {
  describe.each([
    ['Mac', 'celular'],
    ['celular', 'Mac']
  ])('A se detiene en %s, la otra ventana es %s', (stopAt) => {
    let stopper: Surface
    let other: Surface
    beforeEach(async () => {
      surfaces = [await open(mode, false), await open(mode, true)]
      clock = Date.now() + 1000
      ;[stopper, other] = stopAt === 'Mac' ? surfaces : [surfaces[1], surfaces[0]]
      online = surfaces
    })
    /** Envío real de la persona en `s`, y su turno en el motor. */
    const run = async (s: Surface, id: string, answer: string): Promise<string> => {
      const n = sent.length
      await s.send(id)
      expect(sent).toHaveLength(n + 1)
      turn(sent[n], answer, id)
      return sent[n]
    }

    it.each(['stopper', 'other'])('B enviado desde %s conserva su turno, su tarjeta y la de su ayudante', async (who) => {
      await run(stopper, 's', 'ra')
      await run(who === 'stopper' ? stopper : other, 'b', 'rb')
      task('rb', 'hb', 'encargo')
      turn('msg_encargo', 'rhb', 'hb', 'encargo')
      all(ask('pa', 'ra', 's'))
      all(ask('pb', 'rb', 'b'))
      all(ask('phb', 'rhb', 'hb'))
      await settle()
      expect(stopper.cards().sort()).toEqual(['pa', 'pb', 'phb'])
      await stopper.stop('s')
      await settle()
      expect(aborted).not.toContain('b')
      expect(aborted).not.toContain('hb')
      expect(aborted).toContain('s')
      expect(stopper.replies).toEqual({ pa: 'reject' })
      expect(stopper.cards().sort()).toEqual(['pb', 'phb'])
      // Y los que lleguen después.
      all(ask('pa2', 'ra', 's'))
      all(ask('pb2', 'rb', 'b'))
      all(ask('phb2', 'rhb', 'hb'))
      await settle()
      expect(stopper.replies).toEqual({ pa: 'reject', pa2: 'reject' })
      expect(stopper.cards().sort()).toEqual(['pb', 'pb2', 'phb', 'phb2'])
      expect(other.replies).toEqual({})
      await stopper.approve('pb')
      await settle()
      expect(once(stopper)).toEqual(['pb'])
    })

    it('B detenido antes aquí y seguido desde la otra conserva su prueba al detener A en cualquiera', async () => {
      turn('msg_b0', 'rb0', 'b')
      await stopper.stop('b')
      await settle()
      await run(other, 'b', 'rb')
      await run(other, 's', 'ra')
      await stopper.stop('s')
      await other.stop('s')
      await settle()
      stopper.deliver(ask('pb', 'rb', 'b'))
      stopper.deliver(ask('pb0', 'rb0', 'b'))
      stopper.deliver(ask('pa', 'ra', 's'))
      await settle()
      expect(stopper.replies).toEqual({ pb0: 'reject', pa: 'reject' })
      expect(stopper.cards()).toEqual(['pb'])
    })

    it('tras reconectar, aprobar B no confirma A ni al revés', async () => {
      await run(stopper, 's', 'ra')
      await run(other, 'b', 'rb')
      await stopper.stop('s')
      await settle()
      pending = [propertiesOf(ask('pa', 'ra', 's')), propertiesOf(ask('pb', 'rb', 'b'))]
      await stopper.reconnect()
      await settle()
      expect(once(stopper)).toEqual([])
      expect(stopper.cards()).toContain('pb')
      expect(stopper.replies.pb).toBeUndefined()
      await stopper.approve('pb')
      await settle()
      expect(once(stopper)).toEqual(['pb'])
      expect(aborted).not.toContain('b')
    })

    it('tras reconectar, la petición vieja de A se sigue rechazando', async () => {
      await run(stopper, 's', 'ra')
      await stopper.stop('s')
      await settle()
      pending = [propertiesOf(ask('pa', 'ra', 's'))]
      await stopper.reconnect()
      await settle()
      // Chat no copia la parada a un cliente nuevo: queda para la persona, sin contestarse sola. Solo hay cliente nuevo con otro motor.
      expect(once(stopper)).toEqual([])
      expect(stopper.cards()).toEqual(mode === 'chat' ? ['pa'] : [])
      expect(stopper.replies).toEqual(mode === 'chat' ? {} : { pa: 'reject' })
    })

    it('una tarjeta de A vista antes de detener no confirma nada tras reconectar', async () => {
      await run(stopper, 's', 'ra')
      all(ask('pa', 'ra', 's'))
      await settle()
      const card = stopper.request('pa')
      stopper.lose = true
      await stopper.stop('s')
      await settle()
      stopper.lose = false
      await stopper.reconnect()
      await Promise.resolve(stopper.approve(card)).catch(() => undefined)
      await settle()
      expect(once(stopper)).toEqual([])
    })

    it('recargar la lista con A detenido conserva B y rechaza A', async () => {
      await run(stopper, 's', 'ra')
      await run(other, 'b', 'rb')
      await stopper.stop('s')
      await settle()
      pending = [propertiesOf(ask('pa', 'ra', 's')), propertiesOf(ask('pb', 'rb', 'b'))]
      await stopper.reload()
      await settle()
      expect(stopper.replies).toEqual({ pa: 'reject' })
      expect(stopper.cards()).toEqual(['pb'])
    })

    it('A y B compactan: la continuación de B vale y la de A detenida no', async () => {
      const a = await run(stopper, 's', 'ra')
      turn('msg_b0', 'rb0', 'b')
      await stopper.stop('b')
      await settle()
      const b = await run(other, 'b', 'rb')
      await stopper.stop('s')
      await settle()
      const ca = compacted('s', a, 'a')
      const cb = compacted('b', b, 'b')
      stopper.deliver(ask('pa', ca, 's'))
      stopper.deliver(ask('pb', cb, 'b'))
      await settle()
      expect(stopper.replies).toEqual({ pa: 'reject' })
      expect(stopper.cards()).toEqual(['pb'])
      pending = [propertiesOf(ask('pb', cb, 'b')), propertiesOf(ask('pa', ca, 's'))]
      await stopper.reload()
      await settle()
      expect(stopper.cards()).toEqual(['pb'])
      expect(once(stopper)).toEqual([])
    })

    it('el pedido de B no acredita a A: ni por el enlace de compactación ni por el mensaje de la herramienta', async () => {
      turn('msg_a0', 'ra0', 's')
      const b = await run(other, 'b', 'rb')
      await stopper.stop('s')
      await settle()
      const ca = compacted('s', b, 'cruzada')
      stopper.deliver(ask('enlace', ca, 's'))
      stopper.deliver(ask('mensaje', 'rb', 's'))
      await settle()
      expect(stopper.replies).toEqual({ enlace: 'reject', mensaje: 'reject' })
      expect(stopper.cards()).toEqual([])
    })

    it('reintentar A desde la otra tras compactar y reconectar aquí: vale lo nuevo, no lo viejo, y B sigue', async () => {
      await run(stopper, 's', 'ra')
      await run(other, 'b', 'rb')
      await stopper.stop('s')
      await settle()
      const a2 = await run(other, 's', 'ra2')
      const ca = compacted('s', a2, 'a2')
      pending = [propertiesOf(ask('vieja', 'ra', 's')), propertiesOf(ask('nueva', ca, 's')), propertiesOf(ask('pb', 'rb', 'b'))]
      await stopper.reload()
      await settle()
      expect(stopper.replies).toEqual({ vieja: 'reject' })
      expect(stopper.cards().sort()).toEqual(['nueva', 'pb'])
      await stopper.approve('nueva')
      await settle()
      expect(once(stopper)).toEqual(['nueva'])
    })

    it('un reintento de A que no sale deja A detenida y B intacta', async () => {
      await run(stopper, 's', 'ra')
      await run(other, 'b', 'rb')
      await stopper.stop('s')
      await settle()
      failPrompt = true
      await Promise.resolve(stopper.send('s')).catch(() => undefined)
      failPrompt = false
      await settle()
      stopper.deliver(ask('pa', 'ra', 's'))
      stopper.deliver(ask('pb', 'rb', 'b'))
      await settle()
      expect(stopper.replies).toEqual({ pa: 'reject' })
      expect(stopper.cards()).toEqual(['pb'])
    })
  })
})

describe.each(['chat', 'code'] as const)('%s con aprobación automática', (mode) => {
  it.each(mode === 'chat' ? ['recargar', 'eventos'] : ['recargar', 'reconectar', 'eventos'])(
    'A detenida no se aprueba sola y B sigue en automático (%s)',
    async (how) => {
      approval = mode === 'chat' ? 'bypass' : 'auto'
      surfaces = [await open(mode, false), await open(mode, true)]
      clock = Date.now() + 1000
      online = surfaces
      const [mac, phone] = surfaces
      if (mode === 'code')
        codeList = ['s', 'b', 'h', 'hb'].map((id) =>
          makeSession(id, DIR, PARENT[id] ? { parentID: PARENT[id] } : { permission: rulesetFor('auto') as never })
        )
      for (const [s, id, answer] of [
        [mac, 's', 'ra'],
        [phone, 'b', 'rb']
      ] as const) {
        const n = sent.length
        await s.send(id)
        expect(sent).toHaveLength(n + 1)
        turn(sent[n], answer, id)
      }
      task('ra', 'h', 'encargo')
      turn('msg_ha', 'rha', 'h', 'encargo')
      task('rb', 'hb', 'encargo')
      turn('msg_hb', 'rhb', 'hb', 'encargo')
      await mac.stop('s')
      await settle()
      const perm = (id: string, answer: string, session: string): TraceEvent => {
        const ev = permAsked(
          mode === 'chat'
            ? { id, sessionID: session, permission: 'websearch', patterns: ['pan'], tool: { messageID: answer, callID: id } }
            : { id, sessionID: session, permission: 'bash', patterns: ['ls'], tool: { messageID: answer, callID: id } },
          DIR
        )
        // El auxiliar no copia los metadatos, y sin ellos nada se aprueba solo.
        Object.assign(propertiesOf(ev), { metadata: mode === 'chat' ? { query: 'pan' } : { command: 'ls' } })
        return ev
      }
      // Automático en Code exige ver la entrada de la herramienta que pide el permiso.
      for (const [id, answer, session] of [
        ['pa', 'ra', 's'],
        ['pb', 'rb', 'b']
      ]) {
        const part = {
          ...toolPart(`t-${id}`, answer, session, 'bash', { status: 'running', input: { command: 'ls' }, time: { start: ++clock } }),
          callID: id
        }
        history[session].find((m) => m.info.id === answer)!.parts.push(part as Part)
        all(partUpdated(part as Part, DIR))
      }
      const a = mode === 'chat' ? perm('pa', 'rha', 'h') : perm('pa', 'ra', 's')
      const b = mode === 'chat' ? perm('pb', 'rhb', 'hb') : perm('pb', 'rb', 'b')
      if (how === 'eventos') [a, b].forEach((ev) => mac.deliver(ev))
      else {
        pending = [propertiesOf(a), propertiesOf(b)]
        await (how === 'recargar' ? mac.reload() : mac.reconnect())
      }
      await new Promise((r) => setTimeout(r, 30))
      expect(mac.replies).toEqual({ pa: 'reject', pb: 'once' })
    }
  )
})

/** Lo que se usa del servicio de control. Esta prueba se compila con el proyecto web, que no incluye esa parte de main. */
interface Control extends EventEmitter {
  init(): void
  dispose(): void
  helperPath(): string | null
  setBridgeSecret(secret: string): void
  checkBridgeCall(call: { origin: string; server: string; session: string }): { isolated: boolean; ok?: boolean }
  requestAccess(apps: { bundleId: string; name: string }[], reason: undefined, plan: undefined, session: string): Promise<unknown>
  resolveAccessRequest(id: string, decisions: { bundleId: string; name: string; decision: string }[]): void
  isolatedController?: () => { sessionId: string; folder: string } | undefined
  isStopped(): boolean
  hasSessionActivity(session: string): boolean
  isBridgeSessionClaimed(session: string): boolean
}
let ComputerService: new (opts: { platform: string }) => Control
let wireComputer: (parts: object, deps: object) => { dispose: () => void }
// Antes de abrir ninguna ventana: comparten el mismo registro de turnos que usa la prueba.
beforeAll(async () => {
  ;({ ComputerService } = await vi.importActual<{ ComputerService: typeof ComputerService }>('../main/computer/service'))
  ;({ wireComputer } = await vi.importActual<{ wireComputer: typeof wireComputer }>('../main/ipc/tasks-computer-wiring'))
})

/** Servicio de control y cableado reales de main, con A (y si hace falta C) usando apps desde el servidor aislado. */
async function startControl(windows: () => Surface[], opts: { acting?: string; server?: boolean }) {
  electron.dir = mkdtempSync(join(tmpdir(), 'control-aislado-'))
  const service = new ComputerService({ platform: 'darwin' })
  service.init()
  vi.spyOn(service, 'helperPath').mockReturnValue(null)
  service.setBridgeSecret('prueba')
  const handlers = new Map<string, (payload: unknown, ev: never) => unknown>()
  // Solo la ventana del Mac recibe los eventos de main.
  const toMac = (channel: string, payload: unknown): void => windows().forEach((w) => w.emit?.(channel, payload))
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isVisible: () => false,
    isFocused: () => false,
    isMinimized: () => false,
    isMaximized: () => false,
    isFullScreen: () => false,
    isAlwaysOnTop: () => false,
    isContentProtected: () => false,
    getBounds: () => ({ x: 0, y: 0, width: 900, height: 700 }),
    getNormalBounds: () => ({ x: 0, y: 0, width: 900, height: 700 }),
    getMinimumSize: () => [700, 450],
    ...Object.fromEntries(
      [
        'setMinimumSize',
        'setBounds',
        'setAlwaysOnTop',
        'setContentProtection',
        'minimize',
        'restore',
        'showInactive',
        'moveTop',
        'show',
        'focus'
      ].map((m) => [m, () => undefined])
    ),
    webContents: { send: toMac }
  })
  const quiet = (): object => new Proxy({}, { get: () => () => undefined })
  const stopped: string[] = []
  const wiring = wireComputer(
    {
      computer: service,
      overlay: quiet(),
      assist: quiet(),
      recorder: Object.assign(new EventEmitter(), { dispose: () => undefined }),
      appVisibility: quiet(),
      keepVisibleBundleIds: () => [],
      maybeUnhideApps: () => undefined
    },
    {
      tasks: Object.assign(new EventEmitter(), {
        bridgeServerRef: () => (opts.server === false ? null : { baseUrl: 'http://main-aislado', authorization: '', directory: DIR }),
        fullAccessConnections: () => [{ folder: '/total', baseUrl: 'http://main-total', authorization: '' }],
        stop: async (folder: string, full: boolean) => void stopped.push(`${folder}:${full}`)
      }),
      getWindow: () => win,
      send: toMac,
      handle: (ch: string, fn: (payload: unknown, ev: never) => unknown) => handlers.set(ch, fn)
    }
  )
  const invoke = async (ch: string, payload?: unknown): Promise<unknown> => handlers.get(ch)!(payload, {} as never)
  const ids = [...new Set(['s', opts.acting ?? 's'])]
  for (const session of ids) {
    expect(service.checkBridgeCall({ origin: 'prueba', server: DIR, session })).toMatchObject({ isolated: true, ok: true })
    const card = Promise.withResolvers<string>()
    service.once('requestAccess', (r) => card.resolve(r.id))
    const asked = service.requestAccess([{ bundleId: 'com.example.a', name: 'App A' }], undefined, undefined, session)
    service.resolveAccessRequest(await card.promise, [{ bundleId: 'com.example.a', name: 'App A', decision: 'click' }])
    await asked
  }
  await invoke('computer:session', { active: true, folder: DIR, isolated: true, sessionId: 's', sessionIds: ids })
  if (opts.acting) service.emit('action', { tool: 'click', x: 1, y: 1, phase: 'start', at: 1 }, undefined, opts.acting)
  expect(service.isolatedController?.()?.sessionId).toBe(opts.acting)
  return {
    invoke,
    service,
    stopped,
    dispose: () => {
      wiring.dispose()
      service.dispose()
      rmSync(electron.dir, { recursive: true, force: true })
    }
  }
}

describe.each(['chat', 'code', 'tasks'] as const)('parar el control del equipo desde A, con B en %s', (mode) => {
  let mac: Surface
  let phone: Surface
  /** Overdrive en el Mac y en el celular: donde está A. */
  let macTasks: Surface
  let phoneTasks: Surface
  let a: string
  beforeEach(async () => {
    vi.stubEnv('LAZUNOX_UNIFIED_APPS', '1')
    macTasks = await open('tasks', false)
    phoneTasks = await open('tasks', true)
    mac = mode === 'tasks' ? macTasks : await open(mode, false)
    phone = mode === 'tasks' ? phoneTasks : await open(mode, true)
    clock = Date.now() + 1000
    online = [...new Set([mac, phone, macTasks, phoneTasks])]
  })
  afterEach(() => {
    control?.dispose()
    vi.unstubAllEnvs()
  })
  /** B se detuvo en el Mac y la persona lo siguió desde el celular, con un ayudante. A trabaja en el Mac. */
  const prepare = async (opts: { acting?: string; server?: boolean } = { acting: 's' }): Promise<void> => {
    turn('msg_b0', 'rb0', 'b')
    await mac.stop('b')
    await settle()
    await phone.send('b')
    turn(sent.at(-1)!, 'rb', 'b')
    task('rb', 'hb', 'encargo')
    turn('msg_encargo', 'rhb', 'hb', 'encargo')
    await macTasks.send('s')
    a = sent.at(-1)!
    turn(a, 'ra', 's')
    aborted = []
    control = await startControl(() => [macTasks], opts)
    await macTasks.listen!()
    await settle()
  }
  const web = (id: string, answer: string, session: string): void => all(ask(id, answer, session))
  /** B sigue: sus permisos y los de su ayudante esperan a la persona, y aprobar uno solo confirma ese. */
  const bKeepsGoing = async (): Promise<void> => {
    web('pb0', 'rb0', 'b')
    web('pb', 'rb', 'b')
    web('phb', 'rhb', 'hb')
    web('pa', 'ra', 's')
    await settle()
    expect([...aborted, ...mainAborted.map((x) => x.split(':')[1])]).not.toEqual(expect.arrayContaining(['b']))
    // El turno de B anterior a su propia parada sigue sin valer.
    expect(mac.replies).toMatchObject({ pb0: 'reject' })
    expect(mac.replies).not.toHaveProperty('pb')
    expect(mac.replies).not.toHaveProperty('phb')
    expect(mac.cards()).toEqual(expect.arrayContaining(['pb', 'phb']))
    expect(phone.replies).not.toHaveProperty('pb')
    await mac.approve('pb')
    await settle()
    expect(once(mac)).toEqual(['pb'])
  }
  const controlRevoked = (): void => {
    expect(control!.service.isStopped()).toBe(true)
    expect(control!.service.hasSessionActivity('s')).toBe(false)
    expect(control!.service.isBridgeSessionClaimed('s')).toBe(false)
  }

  it.each([
    ['A tenía el control', { acting: 's' }, true],
    ['nadie lo estaba usando en ese momento', {}, false],
    ['el servidor aislado ya no está', { acting: 's', server: false }, false]
  ])('B conserva su turno: %s', async (_, opts, mainAborts) => {
    await prepare(opts)
    await macTasks.stopIsolated!('s')
    await settle()
    controlRevoked()
    expect(aborted).toContain('s')
    expect(mainAborted.includes('aislado:s')).toBe(mainAborts)
    expect(main.has('s', a)).toBe(false)
    await bKeepsGoing()
    expect(macTasks.replies.pa).toBe('reject')
  })

  it.runIf(mode === 'tasks').each([
    ['detener A desde el celular la conserva', 'aislada', 'b', 'b'],
    ['detener desde el celular la propia tarea pendiente la cancela', 'aislada', 's', undefined],
    ['el botón global la cancela', 'botón', 'b', undefined],
    ['el atajo la cancela', 'atajo', 'b', undefined]
  ] as const)('continuación pendiente al permitir una carpeta: %s', async (_, how, pendingTask, left) => {
    await prepare()
    macTasks.resume!(pendingTask)
    if (how === 'aislada') await phoneTasks.stopIsolated!('s')
    else if (how === 'botón') await control!.invoke('computer:stop')
    else await (control!.service as unknown as { stop(): Promise<unknown> }).stop()
    await settle()
    controlRevoked()
    expect(macTasks.resume!()).toBe(left)
  })

  it.runIf(mode === 'tasks').each([
    ['detener A desde el celular la deja nacer', 'aislada', 'b', 'b'],
    ['detener desde el celular la propia tarea no la deja nacer', 'aislada', 's', undefined],
    ['el botón global no la deja nacer', 'botón', 'b', undefined],
    ['el atajo no la deja nacer', 'atajo', 'b', undefined]
  ] as const)('continuación mientras main comprueba la carpeta: %s', async (_, how, session, left) => {
    await prepare()
    const tool = { messageID: session === 'b' ? 'rb' : 'ra', callID: 'c-carpeta' }
    all(permAsked({ id: 'carpeta', sessionID: session, permission: 'external_directory', patterns: ['/otra/*'], tool }, DIR))
    await settle()
    const check = Promise.withResolvers<unknown>()
    const link = Promise.withResolvers<unknown>()
    // Si no se llega a vincular, nadie más espera esta promesa.
    link.promise.catch(() => undefined)
    ipc['tasks:folders:check'] = check.promise
    ipc['tasks:folders:link'] = link.promise
    // La otra tarea trabaja en otra carpeta: permitir esta no la interrumpe ni pide confirmarlo.
    macTasks.deliver(statusIdle(session === 'b' ? 's' : 'b', DIR))
    const answered = macTasks.folder!('carpeta', { kind: 'allow', path: '/otra', mode: 'ro', trust: false }).catch(() => undefined)
    await vi.waitFor(() => expect(calls).toContain('tasks:folders:check'))
    expect(macTasks.resume!()).toBeUndefined()
    if (how === 'aislada') await phoneTasks.stopIsolated!('s')
    else if (how === 'botón') await control!.invoke('computer:stop')
    else await (control!.service as unknown as { stop(): Promise<unknown> }).stop()
    await settle()
    controlRevoked()
    check.resolve({ ok: true, normalized: '/otra' })
    await settle()
    await settle()
    expect(macTasks.resume!()).toBe(left)
    // Si la detenida es la que pidió la carpeta, su solicitud también caduca y no se vincula nada.
    expect(calls.includes('tasks:folders:link')).toBe(session === 'b')
    link.reject(new Error('fin de la prueba'))
    await answered
  })

  it.runIf(mode === 'tasks').each([
    ['detener A desde el celular', 'aislada', 1],
    ['el atajo del Mac', 'atajo', 0],
    ['el botón global', 'botón', 0]
  ] as const)('permiso de carpeta, reinicio real de la conexión y borrador, con %s en medio', async (_, how, sends) => {
    await prepare()
    const tool = { messageID: 'rb', callID: 'c-carpeta' }
    all(permAsked({ id: 'carpeta', sessionID: 'b', permission: 'external_directory', patterns: ['/otra/*'], tool }, DIR))
    macTasks.deliver(statusIdle('s', DIR))
    await settle()
    macTasks.box!('mi borrador')
    const check = Promise.withResolvers<unknown>()
    ipc['tasks:folders:check'] = check.promise
    ipc['tasks:folders:link'] = { linked: [], trusted: [], restarted: true }
    ipc['tasks:start'] = {
      folder: DIR,
      directory: DIR,
      pathMap: { kind: 'identity' },
      baseUrl: 'http://t2',
      fullAccess: false,
      sandboxed: false
    }
    const before = sent.length
    const answered = macTasks.folder!('carpeta', { kind: 'allow', path: '/otra', mode: 'ro', trust: false })
    await vi.waitFor(() => expect(calls).toContain('tasks:folders:check'))
    if (how === 'aislada') await phoneTasks.stopIsolated!('s')
    else if (how === 'botón') await control!.invoke('computer:stop')
    else electron.shortcut!()
    await settle()
    controlRevoked()
    check.resolve({ ok: true, normalized: '/otra' })
    await answered
    await settle()
    expect(calls).toContain('tasks:start')
    expect(sent.length - before).toBe(sends)
    // Si continuó, el turno nuevo de B está acreditado en main; el de A, no.
    if (sends) expect(main.has('b', sent.at(-1)!)).toBe(true)
    expect(main.has('s', a)).toBe(false)
    expect(macTasks.resume!()).toBeUndefined()
    expect(macTasks.box!()).toEqual(['mi borrador', ['n.txt']])
  })

  it('B conserva su turno aunque falle el aborto de A en main', async () => {
    await prepare()
    mainFails.add('http://main-aislado')
    await macTasks.stopIsolated!('s')
    await settle()
    controlRevoked()
    expect(main.has('s', a)).toBe(false)
    await bKeepsGoing()
  })

  it('B conserva su turno si A se detiene desde el celular', async () => {
    await prepare()
    await phoneTasks.stopIsolated!('s')
    await settle()
    controlRevoked()
    expect(main.has('s', a)).toBe(false)
    await bKeepsGoing()
  })

  it('si el control lo tenía otra tarea C, C también pierde el suyo y B no', async () => {
    await prepare({ acting: 'c' })
    const c = main.start('c')
    await macTasks.stopIsolated!('s')
    await settle()
    expect([main.has('s', a), main.has('c', c)]).toEqual([false, false])
    expect(mainAborted).toContain('aislado:c')
    await bKeepsGoing()
  })

  it.each([false, true])('Control total queda invalidado entero, con envíos en camino (servidor sin respuesta: %s)', async (hung) => {
    await prepare()
    if (hung) mainFails.add('http://main-total')
    const reached = main.start('total')
    const flying = main.start('en-camino', true)
    const stop = macTasks.stopIsolated!('s')
    await stop
    await settle()
    expect(main.has('en-camino', flying)).toBe(false)
    // Sin respuesta no se sabe qué estaba en marcha: se apaga el servidor entero, como siempre.
    expect(control!.stopped).toEqual(hung ? ['/total:true'] : [])
    if (!hung) {
      expect(mainAborted).toContain('total:total')
      expect(main.has('total', reached)).toBe(false)
    }
    await bKeepsGoing()
  })

  it('tras reconectar y compactar, B sigue valiendo y A no', async () => {
    await prepare()
    const b = sent.at(-2)!
    await macTasks.stopIsolated!('s')
    await settle()
    const cb = compacted('b', b, 'b')
    const ca = compacted('s', a, 'a')
    pending = [propertiesOf(ask('pa', ca, 's')), propertiesOf(ask('pb', cb, 'b'))]
    await mac.reload()
    if (macTasks !== mac) await macTasks.reload()
    await settle()
    expect(mac.cards()).toContain('pb')
    expect(mac.replies).not.toHaveProperty('pb')
    expect(macTasks.replies.pa).toBe('reject')
    expect([...once(mac), ...once(macTasks)]).toEqual([])
  })

  it.each(['botón de parada global', 'atajo'])('la parada global sigue invalidando todo: %s', async (how) => {
    await prepare()
    const b = sent.at(-2)!
    if (how === 'atajo') electron.shortcut!()
    else await control!.invoke('computer:stop')
    await settle()
    controlRevoked()
    expect([main.has('b', b), main.has('s', a)]).toEqual([false, false])
    web('pb', 'rb', 'b')
    await settle()
    expect(mac.replies).toMatchObject({ pb: 'reject' })
    expect(mac.cards()).not.toContain('pb')
  })

  it('detener una tarea que no usó el control no lo para ni invalida nada ajeno', async () => {
    await prepare({ acting: 'c' })
    const c = main.start('c')
    await macTasks.stopIsolated!('b')
    await settle()
    expect(control!.service.isStopped()).toBe(false)
    expect([main.has('s', a), main.has('c', c)]).toEqual([true, true])
  })
})
