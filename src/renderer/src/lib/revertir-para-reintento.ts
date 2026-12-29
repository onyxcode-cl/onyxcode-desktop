import type { Session } from '@opencode-ai/sdk/v2/client'
import { t } from '@shared/i18n'
import { errorMessage, type OpencodeClient } from './opencode'

interface Destino {
  client: OpencodeClient
  directory?: string
  sessionID: string
  messageID: string
  /** No continuar la cola si no se puede determinar qué quedó en el motor. */
  incierto?: () => void
  anterior?: Session['revert']
  restaurada: (session: Session) => void
}

// Restaurar un proyecto grande puede ser costoso. Limitar también los transportes que ignoran AbortSignal.
async function conPlazo<T>(ms: number, operacion: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const control = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const limite = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(t('code.client.emptyResponse')))
        control.abort()
      }, ms)
    })
    return await Promise.race([operacion(control.signal), limite])
  } finally {
    clearTimeout(timer)
  }
}

export function deshacerReintento(client: OpencodeClient, sessionID: string, directory?: string) {
  return conPlazo(60000, (signal) => client.session.unrevert({ sessionID, directory }, { signal }))
}

function recorteCompleto(session: Session | undefined, sessionID: string, messageID: string): session is Session {
  return session?.id === sessionID && session.revert?.messageID === messageID && session.revert.partID === undefined
}

/** Un fallo de transporte no aclara si el servidor llegó a recortar. Nunca repetir la escritura. */
export async function revertirParaReintento(destino: Destino): Promise<Session> {
  const { client, sessionID, directory, messageID } = destino
  let rechazo = false
  let session: Session | undefined
  try {
    const res = await conPlazo(60000, (signal) => client.session.revert({ sessionID, directory, messageID }, { signal }))
    rechazo = res.response?.ok === false && res.response.status >= 400 && res.response.status < 500
    if (res.error != null) throw new Error(errorMessage(res.error))
    if (res.response?.ok === false) throw new Error(t('code.client.emptyResponse'))
    session = res.data
  } catch (error) {
    if (!rechazo) {
      const recuperado = !destino.anterior && (await recuperarRecorte(destino).catch(() => false))
      if (!recuperado) destino.incierto?.()
    }
    throw error
  }
  // Si el mensaje desapareció, el motor puede devolver la sesión intacta. Una marca que aparezca
  // en una lectura posterior podría pertenecer a otra edición, incluso apuntando al mismo mensaje.
  if (!recorteCompleto(session, sessionID, messageID)) {
    destino.incierto?.()
    throw new Error(t('code.client.emptyResponse'))
  }
  return session
}

async function recuperarRecorte({ client, directory, sessionID, messageID, restaurada }: Destino): Promise<boolean> {
  // Consultar al cliente de origen y no deshacer otro punto de restauración ni un recorte parcial.
  const actual = await conPlazo(3000, (signal) => client.session.get({ sessionID, directory }, { signal }))
  if (actual.error != null || actual.response?.ok === false || !recorteCompleto(actual.data, sessionID, messageID)) return false
  const un = await deshacerReintento(client, sessionID, directory)
  if (un.error != null || un.response?.ok === false || un.data?.id !== sessionID || un.data.revert) return false
  restaurada(un.data)
  return true
}
