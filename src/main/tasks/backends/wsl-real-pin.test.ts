import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseWslPin, wslRootfsUrl } from './wsl-pin'
import { parseSetupPin } from './wsl-setup'

/** El `pin.json` REAL del repo (raíz de confianza del paquete incluido de Tareas en Windows). */
const raw = JSON.parse(readFileSync(join(process.cwd(), 'resources', 'opencode-bin', 'pin.json'), 'utf8')) as {
  version: string
  assets: Record<string, unknown>
  localCandidate?: { platform: string }
  'wsl-rootfs': { url: string }
}

describe('resources/opencode-bin/pin.json (beta de Tareas en Windows, 2026-10-07)', () => {
  it('pasa parseSetupPin (imagen estricta + opencode linux-x64 de la misma versión)', () => {
    const pin = parseSetupPin(raw)
    expect(pin).not.toBeNull()
    expect(pin!.rootfs.version).toBe('2026.11.12')
    expect(pin!.rootfs.minVersion).toBe('2026.11.12')
    expect(pin!.rootfs.sha256).toBe('3af972f6074b8915bde473a6d5c615d37f6e4fb6aa5646219adce3ee3716a248')
    expect(pin!.rootfs.size).toBe(128236044)
    expect(pin!.rootfs.unpackedMax).toBeGreaterThanOrEqual(274501120)
    // Solo la candidata local B577. La etiqueta .42 por sí sola también identifica otros ensayos.
    if ('localCandidate' in raw) {
      const mac = raw.localCandidate?.platform === 'darwin-arm64'
      expect(raw.localCandidate).toStrictEqual({
        platform: mac ? 'darwin-arm64' : 'win32-x64',
        manifestSha256: '4b98ff58e12b19b1be877a8b6b399cc0e9c5819eb193d47cd2b48136eca2240b',
        binarySha256: mac
          ? '7f962797aa2a2f307c3f3e0d506a2f5bb797995b9e7036fb6566125af405db0e'
          : '16776748541a90fbafb7bc56603f3d9717932b140afb9201a4283c8fa3c2f16f'
      })
      const base = 'https://github.com/onyxcode-cl/lazunox-motor/releases/download/v1.19.0-lazunox.42/'
      expect(raw.assets['darwin-arm64']).toStrictEqual({
        url: base + 'lazunox-motor-darwin-arm64.zip',
        size: 35545736,
        sha256: '27528fa512ca79023f7e910286c30072f545df8e68d008537689a7eb79cd6248'
      })
      expect(raw.assets['win32-x64']).toStrictEqual({
        url: base + 'lazunox-motor-windows-x64.zip',
        size: 50870318,
        sha256: '30f21e68e944d7af2fbb5f6cdfffffcd79850d9cdda42398dd5f742b4458da28'
      })
      expect(pin!.opencode.sha256).toBe('62054a7d35cff107238a3b772a4c55cd688b62f1fd747bbc556aa35544795d49')
      expect(pin!.opencode.size).toBe(51023521)
      expect(pin!.opencode.url).toBe(base + 'opencode-linux-x64.tar.gz')
      return
    }
    expect(pin!.opencode.sha256).toBe('4a7eb77a429087447ea581b51aea5d751abf0ae9918efc4bf611272bf206179f')
    expect(pin!.opencode.size).toBe(50655730)
    expect(pin!.opencode.url).toBe(
      'https://github.com/onyxcode-cl/lazunox-motor/releases/download/v1.19.0-lazunox.41/opencode-linux-x64.tar.gz'
    )
  })
  it('la url de la imagen es EXACTAMENTE la de wslRootfsUrl (no publicada: el parser no se relajó)', () => {
    expect(raw['wsl-rootfs'].url).toBe(wslRootfsUrl('2026.11.12'))
    expect(wslRootfsUrl('2026.11.12')).toContain('/lazunox-wsl/releases/download/rootfs-2026.11.12/')
    expect(parseWslPin({ ...raw['wsl-rootfs'], url: 'https://example.com/x.tar.gz' })).toBeNull()
  })
  it('conserva los assets de darwin-arm64 y win32-x64', () => {
    expect(Object.keys(raw.assets).sort()).toEqual(['darwin-arm64', 'linux-x64', 'win32-x64'])
    expect(raw.version).toBe('1.19.0')
  })
})
