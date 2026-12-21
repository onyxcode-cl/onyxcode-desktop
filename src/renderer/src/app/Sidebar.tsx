import {
  CircleHelp,
  Clock,
  FolderPlus,
  LayoutGrid,
  Moon,
  Blocks,
  PanelLeft,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
  SquarePen,
  Sun,
  Zap
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { ModeId } from '@shared/types'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { IconButton } from '../components/IconButton'
import { SidebarTree } from '../components/SidebarTreeRoot'
import { Tooltip } from '../components/Tooltip'
import { useT } from '../lib/i18n'
import { platformCaps } from '../lib/platform'
import { useServer } from '../stores/server'
import { useSettings } from '../stores/settings'
import { selectListCollapsed, useUi } from '../stores/ui'
import { useTasks } from '../features/tasks/impl/store'
import { selectInboxPending, syncInbox, useRoutines } from '../features/routines/impl/store'
import { FirstStepsCard } from '../features/onboarding/FirstStepsCard'
import { MODES, MODES_BY_ID } from './modes'
import type { ModeDefinition } from './types'
import { hintSuffix, hintText, useEffectiveBindings } from '../keybindings/bindings'

const STATUS_KEY = {
  ready: 'app.status.ready',
  starting: 'app.status.starting',
  stopped: 'app.status.stopped',
  error: 'app.status.error'
} as const

/** Iconos del riel de escritorio. */
const modeIcon = (m: ModeDefinition): ModeDefinition['icon'] => (m.id === 'tasks' ? Zap : m.id === 'routines' ? Clock : m.icon)

/** Los modos muestran su nombre. El tooltip conserva el nombre completo y el atajo. */
function RailButton({
  label,
  caption,
  expandsList,
  shortcut,
  onClick,
  current,
  pressed,
  badge,
  testId,
  children
}: {
  label: string
  caption?: string
  expandsList?: boolean
  shortcut?: string
  onClick: () => void
  current?: boolean
  pressed?: boolean
  testId?: string
  /** Punto de aviso (esquina superior derecha, con anillo del color de la barra). */
  badge?: { label: string; tone: 'bg-warning' | 'bg-success' | 'bg-danger' | 'bg-accent'; testId?: string; count?: number }
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="relative flex">
      <Tooltip label={label} shortcut={shortcut || undefined} side="right">
        <button
          type="button"
          aria-label={caption && !label.includes(caption) ? `${caption} · ${label}` : label}
          data-sidebar-toggle={expandsList ? '' : undefined}
          aria-expanded={expandsList ? false : undefined}
          aria-current={current ? 'page' : undefined}
          aria-pressed={pressed}
          data-testid={testId}
          onClick={onClick}
          className="sb-rail-button no-drag flex flex-col items-center justify-center"
        >
          {children}
          {caption && <span>{caption}</span>}
        </button>
      </Tooltip>
      {badge && badge.count !== undefined && (
        <span
          role="img"
          aria-label={badge.label}
          data-testid={badge.testId}
          className={`pointer-events-none absolute top-[2px] right-[2px] grid min-w-[15px] place-items-center rounded-full px-[3px] text-[10px] desk:text-meta leading-[15px] font-semibold text-white ring-2 ring-sidebar ${badge.tone}`}
        >
          {badge.count > 99 ? '99+' : badge.count}
        </span>
      )}
      {badge && badge.count === undefined && (
        <span
          role="img"
          aria-label={badge.label}
          data-testid={badge.testId}
          className={`pointer-events-none absolute top-[6px] right-[6px] size-[7px] rounded-full ring-2 ring-sidebar ${badge.tone}`}
        />
      )}
    </div>
  )
}

/**
 * Barra lateral de escritorio. El riel siempre conserva los modos, la personalización y los ajustes.
 * Al plegar la lista, «Mostrar», «Nueva» y «Buscar» pasan al riel. En ventana angosta la lista se
 * superpone al contenido. Rutinas y Galería solo tienen riel.
 */
export function Sidebar({ showLabel }: { showLabel?: string }): React.JSX.Element {
  const {
    mode,
    setMode,
    settingsOpen,
    personalizationOpen,
    openSettings,
    openPersonalization,
    openSettingsAt,
    toggleSidebar,
    setPaletteOpen
  } = useUi()
  const listCollapsed = useUi(selectListCollapsed)
  const narrow = useUi((s) => s.narrow)
  const t = useT()
  const bindings = useEffectiveBindings()
  const hints = { 'sidebar.toggle': hintText(bindings['sidebar.toggle']), 'settings.toggle': hintText(bindings['settings.toggle']) }
  const serverState = useServer((s) => s.status.state)
  const statusLabel = serverState in STATUS_KEY ? t(STATUS_KEY[serverState as keyof typeof STATUS_KEY]) : serverState
  // Aprobaciones pendientes de Tareas (el mismo dato que alimenta las tarjetas de permiso): punto de aviso en el modo.
  const approvalsPending = useTasks((s) => Object.keys(s.permissions).length > 0)
  const inboxPending = useRoutines(selectInboxPending)
  useEffect(() => syncInbox(), [])
  const themePref = useSettings((s) => s.settings.theme)
  const def = MODES_BY_ID[mode]
  const SidebarContent = def.SidebarContent
  const newHint = hintText(bindings['conversation.new'])
  const searchHint = hintText(bindings['palette.toggle'])
  /** La lista se dibuja solo si el modo tiene una y no está plegada. */
  const listShown = !!SidebarContent && !listCollapsed

  // Al plegar/desplegar con el teclado se desmonta el botón que tiene el foco.
  const sidebarRef = useRef<HTMLDivElement>(null)
  const focusToggle = useRef(false)
  const toggleList = (): void => {
    focusToggle.current = true
    toggleSidebar()
  }
  useLayoutEffect(() => {
    if (!focusToggle.current) return
    focusToggle.current = false
    sidebarRef.current?.querySelector<HTMLButtonElement>('[data-sidebar-toggle]')?.focus()
  }, [listShown])

  const dot = serverState === 'ready' ? 'bg-success' : serverState === 'error' ? 'bg-danger' : 'bg-warning animate-pulse'
  // Tema efectivo desde el AJUSTE (no desde `data-theme`, que useTheme aplica DESPUÉS de dibujar y dejaba el valor un paso atrasado:
  // el segundo clic repetía el mismo tema).
  const prefersDark = (): boolean => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches
  const dark = themePref === 'system' ? prefersDark() : themePref === 'dark'
  const toggleTheme = (): void => {
    const cur = useSettings.getState().settings.theme
    const isDark = cur === 'system' ? prefersDark() : cur === 'dark'
    void useSettings.getState().update({ theme: isDark ? 'light' : 'dark' })
  }

  // Botón principal de la barra: el propio del modo (`sidebarNew`, p. ej. «Nuevo proyecto» en Code) o, si no tiene, la acción «nuevo» de siempre.
  const primaryNew = def.sidebarNew ?? def.newAction
  const NewIcon = mode === 'chat' ? SquarePen : mode === 'code' ? FolderPlus : Plus
  const newAction = (): void => {
    openSettings(false)
    openPersonalization(false)
    primaryNew?.run()
  }
  const goMode = (id: ModeId): void => setMode(id)

  const rail = (
    <aside
      aria-label={t('app.sidebar.aria')}
      data-rail=""
      data-collapsed={listShown ? undefined : ''}
      className="flex h-full shrink-0 flex-col border-r border-border bg-sidebar"
    >
      {/* La franja de arrastre permanece fuera del scroll. Incluso al ampliar la interfaz,
          ningún botón puede desplazarse debajo de los controles nativos del Mac. */}
      <div aria-hidden="true" className="sb-rail-handle drag shrink-0" />
      <div className="sb-rail-body flex min-h-0 flex-1 flex-col items-center overflow-y-auto overflow-x-hidden [scrollbar-width:none]">
        <nav aria-label={t('app.sidebar.mode')} className="flex flex-col items-center">
          {MODES.map((m) => {
            const Icon = modeIcon(m)
            return (
              <RailButton
                key={m.id}
                label={m.label}
                caption={m.id === 'gallery' ? t('gallery.short') : m.label}
                shortcut={hintText(bindings[`mode.${m.id}`])}
                current={m.id === mode && !settingsOpen && !personalizationOpen}
                onClick={() => goMode(m.id)}
                badge={
                  m.id === 'tasks' && approvalsPending
                    ? { label: t('app.sidebar.pendingApproval'), tone: 'bg-warning', testId: 'sidebar-approvals-dot' }
                    : m.id === 'routines' && inboxPending > 0
                      ? {
                          label: t('app.sidebar.inboxPending', { count: inboxPending }),
                          tone: 'bg-accent' as const,
                          testId: 'sidebar-inbox-count',
                          count: inboxPending
                        }
                      : undefined
                }
              >
                <Icon size={20} strokeWidth={1.75} aria-hidden="true" />
              </RailButton>
            )
          })}
        </nav>
        {/* Sin lista visible, lo que vivía en ella pasa al riel: «Mostrar», «Nueva» y «Buscar», separados de los modos por una raya. */}
        {!listShown && (
          <div className="mt-2 flex flex-col items-center border-t border-border pt-2">
            {SidebarContent && (
              <RailButton
                expandsList
                label={showLabel ?? t('app.sidebar.show', { hint: '' })}
                shortcut={hints['sidebar.toggle']}
                onClick={settingsOpen || personalizationOpen ? () => (openSettings(false), openPersonalization(false)) : toggleList}
              >
                <PanelLeftOpen size={18} strokeWidth={1.8} aria-hidden="true" />
              </RailButton>
            )}
            {primaryNew && (
              <RailButton label={primaryNew.label} shortcut={def.sidebarNew ? undefined : newHint} onClick={newAction}>
                <NewIcon size={18} strokeWidth={1.8} aria-hidden="true" />
              </RailButton>
            )}
            <RailButton label={t('app.sidebar.search')} shortcut={searchHint} onClick={() => setPaletteOpen(true)}>
              <Search size={18} strokeWidth={1.8} aria-hidden="true" />
            </RailButton>
          </div>
        )}
        <div className="min-h-2 flex-1" />
        <div className="flex flex-col items-center">
          <RailButton
            label={t('app.sidebar.personalization')}
            pressed={personalizationOpen}
            onClick={() => openPersonalization(!personalizationOpen)}
            testId="sidebar-personalization"
          >
            <Blocks size={18} strokeWidth={1.8} aria-hidden="true" />
          </RailButton>
          <RailButton label={t('app.sidebar.help')} onClick={() => openSettingsAt('shortcuts')}>
            <CircleHelp size={18} strokeWidth={1.8} aria-hidden="true" />
          </RailButton>
          <RailButton label={t('app.sidebar.theme')} onClick={toggleTheme}>
            {dark ? <Sun size={18} strokeWidth={1.8} aria-hidden="true" /> : <Moon size={18} strokeWidth={1.8} aria-hidden="true" />}
          </RailButton>
          <RailButton
            label={t('app.sidebar.settings', { hint: '' })}
            shortcut={hints['settings.toggle']}
            pressed={settingsOpen}
            onClick={() => openSettings(!settingsOpen)}
            // Solo avisa cuando hay un problema o está arrancando (ámbar o rojo): el punto verde parecía «hay algo nuevo» (E13).
            badge={serverState !== 'ready' ? { label: statusLabel, tone: serverState === 'error' ? 'bg-danger' : 'bg-warning' } : undefined}
          >
            <Settings size={18} strokeWidth={1.8} aria-hidden="true" />
          </RailButton>
        </div>
      </div>
    </aside>
  )

  const list = listShown && SidebarContent && (
    <aside
      aria-label={t('app.sidebar.list', { mode: def.label })}
      data-list=""
      data-mode={mode}
      data-floating={narrow ? '' : undefined}
      onKeyDown={
        narrow
          ? (e) => {
              if (e.key === 'Escape' && !e.defaultPrevented) toggleList()
            }
          : undefined
      }
      className={`group/list flex h-full w-[var(--sidebar-width)] shrink-0 flex-col border-r border-border bg-sidebar ${narrow ? 'absolute inset-y-0 left-full z-30 shadow-pop' : ''}`}
    >
      {/* El título se puede arrastrar. Los botones quedan fuera de la zona de arrastre. */}
      <div className="sb-header flex shrink-0 items-center gap-0.5">
        <h2 className="drag flex h-full min-w-0 flex-1 items-center">
          <span className="truncate">{def.label}</span>
        </h2>
        {def.projectAction && platformCaps().nativeDialogs && (
          <IconButton
            label={t('app.sidebar.openFolder')}
            size="sm"
            className="text-subtle opacity-0 transition-opacity duration-[var(--dur-fast)] group-focus-within/list:opacity-100 group-hover/list:opacity-100 focus-visible:opacity-100"
            onClick={() => {
              openSettings(false)
              def.projectAction?.()
            }}
          >
            <FolderPlus size={15} strokeWidth={1.75} />
          </IconButton>
        )}
        {def.projectAction && def.backToProjects && (
          <IconButton
            label={t('app.sidebar.recentProjects')}
            size="sm"
            className="text-subtle opacity-0 transition-opacity duration-[var(--dur-fast)] group-focus-within/list:opacity-100 group-hover/list:opacity-100 focus-visible:opacity-100"
            onClick={() => {
              openSettings(false)
              def.backToProjects?.()
            }}
          >
            <LayoutGrid size={15} strokeWidth={1.75} />
          </IconButton>
        )}
        <IconButton
          label={t('app.sidebar.hide', { hint: hintSuffix(hints['sidebar.toggle']) })}
          size="sm"
          data-sidebar-toggle=""
          aria-expanded="true"
          className="text-fg"
          onClick={toggleList}
        >
          <PanelLeft size={16} strokeWidth={1.75} />
        </IconButton>
      </div>

      <div className="sb-scroll flex min-h-0 flex-1 flex-col">
        <div className="sb-actions flex shrink-0 flex-col">
          {primaryNew && (
            <button
              type="button"
              title={newHint && !def.sidebarNew ? `${primaryNew.label} (${newHint})` : undefined}
              aria-keyshortcuts={(!def.sidebarNew && newHint) || undefined}
              onClick={newAction}
              className="sb-new no-drag flex min-w-0 items-center text-left"
            >
              <NewIcon size={16} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1">{primaryNew.label}</span>
            </button>
          )}

          {/* Buscar: caja con borde que abre la paleta (⌘K). El nombre accesible completo va en `aria-label`. Un modo puede poner su
            propio buscador en el mismo sitio (Tareas: busca sus tareas, con la paleta a un clic en el atajo). */}
          {def.SidebarSearch ? (
            <def.SidebarSearch openPalette={() => setPaletteOpen(true)} paletteHint={searchHint} />
          ) : (
            <button
              type="button"
              aria-label={t('app.sidebar.search')}
              aria-keyshortcuts={searchHint || undefined}
              onClick={() => setPaletteOpen(true)}
              className="sb-search no-drag flex min-w-0 items-center text-left text-ui"
            >
              <Search size={15} strokeWidth={1.8} className="shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{t('app.sidebar.searchShort')}</span>
              {searchHint && (
                <span aria-hidden="true" className="min-w-0 truncate text-meta">
                  {searchHint}
                </span>
              )}
            </button>
          )}
        </div>

        {/* Árbol del modo con su propio scroll. */}
        <div className="sb-tree min-h-0 flex-1 overflow-y-auto pb-2">
          <SidebarTree onClickCapture={() => (settingsOpen && openSettings(false), personalizationOpen && openPersonalization(false))}>
            <ErrorBoundary key={mode} label={def.label}>
              <SidebarContent />
            </ErrorBoundary>
          </SidebarTree>
        </div>

        {/* «Primeros pasos»: tarjeta plegable y discreta, solo mientras la persona no la complete ni la oculte. */}
        <FirstStepsCard />
      </div>

      {/* Pie discreto: estado de la conexión (el punto cambia de color si arranca o falla). */}
      <div className="sb-status flex shrink-0 items-center gap-2.5" title={t('app.sidebar.engineStatus', { status: statusLabel })}>
        <span className={`size-[7px] shrink-0 rounded-full ${dot}`} aria-hidden="true" />
        <span className="min-w-0 truncate">{statusLabel}</span>
      </div>
    </aside>
  )

  // `relative`: ancla de la lista superpuesta en ventana angosta; en flujo normal la lista empuja al contenido.
  return (
    <div ref={sidebarRef} data-sidebar="" className="relative flex h-full shrink-0">
      {rail}
      {list}
    </div>
  )
}
