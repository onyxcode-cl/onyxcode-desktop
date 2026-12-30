import { beforeEach, describe, expect, it, vi } from 'vitest'
import { APP_ID } from '@shared/brand'
import { macOnly } from '../../test/platform'
import { ComputerService } from './service'

const mac = vi.hoisted(() => ({
  reset: vi.fn(async () => ''),
  accessibility: vi.fn((_prompt: boolean) => false),
  open: vi.fn(async () => undefined)
}))

vi.mock('electron', () => ({
  app: { isPackaged: true },
  desktopCapturer: { getSources: vi.fn(async () => []) },
  shell: { openExternal: mac.open },
  systemPreferences: { isTrustedAccessibilityClient: mac.accessibility, getMediaAccessStatus: () => 'denied' }
}))
vi.mock('./adhoc', () => ({ bundleOf: () => '/Applications/Lazunox.app', isAdhocSigned: async () => false }))
vi.mock('../util/exec', () => ({ runHelper: mac.reset }))

describe.skipIf(!macOnly)('Accesibilidad después de reparar los permisos durante la misma sesión', () => {
  const active = () => true
  const confirm = async () => true
  const pending = { accessibility: false, screenRecording: true, helperOk: true, screens: [] }
  const prompts = () => mac.accessibility.mock.calls.filter(([requested]) => requested).length

  beforeEach(() => {
    mac.reset.mockReset()
    mac.accessibility.mockReset()
    mac.open.mockReset()
  })

  it.each(['reset', 'partial'])('reanuda el aviso solo en la próxima acción explícita tras %s', async (result) => {
    const service = new ComputerService()
    const status = vi.spyOn(service, 'status').mockResolvedValue({ ...pending, screenRecording: result === 'reset' })
    if (result === 'partial') mac.reset.mockResolvedValueOnce('').mockRejectedValueOnce(new Error('pantalla'))
    await service.requestPermissions()
    expect(await service.repairPermissions(active, confirm)).toBe(result)
    expect(mac.reset).toHaveBeenNthCalledWith(1, '/usr/bin/tccutil', ['reset', 'Accessibility', APP_ID], 5000)
    expect(prompts()).toBe(1)
    status.mockResolvedValue(pending)
    await Promise.all([service.requestPermissions(), service.requestPermissions()])
    expect(prompts()).toBe(2)
    expect(mac.open).not.toHaveBeenCalled()
    await service.requestPermissions()
    expect(prompts()).toBe(2)
    expect(mac.open).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Privacy_Accessibility'))
  })

  it.each(['cancelled', 'failed', 'screen'])('no repite el aviso si no se restableció Accesibilidad (%s)', async (which) => {
    const service = new ComputerService()
    const status = vi.spyOn(service, 'status').mockResolvedValue(pending)
    await service.requestPermissions()
    if (which === 'failed') mac.reset.mockRejectedValueOnce(new Error('falló'))
    if (which === 'screen') status.mockResolvedValue({ ...pending, accessibility: true, screenRecording: false })
    expect(await service.repairPermissions(active, async () => which !== 'cancelled')).toBe(which === 'screen' ? 'reset' : which)
    if (which === 'screen') expect(mac.reset).toHaveBeenCalledExactlyOnceWith('/usr/bin/tccutil', ['reset', 'ScreenCapture', APP_ID], 5000)
    status.mockResolvedValue(pending)
    await service.requestPermissions()
    expect(prompts()).toBe(1)
    expect(mac.open).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Privacy_Accessibility'))
  })

  it('no restablece el acceso concedido mientras el estado del ayudante seguía pendiente', async () => {
    const service = new ComputerService()
    vi.spyOn(service, 'status').mockResolvedValue(pending)
    const approved = async () => {
      mac.accessibility.mockReturnValue(true)
      return true
    }
    expect(await service.repairPermissions(active, approved)).toBe('unavailable')
    expect(mac.reset).not.toHaveBeenCalled()
    expect(prompts()).toBe(0)
  })
})
