// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ComputerStatus, MacRepairResult } from '@shared/ipc-tasks'
import { es } from '@shared/i18n/es'
import { ComputerMacPermissions } from './ComputerMacPermissions'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../../tasks/bridge', () => ({ cw: invoke, hasTasksBridge: () => true }))
vi.mock('../../../lib/i18n', () => ({ useT: () => (k: keyof typeof es) => es[k] }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
const ready: ComputerStatus = { accessibility: true, screenRecording: true, helperOk: true, screens: [] }
const mount = async () => act(async () => root.render(<ComputerMacPermissions />))
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
const focus = async () =>
  act(async () => {
    window.dispatchEvent(new Event('focus'))
  })
const channels = () => invoke.mock.calls.map(([key]) => key)
beforeEach(() => {
  vi.unstubAllGlobals()
  invoke.mockReset()
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('un informe anterior no puede deshacer los permisos detectados al volver', async () => {
  let finish!: (s: ComputerStatus) => void
  invoke.mockImplementationOnce(() => new Promise<ComputerStatus>((resolve) => (finish = resolve))).mockResolvedValueOnce(ready)
  await mount()
  await focus()
  await act(async () => finish({ ...ready, accessibility: false }))
  expect(host.textContent).toContain('AccesibilidadListo')
  expect(host.textContent).toContain('Grabación de pantallaListo')
  expect(button('Dar permisos')).toBeUndefined()
  expect(channels()).toEqual(['computer:status', 'computer:status'])
})

it.each(['IPC', 'ayudante'])('recupera una primera lectura fallida (%s) sin sugerir denegación', async (cause) => {
  vi.useFakeTimers()
  if (cause === 'IPC') invoke.mockRejectedValueOnce(new Error('IPC'))
  else invoke.mockResolvedValueOnce({ ...ready, helperOk: false, accessibility: false, screenRecording: false })
  invoke.mockResolvedValueOnce(ready)
  await mount()
  expect(host.textContent).toContain(es['preflight.hint.perms.unknown'])
  expect(host.textContent).not.toContain('Pendiente')
  expect(button('Dar permisos')).toBeUndefined()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3000)
  })
  expect(host.textContent).toContain('Grabación de pantallaListo')
  expect(channels()).toEqual(['computer:status', 'computer:status'])
})

it('al volver no pide otra vez el permiso que macOS ya muestra concedido', async () => {
  vi.useFakeTimers()
  invoke
    .mockResolvedValueOnce({ ...ready, screenRecording: false, macClient: { accessibility: true, screenRecording: true } })
    .mockResolvedValueOnce(ready)
  await mount()
  expect(host.textContent).toContain(es['preflight.hint.perms.screen-helper'])
  expect(button('Dar permisos')).toBeUndefined()
  await focus()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3000)
  })
  expect(host.textContent).toContain('Grabación de pantallaListo')
  expect(channels()).toEqual(['computer:status', 'computer:status'])
})

it.each([true, false])('vuelve a consultar una vez al restaurar, con y sin evento de foco (hasFocus=%s)', async (focused) => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hasFocus').mockReturnValue(focused)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  invoke.mockResolvedValue(ready)
  await mount()
  document.dispatchEvent(new Event('visibilitychange'))
  await focus()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300)
  })
  expect(channels()).toHaveLength(2)
  await focus()
  document.dispatchEvent(new Event('visibilitychange'))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300)
  })
  expect(channels()).toHaveLength(3)
  document.dispatchEvent(new Event('visibilitychange'))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300)
  })
  expect(channels()).toEqual(Array(4).fill('computer:status'))
})

it('pide un único permiso por clic y relee el estado sin pedir el otro', async () => {
  invoke
    .mockResolvedValueOnce({ ...ready, accessibility: false, screenRecording: false })
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ ...ready, screenRecording: false })
    .mockResolvedValueOnce(ready)
  await mount()
  expect(host.textContent).toContain('AccesibilidadPendiente')
  await act(async () => button('Dar permisos')!.click())
  expect(host.textContent).toContain('AccesibilidadListo')
  expect(host.textContent).toContain('Grabación de pantallaPendiente')
  await focus()
  expect(host.textContent).toContain('Grabación de pantallaListo')
  expect(channels()).toEqual(['computer:status', 'computer:requestPermissions', 'computer:status', 'computer:status'])
})

it('oculta solicitudes y reparaciones para la copia del instalador', async () => {
  invoke.mockResolvedValueOnce({ ...ready, location: 'volume', accessibility: false })
  await mount()
  expect(host.textContent).toContain('Aplicaciones')
  expect(button('Dar permisos')).toBeUndefined()
  expect(button('Los permisos no se activan')).toBeUndefined()
  expect(channels()).toEqual(['computer:status'])
})

it('permite pedir Pantalla pero oculta reparación si Electron discrepa sobre Accesibilidad', async () => {
  invoke
    .mockResolvedValueOnce({ ...ready, screenRecording: false, macClient: { accessibility: false, screenRecording: false } })
    .mockResolvedValueOnce({ ...ready, screenRecording: false })
  await mount()
  await act(async () => button('Los permisos no se activan')!.click())
  expect(button('Dar permisos')).toBeDefined()
  expect(button('Reparar permisos…')).toBeUndefined()
  await focus()
  expect(button('Reparar permisos…')).toBeDefined()
  expect(channels()).toEqual(['computer:status', 'computer:status'])
})

it.each(['concesión', 'sin cambios', 'fallo', 'desmontaje'])(
  'al volver confirma una sola vez un permiso que ambas lecturas aún dan por pendiente (%s)',
  async (scenario) => {
    vi.useFakeTimers()
    const pending = { ...ready, screenRecording: false }
    invoke.mockResolvedValueOnce(pending).mockResolvedValueOnce(pending)
    if (scenario === 'fallo') invoke.mockRejectedValueOnce(new Error('sin IPC'))
    else invoke.mockResolvedValueOnce(scenario === 'concesión' ? ready : pending)
    await mount()
    await focus()
    expect(button('Dar permisos')).toBeDefined()
    if (scenario === 'desmontaje') await act(async () => root.render(null))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000)
    })
    expect(channels()).toEqual(Array(scenario === 'desmontaje' ? 2 : 3).fill('computer:status'))
    if (scenario === 'desmontaje') return
    expect(host.textContent).toContain('AccesibilidadListo')
    expect(host.textContent).toContain('Grabación de pantalla' + (scenario === 'concesión' ? 'Listo' : 'Pendiente'))
    expect(!!button('Dar permisos')).toBe(scenario !== 'concesión')
  }
)

it('una confirmación retrasada no restaura la autorización retirada después en Ajustes', async () => {
  vi.useFakeTimers()
  const pending = { ...ready, screenRecording: false }
  const old = Promise.withResolvers<ComputerStatus>()
  invoke
    .mockResolvedValueOnce(pending)
    .mockResolvedValueOnce(pending)
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce({ ...pending, accessibility: false })
  await mount()
  await focus()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1600)
  })
  await focus()
  await act(async () => old.resolve(ready))
  expect(channels()).toEqual(Array(4).fill('computer:status'))
  expect(host.textContent).toContain('AccesibilidadPendiente')
  expect(host.textContent).toContain('Grabación de pantallaPendiente')
})

it.each(['IPC', 'lectura válida'])('la confirmación conserva la ubicación incluso si falla el ayudante tras %s', async (first) => {
  vi.useFakeTimers()
  const pending = { ...ready, screenRecording: false }
  const moved = { ...pending, helperOk: false, accessibility: false, location: 'translocated' }
  if (first === 'IPC') invoke.mockRejectedValueOnce(new Error('IPC'))
  else invoke.mockResolvedValueOnce(pending).mockResolvedValueOnce(pending)
  invoke.mockResolvedValueOnce(moved)
  await mount()
  if (first !== 'IPC') await focus()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10000)
  })
  expect(host.querySelector('[role=alert]')?.textContent).toBe(es['wizard.perms.location.translocated'])
  expect(button('Dar permisos')).toBeUndefined()
  expect(button('Los permisos no se activan')).toBeUndefined()
  expect(host.textContent?.includes('AccesibilidadListo')).toBe(first !== 'IPC')
  expect(channels()).toEqual(Array(first === 'IPC' ? 2 : 3).fill('computer:status'))
})

const bothPending = { ...ready, accessibility: false, screenRecording: false }

it('conserva la lectura válida sin ofrecer una reparación descartada al reintentar', async () => {
  vi.useFakeTimers()
  invoke
    .mockResolvedValueOnce(bothPending)
    .mockResolvedValueOnce(bothPending)
    .mockResolvedValueOnce({ ...bothPending, helperOk: false, macRepairUnavailable: true })
  await mount()
  await focus()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3000)
  })
  await act(async () => button('Los permisos no se activan')!.click())
  expect(button('Dar permisos')?.disabled).toBe(false)
  expect(button('Reparar permisos…')).toBeUndefined()
  expect(channels()).toEqual(Array(3).fill('computer:status'))
})

async function startRepair() {
  const reply = Promise.withResolvers<MacRepairResult>()
  invoke.mockResolvedValueOnce(bothPending).mockReturnValueOnce(reply.promise)
  await mount()
  await act(async () => button('Los permisos no se activan')!.click())
  await act(async () => button('Reparar permisos…')!.click())
  expect(button('Reparar permisos…')?.disabled).toBe(true)
  expect(host.textContent).toContain(es['wizard.perms.result.working'])
  expect(invoke.mock.calls).toEqual([['computer:status'], ['computer:repairPermissions']])
  return reply
}

it('al cancelar la confirmación permite otro intento sin hacer solicitudes', async () => {
  const reply = await startRepair()
  await act(async () => reply.resolve('cancelled'))
  expect(host.textContent).not.toContain(es['wizard.perms.result.working'])
  expect(host.textContent).not.toContain(es['wizard.perms.result.failed'])
  expect(button('Reparar permisos…')?.disabled).toBe(false)
  expect(channels()).toEqual(['computer:status', 'computer:repairPermissions'])
})

it.each(['unavailable', 'partial', 'reset'] as const)(
  'muestra %s con ambos permisos todavía pendientes y solo vuelve a leer',
  async (result) => {
    const reply = await startRepair()
    invoke.mockResolvedValueOnce(bothPending)
    await act(async () => reply.resolve(result))
    expect([...host.querySelectorAll('[role=status]')].map((p) => p.textContent)).toContain(es[`wizard.perms.result.${result}`])
    expect(!!button('Reparar permisos…')).toBe(result === 'unavailable')
    expect(button('Dar permisos')?.disabled).toBe(false)
    expect(channels()).toEqual(['computer:status', 'computer:repairPermissions', 'computer:status'])
  }
)

it('si el ayudante tarda en confirmar la concesión, explica la discrepancia y espera sin volver a intervenir', async () => {
  vi.useFakeTimers()
  const reply = await startRepair()
  invoke.mockResolvedValueOnce({ ...bothPending, macClient: { accessibility: true, screenRecording: true } }).mockResolvedValueOnce(ready)
  await act(async () => reply.resolve('unavailable'))
  expect(host.textContent).toContain(es['preflight.hint.perms.both-helper'])
  expect(button('Reparar permisos…')).toBeUndefined()
  expect(button('Dar permisos')).toBeUndefined()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3000)
  })
  expect(host.textContent).toContain('AccesibilidadListo')
  expect(host.textContent).toContain('Grabación de pantallaListo')
  expect(button('Los permisos no se activan')).toBeUndefined()
  expect(channels()).toEqual(['computer:status', 'computer:repairPermissions', 'computer:status', 'computer:status'])
})

it('la lectura al recuperar el foco ya ve ambos permisos mientras el diálogo sigue pendiente', async () => {
  const reply = await startRepair()
  invoke.mockResolvedValue(ready)
  await focus()
  expect(button('Dar permisos')).toBeUndefined()
  await act(async () => reply.resolve('ready'))
  expect(host.textContent).toContain('AccesibilidadListo')
  expect(host.textContent).toContain('Grabación de pantallaListo')
  expect(button('Los permisos no se activan')).toBeUndefined()
  expect(channels().filter((key) => key !== 'computer:status')).toEqual(['computer:repairPermissions'])
  expect(channels().length).toBeLessThanOrEqual(4)
})
