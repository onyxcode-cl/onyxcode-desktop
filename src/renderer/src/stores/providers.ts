import { providerLabel } from '../lib/provider-label'
import { create } from 'zustand'
import type { Provider } from '@opencode-ai/sdk/v2/client'
import type { OpencodeClient } from '../lib/opencode'
import { errorMessage } from '../lib/opencode'

interface ProvidersState {
  providers: Provider[]
  defaults: Record<string, string>
  loading: boolean
  /** true cuando ya hubo una carga correcta (antes de eso no se sabe qué IA hay conectada). */
  loaded: boolean
  /** Cliente de la última carga: si cambia (servidor reiniciado) se vuelve a cargar. */
  client: OpencodeClient | null
  error: string | null
  load: (client: OpencodeClient, force?: boolean) => Promise<void>
  /** Pone al día precios y disponibilidad sin mostrar una carga: si falla o nada cambió, la lista queda como estaba. */
  refresh: (client: OpencodeClient) => Promise<void>
}

/** Una consulta en curso; `again` si se pidió otra mientras tanto (la primera pudo salir antes del cambio). */
let refreshing: { client: OpencodeClient; again: boolean } | null = null

export const PREFERRED_PROVIDER = 'opencode-go'

/** Proveedor preferido primero; el resto por nombre. */
export function sortProviders(list: Provider[]): Provider[] {
  return [...list].sort((a, b) =>
    a.id === PREFERRED_PROVIDER
      ? -1
      : b.id === PREFERRED_PROVIDER
        ? 1
        : providerLabel(a.id, a.name).localeCompare(providerLabel(b.id, b.name), 'es')
  )
}

export const useProviders = create<ProvidersState>((set, get) => ({
  providers: [],
  defaults: {},
  loading: false,
  loaded: false,
  client: null,
  error: null,
  load: async (client, force = false) => {
    if (get().loading || (!force && get().loaded && get().client === client)) return
    set({ loading: true, error: null })
    try {
      const res = await client.config.providers()
      if (res.error || !res.data) throw new Error(errorMessage(res.error))
      const providers = sortProviders(res.data.providers)
      set({ providers, defaults: res.data.default, loading: false, loaded: true, client })
    } catch (err) {
      set({ error: errorMessage(err), loading: false })
    }
  },
  refresh: async (client) => {
    if (!get().loaded || get().client !== client) return get().load(client)
    if (refreshing?.client === client) {
      refreshing.again = true
      return
    }
    const mine = (refreshing = { client, again: false })
    try {
      do {
        mine.again = false
        const { data } = await client.config.providers()
        // Otro motor, o una carga pedida mientras tanto: esa respuesta es más nueva.
        if (!data || get().client !== client || get().loading) return
        const next = { providers: sortProviders(data.providers), defaults: data.default }
        const { providers, defaults } = get()
        if (JSON.stringify(next) !== JSON.stringify({ providers, defaults })) set({ ...next, error: null })
      } while (mine.again)
    } catch {
      /* sin conexión: se repite con el próximo aviso */
    } finally {
      if (refreshing === mine) refreshing = null
    }
  }
}))

/** Ficha del modelo en el catálogo cargado (límites, niveles de esfuerzo); `undefined` si aún no llegó. */
export const catalogModel = (model: { providerID: string; modelID: string }): Provider['models'][string] | undefined =>
  useProviders.getState().providers.find((p) => p.id === model.providerID)?.models[model.modelID]
