import { create } from 'zustand'
import type { OpencodeConnection, ServerStatus } from '@shared/types'
import { api, call } from '../lib/api'
import { compartirAcuses } from '../lib/reintento-vigente'
import { createClient, errorMessage, startEventStream, type OcEvent, type OpencodeClient } from '../lib/opencode'

type EventListener = (event: OcEvent, directory: string) => void

interface ServerState {
  status: ServerStatus
  connection: OpencodeConnection | null
  client: OpencodeClient | null
  /** true mientras el stream SSE global está conectado. */
  streaming: boolean
  error: string | null
  init: () => () => void
  restart: () => Promise<void>
}

const listeners = new Set<EventListener>()

/** Suscribe a todos los eventos de OpenCode (cualquier directorio). */
export function onOpencodeEvent(listener: EventListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Llamados cada vez que el stream (re)conecta: útil para resincronizar estado. */
const reconnectListeners = new Set<() => void>()
export function onStreamReconnect(listener: () => void): () => void {
  reconnectListeners.add(listener)
  return () => reconnectListeners.delete(listener)
}

export const useServer = create<ServerState>((set, get) => {
  let stopStream: (() => void) | null = null
  let dispose: (() => void) | null = null
  let request = 0

  const applyConnection = (conn: OpencodeConnection): void => {
    const { connection: prev, client: anterior } = get()
    const mismoPerfil = prev && prev.chatDirectory === conn.chatDirectory && prev.username === conn.username
    if (stopStream && mismoPerfil && prev.baseUrl === conn.baseUrl && prev.authorization === conn.authorization && anterior) return
    stopStream?.()
    const client = createClient(conn)
    if (mismoPerfil && anterior) compartirAcuses(anterior, client)
    stopStream = startEventStream(
      client,
      (event, directory) => {
        for (const l of listeners) l(event, directory)
      },
      {
        connection: conn,
        onOpen: () => {
          set({ streaming: true })
          for (const l of reconnectListeners) l()
        },
        onError: () => set({ streaming: false })
      }
    )
    set({ connection: conn, client, error: null, streaming: false })
  }

  // El aviso de conexión del motor puede llegar antes que la respuesta IPC del arranque o reinicio.
  const requestConnection = async (channel: 'opencode:connection' | 'opencode:restart'): Promise<void> => {
    const id = ++request
    try {
      const conn = await call(channel)
      if (id === request) applyConnection(conn)
    } catch (err) {
      if (id === request) set({ error: errorMessage(err) })
    }
  }

  return {
    status: { state: 'starting', restarts: 0 },
    connection: null,
    client: null,
    streaming: false,
    error: null,

    init: () => {
      dispose?.()
      let awaitingStatus = true
      const offStatus = api.on('opencode:status', (status) => {
        awaitingStatus = false
        set({ status })
        if (status.state !== 'ready') set({ streaming: false })
      })
      const offConn = api.on('opencode:connection', (conn) => {
        request++
        applyConnection(conn)
      })
      void api.invoke('opencode:status').then((r) => {
        if (awaitingStatus && r.ok) set({ status: r.data })
      })
      void requestConnection('opencode:connection')
      const close = (): void => {
        if (dispose !== close) return
        dispose = null
        awaitingStatus = false
        request++
        offStatus()
        offConn()
        stopStream?.()
        stopStream = null
        set({ streaming: false })
      }
      dispose = close
      return close
    },

    restart: async () => {
      set({ error: null })
      await requestConnection('opencode:restart')
    }
  }
})
