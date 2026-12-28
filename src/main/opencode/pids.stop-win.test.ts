/** El éxito de taskkill o de child.kill no implica que el motor haya emitido exit. Sin procesos ni esperas reales. */
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stopWindowsChild } from './pids'

const cp = vi.hoisted(() => ({ execFile: vi.fn(), execFileSync: vi.fn() }))
vi.mock('node:child_process', () => cp)
vi.mock('electron', () => ({ app: {} }))

class FakeChild extends EventEmitter {
  pid = 4243
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  killed = false
  kill = vi.fn<(signal?: NodeJS.Signals) => boolean>(() => {
    this.killed = true
    return true
  })

  exit(signal: NodeJS.Signals | null = null): void {
    this.exitCode = signal ? null : 0
    this.signalCode = signal
    this.emit('exit', this.exitCode, signal)
  }
}

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
let child: FakeChild
let finishTaskkill: (error: Error | null) => void
const stop = (): Promise<void> => stopWindowsChild(child as unknown as ChildProcess)

// Adjuntar el manejador de rechazo antes de adelantar el reloj, incluso en los casos de fallo inmediato.
function observe() {
  const done = vi.fn()
  const failed = vi.fn()
  const result = stop().then(done, failed)
  return { done, failed, result }
}

beforeEach(() => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  vi.spyOn(process, 'kill').mockReturnValue(true)
  child = new FakeChild()
  cp.execFileSync.mockReset()
  cp.execFile.mockReset().mockImplementation((_cmd, _args, _options, callback) => {
    finishTaskkill = callback
    return Object.assign(new EventEmitter(), { kill: vi.fn(() => true), unref: vi.fn() })
  })
})

afterEach(() => {
  try {
    expect(cp.execFileSync).not.toHaveBeenCalled()
    expect(process.kill).not.toHaveBeenCalled()
  } finally {
    Object.defineProperty(process, 'platform', platform)
    vi.restoreAllMocks()
    vi.useRealTimers()
  }
})

describe('stopWindowsChild', () => {
  it('sin PID válido rechaza sin intentar cerrar ningún proceso', async () => {
    child.pid = 0
    await expect(stop()).rejects.toThrow()
    expect(cp.execFile).not.toHaveBeenCalled()
    expect(child.kill).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('el motor incluido usa el canal de vida sin invocar taskkill y espera al supervisor', async () => {
    const end = vi.fn()
    Object.assign(child, { stdin: { end } })
    const { done, result } = observe()
    expect(end).toHaveBeenCalledOnce()
    expect(cp.execFile).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(30)
    expect(done).not.toHaveBeenCalled()
    child.exit()
    await result
    expect(done).toHaveBeenCalledOnce()
    expect(child.kill).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
  it.each([null, 'SIGKILL'] as const)('no actúa sobre un PID ya terminado (señal %s)', async (signal) => {
    child.exit(signal)
    await stop()
    expect(cp.execFile).not.toHaveBeenCalled()
    expect(child.kill).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('pide el cierre del árbol sin bloquear y espera el exit que elimina el registro del motor', async () => {
    const untrack = vi.fn()
    child.on('exit', untrack)
    const { done, failed, result } = observe()
    expect(cp.execFile).toHaveBeenCalledTimes(1)
    const [cmd, args, options] = cp.execFile.mock.calls[0]
    expect(cmd).toMatch(/(?:^|[\\/])taskkill\.exe$/i)
    expect(args).toEqual(['/PID', String(child.pid), '/T', '/F'])
    expect(options.windowsHide).toBe(true)
    expect(options.timeout).toBeGreaterThan(0)
    expect(options.timeout).toBeLessThan(5000)
    finishTaskkill(null)
    await vi.advanceTimersByTimeAsync(40)
    expect(done).not.toHaveBeenCalled()
    expect(failed).not.toHaveBeenCalled()
    child.exit()
    await result
    expect(untrack).toHaveBeenCalledOnce()
    expect(done).toHaveBeenCalledOnce()
    expect(failed).not.toHaveBeenCalled()
    expect(child.kill).not.toHaveBeenCalled()
    expect(child.listeners('exit')).toEqual([untrack])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('si taskkill se cuelga usa el hijo propio una vez y no confunde killed con exit', async () => {
    const { done, failed, result } = observe()
    await vi.advanceTimersByTimeAsync(1500)
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
    expect(child.killed).toBe(true)
    expect(done).not.toHaveBeenCalled()
    expect(failed).not.toHaveBeenCalled()
    finishTaskkill(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }))
    child.exit('SIGKILL')
    await result
    expect(done).toHaveBeenCalledOnce()
    expect(failed).not.toHaveBeenCalled()
    expect(child.kill).toHaveBeenCalledTimes(1)
    expect(child.listenerCount('exit')).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('si el motor sale primero ignora el fallo tardío de taskkill y cancela los plazos de cierre', async () => {
    const stopping = stop()
    child.exit()
    await stopping
    finishTaskkill(new Error('PID ya inexistente'))
    await vi.advanceTimersByTimeAsync(6000)
    expect(cp.execFile).toHaveBeenCalledTimes(1)
    expect(child.kill).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['callback', 'throw'])('si taskkill falla (%s) sigue esperando la salida del motor', async (mode) => {
    if (mode === 'throw')
      cp.execFile.mockImplementationOnce(() => {
        throw new Error('no se pudo iniciar taskkill')
      })
    const { done, failed, result } = observe()
    if (mode === 'callback') finishTaskkill(new Error('sin acceso al árbol'))
    await vi.advanceTimersByTimeAsync(1500)
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
    expect(done).not.toHaveBeenCalled()
    expect(failed).not.toHaveBeenCalled()
    child.exit('SIGKILL')
    await result
    expect(done).toHaveBeenCalledOnce()
    expect(failed).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['sin exit', 'kill devuelve false', 'kill lanza'])('rechaza si no hay cierre confirmado (%s)', async (mode) => {
    if (mode === 'kill devuelve false') child.kill.mockReturnValueOnce(false)
    if (mode === 'kill lanza')
      child.kill.mockImplementationOnce(() => {
        throw new Error('EPERM')
      })
    const untrack = vi.fn()
    child.on('exit', untrack)
    const { done, failed, result } = observe()
    finishTaskkill(new Error('no se pudo cerrar el árbol'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(failed).toHaveBeenCalledOnce()
    expect(done).not.toHaveBeenCalled()
    await result
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
    expect(untrack).not.toHaveBeenCalled()
    expect(child.listeners('exit')).toEqual([untrack])
    expect(vi.getTimerCount()).toBe(0)
    child.exit('SIGKILL')
    expect(untrack).toHaveBeenCalledOnce()
    expect(done).not.toHaveBeenCalled()
  })
})
