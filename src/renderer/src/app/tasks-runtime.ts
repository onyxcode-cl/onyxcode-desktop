import { openTask, showTask } from '../features/tasks/impl/actions'
import { clearUnseen, connectFolder, rememberFullAccess, rootTaskId, useTasks } from '../features/tasks/impl/store'
import { leaveBox } from '../features/tasks/impl/late-attachments'
import { sdkDirOf } from '../features/tasks/impl/path-map'
import { useSessions } from '../stores/sessions'

let latestConnectionRequest = 0

export async function openTasksTarget(target: { id: string; directory?: string; fullAccess?: boolean }): Promise<void> {
  const tasks = useTasks.getState()
  const id = target.directory ? target.id : rootTaskId(target.id)
  const { sessionSource, sessions } = useSessions.getState()
  const current =
    tasks.conn && tasks.folder && sessionSource[id] === tasks.conn.baseUrl && sessions[id]?.directory === sdkDirOf(tasks.conn, tasks.folder)
  // Las notificaciones del control llegan solo con id. Nunca pedir una sesión al servidor
  // de la carpeta que por casualidad esté abierta si la petición pertenece a otra tarea.
  const owner =
    !target.directory && !current ? (tasks.activity?.tasks.find((task) => task.sessionId === id) ?? tasks.taskMeta[id]) : undefined
  const directory = target.directory ?? owner?.folder
  const wanted = target.fullAccess ?? owner?.fullAccess
  if (!directory && !current) return
  let open = openTask
  if (directory && (tasks.folder !== directory || (wanted !== undefined && tasks.fullAccess !== wanted) || !tasks.conn)) {
    const request = ++latestConnectionRequest
    if (wanted !== undefined) rememberFullAccess(directory, wanted)
    leaveBox(id)
    const arrived = await connectFolder(directory, wanted)
    // Puede haber varios avisos esperando al mismo servidor. connectFolder vacía la
    // selección al empezar, así que cualquier tarea abierta ahora también es más reciente.
    if (arrived === false || request !== latestConnectionRequest || useTasks.getState().activeTaskId) return
    open = showTask
  }
  const next = useTasks.getState()
  if (!next.conn || (directory && next.folder !== directory) || (wanted !== undefined && next.conn.fullAccess !== wanted)) return
  if (!target.directory && next.activeTaskId === id) clearUnseen(id)
  else await open(id)
}
