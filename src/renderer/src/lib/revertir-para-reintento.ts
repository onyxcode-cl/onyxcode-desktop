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

/** Un fallo de transporte no aclara si el servidor llegó a recortar. Nunca repetir la escritura. */
export async function revertirParaReintento(destino: Destino): Promise<Session> {
  const { client, sessionID, directory, messageID } = destino
  let rechazo = false
  try {
    const res = await conPlazo(60000, (signal) => client.session.revert({ sessionID, directory, messageID }, { signal }))
    rechazo = res.response?.ok === false && res.response.status >= 400 && res.response.status < 500
    if (res.error != null) throw new Error(errorMessage(res.error))
    if (res.response?.ok === false || res.data?.id !== sessionID || (res.data.revert && res.data.revert.messageID !== messageID)) {
      throw new Error(t('code.client.emptyResponse'))
    }
    return res.data
  } catch (error) {
    if (!rechazo) {
      const recuperado = !destino.anterior && (await recuperarRecorte(destino).catch(() => false))
      if (!recuperado) destino.incierto?.()
    }
    throw error
  }
}

async function recuperarRecorte({ client, directory, sessionID, messageID, restaurada }: Destino): Promise<boolean> {
  // Consultar al cliente de origen y no deshacer otro punto de restauración ni un recorte parcial.
  const actual = await conPlazo(3000, (signal) => client.session.get({ sessionID, directory }, { signal }))
  if (actual.error != null || actual.response?.ok === false || actual.data?.id !== sessionID) return false
  const marca = actual.data.revert
  if (!marca || marca.messageID !== messageID || marca.partID) return false
  const un = await deshacerReintento(client, sessionID, directory)
  if (un.error != null || un.response?.ok === false || un.data?.id !== sessionID || un.data.revert) return false
  restaurada(un.data)
  return true
}
