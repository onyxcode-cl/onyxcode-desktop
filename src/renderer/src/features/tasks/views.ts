import { deferView } from '@renderer/components/defer-view'

export const TasksWorkspace = deferView(() => import('./impl/TasksWorkspace').then((m) => m.TasksWorkspace))
export const TasksSidebar = deferView(() => import('./impl/TasksSidebar').then((m) => m.TasksSidebar))
export const MobileTasksHome = deferView(() => import('./impl/MobileTasksHome').then((m) => m.MobileTasksHome))
