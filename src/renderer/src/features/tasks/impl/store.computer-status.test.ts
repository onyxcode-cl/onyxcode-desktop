import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComputerStatus, TasksConnection } from '@shared/ipc-tasks'
import { refreshComputerStatus, useTasks } from './store'

const cw = vi.hoisted(() => vi.fn())
vi.mock('../bridge', () => ({ cw, onTasks: vi.fn(), onTasksPush: vi.fn() }))
vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

const granted: ComputerStatus = { helperOk: true, accessibility: true, screenRecording: true, screens: [] }
const revoked = { ...granted, screenRecording: false }
function connection(): TasksConnection {
  return { folder: '/fake', fullAccess: true } as TasksConnection
}
function deferCheck() {
  let resolve!: (status: ComputerStatus) => void
  let reject!: (err: Error) => void
  cw.mockReturnValueOnce(
    new Promise<ComputerStatus>((ok, fail) => {
      resolve = ok
      reject = fail
    })
  )
  return { resolve, reject, pending: refreshComputerStatus() }
}

beforeEach(() => {
  cw.mockReset()
  useTasks.setState({ conn: connection(), computerChecking: false, computerStatus: null })
})
describe('comprobación de permisos de Control del equipo', () => {
  it.each([true, false])('al volver de Ajustes ignora la respuesta anterior (error: %s)', async (failure) => {
    const old = deferCheck()
    cw.mockResolvedValueOnce(granted)
    await refreshComputerStatus()
    if (failure) old.reject(new Error('timeout'))
    else old.resolve(revoked)
    await old.pending
    expect(useTasks.getState()).toMatchObject({ computerChecking: false, computerStatus: granted })
  })
  it('la respuesta antigua tampoco da por terminada una revisión que sigue en curso', async () => {
    const old = deferCheck()
    const next = deferCheck()
    old.resolve(revoked)
    await old.pending
    expect(useTasks.getState()).toMatchObject({ computerChecking: true, computerStatus: null })
    next.resolve(granted)
    await next.pending
    expect(useTasks.getState()).toMatchObject({ computerChecking: false, computerStatus: granted })
  })
  it('rechaza los resultados de una conexión sustituida', async () => {
    const old = deferCheck()
    useTasks.setState({ conn: connection() })
    old.resolve(granted)
    await old.pending
    expect(useTasks.getState().computerStatus).toBeNull()
  })
  it('refleja una revocación posterior y deja de dar permisos por verificados si falla la consulta', async () => {
    useTasks.setState({ computerStatus: granted })
    cw.mockResolvedValueOnce(revoked).mockRejectedValueOnce(new Error('ipc'))
    await refreshComputerStatus()
    expect(useTasks.getState().computerStatus).toEqual(revoked)
    await refreshComputerStatus()
    expect(useTasks.getState().computerStatus?.helperOk).toBe(false)
  })
})
