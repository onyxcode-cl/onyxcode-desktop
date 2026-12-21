import { createElement, type ComponentType } from 'react'
import { renderToReadableStream } from 'react-dom/server'

/** El render síncrono solo ve el esqueleto de Suspense. Esperar también a la barra y la vista activas. */
export async function renderScreen(View: ComponentType): Promise<string> {
  const errors: unknown[] = []
  const stream = await renderToReadableStream(createElement(View), {
    onError: (error) => {
      errors.push(error)
    }
  })
  await stream.allReady
  if (errors.length) throw errors[0]
  return new Response(stream).text()
}

export const count = (html: string, re: RegExp): number => (html.match(re) ?? []).length

// El render de servidor lee getInitialState() de Zustand. Restaurar también esa instantánea tras cada prueba.
type AnyStore = { setState: (p: object) => void; getInitialState: () => object }
const originals = new Map<AnyStore, object>()

export function seed(store: AnyStore, patch: object): void {
  if (!originals.has(store)) originals.set(store, { ...store.getInitialState() })
  store.setState(patch)
  Object.assign(store.getInitialState(), patch)
}

export function restoreAll(): void {
  for (const [store, orig] of originals) {
    store.setState(orig)
    Object.assign(store.getInitialState(), orig)
  }
  originals.clear()
}
