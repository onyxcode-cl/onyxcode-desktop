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
