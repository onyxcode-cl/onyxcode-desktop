/**
 * Pasos de herramienta que fallaron pero se CORRIGIERON: la IA volvió a llamar a la misma herramienta y esa llamada terminó bien
 * (p. ej. `video_cuadros` rechazada por argumentos «Usa de 1 a 12 cambios.» y luego aceptada). Para la persona eso no es «el video
 * falló»: el trabajo salió. Se pintan con un tono bajo (sin icono rojo ni franja de atención) pero SIGUEN en la lista de pasos, con
 * su mensaje; solo cambia el énfasis. Presentación pura: no oculta nada ni toca permisos.
 *
 * Reglas (conservadoras, para no esconder un fallo real):
 *  - Solo herramientas «otras» (las propias de la app: video, documentos, conectores…) y de lectura/búsqueda/web. Nunca `bash` ni
 *    ediciones: un comando o una edición que falló puede haber dejado un efecto, y el siguiente éxito no lo repara.
 *  - Hace falta una llamada POSTERIOR de la misma herramienta con estado `completed` (la última llamada de esa herramienta manda: si
 *    la última también falló, ninguna se considera corregida).
 *  - Un rechazo de la persona (permiso negado) no es un fallo de la herramienta y no entra aquí.
 */
import { toolKind } from '@shared/conversation-work'
import { isRejectedText } from '../plan-gate'

interface StepLike {
  id: string
  type: string
  tool?: string
  state?: { status?: string; error?: string }
}

const RECOVERABLE_KINDS = new Set(['other', 'read', 'search', 'web'])

/** Ids de las partes `tool` con error que una llamada posterior de la misma herramienta corrigió. */
export function recoveredToolErrorIds(parts: ReadonlyArray<StepLike>): Set<string> {
  const out = new Set<string>()
  // Recorrido de atrás hacia delante: `done` = herramientas cuya llamada MÁS RECIENTE (hasta aquí) terminó bien.
  const lastStatus = new Map<string, string | undefined>()
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]
    if (p.type !== 'tool' || !p.tool) continue
    const status = p.state?.status
    if (status === 'error' && lastStatus.get(p.tool) === 'completed') {
      if (RECOVERABLE_KINDS.has(toolKind(p.tool)) && !isRejectedText(p.state?.error)) out.add(p.id)
    }
    // Una llamada en curso/pendiente posterior no corrige nada todavía; una fallida tampoco.
    if (!lastStatus.has(p.tool) || status === 'completed') lastStatus.set(p.tool, status)
  }
  return out
}

/** `attention` sin los pasos corregidos (los permisos pendientes se conservan siempre). */
export function withoutRecovered<P extends { id: string; state?: { status?: string } }>(
  attention: readonly P[],
  recovered: ReadonlySet<string>
): P[] {
  return attention.filter((p) => !(p.state?.status === 'error' && recovered.has(p.id)))
}
