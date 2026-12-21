import { ArrowLeftRight, Check, ChevronDown, Loader2, MessageCircle, Square } from 'lucide-react'
import { DISPLAY_NAME } from '@shared/brand'
import { LogoMark } from '../../../components/Logo'
import { useT } from '../../../lib/i18n'
import { describeAction } from './computer-tools'
import { useTasks } from './store'
import './control-note.css'

interface Props {
  elapsed: React.ReactNode
  flip: () => void
  stop: () => void
  stopping: boolean
  completed: number
  total: number
}

export function ControlNoteHeader({ elapsed, flip, stop, stopping, completed, total }: Props): React.JSX.Element {
  const t = useT()
  const action = useTasks((s) => s.lastAction)
  const label = action ? describeAction({ ...action, text: undefined }) : t('tasksComputer.banner.firstAction')
  const move = t('tasksComputer.note.move')
  return (
    <div className="control-note-header">
      <div className="control-note-title drag">
        <LogoMark size={38} variant="glass" />
        <strong>{DISPLAY_NAME}</strong>
        <button className="no-drag" type="button" title={move} aria-label={move} onClick={flip}>
          <ArrowLeftRight size={15} />
        </button>
        <button className="no-drag control-note-stop" type="button" onClick={stop} disabled={stopping}>
          {stopping ? <Loader2 className="animate-spin" size={12} /> : <Square size={10} fill="currentColor" />}
          {t('tasksComputer.stop')}
        </button>
      </div>
      <div className="control-note-status" role="status">
        <i aria-hidden /> {t('tasksComputer.note.status')} {elapsed}
      </div>
      <div className="control-note-action">
        <Loader2 size={16} className="shrink-0 text-accent motion-safe:animate-spin" />
        <span className="line-clamp-2 min-w-0 break-words" title={label}>
          {label}
        </span>
        {total > 0 && (
          <span className="shrink-0 text-xs text-muted tabular-nums">{t('tasksComputer.note.steps', { done: completed, total })}</span>
        )}
      </div>
      <progress aria-label={label} max={total || 1} value={total ? completed : undefined} />
    </div>
  )
}

export function ControlNoteReceipt({ text }: { text: string }): React.JSX.Element {
  const t = useT()
  return (
    <div className="control-note-receipt" role="status">
      <span className="line-clamp-2 min-w-0 break-words whitespace-pre-wrap">{text}</span>
      <Check size={14} className="shrink-0 text-accent" aria-label={t('tasksComputer.note.received')} />
    </div>
  )
}

export function OpenControlChat({ expand }: { expand: () => void }): React.JSX.Element {
  const t = useT()
  return (
    <button type="button" data-testid="control-open-chat" className="control-note-open no-drag" onClick={expand}>
      <MessageCircle size={15} /> {t('ovl.pill.chat')} <ChevronDown size={15} className="ml-auto" />
    </button>
  )
}
