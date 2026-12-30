import { describe, expect, it, vi } from 'vitest'
import { APP_ID } from '@shared/brand'
import type { ComputerStatus } from '@shared/ipc-tasks'
import { CHANNEL_ROLES, IPC_SCHEMAS } from '../ipc/schemas'
import { CELULAR_POLICY } from '../remote/policy'
import { repairMacPermissions } from './repair-perms'

const state = (changes: Partial<ComputerStatus> = {}): ComputerStatus => ({
  helperOk: true,
  accessibility: false,
  screenRecording: false,
  screens: [],
  ...changes
})
function fixture(changes: Partial<ComputerStatus> = {}) {
  return {
    active: vi.fn(() => true),
    accessibilityGranted: vi.fn(() => false),
    onAccessibilityReset: vi.fn(),
    screenDecision: vi.fn(() => 'denied'),
    confirm: vi.fn(async () => true),
    status: vi.fn(async () => state(changes)),
    run: vi.fn(async () => '')
  }
}

describe('reparación de permisos en el Mac', () => {
  it('canal sin argumentos y exclusivo de la ventana local principal', () => {
    const channel = 'computer:repairPermissions'
    expect(CELULAR_POLICY[channel]).toBe('X')
    expect(Object.values(CHANNEL_ROLES).some((allowed) => allowed.has(channel))).toBe(false)
    expect(() => IPC_SCHEMAS[channel]({ service: 'All', bundleId: 'otra.app', confirm: true })).toThrow()
  })
  it.each([
    [{}, 'both', ['Accessibility', 'ScreenCapture']],
    [{ accessibility: true }, 'screen', ['ScreenCapture']],
    [{ screenRecording: true }, 'accessibility', ['Accessibility']]
  ] as const)('con %j pide confirmación para %s y se limita a la app', async (s, scope, services) => {
    const d = fixture(s)
    expect(await repairMacPermissions(d)).toBe('reset')
    expect(d.confirm).toHaveBeenCalledExactlyOnceWith(scope)
    expect(d.run.mock.calls).toEqual(services.map((service) => ['/usr/bin/tccutil', ['reset', service, APP_ID], 5000]))
    expect(d.confirm.mock.invocationCallOrder[0]).toBeLessThan(d.run.mock.invocationCallOrder[0])
  })
  it.each([
    { helperOk: false },
    { location: 'volume' as const },
    { location: 'translocated' as const },
    { macRepairUnavailable: true as const },
    { macClient: { accessibility: true, screenRecording: false } },
    { accessibility: true, screenRecording: true }
  ])('no propone restablecer si hay acceso, duda o ubicación temporal %j', async (s) => {
    const d = fixture(s)
    await repairMacPermissions(d)
    expect(d.confirm).not.toHaveBeenCalled()
    expect(d.run).not.toHaveBeenCalled()
  })
  it.each(['granted', 'unknown', 'restricted'])('no modifica un permiso de pantalla %s', async (decision) => {
    const d = fixture()
    d.screenDecision.mockReturnValue(decision)
    expect(await repairMacPermissions(d)).toBe('unavailable')
    expect(d.confirm).not.toHaveBeenCalled()
    expect(d.run).not.toHaveBeenCalled()
  })
  it('no ejecuta nada si se cancela o se pierde el foco', async () => {
    const d = fixture()
    d.confirm.mockResolvedValueOnce(false)
    expect(await repairMacPermissions(d)).toBe('cancelled')
    d.active.mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValueOnce(false)
    expect(await repairMacPermissions(d)).toBe('unavailable')
    expect(d.run).not.toHaveBeenCalled()
  })
  it('respeta la concesión mientras se confirma y jamás amplía el alcance aprobado', async () => {
    const d = fixture({ accessibility: true })
    d.status.mockResolvedValueOnce(state({ screenRecording: true }))
    expect(await repairMacPermissions(d)).toBe('unavailable')
    expect(d.run).not.toHaveBeenCalled()
    const both = fixture({ accessibility: true })
    both.status.mockResolvedValueOnce(state())
    expect(await repairMacPermissions(both)).toBe('reset')
    expect(both.run).toHaveBeenCalledExactlyOnceWith('/usr/bin/tccutil', ['reset', 'ScreenCapture', APP_ID], 5000)
  })
  it.each([
    ['la app ya ve Pantalla, el ayudante todavía no', false, false, 'granted', true, 'unavailable', null],
    ['ambos ven Pantalla', false, true, 'granted', true, 'reset', 'Accessibility'],
    ['ambos ven Accesibilidad', true, false, 'denied', true, 'reset', 'ScreenCapture'],
    ['ambos ven los dos permisos', true, true, 'granted', true, 'ready', null],
    ['se perdió el foco aun con los dos permisos', true, true, 'granted', false, 'unavailable', null],
    ['se perdió el foco sin cambios', false, false, 'denied', false, 'unavailable', null]
  ] as const)('al confirmar los dos permisos, %s', async (_case, accessibility, screenRecording, decision, active, result, service) => {
    const d = fixture()
    d.confirm.mockImplementationOnce(async () => {
      d.status.mockResolvedValue(state({ accessibility, screenRecording }))
      d.accessibilityGranted.mockReturnValue(accessibility)
      d.screenDecision.mockReturnValue(decision)
      d.active.mockReturnValue(active)
      return true
    })
    expect(await repairMacPermissions(d)).toBe(result)
    expect(d.confirm).toHaveBeenCalledExactlyOnceWith('both')
    expect(d.run.mock.calls).toEqual(service ? [['/usr/bin/tccutil', ['reset', service, APP_ID], 5000]] : [])
    expect(d.onAccessibilityReset).toHaveBeenCalledTimes(service === 'Accessibility' ? 1 : 0)
  })
  it.each([
    ['Pantalla ya consta en ambos procesos', true, 'granted', true, 'reset'],
    ['solo la app reconoce Pantalla', false, 'granted', true, 'partial'],
    ['la ventana perdió el foco', false, 'denied', false, 'partial']
  ] as const)('después de restablecer Accesibilidad, %s', async (_case, screenRecording, decision, active, result) => {
    const d = fixture()
    d.run.mockImplementationOnce(async () => {
      d.status.mockResolvedValue(state({ screenRecording }))
      d.screenDecision.mockReturnValue(decision)
      d.active.mockReturnValue(active)
      return ''
    })
    expect(await repairMacPermissions(d)).toBe(result)
    expect(d.confirm).toHaveBeenCalledExactlyOnceWith('both')
    expect(d.run).toHaveBeenCalledExactlyOnceWith('/usr/bin/tccutil', ['reset', 'Accessibility', APP_ID], 5000)
    expect(d.onAccessibilityReset).toHaveBeenCalledTimes(1)
  })
  it('reconoce ambos permisos efectivos aunque el proceso principal conserve la lectura anterior', async () => {
    const d = fixture({ accessibility: true, screenRecording: true, macClient: { accessibility: true, screenRecording: false } })
    expect(await repairMacPermissions(d)).toBe('ready')
    expect(d.confirm).not.toHaveBeenCalled()
    expect(d.run).not.toHaveBeenCalled()
  })
  it('una lectura reciente de Accesibilidad ya concedida evita ofrecer un restablecimiento', async () => {
    const d = fixture()
    d.accessibilityGranted.mockReturnValue(true)
    expect(await repairMacPermissions(d)).toBe('unavailable')
    expect(d.confirm).not.toHaveBeenCalled()
    expect(d.run).not.toHaveBeenCalled()
  })
  it('no restablece cuando la última consulta a Accesibilidad falla', async () => {
    const d = fixture()
    d.accessibilityGranted.mockImplementation(() => {
      throw new Error('sin lectura')
    })
    expect(await repairMacPermissions(d)).toBe('failed')
    expect(d.run).not.toHaveBeenCalled()
    expect(d.onAccessibilityReset).not.toHaveBeenCalled()
  })
  it('informa los fallos parciales y no reintenta', async () => {
    const d = fixture()
    d.run.mockRejectedValueOnce(new Error())
    expect(await repairMacPermissions(d)).toBe('failed')
    expect(d.run).toHaveBeenCalledTimes(1)
    d.run.mockResolvedValueOnce('').mockRejectedValueOnce(new Error())
    expect(await repairMacPermissions(d)).toBe('partial')
    expect(d.run).toHaveBeenCalledTimes(3)
  })
})
