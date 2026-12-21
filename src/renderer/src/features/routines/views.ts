import { deferView } from '@renderer/components/defer-view'

export const RoutinesView = deferView(() => import('./impl/RoutinesView').then((m) => m.RoutinesView))
