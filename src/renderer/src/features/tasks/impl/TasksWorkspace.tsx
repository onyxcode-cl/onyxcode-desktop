import { RejectionNotices } from '../../../components/conversation/RejectionNotices'
/**
 * Modo Tareas: tareas autónomas sobre una carpeta de Tareas, ejecutadas por el agente
 * `tasks` en un `opencode serve` dedicado y sandboxeado (sandbox-exec), o por el agente
 * `computer` en un servidor de Control total (control del Mac).
 *
 * Diseño: tareas a la izquierda (barra lateral del shell) · inicio / conversación al centro ·
 * Plan, Entregables y Actividad (o la Consulta lateral) a la derecha (colapsable).
 */
import { IconButton } from '../../../components/IconButton'
import { useUnified, useUnifiedApps } from './unified'
import { DISPLAY_NAME } from '@shared/brand'
import { useControlNote } from './useControlNote'
import { ControlNoteReceipt, OpenControlChat } from './ControlNote'
import { workProgress } from './work-progress'
import { FolderAccessCard } from '../../code/impl/ProjectPicker'
import { choose } from './navigation'
import '../../../app/mobile/switch.css'
import { ErrorNotice } from '../../../components/conversation/ErrorNotice'
import { openExportOptions } from '../../../components/ExportConversation'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  CalendarClock,
  ClipboardCopy,
  FileDown,
  FileText,
  Check,
  Eye,
  FolderOpen,
  Globe,
  IdCard,
  AlertTriangle,
  ListChecks,
  Loader2,
  MessagesSquare,
  MoreHorizontal,
  X,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Wand2,
  Workflow,
  type LucideIcon
} from 'lucide-react'
import type { PermissionRequest } from '@opencode-ai/sdk/v2/client'
import type { BrowserOwner, BrowserToChat } from '@shared/ipc-browser'
import type { TasksDeliverable } from '@shared/ipc-tasks'
import { TASKS_TERMS } from '@shared/tasks-glossary'
import { t as tNow } from '@shared/i18n'
import { doneWarning } from './done-warning'
import { engineStartMessage } from '../../../lib/engine-start-message'
import { useT } from '../../../lib/i18n'
import { faseCompactacion, useFaseCompactacion } from '../../../lib/compactacion'
import { Button } from '../../../components/Button'
import { TranscriptLoader } from '../../../components/TranscriptLoader'
import { BrowserPanel, hasBrowserBridge, onBrowser } from '../../browser'
import { useSessions, type MessageEntry } from '../../../stores/sessions'
import {
  abortBusyTasks,
  abortTask,
  stopIsolatedTask,
  approvePending,
  chooseFolder,
  reopenBlockedFolder,
  selectFolderChecked,
  cancelPending,
  ensureFolderForSend,
  closeSideChat,
  continueInNewTask,
  createSkillFromTask,
  exportTaskConversation,
  restoreTasksFolder,
  openSideChat,
  reveal,
  scheduleActiveTask,
  selectFolder,
  sendControlInstruction,
  sendToTask,
  addPickedElement,
  stopComputerControl
} from './actions'
import { AccessStatus, ComputerPermissionsCard, ControlBanner, FullAccessDialog, VisionModelHint } from './ComputerAccess'
import { PlanAccessCard } from './AppAccessCard'
import { TasksFichaDialog, TasksProjectSeal } from './TasksProjectCard'
import { hasTasksBridge, onTasks } from '../bridge'
import { useFolderDrop } from './useFolderDrop'
import { ConfirmFolderDialog } from './ConfirmFolderDialog'
import { hideRevertedEntries } from './conversation-logic'
import { TasksComposer, type TasksComposerHandle } from './TasksComposer'
import { cancelDictations } from './late-attachments'
import { TasksBackgroundJobsProvider, useTasksBackgroundJobs } from './TasksBackgroundJobs'
import { DeleteGrantHintCard } from './DeleteGrant'
import { SandboxDenialNotice } from './SandboxDenialNotice'
import { isMacPlatform } from '../../../lib/platform'
import { WinConsentHintCard } from './ConsentHint'
import { EscalateCard } from './EscalateCard'
import { MemoryProposalCard } from './MemoryProposalCard'
import { SkillProposalCard } from './SkillProposalCard'
import { InterruptedNotice } from './InterruptedNotice'
import { StallNotice } from './StallNotice'
import { Home } from './Home'
import { NetworkBlockedCards } from './NetworkBlocked'
import { BlockedAppNotices } from './BlockedAppNotice'
import { RestoreNotices } from './RestoreNotices'
import { ApprovalBar } from './PermissionPrompt'
import { QuestionCard } from './QuestionPrompt'
import { backgroundBusyRoots } from '../../code/impl/child-sessions'
import { ProgressPanel } from './ProgressPanel'
import { ProjectPanel } from './ProjectPanel'
import { SideChat } from './SideChat'
import { READING_MODES, useReadingMode, useWorkView, type ReadingMode } from '../../../lib/reading-mode'
import { TaskConversation } from './TaskConversation'
import { StatusIcon } from './TaskList'
import { useSandbox } from './sandbox-store'
import {
  addNetworkBlocked,
  clearUnseen,
  clearViewerRequest,
  disconnect,
  setPanelOpen,
  syncAccessRequests,
  syncAutoMode,
  syncKillState,
  useTasks,
  isPlanPending,
  isUsingComputer
} from './store'
import { DocumentViewerPanel } from './DocumentViewerPanel'
import { effectiveAsideTab, viewerForTask, type AsideTab } from './aside-tab'
import { sdkDir } from './conn-paths'
import {
  extOf,
  formatDuration,
  isTasksSource,
  permissionBelongsTo,
  sessionBelongsTo,
  taskStatus,
  TASK_STATUS_LABEL,
  turnTiming,
  type TaskStatus
} from './util'

const EMPTY: MessageEntry[] = []
const EMPTY_FILES: TasksDeliverable[] = []

/** Ancho del `aside` cuando la pestaña activa es «Navegador» (persistido; Progreso queda fijo). */
const ASIDE_BROWSER_WIDTH_KEY = 'tasks.browserWidth'

function readAsideBrowserWidth(): number {
  try {
    const v = Number(localStorage.getItem(ASIDE_BROWSER_WIDTH_KEY))
    if (v >= 360 && v <= 900) return v
  } catch {
    // sin storage
  }
  return 560
}

const PILL_TONE: Record<TaskStatus, string> = {
  running: 'border-accent/40 bg-accent-soft text-accent',
  waiting: 'border-warning/50 bg-warning/10 text-warning',
  question: 'border-accent/40 bg-accent-soft text-accent',
  done: 'border-border bg-hover text-muted',
  error: 'border-danger/40 bg-danger/10 text-danger',
  idle: 'border-border text-muted',
  using_computer: 'border-accent/40 bg-accent-soft text-accent',
  plan_ready: 'border-warning/50 bg-warning/10 text-warning',
  archived: 'border-border text-muted',
  interrupted: 'border-warning/50 bg-warning/10 text-warning'
}

function StatusPill({ status, title, warn }: { status: TaskStatus; title?: string; warn?: string }): React.JSX.Element {
  // «Terminado con avisos» (W6): sigue siendo `done`, pero en ámbar y con el motivo en el tooltip.
  if (status === 'done' && warn) {
    return (
      <span
        title={title ? `${warn} ${title}` : warn}
        className="flex min-w-0 shrink items-center gap-1.5 overflow-hidden whitespace-nowrap rounded-full border border-warning/50 bg-warning/10 px-2 py-0.5 text-[11px] font-medium text-warning desk:h-6 desk:py-0 desk:pr-2.5 desk:pl-2 desk:text-meta"
      >
        <AlertTriangle size={11} aria-hidden className="shrink-0" />
        <span className="min-w-0 truncate @max-[26rem]:hidden">{tNow('tasks.status.doneWarn')}</span>
      </span>
    )
  }
  return (
    <span
      title={title}
      className={`flex min-w-0 shrink items-center gap-1.5 overflow-hidden whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium desk:h-6 desk:py-0 desk:pr-2.5 desk:pl-2 desk:text-meta ${PILL_TONE[status]}`}
    >
      <StatusIcon status={status} size={11} />
      <span className="min-w-0 truncate @max-[26rem]:hidden">{TASK_STATUS_LABEL[status]}</span>
    </span>
  )
}

/** «Duró 0:42» para la píldora de una tarea terminada; nada si el turno aún no acabó o duró menos de 1 s (F8-B92 / L8). */
function tookTitle(entries: MessageEntry[]): string | undefined {
  const { start, end } = turnTiming(entries)
  if (!start || !end || end - start < 1000) return undefined
  return tNow('tasks.ws.tookTitle', { time: formatDuration(end - start) })
}

/** Cronómetro del turno: solo en vivo mientras trabaja (al terminar, la duración va en el `title` de la píldora). */
function Elapsed({ entries, live }: { entries: MessageEntry[]; live: boolean }): React.JSX.Element | null {
  const t = useT()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [live])
  if (!live) return null
  const { start } = turnTiming(entries)
  if (!start) return null
  const stop = now
  return (
    <span
      className="shrink-0 font-mono text-[11px] text-subtle tabular-nums @max-[30rem]:hidden desk:text-meta"
      title={t('tasks.ws.elapsedTitle')}
    >
      {formatDuration(stop - start)}
    </span>
  )
}

interface MenuItem {
  icon: LucideIcon
  label: string
  hint?: string
  disabled?: boolean
  run: () => void
}

/**
 * Menú «…» de la cabecera de la tarea: exportar, continuar, crear skill, consulta lateral y programar.
 * Accesible con teclado (flechas, Inicio/Fin, Esc devuelve el foco al botón).
 */
function TaskMenu({ items }: { items: MenuItem[] }): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const refs = useRef<Array<HTMLButtonElement | null>>([])

  useEffect(() => {
    if (!open) return
    refs.current.find((el) => el && !el.disabled)?.focus()
    const onDown = (e: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const close = (refocus: boolean): void => {
    setOpen(false)
    if (refocus) btnRef.current?.focus()
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      close(true)
      return
    }
    if (e.key === 'Tab') {
      setOpen(false)
      return
    }
    const enabled = refs.current.filter((el): el is HTMLButtonElement => !!el && !el.disabled)
    if (enabled.length === 0) return
    const idx = enabled.findIndex((el) => el === document.activeElement)
    let next = -1
    if (e.key === 'ArrowDown') next = (idx + 1) % enabled.length
    else if (e.key === 'ArrowUp') next = (idx - 1 + enabled.length) % enabled.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = enabled.length - 1
    if (next >= 0) {
      e.preventDefault()
      enabled[next].focus()
    }
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={btnRef}
        type="button"
        title={t('tasks.ws.menuMore')}
        aria-label={t('tasks.ws.menuMoreAria')}
        aria-haspopup="menu"
        aria-expanded={open}
        className="rounded p-1 hover:bg-hover hover:text-fg desk:grid desk:size-8 desk:place-items-center desk:rounded-ctl desk:p-0 desk:text-muted desk:hover:bg-hover desk:[&_svg]:size-4"
        onClick={() => setOpen((o) => !o)}
      >
        <MoreHorizontal size={15} />
      </button>
      {open && (
        <div
          role="menu"
          aria-label={t('tasks.ws.menuAria')}
          onKeyDown={onKeyDown}
          className="absolute right-0 z-30 mt-1 w-64 rounded-lg border border-border bg-elevated p-1 shadow-lg"
        >
          {items.map((it, i) => {
            const Icon = it.icon
            return (
              <button
                key={it.label}
                ref={(el) => {
                  refs.current[i] = el
                }}
                type="button"
                role="menuitem"
                disabled={it.disabled}
                title={it.hint}
                onClick={() => {
                  close(false)
                  it.run()
                }}
                className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] text-fg hover:bg-hover focus-visible:bg-hover focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40"
              >
                <Icon size={14} className="shrink-0 text-muted" />
                {it.label}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

type FollowUpId = 'again' | 'explain' | 'undo' | 'word' | 'pdf' | 'charts' | 'sum5' | 'polish' | 'save'

function followUpsFor(files: TasksDeliverable[], fullAccess: boolean): FollowUpId[] {
  if (fullAccess) return ['again', 'explain', 'undo']
  const exts = new Set(files.map((f) => extOf(f.path)))
  const out: FollowUpId[] = []
  if (exts.has('md') || exts.has('txt') || exts.has('html')) out.push('word')
  if (exts.has('md') || exts.has('docx') || exts.has('html')) out.push('pdf')
  if (exts.has('csv')) out.push('charts')
  out.push('sum5', 'polish')
  if (files.length === 0) out.push('save')
  return out.slice(0, 5)
}

function FollowUps({ items, onPick }: { items: FollowUpId[]; onPick: (text: string) => void }): React.JSX.Element {
  const t = useT()
  return (
    <div className="flex flex-wrap gap-1.5 pt-1">
      {items.map((id) => (
        <button
          key={id}
          type="button"
          onClick={() => onPick(t(`tasks.ws.fu.${id}.prompt`))}
          className="flex items-center gap-1.5 rounded-full border border-border px-3 py-1 text-xs text-muted transition hover:border-accent/50 hover:bg-accent-soft hover:text-accent desk:h-7 desk:rounded-ctl-sm desk:border-transparent desk:text-ui desk:hover:border-transparent desk:hover:bg-hover desk:hover:text-fg"
        >
          <Sparkles size={11} /> {t(`tasks.ws.fu.${id}`)}
        </button>
      ))}
    </div>
  )
}

function draftLocked(): boolean {
  const phase = faseCompactacion(useTasks.getState().activeTaskId)
  return !!phase && phase !== 'pausada'
}

function TasksWorkspaceContent(): React.JSX.Element {
  const backgroundJobs = useTasksBackgroundJobs()
  const t = useT()
  // Modo unificado: el título de la cabecera no se queda en «Hola, respo…» (ancho mínimo, tope y el título entero al pasar el cursor).
  const unifiedHeader = useUnifiedApps()
  const bridge = hasTasksBridge()
  const folder = useTasks((s) => s.folder)
  const phase = useTasks((s) => s.phase)
  const conn = useTasks((s) => s.conn)
  const rawError = useTasks((s) => s.error)
  const error = engineStartMessage(rawError, t) ?? rawError
  const pending = useTasks((s) => s.pendingApproval)
  const activeId = useTasks((s) => s.activeTaskId)
  const chatStatus = useTasks((s) => s.chatStatus)
  const waitingForReply = chatStatus?.state === 'waiting' && (!chatStatus.sessionId || chatStatus.sessionId === activeId)
  const controlChat = !!activeId && (chatStatus?.state === 'active' || chatStatus?.state === 'waiting')
  const compaction = useFaseCompactacion(activeId)
  const compacting = !!compaction
  const folderDrop = useFolderDrop(bridge && (!compaction || compaction === 'pausada'))
  const permissions = useTasks((s) => s.permissions)
  const questions = useTasks((s) => s.questions)
  const panelOpen = useTasks((s) => s.panelOpen)
  const files = useTasks((s) => (activeId ? (s.deliverables[activeId] ?? EMPTY_FILES) : EMPTY_FILES))
  const sessions = useSessions((s) => s.sessions)
  const session = activeId ? sessions[activeId] : undefined
  const allEntries = useSessions((s) => (activeId ? (s.messages[activeId] ?? EMPTY) : EMPTY))
  const run = useSessions((s) => (activeId ? s.status[activeId] : undefined))
  // Solo para el ESTADO visible de la tarea: si sus ayudantes en segundo plano siguen trabajando, no figura «lista». El compositor
  // (enviar / detener) sigue usando `run` de la propia sesión para no impedir escribir mientras ellos trabajan.
  const helpersWorking = useSessions(
    (s) =>
      !!activeId &&
      backgroundBusyRoots({ sessions: s.sessions, status: s.status, messages: s.messages, errors: s.errors }).includes(activeId)
  )
  const interrupted = useTasks((s) => (activeId ? !!s.interrupted[activeId] : false))
  const taskError = useSessions((s) => (activeId ? s.errors[activeId] : null))
  const requestedFullAccess = useTasks((s) => s.fullAccess)
  const sideChat = useTasks((s) => s.sideChat)
  // «Editar y reintentar» deja los mensajes deshechos en la lista hasta el siguiente prompt: se ocultan.
  const revertMessageID = session?.revert?.messageID
  const entries = useMemo(() => hideRevertedEntries(allEntries, revertMessageID), [allEntries, revertMessageID])
  const [sendError, setSendError] = useState<unknown>(null)
  const [note, setNote] = useState<string | null>(null)
  const fullAccess = conn?.fullAccess === true
  // Navegador integrado del `aside`: pestaña "Progreso | Navegador" y ancho redimensionable.
  const composerRef = useRef<TasksComposerHandle>(null)
  useEffect(() => cancelDictations, [])
  const [asideTab, setAsideTab] = useState<AsideTab>('progress')
  const [fichaOpen, setFichaOpen] = useState(false)
  const readingMode = useWorkView('code')
  const [browserMounted, setBrowserMounted] = useState(false)
  const [browserWidth, setBrowserWidth] = useState(readAsideBrowserWidth)
  const asideDrag = useRef<{ x: number; w: number } | null>(null)
  const browserOwner: BrowserOwner | null = folder ? { kind: 'tasks', folder } : null
  // Visor de documentos (Fase 0 del plan del visor): `Deliverables.tsx` pide abrir un archivo con
  // `requestViewerOpen`; acá se cambia a la pestaña y se monta el panel.
  const viewerRaw = useTasks((s) => s.viewerRequest)
  const viewerRequest = viewerForTask(viewerRaw, activeId)
  // Si el visor o el navegador desaparecen con su pestaña elegida, el panel vuelve a Progreso en vez de quedarse en blanco.
  const tab = effectiveAsideTab(asideTab, { viewer: !!viewerRequest, browser: !!browserOwner })
  useEffect(() => {
    if (viewerRequest) {
      // La apertura automática (`auto`) no le quita el navegador integrado a quien lo está usando.
      setAsideTab((tab) => (viewerRequest.auto && tab === 'browser' ? tab : 'viewer'))
      setPanelOpen(true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewerRequest?.nonce])
  const closeViewer = (): void => {
    clearViewerRequest()
    setAsideTab('progress')
  }

  /** «Añadir al chat» del navegador integrado: inserta el texto en el compositor (v1 sin imagen). */
  const addPageToComposer = (item: BrowserToChat): void => {
    if (draftLocked()) return
    const current = useTasks.getState().draft
    useTasks.setState({ draft: current ? `${current}\n\n${item.text}` : item.text })
    composerRef.current?.focus()
  }

  const onAsideResizeDown = (e: React.PointerEvent): void => {
    asideDrag.current = { x: e.clientX, w: browserWidth }
    ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
  }
  const onAsideResizeMove = (e: React.PointerEvent): void => {
    if (!asideDrag.current) return
    const next = Math.min(900, Math.max(360, asideDrag.current.w + (asideDrag.current.x - e.clientX)))
    setBrowserWidth(next)
  }
  const onAsideResizeUp = (): void => {
    asideDrag.current = null
    try {
      localStorage.setItem(ASIDE_BROWSER_WIDTH_KEY, String(browserWidth))
    } catch {
      // sin storage
    }
  }
  const busy = !!run && run !== 'idle'
  // Solo sesiones de un servidor de Tareas (F6-B1, F7-B37): no cuenta Code/Chat (origen principal), pero sí el otro servidor de Tareas.
  const folderBusy = useSessions((s) =>
    Object.keys(s.status).some(
      (id) => s.status[id] !== 'idle' && !!folder && s.sessions[id]?.directory === sdkDir(folder) && isTasksSource(s.sessionSource[id])
    )
  )

  // Carga inicial: carpetas autorizadas y reconexión a la última usada.
  useEffect(() => {
    if (bridge) void restoreTasksFolder()
  }, [bridge])

  // Windows: el arranque se pospuso porque el entorno aislado necesitaba instalarse/actualizarse; al quedar listo se reconecta solo.
  const awaitingSandbox = useTasks((s) => s.awaitingSandbox)
  const sandboxReady = useSandbox((s) => s.status?.state === 'ready' && s.status.setup?.running !== true)
  useEffect(() => {
    if (!awaitingSandbox || !sandboxReady) return
    const st = useTasks.getState()
    useTasks.setState({ awaitingSandbox: false })
    if (st.folder && st.phase === 'idle') void selectFolder(st.folder)
  }, [awaitingSandbox, sandboxReady])

  // Si el servidor de la carpeta se cae, mostrar el error (con "Reintentar").
  useEffect(
    () =>
      onTasks('tasks:server', (info) => {
        const st = useTasks.getState()
        if (!info.fullAccess && info.denials) {
          useTasks.setState((s) => ({
            sandboxDenials: { ...s.sandboxDenials, [info.folder]: info.denials! },
            denialMonitorUnavailable: { ...s.denialMonitorUnavailable, [info.folder]: info.denialMonitorUnavailable === true }
          }))
        }
        const sameServer = (info.fullAccess ?? false) === (st.conn?.fullAccess ?? false)
        if (info.folder === st.folder && sameServer && info.state === 'error' && st.phase === 'ready') {
          disconnect()
          useTasks.setState({ phase: 'error', error: info.error ?? tNow('tasks.ws.serverStopped') })
        }
      }),
    []
  )

  // Control del Mac: última acción del agente y parada (botón Detener o atajo global ⌘⇧Esc).
  // La parada (abortar sesiones, matar helpers) la ejecuta el proceso principal; aquí solo se
  // refleja su estado (`syncKillState` se suscribe a `computer:killState` una vez).
  useEffect(() => {
    void syncKillState()
    syncAccessRequests()
    // Modo auto (Lote C): sin esto, `useTasks().autoMode` nunca se rellena y el chip del
    // compositor y la vía rápida de `permission.asked` quedan muertos aunque esté activo en Ajustes.
    syncAutoMode()
    const offAction = onTasks('computer:action', (ev) => {
      // Las capturas automáticas (`auto`) las hace la app sola al aprobar el plan: no son «el agente usando el Mac».
      const state = useTasks.getState()
      if (!ev.auto && (state.conn?.fullAccess || state.chatStatus.state === 'active')) useTasks.setState({ lastAction: ev })
    })
    const offStopped = onTasks('computer:stopped', (ev) => {
      if (!useTasks.getState().conn?.fullAccess) return
      useTasks.setState({ controlStoppedAt: ev.at || Date.now() })
      void abortBusyTasks()
    })
    return () => {
      offAction()
      offStopped()
    }
  }, [])

  // Proxy de egress: el servidor sandboxeado bloqueó una conexión de red durante una tarea.
  useEffect(() => onTasks('tasks:networkBlocked', (ev) => addNetworkBlocked(ev)), [])

  // Navegador integrado: mantiene la pestaña montada tras la primera visita (como la Terminal de Code).
  useEffect(() => {
    if (asideTab === 'browser') setBrowserMounted(true)
  }, [asideTab])

  // El agente (o una tarjeta de aprobación) pide mostrar la pestaña del navegador, sin robar el foco.
  useEffect(() => {
    if (!hasBrowserBridge()) return
    return onBrowser('browser:reveal', (ev) => {
      if (ev.owner.kind !== 'tasks' || ev.owner.folder !== useTasks.getState().folder) return
      setPanelOpen(true)
      setAsideTab('browser')
    })
  }, [])

  // «Añadir al chat» desde la ventana «Navegador» aparte (sin compositor propio): main lo reenvía aquí.
  useEffect(() => {
    if (!hasBrowserBridge()) return
    return onBrowser('browser:toChat', (item) => {
      if (item.owner.kind !== 'tasks' || item.owner.folder !== useTasks.getState().folder) return
      addPageToComposer(item)
    })
  }, [])

  // «Seleccionar elemento» (en el panel o en la ventana «Navegador» aparte): el elemento queda como chip en el compositor.
  useEffect(() => {
    if (!hasBrowserBridge()) return
    return onBrowser('browser:picked', ({ owner, element }) => {
      if (owner.kind !== 'tasks' || owner.folder !== useTasks.getState().folder || draftLocked()) return
      addPickedElement(element)
      composerRef.current?.focus()
    })
  }, [])

  // ⌘⇧Esc con la ventana enfocada (el main registra además el atajo global).
  useEffect(() => {
    if (!fullAccess) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && e.shiftKey && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        void stopComputerControl()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [fullAccess])

  // La tarea activa se considera "vista" al volver a la ventana.
  useEffect(() => {
    const onFocus = (): void => {
      const id = useTasks.getState().activeTaskId
      if (id) clearUnseen(id)
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  const pendingForTask: PermissionRequest[] = useMemo(
    () => (activeId ? Object.values(permissions).filter((p) => permissionBelongsTo(p, activeId, sessions)) : []),
    [permissions, activeId, sessions]
  )
  const pendingQuestionsForTask = useMemo(
    () => (activeId ? Object.values(questions).filter((q) => sessionBelongsTo(q.sessionID, activeId, sessions)) : []),
    [questions, activeId, sessions]
  )

  const controlBlocked = useTasks((s) => !!s.accessRequest || s.controlStoppedAt != null)
  const canInstruct =
    !!activeId &&
    chatStatus?.state === 'active' &&
    chatStatus.sessionId === activeId &&
    run === 'busy' &&
    phase === 'ready' &&
    !compacting &&
    !controlBlocked &&
    !interrupted &&
    !pendingForTask.length &&
    !pendingQuestionsForTask.length
  const control = useControlNote(activeId, canInstruct && !taskError)
  const update = useTasks((s) => (activeId ? s.todoUpdates[activeId] : undefined))
  const progress = useMemo(() => (control.compact ? workProgress(entries, update) : null), [control.compact, entries, update])
  const [receipt, setReceipt] = useState<{ id: string; text: string } | null>(null)
  useEffect(() => {
    if (!controlChat || receipt?.id !== activeId) setReceipt(null)
  }, [activeId, controlChat, receipt])

  const status = activeId
    ? taskStatus({
        run: helpersWorking && (!run || run === 'idle') ? 'busy' : run,
        waiting: pendingForTask.length > 0,
        hasQuestion: pendingQuestionsForTask.length > 0,
        error: taskError,
        entries,
        usingComputer: isUsingComputer(activeId),
        planPending: isPlanPending(activeId),
        interrupted
      })
    : 'idle'

  // «Terminado con avisos» (W6): plan sin terminar o entregable pedido que no existe.
  const storeTodosForWarn = useTasks((s) => (activeId ? s.todos[activeId] : undefined))
  const filesForWarn = useTasks((s) => (activeId ? s.deliverables[activeId] : undefined))
  const doneWarn = useMemo(() => {
    if (status !== 'done') return undefined
    const w = doneWarning({ entries, update, storeTodos: storeTodosForWarn ?? [], files: filesForWarn })
    if (!w) return undefined
    return w.kind === 'plan'
      ? tNow('tasks.ws.warnPlan', { n: w.left })
      : tNow('tasks.ws.warnDeliverable', { types: w.types.map((x) => `.${x}`).join(', ') })
  }, [status, entries, update, storeTodosForWarn, filesForWarn])

  // La Consulta lateral pertenece a una tarea: al cambiar de tarea se cierra.
  useEffect(() => {
    const side = useTasks.getState().sideChat
    if (side && side.taskId !== activeId) closeSideChat()
  }, [activeId])

  // Aviso breve tras una acción del menú (p. ej. la ruta del Markdown exportado).
  useEffect(() => {
    if (!note) return
    const timer = setTimeout(() => setNote(null), 6000)
    return () => clearTimeout(timer)
  }, [note])

  /** Ejecuta una acción del menú mostrando sus errores junto a la conversación. */
  const guarded = (fn: () => Promise<void> | void): void => {
    setSendError(null)
    setNote(null)
    Promise.resolve()
      .then(fn)
      .catch((err: unknown) => setSendError(err))
  }

  const modeLabel: Record<ReadingMode, string> = {
    summary: t('code.reading.summary'),
    normal: t('code.reading.normal'),
    detailed: t('code.reading.detailed')
  }
  const menuItems: MenuItem[] = activeId
    ? [
        ...(folder ? [{ icon: IdCard, label: t('project.card.title'), run: () => setFichaOpen(true) }] : []),
        ...(folder ? [{ icon: FolderOpen, label: t('tasks.ws.openFinder'), run: () => void reveal(folder) }] : []),
        ...READING_MODES.map((m: ReadingMode) => ({
          icon: readingMode === m ? Check : Eye,
          label: modeLabel[m],
          run: () => useReadingMode.getState().setView('code', m)
        })),
        { icon: ClipboardCopy, label: t('conv.export.copy'), run: () => void exportTaskConversation(activeId, 'copy') },
        { icon: FileText, label: t('conv.export.saveMd'), run: () => void exportTaskConversation(activeId, 'md') },
        { icon: FileDown, label: t('conv.export.savePdf'), run: () => void exportTaskConversation(activeId, 'pdf') },
        { icon: SlidersHorizontal, label: t('conv.export.options'), run: () => openExportOptions() },
        {
          icon: Workflow,
          label: t('tasks.ws.continue'),
          hint: t('tasks.ws.continueHint'),
          disabled: phase !== 'ready',
          run: () => guarded(() => continueInNewTask(activeId))
        },
        {
          icon: Wand2,
          label: t('tasks.ws.createSkill'),
          hint: t('tasks.ws.createSkillHint'),
          disabled: phase !== 'ready' || busy,
          run: () => guarded(() => createSkillFromTask(activeId))
        },
        {
          icon: MessagesSquare,
          label: TASKS_TERMS.sideChat,
          hint: t('tasks.ws.sideHint'),
          disabled: phase !== 'ready',
          run: () => openSideChat(activeId)
        },
        {
          icon: CalendarClock,
          label: t('tasks.ws.schedule'),
          hint: t('tasks.ws.scheduleHint'),
          run: () => guarded(() => scheduleActiveTask())
        }
      ]
    : []

  const send = async (text: string): Promise<void> => {
    setSendError(null)
    const origin = useTasks.getState()
    let destination = origin
    const sameComposer = (): boolean => {
      const now = useTasks.getState()
      return now.activeTaskId === destination.activeTaskId && now.folder === destination.folder && now.conn === destination.conn
    }
    try {
      if (canInstruct && activeId) {
        const accepted = await sendControlInstruction(activeId, text)
        if (!sameComposer()) return
        if (!accepted) setSendError(new Error(t('tasksComputer.note.unavailable')))
        else setReceipt({ id: activeId, text })
        return
      }
      if (!(await ensureFolderForSend())) return
      if (origin.folder ? !sameComposer() : useTasks.getState().folder !== useUnified.getState().chatFolder) return
      destination = useTasks.getState()
      if (destination.activeTaskId !== origin.activeTaskId) return
      await sendToTask(text)
    } catch (err) {
      if (sameComposer()) setSendError(err)
    }
  }

  const stop = (): void => void (fullAccess ? stopComputerControl() : unifiedHeader ? stopIsolatedTask() : abortTask())

  // Si estaba leyendo mensajes antiguos, la pregunta puede quedar fuera de la vista. Mostrarla
  // una vez, sin enfocar el editor ni interrumpir la lectura al llegar nuevos mensajes.
  const questionId = waitingForReply ? pendingQuestionsForTask[0]?.id : undefined
  useEffect(() => {
    if (!questionId) return
    const frame = requestAnimationFrame(() => document.getElementById('question-' + questionId)?.scrollIntoView({ block: 'nearest' }))
    return () => cancelAnimationFrame(frame)
  }, [questionId])

  if (!bridge) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-sm text-danger">
        <AlertCircle size={16} className="mr-2" /> {t('tasks.ws.noBridge')}
      </div>
    )
  }

  const phaseBanners = (
    <>
      {phase === 'ready' && requestedFullAccess && conn && !conn.fullAccess && (
        <div className="mx-auto mt-3 flex w-full max-w-3xl items-start gap-2 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
          <AlertCircle size={16} className="mt-0.5 shrink-0" />
          {t('tasks.ws.noFull')}
        </div>
      )}
      {phase === 'error' && folder && (
        <div className="mx-auto mt-3 flex w-full max-w-3xl items-start gap-2 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
          <AlertCircle size={16} className="mt-0.5 shrink-0" />
          <span className="min-w-0 flex-1 break-words whitespace-pre-wrap">{error}</span>
          <Button variant="ghost" onClick={() => void selectFolderChecked(folder)}>
            <RefreshCw size={14} /> {t('tasks.ws.retry')}
          </Button>
        </div>
      )}
      {error && !(phase === 'error' && folder) && (
        <div
          role="alert"
          className="mx-auto mt-3 flex w-full max-w-3xl items-start gap-2 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger"
        >
          <AlertCircle size={16} className="mt-0.5 shrink-0" />
          <span className="min-w-0 flex-1 break-words whitespace-pre-wrap">{error}</span>
          <Button variant="ghost" onClick={() => useTasks.setState({ error: null })}>
            {t('tasks.ws.close')}
          </Button>
        </div>
      )}
    </>
  )

  const sideOpen = !!activeId && sideChat?.taskId === activeId
  const showPanel = !!activeId && panelOpen && !sideOpen

  return (
    <div
      data-control-chat={controlChat ? '' : undefined}
      data-control-note={control.compact ? '' : undefined}
      className="relative flex h-full min-h-0"
      {...folderDrop.handlers}
    >
      {folderDrop.dragging && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-card border-2 border-dashed border-accent bg-accent-soft/70 text-sm font-medium text-accent"
        >
          {t('tasks.drop.hint')}
        </div>
      )}
      {/* Centro */}
      <div ref={control.body} data-control-body="" className="flex min-w-0 flex-1 flex-col">
        {activeId && (
          <header
            data-task-title=""
            className={`flex h-12 min-w-0 shrink-0 items-center gap-2.5 border-b border-border px-4 desk:@container desk:pl-[calc(var(--header-inset,0px)+16px)] ${sideOpen ? '' : showPanel ? ' desk:pr-[calc(var(--controls-inset,0px)+16px)] desk:lg:pr-4' : ' desk:pr-[calc(var(--controls-inset,0px)+16px)]'}`}
          >
            {(phase === 'ready' || phase === 'error') && (
              <>
                <AccessStatus />
                <span className="text-subtle" aria-hidden>
                  /
                </span>
              </>
            )}
            <span
              className="min-w-0 shrink truncate text-sm font-medium"
              data-conversation-title=""
              title={unifiedHeader ? session?.title || t('tasks.ws.untitled') : session?.title}
            >
              {session?.title || t('tasks.ws.untitled')}
            </span>
            <StatusPill status={status} warn={doneWarn} title={busy ? undefined : tookTitle(entries)} />
            <Elapsed entries={entries} live={busy} />
            <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-muted">
              {phase === 'starting' && <Loader2 size={12} className="animate-spin" />}
              {(phase === 'ready' || phase === 'error') && <TasksProjectSeal busy={folderBusy} iconOnly />}
              {/* Los paneles, en una sola cápsula; lo demás va en «⋯» (igual que en Code). */}
              <div
                role="group"
                aria-label={t('a11y.sidePanel')}
                className={`flex items-center gap-0.5 rounded-xl border border-border bg-elevated/60 p-0.5${panelOpen && !sideOpen ? ' lg:hidden' : ''}`}
              >
                {[
                  { id: 'progress' as const, icon: ListChecks, label: t('tasks.ws.progress') },
                  ...(hasBrowserBridge() ? [{ id: 'browser' as const, icon: Globe, label: t('code.panel.browser') }] : [])
                ].map((p) => {
                  const on = panelOpen && !sideOpen && tab === p.id
                  return (
                    <button
                      key={p.id}
                      type="button"
                      title={
                        p.id === 'progress' && backgroundJobs?.liveCount
                          ? `${p.label} · ${t('code.bg.count', { count: backgroundJobs.liveCount })}`
                          : p.label
                      }
                      aria-label={
                        p.id === 'progress' && backgroundJobs?.liveCount
                          ? `${p.label} · ${t('code.bg.count', { count: backgroundJobs.liveCount })}`
                          : p.label
                      }
                      aria-pressed={on}
                      className={`no-drag inline-flex h-7 min-w-8 items-center justify-center rounded-lg px-1.5 transition-colors ${on ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-hover hover:text-fg'}`}
                      onClick={() => {
                        if (sideOpen) closeSideChat()
                        if (p.id === 'progress' && backgroundJobs?.liveCount) {
                          setAsideTab('progress')
                          setPanelOpen(true)
                          backgroundJobs.requestFocus()
                        } else if (on) setPanelOpen(false)
                        else {
                          setAsideTab(p.id)
                          setPanelOpen(true)
                        }
                      }}
                    >
                      <p.icon size={16} />
                      {p.id === 'progress' && !!backgroundJobs?.liveCount && (
                        <span
                          data-testid="tasks-jobs-indicator"
                          className="ml-1 rounded-full bg-accent-soft px-1.5 text-meta font-medium tabular-nums text-accent"
                        >
                          {backgroundJobs.liveCount}
                        </span>
                      )}
                    </button>
                  )
                })}
                {folder && (
                  <button
                    type="button"
                    title={t('tasks.ws.openFinder')}
                    aria-label={t('tasks.ws.openFinder')}
                    className="no-drag inline-flex h-7 min-w-8 items-center justify-center rounded-lg px-1.5 text-muted transition-colors hover:bg-hover hover:text-fg"
                    onClick={() => void reveal(folder)}
                  >
                    <FolderOpen size={16} />
                  </button>
                )}
              </div>
              <TaskMenu items={menuItems} />
            </span>
          </header>
        )}

        <ControlBanner
          collapse={control.collapse}
          note={
            progress
              ? {
                  flip: control.flip,
                  elapsed: <Elapsed entries={entries} live={busy} />,
                  completed: progress.done,
                  total: progress.total
                }
              : undefined
          }
        />
        {phaseBanners}
        {fichaOpen && <TasksFichaDialog busy={folderBusy} onClose={() => setFichaOpen(false)} />}

        {activeId ? (
          <>
            {!control.compact && <ComputerPermissionsCard />}
            <TranscriptLoader sessionId={activeId} />
            <TaskConversation
              compact={control.compact}
              taskId={activeId}
              entries={entries}
              busy={busy}
              error={taskError}
              waitingForReply={waitingForReply || pendingQuestionsForTask.length > 0}
              permissions={pendingForTask}
              footer={
                <>
                  {activeId && folder && <RejectionNotices mode="tasks" directory={folder} sessionID={activeId} />}
                  {activeId && busy && !compacting && <StallNotice taskId={activeId} />}
                  {activeId && !busy && <InterruptedNotice taskId={activeId} />}
                  {activeId && <RestoreNotices taskId={activeId} />}
                  {activeId && <NetworkBlockedCards taskId={activeId} />}
                  {activeId && <BlockedAppNotices taskId={activeId} />}
                  {!fullAccess && isMacPlatform() && <SandboxDenialNotice />}
                  {!fullAccess && <DeleteGrantHintCard key={`grant-${activeId}`} entries={entries} />}
                  {!fullAccess && <WinConsentHintCard key={`consent-${activeId}`} entries={entries} />}
                  {!fullAccess && status === 'done' && activeId && (
                    <EscalateCard key={`escalate-${activeId}`} taskId={activeId} entries={entries} />
                  )}
                  {status === 'done' && activeId && (
                    <MemoryProposalCard key={`memory-${activeId}`} taskId={activeId} entries={entries} folder={folder} />
                  )}
                  {status === 'done' && activeId && (
                    <SkillProposalCard key={`skill-${activeId}`} taskId={activeId} entries={entries} folder={folder} />
                  )}
                  {pendingQuestionsForTask.map((q) => (
                    <QuestionCard key={q.id} request={q} />
                  ))}
                  {status === 'done' && entries.length > 0 && (
                    <FollowUps items={followUpsFor(files, fullAccess)} onPick={(text) => void send(text)} />
                  )}
                </>
              }
            />
            <div data-task-approvals="">
              <PlanAccessCard />
              <ApprovalBar requests={pendingForTask} />
            </div>
            {sendError != null && (
              <div className="mx-auto mb-2 w-full max-w-3xl px-6">
                <ErrorNotice error={sendError} />
              </div>
            )}
            {note && (
              <p role="status" className="mx-auto mb-2 w-full max-w-3xl px-6 text-xs break-all text-muted">
                {note}
              </p>
            )}
            {!control.compact && <VisionModelHint />}
            {control.compact && receipt?.id === activeId && <ControlNoteReceipt text={receipt.text} />}
            <TasksComposer
              ref={composerRef}
              onSend={send}
              compact={control.compact}
              allowInstruction={canInstruct}
              onAbort={stop}
              busy={busy}
              disabled={phase !== 'ready'}
              hideModelNotice={status === 'done'}
              autoFocusKey={activeId}
              placeholder={
                canInstruct
                  ? t('tasksComputer.note.write', { app: DISPLAY_NAME })
                  : waitingForReply
                    ? t('tasks.ws.phWaiting')
                    : busy
                      ? t('tasks.ws.phWorking')
                      : t('tasks.ws.phReply')
              }
            />
            {control.compact && <OpenControlChat expand={control.expand} />}
          </>
        ) : (
          <Home onSend={send} onAbort={stop} sendError={sendError} folderBusy={folderBusy} />
        )}
      </div>

      {/* Derecha: Consulta lateral, o bien Plan · Entregables · Actividad */}
      {sideOpen && <SideChat key={activeId} />}
      {showPanel && (
        <aside
          aria-label={t('a11y.sidePanel')}
          className="relative hidden shrink-0 flex-col border-l border-border lg:flex desk:border-l-transparent desk:bg-sidebar"
          // El chat conserva 22 rem: con la ventana estrecha el panel cede espacio.
          style={{ width: tab === 'browser' || tab === 'viewer' ? browserWidth : 320, maxWidth: 'calc(100% - 22rem)' }}
        >
          {(tab === 'browser' || tab === 'viewer') && (
            <div
              onPointerDown={onAsideResizeDown}
              onPointerMove={onAsideResizeMove}
              onPointerUp={onAsideResizeUp}
              className="absolute top-0 bottom-0 left-0 z-10 w-2 cursor-col-resize hover:bg-accent/20"
            />
          )}
          <div className="flex h-12 shrink-0 items-center gap-1 border-b border-border px-3 text-sm font-medium desk:border-b-transparent desk:pr-[calc(var(--controls-inset,0px)+12px)]">
            <div className="contents desk:inline-flex desk:gap-0.5">
              <button
                type="button"
                onClick={() => {
                  setAsideTab('progress')
                  if (backgroundJobs?.liveCount) backgroundJobs.requestFocus()
                }}
                title={t('tasks.ws.progress')}
                aria-label={t('tasks.ws.progress')}
                className={`flex items-center rounded-md px-2.5 py-1 text-xs font-medium transition desk:h-7 desk:shrink-0 desk:rounded-ctl-sm desk:py-0 desk:px-2.5 desk:text-ui ${
                  tab === 'progress' ? 'bg-active text-fg' : 'text-muted hover:bg-hover hover:text-fg'
                }`}
              >
                <ListChecks size={16} className="hidden desk:block" />
                <span className="inline desk:hidden">{t('tasks.ws.progress')}</span>
                {!!backgroundJobs?.liveCount && (
                  <span className="ml-1 rounded-full bg-accent-soft px-1.5 text-meta font-medium tabular-nums text-accent">
                    {backgroundJobs.liveCount}
                  </span>
                )}
              </button>
              {hasBrowserBridge() && (
                <button
                  type="button"
                  onClick={() => setAsideTab('browser')}
                  disabled={!browserOwner}
                  title={TASKS_TERMS.browser}
                  aria-label={TASKS_TERMS.browser}
                  className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition disabled:opacity-40 desk:h-7 desk:shrink-0 desk:rounded-ctl-sm desk:py-0 desk:px-2.5 desk:text-ui ${
                    tab === 'browser' ? 'bg-active text-fg' : 'text-muted hover:bg-hover hover:text-fg'
                  }`}
                >
                  <Globe size={16} /> <span className="inline desk:hidden">{TASKS_TERMS.browser}</span>
                </button>
              )}
              {viewerRequest && (
                <button
                  type="button"
                  onClick={() => setAsideTab('viewer')}
                  title={t('viewer.tab')}
                  aria-label={t('viewer.tab')}
                  className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition desk:h-7 desk:shrink-0 desk:rounded-ctl-sm desk:py-0 desk:px-2.5 desk:text-ui ${
                    tab === 'viewer' ? 'bg-active text-fg' : 'text-muted hover:bg-hover hover:text-fg'
                  }`}
                >
                  <FileText size={16} /> <span className="inline desk:hidden">{t('viewer.tab')}</span>
                </button>
              )}
            </div>
            <span className="ml-auto flex items-center gap-0.5">
              <IconButton size="sm" label={t('tasks.ws.hidePanel')} onClick={() => setPanelOpen(false)}>
                <X size={14} />
              </IconButton>
            </span>
          </div>
          <div className={`min-h-0 flex-1 ${tab === 'progress' ? 'flex flex-col' : 'hidden'}`}>
            <ProgressPanel sessionID={activeId} busy={busy} />
          </div>
          {browserOwner && browserMounted && (
            <div className={`min-h-0 flex-1 ${tab === 'browser' ? 'flex flex-col' : 'hidden'}`}>
              <BrowserPanel owner={browserOwner} product="tasks" visible={tab === 'browser'} onAddToChat={addPageToComposer} />
            </div>
          )}
          {viewerRequest && (
            <div className={`min-h-0 flex-1 ${tab === 'viewer' ? 'flex flex-col' : 'hidden'}`}>
              <DocumentViewerPanel key={viewerRequest.nonce} path={viewerRequest.path} visible={tab === 'viewer'} onClose={closeViewer} />
            </div>
          )}
        </aside>
      )}

      <FullAccessDialog />
      <ProjectPanel />

      <FolderAccessCard owner="tasks" onOpen={reopenBlockedFolder} place={choose} onPickOther={() => void chooseFolder()} />
      {pending && <ConfirmFolderDialog folder={pending} onConfirm={() => void approvePending()} onCancel={cancelPending} />}
    </div>
  )
}

export function TasksWorkspace(): React.JSX.Element {
  return (
    <TasksBackgroundJobsProvider>
      <TasksWorkspaceContent />
    </TasksBackgroundJobsProvider>
  )
}

export default TasksWorkspace
