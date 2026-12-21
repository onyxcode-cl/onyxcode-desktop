import { expect, it, vi } from 'vitest'
import type { PreflightReport } from '@shared/preflight'
import { runResponsivePreflight } from './service'
import { configurePreflight, lastPreflightReport, runPreflight } from './real'

vi.mock('electron', () => ({ app: { getVersion: () => 'test' } }))
vi.mock('../diagnostics/problem-log', () => ({ recordProblem: vi.fn() }))
vi.mock('../e2e-headless', () => ({ E2E_HEADLESS: false }))
vi.mock('../office/craft/service', () => ({}))
vi.mock('../runtimes/service', () => ({}))
vi.mock('../opencode/binary', () => ({}))
vi.mock('../opencode/server', () => ({}))
vi.mock('./service', () => ({ runResponsivePreflight: vi.fn() }))

const fixture = (ok: boolean): PreflightReport => ({
  platform: 'darwin',
  at: 23,
  appVersion: 'test',
  freeBytes: null,
  components: [{ id: 'perms', ok, essential: false, installable: false, ...(ok ? {} : { reason: 'unknown' }) }]
})

it('la revisión inicial del Mac lee permisos sin enumerar monitores y las otras plataformas omiten esa consulta', async () => {
  const status = vi.fn(async () => ({ helperOk: true, accessibility: true, screenRecording: true, screens: [] }))
  configurePreflight({ computer: { status, helperPath: () => 'test' } })
  try {
    vi.mocked(runResponsivePreflight).mockImplementationOnce(async (deps) => {
      await deps.mac?.status()
      return fixture(true)
    })
    await runPreflight()
    if (process.platform === 'darwin') expect(status).toHaveBeenCalledWith({ includeScreens: false })
    else expect(status).not.toHaveBeenCalled()
  } finally {
    configurePreflight({})
  }
})

it('una revisión antigua y sus avisos tardíos no pisan la nueva al volver de Ajustes', async () => {
  const ok = fixture(true)
  const unavailable = fixture(false)
  const send = vi.fn()
  let finish!: (r: PreflightReport) => void
  let late!: (r: PreflightReport) => void
  vi.mocked(runResponsivePreflight)
    .mockImplementationOnce((_deps, update) => {
      late = update
      return new Promise((resolve) => {
        finish = resolve
      })
    })
    .mockResolvedValueOnce(ok)
  const earlier = runPreflight(send)
  expect(await runPreflight(send)).toBe(ok)
  finish(unavailable)
  await earlier
  late(unavailable)
  expect(lastPreflightReport()).toBe(ok)
  expect(send).not.toHaveBeenCalled()
})

it('acepta el aviso diferido de la revisión vigente', async () => {
  const ok = fixture(true)
  const unavailable = fixture(false)
  const send = vi.fn()
  let late!: (r: PreflightReport) => void
  vi.mocked(runResponsivePreflight).mockImplementationOnce(async (_deps, update) => {
    late = update
    return unavailable
  })
  expect(await runPreflight(send)).toBe(unavailable)
  expect(lastPreflightReport()).toBe(unavailable)
  late(ok)
  expect(lastPreflightReport()).toBe(ok)
  expect(send).toHaveBeenCalledWith(ok)
})
