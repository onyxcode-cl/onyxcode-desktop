import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ENGINE_EXPERIMENTS_DEFAULTS } from '@shared/engine-experiments'
import type { EngineLimits } from '@shared/engine-limits'
import { modelFallbackKey } from '@shared/model-fallback'
import type { EngineExperiments, ModelFallback, ServerState } from '@shared/types'
import { installEngineFlagsRestart, mainFlagsOf, type EngineFlagsLiveServer, type EngineFlagsRestartDeps } from './engine-flags-restart'

// El disco real (¿existe la política del administrador en esta máquina?) no entra en las pruebas: se controla aquí.
const policy = vi.hoisted(() => ({ exists: false }))
vi.mock('./engine-lastmile', async () => {
  const lm = await import('@shared/engine-lastmile-env')
  return { engineLastMileEnv: (s: object) => lm.engineLastMileEnvFor(s, { platform: 'darwin', exists: policy.exists }) }
})

type S = {
  engineExperiments: EngineExperiments
  engineLimits?: EngineLimits
  rememberAlways?: boolean
  userHooksEnabled?: boolean
  userHooksSha256?: string | null
  webSearchAnyProvider?: boolean
  permissionSuggestions?: boolean
  recentFolders?: string[]
  theme?: string
  modelFallback?: ModelFallback
}

const on = (over: Partial<EngineExperiments>): EngineExperiments => ({ ...ENGINE_EXPERIMENTS_DEFAULTS, ...over })
const flag = (chat: boolean, code: boolean, tasks: boolean) => ({ chat, code, tasks })

function harness(
  initial: S,
  opts: {
    idle?: boolean
    serverState?: ServerState
    live?: EngineFlagsLiveServer[]
    permissionDir?: string
    hooksFile?: string
    liveFolders?: string[]
    mainEnvApplied?: EngineFlagsRestartDeps['mainEnvApplied']
  } = {}
) {
  let current = initial
  const listeners = new Set<(s: S) => void>()
  const idle = { value: opts.idle ?? true }
  const server = {
    restart: vi.fn(async () => undefined),
    getStatus: () => ({ state: opts.serverState ?? ('ready' as ServerState), restarts: 0 }),
    getConnection: () => ({ baseUrl: 'http://main', authorization: 'a', username: 'u', chatDirectory: '/chat' })
  }
  const live = opts.live ?? []
  const tasks = {
    liveServers: () => live,
    restartSandbox: vi.fn(async () => true),
    restartForFallback: vi.fn(async (s: EngineFlagsLiveServer) => {
      s.fallbackKey = modelFallbackKey(current.modelFallback)
      return true
    })
  }
  const isIdle = vi.fn(async (_url: string, _auth: string, _dirs: string[]) => idle.value)
  const notify = vi.fn()
  const deps: EngineFlagsRestartDeps = {
    settings: {
      get: () => current,
      onChange: (l) => {
        listeners.add(l)
        return () => listeners.delete(l)
      }
    },
    server,
    tasks,
    chatDirectory: '/chat',
    liveFolders: () => opts.liveFolders ?? [],
    permissionDir: opts.permissionDir,
    hooksFile: opts.hooksFile,
    mainEnvApplied: opts.mainEnvApplied,
    isIdle,
    notify,
    retryMs: 1000,
    now: () => Date.now()
  }
  const dispose = installEngineFlagsRestart(deps)
  const change = async (next: S): Promise<void> => {
    current = next
    listeners.forEach((l) => l(next))
    await vi.advanceTimersByTimeAsync(0)
  }
  return { server, tasks, isIdle, notify, idle, change, dispose, handle: dispose }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(10_000)
})
afterEach(() => vi.useRealTimers())

const base: S = { engineExperiments: ENGINE_EXPERIMENTS_DEFAULTS }

describe('reinicio al cambiar las funciones experimentales', () => {
  it('reinicia el sidecar principal si cambió su entorno y está ocioso', async () => {
    const h = harness(base)
    await h.change({ engineExperiments: on({ codeMode: flag(false, true, false) }) })
    expect(h.server.restart).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('restarted')
    expect(h.tasks.restartSandbox).not.toHaveBeenCalled()
  })

  it('un cambio irrelevante de Ajustes no reinicia nada', async () => {
    const h = harness(base)
    await h.change({ ...base, theme: 'dark', recentFolders: ['/x'] })
    expect(h.server.restart).not.toHaveBeenCalled()
    expect(h.isIdle).not.toHaveBeenCalled()
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('Chat y Code comparten sidecar: apagar uno estando el otro encendido no reinicia', async () => {
    const h = harness({ engineExperiments: on({ codeMode: flag(true, true, false) }) })
    await h.change({ engineExperiments: on({ codeMode: flag(false, true, false) }) })
    await h.change({ engineExperiments: on({ codeMode: flag(true, true, false) }) })
    expect(h.server.restart).not.toHaveBeenCalled()
  })

  it('subagentes del Chat (F8-B206): con Code ya encendido la variable no cambia, pero sí el permiso del Chat → reinicia', async () => {
    const h = harness({ engineExperiments: on({ backgroundSubagents: flag(false, true, false) }) })
    await h.change({ engineExperiments: on({ backgroundSubagents: flag(true, true, false) }) })
    expect(h.server.restart).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('restarted')
  })

  it('un cambio solo de Tareas no toca el sidecar principal', async () => {
    const live: EngineFlagsLiveServer[] = [
      { folder: '/p', directory: '/p', fullAccess: false, baseUrl: 'http://t', authorization: 'b', startedAt: 1 }
    ]
    const h = harness(base, { live })
    await h.change({ engineExperiments: on({ backgroundSubagents: flag(true, true, false) }) })
    expect(h.server.restart).not.toHaveBeenCalled()
    expect(h.tasks.restartSandbox).toHaveBeenCalledWith('/p')
  })

  it('con turnos en curso avisa una vez, espera y reinicia cuando queda ocioso', async () => {
    const h = harness(base, { idle: false })
    await h.change({ engineExperiments: on({ codeMode: flag(false, true, false) }) })
    expect(h.server.restart).not.toHaveBeenCalled()
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenLastCalledWith('pending')
    await vi.advanceTimersByTimeAsync(3000)
    expect(h.server.restart).not.toHaveBeenCalled()
    expect(h.notify).toHaveBeenCalledTimes(1)
    h.idle.value = true
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.server.restart).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenLastCalledWith('restarted')
  })

  it('si la persona deshace el cambio antes de que acabe el turno, no reinicia', async () => {
    const h = harness(base, { idle: false })
    await h.change({ engineExperiments: on({ codeMode: flag(false, true, false) }) })
    await h.change(base)
    h.idle.value = true
    await vi.advanceTimersByTimeAsync(5000)
    expect(h.server.restart).not.toHaveBeenCalled()
  })

  it('Overdrive: reinicia solo los sandbox ociosos, no Control total ni los nacidos después del cambio', async () => {
    const live: EngineFlagsLiveServer[] = [
      { folder: '/a', directory: '/a', fullAccess: false, baseUrl: 'http://a', authorization: 'a', startedAt: 1 },
      { folder: '/b', directory: '/b', fullAccess: false, baseUrl: 'http://b', authorization: 'b', startedAt: 1 },
      { folder: '/full', directory: '/full', fullAccess: true, baseUrl: 'http://f', authorization: 'f', startedAt: 1 },
      { folder: '/new', directory: '/new', fullAccess: false, baseUrl: 'http://n', authorization: 'n', startedAt: 99_999 }
    ]
    const h = harness(base, { live })
    h.isIdle.mockImplementation(async (url: string) => url !== 'http://b')
    await h.change({ engineExperiments: on({ codeMode: flag(false, false, true) }) })
    expect(h.tasks.restartSandbox).toHaveBeenCalledTimes(1)
    expect(h.tasks.restartSandbox).toHaveBeenCalledWith('/a')
    expect(h.notify).toHaveBeenCalledWith('pending')
    h.isIdle.mockImplementation(async () => true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.tasks.restartSandbox).toHaveBeenCalledTimes(2)
    expect(h.tasks.restartSandbox).toHaveBeenLastCalledWith('/b')
    await vi.advanceTimersByTimeAsync(5000)
    expect(h.tasks.restartSandbox).toHaveBeenCalledTimes(2)
  })

  it('aplica la lista y la revocación a cada servidor al quedar libre, incluso con dos modos en la misma carpeta', async () => {
    const live = [false, true].map((fullAccess) => ({
      folder: '/a',
      directory: '/a',
      fullAccess,
      baseUrl: fullAccess ? 'http://f' : 'http://a',
      authorization: 'a',
      startedAt: 10_000,
      fallbackKey: modelFallbackKey(undefined)
    }))
    const h = harness(base, { live })
    const modelFallback = { enabled: true, models: ['p/a', 'p/b'], otherProvider: true }
    h.isIdle.mockImplementation(async (url) => url !== 'http://f')
    await h.change({ ...base, modelFallback })
    expect(h.tasks.restartForFallback).toHaveBeenCalledTimes(1)
    expect(h.tasks.restartForFallback).toHaveBeenCalledWith(live[0])
    expect(h.notify).toHaveBeenCalledWith('pending')
    h.isIdle.mockResolvedValue(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.tasks.restartForFallback).toHaveBeenCalledTimes(2)
    expect(live.every((s) => s.fallbackKey === modelFallbackKey(modelFallback))).toBe(true)
    await h.change({ ...base, modelFallback: { ...modelFallback, otherProvider: false } })
    expect(h.tasks.restartForFallback).toHaveBeenCalledTimes(4)
    await h.change({ ...base, modelFallback: { enabled: true, models: ['p/b', 'p/a'], otherProvider: false } })
    expect(h.tasks.restartForFallback).toHaveBeenCalledTimes(6)
    expect(h.tasks.restartSandbox).not.toHaveBeenCalled()
  })

  it('si se deshace una lista aplicada a medias solo actualiza los servidores que llegaron a adoptarla', async () => {
    const live = [false, true].map((fullAccess) => ({
      folder: '/a',
      directory: '/a',
      fullAccess,
      baseUrl: fullAccess ? 'http://f' : 'http://a',
      authorization: 'a',
      startedAt: 1,
      fallbackKey: modelFallbackKey(undefined)
    }))
    const h = harness(base, { live })
    h.isIdle.mockImplementation(async (url) => url === 'http://f')
    await h.change({ ...base, modelFallback: { enabled: true, models: ['otro/a'], otherProvider: true } })
    expect(h.tasks.restartForFallback).toHaveBeenCalledTimes(1)
    await h.change(base)
    expect(h.tasks.restartForFallback).toHaveBeenCalledTimes(2)
    expect(live.every((s) => s.fallbackKey === modelFallbackKey(undefined))).toBe(true)
    await vi.advanceTimersByTimeAsync(2000)
    expect(h.tasks.restartForFallback).toHaveBeenCalledTimes(2)
  })

  it('sidecar parado: no lo reinicia (el próximo arranque ya lee los Ajustes)', async () => {
    const h = harness(base, { serverState: 'stopped' })
    await h.change({ engineExperiments: on({ codeMode: flag(false, true, false) }) })
    expect(h.server.restart).not.toHaveBeenCalled()
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('R2: el estado del sidecar se consulta en el directorio de Chat y en las carpetas abiertas con confianza, NUNCA en las recientes', async () => {
    const h = harness({ ...base, recentFolders: ['/r1'] }, { liveFolders: ['/abierta'] })
    await h.change({ engineExperiments: on({ codeMode: flag(false, true, false) }), recentFolders: ['/r1', '/r2'] })
    expect(h.isIdle).toHaveBeenCalledWith('http://main', 'a', ['/chat', '/abierta'])
  })

  it('R2: sin carpetas de confianza abiertas solo se consulta el Chat', async () => {
    const h = harness({ ...base, recentFolders: ['/r1'] })
    await h.change({ engineExperiments: on({ codeMode: flag(false, true, false) }), recentFolders: ['/r1', '/r2'] })
    expect(h.isIdle).toHaveBeenCalledWith('http://main', 'a', ['/chat'])
  })

  it('al quitar el listener deja de reaccionar', async () => {
    const h = harness(base)
    h.dispose()
    await h.change({ engineExperiments: on({ codeMode: flag(false, true, false) }) })
    expect(h.server.restart).not.toHaveBeenCalled()
  })
})

describe('sondeo de inactividad del motor principal en curso', () => {
  const change = { ...base, webSearchAnyProvider: true }

  async function polling(opts?: Parameters<typeof harness>[1]) {
    const h = harness(base, opts)
    const result = Promise.withResolvers<boolean>()
    h.isIdle.mockReturnValueOnce(result.promise)
    await h.change(change)
    expect(h.isIdle).toHaveBeenCalledTimes(1)
    return { ...h, resolve: result.resolve }
  }

  it.each([true, false])('deshacer el cambio invalida la respuesta tardía (ocioso = %s)', async (idle) => {
    const h = await polling()
    await h.change(base)
    h.resolve(idle)
    await vi.advanceTimersByTimeAsync(5000)
    expect(h.server.restart).not.toHaveBeenCalled()
    expect(h.notify).not.toHaveBeenCalled()
    expect(h.isIdle).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])('al quitar el listener no reinicia ni avisa (ocioso = %s)', async (idle) => {
    const h = await polling()
    h.dispose()
    h.resolve(idle)
    await vi.advanceTimersByTimeAsync(5000)
    expect(h.server.restart).not.toHaveBeenCalled()
    expect(h.notify).not.toHaveBeenCalled()
    expect(h.isIdle).toHaveBeenCalledTimes(1)
  })

  it('si el motor se detuvo durante el sondeo, la respuesta no lo vuelve a arrancar', async () => {
    const h = await polling()
    vi.spyOn(h.server, 'getStatus').mockReturnValue({ state: 'stopped', restarts: 0 })
    h.resolve(true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(h.server.restart).not.toHaveBeenCalled()
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('una conexión nueva en el mismo puerto ya leyó el cambio y no hereda el sondeo anterior', async () => {
    const h = await polling()
    vi.spyOn(h.server, 'getConnection').mockReturnValue({ ...h.server.getConnection(), authorization: 'b' })
    h.resolve(true)
    await vi.advanceTimersByTimeAsync(0)
    h.handle.recheck()
    await vi.advanceTimersByTimeAsync(5000)
    expect(h.server.restart).not.toHaveBeenCalled()
    expect(h.notify).not.toHaveBeenCalled()
    expect(h.isIdle).toHaveBeenCalledTimes(1)
  })

  it('si hay otro cambio aplica el último una sola vez, también tras un aviso repetido', async () => {
    const h = await polling()
    await h.change({ ...change, permissionSuggestions: true })
    h.resolve(true)
    await vi.advanceTimersByTimeAsync(0)
    h.handle.recheck()
    await vi.advanceTimersByTimeAsync(5000)
    expect(h.server.restart).toHaveBeenCalledTimes(1)
    expect(h.notify.mock.calls).toEqual([['restarted']])
  })

  it('un ajuste posterior al reemplazo espera a que el nuevo motor quede libre', async () => {
    const h = await polling()
    vi.spyOn(h.server, 'getConnection').mockReturnValue({ ...h.server.getConnection(), baseUrl: 'http://nuevo' })
    h.idle.value = false
    await h.change({ ...change, permissionSuggestions: true })
    h.resolve(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.isIdle).toHaveBeenLastCalledWith('http://nuevo', 'a', ['/chat'])
    expect(h.server.restart).not.toHaveBeenCalled()
    h.idle.value = true
    await vi.advanceTimersByTimeAsync(5000)
    expect(h.server.restart).toHaveBeenCalledTimes(1)
    expect(h.notify.mock.calls).toEqual([['pending'], ['restarted']])
  })

  it.each(['antes', 'después'])('deshacer %s de que la recuperación quede lista respeta el entorno del nuevo proceso', async (when) => {
    let applied = mainFlagsOf(base)
    const opts = { serverState: 'ready' as ServerState, mainEnvApplied: () => applied }
    const h = await polling(opts)
    // Se recupera por su cuenta con el cambio ya aplicado y se reutiliza el puerto.
    applied = mainFlagsOf(change)
    vi.spyOn(h.server, 'getConnection').mockReturnValue({ ...h.server.getConnection(), authorization: 'b' })
    h.idle.value = false
    if (when === 'antes') opts.serverState = 'starting'
    await h.change(base)
    h.resolve(true)
    await vi.advanceTimersByTimeAsync(0)
    if (when === 'antes') {
      opts.serverState = 'ready'
      h.handle.recheck()
      await vi.advanceTimersByTimeAsync(0)
    }
    expect(h.isIdle).toHaveBeenLastCalledWith('http://main', 'b', ['/chat'])
    expect(h.server.restart).not.toHaveBeenCalled()
    h.server.restart.mockImplementation(async () => {
      applied = mainFlagsOf(base)
      h.handle.recheck() // Aviso de conexión durante el propio reinicio.
      return undefined
    })
    h.idle.value = true
    await vi.advanceTimersByTimeAsync(5000)
    expect(h.server.restart).toHaveBeenCalledTimes(1)
    expect(h.notify.mock.calls).toEqual([['pending'], ['restarted']])
    expect(h.isIdle).toHaveBeenCalledTimes(3)
  })

  it('no anuncia un reinicio cancelado durante el cierre del motor', async () => {
    const h = await polling()
    const restart = Promise.withResolvers<undefined>()
    h.server.restart.mockReturnValueOnce(restart.promise)
    h.resolve(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.server.restart).toHaveBeenCalledTimes(1)
    h.dispose()
    restart.resolve(undefined)
    await vi.advanceTimersByTimeAsync(5000)
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('si el motor no pudo reiniciarse no anuncia el éxito ni crea un bucle', async () => {
    const h = await polling()
    h.server.restart.mockRejectedValueOnce(new Error('cierre no confirmado'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      h.resolve(true)
      await vi.advanceTimersByTimeAsync(5000)
      expect(error).toHaveBeenCalledOnce()
      expect(h.server.restart).toHaveBeenCalledTimes(1)
      expect(h.notify).not.toHaveBeenCalled()
    } finally {
      error.mockRestore()
    }
  })
})

describe('config inline del sidecar principal (conectores en Code, F8-B203)', () => {
  type T = S & { codeTrustedMcp?: string[] }
  /** El «servidor» arranca con la huella de los Ajustes de ese momento (como `server.ts`). */
  function inlineHarness(opts: { idle?: boolean } = {}) {
    let current: T = { ...base, codeTrustedMcp: [] }
    const listeners = new Set<(s: S) => void>()
    const idle = { value: opts.idle ?? true }
    const extra = { value: '' }
    const wanted = (): string => JSON.stringify(current.codeTrustedMcp) + extra.value
    let applied: string | null = wanted()
    const isIdle = vi.fn(async () => idle.value)
    const server = {
      restart: vi.fn(async () => {
        applied = wanted()
      }),
      getStatus: () => ({ state: 'ready' as ServerState, restarts: 0 }),
      getConnection: () => ({ baseUrl: 'http://main', authorization: 'a', username: 'u', chatDirectory: '/chat' })
    }
    const notify = vi.fn()
    const handle = installEngineFlagsRestart({
      settings: {
        get: () => current,
        onChange: (l) => {
          listeners.add(l)
          return () => listeners.delete(l)
        }
      },
      server,
      chatDirectory: '/chat',
      isIdle,
      notify,
      retryMs: 1000,
      mainInline: { wanted, applied: () => applied }
    })
    const change = async (next: Partial<T>): Promise<void> => {
      current = { ...current, ...next }
      listeners.forEach((l) => l(current))
      await vi.advanceTimersByTimeAsync(0)
    }
    return { server, notify, idle, extra, change, handle, isIdle }
  }

  it('un aviso tardío de conectores no reinicia si la configuración ya coincide', async () => {
    const h = inlineHarness()
    const result = Promise.withResolvers<boolean>()
    h.isIdle.mockReturnValueOnce(result.promise)
    h.extra.value = '+crm'
    h.handle.recheck()
    h.extra.value = ''
    h.handle.recheck()
    result.resolve(true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(h.server.restart).not.toHaveBeenCalled()
    expect(h.notify).not.toHaveBeenCalled()
    expect(h.isIdle).toHaveBeenCalledTimes(1)
  })

  it('marcar un conector de confianza reinicia (ocioso) y avisa con el texto de conectores', async () => {
    const h = inlineHarness()
    await h.change({ codeTrustedMcp: ['gmail'] })
    expect(h.server.restart).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('restarted', 'connectors')
  })

  it('con turnos en curso NO reinicia: avisa una vez y espera a que quede ocioso', async () => {
    const h = inlineHarness({ idle: false })
    await h.change({ codeTrustedMcp: ['gmail'] })
    expect(h.server.restart).not.toHaveBeenCalled()
    expect(h.notify).toHaveBeenCalledWith('pending', 'connectors')
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.server.restart).not.toHaveBeenCalled()
    h.idle.value = true
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.server.restart).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledTimes(2)
  })

  it('recheck(): un conector nuevo (sin cambio de Ajustes) también reinicia; sin cambios no hace nada', async () => {
    const h = inlineHarness()
    h.handle.recheck()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.server.restart).not.toHaveBeenCalled()
    h.extra.value = '+crm'
    h.handle.recheck()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.server.restart).toHaveBeenCalledTimes(1)
  })

  it('un fallo al calcular la huella no reinicia a ciegas', async () => {
    const h = inlineHarness()
    h.extra.value = '+x'
    const boom = vi.spyOn(console, 'error').mockImplementation(() => {})
    Object.defineProperty(h.extra, 'value', {
      get: () => {
        throw new Error('ilegible')
      }
    })
    h.handle.recheck()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.server.restart).not.toHaveBeenCalled()
    boom.mockRestore()
  })

  it('tras dispose, recheck no hace nada', async () => {
    const h = inlineHarness()
    h.handle()
    h.extra.value = '+crm'
    h.handle.recheck()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.server.restart).not.toHaveBeenCalled()
  })
})

describe('reinicio al cambiar los límites de Modo código y shell', () => {
  const lim = (engineLimits: S['engineLimits']): S => ({ ...base, engineLimits })

  it('cambiar un límite reinicia el sidecar principal (ocioso) y avisa', async () => {
    const h = harness(base)
    await h.change(lim({ codeTimeoutMin: 30 }))
    expect(h.server.restart).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('restarted')
  })

  it('el campo ausente y el vacío son lo mismo: no reinicia; guardar el defecto tampoco', async () => {
    const h = harness(base)
    await h.change(lim({}))
    await h.change(lim({ shellLifeMin: 30 }))
    expect(h.server.restart).not.toHaveBeenCalled()
  })

  it('restablecer (vuelta a vacío) reinicia otra vez', async () => {
    const h = harness(base)
    await h.change(lim({ codeMaxCells: 5 }))
    await h.change(lim({}))
    expect(h.server.restart).toHaveBeenCalledTimes(2)
  })

  it('con turnos en curso espera como con las banderas', async () => {
    const h = harness(base, { idle: false })
    await h.change(lim({ shellOutputMb: 20 }))
    expect(h.server.restart).not.toHaveBeenCalled()
    expect(h.notify).toHaveBeenLastCalledWith('pending')
    h.idle.value = true
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.server.restart).toHaveBeenCalledTimes(1)
  })

  it('también relanza el sandbox de Overdrive', async () => {
    const live: EngineFlagsLiveServer[] = [
      { folder: '/p', directory: '/p', fullAccess: false, baseUrl: 'http://t', authorization: 'b', startedAt: 1 }
    ]
    const h = harness(base, { live })
    await h.change(lim({ codeMaxCalls: 50 }))
    expect(h.tasks.restartSandbox).toHaveBeenCalledWith('/p')
  })
})

describe('reinicio al cambiar «Recordar mis siempre» (rememberAlways)', () => {
  const PDIR = '/u/permisos-siempre'
  const rem = (rememberAlways: boolean | undefined): S => ({ ...base, rememberAlways })

  it('apagarlo reinicia el sidecar principal (ocioso) y avisa; encenderlo otra vez reinicia de nuevo', async () => {
    const h = harness(base, { permissionDir: PDIR })
    await h.change(rem(false))
    expect(h.server.restart).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('restarted')
    await h.change(rem(true))
    expect(h.server.restart).toHaveBeenCalledTimes(2)
  })

  it('el campo ausente y encendido son lo mismo: no reinicia', async () => {
    const h = harness(base, { permissionDir: PDIR })
    await h.change(rem(true))
    await h.change(rem(undefined))
    expect(h.server.restart).not.toHaveBeenCalled()
  })

  it('con turnos en curso espera (aviso pendiente) y reinicia al quedar ocioso', async () => {
    const h = harness(base, { idle: false, permissionDir: PDIR })
    await h.change(rem(false))
    expect(h.server.restart).not.toHaveBeenCalled()
    expect(h.notify).toHaveBeenLastCalledWith('pending')
    h.idle.value = true
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.server.restart).toHaveBeenCalledTimes(1)
  })

  it('también relanza el sandbox de Overdrive', async () => {
    const live: EngineFlagsLiveServer[] = [
      { folder: '/p', directory: '/p', fullAccess: false, baseUrl: 'http://t', authorization: 'b', startedAt: 1 }
    ]
    const h = harness(base, { live, permissionDir: PDIR })
    await h.change(rem(false))
    expect(h.tasks.restartSandbox).toHaveBeenCalledWith('/p')
  })

  it('sin carpeta de permisos (no hay nada que pasar al motor) el interruptor no reinicia', async () => {
    const h = harness(base)
    await h.change(rem(false))
    expect(h.server.restart).not.toHaveBeenCalled()
  })
})

describe('reinicio al cambiar «Activar ganchos» (userHooksEnabled)', () => {
  const HF = '/u/hooks/hooks.json'
  const SHA = 'ab'.repeat(32)
  // Con la huella guardada (sin ella el motor no recibe ni el archivo, y el interruptor por sí solo no cambia nada).
  const hk = (userHooksEnabled: boolean | undefined, userHooksSha256: string | null = SHA): S => ({
    ...base,
    userHooksEnabled,
    userHooksSha256
  })

  it('encenderlo reinicia el sidecar principal (ocioso) y avisa; apagarlo reinicia de nuevo', async () => {
    const h = harness(base, { hooksFile: HF })
    await h.change(hk(true))
    expect(h.server.restart).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('restarted')
    await h.change(hk(false))
    expect(h.server.restart).toHaveBeenCalledTimes(2)
  })

  it('ausente y apagado son lo mismo: no reinicia', async () => {
    const h = harness(base, { hooksFile: HF })
    await h.change(hk(false))
    await h.change(hk(undefined))
    expect(h.server.restart).not.toHaveBeenCalled()
  })

  it('con turnos en curso espera (aviso pendiente) y reinicia al quedar ocioso', async () => {
    const h = harness(base, { idle: false, hooksFile: HF })
    await h.change(hk(true))
    expect(h.server.restart).not.toHaveBeenCalled()
    expect(h.notify).toHaveBeenLastCalledWith('pending')
    h.idle.value = true
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.server.restart).toHaveBeenCalledTimes(1)
  })

  it('NO relanza el sandbox de Overdrive: los ganchos nunca entran allí', async () => {
    const live: EngineFlagsLiveServer[] = [
      { folder: '/p', directory: '/p', fullAccess: false, baseUrl: 'http://t', authorization: 'b', startedAt: 1 }
    ]
    const h = harness(base, { live, hooksFile: HF })
    await h.change(hk(true))
    expect(h.server.restart).toHaveBeenCalledTimes(1)
    expect(h.tasks.restartSandbox).not.toHaveBeenCalled()
  })

  it('sin archivo de ganchos (nada que pasar al motor) el interruptor no reinicia', async () => {
    const h = harness(base)
    await h.change(hk(true))
    expect(h.server.restart).not.toHaveBeenCalled()
  })

  it('encendido SIN huella no cambia el entorno (no se pasa ni el archivo): no reinicia', async () => {
    const h = harness(base, { hooksFile: HF })
    await h.change(hk(true, null))
    expect(h.server.restart).not.toHaveBeenCalled()
  })

  it('guardar otros ganchos cambia la huella: reinicia (con ganchos encendidos); con ganchos apagados no', async () => {
    const h = harness(hk(true), { hooksFile: HF })
    await h.change(hk(true, 'cd'.repeat(32)))
    expect(h.server.restart).toHaveBeenCalledTimes(1)
    const h2 = harness(hk(false), { hooksFile: HF })
    await h2.change(hk(false, 'cd'.repeat(32)))
    expect(h2.server.restart).not.toHaveBeenCalled()
  })

  it('la misma huella en mayúsculas o una huella mal formada no cambian nada', async () => {
    const h = harness(hk(true), { hooksFile: HF })
    await h.change(hk(true, SHA.toUpperCase()))
    expect(h.server.restart).not.toHaveBeenCalled()
    await h.change(hk(true, 'xyz'))
    // una huella mal formada deja al motor sin archivo ni huella: eso SÍ es un cambio de entorno (los ganchos dejan de pasarse)
    expect(h.server.restart).toHaveBeenCalledTimes(1)
  })

  it('con turnos en curso, la huella nueva espera (los ganchos no corren hasta el reinicio)', async () => {
    const h = harness(hk(true), { idle: false, hooksFile: HF })
    await h.change(hk(true, 'cd'.repeat(32)))
    expect(h.server.restart).not.toHaveBeenCalled()
    expect(h.notify).toHaveBeenLastCalledWith('pending')
  })
})

describe('reinicio al cambiar la búsqueda web, la sugerencia o la política del administrador (1.8.12)', () => {
  const live: EngineFlagsLiveServer[] = [
    { folder: '/p', directory: '/p', fullAccess: false, baseUrl: 'http://t', authorization: 'b', startedAt: 1 },
    { folder: '/q', directory: '/q', fullAccess: true, baseUrl: 'http://t2', authorization: 'b', startedAt: 1 }
  ]
  beforeEach(() => {
    policy.exists = false
  })

  it.each([['webSearchAnyProvider'], ['permissionSuggestions']] as const)(
    'encender y apagar «%s» reinicia el sidecar principal; ausente y false son lo mismo',
    async (key) => {
      const h = harness(base)
      await h.change({ ...base, [key]: false })
      await h.change({ ...base, [key]: undefined })
      expect(h.server.restart).not.toHaveBeenCalled()
      await h.change({ ...base, [key]: true })
      expect(h.server.restart).toHaveBeenCalledTimes(1)
      expect(h.notify).toHaveBeenCalledWith('restarted')
      await h.change({ ...base, [key]: false })
      expect(h.server.restart).toHaveBeenCalledTimes(2)
    }
  )

  it.each([['webSearchAnyProvider'], ['permissionSuggestions']] as const)(
    '«%s» no relanza Overdrive (ni el sandbox ni Control total)',
    async (key) => {
      const h = harness(base, { live })
      await h.change({ ...base, [key]: true })
      expect(h.server.restart).toHaveBeenCalledTimes(1)
      expect(h.tasks.restartSandbox).not.toHaveBeenCalled()
    }
  )

  it('un valor que no es true exacto (basura en disco) no cuenta como encendido', async () => {
    const h = harness(base)
    await h.change({ ...base, webSearchAnyProvider: 'true' as unknown as boolean, permissionSuggestions: 1 as unknown as boolean })
    expect(h.server.restart).not.toHaveBeenCalled()
  })

  it('con turnos en curso espera y reinicia al quedar ocioso', async () => {
    const h = harness(base, { idle: false })
    await h.change({ ...base, webSearchAnyProvider: true })
    expect(h.server.restart).not.toHaveBeenCalled()
    expect(h.notify).toHaveBeenLastCalledWith('pending')
    h.idle.value = true
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.server.restart).toHaveBeenCalledTimes(1)
  })

  it('aparece o desaparece el archivo de política del administrador: recheck() reinicia el sidecar principal, no Overdrive', async () => {
    const h = harness(base, { live })
    policy.exists = true
    h.handle.recheck()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.server.restart).toHaveBeenCalledTimes(1)
    expect(h.tasks.restartSandbox).not.toHaveBeenCalled()
    policy.exists = false
    h.handle.recheck()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.server.restart).toHaveBeenCalledTimes(2)
  })
})

describe('formularios de conectores (LAZUNOX_MCP_ELICITATION): reinicio', () => {
  const live: EngineFlagsLiveServer = {
    folder: '/work/a',
    directory: '/work/a',
    fullAccess: false,
    baseUrl: 'http://task',
    authorization: 'b',
    startedAt: 1
  }

  it('apagarlos en Chat y en Code (el entorno del sidecar principal cambia) reinicia el principal y NO el sandbox de Overdrive', async () => {
    const h = harness(base, { live: [live] })
    await h.change({ engineExperiments: on({ mcpElicitation: flag(false, true, false) }) }) // Code aún los tiene: no cambia
    expect(h.server.restart).not.toHaveBeenCalled()
    await h.change({ engineExperiments: on({ mcpElicitation: flag(false, false, false) }) })
    expect(h.server.restart).toHaveBeenCalledTimes(1)
    expect(h.tasks.restartSandbox).not.toHaveBeenCalled()
  })

  it('encender «tasks» a la fuerza no cambia nada: Overdrive nunca recibe la variable (no reinicia ninguna familia)', async () => {
    const h = harness(base, { live: [live] })
    await h.change({ engineExperiments: on({ mcpElicitation: flag(true, true, true) }) })
    expect(h.server.restart).not.toHaveBeenCalled()
    expect(h.tasks.restartSandbox).not.toHaveBeenCalled()
  })
})
