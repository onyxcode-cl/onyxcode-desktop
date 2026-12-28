// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mount, type Mounted } from '../../../../test/dom-render'
import { userMessage, makeSession, textPart, sessionDeleted, sessionCreated, type TraceEvent } from '../../../../test/fixtures/events'
import { clearDrafts } from '../../stores/drafts'
import { useProviders } from '../../stores/providers'
import { onOpencodeEvent, useServer } from '../../stores/server'
import { useSessions } from '../../stores/sessions'
import { routeEventToSessions } from '../../stores/eventRouter'
import { useChat } from './store'
import { loadChatSessions, openChatSession } from './actions'
import { ChatView } from './ChatView'
import { ChatSidebar } from './ChatSidebar'
import { exportChatConversation } from './export'

vi.mock('../../components/ExportConversation', async (orig) => ({
  ...(await orig<object>()),
  runExportAction: async (_action: string, getDoc: () => Promise<unknown>) => {
    expect(JSON.stringify(await getDoc())).toContain('Actual')
  }
}))

const { on, invoke, call, create, stream } = vi.hoisted(() => ({
  on: vi.fn(),
  invoke: vi.fn(),
  call: vi.fn(),
  create: vi.fn(),
  stream: vi.fn()
}))
vi.mock('../../lib/api', async (orig) => ({ ...(await orig<object>()), api: { on, invoke, send: vi.fn() }, call }))
vi.mock('../../lib/opencode', async (orig) => ({ ...(await orig<object>()), createClient: create, startEventStream: stream }))
vi.mock('../../lib/elicitation-conn', () => ({ elicitationConn: () => null }))
vi.mock('../../lib/compactacion', async (orig) => ({ ...(await orig<object>()), recuperarCompactaciones: vi.fn() }))
vi.mock('../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

const dir = '/chat'
const row = makeSession('chat_historial', dir, { title: 'Volver a Chat' })
const payload = (text: string) => ({ data: [{ info: userMessage('msg_1', row.id), parts: [textPart('prt_1', 'msg_1', row.id, text)] }] })
const texto = () => useSessions.getState().messages[row.id]?.[0]?.parts.flatMap((p) => (p.type === 'text' ? [p.text] : []))
const estado = () => ({ contenido: texto(), error: useSessions.getState().errors[row.id] ?? null })
let view: Mounted | undefined
let close: () => void
let off: () => void
function motor(num: number) {
  const list = vi.fn(async () => ({ data: [row] }))
  const messages = vi.fn(async (_req: unknown) => payload('Actual'))
  const client = {
    session: { messages, list, status: async () => ({ data: {} }) },
    question: { list: async () => ({ data: [] }) },
    permission: { list: async () => ({ data: [] }) },
    v2: { permission: { request: { list: async () => ({ data: { data: [] } }) } } }
  }
  const callback = on.mock.calls.find(([key]) => key === 'opencode:connection')![1]
  create.mockReturnValueOnce(client)
  act(() => callback({ baseUrl: 'http://chat' + num + '.invalid', authorization: '', chatDirectory: dir }))
  expect(useServer.getState().client).toBe(client)
  return { list, messages }
}
function conectar() {
  stream.mock.calls.at(-1)![2].onOpen()
}
function evento({ event, directory }: TraceEvent) {
  stream.mock.calls.at(-1)![1](event, directory)
}
beforeEach(() => {
  Object.assign(window, { api: { platform: 'darwin', on, invoke } })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0)
    return 0
  })
  useProviders.setState({ load: vi.fn() })
  useServer.setState({ status: { state: 'ready', restarts: 0 } })
  on.mockReset().mockImplementation(() => () => undefined)
  invoke.mockReset().mockResolvedValue({ ok: false })
  call.mockReset().mockRejectedValue(new Error('Sin IPC'))
  create.mockReset()
  stream.mockReset().mockImplementation(() => () => undefined)
  close = useServer.getState().init()
  off = onOpencodeEvent(routeEventToSessions)
})
afterEach(() => {
  view?.unmount()
  view = undefined
  off()
  close()
  clearDrafts()
  useChat.setState(useChat.getInitialState())
  useServer.setState(useServer.getInitialState())
  useSessions.setState(useSessions.getInitialState())
  useProviders.setState(useProviders.getInitialState())
  delete (window as { api?: unknown }).api
  vi.unstubAllGlobals()
})

it('Chat al abrir el stream solicita el historial de la activa antes de terminar la lista', async () => {
  const a = motor(1)
  const roots = Promise.withResolvers<{ data: (typeof row)[] }>()
  a.list.mockReturnValue(roots.promise)
  await openChatSession(row.id)
  view = mount(
    <>
      <ChatSidebar />
      <ChatView />
    </>
  )
  expect(a.list).toHaveBeenCalled()
  a.messages.mockClear()
  await act(async () => {
    conectar()
  })
  expect(useChat.getState().listLoading).toBe(true)
  expect(a.messages.mock.calls[0]?.[0]).toMatchObject({ sessionID: row.id, directory: dir })
  await act(async () => {
    roots.resolve({ data: [row] })
  })
  expect(view.q('header')?.textContent).toContain(row.title)
})
it('Chat con la vista abierta vuelve a solicitar la conversación al cliente actual aunque el anterior esté pendiente', async () => {
  const a = motor(1)
  await loadChatSessions()
  const old = Promise.withResolvers<ReturnType<typeof payload>>()
  a.messages.mockReturnValueOnce(old.promise)
  const open = openChatSession(row.id)
  expect(a.messages).toHaveBeenCalledOnce()
  view = mount(<ChatView />)
  const b = motor(2)
  await act(async () => {
    conectar()
  })
  await act(async () => {
    old.resolve(payload('Anterior'))
    await open
  })
  expect({ peticiones: b.messages.mock.calls.length, contenido: texto() }).toEqual({ peticiones: 1, contenido: ['Actual'] })
})
it('Chat al volver desde Ajustes y reabrir la activa tras cambiar cliente obtiene contenido vigente', async () => {
  const a = motor(1)
  await loadChatSessions()
  a.messages.mockResolvedValueOnce(payload('Anterior'))
  await openChatSession(row.id)
  view = mount(<ChatView />)
  expect(texto()).toEqual(['Anterior'])
  view.unmount()
  view = undefined
  const b = motor(2)
  await act(async () => {
    conectar()
  })
  await loadChatSessions()
  view = mount(<ChatView />)
  await act(async () => openChatSession(row.id))
  expect({ peticiones: b.messages.mock.calls.length, contenido: texto() }).toEqual({ peticiones: 1, contenido: ['Actual'] })
})
it.each(['respuesta', 'error'])('Chat al eliminar y reabrir respeta la sesión recuperada ante %s de la solicitud retirada', async (fin) => {
  const a = motor(1)
  await loadChatSessions()
  const old = Promise.withResolvers<ReturnType<typeof payload>>()
  a.messages.mockReturnValueOnce(old.promise)
  const open = openChatSession(row.id)
  expect(a.messages).toHaveBeenCalledOnce()
  evento(sessionDeleted(row))
  expect(useChat.getState().activeSessionId).toBeNull()
  evento(sessionCreated(row))
  await openChatSession(row.id)
  expect(estado()).toEqual({ contenido: ['Actual'], error: null })
  if (fin === 'error') old.reject(new Error('Fallo del historial retirado'))
  else old.resolve(payload('Anterior'))
  await open
  expect(a.messages).toHaveBeenCalledTimes(2)
  expect(estado()).toEqual({ contenido: ['Actual'], error: null })
})

it('Chat tras una interrupción del stream solicita una lectura posterior al corte aunque siga el mismo cliente', async () => {
  const a = motor(1)
  await act(async () => {
    conectar()
  })
  await loadChatSessions()
  const old = Promise.withResolvers<ReturnType<typeof payload>>()
  a.messages.mockReturnValueOnce(old.promise)
  const open = openChatSession(row.id)
  expect(a.messages).toHaveBeenCalledOnce()
  view = mount(<ChatView />)
  const hooks = stream.mock.calls.at(-1)![2]
  act(() => hooks.onError(new Error('Stream interrumpido')))
  await act(async () => {
    conectar()
  })
  await act(async () => {
    old.resolve(payload('Anterior'))
    await open
  })
  expect({ peticiones: a.messages.mock.calls.length, contenido: texto() }).toEqual({ peticiones: 2, contenido: ['Actual'] })
})

it('la exportación en curso de la activa espera la lectura de relevo sin abrir una tercera', async () => {
  const a = motor(1)
  await act(async () => {
    conectar()
  })
  await loadChatSessions()
  const old = Promise.withResolvers<ReturnType<typeof payload>>()
  a.messages.mockReturnValueOnce(old.promise)
  const open = openChatSession(row.id)
  const exporting = exportChatConversation(row, 'md')
  const both = Promise.allSettled([open, exporting])
  act(() => conectar())
  old.resolve(payload('Anterior'))
  expect((await both).map((r) => r.status)).toEqual(['fulfilled', 'fulfilled'])
  expect(a.messages).toHaveBeenCalledTimes(2)
})

it('la exportación de una conversación no activa sigue su propia lectura a través de un corte', async () => {
  const a = motor(1)
  await act(async () => {
    conectar()
  })
  await loadChatSessions()
  const old = Promise.withResolvers<ReturnType<typeof payload>>()
  a.messages.mockReturnValueOnce(old.promise)
  const exporting = Promise.allSettled([exportChatConversation(row, 'md')])
  act(() => conectar())
  old.resolve(payload('Anterior'))
  expect((await exporting)[0].status).toBe('fulfilled')
  expect(a.messages).toHaveBeenCalledTimes(2)
  expect(useChat.getState().activeSessionId).toBeFalsy()
})

it.each([false, true])('Chat al recuperar solo retira el error de su propia carga, otro fallo=%s', async (otro) => {
  const a = motor(1)
  await act(async () => {
    conectar()
  })
  await loadChatSessions()
  await openChatSession(row.id)
  a.messages.mockRejectedValueOnce(new Error('interrumpido'))
  await act(async () => {
    conectar()
  })
  expect(estado().error).toBeTruthy()
  if (otro) useSessions.getState().setError(row.id, 'fallo de envío')
  await act(async () => {
    conectar()
  })
  expect(estado()).toEqual({ contenido: ['Actual'], error: otro ? 'fallo de envío' : null })
})

it('al volver y abrir bien una conversación se retira su aviso de desconexión', async () => {
  const a = motor(1)
  await act(async () => {
    conectar()
  })
  await loadChatSessions()
  await openChatSession(row.id)
  a.messages.mockRejectedValueOnce(new Error('interrumpido'))
  await act(async () => {
    conectar()
  })
  expect(estado().error).toBeTruthy()
  await openChatSession(null)
  await act(async () => {
    conectar()
  })
  expect(useSessions.getState().loaded[row.id]).toBe(false)
  await openChatSession(row.id)
  expect(estado()).toEqual({ contenido: ['Actual'], error: null })
})
