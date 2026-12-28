// Qué motor usa la app EMPAQUETADA cuando hay otro instalado que declara la misma versión: se comprueba por ruta y por contenido, que es
// lo único que los distingue. Recorre los canales reales (`app:opencodeInfo`, `app:useBundledEngine`) y la resolución real.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpencodeInfo, OpencodeSource, UseBundledEngineResult } from '@shared/types'
import type { ResolvedOpencode } from './binary'
import { isWin } from '../../test/platform'

const T = vi.hoisted(() => ({
  packaged: true,
  dir: '',
  settings: { opencodeBin: '', preferBundledEngine: false },
  handlers: {} as Record<string, (req?: unknown) => unknown>
}))
vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return T.packaged
    },
    getPath: () => join(T.dir, 'datos'),
    getAppPath: () => T.dir
  },
  clipboard: {},
  dialog: {},
  shell: {}
}))
vi.mock('../store', () => ({ settingsStore: { get: () => T.settings, set: (p: object) => Object.assign(T.settings, p) } }))
vi.mock('../ipc/handle', () => ({
  handle: (_ipc: unknown, channel: string, fn: (req?: unknown) => unknown) => {
    T.handlers[channel] = fn
  }
}))
vi.mock('../ipc/sender-window', () => ({ windowOfSender: () => null }))
// Sin las carpetas habituales: los tests no deben depender del OpenCode instalado.
vi.mock('../process/child-env', async (orig) => ({ ...(await orig<typeof import('../process/child-env')>()), EXTRA_PATH_DIRS: [] }))

import { registerOnboardingHandlers } from '../ipc/onboarding'
import { resolveOpencode } from './server'

const dir = mkdtempSync(join(tmpdir(), 'lazunox-origen-'))
T.dir = dir
const savedEnv = process.env
const savedResources = process.resourcesPath
afterAll(() => {
  process.env = savedEnv
  Object.assign(process, { resourcesPath: savedResources })
  rmSync(dir, { recursive: true, force: true })
})

const resources = join(dir, 'Resources')
const bundled =
  process.platform === 'darwin'
    ? join(resources, 'opencode', 'Lazunox Motor.app', 'Contents', 'MacOS', 'opencode')
    : join(resources, 'opencode', 'opencode')
const external = join(dir, 'fuera', 'opencode')

/** Contenido de cada ejecutable que se lanzó, en orden. */
const runs = join(dir, 'ejecutados')
const executed = (): string[] => (existsSync(runs) ? readFileSync(runs, 'utf8').trim().split('\n') : [])

function put(file: string, content: string, version: string): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `#!/bin/sh\n# ${content}\necho '${content}' >> '${runs}'\necho ${version}\n`)
  chmodSync(file, 0o755)
}
const inPath = (): void => {
  process.env.PATH = [dirname(external), '/usr/bin', '/bin'].join(delimiter)
}

let running: ResolvedOpencode | null = null
const info = (): Promise<OpencodeInfo> => T.handlers['app:opencodeInfo']() as Promise<OpencodeInfo>
const backToBundled = (): Promise<UseBundledEngineResult> => T.handlers['app:useBundledEngine']() as Promise<UseBundledEngineResult>

/** Origen, ruta y contenido del motor que se usa, y la versión que declara. */
async function used(): Promise<{
  source: OpencodeSource | null
  path: string | null
  content: string | undefined
  version: string | null
}> {
  const i = await info()
  const content = i.path ? /# (.+)/.exec(readFileSync(i.path, 'utf8'))?.[1] : undefined
  return { source: i.source, path: i.path, content, version: i.version }
}
const INCLUDED = { source: 'bundled', path: bundled, content: 'motor nuevo', version: '1.19.0' }
const OTHER = { path: external, content: 'motor anterior', version: '1.19.0' }

beforeEach(() => {
  process.env = { ...savedEnv, PATH: ['/usr/bin', '/bin'].join(delimiter) }
  delete process.env.OPENCODE_BIN
  delete process.env.LAZUNOX_TEST_BUNDLED_DIR
  Object.assign(process, { resourcesPath: resources })
  T.packaged = true
  T.settings = { opencodeBin: '', preferBundledEngine: false }
  running = null
  rmSync(runs, { force: true })
  registerOnboardingHandlers({} as never, { getEngine: () => running })
  put(bundled, 'motor nuevo', '1.19.0')
  put(external, 'motor anterior', '1.19.0')
})

// Los programas falsos son scripts de sh y la búsqueda en el PATH de Windows pide un `.exe` real; allí la decisión se cubre en `pickOpencode`.
describe.skipIf(isWin)('origen del motor con dos ejecutables que declaran 1.19.0', () => {
  it('empaquetada: el del PATH no sustituye al incluido, ni al cambiar de versión cualquiera de los dos', async () => {
    inPath()
    expect(await used()).toEqual(INCLUDED)
    for (const v of ['1.19.7', '1.20.0', '1.18.0']) {
      put(external, 'motor anterior', v)
      expect(await used(), v).toEqual(INCLUDED)
    }
    put(external, 'motor anterior', '1.19.0')
    put(bundled, 'motor siguiente', '1.19.0')
    expect(await used()).toEqual({ ...INCLUDED, content: 'motor siguiente' })
    put(bundled, 'motor siguiente', '1.20.0')
    expect(await used()).toEqual({ ...INCLUDED, content: 'motor siguiente', version: '1.20.0' })
  })

  it('una ruta elegida se respeta y sobrevive a que el incluido se actualice; volver al incluido la olvida', async () => {
    inPath()
    T.settings.opencodeBin = external
    expect(await used()).toEqual({ ...OTHER, source: 'settings' })
    put(bundled, 'motor nuevo', '1.20.0')
    expect(await used()).toEqual({ ...OTHER, source: 'settings' })
    put(bundled, 'motor nuevo', '1.19.0')
    expect(await backToBundled()).toMatchObject({ status: 'ok', info: { path: bundled, source: 'bundled' } })
    expect(T.settings).toEqual({ opencodeBin: '', preferBundledEngine: true })
    expect(await used()).toEqual(INCLUDED)
  })

  it('OPENCODE_BIN se respeta y volver al incluido no cambia nada', async () => {
    process.env.OPENCODE_BIN = external
    T.settings.opencodeBin = bundled
    expect(await used()).toEqual({ ...OTHER, source: 'env' })
    expect(await backToBundled()).toEqual({ status: 'pinned' })
    expect(T.settings.opencodeBin).toBe(bundled)
    expect(await used()).toEqual({ ...OTHER, source: 'env' })
  })

  it('una ruta elegida que ya no existe cae en el incluido, no en el del PATH', async () => {
    inPath()
    T.settings.opencodeBin = join(dir, 'ya-no-existe')
    expect(await used()).toEqual(INCLUDED)
  })

  it('con un motor en marcha informa de ese sin ejecutar nada, aunque cambien o retiren el archivo; al reiniciar, del nuevo', async () => {
    T.settings.opencodeBin = external
    running = { path: external, source: 'settings', version: '1.19.0' }
    const active = { found: true, path: external, source: 'settings', version: '1.19.0', compatible: true }
    put(external, 'motor cambiado', '1.20.0')
    expect(await info()).toMatchObject(active)
    rmSync(external)
    expect(await info()).toMatchObject(active)
    // Uno que no declaró versión al arrancar: se dice que no se sabe, no se le pregunta al archivo del disco.
    put(external, 'motor cambiado', '1.20.0')
    running = { path: external, source: 'settings', version: null }
    expect(await info()).toMatchObject({ ...active, version: null, compatible: false })
    expect(executed()).toEqual([])

    // Reinicio: ya no hay ninguno listo y se resuelve de nuevo.
    running = null
    expect(await used()).toEqual({ source: 'settings', path: external, content: 'motor cambiado', version: '1.20.0' })
    expect(executed()).toEqual(['motor cambiado'])
    rmSync(external)
    expect(await used()).toEqual(INCLUDED)
  })

  it('solo busca en el PATH si no hay entorno, ruta válida ni incluido', () => {
    let reads = 0
    Object.defineProperty(process.env, 'PATH', { configurable: true, enumerable: true, get: () => (reads++, dirname(external)) })
    const searched = (included: string | null): boolean => {
      const before = reads
      resolveOpencode(undefined, included)
      return reads > before
    }
    expect(searched(bundled)).toBe(false) // el incluido
    T.settings.opencodeBin = external
    expect([searched(bundled), searched(null)]).toEqual([false, false]) // ruta elegida, con incluido y sin él
    T.settings.opencodeBin = ''
    process.env.OPENCODE_BIN = external
    expect([searched(bundled), searched(null)]).toEqual([false, false]) // entorno
    delete process.env.OPENCODE_BIN
    expect(searched(null)).toBe(true) // nada elegido y sin incluido
    expect(resolveOpencode(undefined, null)).toEqual({ path: external, source: 'cli' })
  })

  it('desarrollo: sigue mandando el del PATH, sea cual sea su versión; sin él no hay motor', async () => {
    T.packaged = false
    inPath()
    expect(await used()).toEqual({ ...OTHER, source: 'cli' })
    put(external, 'motor anterior', '1.10.0')
    expect(await used()).toEqual({ ...OTHER, source: 'cli', version: '1.10.0' })
    process.env.PATH = join(dir, 'vacio')
    expect(await info()).toMatchObject({ found: false, source: null, bundledAvailable: false })
  })
})
