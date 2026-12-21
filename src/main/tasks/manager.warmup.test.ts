/** Precarga aislada de Windows con disco/servidor dobles y userData temporal; permisos, carreras y cierre. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ userData: '', cfgDir: '', policy: null as null | Record<string, unknown> }))
const started = vi.hoisted(() => [] as Array<Record<string, unknown>>)
const routes = vi.hoisted(() => [] as string[])
const stops = vi.hoisted(() => [] as string[])
const starts = vi.hoisted(() => ({ before: null as null | ((folder: string) => Promise<void>) }))
const nextPaths = vi.hoisted(() => ({ value: null as null | { map: unknown; directory: string } }))
const videoState = vi.hoisted(() => ({
  enabled: false,
  revoked: [] as string[],
  binding: null as null | import('../video/mcp-server').VideoBinding,
  timeout: 0
}))
const documentState = vi.hoisted(() => ({
  enabled: false,
  binding: null as null | { session: (root: string) => Promise<string | null> },
  timeout: 0
}))

vi.mock('../project-profile', () => ({ projectProfiles: () => ({ accessOf: () => 'comandos' }) }))
vi.mock('electron', () => ({
  app: { getPath: () => state.userData, getAppPath: () => '/nonexistent', isPackaged: false, getVersion: () => '0' }
}))
vi.mock('../embedded-browser/service', () => ({ embeddedBrowser: {} }))
vi.mock('../embedded-browser/mcp-server', () => ({
  embeddedBrowserMcp: { setApi: () => undefined, configFor: async () => null, revokeToken: () => undefined }
}))
vi.mock('./opencode-config', async (orig) => {
  const real = await orig<typeof import('./opencode-config')>()
  return { ...real, getOpencodeConfigDir: () => state.cfgDir || real.getOpencodeConfigDir() }
})
vi.mock('../video', () => ({
  videoMcpServer: () => ({
    configFor: async (binding: import('../video/mcp-server').VideoBinding) => {
      if (!videoState.enabled) return null
      videoState.binding = binding
      return { type: 'remote', url: 'http://127.0.0.1:2/mcp', headers: { Authorization: 'Bearer real-video-test' } }
    },
    revokeToken: (token: string) => {
      videoState.revoked.push(token)
      return true
    }
  })
}))
vi.mock('../documents', () => ({
  documentsMcp: {
    configFor: async (binding: { session: (root: string) => Promise<string | null> }) => {
      if (!documentState.enabled) return null
      documentState.binding = binding
      return { url: 'http://127.0.0.1:2/mcp', headers: { Authorization: 'Bearer documento-prueba' } }
    },
    revokeToken: () => undefined
  }
}))
vi.mock('../host-exec', () => ({ hostExecMcp: { configFor: async () => null, revokeToken: () => undefined } }))
vi.mock('./policy', () => ({ loadManagedPolicy: () => state.policy, isHostCommandsDisabled: () => false }))
vi.mock('./mcp-proxy', () => ({
  McpProxy: class {
    port = 1
    async start(): Promise<void> {}
    async stop(): Promise<void> {}
    addRoute(spec?: { name?: string; headersTimeoutMs?: number }) {
      routes.push(String(spec?.name))
      if (documentState.enabled && spec?.name === 'documentos') {
        documentState.timeout = spec.headersTimeoutMs ?? 0
        return { url: 'http://127.0.0.1:1/documentos', token: 'proxy-prueba', headers: { Authorization: 'Bearer proxy-prueba' } }
      }
      if (videoState.enabled && spec?.name === 'video') {
        videoState.timeout = spec.headersTimeoutMs ?? 0
        return { url: 'http://127.0.0.1:1/video', token: 'proxy-video', headers: { Authorization: 'Bearer proxy-video' } }
      }
      throw new Error('sin rutas')
    }
    // Canal del guardián de subagentes (F8-B208).
    setLocalHandler(prefix: string): { url: string; token: string } {
      return { url: `http://127.0.0.1:1${prefix}`, token: 'tok' }
    }
  },
  isHostCommandsDisabled: (p: { disableHostCommands?: boolean } | null | undefined) => p?.disableHostCommands === true
}))
vi.mock('./mcp-tasks', () => ({ tasksMcpContribution: () => ({ mcp: {}, permission: {}, hosts: [], blocked: [] }) }))
vi.mock('../migrations/migrate-folder-scratch', () => ({ migrateFolderScratch: () => undefined }))
vi.mock('./sandbox', () => ({
  sandboxKey: (f: string) => f.replace(/[^A-Za-z0-9]/g, '_'),
  startTasksServer: async (folder: string, opts: Record<string, unknown>) => {
    started.push({ folder, ...opts })
    await starts.before?.(folder)
    return {
      folder,
      baseUrl: 'http://127.0.0.1:1',
      authorization: 'x',
      sandboxed: true,
      version: '0',
      pid: undefined,
      stop: async () => {
        stops.push(folder)
        ;(opts.onExit as ((code: number) => void) | undefined)?.(0)
      },
      paths: nextPaths.value ?? { map: { kind: 'identity' }, directory: folder }
    }
  }
}))

import { TasksManager } from './manager'
import { createWinHost, type WinHost } from './win-context'

const ENV = {
  USERPROFILE: 'C:\\Users\\Ben',
  SystemRoot: 'C:\\Windows',
  ProgramData: 'C:\\ProgramData',
  ProgramFiles: 'C:\\Program Files',
  LOCALAPPDATA: 'C:\\Users\\Ben\\AppData\\Local'
}

/** Disco doble: carpetas existentes, enlaces por ruta completa, equivalencias de `realpath` y contador de accesos. */
function fakeHost(drives = true) {
  const dirs = new Set<string>()
  const links = new Set<string>()
  const inside = new Map<string, Array<{ name: string; isSymbolicLink: boolean; isDirectory: boolean }>>()
  const real = new Map<string, string>()
  const touched: string[] = []
  const key = (p: string): string => p.toLowerCase().replace(/\\+$/, '')
  const host: WinHost = createWinHost({
    env: ENV,
    userData: 'C:\\Users\\Ben\\AppData\\Roaming\\Lazunox',
    execPath: 'C:\\Users\\Ben\\AppData\\Local\\Programs\\Lazunox\\Lazunox.exe',
    readDrives: async () =>
      drives
        ? [
            { letter: 'C', kind: 'fixed' },
            { letter: 'D', kind: 'fixed' },
            { letter: 'X', kind: 'fixed' }, // `subst X: …` aparece como disco local
            { letter: 'Z', kind: 'network' }
          ]
        : null,
    fs: {
      lstat: (p) => {
        touched.push(p)
        if (!dirs.has(key(p)) && !links.has(key(p))) {
          const e = new Error('x') as NodeJS.ErrnoException
          e.code = 'ENOENT'
          throw e
        }
        return { isSymbolicLink: () => links.has(key(p)) }
      },
      readdir: (p) => inside.get(key(p)) ?? [],
      realpath: (p) => {
        touched.push(p)
        return real.get(key(p)) ?? p
      },
      isDirectory: (p) => {
        touched.push(p)
        return dirs.has(key(p))
      }
    }
  })
  return { host, dirs, links, inside, real, touched, add: (p: string) => dirs.add(key(p)) }
}

let root: string
let f: ReturnType<typeof fakeHost>
const mk = (over: Partial<ConstructorParameters<typeof TasksManager>[0]> = {}): TasksManager =>
  new TasksManager({ platform: 'win32', win: f.host, ...over })

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lzx-mgr-win-'))
  state.userData = join(root, 'userData')
  state.policy = null
  state.cfgDir = ''
  started.length = 0
  starts.before = null
  stops.length = 0
  nextPaths.value = null
  videoState.enabled = false
  videoState.revoked = []
  videoState.binding = null
  videoState.timeout = 0
  documentState.enabled = false
  documentState.binding = null
  documentState.timeout = 0
  f = fakeHost()
  for (const d of [
    'C:\\lzx',
    'C:\\lzx\\tareas',
    'C:\\lzx\\tareas\\a',
    'C:\\lzx\\tareas\\victima',
    'C:\\Windows',
    'D:\\',
    'C:\\Users\\Ben',
    'C:\\Users\\Ben\\Desktop\\p'
  ])
    f.add(d)
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

const A = 'C:\\lzx\\tareas\\a'
const B = 'C:\\lzx\\tareas\\victima'
const winBackend = { build: true, gate: async () => ({ ok: true }), create: () => null }
function seed(last = A, folders = [A, B]): void {
  mkdirSync(state.userData, { recursive: true })
  writeFileSync(
    join(state.userData, 'tasks-folders.json'),
    JSON.stringify({
      folders: folders.map((path) => ({ path, name: path, approvedAt: 1, lastUsedAt: 10 })),
      lastIsolatedFolder: last
    })
  )
}
async function advanceWarmup(): Promise<void> {
  await vi.advanceTimersByTimeAsync(2100)
  vi.useRealTimers()
}

describe('Windows: un solo motor aislado en espera', () => {
  it('si se revoca otro proveedor durante el arranque, comprueba el directorio WSL y entrega la lista nueva', async () => {
    seed()
    let fallback = { models: ['otro/a'], otherProvider: true }
    const m = mk({ tasksWin: true, winBackend, modelFallback: () => fallback })
    nextPaths.value = { map: { kind: 'identity' }, directory: '/win/c/lzx/tareas/a' }
    starts.before = async () => {
      fallback = { models: ['opencode/b'], otherProvider: false }
      starts.before = null
    }
    const status = vi.fn(async () => Response.json({}))
    vi.stubGlobal('fetch', status)
    try {
      await m.start(A)
      expect(stops).toEqual([A])
      expect(started).toHaveLength(2)
      expect(status).toHaveBeenCalledWith(expect.stringContaining('directory=%2Fwin%2Fc%2Flzx%2Ftareas%2Fa'), expect.anything())
      const env = started[1].extraEnv as Record<string, string>
      expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT).respaldo).toEqual({ modelos: ['opencode/b'], otro_proveedor: false })
    } finally {
      vi.unstubAllGlobals()
      await m.stopAll()
    }
  })

  it('documentos conserva el plazo combinado y obtiene la sesión del motor propio', async () => {
    seed()
    documentState.enabled = true
    const m = mk({ tasksWin: true, winBackend })
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ ses_prueba: { type: 'busy' } })))
    vi.stubGlobal('fetch', fetcher)
    try {
      await m.start(A)
      expect(documentState.timeout).toBe(255_000)
      expect(await documentState.binding!.session(A)).toBe('ses_prueba')
      expect(fetcher).toHaveBeenCalledWith(
        expect.stringContaining('/session/status?directory='),
        expect.objectContaining({ headers: { authorization: 'x' } })
      )
      await m.stopAll()
      expect(await documentState.binding!.session(A)).toBeNull()
    } finally {
      vi.unstubAllGlobals()
      await m.stopAll()
    }
  })
  it('restaura la última carpeta, conserva permisos y reutiliza el motor al abrirla', async () => {
    seed()
    const m = mk({ tasksWin: true, winBackend })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    m.startBackgroundWarmup()
    m.startBackgroundWarmup() // idempotente
    expect(started).toHaveLength(0)
    await advanceWarmup()
    await vi.waitFor(() => expect(m.liveServers()).toHaveLength(1))
    expect(started).toHaveLength(1)
    expect(started[0]).toMatchObject({ folder: A, noSandbox: false, platform: 'win32', tasksWin: true, winBackend })
    const c = await m.start(A)
    expect(c.folder).toBe(A)
    expect(started).toHaveLength(1)
    expect(m.keepWarm(A, false)).toBe(true)
    expect(m.keepWarm(A, true)).toBe(false)
    await m.start(B)
    expect(m.keepWarm(A, false)).toBe(false)
    expect(m.keepWarm(B, false)).toBe(true)
    expect(JSON.parse(readFileSync(join(state.userData, 'tasks-folders.json'), 'utf8')).lastIsolatedFolder).toBe(B)
    await m.stopAll()
    expect(m.liveServers()).toHaveLength(0)
  })

  it('no precarga una ruta recordada sin autorización ni una junction plantada después', async () => {
    for (const unapproved of [true, false]) {
      seed(A, unapproved ? [B] : [A])
      if (!unapproved) f.inside.set(A.toLowerCase(), [{ name: 'j', isSymbolicLink: true, isDirectory: true }])
      const m = mk({ tasksWin: true, winBackend })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      m.startBackgroundWarmup()
      await advanceWarmup()
      await m.stopAll()
      expect(started).toHaveLength(0)
    }
  })

  it('una apertura de la persona cancela la precarga pendiente de otra carpeta', async () => {
    seed()
    const m = mk({ tasksWin: true, winBackend })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    m.startBackgroundWarmup()
    await m.start(B)
    await advanceWarmup()
    expect(started.map((s) => s.folder)).toEqual([B])
    await m.stopAll()
  })

  it('dos aperturas completadas al revés retienen la última solicitada', async () => {
    seed()
    const m = mk({ tasksWin: true, winBackend })
    let release!: () => void
    const slow = new Promise<void>((resolve) => {
      release = resolve
    })
    starts.before = async (folder) => {
      if (folder === A) await slow
    }
    const a = m.start(A)
    await vi.waitFor(() => expect(started.some((s) => s.folder === A)).toBe(true))
    await m.start(B)
    release()
    await a
    expect(m.keepWarm(A, false)).toBe(false)
    expect(m.keepWarm(B, false)).toBe(true)
    expect(JSON.parse(readFileSync(join(state.userData, 'tasks-folders.json'), 'utf8')).lastIsolatedFolder).toBe(B)
    await m.stopAll()
  })

  it('cerrar antes del temporizador no deja un arranque tardío', async () => {
    seed()
    const m = mk({ tasksWin: true, winBackend })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    m.startBackgroundWarmup()
    await m.stopAll()
    await advanceWarmup()
    expect(started).toHaveLength(0)
  })

  it('cerrar mientras relee la política cancela antes de crear el servidor', async () => {
    seed()
    let release!: () => void
    const refresh = new Promise<void>((resolve) => {
      release = resolve
    })
    const m = mk({ tasksWin: true, winBackend, win: { ...f.host, refresh: () => refresh } })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    m.startBackgroundWarmup()
    await advanceWarmup()
    const stopping = m.stopAll()
    release()
    await stopping
    expect(started).toHaveLength(0)
    expect(m.liveServers()).toHaveLength(0)
  })

  it('cerrar con el motor aún arrancando espera y detiene su handle', async () => {
    seed()
    let release!: () => void
    const slow = new Promise<void>((resolve) => {
      release = resolve
    })
    starts.before = async () => slow
    const m = mk({ tasksWin: true, winBackend })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    m.startBackgroundWarmup()
    await advanceWarmup()
    await vi.waitFor(() => expect(started).toHaveLength(1))
    let closed = false
    const closing = m.stopAll().then(() => {
      closed = true
    })
    await Promise.resolve()
    expect(closed).toBe(false)
    release()
    await closing
    expect(stops).toEqual([A])
    expect(m.liveServers()).toHaveLength(0)
  })

  it('macOS y Windows sin bandera o proveedor no precargan', async () => {
    seed()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    for (const m of [mk(), mk({ tasksWin: true }), new TasksManager({ platform: 'darwin', tasksWin: true, winBackend })]) {
      m.startBackgroundWarmup()
      expect(m.keepWarm(A, false)).toBe(false)
    }
    await advanceWarmup()
    expect(started).toHaveLength(0)
  })
})

it('Overdrive Windows ata video al host y recibe solo URL/token del proxy; al parar revoca', async () => {
  videoState.enabled = true
  seed()
  const m = mk({ tasksWin: true, winBackend })
  await m.start(A)
  expect(videoState.binding!.folder).toBe(A)
  expect(videoState.binding!.toAgentPath!('C:\\lzx\\tareas\\a\\promo.mp4')).toBe('/win/c/lzx/tareas/a/promo.mp4')
  expect(videoState.timeout).toBe(960000)
  // La config se entrega inline al servidor, sin el secreto real.
  expect(JSON.stringify(started[0])).not.toContain('real-video-test')
  expect(routes).toContain('video')
  expect(JSON.stringify(started[0])).toContain('proxy-video')
  await m.stopAll()
  expect(videoState.revoked).toEqual(['real-video-test'])
})

it('la atadura real de Overdrive recupera la evidencia paginada desde el directorio del motor', async () => {
  const { overdriveEngine, overdriveRequest } = await import('../video/fixtures/overdrive')
  const { videoEvidence } = await import('../video/request')
  videoState.enabled = true
  seed()
  nextPaths.value = { map: { kind: 'identity' }, directory: '/caja-del-motor' }
  const m = mk({ tasksWin: true, winBackend })
  await m.start(A)
  const original = globalThis.fetch
  globalThis.fetch = overdriveEngine('ses_overdriveBinding', '/caja-del-motor')
  try {
    const binding = videoState.binding!
    expect(await binding.session!(A)).toBe('ses_overdriveBinding')
    const request = await binding.request!(A, 'ses_overdriveBinding', false)
    expect(request).toBe('msg_human')
    expect(videoEvidence('ses_overdriveBinding', request!)).toBe(overdriveRequest)
  } finally {
    globalThis.fetch = original
    await m.stopAll()
  }
})
