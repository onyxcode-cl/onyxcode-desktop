/**
 * Cliente de Lazunox Motor en el renderer.
 *
 * - `createClient(conn)`: cliente SDK v2 con el header Authorization del sidecar.
 * - `startEventStream(client, onEvent)`: un único stream SSE global (`/global/event`) que
 *   entrega eventos de TODOS los directorios/instancias; se reconecta solo.
 */
import { createOpencodeClient, type GlobalEvent, type OpencodeClient } from '@opencode-ai/sdk/v2/client'
import type { OpencodeConnection } from '@shared/types'
import { t } from '@shared/i18n'
import { isBareConfigError, isFolderNotTrusted } from '@shared/engine/errors'
import type { SummarizeConn } from '@shared/compaction'
import { latenciaEvento } from './latencia'
import { desconectarCompactaciones, eventoCompactacion, reconectarCompactaciones } from './compactacion'

export type { OpencodeClient }
/** Evento de OpenCode (payload de /global/event). */
export type OcEvent = GlobalEvent['payload']
export type OcEventHandler = (event: OcEvent, directory: string) => void

export function createClient(conn: OpencodeConnection): OpencodeClient {
  return createOpencodeClient({
    baseUrl: conn.baseUrl,
    headers: { Authorization: conn.authorization }
  })
}

/** Abre el stream global de eventos. Devuelve una función para cerrarlo. */
export function startEventStream(
  client: OpencodeClient,
  onEvent: OcEventHandler,
  hooks: { onOpen?: () => void; onError?: (err: unknown) => void; connection?: SummarizeConn } = {}
): () => void {
  let stopped = false
  let controller: AbortController | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let attempt = 0

  const connect = async (): Promise<void> => {
    controller = new AbortController()
    let failure: unknown
    try {
      // El SDK termina el iterador tanto al cerrar normalmente como después de onSseError.
      const { stream } = await client.global.event({
        signal: controller.signal,
        sseMaxRetryAttempts: 0,
        onSseError: (err: unknown) => {
          failure = err
        }
      })
      if (stopped) return
      let opened = false
      for await (const ev of stream) {
        if (stopped) return
        if (!ev || typeof ev !== 'object' || !('payload' in ev)) continue
        if (!opened) {
          opened = true
          attempt = 0
          if (hooks.connection) reconectarCompactaciones(hooks.connection)
          hooks.onOpen?.()
          if (stopped) return
        }
        if (hooks.connection) eventoCompactacion(hooks.connection, ev.directory, ev.payload)
        latenciaEvento(ev.payload)
        onEvent(ev.payload, ev.directory)
      }
    } catch (err) {
      failure = err
    } finally {
      // Cierra también la petición si el consumidor interrumpió el iterador.
      controller.abort()
    }
    if (stopped) return
    hooks.onError?.(failure ?? new Error('SSE stream closed'))
    if (stopped) return
    attempt++
    retry = setTimeout(() => void connect(), Math.min(500 * 2 ** attempt, 10_000))
  }
  void connect()

  return () => {
    stopped = true
    if (hooks.connection) desconectarCompactaciones(hooks.connection)
    clearTimeout(retry)
    controller?.abort()
  }
}

// En desarrollo el SDK puede estar precompilado antes de aplicar la transformación del paquete.
export function errorMessage(err: unknown): string {
  const message = sdkMessage(err)
  if (
    message === 'The engine returned HTML instead of an API response. Check the engine version.' ||
    (message.startsWith('Request is not supported by this version of ') && message.endsWith(' Server (Server responded with text/html)'))
  )
    return t('common.error.engineHtml')
  return message
}

/** Extrae un mensaje legible de los errores del SDK / sesión. */
function sdkMessage(err: unknown): string {
  if (!err) return t('common.error.unknown')
  // Motor con confianza obligatoria: una carpeta sin confianza no es un fallo, es un aviso en lenguaje simple.
  if (isFolderNotTrusted(err)) return t('common.error.folderNotTrusted')
  if (isBareConfigError(err)) return t('errors.config.message')
  if (typeof err === 'string') return err
  if (err instanceof Error) return err.message
  if (typeof err === 'object') {
    const o = err as { data?: { message?: unknown }; message?: unknown; name?: unknown }
    if (o.data && typeof o.data.message === 'string') return o.data.message
    if (typeof o.message === 'string') return o.message
    if (o.name === 'UnknownError') return t('common.error.unknown')
    if (typeof o.name === 'string') return o.name
  }
  try {
    return JSON.stringify(err) ?? String(err)
  } catch {
    return String(err)
  }
}
