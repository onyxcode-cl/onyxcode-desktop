import { ListChecks } from 'lucide-react'
import { t } from '@shared/i18n'
import { MODE_LABELS } from '@shared/labels'
import type { ModeDefinition } from '../../app/types'
import { chooseFolder, newTask } from './impl/actions'
import { TasksSearchBox } from './impl/TasksSearchBox'
import { TasksSidebar, TasksWorkspace } from './views'
import { startTasksVideoReminder } from './impl/video-reminder-tasks'

// Recordatorio automático de video en Overdrive: escucha el stream de la carpeta conectada desde el arranque.
startTasksVideoReminder()

export const tasksMode: ModeDefinition = {
  id: 'tasks',
  get label() {
    return MODE_LABELS.tasks
  },
  icon: ListChecks,
  View: TasksWorkspace,
  SidebarContent: TasksSidebar,
  SidebarSearch: TasksSearchBox,
  projectAction: () => void chooseFolder(),
  newAction: {
    get label() {
      return t('app.mode.newTask')
    },
    run: newTask
  }
}

export { MobileTasksHome } from './views'
