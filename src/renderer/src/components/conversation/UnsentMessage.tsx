import { Pencil, X } from 'lucide-react'
import { useT } from '../../lib/i18n'
import { isRemoteSurface } from '../../lib/platform'

/** Un mensaje que no se envió y espera a la persona. Solo vuelve a la caja si está vacía: nunca se mezcla con otro borrador. */
export function UnsentMessage({
  text,
  attachments,
  lost = 0,
  boxEmpty,
  onEdit,
  onRemove,
  children
}: {
  text: string
  attachments: number
  /** Adjuntos que no se pudieron guardar al recargar la ventana. */
  lost?: number
  boxEmpty: boolean
  onEdit: () => void
  onRemove: () => void
  children?: React.ReactNode
}): React.JSX.Element {
  const t = useT()
  const btn = `flex ${isRemoteSurface() ? 'h-11 w-11' : 'h-5 w-5'} shrink-0 items-center justify-center rounded text-subtle hover:bg-hover hover:text-fg disabled:opacity-30`
  return (
    <div
      data-unsent=""
      className="mb-1.5 flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-border bg-elevated/60 px-3 py-1.5 text-[13px]"
    >
      <span className="shrink-0 rounded bg-hover px-1.5 py-0.5 text-[10px] desk:text-meta font-medium text-subtle">
        {t('common.unsent.label')}
      </span>
      <span className="min-w-0 flex-1 truncate text-muted">{text}</span>
      {attachments > 0 && (
        <span className="shrink-0 text-[11px] desk:text-meta text-subtle">{t('common.unsent.attachments', { count: attachments })}</span>
      )}
      {lost > 0 && <span className="shrink-0 text-[11px] desk:text-meta text-danger">{t('common.unsent.lost', { count: lost })}</span>}
      <button
        type="button"
        title={t(boxEmpty ? 'common.unsent.edit' : 'common.unsent.editBusy')}
        aria-label={t('common.unsent.edit')}
        disabled={!boxEmpty}
        onClick={onEdit}
        className={btn}
      >
        <Pencil size={12} />
      </button>
      {children}
      <button
        type="button"
        title={t('common.unsent.remove')}
        aria-label={t('common.unsent.remove')}
        onClick={onRemove}
        className={`${btn} hover:text-danger`}
      >
        <X size={12} />
      </button>
    </div>
  )
}
