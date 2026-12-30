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
    // Verificamos el contenido exacto de 02e2df0c. La misma etiqueta se usó en otros ensayos locales.
    const tag = 'v1.19.0-lazunox.42'
    const base = 'https://github.com/onyxcode-cl/lazunox-motor/releases/download/' + tag + '/'
    const manifestSha256 = '3747d5668b00452ab3cee36631fbb8d61c0b729377c3df26347aaa71611c0d3e'
    if ('localCandidate' in raw || pin!.opencode.url === base + 'opencode-linux-x64.tar.gz') {
      if ('localCandidate' in raw) {
        const mac = raw.localCandidate?.platform === 'darwin-arm64'
        expect(raw.localCandidate).toStrictEqual({
          platform: mac ? 'darwin-arm64' : 'win32-x64',
          manifestSha256,
          binarySha256: mac
            ? '80faeec4b898536482a11de3441d1bf537ca9bc86d95c71602340fefeee9c1e7'
            : 'b018d8f6f7e7d00e7df188023e8d2130c6d6d4e904dfda65b8c5a040b5a6806c'
        })
      } else {
        const approval = JSON.parse(readFileSync(join(process.cwd(), 'scripts/fork-motor/motor-aprobado.json'), 'utf8'))
        expect(approval).toStrictEqual({ tag, releaseSha256: manifestSha256, commit: '02e2df0cb67afa29387de433283b787911387fb2' })
      }
      expect(raw.assets['darwin-arm64']).toStrictEqual({
        url: base + 'lazunox-motor-darwin-arm64.zip',
        size: 35548607,
        sha256: 'a573a68460edfe3fb2a7c7fe59243cd5838e2204609c81ee7fe8cf6a994f426a'
      })
      expect(raw.assets['win32-x64']).toStrictEqual({
        url: base + 'lazunox-motor-windows-x64.zip',
        size: 50871919,
        sha256: '94ae88e481abc68be3ff28f9e3821a861cf7ef3a6f06d1a446d9b87267dfbd13'
      })
      expect(pin!.opencode.sha256).toBe('92ca925691390cd5b3db55fda73ec12da7ebcf87feb88a0f39c39315fc96d5c3')
      expect(pin!.opencode.size).toBe(51024498)
      expect(pin!.opencode.url).toBe(base + 'opencode-linux-x64.tar.gz')
      return
    }
    // La rama estable anterior tampoco debe admitir una mezcla de archivos de .41 y .42.
    expect(raw.assets['darwin-arm64']).toMatchObject({ sha256: '531dc31ccae1057387f13ed507f7a70c205f378f1abd0787f61e1372645461e1' })
    expect(raw.assets['win32-x64']).toMatchObject({ sha256: 'b8936b3d6ce22ce20685e5ed3b909faea1a34fef14a45b3a1515e8c964974665' })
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
