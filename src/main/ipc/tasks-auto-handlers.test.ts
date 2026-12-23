import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAutoApprover } from '../tasks/auto-approver'
import { registerTasksAutoHandlers } from './tasks-auto-handlers'
import type { TasksIpcContext } from './tasks-handle'

let dir = ''
vi.mock('electron', () => ({ app: { getPath: () => dir } }))
vi.mock('../tasks/policy', () => ({ loadManagedPolicy: () => null }))
vi.mock('../tasks/mcp-tasks', () => ({
  tasksMcpPrefs: {
    list: () => [
      { name: 'notas', tasks: true, enabled: true, askEachTool: false },
      { name: 'notas_get', tasks: true, enabled: true, askEachTool: true },
      { name: 'agenda', tasks: true, enabled: true, askEachTool: true }
    ]
  }
}))

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lazunox-auto-ipc-'))
})
afterEach(() => {
  vi.unstubAllGlobals()
  rmSync(dir, { recursive: true, force: true })
})

describe('registro de aprobaciones de conectores', () => {
  it('«Preguntar cada herramienta» prevalece incluso si otro conector comparte su prefijo', async () => {
    const server = { folder: '/work', fullAccess: false, baseUrl: 'http://test', authorization: 'test' }
    registerTasksAutoHandlers({ handle: vi.fn(), send: vi.fn(), tasks: { liveServers: () => [server] } } as unknown as TasksIpcContext)
    const replies: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      const path = new URL(url).pathname
      if (path === '/session/root') return Response.json({ id: 'root' })
      if (path.endsWith('/reply')) replies.push(path)
      return Response.json(true)
    })
    const approver = getAutoApprover()!
    approver.set({ enabled: true, task: { sessionId: 'root', on: true } })
    const perms = ['agenda_list', 'notas_get_list', 'notas_list'].map((permission) => ({
      id: permission,
      sessionID: 'root',
      permission,
      patterns: ['*']
    }))
    await approver.considerPermissions(server, perms)
    expect(replies).toEqual(['/permission/notas_list/reply'])
  })
})
