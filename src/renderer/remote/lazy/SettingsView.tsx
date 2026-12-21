import { lazy, Suspense } from 'react'
import { withEsRest } from './with-es-rest'
import { PanelSkeleton } from '@renderer/components/PanelSkeleton'
import type { SettingsViewProps } from '@renderer/features/settings/impl/SettingsView'

const Mobile = lazy(() =>
  withEsRest(import('@renderer/features/settings/impl/MobileSettings')).then((m) => ({ default: m.MobileSettings }))
)

export function SettingsView({ initial, mobile }: SettingsViewProps = {}): React.JSX.Element {
  return (
    <Suspense fallback={<PanelSkeleton />}>
      <Mobile initial={initial} onOpen={mobile?.onOpen ?? (() => undefined)} />
    </Suspense>
  )
}
