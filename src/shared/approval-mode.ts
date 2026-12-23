import { looksLikeInjection } from './injection-patterns'

/** Identificadores públicos. Los modos antiguos solo se leen para migrar sesiones. */
export const approvalModes = ['manual', 'auto', 'bypass'] as const
export type ApprovalMode = (typeof approvalModes)[number]

/** Solo lecturas públicas simples. Si no podemos clasificar el destino, pide revisión. */
export function isRoutineWebRequest(permission: string, patterns: readonly string[]): boolean {
  if (!Array.isArray(patterns) || patterns.length !== 1) return false
  const text = patterns[0]
  if (
    typeof text !== 'string' ||
    !text.trim() ||
    text.length > 200 ||
    looksLikeInjection(text) ||
    /[\r\n]|[\w-]{28}|\d{7}|password|token|secret|contrase[ñn]a|api.?key|bearer|private.?key|\b(?:pin|clave|otp|passcode|passwd|credencial|credential)\b|(?:c[oó]digo|code).*\d{4}|\d{4}.*(?:c[oó]digo|code)/i.test(
      text
    )
  )
    return false
  if (permission === 'websearch') return /^[\p{L}\p{N} ,¿?¡!+-]+$/u.test(text)
  if (permission !== 'webfetch' || !/^https:\/\/[a-z0-9.-]+(?:\/[a-z0-9_./-]*)?$/i.test(text)) return false
  try {
    const { hostname, pathname } = new URL(text)
    return (
      /^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/i.test(hostname) &&
      !/(?:^|\.)(?:localhost|local|lan|internal|intranet|home|corp|invalid|test|onion|nip\.io|sslip\.io)$/i.test(hostname) &&
      !/\b(?:logout|delete|remove|reset|revoke|confirm|unsubscribe|activate)\b/i.test(pathname)
    )
  } catch {
    return false
  }
}
