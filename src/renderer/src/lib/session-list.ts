import type { Session } from '@opencode-ai/sdk/v2/client'
import { t } from '@shared/i18n'
import { dateLocale } from './i18n'

export function relTime(ts: number, now = Date.now()): string {
  const diff = now - ts
  const min = Math.floor(diff / 60_000)
  if (min < 1) return t('tasks.rel.now')
  if (min < 60) return t('tasks.rel.min', { min })
  const h = Math.floor(min / 60)
  if (h < 24) return t('tasks.rel.h', { h })
  const d = Math.floor(h / 24)
  if (d === 1) return t('tasks.rel.yesterday')
  if (d < 7) return t('tasks.rel.days', { d })
  return new Date(ts).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short' })
}

/**
 * ¿La sesión está archivada? Igual que `time.archived`, salvo que el respaldo de "Restaurar"
 * (`metadata.unarchivedAt`, cuando el servidor no acepta `archived: 0`) sea posterior al archivado.
 */
export function isArchivedSession(s: Pick<Session, 'time' | 'metadata'>): boolean {
  const archived = s.time.archived
  if (!archived) return false
  const back = s.metadata?.unarchivedAt
  return !(typeof back === 'number' && back > archived)
}
