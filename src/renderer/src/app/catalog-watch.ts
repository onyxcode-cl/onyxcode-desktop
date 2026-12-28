import { api } from '../lib/api'
import { isRemoteSurface } from '../lib/platform'
import { useProviders } from '../stores/providers'
import { onOpencodeEvent, onStreamReconnect, useServer } from '../stores/server'

/** Una tarifa también caduca sin que llegue ningún aviso. */
export const CATALOG_POLL_MS = 60_000
/** Volver a la ventana muchas veces seguidas no repite la consulta. */
const FOCUS_GAP_MS = 10_000

/** El motor adoptó un catálogo nuevo, o cambió el archivo del que lo lee (el celular no recibe este segundo aviso). */
export function onCatalogChange(listener: () => void): () => void {
  const offEvent = onOpencodeEvent((event) => {
    if (event.type === 'models-dev.refreshed') listener()
  })
  const offFile = isRemoteSurface() ? null : api.on('opencode:catalog', listener)
  return () => {
    offEvent()
    offFile?.()
  }
}

/**
 * Mantiene la lista de modelos con el precio y la disponibilidad que usa el motor. Se consulta cuando el motor avisa de un catálogo
 * nuevo, cuando cambia el archivo del que lo lee, al reconectar, al volver a la ventana y cada minuto a la vista. El celular no recibe
 * esos avisos ni sondea: le bastan los demás momentos y abrir el selector.
 */
export function watchCatalog(): () => void {
  let last = 0
  const refresh = (): void => {
    const { client } = useServer.getState()
    // La primera carga es de quien muestra la lista. Si ya va en camino, el aviso cuenta: pudo leerla antes del cambio.
    const { loaded, loading } = useProviders.getState()
    if (!client || (!loaded && !loading)) return
    last = Date.now()
    void useProviders.getState().refresh(client)
  }
  const visible = (): boolean => document.visibilityState === 'visible'
  const onReturn = (): void => {
    if (visible() && Date.now() - last >= FOCUS_GAP_MS) refresh()
  }
  const offChange = onCatalogChange(refresh)
  const offReconnect = onStreamReconnect(refresh)
  window.addEventListener('focus', onReturn)
  document.addEventListener('visibilitychange', onReturn)
  const timer = isRemoteSurface() ? null : window.setInterval(() => visible() && refresh(), CATALOG_POLL_MS)
  return () => {
    offChange()
    offReconnect()
    window.removeEventListener('focus', onReturn)
    document.removeEventListener('visibilitychange', onReturn)
    if (timer !== null) window.clearInterval(timer)
  }
}
