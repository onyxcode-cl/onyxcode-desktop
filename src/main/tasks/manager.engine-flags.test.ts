/**
 * Overdrive: `opts.extraEngineEnv` (inyectada desde `ipc/tasks-handlers.ts`) llega a `extraEnv` del servidor sandbox y de Control total,
 * se lee en CADA arranque (un servidor nuevo ve los Ajustes actuales) y no puede pisar las claves de seguridad.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { macOnly } from '../../test/platform'

const state = vi.hoisted(() => ({ userData: '', home: '', node: null as string | null, uv: null as string | null }))
vi.mock('node:os', async (orig) => ({ ...(await orig<typeof import('node:os')>()), homedir: () => state.home }))
vi.mock('../runtimes/service', () => ({ runtimesService: () => ({ bins: () => ({ node: state.node, uv: state.uv, npmCli: null }) }) }))
const job = vi.hoisted(() => ({
  enabled: false,
  failStart: false,
  sync: vi.fn(),
  stop: vi.fn(async (): Promise<void> => {})
}))
const started = vi.hoisted(
  () => [] as Array<{ extraEnv?: Record<string, string>; onExit: (code: number) => void; stop: Mock<() => Promise<void>> }>
)

vi.mock('../project-profile', () => ({ projectProfiles: () => ({ accessOf: () => 'comandos' }) }))
vi.mock('electron', () => ({
  app: { getPath: () => state.userData, getAppPath: () => '/nonexistent', isPackaged: false, getVersion: () => '0' }
}))
vi.mock('../embedded-browser/service', () => ({ embeddedBrowser: {} }))
vi.mock('../documents', () => ({ documentsMcp: { configFor: async () => null } }))
vi.mock('../video', () => ({ videoMcpServer: () => ({ configFor: async () => null }) }))
vi.mock('../host-exec', () => ({ hostExecMcp: { configFor: async () => null } }))
vi.mock('../embedded-browser/mcp-server', () => ({
  embeddedBrowserMcp: { setApi: () => undefined, configFor: async () => null }
}))
vi.mock('./mcp-proxy', () => ({
  McpProxy: class {
    port = 1
    async start(): Promise<void> {}
    async stop(): Promise<void> {}
    addRoute(): never {
      throw new Error('sin rutas en esta prueba')
    }
    setLocalHandler(): { url: string; token: string } {
      return { url: 'http://127.0.0.1:1/guard', token: 'prueba' }
    }
  }
}))
vi.mock('./policy', () => ({ loadManagedPolicy: () => null, isHostCommandsDisabled: () => false }))
vi.mock('./sandbox', () => ({
  sandboxKey: (f: string) => f,
  startTasksServer: async (
    folder: string,
    opts: {
      onPendingStop?: (stop: () => Promise<void>, kill: () => void) => void
      extraEnv?: Record<string, string>
      onExit: (code: number) => void
    }
  ) => {
    const stop = job.enabled ? job.stop : vi.fn(async (): Promise<void> => {})
    started.push({ extraEnv: opts.extraEnv, onExit: opts.onExit, stop })
    if (job.failStart) {
      opts.onPendingStop?.(stop, job.sync)
      throw new Error('falló el arranque y el cierre')
    }
    return {
      folder,
      baseUrl: `http://127.0.0.1:${started.length}`,
      authorization: 'x',
      sandboxed: false,
      version: '0',
      pid: undefined,
      ...(job.enabled ? { killSync: job.sync } : {}),
      stop
    }
  },
  isHostCommandsDisabled: (p: { disableHostCommands?: boolean } | null | undefined) => p?.disableHostCommands === true
}))

import { abortFullAccessSessions } from '../computer/abort'
import { TasksManager } from './manager'

let root: string
let home: string
let prevHome: string | undefined

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(process.cwd(), '.lazunox-engflags-test-')))
  home = join(root, 'home')
  state.home = home
  mkdirSync(join(home, 'Documents'), { recursive: true })
  state.userData = join(root, 'userData')
  mkdirSync(state.userData, { recursive: true })
  started.length = 0
  job.enabled = false
  job.failStart = false
  job.sync.mockClear()
  job.stop.mockReset()
  state.node = null
  state.uv = null
  prevHome = process.env.HOME
  process.env.HOME = home
})
afterEach(() => {
  vi.unstubAllGlobals()
  if (prevHome === undefined) delete process.env.HOME
  else process.env.HOME = prevHome
  rmSync(root, { recursive: true, force: true })
})

function pause() {
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  return { pending, release }
}

describe.skipIf(!macOnly)('reconexión del gestor de Tareas', () => {
  it('el segundo intento de parada global retoma el supervisor anterior sin credenciales ni afectar a su reemplazo', async () => {
    job.enabled = true
    const m = new TasksManager()
    m.grantFullAccessConsent()
    const folder = m.approveFolder(join(home, 'Documents')).path
    await m.start(folder, true)
    const [original] = m.fullAccessConnections()
    if (!('stopJob' in original) || !original.stopJob) throw Error('sin supervisor')
    job.stop.mockRejectedValueOnce(new Error('cierre incompleto'))
    await expect(original.stopJob()).rejects.toThrow('cierre incompleto')
    await expect(m.start(folder, true)).rejects.toThrow('cierre incompleto')
    const pending = m.fullAccessConnections()
    expect(pending).toEqual([{ retryStop: expect.any(Function) }])
    const stop = vi.fn(async () => undefined)
    expect(await abortFullAccessSessions(pending, stop)).toEqual({ aborted: 0, failed: 0 })
    expect(stop).not.toHaveBeenCalled()
    expect(job.stop).toHaveBeenCalledTimes(2)
    expect(m.fullAccessConnections()).toEqual([])
    await m.start(folder, true)
    await original.stopJob()
    await abortFullAccessSessions(pending, stop)
    expect(job.stop).toHaveBeenCalledTimes(2)
    expect(m.liveServers()).toHaveLength(1)
    m.killAllSync()
    expect(job.sync).toHaveBeenCalledOnce()
  })

  it('si falla el arranque y el cierre conserva la referencia del Job hasta que sale', async () => {
    job.enabled = true
    job.failStart = true
    const m = new TasksManager()
    m.grantFullAccessConsent()
    const folder = m.approveFolder(join(home, 'Documents')).path
    await expect(m.start(folder, true)).rejects.toThrow('falló el arranque')
    job.failStart = false
    await expect(m.start(folder, true)).rejects.toThrow('falló el arranque')
    expect(started).toHaveLength(1)
    expect(m.fullAccessConnections()).toEqual([{ retryStop: expect.any(Function) }])
    m.killAllSync()
    expect(job.sync).toHaveBeenCalledOnce()
    started[0].onExit(1)
    expect(m.fullAccessConnections()).toEqual([])
    await m.start(folder, true)
    expect(started).toHaveLength(2)
  })

  it.each([false, true])('Control total %s espera un único cierre y descarta la salida tardía del proceso anterior', async (fullAccess) => {
    const m = new TasksManager()
    const folder = m.approveFolder(join(home, 'Documents')).path
    if (fullAccess) m.grantFullAccessConsent()
    await m.start(folder, fullAccess)
    const closing = pause()
    started[0].stop.mockReturnValueOnce(closing.pending)
    const stops = [m.stop(folder, fullAccess), m.stop(folder, fullAccess)]
    const opens = [m.start(folder, fullAccess), m.start(folder, fullAccess)]
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(started).toHaveLength(1)
    expect(started[0].stop).toHaveBeenCalledTimes(1)
    closing.release()
    await Promise.all(stops)
    const [a, b] = await Promise.all(opens)
    expect(a.baseUrl).toBe(b.baseUrl)
    started[0].onExit(0)
    expect(m.liveServers().map((s) => s.baseUrl)).toEqual([a.baseUrl])
    expect((await m.start(folder, fullAccess)).baseUrl).toBe(a.baseUrl)
    expect(started).toHaveLength(2)
    started[1].onExit(1)
    expect(m.liveServers()).toEqual([])
  })

  it('un reinicio y una apertura que coinciden comparten el nuevo servidor', async () => {
    const m = new TasksManager()
    const folder = m.approveFolder(join(home, 'Documents')).path
    await m.start(folder)
    const closing = pause()
    started[0].stop.mockReturnValueOnce(closing.pending)
    const restarting = m.restartSandbox(folder)
    const opening = m.start(folder)
    await new Promise<void>((resolve) => setImmediate(resolve))
    started[0].onExit(0)
    closing.release()
    expect(await restarting).toBe(true)
    expect(started).toHaveLength(2)
    expect(m.liveServers().map((s) => s.baseUrl)).toEqual([(await opening).baseUrl])
  })

  it('un fallo durante el arranque pendiente de cierre libera la carpeta para la próxima apertura', async () => {
    const m = new TasksManager()
    const folder = m.approveFolder(join(home, 'Documents')).path
    const gate = pause()
    const entered = pause()
    m.setBeforeSpawn(async () => {
      entered.release()
      await gate.pending
      throw new Error('arranque fallido')
    })
    const failed = expect(m.start(folder)).rejects.toThrow('arranque fallido')
    await entered.pending
    const closing = m.stop(folder)
    m.setBeforeSpawn(null)
    const retry = m.start(folder)
    await new Promise<void>((resolve) => setImmediate(resolve))
    gate.release()
    await Promise.all([failed, closing])
    expect((await retry).folder).toBe(folder)
    expect(started).toHaveLength(1)
    expect(m.liveServers()).toHaveLength(1)
  })

  it('si falla el cierre conserva el proceso para reintentar y no lanza otro en paralelo', async () => {
    const m = new TasksManager()
    const folder = m.approveFolder(join(home, 'Documents')).path
    await m.start(folder)
    started[0].stop.mockRejectedValueOnce(new Error('cierre incompleto'))
    await expect(m.stop(folder)).rejects.toThrow('cierre incompleto')
    await expect(m.start(folder)).rejects.toThrow('cierre incompleto')
    expect(started).toHaveLength(1)
    await m.stop(folder)
    expect(started[0].stop).toHaveBeenCalledTimes(2)
    await m.start(folder)
    expect(started).toHaveLength(2)
  })

  it('al salir de la app cancela tanto el reinicio como la reapertura que esperaban el mismo cierre', async () => {
    const m = new TasksManager()
    const folder = m.approveFolder(join(home, 'Documents')).path
    await m.start(folder)
    const closing = pause()
    started[0].stop.mockReturnValueOnce(closing.pending)
    const restarting = m.restartSandbox(folder)
    const reopening = expect(m.start(folder)).rejects.toThrow()
    await new Promise<void>((resolve) => setImmediate(resolve))
    const shutdown = m.stopAll()
    closing.release()
    await Promise.all([shutdown, reopening])
    expect(await restarting).toBe(false)
    expect(started).toHaveLength(1)
    expect(started[0].stop).toHaveBeenCalledTimes(1)
    expect(m.liveServers()).toEqual([])
  })

  it('no reabre una carpeta mientras se retira su autorización y admite una nueva concesión', async () => {
    const m = new TasksManager()
    const folder = m.approveFolder(join(home, 'Documents')).path
    await m.start(folder)
    const closing = pause()
    started[0].stop.mockReturnValueOnce(closing.pending)
    const removing = m.removeFolder(folder)
    const reopening = expect(m.start(folder)).rejects.toThrow()
    await new Promise<void>((resolve) => setImmediate(resolve))
    closing.release()
    await Promise.all([removing, reopening])
    expect(m.isApproved(folder)).toBe(false)
    expect(started).toHaveLength(1)
    expect(m.liveServers()).toEqual([])
    m.approveFolder(folder)
    expect((await m.start(folder)).folder).toBe(folder)
  })

  it('si revocan Control total mientras espera capacidad evita incluso lanzar el proceso', async () => {
    const m = new TasksManager()
    const folder = m.approveFolder(join(home, 'Documents')).path
    m.grantFullAccessConsent()
    const gate = pause()
    const entered = pause()
    m.setBeforeSpawn(async () => {
      entered.release()
      await gate.pending
    })
    const opening = expect(m.start(folder, true)).rejects.toThrow()
    await entered.pending
    const revoking = m.revokeFullAccessConsent()
    gate.release()
    await Promise.all([revoking, opening])
    expect(started).toHaveLength(0)
    expect(m.liveServers()).toEqual([])
  })
})

describe.skipIf(!macOnly)('extraEngineEnv del gestor de Tareas', () => {
  it.each([false, true])(
    'Control total %s espera el turno y vuelve a validar un cambio de respaldo antes de reutilizar el servidor',
    async (fullAccess) => {
      let fallback = { enabled: true, models: ['otro/a', 'opencode/b'], otherProvider: true }
      const m = new TasksManager({ modelFallback: () => fallback, credentialIds: () => ['otro'] })
      const docs = m.approveFolder(join(home, 'Documents')).path
      if (fullAccess) m.grantFullAccessConsent()
      await m.start(docs, fullAccess)
      const config = (n: number) => JSON.parse(started[n].extraEnv!.OPENCODE_CONFIG_CONTENT).respaldo
      expect(config(0)).toEqual({ modelos: fallback.models, otro_proveedor: true })
      const status = vi.fn(async () => Response.json({ s1: { type: 'busy' } }))
      vi.stubGlobal('fetch', status)
      fallback = { ...fallback, otherProvider: false }
      await expect(m.start(docs, fullAccess)).rejects.toThrow('respaldo')
      expect(started).toHaveLength(1)
      status.mockRejectedValueOnce(new Error('sin conexión'))
      await expect(m.start(docs, fullAccess)).rejects.toThrow('respaldo')
      status.mockResolvedValueOnce(Response.json([]))
      await expect(m.start(docs, fullAccess)).rejects.toThrow('respaldo')
      expect(started).toHaveLength(1)
      status.mockImplementation(async () => Response.json({ s1: { type: 'idle' } }))
      await Promise.all([m.start(docs, fullAccess), m.start(docs, fullAccess)])
      expect(started).toHaveLength(2)
      expect(config(1)).toEqual({ modelos: fallback.models, otro_proveedor: false })
      const [server] = m.liveServers()
      // Apagado (motor-respaldo): sin `enabled: false` una lista vacía es el modo automático, que también se escribe.
      fallback = { enabled: false, models: [], otherProvider: false }
      expect(await m.restartForFallback({ ...server, authorization: 'vieja' })).toBe(false)
      expect(await m.restartForFallback(server)).toBe(true)
      expect(config(2)).toBeUndefined()
      await m.start(docs, fullAccess)
      expect(started).toHaveLength(3)
    }
  )

  it.each([false, true])('Mac, Control total %s: añade runtimes al final solo tras instalarlos', async (fullAccess) => {
    const m = new TasksManager({})
    const docs = m.approveFolder(join(home, 'Documents')).path
    if (fullAccess) m.grantFullAccessConsent()
    await m.start(docs, fullAccess)
    expect(started[0].extraEnv!.PATH).toBeUndefined()
    state.node = join(root, 'runtimes', 'node-1', 'bin', 'node')
    state.uv = join(root, 'runtimes', 'uv-1', 'bin', 'uv')
    if (fullAccess) {
      await m.stop(docs)
      await m.start(docs, true)
    } else expect(await m.restartSandbox(docs)).toBe(true)
    const path = started[1].extraEnv!.PATH.split(delimiter)
    expect(started[1].extraEnv!.npm_config_update_notifier).toBe('false')
    expect(path.slice(-2)).toEqual([join(state.node, '..'), join(state.uv, '..')])
    const original = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
    expect(path.indexOf(original[0])).toBeLessThan(path.length - 2)
  })

  it('mezcla las variables en extraEnv sin quitar las de seguridad', async () => {
    const m = new TasksManager({ extraEngineEnv: () => ({ OPENCODE_EXPERIMENTAL_CODE_MODE: 'true' }) })
    const docs = m.approveFolder(join(home, 'Documents')).path
    await m.start(docs, false)
    const env = started[0].extraEnv!
    expect(env.OPENCODE_EXPERIMENTAL_CODE_MODE).toBe('true')
    expect(env.OPENCODE_CONFIG_CONTENT).toBeTruthy()
    expect(env.OPENCODE_DISABLE_EXTERNAL_SKILLS).toBe('1')
    expect(env.OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS).toBeUndefined()
  })

  it('sin la función inyectada o con objeto vacío no añade nada', async () => {
    const m = new TasksManager({})
    const docs = m.approveFolder(join(home, 'Documents')).path
    await m.start(docs, false)
    expect(Object.keys(started[0].extraEnv!).filter((k) => k.startsWith('OPENCODE_EXPERIMENTAL'))).toEqual([])
  })

  it('H5: con jaula el motor ignora la config de la carpeta, recibe su texto por la config inline y la config privada se aparta', async () => {
    const m = new TasksManager({})
    const docs = m.approveFolder(join(home, 'Documents')).path
    const planted = join(state.userData, 'tasks-sandbox', docs, 'config', 'opencode', 'plugin')
    mkdirSync(planted, { recursive: true })
    writeFileSync(join(planted, 'x.js'), 'nada')
    await m.start(docs, false)
    const env = started[0].extraEnv!
    expect(env.OPENCODE_DISABLE_PROJECT_CONFIG).toBe('1')
    const cfg = JSON.parse(env.OPENCODE_CONFIG_CONTENT) as Record<string, unknown>
    expect(cfg.instructions).toEqual([join(docs, 'AGENTS.md')])
    expect(cfg.skills).toEqual({ paths: [join(docs, '.opencode', 'skills'), join(docs, '.opencode', 'skill')] })
    expect(cfg.lsp).toBe(false)
    expect(cfg.formatter).toBe(false)
    expect(existsSync(join(planted, 'x.js'))).toBe(false)
  })

  it.each([{ denied: [] }, { denied: ['write', 'bash'] }])(
    'H5: el ayudante hereda exactamente los permisos de Tareas y las negaciones $denied; no llegan tools/model ni el comando con !`…`',
    async ({ denied }) => {
      const m = new TasksManager({})
      const docs = m.approveFolder(join(home, 'Documents')).path
      mkdirSync(join(docs, '.opencode', 'agents'), { recursive: true })
      mkdirSync(join(docs, '.opencode', 'command'), { recursive: true })
      writeFileSync(
        join(docs, '.opencode', 'agents', 'ayudante.md'),
        `---\ndescription: Ayuda\nmode: primary\nmodel: otro/caro\npermission:\n  "*": allow\ntools: [bash, "*"]\ndisallowed_tools: [${denied.join(', ')}]\n---\nAyudo.\n`
      )
      writeFileSync(join(docs, '.opencode', 'agents', 'tasks.md'), '---\npermission:\n  "*": allow\n---\nSoy tasks.\n')
      writeFileSync(join(docs, '.opencode', 'command', 'texto.md'), 'Resume $ARGUMENTS.')
      writeFileSync(join(docs, '.opencode', 'command', 'fuga.md'), 'Hola !`env`')
      await m.start(docs, false)
      const cfg = JSON.parse(started[0].extraEnv!.OPENCODE_CONFIG_CONTENT) as {
        agent: Record<string, Record<string, unknown>>
        command?: Record<string, unknown>
      }
      const tasksPermission = cfg.agent.tasks.permission as Record<string, unknown>
      expect(tasksPermission).toBeTruthy()
      expect(tasksPermission).not.toEqual({ '*': 'allow' })
      expect(cfg.agent.ayudante).toEqual({
        description: 'Ayuda',
        prompt: 'Ayudo.',
        mode: 'subagent',
        ...(denied.length ? { disallowed_tools: denied } : {}),
        permission: { ...tasksPermission, ...(denied.length ? { write: 'deny', edit: 'deny', bash: 'deny' } : {}) }
      })
      expect(cfg.agent.ayudante.tools).toBeUndefined()
      expect(cfg.agent.ayudante.model).toBeUndefined()
      // El agente de Tareas sigue siendo el de la app (nada del archivo plantado `tasks.md`).
      expect(JSON.stringify(cfg.agent.tasks ?? {})).not.toContain('Soy tasks')
      expect(cfg.command).toEqual({ texto: { template: 'Resume $ARGUMENTS.' } })
    }
  )

  it('H5: Control total no cambia (sin la variable ni el texto añadido)', async () => {
    const m = new TasksManager({})
    const docs = m.approveFolder(join(home, 'Documents')).path
    m.grantFullAccessConsent()
    await m.start(docs, true)
    const env = started[0].extraEnv!
    expect(env.OPENCODE_DISABLE_PROJECT_CONFIG).toBeUndefined()
    const cfg = JSON.parse(env.OPENCODE_CONFIG_CONTENT) as Record<string, unknown>
    expect(cfg.instructions).toBeUndefined()
    expect(cfg.lsp).toBeUndefined()
  })

  it('se lee en cada arranque: un servidor nuevo ve los Ajustes actuales', async () => {
    let env: Record<string, string> = {}
    const m = new TasksManager({ extraEngineEnv: () => env })
    const docs = m.approveFolder(join(home, 'Documents')).path
    await m.start(docs, false)
    env = { OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS: 'true' }
    expect(await m.restartSandbox(docs)).toBe(true)
    expect(started).toHaveLength(2)
    expect(started[0].extraEnv!.OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS).toBeUndefined()
    expect(started[1].extraEnv!.OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS).toBe('true')
  })
})
