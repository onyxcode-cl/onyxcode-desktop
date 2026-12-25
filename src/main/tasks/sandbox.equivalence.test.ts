/**
 * Equivalencia byte a byte del lanzamiento Seatbelt (F8-B81, extracción de `backends/seatbelt`).
 *
 * El fixture `__fixtures__/seatbelt-before.json` se capturó ejecutando el código de `sandbox.ts`
 * ANTES de extraer el backend (commit previo). Esta prueba ejecuta `startTasksServer` y
 * `seatbeltProfileText` con dobles (sin Electron, sin red, sin `sandbox-exec`) y compara, para
 * entradas fijas: perfil SBPL, `command`, `args`, `env` y opciones de `spawn`, constructores de los
 * proxies, `trackPid`, `killTree` y limpieza. NO regeneres el fixture para que pase: revisa el diff.
 * (Captura inicial: `LAZUNOX_CAPTURE_SEATBELT_BEFORE=1`; solo se usó una vez, con el código original.)
 *
 * Actualización DELIBERADA (F8-B194, endurecer lecturas): el fixture se recapturó una vez más y se revisó el diff,
 * que contiene SOLO (a) las rutas nuevas de la lista de lectura denegada del perfil (`defaultDeniedReadPaths`:
 * dotfiles de shell, `.gitconfig`, `.config`, `.claude`, `.codex`, Group Containers, apps con sesión…) y (b) la
 * variable `GIT_CONFIG_GLOBAL` (archivo global de git propio en el directorio privado: con `~/.gitconfig` denegado
 * `git` moría). Nada del lanzamiento (comando, argumentos, red, escritura, proxies, limpieza) cambió.
 *
 * Actualización DELIBERADA (F8-B197, firma de los commits): el fixture se recapturó (y se pasó por Prettier, que lo guarda así) y el diff
 * son SOLO 8 líneas: `GIT_AUTHOR_NAME`/`GIT_AUTHOR_EMAIL`/`GIT_COMMITTER_NAME`/`GIT_COMMITTER_EMAIL` («Lazunox» y
 * `lazunox@localhost.invalid`) en el `env` de los dos lanzamientos con aislamiento. Sin ellas git firmaba con el nombre completo del usuario
 * de macOS y el nombre del equipo. Comando, argumentos, perfil, red, escritura, proxies y limpieza no cambiaron.
 *
 * Actualización DELIBERADA (1.8.16, apps lanzadas fuera del encierro): el fixture se recapturó (y se pasó por Prettier) y el diff son
 * SOLO dos líneas nuevas en el bloque `(deny mach-lookup …)` de cada uno de los 11 perfiles (7 directos, 2 escritos y los 2 de los
 * lanzamientos con aislamiento): `com.apple.coreservices.quarantine-resolver` y `com.apple.runningboard` (ver `DENIED_MACH`).
 * Nada más cambió.
 *
 * Actualización DELIBERADA (1.8.16, perfil sin archivo): `sandbox-exec` recibe el perfil como texto (`-p`) y no en un archivo temporal
 * (`-f`) que un proceso encerrado podía reemplazar. El diff del fixture son SOLO 6 líneas: `-f` → `-p` en los dos lanzamientos con
 * aislamiento y, al no haber archivo, `profileFileExistsBeforeStop` y `profileRemoved` pasan de `true` a `null`. El texto de los
 * perfiles (incluido el que recibe `-p`), el comando, el entorno, la red, los proxies y la limpieza no cambiaron.
 *
 * Actualización DELIBERADA (1.8.16, revisión 1, agentes de launchd con `SMAppService`): el fixture se recapturó (y se pasó por Prettier)
 * y el diff es SOLO una línea nueva, `(global-name "com.apple.xpc.smd")`, en el bloque `(deny mach-lookup …)` de cada uno de los 11
 * perfiles (ver `DENIED_MACH`). Nada más cambió.
 *
 * Actualización DELIBERADA (1.8.18, carpeta privada cambiada por un enlace): el fixture se recapturó (y se pasó por Prettier) y el diff son
 * SOLO dos líneas nuevas al FINAL de cada uno de los 11 perfiles: el comentario y `(deny file-write-unlink (literal <privada>) (literal
 * <privada>/config|data|cache|state|tmp) (literal <carpeta>) (literal <cada rw adicional>…))` (más el salto de línea final). Comando,
 * argumentos, entorno, red, proxies y limpieza no cambiaron.
 *
 * Actualización DELIBERADA (1.8.18, corrección tras la revisión 1): el fixture se recapturó (y se pasó por Prettier). Diff, línea a línea
 * dentro de cada perfil: SOLO la línea final `(deny file-write-unlink …)` de los 11 perfiles, con literales nuevos (`<privada>/
 * permisos-siempre`, `<carpeta>/.lazunox`, `<carpeta>/.lazunox/trabajo`, `…/trabajo/descargas`, `…/trabajo/grabaciones`; ver
 * `TASK_APP_DIRS`), y en el `env` de los dos lanzamientos con aislamiento `OPENCODE_DISABLE_MODELS_FETCH=1` (el catálogo va a la config
 * con `OPENCODE_MODELS_PATH`, que aquí no aparece porque el doble no tiene catálogo principal). Comando, argumentos, red, proxies y
 * limpieza no cambiaron.
 *
 * Actualización DELIBERADA (1.8.19, carpetas adicionales de solo lectura): en el perfil `extras` y en el lanzamiento con carpetas
 * adicionales, SOLO la línea de cada carpeta `ro` pasa de `(deny file-write* (subpath …))` a `(deny file-write* file-write-unlink
 * (subpath …))` (2 líneas en total). Nada más cambió.
 *
 * Actualización DELIBERADA (1.8.19, config privada del motor de solo lectura): el fixture se recapturó (y se pasó por Prettier). Diff, línea
 * a línea dentro de cada perfil: SOLO se añaden al final un comentario, `(deny file-write* file-write-unlink (subpath
 * "<privada>/config/opencode"))` y una línea vacía, en los 11 perfiles (9 directos y 2 lanzamientos). Nada más cambió.
 *
 * Actualización DELIBERADA (1.8.19, ganchos de git): el fixture se recapturó (y se pasó por Prettier). Diff: en los 11 perfiles se añaden
 * al final un comentario, `(deny file-write-create file-write-data file-write-mode (require-all (regex #"/\.git/hooks(/|$)") (require-any
 * (subpath <carpeta>) …)))` y una línea vacía; y en el `env` de los dos lanzamientos, `GIT_TEMPLATE_DIR: ''`. Nada más cambió.
 *
 * Actualización DELIBERADA (1.8.19, contenedores): el fixture se recapturó (y se pasó por Prettier). Diff: en los 11 perfiles, tras
 * `(deny appleevent-send)`, dos líneas de comentario, `(deny process-exec (regex #"/(docker|podman|nerdctl|kubectl)$"))` y `(deny
 * network-outbound (remote unix-socket (path-regex #"/(docker|podman)\.sock$")))`. Nada más cambió.
 *
 * Actualización deliberada (tarea 09): caso etiquetado y mensajes opacos en cada deny de los dos lanzamientos Seatbelt.
 * Al retirar solo `(with message ...)`, todos los perfiles, permisos y filtros conservan su texto anterior.
 *
 * Actualización DELIBERADA (tarifa vencida): el diff son SOLO 2 líneas, `OPENCODE_MODELS_PATH` en el `env` de los dos lanzamientos con
 * aislamiento: la ruta va aunque el catálogo principal aún no exista, para adoptarlo cuando llegue. Perfiles y permisos no cambian.
 */
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { macOnly } from '../../test/platform'

interface Rec {
  spawns: Array<{ command: string; args: string[]; opts: Record<string, unknown>; profileText: string | null }>
  proxies: Array<Record<string, unknown>>
  pids: unknown[]
  kills: unknown[]
  rnd: number
  tok: number
  userData: string
  child: (EventEmitter & { exitCode: number | null; signalCode: string | null }) | null
}
const rec = vi.hoisted((): Rec => ({ spawns: [], proxies: [], pids: [], kills: [], rnd: 0, tok: 0, userData: '', child: null }))

vi.mock('electron', () => ({ app: { getPath: () => rec.userData, getAppPath: () => '/fixture/app' } }))
vi.mock('node:os', async (orig) => ({ ...(await orig<typeof import('node:os')>()), homedir: () => '/Users/fixture' }))
vi.mock('node:crypto', async (orig) => ({
  ...(await orig<typeof import('node:crypto')>()),
  // Determinista por TAMAÑO (24 contraseña, 6 perfil, 8 centinela): no depende del orden de las llamadas.
  randomBytes: (n: number) => Buffer.alloc(n, n)
}))
vi.mock('node:child_process', async (orig) => {
  const { EventEmitter: EE } = await import('node:events')
  const { readFileSync: rf } = await import('node:fs')
  return {
    ...(await orig<typeof import('node:child_process')>()),
    spawn: (command: string, args: string[], opts: Record<string, unknown>) => {
      // `-f <archivo>` (hasta 1.8.15) o `-p <texto>` (1.8.16): en `args` el perfil queda como `<PROFILE>` y su texto en `profileText`.
      const f = args.indexOf('-f')
      const p = args.indexOf('-p')
      let profileText: string | null = null
      const shown = [...args]
      if (f >= 0) profileText = rf(args[f + 1]!, 'utf8')
      if (p >= 0) {
        profileText = args[p + 1]!
        shown[p + 1] = '<PROFILE>'
      }
      rec.spawns.push({ command, args: shown, opts: JSON.parse(JSON.stringify(opts)), profileText })
      const child = Object.assign(new EE(), { pid: 4242, exitCode: null, signalCode: null, stdout: new EE(), stderr: new EE() })
      rec.child = child
      return child
    }
  }
})
vi.mock('../opencode/server', () => ({ resolveOpencodeAsync: async () => ({ path: '/fixture/bin/opencode' }) }))
vi.mock('../util/net', () => ({ getFreePort: async () => 51000, waitForHealth: async () => '9.9.9' }))
vi.mock('../opencode/pids', () => ({
  trackPid: (pid: unknown, label: unknown) => rec.pids.push(['track', pid, label]),
  untrackPid: (pid: unknown) => rec.pids.push(['untrack', pid]),
  killTree: (pid: unknown, sig: unknown) => {
    rec.kills.push([pid, sig])
    if (sig === 'SIGTERM' && rec.child) {
      rec.child.exitCode = 0
      rec.child.emit('exit', 0)
    }
  }
}))
vi.mock('./opencode-config', () => ({
  getOpencodeEnv: () => ({ OPENCODE_CONFIG_DIR: `${rec.userData}/opencode-config`, OPENCODE_FIXTURE: 'y' })
}))
vi.mock('../process/child-env', () => ({ minimalEnv: (e: Record<string, string>) => e }))
vi.mock('../process/disclaim', () => ({
  withDisclaim: (command: string, args: string[]) => ({
    command: '/fixture/launcher/lazunox-disclaim',
    args: [command, ...args],
    disclaimed: true
  })
}))
vi.mock('./proxy', () => {
  class EgressProxy {
    port = 52000
    constructor(o: { token: string; allowlist: () => readonly string[]; onBlocked?: unknown; onLog?: unknown }) {
      rec.proxies.push({ kind: 'egress', token: o.token, allowlist: [...o.allowlist()], onBlocked: !!o.onBlocked, onLog: !!o.onLog })
    }
    async start(): Promise<void> {
      rec.proxies.push({ kind: 'egress.start' })
    }
    async stop(): Promise<void> {
      rec.proxies.push({ kind: 'egress.stop' })
    }
  }
  let n = 0
  class CredentialProxy {
    port: number
    private token: string
    constructor(o: Record<string, unknown>) {
      this.port = 52001 + n++
      this.token = String(o.token)
      rec.proxies.push({ kind: 'cred', ...o })
    }
    baseUrl(): string {
      return `http://127.0.0.1:${this.port}/${this.token}`
    }
    async start(): Promise<void> {
      rec.proxies.push({ kind: 'cred.start', port: this.port })
    }
    async stop(): Promise<void> {
      rec.proxies.push({ kind: 'cred.stop', port: this.port })
    }
  }
  return { EgressProxy, CredentialProxy, randomToken: () => `tok${++rec.tok}` }
})

import { seatbeltBackend } from './backends/seatbelt'
import { appAuthFile } from '../opencode/data-dir'
import { CATALOG_SYNC_MS } from './models-cache'
import { buildSandboxProfile, seatbeltProfileText, startTasksServer, type StartTasksServerOptions } from './sandbox'

const FIXTURE = join(__dirname, '__fixtures__', 'seatbelt-before.json')
const CAPTURE = process.env.LAZUNOX_CAPTURE_SEATBELT_BEFORE === '1'

let root = ''
let osTmp = ''

function norm<T>(v: T): T {
  const s = JSON.stringify(v)
    .replaceAll(root, '<ROOT>')
    .replaceAll(osTmp, '<OSTMP>')
    .replace(/[^"\s\\]*profile-[0-9a-f]{12}\.sb/g, '<PROFILE>')
  return JSON.parse(s) as T
}

function reset(): void {
  rec.spawns.length = 0
  rec.proxies.length = 0
  rec.pids.length = 0
  rec.kills.length = 0
  rec.rnd = 0
  rec.tok = 0
  rec.child = null
}

async function launch(
  name: string,
  withIso: boolean,
  build: (d: { folder: string; iso: { privateDir: string; userData: string } }) => StartTasksServerOptions
) {
  reset()
  const folder = join(root, 'work', 'proyecto')
  const iso = { privateDir: join(rec.userData, 'tasks-sandbox', '0123456789abcdef'), userData: rec.userData }
  const opts = build({ folder, iso })
  if (withIso) opts.isolation = iso
  const exits: unknown[] = []
  opts.onExit = (c) => exits.push(c)
  let error: string | null = null
  let handle: Awaited<ReturnType<typeof startTasksServer>> | null = null
  try {
    handle = await startTasksServer(folder, opts)
  } catch (e) {
    error = e instanceof Error ? e.message : String(e)
  }
  const profileFileExistsBeforeStop = rec.spawns[0]?.args.includes('-f')
    ? existsSync(rec.spawns[0]!.args[rec.spawns[0]!.args.indexOf('-f') + 1]!)
    : null
  let handleInfo: Record<string, unknown> | null = null
  let afterStop: Record<string, unknown> | null = null
  if (handle) {
    handleInfo = {
      folder: handle.folder,
      baseUrl: handle.baseUrl,
      authorization: handle.authorization,
      username: handle.username,
      sandboxed: handle.sandboxed,
      pid: handle.pid,
      version: handle.version,
      egressPort: handle.egressPort,
      deleteAllowed: handle.deleteAllowed
    }
    await handle.stop()
    const code = await handle.exited
    const profileArg = rec.spawns[0]?.args.includes('-f') ? rec.spawns[0]!.args[rec.spawns[0]!.args.indexOf('-f') + 1]! : null
    afterStop = { code, exits, profileRemoved: profileArg ? !existsSync(profileArg) : null }
    await new Promise((r) => setImmediate(r)) // los `void stop()` de proxies
  }
  return norm({
    name,
    error,
    spawns: rec.spawns,
    profileFileExistsBeforeStop,
    handleInfo,
    afterStop,
    proxies: rec.proxies,
    pids: rec.pids,
    kills: rec.kills
  })
}

async function allLaunches() {
  const authFile = appAuthFile(rec.userData)
  mkdirSync(dirname(authFile), { recursive: true })
  const out = []
  out.push(await launch('basico-sin-auth', true, () => ({})))
  writeFileSync(
    authFile,
    JSON.stringify({
      'opencode-go': { type: 'api', key: 'sk-FIXTURE-real-key' },
      'proveedor-desconocido': { type: 'api', key: 'sk-otro' }
    })
  )
  out.push(
    await launch('completo', true, ({ folder }) => ({
      corsOrigins: ['http://localhost:5173', 'lazunox://app'],
      extraEnv: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: 'x/y', provider: { otro: { name: 'Otro' } } }), EXTRA_FLAG: '1' },
      networkAllowlist: () => ['opencode.ai', 'registry.npmjs.org'],
      onEgressBlocked: () => {},
      onEgressLog: () => {},
      allowDelete: true,
      extraFolders: [
        { path: join(root, 'extra', 'rw'), mode: 'rw' },
        { path: join(root, 'extra', 'ro'), mode: 'ro' },
        { path: join(folder, 'dentro'), mode: 'rw' }
      ],
      extraOutboundPorts: [4096, 4097]
    }))
  )
  out.push(await launch('sin-isolation', false, () => ({})))
  out.push(await launch('sin-sandbox', true, () => ({ noSandbox: true, extraEnv: { EXTRA_FLAG: '2' }, corsOrigins: ['http://x'] })))
  return out
}

function profiles() {
  const base = {
    folder: '/fixture/work/proyecto',
    privateDir: '/fixture/userData/tasks-sandbox/0123456789abcdef',
    userData: '/fixture/userData',
    readOnly: ['/fixture/userData/opencode-config'],
    home: '/Users/fixture'
  }
  const inputs: Array<[string, Parameters<typeof buildSandboxProfile>[0]]> = [
    ['base', base],
    ['etiquetado', { ...base, denialTag: 'lzx-denial-' + 'a'.repeat(32) }],
    ['red', { ...base, allowedOutboundPorts: [52000, 52001, 52000, 4096], serverPort: 51000 }],
    ['borrar', { ...base, allowDelete: true, allowedOutboundPorts: [52000], serverPort: 51000 }],
    [
      'extras',
      {
        ...base,
        allowDelete: false,
        extraFolders: [
          { path: '/fixture/otra/rw', mode: 'rw' },
          { path: '/fixture/otra/ro', mode: 'ro' },
          { path: '/fixture/work', mode: 'rw' }
        ]
      }
    ],
    [
      'extras-borrar',
      {
        ...base,
        allowDelete: true,
        extraFolders: [
          { path: '/fixture/work', mode: 'rw' },
          { path: '/fixture/work/proyecto/sub', mode: 'rw' }
        ]
      }
    ],
    ['scratch', { ...base, scratchDirs: ['/fixture/work/proyecto/a', '/fixture/work/proyecto/b'], extraWritable: ['/fixture/extra'] }],
    ['sin-userdata', { folder: base.folder, privateDir: base.privateDir, home: base.home }]
  ]
  const direct = inputs.map(([name, o]) => [name, buildSandboxProfile(o)] as const)
  // `seatbeltProfileText` (el texto que recibe `sandbox-exec -p`; hasta 1.8.15, `writeSandboxProfile` lo escribía en un archivo) con
  // las mismas opciones de red/borrado. Los nombres `w-*` se conservan para comparar con el fixture.
  const written = [
    ['w-sin-red', undefined],
    [
      'w-red',
      {
        allowedOutboundPorts: [52000, 52001],
        serverPort: 51000,
        allowDelete: true,
        extraFolders: [{ path: '/fixture/e/rw', mode: 'rw' as const }]
      }
    ]
  ].map(([name, net]) => {
    const text = seatbeltProfileText(
      base.folder,
      { privateDir: base.privateDir, userData: base.userData },
      '/fixture/userData/opencode-config',
      net as Parameters<typeof seatbeltProfileText>[3]
    )
    return [name as string, text] as const
  })
  return Object.fromEntries([...direct, ...written].map(([k, v]) => [k, v.replaceAll(osTmp, '<OSTMP>')]))
}

const prevUnified = process.env.LAZUNOX_UNIFIED_APPS
beforeEach(() => {
  // El fixture es el perfil previo al modo unificado: se compara con el apagador puesto (LAZUNOX_UNIFIED_APPS=0).
  process.env.LAZUNOX_UNIFIED_APPS = '0'
  root = realpathSync(mkdtempSync(join(tmpdir(), 'lazunox-eq-')))
  osTmp = realpathSync(tmpdir())
  rec.userData = join(root, 'userData')
  mkdirSync(join(root, 'work', 'proyecto'), { recursive: true })
  mkdirSync(join(rec.userData, 'opencode-config'), { recursive: true })
})
afterEach(() => {
  vi.restoreAllMocks()
  if (prevUnified === undefined) delete process.env.LAZUNOX_UNIFIED_APPS
  else process.env.LAZUNOX_UNIFIED_APPS = prevUnified
  rmSync(root, { recursive: true, force: true })
})

// Seatbelt solo existe en macOS (`sandbox-exec`); el resto de plataformas no lo ejecutan.
describe.skipIf(!macOnly)('lanzamiento Seatbelt: equivalencia byte a byte con el código previo a la extracción', () => {
  it('perfiles, comando, argumentos, entorno y limpieza coinciden con el fixture capturado antes', async () => {
    const actual = { profiles: profiles(), launches: await allLaunches() }
    if (CAPTURE) {
      mkdirSync(dirname(FIXTURE), { recursive: true })
      writeFileSync(FIXTURE, JSON.stringify(actual, null, 2) + '\n')
      return
    }
    const before = JSON.parse(readFileSync(FIXTURE, 'utf8'))
    // Comparación de texto exacto de cada perfil (byte a byte) y del resto estructural.
    for (const [k, v] of Object.entries(before.profiles as Record<string, string>)) {
      expect(Buffer.from(actual.profiles[k]!, 'utf8').equals(Buffer.from(v, 'utf8')), `perfil ${k}`).toBe(true)
    }
    expect(Object.keys(actual.profiles).sort()).toEqual(Object.keys(before.profiles).sort())
    expect(JSON.stringify(actual.launches)).toBe(JSON.stringify(before.launches))
  })

  it('el fixture cubre los casos clave (sandbox, sin sandbox, sin isolation)', () => {
    if (CAPTURE) return
    const before = JSON.parse(readFileSync(FIXTURE, 'utf8'))
    const names = before.launches.map((l: { name: string }) => l.name)
    expect(names).toEqual(['basico-sin-auth', 'completo', 'sin-isolation', 'sin-sandbox'])
    const completo = before.launches[1]
    expect(completo.spawns[0].command).toBe('/fixture/launcher/lazunox-disclaim')
    expect(completo.spawns[0].args.slice(0, 3)).toEqual(['/usr/bin/sandbox-exec', '-p', '<PROFILE>'])
    expect(completo.spawns[0].profileText).toContain('(deny network* (with message "lzx-denial-')
  })
  it('stop espera recoger el lector aunque el servidor ya haya salido', async () => {
    reset()
    let finish: (() => void) | undefined
    const original = seatbeltBackend.launch.bind(seatbeltBackend)
    vi.spyOn(seatbeltBackend, 'launch').mockImplementationOnce(async (spec) => ({
      ...(await original(spec)),
      dispose: () =>
        new Promise<void>((r) => {
          finish = r
        })
    }))
    const folder = join(root, 'work', 'proyecto')
    const handle = await startTasksServer(folder, {
      isolation: { privateDir: join(rec.userData, 'tasks-sandbox', '0123456789abcdef'), userData: rec.userData }
    })
    rec.child!.exitCode = 0
    rec.child!.emit('exit', 0)
    let stopped = false
    const stopping = handle.stop().then(() => {
      stopped = true
    })
    await Promise.resolve()
    expect(stopped).toBe(false)
    finish?.()
    await stopping
    expect(stopped).toBe(true)
  })

  it('el catálogo de la config sigue al principal mientras el servidor vive y deja de hacerlo al pararlo', async () => {
    reset()
    const prevXdg = process.env.XDG_CACHE_HOME
    process.env.XDG_CACHE_HOME = join(root, 'cache-principal')
    const main = join(root, 'cache-principal', 'opencode', 'models.json')
    mkdirSync(dirname(main), { recursive: true })
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const handle = await startTasksServer(join(root, 'work', 'proyecto'), {
        isolation: { privateDir: join(rec.userData, 'tasks-sandbox', '0123456789abcdef'), userData: rec.userData }
      })
      const copy = (rec.spawns[0]!.opts.env as Record<string, string>).OPENCODE_MODELS_PATH!
      expect(existsSync(copy)).toBe(false)
      writeFileSync(main, '{"prov":{"models":{"m1":{}}}}')
      vi.advanceTimersByTime(CATALOG_SYNC_MS)
      expect(readFileSync(copy, 'utf8')).toBe('{"prov":{"models":{"m1":{}}}}')
      expect(vi.getTimerCount()).toBe(1)
      await handle.stop()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
      if (prevXdg === undefined) delete process.env.XDG_CACHE_HOME
      else process.env.XDG_CACHE_HOME = prevXdg
    }
  })

  it('un error al recoger backend o callback no bloquea proxies ni exited', async () => {
    reset()
    const original = seatbeltBackend.launch.bind(seatbeltBackend)
    vi.spyOn(seatbeltBackend, 'launch').mockImplementationOnce(async (spec) => ({
      ...(await original(spec)),
      dispose: async () => {
        throw new Error('cleanup failed')
      }
    }))
    const folder = join(root, 'work', 'proyecto')
    const onExit = vi.fn(() => {
      throw new Error('callback failed')
    })
    const handle = await startTasksServer(folder, {
      isolation: { privateDir: join(rec.userData, 'tasks-sandbox', '0123456789abcdef'), userData: rec.userData },
      onExit
    })
    await handle.stop()
    expect(await handle.exited).toBe(0)
    expect(onExit).toHaveBeenCalledWith(0)
    expect(rec.proxies).toContainEqual({ kind: 'egress.stop' })
    expect(handle.logs()).toContain('backend cleanup failed')
  })
})
