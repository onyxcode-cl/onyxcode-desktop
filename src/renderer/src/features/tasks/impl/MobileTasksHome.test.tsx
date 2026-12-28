// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PermissionRequest } from '@opencode-ai/sdk/v2/client'
import { setLang } from '@shared/i18n'
import { makeSession } from '../../../../../test/fixtures/events'
import { useSessions } from '../../../stores/sessions'
import { useTasks } from './store'
import { stopTaskApprovals } from './permission-cycle'
import { MobileTasksHome } from './MobileTasksHome'
import { PermissionCard } from './PermissionPrompt'

vi.mock('../bridge', async (orig) => ({ ...(await orig<typeof import('../bridge')>()), cw: vi.fn(async () => []) }))
vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

const folder = '/proyecto'
const source = 'http://tareas'
const request: PermissionRequest = {
  id: 'consulta',
  sessionID: 'hija',
  permission: 'bash',
  patterns: ['ls'],
  metadata: { command: 'ls' },
  always: []
}
const reply = vi.fn(async () => ({ data: true }))
let host: HTMLDivElement
let view: Root
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label)
const add = (id: string, parentID?: string, src = source, directory = folder) =>
  useSessions.getState().upsertSession(makeSession(id, directory, { title: id, parentID }), src)

beforeEach(() => {
  vi.unstubAllGlobals()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.assign(window, { api: { platform: 'remote' } })
  setLang('es')
  reply.mockClear()
  useSessions.setState({ sessions: {}, sessionSource: {}, directorySource: { [folder]: source }, messages: {}, status: {} })
  useTasks.setState({
    folder,
    conn: { folder, directory: folder, baseUrl: source, fullAccess: false, pathMap: { kind: 'identity' } } as never,
    client: { permission: { reply } } as never,
    permissions: { [request.id]: request },
    autoPending: {}
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  view = createRoot(host)
})

afterEach(() => {
  act(() => view.unmount())
  host.remove()
  delete (window as unknown as { api?: unknown }).api
  vi.unstubAllGlobals()
})

it('sin sesión de la hija solo permite rechazar, sin conceder ni cambiar de tarea', async () => {
  await act(async () => view.render(<MobileTasksHome />))
  expect(button('Permitir')).toBeUndefined()
  await act(async () => button('Rechazar')!.click())
  expect(reply).toHaveBeenCalledExactlyOnceWith({ directory: folder, requestID: request.id, reply: 'reject' })
  expect(button('Rechazar')).toBeUndefined()
})

it('espera la cadena del mismo motor y carpeta y deja aprobar la hija al confirmarse la raíz', async () => {
  add('hija', 'madre')
  await act(async () => view.render(<MobileTasksHome />))
  expect(button('Permitir')).toBeUndefined()
  act(() => add('madre', undefined, 'otro-motor'))
  expect(button('Permitir')).toBeUndefined()
  act(() => add('madre', undefined, source, '/otro'))
  expect(button('Permitir')).toBeUndefined()
  act(() => add('madre'))
  expect(host.textContent).toContain('madre')
  await act(async () => button('Permitir')!.click())
  expect(reply).toHaveBeenCalledExactlyOnceWith({ directory: folder, requestID: request.id, reply: 'once' })
})

it('cuando se conoce la raíz detenida no ofrece una respuesta tardía', async () => {
  add('madre')
  stopTaskApprovals(useTasks.getState().client!, new Set(['madre']))
  await act(async () => view.render(<MobileTasksHome />))
  act(() => add('hija', 'madre'))
  expect(button('Permitir')).toBeUndefined()
  expect(reply).not.toHaveBeenCalledWith(expect.objectContaining({ reply: 'once' }))
})

it('si la tarjeta sigue montada al descubrir la raíz detenida, cierra la solicitud sin dejarla ocupada', async () => {
  add('madre')
  stopTaskApprovals(useTasks.getState().client!, new Set(['madre']))
  await act(async () => view.render(<PermissionCard request={request} />))
  act(() => add('hija', 'madre'))
  const allow = button('Permitir')!
  await act(async () => allow.click())
  expect(reply).toHaveBeenCalledExactlyOnceWith({ directory: folder, requestID: request.id, reply: 'reject' })
  expect(useTasks.getState().permissions).toEqual({})
  expect(allow.disabled).toBe(false)
  await act(async () => allow.click())
  expect(reply).toHaveBeenCalledTimes(1)
})

it('una respuesta sin efecto libera la tarjeta sin duplicar el clic en curso', async () => {
  add('madre')
  add('hija', 'madre')
  const wait = Promise.withResolvers<{ data: boolean }>()
  reply.mockReturnValueOnce(wait.promise)
  await act(async () => view.render(<MobileTasksHome />))
  const allow = button('Permitir')!
  act(() => {
    allow.click()
    allow.click()
  })
  expect(reply).toHaveBeenCalledTimes(1)
  expect(allow.disabled).toBe(true)
  await act(async () => wait.resolve({ data: false }))
  expect(allow.disabled).toBe(false)
  await act(async () => allow.click())
  expect(reply).toHaveBeenCalledTimes(2)
  expect(button('Permitir')).toBeUndefined()
})

it('la tarjeta de la conversación comprueba la raíz al pulsar y permite rechazar si aún no consta', async () => {
  await act(async () => view.render(<PermissionCard request={request} />))
  await act(async () => button('Permitir')!.click())
  expect(reply).not.toHaveBeenCalled()
  expect(button('No')?.disabled).toBe(false)
  await act(async () => button('No')!.click())
  expect(reply).toHaveBeenCalledExactlyOnceWith({ directory: folder, requestID: request.id, reply: 'reject' })
})
