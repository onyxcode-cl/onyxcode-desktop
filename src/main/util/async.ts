/** Espera `ms` milisegundos. */
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Resuelve al vencer el plazo o al abortar. Una misma señal puede acompañar muchos reintentos. */
export function sleepAbortable(ms: number, signal: AbortSignal, options?: { unref?: boolean }): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    if (options?.unref) timer.unref?.()
    signal.addEventListener('abort', finish, { once: true })
  })
}
