import { deferView } from '@renderer/components/defer-view'
import { MobileSkeleton } from '@renderer/components/mobile/Skeleton'
import { loadTasks } from '../tasks-runtime'
import { withEsRest } from './with-es-rest'

/** Cada entrada necesita el almacén de Tareas y el resto de las traducciones, también al abrir directamente el inicio móvil. */
function taskView(load: () => Promise<React.ComponentType>): React.ComponentType {
  return deferView(() => withEsRest(Promise.all([loadTasks(), load()])).then(([, view]) => view), MobileSkeleton)
}

export const TasksWorkspace = taskView(() => import('@renderer/features/tasks/impl/TasksWorkspace').then((m) => m.TasksWorkspace))
export const TasksSidebar = taskView(() => import('@renderer/features/tasks/impl/TasksSidebar').then((m) => m.TasksSidebar))
export const MobileTasksHome = taskView(() => import('@renderer/features/tasks/impl/MobileTasksHome').then((m) => m.MobileTasksHome))
