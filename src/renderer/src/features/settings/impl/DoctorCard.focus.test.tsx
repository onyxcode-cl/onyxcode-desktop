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
