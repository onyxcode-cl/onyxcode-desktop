/**
 * Bandeja «Resultados por revisar»: lo que dejó cada ejecución de una rutina (qué hizo, archivos, estado, errores) y
 * las ejecuciones perdidas que esperan decisión. Vive arriba de la lista de Rutinas y reutiliza su almacén.
 */
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, CalendarX2, Check, CheckCircle2, ChevronDown, ExternalLink, FileText, MoreHorizontal, Play, X } from 'lucide-react'
import { MISSED_RUNS_COUNT_CAP, type RoutineInboxItem } from '@shared/ipc-tasks'
import { useT } from '../../../lib/i18n'
import { PortalMenu, PortalMenuItem } from '../../../components/PortalMenu'
import { Markdown } from '../../../components/Markdown'
import { CopyButton } from '../../../components/CopyButton'
import { fullDate } from './schedule'
import { resolveInbox, selectInboxPending, useRoutines } from './store'

/** «…» de cada resultado: las acciones de consulta («Ver detalle», «Volver a ejecutar») no compiten con las decisiones (Aprobar / Descartar). */
function InboxMoreMenu({
  item,
  open,
  onToggleDetail
}: {
  item: RoutineInboxItem
  open: boolean
  onToggleDetail: () => void
}): React.JSX.Element {
  const t = useT()
  const [menu, setMenu] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  const close = useCallback(() => setMenu(false), [])
  return (
    <div ref={anchor} className="relative">
      <button
        type="button"
        data-testid="inbox-more"
        aria-label={t('routines.inbox.more', { name: item.routineName })}
        title={t('routines.inbox.more', { name: item.routineName })}
        aria-haspopup="menu"
        aria-expanded={menu}
        onClick={() => setMenu((o) => !o)}
        className="inline-flex size-7 items-center justify-center rounded-ctl-sm text-muted hover:bg-hover hover:text-fg"
      >
        <MoreHorizontal size={14} />
      </button>
      <PortalMenu open={menu} anchor={anchor} onClose={close} label={t('routines.inbox.more', { name: item.routineName })}>
        <PortalMenuItem
          icon={<ChevronDown size={14} className={open ? 'rotate-180' : ''} />}
          label={open ? t('routines.inbox.hideDetail') : t('routines.inbox.detail')}
          onClick={() => (setMenu(false), onToggleDetail())}
        />
        <PortalMenuItem
          icon={<Play size={14} />}
          label={t('routines.inbox.rerun')}
          onClick={() => (setMenu(false), void resolveInbox(item.id, 'run'))}
        />
      </PortalMenu>
    </div>
  )
}

/**
 * Resumen del resultado: cerrado, una vista previa de ~5 líneas (recortada con un degradado, SIN barra de desplazamiento); abierto, el
 * texto completo con la altura que necesite (el desplazamiento es el de la lista, no uno anidado). «Ver todo» solo sale si de verdad
 * hay más que mostrar, y es un botón con `aria-expanded` ligado al texto que expande.
 */
function InboxSummary({ body, open, onToggle }: { body: string; open: boolean; onToggle: () => void }): React.JSX.Element {
  const t = useT()
  const ref = useRef<HTMLDivElement>(null)
  const bodyId = useId()
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    // Se mide solo cerrado: abierto el botón se queda para poder volver a «Ver menos».
    const measure = (): void => {
      if (!open) setClipped(el.scrollHeight > el.clientHeight + 1)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [body, open])
  const showToggle = clipped || open
  return (
    <div className="min-w-0 flex-1">
      <div
        id={bodyId}
        ref={ref}
        data-testid="inbox-summary"
        data-expanded={open ? 'true' : 'false'}
        className={`min-w-0 text-xs text-muted ${open ? '' : `max-h-[9.5rem] overflow-hidden ${clipped ? '[mask-image:linear-gradient(to_bottom,black_65%,transparent)]' : ''}`}`}
      >
        <Markdown text={body} />
      </div>
      {showToggle && (
        <button
          type="button"
          data-testid="inbox-summary-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          className="mt-1 inline-flex items-center gap-1 rounded-ctl-sm text-xs font-medium text-accent hover:underline"
          onClick={onToggle}
        >
          <ChevronDown size={12} className={open ? 'rotate-180' : ''} aria-hidden="true" />
          {open ? t('routines.inbox.showLess') : t('routines.inbox.showAll')}
        </button>
      )}
    </div>
  )
}

export function InboxCard({ item, onOpen }: { item: RoutineInboxItem; onOpen?: (item: RoutineInboxItem) => void }): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const missed = item.kind === 'missed'
  const failed = item.runStatus === 'error'
  const Icon = missed ? CalendarX2 : failed ? AlertCircle : CheckCircle2
  const tone = missed ? 'text-warning' : failed ? 'text-danger' : 'text-success'
  const body = missed
    ? t('routines.inbox.missedBody', {
        when: item.dueAt ? fullDate(item.dueAt) : '',
        count: (item.missedCount ?? 1) >= MISSED_RUNS_COUNT_CAP ? `${MISSED_RUNS_COUNT_CAP}+` : (item.missedCount ?? 1)
      })
    : failed
      ? (item.error ?? '')
      : (item.summary ?? '')
  const renderMarkdown = !missed && !failed && body.trim() !== ''
  const files = item.files ?? []
  const triggers = item.triggerFiles ?? []
  return (
    <li
      data-testid="inbox-item"
      data-kind={item.kind}
      className="rounded-xl border border-border bg-elevated p-3 desk:rounded-card desk:border-transparent desk:bg-elevated desk:shadow-sm"
    >
      <div className="flex items-start gap-2.5">
        <Icon size={16} className={`mt-0.5 shrink-0 ${tone}`} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="truncate text-sm font-medium">{item.routineName}</span>
            <span className="text-[11px] desk:text-meta text-subtle">{fullDate(item.createdAt)}</span>
          </div>
          {renderMarkdown ? (
            <div className="mt-0.5 flex items-start gap-1">
              {/* El resumen lo escribe la IA en markdown: se muestra formateado con el mismo visor seguro del Chat (sin HTML crudo). */}
              <InboxSummary body={body} open={open} onToggle={() => setOpen((o) => !o)} />
              <CopyButton text={body} label={t('routines.inbox.copySummary')} className="shrink-0" />
            </div>
          ) : (
            <p className={`mt-0.5 text-xs text-muted ${open ? '' : 'line-clamp-2'}`}>{body}</p>
          )}
          {(files.length > 0 || triggers.length > 0 || (item.rejectedCount ?? 0) > 0) && (
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] desk:text-meta text-muted">
              {triggers.length > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-hover px-1.5 py-0.5" title={triggers.join('\n')}>
                  <FileText size={10} /> {t('routines.inbox.triggered', { name: triggers[0], count: triggers.length })}
                </span>
              )}
              {files.length > 0 && (
                <span className="rounded-full bg-hover px-1.5 py-0.5" title={files.join('\n')}>
                  {t('routines.inbox.files', { count: files.length })}
                </span>
              )}
              {(item.rejectedCount ?? 0) > 0 && (
                <span className="rounded-full bg-danger/10 px-1.5 py-0.5 text-danger">
                  {t('routines.inbox.rejected', { count: item.rejectedCount ?? 0 })}
                </span>
              )}
            </div>
          )}
          {open && !missed && (
            <div className="mt-2 space-y-1 border-t border-border pt-2 text-xs text-muted" data-testid="inbox-detail">
              {files.length > 0 && (
                <ul className="space-y-0.5 font-mono text-[11px] desk:text-meta">
                  {files.map((f) => (
                    <li key={f} className="truncate">
                      {f}
                    </li>
                  ))}
                </ul>
              )}
              {item.sessionId && item.directory && onOpen && (
                <button type="button" className="inline-flex items-center gap-1 text-accent hover:underline" onClick={() => onOpen(item)}>
                  <ExternalLink size={12} /> {t('routines.inbox.openSession')}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5">
        {!missed && (
          <>
            <InboxMoreMenu item={item} open={open} onToggleDetail={() => setOpen((o) => !o)} />
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-ctl-sm px-2 py-1 text-xs text-muted hover:bg-hover hover:text-fg"
              onClick={() => void resolveInbox(item.id, 'dismiss')}
            >
              <X size={12} /> {t('routines.inbox.dismiss')}
            </button>
            <button
              type="button"
              title={t('routines.inbox.approveHint')}
              className="inline-flex items-center gap-1 rounded-ctl-sm bg-accent-soft px-2 py-1 text-xs font-medium text-accent hover:opacity-90"
              onClick={() => void resolveInbox(item.id, 'approve')}
            >
              <Check size={12} /> {t('routines.inbox.approve')}
            </button>
          </>
        )}
        {missed && (
          <>
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-ctl-sm px-2 py-1 text-xs text-muted hover:bg-hover hover:text-fg"
              onClick={() => void resolveInbox(item.id, 'skip')}
            >
              <X size={12} /> {t('routines.inbox.skip')}
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-ctl-sm bg-accent-soft px-2 py-1 text-xs font-medium text-accent hover:opacity-90"
              onClick={() => void resolveInbox(item.id, 'run')}
            >
              <Play size={12} /> {t('routines.inbox.runMissed')}
            </button>
          </>
        )}
      </div>
    </li>
  )
}

export function RoutineInbox({ onOpen }: { onOpen?: (item: RoutineInboxItem) => void }): React.JSX.Element | null {
  const t = useT()
  const inbox = useRoutines((s) => s.inbox)
  const items = useMemo(() => inbox.filter((i) => i.status === 'pending'), [inbox])
  const pending = useRoutines(selectInboxPending)
  if (items.length === 0) return null
  return (
    <section aria-label={t('routines.inbox.title')} data-testid="routine-inbox" className="mx-auto mb-4 max-w-5xl desk:max-w-[760px]">
      <h2 className="mb-2 flex items-center gap-2 px-1 text-sm font-medium desk:px-2 desk:text-[11px] desk:font-semibold desk:tracking-[0.02em]">
        {t('routines.inbox.title')}
        <span className="rounded-full bg-accent-soft px-1.5 text-[11px] desk:text-meta text-accent" data-testid="inbox-count">
          {pending}
        </span>
      </h2>
      <ul className="space-y-2">
        {items.map((i) => (
          <InboxCard key={i.id} item={i} onOpen={onOpen} />
        ))}
      </ul>
    </section>
  )
}
