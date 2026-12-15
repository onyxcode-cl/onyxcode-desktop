import { Suspense, lazy, type ComponentProps } from 'react'

const Search = lazy(() => import('@renderer/features/tasks/impl/TasksSearchBox').then((m) => ({ default: m.TasksSearchBox })))

export function TasksSearchBox(props: ComponentProps<typeof Search>): React.JSX.Element {
  return (
    <Suspense fallback={null}>
      <Search {...props} />
    </Suspense>
  )
}
