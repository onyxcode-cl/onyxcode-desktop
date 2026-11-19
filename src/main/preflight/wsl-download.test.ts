import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import pin from '../../../resources/wsl-installer/pin.json'
import { downloadWslMsi } from './wsl-download'
import { elevationScript, encodedPowerShell, wslCommandScript, wslMsiScript } from './wsl-powershell'

it.each(['x64', 'arm64'] as const)('pin oficial %s: versión, URL y SHA completos', (arch) => {
  expect(pin.assets[arch].url).toBe(`https://github.com/microsoft/WSL/releases/download/2.6.3/wsl.${pin.version}.${arch}.msi`)
  expect(pin.assets[arch].sha256).toMatch(/^[a-f0-9]{64}$/)
})
it.each([true, false])('descarga por la app y SHA correcto=%s antes de ejecutar', async (valid) => {
  const dir = await mkdtemp(join(tmpdir(), 'v32-wsl-'))
  const dest = join(dir, 'wsl.msi')
  const bytes = Buffer.from('MSI de prueba, nunca ejecutable')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const fetcher = vi.fn(async () => new Response(valid ? bytes : Buffer.from('alterado')))
  const elevated = vi.fn()
  try {
    const download = downloadWslMsi(fetcher, { url: pin.assets.x64.url, sha256 }, dest)
    if (valid) {
      await download
      elevated()
      expect(await readFile(dest)).toEqual(bytes)
      expect(elevated).toHaveBeenCalledOnce()
    } else {
      await expect(download).rejects.toMatchObject({ code: 'hash' })
      await expect(readFile(dest)).rejects.toThrow()
      expect(elevated).not.toHaveBeenCalled()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
it('descarga HTTP403: no queda un MSI utilizable', async () => {
  await expect(downloadWslMsi(async () => new Response(null, { status: 403 }), pin.assets.x64, '/unused')).rejects.toThrow()
})
it('UAC eleva solo el hijo con script fijo y propaga el código 1223', () => {
  const script = elevationScript('C:\\Windows\\powershell.exe', 'exit 3010')
  expect(script).toContain('-Verb RunAs -Wait -PassThru')
  expect(script).toContain('exit 1223')
  expect(script).toContain(encodedPowerShell('exit 3010'))
})
it('comandos fijos sin distro ajena; detecta reinicio en ambas lenguas', () => {
  expect(wslCommandScript('C:\\Windows\\System32', 'install')).toContain('--install --no-distribution')
  expect(wslCommandScript('C:\\Windows\\System32', 'update')).toContain('--update')
  expect(wslCommandScript('C:\\Windows\\System32', 'update')).toContain('reboot|restart|reinici')
})
it('MSI elevado: copia protegida, SHA revalidado, VMP sin reinicio automático y UI de avance', () => {
  const script = wslMsiScript('C:\\Windows\\System32', "C:\\a b\\O'Neil\\wsl.msi", pin.assets.x64.sha256)
  expect(script).toContain("O''Neil")
  expect(script).toContain('SetAccessRuleProtection($true,$false)')
  expect(script.indexOf('Get-FileHash')).toBeLessThan(script.indexOf('msiexec.exe'))
  expect(script).toContain('VirtualMachinePlatform -All -NoRestart')
  expect(script).toContain("'/passive','/norestart'")
  expect(script).toContain('exit 3010')
})
