import { describe, expect, it, vi } from 'vitest'
import { WslInstaller, type WslInstallDeps, wslInstallMode } from './wsl-install'

function setup(overrides: Partial<WslInstallDeps> = {}) {
  let pending: string | null = null
  const d: WslInstallDeps = {
    platform: 'win32',
    available: true,
    policyDisabled: () => false,
    elevated: async () => false,
    status: vi.fn().mockResolvedValueOnce({ state: 'needsWsl' }).mockResolvedValue({ state: 'needsSetup' }),
    boot: () => 'boot-1',
    pendingBoot: () => pending,
    savePending: (b) => {
      pending = b
    },
    command: vi.fn(async () => 0),
    msi: vi.fn(async () => 0),
    ...overrides
  }
  return { d, installer: new WslInstaller(d) }
}

describe('WSL obligatorio en preparación', () => {
  it('falta WSL: instala; después permite que la preparación siga con la distro', async () => {
    const { d, installer } = setup()
    expect(await installer.install()).toEqual({ ok: true })
    expect(d.command).toHaveBeenCalledWith('install')
    expect(d.msi).not.toHaveBeenCalled()
  })
  it.each(['kernel', 'old-wsl'])('WSL2 antiguo (%s): actualiza', async (detail) => {
    const { d, installer } = setup({
      status: vi.fn().mockResolvedValueOnce({ state: 'needsWsl2', detail }).mockResolvedValue({ state: 'needsSetup' })
    })
    expect(await installer.install()).toEqual({ ok: true })
    expect(d.command).toHaveBeenCalledWith('update')
  })
  it('UAC rechazado o sin contraseña: 1223, sin volver a pedir UAC por MSI', async () => {
    const { d, installer } = setup({ command: vi.fn(async () => 1223) })
    expect(await installer.install()).toEqual({ ok: false, error: 'wsl-uac' })
    expect(d.msi).not.toHaveBeenCalled()
  })
  it('403 del comando: recurre al MSI y acepta UAC', async () => {
    const { d, installer } = setup({ command: vi.fn(async () => 403) })
    expect(await installer.install()).toEqual({ ok: true })
    expect(d.msi).toHaveBeenCalledOnce()
  })
  it.each([1223, 1603])('error del MSI (%s): mensaje propio, sin bucle de permisos', async (code) => {
    const { installer } = setup({ command: vi.fn(async () => 403), msi: vi.fn(async () => code) })
    expect(await installer.install()).toEqual({ ok: false, error: code === 1223 ? 'wsl-uac' : 'wsl-install' })
  })
  it('MSI corrupto: informa hash y no ejecuta el instalador', async () => {
    const { installer } = setup({
      command: vi.fn(async () => 403),
      msi: vi.fn(async () => {
        throw { code: 'hash' }
      })
    })
    expect(await installer.install()).toEqual({ ok: false, error: 'wsl-hash' })
  })
  it.each([3010, 1641])('reinicio (%s): no repite al reabrir; tras reiniciar sigue con la distro', async (code) => {
    const { d, installer } = setup({ command: vi.fn(async () => code) })
    expect(await installer.install()).toEqual({ ok: false, error: 'wsl-restart' })
    expect(await new WslInstaller(d).install()).toEqual({ ok: false, error: 'wsl-restart' })
    expect(d.command).toHaveBeenCalledOnce()
    d.boot = () => 'boot-2'
    d.status = vi.fn(async () => ({ state: 'needsSetup' }))
    expect(await new WslInstaller(d).install()).toEqual({ ok: true })
    expect(d.pendingBoot()).toBeNull()
    expect(d.command).toHaveBeenCalledOnce()
  })
  it.each([
    { state: 'needsVirtualization' },
    { state: 'policyDisabled' },
    { state: 'needsWsl', detail: 'org' },
    { state: 'needsWsl2', detail: 'org' },
    { state: 'unsupported' },
    { state: 'broken', detail: 'interop' }
  ])('no instala si el sistema o la organización lo impiden: %j', async (s) => {
    const { d, installer } = setup({ status: async () => s })
    expect(await installer.install()).toEqual({ ok: false, error: 'wsl-blocked' })
    expect(d.command).not.toHaveBeenCalled()
    expect(d.msi).not.toHaveBeenCalled()
    expect(wslInstallMode(s)).toBeNull()
  })
  it.each([true, null])('Lazunox elevado o elevación desconocida (%s): sigue bloqueado', async (elevated) => {
    const { d, installer } = setup({ elevated: async () => elevated })
    expect(await installer.install()).toEqual({ ok: false, error: 'wsl-elevated' })
    expect(d.command).not.toHaveBeenCalled()
  })
  it.each([{ platform: 'darwin' }, { available: false }, { policyDisabled: () => true }])(
    'sin plataforma, función o política: ninguna acción %j',
    async (o) => {
      const { d, installer } = setup(o)
      expect(await installer.install()).toEqual({ ok: false, error: 'wsl-blocked' })
      expect(d.status).not.toHaveBeenCalled()
      expect(d.command).not.toHaveBeenCalled()
    }
  )
  it('dos solicitudes comparten una sola instalación', async () => {
    const { d, installer } = setup()
    await Promise.all([installer.install(), installer.install()])
    expect(d.command).toHaveBeenCalledOnce()
  })
  it('un éxito del comando que no deja WSL listo no se da por bueno', async () => {
    const { installer } = setup({ status: async () => ({ state: 'needsWsl' }) })
    expect(await installer.install()).toEqual({ ok: false, error: 'wsl-install' })
  })
})

it('cuenta estándar: éxito nativo sin WSL disponible para la persona usa MSI por máquina', async () => {
  const { d, installer } = setup({
    status: vi
      .fn()
      .mockResolvedValueOnce({ state: 'needsWsl' })
      .mockResolvedValueOnce({ state: 'needsWsl' })
      .mockResolvedValue({ state: 'needsSetup' })
  })
  expect(await installer.install()).toEqual({ ok: true })
  expect(d.msi).toHaveBeenCalledOnce()
})

it('reinicio solicitado por el MSI después de un 403 también se persiste', async () => {
  const { d, installer } = setup({ command: vi.fn(async () => 403), msi: vi.fn(async () => 3010) })
  expect(await installer.install()).toEqual({ ok: false, error: 'wsl-restart' })
  expect(d.pendingBoot()).toBe('boot-1')
})
