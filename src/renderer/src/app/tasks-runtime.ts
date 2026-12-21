import { clearUnseen, connectFolder, loadTask, rememberFullAccess, rootTaskId, useTasks } from '../features/tasks/impl/store'

export async function openTasksTarget(target: { id: string; directory?: string; fullAccess?: boolean }): Promise<void> {
  const tasks = useTasks.getState()
  // `fullAccess` viene del monitor de main: la tarea puede vivir en el servidor de Control total.
  const wanted = target.fullAccess
  if (target.directory && (tasks.folder !== target.directory || (wanted !== undefined && tasks.fullAccess !== wanted))) {
    if (wanted !== undefined) rememberFullAccess(target.directory, wanted)
    await connectFolder(target.directory, wanted)
  }
  // Los avisos del control local pertenecen a la conexión que ya está abierta. Una petición
  // de un ayudante se responde en la tarea raíz. No recargar el historial en curso al mover la ventana.
  const id = target.directory ? target.id : rootTaskId(target.id)
  if (target.directory || tasks.activeTaskId !== id) {
    useTasks.setState({ activeTaskId: id })
    await loadTask(id)
  }
  clearUnseen(id)
}
