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

export function chatApprovalMode(rules: readonly PermissionRuleLike[] | undefined): ApprovalMode | undefined {
  const first = rules?.[0]
  if (first?.permission === MODE_MARK_PERMISSION && first.pattern === 'modo' && first.action === 'allow') rules = rules?.slice(1)
  const selected = rules?.[0]?.pattern
  if (!rules || (selected !== 'manual' && selected !== 'auto' && selected !== 'bypass')) return
  const expected = chatApprovalRules(selected)
  return rules.length === expected.length &&
    expected.every((r, i) => r.permission === rules[i].permission && r.pattern === rules[i].pattern && r.action === rules[i].action)
    ? selected
    : undefined
}
