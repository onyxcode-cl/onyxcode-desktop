// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ComputerStatus, TasksConnection } from '@shared/ipc-tasks'
import { permissionsComponent, type PreflightReport } from '@shared/preflight'
import { ComputerMacPermissions } from '../settings/impl/ComputerMacPermissions'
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

const pending: ComputerStatus = { helperOk: true, accessibility: false, screenRecording: false, screens: [] }
async function openRepair(view: string) {
  let current = pending
  const reply = Promise.withResolvers<'partial' | 'reset' | 'ready'>()
  useTasks.setState({ computerStatus: pending })
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'computer:repairPermissions') return reply.promise
    if (channel === 'preflight:run') return report(current)
    if (channel === 'computer:status') return current
    throw Error(channel)
  })
  if (view === 'Ajustes') await act(async () => root.render(<ComputerMacPermissions />))
  else await mount(view)
  await act(async () => button('Los permisos no se activan')!.click())
  await act(async () => button('Reparar permisos…')!.click())
  return {
    finish: reply.resolve,
    change: (next: ComputerStatus) => {
      current = next
    }
  }
}

for (const view of ['inicio', 'Ajustes', 'Overdrive']) {
  it(view + ' confirma el estado real tras una respuesta favorable de reparación', async () => {
    const repair = await openRepair(view)
    await act(async () => repair.finish('ready'))
    await advance(3000)
    expect(host.textContent).not.toContain('El acceso ya está activo')
    expect(button('Dar permisos')).toBeDefined()
    expect(button('Reparar permisos…')?.disabled).toBe(false)
    expect(channels().filter((key) => key !== 'computer:status' && key !== 'preflight:run')).toEqual(['computer:repairPermissions'])
    repair.change(access(true))
    await back('focus')
    await advance(3000)
    expect(button('Los permisos no se activan')).toBeUndefined()
    expect(button('Dar permisos')).toBeUndefined()
  })

  it(view + ' no repite la reparación mientras se comprueba la respuesta', async () => {
    const repair = await openRepair(view)
    const read = Promise.withResolvers<ComputerStatus | PreflightReport>()
    invoke.mockReturnValueOnce(read.promise)
    await act(async () => repair.finish('ready'))
    expect(button('Reparar permisos…')?.disabled).toBe(true)
    expect(host.textContent).not.toContain('El acceso ya está activo')
    await act(async () => read.resolve(view === 'inicio' ? report(pending) : pending))
    await advance(3000)
    expect(button('Reparar permisos…')?.disabled).toBe(false)
    expect(channels().filter((key) => key !== 'computer:status' && key !== 'preflight:run')).toEqual(['computer:repairPermissions'])
  })

  it(view + ' explica una posible firma anterior sin solicitar ni reparar automáticamente', async () => {
    useTasks.setState({ computerStatus: pending })
    invoke.mockImplementation(async (channel: string) => (channel === 'preflight:run' ? report(pending) : pending))
    if (view === 'Ajustes') await act(async () => root.render(<ComputerMacPermissions />))
    else await mount(view)
    expect(host.textContent).toContain('una versión anterior')
    await act(async () => button('Los permisos no se activan')!.click())
    expect(host.textContent).not.toContain('una versión anterior')
    expect(host.textContent).toContain('firma anterior')
    expect(channels().filter((key) => key !== 'computer:status' && key !== 'preflight:run')).toEqual([])
  })

  it(view + ' conserva la solicitud y oculta la reparación si esta copia no la admite', async () => {
    const status: ComputerStatus = { ...pending, macRepairUnavailable: true }
    useTasks.setState({ computerStatus: status })
    invoke.mockImplementation(async (channel: string) => (channel === 'preflight:run' ? report(status) : status))
    if (view === 'Ajustes') await act(async () => root.render(<ComputerMacPermissions />))
    else await mount(view)
    await act(async () => button('Los permisos no se activan')!.click())
    expect(button('Dar permisos')?.disabled).toBe(false)
    expect(button('Reparar permisos…')).toBeUndefined()
    expect(channels()).not.toContain('computer:repairPermissions')
  })

  it.each(['reset', 'partial'] as const)(view + ' conserva el resultado %s cuando cambia el permiso pendiente', async (result) => {
    const repair = await openRepair(view)
    const next = { ...pending, screenRecording: true }
    repair.change(next)
    if (result === 'partial') await back('focus')
    await act(async () => repair.finish(result))
    const notice = result === 'reset' ? 'Se restablecieron' : 'Solo se restableció Accesibilidad'
    expect([...host.querySelectorAll('[role=status]')].some((node) => node.textContent?.includes(notice))).toBe(true)
    expect(button('Dar permisos')).toBeDefined()
    expect(button('Reparar permisos…')).toBeUndefined()
    repair.change(access(true))
    await back('focus')
    expect(host.textContent).not.toContain(notice)
    repair.change(next)
    await back('focus')
    expect(host.textContent).not.toContain(notice)
    expect(channels().filter((key) => key !== 'computer:status' && key !== 'preflight:run')).toEqual(['computer:repairPermissions'])
  })

  it(view + ' conserva el aviso parcial sin sugerir una acción que la discrepancia impide', async () => {
    const repair = await openRepair(view)
    repair.change({ ...pending, macClient: { accessibility: true, screenRecording: true } })
    await act(async () => repair.finish('partial'))
    expect(host.textContent).toContain('Solo se restableció Accesibilidad')
    expect(host.textContent).not.toContain('Dar permisos')
    expect(button('Reparar permisos…')).toBeUndefined()
    expect(channels()).not.toContain('computer:requestPermissions')
  })
}

it.each(['antes', 'después'])('Overdrive cambia de conexión %s de recibir el resultado y descarta el aviso anterior', async (when) => {
  const repair = await openRepair('Overdrive')
  if (when === 'después') {
    await act(async () => repair.finish('partial'))
    expect(host.textContent).toContain('Solo se restableció Accesibilidad')
  }
  const calls = channels()
  await act(async () => useTasks.setState({ conn: { ...useTasks.getState().conn! } }))
  if (when === 'antes') await act(async () => repair.finish('partial'))
  await advance(3000)
  expect(host.textContent).not.toContain('Solo se restableció Accesibilidad')
  expect(button('Los permisos no se activan')?.getAttribute('aria-expanded')).toBe('false')
  expect(channels()).toEqual(calls)
})
