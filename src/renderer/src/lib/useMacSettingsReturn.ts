import { useEffect, useEffectEvent } from 'react'
import { platformCaps } from './platform'

/** Releer al regresar de Ajustes del Sistema. Al restaurar la ventana puede llegar solo visibilitychange, o también focus. */
export function useMacSettingsReturn(onReturn: () => void, enabled = true): void {
  const refresh = useEffectEvent(onReturn)
  useEffect(() => {
    if (!enabled || platformCaps().computerBackend !== 'ax') return
    let timer: ReturnType<typeof setTimeout> | undefined
    let lastFocus = -Infinity
    const onFocus = (): void => {
      lastFocus = Date.now()
      clearTimeout(timer)
      refresh()
    }
    const onVisibility = (): void => {
      clearTimeout(timer)
      if (document.visibilityState !== 'visible') lastFocus = -Infinity
      else if (Date.now() - lastFocus > 150) timer = setTimeout(refresh, 150)
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [enabled])
}
