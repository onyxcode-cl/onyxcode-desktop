import { deferWorkingChange } from '../../../lib/working-change'
import { useSessions } from '../../../stores/sessions'
import { useUnified } from './unified-state'
import type { TasksConnection } from '@shared/ipc-tasks'

interface TaskChangeStore {
  getState(): { activeTaskId: string | null; conn: TasksConnection | null; folder: string | null }
  subscribe(listener: () => void): () => void
  setState(patch: { error: string }): void
}

/** Mismo estado y misma acción que Detener en el compositor de Overdrive. */
export function deferTaskChangeFor(
  tasks: TaskChangeStore,
  apply: () => void | Promise<void>,
  unchanged = false,
  allowRetry = false
): boolean {
  const { activeTaskId: id, conn, folder } = tasks.getState()
  const current = (): boolean => {
    const s = tasks.getState()
    return s.activeTaskId === id && s.conn === conn && s.folder === folder
  }
  return deferWorkingChange(
    {
      busy: () => {
        const run = id ? useSessions.getState().status[id] : undefined
        return run === 'busy' || (run === 'retry' && !allowRetry)
      },
      current,
      stop: async () => {
        // El store también usa esta guardia: cargar las acciones aquí evita un ciclo store → acciones → store al iniciar.
        const { abortTask, stopComputerControl, stopIsolatedTask } = await import('./actions')
        if (!current()) return
        return conn?.fullAccess ? stopComputerControl() : useUnified.getState().on ? stopIsolatedTask() : abortTask()
      },
      subscribe: (listener) => {
        const offSessions = useSessions.subscribe(listener)
        const offTasks = tasks.subscribe(listener)
        return () => {
          offSessions()
          offTasks()
        }
      },
      onError: (error) => tasks.setState({ error })
    },
    apply,
    unchanged
  )
}
