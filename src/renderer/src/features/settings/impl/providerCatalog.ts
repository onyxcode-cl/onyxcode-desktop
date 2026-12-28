import { providerLabel } from '../../../lib/provider-label'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Provider, ProviderAuthAuthorization, ProviderAuthMethod } from '@opencode-ai/sdk/v2/client'
import { localeTag, t } from '@shared/i18n'
import { errorMessage, type OpencodeClient } from '../../../lib/opencode'
import { FREE_PROVIDER_ID } from '@shared/ai-availability'
import { onCatalogChange } from '../../../app/catalog-watch'
import { startKeyTest } from './useKeyTest'

/** Catálogo de proveedores de OpenCode (`provider.list` + `provider.auth`). */
export interface ProviderCatalog {
  all: Provider[]
  connected: string[]
  auth: Record<string, ProviderAuthMethod[]>
}

/** Un catálogo nuevo da varios avisos seguidos, y esta lista es la completa: se pide una vez, cuando paran. */
const CATALOG_SETTLE_MS = 100

/** Carga el catálogo de proveedores y métodos de autenticación; `reload` lo vuelve a pedir. Si el motor lo cambia, se pone al día solo. */
export function useProviderCatalog(client: OpencodeClient | null): {
  catalog: ProviderCatalog | null
  loading: boolean
  error: string | null
  reload: () => Promise<void>
} {
  const [catalog, setCatalog] = useState<ProviderCatalog | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const generation = useRef(0)
  /** Petición más antigua cuya respuesta aún vale: la suben una recarga al empezar, una respuesta válida y el cambio de cliente. */
  const oldest = useRef(0)

  // `quiet`: sin mostrar una carga y, si falla, sin tocar nada (una carga anterior en curso aún puede mostrarse).
  const request = useCallback(
    async (quiet: boolean) => {
      if (!client) return
      const mine = ++generation.current
      if (!quiet) {
        oldest.current = mine
        setLoading(true)
        setError(null)
      }
      try {
        const [list, auth] = await Promise.all([client.provider.list(), client.provider.auth()])
        if (list.error || !list.data) throw new Error(errorMessage(list.error))
        if (mine < oldest.current) return
        oldest.current = mine
        setError(null)
        setLoading(false)
        setCatalog({ all: list.data.all, connected: list.data.connected, auth: auth.data ?? {} })
      } catch (err) {
        if (quiet || mine < oldest.current) return
        setError(errorMessage(err))
        setLoading(false)
      }
    },
    [client]
  )
  const reload = useCallback(() => request(false), [request])

  useEffect(() => {
    void reload()
    const gen = generation
    const old = oldest
    return () => {
      old.current = ++gen.current
    }
  }, [reload])

  useEffect(() => {
    if (!client) return
    let settle: number | undefined
    const off = onCatalogChange(() => {
      window.clearTimeout(settle)
      settle = window.setTimeout(() => void request(true), CATALOG_SETTLE_MS)
    })
    return () => {
      window.clearTimeout(settle)
      off()
    }
  }, [client, request])

  return { catalog, loading, error, reload }
}

/** Proveedores no conectados (salvo `exclude`), ordenados por nombre. */
export function unconnectedProviders(catalog: ProviderCatalog, exclude: string[] = []): Provider[] {
  return catalog.all
    .filter((p) => !catalog.connected.includes(p.id) && !exclude.includes(p.id))
    .sort((a, b) => providerLabel(a.id, a.name).localeCompare(providerLabel(b.id, b.name), localeTag()))
}

/** Nombre visible de un proveedor según el catálogo (o su id si no está). */
export function providerName(catalog: Pick<ProviderCatalog, 'all'>, id: string): string {
  return providerLabel(id, catalog.all.find((p) => p.id === id)?.name)
}

export interface AuthOptions {
  /** ¿Admite API key? (también si el servidor no declara métodos). */
  api: boolean
  /** Métodos OAuth utilizables (índice en la lista original); se descartan los que piden datos previos (`prompts`). */
  oauth: { index: number; label: string }[]
}

export function authOptions(methods: ProviderAuthMethod[] | undefined): AuthOptions {
  const list = methods ?? []
  const oauth: AuthOptions['oauth'] = []
  list.forEach((m, index) => {
    if (m.type === 'oauth' && !m.prompts?.length) oauth.push({ index, label: m.label })
  })
  return { api: list.length === 0 || list.some((m) => m.type === 'api'), oauth }
}

/**
 * Guarda una API key en OpenCode (`auth.set`) y recarga los proveedores del servidor
 * (las respuestas en curso se interrumpen). Lanza si el servidor rechaza la clave.
 */
export async function saveProviderKey(client: OpencodeClient, providerID: string, key: string): Promise<void> {
  const r = await client.auth.set({ providerID, auth: { type: 'api', key } })
  if (r.error) throw new Error(errorMessage(r.error))
  await client.global.dispose()
}

/**
 * ¿Tiene una credencial guardada que el usuario puede quitar? El catálogo marca `source: 'api'` para las claves y `custom` para el
 * inicio de sesión por plugin (p. ej. ChatGPT); el proveedor gratuito preinstalado también es `custom` pero no tiene credencial.
 * `env` y `config` vienen del entorno o de la configuración, no de `auth.json`. No se lee `auth.json`: se decide con el catálogo.
 */
export function canDisconnect(p: Pick<Provider, 'id' | 'source'>): boolean {
  return p.source === 'api' || (p.source === 'custom' && p.id !== FREE_PROVIDER_ID)
}

/**
 * Acciones para conectar un proveedor (API key u OAuth). `busy` cubre las acciones cortas (guardar una clave, iniciar el login);
 * `oauthPending` cubre la espera del login en el navegador (hasta 5 min) y NO bloquea guardar la clave de otro proveedor.
 * Al conectar, se refresca el catálogo sin cambiar elecciones de modelo. Todas las acciones relanzan el error.
 */
export function useProviderConnect(
  client: OpencodeClient | null,
  onChanged: () => Promise<void>
): {
  busy: boolean
  oauthPending: boolean
  error: string | null
  setKey: (providerID: string, key: string) => Promise<void>
  oauthStart: (providerID: string, method: number) => Promise<ProviderAuthAuthorization>
  oauthFinish: (providerID: string, method: number, code?: string) => Promise<void>
  /** Libera la interfaz de un login pendiente. El motor no ofrece cancelar `oauth.callback`: su espera termina sola (5 min). */
  cancelOauth: () => void
} {
  const [busy, setBusy] = useState(false)
  const [oauthPending, setOauthPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** Cada login pendiente tiene su número: cancelar lo invalida (su resultado tardío ya no toca el estado de la interfaz). */
  const pendingGen = useRef(0)

  const run = useCallback(
    async <T>(fn: (c: OpencodeClient) => Promise<T>): Promise<T> => {
      if (!client) throw new Error(t('models.connect.notReady'))
      setBusy(true)
      setError(null)
      try {
        return await fn(client)
      } catch (err) {
        setError(errorMessage(err))
        throw err
      } finally {
        setBusy(false)
      }
    },
    [client]
  )

  const setKey = useCallback(
    (providerID: string, key: string) =>
      run(async (c) => {
        await saveProviderKey(c, providerID, key)
        // Solo claves ya guardadas: main lee la clave de su almacén (no viaja por el IPC) y avisa si no sirve.
        startKeyTest(providerID)
        await onChanged()
      }),
    [run, onChanged]
  )

  const oauthStart = useCallback(
    (providerID: string, method: number) =>
      run(async (c) => {
        const r = await c.provider.oauth.authorize({ providerID, method })
        if (r.error || !r.data) throw new Error(errorMessage(r.error))
        return r.data
      }),
    [run]
  )

  const oauthFinish = useCallback(
    async (providerID: string, method: number, code?: string): Promise<void> => {
      if (!client) throw new Error(t('models.connect.notReady'))
      const mine = ++pendingGen.current
      setOauthPending(true)
      setError(null)
      try {
        const r = await client.provider.oauth.callback({ providerID, method, code })
        if (r.error) throw new Error(errorMessage(r.error))
        await client.global.dispose()
        await onChanged()
      } catch (err) {
        if (mine === pendingGen.current) setError(errorMessage(err))
        throw err
      } finally {
        if (mine === pendingGen.current) setOauthPending(false)
      }
    },
    [client, onChanged]
  )

  const cancelOauth = useCallback(() => {
    pendingGen.current++
    setOauthPending(false)
  }, [])

  return { busy, oauthPending, error, setKey, oauthStart, oauthFinish, cancelOauth }
}
