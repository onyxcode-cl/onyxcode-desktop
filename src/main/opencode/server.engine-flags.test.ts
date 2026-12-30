import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ENGINE_EXPERIMENTS_DEFAULTS } from '@shared/engine-experiments'
import type { EngineLimits } from '@shared/engine-limits'
import type { EngineExperiments } from '@shared/types'

const state = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  child: null as (EventEmitter & { pid: number; exitCode: number | null; signalCode: NodeJS.Signals | null }) | null,
  spawnEnv: null as Record<string, string> | null,
  appServers: {} as Record<string, unknown>,
  appPermission: {} as Record<string, unknown>,
  global: { servers: [] as string[], permission: {} as Record<string, unknown> },
  // En Windows una ruta sin letra de unidad no es absoluta (y el motor no recibe archivos de ganchos con rutas así).
  userData: process.platform === 'win32' ? 'C:\\tmp\\lazunox-test' : '/tmp/lazunox-test',
  node: null as string | null,
  script: null as string | null,
  wakes: [] as Array<{ eventsFile: string; started: number; stopped: number }>,
  // Confianza (lazunox.16): lo que se declaró al arrancar y el estado del sidecar en ese momento.
  declared: [] as Array<{ baseUrl: string; always: string[]; statusThen: string | null }>,
  statusProbe: null as null | (() => string)
}))

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => state.userData } }))
vi.mock('../runtimes/service', () => ({ runtimesService: () => ({ bins: () => ({ node: state.node, uv: null, npmCli: null }) }) }))
vi.mock('./shell-bg-bundled', () => ({ bundledShellBgPath: () => state.script }))
vi.mock('../tasks/mcp-tasks', () => ({ MCP_ENV_WRAPPER: ['/usr/bin/env', '-u', 'OPENCODE_SERVER_PASSWORD'] }))
vi.mock('./shell-bg-wake', () => ({
  createSdkWakeEngine: () => ({}),
  ShellBgWake: class {
    rec: { eventsFile: string; started: number; stopped: number }
    constructor(o: { eventsFile: string }) {
      this.rec = { eventsFile: o.eventsFile, started: 0, stopped: 0 }
      state.wakes.push(this.rec)
    }
    start(): void {
      this.rec.started++
    }
    stop(): void {
      this.rec.stopped++
    }
  }
}))
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>()
  return {
    ...real,
    spawn: (_cmd: string, _args: string[], opts: { env: Record<string, string> }) => {
      state.spawnEnv = opts.env
      const child = new EventEmitter() as EventEmitter & {
        pid: number
        exitCode: null
        signalCode: null
        stdout: EventEmitter
        stderr: EventEmitter
      }
      Object.assign(child, { pid: 4242, exitCode: null, signalCode: null, stdout: new EventEmitter(), stderr: new EventEmitter() })
      state.child = child
      return child
    }
  }
})
vi.mock('./engine-trust', () => ({
  engineTrust: {
    declareAll: async (conn: { baseUrl: string }, always: string[]) => {
      state.declared.push({ baseUrl: conn.baseUrl, always: [...always], statusThen: state.statusProbe ? state.statusProbe() : null })
      return []
    }
  }
}))
vi.mock('../store', () => ({ settingsStore: { get: () => state.settings } }))
vi.mock('../extras/mcp-config', () => ({
  appOpencodeConfigEnv: () => ({}),
  readAppMcpConfig: () => ({ path: '/x', servers: state.appServers }),
  readAppPermission: () => state.appPermission
}))
// La config global REAL del usuario no entra en las pruebas.
vi.mock('./code-mcp-permission', async (orig) => ({
  ...(await orig<typeof import('./code-mcp-permission')>()),
  readGlobalOpencodeConfig: () => state.global
}))
vi.mock('../tasks/opencode-config', () => ({ getOpencodeEnv: () => ({}) }))
vi.mock('../embedded-browser/mcp-server', () => ({ embeddedBrowserMcp: { setApi: () => {}, configFor: async () => null } }))
vi.mock('../embedded-browser/service', () => ({ embeddedBrowser: {} }))
vi.mock('../documents', () => ({ documentsMcp: { configFor: async () => null, revokeToken: () => false } }))
vi.mock('../diagnostics/problem-log', () => ({ recordProblem: () => {} }))
const health = vi.hoisted(() => vi.fn(async () => '1.19.0'))
vi.mock('../util/net', () => ({ getFreePort: async () => 4999, waitForHealth: health }))
const winStop = vi.hoisted(() => vi.fn<() => Promise<void>>(async () => {}))
const tree = vi.hoisted(() =>
  vi.fn((pid: number | undefined, signal: NodeJS.Signals): number[] => {
    const child = state.child
    if (child && child.pid === pid && child.exitCode === null && child.signalCode === null) {
      void Promise.resolve().then(() => {
        child.signalCode = signal
        child.emit('exit', null, signal)
      })
    }
    return []
  })
)
const descendants = vi.hoisted(() => vi.fn())
vi.mock('./pids', () => ({ stopWindowsChild: winStop, killTree: tree, killPids: descendants, trackPid: () => {}, untrackPid: () => {} }))
vi.mock('./catalog-wait', () => ({ catalogFile: () => '/x', waitForCatalog: async () => 'present' }))
vi.mock('../process/disclaim', () => ({ withDisclaim: (command: string, args: string[]) => ({ command, args, disclaimed: false }) }))

import { OpencodeServer } from './server'

const exp = (over: Partial<EngineExperiments>): EngineExperiments => ({ ...ENGINE_EXPERIMENTS_DEFAULTS, ...over })

async function envFor(engineExperiments: EngineExperiments, engineLimits?: EngineLimits): Promise<Record<string, string>> {
  state.settings = { engineExperiments, engineLimits, language: 'es' }
  state.spawnEnv = null
  const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
  await server.start()
  return state.spawnEnv as unknown as Record<string, string>
}

describe('sidecar principal: variables de las funciones experimentales', () => {
  const prevBin = process.env.OPENCODE_BIN
  beforeEach(() => {
    // Cualquier ejecutable que exista en todas las plataformas hace de motor falso (`spawn` está simulado); `/bin/sh` no existe en Windows.
    process.env.OPENCODE_BIN = process.execPath
  })
  afterEach(() => {
    if (prevBin === undefined) delete process.env.OPENCODE_BIN
    else process.env.OPENCODE_BIN = prevBin
  })

  describe.each(['darwin', 'linux', 'win32'])('preparación interrumpida en %s', (sistema) => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    beforeEach(() => {
      Object.defineProperty(process, 'platform', { configurable: true, value: sistema })
      state.settings = { engineExperiments: ENGINE_EXPERIMENTS_DEFAULTS, language: 'es' }
      state.spawnEnv = null
      state.child = null
    })
    afterEach(() => {
      Object.defineProperty(process, 'platform', platform)
    })
    it.each(['inicio', 'reinicio'])('recupera un proceso vivo que no confirmó la salud en el %s', async (fase) => {
      const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
      if (fase === 'reinicio') {
        await server.start()
        const child = state.child!
        Object.assign(child, { exitCode: 0 })
      }
      vi.useFakeTimers()
      try {
        health.mockRejectedValueOnce(new Error('salud sin respuesta'))
        await expect(fase === 'inicio' ? server.start() : server.restart()).rejects.toThrow('salud sin respuesta')
        const fallido = state.child!
        expect(server.getStatus().state).toBe('starting')
        const a = server.start()
        const b = server.start()
        fallido.emit('exit', 1, null)
        await vi.advanceTimersByTimeAsync(999)
        expect(state.child).toBe(fallido)
        await vi.advanceTimersByTimeAsync(1)
        expect(await a).toBe(await b)
        expect(state.child).not.toBe(fallido)
        expect(server.getStatus()).toMatchObject({ state: 'ready', restarts: 1 })
      } finally {
        server.killSync()
        health.mockReset()
        vi.useRealTimers()
      }
    })

    it('al apagar la app cancela la recuperación de un primer arranque sin respuesta', async () => {
      const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
      vi.useFakeTimers()
      try {
        health.mockRejectedValueOnce(new Error('salud sin respuesta'))
        await expect(server.start()).rejects.toThrow('salud sin respuesta')
        const fallido = state.child
        expect(server.getStatus().state).toBe('starting')
        const espera = expect(server.start()).rejects.toThrow()
        await server.shutdown()
        await espera
        await vi.advanceTimersByTimeAsync(60_000)
        expect(state.child).toBe(fallido)
        expect(server.getStatus()).toMatchObject({ state: 'stopped', restarts: 0 })
      } finally {
        server.killSync()
        health.mockReset()
        vi.useRealTimers()
      }
    })

    it('si nunca responde la salud agota cinco reintentos y comunica un único error final', async () => {
      const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
      const errores: unknown[] = []
      server.on('status', (s) => {
        if (s.state === 'error') errores.push(s.error)
      })
      vi.useFakeTimers()
      try {
        health.mockRejectedValue(new Error('salud sin respuesta'))
        await expect(server.start()).rejects.toThrow('salud sin respuesta')
        await vi.advanceTimersByTimeAsync(65_000)
        expect(server.getStatus()).toMatchObject({ state: 'error', restarts: 5 })
        expect(errores).toHaveLength(1)
      } finally {
        server.killSync()
        health.mockReset()
        vi.useRealTimers()
      }
    })

    it('detener mientras se prepara cancela el lanzamiento sin crear un proceso huérfano', async () => {
      const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
      const anterior = expect(server.start()).rejects.toThrow()
      await server.stop()
      await anterior
      expect(state.child).toBeNull()
      expect(server.getStatus().state).toBe('stopped')
    })
    it('una parada posterior cancela también el reinicio aún pendiente', async () => {
      const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
      const anterior = expect(server.start()).rejects.toThrow()
      const reinicio = expect(server.restart()).rejects.toThrow()
      await server.stop()
      await Promise.all([anterior, reinicio])
      expect(state.child).toBeNull()
      expect(server.getStatus().state).toBe('stopped')
    })
    it('reiniciar durante la preparación espera el intento cancelado y deja listo el siguiente', async () => {
      const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
      const anterior = expect(server.start()).rejects.toThrow()
      const nuevo = server.restart()
      await Promise.all([anterior, expect(nuevo).resolves.toHaveProperty('baseUrl')])
      expect(server.getStatus().state).toBe('ready')
      expect(state.child).not.toBeNull()
    })
  })

  describe.each(['darwin', 'linux'])('confirmación de salida del motor en %s', (system) => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    let server: OpencodeServer
    beforeEach(() => {
      Object.defineProperty(process, 'platform', { configurable: true, value: system })
      state.settings = { engineExperiments: ENGINE_EXPERIMENTS_DEFAULTS, language: 'es' }
      state.child = null
      tree.mockReset().mockReturnValue([5252])
      descendants.mockClear()
      server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
      vi.useFakeTimers()
    })
    afterEach(() => {
      server.killSync()
      vi.useRealTimers()
      tree.mockReset()
      health.mockReset()
      Object.defineProperty(process, 'platform', platform)
    })

    it('no cuenta la espera de recuperación hasta que sale el motor que no respondió', async () => {
      health.mockRejectedValueOnce(new Error('salud sin respuesta'))
      const failed = expect(server.start()).rejects.toThrow('salud sin respuesta')
      await vi.advanceTimersByTimeAsync(0)
      const first = state.child!
      expect(tree).toHaveBeenCalledWith(first.pid, 'SIGKILL')
      await vi.advanceTimersByTimeAsync(1100)
      expect(state.child).toBe(first)
      expect(server.getStatus().restarts).toBe(0)
      first.emit('exit', null, 'SIGKILL')
      await failed
      await vi.advanceTimersByTimeAsync(999)
      expect(state.child).toBe(first)
      await vi.advanceTimersByTimeAsync(1)
      expect(state.child).not.toBe(first)
      expect(server.getStatus()).toMatchObject({ state: 'ready', restarts: 1 })
    })

    it('un lanzamiento fallido sin PID no envía señales ni programa reintentos', async () => {
      health.mockImplementationOnce(async () => {
        Object.assign(state.child!, { pid: undefined })
        throw new Error('no se pudo crear el proceso')
      })
      await expect(server.start()).rejects.toThrow('no se pudo crear el proceso')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(tree).not.toHaveBeenCalled()
      expect(server.getStatus()).toMatchObject({ state: 'error', restarts: 0 })
    })

    it('si no se confirma la salida, conserva el hijo y bloquea nuevas conexiones hasta lograr el cierre', async () => {
      health.mockRejectedValueOnce(new Error('salud sin respuesta'))
      const failed = server.start().catch((err: Error) => err.message)
      await vi.advanceTimersByTimeAsync(0)
      const first = state.child!
      await vi.advanceTimersByTimeAsync(2500)
      expect(server.getStatus()).toMatchObject({ state: 'error', restarts: 0 })
      expect(await failed).toMatch(/cierre/)
      expect(first.listenerCount('exit')).toBe(1)
      await expect(server.start()).rejects.toThrow(/cierre/)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(state.child).toBe(first)
      const stop = server.stop()
      await vi.advanceTimersByTimeAsync(0)
      first.emit('exit', null, 'SIGTERM')
      await stop
      expect(server.getStatus().state).toBe('stopped')
      await server.start()
      expect(state.child).not.toBe(first)
    })

    it('la parada solicitada durante la limpieza comparte la salida y cancela cualquier reintento', async () => {
      health.mockRejectedValueOnce(new Error('salud sin respuesta'))
      const failed = expect(server.start()).rejects.toThrow('salud sin respuesta')
      await vi.advanceTimersByTimeAsync(0)
      const first = state.child!
      const stop = server.stop()
      await vi.advanceTimersByTimeAsync(100)
      expect(tree).toHaveBeenCalledTimes(1)
      expect(server.getStatus().state).not.toBe('stopped')
      first.emit('exit', null, 'SIGKILL')
      await Promise.all([stop, failed])
      await vi.advanceTimersByTimeAsync(60_000)
      expect(state.child).toBe(first)
      expect(server.getStatus()).toMatchObject({ state: 'stopped', restarts: 0 })
    })

    it('reiniciar tras agotar la gracia espera la confirmación y remata los descendientes una vez', async () => {
      await server.start()
      const first = state.child!
      const restart = server.restart()
      await vi.advanceTimersByTimeAsync(3100)
      expect(tree.mock.calls).toEqual([
        [first.pid, 'SIGTERM'],
        [first.pid, 'SIGKILL']
      ])
      expect(descendants).toHaveBeenCalledExactlyOnceWith([5252], 'SIGKILL')
      expect(state.child).toBe(first)
      first.emit('exit', null, 'SIGKILL')
      await restart
      expect(state.child).not.toBe(first)
      expect(tree).toHaveBeenCalledTimes(2)
      expect(descendants).toHaveBeenCalledTimes(1)
    })

    it('agota el plazo de cierre manual sin lanzar otro motor y admite una salida tardía', async () => {
      await server.start()
      const first = state.child!
      const result = server.restart().catch((err: Error) => err.message)
      await vi.advanceTimersByTimeAsync(5200)
      expect(server.getStatus().state).toBe('error')
      expect(await result).toMatch(/cierre/)
      await expect(server.start()).rejects.toThrow(/cierre/)
      expect(first.listenerCount('exit')).toBe(1)
      first.emit('exit', null, 'SIGKILL')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(state.child).toBe(first)
      await server.start()
      expect(state.child).not.toBe(first)
    })
  })

  describe('cierre del motor en Windows', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    beforeEach(() => {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
      state.settings = { engineExperiments: ENGINE_EXPERIMENTS_DEFAULTS, language: 'es' }
      state.spawnEnv = null
      winStop.mockReset()
    })
    afterEach(() => {
      Object.defineProperty(process, 'platform', platform)
      winStop.mockReset()
    })
    it('al salir de la app rechaza conexiones tardías incluso antes de que termine el cierre', async () => {
      const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
      await server.start()
      const previo = state.child!
      const salida = server.shutdown()
      const solicitud = server.start()
      await salida
      await expect(solicitud).rejects.toThrow()
      await expect(server.restart()).rejects.toThrow()
      expect(state.child).toBe(previo)
      expect(server.getStatus().state).toBe('stopped')
    })

    it('una petición de conexión durante la espera comparte el reintento y su contador', async () => {
      const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
      await server.start()
      const previo = state.child!
      vi.useFakeTimers()
      try {
        const avisos: number[] = []
        server.on('connection', () => avisos.push(server.getStatus().restarts))
        previo.emit('exit', 1, null)
        const a = server.start()
        const b = server.start()
        await vi.advanceTimersByTimeAsync(999)
        expect(state.child).toBe(previo)
        await vi.advanceTimersByTimeAsync(1)
        expect(await a).toBe(await b)
        expect(avisos).toEqual([1])
        expect(state.child).not.toBe(previo)
      } finally {
        vi.useRealTimers()
      }
    })

    it('una caída durante salud no duplica el reintento al rechazar la misma preparación', async () => {
      const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
      await server.start()
      vi.useFakeTimers()
      try {
        health.mockImplementationOnce(async () => {
          state.child!.emit('exit', 2, null)
          throw new Error('salida durante la preparación')
        })
        state.child!.emit('exit', 1, null)
        await vi.advanceTimersByTimeAsync(1000)
        expect(server.getStatus().state).toBe('starting')
        await vi.advanceTimersByTimeAsync(1999)
        expect(server.getStatus().restarts).toBe(1)
        await vi.advanceTimersByTimeAsync(1)
        expect(server.getStatus()).toMatchObject({ state: 'ready', restarts: 2 })
        await vi.advanceTimersByTimeAsync(6000)
        expect(server.getStatus().restarts).toBe(2)
      } finally {
        vi.useRealTimers()
        health.mockReset()
      }
    })

    it('una caída repetida durante la preparación respeta el límite y notifica el fallo final una sola vez', async () => {
      const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
      await server.start()
      vi.useFakeTimers()
      try {
        const errores: unknown[] = []
        server.on('status', (status) => {
          if (status.state === 'error') errores.push(status.error)
        })
        health.mockImplementation(async () => {
          state.child!.emit('exit', 2, null)
          throw new Error('mismo intento')
        })
        state.child!.emit('exit', 1, null)
        await vi.advanceTimersByTimeAsync(65000)
        expect(server.getStatus()).toMatchObject({ state: 'error', restarts: 5 })
        expect(errores).toHaveLength(1)
      } finally {
        vi.useRealTimers()
        health.mockReset()
      }
    })

    it('parar durante una preparación lenta libera las conexiones en espera al instante', async () => {
      const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
      const salud = Promise.withResolvers<string>()
      const lanzado = Promise.withResolvers<void>()
      health.mockImplementationOnce(() => {
        lanzado.resolve()
        return salud.promise
      })
      const anterior = expect(server.start()).rejects.toThrow()
      await lanzado.promise
      vi.useFakeTimers()
      try {
        state.child!.emit('exit', 1, null)
        const cancelada = vi.fn()
        const conexion = server.start().catch(cancelada)
        await vi.advanceTimersByTimeAsync(1100)
        expect(cancelada).not.toHaveBeenCalled()
        await server.shutdown()
        await vi.advanceTimersByTimeAsync(0)
        expect(cancelada).toHaveBeenCalledOnce()
        await conexion
        expect(server.getStatus().restarts).toBe(0)
      } finally {
        salud.resolve('1.19.0')
        await anterior
        vi.useRealTimers()
        health.mockReset()
      }
    })

    it('guarda la configuración del proceso activo sin exponer marcadores internos en su entorno', async () => {
      const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
      state.settings = {
        ...state.settings,
        engineExperiments: exp({ backgroundSubagents: { chat: true, code: false, tasks: false } }),
        webSearchAnyProvider: true
      }
      await server.start()
      const snapshot = server.appliedMainFlags()
      expect(snapshot).toMatchObject({ OPENCODE_ENABLE_EXA: '1', 'chat:subagents': 'on' })
      expect(state.spawnEnv).not.toHaveProperty('chat:subagents')
      state.settings = { ...state.settings, webSearchAnyProvider: false }
      expect(server.appliedMainFlags()).toEqual(snapshot)
      await server.restart()
      expect(server.appliedMainFlags()).not.toEqual(snapshot)
      await server.shutdown()
      expect(server.appliedMainFlags()).toBeNull()
    })

    it('parar cancela las conexiones en espera y no deja temporizadores que resuciten el motor', async () => {
      const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
      await server.start()
      vi.useFakeTimers()
      try {
        const first = state.child!
        first.emit('exit', 1, null)
        const espera = expect(server.start()).rejects.toThrow()
        await server.stop()
        await espera
        await vi.advanceTimersByTimeAsync(5000)
        expect(state.child).toBe(first)
        expect(server.getStatus()).toMatchObject({ state: 'stopped', restarts: 0 })
      } finally {
        vi.useRealTimers()
      }
    })

    it.each([true, false])('espera la salida de Windows tras vencer la primera comprobación de salud (confirmada %s)', async (ok) => {
      const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
      const cierre = Promise.withResolvers<void>()
      winStop.mockReturnValueOnce(cierre.promise)
      health.mockRejectedValueOnce(new Error('salud sin respuesta'))
      vi.useFakeTimers()
      try {
        const arranque = expect(server.start()).rejects.toThrow(ok ? 'salud sin respuesta' : 'sin salida')
        await vi.advanceTimersByTimeAsync(5000)
        expect(winStop).toHaveBeenCalledOnce()
        const anterior = state.child!
        if (ok) {
          anterior.emit('exit', 0, null)
          await vi.advanceTimersByTimeAsync(5000)
          expect(state.child).toBe(anterior)
          cierre.resolve()
        } else cierre.reject(new Error('sin salida'))
        await arranque
        await vi.advanceTimersByTimeAsync(999)
        expect(state.child).toBe(anterior)
        await vi.advanceTimersByTimeAsync(10_000)
        if (ok) {
          expect(server.getStatus()).toMatchObject({ state: 'ready', restarts: 1 })
          expect(state.child).not.toBe(anterior)
        } else {
          expect(server.getStatus()).toMatchObject({ state: 'error', restarts: 0 })
          await expect(server.start()).rejects.toThrow(/cierre/)
          expect(state.child).toBe(anterior)
        }
      } finally {
        server.killSync()
        health.mockReset()
        vi.useRealTimers()
      }
    })

    it.each([false, true])('conserva los reintentos tras fallar la salud, salvo si se pidió parar (%s)', async (manual) => {
      const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
      await server.start()
      vi.useFakeTimers()
      try {
        let finish!: () => void
        winStop.mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              finish = resolve
            })
        )
        health.mockRejectedValueOnce(new Error('salud sin respuesta'))
        state.child!.emit('exit', 1, null)
        await vi.advanceTimersByTimeAsync(1000)
        expect(winStop).toHaveBeenCalledOnce()
        const request = manual ? server.stop() : null
        finish()
        await request
        await vi.advanceTimersByTimeAsync(2100)
        expect(server.getStatus().restarts).toBe(manual ? 1 : 2)
        expect(server.getStatus().state).toBe(manual ? 'stopped' : 'ready')
      } finally {
        vi.useRealTimers()
        health.mockReset()
      }
    })
    it('dos cierres y un reinicio esperan la misma salida antes de crear otro motor', async () => {
      const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
      await server.start()
      const first = state.spawnEnv
      let finish!: () => void
      winStop.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve
          })
      )
      const closing = server.stop()
      const restart = server.restart()
      // El reinicio no debe entrar siquiera en start (que a su vez prepara el motor de forma asíncrona).
      const next = vi.spyOn(server, 'start')
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(next).not.toHaveBeenCalled()
      expect(winStop).toHaveBeenCalledOnce()
      expect(state.spawnEnv).toBe(first)
      finish()
      await Promise.all([closing, restart])
      expect(next).toHaveBeenCalledOnce()
      next.mockRestore()
      expect(state.spawnEnv).not.toBe(first)
      expect(server.getStatus().state).toBe('ready')
    })
    it('sin salida confirmada impide duplicar el motor y permite reintentar el cierre', async () => {
      const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
      await server.start()
      const first = state.spawnEnv
      winStop.mockRejectedValueOnce(new Error('sin salida'))
      await expect(server.restart()).rejects.toThrow('sin salida')
      expect(server.getStatus().state).toBe('error')
      await expect(server.start()).rejects.toThrow(/cierre/)
      expect(state.spawnEnv).toBe(first)
      await server.stop()
      expect(winStop).toHaveBeenCalledTimes(2)
      expect(server.getStatus().state).toBe('stopped')
    })
    it('detener durante la preparación impide un arranque tardío y permite volver a empezar', async () => {
      const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
      const aborted = expect(server.start()).rejects.toThrow()
      await server.stop()
      await aborted
      expect(state.spawnEnv).toBeNull()
      expect(server.getStatus().state).toBe('stopped')
      await server.start()
      expect(state.spawnEnv).not.toBeNull()
    })
  })

  it('por defecto solo lleva la de subagentes en segundo plano (nunca la general)', async () => {
    const env = await envFor(ENGINE_EXPERIMENTS_DEFAULTS)
    expect(env.OPENCODE_EXPERIMENTAL_CODE_MODE).toBeUndefined()
    expect(env.OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS).toBe('true')
    expect(env.OPENCODE_EXPERIMENTAL).toBeUndefined()
  })

  it('formularios de conectores: por defecto encendidos (valor «1»); apagados en Chat y Code, no se pasa; solo Overdrive no cuenta', async () => {
    expect((await envFor(ENGINE_EXPERIMENTS_DEFAULTS)).LAZUNOX_MCP_ELICITATION).toBe('1')
    const off = { chat: false, code: false, tasks: false }
    expect((await envFor(exp({ mcpElicitation: off }))).LAZUNOX_MCP_ELICITATION).toBeUndefined()
    expect((await envFor(exp({ mcpElicitation: { chat: false, code: true, tasks: false } }))).LAZUNOX_MCP_ELICITATION).toBe('1')
    // `tasks: true` no enciende nada en el sidecar principal ni en ningún lado (se normaliza a false).
    expect((await envFor(exp({ mcpElicitation: { chat: false, code: false, tasks: true } }))).LAZUNOX_MCP_ELICITATION).toBeUndefined()
  })

  it('Code encendido: lleva solo la variable de esa función', async () => {
    const env = await envFor(exp({ codeMode: { chat: false, code: true, tasks: false } }))
    expect(env.OPENCODE_EXPERIMENTAL_CODE_MODE).toBe('true')
    expect(env.OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS).toBe('true')
    expect(env.OPENCODE_EXPERIMENTAL).toBeUndefined()
  })

  it('Chat encendido también la lleva (comparte sidecar con Code)', async () => {
    const env = await envFor(exp({ backgroundSubagents: { chat: true, code: false, tasks: false } }))
    expect(env.OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS).toBe('true')
  })

  it('solo Tareas encendido: el sidecar principal NO las lleva', async () => {
    const env = await envFor(
      exp({ codeMode: { chat: false, code: false, tasks: true }, backgroundSubagents: { chat: false, code: false, tasks: true } })
    )
    expect(env.OPENCODE_EXPERIMENTAL_CODE_MODE).toBeUndefined()
    expect(env.OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS).toBeUndefined()
  })
})

describe('sidecar principal: límites de Modo código y shell', () => {
  const prevBin = process.env.OPENCODE_BIN
  beforeEach(() => {
    process.env.OPENCODE_BIN = process.execPath
  })
  afterEach(() => {
    if (prevBin === undefined) delete process.env.OPENCODE_BIN
    else process.env.OPENCODE_BIN = prevBin
  })

  it('sin cambios no lleva ninguna variable de límites (el motor usa sus defectos)', async () => {
    for (const lim of [undefined, {}, { codeTimeoutMin: 10 }]) {
      const env = await envFor(ENGINE_EXPERIMENTS_DEFAULTS, lim)
      expect(Object.keys(env).filter((k) => k.startsWith('LAZUNOX_CODE_MODE_') || k.startsWith('LAZUNOX_SHELL_BG_'))).toEqual([])
    }
  })

  it('lleva solo las que la persona cambió, en unidades del motor', async () => {
    const env = await envFor(ENGINE_EXPERIMENTS_DEFAULTS, { codeTimeoutMin: 45, shellOutputMb: 20 })
    expect(env.LAZUNOX_CODE_MODE_TIMEOUT_MS).toBe('2700000')
    expect(env.LAZUNOX_SHELL_BG_MAX_OUTPUT).toBe('20971520')
    expect(env.LAZUNOX_CODE_MODE_MAX_CELLS).toBeUndefined()
    expect(env.LAZUNOX_SHELL_BG_MAX_MS).toBeUndefined()
  })
})

describe('sidecar principal: permisos de los conectores en Code (F8-B203)', () => {
  const prevBin = process.env.OPENCODE_BIN
  beforeEach(() => {
    // Cualquier ejecutable que exista en todas las plataformas hace de motor falso (`spawn` está simulado); `/bin/sh` no existe en Windows.
    process.env.OPENCODE_BIN = process.execPath
  })
  afterEach(() => {
    if (prevBin === undefined) delete process.env.OPENCODE_BIN
    else process.env.OPENCODE_BIN = prevBin
    state.appServers = {}
    state.appPermission = {}
    state.global = { servers: [], permission: {} }
  })

  async function inline(settings: Record<string, unknown>): Promise<{ cfg: Record<string, unknown>; server: OpencodeServer }> {
    state.settings = { engineExperiments: ENGINE_EXPERIMENTS_DEFAULTS, language: 'es', ...settings }
    state.spawnEnv = null
    const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
    await server.start()
    return { cfg: JSON.parse(state.spawnEnv!.OPENCODE_CONFIG_CONTENT) as Record<string, unknown>, server }
  }

  it('conector de la app y externo (config global) sin confianza → ask; de confianza → allow; navegador → allow', async () => {
    state.appServers = { gmail: {}, crm: {} }
    state.global = { servers: ['ext'], permission: {} }
    const { cfg, server } = await inline({ codeTrustedMcp: ['gmail'] })
    expect(cfg.permission).toMatchObject({ 'crm_*': 'ask', 'ext_*': 'ask', 'gmail_*': 'allow', 'browser_*': 'allow' })
    expect(server.appliedInlineKey()).toBe(server.wantedInlineKey())
    expect(server.inlineStale()).toBe(false)
  })

  it('descarta conectores de una conexión sustituida mientras se leía la configuración', async () => {
    const { server } = await inline({})
    const fetch = vi.spyOn(globalThis, 'fetch')
    let responder!: (r: Response) => void
    try {
      fetch
        .mockReturnValueOnce(
          new Promise<Response>((resolve) => {
            responder = resolve
          })
        )
        .mockResolvedValueOnce(Response.json({}))
      const pending = server.refreshEngineMcpServers()
      state.child!.emit('exit', 1, null)
      await server.restart()
      responder(Response.json({ antiguo: { status: 'connected' } }))
      expect(await pending).toBe(false)
      expect(server.inlineStale()).toBe(false)
      expect(server.codeMcpPermission()['antiguo_*']).toBeUndefined()
    } finally {
      fetch.mockRestore()
    }
  })

  it('descubrir chat_fotos conserva la denegación y no obliga a reiniciar el motor recién arrancado', async () => {
    const { server } = await inline({})
    const before = server.appliedInlineKey()
    const fetch = vi.spyOn(globalThis, 'fetch')
    try {
      fetch.mockResolvedValueOnce(Response.json({ chat_fotos: { status: 'connected' } })).mockResolvedValueOnce(Response.json({}))
      expect(await server.refreshEngineMcpServers()).toBe(false)
      expect(server.wantedInlineKey()).toBe(before)
      expect(server.codeMcpPermission()).toMatchObject({
        'chat_fotos_*': 'deny',
        chat_fotos_imagenes_buscar: 'deny',
        chat_fotos_imagenes_ver: 'deny',
        chat_fotos_imagenes_usar: 'deny'
      })
      // Un conector externo nuevo sí debe cambiar la huella y pedir la recarga.
      fetch.mockResolvedValueOnce(Response.json({ crm: { status: 'connected' } })).mockResolvedValueOnce(Response.json({}))
      expect(await server.refreshEngineMcpServers()).toBe(true)
      expect(server.codeMcpPermission()['crm_*']).toBe('ask')
    } finally {
      fetch.mockRestore()
    }
  })

  it('herramienta bloqueada del archivo de la app: alias exacto al final', async () => {
    state.appServers = { gmail: {} }
    state.appPermission = { gmail_send: 'deny' }
    const { cfg } = await inline({ codeTrustedMcp: ['gmail'] })
    const keys = Object.keys(cfg.permission as object)
    expect((cfg.permission as Record<string, string>)['gmail_send *']).toBe('deny')
    expect(keys.indexOf('gmail_send *')).toBeGreaterThan(keys.indexOf('gmail_*'))
  })

  it('cambiar la confianza o añadir un conector deja la config vieja (para relanzar)', async () => {
    state.appServers = { gmail: {} }
    const { server } = await inline({ codeTrustedMcp: [] })
    expect(server.inlineStale()).toBe(false)
    state.settings = { ...state.settings, codeTrustedMcp: ['gmail'] }
    expect(server.inlineStale()).toBe(true)
    state.settings = { ...state.settings, codeTrustedMcp: [] }
    state.appServers = { gmail: {}, nuevo: {} }
    expect(server.inlineStale()).toBe(true)
  })
})

describe('sidecar principal: subagentes del Chat (F8-B206)', () => {
  const prevBin = process.env.OPENCODE_BIN
  beforeEach(() => {
    // Cualquier ejecutable que exista en todas las plataformas hace de motor falso (`spawn` está simulado); `/bin/sh` no existe en Windows.
    process.env.OPENCODE_BIN = process.execPath
  })
  afterEach(() => {
    if (prevBin === undefined) delete process.env.OPENCODE_BIN
    else process.env.OPENCODE_BIN = prevBin
  })

  const chatTask = async (engineExperiments: EngineExperiments): Promise<{ task: unknown; server: OpencodeServer }> => {
    state.settings = { engineExperiments, language: 'es' }
    const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
    await server.start()
    const cfg = JSON.parse(state.spawnEnv!.OPENCODE_CONFIG_CONTENT) as { agent: { chat: { permission: { task?: unknown } } } }
    return { task: cfg.agent.chat.permission.task, server }
  }

  it('solo con la función encendida para el Chat se abre `task` (únicamente a lazunox-chat-helper)', async () => {
    expect((await chatTask(exp({ backgroundSubagents: { chat: false, code: true, tasks: false } }))).task).toBeUndefined()
    const { task, server } = await chatTask(exp({ backgroundSubagents: { chat: true, code: false, tasks: false } }))
    expect(task).toEqual({ '*': 'deny', 'lazunox-chat-helper': 'allow' })
    expect(state.spawnEnv!.OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS).toBe('true')
    // Apagarla en el Chat deja la config inline vieja aunque Code mantenga la variable (hay que relanzar).
    state.settings = { ...state.settings, engineExperiments: exp({ backgroundSubagents: { chat: false, code: true, tasks: false } }) }
    expect(server.inlineStale()).toBe(true)
  })
})

describe('sidecar principal: bgshell (F8-B204)', () => {
  const prevBin = process.env.OPENCODE_BIN
  let dir = ''
  beforeEach(() => {
    // Cualquier ejecutable que exista en todas las plataformas hace de motor falso (`spawn` está simulado); `/bin/sh` no existe en Windows.
    process.env.OPENCODE_BIN = process.execPath
    dir = mkdtempSync(join(tmpdir(), 'lazunox-bg-srv-'))
    state.userData = dir
    state.wakes = []
  })
  afterEach(() => {
    if (prevBin === undefined) delete process.env.OPENCODE_BIN
    else process.env.OPENCODE_BIN = prevBin
    state.userData = process.platform === 'win32' ? 'C:\\tmp\\lazunox-test' : '/tmp/lazunox-test'
    state.node = null
    state.script = null
    rmSync(dir, { recursive: true, force: true })
  })

  async function boot(): Promise<{ cfg: Record<string, unknown>; server: OpencodeServer }> {
    state.settings = { engineExperiments: ENGINE_EXPERIMENTS_DEFAULTS, language: 'es', codeTrustedMcp: ['bgshell'] }
    const server = new OpencodeServer({ chatDirectory: join(dir, 'chat') })
    await server.start()
    return { cfg: JSON.parse(state.spawnEnv!.OPENCODE_CONFIG_CONTENT) as Record<string, unknown>, server }
  }

  it('con Node incluido y el .cjs: bloque mcp.bgshell con el envoltorio de entorno, permisos fijos y despertador vivo con la conexión', async () => {
    state.node = '/abs/node'
    state.script = '/abs/shell-bg-mcp.cjs'
    // Un aviso viejo de otro proceso se vacía antes de arrancar.
    const root = join(dir, 'shell-bg', 'code')
    const { server, cfg } = await boot()
    const mcp = cfg.mcp as Record<string, { command: string[]; environment: Record<string, string> }>
    const bg = mcp.bgshell
    // El envoltorio `env -u` solo existe en macOS/Linux; en Windows (server.ts) el comando va sin prefijo.
    expect(bg.command).toEqual(
      process.platform === 'win32'
        ? ['/abs/node', '/abs/shell-bg-mcp.cjs']
        : ['/usr/bin/env', '-u', 'OPENCODE_SERVER_PASSWORD', '/abs/node', '/abs/shell-bg-mcp.cjs']
    )
    expect(bg.environment.LAZUNOX_SHELL_BG_DIR).toBe(join(root, 'work'))
    expect(bg.environment.LAZUNOX_SHELL_BG_EVENTS).toBe(join(root, 'events.jsonl'))
    expect(server.getShellBgEventsFile()).toBe(join(root, 'events.jsonl'))
    if (process.platform !== 'win32') expect(statSync(root).mode & 0o777).toBe(0o700)
    const perm = cfg.permission as Record<string, string>
    // Aunque alguien marcara «bgshell» como de confianza a mano, `start` pregunta (no hay `bgshell_*: allow`).
    expect(perm['bgshell_*']).toBeUndefined()
    expect(perm.bgshell_start).toBe('ask')
    expect(perm.bgshell_status).toBe('allow')
    expect(state.wakes).toHaveLength(1)
    expect(state.wakes[0]).toMatchObject({ eventsFile: join(root, 'events.jsonl'), started: 1, stopped: 0 })
    writeFileSync(join(root, 'events.jsonl'), '{"type":"exit"}\n')
    await server.restart()
    expect(readFileSync(join(root, 'events.jsonl'), 'utf8')).toBe('')
    expect(state.wakes[0]!.stopped).toBeGreaterThan(0)
    expect(state.wakes).toHaveLength(2)
    await server.stop()
    expect(state.wakes[1]!.stopped).toBeGreaterThan(0)
    expect(server.getShellBgEventsFile()).toBeNull()
  }, 15_000)

  it('sin Node incluido: no hay bloque bgshell ni despertador ni carpetas, el motor arranca igual', async () => {
    state.script = '/abs/shell-bg-mcp.cjs'
    const { cfg } = await boot()
    expect((cfg.mcp as Record<string, unknown> | undefined)?.bgshell).toBeUndefined()
    expect(state.wakes).toHaveLength(0)
    expect(() => statSync(join(dir, 'shell-bg'))).toThrow()
    expect((cfg.permission as Record<string, string>).bgshell_start).toBe('ask')
  })
})

describe('sidecar principal: «última milla» de la Ola A (búsqueda web, sugerencia, política del administrador) y huella de ganchos', () => {
  const prevBin = process.env.OPENCODE_BIN
  const prevPolicy = process.env.LAZUNOX_MOTOR_POLICY
  let tmp: string
  const SHA = 'ab'.repeat(32)
  beforeEach(() => {
    process.env.OPENCODE_BIN = process.execPath
    tmp = mkdtempSync(join(tmpdir(), 'lazunox-lastmile-'))
    // Hermético: la política del administrador de ESTA máquina (si la hubiera) no entra en las pruebas.
    process.env.LAZUNOX_MOTOR_POLICY = join(tmp, 'no-existe.json')
  })
  afterEach(() => {
    if (prevBin === undefined) delete process.env.OPENCODE_BIN
    else process.env.OPENCODE_BIN = prevBin
    if (prevPolicy === undefined) delete process.env.LAZUNOX_MOTOR_POLICY
    else process.env.LAZUNOX_MOTOR_POLICY = prevPolicy
    rmSync(tmp, { recursive: true, force: true })
  })

  async function envWith(extra: Record<string, unknown>): Promise<Record<string, string>> {
    state.settings = { engineExperiments: ENGINE_EXPERIMENTS_DEFAULTS, language: 'es', ...extra }
    state.spawnEnv = null
    const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
    await server.start()
    return state.spawnEnv as unknown as Record<string, string>
  }

  it('por defecto (settings.json viejo sin las claves) no lleva ninguna de las variables nuevas y el motor arranca', async () => {
    const env = await envWith({})
    for (const k of [
      'OPENCODE_ENABLE_EXA',
      'LAZUNOX_SUGERENCIA_PERMISOS',
      'LAZUNOX_POLICY_FILE',
      'LAZUNOX_HOOKS_FILE',
      'LAZUNOX_HOOKS_SHA256'
    ]) {
      expect(env[k], k).toBeUndefined()
    }
  })

  it('búsqueda web encendida: solo OPENCODE_ENABLE_EXA=1 (y no se hereda del entorno de quien lanza la app)', async () => {
    const prev = process.env.OPENCODE_ENABLE_EXA
    process.env.OPENCODE_ENABLE_EXA = '1'
    try {
      expect((await envWith({})).OPENCODE_ENABLE_EXA).toBeUndefined()
    } finally {
      if (prev === undefined) delete process.env.OPENCODE_ENABLE_EXA
      else process.env.OPENCODE_ENABLE_EXA = prev
    }
    const env = await envWith({ webSearchAnyProvider: true })
    expect(env.OPENCODE_ENABLE_EXA).toBe('1')
    expect(env.LAZUNOX_SUGERENCIA_PERMISOS).toBeUndefined()
  })

  it('sugerencia encendida: solo LAZUNOX_SUGERENCIA_PERMISOS=1', async () => {
    const env = await envWith({ permissionSuggestions: true })
    expect(env.LAZUNOX_SUGERENCIA_PERMISOS).toBe('1')
    expect(env.OPENCODE_ENABLE_EXA).toBeUndefined()
  })

  it('ganchos encendidos: lleva el archivo Y la huella; sin huella no lleva ninguno', async () => {
    const env = await envWith({ userHooksEnabled: true, userHooksSha256: SHA })
    expect(env.LAZUNOX_HOOKS_FILE).toMatch(/hooks[\\/]hooks\.json$/)
    expect(env.LAZUNOX_HOOKS_SHA256).toBe(SHA)
    const sin = await envWith({ userHooksEnabled: true, userHooksSha256: null })
    expect(sin.LAZUNOX_HOOKS_FILE).toBeUndefined()
    expect(sin.LAZUNOX_HOOKS_SHA256).toBeUndefined()
    const mala = await envWith({ userHooksEnabled: true, userHooksSha256: 'no-es-un-hash' })
    expect(mala.LAZUNOX_HOOKS_FILE).toBeUndefined()
    expect(mala.LAZUNOX_HOOKS_SHA256).toBeUndefined()
  })

  it('política del administrador: la variable solo va si el archivo existe; si no, el motor arranca sin política', async () => {
    const archivo = join(tmp, 'motor-policy.json')
    process.env.LAZUNOX_MOTOR_POLICY = archivo // override de desarrollo (app.isPackaged es false en esta prueba)
    expect((await envWith({})).LAZUNOX_POLICY_FILE).toBeUndefined()
    writeFileSync(archivo, '{"version":1,"deny":{"mcp":["prueba"]}}')
    expect((await envWith({})).LAZUNOX_POLICY_FILE).toBe(archivo)
  })

  it('lo que la persona tenga exportado en su terminal NO llega al motor (ni la política, ni su interruptor de emergencia, ni las banderas)', async () => {
    const previos = [
      'LAZUNOX_POLICY_FILE',
      'LAZUNOX_POLITICAS',
      'OPENCODE_ENABLE_EXA',
      'LAZUNOX_SUGERENCIA_PERMISOS',
      'LAZUNOX_HOOKS_SHA256'
    ]
    const guardado = previos.map((k) => process.env[k])
    process.env.LAZUNOX_POLICY_FILE = '/tmp/mia.json'
    process.env.LAZUNOX_POLITICAS = '0'
    process.env.OPENCODE_ENABLE_EXA = '1'
    process.env.LAZUNOX_SUGERENCIA_PERMISOS = '1'
    process.env.LAZUNOX_HOOKS_SHA256 = SHA
    try {
      const env = await envWith({})
      for (const k of previos) expect(env[k], k).toBeUndefined()
    } finally {
      previos.forEach((k, i) => (guardado[i] === undefined ? delete process.env[k] : (process.env[k] = guardado[i])))
    }
  })

  it('el override de desarrollo se ignora si no es una ruta absoluta (nunca llega al motor una ruta relativa)', async () => {
    process.env.LAZUNOX_MOTOR_POLICY = 'relativa/motor-policy.json'
    expect(String((await envWith({})).LAZUNOX_POLICY_FILE ?? '')).not.toContain('relativa')
  })
})

describe('sidecar principal: contratos de lazunox.16 (permisos por capas y confianza obligatoria)', () => {
  const prevBin = process.env.OPENCODE_BIN
  beforeEach(() => {
    process.env.OPENCODE_BIN = process.execPath
    state.declared.length = 0
    state.statusProbe = null
  })
  afterEach(() => {
    if (prevBin === undefined) delete process.env.OPENCODE_BIN
    else process.env.OPENCODE_BIN = prevBin
  })

  it('el motor arranca con las dos banderas encendidas, con cualquier ajuste', async () => {
    for (const e of [ENGINE_EXPERIMENTS_DEFAULTS, exp({ codeMode: { chat: true, code: true, tasks: false } })]) {
      const env = await envFor(e)
      expect(env.LAZUNOX_TRUST_REQUIRED).toBe('1')
      expect(env.LAZUNOX_PERMISOS_CAPAS).toBe('1')
    }
  })

  it('antes de decir «listo» se declaran al motor la carpeta del Chat y las confiables ya conocidas', async () => {
    state.settings = { engineExperiments: ENGINE_EXPERIMENTS_DEFAULTS, language: 'es' }
    const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
    state.statusProbe = () => server.getStatus().state
    await server.start()
    expect(state.declared).toEqual([{ baseUrl: 'http://127.0.0.1:4999', always: ['/tmp/lazunox-test/chat'], statusThen: 'starting' }])
    expect(server.getStatus().state).toBe('ready')
  })

  it('getEngine: el binario en marcha con su versión, aunque lo elegido cambie después; sin motor listo, null', async () => {
    state.settings = { engineExperiments: ENGINE_EXPERIMENTS_DEFAULTS, language: 'es' }
    const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
    expect(server.getEngine()).toBeNull()
    const starting = server.start()
    expect(server.getEngine()).toBeNull()
    await starting
    const running = { path: process.env.OPENCODE_BIN, source: 'env', version: '1.19.0' }
    expect(server.getEngine()).toEqual(running)
    process.env.OPENCODE_BIN = '/no-existe'
    expect(server.getEngine()).toEqual(running)
    await server.stop()
    expect(server.getEngine()).toBeNull()
  })

  it('un reinicio vuelve a declarar (la lista del motor es de memoria)', async () => {
    state.settings = { engineExperiments: ENGINE_EXPERIMENTS_DEFAULTS, language: 'es' }
    const server = new OpencodeServer({ chatDirectory: '/tmp/lazunox-test/chat' })
    await server.start()
    await server.restart()
    expect(state.declared).toHaveLength(2)
  })
})
