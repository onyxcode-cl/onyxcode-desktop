import { useSyncExternalStore } from 'react'

/** Consulta un almacén que solo se crea al abrir su modo; una vez creado sigue entregando cambios al shell. */
export function deferredStore<Module, State>(
  fetchModule: () => Promise<Module>,
  getStore: (module: Module) => { getState(): State; subscribe(listener: () => void): () => void },
  empty: State
) {
  let ready: Module | undefined
  let loading: Promise<Module> | undefined
  const pending = new Set<(m: Module) => void>()

  function load(): Promise<Module> {
    loading ??= fetchModule().then(
      (m) => {
        ready = m
        for (const listener of pending) listener(m)
        return m
      },
      (err: unknown) => {
        loading = undefined
        throw err
      }
    )
    return loading
  }

  function whenLoaded(attach: (m: Module) => () => void): () => void {
    if (ready) return attach(ready)
    let detach: (() => void) | undefined
    const register = (m: Module): void => {
      pending.delete(register)
      detach = attach(m)
    }
    pending.add(register)
    return () => {
      pending.delete(register)
      detach?.()
    }
  }

  function subscribe(listener: () => void): () => void {
    return whenLoaded((m) => {
      const off = getStore(m).subscribe(listener)
      listener()
      return off
    })
  }

  function useState<T>(select: (s: State) => T): T {
    return useSyncExternalStore(
      subscribe,
      () => select(ready ? getStore(ready).getState() : empty),
      () => select(empty)
    )
  }

  return { load, whenLoaded, useState, current: () => ready }
}
