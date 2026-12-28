import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { waitForHealth } from './net'

const child = { exitCode: null, signalCode: null } as ChildProcess
let close: (() => Promise<void>) | undefined
afterEach(async () => {
  await close?.()
  close = undefined
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
const engine = async (body: unknown): Promise<string> => {
  const server = createServer((_req, res) => res.end(JSON.stringify(body))).listen(0, '127.0.0.1')
  await new Promise((ok) => server.once('listening', ok))
  close = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

describe('arranque del motor con sondeo de salud', () => {
  const base = 'http://127.0.0.1:4811'
  const anuncio = 'opencode server listening on ' + base
  function entorno(timeoutMs = 700) {
    vi.useFakeTimers()
    const stdout = new EventEmitter()
    const proc = Object.assign(new EventEmitter(), { stdout, exitCode: null, signalCode: null }) as unknown as ChildProcess
    const ok = () => new Response(JSON.stringify({ healthy: true, version: '1.19.0' }))
    const http = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockImplementation(async () => ok())
    vi.stubGlobal('fetch', http)
    const start = () => waitForHealth(base, 'Basic prueba', proc, { label: 'motor', timeoutMs })
    const clean = () => {
      expect(stdout.listenerCount('data')).toBe(0)
      expect(proc.listenerCount('exit')).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    }
    return { http, proc, stdout, ok, start, clean }
  }
  it('vuelve a consultar salud en cuanto se anuncia el puerto, incluso con el aviso partido', async () => {
    const { start, http, stdout, clean } = entorno()
    const result = start()
    await vi.advanceTimersByTimeAsync(10)
    stdout.emit('data', Buffer.from('registro\n' + anuncio.slice(0, -3)))
    stdout.emit('data', Buffer.from(anuncio.slice(-3) + '\r\n'))
    await vi.advanceTimersByTimeAsync(1)
    expect(http).toHaveBeenCalledTimes(2)
    expect(http).toHaveBeenLastCalledWith(base + '/global/health', expect.objectContaining({ headers: { authorization: 'Basic prueba' } }))
    expect(await result).toBe('1.19.0')
    clean()
  })
  it('ignora otro origen, el prefijo del puerto y texto sin fin de línea', async () => {
    const { start, http, stdout, clean } = entorno()
    const result = start()
    await vi.advanceTimersByTimeAsync(8)
    stdout.emit('data', anuncio + '0\n' + anuncio.replace('127.0.0.1', '127.0.0.2') + '\n' + anuncio)
    await vi.advanceTimersByTimeAsync(140)
    expect(http).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(3)
    expect(await result).toBe('1.19.0')
    clean()
  })
  it('un aviso durante la primera solicitud no se pierde ni inicia dos peticiones a la vez', async () => {
    const { start, http, stdout, ok, clean } = entorno()
    let fail!: (e: Error) => void
    http
      .mockReset()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((_, reject) => {
            fail = reject
          })
      )
      .mockImplementation(async () => ok())
    const result = start()
    stdout.emit('data', anuncio + '\n')
    expect(http).toHaveBeenCalledTimes(1)
    fail(new Error('todavía no escucha'))
    await vi.advanceTimersByTimeAsync(1)
    expect(http).toHaveBeenCalledTimes(2)
    await result
    clean()
  })
  it('el anuncio nunca sustituye la salud ni desencadena un bucle de sondeos', async () => {
    const { start, http, stdout, ok, clean } = entorno()
    http.mockResolvedValueOnce(new Response(JSON.stringify({ healthy: false }))).mockImplementation(async () => ok())
    const result = start()
    await vi.advanceTimersByTimeAsync(7)
    stdout.emit('data', anuncio + '\n')
    await vi.advanceTimersByTimeAsync(1)
    for (let i = 0; i < 5; i++) stdout.emit('data', anuncio + '\n')
    await vi.advanceTimersByTimeAsync(144)
    expect(http).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(7)
    await result
    clean()
  })
  it.each([true, false])('respeta un presupuesto menor que el intervalo aunque la red se bloquee (%s)', async (blocked) => {
    const { http, start, clean } = entorno(40)
    if (blocked)
      http
        .mockReset()
        .mockImplementation(
          (_url, init) => new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('abortado'))))
        )
    const done = vi.fn()
    const result = start().catch(done)
    await vi.advanceTimersByTimeAsync(41)
    expect(done).toHaveBeenCalledWith(expect.objectContaining({ message: 'motor no respondió en 0.04s' }))
    await result
    clean()
  })
  it('si el proceso muere mientras llega el JSON no declara listo al motor', async () => {
    const { start, http, proc, clean } = entorno()
    http.mockReset().mockImplementation(
      async () =>
        ({
          ok: true,
          json: async () => {
            proc.emit('exit', 1)
            return { healthy: true }
          }
        }) as Response
    )
    await expect(start()).rejects.toThrow('terminó durante el arranque')
    clean()
  })
})

describe('waitForHealth', () => {
  it.each([
    [{ healthy: true, version: '1.19.0', capacidades: ['aviso-turno', 3] }, ['aviso-turno']],
    [{ healthy: true, version: '1.19.0' }, []],
    [{ healthy: true, version: '1.19.0', capacidades: 'aviso-turno' }, []]
  ])('devuelve la versión y entrega solo capacidades bien formadas (%#)', async (body, expected) => {
    let got: string[] | null = null
    const url = await engine(body)
    const version = await waitForHealth(url, 'Basic x', child, { label: 'motor', timeoutMs: 2_000, onCapabilities: (l) => (got = l) })
    expect(version).toBe('1.19.0')
    expect(got).toEqual(expected)
  })
})
