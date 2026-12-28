/** Ficha del proyecto de la tarea activa (Overdrive): carpeta de la tarea, carpetas vinculadas, permisos y Bóveda. */
import { t } from '@shared/i18n'
import { ProjectCard } from '../../project-profile/ProjectCard'
import { ProjectSeal } from '../../project-profile/ProjectSeal'
import { ProjectDialog, type ProjectDialogProps, type ProjectFolders } from '../../project-profile/ProjectDialog'
import { applyAccessChange, linkFolder, unlinkFolder } from './actions'
import { cw } from '../bridge'
import { isChatFolderForDisplay, useUnifiedApps } from './unified'
import { AutoModeChip } from './AutoModeChip'
import { useTasks } from './store'
import { DeleteGrantToggle } from './DeleteGrant'

/** Las carpetas vinculadas del espacio, con las mismas acciones (validar, confirmar si hay tareas en curso, reiniciar) que el menú de carpetas. */
export function useProjectFolders(folder: string): ProjectFolders {
  const folderSet = useTasks((s) => s.folderSet)
  return {
    linked: (folderSet?.linked ?? []).map((l) => ({ path: l.path, name: l.name, mode: l.mode })),
    applied: folderSet?.applied ?? true,
    pick: async () => {
      const picked = await cw('tasks:pickFolder')
      if (!picked) return null
      const chk = await cw('tasks:folders:check', { path: picked })
      if (!chk.ok) return { error: chk.reason ?? t('tasksComputer.folder.cannotAdd') }
      if (chk.normalized === folder) return { error: t('tasksComputer.menu.isPrimary') }
      if (folderSet?.linked.some((l) => l.path === chk.normalized)) return { error: t('tasksComputer.menu.alreadyAdded') }
      return { path: chk.normalized }
    },
    link: async (path, mode) =>
      (await linkFolder(path, mode)) ? true : { error: useTasks.getState().error ?? t('tasksComputer.folder.cannotAdd') },
    unlink: (path) => unlinkFolder(path)
  }
}

/** Solo el diálogo monta el selector. El sello y la tarjeta siguen indicando el alcance de la carpeta. */
function useTaskProject(busy: boolean, showChatFolder = false): Omit<ProjectDialogProps, 'onClose'> | null {
  const folder = useTasks((s) => s.folder)
  const unified = useUnifiedApps()
  const full = useTasks((s) => s.conn?.fullAccess ?? s.fullAccess)
  const hostDisabled = useTasks((s) => !!s.policy?.disableHostCommands)
  const changing = useTasks((s) => s.phase === 'starting' || s.sending || s.changingApproval || !!s.pendingFullAccess)
  const folders = useProjectFolders(folder ?? '')
  if (!folder || (!showChatFolder && unified && isChatFolderForDisplay(folder))) return null
  return {
    folder,
    folders,
    full,
    busy: busy || changing,
    approvalMode: <AutoModeChip disabled={busy} />,
    folderPermission: !full ? <DeleteGrantToggle /> : undefined,
    onAccessSaved: !full && !hostDisabled ? () => applyAccessChange(folder) : undefined
  }
}

export function TasksProjectCard({ busy }: { busy: boolean }): React.JSX.Element | null {
  const props = useTaskProject(busy)
  return props && <ProjectCard {...props} />
}

export function TasksProjectSeal({ busy, iconOnly = false }: { busy: boolean; iconOnly?: boolean }): React.JSX.Element | null {
  const props = useTaskProject(busy)
  return props && <ProjectSeal {...props} iconOnly={iconOnly} />
}

/** El modal de la Ficha del proyecto, abierto desde el menú «⋯» de la cabecera. */
export function TasksFichaDialog({ busy, onClose }: { busy: boolean; onClose: () => void }): React.JSX.Element | null {
  const props = useTaskProject(busy, true)
  return props && <ProjectDialog {...props} onClose={onClose} />
}
