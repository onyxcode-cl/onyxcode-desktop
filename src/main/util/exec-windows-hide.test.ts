import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runHelper } from './exec'

// El módulo completo es un doble. Nunca se resuelve ni se ejecuta un binario del equipo.
const cp = vi.hoisted(() => ({ execFile: vi.fn() }))
vi.mock('node:child_process', () => cp)

const bin = 'C:\\Ensayo local\\auxiliar.exe'
const args = ['permissions', 'argumento con espacios']

beforeEach(() => {
  cp.execFile.mockReset()
})

describe('runHelper sin consola de Windows', () => {
  it('conserva el plazo predeterminado, la lista de argumentos y stdout íntegro', async () => {
    cp.execFile.mockImplementation((_bin, _args, _opts, cb) => cb(null, 'resultado\n', ''))
    await expect(runHelper(bin, args)).resolves.toBe('resultado\n')
    expect(cp.execFile).toHaveBeenCalledExactlyOnceWith(bin, args, { timeout: 10_000, windowsHide: true }, expect.any(Function))
  })

  it('respeta el plazo y el límite de salida pedidos por el llamador', async () => {
    cp.execFile.mockImplementation((_bin, _args, _opts, cb) => cb(null, Buffer.from('dato'), ''))
    await expect(runHelper(bin, args, 700, 4096)).resolves.toBe('dato')
    const opts = { timeout: 700, maxBuffer: 4096, windowsHide: true }
    expect(cp.execFile).toHaveBeenCalledExactlyOnceWith(bin, args, opts, expect.any(Function))
  })

  it.each([
    ['  aviso\n', 'aviso'],
    ['', 'fallo']
  ])('al fallar conserva la prioridad de stderr (%j) y omite el límite cero', async (stderr, expected) => {
    cp.execFile.mockImplementation((_bin, _args, _opts, cb) => cb(new Error('fallo'), '', stderr))
    await expect(runHelper(bin, args, 900, 0)).rejects.toThrow(expected)
    expect(cp.execFile).toHaveBeenCalledExactlyOnceWith(bin, args, { timeout: 900, windowsHide: true }, expect.any(Function))
  })
})
