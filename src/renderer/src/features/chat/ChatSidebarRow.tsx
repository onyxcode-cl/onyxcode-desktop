import { useCallback, useEffect, useRef, useState } from 'react'
import { displayTitle } from '@shared/session-title'
import type { Session } from '@opencode-ai/sdk/v2/client'
import {
  Archive,
  ArchiveRestore,
  Check,
  ClipboardCopy,
  FileDown,
  FileText,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  SlidersHorizontal,
  Trash2
} from 'lucide-react'
import { useT } from '../../lib/i18n'
import { isSubmitKey } from '../../lib/textarea'
import { confirmDialog } from '../../components/ConfirmDialog'
import { PortalMenu, PortalMenuItem, PortalMenuSeparator } from '../../components/PortalMenu'
import { StateDot, useSidebarTree } from '../../components/SidebarTree'
import { timeAgo } from '../code/impl/ui'
import { openExportOptions } from '../../components/ExportConversation'
import { exportChatConversation } from './export'

/**
 * Fila de conversación de la barra lateral de escritorio (árbol): igual que la de Overdrive y la de Code. Dos líneas (título y, debajo, el
 * estado: «Trabajando» en azul si responde, «Terminado · hace 5 min» si no), punto de estado de 7 px, y al pasar el ratón solo una
 * papelera (siempre con confirmación) y los tres puntos, cuyo menú sale en un portal de posición fija.
 */
export function ChatSidebarRow({
  session,
  active,
  busy,
  waiting = false,
  onSelect,
  onRename,
  onDelete,
  pinned = false,
  archivedView = false,
  onTogglePin,
  onArchive,
  onRestore
}: {
  session: Session
  active: boolean
  busy: boolean
  /** Hay un permiso pendiente (de la conversación o de su ayudante). */
  waiting?: boolean
  onSelect: () => void
  onRename: (title: string) => void
  onDelete: () => void
  /** Fijada en este equipo: ícono de pin junto al título. */
  pinned?: boolean
  /** Vista «Archivadas»: botón «Restaurar» en la fila y menú reducido. */
  archivedView?: boolean
  onTogglePin?: () => void
  onArchive?: () => void
  onRestore?: () => void
}): React.JSX.Element {
  const t = useT()
  const tree = useSidebarTree()
  const [menu, setMenu] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(session.title)
  const inputRef = useRef<HTMLInputElement>(null)
  const actionsRef = useRef<HTMLDivElement>(null)
  const closeMenu = useCallback(() => setMenu(false), [])

  useEffect(() => {
    if (editing) inputRef.current?.select()
  }, [editing])

  const title = displayTitle(session.title, t('chat.newConversation'))
  const state = waiting ? 'waiting' : busy ? 'working' : null

  const commit = (): void => {
    const next = draft.trim()
    setEditing(false)
    if (next && next !== session.title) onRename(next)
  }

  // Nunca se borra con un gesto: la papelera y el menú pasan por la misma confirmación.
  const askDelete = (): void => {
    void confirmDialog({
      title: t('chat.list.deleteTitle'),
      message: t('chat.list.deleteMessage', { title }),
      confirmLabel: t('chat.list.delete'),
      danger: true
    }).then((ok) => {
      if (ok) onDelete()
    })
  }

  if (editing) {
    return (
      <div className="flex min-h-[42px] items-center gap-1 rounded-ctl bg-elevated px-2 py-1 ring-2 ring-accent/40">
        <input
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (isSubmitKey(e, { allowShift: true })) commit()
            if (e.key === 'Escape') setEditing(false)
          }}
          onBlur={commit}
          className="no-drag min-w-0 flex-1 bg-transparent text-ui outline-none"
        />
        <Check size={14} className="text-muted" />
      </div>
    )
  }

  const ariaTitle = tree?.stateAria(title, state) ?? title
  const optionsLabel = t('chat.list.optionsFor', { name: title })
  return (
    <div
      className={`group relative flex min-h-[42px] items-center gap-2 rounded-ctl px-2 py-1.5 text-ui ${active ? 'bg-active text-fg' : 'hover:bg-hover'} ${menu ? 'bg-hover' : ''}`}
      role={tree ? 'treeitem' : undefined}
      aria-level={tree ? 1 : undefined}
      aria-label={tree ? ariaTitle : undefined}
      aria-current={active && tree ? 'page' : undefined}
      onContextMenu={(e) => {
        e.preventDefault()
        setMenu(true)
      }}
    >
      {state && <StateDot state={state} />}
      <button
        type="button"
        onClick={onSelect}
        onDoubleClick={() => {
          setDraft(session.title)
          setEditing(true)
        }}
        data-tree-primary={tree ? '' : undefined}
        className="no-drag min-w-0 flex-1 text-left"
      >
        {pinned ? (
          <div className={`flex items-center gap-1 ${active ? 'text-fg' : 'text-muted'}`}>
            <Pin size={10} strokeWidth={2} className="shrink-0 text-subtle" aria-label={t('chat.list.pinned')} />
            <span className="min-w-0 truncate">{title}</span>
          </div>
        ) : (
          <div className={`truncate ${active ? 'text-fg' : 'text-muted'}`}>{title}</div>
        )}
        <div
          data-testid="chat-row-meta"
          className={`mt-0.5 truncate text-meta ${waiting ? 'text-warning' : busy ? 'text-accent' : 'text-subtle'}`}
        >
          {waiting
            ? t('tasks.status.waiting')
            : busy
              ? t('app.sidebar.working')
              : archivedView
                ? t('chat.list.archivedAgo', { when: timeAgo(session.time.archived ?? session.time.updated) })
                : `${t('tasks.status.done')} · ${timeAgo(session.time.updated)}`}
        </div>
      </button>
      {archivedView && onRestore && (
        <button
          type="button"
          onClick={onRestore}
          className="no-drag shrink-0 rounded-ctl-sm px-1.5 py-0.5 text-meta text-accent hover:bg-hover"
        >
          {t('chat.list.restore')}
        </button>
      )}
      <div
        ref={actionsRef}
        className={`relative shrink-0 items-center ${menu || active ? 'flex' : 'hidden group-focus-within:flex group-hover:flex'}`}
      >
        <button
          type="button"
          title={t('chat.list.delete')}
          aria-label={t('chat.list.delete')}
          onClick={askDelete}
          className="no-drag flex size-6 items-center justify-center rounded-ctl-sm text-muted hover:bg-active hover:text-danger"
        >
          <Trash2 size={13} strokeWidth={1.75} />
        </button>
        <button
          type="button"
          title={optionsLabel}
          aria-label={optionsLabel}
          aria-haspopup="menu"
          aria-expanded={menu}
          onClick={() => setMenu((o) => !o)}
          className="no-drag flex size-6 items-center justify-center rounded-ctl-sm text-muted hover:bg-active hover:text-fg"
        >
          <MoreHorizontal size={14} strokeWidth={1.75} />
        </button>
        <PortalMenu open={menu} anchor={actionsRef} onClose={closeMenu} label={optionsLabel}>
          {!archivedView && onTogglePin && (
            <PortalMenuItem
              icon={pinned ? <PinOff size={14} strokeWidth={1.75} /> : <Pin size={14} strokeWidth={1.75} />}
              label={pinned ? t('chat.list.unpin') : t('chat.list.pin')}
              onClick={() => {
                setMenu(false)
                onTogglePin()
              }}
            />
          )}
          <PortalMenuItem
            icon={<Pencil size={14} strokeWidth={1.75} />}
            label={t('chat.list.rename')}
            onClick={() => {
              setMenu(false)
              setDraft(session.title)
              setEditing(true)
            }}
          />
          {archivedView
            ? onRestore && (
                <PortalMenuItem
                  icon={<ArchiveRestore size={14} strokeWidth={1.75} />}
                  label={t('chat.list.restore')}
                  onClick={() => {
                    setMenu(false)
                    onRestore()
                  }}
                />
              )
            : onArchive && (
                <PortalMenuItem
                  icon={<Archive size={14} strokeWidth={1.75} />}
                  label={t('chat.list.archive')}
                  onClick={() => {
                    setMenu(false)
                    onArchive()
                  }}
                />
              )}
          <PortalMenuSeparator />
          <PortalMenuItem
            icon={<ClipboardCopy size={14} strokeWidth={1.75} />}
            label={t('conv.export.copy')}
            onClick={() => {
              setMenu(false)
              void exportChatConversation(session, 'copy')
            }}
          />
          <PortalMenuItem
            icon={<FileText size={14} strokeWidth={1.75} />}
            label={t('conv.export.saveMd')}
            onClick={() => {
              setMenu(false)
              void exportChatConversation(session, 'md')
            }}
          />
          <PortalMenuItem
            icon={<FileDown size={14} strokeWidth={1.75} />}
            label={t('conv.export.savePdf')}
            onClick={() => {
              setMenu(false)
              void exportChatConversation(session, 'pdf')
            }}
          />
          <PortalMenuItem
            icon={<SlidersHorizontal size={14} strokeWidth={1.75} />}
            label={t('conv.export.options')}
            onClick={() => {
              setMenu(false)
              openExportOptions()
            }}
          />
          <PortalMenuSeparator />
          <PortalMenuItem
            danger
            icon={<Trash2 size={14} strokeWidth={1.75} />}
            label={t('chat.list.delete')}
            onClick={() => {
              setMenu(false)
              askDelete()
            }}
          />
        </PortalMenu>
      </div>
    </div>
  )
}
