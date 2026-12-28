import { VideoWarnings } from '../../../components/artifacts/VideoWarnings'
/** Tarjeta de resultado al final de una tarea terminada: los archivos que dejó el agente, con su icono, tamaño y accesos directos. */
import { useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, CircleDashed, ExternalLink, FolderOpen } from 'lucide-react'
import type { TasksDeliverable } from '@shared/ipc-tasks'
import { useT } from '../../../lib/i18n'
import { useTarjetaVisible } from '../../../lib/latencia'
import { isRemoteSurface } from '../../../lib/platform'
import { useVideoReviews, type ReviewedFile, type VideoReview } from '../../../lib/videoReview'
import { fileIcon } from './Deliverables'
import { FileReview } from './FileReview'
import { openPath, reveal } from './actions'
import { requestViewerOpen, useTasks } from './store'
import { VideoThumbnail } from '../../../components/artifacts/VideoThumbnail'
import { useSessions } from '../../../stores/sessions'
import { baseName, createdDocuments, extOf, formatSize, isHelperFile, splitVersions } from './util'

const MAX_ROWS = 3

export { isHelperFile }

const isVideo = (f: TasksDeliverable): boolean => extOf(f.path) === 'mp4'
const reviewed = (f: TasksDeliverable): ReviewedFile => ({ path: f.path, version: `${f.mtime}:${f.size}` })

/** Una fila de archivo de la tarjeta. `review` solo en los videos. */
function ResultRow({ f, review }: { f: TasksDeliverable; review?: VideoReview }): React.JSX.Element {
  const t = useT()
  const { icon: Icon, tone } = fileIcon(f.path)
  const video = isVideo(f)
  const view = (): void => {
    if (video) requestViewerOpen(f.path)
    else void openPath(f.path)
  }
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 rounded-ctl bg-elevated px-2.5 py-2 ring-1 ring-inset ring-border">
      {video ? (
        <VideoThumbnail key={`${f.path}:${f.mtime}:${f.size}`} path={f.path} task onOpen={view} known={review?.video} />
      ) : (
        <Icon size={18} className={`shrink-0 ${tone}`} aria-hidden />
      )}
      {video ? (
        <button type="button" className="min-w-0 flex-1 truncate text-sm text-left hover:text-accent" title={f.path} onClick={view}>
          {baseName(f.path)}
        </button>
      ) : (
        <span className="min-w-0 flex-1 truncate text-sm" title={f.path}>
          {baseName(f.path)}
        </span>
      )}
      <button
        type="button"
        onClick={() => void reveal(f.path)}
        title={t('tasks.deliv.reveal')}
        aria-label={t('tasks.deliv.reveal')}
        className="flex shrink-0 items-center rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg"
      >
        <FolderOpen size={14} />
      </button>
      {/* Segunda línea: el nombre del archivo tiene la primera para él solo. */}
      <span className="basis-full h-0" aria-hidden />
      <span className="ml-7 shrink-0 text-meta text-subtle tabular-nums">{formatSize(f.size)}</span>
      <button
        type="button"
        onClick={() => void openPath(f.path)}
        className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-accent hover:bg-accent-soft"
      >
        <ExternalLink size={12} /> {t('tasks.deliv.open')}
      </button>
      <FileReview file={f} />
      {review && <VideoWarnings review={review} />}
    </li>
  )
}

/** Cabecera de la tarjeta: «listo» en verde solo cuando ningún video entregado está pendiente, sin revisar o con avisos. */
const STATUS = {
  warnings: { title: 'tasks.result.withWarnings', box: 'border-warning/30 bg-warning/5', icon: AlertTriangle, tone: 'text-warning' },
  pending: { title: 'viewer.video.reviewing', box: 'border-border bg-elevated', icon: CircleDashed, tone: 'text-muted' },
  unreviewed: { title: 'tasks.result.unreviewed', box: 'border-border bg-elevated', icon: CircleDashed, tone: 'text-muted' },
  clean: { title: 'tasks.result.title', box: 'border-success/30 bg-success/5', icon: CheckCircle2, tone: 'text-success' }
} as const satisfies Record<VideoReview['state'], unknown>

export function ResultCard({ taskId }: { taskId: string }): React.JSX.Element | null {
  const t = useT()
  const [showOlder, setShowOlder] = useState(false)
  const files = useTasks((s) => s.deliverables[taskId]) as TasksDeliverable[] | undefined
  const entries = useSessions((s) => s.messages[taskId])
  // Abrir y mostrar en Finder son acciones del Mac: el celular no las ofrece.
  const remote = isRemoteSurface()
  const visible = useMemo(() => (files ?? []).filter((f) => !isHelperFile(f)), [files])
  const videos = useMemo(() => (remote ? [] : visible.filter(isVideo).map(reviewed)), [remote, visible])
  const reviewFor = useVideoReviews(videos, true)
  const caja = useTarjetaVisible(visible, { sesion: taskId })
  if (remote || visible.length === 0) return null
  const reviewOfFile = (f: TasksDeliverable): VideoReview | undefined => (isVideo(f) ? reviewFor(reviewed(f)) : undefined)
  // Los borradores (`informe.docx`, `informe-v2.docx`…) quedan tras «Ver versiones anteriores»: solo se ve la última de cada documento.
  const split = splitVersions(visible)
  // Entrega principal = el último documento creado con `documentos_crear`: va primero y los creados antes del mismo tipo (prueba-a, -b…) quedan
  // como versiones anteriores. Sin esa información se ordena por fecha como siempre.
  const made = createdDocuments(entries ?? [], visible)
  const main = made.length ? made[made.length - 1] : null
  const superseded = main ? made.filter((f) => f !== main && extOf(f.path) === extOf(main.path)) : []
  const latest = split.latest.filter((f) => !superseded.includes(f))
  const older = [...split.older, ...superseded.filter((f) => split.latest.includes(f))]
  const byDate = [...latest].sort((a, b) => b.mtime - a.mtime)
  const ordered = main && latest.includes(main) ? [main, ...byDate.filter((f) => f !== main)] : byDate
  // Un video con avisos se muestra siempre, aunque no entre en las primeras filas.
  const shown = ordered.filter((f, i) => i < MAX_ROWS || reviewOfFile(f)?.state === 'warnings')
  const more = latest.length - shown.length
  // Las versiones anteriores solo cuentan mientras están a la vista; la entrega actual, siempre.
  const states = new Set([...latest, ...(showOlder ? older : [])].map((f) => reviewOfFile(f)?.state))
  const current = new Set(latest.map((f) => reviewOfFile(f)?.state))
  const status = states.has('warnings')
    ? 'warnings'
    : current.has('pending')
      ? 'pending'
      : current.has('unreviewed')
        ? 'unreviewed'
        : 'clean'
  const { title: titleKey, box, icon: StatusIcon, tone } = STATUS[status]
  const title = t(titleKey)
  return (
    <section ref={caja} data-testid="result-card" aria-label={title} className={`animate-rise-in rounded-card border p-3 shadow-sm ${box}`}>
      <div className="flex items-center gap-2 text-sm font-medium">
        <StatusIcon size={16} className={`shrink-0 ${tone}`} aria-hidden />
        {title}
      </div>
      <ul className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-1.5">
        {shown.map((f) => (
          <ResultRow key={f.path} f={f} review={reviewOfFile(f)} />
        ))}
      </ul>
      {more > 0 && <p className="mt-1.5 px-1 text-meta text-muted">{t('tasks.result.more', { n: more })}</p>}
      {older.length > 0 && (
        <>
          <button
            type="button"
            data-testid="result-older-toggle"
            aria-expanded={showOlder}
            onClick={() => setShowOlder((o) => !o)}
            className="mt-1.5 rounded-md px-1 py-0.5 text-meta text-muted hover:bg-hover hover:text-fg"
          >
            {showOlder ? t('tasks.result.olderHide') : t('tasks.result.older', { n: older.length })}
          </button>
          {showOlder && (
            <ul className="mt-1.5 grid grid-cols-[minmax(0,1fr)] gap-1.5" data-testid="result-older">
              {[...older]
                .sort((a, b) => b.mtime - a.mtime)
                .map((f) => (
                  <ResultRow key={f.path} f={f} review={reviewOfFile(f)} />
                ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
