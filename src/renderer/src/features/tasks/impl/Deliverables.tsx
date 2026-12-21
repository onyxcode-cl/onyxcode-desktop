import { VideoThumbnail } from '../../../components/artifacts/VideoThumbnail'
import { hasHtmlSlides, MAX_ARTIFACT_HTML_BYTES } from '@shared/slides-html'
/**
 * Entregables de la tarea: lista con iconos, vista previa (md / csv / imágenes / texto / docx),
 * acciones (abrir, Vista rápida, Finder), «Descargar todo» (zip), y para HTML «Abrir como artifact»
 * y «Guardar como PDF». Se agrupan por carpeta cuando vienen de carpetas adicionales.
 */
import { useEffect, useState } from 'react'
import {
  AlertCircle,
  Archive,
  Check,
  Eye,
  FileDown,
  Film,
  ExternalLink,
  File,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Loader2,
  Presentation,
  ScanEye,
  X,
  type LucideIcon
} from 'lucide-react'
import type { TasksDeliverable, TasksFilePreview } from '@shared/ipc-tasks'
import { Markdown } from '../../../components/Markdown'
import { errorMessage } from '../../../lib/opencode'
import { ArtifactButton, DownloadMenuButton, PresentSlidesButton } from '../../../components/artifacts/ArtifactButton'
import { useT } from '../../../lib/i18n'
import { platformCaps } from '../../../lib/platform'
import { openPath, reveal } from './actions'
import { FileReview } from './FileReview'
import { HtmlPreviewDialog } from './HtmlPreviewDialog'
import { cw } from '../bridge'
import { requestViewerOpen, useTasks } from './store'
import { baseName, extOf, formatSize, isViewerExt, relTime } from './util'

const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp'])
const MARKDOWN = new Set(['md', 'markdown'])
const TABLE = new Set(['csv', 'tsv'])
const TEXT = new Set(['txt', 'json', 'html', 'htm', 'xml', 'yaml', 'yml', 'log', 'py', 'js', 'ts', 'sh', 'css', 'svg', 'rtf'])
/** Documentos que main convierte a texto con `textutil` para la vista previa. */
const DOCUMENT = new Set(['docx', 'doc', 'odt'])
const HTML = new Set(['html', 'htm'])
/** Un HTML mayor que esto no se ofrece como artifact (presupuesto de HTML y fotos: 24 MiB). */
const ARTIFACT_MAX_BYTES = MAX_ARTIFACT_HTML_BYTES

export function canPreview(path: string): boolean {
  const e = extOf(path)
  return IMAGE.has(e) || MARKDOWN.has(e) || TABLE.has(e) || TEXT.has(e) || DOCUMENT.has(e)
}

/** `.pdf/.docx/.xlsx/.pptx` con el visor de documentos disponible en esta plataforma. */
export function canViewInViewer(path: string): boolean {
  return isViewerExt(path) && platformCaps().docViewer
}

export function isHtmlFile(path: string): boolean {
  return HTML.has(extOf(path))
}

export function fileIcon(path: string): { icon: LucideIcon; tone: string } {
  const e = extOf(path)
  if (IMAGE.has(e)) return { icon: FileImage, tone: 'text-violet-500' }
  if (TABLE.has(e) || ['xlsx', 'xls', 'numbers', 'ods'].includes(e)) return { icon: FileSpreadsheet, tone: 'text-emerald-600' }
  if (e === 'mp4') return { icon: Film, tone: 'text-accent' }
  if (['pptx', 'ppt', 'key', 'odp'].includes(e)) return { icon: Presentation, tone: 'text-orange-500' }
  if (['docx', 'doc', 'pages', 'odt', 'rtf', 'pdf', 'md', 'markdown', 'txt'].includes(e)) {
    return { icon: FileText, tone: e === 'pdf' ? 'text-red-500' : 'text-sky-600' }
  }
  if (TEXT.has(e)) return { icon: FileCode, tone: 'text-muted' }
  return { icon: File, tone: 'text-muted' }
}

/** CSV/TSV simple con comillas. */
function parseDelimited(text: string, sep: string, maxRows = 200): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length && rows.length < maxRows; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"'
        i++
      } else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"') quoted = true
    else if (c === sep) {
      row.push(cell)
      cell = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else cell += c
  }
  if ((cell || row.length) && rows.length < maxRows) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}

function CsvTable({ text, sep }: { text: string; sep: string }): React.JSX.Element {
  const t = useT()
  const rows = parseDelimited(text, sep)
  const [head, ...body] = rows
  if (!head) return <p className="text-sm text-muted">{t('tasks.deliv.emptyFile')}</p>
  return (
    <div className="overflow-auto rounded-lg border border-border">
      <table className="w-full border-collapse text-xs">
        <thead className="sticky top-0 bg-hover">
          <tr>
            {head.map((h, i) => (
              <th key={i} className="border-b border-border px-2.5 py-1.5 text-left font-semibold whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((r, i) => (
            <tr key={i} className="odd:bg-transparent even:bg-hover/40">
              {head.map((_, j) => (
                <td key={j} className="border-b border-border px-2.5 py-1 align-top whitespace-nowrap">
                  {r[j] ?? ''}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function usePreview(
  path: string | null,
  maxBytes?: number,
  version?: number
): { data: TasksFilePreview | null; error: string | null; loading: boolean } {
  const [state, setState] = useState<{ data: TasksFilePreview | null; error: string | null; loading: boolean }>({
    data: null,
    error: null,
    loading: false
  })
  useEffect(() => {
    if (!path) return
    let alive = true
    setState({ data: null, error: null, loading: true })
    cw('tasks:previewFile', maxBytes ? { path, maxBytes } : { path })
      .then((data) => alive && setState({ data, error: null, loading: false }))
      .catch((err: unknown) => alive && setState({ data: null, error: errorMessage(err), loading: false }))
    return () => {
      alive = false
    }
  }, [path, maxBytes, version])
  return state
}

function PreviewBody({ file }: { file: TasksDeliverable }): React.JSX.Element {
  const t = useT()
  const { data, error, loading } = usePreview(file.path)
  if (loading) {
    return (
      <div className="flex items-center gap-2 p-6 text-sm text-muted">
        <Loader2 size={15} className="animate-spin" /> {t('tasks.deliv.loading')}
      </div>
    )
  }
  if (error) {
    return (
      <p className="flex items-center gap-2 p-6 text-sm text-danger">
        <AlertCircle size={15} /> {error}
      </p>
    )
  }
  if (!data || data.kind === 'unsupported') {
    return <p className="p-6 text-sm text-muted">{t('tasks.deliv.noPreview')}</p>
  }
  if (data.kind === 'image' && data.dataUrl) {
    return (
      <div className="flex justify-center p-4">
        <img src={data.dataUrl} alt={baseName(file.path)} className="max-h-[70vh] max-w-full rounded-lg border border-border" />
      </div>
    )
  }
  const text = data.content ?? ''
  const e = extOf(file.path)
  return (
    <div className="p-5">
      {MARKDOWN.has(e) ? (
        <Markdown text={text} />
      ) : TABLE.has(e) ? (
        <CsvTable
          text={text}
          sep={e === 'tsv' ? '\t' : text.split('\n', 1)[0].includes(';') && !text.split('\n', 1)[0].includes(',') ? ';' : ','}
        />
      ) : (
        <pre className="overflow-auto rounded-lg bg-code p-3 font-mono text-xs whitespace-pre-wrap">{text}</pre>
      )}
      {data.truncated && <p className="mt-3 text-xs text-subtle">{t('tasks.deliv.truncated', { size: formatSize(data.size) })}</p>}
    </div>
  )
}

/** Diálogo grande de vista previa. */
export function PreviewDialog({ file, onClose }: { file: TasksDeliverable; onClose: () => void }): React.JSX.Element {
  const t = useT()
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])
  const { icon: Icon, tone } = fileIcon(file.path)
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        className="flex max-h-full w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-border bg-elevated shadow-xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2.5">
          <Icon size={16} className={tone} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold">{baseName(file.path)}</div>
            <div className="truncate font-mono text-[11px] desk:text-meta text-subtle">{file.relPath}</div>
          </div>
          <button
            type="button"
            className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-muted hover:bg-hover hover:text-fg"
            onClick={() => void openPath(file.path)}
          >
            <ExternalLink size={13} /> {t('tasks.deliv.open')}
          </button>
          <button
            type="button"
            className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-muted hover:bg-hover hover:text-fg"
            onClick={() => void reveal(file.path)}
          >
            <FolderOpen size={13} /> {t('tasks.deliv.reveal')}
          </button>
          <button
            type="button"
            title={t('tasks.deliv.close')}
            className="rounded-lg p-1 text-muted hover:bg-hover hover:text-fg"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-auto">
          <PreviewBody file={file} />
        </div>
      </div>
    </div>
  )
}

/** Miniatura en línea para imágenes. */
function ImageThumb({ file }: { file: TasksDeliverable }): React.JSX.Element | null {
  const { data } = usePreview(file.size < 4 * 1024 * 1024 ? file.path : null)
  if (!data?.dataUrl) return null
  return <img src={data.dataUrl} alt="" className="mt-1.5 max-h-28 w-full rounded-md border border-border object-cover" />
}

const ACTION_BTN =
  'flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] desk:text-meta text-muted hover:bg-hover hover:text-fg disabled:opacity-50'

/** «Abrir como artifact» para un HTML entregable: carga su contenido y usa el `ArtifactButton` de siempre. */
function HtmlArtifactAction({ file }: { file: TasksDeliverable }): React.JSX.Element | null {
  const { data } = usePreview(file.size <= ARTIFACT_MAX_BYTES ? file.path : null, ARTIFACT_MAX_BYTES, file.mtime)
  const folder = useTasks((s) => s.folder)
  if (!data || data.kind !== 'text' || data.truncated || !data.content?.trim()) return null
  const props = {
    html: data.content,
    title: baseName(file.path).replace(/\.[^.]+$/, ''),
    context: { kind: 'file' as const, path: file.path, root: file.root ?? folder ?? undefined },
    className: '!border-transparent !bg-transparent !px-1.5 !py-0.5 !text-[11px] desk:text-meta'
  }
  const slides = hasHtmlSlides(data.content)
  return (
    <>
      <ArtifactButton {...props} isSlides={slides} />
      {slides && <PresentSlidesButton {...props} />}
      <DownloadMenuButton {...props} isSlides={slides} />
    </>
  )
}

/** Agrupa por carpeta de origen: la principal (sin `root`) primero y luego cada carpeta adicional. */
function groupByRoot(files: TasksDeliverable[]): Array<{ root: string | null; files: TasksDeliverable[] }> {
  const map = new Map<string | null, TasksDeliverable[]>()
  for (const f of files) {
    const key = f.root ?? null
    const list = map.get(key)
    if (list) list.push(f)
    else map.set(key, [f])
  }
  return [...map.entries()]
    .sort(([a], [b]) => (a === null ? -1 : b === null ? 1 : a.localeCompare(b)))
    .map(([root, list]) => ({ root, files: list }))
}

/** Lista de entregables del panel derecho. `onChanged` se llama al crear archivos nuevos (PDF). */
export function DeliverableList({ files, onChanged }: { files: TasksDeliverable[]; onChanged?: () => void }): React.JSX.Element {
  const t = useT()
  const [preview, setPreview] = useState<TasksDeliverable | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const run = (fn: () => Promise<void>): void => {
    setError(null)
    setNotice(null)
    fn().catch((err: unknown) => setError(errorMessage(err)))
  }
  const withBusy = (key: string, fn: () => Promise<void>): void =>
    run(async () => {
      setBusy(key)
      try {
        await fn()
      } finally {
        setBusy((b) => (b === key ? null : b))
      }
    })
  const groups = groupByRoot(files)
  const grouped = groups.length > 1

  const downloadAll = (): void =>
    withBusy('zip', async () => {
      const out = await cw('tasks:zip', { paths: files.map((f) => f.path), suggestedName: t('tasks.deliv.zipName') })
      if (out) setNotice(t('tasks.deliv.zipSaved', { name: baseName(out) }))
    })
  const savePdf = (f: TasksDeliverable): void =>
    withBusy(`pdf:${f.path}`, async () => {
      const pdf = await cw('tasks:htmlToPdf', { path: f.path })
      setNotice(t('tasks.deliv.pdfSaved', { name: baseName(pdf.path) }))
      onChanged?.()
    })

  return (
    <>
      <div className="mb-2 flex items-center justify-between gap-2">
        <button
          type="button"
          className="flex items-center gap-1.5 rounded-lg border border-border bg-elevated px-2.5 py-1 text-xs font-medium text-muted transition hover:bg-hover hover:text-fg disabled:opacity-50"
          disabled={files.length === 0 || busy === 'zip'}
          title={t('tasks.deliv.zipTitle')}
          onClick={downloadAll}
        >
          {busy === 'zip' ? <Loader2 size={13} className="animate-spin" /> : <Archive size={13} />} {t('tasks.deliv.downloadAll')}
        </button>
      </div>
      {error && (
        <p className="mb-2 flex items-center gap-1 text-xs text-danger">
          <AlertCircle size={12} className="shrink-0" /> {error}
        </p>
      )}
      {notice && (
        <p className="mb-2 flex items-center gap-1 text-xs text-accent">
          <Check size={12} className="shrink-0" /> {notice}
        </p>
      )}
      {groups.map((g) => (
        <div key={g.root ?? '·'} className={grouped ? 'mb-3 last:mb-0' : ''}>
          {grouped && (
            <div
              className="mb-1.5 flex items-center gap-1.5 text-[11px] desk:text-meta font-medium text-subtle"
              title={g.root ?? undefined}
            >
              <FolderOpen size={12} /> {g.root ? baseName(g.root) : t('tasks.deliv.taskFolder')}
              <span className="text-subtle">· {g.files.length}</span>
            </div>
          )}
          <ul className="space-y-1.5">
            {g.files.map((f) => {
              const { icon: Icon, tone } = fileIcon(f.path)
              const viewable = canViewInViewer(f.path)
              const previewable = !viewable && canPreview(f.path)
              const html = isHtmlFile(f.path)
              const openView = (): void => (viewable ? requestViewerOpen(f.path) : setPreview(f))
              return (
                <li key={f.path} className="rounded-lg border border-border bg-elevated px-2.5 py-2">
                  <div className="flex items-start gap-2">
                    <Icon size={18} className={`mt-0.5 shrink-0 ${tone}`} />
                    <button
                      type="button"
                      className="min-w-0 flex-1 text-left"
                      title={f.relPath}
                      onClick={() => (viewable || previewable ? openView() : run(() => openPath(f.path)))}
                    >
                      <span className="block truncate text-[13px] font-medium">{baseName(f.path)}</span>
                      <span className="block truncate text-[11px] desk:text-meta text-subtle">
                        {f.relPath.includes('/') ? `${f.relPath.slice(0, f.relPath.lastIndexOf('/'))} · ` : ''}
                        {formatSize(f.size)} · {relTime(f.mtime)}
                      </span>
                    </button>
                  </div>
                  {viewable && extOf(f.path) === 'mp4' && (
                    <VideoThumbnail key={`${f.path}:${f.mtime}`} path={f.path} task onOpen={openView} />
                  )}
                  {IMAGE.has(extOf(f.path)) && <ImageThumb file={f} />}
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-1 gap-y-0.5 pl-6">
                    {(viewable || previewable) && (
                      <button type="button" className={ACTION_BTN} onClick={openView}>
                        <Eye size={12} /> {t('tasks.deliv.view')}
                      </button>
                    )}
                    <button type="button" className={ACTION_BTN} onClick={() => run(() => openPath(f.path))}>
                      <ExternalLink size={12} /> {t('tasks.deliv.open')}
                    </button>
                    {platformCaps().quickLook && (
                      <button
                        type="button"
                        className={ACTION_BTN}
                        title={t('tasks.deliv.quickLookTitle')}
                        onClick={() => run(() => cw('tasks:quickLook', { path: f.path }))}
                      >
                        <ScanEye size={12} /> {t('tasks.deliv.quickLook')}
                      </button>
                    )}
                    <button type="button" className={ACTION_BTN} onClick={() => run(() => reveal(f.path))}>
                      <FolderOpen size={12} /> {t('tasks.deliv.finder')}
                    </button>
                    {html && <HtmlArtifactAction file={f} />}
                    {html && (
                      <button
                        type="button"
                        className={ACTION_BTN}
                        disabled={busy === `pdf:${f.path}`}
                        title={t('tasks.deliv.pdfTitle')}
                        onClick={() => savePdf(f)}
                      >
                        {busy === `pdf:${f.path}` ? <Loader2 size={12} className="animate-spin" /> : <FileDown size={12} />}{' '}
                        {t('tasks.deliv.savePdf')}
                      </button>
                    )}
                    <FileReview file={f} />
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      ))}
      {preview &&
        (isHtmlFile(preview.path) ? (
          <HtmlPreviewDialog key={preview.path} file={preview} onClose={() => setPreview(null)} />
        ) : (
          <PreviewDialog file={preview} onClose={() => setPreview(null)} />
        ))}
    </>
  )
}
