/**
 * Kill-switch, parte "abortar": desde el PROCESO PRINCIPAL (no depende de qué vista muestre el
 * renderer ni de que la ventana exista) aborta toda sesión en curso de cada servidor de acceso
 * total. `session.abort` de OpenCode cancela el bucle del agente y mata el árbol de procesos de
 * la herramienta bash en curso (verificado con OpenCode 1.18.32: un `sleep 60`, también con
 * `nohup … &`, muere ~120 ms después del abort).
 *
 * Si un servidor no responde (colgado), se detiene el servidor entero (`onUnresponsive`).
 */
import { createOpencodeClient } from '@opencode-ai/sdk/v2/client'
import type { AbortReport } from './service'

export interface FullAccessServer {
  folder: string
  baseUrl: string
  authorization: string
  /** Solo el servidor nativo supervisado de Windows dispone de un cierre ligado a esta instancia. */
  stopJob?: () => Promise<void>
}

// Un motor con cierre pendiente ya no admite órdenes ni tiene una conexión que exponer al SDK.
export type FullAccessTarget = FullAccessServer | { retryStop: () => Promise<void> }

const REQUEST_TIMEOUT_MS = 4_000
// La parada de emergencia de un Job tiene un único plazo compartido por consulta y cancelaciones.
const WINDOWS_JOB_GRACE_MS = 1_000

const timedFetch: typeof fetch = (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })

/** El servidor aislado puede estar ejecutando otras tareas. Nunca se detiene el proceso compartido aunque falle este aborto. */
export async function abortIsolatedSession(
  server: { baseUrl: string; authorization: string; directory: string },
  sessionID: string
): Promise<AbortReport> {
  try {
    const client = createOpencodeClient({
      baseUrl: server.baseUrl,
      headers: { Authorization: server.authorization },
      fetch: timedFetch
    })
    const result = await client.session.abort({ sessionID, directory: server.directory })
    if (!result.error && result.data === true) return { aborted: 1, failed: 0 }
  } catch {
    // El informe contabiliza el fallo sin exponer rutas, datos de la sesión o del transporte.
  }
  return { aborted: 0, failed: 1 }
}

/** Cada fallo de Control total pide la parada de su servidor sin esperar a los demás abortos. */
async function abortServer(
  srv: FullAccessServer,
  onReached: (sessionIDs: string[]) => void,
  stopServer: () => Promise<void>
): Promise<number> {
  const deadline = srv.stopJob ? AbortSignal.timeout(WINDOWS_JOB_GRACE_MS) : undefined
  const client = createOpencodeClient({
    baseUrl: srv.baseUrl,
    headers: { Authorization: srv.authorization },
    fetch: deadline ? (input, init) => fetch(input, { ...init, signal: deadline }) : timedFetch
  })
  const st = await client.session.status({ directory: srv.folder })
  if (st.error || !st.data || typeof st.data !== 'object' || Array.isArray(st.data)) throw new Error('session.status')
  const busy = Object.entries(st.data)
    .filter(([, s]) => s && s.type !== 'idle')
    .map(([id]) => id)
  onReached(busy)
  const confirmed = await Promise.all(
    busy.map(async (sessionID) => {
      try {
        const r = await client.session.abort({ sessionID, directory: srv.folder })
        if (!r.error && r.data === true) return true
      } catch {
        // Una excepción del transporte también deja la cancelación sin confirmar.
      }
      await stopServer()
      return false
    })
  )
  return confirmed.filter(Boolean).length
}

export async function abortFullAccessSessions(
  servers: FullAccessTarget[],
  onUnresponsive: (srv: FullAccessServer) => Promise<void>,
  /** Sesiones en curso de cada servidor, justo antes de abortarlas. */
  onReached: (sessionIDs: string[]) => void = () => undefined
): Promise<AbortReport> {
  const report: AbortReport = { aborted: 0, failed: 0 }
  await Promise.all(
    servers.map(async (srv) => {
      if ('retryStop' in srv) {
        try {
          await srv.retryStop()
        } catch {
          report.failed++
          console.error('[computer] Sigue pendiente el cierre del supervisor de tareas.')
        }
        return
      }
      // Un fallo por servidor, aunque varias sesiones fallen mientras se está deteniendo.
      let stopping = false
      const stopServer = async (): Promise<void> => {
        if (stopping) return
        stopping = true
        report.failed++
        console.error('[computer] No se pudo confirmar la cancelación. Se solicita detener el servidor de Control total.')
        try {
          if (srv.stopJob) await srv.stopJob()
          else await onUnresponsive(srv)
        } catch {
          console.error('[computer] No se pudo confirmar la parada del servidor de Control total.')
        }
      }
      try {
        const confirmed = await abortServer(srv, onReached, stopServer)
        report.aborted += confirmed
      } catch {
        await stopServer()
      }
    })
  )
  return report
}
