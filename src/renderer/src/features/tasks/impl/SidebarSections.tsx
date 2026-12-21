/**
 * Secciones transversales de la barra lateral de Tareas (Fijadas, Activas, Programadas: de TODAS las carpetas)
 * y utilidades puras de la lista de tareas (agrupar por fecha / por grupo, "Mostrar más", orden de las activas).
 * Las funciones puras no dependen de React ni de los stores para poder probarlas con node.
 */
import { useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  Archive,
  CalendarClock,
  CheckCircle2,
  Circle,
  ClipboardCheck,
  Hand,
  HelpCircle,
  Loader2,
  MousePointer2,
  Pin,
  RotateCcw
} from 'lucide-react'
import type { Session } from '@opencode-ai/sdk/v2/client'
import { t as tr } from '@shared/i18n'
import type { TasksTaskActivity, TasksTaskMeta, ScheduledRoutine } from '@shared/ipc-tasks'
import { TASKS_TERMS } from '@shared/tasks-glossary'
import { dateLocale, useT } from '../../../lib/i18n'
import { useSidebarTree } from '../../../components/SidebarTree'
import { useSessions } from '../../../stores/sessions'
import { untilText } from '../../routines/impl/schedule'
import { cw, onTasks } from '../bridge'
import { openTaskAnywhere } from './actions'
import { hostFolder } from './conn-paths'
import { syncActivity, useTasks } from './store'
import { baseName, isArchivedSession, relTime, TASK_STATUS_LABEL, type TaskStatus } from './util'

// ───────────────────────────── Puras ─────────────────────────────

/** Minúsculas y sin tildes, para comparar títulos. */
export function foldTitle(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

/** Tareas cuyo título contiene `query` (sin distinguir mayúsculas ni tildes). Consulta vacía = todas. */
export function filterByTitle<T extends { title?: string }>(items: T[], query: string): T[] {
  const q = foldTitle(query.trim())
  if (!q) return items
  return items.filter((t) => foldTitle(t.title || '').includes(q))
}

/** Etiqueta del día de una fecha: Hoy / Ayer / Esta semana / "mes año". */
export function dayBucket(ts: number, now = Date.now()): string {
  const today = new Date(now)
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  if (ts >= start) return tr('tasks.side.today')
  if (ts >= start - 86_400_000) return tr('tasks.side.yesterday')
  if (ts >= start - 6 * 86_400_000) return tr('tasks.side.thisWeek')
  const label = new Date(ts).toLocaleDateString(dateLocale(), { month: 'long', year: 'numeric' })
  return label.charAt(0).toUpperCase() + label.slice(1)
}

export interface TaskGroup<T> {
  key: string
  label: string
  items: T[]
}

/** Agrupa por fecha conservando el orden de entrada (los grupos salen en el orden en que aparecen). */
export function groupByDate<T>(items: T[], tsOf: (t: T) => number, now = Date.now()): TaskGroup<T>[] {
  const out: TaskGroup<T>[] = []
  const byLabel = new Map<string, TaskGroup<T>>()
  for (const t of items) {
    const label = dayBucket(tsOf(t), now)
    let g = byLabel.get(label)
    if (!g) {
      g = { key: `date:${label}`, label, items: [] }
      byLabel.set(label, g)
      out.push(g)
    }
    g.items.push(t)
  }
  return out
}

/** Etiqueta del grupo de las tareas que no tienen grupo. */
export const noGroupLabel = (): string => tr('tasks.side.noGroup')

/**
 * Agrupa por el grupo definido por el usuario: grupos con nombre por orden alfabético (es) y al final
 * "Sin grupo". Dentro de cada grupo se conserva el orden de entrada (más recientes primero).
 */
export function groupByGroup<T>(items: T[], groupOf: (t: T) => string | null | undefined): TaskGroup<T>[] {
  const named = new Map<string, T[]>()
  const loose: T[] = []
  for (const t of items) {
    const g = groupOf(t)?.trim()
    if (!g) loose.push(t)
    else {
      const list = named.get(g)
      if (list) list.push(t)
      else named.set(g, [t])
    }
  }
  const out: TaskGroup<T>[] = [...named.entries()]
    .sort(([a], [b]) => a.localeCompare(b, dateLocale(), { sensitivity: 'base' }))
    .map(([label, list]) => ({ key: `group:${label}`, label, items: list }))
  if (loose.length > 0) out.push({ key: 'group:', label: noGroupLabel(), items: loose })
  return out
}

/** "Mostrar más": los primeros `limit` elementos (todos si `expanded`) y cuántos quedan ocultos. */
export function takeVisible<T>(items: T[], limit: number, expanded: boolean): { shown: T[]; hidden: number } {
  if (expanded || items.length <= limit) return { shown: items, hidden: 0 }
  return { shown: items.slice(0, limit), hidden: items.length - limit }
}

const ACTIVE_RANK: Record<TasksTaskActivity['state'], number> = { question: 0, waiting: 1, running: 2 }

/** Tareas activas: primero las que esperan al usuario (pregunta, aprobación), luego las que trabajan; más recientes primero. */
export function orderActiveTasks(tasks: TasksTaskActivity[]): TasksTaskActivity[] {
  return [...tasks].sort(
    (a, b) => ACTIVE_RANK[a.state] - ACTIVE_RANK[b.state] || b.since - a.since || a.sessionId.localeCompare(b.sessionId)
  )
}

/** Quita la barra final (sin tocar la raíz) para comparar rutas de carpeta. */
export function defaultNormFolder(p: string): string {
  return p.length > 1 ? p.replace(/[\\/]+$/, '') : p
}

/**
 * Activas de las demás carpetas (F8-B89): las de la carpeta abierta ya salen en el grupo «En curso» de la lista,
 * así que una tarea nunca aparece dos veces. Sin carpeta abierta, todas son «de otras carpetas».
 */
export function activeElsewhere(
  tasks: TasksTaskActivity[],
  folder: string | null,
  norm: (p: string) => string = defaultNormFolder
): TasksTaskActivity[] {
  if (!folder) return tasks
  const here = norm(folder)
  return tasks.filter((t) => norm(t.folder) !== here)
}

/** Estados que pasan al grupo «En curso» de la lista de la carpeta. */
const IN_PROGRESS_RANK: Partial<Record<TaskStatus, number>> = {
  question: 0,
  waiting: 1,
  plan_ready: 2,
  interrupted: 3,
  running: 4,
  using_computer: 4
}

/**
 * Separa las tareas «en curso» (esperan al usuario, trabajan o se interrumpieron) del resto. Las primeras van
 * ordenadas por urgencia (estable: dentro del mismo rango se conserva el orden de entrada); no se pierde ni se
 * duplica ninguna.
 */
export function splitInProgress<T>(items: T[], statusOf: (t: T) => TaskStatus): { live: T[]; rest: T[] } {
  const live: Array<{ item: T; rank: number; i: number }> = []
  const rest: T[] = []
  items.forEach((item, i) => {
    const rank = IN_PROGRESS_RANK[statusOf(item)]
    if (rank === undefined) rest.push(item)
    else live.push({ item, rank, i })
  })
  live.sort((a, b) => a.rank - b.rank || a.i - b.i)
  return { live: live.map((x) => x.item), rest }
}

export interface PinnedEntry {
  sessionId: string
  folder: string
  fullAccess: boolean
  title: string
  updated: number
}

/**
 * Fijadas de todas las carpetas (metadatos de main). Si la sesión ya se conoce (carpeta conectada) se usa su
 * título y su fecha reales y se omiten las archivadas. Más recientes primero.
 */
export function pinnedEntries(
  taskMeta: Record<string, TasksTaskMeta>,
  sessions: Record<string, Session>,
  hostFolder: (sessionDirectory: string) => string = (d) => d
): PinnedEntry[] {
  const out: PinnedEntry[] = []
  for (const m of Object.values(taskMeta)) {
    if (!m.pinned) continue
    const s = sessions[m.sessionId]
    if (s && isArchivedSession(s)) continue
    out.push({
      sessionId: m.sessionId,
      folder: s ? hostFolder(s.directory) : m.folder,
      fullAccess: m.fullAccess,
      title: s?.title || m.title,
      updated: s?.time.updated ?? m.updatedAt
    })
  }
  return out.sort((a, b) => b.updated - a.updated || a.sessionId.localeCompare(b.sessionId))
}

/** Rutinas programadas de Tareas y activas, por próxima ejecución (las que no la tienen, al final). */
export function upcomingRoutines(routines: ScheduledRoutine[]): ScheduledRoutine[] {
  return routines
    .filter((r) => r.mode === 'tasks' && r.enabled)
    .sort((a, b) => (a.nextRun ?? Infinity) - (b.nextRun ?? Infinity) || a.name.localeCompare(b.name, 'es'))
}

/**
 * Tareas raíz archivadas de un directorio, más recientemente archivadas primero. Solo las del origen
 * (servidor) visible de ese directorio; las restauradas con el respaldo `metadata.unarchivedAt` no cuentan.
 * NOTA: `selectSessionsForDirectory` las oculta, pero `loadSessions` (GET /session) sí las trae.
 */
export function archivedSessionsForDirectory(
  sessions: Record<string, Session>,
  directory: string,
  viewSource: string,
  sourceOf: (sessionId: string) => string
): Session[] {
  return Object.values(sessions)
    .filter((s) => s.directory === directory && !s.parentID && isArchivedSession(s) && sourceOf(s.id) === viewSource)
    .sort((a, b) => (b.time.archived ?? 0) - (a.time.archived ?? 0))
}

/** Clase de color del texto de estado de una tarea (tokens de DESIGN.md). */
export function statusTextClass(status: TaskStatus): string {
  switch (status) {
    case 'waiting':
    case 'plan_ready':
    case 'interrupted':
      return 'text-warning'
    case 'question':
    case 'running':
    case 'using_computer':
      return 'text-accent'
    case 'error':
      return 'text-danger'
    default:
      return 'text-subtle'
  }
}

// ───────────────────────────── Componentes ─────────────────────────────

/** Icono del estado de una tarea (incluye `using_computer`, `plan_ready` y `archived`). */
export function StatusIcon({ status, size = 14 }: { status: TaskStatus; size?: number }): React.JSX.Element {
  let icon: React.JSX.Element
  switch (status) {
    case 'running':
      icon = <Loader2 size={size} className="animate-spin text-accent desk:size-4" />
      break
    case 'using_computer':
      icon = <MousePointer2 size={size} className="animate-pulse text-accent desk:size-4" />
      break
    case 'plan_ready':
      icon = <ClipboardCheck size={size} className="text-warning desk:size-4" />
      break
    case 'waiting':
      icon = <Hand size={size} className="text-warning desk:size-4" />
      break
    case 'question':
      icon = <HelpCircle size={size} className="text-accent desk:size-4" />
      break
    case 'error':
      icon = <AlertCircle size={size} className="text-danger desk:size-4" />
      break
    case 'done':
      icon = <CheckCircle2 size={size} className="text-accent desk:size-4 desk:text-success" />
      break
    case 'archived':
      icon = <Archive size={size} className="text-subtle desk:size-4" />
      break
    case 'interrupted':
      icon = <RotateCcw size={size} className="text-warning desk:size-4" />
      break
    default:
      icon = <Circle size={size} className="text-subtle desk:size-4" />
  }
  return (
    <span role="img" aria-label={TASK_STATUS_LABEL[status]} className="inline-flex">
      {icon}
    </span>
  )
}

/** Fila de las secciones transversales (un botón con icono, título y subtítulo). */
export function SectionRow({
  icon,
  title,
  subtitle,
  subtitleClass = 'text-subtle',
  meta,
  active,
  fullAccess,
  hint,
  onClick
}: {
  icon: React.ReactNode
  title: string
  subtitle: string
  subtitleClass?: string
  meta?: string
  active?: boolean
  fullAccess?: boolean
  hint?: string
  onClick: () => void
}): React.JSX.Element {
  const tree = useSidebarTree()
  return (
    <button
      type="button"
      title={hint}
      onClick={onClick}
      role={tree ? 'treeitem' : undefined}
      aria-level={tree ? 1 : undefined}
      aria-current={tree && active ? 'page' : undefined}
      className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm desk:h-8 desk:min-h-0 desk:rounded-ctl desk:py-0 desk:text-sm${tree ? ' desk:gap-2.5 desk:px-2.5' : ' desk:gap-2 desk:px-2'} ${active ? 'bg-active desk:bg-hover desk:font-medium' : 'hover:bg-hover'}`}
    >
      <span className="shrink-0">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{title || tr('tasks.list.untitled')}</span>
        <span className={`block truncate text-[11px] desk:text-meta desk:hidden ${subtitleClass}`}>{subtitle}</span>
      </span>
      {meta && <span className="hidden shrink-0 desk:inline desk:text-meta desk:text-subtle">{meta}</span>}
      {fullAccess && (
        <span className="shrink-0 rounded-full border border-border px-1.5 py-px text-[10px] desk:text-meta text-muted">
          {TASKS_TERMS.fullControlShort}
        </span>
      )}
    </button>
  )
}

/** Bloque con título, filas y "Mostrar más / Mostrar menos". No se pinta si no hay elementos. */
function Section<T>({
  label,
  items,
  limit,
  keyOf,
  render
}: {
  label: string
  items: T[]
  limit: number
  keyOf: (t: T) => string
  render: (t: T) => React.JSX.Element
}): React.JSX.Element | null {
  const t = useT()
  const tree = useSidebarTree()
  const [expanded, setExpanded] = useState(false)
  const { shown, hidden } = takeVisible(items, limit, expanded)
  if (items.length === 0) return null
  return (
    <section aria-label={label} role={tree ? 'group' : undefined} className="mb-1">
      <div
        aria-hidden={tree ? true : undefined}
        className="px-1 pt-2.5 pb-1 text-[11.5px] font-medium text-subtle desk:flex desk:h-7 desk:items-end desk:px-2.5 desk:pb-0.5 desk:text-meta desk:font-normal desk:tracking-normal desk:normal-case"
      >
        {label}
      </div>
      <ul role={tree ? 'none' : undefined} className="space-y-0.5">
        {shown.map((t) => (
          <li key={keyOf(t)} role={tree ? 'none' : undefined}>
            {render(t)}
          </li>
        ))}
      </ul>
      {(hidden > 0 || (expanded && items.length > limit)) && (
        <button
          type="button"
          aria-expanded={expanded}
          role={tree ? 'treeitem' : undefined}
          aria-level={tree ? 2 : undefined}
          className="mt-0.5 w-full rounded-lg px-2 py-1 text-left text-[11.5px] text-muted hover:bg-hover hover:text-fg desk:rounded-ctl desk:px-2.5 desk:text-meta"
          onClick={() => setExpanded((e) => !e)}
        >
          {expanded ? t('tasks.side.showLess') : t('tasks.side.showMore', { n: hidden })}
        </button>
      )}
    </section>
  )
}

/** Abre una rutina: su tarea de origen si existe; si no, el modo Rutinas con la rutina seleccionada. */
async function openRoutine(r: ScheduledRoutine, editor = false): Promise<void> {
  if (!editor && r.originSessionId && r.folder) {
    await openTaskAnywhere({ sessionId: r.originSessionId, folder: r.folder, fullAccess: !!r.fullAccess })
    return
  }
  const [{ useUi }, { useRoutines }] = await Promise.all([import('../../../stores/ui'), import('../../routines/impl/store')])
  useRoutines.setState({ selectedId: r.id })
  useUi.getState().setMode('routines')
}

/** Fijadas, En otras carpetas y Programadas de todas las carpetas (arriba de la lista de la carpeta actual). */
export function SidebarSections(): React.JSX.Element {
  const t = useT()
  const activity = useTasks((s) => s.activity)
  const folder = useTasks((s) => s.folder)
  const taskMeta = useTasks((s) => s.taskMeta)
  const activeTaskId = useTasks((s) => s.activeTaskId)
  const sessions = useSessions((s) => s.sessions)
  const [routines, setRoutines] = useState<ScheduledRoutine[]>([])
  const [, tick] = useState(0)

  // Suscripción única a la actividad (idempotente) y refresco de los "en X min".
  useEffect(() => {
    syncActivity()
    const t = setInterval(() => tick((n) => n + 1), 30_000)
    return () => clearInterval(t)
  }, [])

  // Rutinas: carga inicial + cambios push.
  useEffect(() => {
    let alive = true
    cw('routines:list')
      .then((list) => {
        if (alive) setRoutines(list)
      })
      .catch(() => undefined)
    const off = onTasks('routines:changed', (list) => setRoutines(list))
    return () => {
      alive = false
      off()
    }
  }, [])

  const pinned = useMemo(() => pinnedEntries(taskMeta, sessions, hostFolder), [taskMeta, sessions])
  const allActive = useMemo(() => orderActiveTasks(activity?.tasks ?? []), [activity])
  const activeById = useMemo(() => new Map(allActive.map((t) => [t.sessionId, t])), [allActive])
  const active = useMemo(() => activeElsewhere(allActive, folder), [allActive, folder])
  const scheduled = useMemo(() => upcomingRoutines(routines), [routines])

  const open = (t: { sessionId: string; folder: string; fullAccess: boolean }): void => {
    void openTaskAnywhere(t).catch(() => undefined)
  }

  return (
    <div>
      <Section
        label={t('tasks.side.pinned')}
        items={pinned}
        limit={5}
        keyOf={(p) => p.sessionId}
        render={(p) => {
          const live = activeById.get(p.sessionId)
          return (
            <SectionRow
              icon={live ? <StatusIcon status={live.state} size={13} /> : <Pin size={13} className="text-subtle" />}
              title={p.title}
              subtitle={live ? `${baseName(p.folder)} · ${TASK_STATUS_LABEL[live.state]}` : `${baseName(p.folder)} · ${relTime(p.updated)}`}
              subtitleClass={live ? statusTextClass(live.state) : undefined}
              active={p.sessionId === activeTaskId}
              fullAccess={p.fullAccess}
              hint={p.folder}
              onClick={() => open(p)}
            />
          )
        }}
      />
      <Section
        label={t('tasks.side.activeElsewhere')}
        items={active}
        limit={4}
        keyOf={(t) => t.sessionId}
        render={(t) => (
          <SectionRow
            icon={<StatusIcon status={t.state} size={13} />}
            title={t.title}
            subtitle={`${baseName(t.folder)} · ${TASK_STATUS_LABEL[t.state]}`}
            subtitleClass={statusTextClass(t.state)}
            meta={baseName(t.folder)}
            active={t.sessionId === activeTaskId}
            fullAccess={t.fullAccess}
            hint={t.folder}
            onClick={() => open(t)}
          />
        )}
      />
      <Section
        label={t('tasks.side.scheduled')}
        items={scheduled}
        limit={3}
        keyOf={(r) => r.id}
        render={(r) => (
          <SectionRow
            icon={<CalendarClock size={13} className="text-subtle" />}
            title={r.name}
            subtitle={`${r.folder ? `${baseName(r.folder)} · ` : ''}${r.running ? t('tasks.side.running') : r.nextRun ? untilText(r.nextRun) : t('tasks.side.noNext')}`}
            fullAccess={r.fullAccess}
            hint={r.originSessionId && r.folder ? t('tasks.side.openOrigin') : t('tasks.side.openRoutines')}
            onClick={() => void openRoutine(r).catch(() => undefined)}
          />
        )}
      />
    </div>
  )
}
