// @vitest-environment jsdom
/** El tablero «Ayudantes» solo le pide cosas al motor (leer una hija, abortar) con la carpeta con foco y confianza vigente. */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
import { useServer } from '../../../stores/server'
import { useCode } from './store'
import { markVerified, unmarkVerified } from './verified-folders'
import { CodeHelpersBoard } from './HelpersBoardConnector'
import { CodeBackgroundJobs, CodeBackgroundJobsProvider } from './BackgroundJobsConnectors'
import { rulesetFor } from './permission-rules'
import { makeSession } from '../../../../../test/fixtures/events'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const F = '/work/a'
const OTRA = '/work/otra'
const now = Date.now()
const sess = (id: string, parentID?: string): never => ({ id, parentID, title: id, time: { created: now - 30_000, updated: now } }) as never
const task = (child: string): never =>
  ({
    type: 'tool',
    tool: 'task',
    state: { status: 'running', input: { description: `Hace ${child}` }, metadata: { sessionId: child } }
  }) as never

const children = vi.fn(async () => ({ data: [] as never[] }))
const abort = vi.fn(() => Promise.resolve({ data: true }))
const messages = vi.fn(() => Promise.resolve({ data: [] }))
let host: HTMLDivElement
let root: Root

const seed = (dir: string | null, trusted: string[]): void =>
  useCode.setState({
    directory: dir,
    openDirectories: dir ? [dir] : [],
    trustedFolders: trusted,
    activeSessionID: 'root',
    sessions: { root: sess('root'), kid: sess('kid', 'root') },
    sessionProject: { root: F, kid: F },
    runState: { root: 'busy', kid: 'busy' },
    messages: { root: [{ info: { id: 'm1' } as never, parts: [task('kid')] }] },
    permissions: {},
    questions: {},
    elicitations: {},
    errors: {}
  } as never)

beforeEach(() => {
  vi.unstubAllGlobals()
  children.mockReset()
  children.mockResolvedValue({ data: [] })
  abort.mockClear()
  messages.mockClear()
  unmarkVerified(F)
  useServer.setState({ client: { session: { abort, messages, children } } } as never)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})
const mount = (): void => act(() => root.render(createElement(CodeHelpersBoard)))
const click = async (re: RegExp): Promise<void> => {
  const b = [...host.querySelectorAll('button')].find((x) => re.test(x.getAttribute('aria-label') ?? x.textContent ?? ''))
  expect(b, String(re)).toBeDefined()
  await act(async () => b!.click())
}

describe('CodeHelpersBoard', () => {
  it('con foco, confianza y verificación: muestra al ayudante y «Detener» aborta su sesión con la carpeta', async () => {
    markVerified(F)
    seed(F, [F])
    mount()
    expect(host.textContent).toContain('Hace kid')
    await click(/Detener «Hace kid»/)
    expect(abort).toHaveBeenCalledWith({ sessionID: 'kid', directory: F })
  })

  it('«Detener todos» aborta a cada ayudante vivo', async () => {
    markVerified(F)
    seed(F, [F])
    mount()
    await click(/Detener todos/)
    expect(abort).toHaveBeenCalledTimes(1)
  })

  it('«Ver» lee los mensajes de la hija con la carpeta', async () => {
    markVerified(F)
    seed(F, [F])
    mount()
    await click(/Ver la conversación/)
    expect(messages).toHaveBeenCalledWith({ sessionID: 'kid', directory: F })
  })

  it('carpeta de confianza pero sin verificar en esta ejecución: no hay acciones y nunca se pide nada al motor', () => {
    seed(F, [F])
    mount()
    expect(host.textContent).toContain('Hace kid')
    expect(host.textContent).toContain('Abre esta carpeta con confianza')
    expect(host.querySelector('button[aria-label^="Detener"]')).toBeNull()
    expect(abort).not.toHaveBeenCalled()
    expect(messages).not.toHaveBeenCalled()
  })

  it('la conversación pertenece a una carpeta que no tiene el foco: no hay acciones ni peticiones', () => {
    markVerified(F)
    seed(OTRA, [F, OTRA])
    mount()
    expect(host.textContent).toContain('Abre esta carpeta con confianza')
    expect(host.querySelector('button[aria-label^="Ver"]')).toBeNull()
    expect(abort).not.toHaveBeenCalled()
    expect(messages).not.toHaveBeenCalled()
  })

  it('sin confianza vigente tampoco', () => {
    markVerified(F)
    seed(F, [])
    mount()
    expect(host.querySelector('button[aria-label^="Detener"]')).toBeNull()
    expect(abort).not.toHaveBeenCalled()
  })

  it('sin ayudantes no pinta nada', () => {
    markVerified(F)
    seed(F, [F])
    useCode.setState({ messages: { root: [] } } as never)
    mount()
    expect(host.innerHTML).toBe('')
  })
})

it('V31: al reabrir reconstruye el tablero con las hijas y los mensajes guardados', async () => {
  markVerified(F)
  seed(F, [F])
  useCode.setState({ sessions: { root: sess('root') }, sessionProject: { root: F }, runState: { root: 'idle' } })
  children.mockResolvedValueOnce({ data: [sess('kid', 'root')] })
  messages.mockResolvedValueOnce({
    data: [
      {
        info: { id: 'saved', role: 'assistant', providerID: 'p', modelID: 'guardado', tokens: { input: 10, output: 5 }, cost: 0.2 },
        parts: []
      }
    ] as never[]
  })
  mount()
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(children).toHaveBeenCalledWith({ sessionID: 'root', directory: F })
  expect(messages).toHaveBeenCalledWith({ sessionID: 'kid', directory: F })
  expect(host.textContent).toContain('Hace kid')
  expect(host.textContent).toContain('p/guardado')
  expect(host.textContent).toContain('Terminó')
})

it('V31: descarta la recuperación si se cambia de carpeta durante la consulta', async () => {
  markVerified(F)
  seed(F, [F])
  let finish!: (value: { data: never[] }) => void
  children.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  mount()
  act(() => useCode.setState({ directory: OTRA }))
  await act(async () => {
    finish({ data: [sess('late', 'root')] })
    await Promise.resolve()
  })
  expect(useCode.getState().sessions.late).toBeUndefined()
})

it.each(['Ayudantes', 'Resumen'])('corte del ayudante desde %s conserva a su madre y hermana', async (panel) => {
  markVerified(F)
  seed(F, [F])
  const id = 'hija-' + panel
  const reply = vi.fn(async () => ({ data: true }))
  const terminar = Promise.withResolvers<Response>()
  const revisar = vi.fn(() => terminar.promise)
  vi.stubGlobal('fetch', revisar)
  useServer.setState({
    client: { session: { abort, messages, children }, permission: { reply } } as never,
    connection: { baseUrl: 'http://motor.invalid' } as never
  })
  const madre = makeSession('root', F, { permission: rulesetFor('auto') })
  useCode.setState({
    sessions: { root: madre, [id]: makeSession(id, F, { parentID: 'root' }), hermana: makeSession('hermana', F, { parentID: 'root' }) },
    sessionProject: { root: F, [id]: F, hermana: F },
    runState: { root: 'busy', [id]: 'busy', hermana: 'busy' },
    messages: { root: [{ info: { id: 'm1' } as never, parts: [task(id), task('hermana')] }] }
  })
  const pedir = (sessionID: string, tag: string, command: string) =>
    useCode.getState().applyEvent(
      {
        type: 'permission.asked',
        properties: {
          id: tag + panel,
          sessionID,
          permission: 'bash',
          patterns: [command],
          metadata: { command, lazunoxProtegido: tag !== 'oculta' && tag !== 'tarde' },
          always: []
        }
      } as never,
      F
    )
  pedir('root', 'madre', 'git push')
  pedir('hermana', 'hermana', 'git push')
  pedir(id, 'visible', 'git push')
  pedir(id, 'oculta', 'git push origin dist')
  expect(revisar).toHaveBeenCalledTimes(1)
  expect(useCode.getState().permissions['oculta' + panel]).toBeUndefined()
  if (panel === 'Ayudantes') mount()
  else await act(async () => root.render(createElement(CodeBackgroundJobsProvider, { children: createElement(CodeBackgroundJobs) })))
  if (panel === 'Resumen') abort.mockRejectedValueOnce(new Error('no se pudo detener'))
  await click(new RegExp('(Detener|Parar) «Hace ' + id + '»'))
  expect(abort).toHaveBeenCalledExactlyOnceWith({ sessionID: id, directory: F })
  if (panel === 'Resumen') expect(host.querySelector('[role="alert"]')).not.toBeNull()
  await act(async () => {
    terminar.resolve(new Response(JSON.stringify({ decision: 'allow', reason: 'ok' })))
    await new Promise((r) => setTimeout(r, 0))
    pedir(id, 'tarde', 'ls')
  })
  expect(reply).toHaveBeenCalledTimes(3)
  for (const tag of ['visible', 'oculta', 'tarde'])
    expect(reply).toHaveBeenCalledWith({ requestID: tag + panel, directory: F, reply: 'reject' })
  for (const tag of ['madre', 'hermana']) {
    const requestID = tag + panel
    const tarjeta = useCode.getState().permissions[requestID]
    expect(tarjeta).toBeDefined()
    await act(async () => useCode.getState().replyPermission(tarjeta, 'once'))
    expect(reply).toHaveBeenCalledWith({ requestID, directory: F, reply: 'once' })
  }
  expect(useCode.getState().permissions).toEqual({})
})
