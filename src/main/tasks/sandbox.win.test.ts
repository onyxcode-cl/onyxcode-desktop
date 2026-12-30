/**
 * A18 en `startTasksServer` con la plataforma inyectada. Solo Control total autorizado puede arrancar sin WSL.
 * Se usan los backends de producción para el motor nativo y un doble para la distro, sin lanzar procesos.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpencodeSource } from '@shared/types'

function fakeChild(pid: number) {
  return Object.assign(new EventEmitter(), {
    pid,
    exitCode: null as number | null,
    signalCode: null,
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    kill: vi.fn()
  })
}

const rec = vi.hoisted(() => ({
  launches: 0,
  proxies: 0,
  userData: '',
  packaged: true,
  source: 'bundled' as OpencodeSource,
  spawnOnHost: vi.fn((..._args: unknown[]) => fakeChild(78)),
  health: vi.fn(async () => '9.9.9'),
  stopWindowsChild: vi.fn<(_child: EventEmitter) => Promise<void>>(),
  killTree: vi.fn(),
  untrackPid: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => rec.userData,
    getAppPath: () => '/fixture/app',
    get isPackaged() {
      return rec.packaged
    }
  }
}))
vi.mock('../opencode/server', () => ({ resolveOpencodeAsync: async () => ({ path: '/fixture/bin/opencode', source: rec.source }) }))
vi.mock('../util/net', () => ({ getFreePort: async () => 51000, waitForHealth: rec.health }))
vi.mock('../opencode/pids', () => ({
  stopWindowsChild: rec.stopWindowsChild,
  killTree: rec.killTree,
  trackPid: () => undefined,
  untrackPid: rec.untrackPid
}))
vi.mock('../opencode/engine-trust', () => ({ engineTrust: { declareOn: async () => 'ok' } }))
vi.mock('./models-cache', () => ({ syncConfigModels: () => () => undefined }))
vi.mock('./opencode-config', () => ({ getOpencodeEnv: () => ({ OPENCODE_CONFIG_DIR: 'C:\\cfg' }) }))
vi.mock('./backends/spawn', () => ({ spawnOnHost: rec.spawnOnHost }))
vi.mock('./proxy', () => {
  class P {
    port = 1
    constructor() {
      rec.proxies++
    }
    async start(): Promise<void> {}
    async stop(): Promise<void> {}
    baseUrl(): string {
      return 'http://127.0.0.1:1'
    }
  }
  return { EgressProxy: P, CredentialProxy: P, randomToken: () => 'tok' }
})

import { startTasksServer } from './sandbox'
import { TasksSandboxNotReady, WinBackendUnavailable, type WinBackendProvider } from './backends'
import type { SandboxBackend, SandboxState } from './backends/types'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lzx-sandbox-win-'))
  rec.userData = dir
  rec.launches = 0
  rec.proxies = 0
  rec.packaged = true
  rec.source = 'bundled'
  rec.spawnOnHost.mockClear()
  rec.health.mockReset()
  rec.stopWindowsChild.mockReset().mockResolvedValue(undefined)
  rec.killTree.mockClear()
  rec.untrackPid.mockClear()
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function wslBackend(state: SandboxState): SandboxBackend {
  return {
    id: 'wsl',
    status: async () => ({ state }),
    launch: async ({ windowsJob }) => {
      expect(windowsJob).toBeFalsy()
      rec.launches++
      const child = fakeChild(77)
      return {
        child: child as never,
        mounts: [{ win: 'C:\\lzx\\a', linux: '/win/c/lzx/a' }],
        toHostPath: (p) => p,
        toSandboxPath: () => '/win/c/lzx/a',
        dispose: async () => undefined
      }
    }
  }
}
const provider = (b: SandboxBackend, over: Partial<WinBackendProvider> = {}): WinBackendProvider => ({
  build: true,
  gate: async () => ({ ok: true }),
  create: () => b,
  ...over
})
const iso = () => ({ privateDir: join(dir, 'p'), userData: dir })

describe('startTasksServer en win32 (A18)', () => {
  it('noSandbox lanza antes de resolver nada ni lanzar procesos', async () => {
    await expect(
      startTasksServer(dir, {
        platform: 'win32',
        noSandbox: true,
        tasksWin: true,
        winBackend: provider(wslBackend('ready')),
        isolation: iso()
      })
    ).rejects.toThrow()
    expect(rec.launches).toBe(0)
  })
  it('sin la bandera o sin proveedor lanza WinBackendUnavailable y no abre proxies ni procesos', async () => {
    await expect(startTasksServer(dir, { platform: 'win32', isolation: iso() })).rejects.toBeInstanceOf(WinBackendUnavailable)
    await expect(
      startTasksServer(dir, { platform: 'win32', tasksWin: false, winBackend: provider(wslBackend('ready')), isolation: iso() })
    ).rejects.toBeInstanceOf(WinBackendUnavailable)
    await expect(startTasksServer(dir, { platform: 'win32', tasksWin: true, isolation: iso() })).rejects.toBeInstanceOf(
      WinBackendUnavailable
    )
    expect(rec.launches).toBe(0)
    expect(rec.proxies).toBe(0)
  })
  it.each<SandboxState>(['needsSetup', 'needsWsl', 'needsWsl2', 'needsVirtualization', 'policyDisabled', 'unsupported', 'broken'])(
    'distro en estado %s: TasksSandboxNotReady, sin proxies ni procesos',
    async (state) => {
      const err = await startTasksServer(dir, {
        platform: 'win32',
        tasksWin: true,
        winBackend: provider(wslBackend(state)),
        isolation: iso()
      }).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(TasksSandboxNotReady)
      expect((err as TasksSandboxNotReady).state).toBe(state)
      expect(rec.launches).toBe(0)
      expect(rec.proxies).toBe(0)
    }
  )
  it('con la puerta de integridad cerrada (p. ej. elevado) no arranca nada; reabierta, sí (se consulta en cada arranque)', async () => {
    let open = true
    const win = provider(wslBackend('ready'), {
      gate: async () => (open ? { ok: true } : { ok: false, reason: 'elevated' })
    })
    const run = (): Promise<unknown> => startTasksServer(dir, { platform: 'win32', tasksWin: true, winBackend: win, isolation: iso() })
    await run()
    expect(rec.launches).toBe(1)
    open = false
    const err = await run().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(WinBackendUnavailable)
    expect((err as WinBackendUnavailable).block).toBe('elevated')
    expect(rec.launches).toBe(1)
    open = true
    await run()
    expect(rec.launches).toBe(2)
  })
  it('con la puerta abierta pero la distro sin `ready` NO arranca (la puerta no sustituye al estado)', async () => {
    const win = provider(wslBackend('needsSetup'), { gate: async () => ({ ok: true }) })
    await expect(startTasksServer(dir, { platform: 'win32', tasksWin: true, winBackend: win, isolation: iso() })).rejects.toBeInstanceOf(
      TasksSandboxNotReady
    )
    expect(rec.launches).toBe(0)
  })
  it('un backend `none` en win32 nunca llega a launch', async () => {
    let launched = false
    const none = {
      id: 'none',
      status: async () => ({ state: 'unsupported' }),
      launch: async () => ((launched = true), {})
    } as unknown as SandboxBackend
    await expect(
      startTasksServer(dir, { platform: 'win32', tasksWin: true, winBackend: provider(none), isolation: iso() })
    ).rejects.toBeInstanceOf(WinBackendUnavailable)
    expect(launched).toBe(false)
  })
  it('con todo listo arranca sandboxeado y `paths` lleva los montajes y la carpeta dentro de la distro', async () => {
    const h = await startTasksServer(dir, {
      platform: 'win32',
      tasksWin: true,
      winBackend: provider(wslBackend('ready')),
      isolation: iso()
    })
    expect(existsSync(dir)).toBe(true)
    expect(h.sandboxed).toBe(true)
    expect(h.paths).toEqual({ map: { kind: 'wsl', mounts: [{ win: 'C:\\lzx\\a', linux: '/win/c/lzx/a' }] }, directory: '/win/c/lzx/a' })
    expect(rec.launches).toBe(1)
    expect(rec.spawnOnHost).not.toHaveBeenCalled()
  })
})

describe('startTasksServer en win32: Control total (sin WSL) solo con todas las puertas', () => {
  const full = { platform: 'win32', noSandbox: true, winFullAccess: true, isolation: undefined } as const
  it('sin `winFullAccess` sigue lanzando, aunque haya bandera y usuario normal', async () => {
    await expect(
      startTasksServer(dir, { platform: 'win32', noSandbox: true, tasksWin: true, isElevated: async () => false })
    ).rejects.toThrow()
    expect(rec.spawnOnHost).not.toHaveBeenCalled()
  })
  it('sin la bandera tasksWin cierra con WinBackendUnavailable', async () => {
    await expect(startTasksServer(dir, { ...full, isElevated: async () => false })).rejects.toBeInstanceOf(WinBackendUnavailable)
    expect(rec.spawnOnHost).not.toHaveBeenCalled()
  })
  it('elevado, o sin saberlo, cierra: nunca se lanza como administrador', async () => {
    for (const elevated of [true, null]) {
      await expect(startTasksServer(dir, { ...full, tasksWin: true, isElevated: async () => elevated })).rejects.toMatchObject({
        block: 'elevated'
      })
    }
    await expect(
      startTasksServer(dir, {
        ...full,
        tasksWin: true,
        isElevated: async () => {
          throw new Error('whoami falló')
        }
      })
    ).rejects.toMatchObject({ block: 'elevated' })
    expect(rec.spawnOnHost).not.toHaveBeenCalled()
  })
  it('con todo en regla lanza OpenCode en el equipo: sin distro, sin proxies y con rutas de Windows tal cual', async () => {
    const h = await startTasksServer(dir, { ...full, tasksWin: true, isElevated: async () => false })
    expect(rec.spawnOnHost).toHaveBeenCalledTimes(1)
    expect(rec.launches).toBe(0)
    expect(rec.proxies).toBe(0)
    expect(h.sandboxed).toBe(false)
    expect(h.deleteAllowed).toBe(true)
    expect(h.paths.directory).toBe(dir)
  })
})

describe('cierre del motor nativo de Control total en Windows', () => {
  const options = { platform: 'win32', noSandbox: true, winFullAccess: true, tasksWin: true, isElevated: async () => false } as const
  const spawned = (): ReturnType<typeof fakeChild> => {
    expect(rec.spawnOnHost).toHaveBeenCalledTimes(1)
    return rec.spawnOnHost.mock.results[0].value
  }
  const exit = (child: ReturnType<typeof fakeChild>): void => {
    child.exitCode = 0
    child.emit('exit', 0, null)
  }
  // El doble confirma la solicitud de cierre antes de que salga el proceso. El servidor todavía debe esperar el evento.
  const confirmExit = async (stop: () => Promise<void>, child: ReturnType<typeof fakeChild>): Promise<void> => {
    const done = vi.fn()
    const closing = stop().then(done)
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(rec.stopWindowsChild.mock.calls.at(-1)?.[0]).toBe(child)
    expect(done).not.toHaveBeenCalled()
    expect(rec.untrackPid).not.toHaveBeenCalled()
    expect(rec.killTree).not.toHaveBeenCalled()
    exit(child)
    await closing
    expect(done).toHaveBeenCalledTimes(1)
    expect(rec.untrackPid).toHaveBeenCalledExactlyOnceWith(child.pid)
    expect(rec.killTree).not.toHaveBeenCalled()
  }

  it('entrega el motor incluido al lanzador con supervisor y espera su salida sin volver a buscar el PID', async () => {
    const h = await startTasksServer(dir, options)
    expect(rec.spawnOnHost).toHaveBeenCalledWith('/fixture/bin/opencode', expect.arrayContaining(['serve']), dir, expect.any(Object), true)
    await confirmExit(h.stop, spawned())
    expect(rec.stopWindowsChild).toHaveBeenCalledTimes(1)
    await expect(h.exited).resolves.toBe(0)
  })

  it('un cierre sin confirmar rechaza y admite otro intento sobre el mismo hijo', async () => {
    const h = await startTasksServer(dir, options)
    const child = spawned()
    const failure = new Error('cierre sin confirmar')
    rec.stopWindowsChild.mockRejectedValueOnce(failure)
    await expect(h.stop()).rejects.toBe(failure)
    expect(rec.stopWindowsChild.mock.calls[0][0]).toBe(child)
    await confirmExit(h.stop, child)
    expect(rec.stopWindowsChild).toHaveBeenCalledTimes(2)
    expect(rec.spawnOnHost).toHaveBeenCalledTimes(1)
  })

  it('si fallan la comprobación inicial y el cierre, conserva la parada para reintentar', async () => {
    const onPendingStop = vi.fn<(stop: () => Promise<void>, killSync: () => void) => void>()
    rec.health.mockRejectedValueOnce(new Error('el motor no responde'))
    rec.stopWindowsChild.mockRejectedValueOnce(new Error('cierre pendiente'))
    await expect(startTasksServer(dir, { ...options, onPendingStop })).rejects.toThrow()
    const child = spawned()
    expect(rec.stopWindowsChild.mock.calls[0][0]).toBe(child)
    expect(onPendingStop).toHaveBeenCalledExactlyOnceWith(expect.any(Function), expect.any(Function))
    const [retry, killSync] = onPendingStop.mock.calls[0]
    await confirmExit(retry, child)
    expect(rec.stopWindowsChild).toHaveBeenCalledTimes(2)
    killSync()
    expect(child.kill).not.toHaveBeenCalled()
  })

  it.each<[OpencodeSource, boolean]>([
    ['bundled', false],
    ['cli', true],
    ['env', true],
    ['settings', true]
  ])('origen %s y aplicación empaquetada %s conservan el cierre sin supervisor', async (source, packaged) => {
    rec.source = source
    rec.packaged = packaged
    const h = await startTasksServer(dir, options)
    const child = spawned()
    expect(rec.spawnOnHost.mock.calls[0][4]).toBeFalsy()
    expect(h.killSync).toBeUndefined()
    const closing = h.stop()
    expect(rec.killTree).toHaveBeenCalledWith(child.pid, 'SIGTERM')
    exit(child)
    await closing
    expect(rec.stopWindowsChild).not.toHaveBeenCalled()
  })
})
