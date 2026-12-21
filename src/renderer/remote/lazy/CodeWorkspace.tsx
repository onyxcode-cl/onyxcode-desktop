import { lazy, Suspense, type ComponentProps } from 'react'
import { loadCode } from '../code-runtime'
import { PanelSkeleton } from '@renderer/components/PanelSkeleton'
import { withEsRest } from './with-es-rest'

const Workspace = lazy(() => withEsRest(Promise.all([loadCode(), import('@renderer/features/code/impl/CodeWorkspace')]).then(([, m]) => m)))
const Sidebar = lazy(() => withEsRest(import('@renderer/features/code/impl/SessionList')).then((m) => ({ default: m.SessionList })))

export function CodeWorkspace(props: ComponentProps<typeof Workspace>): React.JSX.Element {
  return (
    <Suspense fallback={<PanelSkeleton />}>
      <Workspace {...props} />
    </Suspense>
  )
}

export function CodeSidebar(): React.JSX.Element {
  return (
    <Suspense fallback={<PanelSkeleton />}>
      <Sidebar />
    </Suspense>
  )
}

const Pill = lazy(() => import('@renderer/features/code/impl/BranchPill').then((m) => ({ default: m.BranchPill })))

export function BranchPill(props: ComponentProps<typeof Pill>): React.JSX.Element {
  return (
    <Suspense fallback={null}>
      <Pill {...props} />
    </Suspense>
  )
}
