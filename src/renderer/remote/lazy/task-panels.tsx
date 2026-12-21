import { lazy, Suspense } from 'react'
import { useTasks } from '@renderer/features/tasks/impl/store'
import { PanelSkeleton } from '@renderer/components/PanelSkeleton'

const Side = lazy(() => import('@renderer/features/tasks/impl/SideChat').then((m) => ({ default: m.SideChat })))
const Project = lazy(() => import('@renderer/features/tasks/impl/ProjectPanel').then((m) => ({ default: m.ProjectPanel })))

export function SideChat(): React.JSX.Element {
  return (
    <Suspense fallback={null}>
      <Side />
    </Suspense>
  )
}

export function ProjectPanel(): React.JSX.Element | null {
  const open = useTasks((s) => s.projectPanelOpen)
  return open ? (
    <Suspense fallback={<PanelSkeleton />}>
      <Project />
    </Suspense>
  ) : null
}

const Viewer = lazy(() => import('@renderer/features/tasks/impl/DocumentViewerPanel').then((m) => ({ default: m.DocumentViewerPanel })))

export function DocumentViewerPanel(props: React.ComponentProps<typeof Viewer>): React.JSX.Element {
  return (
    <Suspense fallback={<PanelSkeleton />}>
      <Viewer {...props} />
    </Suspense>
  )
}
