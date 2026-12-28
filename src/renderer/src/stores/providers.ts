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
/** Se pidió ponerla al día con una carga en curso: esa carga pudo leer la lista anterior, así que se repite al terminar. */
let missed: OpencodeClient | null = null
/** Última carga pedida: solo vale su respuesta; las de otro motor o previas a una carga forzada se descartan. */
let latest: { client: OpencodeClient } | null = null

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
    if (!force && (get().loading ? latest?.client === client : get().loaded && get().client === client)) return
    const mine = (latest = { client })
    // La consulta silenciosa en curso ya no vale; su aviso se conserva por si esta carga falla.
    if (refreshing?.client === client) missed = client
    refreshing = null
    set({ loading: true, error: null })
    try {
      const res = await client.config.providers()
      if (latest !== mine) return
      if (res.error || !res.data) throw new Error(errorMessage(res.error))
      const providers = sortProviders(res.data.providers)
      set({ providers, defaults: res.data.default, loading: false, loaded: true, client })
    } catch (err) {
      if (latest !== mine) return
      set({ error: errorMessage(err), loading: false })
    }
    const again = missed === client
    missed = null
    if (again) void get().refresh(client)
  },
  refresh: async (client) => {
    if (get().loading && latest?.client === client) {
      missed = client
      return
    }
    if (get().loading || !get().loaded || get().client !== client) return get().load(client)
    if (refreshing?.client === client) {
      refreshing.again = true
      return
    }
    const mine = (refreshing = { client, again: false })
    do {
      mine.again = false
      try {
        const { data } = await client.config.providers()
        // Otro motor, o una carga pedida mientras tanto (aunque ya terminara): manda esa.
        if (refreshing !== mine) return
        if (data) {
          const next = { providers: sortProviders(data.providers), defaults: data.default }
          const { providers, defaults } = get()
          if (JSON.stringify(next) !== JSON.stringify({ providers, defaults })) set({ ...next, error: null })
        }
      } catch {
        /* sin conexión: la lista queda como estaba y solo se repite si llegó otro aviso */
      }
    } while (refreshing === mine && mine.again)
    if (refreshing === mine) refreshing = null
  }
}))

/** Ficha del modelo en el catálogo cargado (límites, niveles de esfuerzo); `undefined` si aún no llegó. */
export const catalogModel = (model: { providerID: string; modelID: string }): Provider['models'][string] | undefined =>
  useProviders.getState().providers.find((p) => p.id === model.providerID)?.models[model.modelID]
