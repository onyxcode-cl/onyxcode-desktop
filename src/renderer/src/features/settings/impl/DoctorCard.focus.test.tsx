// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { DoctorReport } from '@shared/doctor'
import { es } from '@shared/i18n/es'
import { DoctorCard } from './DoctorCard'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../../tasks/bridge', () => ({ cw: invoke }))
vi.mock('../../../lib/i18n', () => ({ useT: () => (k: keyof typeof es) => es[k] }))
vi.mock('./CraftComponentCard', () => ({ requestCraftInstall: vi.fn() }))

vi.unstubAllGlobals()
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('recupera los dos permisos si el ayudante estaba arrancando al recuperar el foco', async () => {
  vi.useFakeTimers()
  const host = document.createElement('div')
  const root = createRoot(host)
  const loading: DoctorReport = {
    at: 1,
    overall: 'fail',
    items: [
      { id: 'macos', level: 'ok' },
      { id: 'controlHelper', level: 'fail' },
      { id: 'disk', level: 'warn', detail: '2 GB' }
    ]
  }
  invoke.mockReset().mockResolvedValueOnce(loading).mockResolvedValueOnce(loading)
  invoke.mockResolvedValueOnce({ helperOk: true, accessibility: true, screenRecording: true, screens: [] })
  try {
    await act(async () => root.render(<DoctorCard />))
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(invoke.mock.calls.map(([key]) => key)).toEqual(['doctor:run', 'doctor:run', 'computer:status'])
    expect(host.textContent?.match(/Permiso concedido/g)).toHaveLength(2)
    expect(host.textContent).toContain(es['settings.doctor.overall.warn'])
    expect(host.textContent).toContain('2 GB')
    expect(host.textContent).not.toContain('Dar permisos')
  } finally {
    await act(async () => root.unmount())
    vi.useRealTimers()
    invoke.mockReset()
  }
})

it('Diagnóstico actualiza el permiso que falta al volver de Ajustes sin pedirlo automáticamente', async () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  const buttons = () => [...host.querySelectorAll('button')].filter((b) => b.textContent?.trim() === 'Dar permisos')
  const both: DoctorReport = {
    at: 1,
    overall: 'fail',
    items: [
      { id: 'accessibility', level: 'fail', fix: 'requestPermissions' },
      { id: 'screenRecording', level: 'fail', fix: 'requestPermissions' }
    ]
  }
  let finish!: (r: DoctorReport) => void
  invoke
    .mockResolvedValueOnce(both)
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(() => new Promise<DoctorReport>((resolve) => (finish = resolve)))
    .mockResolvedValueOnce({ ...both, items: [{ id: 'accessibility', level: 'ok' }, both.items[1]] })
  try {
    await act(async () => root.render(<DoctorCard />))
    expect(buttons()).toHaveLength(1)
    expect(host.querySelectorAll('li')[0].contains(buttons()[0])).toBe(true)
    await act(async () => buttons()[0].click())
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(invoke).toHaveBeenCalledTimes(3)
    await act(async () => finish(both))
    expect(buttons()).toHaveLength(1)
    expect(host.querySelectorAll('li')[1].contains(buttons()[0])).toBe(true)
    expect(invoke.mock.calls.map(([channel]) => channel)).toEqual(['doctor:run', 'computer:requestPermissions', 'doctor:run', 'doctor:run'])
  } finally {
    await act(async () => root.unmount())
  }
})

it('una falla inicial o una discrepancia sin botón se vuelven a comprobar al regresar al Mac', async () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  invoke
    .mockReset()
    .mockRejectedValueOnce(new Error('IPC'))
    .mockResolvedValueOnce({ at: 1, overall: 'fail', items: [{ id: 'screenRecording', level: 'fail', helperMismatch: true }] })
    .mockResolvedValueOnce({ at: 2, overall: 'ok', items: [{ id: 'screenRecording', level: 'ok' }] })
  try {
    await act(async () => root.render(<DoctorCard />))
    expect(host.querySelector('[role=alert]')).toBeTruthy()
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(host.textContent).toContain(es['preflight.hint.perms.screen-helper'])
    expect(host.textContent).not.toContain(es['settings.doctor.fix.requestPermissions'])
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(host.textContent).toContain(es['settings.doctor.item.screenRecording.ok'])
    expect(invoke.mock.calls.map(([channel]) => channel)).toEqual(['doctor:run', 'doctor:run', 'doctor:run'])
  } finally {
    await act(async () => root.unmount())
  }
})

it.each(['concesión', 'sin cambios', 'fallo', 'desmontaje', 'otro foco'])(
  'Diagnóstico confirma solo los permisos pendientes tras recuperar el foco (%s)',
  async (scenario) => {
    vi.useFakeTimers()
    const host = document.createElement('div')
    const root = createRoot(host)
    const pending: DoctorReport = {
      at: 1,
      overall: 'fail',
      items: [
        { id: 'accessibility', level: 'ok' },
        { id: 'screenRecording', level: 'fail', fix: 'requestPermissions' },
        { id: 'disk', level: 'warn', detail: '2 GB' }
      ]
    }
    const ready = { accessibility: true, screenRecording: true, helperOk: true, screens: [] }
    const old = Promise.withResolvers<typeof ready>()
    invoke.mockReset().mockResolvedValueOnce(pending).mockResolvedValueOnce(pending)
    if (scenario === 'fallo') invoke.mockResolvedValueOnce({ ...ready, helperOk: false })
    else if (scenario === 'otro foco') invoke.mockReturnValueOnce(old.promise).mockResolvedValueOnce(pending)
    else invoke.mockResolvedValueOnce({ ...ready, screenRecording: scenario === 'concesión' })
    const focus = () =>
      act(async () => {
        window.dispatchEvent(new Event('focus'))
      })
    try {
      await act(async () => root.render(<DoctorCard />))
      await focus()
      if (scenario === 'desmontaje') await act(async () => root.render(null))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10000)
      })
      const calls = ['doctor:run', 'doctor:run']
      if (scenario !== 'desmontaje') calls.push('computer:status')
      if (scenario === 'otro foco') {
        await focus()
        await act(async () => old.resolve(ready))
        calls.push('doctor:run')
      }
      expect(invoke.mock.calls.map(([channel]) => channel)).toEqual(calls)
      if (scenario === 'desmontaje') return
      expect(host.textContent).toContain('2 GB')
      expect(host.textContent).toContain(es[scenario === 'concesión' ? 'settings.doctor.overall.warn' : 'settings.doctor.overall.fail'])
      expect(host.textContent?.includes('Dar permisos')).toBe(scenario !== 'concesión')
    } finally {
      await act(async () => root.unmount())
      vi.useRealTimers()
    }
  }
)
