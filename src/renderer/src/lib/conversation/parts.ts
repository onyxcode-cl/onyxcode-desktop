import type { Todo, ToolPart } from '@opencode-ai/sdk/v2/client'
import type { MessageEntry } from '../session-reducer'

/**
 * Lista de tareas (`todowrite`) a partir de un valor arbitrario: descarta lo que no sea un objeto
 * con `content` de tipo string. `null` si no es un arreglo (quien la quiera vacía usa `?? []`).
 */
export function parseTodos(v: unknown): Todo[] | null {
  if (!Array.isArray(v)) return null
  return v.filter((t): t is Todo => !!t && typeof t === 'object' && typeof (t as Todo).content === 'string')
}

/** El motor puede devolver tareas reabiertas, bloqueadas o una lista vacía. El input solo sirve para el historial antiguo. */
export function todoResult(state: ToolPart['state']): Todo[] | null {
  if (state.status !== 'completed' || state.metadata?.running || state.metadata?.interrupted) return null
  const result = state.metadata?.todos
  const list = result === undefined ? state.input?.todos : result
  if (!Array.isArray(list)) return null
  const failed = state.metadata?.verificacionesFallidas
  if (!Array.isArray(failed) || !failed.length) return parseTodos(list)
  // Índices originales, antes de filtrar elementos inválidos de un historial antiguo.
  const indices = new Set(failed)
  return parseTodos(list.map((t, i) => (indices.has(i) && t?.status === 'completed' ? { ...t, status: 'pending' } : t)))
}

/** La continuación automática y la copia del mensaje tras compactar siguen dentro del mismo pedido. */
export function planTurnStart(entries: readonly MessageEntry[]): number {
  const start = entries.findLastIndex(({ info, parts }) => {
    if (info.role !== 'user') return false
    return !parts.some(
      (p) =>
        (p.type === 'compaction' && p.auto) ||
        (p.type === 'text' &&
          p.synthetic &&
          (p.metadata?.compaction_continue === true || typeof p.metadata?.lazunox_compactacion === 'string'))
    )
  })
  // Si el historial cargado empieza en la continuación, al menos se puede reconocer su propio ID.
  return start >= 0 ? start : entries.findLastIndex((m) => m.info.role === 'user')
}

/** Las versiones antiguas y las operaciones de sesión no llevan turno. Nunca reasignar un turno explícito. */
export function matchesTodoTurn(properties: object, entries: readonly MessageEntry[] = []): boolean {
  if (!('turno' in properties)) return true
  if (typeof properties.turno !== 'string' || !properties.turno.trim()) return false
  const start = planTurnStart(entries)
  if (start < 0) return false
  for (let i = entries.length - 1; i >= start; i--) {
    const { info } = entries[i]!
    if (info.role === 'user' && info.id === properties.turno) return true
  }
  return false
}
