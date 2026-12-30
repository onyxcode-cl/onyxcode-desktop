import type { Message } from '@opencode-ai/sdk/v2/client'
import { errorMessage } from '../opencode'

// El borrador pendiente no es el pedido que aparece al final del historial.
// Mantener el error de origen para su redacción y para las acciones de conexión.
export class ErrorDeEnvio extends Error {
  constructor(causa: unknown) {
    super(errorMessage(causa), { cause: causa })
  }

  // El estado se diagnostica por mensaje, sin serializar datos de la respuesta ni la pila.
  toJSON(): string {
    return this.message
  }

  static desde(error: unknown): ErrorDeEnvio {
    return error instanceof ErrorDeEnvio ? error : new ErrorDeEnvio(error)
  }
}

/**
 * ¿El último mensaje del asistente ya lleva un error (que no sea un aborto)? El motor emite además `session.error`
 * con el mismo fallo: en ese caso el aviso de sesión sería un duplicado y no se muestra.
 */
export function lastAssistantFailed(entries: readonly { info: Message }[]): boolean {
  const last = entries[entries.length - 1]
  return !!last && last.info.role === 'assistant' && !!last.info.error && last.info.error.name !== 'MessageAbortedError'
}

/** ¿El error de la sesión es el que ya enseña la última respuesta? Uno distinto (un envío rechazado después) sí se muestra. */
export function errorAlreadyShown(entries: readonly { info: Message }[], error: unknown): boolean {
  if (error instanceof ErrorDeEnvio) return false
  const last = entries[entries.length - 1]?.info
  return lastAssistantFailed(entries) && last?.role === 'assistant' && errorMessage(error) === errorMessage(last.error)
}
