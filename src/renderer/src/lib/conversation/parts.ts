import type { Todo, ToolPart } from '@opencode-ai/sdk/v2/client'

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
