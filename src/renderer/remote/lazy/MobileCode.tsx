import { lazy, Suspense, type ComponentProps } from 'react'
import { PanelSkeleton } from '@renderer/components/PanelSkeleton'
import { withEsRest } from './with-es-rest'

const Actions = lazy(() => withEsRest(import('@renderer/features/code/impl/MobileCode')).then((m) => ({ default: m.CodeActionsSheet })))
const Panel = lazy(() => withEsRest(import('@renderer/features/code/impl/MobileCode')).then((m) => ({ default: m.CodePanelScreen })))

export function CodeActionsSheet(props: ComponentProps<typeof Actions>): React.JSX.Element {
  return (
    <Suspense fallback={null}>
      <Actions {...props} />
    </Suspense>
  )
}

export function CodePanelScreen(props: ComponentProps<typeof Panel>): React.JSX.Element {
  return (
    <Suspense fallback={<PanelSkeleton />}>
      <Panel {...props} />
    </Suspense>
  )
}
