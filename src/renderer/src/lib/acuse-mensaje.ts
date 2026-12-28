import type { OpencodeClient } from './opencode'

interface Destino {
  client: OpencodeClient
  directory: string
  sessionID: string
  messageID?: string
  /** La conexión y el envío siguen vigentes y no hubo otra parada. */
  vigente: () => boolean
  /** Conservar la sesión nueva si se perdió el acuse y no se pudo verificar la entrega. */
  incierto?: () => void
}

interface Respuesta {
  data?: unknown
  error?: unknown
  response?: Response
}

const PLAZO_MS = 1500

/** Solo el mensaje original guardado por el motor acredita el envío. Un reposo o un turno ocupado pueden ser de otro pedido. */
async function guardado({ client, directory, sessionID, messageID, vigente }: Destino): Promise<boolean> {
  if (!messageID || !sessionID || !directory || !vigente()) return false
  const control = new AbortController()
  let reloj: ReturnType<typeof setTimeout> | undefined
  try {
    // Limitar también la espera si el transporte no respeta AbortSignal.
    const limite = new Promise<null>((resolve) => {
      reloj = setTimeout(() => {
        resolve(null)
        control.abort()
      }, PLAZO_MS)
    })
    const lectura = client.session.message({ directory, sessionID, messageID }, { signal: control.signal })
    const res = await Promise.race([lectura, limite])
    if (!res?.data || res.error != null || res.response?.ok === false) return false
    const { info, parts } = res.data
    if (info.role !== 'user' || info.id !== messageID || info.sessionID !== sessionID) return false
    // El motor guarda también el pedido que la persona detuvo mientras se preparaba.
    return !parts?.some((p) => p.type === 'text' && p.metadata?.lazunox_detenido) && vigente()
  } finally {
    clearTimeout(reloj)
  }
}

/** Ante un fallo de transporte de promptAsync, comprueba una vez el historial sin repetir el envío.
 * Devuelve el resultado original salvo cuando recupera el acuse, con la misma data vacía que el SDK para 204. */
export async function acuseMensaje(envio: Promise<Respuesta>, destino: Destino): Promise<Respuesta> {
  let fallo: { respuesta: Respuesta } | { causa: unknown }
  try {
    const respuesta = await envio
    if (respuesta.error == null || respuesta.response) return respuesta
    fallo = { respuesta }
  } catch (causa) {
    if (causa instanceof Response || (causa && typeof causa === 'object' && 'response' in causa && causa.response)) throw causa
    fallo = { causa }
  }
  if (await guardado(destino).catch(() => false)) return { data: {} }
  destino.incierto?.()
  if ('causa' in fallo) throw fallo.causa
  return fallo.respuesta
}
