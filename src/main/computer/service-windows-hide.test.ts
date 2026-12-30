/** Dobles completos de procesos, Electron y disco. La actividad y las señales solo alcanzan objetos de memoria. */
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ComputerService } from './service'

const cp = vi.hoisted(() => ({ execFile: vi.fn(), spawn: vi.fn() }))
vi.mock('node:child_process', () => cp)
vi.mock('node:fs', () => ({
  existsSync: () => false,
  readFileSync: () => 'null',
  statSync: () => ({ size: 0 }),
  appendFileSync: vi.fn(),
  mkdirSync: vi.fn(),
  rmSync: vi.fn(),
  renameSync: vi.fn(),
  writeFileSync: vi.fn()
}))
vi.mock('electron', () => ({
  app: { getPath: (name: string) => name, getAppPath: () => 'app', isPackaged: false },
  globalShortcut: { register: () => true, unregister: vi.fn() },
  powerMonitor: { on: vi.fn(), removeListener: vi.fn() },
  desktopCapturer: {},
  shell: {},
  systemPreferences: {}
}))
vi.mock('./mcp-host', () => ({
  ComputerMcpHost: class {
    dispose = vi.fn()
  }
}))

const bin = 'C:\\Ensayo local\\cu-helper.exe'
const original = Object.getOwnPropertyDescriptor(process, 'platform')!
let service: ComputerService

function watcher() {
  return Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(() => true) })
}

beforeEach(() => {
  vi.useFakeTimers()
  cp.execFile.mockReset()
  cp.spawn.mockReset()
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  service = new ComputerService({ platform: 'win32' })
  vi.spyOn(service, 'helperPath').mockReturnValue(bin)
  service.init()
})

afterEach(() => {
  try {
    service.dispose()
  } finally {
    Object.defineProperty(process, 'platform', original)
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.useRealTimers()
  }
})

describe('ComputerService en Windows sin abrir ventanas de consola', () => {
  it('el vigía de Esc mantiene las tres tuberías, hereda el entorno y sale por SIGTERM tras ocho segundos', async () => {
    vi.stubEnv('LZX_ENSAYO_HEREDADO', 'presente')
    const child = watcher()
    cp.spawn.mockReturnValue(child)
    service.emit('action', { tool: 'click', at: 1 })
    service.emit('action', { tool: 'click', at: 2 })
    expect(cp.spawn).toHaveBeenCalledOnce()
    const [exe, args, opts] = cp.spawn.mock.calls[0]
    expect(exe).toBe(bin)
    expect(args).toEqual(['watch-esc'])
    expect(opts.windowsHide).toBe(true)
    expect(opts.stdio).toEqual(['pipe', 'pipe', 'pipe'])
    expect(opts.env.COMPUTER_INPUT_FILE).toBe(join('temp', 'lazunox-computer-input'))
    expect(opts.env.LZX_ENSAYO_HEREDADO).toBe('presente')
    await vi.advanceTimersByTimeAsync(7999)
    expect(child.kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM')
    expect(cp.execFile).not.toHaveBeenCalled()
    child.stdout.end()
    child.stderr.end()
  })

  it.each([false, true])('mantiene el orden, el plazo y la pausa de la parada aunque falle taskkill (%s)', async (fallo) => {
    const child = watcher()
    cp.spawn.mockReturnValue(child)
    service.emit('action', { tool: 'click', at: 1 })
    cp.execFile.mockImplementation((exe, _args, _opts, cb) => cb(fallo && exe === 'taskkill' ? new Error('simulado') : null))
    const result = service.stop()
    expect(service.isStopped()).toBe(true)
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM')
    await vi.advanceTimersByTimeAsync(0)
    const opts = { timeout: 3000, windowsHide: true }
    expect(cp.execFile).toHaveBeenCalledExactlyOnceWith('taskkill', ['/F', '/T', '/IM', 'cu-helper.exe'], opts, expect.any(Function))
    await vi.advanceTimersByTimeAsync(99)
    expect(cp.execFile).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(cp.execFile).toHaveBeenCalledTimes(2)
    expect(cp.execFile).toHaveBeenNthCalledWith(2, bin, ['release-input'], opts, expect.any(Function))
    await expect(result).resolves.toEqual({ aborted: 0, failed: 0 })
    child.stdout.end()
    child.stderr.end()
  })

  it('consulta permisos y pantallas mediante runHelper sin cambiar el consentimiento', async () => {
    cp.execFile.mockImplementation((_exe, args, _opts, cb) => {
      const permissions = { interactive: true, elevated: false, monitors: 1, dpi: 96 }
      const screens = [{ width: 800, height: 600, scale: 1 }]
      cb(null, JSON.stringify(args[0] === 'permissions' ? permissions : screens), '')
    })
    const status = await service.status()
    expect(status).toMatchObject({ helperOk: true, accessibility: false, win: { interactive: true, consent: false, elevated: false } })
    expect(cp.spawn).not.toHaveBeenCalled()
    expect(cp.execFile).toHaveBeenCalledTimes(2)
    const opts = { timeout: 10_000, windowsHide: true }
    expect(cp.execFile).toHaveBeenNthCalledWith(1, bin, ['permissions'], opts, expect.any(Function))
    expect(cp.execFile).toHaveBeenNthCalledWith(2, bin, ['screens'], opts, expect.any(Function))
  })
})
