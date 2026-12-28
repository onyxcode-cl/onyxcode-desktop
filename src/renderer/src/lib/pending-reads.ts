/** Ordena lecturas concurrentes de un mismo tipo de tarjeta, separadas por ámbito.
 * Cada solicitud recuerda solo los identificadores modificados durante la espera.
 * Un evento de cierre cuenta aunque la tarjeta aún no exista en pantalla.
 */
export function pendingReads() {
  const active = new Set<{ scope: string; changes: Set<string> }>()
  return {
    reset(scope?: string) {
      if (scope === undefined) active.clear()
      else for (const prior of active) if (prior.scope === scope) active.delete(prior)
    },
    changed(id: string, scope?: string) {
      for (const read of active) if (scope === undefined || scope === read.scope) read.changes.add(id)
    },
    start(scope = '') {
      const read = { scope, changes: new Set<string>() }
      active.add(read)
      return (valid: boolean): ReadonlySet<string> | undefined => {
        if (!valid) {
          active.delete(read)
          return
        }
        if (!active.has(read)) return
        // Solo un éxito retira las lecturas anteriores del mismo ámbito.
        for (const prior of active) {
          if (prior.scope === scope) active.delete(prior)
          if (prior === read) break
        }
        return read.changes
      }
    }
  }
}

/** Una lectura fallida o incompleta nunca confirma que no queden preguntas. */
export function pendingQuestionList<T>(response: { data?: T[]; error?: unknown } | null | undefined): T[] | undefined {
  const list = response?.data
  if (response?.error != null || !Array.isArray(list)) return undefined
  for (const item of list) {
    if (!item || typeof item !== 'object') return undefined
    const q = item as { id?: unknown; sessionID?: unknown; questions?: unknown }
    if (typeof q.id !== 'string' || !q.id || typeof q.sessionID !== 'string' || !q.sessionID || !Array.isArray(q.questions))
      return undefined
  }
  return list
}

/**
 * Plazo por consulta de recuperación del SDK. Si el transporte ignora la cancelación,
 * la recarga todavía puede incorporar las otras listas y conservar la que faltó.
 * Una respuesta tardía no se aplica. No usar para escrituras ni para la generación.
 */
export async function readPending<T>(request: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const limit = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        resolve(null)
        controller.abort()
      }, 15_000)
    })
    return await Promise.race([request(controller.signal), limit])
  } finally {
    clearTimeout(timer)
  }
}
