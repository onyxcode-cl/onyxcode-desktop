/** Sello de acceso de la caja de escribir: el nivel actual de la IA en ese proyecto; al pulsarlo abre la Ficha. */
import { useEffect, useState } from 'react'
import { AccessSeal } from './AccessSeal'
import { ProjectDialog, type ProjectDialogProps } from './ProjectDialog'
import { effectiveLevel, useProjectProfile } from './store'

export function ProjectSeal({
  folder,
  full,
  approvalMode,
  busy,
  folders,
  folderPermission,
  onAccessSaved,
  iconOnly = false
}: Omit<ProjectDialogProps, 'onClose'> & { iconOnly?: boolean }): React.JSX.Element {
  const profile = useProjectProfile((s) => s.byFolder[folder])
  const [open, setOpen] = useState(false)
  useEffect(() => {
    void useProjectProfile
      .getState()
      .load(folder)
      .catch(() => undefined)
  }, [folder])
  return (
    <>
      <AccessSeal
        level={!full && !onAccessSaved ? 'aislado' : effectiveLevel(profile, full)}
        short
        iconOnly={iconOnly}
        onClick={() => setOpen(true)}
      />
      {open && (
        <ProjectDialog
          folder={folder}
          full={full}
          approvalMode={approvalMode}
          busy={busy}
          folders={folders}
          folderPermission={folderPermission}
          onAccessSaved={onAccessSaved}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}
