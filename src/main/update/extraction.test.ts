import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { spawn } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nodeRun, UpdateInstaller, type InstallerFs } from './installer'
import { nodeRunWin } from './installer-win'

// La transferencia, la firma de prueba, el disco y el proceso son dobles en memoria. No se instala nada.
vi.mock('node:child_process', () => ({ spawn: vi.fn() }))
vi.mock('./signature', () => ({ verifyWithKeys: () => 'k1' }))
vi.mock('../diagnostics/problem-log', () => ({ recordProblem: vi.fn(), describeError: (e: Error) => ({ message: e.message }) }))

const release = { version: '0.4.0', tag: 'v0.4.0' }
const bytes = new Uint8Array(3000).fill(7)
const manifest = {
  schema: 1,
  appId: 'cl.bentec.lazunox',
  ...release,
  platform: 'darwin-arm64',
  keyId: 'k1',
  zip: { name: 'Lazunox-0.4.0-arm64.zip', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
  publishedAt: '2026-09-30T00:00:00Z'
}

function child() {
  return Object.assign(new EventEmitter(), {
    pid: 42,
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    kill: vi.fn(() => true)
  })
}
function setup(win: boolean) {
  const processes: ReturnType<typeof child>[] = []
  vi.mocked(spawn).mockImplementation(() => {
    const proc = child()
    processes.push(proc)
    return proc as unknown as ReturnType<typeof spawn>
  })
  const rmrf = vi.fn(async () => undefined)
  const fs: InstallerFs = {
    mkdirp: async () => undefined,
    rmrf,
    openWrite: async () => ({ write: async () => undefined, close: async () => undefined }),
    lstat: async () => ({ isFile: false, isDirectory: true, isSymlink: false }),
    readdir: async () => [],
    readlink: async () => '',
    realpath: async (p) => p,
    freeBytes: async () => 1e12
  }
  class Harness extends UpdateInstaller {
    protected override async extractAndVerify(zip: string, dir: string): Promise<string> {
      await this.extractZip(win ? 'tar.exe' : '/usr/bin/ditto', [zip], dir)
      return dir
    }
  }
  const installer = new Harness({
    fetch: async (url) => new Response(url.endsWith('.sig') ? 'synthetic' : url.endsWith('.zip') ? bytes : JSON.stringify(manifest)),
    run: win ? nodeRunWin('C:\\Windows') : nodeRun,
    fs,
    userData: '/synthetic',
    appId: manifest.appId,
    currentVersion: '0.3.0',
    repo: 'o/r',
    downloadBase: 'https://github.com',
    allowLoopbackHttp: false,
    keys: [],
    userAgent: 'test',
    onState: vi.fn()
  })
  return { installer, processes, rmrf }
}

describe.each(['Mac', 'Windows'])('Extracción cancelable en %s', (target) => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('al cancelar interrumpe al hijo y el reintento aguarda el cierre antes de limpiar', async () => {
    const { installer, processes, rmrf } = setup(target === 'Windows')
    const first = installer.download(release)
    await vi.advanceTimersByTimeAsync(1)
    expect(installer.getState().phase).toBe('verifying')
    const old = processes[0]!
    installer.cancel()
    const retry = installer.settled().then(() => installer.download(release))
    expect(old.kill).toHaveBeenCalledWith('SIGTERM')
    old.emit('error', new Error('sigue ocupado'))
    await vi.advanceTimersByTimeAsync(2500)
    expect(old.kill).toHaveBeenLastCalledWith('SIGKILL')
    expect(processes).toHaveLength(1)
    expect(rmrf).toHaveBeenCalledTimes(1)
    old.emit('close', null)
    await first
    await vi.advanceTimersByTimeAsync(1)
    expect(processes).toHaveLength(2)
    expect(rmrf).toHaveBeenCalledTimes(3)
    processes[1]!.emit('close', 0)
    await retry
    expect(installer.getState().phase).toBe('ready')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('si se agota el plazo nunca acepta una extracción incompleta aunque el hijo devuelva cero', async () => {
    const { installer, processes } = setup(target === 'Windows')
    const run = installer.download(release)
    await vi.advanceTimersByTimeAsync(10 * 60_000 + 1)
    const proc = processes[0]!
    expect(proc.kill).toHaveBeenCalledWith('SIGTERM')
    proc.emit('close', 0)
    await run
    await installer.settled()
    expect(installer.getState()).toMatchObject({ phase: 'error', code: 'zip' })
    expect(installer.getReady()).toBeNull()
    await vi.advanceTimersByTimeAsync(3000)
    expect(proc.kill).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('si no se logra cerrar a tiempo el reintento sale sin reutilizar la carpeta', async () => {
    const { installer, processes, rmrf } = setup(target === 'Windows')
    const run = installer.download(release)
    await vi.advanceTimersByTimeAsync(1)
    const proc = processes[0]!
    proc.kill.mockReturnValue(false)
    installer.cancel()
    const allowed = installer.waitForCleanup()
    await vi.advanceTimersByTimeAsync(15001)
    expect(await allowed).toBe(false)
    expect(proc.kill).toHaveBeenCalledTimes(2)
    expect(rmrf).toHaveBeenCalledTimes(1)
    expect(installer.getReady()).toBeNull()
    proc.emit('close', 1)
    await run
    expect(await installer.waitForCleanup()).toBe(true)
    expect(rmrf).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('si el proceso ya salió no se le envían señales aunque sus tuberías se cierren más tarde', async () => {
    const { installer, processes, rmrf } = setup(target === 'Windows')
    const run = installer.download(release)
    await vi.advanceTimersByTimeAsync(1)
    const proc = processes[0]!
    proc.emit('exit', 0)
    installer.cancel()
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    expect(proc.kill).not.toHaveBeenCalled()
    expect(rmrf).toHaveBeenCalledTimes(1)
    proc.emit('close', 0)
    await run
    await installer.settled()
    expect(installer.getState().phase).toBe('cancelled')
    expect(rmrf).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('un programa que no llegó a arrancar permite reintentar sin esperar al plazo', async () => {
    const { installer, processes } = setup(target === 'Windows')
    const run = installer.download(release)
    await vi.advanceTimersByTimeAsync(1)
    const proc = processes[0]!
    Object.defineProperty(proc, 'pid', { value: undefined })
    proc.emit('error', new Error('sin extractor'))
    await run
    expect(await installer.waitForCleanup()).toBe(true)
    expect(installer.getState()).toMatchObject({ phase: 'error', code: 'zip' })
    expect(proc.kill).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
