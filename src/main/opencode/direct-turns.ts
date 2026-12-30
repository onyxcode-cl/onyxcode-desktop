import type { WebRequest } from 'electron'

export type DirectRequests = Pick<WebRequest, 'onSendHeaders' | 'onCompleted' | 'onErrorOccurred' | 'onBeforeRedirect'>

const actions = ['prompt_async', 'message', 'command', 'shell', 'summarize', 'init']
const filter = { urls: actions.map((action) => `http://127.0.0.1/session/*/${action}*`) }
const turnUrl = new RegExp(`^(http://127\\.0\\.0\\.1:[0-9]+)/session/[^/?#]+/(?:${actions.join('|')})(?:[?#]|$)`)

/**
 * El SDK envía los turnos desde la sesión del renderer directamente al motor.
 * Solo observamos los eventos de salida y fin. No leemos mensajes ni cabeceras,
 * ni bloqueamos peticiones. Electron admite un solo listener por evento y sesión.
 */
export function observeDirectTurns(requests: DirectRequests) {
  const pending = new Map<number, string>()
  // El controlador sondea un motor a la vez. No retenemos un historial de sesiones o puertos.
  let probe: { baseUrl: string; valid: boolean } | undefined
  requests.onSendHeaders(filter, ({ id, method, url }) => {
    if (method !== 'POST') return
    const origin = turnUrl.exec(url)?.[1]
    if (!origin) return
    pending.set(id, origin)
    // Aunque el POST termine antes de leer el último estado, el turno puede seguir activo.
    if (probe?.baseUrl === origin) probe.valid = false
  })
  const finish = ({ id }: { id: number }): void => {
    pending.delete(id)
  }
  requests.onCompleted(filter, finish)
  requests.onErrorOccurred(filter, finish)
  requests.onBeforeRedirect(filter, finish)

  return {
    probe(baseUrl: string): () => boolean {
      const current = { baseUrl, valid: ![...pending.values()].includes(baseUrl) }
      probe = current
      return () => probe === current && current.valid
    },
    dispose(): void {
      probe = undefined
      pending.clear()
      requests.onSendHeaders(null)
      requests.onCompleted(null)
      requests.onErrorOccurred(null)
      requests.onBeforeRedirect(null)
    }
  }
}
