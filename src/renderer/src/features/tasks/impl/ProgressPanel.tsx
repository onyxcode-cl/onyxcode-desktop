/**
 * Panel derecho: «En vivo» (última captura y acción mientras la tarea usa el Mac), Plan (todos en
 * vivo, «Paso X de Y»), Entregables (con vista previa), Contexto (herramientas, archivos y conectores
 * usados, con scroll a la conversación), Programada (rutina vinculada, con enlace a la sesión de
 * cada ejecución) y Actividad agrupada por paso.
 */
import { HelperModelNote } from '../../../components/conversation/HelperModelNote'
import { useEffect, useMemo, useState } from 'react'
import { friendlyToolError, isInternalAccessNoise, isPlanGateText } from '../../../lib/plan-gate'
import type { Todo, ToolPart } from '@opencode-ai/sdk/v2/client'
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Circle,
  CircleX,
  FileInput,
  FileOutput,
  FilePlus2,
  Gauge,
  FileSearch,
  Globe,
  ListChecks,
  Loader2,
  MonitorCog,
  MousePointerClick,
  Package,
  Plug,
  RefreshCw,
  Sparkles,
  Terminal,
  Activity,
  type LucideIcon
} from 'lucide-react'
import type { TasksDeliverable, RoutineRunRecord, ScheduledRoutine } from '@shared/ipc-tasks'
import { derivePlan } from '../../code/impl/plan-logic'
import { useT } from '../../../lib/i18n'
import { cw } from '../bridge'
import { ChangesSection } from './ChangesPanel'
import { Section } from './PanelSection'
import { useSessions, type MessageEntry } from '../../../stores/sessions'
import { openTaskAnywhere } from './actions'
import { ScreenshotThumbs } from './ComputerAccess'
import { TasksProjectCard } from './TasksProjectCard'
import { isChatFolderForDisplay, useUnifiedApps } from './unified'
import { ReorderableCards } from '../../../components/ReorderableCards'
import { TasksBackgroundJobs } from './TasksBackgroundJobs'
import { ContextDetail } from '../../../components/ContextDetail'
import { UsageMeter } from '../../../components/UsageMeter'
import { useModeModel } from '../../settings/preferences'
import { describeAction, toolImages } from './computer-tools'
import { STEP_TONE, formatStepDuration, stepDurationMs, stepKind, stepStartedAt, type StepKind } from './tool-look'
import { DeliverableList } from './Deliverables'
import { requestScrollToPart } from './scroll'
import { showPath } from './conn-paths'
import { currentTasksModel, isUsingComputer, refreshDeliverables, useTasks } from './store'
import { turnEntries, turnTodos, workProgress } from './work-progress'
import { buildContext, friendlyTool, groupActivityBySteps, relTime, type ContextItem } from './util'

const EMPTY_TODOS: Todo[] = []
const EMPTY_FILES: TasksDeliverable[] = []
const EMPTY_ENTRIES: MessageEntry[] = []

/**
 * `live`: la tarea está trabajando ahora. Un paso «en curso» de una tarea que YA PARÓ (el agente terminó o se detuvo sin cerrarlo) no gira:
 * se muestra como un paso pendiente, para que la pantalla no parezca seguir trabajando.
 */
export function TodoIcon({ status, live = true }: { status: string; live?: boolean }): React.JSX.Element {
  switch (status) {
    case 'completed':
      return <CheckCircle2 size={16} className="text-accent desk:text-success" />
    case 'in_progress':
      return live ? <Loader2 size={16} className="animate-spin text-accent" /> : <Circle size={16} className="text-subtle" />
    case 'cancelled':
      return <CircleX size={16} className="text-subtle" />
    default:
      return <Circle size={16} className="text-subtle" />
  }
}

const STEP_ICON: Record<StepKind, LucideIcon> = {
  mac: MousePointerClick,
  web: Globe,
  create: FilePlus2,
  read: FileSearch,
  terminal: Terminal,
  other: Sparkles
}

/** Una fila de la bitácora, en palabras llanas ("Creó la hoja de Excel") con su icono de color, la hora y las capturas. */
export function ActivityRow({ part }: { part: ToolPart }): React.JSX.Element {
  const { verb, detail } = friendlyTool(part, showPath)
  const images = toolImages(part)
  const kind = stepKind(part.tool)
  const Icon = STEP_ICON[kind]
  const tone = STEP_TONE[kind]
  const running = part.state.status === 'running'
  const failed = part.state.status === 'error' && !isPlanGateText(part.state.error) && !isInternalAccessNoise(part.state.error)
  const at = stepStartedAt(part.state)
  const took = stepDurationMs(part.state)
  return (
    <li className="text-xs">
      <div className="flex items-start gap-2">
        <span
          className={`mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${failed ? 'bg-danger/15' : tone.bg}`}
          aria-hidden
        >
          {running ? (
            <Loader2 size={11} className="animate-spin text-accent" />
          ) : failed ? (
            <AlertCircle size={11} className="text-danger" />
          ) : (
            <Icon size={11} className={tone.fg} />
          )}
        </span>
        <span className="min-w-0 flex-1 truncate pt-0.5" title={detail ? `${verb} ${detail}` : verb}>
          <span className="text-fg">{verb}</span>
          {detail && <span className="text-muted"> {detail}</span>}
        </span>
        {/* U4: lo útil es cuánto tardó cada paso; la hora (idéntica en casi todos) queda como ayuda al pasar el ratón. */}
        {took !== null ? (
          <time
            className="shrink-0 pt-0.5 text-[10.5px] desk:text-meta text-subtle tabular-nums"
            dateTime={at !== null ? new Date(at).toISOString() : undefined}
            title={at !== null ? new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : undefined}
          >
            {formatStepDuration(took)}
          </time>
        ) : (
          at !== null &&
          !running && (
            <time className="shrink-0 pt-0.5 text-[10.5px] desk:text-meta text-subtle tabular-nums" dateTime={new Date(at).toISOString()}>
              {new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </time>
          )
        )}
      </div>
      {part.tool === 'task' && <HelperModelNote part={part} />}
      {part.state.status === 'error' && !isInternalAccessNoise(part.state.error) && (
        <p
          className={`mt-0.5 ml-7 line-clamp-2 ${isPlanGateText(part.state.error) ? 'text-muted' : 'text-danger'}`}
          title={friendlyToolError(part.state.error)}
        >
          {friendlyToolError(part.state.error)}
        </p>
      )}
      {images.length > 0 && (
        <div className="ml-7">
          <ScreenshotThumbs images={images} />
        </div>
      )}
    </li>
  )
}

function ActivityGroup({ title, tools, live }: { title: string | null; tools: ToolPart[]; live: boolean }): React.JSX.Element {
  const tr = useT()
  const [open, setOpen] = useState(live)
  const [showAll, setShowAll] = useState(false)
  const failed = tools.filter(
    (t) => t.state.status === 'error' && !isPlanGateText(t.state.error) && !isInternalAccessNoise(t.state.error)
  ).length
  const visible = showAll ? tools : tools.slice(-8)
  return (
    <li>
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-start gap-1.5 text-left text-xs">
        <ChevronRight size={12} className={`mt-0.5 shrink-0 text-subtle transition-transform ${open ? 'rotate-90' : ''}`} />
        <span className={`min-w-0 flex-1 ${live ? 'font-semibold text-fg' : 'font-medium text-muted'}`}>
          {title ?? tr('tasks.prog.prep')}
        </span>
        <span className="shrink-0 text-[11px] desk:text-meta text-subtle">
          {failed > 0 && <span className="mr-1 text-danger">{failed} ✕</span>}
          {tools.length}
        </span>
      </button>
      {open && (
        <ul className="mt-1.5 mb-1 ml-1.5 space-y-1.5 border-l border-border pl-3">
          {tools.length > visible.length && (
            <li>
              <button type="button" className="text-[11px] desk:text-meta text-accent hover:underline" onClick={() => setShowAll(true)}>
                {tr('tasks.prog.seePrev', { n: tools.length - visible.length })}
              </button>
            </li>
          )}
          {visible.map((p) => (
            <ActivityRow key={p.id} part={p} />
          ))}
        </ul>
      )}
    </li>
  )
}

function ContextRow({ item }: { item: ContextItem }): React.JSX.Element {
  return (
    <li>
      <button
        type="button"
        onClick={() => requestScrollToPart(item.partId)}
        title={item.sub ?? item.label}
        className="flex w-full min-w-0 items-center gap-1.5 rounded-md px-1 py-1 text-left text-xs text-fg hover:bg-hover"
      >
        <span className="min-w-0 flex-1 truncate">{item.label}</span>
      </button>
    </li>
  )
}

function ContextGroup({
  icon: Icon,
  label,
  items
}: {
  icon: typeof FileInput
  label: string
  items: ContextItem[]
}): React.JSX.Element | null {
  if (items.length === 0) return null
  return (
    <div className="mb-2.5 last:mb-0">
      <div className="mb-1 flex items-center gap-1.5 text-[11px] desk:text-meta font-medium text-subtle">
        <Icon size={12} /> {label} <span className="text-subtle">· {items.length}</span>
      </div>
      <ul className="space-y-0.5">
        {items.map((it, i) => (
          <ContextRow key={`${it.partId}-${i}`} item={it} />
        ))}
      </ul>
    </div>
  )
}

/** Última captura de las partes de herramienta (la más reciente que tenga imagen). */
function latestScreenshot(entries: MessageEntry[]): { url: string; name: string } | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const parts = entries[i].parts
    for (let j = parts.length - 1; j >= 0; j--) {
      const p = parts[j]
      if (p.type !== 'tool') continue
      const imgs = toolImages(p)
      if (imgs.length > 0) return imgs[imgs.length - 1]
    }
  }
  return null
}

/** `isUsingComputer` reactivo: se recalcula al cambiar la última acción o el estado, y cada 2 s (caduca a los 15 s). */
function useUsingComputer(sessionID: string): boolean {
  const fullAccess = useTasks((s) => s.conn?.fullAccess === true)
  const lastAt = useTasks((s) => s.lastAction?.at ?? 0)
  const run = useSessions((s) => s.status[sessionID])
  const [, tick] = useState(0)
  useEffect(() => {
    if (!fullAccess || !lastAt) return
    const t = setInterval(() => tick((n) => n + 1), 2000)
    return () => clearInterval(t)
  }, [fullAccess, lastAt, run])
  return isUsingComputer(sessionID)
}

/** Sección «En vivo»: qué ve y qué hace el agente en el Mac ahora mismo. */
function LiveSection({ entries }: { entries: MessageEntry[] }): React.JSX.Element {
  const tr = useT()
  const lastAction = useTasks((s) => s.lastAction)
  const shot = useMemo(() => latestScreenshot(entries), [entries])
  const [broken, setBroken] = useState<string | null>(null)
  const label = lastAction ? describeAction(lastAction) : null
  return (
    <Section icon={MonitorCog} title={tr('tasks.prog.live')} badge={tr('tasks.prog.usingMac')}>
      {shot && broken !== shot.url ? (
        <img
          src={shot.url}
          alt={tr('tasks.prog.lastShot')}
          referrerPolicy="no-referrer"
          onError={() => setBroken(shot.url)}
          className="w-full rounded-md border border-border"
        />
      ) : (
        <p className="text-xs text-subtle">{tr('tasks.prog.waitShot')}</p>
      )}
      {label && (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-muted" aria-live="polite">
          <Loader2 size={12} className="shrink-0 animate-spin text-accent" />
          <span className="min-w-0 flex-1 truncate" title={label}>
            {label}
          </span>
        </p>
      )}
    </Section>
  )
}

/** Rutina vinculada a esta tarea ("Programar esta tarea") y sus últimas ejecuciones. */
function ScheduledSection({ sessionID }: { sessionID: string }): React.JSX.Element | null {
  const tr = useT()
  const [routine, setRoutine] = useState<ScheduledRoutine | null | undefined>(undefined)
  const [runs, setRuns] = useState<RoutineRunRecord[]>([])

  useEffect(() => {
    let alive = true
    setRoutine(undefined)
    setRuns([])
    void cw('routines:list').then(
      (list) => {
        if (!alive) return
        const found = list.find((r) => r.originSessionId === sessionID) ?? null
        setRoutine(found)
        if (found) void cw('routines:history', { id: found.id, limit: 5 }).then((h) => alive && setRuns(h))
      },
      () => alive && setRoutine(null)
    )
    return () => {
      alive = false
    }
  }, [sessionID])

  if (!routine) return null
  return (
    <Section
      icon={CalendarClock}
      title={tr('tasks.prog.scheduled')}
      badge={routine.enabled ? tr('tasks.prog.active') : tr('tasks.prog.paused')}
    >
      <p className="mb-2 text-[13px] font-medium text-fg">{routine.name}</p>
      {runs.length === 0 ? (
        <p className="text-xs text-subtle">{tr('tasks.prog.neverRun')}</p>
      ) : (
        <ul className="space-y-1">
          {runs.map((r) => (
            <li key={r.id} className="flex items-center gap-2 text-xs">
              {r.status === 'success' ? (
                <CheckCircle2 size={12} className="shrink-0 text-accent" />
              ) : r.status === 'error' ? (
                <AlertCircle size={12} className="shrink-0 text-danger" />
              ) : (
                <Loader2 size={12} className="shrink-0 animate-spin text-accent" />
              )}
              {r.sessionId ? (
                <button
                  type="button"
                  title={tr('tasks.prog.openRun')}
                  className="text-accent hover:underline"
                  onClick={() =>
                    void openTaskAnywhere({
                      sessionId: r.sessionId as string,
                      folder: r.directory ?? routine.folder ?? '',
                      fullAccess: routine.fullAccess === true
                    }).catch(() => undefined)
                  }
                >
                  {relTime(r.startedAt)}
                </button>
              ) : (
                <span className="text-muted">{relTime(r.startedAt)}</span>
              )}
              {r.waiting && (
                <span className="shrink-0 text-amber-700 [[data-theme=dark]_&]:text-amber-400">{tr('tasks.prog.awaitingApproval')}</span>
              )}
              {r.summary && (
                <span className="min-w-0 flex-1 truncate text-subtle" title={r.summary}>
                  {r.summary}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}

export function ProgressPanel({ sessionID, busy }: { sessionID: string | null; busy: boolean }): React.JSX.Element {
  const tr = useT()
  const tasksClient = useTasks((s) => s.client)
  const folder = useTasks((s) => s.folder)
  const unified = useUnifiedApps()
  const showProject = !!folder && !(unified && isChatFolderForDisplay(folder))
  const tasksDir = useTasks((s) => s.conn?.directory ?? s.conn?.folder)
  const storeTodos = useTasks((s) => (sessionID ? (s.todos[sessionID] ?? EMPTY_TODOS) : EMPTY_TODOS))
  const files = useTasks((s) => (sessionID ? (s.deliverables[sessionID] ?? EMPTY_FILES) : EMPTY_FILES))
  const entries = useSessions((s) => (sessionID ? (s.messages[sessionID] ?? EMPTY_ENTRIES) : EMPTY_ENTRIES))
  // El plan es el del turno actual: en curso, un plan de una petición anterior no cuenta (el guardado solo se usa en reposo).
  const update = useTasks((s) => (sessionID ? s.todoUpdates[sessionID] : undefined))
  const turnPlan = useMemo(() => turnTodos(entries, update), [entries, update])
  const todos = turnPlan ?? (busy ? EMPTY_TODOS : storeTodos)
  const work = useMemo(() => workProgress(entries, update), [entries, update])
  const groups = useMemo(() => groupActivityBySteps(entries), [entries])
  const toolCount = groups.reduce((n, g) => n + g.tools.length, 0)
  const context = useMemo(() => buildContext(entries), [entries])
  const usingComputer = useUsingComputer(sessionID ?? '')
  // Mismo modelo que mira la caja de escribir (para el medidor de contexto).
  useTasks((s) => s.taskModel)
  useModeModel('tasks')
  const model = currentTasksModel()
  const contextCount =
    context.filesRead.length + context.filesWritten.length + context.commands.length + context.web.length + context.connectors.length

  if (!sessionID) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-sm text-subtle">
        <ListChecks size={22} />
        {tr('tasks.prog.empty')}
      </div>
    )
  }

  const plan = derivePlan(todos, busy)
  const unconfirmed = plan?.steps.some((s) => s.state === 'unconfirmed') ?? false
  const done = todos.filter((t) => t.status === 'completed').length
  const pct = todos.length > 0 ? Math.round((done / todos.length) * 100) : 0
  // «Paso X de Y»: el paso en curso (o el siguiente pendiente) entre los pasos no cancelados.
  const steps = todos.filter((t) => t.status !== 'cancelled')
  const stepsDone = steps.filter((t) => t.status === 'completed').length
  const currentIdx = steps.findIndex((t) => t.status === 'in_progress')
  const stepLabel =
    steps.length === 0
      ? null
      : stepsDone === steps.length
        ? tr('tasks.prog.completed')
        : tr('tasks.prog.stepOf', { n: (currentIdx >= 0 ? currentIdx : stepsDone) + 1, total: steps.length })

  // Contadores reales del turno (nunca un porcentaje inventado: el % de arriba solo sale de pasos del plan).
  const readN = buildContext(turnEntries(entries)).filesRead.length
  const counters = [
    work.toolCount > 0 ? tr(work.toolCount === 1 ? 'tasks.work.actions.one' : 'tasks.work.actions.many', { n: work.toolCount }) : '',
    readN > 0 ? tr(readN === 1 ? 'tasks.work.filesRead.one' : 'tasks.work.filesRead.many', { n: readN }) : ''
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className="h-full overflow-y-auto text-sm">
      {usingComputer && <LiveSection entries={entries} />}

      <ReorderableCards
        mode="tasks"
        cards={[
          ...(showProject ? [{ id: 'project', label: tr('project.card.title'), content: <TasksProjectCard busy={busy} /> }] : []),
          {
            id: 'plan',
            label: tr('tasks.prog.plan'),
            content: (
              <Section
                icon={ListChecks}
                title={tr('tasks.prog.plan')}
                badge={todos.length > 0 ? `${done}/${todos.length}` : undefined}
                badgeTone="plain"
              >
                {todos.length === 0 ? (
                  <>
                    {counters && <p className="mb-2 hidden text-xs text-muted desk:block">{counters}</p>}
                    <p className="text-xs text-subtle">{busy ? tr('tasks.prog.planPreparing') : tr('tasks.prog.planNone')}</p>
                  </>
                ) : (
                  <>
                    <div className="mb-3 flex items-center gap-2 desk:hidden">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-hover">
                        <div className="h-full rounded-full bg-accent transition-all duration-500" style={{ width: `${pct}%` }} />
                      </div>
                      <span className="text-[11px] desk:text-meta text-muted tabular-nums">{pct}%</span>
                    </div>
                    {stepLabel && <p className="mb-2 text-xs font-medium text-muted desk:hidden">{stepLabel}</p>}
                    {counters && <p className="mb-2 hidden text-xs text-muted desk:block">{counters}</p>}
                    {unconfirmed && <p className="mb-2 text-xs text-muted">{tr('code.plan.unconfirmed.help')}</p>}
                    <ol className="space-y-1">
                      {todos.map((t, i) => {
                        const current = t.status === 'in_progress' && busy
                        return (
                          <li
                            key={`${i}-${t.content}`}
                            className={`flex items-start gap-2 rounded-lg px-2 py-1.5 desk:min-h-7 desk:items-center desk:gap-2.5 desk:rounded-none desk:px-0 desk:py-0 ${current ? 'bg-accent-soft desk:bg-transparent' : ''}`}
                          >
                            <span className="mt-px shrink-0">
                              <TodoIcon status={t.status} live={busy} />
                            </span>
                            <span
                              className={`text-[13px] leading-snug ${
                                t.status === 'completed'
                                  ? 'text-subtle line-through desk:no-underline desk:text-muted'
                                  : current
                                    ? 'font-medium text-fg'
                                    : t.status === 'cancelled'
                                      ? 'text-subtle line-through'
                                      : 'text-muted'
                              }`}
                            >
                              {t.content}
                            </span>
                            {plan?.steps[i]?.state === 'unconfirmed' && (
                              <span className="shrink-0 text-xs text-muted">{tr('code.plan.unconfirmed')}</span>
                            )}
                          </li>
                        )
                      })}
                    </ol>
                  </>
                )}
              </Section>
            )
          },
          { id: 'background', label: tr('helpers.backgroundCard.title'), content: <TasksBackgroundJobs /> },
          {
            id: 'context-window',
            label: tr('tasks.prog.ctxWindow'),
            content: (
              <Section
                icon={Gauge}
                title={tr('tasks.prog.ctxWindow')}
                right={<UsageMeter messages={entries} model={model} />}
                defaultOpen={false}
              >
                <p className="text-xs text-subtle">{tr('tasks.prog.ctxWindow.help')}</p>
                <ContextDetail messages={entries} model={model} breakdownClient={tasksClient} directory={tasksDir} />
              </Section>
            )
          },
          {
            id: 'deliverables',
            label: tr('tasks.prog.deliverables'),
            content: (
              <Section
                icon={Package}
                title={tr('tasks.prog.deliverables')}
                badge={files.length > 0 ? files.length : undefined}
                right={
                  <button
                    type="button"
                    title={tr('tasks.prog.refresh')}
                    className="rounded p-1 text-subtle hover:bg-hover hover:text-fg desk:grid desk:size-8 desk:place-items-center desk:rounded-ctl desk:p-0 desk:text-muted desk:hover:bg-hover desk:[&_svg]:size-4"
                    onClick={() => void refreshDeliverables(sessionID)}
                  >
                    <RefreshCw size={12} />
                  </button>
                }
              >
                {files.length === 0 ? (
                  <p className="text-xs text-subtle">{tr('tasks.prog.deliverablesEmpty')}</p>
                ) : (
                  <DeliverableList files={files} onChanged={() => void refreshDeliverables(sessionID)} />
                )}
              </Section>
            )
          },
          { id: 'changes', label: tr('code.panel.changes'), content: <ChangesSection sessionID={sessionID} busy={busy} /> },
          {
            id: 'context',
            label: tr('tasks.prog.context'),
            content: (
              <Section icon={Plug} title={tr('tasks.prog.context')} badge={contextCount > 0 ? contextCount : undefined} defaultOpen={false}>
                {contextCount === 0 ? (
                  <p className="text-xs text-subtle">{tr('tasks.prog.contextEmpty')}</p>
                ) : (
                  <>
                    <ContextGroup icon={FileInput} label={tr('tasks.prog.filesRead')} items={context.filesRead} />
                    <ContextGroup icon={FileOutput} label={tr('tasks.prog.filesWritten')} items={context.filesWritten} />
                    <ContextGroup icon={Terminal} label={tr('tasks.prog.commands')} items={context.commands} />
                    <ContextGroup icon={Globe} label={tr('tasks.prog.web')} items={context.web} />
                    <ContextGroup icon={Plug} label={tr('tasks.prog.connectors')} items={context.connectors} />
                  </>
                )}
              </Section>
            )
          },
          {
            id: 'activity',
            label: tr('tasks.prog.activity'),
            content: (
              <Section icon={Activity} title={tr('tasks.prog.activity')} badge={toolCount > 0 ? toolCount : undefined} defaultOpen={busy}>
                {groups.length === 0 ? (
                  <p className="text-xs text-subtle">{tr('tasks.prog.noActivity')}</p>
                ) : (
                  <ul className="space-y-2">
                    {groups.map((g, i) => (
                      <ActivityGroup key={`${i}-${g.title ?? ''}`} title={g.title} tools={g.tools} live={busy && i === groups.length - 1} />
                    ))}
                  </ul>
                )}
              </Section>
            )
          }
        ]}
      />
      <ScheduledSection sessionID={sessionID} />
    </div>
  )
}
