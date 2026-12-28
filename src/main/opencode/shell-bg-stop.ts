/**
 * ¿La persona detuvo la conversación DESPUÉS de lanzar un trabajo de `bgshell`? (F8-B517)
 *
 * Detener es `session.abort` y llega por muchos caminos (botón, Esc, celular, comparar…), casi todos directos al motor sin pasar por
 * `main`. Por eso no se anota en cada botón: se deduce del HISTORIAL del motor, que es lo que queda siempre, también al reiniciar.
 * Funciones puras; `shell-bg-wake.ts` pide el historial y decide.
 *
 * Señales de una detención, por turno (un mensaje de usuario y las respuestas que le siguen):
 *  1. Una respuesta con `MessageAbortedError`. No cuenta si la abortó el vigilante de la app (lleva su marca).
 *  2. Un turno sin cierre: Detener entre dos pasos, o antes del primero, no deja error. Se reconoce porque la sesión está libre y el
 *     turno no terminó, o porque la persona escribió después de que quedara a medias.
 *
 * La regla es la de OpenCode v2.6.7 (`session/execution/restart.ts`, MIT): tras Detener la sesión sigue quieta y el aviso llega una sola vez,
 * con el siguiente pedido de la persona. Allí la guardan una bandeja y un timbre en la base del motor; el nuestro no los tiene.
 *
 * Todo trabajo lanzado antes del siguiente mensaje de usuario pertenece al turno detenido o a uno anterior.
 *
 * Desde F8-B518 esto solo decide con un motor que no registra las detenciones. Ese historial no siempre alcanza para saberlo: ante la duda
 * el aviso queda como nota. Con un motor que las registra por turno, decide él.
 */
export interface TurnMessage {
  role: 'user' | 'assistant'
  created: number
  completed: number | null
  finish: string | null
  /** `MessageAbortedError` sin la marca del vigilante. */
  aborted: boolean
  /** Otro error, o una herramienta que falló o se rechazó: el turno acabó por su cuenta. */
  failed: boolean
  /** Mensaje de usuario que no escribió la persona (partes sintéticas o aviso de `bgshell`). */
  automatic: boolean
  /** Avisos de `bgshell` que lleva (claves de `noticeKey`), si es uno de nuestros mensajes. */
  notices: string[]
  /** Aviso guardado sin abrir un turno: nadie lo contesta y no parte la conversación. */
  note: boolean
  /** Trabajos de `bgshell` que lanzó esta respuesta: su identificador dice a qué turno pertenecen, sin mirar la hora. */
  jobs?: string[]
}

export interface TurnHistory {
  /** En orden cronológico. */
  messages: TurnMessage[]
  /** El historial está entero (no se recortó por el principio). */
  complete: boolean
  busy: boolean
  /** Hay mensajes deshechos que aún se pueden recuperar: escribir en la sesión los borraría. */
  reverted: boolean
}

export interface StopPoint {
  /** Lo lanzado antes de este instante quedó detenido (`Infinity`: todo lo lanzado hasta ahora; `0`: no hubo detención). */
  before: number
  /** La única señal es que la sesión está libre y el último turno no cerró: con actividad reciente puede ser un turno que está empezando. */
  tentative: boolean
  /**
   * Lo lanzado antes de este instante quizá quedó detenido: la persona escribió justo cuando el turno estaba entre dos pasos, y el historial
   * es igual si detuvo y volvió a escribir enseguida («Enviar ahora») que si su mensaje se sumó al turno.
   */
  doubt?: number
}

/** Entre dos pasos el motor tarda milisegundos. Con más separación el turno estaba parado; con menos no se puede saber. */
const STEP_GAP_MS = 1000
/** Margen entre el reloj del proceso que lanza el trabajo y el instante que guarda el motor. */
const CLOCK_SLACK_MS = 250

const unfinished = (m: TurnMessage): boolean =>
  !m.aborted && !m.failed && (m.completed === null || m.finish === 'tool-calls' || m.finish === 'unknown')

export function stopPoint(h: TurnHistory): StopPoint {
  const all = h.messages.filter((m) => !m.note)
  let sure = 0
  let doubt = 0
  let tail = false
  all.forEach((m, i) => {
    if (m.role === 'assistant') {
      if (!m.aborted) return
      const at = m.completed ?? m.created
      sure = Math.max(sure, all.find((x) => x.role === 'user' && x.created > at)?.created ?? Infinity)
      return
    }
    let end = i + 1
    while (end < all.length && all[end]!.role === 'assistant') end++
    const last = end > i + 1 ? all[end - 1]! : null
    const next = all[end]
    if (last ? !unfinished(last) : m.automatic) return
    if (!next) {
      if (!h.busy) tail = true
      return
    }
    // Un mensaje automático, o uno de la persona con el turno todavía en marcha, se incorpora al turno: no prueba nada.
    if (next.automatic || last?.completed === null) return
    const running = all.some((x) => x.role === 'assistant' && x.created <= next.created && (x.completed ?? Infinity) >= m.created)
    if (!last && running) return
    if (next.created - (last?.completed ?? m.created) > STEP_GAP_MS) sure = Math.max(sure, next.created)
    else doubt = Math.max(doubt, next.created)
  })
  const stop = tail ? { before: Infinity, tentative: sure !== Infinity } : { before: sure, tentative: false }
  return doubt > stop.before ? { ...stop, doubt } : stop
}

/** Cuándo se lanzó, según el motor si el trabajo aparece en el historial (así no importa que el reloj cambie), o según el aviso. */
export const launchTime = (h: TurnHistory, job: string, startedAt: number): number =>
  h.messages.find((m) => m.jobs?.includes(job))?.created ?? startedAt

/** ¿El historial llega hasta el lanzamiento? Si no, que no se vea una detención no prueba que no la hubiera. */
export const reaches = (h: TurnHistory, launchedAt: number): boolean => h.complete || (h.messages[0]?.created ?? Infinity) <= launchedAt

/** ¿Escribió la persona después de ese instante? */
export const wroteAfter = (h: TurnHistory, at: number): boolean =>
  h.messages.some((m) => m.role === 'user' && !m.automatic && !m.note && m.created > at)

/**
 * ¿El turno que lanzó el trabajo ya no existe? «Reintentar» y «Editar» borran los mensajes del turno, y con ellos la señal de que se
 * detuvo. Solo afirma algo si el historial llega hasta entonces.
 */
export function launchTurnGone(h: TurnHistory, startedAt: number): boolean {
  const first = h.messages[0]
  if (!h.complete && (!first || first.created > startedAt)) return false
  return !h.messages.some(
    (m) =>
      m.role === 'assistant' &&
      m.created <= startedAt + CLOCK_SLACK_MS &&
      (m.completed === null || m.completed + CLOCK_SLACK_MS >= startedAt)
  )
}

/** Último instante con actividad guardada en la sesión. */
export const lastActivity = (h: TurnHistory): number => h.messages.reduce((t, m) => Math.max(t, m.created, m.completed ?? 0), 0)
