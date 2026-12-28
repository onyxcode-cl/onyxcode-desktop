/**
 * Proyecto de la caja de escribir del Chat (F8-B185): se elige en el «+» y, si hay uno, queda a la vista como chip sobre el texto.
 * En una conversación ya creada cambia su proyecto (vale desde el siguiente mensaje); en una nueva deja elegido el proyecto con que
 * se creará. Solo escritorio.
 */
import { Folder, FolderPlus } from 'lucide-react'
import { useEffect } from 'react'
import { ChipMenu, type ChipMenuOption } from '../../components/ChipMenu'
import type { ComposerAction } from '../../components/composer/ComposerPlus'
import { getExtras } from '../../lib/extrasApi'
import { useT } from '../../lib/i18n'
import { isRemoteSurface } from '../../lib/platform'
import { useChat } from '../chat/store'
import { createProjectFlow } from './ProjectsSidebar'
import { projectOfSession, useProjects } from './store'

const NEW_ID = '__new__'
const NONE_ID = '__none__'

/** Lo que ofrece el selector de proyecto, para el chip y para el «+»; `null` si aquí no hay proyectos. */
function useProjectMenu(): { name: string; label: string; active: boolean; menu: NonNullable<ComposerAction['menu']> } | null {
  const t = useT()
  const state = useProjects((s) => s.state)
  const pendingId = useProjects((s) => s.pendingId)
  const activeId = useChat((s) => s.activeSessionId)
  const remote = isRemoteSurface()

  useEffect(() => {
    if (!remote && !useProjects.getState().state) void useProjects.getState().load()
  }, [remote])

  if (remote || !getExtras() || !state) return null
  const current = activeId ? projectOfSession(state, activeId) : (state.projects.find((p) => p.id === pendingId) ?? null)
  const options: ChipMenuOption[] = [
    { id: NONE_ID, label: t('projects.chip.none'), hint: t('projects.chip.noneHint'), icon: <Folder size={14} aria-hidden="true" /> },
    ...state.projects.map((p) => ({
      id: p.id,
      label: p.name,
      hint: t('projects.chip.hint', { count: p.files.filter((f) => f.status === 'ready').length }),
      icon: <Folder size={14} aria-hidden="true" />
    })),
    { id: NEW_ID, label: t('projects.chip.new'), icon: <FolderPlus size={14} aria-hidden="true" />, action: true, separatorBefore: true }
  ]

  const onSelect = (id: string): void => {
    const st = useProjects.getState()
    if (id === NEW_ID) {
      void createProjectFlow(t)
      return
    }
    const projectId = id === NONE_ID ? null : id
    if (activeId) void st.assign(activeId, projectId)
    else st.setPending(projectId)
  }

  return {
    name: t('projects.chip.name'),
    label: current ? current.name : t('projects.chip.none'),
    active: !!current,
    menu: { options, value: current ? current.id : NONE_ID, note: t('projects.chip.note'), onSelect }
  }
}

/** Fila «Proyecto» del «+» del compositor. */
export function useProjectAction(): ComposerAction | null {
  const project = useProjectMenu()
  return project && { id: 'project', label: project.name, icon: <Folder size={15} aria-hidden />, value: project.label, menu: project.menu }
}

export function ProjectChip({ onlyActive = false }: { onlyActive?: boolean } = {}): React.JSX.Element | null {
  const project = useProjectMenu()
  if (!project || (onlyActive && !project.active)) return null
  return (
    <ChipMenu
      name={project.name}
      valueLabel={project.label}
      labelClass="max-w-40 truncate"
      icon={<Folder size={13} aria-hidden="true" />}
      options={project.menu.options}
      value={project.menu.value}
      onSelect={project.menu.onSelect}
      tone={project.active ? 'accent' : undefined}
      note={project.menu.note}
      testId="project-chip"
    />
  )
}
