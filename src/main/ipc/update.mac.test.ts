// Actualizador del Mac en el proceso principal: petición de descarga, cancelar y «Reiniciar ahora» cuando las comprobaciones se cruzan.
// Corre el código real de `registerUpdateHandlers` y `UpdateInstaller`. Son dobles la red, los programas del sistema, el permiso de
// escritura en /Applications y el lanzador del reemplazo: aquí nunca se ejecuta `swap.sh` ni se toca una app instalada.
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMain } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateState } from '@shared/update-check'

const APP = '/Applications/Lazunox.app'
const NUEVA = '2.1.0'
const ZIP = Buffer.alloc(3000, 7)

const H = vi.hoisted(() => ({
  datos: '',
  appRecuperada: '',
  clave: '',
  enAplicaciones: true,
  escribible: true,
  quits: 0,
  swaps: [] as { app: string; version: string; currentApp: string }[],
  handlers: new Map<string, (payload?: unknown) => unknown>(),
  /** Retiene la respuesta de la comprobación de /Applications; lo que responde ya está decidido al llegar. */
  alComprobar: null as (() => Promise<void>) | null
}))
vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getVersion: () => '2.0.0',
    getPath: (n: string) => (n === 'exe' ? '/Applications/Lazunox.app/Contents/MacOS/Lazunox' : H.datos),
    isInApplicationsFolder: () => H.enAplicaciones,
    once: () => undefined,
    quit: () => void H.quits++
  }
}))
vi.mock('../store', () => ({ settingsStore: { get: () => ({ checkUpdates: true }), onChange: () => undefined } }))
vi.mock('./handle', () => ({
  handle: (_ipc: unknown, channel: string, fn: (payload?: unknown) => unknown) => void H.handlers.set(channel, fn),
  broadcast: () => undefined
}))
vi.mock('@shared/brand', async (original) => ({
  ...(await original<typeof import('@shared/brand')>()),
  RELEASES_REPO: 'o/r',
  get UPDATE_PUBLIC_KEY() {
    return H.clave
  }
}))
vi.mock('node:child_process', () => {
  const no = (): never => {
    throw new Error('esta prueba no ejecuta programas')
  }
  return { spawn: no, execFile: no, spawnSync: no, execFileSync: no, default: { spawn: no } }
})
vi.mock('../update/swap', async (original) => ({
  ...(await original<typeof import('../update/swap')>()),
  currentAppRealPath: () => H.appRecuperada || '/Applications/Lazunox.app',
  startSwap: (d: { ctx: { currentApp: string }; quit: () => void }, app: string, version: string) => {
    H.swaps.push({ app, version, currentApp: d.ctx.currentApp })
    d.quit()
  }
}))
vi.mock('../update/installer', async (original) => ({
  ...(await original<typeof import('../update/installer')>()),
  canWrite: async (p: string) => {
    const ok = H.escribible
    if (p === '/Applications') await H.alComprobar?.()
    return ok
  },
  nodeRun: async (cmd: string, args: string[]) => {
    const r = (stdout = '', stderr = '') => ({ code: 0, stdout, stderr })
    if (cmd === '/usr/bin/zipinfo') return r(args[0] === '-1' ? 'Lazunox.app/\n' : '1 files, 5000 bytes uncompressed\n')
    if (cmd === '/usr/bin/ditto') {
      mkdirSync(join(args[3], 'Lazunox.app', 'Contents'), { recursive: true })
      writeFileSync(join(args[3], 'Lazunox.app', 'Contents', 'Info.plist'), 'x')
      return r()
    }
    if (cmd === '/usr/bin/codesign') return r('', 'Identifier=cl.bentec.lazunox\n')
    if (cmd === '/usr/bin/plutil') return r(args[1] === 'CFBundleIdentifier' ? 'cl.bentec.lazunox' : '2.1.0')
    return cmd === '/usr/bin/xattr' ? r() : { code: 127, stdout: '', stderr: '' }
  }
}))

let pedidos: string[]
const AVISO = 'https://api.github.com/repos/o/r/releases/latest'
const DESCARGA = ['update.json', 'update.json.sig', `Lazunox-${NUEVA}-arm64.zip`].map(
  (n) => `https://github.com/o/r/releases/download/v${NUEVA}/${n}`
)
const llamar = async (c: string): Promise<UpdateState> => (await H.handlers.get(c)!()) as UpdateState
const install = async () => (await llamar('app:updateState')).install
const fase = async (): Promise<string> => (await install()).phase
const previo = {
  platform: Object.getOwnPropertyDescriptor(process, 'platform')!,
  arch: Object.getOwnPropertyDescriptor(process, 'arch')!,
  resourcesPath: Object.getOwnPropertyDescriptor(process, 'resourcesPath')
}

/** Retiene las comprobaciones de /Applications en orden de llegada. */
function retener() {
  const nueva = () => ({ llega: Promise.withResolvers<void>(), sigue: Promise.withResolvers<void>() })
  const todas: ReturnType<typeof nueva>[] = []
  const n = (i: number) => (todas[i] ??= nueva())
  let siguiente = 0
  H.alComprobar = () => {
    const s = n(siguiente++)
    s.llega.resolve()
    return s.sigue.promise
  }
  return {
    llega: (i: number) => n(i).llega.promise,
    soltar: async (i: number) => {
      n(i).sigue.resolve()
      await new Promise((r) => setImmediate(r))
    }
  }
}
async function conAviso(): Promise<void> {
  vi.resetModules()
  H.handlers.clear()
  const { registerUpdateHandlers } = await import('./update')
  const checker = registerUpdateHandlers({} as IpcMain)
  checker.stop()
  // La búsqueda que hace la app sola: no vuelve a comprobar la carpeta, eso es de «Buscar ahora».
  await checker.check(false)
}
async function lista(): Promise<void> {
  await conAviso()
  await llamar('app:updateDownload')
  await vi.waitFor(async () => expect(await fase()).toBe('ready'))
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { ...previo.platform, value: 'darwin' })
  Object.defineProperty(process, 'arch', { ...previo.arch, value: 'arm64' })
  Object.defineProperty(process, 'resourcesPath', { configurable: true, value: `${APP}/Contents/Resources` })
  H.datos = realpathSync(mkdtempSync(join(tmpdir(), 'lazunox-mac-')))
  H.appRecuperada = ''
  H.enAplicaciones = H.escribible = true
  H.quits = H.swaps.length = 0
  H.alComprobar = null
  pedidos = []
  const k = generateKeyPairSync('ed25519')
  H.clave = k.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  const manifest = Buffer.from(
    JSON.stringify({
      schema: 1,
      appId: 'cl.bentec.lazunox',
      version: NUEVA,
      tag: `v${NUEVA}`,
      platform: 'darwin-arm64',
      keyId: 'lazunox-1',
      zip: { name: `Lazunox-${NUEVA}-arm64.zip`, size: ZIP.length, sha256: createHash('sha256').update(ZIP).digest('hex') },
      publishedAt: '2026-12-27T12:00:00Z'
    })
  )
  const archivos = [manifest, Buffer.from(sign(null, manifest, k.privateKey).toString('base64')), ZIP]
  vi.stubGlobal('fetch', async (url: string | URL) => {
    const u = String(url)
    pedidos.push(u)
    if (u === AVISO)
      return Response.json({
        tag_name: `v${NUEVA}`,
        html_url: `https://github.com/o/r/releases/tag/v${NUEVA}`,
        draft: false,
        prerelease: false
      })
    const body = archivos[DESCARGA.indexOf(u)]
    return body
      ? new Response(new Uint8Array(body), { headers: { 'content-length': String(body.length) } })
      : new Response('no', { status: 404 })
  })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => {
  Object.defineProperty(process, 'platform', previo.platform)
  Object.defineProperty(process, 'arch', previo.arch)
  if (previo.resourcesPath) Object.defineProperty(process, 'resourcesPath', previo.resourcesPath)
  else Reflect.deleteProperty(process, 'resourcesPath')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  rmSync(H.datos, { recursive: true, force: true })
})

it('un resultado truncado protege el respaldo y no se borra al descartar el aviso', async () => {
  H.appRecuperada = join(H.datos, 'Lazunox.app')
  const result = join(H.datos, 'update', 'result.json')
  const backup = join(H.datos, '.Lazunox.app.bak-1.9.2')
  mkdirSync(join(H.datos, 'update'))
  mkdirSync(backup)
  writeFileSync(result, '{')
  await conAviso()
  expect(await llamar('app:checkUpdates')).toMatchObject({ installable: false, install: { code: 'restore-failed' } })
  await llamar('app:updateCancel')
  await expect(llamar('app:updateDownload')).rejects.toThrow()
  expect(existsSync(result) && existsSync(backup)).toBe(true)
  expect(pedidos.every((url) => url === AVISO)).toBe(true)
})

it('un reemplazo en curso no genera un error de recuperación y se desbloquea al confirmarse', async () => {
  H.appRecuperada = join(H.datos, 'Lazunox.app')
  const result = join(H.datos, 'update', 'result.json')
  mkdirSync(join(H.datos, 'update'))
  mkdirSync(join(H.datos, '.Lazunox.app.bak-1.9.2'))
  writeFileSync(result, JSON.stringify({ version: '2.0.0', ok: false, rolledBack: false, error: 'swap-pending', swapPid: process.pid }))
  await conAviso()
  expect(await llamar('app:checkUpdates')).toMatchObject({ installable: false, install: { phase: 'idle' } })
  await expect(llamar('app:updateDownload')).rejects.toThrow()
  expect(existsSync(result)).toBe(true)
  writeFileSync(result, JSON.stringify({ version: '2.0.0', ok: true, rolledBack: false, error: '' }))
  H.appRecuperada = ''
  expect((await llamar('app:checkUpdates')).installable).toBe(true)
})

it.each([true, false])('tras un corte con el script terminado, protección según exista respaldo (%s)', async (hayCopia) => {
  H.appRecuperada = join(H.datos, 'Lazunox.app')
  const result = join(H.datos, 'update', 'result.json')
  mkdirSync(join(H.datos, 'update'))
  if (hayCopia) mkdirSync(join(H.datos, '.Lazunox.app.bak-1.9.2'))
  writeFileSync(result, JSON.stringify({ version: '2.0.0', ok: false, rolledBack: false, error: 'swap-pending', swapPid: 32767 }))
  const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error(), { code: 'ESRCH' })
  })
  await conAviso()
  expect(kill).toHaveBeenCalledWith(32767, 0)
  H.appRecuperada = ''
  expect((await llamar('app:checkUpdates')).installable).toBe(!hayCopia)
  expect(existsSync(result)).toBe(hayCopia)
  if (hayCopia) await expect(llamar('app:updateDownload')).rejects.toThrow()
})

it('si el escritor termina mientras se consulta su PID, se consume el resultado nuevo', async () => {
  H.appRecuperada = join(H.datos, 'Lazunox.app')
  const result = join(H.datos, 'update', 'result.json')
  mkdirSync(join(H.datos, 'update'))
  mkdirSync(join(H.datos, '.Lazunox.app.bak-1.9.2'))
  writeFileSync(result, JSON.stringify({ version: '2.0.0', ok: false, rolledBack: false, error: 'swap-pending', swapPid: 32767 }))
  vi.spyOn(process, 'kill').mockImplementation(() => {
    writeFileSync(result, JSON.stringify({ version: '2.0.0', ok: true, rolledBack: false, error: '' }))
    throw Object.assign(new Error(), { code: 'ESRCH' })
  })
  await conAviso()
  expect(existsSync(result)).toBe(false)
  expect((await install()).phase).toBe('idle')
})

it('sin permiso para comprobar el PID se espera y tras el arranque se confirma sin otra búsqueda', async () => {
  const result = join(H.datos, 'update', 'result.json')
  mkdirSync(join(H.datos, 'update'))
  writeFileSync(result, JSON.stringify({ version: '2.0.0', ok: false, rolledBack: false, error: 'swap-pending', swapPid: 32767 }))
  vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error(), { code: 'EPERM' })
  })
  await conAviso()
  expect((await llamar('app:checkUpdates')).installable).toBe(false)
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  try {
    await llamar('app:bootConfirm')
    await llamar('app:bootConfirm')
    expect(vi.getTimerCount()).toBe(1)
    writeFileSync(result, JSON.stringify({ version: '2.0.0', ok: true, rolledBack: false, error: '' }))
    await vi.advanceTimersByTimeAsync(1100)
    expect((await llamar('app:updateState')).installable).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    expect(existsSync(result)).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})

it('otro intento no puede dejar sin protección la copia que no se logró restaurar', async () => {
  H.appRecuperada = join(H.datos, 'Lazunox.app')
  const result = join(H.datos, 'update', 'result.json')
  const backup = join(H.datos, '.Lazunox.app.bak-2.0.0-447')
  mkdirSync(join(H.datos, 'update'))
  mkdirSync(backup)
  writeFileSync(result, JSON.stringify({ version: NUEVA, ok: false, rolledBack: false, error: 'restore-failed' }))
  for (let n = 0; n < 2; n++) {
    await conAviso()
    expect(await llamar('app:checkUpdates')).toMatchObject({ installable: false, install: { code: 'restore-failed' } })
    await llamar('app:updateCancel')
    await expect(llamar('app:updateDownload')).rejects.toThrow()
    expect(existsSync(result) && existsSync(backup)).toBe(true)
  }
  expect(pedidos.every((url) => url === AVISO)).toBe(true)
  expect([H.swaps.length, H.quits]).toEqual([0, 0])
  // Tras apartar manualmente el respaldo ya se puede volver a actualizar en el próximo inicio.
  rmSync(backup, { recursive: true })
  H.appRecuperada = ''
  await conAviso()
  expect((await llamar('app:checkUpdates')).installable).toBe(true)
  await llamar('app:updateDownload')
  await vi.waitFor(async () => expect(await fase()).toBe('ready'))
  expect(existsSync(result)).toBe(false)
})

it('camino normal: descarga una vez y «Reiniciar ahora» lanza un reemplazo y cierra', async () => {
  await lista()
  expect((await llamar('app:updateInstall')).install.phase).toBe('restarting')
  expect(H.swaps).toEqual([{ app: join(H.datos, 'update', 'staging', NUEVA, 'extract', 'Lazunox.app'), version: NUEVA, currentApp: APP }])
  expect(H.quits).toBe(1)
  expect(pedidos).toEqual([AVISO, ...DESCARGA])
})

it.each([
  ['fuera de Aplicaciones', () => void (H.enAplicaciones = false)],
  ['sin permiso de escritura', () => void (H.escribible = false)]
])('la carpeta ya no vale (%s): no reemplaza ni cierra, y al arreglarlo se puede reintentar', async (_caso, romper) => {
  await lista()
  romper()
  expect(await llamar('app:updateInstall')).toMatchObject({ installable: false, install: { phase: 'error', code: 'location' } })
  expect([H.swaps.length, H.quits]).toEqual([0, 0])
  expect(pedidos).toEqual([AVISO, ...DESCARGA])
  H.enAplicaciones = H.escribible = true
  await llamar('app:updateDownload')
  await vi.waitFor(async () => expect(await fase()).toBe('ready'))
  expect((await llamar('app:updateInstall')).install.phase).toBe('restarting')
  expect([H.swaps.length, H.quits]).toEqual([1, 1])
})

it.each([
  ['sigue valiendo, termina antes la segunda', true, [1, 0]],
  ['sigue valiendo, termina antes la primera', true, [0, 1]],
  ['deja de valer, termina antes la segunda', false, [1, 0]],
  ['deja de valer, termina antes la primera', false, [0, 1]]
])('dos pulsaciones de «Reiniciar ahora» (%s): como mucho un reemplazo', async (_caso, vale, orden) => {
  await lista()
  const s = retener()
  const a = llamar('app:updateInstall')
  await s.llega(0)
  H.escribible = vale
  const b = llamar('app:updateInstall')
  await s.llega(1)
  for (const i of orden) await s.soltar(i)
  await Promise.all([a, b])
  expect(await install()).toMatchObject(vale ? { phase: 'restarting' } : { phase: 'error', code: 'location' })
  expect([H.swaps.length, H.quits]).toEqual(vale ? [1, 1] : [0, 0])
})

it('dos pulsaciones seguidas de «Reiniciar ahora»: un solo reemplazo y un solo cierre', async () => {
  await lista()
  await Promise.all([llamar('app:updateInstall'), llamar('app:updateInstall')])
  expect(await fase()).toBe('restarting')
  expect([H.swaps.length, H.quits]).toEqual([1, 1])
})

it('cancelar nada más pulsar «Reiniciar ahora»: no reemplaza ni cierra', async () => {
  await lista()
  const p = llamar('app:updateInstall')
  expect((await llamar('app:updateCancel')).install.phase).toBe('idle')
  await p
  expect(await fase()).toBe('idle')
  expect([H.swaps.length, H.quits]).toEqual([0, 0])
})

it('cancelar mientras «Reiniciar ahora» comprueba la carpeta: no reemplaza ni cierra', async () => {
  await lista()
  const s = retener()
  const p = llamar('app:updateInstall')
  await s.llega(0)
  expect((await llamar('app:updateCancel')).install.phase).toBe('idle')
  await s.soltar(0)
  await p
  expect(await fase()).toBe('idle')
  expect([H.swaps.length, H.quits]).toEqual([0, 0])
  await vi.waitFor(() => expect(existsSync(join(H.datos, 'update', 'staging', NUEVA))).toBe(false))
})

it('cancelar una petición pendiente: no descarga; volver a pedirla descarga una vez', async () => {
  const s = retener()
  await conAviso()
  await s.llega(0)
  const a = llamar('app:updateDownload')
  await s.llega(1)
  await llamar('app:updateCancel')
  await s.soltar(0)
  await s.soltar(1)
  await a
  expect(await fase()).toBe('idle')
  expect(pedidos).toEqual([AVISO])
  H.alComprobar = null
  await llamar('app:updateDownload')
  await vi.waitFor(async () => expect(await fase()).toBe('ready'))
  expect(pedidos).toEqual([AVISO, ...DESCARGA])
})

it.each([
  ['fuera de Aplicaciones', () => void (H.enAplicaciones = false)],
  ['sin permiso de escritura', () => void (H.escribible = false)]
])('AUD590: «Buscar ahora» (%s) solo ofrece reintentar cuando la carpeta vuelve a valer, y no descarga', async (_caso, romper) => {
  await lista()
  romper()
  await llamar('app:updateInstall')
  const error = { phase: 'error', code: 'location' }
  expect(await llamar('app:checkUpdates')).toMatchObject({ installable: false, install: error })
  H.enAplicaciones = H.escribible = true
  expect(await llamar('app:checkUpdates')).toMatchObject({ installable: true, latest: { version: NUEVA }, install: error })
  expect(pedidos.filter((u) => u !== AVISO)).toEqual(DESCARGA)
  expect([H.swaps.length, H.quits]).toEqual([0, 0])
})

it.each([
  ['termina antes la segunda', [1, 0]],
  ['termina antes la primera', [0, 1]]
])('dos búsquedas y la carpeta se arregla entre ellas (%s): las dos la ofrecen', async (_caso, orden) => {
  H.escribible = false
  await conAviso()
  const s = retener()
  const a = llamar('app:checkUpdates')
  await s.llega(0)
  H.escribible = true
  const b = llamar('app:checkUpdates')
  await s.llega(1)
  for (const i of orden) await s.soltar(i)
  expect([(await a).installable, (await b).installable]).toEqual([true, true])
  expect(pedidos.filter((u) => u !== AVISO)).toEqual([])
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
  const cambios = (): number[] => [H.swaps.length, H.quits]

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
})
