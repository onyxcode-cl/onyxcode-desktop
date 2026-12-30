import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  adhoc: true as boolean | Promise<boolean>,
  bundle: vi.fn((): string | null => '/Applications/Lazunox.app'),
  run: vi.fn()
}))
vi.mock('node:os', async (orig) => ({ ...(await orig<typeof import('node:os')>()), homedir: () => '/Users/fixture' }))
vi.mock('../util/exec', () => ({ runHelper: h.run }))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getAppPath: () => '/tmp', isPackaged: true },
  globalShortcut: { register: () => true, unregister: () => undefined },
  powerMonitor: { on: () => undefined },
  shell: { openExternal: async () => undefined },
  systemPreferences: { isTrustedAccessibilityClient: () => false, getMediaAccessStatus: () => 'denied' }
}))
vi.mock('./adhoc', () => ({ bundleOf: h.bundle, isAdhocSigned: async () => h.adhoc }))

import { t } from '@shared/i18n'
import { ComputerService } from './service'

describe('ComputerService.status con la app empaquetada', () => {
  it.skipIf(process.platform !== 'darwin').each([
    ['/Applications/Lazunox.app', true],
    ['/Users/fixture/Applications/Lazunox.app', true],
    ['/Users/fixture/Downloads/Lazunox.app', false],
    ['/Applications/Pruebas/Lazunox.app', false],
    ['/Applications/Lazunox 2.app', false],
    [null, false]
  ] as const)('anuncia y aplica la misma restricción de reparación sin revelar la ruta (%s)', async (bundle, eligible) => {
    const svc = new ComputerService()
    vi.spyOn(svc, 'helperPath').mockReturnValue('/fake/cu-helper')
    const cancel = vi.fn(async () => false)
    h.bundle.mockReturnValue(bundle)
    h.run.mockResolvedValue('{"accessibility":false,"screenRecording":false}')
    try {
      const status = await svc.status({ includeScreens: false })
      expect(status.helperOk).toBe(true)
      expect(status.macRepairUnavailable).toBe(eligible ? undefined : true)
      if (bundle) expect(JSON.stringify(status)).not.toContain(bundle)
      expect(await svc.repairPermissions(() => true, cancel)).toBe(eligible ? 'cancelled' : 'unavailable')
      expect(cancel).toHaveBeenCalledTimes(eligible ? 1 : 0)
    } finally {
      h.bundle.mockReset()
      h.run.mockReset()
    }
  })

  it.skipIf(process.platform !== 'darwin')('muestra el estado del proceso que actúa y conserva las diferencias con la app', async () => {
    const svc = new ComputerService()
    vi.spyOn(svc, 'helperPath').mockReturnValue('/fake/cu-helper')
    h.run.mockResolvedValueOnce(JSON.stringify({ accessibility: true, screenRecording: false })).mockResolvedValueOnce('[]')
    expect(await svc.status()).toMatchObject({
      helperOk: true,
      accessibility: true,
      screenRecording: false,
      macClient: { accessibility: false, screenRecording: false }
    })
    h.run.mockResolvedValueOnce(JSON.stringify({ accessibility: true, screenRecording: true })).mockRejectedValueOnce(new Error('screens'))
    expect(await svc.status()).toMatchObject({ helperOk: true, accessibility: true, screenRecording: true, screens: [] })
    h.run.mockResolvedValueOnce('{"accessibility":"false","screenRecording":"true"}')
    expect(await svc.status()).toMatchObject({ helperOk: false, accessibility: false, screenRecording: false })
  })
  it.skipIf(process.platform !== 'darwin')('marca adhoc cuando la firma es ad-hoc (sin ayudante también)', async () => {
    const svc = new ComputerService()
    vi.spyOn(svc, 'helperPath').mockReturnValue(null)
    h.adhoc = true
    expect(await svc.status()).toMatchObject({ helperOk: false, accessibility: false, adhoc: true })
    h.adhoc = false
    expect((await svc.status()).adhoc).toBeUndefined()
  })
  it.skipIf(process.platform !== 'darwin')('una firma lenta no retiene la consulta y su diagnóstico se aprovecha después', async () => {
    vi.useFakeTimers()
    try {
      const svc = new ComputerService()
      vi.spyOn(svc, 'helperPath').mockReturnValue(null)
      h.adhoc = new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 800))
      const pending = svc.status()
      await vi.advanceTimersByTimeAsync(400)
      expect((await pending).adhoc).toBeUndefined()
      await vi.advanceTimersByTimeAsync(400)
      expect((await svc.status()).adhoc).toBe(true)
    } finally {
      h.adhoc = true
      vi.useRealTimers()
    }
  })
  it.skipIf(process.platform !== 'darwin')(
    'no aconseja reinstalar por una lectura fallida ni pedir de nuevo un permiso concedido a la app',
    async () => {
      const svc = new ComputerService()
      vi.spyOn(svc, 'helperPath').mockReturnValue('/fake/cu-helper')
      vi.spyOn(svc, 'mcpScriptPath').mockReturnValue('/fake/computer-mcp.js')
      const permissions = { accessibility: false, screenRecording: true, screens: [] }
      const status = vi.spyOn(svc, 'status').mockResolvedValue({ ...permissions, helperOk: false })
      expect(await svc.info()).toMatchObject({ available: false, reason: t('settings.doctor.item.controlHelper.fail') })
      status.mockResolvedValue({ ...permissions, helperOk: true, macClient: { accessibility: true, screenRecording: true } })
      expect((await svc.info()).reason).toBe(t('tasksComputer.perms.unverified'))
    }
  )
})
