import { deferView } from '@renderer/components/defer-view'

export const CodeWorkspace = deferView(() => import('./impl/CodeWorkspace').then((m) => m.CodeWorkspace))
export const CodeSidebar = deferView(() => import('./impl/CodeWorkspace').then((m) => m.CodeSidebar))
