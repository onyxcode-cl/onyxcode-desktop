// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mount, type Mounted } from '../../../../test/dom-render'
import { makeSession, sessionDeleted } from '../../../../test/fixtures/events'
import { clearDrafts } from '../../stores/drafts'
import { useProviders } from '../../stores/providers'
import { useServer } from '../../stores/server'
import { useSessions } from '../../stores/sessions'
import { routeEventToSessions } from '../../stores/eventRouter'
import { useChat } from './store'
import { loadChatSessions } from './actions'
import { ChatView } from './ChatView'

vi.mock('../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

const dir = '/chat-prueba'
const row = makeSession('seleccionada', dir, { title: 'Conversación de prueba' })
const list = vi.fn<() => Promise<{ data: (typeof row)[] }>>()
let view: Mounted | undefined

beforeEach(() => {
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
  Object.assign(window, { api: { platform: 'darwin' } })
  useProviders.setState({ load: vi.fn() })
  list.mockReset()
  useServer.setState({
    status: { state: 'ready', restarts: 0 },
    client: { session: { list } } as never,
    connection: { chatDirectory: dir, baseUrl: 'http://motor.invalid', authorization: '' } as never
  })
})

afterEach(() => {
  view?.unmount()
  view = undefined
  clearDrafts()
  useChat.setState(useChat.getInitialState())
  useSessions.setState(useSessions.getInitialState())
  useServer.setState(useServer.getInitialState())
  useProviders.setState(useProviders.getInitialState())
  delete (window as { api?: unknown }).api
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function abrirDuranteCarga() {
  useChat.getState().setActive(row.id)
  const done = loadChatSessions()
  view = mount(<ChatView />)
  expect(view.q('header')).not.toBeNull()
  expect(view.q('.chat-home')).toBeNull()
  return done
}
function bajaRemota() {
  const { event, directory } = sessionDeleted(row)
  act(() => routeEventToSessions(event, directory))
}
function comprobarVuelta() {
  expect(useSessions.getState().sessions[row.id]).toBeUndefined()
  expect({ active: useChat.getState().activeSessionId, welcome: !!view?.q('.chat-home') }).toEqual({ active: null, welcome: true })
}

it('Chat conserva la selección sin fila ante un rechazo y muestra el título al recuperar la lista', async () => {
  list.mockRejectedValueOnce(new Error('fallo de conexión')).mockResolvedValueOnce({ data: [row] })
  const done = abrirDuranteCarga()
  await act(async () => done)
  expect(useChat.getState().listError).toBeTruthy()
  expect({ active: useChat.getState().activeSessionId, welcome: !!view?.q('.chat-home') }).toEqual({ active: row.id, welcome: false })
  await act(async () => loadChatSessions())
  expect(view?.q('header')?.textContent).toContain(row.title)
})

it('Chat vuelve a nueva conversación cuando una lista vacía válida confirma la ausencia', async () => {
  list.mockResolvedValueOnce({ data: [] })
  const done = abrirDuranteCarga()
  await act(async () => done)
  comprobarVuelta()
})

it('Chat respeta una baja remota confirmada después de fallar la recarga de la conversación activa', async () => {
  useSessions.getState().upsertSession(row)
  list.mockRejectedValueOnce(new Error('fallo de conexión'))
  const done = abrirDuranteCarga()
  await act(async () => done)
  expect(view?.q('header')?.textContent).toContain(row.title)
  bajaRemota()
  comprobarVuelta()
})

it('Chat respeta una baja remota confirmada durante una consulta que luego falla', async () => {
  const delayed = Promise.withResolvers<{ data: (typeof row)[] }>()
  list.mockReturnValueOnce(delayed.promise)
  useSessions.getState().upsertSession(row)
  const done = abrirDuranteCarga()
  bajaRemota()
  await act(async () => {
    delayed.reject(new Error('fallo de conexión'))
    await done
  })
  comprobarVuelta()
})

it('Chat distingue una baja de la raíz aún no cargada de una desconexión sin baja', async () => {
  const delayed = Promise.withResolvers<{ data: (typeof row)[] }>()
  list.mockReturnValueOnce(delayed.promise)
  const done = abrirDuranteCarga()
  bajaRemota()
  await act(async () => {
    delayed.reject(new Error('fallo de conexión'))
    await done
  })
  comprobarVuelta()
})

it('Chat conserva la conversación al recibir la baja de otra sesión después de una recarga fallida', async () => {
  useSessions.getState().upsertSession(row)
  list.mockRejectedValueOnce(new Error('sin transporte'))
  const done = abrirDuranteCarga()
  await act(async () => done)
  const { event, directory } = sessionDeleted(makeSession('otra', dir))
  act(() => routeEventToSessions(event, directory))
  expect(useChat.getState().activeSessionId).toBe(row.id)
  expect(view?.q('header')?.textContent).toContain(row.title)
})

it('Chat conserva la vista al vencer el plazo y descarta la ausencia que llega tarde', async () => {
  const delayed = Promise.withResolvers<{ data: (typeof row)[] }>()
  list.mockReturnValueOnce(delayed.promise)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const done = abrirDuranteCarga()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000)
  })
  await act(async () => {
    delayed.resolve({ data: [] })
    await done
  })
  expect({ active: useChat.getState().activeSessionId, welcome: !!view?.q('.chat-home') }).toEqual({ active: row.id, welcome: false })
})

it('raíces: el cierre del cliente no confirma la ausencia de una selección sin fila', async () => {
  const espera = Promise.withResolvers<{ data: never[] }>()
  list.mockImplementationOnce(() => espera.promise)
  const carga = abrirDuranteCarga()
  await act(async () => {
    useServer.setState({ client: null, connection: null })
    espera.resolve({ data: [] })
    await carga
  })
  expect(useChat.getState().activeSessionId).toBe(row.id)
  expect(view?.q('.chat-home')).toBeNull()
})
it('raíces: un éxito vigente posterior al fallo de paginación elimina el aviso y confirma una ausencia', async () => {
  const espera = Promise.withResolvers<{ data: never[] }>()
  list.mockImplementationOnce(() => espera.promise).mockRejectedValueOnce(new Error('sin página'))
  const anterior = abrirDuranteCarga()
  await act(async () => loadChatSessions(true))
  expect(useChat.getState().listError).toBeTruthy()
  await act(async () => {
    espera.resolve({ data: [] })
    await anterior
  })
  expect(useChat.getState().listError).toBeNull()
  comprobarVuelta()
})
