import type { MacPermissionState } from '@shared/mac-permissions'
import { describe, expect, it, vi } from 'vitest'
import { macOnly } from '../../test/platform'
import { requestMacPermissions, type RequestPermsDeps } from './request-perms'
import { ComputerService } from './service'

const none = { accessibility: false, screenRecording: false }
const onlyAX = { accessibility: true, screenRecording: false }
const onlyScreen = { accessibility: false, screenRecording: true }
const both = { accessibility: true, screenRecording: true }

function deps(status: MacPermissionState) {
  return {
    status: vi.fn(async () => status),
    mainGranted: vi.fn((_permission: 'accessibility' | 'screenRecording') => false),
    prompt: vi.fn(async () => undefined),
    openPane: vi.fn(async () => undefined)
  } satisfies RequestPermsDeps
}

describe('requestMacPermissions', () => {
  it('un fallo del ayudante no dispara avisos del sistema', async () => {
    const d = deps(none)
    const unknown = { ...none, helperOk: false }
    d.status.mockResolvedValueOnce(unknown)
    await requestMacPermissions(d)
    expect(d.prompt).not.toHaveBeenCalled()
    expect(d.openPane).not.toHaveBeenCalled()
  })
  it('con ambos permisos efectivos no solicita nada aunque Electron diga que faltan', async () => {
    const d = deps(both)
    await requestMacPermissions(d)
    expect(d.mainGranted).not.toHaveBeenCalled()
    expect(d.prompt).not.toHaveBeenCalled()
    expect(d.openPane).not.toHaveBeenCalled()
  })
  it.each([
    [none, 'accessibility'],
    [onlyScreen, 'accessibility'],
    [onlyAX, 'screenRecording']
  ])('estado efectivo %j, solo solicita y abre %s', async (status, permission) => {
    const d = deps(status)
    await requestMacPermissions(d)
    expect(d.mainGranted.mock.calls).toEqual([[permission], [permission]])
    expect(d.prompt).toHaveBeenCalledExactlyOnceWith(permission)
    expect(d.openPane).toHaveBeenCalledExactlyOnceWith(permission)
  })
  it.each([
    [onlyScreen, 'accessibility'],
    [onlyAX, 'screenRecording']
  ])('el ayudante informa %j pero Electron ya tiene %s, no repite el aviso ni abre Ajustes', async (status, permission) => {
    const d = deps(status)
    d.mainGranted.mockReturnValue(true)
    await requestMacPermissions(d)
    expect(d.prompt).not.toHaveBeenCalled()
    expect(d.mainGranted).toHaveBeenCalledWith(permission)
    expect(d.openPane).not.toHaveBeenCalled()
  })
  it.each([
    [none, onlyAX, 'accessibility'],
    [onlyAX, both, 'screenRecording']
  ])('si cambia de %j a %j al conceder %s, no abre Ajustes ni pide otro permiso', async (before, after, permission) => {
    const d = deps(after)
    d.status.mockResolvedValueOnce(before)
    await requestMacPermissions(d)
    expect(d.prompt).toHaveBeenCalledExactlyOnceWith(permission)
    expect(d.openPane).not.toHaveBeenCalled()
  })
  it('si ambos necesitan Pantalla y solo el ayudante necesita Accesibilidad, solicita Pantalla', async () => {
    const d = deps({ ...none, macClient: onlyAX })
    await requestMacPermissions(d)
    expect(d.prompt).toHaveBeenCalledExactlyOnceWith('screenRecording')
  })
  it('no abre Ajustes tras un fallo de lectura o si la app reconoció el permiso antes que el ayudante', async () => {
    for (const after of [
      { ...none, helperOk: false },
      { ...none, macClient: onlyAX }
    ]) {
      const d = deps(none)
      d.status.mockResolvedValueOnce(none).mockResolvedValueOnce(after)
      await requestMacPermissions(d)
      expect(d.prompt).toHaveBeenCalledTimes(1)
      expect(d.openPane).not.toHaveBeenCalled()
    }
  })
  it.each(['volume', 'translocated'] as const)('no pide acceso a una copia temporal (%s)', async (location) => {
    const d = deps({ ...none, location })
    await requestMacPermissions(d)
    expect(d.prompt).not.toHaveBeenCalled()
    expect(d.openPane).not.toHaveBeenCalled()
  })
  it('si el aviso de Pantalla falla, abre el panel sin un segundo intento', async () => {
    const d = deps(onlyAX)
    d.prompt.mockRejectedValueOnce(new Error('sin acceso'))
    await requestMacPermissions(d)
    expect(d.prompt).toHaveBeenCalledExactlyOnceWith('screenRecording')
    expect(d.openPane).toHaveBeenCalledExactlyOnceWith('screenRecording')
  })
})

const mac = vi.hoisted(() => ({
  accessibility: vi.fn(() => false),
  sources: vi.fn(async () => []),
  open: vi.fn(async () => undefined)
}))
vi.mock('electron', () => ({
  app: { isPackaged: false },
  desktopCapturer: { getSources: mac.sources },
  shell: { openExternal: mac.open },
  systemPreferences: { isTrustedAccessibilityClient: mac.accessibility, getMediaAccessStatus: () => 'denied' }
}))

// El servicio usa TCC solo en macOS. Se simulan tanto Electron como el estado del ayudante.
describe.skipIf(!macOnly)('ComputerService.requestPermissions', () => {
  it('comparte la consulta y el aviso sin miniaturas, y libera la petición si falla Ajustes', async () => {
    const service = new ComputerService()
    vi.spyOn(service, 'helperPath').mockReturnValue(null)
    const status = vi.spyOn(service, 'status').mockResolvedValue({ ...onlyAX, helperOk: true, screens: [] })
    mac.open.mockRejectedValueOnce(new Error('no se pudo abrir'))
    const attempts = await Promise.allSettled([service.requestPermissions(), service.requestPermissions()])
    expect(attempts.map((r) => r.status)).toEqual(['rejected', 'rejected'])
    expect(status).toHaveBeenCalledTimes(2)
    expect(mac.sources).toHaveBeenCalledExactlyOnceWith({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
    expect(mac.open).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Privacy_ScreenCapture'))
    expect(mac.accessibility).not.toHaveBeenCalled()

    status.mockResolvedValue({ ...none, helperOk: true, screens: [] })
    await service.requestPermissions()
    expect(mac.accessibility.mock.calls).toEqual([[false], [true]])
    expect(mac.open).toHaveBeenCalledTimes(1)
    await service.requestPermissions()
    expect(mac.accessibility.mock.calls).toEqual([[false], [true], [false], [false]])
    expect(mac.open).toHaveBeenLastCalledWith(expect.stringContaining('Privacy_Accessibility'))
    expect(mac.sources).toHaveBeenCalledTimes(1)
  })
  it('dar Accesibilidad en el aviso asíncrono impide abrir Ajustes en la siguiente comprobación', async () => {
    mac.accessibility.mockClear()
    mac.open.mockClear()
    const service = new ComputerService()
    vi.spyOn(service, 'status')
      .mockResolvedValueOnce({ ...onlyScreen, helperOk: true, screens: [] })
      .mockResolvedValue({ ...both, helperOk: true, screens: [] })
    await service.requestPermissions()
    await service.requestPermissions()
    expect(mac.accessibility.mock.calls).toEqual([[false], [true]])
    expect(mac.open).not.toHaveBeenCalled()
  })
})
