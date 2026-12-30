// Actualizador de Windows de punta a punta en el proceso principal: aviso, descarga, verificación, reemplazo, retroceso y motor.
// Corre el código real de `registerUpdateHandlers` (comprobador, WinUpdateInstaller, registro, startSwapWin). Los dobles están en los
// bordes: el disco C: vive en una carpeta temporal, y ni la red, ni el registro, ni tar.exe, ni PowerShell son reales. `swap.ps1` no
// se ejecuta aquí: sus pasos se prueban en swap-win.test.ts (estático) y, en el PC, con update-install-win.e2e.ts y swap-check.ps1.
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import type { IpcMain } from 'electron'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UPDATE_PLATFORMS, installErrorText } from '@shared/update-install'
import type { UpdateState } from '@shared/update-check'
import type { UpdateChecker } from '../update/checker'

const T = vi.hoisted(() => {
  // `getBuiltinModule` da los módulos auténticos: los de `import` están sustituidos más abajo.
  const fs = process.getBuiltinModule('node:fs')
  const path = process.getBuiltinModule('node:path')
  const os = process.getBuiltinModule('node:os')
  const crypto = process.getBuiltinModule('node:crypto')
  const keys = crypto.generateKeyPairSync('ed25519')
  const disk = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lazunox-c-')))
  /** `C:\a\b` → `<temporal>/a/b`; cualquier otra ruta se rechaza: nada de esta prueba puede salir del disco de juguete. */
  const real = (p: string): string => {
    const m = /^C:[\\/]?(.*)$/i.exec(p)
    if (!m || /(^|[\\/])\.\.([\\/]|$)/.test(m[1])) throw new Error(`fuera del disco de prueba: ${p}`)
    return path.join(disk, ...m[1].split(/[\\/]+/).filter(Boolean))
  }
  const virtual = (p: string): string => 'C:\\' + path.relative(disk, p).split(path.sep).join('\\')
  return {
    fs,
    path,
    crypto,
    disk,
    real,
    virtual,
    privateKey: keys.privateKey,
    publicKey: keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    readOnly: new Set<string>(),
    /** Recibe el borrado de la sonda de escritura de la carpeta que contiene la app y decide cuándo hacerlo. */
    alSondear: null as ((borrar: () => Promise<void>) => Promise<void>) | null,
    app: { packaged: true, quits: 0 },
    handlers: new Map<string, (payload?: unknown) => unknown>(),
    progress: [] as { phase: string; received: number }[],
    spawns: [] as { cmd: string; args: string[]; opts: { cwd?: string; env?: Record<string, string> } }[],
    macSwaps: 0,
    /** La extracción espera a que se resuelva. */
    frenarTar: null as Promise<void> | null,
    /** La consulta del registro espera a que se resuelva. */
    frenarReg: null as Promise<void> | null,
    /** Escrituras y borrados sin terminar en el disco de juguete. */
    enCurso: new Set<Promise<unknown>>()
  }
})

const PERSONA = 'C:\\Users\\Persona'
const INSTALADA = `${PERSONA}\\AppData\\Local\\Programs\\Lazunox`
const PREPARADA = `${PERSONA}\\AppData\\Local\\Programs\\.Lazunox.staging-2.1.0`
const DATOS = `${PERSONA}\\AppData\\Roaming\\Lazunox`
const PYTHON = '\\resources\\python-bin\\win-x64\\python\\python.exe'
const ACTUAL = '2.0.0'
const NUEVA = '2.1.0'
const WIN = UPDATE_PLATFORMS['win32-x64']

let instalada = INSTALADA

vi.mock('node:path', () => {
  const { win32, posix } = T.path
  return { ...win32, win32, posix, default: { ...win32, win32, posix } }
})
vi.mock('node:fs', () => {
  const { fs, real, virtual } = T
  const over = {
    existsSync: (p: string) => fs.existsSync(real(p)),
    mkdirSync: (p: string, o?: object) => fs.mkdirSync(real(p), o),
    readFileSync: (p: string, o?: BufferEncoding) => fs.readFileSync(real(p), o),
    writeFileSync: (p: string, d: string, o?: object) => fs.writeFileSync(real(p), d, o),
    appendFileSync: (p: string, d: string, o?: object) => fs.appendFileSync(real(p), d, o),
    renameSync: (a: string, b: string) => fs.renameSync(real(a), real(b)),
    rmSync: (p: string, o?: object) => fs.rmSync(real(p), o),
    statSync: (p: string) => fs.statSync(real(p)),
    accessSync: (p: string, m?: number) => fs.accessSync(real(p), m),
    readdirSync: (p: string) => fs.readdirSync(real(p)),
    chmodSync: (p: string, m: number) => fs.chmodSync(real(p), m),
    copyFileSync: (a: string, b: string) => fs.copyFileSync(real(a), real(b)),
    realpathSync: (p: string) => virtual(fs.realpathSync(real(p))),
    createWriteStream: (p: string, o?: object) => fs.createWriteStream(real(p), o)
  }
  return { ...fs, ...over, default: { ...fs, ...over } }
})
vi.mock('node:fs/promises', () => {
  const { fs, path, real, virtual, readOnly } = T
  const p = fs.promises
  const seguir = <R>(op: Promise<R>): Promise<R> => {
    const fin = op.then(
      () => void T.enCurso.delete(fin),
      () => void T.enCurso.delete(fin)
    )
    T.enCurso.add(fin)
    return op
  }
  const over = {
    lstat: (f: string) => p.lstat(real(f)),
    mkdir: (f: string, o?: object) => seguir(p.mkdir(real(f), o)),
    readdir: (f: string) => p.readdir(real(f)),
    readlink: (f: string) => p.readlink(real(f)),
    realpath: async (f: string) => virtual(await p.realpath(real(f))),
    rm: (f: string, o?: object) => seguir(p.rm(real(f), o)),
    unlink: (f: string) => {
      const borrar = (): Promise<void> => seguir(p.unlink(real(f)))
      return T.alSondear && /\\Programs\\\.lazunox-w-[0-9a-f]{8}$/.test(path.win32.normalize(f)) ? T.alSondear(borrar) : borrar()
    },
    statfs: async () => ({ bavail: 1 << 24, bsize: 4096 }),
    open: (f: string, m?: string) => p.open(real(f), m),
    writeFile: async (f: string, d: string, o?: object) => {
      if (readOnly.has(T.path.win32.dirname(f))) throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
      return seguir(p.writeFile(real(f), d, o))
    }
  }
  return { ...p, ...over, default: { ...p, ...over } }
})
vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return T.app.packaged
    },
    getVersion: () => '2.0.0',
    getPath: (n: string) =>
      n === 'exe'
        ? `${instalada}\\Lazunox.exe`
        : n === 'temp'
          ? 'C:\\Users\\Persona\\AppData\\Local\\Temp'
          : 'C:\\Users\\Persona\\AppData\\Roaming\\Lazunox',
    once: () => undefined,
    quit: () => void T.app.quits++
  }
}))
vi.mock('../store', () => ({ settingsStore: { get: () => ({ checkUpdates: true }), onChange: () => undefined } }))
vi.mock('./handle', () => ({
  handle: (_ipc: unknown, channel: string, fn: (payload?: unknown) => unknown) => void T.handlers.set(channel, fn),
  broadcast: (channel: string, s: { phase: string; received: number }) => void (channel === 'app:updateProgress' && T.progress.push(s))
}))
vi.mock('@shared/brand', async (original) => ({
  ...(await original<typeof import('@shared/brand')>()),
  RELEASES_REPO: 'o/r',
  UPDATE_PUBLIC_KEY: T.publicKey
}))
vi.mock('../update/swap', async (original) => ({
  ...(await original<typeof import('../update/swap')>()),
  startSwap: () => void T.macSwaps++
}))
vi.mock('node:child_process', () => {
  const spawn = (cmd: string, args: string[], opts: { cwd?: string; env?: Record<string, string> }): EventEmitter => {
    T.spawns.push({ cmd, args, opts })
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() })
    queueMicrotask(async () => {
      if (T.frenarTar && cmd.endsWith('tar.exe')) await T.frenarTar
      if (T.frenarReg && cmd.endsWith('reg.exe')) await T.frenarReg
      const r = programa(cmd, args)
      if (r.stdout) child.stdout.emit('data', Buffer.from(r.stdout))
      child.emit('exit', r.code, null)
      child.emit('close', r.code)
    })
    return child
  }
  return { spawn, execFile: spawn, spawnSync: spawn, execFileSync: spawn, default: { spawn } }
})

const nativo = createRequire(import.meta.url)
const lib = nativo('../../../scripts/update-lib.mjs') as {
  buildWinZip(src: string, zip: string): void
  buildManifest(o: object): unknown
  manifestBytes(m: unknown): Buffer
  signBytes(b: Buffer, key: unknown): string
}
const SWAP_PS1 = fileURLToPath(new URL('../../../resources/updater/swap.ps1', import.meta.url))

let registro: string
let lanzador: number
let tarFiles: Record<string, string | Buffer>

/** Los únicos programas de Windows que la actualización puede llamar. Cualquier otro falla. */
function programa(cmd: string, args: string[]): { code: number; stdout?: string } {
  if (cmd === 'C:\\Windows\\System32\\reg.exe') return { code: 0, stdout: registro }
  if (cmd === 'C:\\Windows\\System32\\tar.exe') {
    for (const [f, data] of Object.entries(tarFiles)) escribir(`${args[args.indexOf('-C') + 1]}\\${f}`, data)
    return { code: 0 }
  }
  if (cmd === instalada + PYTHON) return { code: lanzador }
  return { code: 127 }
}

function escribir(p: string, data: string | Buffer): void {
  T.fs.mkdirSync(T.path.dirname(T.real(p)), { recursive: true })
  // En Windows todo .exe es ejecutable; en el Mac que corre la prueba hace falta el permiso.
  T.fs.writeFileSync(T.real(p), data, { mode: p.endsWith('.exe') ? 0o755 : 0o644 })
}
const leer = (p: string): string => T.fs.readFileSync(T.real(p), 'utf8')
const existe = (p: string): boolean => T.fs.existsSync(T.real(p))

function asar(version: string): Buffer {
  const pkg = Buffer.from(JSON.stringify({ name: 'lazunox', version }))
  const json = Buffer.from(JSON.stringify({ files: { 'package.json': { size: pkg.length, offset: '0' } } }))
  const padded = Math.ceil(json.length / 4) * 4
  const head = Buffer.alloc(16 + padded)
  head.writeUInt32LE(4, 0)
  head.writeUInt32LE(8 + padded, 4)
  head.writeUInt32LE(4 + padded, 8)
  head.writeUInt32LE(json.length, 12)
  json.copy(head, 16)
  return Buffer.concat([head, pkg])
}
const paquete = (version: string): Record<string, string | Buffer> => ({
  'Lazunox.exe': `MZ-app-${version}`,
  'resources\\app.asar': asar(version),
  'resources\\opencode\\opencode.exe': `MZ-motor-${version}`,
  'resources\\updater\\swap.ps1': T.fs.readFileSync(SWAP_PS1)
})

let pedidos: string[]
let publicado: Map<string, Buffer>
let frenarZip: boolean

/** Release real de Windows: ZIP y manifiesto de los scripts de publicación, firmados con la clave de esta prueba. */
function publicar(): void {
  const src = T.path.join(T.disk, 'publicacion', 'win-unpacked')
  for (const [f, data] of Object.entries(paquete(NUEVA))) {
    const p = T.path.join(src, ...f.split('\\'))
    T.fs.mkdirSync(T.path.dirname(p), { recursive: true })
    T.fs.writeFileSync(p, data)
  }
  const zipPath = T.path.join(T.disk, 'publicacion', 'app.zip')
  lib.buildWinZip(src, zipPath)
  const zip = T.fs.readFileSync(zipPath)
  const manifest = lib.manifestBytes(
    lib.buildManifest({
      appId: 'cl.bentec.lazunox',
      version: NUEVA,
      tag: `v${NUEVA}`,
      keyId: 'lazunox-1',
      zipName: WIN.zipName(NUEVA),
      size: zip.length,
      sha256: T.crypto.createHash('sha256').update(zip).digest('hex'),
      publishedAt: '2026-12-27T12:00:00Z',
      platform: 'win32-x64'
    })
  )
  publicado = new Map([
    [WIN.manifestName, manifest],
    [WIN.manifestSigName, Buffer.from(lib.signBytes(manifest, T.privateKey))],
    [WIN.zipName(NUEVA), zip]
  ])
}

async function red(url: string | URL, init?: RequestInit): Promise<Response> {
  const u = String(url)
  pedidos.push(u)
  if (/\/repos\/o\/r\/releases\/latest$/.test(u))
    return Response.json({
      tag_name: `v${NUEVA}`,
      html_url: `https://github.com/o/r/releases/tag/v${NUEVA}`,
      draft: false,
      prerelease: false
    })
  const body = publicado.get(u.split('/').pop() ?? '')
  if (!body) return new Response('no', { status: 404 })
  if (frenarZip && u.endsWith('.zip')) {
    // Llega la mitad y se queda esperando: solo Cancelar la termina.
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array(body.subarray(0, body.length >> 1)))
        init?.signal?.addEventListener('abort', () => c.error(new Error('abort')))
      }
    })
    return new Response(stream, { headers: { 'content-length': String(body.length) } })
  }
  return new Response(new Uint8Array(body), { headers: { 'content-length': String(body.length) } })
}

const llamar = async (channel: string, payload?: unknown): Promise<UpdateState> => (await T.handlers.get(channel)!(payload)) as UpdateState
const estado = (): Promise<UpdateState> => llamar('app:updateState')

/** Arranca la app instalada (las pruebas que simulan un reinicio lo llaman otra vez). */
async function arrancar(): Promise<UpdateChecker> {
  vi.resetModules()
  T.handlers.clear()
  const { registerUpdateHandlers } = await import('./update')
  const checker = registerUpdateHandlers({} as IpcMain)
  checker.stop()
  return checker
}
async function conAviso(): Promise<UpdateState> {
  // La búsqueda que hace la app sola: no vuelve a comprobar la carpeta, eso es de «Buscar ahora».
  await (await arrancar()).check(false)
  return estado()
}
async function lista(): Promise<void> {
  await conAviso()
  await vi.waitFor(async () => expect((await estado()).installable).toBe(true))
  await llamar('app:updateDownload')
  await vi.waitFor(async () => {
    const { install } = await estado()
    expect(install.phase, String(install.code)).toBe('ready')
  })
}
const reemplazos = (): typeof T.spawns => T.spawns.filter((s) => s.cmd.endsWith('python.exe'))
const claveDe = (dir: string): string =>
  `HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\abc\r\n    DisplayName    REG_SZ    Lazunox ${ACTUAL}\r\n    UninstallString    REG_SZ    "${dir}\\Uninstall Lazunox.exe" /currentuser\r\n`

const previo = {
  platform: Object.getOwnPropertyDescriptor(process, 'platform')!,
  arch: Object.getOwnPropertyDescriptor(process, 'arch')!,
  resourcesPath: Object.getOwnPropertyDescriptor(process, 'resourcesPath')
}
beforeEach(() => {
  Object.defineProperty(process, 'platform', { ...previo.platform, value: 'win32' })
  Object.defineProperty(process, 'arch', { ...previo.arch, value: 'x64' })
  Object.defineProperty(process, 'resourcesPath', { configurable: true, value: `${INSTALADA}\\resources` })
  vi.stubEnv('SystemRoot', 'C:\\Windows')
  vi.stubGlobal('fetch', red)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  T.fs.rmSync(T.disk, { recursive: true, force: true })
  for (const d of [`${PERSONA}\\AppData\\Local\\Temp`, DATOS]) T.fs.mkdirSync(T.real(d), { recursive: true })
  for (const [f, data] of Object.entries(paquete(ACTUAL))) escribir(`${INSTALADA}\\${f}`, data)
  T.readOnly.clear()
  T.alSondear = T.frenarTar = T.frenarReg = null
  T.app = { packaged: true, quits: 0 }
  T.progress.length = T.spawns.length = T.macSwaps = 0
  instalada = INSTALADA
  registro = claveDe(INSTALADA)
  lanzador = 0
  tarFiles = paquete(NUEVA)
  pedidos = []
  frenarZip = false
  publicar()
})
afterEach(async () => {
  // La comprobación que se lanza al arrancar puede seguir escribiendo su sonda: se deja acabar antes de vaciar el disco.
  while (T.enCurso.size > 0) {
    await Promise.all(T.enCurso)
    await new Promise((r) => setImmediate(r))
  }
  Object.defineProperty(process, 'platform', previo.platform)
  Object.defineProperty(process, 'arch', previo.arch)
  if (previo.resourcesPath) Object.defineProperty(process, 'resourcesPath', previo.resourcesPath)
  else Reflect.deleteProperty(process, 'resourcesPath')
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
afterAll(() => T.fs.rmSync(T.disk, { recursive: true, force: true }))

describe('actualizador de Windows: aviso', () => {
  it('en la carpeta que registró el instalador, avisa y ofrece instalar', async () => {
    const s = await conAviso()
    expect(s).toMatchObject({ available: true, current: ACTUAL, latest: { version: NUEVA } })
    await vi.waitFor(async () => expect((await estado()).installable).toBe(true))
    expect(pedidos).toEqual(['https://api.github.com/repos/o/r/releases/latest'])
  })

  it.each([
    ['otra carpeta registrada', () => void (registro = claveDe('C:\\Otra\\Lazunox'))],
    ['sin registro del instalador', () => void (registro = '')],
    ['carpeta sin permiso de escritura', () => void T.readOnly.add(INSTALADA)],
    ['carpeta que la contiene sin permiso de escritura', () => void T.readOnly.add(T.path.win32.dirname(INSTALADA))]
  ])('%s: avisa, pero no instala ni descarga nada', async (_caso, preparar) => {
    preparar()
    expect((await conAviso()).available).toBe(true)
    await expect(llamar('app:updateDownload')).rejects.toThrow()
    expect(await estado()).toMatchObject({ installable: false, install: { phase: 'idle' } })
    expect(pedidos.filter((u) => u.includes('/download/'))).toEqual([])
    // La sonda de escritura crea un archivo y lo borra: puede quedar una en curso.
    await expect.poll(() => T.fs.readdirSync(T.real(T.path.win32.dirname(INSTALADA)))).toEqual(['Lazunox'])
  })
})

describe('actualizador de Windows: comprobaciones de la carpeta que se cruzan', () => {
  const OTRA = claveDe('C:\\Otra\\Lazunox')
  const VALIDA = claveDe(INSTALADA)
  const AVISO = 'https://api.github.com/repos/o/r/releases/latest'
  const DESCARGA = [WIN.manifestName, WIN.manifestSigName, WIN.zipName(NUEVA)].map(
    (n) => `https://github.com/o/r/releases/download/v${NUEVA}/${n}`
  )

  /** Retiene las comprobaciones en orden de llegada. Cada una ya leyó el registro cuando llega aquí. */
  function retener() {
    const nueva = () => ({
      llega: Promise.withResolvers<void>(),
      sigue: Promise.withResolvers<void>(),
      borrada: Promise.withResolvers<void>()
    })
    const todas: ReturnType<typeof nueva>[] = []
    const n = (i: number) => (todas[i] ??= nueva())
    let siguiente = 0
    T.alSondear = async (borrar) => {
      const s = n(siguiente++)
      s.llega.resolve()
      await s.sigue.promise
      await borrar()
      s.borrada.resolve()
    }
    return {
      llega: (i: number) => n(i).llega.promise,
      soltar: async (i: number) => {
        n(i).sigue.resolve()
        await n(i).borrada.promise
        // Tras el borrado solo quedan promesas ya resueltas: terminan antes del siguiente turno.
        await new Promise((r) => setImmediate(r))
      }
    }
  }
  const temporales = (): string[] =>
    [INSTALADA, T.path.win32.dirname(INSTALADA)].flatMap((d) => T.fs.readdirSync(T.real(d))).filter((f) => f.startsWith('.lazunox-w-'))
  const installable = async (): Promise<boolean> => (await estado()).installable
  /** Pide la descarga y deja a mano cómo va, sin esperarla. */
  const pedir = () => {
    const p = { va: 'pendiente', fin: Promise.resolve() }
    p.fin = llamar('app:updateDownload').then(
      () => void (p.va = 'aceptada'),
      () => void (p.va = 'rechazada')
    )
    return p
  }
  const sinDescarga = async (): Promise<void> => {
    expect(await estado()).toMatchObject({ installable: false, install: { phase: 'idle' } })
    expect(pedidos).toEqual([AVISO])
    expect(temporales()).toEqual([])
    expect(existe(PREPARADA)).toBe(false)
  }
  const unaDescarga = async (): Promise<void> => {
    await vi.waitFor(async () => expect((await estado()).install.phase).toBe('ready'))
    expect(await installable()).toBe(true)
    expect(pedidos).toEqual([AVISO, ...DESCARGA])
    expect(temporales()).toEqual([])
  }

  it.each([
    ['termina antes la nueva', [1, 0]],
    ['termina antes la antigua', [0, 1]]
  ])('la carpeta deja de valer con la primera en curso (%s): no descarga ni vuelve a ofrecerla', async (_caso, orden) => {
    const s = retener()
    await conAviso()
    await s.llega(0)
    registro = OTRA
    const p = pedir()
    await s.llega(1)
    expect(new Set(temporales()).size).toBe(2)
    for (const i of orden) {
      await s.soltar(i)
      expect(await installable()).toBe(false)
      expect(p.va).toBe(orden[0] === 0 && i === 0 ? 'pendiente' : 'rechazada')
    }
    await p.fin
    await sinDescarga()
  })

  it.each([
    ['termina antes la nueva', [1, 0]],
    ['termina antes la antigua', [0, 1]]
  ])('la carpeta pasa a valer con la primera en curso (%s): descarga una vez y la sigue ofreciendo', async (_caso, orden) => {
    registro = OTRA
    const s = retener()
    await conAviso()
    await s.llega(0)
    registro = VALIDA
    const p = pedir()
    await s.llega(1)
    for (const i of orden) {
      await s.soltar(i)
      expect(await installable()).toBe(orden[0] === 1 || i === 1)
    }
    await p.fin
    expect(p.va).toBe('aceptada')
    await unaDescarga()
  })

  it('la nueva ve la carpeta sin permiso de escritura y la antigua termina después: no la ofrece', async () => {
    const s = retener()
    await conAviso()
    await s.llega(0)
    T.readOnly.add(T.path.win32.dirname(INSTALADA))
    const p = pedir()
    await p.fin
    expect(p.va).toBe('rechazada')
    await s.soltar(0)
    await sinDescarga()
  })

  describe('dos peticiones de descarga', () => {
    /** La primera lee `antes` del registro y la segunda `despues`. */
    async function dos(antes: string, despues: string) {
      registro = antes
      const s = retener()
      await conAviso()
      await s.llega(0)
      await s.soltar(0)
      const a = pedir()
      await s.llega(1)
      registro = despues
      const b = pedir()
      await s.llega(2)
      return { s, a, b }
    }
    const ORDENES: [string, number[]][] = [
      ['termina antes la segunda', [2, 1]],
      ['termina antes la primera', [1, 2]]
    ]

    it.each(ORDENES)('la carpeta deja de valer entre las dos (%s): ninguna descarga', async (_caso, orden) => {
      const { s, a, b } = await dos(VALIDA, OTRA)
      for (const i of orden) {
        await s.soltar(i)
        expect(pedidos).toEqual([AVISO])
      }
      await Promise.all([a.fin, b.fin])
      expect([a.va, b.va]).toEqual(['rechazada', 'rechazada'])
      await sinDescarga()
    })

    it.each(ORDENES)('la carpeta pasa a valer entre las dos (%s): descarga una sola vez', async (_caso, orden) => {
      const { s, a, b } = await dos(OTRA, VALIDA)
      for (const i of orden) await s.soltar(i)
      await Promise.all([a.fin, b.fin])
      expect([a.va, b.va]).toEqual(['aceptada', 'aceptada'])
      await unaDescarga()
    })
  })

  describe('cancelar con peticiones pendientes', () => {
    const cancelar = async (): Promise<string> => (await llamar('app:updateCancel')).install.phase
    const bajando = () => vi.waitFor(async () => expect((await estado()).install.received).toBeGreaterThan(0))

    it('AUD589: la segunda se descarga y se cancela; al terminar la comprobación de la primera no empieza otra', async () => {
      frenarZip = true
      const s = retener()
      await conAviso()
      await s.llega(0)
      const a = pedir()
      await s.llega(1)
      const b = pedir()
      await s.llega(2)
      await s.soltar(2)
      await b.fin
      await bajando()
      expect(await cancelar()).toBe('cancelled')
      frenarZip = false
      const previas = pedidos.length
      await s.soltar(1)
      await a.fin
      await s.soltar(0)
      expect((await estado()).install.phase).toBe('cancelled')
      expect(pedidos).toHaveLength(previas)
      expect(temporales()).toEqual([])
    })

    it('cancelar antes de que empiece: no descarga, y volver a pedirla sí, una sola vez', async () => {
      const s = retener()
      await conAviso()
      await s.llega(0)
      const a = pedir()
      await s.llega(1)
      expect(await cancelar()).toBe('idle')
      const b = pedir()
      await s.llega(2)
      await s.soltar(1)
      expect(pedidos).toEqual([AVISO])
      await s.soltar(2)
      await Promise.all([a.fin, b.fin])
      expect(b.va).toBe('aceptada')
      await vi.waitFor(async () => expect((await estado()).install.phase).toBe('ready'))
      await s.soltar(0)
      await unaDescarga()
    })

    it('cancelar antes de que empiece y no volver a pedirla: ninguna descarga', async () => {
      const s = retener()
      await conAviso()
      await s.llega(0)
      const a = pedir()
      await s.llega(1)
      await cancelar()
      await s.soltar(0)
      await s.soltar(1)
      await a.fin
      expect((await estado()).install.phase).toBe('idle')
      expect(pedidos).toEqual([AVISO])
    })

    it('volver a pedirla nada más cancelar, con lo anterior aún recogiéndose: llega a estar lista', async () => {
      frenarZip = true
      await conAviso()
      await llamar('app:updateDownload')
      await bajando()
      frenarZip = false
      expect(await cancelar()).toBe('cancelled')
      await llamar('app:updateDownload')
      await vi.waitFor(async () => expect((await estado()).install.phase).toBe('ready'))
      expect(leer(`${PREPARADA}\\Lazunox.exe`)).toBe('MZ-app-2.1.0')
      expect(pedidos).toEqual([AVISO, ...DESCARGA, ...DESCARGA])
    })

    it('volver a pedirla tras cancelar durante la extracción: espera a que acabe y llega a estar lista', async () => {
      const tar = Promise.withResolvers<void>()
      T.frenarTar = tar.promise
      await conAviso()
      await llamar('app:updateDownload')
      const extracciones = () => T.spawns.filter((s) => s.cmd.endsWith('tar.exe')).length
      await vi.waitFor(() => expect(extracciones()).toBe(1))
      expect(await cancelar()).toBe('cancelled')
      const b = pedir()
      await vi.waitFor(async () => expect(await installable()).toBe(true))
      expect(pedidos).toEqual([AVISO, ...DESCARGA])
      T.frenarTar = null
      tar.resolve()
      await b.fin
      expect(b.va).toBe('aceptada')
      await vi.waitFor(async () => expect((await estado()).install.phase).toBe('ready'))
      expect(extracciones()).toBe(2)
      expect((await llamar('app:updateInstall')).install.phase).toBe('restarting')
      expect(leer(`${PREPARADA}\\Lazunox.exe`)).toBe('MZ-app-2.1.0')
    })

    it('descartar la que ya está lista y volver a pedirla: la nueva queda entera', async () => {
      await lista()
      expect(await cancelar()).toBe('idle')
      await llamar('app:updateDownload')
      await vi.waitFor(async () => expect((await estado()).install.phase).toBe('ready'))
      await new Promise((r) => setImmediate(r))
      expect((await llamar('app:updateInstall')).install.phase).toBe('restarting')
      expect(leer(`${PREPARADA}\\Lazunox.exe`)).toBe('MZ-app-2.1.0')
    })

    it('si la descarga falla con otra petición pendiente, no se repite sola; al reintentar, sí', async () => {
      const zip = publicado.get(WIN.zipName(NUEVA))!
      publicado.delete(WIN.zipName(NUEVA))
      const s = retener()
      await conAviso()
      await s.llega(0)
      const a = pedir()
      await s.llega(1)
      const b = pedir()
      await s.llega(2)
      await s.soltar(2)
      await b.fin
      await vi.waitFor(async () => expect((await estado()).install).toMatchObject({ phase: 'error', code: 'network' }))
      const previas = pedidos.length
      await s.soltar(1)
      await a.fin
      await s.soltar(0)
      expect((await estado()).install).toMatchObject({ phase: 'error', code: 'network' })
      expect(pedidos).toHaveLength(previas)
      publicado.set(WIN.zipName(NUEVA), zip)
      T.alSondear = null
      await llamar('app:updateDownload')
      await vi.waitFor(async () => expect((await estado()).install.phase).toBe('ready'))
    })
  })

  describe('«Reiniciar ahora»', () => {
    const reiniciar = () => {
      const p = { fase: 'pendiente', fin: Promise.resolve() }
      p.fin = llamar('app:updateInstall').then((s) => void (p.fase = s.install.phase))
      return p
    }
    const sinReemplazo = (): void => {
      expect(reemplazos()).toEqual([])
      expect(T.app.quits).toBe(0)
      expect(T.macSwaps).toBe(0)
      expect(existe(`${DATOS}\\update\\run`)).toBe(false)
      expect(leer(`${INSTALADA}\\Lazunox.exe`)).toBe('MZ-app-2.0.0')
      expect(pedidos).toEqual([AVISO, ...DESCARGA])
    }

    it.each([
      ['otra carpeta registrada', () => void (registro = OTRA)],
      ['sin registro del instalador', () => void (registro = '')],
      ['sin permiso de escritura', () => void T.readOnly.add(T.path.win32.dirname(INSTALADA))]
    ])('AUD589: la carpeta ya no vale (%s): no reemplaza ni cierra, y al arreglarlo se puede reintentar', async (_caso, romper) => {
      await lista()
      romper()
      const s = await llamar('app:updateInstall')
      expect(s).toMatchObject({ installable: false, install: { phase: 'error', code: 'location' } })
      sinReemplazo()
      expect(temporales()).toEqual([])
      await expect(llamar('app:updateDownload')).rejects.toThrow()
      sinReemplazo()
      registro = VALIDA
      T.readOnly.clear()
      await llamar('app:updateDownload')
      await vi.waitFor(async () => expect((await estado()).install.phase).toBe('ready'))
      expect((await llamar('app:updateInstall')).install.phase).toBe('restarting')
      expect([reemplazos().length, T.app.quits]).toEqual([1, 1])
    })

    it('la carpeta deja de valer mientras se verifica el paquete: no reemplaza', async () => {
      await lista()
      const p = reiniciar()
      registro = OTRA
      await p.fin
      expect((await estado()).install).toMatchObject({ phase: 'error', code: 'location' })
      sinReemplazo()
    })

    it.each([
      ['termina antes la segunda', [1, 0]],
      ['termina antes la primera', [0, 1]]
    ])('dos pulsaciones y la carpeta deja de valer entre ellas (%s): no reemplaza', async (_caso, orden) => {
      await lista()
      const s = retener()
      const a = reiniciar()
      await s.llega(0)
      registro = OTRA
      const b = reiniciar()
      await s.llega(1)
      for (const i of orden) await s.soltar(i)
      await Promise.all([a.fin, b.fin])
      expect((await estado()).install).toMatchObject({ phase: 'error', code: 'location' })
      sinReemplazo()
    })

    it.each([
      ['termina antes la segunda', [1, 0]],
      ['termina antes la primera', [0, 1]]
    ])('dos pulsaciones con la carpeta válida (%s): un solo reemplazo y un solo cierre', async (_caso, orden) => {
      await lista()
      const s = retener()
      const a = reiniciar()
      await s.llega(0)
      const b = reiniciar()
      await s.llega(1)
      for (const i of orden) await s.soltar(i)
      await Promise.all([a.fin, b.fin])
      await vi.waitFor(async () => expect((await estado()).install.phase).toBe('restarting'))
      expect([reemplazos().length, T.app.quits]).toEqual([1, 1])
      expect(temporales()).toEqual([])
    })

    it('dos pulsaciones seguidas: un solo reemplazo y un solo cierre', async () => {
      await lista()
      await Promise.all([llamar('app:updateInstall'), llamar('app:updateInstall')])
      expect((await estado()).install.phase).toBe('restarting')
      expect([reemplazos().length, T.app.quits]).toEqual([1, 1])
    })

    it('cancelar nada más pulsarlo: no reemplaza ni cierra', async () => {
      await lista()
      const p = llamar('app:updateInstall')
      expect((await llamar('app:updateCancel')).install.phase).toBe('idle')
      await p
      expect((await estado()).install.phase).toBe('idle')
      sinReemplazo()
    })

    it('cancelar mientras se comprueba: no reemplaza ni cierra, y se puede volver a descargar e instalar', async () => {
      await lista()
      const s = retener()
      const p = reiniciar()
      await s.llega(0)
      expect((await llamar('app:updateCancel')).install.phase).toBe('idle')
      await s.soltar(0)
      await p.fin
      expect((await estado()).install.phase).toBe('idle')
      sinReemplazo()
      T.alSondear = null
      await llamar('app:updateDownload')
      await vi.waitFor(async () => expect((await estado()).install.phase).toBe('ready'))
      expect((await llamar('app:updateInstall')).install.phase).toBe('restarting')
      expect([reemplazos().length, T.app.quits]).toEqual([1, 1])
    })

    it('cancelar mientras se comprueba y volver a descargar enseguida: la petición antigua no toca la nueva', async () => {
      await lista()
      const s = retener()
      const p = reiniciar()
      await s.llega(0)
      await llamar('app:updateCancel')
      const b = pedir()
      await s.llega(1)
      registro = OTRA
      await s.soltar(1)
      await b.fin
      await vi.waitFor(async () => expect((await estado()).install.phase).toBe('ready'))
      await s.soltar(0)
      await p.fin
      expect((await estado()).install.phase).toBe('ready')
      expect([reemplazos().length, T.app.quits]).toEqual([0, 0])
    })
  })

  describe('«Buscar ahora» vuelve a comprobar la carpeta', () => {
    const buscar = () => {
      const p = { installable: null as boolean | null, fin: Promise.resolve() }
      p.fin = llamar('app:checkUpdates').then((s) => void (p.installable = s.installable))
      return p
    }
    /** Todo lo pedido a la red menos las consultas de versión. */
    const descargas = (): string[] => pedidos.filter((u) => u !== AVISO)
    const ORDENES: [string, number[]][] = [
      ['termina antes la segunda', [1, 0]],
      ['termina antes la primera', [0, 1]]
    ]
    /** Lista, y con la carpeta rota al pulsar «Reiniciar ahora». */
    async function falla(): Promise<void> {
      await lista()
      registro = OTRA
      expect((await llamar('app:updateInstall')).install).toMatchObject({ phase: 'error', code: 'location' })
    }

    it('AUD590: tras arreglarla se puede reintentar, y no descarga hasta que se pide', async () => {
      await falla()
      registro = VALIDA
      const s = await llamar('app:checkUpdates')
      expect(s).toMatchObject({ installable: true, latest: { version: NUEVA }, install: { phase: 'error', code: 'location' } })
      expect(await estado()).toEqual(s)
      expect(descargas()).toEqual(DESCARGA)
      expect(temporales()).toEqual([])
      await llamar('app:updateDownload')
      await vi.waitFor(async () => expect((await estado()).install.phase).toBe('ready'))
      expect(descargas()).toEqual([...DESCARGA, ...DESCARGA])
      expect((await llamar('app:updateInstall')).install.phase).toBe('restarting')
      expect([reemplazos().length, T.app.quits]).toEqual([1, 1])
    })

    it('si sigue sin valer, sigue sin ofrecerse', async () => {
      await falla()
      for (let i = 0; i < 2; i++)
        expect(await llamar('app:checkUpdates')).toMatchObject({ installable: false, install: { phase: 'error', code: 'location' } })
      expect(descargas()).toEqual(DESCARGA)
      expect([reemplazos().length, T.app.quits]).toEqual([0, 0])
    })

    it('si dejó de valer sin haber fallado nada, deja de ofrecerse', async () => {
      await conAviso()
      await vi.waitFor(async () => expect(await installable()).toBe(true))
      registro = OTRA
      expect(await llamar('app:checkUpdates')).toMatchObject({ installable: false, install: { phase: 'idle' } })
      expect(descargas()).toEqual([])
    })

    it('sin conexión también se recupera, con la versión que ya se conocía', async () => {
      await falla()
      registro = VALIDA
      vi.stubGlobal('fetch', async () => Promise.reject(new Error('sin red')))
      expect(await llamar('app:checkUpdates')).toMatchObject({ installable: true, latest: { version: NUEVA } })
      // Tras el fallo no se vuelve a preguntar en un rato, pero la carpeta sí se mira.
      registro = OTRA
      expect((await llamar('app:checkUpdates')).installable).toBe(false)
    })

    it.each(ORDENES)('dos búsquedas y la carpeta se arregla entre ellas (%s): las dos la ofrecen', async (_caso, orden) => {
      await falla()
      const s = retener()
      const a = buscar()
      await s.llega(0)
      registro = VALIDA
      const b = buscar()
      await s.llega(1)
      for (const i of orden) await s.soltar(i)
      await Promise.all([a.fin, b.fin])
      expect([a.installable, b.installable, await installable()]).toEqual([true, true, true])
      expect(descargas()).toEqual(DESCARGA)
    })

    it.each(ORDENES)('dos búsquedas y la carpeta deja de valer entre ellas (%s): ninguna la ofrece', async (_caso, orden) => {
      await conAviso()
      await vi.waitFor(async () => expect(await installable()).toBe(true))
      const s = retener()
      const a = buscar()
      await s.llega(0)
      registro = OTRA
      const b = buscar()
      await s.llega(1)
      for (const i of orden) await s.soltar(i)
      await Promise.all([a.fin, b.fin])
      expect([a.installable, b.installable, await installable()]).toEqual([false, false, false])
      expect(descargas()).toEqual([])
    })

    it.each(ORDENES)('con una descarga pendiente y cancelada (%s): la búsqueda no la revive', async (_caso, orden) => {
      await conAviso()
      await vi.waitFor(async () => expect(await installable()).toBe(true))
      const s = retener()
      const a = pedir()
      await s.llega(0)
      const b = buscar()
      await s.llega(1)
      await llamar('app:updateCancel')
      for (const i of orden) await s.soltar(i)
      await Promise.all([a.fin, b.fin])
      expect(await estado()).toMatchObject({ installable: true, install: { phase: 'idle' } })
      expect(descargas()).toEqual([])
    })

    it.each(ORDENES)('con una descarga pendiente sin cancelar (%s): descarga una sola vez', async (_caso, orden) => {
      await conAviso()
      await vi.waitFor(async () => expect(await installable()).toBe(true))
      const s = retener()
      const a = pedir()
      await s.llega(0)
      const b = buscar()
      await s.llega(1)
      for (const i of orden) await s.soltar(i)
      await Promise.all([a.fin, b.fin])
      expect(a.va).toBe('aceptada')
      await vi.waitFor(async () => expect((await estado()).install.phase).toBe('ready'))
      expect(descargas()).toEqual(DESCARGA)
    })

    it('cancelar el error mientras busca: queda la oferta normal, sin descargar', async () => {
      await falla()
      registro = VALIDA
      const s = retener()
      const b = buscar()
      await s.llega(0)
      expect((await llamar('app:updateCancel')).install.phase).toBe('idle')
      await s.soltar(0)
      await b.fin
      expect(await estado()).toMatchObject({ available: true, installable: true, install: { phase: 'idle' } })
      expect(descargas()).toEqual(DESCARGA)
    })

    it('durante una descarga no la toca, y se puede cancelar', async () => {
      frenarZip = true
      await conAviso()
      await llamar('app:updateDownload')
      await vi.waitFor(async () => expect((await estado()).install.received).toBeGreaterThan(0))
      expect((await llamar('app:checkUpdates')).install.phase).toBe('downloading')
      expect(descargas()).toEqual(DESCARGA)
      expect((await llamar('app:updateCancel')).install.phase).toBe('cancelled')
      expect((await llamar('app:checkUpdates')).install.phase).toBe('cancelled')
      expect(descargas()).toEqual(DESCARGA)
    })

    it.each(ORDENES)('ve la carpeta rota mientras «Reiniciar ahora» la comprobaba (%s): no reemplaza', async (_caso, orden) => {
      await lista()
      const s = retener()
      const r = llamar('app:updateInstall')
      await s.llega(0)
      registro = OTRA
      const b = buscar()
      await s.llega(1)
      for (const i of orden) await s.soltar(i)
      await Promise.all([r, b.fin])
      expect((await estado()).install).toMatchObject({ phase: 'error', code: 'location' })
      expect([reemplazos().length, T.app.quits]).toEqual([0, 0])
    })
  })

  describe('el sistema no contesta al comprobar la carpeta', () => {
    const RELOJ = { toFake: ['setTimeout', 'clearTimeout'] as ('setTimeout' | 'clearTimeout')[] }
    const PLAZO = 10_000
    const pasar = async (ms: number): Promise<void> => {
      await vi.advanceTimersByTimeAsync(ms)
      await new Promise((r) => setImmediate(r))
    }
    /** Pulsa un botón y deja a mano cómo va, sin esperarlo. */
    const pulsar = (canal: string) => {
      const p = { va: 'pendiente', fin: Promise.resolve(null as UpdateState | null) }
      p.fin = llamar(canal).then(
        (s) => ((p.va = 'contesta'), s),
        () => ((p.va = 'rechaza'), null)
      )
      return p
    }
    const descargado = (): string[] => pedidos.filter((u) => u !== AVISO)
    afterEach(() => void vi.useRealTimers())
    const cambios = (): number[] => [reemplazos().length, T.app.quits]

    it('«Buscar ahora» contesta al vencer el plazo, retira la oferta, y la respuesta tardía no la devuelve; volver a buscar sí', async () => {
      await conAviso()
      await vi.waitFor(async () => expect((await llamar('app:updateState')).installable).toBe(true))
      vi.useFakeTimers(RELOJ)
      const s = retener()
      const a = pulsar('app:checkUpdates')
      await s.llega(0)
      await pasar(PLAZO - 1)
      expect(a.va).toBe('pendiente')
      await pasar(1)
      expect(a.va).toBe('contesta')
      expect(await a.fin).toMatchObject({ available: true, installable: false, latest: { version: NUEVA }, install: { phase: 'idle' } })
      await s.soltar(0)
      expect((await llamar('app:updateState')).installable).toBe(false)
      const b = pulsar('app:checkUpdates')
      await s.llega(1)
      await s.soltar(1)
      expect((await b.fin)?.installable).toBe(true)
      expect(descargado()).toEqual([])
      expect(vi.getTimerCount()).toBe(0)
    })

    it('descargar: se rechaza al vencer, la respuesta tardía no la empieza, y volver a pedirla descarga una vez', async () => {
      await conAviso()
      await vi.waitFor(async () => expect((await llamar('app:updateState')).installable).toBe(true))
      vi.useFakeTimers(RELOJ)
      const s = retener()
      const a = pulsar('app:updateDownload')
      await s.llega(0)
      await pasar(PLAZO)
      expect(a.va).toBe('rechaza')
      await s.soltar(0)
      expect(await llamar('app:updateState')).toMatchObject({ installable: false, install: { phase: 'idle' } })
      expect(descargado()).toEqual([])
      const b = pulsar('app:updateDownload')
      await s.llega(1)
      await s.soltar(1)
      await b.fin
      expect(b.va).toBe('contesta')
      expect(vi.getTimerCount()).toBe(0)
      vi.useRealTimers()
      await vi.waitFor(async () => expect((await llamar('app:updateState')).install.phase).toBe('ready'))
      expect(descargado()).toEqual(DESCARGA)
    })

    it('descargar y cancelar mientras espera: al vencer no hay error ni descarga, tampoco con la respuesta tardía', async () => {
      await conAviso()
      await vi.waitFor(async () => expect((await llamar('app:updateState')).installable).toBe(true))
      vi.useFakeTimers(RELOJ)
      const s = retener()
      const a = pulsar('app:updateDownload')
      await s.llega(0)
      await llamar('app:updateCancel')
      await pasar(PLAZO)
      expect(a.va).toBe('contesta')
      await s.soltar(0)
      expect((await llamar('app:updateState')).install.phase).toBe('idle')
      expect(descargado()).toEqual([])
      expect(vi.getTimerCount()).toBe(0)
    })

    it('una búsqueda posterior sin respuesta no deja colgada la descarga: ante la duda, no descarga', async () => {
      await conAviso()
      await vi.waitFor(async () => expect((await llamar('app:updateState')).installable).toBe(true))
      vi.useFakeTimers(RELOJ)
      const s = retener()
      const a = pulsar('app:updateDownload')
      await s.llega(0)
      const b = pulsar('app:checkUpdates')
      await s.llega(1)
      await s.soltar(0)
      await pasar(PLAZO)
      expect([a.va, b.va]).toEqual(['rechaza', 'contesta'])
      await s.soltar(1)
      expect(await llamar('app:updateState')).toMatchObject({ installable: false, install: { phase: 'idle' } })
      expect(descargado()).toEqual([])
      expect(vi.getTimerCount()).toBe(0)
    })

    it('la primera no contesta y la segunda sí: vale la segunda, y ni el plazo ni la respuesta tardía de la primera la cambian', async () => {
      await conAviso()
      await vi.waitFor(async () => expect((await llamar('app:updateState')).installable).toBe(true))
      vi.useFakeTimers(RELOJ)
      const s = retener()
      const a = pulsar('app:checkUpdates')
      await s.llega(0)
      const b = pulsar('app:checkUpdates')
      await s.llega(1)
      await s.soltar(1)
      expect((await b.fin)?.installable).toBe(true)
      await pasar(PLAZO)
      expect(a.va).toBe('contesta')
      expect((await a.fin)?.installable).toBe(true)
      await s.soltar(0)
      expect((await llamar('app:updateState')).installable).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('«Reiniciar ahora»: al vencer no reemplaza ni cierra, tampoco con la respuesta tardía; buscar permite reintentar', async () => {
      await lista()
      vi.useFakeTimers(RELOJ)
      const s = retener()
      const a = pulsar('app:updateInstall')
      await s.llega(0)
      await pasar(PLAZO)
      expect(a.va).toBe('contesta')
      await s.soltar(0)
      expect(await llamar('app:updateState')).toMatchObject({ installable: false, install: { phase: 'error', code: 'location' } })
      expect(cambios()).toEqual([0, 0])
      const b = pulsar('app:checkUpdates')
      await s.llega(1)
      await s.soltar(1)
      expect(await b.fin).toMatchObject({ installable: true, install: { phase: 'error', code: 'location' } })
      expect(descargado()).toEqual(DESCARGA)
      expect(cambios()).toEqual([0, 0])
      expect(vi.getTimerCount()).toBe(0)
    })

    it('«Reiniciar ahora» y cancelar mientras espera: al vencer no queda error, reemplazo ni cierre', async () => {
      await lista()
      vi.useFakeTimers(RELOJ)
      const s = retener()
      const a = pulsar('app:updateInstall')
      await s.llega(0)
      await llamar('app:updateCancel')
      await pasar(PLAZO)
      expect(a.va).toBe('contesta')
      await s.soltar(0)
      expect((await llamar('app:updateState')).install.phase).toBe('idle')
      expect(cambios()).toEqual([0, 0])
      expect(vi.getTimerCount()).toBe(0)
    })

    it('al arrancar: pasado el plazo no se ofrece aunque conteste después; «Buscar ahora» lo recupera', async () => {
      vi.useFakeTimers(RELOJ)
      const s = retener()
      await conAviso()
      await s.llega(0)
      await pasar(PLAZO)
      await s.soltar(0)
      expect(await llamar('app:updateState')).toMatchObject({ available: true, installable: false })
      const b = pulsar('app:checkUpdates')
      await s.llega(1)
      await s.soltar(1)
      expect((await b.fin)?.installable).toBe(true)
      expect(descargado()).toEqual([])
    })

    it('reg.exe no contesta: igual, y su respuesta tardía no reactiva nada', async () => {
      await conAviso()
      await vi.waitFor(async () => expect((await llamar('app:updateState')).installable).toBe(true))
      vi.useFakeTimers(RELOJ)
      const reg = Promise.withResolvers<void>()
      T.frenarReg = reg.promise
      const a = pulsar('app:checkUpdates')
      await pasar(PLAZO)
      expect(a.va).toBe('contesta')
      const s = retener()
      reg.resolve()
      await s.llega(0)
      await s.soltar(0)
      expect((await llamar('app:updateState')).installable).toBe(false)
      expect(temporales()).toEqual([])
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  it('no vale lo comprobado antes: cada petición vuelve a mirar la carpeta', async () => {
    await conAviso()
    await vi.waitFor(async () => expect(await installable()).toBe(true))
    registro = OTRA
    await expect(llamar('app:updateDownload')).rejects.toThrow()
    await sinDescarga()
    registro = VALIDA
    await llamar('app:updateDownload')
    await unaDescarga()
  })
})

describe('actualizador de Windows: instalación', () => {
  it('descarga solo los archivos de Windows y deja la versión nueva al lado, sin tocar la instalada', async () => {
    await lista()
    expect(pedidos.filter((u) => u.includes('/download/'))).toEqual(
      ['update-win32-x64.json', 'update-win32-x64.json.sig', 'Lazunox-2.1.0-win32-x64.zip'].map(
        (n) => `https://github.com/o/r/releases/download/v2.1.0/${n}`
      )
    )
    expect(T.progress.map((s) => s.phase)).toEqual(expect.arrayContaining(['downloading', 'verifying', 'ready']))
    expect(leer(`${PREPARADA}\\Lazunox.exe`)).toBe('MZ-app-2.1.0')
    expect(leer(`${INSTALADA}\\Lazunox.exe`)).toBe('MZ-app-2.0.0')
    expect(reemplazos()).toEqual([])
    expect(T.app.quits).toBe(0)
  })

  it('«Reiniciar ahora» lanza swap.ps1 con las rutas de Windows y cierra la app; nunca el script del Mac', async () => {
    await lista()
    expect((await llamar('app:updateInstall')).install.phase).toBe('restarting')
    const [r, ...mas] = reemplazos()
    expect(mas).toEqual([])
    expect(r.cmd).toBe(`${INSTALADA}${PYTHON}`)
    expect(r.opts.cwd).toBe('C:\\Windows')
    const ps = r.args.slice(r.args.indexOf('-c') + 2)
    expect(ps[0]).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
    const script = ps[ps.indexOf('-File') + 1]
    expect(script).toMatch(/^C:\\Users\\Persona\\AppData\\Roaming\\Lazunox\\update\\run\\swap-2\.1\.0-[0-9a-f]{12}\.ps1$/)
    expect(leer(script)).toBe(T.fs.readFileSync(SWAP_PS1, 'utf8'))
    expect(ps.slice(ps.indexOf('-File') + 2)).toEqual([
      ...['-AppPid', String(process.pid)],
      ...['-Target', INSTALADA],
      ...['-Staged', PREPARADA],
      ...['-Bak', `${PERSONA}\\AppData\\Local\\Programs\\.Lazunox.bak-2.0.0`],
      ...['-MarkerDir', `${DATOS}\\update`],
      ...['-Version', NUEVA]
    ])
    expect(T.app.quits).toBe(1)
    expect(T.macSwaps).toBe(0)
  })

  it('si el reemplazo no arranca, la app sigue abierta y lo dice', async () => {
    lanzador = 1
    await lista()
    expect((await llamar('app:updateInstall')).install).toMatchObject({ phase: 'error', code: 'install' })
    expect(T.app.quits).toBe(0)
    expect(leer(`${INSTALADA}\\Lazunox.exe`)).toBe('MZ-app-2.0.0')
  })

  it('si lo preparado cambia después de verificarlo, no se lanza', async () => {
    await lista()
    escribir(`${PREPARADA}\\resources\\opencode\\opencode.exe`, 'MZ-otro-motor')
    expect((await llamar('app:updateInstall')).install.phase).toBe('error')
    expect(reemplazos()).toEqual([])
    expect(T.app.quits).toBe(0)
  })

  it('cancelar a mitad de la descarga la detiene y no deja restos', async () => {
    frenarZip = true
    await conAviso()
    await vi.waitFor(async () => expect((await estado()).installable).toBe(true))
    await llamar('app:updateDownload')
    await vi.waitFor(async () => expect((await estado()).install.received).toBeGreaterThan(0))
    expect((await llamar('app:updateCancel')).install.phase).toBe('cancelled')
    await vi.waitFor(() => expect(existe(`${DATOS}\\update\\staging\\${NUEVA}`)).toBe(false))
    expect(existe(PREPARADA)).toBe(false)
    expect(T.spawns.filter((s) => s.cmd.endsWith('tar.exe'))).toEqual([])
  })

  it('sin empaquetar llega a estar lista, pero nunca reemplaza nada', async () => {
    T.app.packaged = false
    vi.stubEnv('LAZUNOX_TEST_RELEASES_API', 'http://127.0.0.1:9')
    vi.stubEnv('LAZUNOX_TEST_UPDATE_PUBKEY', T.publicKey)
    vi.stubEnv('LAZUNOX_TEST_UPDATE_INSTALL_DIR', INSTALADA)
    await lista()
    expect((await llamar('app:updateInstall')).install).toMatchObject({ phase: 'error', code: 'location' })
    expect(reemplazos()).toEqual([])
    expect(T.app.quits).toBe(0)
  })
})

describe('actualizador de Windows: al volver a abrir', () => {
  const resultado = (o: object): void => escribir(`${DATOS}\\update\\result.json`, JSON.stringify({ version: NUEVA, error: '', ...o }))

  it('una actualización a medias no se puede sobrescribir y el fallo posterior queda protegido', async () => {
    const backup = T.path.win32.join(T.path.win32.dirname(INSTALADA), '.Lazunox.bak-' + ACTUAL)
    T.fs.mkdirSync(T.real(backup))
    resultado({ ok: false, rolledBack: false, error: 'swap-pending', swapPid: process.pid })
    await arrancar()
    expect(await llamar('app:checkUpdates')).toMatchObject({ installable: false, install: { phase: 'idle' } })
    await expect(llamar('app:updateDownload')).rejects.toThrow()
    expect(existe(`${DATOS}\\update\\result.json`)).toBe(true)
    resultado({ ok: false, rolledBack: false, error: 'restore-failed' })
    expect(await llamar('app:checkUpdates')).toMatchObject({ installable: false, install: { code: 'restore-failed' } })
    expect(existe(backup)).toBe(true)
    expect(reemplazos()).toEqual([])
  })

  it('ante un registro ilegible y un respaldo, la descarga sigue bloqueada', async () => {
    const backup = T.path.win32.join(T.path.win32.dirname(INSTALADA), '.Lazunox.bak-' + ACTUAL)
    T.fs.mkdirSync(T.real(backup))
    escribir(`${DATOS}\\update\\result.json`, '{')
    await arrancar()
    expect(await llamar('app:checkUpdates')).toMatchObject({ installable: false, install: { code: 'restore-failed' } })
    await expect(llamar('app:updateDownload')).rejects.toThrow()
    expect(leer(`${DATOS}\\update\\result.json`)).toBe('{')
  })

  it('si no se recuperó la versión anterior, conserva el aviso y evita otro intento mientras exista el respaldo', async () => {
    const backup = T.path.win32.join(T.path.win32.dirname(INSTALADA), '.Lazunox.bak-' + ACTUAL)
    T.fs.mkdirSync(T.real(backup))
    resultado({ ok: false, rolledBack: false, error: 'restore-failed' })
    for (let n = 0; n < 2; n++) {
      await arrancar()
      expect(await llamar('app:checkUpdates')).toMatchObject({ installable: false, install: { code: 'restore-failed' } })
      await llamar('app:updateCancel')
      await expect(llamar('app:updateDownload')).rejects.toThrow()
      expect(existe(`${DATOS}\\update\\result.json`)).toBe(true)
      expect(existe(backup)).toBe(true)
    }
    T.fs.rmdirSync(T.real(backup))
    await arrancar()
    expect((await llamar('app:checkUpdates')).installable).toBe(true)
    expect(existe(`${DATOS}\\update\\result.json`)).toBe(false)
    expect(reemplazos()).toEqual([])
  })

  it('si swap.ps1 volvió atrás, lo dice una sola vez y se puede reintentar', async () => {
    resultado({ ok: false, rolledBack: true, error: 'boot-timeout' })
    await arrancar()
    const { install } = await estado()
    expect(install).toMatchObject({ phase: 'error', code: 'rolled-back', version: NUEVA })
    expect(installErrorText(install.code)).toMatch(/anterior/)
    expect(existe(`${DATOS}\\update\\result.json`)).toBe(false)
    await lista()
    await arrancar()
    expect((await estado()).install.phase).toBe('idle')
  })

  it('si no llegó a cambiar nada, dice que no se pudo instalar', async () => {
    resultado({ ok: false, rolledBack: false, error: 'backup-failed' })
    await arrancar()
    expect((await estado()).install).toMatchObject({ phase: 'error', code: 'install' })
  })

  it.each([
    ['la instalada es la que corre: trae la ventana al frente', ACTUAL, true],
    ['el resultado es de otra versión: no la trae', NUEVA, false]
  ])('%s', async (_caso, version, alFrente) => {
    resultado({ ok: true, rolledBack: false, version })
    await arrancar()
    const { consumeJustUpdated } = await import('../update/front')
    expect(consumeJustUpdated()).toBe(alFrente)
    expect((await estado()).install.phase).toBe('idle')
  })
})

describe('actualizador de Windows: motor', () => {
  it('cada carpeta usa su propio motor: el nuevo tras reemplazar y el anterior tras volver atrás', async () => {
    await lista()
    const { bundledOpencodePath } = await import('../opencode/server')
    const { pickOpencode } = await import('../opencode/binary')
    const motor = (app: string): string => {
      const bundled = bundledOpencodePath({ isPackaged: true, resourcesPath: `${app}\\resources`, platform: 'win32' })
      expect(bundled).toBe(`${app}\\resources\\opencode\\opencode.exe`)
      return leer(pickOpencode({ findCli: () => null, bundled, isExecutable: () => true })!.path)
    }
    expect(motor(INSTALADA)).toBe('MZ-motor-2.0.0')
    expect(motor(PREPARADA)).toBe('MZ-motor-2.1.0')
    // Lo que hace swap.ps1 es renombrar las carpetas enteras; aquí se renombran igual para ver qué motor queda en la instalada.
    const mover = (a: string, b: string): void => T.fs.renameSync(T.real(a), T.real(b))
    const copia = `${PERSONA}\\AppData\\Local\\Programs\\.Lazunox.bak-2.0.0`
    mover(INSTALADA, copia)
    mover(PREPARADA, INSTALADA)
    expect(motor(INSTALADA)).toBe('MZ-motor-2.1.0')
    mover(INSTALADA, `${PERSONA}\\AppData\\Local\\Programs\\.Lazunox.failed-2.1.0`)
    mover(copia, INSTALADA)
    expect(motor(INSTALADA)).toBe('MZ-motor-2.0.0')
  })

  it('un paquete sin motor se rechaza antes de extraerlo', async () => {
    const src = T.path.join(T.disk, 'publicacion', 'win-unpacked')
    T.fs.rmSync(T.path.join(src, 'resources', 'opencode', 'opencode.exe'))
    const zipPath = T.path.join(T.disk, 'publicacion', 'sin-motor.zip')
    lib.buildWinZip(src, zipPath)
    const zip = T.fs.readFileSync(zipPath)
    const m = JSON.parse(publicado.get(WIN.manifestName)!.toString()) as { zip: object }
    m.zip = { ...m.zip, size: zip.length, sha256: T.crypto.createHash('sha256').update(zip).digest('hex') }
    const bytes = lib.manifestBytes(m)
    publicado.set(WIN.manifestName, bytes).set(WIN.manifestSigName, Buffer.from(lib.signBytes(bytes, T.privateKey)))
    publicado.set(WIN.zipName(NUEVA), zip)
    await conAviso()
    await vi.waitFor(async () => expect((await estado()).installable).toBe(true))
    await llamar('app:updateDownload')
    await vi.waitFor(async () => expect((await estado()).install).toMatchObject({ phase: 'error', code: 'zip' }))
    expect(T.spawns.filter((s) => s.cmd.endsWith('tar.exe'))).toEqual([])
    expect(leer(`${INSTALADA}\\resources\\opencode\\opencode.exe`)).toBe('MZ-motor-2.0.0')
  })
})
