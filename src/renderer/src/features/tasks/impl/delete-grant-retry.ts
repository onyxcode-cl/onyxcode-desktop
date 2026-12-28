/** Cambia el perfil real y reanuda la tarea raíz; nunca aprueba el comando contra el perfil antiguo. */
import type { PermissionRequest, ToolPart } from '@opencode-ai/sdk/v2/client'
import { t } from '@shared/i18n'
import {
  confirmInterruptRunning,
  openTask,
  resolveTaskPermission,
  sendToTask,
  setDeleteGrantAllowed,
  type DeleteGrantScope
} from './actions'
import { sdkDir } from './conn-paths'
import { isStoppedRequest, permissionCycle } from './permission-cycle'
import { currentTasksModel, rootTaskId, useTasks } from './store'

let changing = false

/**
 * El clic autoriza solo su carpeta y su tarea. Se cancela como la continuación de «Permitir otra carpeta»: con Detener, la parada global o al
 * pasar a otra tarea, aunque se vuelva. Antes de guardar el permiso no se concede nada. Después se termina de conectar, sin reintentar.
 */
export async function enableDeleteAndRetry(request: PermissionRequest | ToolPart, scope: DeleteGrantScope): Promise<void> {
  if (changing) return
  const { folder, conn } = scope
  const current = useTasks.getState()
  const { client } = current
  if (!folder || !conn || conn.fullAccess || !client || current.folder !== folder || current.conn !== conn)
    throw new Error(t('tasksComputer.delete.changed'))
  const taskId = rootTaskId(request.sessionID)
  const permission = 'type' in request && request.type === 'tool' ? null : (request as PermissionRequest)
  if (permission ? !current.permissions[permission.id] : current.activeTaskId !== taskId) throw new Error(t('tasksComputer.delete.changed'))
  // Una marca anterior al clic no cuenta: la persona pidió continuar después de esa parada. Solo cancela una nueva.
  const ids = [...new Set([request.sessionID, taskId])]
  const { stopped } = permissionCycle(client)
  const marks = ids.map((id) => stopped.get(id))
  const stoppedAgain = (): boolean => {
    if (ids.some((id, i) => stopped.get(id) !== marks[i]) || (permission && isStoppedRequest(client, permission))) return true
    // El motor nuevo empieza sin marcas o hereda las de antes del clic.
    const next = useTasks.getState().client
    return !!next && next !== client && ids.some((id, i) => ![undefined, marks[i]].includes(permissionCycle(next).stopped.get(id)))
  }
  const resume = { taskId }
  const pending = (): boolean => useTasks.getState().folderResume === resume && !stoppedAgain()
  /** ¿Sigue en pie antes de conceder? Detener la termina sin más; si cambió el destino, se dice que no se concedió. */
  const proceed = (): boolean => {
    if (stoppedAgain()) return false
    const now = useTasks.getState()
    if (now.folder !== folder || now.conn !== conn || now.client !== client || now.folderResume !== resume)
      throw new Error(t('tasksComputer.delete.changed'))
    return true
  }
  changing = true
  useTasks.setState({ folderResume: resume })
  try {
    if (!(await confirmInterruptRunning(taskId)) || !proceed()) return
    if (permission) {
      // Cierra la pregunta antigua sin conceder «once» ni «always». El servidor nuevo tendrá otro perfil.
      const closed = await resolveTaskPermission(permission.id, 'reject', t('tasksComputer.delete.enableRetry'), true)
      if (!proceed()) return
      // Sin confirmación del motor no se sabe si la pregunta seguía en pie: no se concede nada.
      if (!closed) {
        const gone = !useTasks.getState().permissions[permission.id]
        throw new Error(t(gone ? 'telegram.msg.perm.gone' : 'tasksComputer.delete.changed'))
      }
    }
    for (const sessionID of ids) {
      const res = await client.session.abort({ sessionID, directory: sdkDir(folder) })
      if (!proceed()) return
      if (res.error) throw new Error(t('tasksComputer.delete.changed'))
    }
    await setDeleteGrantAllowed(true, scope, () => (pending() ? resume : null))
    if (!pending()) return
    if (useTasks.getState().phase !== 'ready') throw new Error(t('tasksComputer.delete.restartError'))
    await openTask(taskId)
    if (!pending()) return
    await sendToTask(t('tasksComputer.delete.retry'), currentTasksModel(), { automatic: pending })
  } finally {
    changing = false
    if (useTasks.getState().folderResume === resume) useTasks.setState({ folderResume: null })
  }
}
