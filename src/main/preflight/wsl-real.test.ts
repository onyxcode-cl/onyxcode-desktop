import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  dir: '',
  boot: '638990000000000000',
  code: 3010,
  calls: [] as Array<{ file: string; args: string[] }>,
  elevated: false as boolean | null
}))
vi.mock('electron', () => ({ app: { getPath: () => fake.dir }, net: { fetch: vi.fn() } }))
vi.mock('../tasks/win-elevation', () => ({ detectElevated: async () => fake.elevated }))
vi.mock('node:fs', async (original) => ({ ...(await original<typeof import('node:fs')>()), existsSync: () => true }))
vi.mock('node:child_process', () => ({
  execFile: (file: string, args: string[], _options: unknown, callback: (error: unknown, stdout?: string) => void) => {
    fake.calls.push({ file, args })
    if (args.includes('-Command')) callback(null, fake.boot)
    else callback(args.includes('-EncodedCommand') && fake.code !== 0 ? { code: fake.code } : null, '')
  }
}))

beforeEach(() => {
  vi.resetModules()
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  fake.dir = mkdtempSync(join(tmpdir(), 'v32-real-wsl-'))
  fake.boot = '638990000000000000'
  fake.code = 3010
  fake.elevated = false
  fake.calls.length = 0
})
afterEach(() => {
  rmSync(fake.dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})
const options = (state = 'needsWsl') => ({ available: true, policyDisabled: () => false, status: async () => ({ state }) })

it('persiste reinicio, reabre sin repetir UAC y reanuda distro tras un arranque distinto', async () => {
  const first = await import('./wsl-real')
  expect(await first.createWslInstaller(options()).install()).toEqual({ ok: false, error: 'wsl-restart' })
  expect(JSON.parse(readFileSync(join(fake.dir, 'wsl-restart.json'), 'utf8'))).toBe(fake.boot)
  expect(await first.pendingWslRestart()).toBe(true)
  expect(await first.createWslInstaller(options()).install()).toEqual({ ok: false, error: 'wsl-restart' })
  expect(fake.calls.filter((c) => c.args.includes('-EncodedCommand'))).toHaveLength(1)
  fake.boot = '638991000000000000'
  vi.resetModules()
  const reopened = await import('./wsl-real')
  expect(await reopened.pendingWslRestart()).toBe(false)
  expect(await reopened.createWslInstaller(options('needsSetup')).install()).toEqual({ ok: true })
  expect(fake.calls.filter((c) => c.args.includes('-EncodedCommand'))).toHaveLength(1)
})
it('el botón reinicia solo con marcador pendiente y usa shutdown /r /t 0 sin elevar la app', async () => {
  const real = await import('./wsl-real')
  expect(await real.restartForWsl()).toEqual({ ok: false })
  await real.createWslInstaller(options()).install()
  expect(await real.restartForWsl()).toEqual({ ok: true })
  expect(fake.calls.at(-1)?.file).toMatch(/shutdown\.exe$/)
  expect(fake.calls.at(-1)?.args).toEqual(['/r', '/t', '0'])
})
it('elevación desconocida sigue bloqueando antes de invocar PowerShell', async () => {
  fake.elevated = null
  const real = await import('./wsl-real')
  expect(await real.createWslInstaller(options()).install()).toEqual({ ok: false, error: 'wsl-elevated' })
  expect(fake.calls).toEqual([])
})
it('macOS nunca ejecuta ni consulta el requisito de Windows', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  const real = await import('./wsl-real')
  expect(await real.createWslInstaller(options()).install()).toEqual({ ok: false, error: 'wsl-blocked' })
  expect(await real.restartForWsl()).toEqual({ ok: false })
  expect(fake.calls).toEqual([])
})

it('403 nativo y MSI alterado: la integración rechaza la huella antes de una segunda elevación', async () => {
  fake.code = 403
  const { net } = await import('electron')
  vi.mocked(net.fetch).mockResolvedValueOnce(new Response(Buffer.from('MSI alterado')))
  const real = await import('./wsl-real')
  expect(await real.createWslInstaller(options()).install()).toEqual({ ok: false, error: 'wsl-hash' })
  expect(fake.calls.filter((c) => c.args.includes('-EncodedCommand'))).toHaveLength(1)
})
