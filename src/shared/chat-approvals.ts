import type { ApprovalMode } from './approval-mode'
import { MODE_MARK_PERMISSION, type PermissionRuleLike } from './permission-rules'

// No se copian las reglas de Code. Chat solo puede restringir herramientas de su propio agente.
// Un marcador inerte permite reconstruir la elección al reabrir sin modificar los metadatos del usuario.
const marker = '__lazunox_chat_approval__'
export const chatNetworkTools = ['websearch', 'webfetch', 'chat_fotos_imagenes_buscar', 'video_musica_buscar']
export function chatApprovalRules(mode: ApprovalMode): PermissionRuleLike[] {
  return [
    { permission: marker, pattern: mode, action: 'deny' },
    ...(mode === 'bypass' ? [] : chatNetworkTools.map((permission) => ({ permission, pattern: '*', action: 'ask' as const })))
  ]
}

/**
 * Modo guardado en la sesión, o `undefined` si sus reglas no son las de Chat. Tras el bloque solo se admiten prohibiciones ajenas:
 * aprietan sin cambiar el modo. Cualquier otra regla posterior podría abrir algo y deja la sesión sin reconocer.
 */
export function chatApprovalMode(rules: readonly PermissionRuleLike[] | undefined): ApprovalMode | undefined {
  const first = rules?.[0]
  if (first?.permission === MODE_MARK_PERMISSION && first.pattern === 'modo' && first.action === 'allow') rules = rules?.slice(1)
  const selected = rules?.[0]?.pattern
  if (!rules || (selected !== 'manual' && selected !== 'auto' && selected !== 'bypass')) return
  const expected = chatApprovalRules(selected)
  return expected.every((r, i) => {
    const own = rules[i]
    return r.permission === own?.permission && r.pattern === own.pattern && r.action === own.action
  }) && rules.slice(expected.length).every((r) => r.action === 'deny' && r.permission !== marker)
    ? selected
    : undefined
}

/** Lo que la interfaz muestra: con reglas que no reconocemos se pregunta; sin reglas, el modo con el que se enviará el próximo mensaje. */
export function shownChatApproval(rules: readonly PermissionRuleLike[] | undefined): ApprovalMode {
  return chatApprovalMode(rules) ?? (rules?.length ? 'manual' : 'auto')
}

/** Bloque para cambiar de modo sin perder las prohibiciones que otra parte puso en la sesión. Van al final porque gana la última regla. */
export function chatApprovalUpdate(mode: ApprovalMode, current: readonly PermissionRuleLike[] | undefined): PermissionRuleLike[] {
  const denied = (current ?? []).filter((r) => r.action === 'deny' && r.permission !== marker)
  return [...chatApprovalRules(mode), ...denied.map(({ permission, pattern, action }) => ({ permission, pattern, action }))]
}

interface ApprovalSession {
  id: string
  parentID?: string
  directory?: string
  metadata?: Record<string, unknown>
}

/**
 * Conversación raíz de una sesión, subiendo por `parentID` dentro de la misma carpeta. `missing` es el eslabón que aún no se conoce (puede
 * llegar después). Sin raíz ni `missing` la cadena no es de fiar. `depth`: 0 la conversación, 1 su ayudante, 2 o más un ayudante de este.
 */
export function approvalLineage(
  id: string,
  sessions: Record<string, ApprovalSession | undefined>,
  sameFolder: (a: string | undefined, b: string | undefined) => boolean
): { root?: string; missing?: string; depth: number } {
  let current = id
  let depth = 0
  for (; depth < 20; depth++) {
    const session = sessions[current]
    if (!session) return { missing: current, depth }
    if (depth && !sameFolder(session.directory, sessions[id]?.directory)) break
    if (!session.parentID) return { root: current, depth }
    current = session.parentID
  }
  return { depth }
}

/** `unknown`: no se sabe aún si es de una columna. Nadie contesta solo; queda a la vista en Chat. */
export type ApprovalOwner = 'chat' | 'compare' | 'unknown'

interface CompareColumnRef {
  sessionID: string | null
  adopted: boolean
  discarded: boolean
}

export interface CompareKnowledge {
  manifests: Record<string, { columns: readonly CompareColumnRef[] }>
  loaded: boolean
  loadError: string | null
}

/** Una columna elegida ya no es de Comparar, aunque su manifiesto siga por un cierre fallido. */
export const isLiveCompareColumn = (c: Pick<CompareColumnRef, 'adopted' | 'discarded'>): boolean => !c.adopted && !c.discarded

/**
 * Una columna detenida no espera permisos: ni muestra la tarjeta ni aprueba lo que llegue tarde (la parada puede estar sin confirmar). Sigue
 * siendo de Comparar: no pasa a Chat hasta que la persona la elige.
 */
export const isAskingCompareColumn = (
  c: Pick<CompareColumnRef, 'adopted' | 'discarded'> & { state: string; interrupted?: boolean }
): boolean => isLiveCompareColumn(c) && !c.interrupted && c.state !== 'cancelled' && c.state !== 'error' && c.state !== 'done'

/** Único responsable de las solicitudes de una conversación raíz (y de sus ayudantes). Lo consultan Chat y Comparar. */
export function approvalOwner(root: Pick<ApprovalSession, 'id' | 'metadata'>, compare: CompareKnowledge): ApprovalOwner {
  for (const { columns } of Object.values(compare.manifests)) {
    const column = columns.find((c) => c.sessionID === root.id)
    if (column) return column.adopted ? 'chat' : isLiveCompareColumn(column) ? 'compare' : 'unknown'
  }
  const id = root.metadata?.compare
  if (typeof id !== 'string') return 'chat'
  // Marcada y sin columna: comparación cerrada, salvo que falten los manifiestos o el suyo aún no nombre esta sesión.
  return compare.loaded && !compare.loadError && !compare.manifests[id] ? 'chat' : 'unknown'
}
