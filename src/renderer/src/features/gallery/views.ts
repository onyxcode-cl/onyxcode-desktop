import { deferView } from '@renderer/components/defer-view'

export const GalleryView = deferView(() => import('./impl/GalleryView').then((m) => m.GalleryView))
