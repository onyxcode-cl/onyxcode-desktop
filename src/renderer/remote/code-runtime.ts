import { deferredStore } from './deferred-store'
import type { CodeState } from '@renderer/features/code/impl/store'

type Module = typeof import('@renderer/features/code/impl/store')
type NavigationState = Pick<CodeState, 'directory' | 'activeSessionID' | 'sessions' | 'closeProject' | 'showProjectPicker'>

const empty: NavigationState = {
  directory: null,
  activeSessionID: null,
  sessions: {},
  closeProject: () => undefined,
  showProjectPicker: () => undefined
}
const deferred = deferredStore(
  () => import('@renderer/features/code/impl/store'),
  (m) => m.useCode,
  empty
)

export const loadCode = deferred.load
export const useCode = Object.assign(deferred.useState, {
  getState: (): NavigationState & Pick<CodeState, 'selectSession'> =>
    deferred.current()?.useCode.getState() ?? { ...empty, selectSession: async () => undefined }
})

export function ensureCodeSubscription(): () => void {
  return deferred.whenLoaded((m: Module) => m.ensureCodeSubscription())
}

export async function openCodeTarget(target: Parameters<typeof import('@renderer/app/code-runtime').openCodeTarget>[0]): Promise<void> {
  await loadCode()
  await (await import('@renderer/app/code-runtime')).openCodeTarget(target)
}

export function pickAndOpenFolder(): Promise<void> {
  return loadCode().then(async () => (await import('@renderer/features/code/impl/new-code-session')).pickAndOpenFolder())
}

export function newCodeSession(): void {
  void loadCode().then(async () => (await import('@renderer/features/code/impl/new-code-session')).newCodeSession())
}
