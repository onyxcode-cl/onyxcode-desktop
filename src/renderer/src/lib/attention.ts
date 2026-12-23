/**
 * Badge combinado del Dock: suma las sesiones/tareas de Code y Tareas que esperan al usuario
 * (permiso o pregunta pendiente) o que terminaron sin verse, más las de Chat con un permiso pendiente, y lo publica a main (`app:setAttention`)
 * cada vez que cualquiera de los stores cambia.
 */
import { chatsWaiting, useChatApprovals } from '../features/chat/approvals'
import { selectCodeAttentionCount, useCode } from '../features/code/impl/store'
import { selectTasksAttentionCount, useTasks } from '../features/tasks/impl/store'
import { setAttentionCount } from './notify'

function publish(): void {
  const count =
    selectCodeAttentionCount(useCode.getState()) +
    selectTasksAttentionCount(useTasks.getState()) +
    chatsWaiting(useChatApprovals.getState().pending).size
  setAttentionCount(count)
}

/** Se llama una vez al montar la app; devuelve la función de limpieza. */
export function initAttentionBadge(): () => void {
  publish()
  const offChat = useChatApprovals.subscribe(publish)
  const offCode = useCode.subscribe(publish)
  const offTasks = useTasks.subscribe(publish)
  return () => {
    offChat()
    offCode()
    offTasks()
  }
}
