import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_TASKS_PREFS } from '@shared/ipc-tasks'
import { TasksMonitor, type MonitorServer } from './monitor'

function fixture(keepWarm?: (folder: string, fullAccess: boolean) => boolean) {
  let now = 1_000_000
  const stop = vi.fn(async () => undefined)
  const servers: MonitorServer[] = ['a', 'b'].map((folder) => ({
    folder,
    fullAccess: false,
    baseUrl: `http://${folder}`,
    authorization: 'test',
    startedAt: 1,
    lastStartCallAt: 1
  }))
  let unavailable = false
  const responses = new Map<string, unknown>()
  const monitor = new TasksMonitor({
    servers: () => servers,
    stop,
    keepWarm,
    prefs: { get: () => ({ ...DEFAULT_TASKS_PREFS, maxServers: 1, autoArchiveDays: 0 }) },
    tasks: { list: () => [] },
    notify: () => undefined,
    now: () => now,
    fetch: (async (input) => {
      if (unavailable) return new Response('', { status: 500 })
      const path = new URL(String(input)).pathname
      if (responses.has(path)) return Response.json(responses.get(path))
      return new Response(path === '/session/status' ? '{}' : '[]')
    }) as typeof fetch
  })
  return {
    monitor,
    stop,
    servers,
    responses,
    advance: () => {
      now += 16 * 60_000
    },
    fail: () => {
      unavailable = true
    }
  }
}

describe('motor en espera: inactividad y capacidad', () => {
  it('retiene solo el elegido; los demás se apagan tras 15 min', async () => {
    const f = fixture((folder) => folder === 'b')
    await f.monitor.poll()
    f.advance()
    await f.monitor.poll()
    await f.monitor.settle()
    expect(f.stop.mock.calls).toEqual([['a', false]])
  })
  it('sin selector conserva el apagado habitual de macOS', async () => {
    const f = fixture()
    await f.monitor.poll()
    f.advance()
    await f.monitor.poll()
    await f.monitor.settle()
    expect(f.stop).toHaveBeenCalledTimes(2)
  })
  it('el límite puede desalojar incluso el motor en espera con un sondeo fresco', async () => {
    const f = fixture(() => true)
    f.servers.pop()
    f.stop.mockImplementation(async () => {
      f.servers.length = 0
    })
    await f.monitor.ensureCapacity('nuevo', false)
    expect(f.stop.mock.calls).toEqual([['a', false]])
  })
  it('si no puede comprobar que está ocioso no desaloja para abrir otro', async () => {
    const f = fixture(() => true)
    f.fail()
    await f.monitor.ensureCapacity('nuevo', false)
    expect(f.stop).not.toHaveBeenCalled()
  })

  it.each([
    ['/session/status', null],
    ['/session/status', []],
    ['/session/status', { ses: null }],
    ['/permission', {}],
    ['/permission', [{ id: 'p' }]],
    ['/question', null],
    ['/question', [{}]]
  ] as const)('un 200 incompleto en %s no autoriza apagar ni desalojar (%j)', async (path, data) => {
    const f = fixture()
    f.servers.pop()
    await f.monitor.poll()
    f.advance()
    f.responses.set(path, data)
    await f.monitor.poll()
    await f.monitor.settle()
    expect(f.stop).not.toHaveBeenCalled()
    expect(f.monitor.isIdle('a', false)).toBe(false)
    await f.monitor.ensureCapacity('nuevo', false)
    expect(f.stop).not.toHaveBeenCalled()
    f.responses.clear()
    await f.monitor.poll()
    expect(f.stop).not.toHaveBeenCalled()
    await f.monitor.poll()
    await f.monitor.settle()
    expect(f.stop).toHaveBeenCalledOnce()
  })

  it.each(['inactividad', 'capacidad'])('no detiene por %s si se volvió a usar o se reemplazó durante el sondeo', async (why) => {
    for (const change of [{ lastStartCallAt: 1_960_000 }, { startedAt: 2 }, { baseUrl: 'http://nuevo' }, { authorization: 'nueva' }]) {
      const f = fixture()
      f.servers.pop()
      await f.monitor.poll()
      f.advance()
      const check = why === 'inactividad' ? f.monitor.poll() : f.monitor.ensureCapacity('nuevo', false)
      Object.assign(f.servers[0], change)
      await check
      await f.monitor.settle()
      expect(f.stop).not.toHaveBeenCalled()
      expect(f.monitor.isIdle('a', false)).toBe(false)
    }
  })

  it('si la persona vuelve mientras llega el sondeo de capacidad, mantiene la carpeta abierta', async () => {
    const f = fixture()
    f.servers.pop()
    const check = f.monitor.ensureCapacity('nuevo', false)
    f.monitor.setViewing('a', false)
    await check
    expect(f.stop).not.toHaveBeenCalled()
  })

  it('un sondeo compartido entre capacidad e inactividad solo inicia un cierre', async () => {
    const f = fixture()
    f.servers.pop()
    await f.monitor.poll()
    f.advance()
    f.stop.mockImplementation(async () => {
      f.servers.length = 0
    })
    await Promise.all([f.monitor.poll(), f.monitor.ensureCapacity('nuevo', false)])
    await f.monitor.settle()
    expect(f.stop).toHaveBeenCalledOnce()
  })
})
