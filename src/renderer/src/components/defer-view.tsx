import { Suspense, lazy, useState, type ComponentType } from 'react'
import { PanelSkeleton } from './PanelSkeleton'

/** Declarar una vez, fuera del render. Cada panel puede esperar a su propio módulo sin ocultar la ventana. */
export function deferView<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
  Skeleton: ComponentType = PanelSkeleton
): ComponentType<Props> {
  // React.lazy guarda también el rechazo. Compartir solo el resultado correcto permite que
  // «Reintentar» vuelva a pedir el módulo al remontar la vista tras un fallo.
  let ready: ComponentType<Props> | undefined
  return function DeferredView(props: Props): React.JSX.Element {
    const [View] = useState(
      () =>
        ready ??
        lazy(async () => {
          ready = await load()
          return { default: ready }
        })
    )
    return (
      <Suspense fallback={<Skeleton />}>
        <View {...props} />
      </Suspense>
    )
  }
}
