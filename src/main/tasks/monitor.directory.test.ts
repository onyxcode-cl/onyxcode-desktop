// El monitor sondea a OpenCode con la carpeta que ENTIENDE el servidor (`directory`, en Windows la ruta dentro de la distro) y no
// con la de la interfaz; en macOS (`directory` ausente) usa la misma carpeta de siempre.
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_TASKS_PREFS } from '@shared/ipc-tasks'
import { TasksMonitor, type MonitorDeps, type MonitorServer } from './monitor'

async function urlsFor(server: MonitorServer): Promise<string[]> {
  const urls: string[] = []
  const fakeFetch = (async (input: string | URL | Request) => {
    urls.push(String(input))
    return new Response('[]', { status: 200 })
  }) as typeof fetch
  const monitor = new TasksMonitor({
    servers: () => [server],
    stop: async () => undefined,
    prefs: { get: () => ({ ...DEFAULT_TASKS_PREFS, idleStopMinutes: 0 }) },
    tasks: { list: () => [] },
    notify: () => undefined,
    now: () => 1_000_000,
    fetch: fakeFetch
  })
  await monitor.poll()
  return urls
}

const base = { fullAccess: false, baseUrl: 'http://x', authorization: 'a', startedAt: 1, lastStartCallAt: 1 }

describe('monitor: directory del servidor', () => {
  it('con `directory` (Windows) todas las peticiones llevan la ruta de la distro', async () => {
    const urls = await urlsFor({ ...base, folder: 'C:\\lzx\\a b', directory: '/win/c/lzx/a b' })
    expect(urls.length).toBeGreaterThan(0)
    for (const u of urls) expect(new URL(u).searchParams.get('directory')).toBe('/win/c/lzx/a b')
  })
  it('sin `directory` (macOS) usa la carpeta, igual que siempre', async () => {
    const urls = await urlsFor({ ...base, folder: '/Users/x/Docs' })
    for (const u of urls) expect(new URL(u).searchParams.get('directory')).toBe('/Users/x/Docs')
  })
})

function pendingMonitor(onPermissions: MonitorDeps['onPermissions']) {
  const server = { ...base, folder: 'C:\\lzx\\a b', directory: '/win/c/lzx/a b' }
  const notify = vi.fn()
  let perms = ['a', 'b'].map((id) => ({ id, sessionID: 'root', permission: 'bash' }))
  const monitor = new TasksMonitor({
    servers: () => [server],
    stop: async () => undefined,
    prefs: { get: () => DEFAULT_TASKS_PREFS },
    tasks: { list: () => [] },
    notify,
    onPermissions,
    fetch: (async (url: string) => {
      const path = new URL(url).pathname
      if (path === '/permission') return Response.json(perms)
      if (path === '/session/root') return Response.json({ id: 'root', title: 'Tarea' })
      return Response.json([])
    }) as typeof fetch
  })
  return {
    monitor,
    notify,
    server,
    clear: () => {
      perms = []
    }
  }
}

describe('monitor: avisos de permisos con aprobación automática', () => {
  it('entrega la ruta de la distro al aprobador y no avisa por lo que se resuelve automáticamente', async () => {
    const resolve = vi.fn(async () => new Set(['a', 'b']))
    const { monitor, notify, server } = pendingMonitor(resolve)
    await monitor.poll()
    await monitor.settle()
    expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ folder: server.folder, directory: server.directory }), expect.any(Array))
    expect(notify).not.toHaveBeenCalled()
  })

  it.each(['manual', 'error'])('avisa una sola vez si queda algo por decidir (%s)', async (mode) => {
    const { monitor, notify } = pendingMonitor(async () => {
      if (mode === 'error') throw new Error('sin conexión')
      return new Set(['a'])
    })
    await monitor.poll()
    await monitor.poll()
    await monitor.settle()
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'approval', sessionId: 'root' }))
  })

  it('la revisión no frena el sondeo ni emite un aviso si ya se resolvió en otro turno', async () => {
    let finish!: () => void
    const { monitor, notify, clear } = pendingMonitor(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(new Set())
        })
    )
    await monitor.poll()
    expect(monitor.anyBusy()).toBe(true)
    clear()
    await monitor.poll()
    finish()
    await monitor.settle()
    expect(notify).not.toHaveBeenCalled()
  })
})
