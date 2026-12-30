import { Console } from 'node:console'
import { EventEmitter } from 'node:events'
import { Writable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { guardConsolePipe } from './console-pipe'

const broken = (syscall = 'write', code = 'EPIPE'): NodeJS.ErrnoException => Object.assign(new Error('pipe'), { code, syscall })

describe('salidas de diagnóstico del proceso principal', () => {
  it('soporta el cierre asíncrono del lector al informar del fallo del motor', async () => {
    const output = new Writable({
      write(_chunk, _encoding, done) {
        setImmediate(() => done(broken()))
      }
    })
    const report = vi.fn()
    guardConsolePipe(output, report)
    const close = new Promise<void>((resolve) => output.once('close', resolve))
    new Console({ stdout: output, stderr: output }).error('fallo al arrancar')
    await close
    expect(report).toHaveBeenCalledTimes(1)
  })

  it('no acumula escuchas ni vuelve a avisar en escrituras sucesivas', () => {
    const output = new EventEmitter()
    const report = vi.fn()
    guardConsolePipe(output, report)
    guardConsolePipe(output, report)
    output.emit('error', broken())
    output.emit('error', broken('writev'))
    expect(report).toHaveBeenCalledTimes(1)
    expect(output.listenerCount('error')).toBe(1)
  })

  it.each([broken('read'), broken('write', 'EIO'), new Error('write EPIPE')])('propaga intactos los demás errores (%s)', (err) => {
    const output = new EventEmitter()
    const report = vi.fn()
    guardConsolePipe(output, report)
    expect(() => output.emit('error', err)).toThrow(err)
    expect(report).not.toHaveBeenCalled()
  })

  it('conserva los manejadores existentes y no afecta a otros canales', () => {
    const observed = vi.fn()
    const stream = new EventEmitter().once('error', observed)
    const error = broken('write', 'EBADF')
    guardConsolePipe(stream, vi.fn())
    stream.emit('error', error)
    expect(observed).toHaveBeenCalledWith(error)
    expect(() => stream.emit('error', error)).toThrow(error)
    expect(() => new EventEmitter().emit('error', broken())).toThrow()
  })
})
