import { useTasks } from './store'
import { deferTaskChangeFor } from './task-change'

/** Adaptador para los controles y las acciones de la tarea actual. */
export function deferTaskChange(apply: () => void | Promise<void>, unchanged = false, allowRetry = false): boolean {
  return deferTaskChangeFor(useTasks, apply, unchanged, allowRetry)
}
