/**
 * Versión que se va a publicar: coherencia entre paquete, lock y notas, y qué puede instalar cada versión.
 * El aviso de versión (canal estable y beta) se prueba en src/main/update/checker.test.ts. Sin red.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compareSemver, isNewerRelease, parseSemver } from '@shared/update-check'
import { parseManifest, UPDATE_PLATFORMS, validateManifest, type ManifestCheck, type UpdatePlatformId } from '@shared/update-install'
// @ts-expect-error módulo .mjs sin tipos (script del repositorio)
import { extractNotes } from '../../scripts/release-notes.mjs'

const root = resolve(__dirname, '..', '..')
const read = (f: string): string => readFileSync(join(root, f), 'utf8')
const RC = '2.0.0-rc.1'

describe('versión del paquete', () => {
  const { version } = JSON.parse(read('package.json')) as { version: string }

  it('paquete y lock dicen lo mismo y es una versión válida', () => {
    const lock = JSON.parse(read('package-lock.json')) as { version: string; packages: Record<string, { version: string }> }
    expect(parseSemver(version)).not.toBeNull()
    expect([lock.version, lock.packages[''].version]).toEqual([version, version])
  })

  it('CHANGELOG.md empieza por sus notas; una candidata dice que lo es', () => {
    expect(/^## \[([^\]]+)\] - \d{4}-\d{2}-\d{2}$/m.exec(read('CHANGELOG.md'))?.[1]).toBe(version)
    const notes = extractNotes(read('CHANGELOG.md'), version) as string
    expect(notes.length).toBeGreaterThan(100)
    if (parseSemver(version)!.pre) expect(notes).toMatch(/versión de prueba/i)
  })
})

describe('qué instala cada versión', () => {
  const install = (from: string, to: string, platform: UpdatePlatformId): ManifestCheck => {
    const m = parseManifest(
      {
        schema: 1,
        appId: 'cl.bentec.lazunox',
        version: to,
        tag: `v${to}`,
        platform,
        keyId: 'k',
        zip: { name: UPDATE_PLATFORMS[platform].zipName(to), size: 1, sha256: 'a'.repeat(64) },
        publishedAt: '2026-12-27T00:00:00.000Z'
      },
      platform
    )
    expect(m).not.toBeNull()
    return validateManifest(m!, { appId: 'cl.bentec.lazunox', current: from, tag: `v${to}`, keyId: 'k' })
  }

  it.each(['darwin-arm64', 'win32-x64'] as const)('%s: 1.9.2 no instala la candidata, y ambas instalan la 2.0.0', (platform) => {
    expect(install('1.9.2', RC, platform)).toMatchObject({ ok: false, code: 'downgrade' })
    expect(install('1.9.2', '2.0.0', platform)).toEqual({ ok: true })
    expect(install(RC, '2.0.0', platform)).toEqual({ ok: true })
    expect(install(RC, '1.9.2', platform)).toMatchObject({ ok: false, code: 'downgrade' })
  })

  // Límite conocido (docs/RELEASE.md §7): otra candidata se instala a mano, porque el actualizador no acepta su ZIP.
  it.each(['darwin-arm64', 'win32-x64'] as const)('%s: de una candidata a la siguiente no hay instalación automática', (platform) => {
    expect(install(RC, '2.0.0-rc.2', platform)).toMatchObject({ ok: false, code: 'manifest' })
  })

  it('orden: 1.9.2 < rc.1 < rc.2 < rc.10 < 2.0.0', () => {
    const v = ['1.9.2', RC, '2.0.0-rc.2', '2.0.0-rc.10', '2.0.0'].map((x) => parseSemver(x)!)
    for (let i = 1; i < v.length; i++) expect(compareSemver(v[i - 1], v[i])).toBe(-1)
    expect(isNewerRelease({ tag: `v${RC}`, prerelease: false, draft: false }, '1.9.2')).toBe(false)
  })
})
