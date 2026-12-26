import { api } from '../lib/api'
import { isRemoteSurface } from '../lib/platform'
import { useProviders } from '../stores/providers'
import { onOpencodeEvent, onStreamReconnect, useServer } from '../stores/server'

/** Una tarifa también caduca sin que llegue ningún aviso. */
export const CATALOG_POLL_MS = 60_000
/** Volver a la ventana muchas veces seguidas no repite la consulta. */
const FOCUS_GAP_MS = 10_000

/**
 * Mantiene la lista de modelos con el precio y la disponibilidad que usa el motor. Se consulta cuando el motor avisa de un catálogo
 * nuevo, cuando cambia el archivo del que lo lee, al reconectar, al volver a la ventana y cada minuto a la vista. El celular no recibe
 * esos avisos ni sondea: le bastan los demás momentos y abrir el selector.
 */
export function watchCatalog(): () => void {
  let last = 0
  const refresh = (): void => {
    const { client } = useServer.getState()
    // La primera carga es de quien muestra la lista.
    if (!client || !useProviders.getState().loaded) return
    last = Date.now()
    void useProviders.getState().refresh(client)
  }
  const visible = (): boolean => document.visibilityState === 'visible'
  const onReturn = (): void => {
    if (visible() && Date.now() - last >= FOCUS_GAP_MS) refresh()
  }
  const offEvent = onOpencodeEvent((event) => {
    if (event.type === 'models-dev.refreshed') refresh()
  })
  const offFile = isRemoteSurface() ? null : api.on('opencode:catalog', refresh)
  const offReconnect = onStreamReconnect(refresh)
  window.addEventListener('focus', onReturn)
  document.addEventListener('visibilitychange', onReturn)
  const timer = isRemoteSurface() ? null : window.setInterval(() => visible() && refresh(), CATALOG_POLL_MS)
  return () => {
    offEvent()
    offFile?.()
    offReconnect()
    window.removeEventListener('focus', onReturn)
    document.removeEventListener('visibilitychange', onReturn)
    if (timer !== null) window.clearInterval(timer)
  }
}
