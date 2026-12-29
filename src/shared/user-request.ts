import { SHELL_BG_WAKE_HEAD, SHELL_BG_WAKE_KEY, shellBgWakeOf } from './shell-bg-wake-marker'
import { VIDEO_REMINDER_HEAD, VIDEO_REMINDER_KEY, videoReminderOf } from './video-intent'

type Part = {
  type?: unknown
  text?: unknown
  metadata?: unknown
  synthetic?: unknown
  sessionID?: string
  messageID?: string
  auto?: unknown
  manual_tail?: unknown
}
type Entry = { info: { id: string; role: string; sessionID: string; parentID?: string; error?: unknown }; parts: readonly Part[] }

/** Una compactación puede guardar una copia del texto original junto a esta marca. */
const FROM_COMPACTION = 'lazunox_compactacion'
const metadata = (p: Part) => p.metadata as Record<string, unknown> | null | undefined
const fromCompaction = (p: Part) => p.synthetic === true && !!metadata(p)?.[FROM_COMPACTION]

/** Un aviso enviado con promptAsync tiene su propio turno. Solo una nota de fondo marcada
 * como pasiva permite volver al pedido anterior. El encabezado solo también podría ser texto pegado. */
function retryBoundary(p: Part): boolean {
  if (p.type !== 'text') return false
  const meta = metadata(p)
  if (meta?.lazunox === SHELL_BG_WAKE_KEY) return meta.note !== true
  if (meta?.lazunox === VIDEO_REMINDER_KEY) return true
  return typeof p.text === 'string' && (p.text.startsWith(SHELL_BG_WAKE_HEAD) || p.text.startsWith(VIDEO_REMINDER_HEAD))
}

/** Las continuaciones del motor y los avisos de la aplicación también llevan el rol de usuario. */
export function isAutomaticUserMessage(parts: readonly Part[], isAttachment?: (text: string) => boolean): boolean {
  const internal = (p: Part) =>
    p.type === 'compaction' || (p.type === 'text' && p.synthetic === true && !(typeof p.text === 'string' && isAttachment?.(p.text)))
  return (parts.length > 0 && parts.every(internal)) || parts.some(fromCompaction) || !!shellBgWakeOf(parts) || !!videoReminderOf(parts)
}

/**
 * Destino de «Reintentar». Saltamos las continuaciones internas del mismo turno. Si el último pedido aún
 * está cargando o su modo no puede reenviarlo, no hay que ejecutar el anterior por accidente.
 * Los elementos elegidos en el navegador se guardan como texto sintético.
 */
export function lastRetryRequest<T extends Entry>(
  entries: readonly T[],
  sessionID: string,
  isAttachment?: (text: string) => boolean
): T | undefined {
  let original: string | undefined
  let overflowParent: string | undefined
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]
    if (entry.info.sessionID !== sessionID) return
    if (entry.info.role !== 'user') continue
    const { id } = entry.info
    const parts = entry.parts
    if (!parts.length || parts.some((p) => (p.sessionID && p.sessionID !== sessionID) || (p.messageID && p.messageID !== id))) return
    if (parts.some(retryBoundary)) return
    // «Compactar» inicia otro turno. Solo podemos volver al pedido que agotó el contexto
    // cuando el fallo inmediatamente anterior lo identifica de forma explícita.
    const summary = parts.find((p) => p.type === 'compaction')
    if (summary && (summary.auto === false || summary.manual_tail === true || (summary.auto !== true && !original))) {
      const prior = entries[i - 1]?.info
      if (prior?.role !== 'assistant' || prior.sessionID !== sessionID || !prior.parentID) return
      if ((prior.error as { name?: unknown } | undefined)?.name !== 'ContextOverflowError') return
      if (original && original !== prior.parentID) return
      overflowParent = prior.parentID
      original = prior.parentID
      continue
    }
    if (!isAutomaticUserMessage(parts, isAttachment)) return original === undefined || original === id ? entry : undefined
    // Si el motor vinculó la copia a un pedido, un historial parcial no puede sustituirlo por otro.
    const copy = parts.find(fromCompaction)
    const source = copy && metadata(copy)?.lazunox_pedido_original
    if (typeof source === 'string') {
      // El fallo puede apuntar a la copia automática, no a su raíz. Solo esa copia
      // concreta puede resolver el vínculo. Dos orígenes incompatibles siguen bloqueados.
      if (original && original !== source && !(original === id && overflowParent === id)) return
      original = source
      overflowParent = undefined
    }
  }
  return undefined
}
