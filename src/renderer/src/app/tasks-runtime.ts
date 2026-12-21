import { clearUnseen, connectFolder, loadTask, rememberFullAccess, useTasks } from '../features/tasks/impl/store'

export async function openTasksTarget(target: { id: string; directory?: string; fullAccess?: boolean }): Promise<void> {
  const tasks = useTasks.getState()
  // `fullAccess` viene del monitor de main: la tarea puede vivir en el servidor de Control total.
  const wanted = target.fullAccess
  if (target.directory && (tasks.folder !== target.directory || (wanted !== undefined && tasks.fullAccess !== wanted))) {
    if (wanted !== undefined) rememberFullAccess(target.directory, wanted)
    await connectFolder(target.directory, wanted)
  }
  useTasks.setState({ activeTaskId: target.id })
  await loadTask(target.id)
  clearUnseen(target.id)
}
