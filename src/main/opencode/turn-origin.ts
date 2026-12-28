/**
 * Qué mensajes son envíos explícitos de la persona posteriores a la última parada (F8-B546).
 *
 * Cada ventana recuerda por su cuenta lo que detuvo. Para no rechazar los permisos de un turno que la persona inició desde otra
 * superficie (Mac, celular, Telegram), necesita una prueba y no un indicio: el id del mensaje lo crea main al enviar, el motor lo
 * conserva y la respuesta que pide el permiso lo señala como `parentID`. Una parada retira todo lo anterior de esa conversación.
 * Esto no concede permisos: solo evita el rechazo automático, y la solicitud sigue el camino normal. Vive en memoria: tras reiniciar
 * no hay prueba y se rechaza como antes. Los envíos automáticos (cola, recordatorios, rutinas, avisos) no piden id.
 */
import { randomBytes } from 'node:crypto'

const MAX_SESSIONS = 512
const MAX_TURNS = 64
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

let lastTime = 0
let counter = 0
/** Mismo formato y orden que `Identifier.ascending('message')` del motor: hora y contador en hexadecimal, y 14 caracteres al azar. */
function messageID(): string {
  const now = Date.now()
  counter = now === lastTime ? counter + 1 : 1
  lastTime = now
  const time = BigInt.asUintN(48, BigInt(now) * 0x1000n + BigInt(counter))
  const tail = Array.from(randomBytes(14), (b) => ALPHABET[b % ALPHABET.length]).join('')
  return `msg_${time.toString(16).padStart(12, '0')}${tail}`
}

export class TurnOrigins {
  private readonly turns = new Map<string, Set<string>>()
  /** Conversaciones que enviaron con Control total: toda parada del control las alcanza. */
  private readonly fullAccess = new Set<string>()

  /** Justo antes de un envío explícito. El id viaja como `messageID` del mensaje. */
  start(sessionID: string, fullAccess = false): string {
    const id = messageID()
    if (fullAccess) this.fullAccess.add(sessionID)
    const mine = this.turns.get(sessionID) ?? new Set<string>()
    mine.add(id)
    if (mine.size > MAX_TURNS) mine.delete(mine.values().next().value!)
    this.turns.delete(sessionID)
    this.turns.set(sessionID, mine)
    if (this.turns.size > MAX_SESSIONS) this.stop(this.turns.keys().next().value!)
    return id
  }

  /** Detener: también retira el envío que aún va de camino al motor. */
  stop(sessionID: string): void {
    this.turns.delete(sessionID)
    this.fullAccess.delete(sessionID)
  }

  /**
   * Detener una tarea aislada que usaba el control del equipo: retira lo suyo y todo lo de Control total, sin esperar a saber qué estaba
   * en marcha. Las demás conversaciones siguen trabajando y conservan su prueba.
   */
  stopControl(sessionIDs: readonly string[]): void {
    for (const id of [...sessionIDs, ...this.fullAccess]) this.stop(id)
  }

  /** Parada global. */
  stopAll(): void {
    this.turns.clear()
    this.fullAccess.clear()
  }

  has(sessionID: string, id: string): boolean {
    return this.turns.get(sessionID)?.has(id) === true
  }
}

export const turnOrigins = new TurnOrigins()
