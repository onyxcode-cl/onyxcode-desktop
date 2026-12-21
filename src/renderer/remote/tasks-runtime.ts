import { deferredStore } from './deferred-store'

type Store = typeof import('@renderer/features/tasks/impl/store')
type State = Pick<ReturnType<Store['useTasks']['getState']>, 'activeTaskId' | 'permissions'>

const empty: State = { activeTaskId: null, permissions: {} }
const deferred = deferredStore(
  () => Promise.all([import('@renderer/features/tasks/impl/store'), import('@renderer/features/tasks/impl/actions')]),
  ([m]) => m.useTasks,
  empty
)

export const loadTasks = deferred.load
export const useTasks = deferred.useState

export function rootTaskId(id: string): string {
  return deferred.current()?.[0].rootTaskId(id) ?? id
}

export async function openTasksTarget(target: Parameters<typeof import('@renderer/app/tasks-runtime').openTasksTarget>[0]): Promise<void> {
  await loadTasks()
  await (await import('@renderer/app/tasks-runtime')).openTasksTarget(target)
}

export async function chooseFolder(): Promise<void> {
  const [, actions] = await loadTasks()
  await actions.chooseFolder()
}

export function newTask(): void {
  // Ya montado, la acción sigue siendo síncrona: el shell lee la selección al momento de desapilar.
  const current = deferred.current()?.[1]
  if (current) {
    current.newTask()
    return
  }
  void loadTasks().then(([, actions]) => actions.newTask())
}
