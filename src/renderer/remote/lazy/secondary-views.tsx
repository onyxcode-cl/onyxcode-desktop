import type { ComponentType } from 'react'
import { deferView } from '@renderer/components/defer-view'
import { withEsRest } from './with-es-rest'

function deferTranslated<Props extends object>(load: () => Promise<ComponentType<Props>>): ComponentType<Props> {
  return deferView(() => withEsRest(load()))
}

export const ChatSidebar = deferTranslated(() => import('@renderer/features/chat/ChatSidebar').then((m) => m.ChatSidebar))
export const ChatMessageList: ComponentType<
  React.ComponentProps<typeof import('@renderer/features/chat/ChatMessageList').ChatMessageList>
> = deferTranslated(() => import('@renderer/features/chat/ChatMessageList').then((m) => m.ChatMessageList))
export const ChatDocPanel: ComponentType<React.ComponentProps<typeof import('@renderer/features/chat/ChatDocPanel').ChatDocPanel>> =
  deferTranslated(() => import('@renderer/features/chat/ChatDocPanel').then((m) => m.ChatDocPanel))
export const ChatFilePanel: ComponentType<React.ComponentProps<typeof import('@renderer/features/chat/ChatFilePanel').ChatFilePanel>> =
  deferTranslated(() => import('@renderer/features/chat/ChatFilePanel').then((m) => m.ChatFilePanel))
export const ProjectView = deferTranslated(() => import('@renderer/features/projects/ProjectView').then((m) => m.ProjectView))
export const GalleryView = deferTranslated(() => import('@renderer/features/gallery/impl/GalleryView').then((m) => m.GalleryView))

export const SessionsBackgroundJobs = deferTranslated(() =>
  import('@renderer/features/code/impl/BackgroundJobsConnectors').then((m) => m.SessionsBackgroundJobs)
)
