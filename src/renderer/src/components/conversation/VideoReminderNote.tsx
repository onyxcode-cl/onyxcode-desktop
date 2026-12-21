import { useState } from 'react'
import { ChevronRight, Clapperboard } from 'lucide-react'
import { t } from '@shared/i18n'
import { VIDEO_REMINDER_HEAD } from '@shared/video-intent'
import { useLang } from '../../lib/i18n'

/**
 * Recordatorio automático de video (`lib/video-reminder`): una línea discreta, con el texto que leyó el modelo plegado,
 * en vez de una burbuja de la persona. Sigue la convención de `ShellBgWakeNote`. Lo usan Chat, Code y Overdrive.
 */
export function VideoReminderNote({ text }: { text: string }): React.JSX.Element {
  useLang((s) => s.lang) // re-pinta al cambiar de idioma
  const [open, setOpen] = useState(false)
  const body = text.startsWith(VIDEO_REMINDER_HEAD) ? text.slice(VIDEO_REMINDER_HEAD.length).trim() : text
  return (
    <div className="my-0.5 text-[13px]" data-testid="video-reminder-note">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="-ml-1 flex items-center gap-1.5 rounded-md px-1 py-0.5 text-muted transition-colors hover:bg-hover hover:text-fg"
      >
        <Clapperboard size={13} aria-hidden="true" />
        <span>{t('conv.videoReminder.title')}</span>
        <ChevronRight size={13} aria-hidden="true" className={`transition-transform duration-200 ${open ? 'rotate-90' : ''}`} />
      </button>
      {open && (
        <div className="mt-1.5 ml-1.5 animate-fade-in border-l-2 border-border pl-3 text-muted">
          <p className="mb-1 text-[12px] text-subtle">{t('conv.videoReminder.auto')}</p>
          <pre className="max-h-80 overflow-y-auto font-mono text-[12px] leading-5 break-words whitespace-pre-wrap">{body}</pre>
        </div>
      )}
    </div>
  )
}
