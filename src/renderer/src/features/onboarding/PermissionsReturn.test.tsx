// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ComputerStatus, TasksConnection } from '@shared/ipc-tasks'
import { permissionsComponent, type PreflightReport } from '@shared/preflight'
import { ComputerPermissionsCard } from '../tasks/impl/ComputerAccess'
import { useTasks } from '../tasks/impl/store'
import { PreflightGate } from './PreflightGate'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('../tasks/bridge', () => ({ cw: invoke, hasTasksBridge: () => true, onTasks: () => () => undefined }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
const access = (granted: boolean): ComputerStatus => {
  const permissions = { accessibility: granted, screenRecording: granted }
  return { ...permissions, macClient: permissions, helperOk: true, screens: [] }
}
const report = (status: ComputerStatus): PreflightReport => ({
  at: Date.now(),
  platform: 'darwin',
  appVersion: '2.0.0',
  freeBytes: null,
  components: [permissionsComponent(status)]
})
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
const channels = () => invoke.mock.calls.map(([channel]) => channel)
const advance = async (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
const back = async (event: string) =>
  act(async () => {
    if (event === 'focus') window.dispatchEvent(new Event(event))
    else document.dispatchEvent(new Event(event))
  })
const mount = async (view: string) => {
  if (view === 'inicio') {
    await act(async () => root.render(<PreflightGate />))
    await act(async () => button('Continuar')!.click())
    expect(host.querySelector('[data-testid="preflight-perms-note"]')).toBeTruthy()
  } else await act(async () => root.render(<ComputerPermissionsCard />))
  expect(button('Dar permisos')).toBeDefined()
}

beforeEach(() => {
  vi.unstubAllGlobals()
  vi.useFakeTimers()
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  host = document.createElement('div')
  root = createRoot(host)
  useTasks.setState({
    conn: { folder: '/demo', fullAccess: true } as TasksConnection,
    computerStatus: access(false),
    computerChecking: false
  })
  const initial = Date.now()
  invoke.mockReset().mockImplementation(async (channel: string) => {
    const status = access(Date.now() - initial >= 350)
    if (channel === 'preflight:run') return report(status)
    if (channel === 'computer:status') return status
    throw Error(channel)
  })
})

afterEach(async () => {
  await act(async () => root.unmount())
  vi.useRealTimers()
  vi.restoreAllMocks()
})

for (const view of ['inicio', 'Overdrive']) {
  it.each(['focus', 'visibilitychange'])('%s actualiza permisos de ' + view + ' concedidos 350 ms después del regreso', async (event) => {
    await mount(view)
    await back(event)
    await advance(300)
    expect(button('Dar permisos')).toBeDefined()
    await advance(2200)
    expect(button('Dar permisos')).toBeUndefined()
    if (view === 'inicio') expect(button('Continuar')).toBeDefined()
    else expect(useTasks.getState().computerStatus).toEqual(access(true))
    expect(channels()).toEqual(
      view === 'inicio' ? ['preflight:run', 'preflight:run', 'computer:status'] : ['computer:status', 'computer:status']
    )
  })
}

for (const view of ['inicio', 'Overdrive']) {
  it(view + ' ignora una confirmación anterior que termina después de un nuevo regreso', async () => {
    await mount(view)
    await back('focus')
    let finish!: (s: ComputerStatus) => void
    invoke.mockImplementationOnce(() => new Promise<ComputerStatus>((resolve) => (finish = resolve)))
    await advance(1250)
    expect(finish).toBeTypeOf('function')
    await back('focus')
    await act(async () => finish(access(false)))
    await advance(3000)
    expect(button('Dar permisos')).toBeUndefined()
    expect(channels()).toHaveLength(view === 'inicio' ? 4 : 3)
  })
  it(view + ' conserva la lectura válida si falla la confirmación y no sigue consultando', async () => {
    await mount(view)
    await back('focus')
    invoke.mockRejectedValueOnce(new Error('IPC'))
    await advance(5000)
    expect(button('Dar permisos')).toBeDefined()
    expect(channels()).toHaveLength(view === 'inicio' ? 3 : 2)
  })
  it(view + ' cancela la confirmación al salir de la vista', async () => {
    await mount(view)
    await back('focus')
    await act(async () => root.render(null))
    await advance(3000)
    expect(channels()).toHaveLength(view === 'inicio' ? 2 : 1)
  })
  it(view + ' no programa otra lectura si el permiso ya está concedido al volver', async () => {
    await mount(view)
    await advance(400)
    await back('visibilitychange')
    await back('focus')
    await advance(3000)
    expect(button('Dar permisos')).toBeUndefined()
    expect(channels()).toHaveLength(view === 'inicio' ? 2 : 1)
  })
}

it('Overdrive solo pide una vez con un clic explícito y comprueba la concesión posterior', async () => {
  await mount('Overdrive')
  invoke.mockResolvedValueOnce(undefined)
  await act(async () => button('Dar permisos')!.click())
  await advance(3000)
  expect(button('Dar permisos')).toBeUndefined()
  expect(channels()).toEqual(['computer:requestPermissions', 'computer:status', 'computer:status'])
})

it('Overdrive descarta la confirmación si cambia la conexión', async () => {
  await mount('Overdrive')
  await back('focus')
  await act(async () => useTasks.setState({ conn: { folder: '/new', fullAccess: true } as TasksConnection }))
  await advance(3000)
  expect(useTasks.getState().computerStatus).toEqual(access(false))
  expect(channels()).toEqual(['computer:status'])
})

it('inicio conserva la espera tras un clic y nunca pide un segundo permiso al recuperar el foco', async () => {
  await mount('inicio')
  invoke.mockResolvedValueOnce(undefined)
  await act(async () => button('Dar permisos')!.click())
  await back('focus')
  await advance(3000)
  expect(button('Dar permisos')).toBeUndefined()
  expect(button('Continuar')).toBeDefined()
  expect(channels().filter((c) => c === 'computer:requestPermissions')).toHaveLength(1)
})

it.each(['concesión', 'error'])('Overdrive mantiene la solicitud durante el retorno de Ajustes (%s)', async (outcome) => {
  await mount('Overdrive')
  const request = Promise.withResolvers<void>()
  let ready = false
  invoke.mockReturnValueOnce(request.promise).mockImplementation(async () => access(ready))
  await act(async () => button('Dar permisos')!.click())
  await back('focus')
  await advance(2500)
  expect(button('Dar permisos')).toBeDefined()
  ready = outcome === 'concesión'
  await act(async () => {
    if (ready) request.resolve()
    else request.reject(new Error('Solicitud interrumpida'))
  })
  if (ready) expect(button('Dar permisos')).toBeUndefined()
  else expect(host.textContent).toContain('Solicitud interrumpida')
  expect(channels().filter((ch) => ch === 'computer:requestPermissions')).toHaveLength(1)
})

it('Overdrive no hace una segunda petición si no hay acceso completo', async () => {
  useTasks.setState({ conn: { folder: '/demo', fullAccess: false } as TasksConnection })
  await act(async () => root.render(<ComputerPermissionsCard />))
  await back('focus')
  await advance(3000)
  expect(channels()).toEqual([])
})
