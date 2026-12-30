import { ErrorDeEnvio } from '../../../lib/conversation/errors'
import { useReintentoVigente, reintentoVigente } from '../../../lib/reintento-vigente'
import { modelChangeNotes } from '../../../lib/model-change-notes'
import { ModelChangeNote } from '../../../components/conversation/ModelChangeNote'
import { useTasks } from './store'
/**
 * Conversación de una tarea de Tareas: los mensajes del asistente se aplanan y las llamadas a
 * herramientas consecutivas se agrupan en bloques compactos de "Pasos" (expandibles) en lugar
 * de una lista larga de tarjetas de herramientas.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AssistantMessage, Part, PermissionRequest, ReasoningPart, ToolPart } from '@opencode-ai/sdk/v2/client'
import { AlertCircle, Brain, ChevronRight, FileText, Info, Loader2, Pencil, RotateCw, Sparkles, Undo2 } from 'lucide-react'
import { friendlyError } from '@shared/ai-errors'
import { lastRetryRequest } from '@shared/user-request'
import { t as translate } from '@shared/i18n'
import { Button } from '../../../components/Button'
import { confirmDialog } from '../../../components/ConfirmDialog'
import { stripEscalationMarkers } from './escalation-markers'
import { Markdown } from '../../../components/Markdown'
import { AssistantError } from '../../../components/conversation/AssistantError'
import { ErrorNotice } from '../../../components/conversation/ErrorNotice'
import { isOldRow, withCv } from '../../../lib/conversation/cv'
import { errorAlreadyShown } from '../../../lib/conversation/errors'
import { ConversationAnnouncer } from '../../../components/conversation/ConversationAnnouncer'
import { errorMessage } from '../../../lib/opencode'
import { usePrimerVisible } from '../../../lib/latencia'
import type { ConvError } from '../../../lib/session-reducer'
import { useSessions, type MessageEntry } from '../../../stores/sessions'
import { ActivityRow } from './ProgressPanel'
import { compactTask, editAndRetry, undoFromMessage } from './actions'
import { PermissionCard } from './PermissionPrompt'
import { ResultCard } from './ResultCard'
import { WorkingCard } from './WorkingCard'
import { RetryNotice, useIsRetrying } from './RetryNotice'
import { Spark } from '../../../components/Logo'
import { toolImages } from './computer-tools'
import { useT } from '../../../lib/i18n'
import { useFaseCompactacion } from '../../../lib/compactacion'
import { ScreenshotThumbs } from './ComputerAccess'
import { blockIdForPart } from './conversation-logic'
import { ScrollToEnd } from '../../../components/conversation/ScrollToEnd'
import { useStickToBottom } from '../../../lib/conversation/use-stick-to-bottom'
import { ElementReadonlyChip } from '../../browser/ElementChip'
import { ShellBgWakeNote } from '../../../components/conversation/ShellBgWakeNote'
import { VideoReminderNote } from '../../../components/conversation/VideoReminderNote'
import { shellBgWakeOf, type ShellBgWakeInfo } from '@shared/shell-bg-wake-marker'
import { videoReminderOf } from '@shared/video-intent'
import { elementTextsOf, isElementContextText, parseElementContext } from '../../browser/element-context'
import { clearPendingScroll, onScrollToPart, peekPendingScroll } from './scroll'
import { showPath } from './conn-paths'
import { degradedSummaryNote, engineNote } from '@shared/engine-notes'
import { friendlyTool, isInternalNoiseStep, isVisibleText } from './util'
import { isInternalAccessNoise, isPlanGateText } from '../../../lib/plan-gate'
import { expandStepGroups, useWorkView, visibleStepParts } from '../../../lib/reading-mode'
import { isRemoteSurface } from '../../../lib/platform'
import { stripMemoryProposalBlock } from '@shared/memory-proposal'
import { stripSkillProposalBlock } from '@shared/skill-proposal'

export const ATTACH_MARKER = '\n\nArchivos adjuntos (ya copiados en la carpeta de la tarea):\n' // i18n-ignore: marca del mensaje al agente (se queda en español)

type Block =
  | { kind: 'model-change'; id: string; change: import('@shared/model-change').ModelChanged; partIds: string[] }
  | {
      kind: 'user'
      id: string
      text: string
      files: string[]
      elements: string[]
      partIds: string[]
      wake?: ShellBgWakeInfo
      reminder?: string
    }
  | { kind: 'text'; id: string; text: string; partIds: string[] }
  | { kind: 'steps'; id: string; parts: Array<ToolPart | ReasoningPart>; partIds: string[] }
  | { kind: 'error'; id: string; info: AssistantMessage; parts: Part[]; partIds: string[] }
  | { kind: 'retry'; id: string; text: string; partIds: string[] }
  | { kind: 'summaryNote'; id: string; text: string; partIds: string[] }
  | { kind: 'file'; id: string; name: string; partIds: string[] }

/** Aplana los mensajes en bloques; `partIds` permite localizar el bloque de cualquier parte (búsqueda, contexto). */
function buildBlocks(entries: MessageEntry[], busy = false, compacting = false): Block[] {
  const blocks: Block[] = []
  let steps: Extract<Block, { kind: 'steps' }> | null = null
  for (const entry of entries) {
    if (compacting && entry === entries[entries.length - 1] && entry.info.role === 'assistant' && entry.info.summary) continue
    const streaming = busy && entry === entries[entries.length - 1]
    if (entry.info.role === 'user') {
      steps = null
      const raw = entry.parts
        .filter((p): p is Extract<Part, { type: 'text' }> => p.type === 'text' && !p.synthetic && !isElementContextText(p.text))
        .map((p) => p.text)
        .join('\n')
      const wake = shellBgWakeOf(entry.parts)
      const reminder = videoReminderOf(entry.parts)
      const idx = raw.indexOf(ATTACH_MARKER)
      const text = idx >= 0 ? raw.slice(0, idx) : raw
      const files =
        idx >= 0
          ? raw
              .slice(idx + ATTACH_MARKER.length)
              .split('\n')
              .map((l) => l.replace(/^-\s*/, '').trim())
              .filter(Boolean)
          : []
      for (const p of entry.parts) if (p.type === 'file') files.push(p.filename ?? p.url)
      blocks.push({
        kind: 'user',
        id: entry.info.id,
        text,
        files,
        elements: elementTextsOf(entry.parts),
        partIds: entry.parts.map((p) => p.id),
        ...(wake ? { wake } : {}),
        ...(reminder ? { reminder } : {})
      })
      continue
    }
    for (const p of entry.parts) {
      const note = engineNote(p)
      if (note) {
        steps = null
        blocks.push({ kind: 'retry', id: p.id, text: note, partIds: [p.id] })
        continue
      }
      if (p.type === 'tool' && isInternalNoiseStep(p)) continue
      if (p.type === 'tool' || (p.type === 'reasoning' && p.text.trim())) {
        if (!steps) {
          steps = { kind: 'steps', id: p.id, parts: [], partIds: [] }
          blocks.push(steps)
        }
        steps.parts.push(p as ToolPart | ReasoningPart)
        steps.partIds.push(p.id)
      } else if (isVisibleText(p)) {
        steps = null
        // Los bloques ```lazunox-memoria```/```lazunox-skill``` (propuestas de memoria/skill que el usuario
        // aprueba desde una tarjeta) son un contrato con el agente, no texto para leer: se quitan aquí, igual
        // para TODO mensaje (no solo el último).
        const text = stripEscalationMarkers(stripSkillProposalBlock(stripMemoryProposalBlock(p.text)), streaming)
        if (text) blocks.push({ kind: 'text', id: p.id, text, partIds: [p.id] })
        // Resumen de emergencia del motor: nota tranquila tras el texto del resumen.
        const summaryNote = degradedSummaryNote(p)
        if (summaryNote) blocks.push({ kind: 'summaryNote', id: `${p.id}-nota`, text: summaryNote, partIds: [p.id] })
      } else if (p.type === 'retry') {
        blocks.push({
          kind: 'retry',
          id: p.id,
          text: `${translate('tasks.conv.retryAttempt', { attempt: p.attempt })} ${friendlyError(p.error).message}`,
          partIds: [p.id]
        })
      } else if (p.type === 'file') {
        steps = null
        blocks.push({ kind: 'file', id: p.id, name: p.filename ?? p.url, partIds: [p.id] })
      }
    }
    if (entry.info.role === 'assistant' && entry.info.error) {
      steps = null
      blocks.push({ kind: 'error', id: `${entry.info.id}-err`, info: entry.info, parts: entry.parts, partIds: [] })
    }
  }
  return blocks
}

const ReasoningRow = memo(function ReasoningRow({ part }: { part: ReasoningPart }): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const seconds = part.time.end ? Math.max(1, Math.round((part.time.end - part.time.start) / 1000)) : null
  return (
    <li className="text-xs">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex items-center gap-2 text-muted hover:text-fg">
        <Brain size={12} className="shrink-0" />
        {seconds ? t('tasks.conv.thoughtFor', { seconds }) : t('tasks.conv.thinking')}
      </button>
      {open && <div className="mt-1 ml-5 border-l-2 border-border pl-2 whitespace-pre-wrap text-muted">{part.text}</div>}
    </li>
  )
})

const sameList = <T,>(a: readonly T[], b: readonly T[]): boolean => a === b || (a.length === b.length && a.every((x, i) => x === b[i]))

// Memoizados (F7-B44). Los `Block` se reconstruyen en cada render del padre (objetos y arrays nuevos), pero sus
// partes/mensajes conservan la referencia del store: el comparador mira el contenido, no el bloque.
const StepsBlock = memo(
  function StepsBlock({
    id,
    parts,
    live,
    forceOpen,
    flash,
    old
  }: {
    id: string
    parts: Array<ToolPart | ReasoningPart>
    live: boolean
    forceOpen?: boolean
    flash?: boolean
    /** Bloque antiguo: `content-visibility: auto` (nunca el resaltado por búsqueda). */
    old?: boolean
  }): React.JSX.Element {
    const t = useT()
    const [open, setOpen] = useState(false)
    useEffect(() => {
      if (forceOpen) setOpen(true)
    }, [forceOpen])
    const tools = parts.filter((p): p is ToolPart => p.type === 'tool')
    const running = live ? [...tools].reverse().find((t) => t.state.status === 'running' || t.state.status === 'pending') : undefined
    const failed = tools.filter(
      (t) => t.state.status === 'error' && !isPlanGateText(t.state.error) && !isInternalAccessNoise(t.state.error)
    ).length
    const lastTool = running ?? tools[tools.length - 1]
    const current = lastTool ? friendlyTool(lastTool, showPath) : null
    const lastShot = useMemo(() => {
      for (let i = tools.length - 1; i >= 0; i--) {
        const imgs = toolImages(tools[i])
        if (imgs.length > 0) return imgs.slice(-1)
      }
      return []
    }, [tools])
    const count = tools.length
    return (
      <div
        id={`cw-block-${id}`}
        className={withCv(
          `rounded-xl border bg-elevated/60 transition-colors duration-500 desk:bg-transparent ${flash ? 'border-accent ring-2 ring-accent/25' : 'border-border desk:border-transparent'}`,
          !!old && !flash
        )}
      >
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] text-muted hover:text-fg desk:rounded-ctl desk:px-2 desk:hover:bg-hover"
        >
          <ChevronRight size={13} className={`shrink-0 transition-transform desk:text-subtle ${open ? 'rotate-90' : ''}`} />
          {live && running ? <Spark size={15} /> : <Sparkles size={13} className="shrink-0 text-accent" />}
          <span className="shrink-0 font-medium text-fg">
            {count === 0 ? t('tasks.conv.thinkingShort') : t('tasks.conv.steps', { count })}
          </span>
          {current && (
            <span className="min-w-0 truncate">
              · {current.verb} {current.detail}
              {live && running ? '…' : ''}
            </span>
          )}
          {failed > 0 && (
            <span className="ml-auto flex shrink-0 items-center gap-1 text-xs text-danger">
              <AlertCircle size={12} /> {failed}
            </span>
          )}
        </button>
        {!open && lastShot.length > 0 && (
          <div className="px-3 pb-2 pl-8">
            <ScreenshotThumbs images={lastShot} />
          </div>
        )}
        {open && (
          <ul className="space-y-1.5 border-t border-border px-3 py-2.5 pl-8 desk:ml-[7px] desk:border-t-0 desk:border-l desk:pl-4">
            {parts.map((p) => (p.type === 'tool' ? <ActivityRow key={p.id} part={p} /> : <ReasoningRow key={p.id} part={p} />))}
          </ul>
        )}
      </div>
    )
  },
  (a, b) =>
    a.id === b.id &&
    a.live === b.live &&
    a.forceOpen === b.forceOpen &&
    a.flash === b.flash &&
    a.old === b.old &&
    sameList(a.parts, b.parts)
)

interface Props {
  compact?: boolean
  entries: MessageEntry[]
  busy: boolean
  waitingForReply?: boolean
  error?: ConvError | null
  permissions: PermissionRequest[]
  /** Contenido extra al final (p.ej. seguimientos). */
  footer?: React.ReactNode
  /** Tarea a la que pertenece la conversación: habilita «Editar y reintentar» en los mensajes del usuario. */
  taskId?: string
}

const HIGHLIGHT = 'outline-2 outline-offset-4 outline-accent/60'

/** Mensaje del usuario con «Editar y reintentar»: edita el texto y, tras confirmar, deshace desde aquí y reenvía. */
const UserMessage = memo(
  function UserMessage({
    block,
    taskId,
    flash,
    old
  }: {
    block: Extract<Block, { kind: 'user' }>
    taskId?: string
    flash: boolean
    /** Bloque antiguo: `content-visibility: auto`. */
    old?: boolean
  }): React.JSX.Element {
    const t = useT()
    const [editing, setEditing] = useState(false)
    const [draft, setDraft] = useState(block.text)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const taRef = useRef<HTMLTextAreaElement>(null)

    useEffect(() => {
      if (!editing) return
      const el = taRef.current
      if (el) {
        el.focus()
        el.setSelectionRange(el.value.length, el.value.length)
      }
    }, [editing])

    const cancel = (): void => {
      setEditing(false)
      setError(null)
      setDraft(block.text)
    }

    const submit = async (): Promise<void> => {
      const text = draft.trim()
      if (!text || !taskId || busy) return
      const ok = await confirmDialog({
        title: t('tasks.conv.editRetry'),
        message: (
          <>
            {t('tasks.conv.editMsg.pre')}
            <strong>{t('tasks.conv.editMsg.strong')}</strong>
            {t('tasks.conv.editMsg.post')}
          </>
        ),
        confirmLabel: t('tasks.conv.undoRetry'),
        danger: true
      })
      if (!ok) return
      setBusy(true)
      setError(null)
      try {
        await editAndRetry(taskId, block.id, text)
        setEditing(false)
      } catch (err) {
        setError(errorMessage(err))
      } finally {
        setBusy(false)
      }
    }

    const undoHere = async (): Promise<void> => {
      if (!taskId || busy) return
      const ok = await confirmDialog({
        title: t('tasks.conv.undoTitle'),
        message: t('tasks.conv.undoMsg'),
        confirmLabel: t('tasks.conv.undoHere'),
        danger: true
      })
      if (!ok) return
      setBusy(true)
      setError(null)
      try {
        await undoFromMessage(taskId, block.id)
      } catch (err) {
        setError(errorMessage(err))
      } finally {
        setBusy(false)
      }
    }

    if (editing && taskId) {
      return (
        <div id={`cw-block-${block.id}`} className="flex w-full flex-col items-end gap-1.5">
          <textarea
            ref={taRef}
            value={draft}
            disabled={busy}
            rows={Math.min(8, Math.max(2, draft.split('\n').length))}
            aria-label={t('tasks.conv.editAria')}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') cancel()
              else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit()
            }}
            className="w-full max-w-[85%] resize-y rounded-xl border border-border-strong bg-elevated px-3 py-2 text-[15px] focus:shadow-[0_0_0_3px_var(--accent-ring)] focus:outline-none"
          />
          {block.files.length > 0 && (
            <p className="max-w-[85%] text-right text-[11px] desk:text-meta text-subtle">{t('tasks.conv.attachNote')}</p>
          )}
          {error && <p className="max-w-[85%] text-right text-xs text-danger">{error}</p>}
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" disabled={busy} onClick={cancel}>
              {t('tasks.conv.cancel')}
            </Button>
            <Button variant="primary" size="sm" disabled={busy || !draft.trim()} onClick={() => void submit()}>
              {busy && <Loader2 size={13} className="animate-spin" />} {t('tasks.conv.retry')}
            </Button>
          </div>
        </div>
      )
    }

    return (
      <div
        id={`cw-block-${block.id}`}
        className={withCv(
          `group flex flex-col items-end gap-1.5 rounded-2xl transition-[outline-color] duration-500 ${flash ? HIGHLIGHT : 'outline-0 outline-transparent'}`,
          !!old && !flash
        )}
      >
        {block.elements.length > 0 && (
          <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5" data-testid="user-elements">
            {block.elements.flatMap((x, i) => {
              const d = parseElementContext(x)
              return d ? [<ElementReadonlyChip key={i} detail={d} />] : []
            })}
          </div>
        )}
        {block.files.length > 0 && (
          <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5">
            {block.files.map((f) => (
              <span key={f} className="flex items-center gap-1.5 rounded-lg border border-border px-2 py-1 text-xs text-muted">
                <FileText size={12} /> {f}
              </span>
            ))}
          </div>
        )}
        {block.text && (
          <div className="max-w-[85%] rounded-2xl bg-user px-4 py-2.5 text-[15px] whitespace-pre-wrap desk:max-w-[78%] desk:border-transparent desk:bg-hover desk:shadow-none">
            {block.text}
          </div>
        )}
        {taskId && block.text && (
          <div className="flex items-center gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
            <button
              type="button"
              onClick={() => {
                setDraft(block.text)
                setEditing(true)
              }}
              className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] desk:text-meta text-subtle hover:text-fg"
              title={t('tasks.conv.editHint')}
            >
              <Pencil size={11} /> {t('tasks.conv.editRetry')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void undoHere()}
              className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] desk:text-meta text-subtle hover:text-fg disabled:opacity-50"
              title={t('tasks.conv.undoHint')}
            >
              <Undo2 size={11} /> {t('tasks.conv.undoHere')}
            </button>
          </div>
        )}
        {error && <p className="max-w-[85%] text-right text-xs text-danger">{error}</p>}
      </div>
    )
  },
  (a, b) =>
    a.taskId === b.taskId &&
    a.flash === b.flash &&
    a.old === b.old &&
    a.block.id === b.block.id &&
    a.block.text === b.block.text &&
    sameList(a.block.files, b.block.files) &&
    sameList(a.block.elements, b.block.elements)
)

export function TaskConversation({
  entries,
  busy,
  waitingForReply,
  error,
  permissions,
  footer,
  taskId,
  compact
}: Props): React.JSX.Element {
  const t = useT()
  const { scrollRef, stickRef, atBottom, onScroll, scrollToBottom } = useStickToBottom(entries[0]?.info.id)
  usePrimerVisible(entries, scrollRef)
  const retrySid = taskId ?? entries[0]?.info.sessionID
  const compacting = !!useFaseCompactacion(retrySid)
  const modelChanges = useTasks((s) => (retrySid ? s.modelChanges?.[retrySid] : undefined))
  const retrying = useIsRetrying(retrySid)
  const allBlocks = useMemo(() => {
    const notes = modelChangeNotes(entries, modelChanges)
    const result: Block[] = []
    const append = (anchor: string): void => {
      for (const [index, change] of (notes.get(anchor) ?? []).entries())
        result.push({ kind: 'model-change', id: `model-change-${anchor}-${index}`, change, partIds: [] })
    }
    let anchor = ''
    for (const block of buildBlocks(entries, busy, compacting)) {
      if (block.kind === 'user' && (block.text || block.files.length)) {
        append(anchor)
        anchor = block.id
      }
      result.push(block)
    }
    append(anchor)
    return result
  }, [entries, busy, compacting, modelChanges])
  // Modo de lectura: solo escritorio (el celular conserva siempre el comportamiento de siempre).
  const readingStored = useWorkView('code')
  const reading = isRemoteSurface() ? 'normal' : readingStored
  const pendingCallIDs = useMemo(() => new Set(permissions.flatMap((p) => (p.tool ? [p.tool.callID] : []))), [permissions])
  const blocks = useMemo(
    () =>
      reading === 'normal'
        ? allBlocks
        : allBlocks.flatMap((b): Block[] => {
            if (b.kind !== 'steps') return [b]
            const parts = visibleStepParts(reading, b.parts, pendingCallIDs)
            return parts ? [{ ...b, parts }] : []
          }),
    [allBlocks, reading, pendingCallIDs]
  )
  const [forceOpenId, setForceOpenId] = useState<string | null>(null)
  const [flashId, setFlashId] = useState<string | null>(null)
  // Mientras dura un salto a una parte (búsqueda/contexto) se desactiva `content-visibility` en todos los bloques: con
  // alturas reales el `scrollIntoView` centra el destino sin saltos por las alturas estimadas de lo que se saltaba.
  const [noCv, setNoCv] = useState(false)

  // Búsqueda / panel de contexto ⇒ abrir el bloque que contiene esa parte, hacer scroll y resaltarlo.
  // Si el bloque aún no existe (la tarea se acaba de abrir), la petición queda pendiente y se atiende al aparecer.
  const goToPart = useCallback(
    (partId: string): boolean => {
      const id = blockIdForPart(blocks, partId)
      if (!id) return false
      const block = blocks.find((b) => b.id === id)
      stickRef.current = false
      if (block?.kind === 'steps') setForceOpenId(id)
      setFlashId(id)
      setNoCv(true)
      setTimeout(() => document.getElementById(`cw-block-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60)
      setTimeout(() => setFlashId((cur) => (cur === id ? null : cur)), 2000)
      setTimeout(() => setNoCv(false), 2500)
      clearPendingScroll(partId)
      return true
    },
    [blocks, stickRef]
  )
  useEffect(() => onScrollToPart((partId) => void goToPart(partId)), [goToPart])
  useEffect(() => {
    const pid = peekPendingScroll()
    if (pid) goToPart(pid)
  }, [goToPart])

  const onCompact = useMemo(() => (taskId ? () => compactTask(taskId) : undefined), [taskId])
  // «Reintentar»: el mismo camino que «Editar y reintentar» con el texto original, así que pide la misma confirmación.
  const retryId = taskId && lastRetryRequest(entries, taskId, isElementContextText)?.info.id
  const cliente = useTasks.getState().client
  const cargando = useSessions((s) => !!taskId && !!s.loadingMessages[taskId])
  const alDia = useReintentoVigente(cliente, taskId, entries, retryId, cargando, error)
  const lastAsk =
    retryId && alDia && allBlocks.findLast((b): b is Extract<Block, { kind: 'user' }> => b.kind === 'user' && b.id === retryId && !!b.text)
  const onRetry =
    taskId && lastAsk && !busy && !compacting
      ? async (): Promise<void> => {
          const vigente = () => {
            const state = useSessions.getState()
            const actual = state.messages[taskId] ?? []
            return (
              useTasks.getState().client === cliente &&
              lastRetryRequest(actual, taskId, isElementContextText)?.info.id === lastAsk.id &&
              reintentoVigente(cliente, taskId, actual, lastAsk.id, state.loadingMessages[taskId], state.errors[taskId])
            )
          }
          if (!vigente()) return
          const ok = await confirmDialog({
            title: t('tasks.conv.editRetry'),
            message: (
              <>
                {t('tasks.conv.editMsg.pre')}
                <strong>{t('tasks.conv.editMsg.strong')}</strong>
                {t('tasks.conv.editMsg.post')}
                {lastAsk.files.length > 0 && ` ${t('tasks.conv.attachNote')}`}
              </>
            ),
            confirmLabel: t('tasks.conv.undoRetry'),
            danger: true
          })
          if (!ok || !vigente()) return
          await editAndRetry(taskId, lastAsk.id, lastAsk.text, vigente).catch((err) =>
            useSessions.getState().setError(taskId, ErrorDeEnvio.desde(err))
          )
        }
      : undefined

  return (
    <div hidden={compact} className="relative min-h-0 flex-1">
      <ConversationAnnouncer busy={busy} error={error} entries={entries} />
      <div ref={scrollRef} onScroll={onScroll} className="h-full overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-8 desk:max-w-[calc(var(--measure-prose)+48px)] desk:gap-8">
          {blocks.map((b, i) => {
            switch (b.kind) {
              case 'model-change':
                return <ModelChangeNote key={b.id} change={b.change} />
              case 'user':
                if (b.wake) return <ShellBgWakeNote key={b.id} info={b.wake} />
                if (b.reminder) return <VideoReminderNote key={b.id} text={b.reminder} />
                return (
                  <UserMessage
                    key={b.id}
                    block={b}
                    taskId={compacting ? undefined : taskId}
                    flash={flashId === b.id}
                    old={!noCv && isOldRow(i, blocks.length)}
                  />
                )
              case 'text':
                return (
                  <div
                    key={b.id}
                    id={`cw-block-${b.id}`}
                    className={withCv(
                      `rounded-lg transition-[outline-color] duration-500 ${flashId === b.id ? HIGHLIGHT : 'outline-0 outline-transparent'}`,
                      !noCv && flashId !== b.id && isOldRow(i, blocks.length)
                    )}
                  >
                    <Markdown text={b.text} highlight={!(busy && i === blocks.length - 1)} />
                  </div>
                )
              case 'steps':
                return (
                  <StepsBlock
                    key={b.id}
                    id={b.id}
                    parts={b.parts}
                    live={busy && i === blocks.length - 1}
                    forceOpen={forceOpenId === b.id || expandStepGroups(reading)}
                    flash={flashId === b.id}
                    old={!noCv && isOldRow(i, blocks.length)}
                  />
                )
              case 'error':
                return (
                  <AssistantError
                    key={b.id}
                    info={b.info}
                    abortedLabel={t('tasks.conv.stopped')}
                    parts={b.parts}
                    onRetry={i === blocks.length - 1 ? onRetry : undefined}
                    onCompact={taskId && i === blocks.length - 1 && !busy ? onCompact : undefined}
                  />
                )
              case 'retry':
                return (
                  <div key={b.id} className="flex items-center gap-1.5 text-xs text-muted">
                    <RotateCw size={12} /> {b.text}
                  </div>
                )
              case 'summaryNote':
                return (
                  <div key={b.id} data-testid="summary-note" className="flex items-center gap-1.5 text-xs text-muted">
                    <Info size={12} aria-hidden /> {b.text}
                  </div>
                )
              case 'file':
                return (
                  <div
                    key={b.id}
                    className="inline-flex items-center gap-1.5 self-start rounded-md border border-border px-2 py-1 text-xs text-muted"
                  >
                    <FileText size={13} /> {b.name}
                  </div>
                )
              default:
                return null
            }
          })}
          {permissions.map((p) => (
            <PermissionCard key={p.id} request={p} />
          ))}
          {busy &&
            !waitingForReply &&
            !compacting &&
            permissions.length === 0 &&
            (retrying ? <RetryNotice sessionId={retrySid!} /> : <WorkingCard entries={entries} />)}
          {error && !errorAlreadyShown(entries, error) && <ErrorNotice error={error} onRetry={onRetry} onCompact={onCompact} />}
          {!busy && !compacting && taskId && <ResultCard taskId={taskId} />}
          {footer}
        </div>
      </div>
      <ScrollToEnd visible={!atBottom} onClick={scrollToBottom} />
    </div>
  )
}
