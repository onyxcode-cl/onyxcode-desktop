import { Suspense, lazy, type ComponentType } from 'react'
import { PanelSkeleton } from './PanelSkeleton'
import { withEsRest } from './with-es-rest'

function deferView<Props extends object>(load: () => Promise<ComponentType<Props>>): ComponentType<Props> {
  const View = lazy(() => withEsRest(load()).then((Component) => ({ default: Component })))
  return function DeferredView(props: Props): React.JSX.Element {
    return (
      <Suspense fallback={<PanelSkeleton />}>
        <View {...props} />
      </Suspense>
    )
  }
}

export const ChatSidebar = deferView(() => import('@renderer/features/chat/ChatSidebar').then((m) => m.ChatSidebar))
export const ChatMessageList: ComponentType<
  React.ComponentProps<typeof import('@renderer/features/chat/ChatMessageList').ChatMessageList>
> = deferView(() => import('@renderer/features/chat/ChatMessageList').then((m) => m.ChatMessageList))
export const ChatDocPanel: ComponentType<React.ComponentProps<typeof import('@renderer/features/chat/ChatDocPanel').ChatDocPanel>> =
  deferView(() => import('@renderer/features/chat/ChatDocPanel').then((m) => m.ChatDocPanel))
export const ChatFilePanel: ComponentType<React.ComponentProps<typeof import('@renderer/features/chat/ChatFilePanel').ChatFilePanel>> =
  deferView(() => import('@renderer/features/chat/ChatFilePanel').then((m) => m.ChatFilePanel))
export const ProjectView = deferView(() => import('@renderer/features/projects/ProjectView').then((m) => m.ProjectView))
export const GalleryView = deferView(() => import('@renderer/features/gallery/impl/GalleryView').then((m) => m.GalleryView))

export const SessionsBackgroundJobs = deferView(() =>
  import('@renderer/features/code/impl/BackgroundJobsConnectors').then((m) => m.SessionsBackgroundJobs)
)
