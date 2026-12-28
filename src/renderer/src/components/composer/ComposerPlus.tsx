/**
 * El «+» del compositor de escritorio: reúne las acciones secundarias de Chat, Code y Overdrive. Una fila ejecuta algo (`run`), abre
 * un submenú de opciones (`menu`: proyecto, modo de trabajo) o muestra un panel (`panel`: uso de la conversación).
 * Teclado: ↑ ↓ Inicio Fin recorren, Enter o → entran, ← o Esc vuelven, Esc cierra (y nunca detiene la tarea) y devuelve el foco al botón.
 * Sale en un portal con posición fija: la caja puede ser angosta o estar pegada a un borde de la ventana.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react'
import { useT } from '../../lib/i18n'
import { portalPosition } from '../../lib/portal-position'
import { ChipMenuOptions, type ChipMenuOption } from '../ChipMenu'
import { MENU_ITEM } from '../ui/recipes'

export interface ComposerAction {
  id: string
  label: string
  icon: ReactNode
  /** Valor vigente, a la derecha de la fila. */
  value?: string
  /** Atajo ya formateado para la plataforma. */
  shortcut?: string
  disabled?: boolean
  /** Por qué no está disponible, o detalle de la acción. */
  title?: string
  testId?: string
  run?: () => void
  /** Lo que abre `run`, para quien lo oye. */
  popup?: 'dialog'
  menu?: { options: ChipMenuOption[]; value: string; note?: string; onSelect: (id: string) => void }
  panel?: (close: () => void) => ReactNode
}

/** Las filas no disponibles se recorren igual (dicen por qué en su `title`): el menú nunca queda sin nada que enfocar. */
const ITEMS = '[role="menuitem"], [role="menuitemradio"]:not(:disabled)'

export function ComposerPlus({
  actions,
  hints,
  disabled,
  anchor,
  onOpen
}: {
  actions: ComposerAction[]
  /** Recordatorio de teclas al pie del menú. */
  hints?: ReactNode
  disabled?: boolean
  /** Lo que abra una acción (p. ej. «Comparar modelos») se coloca junto a este botón. */
  anchor?: RefObject<HTMLButtonElement | null>
  /** Al abrirse: quien ancle algo a este botón lo cierra aquí (nunca dos globos a la vez). */
  onOpen?: () => void
}): React.JSX.Element | null {
  const t = useT()
  const own = useRef<HTMLButtonElement>(null)
  const triggerRef = anchor ?? own
  const panelRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [pageId, setPageId] = useState<string | null>(null)
  /** Fila a la que vuelve el foco al salir de un submenú. */
  const [from, setFrom] = useState<string | null>(null)
  const [position, setPosition] = useState<ReturnType<typeof portalPosition> | null>(null)
  const page = actions.find((a) => a.id === pageId && (a.menu || a.panel))

  const close = useCallback(
    (focus: boolean): void => {
      setOpen(false)
      setPageId(null)
      setFrom(null)
      if (focus) triggerRef.current?.focus()
    },
    [triggerRef]
  )
  const back = useCallback((): void => {
    setFrom(pageId)
    setPageId(null)
  }, [pageId])
  const show = (): void => {
    onOpen?.()
    setOpen(true)
  }
  const shown = page?.id

  useEffect(() => {
    if (!open) return
    const outside = (e: Event): boolean => e.target instanceof Node && !panelRef.current?.contains(e.target)
    const onDown = (e: MouseEvent): void => {
      if (outside(e) && !triggerRef.current?.contains(e.target as Node)) close(false)
    }
    const onScroll = (e: Event): void => {
      if (outside(e)) close(false)
    }
    const onResize = (): void => close(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [open, close, triggerRef])

  useLayoutEffect(() => {
    const rect = triggerRef.current?.getBoundingClientRect()
    const panel = panelRef.current
    if (!open || !rect || !panel) return
    setPosition(
      portalPosition({
        anchor: rect,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        height: panel.scrollHeight + 2,
        width: 300,
        placement: 'top',
        topInset: 48,
        gap: 8,
        align: 'start'
      })
    )
  }, [open, pageId, actions.length, triggerRef])

  // El foco entra en la fila actual del submenú, en la que lo abrió al volver o en la primera; en un panel, en su «volver».
  useEffect(() => {
    if (!open) return
    const panel = panelRef.current
    const target =
      panel?.querySelector<HTMLElement>(shown ? '[aria-checked="true"]:not(:disabled)' : `[data-action="${from ?? ''}"]`) ??
      panel?.querySelector<HTMLElement>(shown ? '[role="menuitemradio"]:not(:disabled)' : ITEMS) ??
      panel?.querySelector<HTMLElement>('[data-back]') ??
      panel
    target?.focus()
  }, [open, shown, from])

  // Esc es de este menú mientras está abierto, aunque el foco se haya ido al fondo: no debe llegar al atajo global que detiene la tarea.
  useEffect(() => {
    if (!open) return
    const onEsc = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing) return
      const at = document.activeElement
      if (at && at !== document.body && at !== triggerRef.current && !panelRef.current?.contains(at)) return
      e.preventDefault()
      e.stopPropagation()
      if (shown) back()
      else close(true)
    }
    document.addEventListener('keydown', onEsc, true)
    return () => document.removeEventListener('keydown', onEsc, true)
  }, [open, shown, back, close, triggerRef])

  if (actions.length === 0) return null

  const activate = (a: ComposerAction): void => {
    if (a.disabled) return
    if (a.menu || a.panel) {
      setPageId(a.id)
      return
    }
    // Primero vuelve el foco al «+»; si la acción lo quiere en otro sitio (el texto, un diálogo), manda ella.
    close(true)
    a.run?.()
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'ArrowLeft' && page) {
      e.preventDefault()
      e.stopPropagation()
      back()
      return
    }
    if (e.key === 'Tab') {
      // Un panel tiene sus propios botones: Tab los recorre y, pasado el último, sale como en un menú (sigue desde el «+»).
      const stops = page?.panel ? Array.from(panelRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? []) : []
      if (stops.length === 0 || document.activeElement === (e.shiftKey ? stops[0] : stops[stops.length - 1])) close(true)
      return
    }
    if (page?.panel) return
    const items = Array.from(panelRef.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [])
    const at = items.indexOf(document.activeElement as HTMLElement)
    const go = (n: number): void => {
      e.preventDefault()
      items[(n + items.length) % items.length]?.focus()
    }
    if (e.key === 'ArrowDown') go(at + 1)
    else if (e.key === 'ArrowUp') go(at - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(items.length - 1)
    else if (e.key === 'ArrowRight' && !page) {
      const action = actions.find((a) => a.id === items[at]?.dataset.action)
      if (action?.menu || action?.panel) {
        e.preventDefault()
        activate(action)
      }
    } else if (page?.menu && /^[1-9]$/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const option = page.menu.options[Number(e.key) - 1]
      if (option && !option.disabled) {
        e.preventDefault()
        pick(option.id)
      }
    }
  }

  const pick = (id: string): void => {
    const menu = page?.menu
    close(true)
    if (menu && (id !== menu.value || menu.options.find((o) => o.id === id)?.action)) menu.onSelect(id)
  }

  const label = t('code.composer.more')
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-composer-plus=""
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={() => (open ? close(false) : show())}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
          e.preventDefault()
          show()
        }}
        className={`no-drag flex size-7 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:text-fg disabled:cursor-not-allowed disabled:opacity-40 ${open ? 'text-fg' : ''}`}
      >
        <Plus size={18} aria-hidden />
      </button>
      {open &&
        createPortal(
          <div
            ref={panelRef}
            tabIndex={-1}
            role={page?.panel ? 'dialog' : 'menu'}
            aria-label={page ? page.label : label}
            data-testid="composer-menu"
            onKeyDown={onKeyDown}
            style={
              position
                ? { top: position.top, bottom: position.bottom, left: position.left, width: position.width, maxHeight: position.maxHeight }
                : undefined
            }
            className={`no-drag [&_*]:[-webkit-app-region:no-drag] fixed z-50 w-[300px] animate-pop-in outline-none overflow-y-auto rounded-xl border border-border bg-elevated p-1 shadow-xl desk:rounded-card desk:shadow-pop ${position?.side === 'bottom' ? 'origin-top-left' : 'origin-bottom-left'}`}
          >
            {page ? (
              <>
                <button
                  type="button"
                  role={page.panel ? undefined : 'menuitem'}
                  data-back=""
                  onClick={back}
                  className={`${MENU_ITEM} text-subtle`}
                >
                  <ChevronLeft size={14} aria-hidden /> {page.label}
                </button>
                {page.panel && <div className="p-2.5">{page.panel(() => close(false))}</div>}
                {page.menu && <ChipMenuOptions options={page.menu.options} value={page.menu.value} onPick={pick} />}
                {page.menu?.note && (
                  <p role="note" className="mt-1 border-t border-border px-2.5 pt-1.5 pb-1 text-meta text-subtle">
                    {page.menu.note}
                  </p>
                )}
              </>
            ) : (
              <>
                {actions.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    role="menuitem"
                    data-action={a.id}
                    data-testid={a.testId}
                    aria-disabled={a.disabled || undefined}
                    title={a.title ?? a.label}
                    aria-haspopup={a.menu ? 'menu' : a.panel ? 'dialog' : a.popup}
                    onClick={() => activate(a)}
                    className={`${MENU_ITEM} text-fg aria-disabled:cursor-not-allowed aria-disabled:opacity-50`}
                  >
                    <span className="shrink-0 text-muted">{a.icon}</span>
                    <span className="min-w-0 flex-1 truncate">{a.label}</span>
                    {a.value && <span className="max-w-[45%] shrink-0 truncate text-subtle">{a.value}</span>}
                    {a.shortcut && (
                      <kbd className="shrink-0 rounded border border-border px-1 font-sans text-meta leading-4 text-subtle">
                        {a.shortcut}
                      </kbd>
                    )}
                    {(a.menu || a.panel) && <ChevronRight size={14} className="shrink-0 text-subtle" aria-hidden />}
                  </button>
                ))}
                {hints && (
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 border-t border-border px-2 pt-1.5 pb-1 text-meta text-subtle">
                    {hints}
                  </div>
                )}
              </>
            )}
          </div>,
          document.body
        )}
    </>
  )
}
