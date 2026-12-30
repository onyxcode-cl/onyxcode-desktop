import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { OpencodeConnection } from '@shared/types'
import { useServer } from './server'
import { alAceptar, reintentoVigente } from '../lib/reintento-vigente'

const bridge = vi.hoisted(() => ({ call: vi.fn(), invoke: vi.fn(), on: vi.fn() }))
const motor = vi.hoisted(() => ({ createClient: vi.fn(), startEventStream: vi.fn() }))
vi.mock('../lib/api', () => ({ call: bridge.call, api: bridge }))
vi.mock('../lib/opencode', () => ({ ...motor, errorMessage: String }))

const first: OpencodeConnection = { baseUrl: 'http://localhost:1234', authorization: 'test', username: 'test', chatDirectory: '/work' }
const second = { ...first, baseUrl: 'http://localhost:2345' }
let dispose: () => void
let stop: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.resetAllMocks()
  useServer.setState(useServer.getInitialState(), true)
  bridge.on.mockReturnValue(vi.fn())
  bridge.invoke.mockResolvedValue({ ok: true, data: { state: 'ready', restarts: 0 } })
  bridge.call.mockResolvedValue(first)
  motor.createClient.mockReturnValue({})
  stop = vi.fn()
  motor.startEventStream.mockReturnValue(stop)
})

afterEach(() => dispose?.())

function emit(channel: string, data: unknown): void {
  bridge.on.mock.calls.find(([key]) => key === channel)![1](data)
}

it('al reiniciar conserva el envío pendiente y su acuse tardío para Chat y Code', async () => {
  motor.createClient.mockImplementation(() => ({}))
  dispose = useServer.getState().init()
  await Promise.resolve()
  const anterior = useServer.getState().client!
  const resolver = alAceptar(anterior, 's', 'B')
  bridge.call.mockResolvedValue(second)
  await useServer.getState().restart()
  const nuevo = useServer.getState().client!
  expect(nuevo).not.toBe(anterior)
  const a = { info: { sessionID: 's', role: 'user', id: 'A' } }
  const b = { info: { ...a.info, id: 'B' } }
  expect(reintentoVigente(nuevo, 's', [a], 'A')).toBe(false)
  resolver()
  expect(reintentoVigente(nuevo, 's', [a], 'A')).toBe(false)
  expect(reintentoVigente(nuevo, 's', [a, b], 'B')).toBe(true)
})

it.each([{ chatDirectory: '/otro' }, { username: 'otro' }])('no comparte acuses con otro perfil %j', async (cambio) => {
  motor.createClient.mockImplementation(() => ({}))
  dispose = useServer.getState().init()
  await Promise.resolve()
  alAceptar(useServer.getState().client!, 's', 'B')()
  emit('opencode:connection', { ...second, ...cambio })
  const a = { info: { sessionID: 's', role: 'user', id: 'A' } }
  expect(reintentoVigente(useServer.getState().client, 's', [a], 'A')).toBe(true)
})

it('la foto inicial de IPC no sustituye una conexión o estado ya notificados', async () => {
  dispose = useServer.getState().init()
  emit('opencode:connection', second)
  emit('opencode:status', { state: 'ready', restarts: 1 })
  await Promise.resolve()
  expect(useServer.getState().connection).toEqual(second)
  expect(useServer.getState().status.restarts).toBe(1)
  expect(motor.startEventStream).toHaveBeenCalledOnce()
})

it('una respuesta pendiente tras desmontar no abre un flujo huérfano', async () => {
  dispose = useServer.getState().init()
  dispose()
  await Promise.resolve()
  expect(motor.startEventStream).not.toHaveBeenCalled()
  expect(useServer.getState().status.state).toBe('starting')
})

it('evita duplicados, corta el flujo anterior antes de cambiar y vuelve a abrir tras remontar', async () => {
  dispose = useServer.getState().init()
  await Promise.resolve()
  motor.startEventStream.mock.calls[0]![2].onOpen()
  emit('opencode:connection', first)
  expect(motor.startEventStream).toHaveBeenCalledOnce()
  expect(useServer.getState().streaming).toBe(true)
  emit('opencode:connection', second)
  expect(stop.mock.invocationCallOrder[0]).toBeLessThan(motor.startEventStream.mock.invocationCallOrder[1]!)
  expect(useServer.getState().streaming).toBe(false)
  motor.startEventStream.mock.calls[1]![2].onOpen()
  dispose()
  expect(stop).toHaveBeenCalledTimes(2)
  expect(useServer.getState().streaming).toBe(false)
  bridge.call.mockResolvedValue(second)
  dispose = useServer.getState().init()
  await Promise.resolve()
  expect(motor.startEventStream).toHaveBeenCalledTimes(3)
})

it('un reinicio pendiente no reemplaza la nueva conexión ni revive una suscripción cerrada', async () => {
  dispose = useServer.getState().init()
  await Promise.resolve()
  const restart = useServer.getState().restart()
  emit('opencode:connection', second)
  await restart
  expect(useServer.getState().connection).toEqual(second)
  const pending = useServer.getState().restart()
  dispose()
  await pending
  expect(motor.startEventStream).toHaveBeenCalledTimes(2)
})
