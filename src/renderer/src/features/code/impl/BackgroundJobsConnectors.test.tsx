// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MobileCodeBackgroundJobs, SessionsBackgroundJobs } from './BackgroundJobsConnectors'
import { useCode } from './store'
import { useSessions } from '../../../stores/sessions'
import { useServer } from '../../../stores/server'
import { answerChatApproval, receiveChatApproval, useChatApprovals } from '../../chat/approvals'
import { TasksBackgroundJobs, TasksBackgroundJobsProvider } from '../../tasks/impl/TasksBackgroundJobs'
import { useTasks } from '../../tasks/impl/store'
import { replyPermission } from '../../tasks/impl/actions'
import { makeSession, makeChatSession } from '../../../../../test/fixtures/events'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
// `jobs:list` / `jobs:stop` pasan por `call` (IPC al main): aquí se simulan. Por defecto el motor no tiene la ruta.
const mockCall = vi.hoisted(() => ({ impl: null as null | ((ch: string, req?: unknown) => unknown) }))
vi.mock('../../../lib/api', () => ({
  call: async (ch: string, req?: unknown) => (mockCall.impl ? mockCall.impl(ch, req) : { available: false })
}))

const now = Date.now()
const sess = (id: string, parentID?: string): never => ({ id, parentID, title: id, time: { created: now - 30_000, updated: now } }) as never
const task = (child: string, sessionID = 'root'): never =>
  ({
    id: `p_${child}`,
    sessionID,
    messageID: 'm1',
    type: 'tool',
    callID: `c_${child}`,
    tool: 'task',
    state: { status: 'completed', input: { description: `Hace ${child}` }, metadata: { sessionId: child, background: true } }
  }) as never

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  mockCall.impl = null
  vi.unstubAllGlobals()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useSessions.setState({
    sessions: { root: sess('root'), kid: sess('kid', 'root'), side: sess('side', 'root') },
    status: { kid: 'busy', side: 'busy' },
    messages: { root: [{ info: { id: 'm1' } as never, parts: [task('kid')] }] },
    errors: {}
  })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('SessionsBackgroundJobs (Tareas y Chat)', () => {
  it('muestra solo el subagente de fondo (no la consulta lateral) y Cancelar aborta esa hija en su directorio', async () => {
    const abort = vi.fn(async () => ({ data: true }))
    const client = { session: { abort } } as never
    act(() => root.render(createElement(SessionsBackgroundJobs, { rootId: 'root', directory: '/proj', client })))
    expect(host.querySelectorAll('li')).toHaveLength(1)
    expect(host.textContent).toContain('Hace kid')
    act(() => host.querySelector('button')!.click())
    await act(async () => {
      await Promise.resolve()
    })
    expect(abort).toHaveBeenCalledWith({ sessionID: 'kid', directory: '/proj' })
  })

  it('un permiso pendiente de la hija la marca como esperando', () => {
    act(() =>
      root.render(createElement(SessionsBackgroundJobs, { rootId: 'root', directory: '/proj', client: null, pendingSessionIds: ['kid'] }))
    )
    expect(host.textContent).toContain('Espera tu permiso')
  })

  it('sin trabajos no pinta nada', () => {
    useSessions.setState({ messages: { root: [] } })
    act(() => root.render(createElement(SessionsBackgroundJobs, { rootId: 'root', directory: '/proj', client: null })))
    expect(host.innerHTML).toBe('')
  })
})

describe('tarjeta de ayudantes de Overdrive', () => {
  const previous = useTasks.getState()
  const folder = '/host/proj'
  const directory = '/sandbox/proj'
  const permission = (sessionID: string) => ({ id: sessionID, sessionID, permission: 'bash', patterns: [], metadata: {}, always: [] })

  afterEach(() => {
    act(() => useTasks.setState(previous, true))
  })

  it.each(['kid', 'nested', 'rechazo'])('Parar rechaza solo el permiso de la sesión elegida (%s)', async (caso) => {
    const selected = caso === 'nested' ? 'nested' : 'kid'
    const abort = vi.fn(async () => ({ data: true }))
    const reply = vi.fn(async () => ({ data: true }))
    if (caso === 'rechazo') abort.mockRejectedValueOnce(new Error('sin conexión'))
    const ids = ['root', 'kid', 'side', 'other']
    if (caso === 'nested') ids.push('nested')
    useTasks.setState({
      activeTaskId: 'root',
      folder,
      conn: { folder, directory, fullAccess: false } as never,
      client: { session: { abort }, permission: { reply } } as never,
      permissions: Object.fromEntries(ids.map((id) => [id, permission(id)])),
      questions: {}
    })
    useSessions.setState({
      sessions: { ...useSessions.getState().sessions, other: sess('other'), nested: sess('nested', 'kid') },
      messages: {
        root: [{ info: { id: 'm1' } as never, parts: [task('kid'), task('side')] }],
        kid: caso === 'nested' ? [{ info: { id: 'm2' } as never, parts: [task('nested', 'kid')] }] : []
      }
    })
    await act(async () => root.render(createElement(TasksBackgroundJobsProvider, null, createElement(TasksBackgroundJobs))))
    const button = host.querySelector<HTMLButtonElement>(`button[aria-label="Parar «Hace ${selected}»"]`)!
    await act(async () => button.click())
    expect(abort).toHaveBeenCalledExactlyOnceWith({ sessionID: selected, directory })
    expect(reply).toHaveBeenCalledExactlyOnceWith({ requestID: selected, directory, reply: 'reject' })
    expect(Object.keys(useTasks.getState().permissions)).toEqual(ids.filter((id) => id !== selected))
    await replyPermission(selected, 'once')
    expect(reply).toHaveBeenCalledTimes(1)
    if (caso === 'rechazo') {
      expect(button.disabled).toBe(false)
      expect(button.closest('li')?.querySelector('[role="alert"]')).toBeTruthy()
      await act(async () => button.click())
      expect(abort).toHaveBeenCalledTimes(2)
      expect(reply).toHaveBeenCalledTimes(1)
    }
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Parar «Hace side»"]')!.disabled).toBe(false)
  })
})

describe('SessionsBackgroundJobs con trabajos del motor (jobs:list / jobs:stop)', () => {
  const jobsOk = (estado = 'en_curso') => ({
    available: true as const,
    jobs: [
      {
        id: 'sh_1',
        kind: 'shell' as const,
        title: 'npm run dev',
        state: estado as never,
        code: null,
        startedAt: now - 10_000,
        endedAt: null
      }
    ]
  })
  const setup = (callImpl: (ch: string, req?: unknown) => unknown): ReturnType<typeof vi.fn> => {
    const spy = vi.fn(async (ch: string, req?: unknown) => callImpl(ch, req))
    mockCall.impl = spy
    return spy
  }
  // Reloj falso desde el principio: el sondeo crea su intervalo al montar.
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  const settle = async (ms = 0): Promise<void> => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  it('lista el comando del motor junto al ayudante y Parar llama a jobs:stop y vuelve a consultar', async () => {
    let state = 'en_curso'
    const spy = setup((ch) => (ch === 'jobs:list' ? jobsOk(state) : { ok: true }))
    act(() => root.render(createElement(SessionsBackgroundJobs, { rootId: 'root', directory: '/proj', client: null })))
    await settle()
    expect(spy).toHaveBeenCalledWith('jobs:list', { sessionID: 'root', directory: '/proj' })
    expect(host.querySelectorAll('li')).toHaveLength(2)
    expect(host.textContent).toContain('npm run dev')
    const stopBtn = [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith('Parar'))!
    state = 'terminado_por_ti'
    act(() => stopBtn.click())
    await settle()
    expect(spy).toHaveBeenCalledWith('jobs:stop', { sessionID: 'root', jobId: 'sh_1', directory: '/proj' })
    expect(host.textContent).toContain('Parado')
  })

  it('un ayudante perdido sale con «Reanudar», llama a jobs:resume con la sesión raíz y vuelve a consultar', async () => {
    let lostNow = true
    const spy = setup((ch) => {
      if (ch === 'jobs:resume') {
        lostNow = false
        return { ok: true }
      }
      return {
        available: true as const,
        jobs: lostNow
          ? [
              {
                id: 'ses_h1',
                kind: 'ayudante' as const,
                title: 'Revisar pruebas',
                state: 'perdido' as never,
                code: null,
                startedAt: now - 3_600_000,
                endedAt: now - 3_000_000
              }
            ]
          : []
      }
    })
    act(() => root.render(createElement(SessionsBackgroundJobs, { rootId: 'root', directory: '/proj', client: null })))
    await settle()
    const btn = [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith('Reanudar'))!
    expect(btn).toBeDefined()
    const before = spy.mock.calls.filter((c) => c[0] === 'jobs:list').length
    act(() => btn.click())
    await settle()
    expect(spy).toHaveBeenCalledWith('jobs:resume', { sessionID: 'root', jobId: 'ses_h1', directory: '/proj' })
    expect(spy.mock.calls.filter((c) => c[0] === 'jobs:list').length).toBeGreaterThan(before)
    expect([...host.querySelectorAll('button')].some((b) => b.getAttribute('aria-label')?.startsWith('Reanudar'))).toBe(false)
  })

  it('404 del motor (available:false): solo ayudantes y ninguna alerta', async () => {
    const spy = setup(() => ({ available: false }))
    act(() => root.render(createElement(SessionsBackgroundJobs, { rootId: 'root', directory: '/proj', client: null })))
    await settle()
    expect(host.querySelectorAll('li')).toHaveLength(1)
    expect(host.querySelector('[role="alert"]')).toBeNull()
    const calls = spy.mock.calls.length
    await settle(20_000)
    expect(spy.mock.calls.length).toBe(calls) // no sigue preguntando
  })

  it('error de red al consultar: sin mensajes, solo los ayudantes', async () => {
    setup(() => {
      throw new Error('fetch failed')
    })
    act(() => root.render(createElement(SessionsBackgroundJobs, { rootId: 'root', directory: '/proj', client: null })))
    await settle()
    expect(host.querySelectorAll('li')).toHaveLength(1)
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  it('sondeo suave: repite mientras haya uno en curso', async () => {
    const spy = setup(() => jobsOk())
    act(() => root.render(createElement(SessionsBackgroundJobs, { rootId: 'root', directory: '/proj', client: null })))
    await settle()
    const first = spy.mock.calls.filter((c) => c[0] === 'jobs:list').length
    await settle(9000)
    expect(spy.mock.calls.filter((c) => c[0] === 'jobs:list').length).toBeGreaterThanOrEqual(first + 2)
  })

  it('sin nada en curso y conversación ociosa no hay sondeo', async () => {
    useSessions.setState({ messages: { root: [] }, status: {} })
    const spy = setup(() => ({ available: true, jobs: [] }))
    act(() => root.render(createElement(SessionsBackgroundJobs, { rootId: 'root', directory: '/proj', client: null })))
    await settle()
    const first = spy.mock.calls.length
    await settle(30_000)
    expect(spy.mock.calls.length).toBe(first)
    expect(host.innerHTML).toBe('')
  })
})

describe('Code del celular', () => {
  it('conserva sus ayudantes sin panel Resumen ni llamadas al motor principal', async () => {
    const previous = window.api
    Object.defineProperty(window, 'api', { value: { platform: 'remote' }, configurable: true })
    const calls = vi.fn()
    mockCall.impl = calls
    useCode.setState({
      activeSessionID: 'root',
      sessions: { root: sess('root'), kid: sess('kid', 'root') },
      runState: { kid: 'busy' },
      messages: { root: [{ info: { id: 'm1' } as never, parts: [task('kid')] }] },
      errors: {},
      permissions: {},
      questions: {},
      sessionProject: { root: '/proj' }
    })
    try {
      await act(async () => root.render(createElement(MobileCodeBackgroundJobs)))
      expect(host.textContent).toContain('Hace kid')
      expect(host.querySelector('button')?.getAttribute('aria-label')).toBe('Cancelar «Hace kid»')
      expect(calls).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(window, 'api', { value: previous, configurable: true })
    }
  })
})

it('corte del ayudante en Chat solo rechaza los permisos de esa hija', async () => {
  const directory = '/chat'
  const abort = vi.fn(async () => ({ data: true }))
  const reply = vi.fn(async () => ({ data: true }))
  const client = { session: { abort }, permission: { reply } } as never
  useServer.setState({ client, connection: { chatDirectory: directory } as never })
  useSessions.setState({
    sessions: {
      root: makeChatSession('root', directory),
      kid: makeSession('kid', directory, { parentID: 'root' }),
      side: makeSession('side', directory, { parentID: 'root' })
    }
  })
  const pedir = (sessionID: string, id: string, auto = false) =>
    receiveChatApproval({ id, sessionID, permission: 'websearch', patterns: ['pan'], metadata: auto ? { query: 'pan' } : {}, always: [] })
  for (const sid of ['root', 'kid', 'side']) pedir(sid, sid)
  const vieja = useChatApprovals.getState().pending.kid
  await act(async () => root.render(createElement(SessionsBackgroundJobs, { rootId: 'root', directory, client })))
  await act(async () => host.querySelector('button')!.click())
  expect(abort).toHaveBeenCalledExactlyOnceWith({ sessionID: 'kid', directory })
  await answerChatApproval(vieja, 'once')
  pedir('kid', 'llega-tarde', true)
  expect(reply).toHaveBeenCalledTimes(2)
  for (const requestID of ['kid', 'llega-tarde']) expect(reply).toHaveBeenCalledWith({ directory, requestID, reply: 'reject' })
  for (const requestID of ['root', 'side']) {
    await answerChatApproval(useChatApprovals.getState().pending[requestID], 'once')
    expect(reply).toHaveBeenCalledWith({ directory, requestID, reply: 'once' })
  }
  expect(useChatApprovals.getState().pending).toEqual({})
})
