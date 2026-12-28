import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MOTOR_APP_NAME } from '@shared/brand'
import { bundledOpencodePath } from './server'
import { installMotorApp, installedMotorCurrent, motorHomeDir, motorPaths, sourceFingerprint, type MotorRun } from './motor-app'
import { posixOnly } from '../../test/platform'

// El real, con recuento: así se ve cuántas veces se llama a `codesign` sin inyectar `run`.
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>()
  return { ...real, spawnSync: vi.fn(real.spawnSync) }
})

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true })
})

/** Una «app maestra» falsa: ejecutable e Info.plist (sin firma real; el sello `CodeResources` va vacío como en el bundle real). */
function fixture(exeBody = '#!/bin/sh\necho 1.19.0\n'): { res: string; appData: string } {
  const root = mkdtempSync(join(tmpdir(), 'lzx-motor-'))
  dirs.push(root)
  const res = join(root, 'Resources')
  const app = join(res, 'opencode', MOTOR_APP_NAME)
  mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true })
  writeFileSync(join(app, 'Contents', 'MacOS', 'opencode'), exeBody)
  chmodSync(join(app, 'Contents', 'MacOS', 'opencode'), 0o755)
  writeFileSync(join(app, 'Contents', 'Info.plist'), '<plist/>')
  const appData = join(root, 'AppData')
  mkdirSync(appData)
  return { res, appData }
}

const DR = 'identifier "cl.t.lazunox.motor" and certificate leaf = H"abc123"'

interface Fake {
  /** CDHash que informa `codesign -dvvv` (fijo, o según el ejecutable de esa mini-app); sin él simula una maestra sin firma. */
  cdhash?: string | ((exe: string) => string)
  /** `ditto` falla (disco lleno). */
  failCopy?: boolean
  /** Requisito designado de la maestra; sin él simula que no hay. */
  dr?: string
  /** Hace fallar cualquier `--verify`. */
  failVerify?: boolean
  /** Hace fallar solo el primer `--verify` (la copia vieja). */
  failFirstVerify?: boolean
}

/** `ditto` simulado con una copia; `codesign` simulado. Devuelve stdout+stderr como el real. */
function fakeRun(calls: string[][], f: Fake = {}): MotorRun {
  let verifs = 0
  return (cmd, args) => {
    calls.push([cmd.split('/').pop() as string, ...args])
    if (cmd.endsWith('ditto')) {
      if (f.failCopy) throw new Error('No space left on device')
      cpSync(args[0], args[1], { recursive: true })
      return ''
    }
    if (args[0] === '-dvvv') {
      if (!f.cdhash) throw new Error('code object is not signed at all')
      const cdhash =
        typeof f.cdhash === 'string' ? f.cdhash : f.cdhash(readFileSync(join(args[1], 'Contents', 'MacOS', 'opencode'), 'utf8'))
      return `Identifier=cl.t.lazunox.motor\nCDHash=${cdhash}\n`
    }
    if (args[0] === '-d') {
      if (!f.dr) throw new Error('code object is not signed at all')
      return `Executable=x\ndesignated => ${f.dr}\n`
    }
    if (args[0] === '--verify') {
      verifs++
      if (f.failVerify || (f.failFirstVerify && verifs === 1)) throw new Error('a sealed resource is missing or invalid')
      return ''
    }
    return ''
  }
}

const verifyCalls = (calls: string[][]): string[][] => calls.filter((c) => c[1] === '--verify')

describe('Lazunox Motor.app: carpeta de la copia externa', () => {
  const real = '/Users/x/Library/Application Support'
  it('uso normal: Application Support del usuario', () => {
    expect(motorHomeDir(real, ['/Applications/Lazunox.app/Contents/MacOS/Lazunox'], '/Users/x/Library/Application Support/Lazunox')).toBe(
      real
    )
    expect(motorHomeDir(real, ['Lazunox', '--remote-debugging-port=9333'], '/u')).toBe(real)
  })
  it('con --user-data-dir explícito (pruebas/desarrollo): carpeta hermana del userData, nunca el Application Support real', () => {
    expect(motorHomeDir(real, ['Lazunox', '--user-data-dir=/tmp/t/ud', '--use-mock-keychain'], '/tmp/t/ud')).toBe('/tmp/t/ud-motor')
  })
  it('«--user-data-dir» sin «=» (valor aparte) no cuenta: Electron solo lo lee con «=»', () => {
    expect(motorHomeDir(real, ['Lazunox', '--user-data-dir', '/tmp/t/ud'], '/tmp/t/ud')).toBe(real)
  })
})

describe('Lazunox Motor.app: huella de la maestra', () => {
  it('firmada: es el CDHash (cambia aunque el tamaño del motor sea el mismo)', () => {
    const { res } = fixture()
    const src = motorPaths(res, '/x').source
    const a = sourceFingerprint(src, fakeRun([], { cdhash: 'a'.repeat(40) }))
    const b = sourceFingerprint(src, fakeRun([], { cdhash: 'b'.repeat(40) }))
    expect(a).toBe(`cd:${'a'.repeat(40)}`)
    expect(b).not.toBe(a)
  })

  it('sin firma (pruebas/desarrollo): hash del contenido del ejecutable y del Info.plist; detecta un motor del mismo tamaño', () => {
    const a = fixture('#!/bin/sh\necho AAAA\n')
    const b = fixture('#!/bin/sh\necho BBBB\n') // mismo tamaño que a
    const fa = sourceFingerprint(motorPaths(a.res, a.appData).source, fakeRun([]))
    const fb = sourceFingerprint(motorPaths(b.res, b.appData).source, fakeRun([]))
    expect(fa).toMatch(/^fs:[0-9a-f]{64}$/)
    expect(fb).not.toBe(fa)
    writeFileSync(join(motorPaths(a.res, a.appData).source, 'Contents', 'Info.plist'), '<plist>otro</plist>')
    expect(sourceFingerprint(motorPaths(a.res, a.appData).source, fakeRun([]))).not.toBe(fa)
  })

  it('sin maestra devuelve null', () => {
    const { res } = fixture()
    expect(sourceFingerprint(join(res, 'no-existe'), fakeRun([]))).toBeNull()
  })
})

describe('Lazunox Motor.app: copia externa', () => {
  it.skipIf(!posixOnly)(
    'instala, verifica la copia contra el requisito de la maestra antes de ponerla, y la segunda vez solo verifica',
    () => {
      const { res, appData } = fixture()
      const p = motorPaths(res, appData)
      const f: Fake = { cdhash: 'a'.repeat(40), dr: DR }
      const calls: string[][] = []
      expect(installedMotorCurrent(p, fakeRun([], f))).toBe(false)
      expect(installMotorApp(p, { run: fakeRun(calls, f) })).toBe('installed')
      expect(calls.map((c) => c[0])).toContain('ditto')
      const v = verifyCalls(calls)
      expect(v).toHaveLength(1)
      expect(v[0].slice(1, 4)).toEqual(['--verify', '--strict', `-R=${DR}`])
      expect(v[0][4]).toContain('.nuevo-') // se verifica ANTES de ponerla en su sitio
      expect(existsSync(p.exe)).toBe(true)
      expect(installedMotorCurrent(p, fakeRun([], f))).toBe(true)
      // Sin restos temporales.
      expect(readdirSync(p.installDir).sort()).toEqual([MOTOR_APP_NAME, 'fuente.sha256'].sort())

      calls.length = 0
      // Al día: no copia, solo verifica la firma y el requisito de la copia instalada.
      expect(installMotorApp(p, { run: fakeRun(calls, f) })).toBe('current')
      expect(calls.some((c) => c[0] === 'ditto')).toBe(false)
      expect(verifyCalls(calls)[0].slice(-2)).toEqual([`-R=${DR}`, p.app])
    }
  )

  it.skipIf(!posixOnly)('una versión nueva de la maestra (otro CDHash) reemplaza la copia', () => {
    const { res, appData } = fixture()
    const p = motorPaths(res, appData)
    installMotorApp(p, { run: fakeRun([], { cdhash: 'a'.repeat(40), dr: DR }) })
    writeFileSync(join(p.source, 'Contents', 'MacOS', 'opencode'), '#!/bin/sh\necho nueva\n')
    const nuevo: Fake = { cdhash: 'b'.repeat(40), dr: DR }
    expect(installedMotorCurrent(p, fakeRun([], nuevo))).toBe(false)
    expect(installMotorApp(p, { run: fakeRun([], nuevo) })).toBe('installed')
    expect(readFileSync(p.exe, 'utf8')).toContain('nueva')
    expect(installedMotorCurrent(p, fakeRun([], nuevo))).toBe(true)
  })

  it.skipIf(!posixOnly)('mismo tamaño y mismo contenido pero otra firma/certificado (otro CDHash): se reinstala', () => {
    const { res, appData } = fixture()
    const p = motorPaths(res, appData)
    installMotorApp(p, { run: fakeRun([], { cdhash: 'a'.repeat(40), dr: DR }) })
    const otraFirma: Fake = { cdhash: 'c'.repeat(40), dr: 'identifier "cl.t.lazunox.motor" and certificate leaf = H"zzz999"' }
    const calls: string[][] = []
    expect(installMotorApp(p, { run: fakeRun(calls, otraFirma) })).toBe('installed')
    expect(calls.some((c) => c[0] === 'ditto')).toBe(true)
  })

  it.skipIf(!posixOnly)('copia «al día» pero que no valida (alterada o de otra identidad): se reinstala desde la maestra', () => {
    const { res, appData } = fixture()
    const p = motorPaths(res, appData)
    const f: Fake = { cdhash: 'a'.repeat(40), dr: DR }
    installMotorApp(p, { run: fakeRun([], f) })
    expect(installedMotorCurrent(p, fakeRun([], f))).toBe(true)
    const calls: string[][] = []
    // La primera verificación (la copia instalada) falla; la de la copia nueva pasa.
    expect(installMotorApp(p, { run: fakeRun(calls, { ...f, failFirstVerify: true }) })).toBe('installed')
    expect(calls.filter((c) => c[0] === 'ditto')).toHaveLength(1)
    expect(verifyCalls(calls)).toHaveLength(2)
  })

  it.skipIf(!posixOnly)('si la firma de la copia nueva no valida, no la deja puesta y conserva la anterior', () => {
    const { res, appData } = fixture()
    const p = motorPaths(res, appData)
    const f: Fake = { cdhash: 'a'.repeat(40), dr: DR }
    installMotorApp(p, { run: fakeRun([], f) })
    const anterior = readFileSync(p.exe, 'utf8')
    writeFileSync(join(p.source, 'Contents', 'MacOS', 'opencode'), '#!/bin/sh\necho nueva\n')
    expect(installMotorApp(p, { run: fakeRun([], { cdhash: 'b'.repeat(40), dr: DR, failVerify: true }) })).toBe('failed')
    expect(readFileSync(p.exe, 'utf8')).toBe(anterior)
    expect(readdirSync(p.installDir).filter((n) => n.startsWith('.'))).toEqual([])
  })

  it.skipIf(!posixOnly)('borra restos de intentos anteriores que murieron a medias', () => {
    const { res, appData } = fixture()
    const p = motorPaths(res, appData)
    mkdirSync(join(p.installDir, '.nuevo-99999', MOTOR_APP_NAME), { recursive: true })
    mkdirSync(join(p.installDir, '.viejo-88888'), { recursive: true })
    expect(installMotorApp(p, { run: fakeRun([], { cdhash: 'a'.repeat(40), dr: DR }) })).toBe('installed')
    expect(readdirSync(p.installDir).filter((n) => n.startsWith('.'))).toEqual([])
  })

  it.skipIf(!posixOnly)('maestra sin firma (desarrollo): verifica sin requisito y no lanza', () => {
    const { res, appData } = fixture()
    const p = motorPaths(res, appData)
    const calls: string[][] = []
    expect(installMotorApp(p, { run: fakeRun(calls) })).toBe('installed')
    expect(verifyCalls(calls)[0].some((a) => a.startsWith('-R='))).toBe(false)
  })

  it('sin maestra devuelve no-source y nunca lanza', () => {
    const root = mkdtempSync(join(tmpdir(), 'lzx-motor-'))
    dirs.push(root)
    expect(installMotorApp(motorPaths(join(root, 'R'), join(root, 'A')), { run: fakeRun([]) })).toBe('no-source')
  })

  it.skipIf(!posixOnly)('bundledOpencodePath: copia externa vigente > maestra anidada > nada', () => {
    const { res, appData } = fixture()
    const p = motorPaths(res, appData)
    const nested = join(p.source, 'Contents', 'MacOS', 'opencode')
    const pick = (): string | null =>
      bundledOpencodePath({ isPackaged: true, resourcesPath: res, platform: 'darwin', appDataPath: appData })
    expect(pick()).toBe(nested)
    // La maestra de pruebas no está firmada: la huella es la del contenido, igual en la instalación y en la resolución de la ruta.
    installMotorApp(p, { run: fakeRun([]) })
    expect(pick()).toBe(p.exe)
    // Maestra cambiada sin reinstalar: la copia ya no es vigente, se usa la anidada.
    writeFileSync(join(p.source, 'Contents', 'MacOS', 'opencode'), '#!/bin/sh\necho otra\n')
    expect(pick()).toBe(nested)
  })

  describe('la marca no basta: la copia tiene que ser la maestra', () => {
    const A = '#!/bin/sh\necho AAAA\n'
    const B = '#!/bin/sh\necho BBBB\n' // mismo tamaño que A
    /** Los dos motores están bien firmados con el mismo certificado: `--verify` pasa y solo cambia el CDHash. */
    const firmados: Fake = { cdhash: (exe) => (exe === A ? 'a' : exe === B ? 'b' : 'c').repeat(40), dr: DR }
    const run = (f: Fake = {}, calls: string[][] = []): MotorRun => fakeRun(calls, { ...firmados, ...f })
    const versions = (): { v1: ReturnType<typeof motorPaths>; v2: ReturnType<typeof motorPaths> } => {
      const a = fixture(A)
      return { v1: motorPaths(a.res, a.appData), v2: motorPaths(fixture(B).res, a.appData) }
    }

    it.skipIf(!posixOnly)(
      'vuelta atrás tras una actualización que no llegó a anotar la marca: no queda el motor de la otra versión',
      () => {
        const { v1, v2 } = versions()
        installMotorApp(v1, { run: run() })
        const marca = join(v1.installDir, 'fuente.sha256')
        chmodSync(marca, 0o444)
        expect(installMotorApp(v2, { run: run() })).toBe('failed')
        chmodSync(marca, 0o600)
        expect(readFileSync(v1.exe, 'utf8')).toBe(B) // la sustitución sí se hizo
        expect(installedMotorCurrent(v2, run())).toBe(false)
        expect(installedMotorCurrent(v1, run())).toBe(false)
        expect(installMotorApp(v1, { run: run() })).toBe('installed')
        expect(readFileSync(v1.exe, 'utf8')).toBe(A)
      }
    )

    it.skipIf(!posixOnly)('actualización normal y vuelta atrás normal: siempre queda el motor de la app que arranca', () => {
      const { v1, v2 } = versions()
      for (const [p, exe] of [
        [v1, A],
        [v2, B],
        [v1, A]
      ] as const) {
        // prettier-ignore
        expect(installMotorApp(p, { run: run() })).toBe('installed')
        expect(readFileSync(p.exe, 'utf8')).toBe(exe)
        const calls: string[][] = []
        expect(installMotorApp(p, { run: run({}, calls) })).toBe('current')
        expect(calls.some((c) => c[0] === 'ditto')).toBe(false)
      }
    })

    it.skipIf(!posixOnly)('copia obsoleta que no se puede rehacer: no se borra, pero tampoco se usa', () => {
      const { v1, v2 } = versions()
      installMotorApp(v1, { run: run() })
      expect(installMotorApp(v2, { run: run({ failCopy: true }) })).toBe('failed')
      expect(readFileSync(v1.exe, 'utf8')).toBe(A)
      expect(installedMotorCurrent(v2, run())).toBe(false)
    })

    it.skipIf(!posixOnly)('copia que no valida y no se puede rehacer: no se da por vigente', () => {
      const { v1 } = versions()
      installMotorApp(v1, { run: run() })
      expect(installMotorApp(v1, { run: run({ failVerify: true, failCopy: true }) })).toBe('failed')
      expect(installedMotorCurrent(v1, run({ failVerify: true }))).toBe(false)
    })

    it.skipIf(!posixOnly)('bundledOpencodePath: si la copia cambia con la app abierta, se usa el motor incluido', () => {
      const { res, appData } = fixture(A)
      const p = motorPaths(res, appData)
      const pick = (): string | null =>
        bundledOpencodePath({ isPackaged: true, resourcesPath: res, platform: 'darwin', appDataPath: appData })
      installMotorApp(p, { run: fakeRun([]) })
      expect(pick()).toBe(p.exe)
      writeFileSync(p.exe, B)
      expect(pick()).toBe(join(p.source, 'Contents', 'MacOS', 'opencode'))
    })

    it.skipIf(!posixOnly)('una copia íntegra se comprueba una vez por proceso; si cambia, se vuelve a comprobar', () => {
      const { v1 } = versions()
      const calls: string[][] = []
      const fake = run({}, calls)
      const real = vi.mocked(spawnSync).getMockImplementation()
      vi.mocked(spawnSync).mockImplementation(((cmd: string, args: string[]) => {
        try {
          return { status: 0, stdout: '', stderr: fake(cmd, args) }
        } catch (e) {
          return { status: 1, stdout: '', stderr: String(e) }
        }
      }) as never)
      try {
        installMotorApp(v1)
        calls.length = 0
        for (let i = 0; i < 5; i++) expect(installedMotorCurrent(v1)).toBe(true)
        expect(calls).toEqual([])
        writeFileSync(v1.exe, B)
        expect(installedMotorCurrent(v1)).toBe(false)
        expect(calls).not.toEqual([])
      } finally {
        vi.mocked(spawnSync).mockImplementation(real as never)
      }
    })
  })
})
