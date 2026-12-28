import { useLayoutEffect, useRef, type RefObject } from 'react'
import { Loader2, Pause, Play } from 'lucide-react'
import {
  pausarCompactacion,
  reanudarCompactacion,
  useEnvioPendiente,
  useErrorCompactacion,
  useFalloPausa,
  useFaseCompactacion,
  usePuedePausarCompactacion
} from '../../lib/compactacion'
import { useT } from '../../lib/i18n'
import { isRemoteSurface } from '../../lib/platform'

/** El borrador permanece en el compositor de su sesión. Mientras se resume, sustituimos también
 * los controles de voz, adjuntos y envío para que no puedan modificarlo por vías alternativas. */
export function useComposerCompaction(
  sessionID: string | null | undefined,
  draft: string,
  editor: RefObject<HTMLTextAreaElement | null>
): {
  locked: boolean
  paused: boolean
  notice: React.JSX.Element | null
} {
  const phase = useFaseCompactacion(sessionID)
  const error = useErrorCompactacion(sessionID)
  const pauseFailed = useFalloPausa(sessionID)
  const pending = useEnvioPendiente(sessionID)
  const canPause = usePuedePausarCompactacion(phase === 'activa' ? sessionID : undefined)
  const t = useT()
  const paused = phase === 'pausada'
  const locked = !!phase && !paused
  // Pausar desmonta el botón y vuelve a montar el editor. Solo devuelve el foco a quien pidió la pausa.
  const requested = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!requested.current || (phase === 'pausando' && requested.current === sessionID)) return
    const ownPause = requested.current === sessionID
    requested.current = null
    if (!ownPause || !paused || isRemoteSurface()) return
    const el = editor.current
    if (!el || el.disabled || el.readOnly) return
    const doc = el.ownerDocument
    if (!doc.hasFocus() || doc.activeElement !== doc.body) return
    el.focus({ preventScroll: true })
    el.setSelectionRange(el.value.length, el.value.length)
  }, [editor, paused, phase, sessionID])
  const label = phase && t(pending ? 'code.compaction.phase.activa' : `code.compaction.phase.${phase}`)
  const notice =
    sessionID && (phase || error) ? (
      <div className="mb-2 rounded-2xl border border-border bg-elevated px-3 py-2 shadow-sm" data-compaction={phase ?? 'error'}>
        {phase && (
          <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1">
            <span role="status" className="flex min-w-0 flex-1 items-center gap-2 text-sm text-fg">
              {paused ? (
                <Pause aria-hidden="true" size={16} className="shrink-0 text-muted" />
              ) : (
                <Loader2 aria-hidden="true" size={16} className="shrink-0 animate-spin text-accent motion-reduce:animate-none" />
              )}
              {label}
            </span>
            {(paused || (phase === 'activa' && canPause)) && (
              <button
                type="button"
                onClick={() => {
                  if (paused) return void reanudarCompactacion(sessionID)
                  requested.current = sessionID
                  void pausarCompactacion(sessionID)
                }}
                className="no-drag inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-accent-soft px-3 text-sm font-medium text-accent hover:bg-hover desk:min-h-8"
              >
                {paused ? <Play aria-hidden="true" size={14} /> : <Pause aria-hidden="true" size={14} />}
                {t(paused ? 'code.compaction.resume' : 'code.compaction.pause')}
              </button>
            )}
          </div>
        )}
        {error || pauseFailed ? (
          <p role="alert" className="py-1 text-sm text-danger">
            {t(error ? 'code.compaction.failedSend' : paused ? 'code.compaction.failedResume' : 'code.compaction.failedPause')}
          </p>
        ) : (
          (paused || pending) && (
            <p className="py-1 text-xs text-muted">{t(pending ? 'code.compaction.pending' : 'code.compaction.pausedHint')}</p>
          )
        )}
        {locked && (
          <textarea
            disabled
            readOnly
            data-kb-composer=""
            aria-label={t('code.compaction.draft')}
            value={draft}
            rows={1}
            className="mt-1 block field-sizing-content max-h-32 w-full resize-none border-t border-border bg-transparent pt-2 text-sm text-muted"
          />
        )}
      </div>
    ) : null
  return { locked, paused, notice }
}
