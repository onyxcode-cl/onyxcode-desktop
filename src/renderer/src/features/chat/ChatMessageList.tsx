import { reintentoVigente, useReintentoVigente } from '../../lib/reintento-vigente'
import { useServer } from '../../stores/server'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { DISPLAY_NAME } from '@shared/brand'
import { degradedSummaryNote, engineNote } from '@shared/engine-notes'
import type { AssistantMessage, Part, ToolPart } from '@opencode-ai/sdk/v2/client'
import { FileText, Info, Pencil, RotateCcw, RotateCw } from 'lucide-react'
import { friendlyError } from '@shared/ai-errors'
import { useT } from '../../lib/i18n'
import { useFaseCompactacion } from '../../lib/compactacion'
import type { ConvError } from '../../lib/session-reducer'
import { useSessions, type MessageEntry } from '../../stores/sessions'
import { CopyButton } from '../../components/Markdown'
import { LogoMark } from '../../components/Logo'
import { DeferredMarkdown } from '../../components/conversation/DeferredMarkdown'
import { ThinkingIndicator } from '../../components/conversation/ThinkingIndicator'
import { ActionIconButton, CopyActionButton, MessageActionsSheet } from '../../components/mobile/MessageActionsSheet'
import { TappableImage } from '../../components/mobile/ImageViewer'
import { isRemoteSurface } from '../../lib/platform'
import { useLongPress } from '../../lib/use-long-press'
import { usePrimerVisible } from '../../lib/latencia'
import { m } from '../../app/mobile/m'
import '../../app/mobile/conversation.css'
import { AssistantError } from '../../components/conversation/AssistantError'
import { Button } from '../../components/Button'
import { QuestionCard } from '../../components/QuestionCard'
import { ErrorNotice, type ErrorActions } from '../../components/conversation/ErrorNotice'
import { Reasoning } from '../../components/conversation/Reasoning'
import { ScrollToEnd } from '../../components/conversation/ScrollToEnd'
import { useStickToBottom } from '../../lib/conversation/use-stick-to-bottom'
import { isOldRow, withCv } from '../../lib/conversation/cv'
import { errorAlreadyShown } from '../../lib/conversation/errors'
import { ConversationAnnouncer } from '../../components/conversation/ConversationAnnouncer'
import { ShellBgWakeNote } from '../../components/conversation/ShellBgWakeNote'
import { VideoReminderNote } from '../../components/conversation/VideoReminderNote'
import { isShellBgNote, shellBgWakeOf } from '@shared/shell-bg-wake-marker'
import { videoReminderOf } from '@shared/video-intent'
import { ChatToolCall } from './ChatToolCall'
import { RecoveredErrorsContext } from '../code/impl/ToolCard'
import { ChatFiles } from './ChatFiles'
import { SentOfficeAction } from './SentOfficeAction'
import { ElicitationCard, ElicitationNoticeRow } from '../code/impl/ElicitationCard'
import type { ElicitationNotice, ElicitationRequest } from '@shared/mcp-elicitation'
import { chatRetryRequest, rejectChatQuestion, replyChatElicitation, replyChatQuestion } from './actions'
import { useChat, type ChatPendingQuestion } from './store'
import { stripMemoryProposalBlock } from '@shared/memory-proposal'
import { parseCompaction } from '@shared/compaction'
import { CompactionCard } from '../../components/conversation/CompactionCard'
import { StepGroup } from '../code/impl/ToolCard'
import type { ReadingMode } from '../../lib/reading-mode'
import { expandStepGroups, showReasoning, showStepGroup, useWorkView } from '../../lib/reading-mode'
import { WorkFold } from '../code/impl/WorkFold'
import { recoveredToolErrorIds, withoutRecovered } from '../../lib/conversation/recovered'
import { attentionSteps, isOngoing, segmentWork, type Segment, type WorkRole } from '../../lib/conversation/work'
import { ElementReadonlyChip } from '../browser/ElementChip'
import { elementTextsOf, isElementContextText, parseElementContext } from '../browser/element-context'

// Filas memoizadas (F7-B44): las partes y mensajes sin cambios conservan su referencia en el store, así que durante
// el streaming solo se re-renderiza lo que cambió. Todas las props son primitivas o referencias estables.
/** Imagen de un mensaje. En el celular se toca para ampliarla; en el escritorio es la misma imagen de siempre. */
function PartImage({ src, alt }: { src: string; alt: string }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const img = (
    <img src={src} alt={alt} className="max-h-56 max-w-[min(85%,20rem)] rounded-xl border border-border object-contain shadow-xs" />
  )
  if (!isRemoteSurface()) return img
  return (
    <TappableImage open={open} setOpen={setOpen} src={src} alt={alt} className="block max-w-full">
      {img}
    </TappableImage>
  )
}

/**
 * El bloque ```lazunox-memoria``` es un contrato con el modelo (lo lee `MemoryProposalCard`), no texto para leer: se quita
 * aquí, también el que todavía se está escribiendo (sin el cierre).
 */
export function hideMemoryBlock(text: string): string {
  if (!text.includes('```lazunox-memoria')) return text
  return stripMemoryProposalBlock(text)
    .replace(/```lazunox-memoria[\s\S]*$/, '')
    .trimEnd()
}

const PartView = memo(function PartView({
  part,
  live,
  streaming
}: {
  part: Part
  live: boolean
  streaming?: boolean
}): React.JSX.Element | null {
  const t = useT()
  switch (part.type) {
    case 'text': {
      // Avisos del motor (p. ej. «el modelo X no respondió; este turno se hizo con Y»): una línea llana, no el texto del modelo.
      const note = engineNote(part)
      if (note)
        return (
          <div data-testid="engine-note" className="text-xs text-muted">
            {note}
          </div>
        )
      if (part.synthetic || part.ignored || !part.text) return null
      // Resumen de emergencia: el texto se muestra tal cual y, debajo, una nota tranquila (si el motor no pone la marca, no hay nota).
      const summaryNote = degradedSummaryNote(part)
      if (summaryNote)
        return (
          <>
            <DeferredMarkdown text={hideMemoryBlock(part.text)} streaming={streaming} />
            <div data-testid="summary-note" className="flex items-center gap-1.5 text-xs text-muted">
              <Info size={12} aria-hidden /> {summaryNote}
            </div>
          </>
        )
      return <DeferredMarkdown text={hideMemoryBlock(part.text)} streaming={streaming} />
    }
    case 'reasoning':
      return <Reasoning part={part} live={live} variant="chat" />
    case 'tool':
      return <ChatToolCall part={part} />
    case 'file':
      if (part.mime.startsWith('image/') && part.url.startsWith('data:image/'))
        return <PartImage src={part.url} alt={part.filename ?? t('chat.attach.defaultName')} />
      return (
        <div className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-elevated px-2 py-1 text-xs text-muted shadow-xs">
          <FileText size={13} className="text-accent" /> {part.filename ?? part.url}
        </div>
      )
    case 'retry':
      return (
        <div {...m('meta')} className="flex items-center gap-1.5 text-xs text-muted">
          <RotateCw size={12} /> {`${t('chat.msg.retryAttempt', { attempt: part.attempt })} ${friendlyError(part.error).message}`}
        </div>
      )
    default:
      return null
  }
})

export { ThinkingIndicator }

function textOfParts(parts: Part[], hideMemory = false): string {
  return parts
    .filter((p): p is Extract<Part, { type: 'text' }> => p.type === 'text' && !p.synthetic && !p.ignored && !isElementContextText(p.text))
    .map((p) => (hideMemory ? hideMemoryBlock(p.text) : p.text))
    .filter((text) => !hideMemory || !!text)
    .join('\n\n')
}

const ChatUserRow = memo(function ChatUserRow({
  entry,
  old,
  animate,
  onEdit
}: {
  entry: MessageEntry
  old: boolean
  /** Animar la entrada (en el celular solo las filas nuevas, no el historial que se carga de golpe). */
  animate: boolean
  /** «Editar y reintentar»: recibe el id del mensaje y el texto editado. Sin él no se ofrece. */
  onEdit?: (messageID: string, text: string) => Promise<unknown>
}): React.JSX.Element {
  const t = useT()
  const text = textOfParts(entry.parts)
  const files = entry.parts.filter((p) => p.type === 'file')
  // Un bloque de elemento del navegador (texto sintético) se ve como un chip compacto, nunca como volcado.
  const elements = elementTextsOf(entry.parts).flatMap((x) => parseElementContext(x) ?? [])
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(text)
  const [pending, setPending] = useState(false)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const [sheet, setSheet] = useState(false)
  const longPress = useLongPress(() => setSheet(true))
  const mobile = isRemoteSurface()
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
    setDraft(text)
  }
  const submit = async (): Promise<void> => {
    const next = draft.trim()
    if (!onEdit || pending || (!next && files.length === 0)) return
    setPending(true)
    try {
      // `false` = no se envió (el error queda en la sesión): el editor sigue abierto con el texto.
      if ((await onEdit(entry.info.id, next)) !== false) setEditing(false)
    } catch {
      /* el fallo queda en el estado de la sesión; el editor sigue abierto */
    } finally {
      setPending(false)
    }
  }
  if (editing && onEdit) {
    return (
      <div className="flex w-full flex-col items-end gap-1.5">
        <textarea
          ref={taRef}
          value={draft}
          disabled={pending}
          rows={Math.min(8, Math.max(2, draft.split('\n').length))}
          aria-label={t('chat.msg.editAria')}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') cancel()
            else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit()
          }}
          className="w-full max-w-[85%] resize-y rounded-xl border border-border-strong bg-elevated px-3 py-2 text-[15px] focus:shadow-[0_0_0_3px_var(--accent-ring)] focus:outline-none"
        />
        <p className="max-w-[85%] text-right text-[11px] desk:text-meta text-subtle">{t('chat.msg.editNote')}</p>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" disabled={pending} onClick={cancel}>
            {t('chat.msg.editCancel')}
          </Button>
          <Button variant="primary" size="sm" disabled={pending || (!draft.trim() && files.length === 0)} onClick={() => void submit()}>
            {t('chat.msg.editSend')}
          </Button>
        </div>
      </div>
    )
  }
  return (
    <div
      data-message-id={entry.info.id}
      className={withCv(`group flex ${animate ? 'animate-rise-in ' : ''}flex-col items-end gap-1 desk:relative`, old, true)}
    >
      {elements.map((d, i) => (
        <ElementReadonlyChip key={i} detail={d} />
      ))}
      {files.map((p) => (
        <PartView key={p.id} part={p} live={false} />
      ))}
      {text && (
        <div
          {...m('user-bubble')}
          {...(longPress ? { ...longPress, 'data-long-press': '' } : {})}
          className="max-w-[85%] rounded-2xl rounded-br-md border border-accent/10 bg-user px-4 py-2.5 text-[15px] leading-relaxed whitespace-pre-wrap shadow-xs desk:max-w-[78%] desk:rounded-br-2xl desk:border-transparent desk:bg-hover desk:leading-6 desk:shadow-none"
        >
          {text}
        </div>
      )}
      {mobile && text && (
        <MessageActionsSheet
          open={sheet}
          onClose={() => setSheet(false)}
          text={text}
          actions={
            onEdit
              ? [
                  {
                    label: t('chat.msg.edit'),
                    icon: <Pencil size={20} />,
                    onSelect: () => {
                      setDraft(text)
                      setEditing(true)
                    }
                  }
                ]
              : []
          }
        />
      )}
      {!mobile && text && (
        <div className="flex opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 desk:absolute desk:top-full desk:right-0 desk:z-[1] desk:gap-0.5 desk:[&>button]:h-7 desk:[&>button]:w-7 desk:[&>button]:justify-center">
          <CopyButton text={text} label={t('chat.msg.copyMessage')} />
          {onEdit && (
            <button
              type="button"
              onClick={() => {
                setDraft(text)
                setEditing(true)
              }}
              title={t('chat.msg.edit')}
              aria-label={t('chat.msg.edit')}
              className="no-drag inline-flex items-center rounded-md px-1.5 py-1 text-muted transition-colors hover:bg-hover hover:text-fg"
            >
              <Pencil size={13} />
            </button>
          )}
        </div>
      )}
    </div>
  )
})

type Block = { kind: 'part'; part: Part; idx: number } | { kind: 'tools'; parts: ToolPart[] }

/** Agrupa las llamadas a herramienta consecutivas (2 o más) en un bloque; el resto de partes quedan sueltas, con su posición. */
function groupBlocks(parts: Part[]): Block[] {
  const out: Block[] = []
  parts.forEach((part, idx) => {
    const prev = out[out.length - 1]
    if (part.type !== 'tool') {
      out.push({ kind: 'part', part, idx })
    } else if (prev?.kind === 'tools') {
      prev.parts.push(part)
    } else if (prev?.kind === 'part' && prev.part.type === 'tool') {
      out[out.length - 1] = { kind: 'tools', parts: [prev.part, part] }
    } else {
      out.push({ kind: 'part', part, idx })
    }
  })
  return out
}

/** Modo de lectura: ¿se pinta este bloque? (resumen oculta herramientas sin error y el razonamiento). */
function showBlock(mode: ReadingMode, b: Block): boolean {
  if (b.kind === 'tools') return showStepGroup(mode, { hasPending: false, hasError: b.parts.some((p) => p.state.status === 'error') })
  if (b.part.type === 'tool') return showStepGroup(mode, { hasPending: false, hasError: b.part.state.status === 'error' })
  if (b.part.type === 'reasoning') return showReasoning(mode)
  return true
}

/** Papel de cada parte para decidir qué entra en el trabajo plegado. */
function partRole(p: Part): WorkRole {
  switch (p.type) {
    case 'tool':
      return 'tool'
    case 'reasoning':
      return p.text.trim() ? 'reasoning' : 'skip'
    case 'text':
      return p.synthetic || p.ignored || !p.text ? 'skip' : 'text'
    case 'retry':
    case 'file':
      return 'break'
    default:
      return 'skip'
  }
}

/** Chat no tiene permisos ligados a llamadas (los errores sí se ven siempre). */
const NO_PENDING: ReadonlySet<string> = new Set()

const ReplyAuthor = memo(function ReplyAuthor(): React.JSX.Element {
  return (
    <span className="reply-author">
      <LogoMark size={28} />
      {DISPLAY_NAME}
    </span>
  )
})

const ChatAssistantRow = memo(function ChatAssistantRow({
  entry,
  live,
  isLast,
  animate,
  onRetry,
  onCompact,
  old,
  source
}: {
  entry: { info: AssistantMessage; parts: Part[] }
  live: boolean
  isLast: boolean
  animate: boolean
  /** Solo se entregan a la última fila (las demás reciben `undefined`, para no romper la memoización). */
  onRetry?: ErrorActions['onRetry']
  onCompact?: ErrorActions['onCompact']
  /** Fila antigua: `content-visibility: auto`. */
  old: boolean
  /** Mensaje de la persona que inició este turno (después de agrupar las respuestas del motor). */
  source?: MessageEntry
}): React.JSX.Element {
  const t = useT()
  const lastTextIdx = live ? entry.parts.map((p) => p.type).lastIndexOf('text') : -1
  const lastTextID = lastTextIdx >= 0 ? entry.parts[lastTextIdx].id : undefined
  const mobile = isRemoteSurface()
  const text = textOfParts(entry.parts, !mobile && !live)
  const showActions = !live && !!text
  const [sheet, setSheet] = useState(false)
  const longPress = useLongPress(() => setSheet(true))
  // Las herramientas seguidas se agrupan como en Code (se pliegan con 3 o más), también en el celular (chip de resumen).
  const blocks = useMemo(() => groupBlocks(entry.parts), [entry.parts])
  // Pasos que fallaron y la IA corrigió con otra llamada a la misma herramienta: tono bajo, sin franja roja de atención.
  const recoveredIds = useMemo(() => recoveredToolErrorIds(entry.parts as never[]), [entry.parts])
  // Modo de lectura: solo escritorio (el celular conserva siempre el comportamiento de siempre).
  const readingStored = useWorkView('chat')
  const reading = mobile ? 'normal' : readingStored
  const visibleBlocks = reading === 'normal' ? blocks : blocks.filter((b) => showBlock(reading, b))
  // Escritorio: el trabajo de la respuesta (herramientas, razonamiento y la narración entre medias) va en una línea plegable.
  const segments: Segment<Part>[] | null = useMemo(() => (mobile ? null : segmentWork(entry.parts, partRole)), [mobile, entry.parts])
  const singleWork = segments?.filter((s) => s.kind === 'work').length === 1
  // Una firma por respuesta, solo en la ventana principal. Si empieza con herramientas,
  // la misma línea aloja el control de pasos en su posición original.
  const first = segments?.find((s) => s.kind === 'work' || s.items.some((part) => partRole(part) !== 'skip'))
  const author =
    !mobile && globalThis.document?.documentElement?.dataset?.shell === 'desktop' && (text || first?.kind === 'work') ? (
      <ReplyAuthor key="author" />
    ) : undefined
  return (
    <RecoveredErrorsContext.Provider value={recoveredIds}>
      <div
        data-message-id={entry.info.id}
        data-reply-start={animate && author ? '' : undefined}
        className={withCv('group flex flex-col gap-1.5 desk:gap-4', old, true)}
        {...(longPress && text ? { ...longPress, 'data-long-press': '' } : {})}
      >
        {segments
          ? segments.map((seg, si) => {
              if (seg.kind === 'plain') {
                const items = seg.items.map((part) => (
                  <PartView key={part.id} part={part} live={live} streaming={live && part.id === lastTextID} />
                ))
                if (seg === first && author) items.unshift(author)
                return items
              }
              const tools = seg.items.filter((p): p is ToolPart => p.type === 'tool')
              return (
                <WorkFold
                  key={`work-${seg.items[0].id}`}
                  author={first === seg ? author : undefined}
                  parts={seg.items as Parameters<typeof WorkFold>[0]['parts']}
                  timingParts={
                    singleWork
                      ? [
                          ...entry.parts.filter((p) => p.type === 'tool' || p.type === 'text' || p.type === 'reasoning'),
                          { type: 'message', time: { start: entry.info.time.created, end: entry.info.time.completed } }
                        ]
                      : undefined
                  }
                  timingLive={singleWork ? live : undefined}
                  tools={tools}
                  live={live && isOngoing(segments, si, partRole)}
                  view={reading}
                  root={null}
                  attention={withoutRecovered(attentionSteps(tools, NO_PENDING), recoveredIds)}
                  renderStep={(p) => <ChatToolCall part={p} />}
                  renderList={() =>
                    seg.items.map((part) => <PartView key={part.id} part={part} live={live} streaming={live && part.id === lastTextID} />)
                  }
                />
              )
            })
          : visibleBlocks.map((b, bi) =>
              b.kind === 'tools' ? (
                <StepGroup
                  key={b.parts[0].id}
                  parts={b.parts}
                  root={null}
                  live={live && bi === visibleBlocks.length - 1}
                  hasPending={false}
                  forceOpen={expandStepGroups(reading)}
                />
              ) : (
                <PartView key={b.part.id} part={b.part} live={live} streaming={live && b.idx === lastTextIdx} />
              )
            )}
        {!mobile && <ChatFiles parts={entry.parts} done={!live} />}
        {!mobile && source && <SentOfficeAction source={source} busy={live} />}
        <AssistantError
          info={entry.info}
          abortedLabel={t('chat.msg.stopped')}
          parts={entry.parts}
          variant="chat"
          onRetry={live ? undefined : onRetry}
          onCompact={live ? undefined : onCompact}
        />
        {mobile && text && (
          <MessageActionsSheet
            open={sheet}
            onClose={() => setSheet(false)}
            text={text}
            actions={
              isLast && onRetry
                ? [
                    {
                      label: t('chat.msg.retry'),
                      icon: <RotateCcw size={20} />,
                      onSelect: () => void Promise.resolve(onRetry()).catch(() => undefined)
                    }
                  ]
                : []
            }
          />
        )}
        {mobile && showActions && isLast && (
          <div className="-ml-1.5 flex items-center gap-0.5">
            <CopyActionButton text={text} label={t('chat.msg.copyReply')} />
            {onRetry && (
              <ActionIconButton label={t('chat.msg.retry')} onClick={() => void Promise.resolve(onRetry()).catch(() => undefined)}>
                <RotateCcw size={18} />
              </ActionIconButton>
            )}
          </div>
        )}
        {!mobile && showActions && (
          <div
            className={`-ml-1.5 flex items-center gap-0.5 transition-opacity ${isLast ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'} desk:[&>button]:h-7 desk:[&>button]:w-7 desk:[&>button]:justify-center`}
          >
            <CopyButton text={text} label={t('chat.msg.copyReply')} />
            {isLast && onRetry && (
              <button
                type="button"
                onClick={() => void Promise.resolve(onRetry()).catch(() => undefined)}
                title={t('chat.msg.retry')}
                aria-label={t('chat.msg.retry')}
                className="no-drag inline-flex items-center rounded-md px-1.5 py-1 text-muted transition-colors hover:bg-hover hover:text-fg"
              >
                <RotateCcw size={13} />
              </button>
            )}
          </div>
        )}
      </div>
    </RecoveredErrorsContext.Provider>
  )
})

interface Props extends ErrorActions {
  entries: MessageEntry[]
  busy: boolean
  /** El motor reintenta la respuesta (modelo caído o con error temporal). */
  retrying?: boolean
  /** Motivo conocido del reintento (p. ej. se acabó el uso gratuito); si falta se usa el texto genérico. */
  retryLabel?: string
  error?: ConvError | null
  /** Si se entrega, cada mensaje del usuario con texto ofrece «Editar y reintentar». */
  onEdit?: (messageID: string, text: string) => Promise<unknown>
  /** Preguntas con opciones que el agente espera que se contesten (herramienta `question`). */
  questions?: ChatPendingQuestion[]
  /** Formularios de conectores que esperan datos de la persona (sin marca de confianza: esa es de Code). */
  elicitations?: ElicitationRequest[]
  /** Avisos breves de formularios rechazados sin mostrarse. */
  elicitationNotices?: ElicitationNotice[]
}

/**
 * Junta los mensajes del asistente que van seguidos en una sola fila (partes en orden). Un mensaje solo no cambia (misma
 * referencia, así sigue memoizado). La fila toma el `info` del último mensaje, o el del primero con error si lo hubo, con el id del primero.
 */
export function mergeAssistantRuns(entries: MessageEntry[]): MessageEntry[] {
  const out: MessageEntry[] = []
  let run: MessageEntry[] = []
  const flush = (): void => {
    if (run.length <= 1) out.push(...run)
    else {
      const withError = run.find((e) => e.info.role === 'assistant' && e.info.error)
      // El id es el del primero: la fila conserva su clave (y su estado abierto/cerrado) cuando llegan más mensajes.
      out.push({
        info: {
          ...(withError?.info ?? run[run.length - 1].info),
          id: run[0].info.id,
          time: { ...run[run.length - 1].info.time, created: run[0].info.time.created }
        },
        parts: run.flatMap((e) => e.parts)
      } as MessageEntry)
    }
    run = []
  }
  for (const e of entries) {
    if (e.info.role === 'assistant') run.push(e)
    else {
      flush()
      out.push(e)
    }
  }
  flush()
  return out
}

export function ChatMessageList({
  entries,
  busy,
  retrying,
  retryLabel,
  error,
  onRetry,
  onCompact,
  onEdit,
  questions = [],
  elicitations = [],
  elicitationNotices = []
}: Props): React.JSX.Element {
  const t = useT()
  const { scrollRef, atBottom, onScroll, scrollToBottom } = useStickToBottom(entries[0]?.info.id)
  usePrimerVisible(entries, scrollRef)
  const mobile = isRemoteSurface()
  // Escritorio: las respuestas seguidas del asistente (el motor abre un mensaje por vuelta del modelo) se pintan como UNA sola.
  const rows = useMemo(() => (mobile ? entries : mergeAssistantRuns(entries)), [mobile, entries])
  // Sin animar el historial: contamos las filas ya agrupadas. Los fragmentos que siguen llegando conservan su misma fila.
  const firstRows = useRef<{ key: string | undefined; count: number }>({ key: rows[0]?.info.id, count: rows.length })
  if (firstRows.current.key !== rows[0]?.info.id) firstRows.current = { key: rows[0]?.info.id, count: rows.length }

  const compacting = !!useFaseCompactacion(entries[0]?.info.sessionID)
  const last = entries[entries.length - 1]
  const lastHasOutput = last?.info.role === 'assistant' && last.parts.some((p) => (p.type === 'text' && p.text) || p.type === 'tool')
  // Mientras espera una respuesta tuya el agente sigue «ocupado», pero no está pensando: no se muestra el indicador.
  const showThinking = busy && !compacting && !lastHasOutput && questions.length === 0 && elicitations.length === 0

  const sid = entries[0]?.info.sessionID
  const retryId = sid && chatRetryRequest(entries, sid)?.info.id
  const cargando = useSessions((s) => !!sid && !!s.loadingMessages[sid])
  const cliente = useServer.getState().client
  const alDia = useReintentoVigente(cliente, sid, entries, retryId, cargando, error)
  // El manejador puede seguir pendiente después de recibir otro mensaje o sustituir la conexión.
  const retry =
    !compacting && alDia && onRetry && sid && retryId
      ? () => {
          const state = useSessions.getState()
          const actual = state.messages[sid] ?? []
          if (useServer.getState().client !== cliente || chatRetryRequest(actual, sid)?.info.id !== retryId) return
          if (reintentoVigente(cliente, sid, actual, retryId, state.loadingMessages[sid], state.errors[sid])) return onRetry()
        }
      : undefined

  // Una nota de `bgshell` guardada tras Detener no quita las acciones de la última respuesta.
  const lastRow = rows.findLastIndex((e) => e.info.role !== 'user' || !isShellBgNote(e.parts))

  return (
    <div className="relative min-h-0 flex-1 desk:before:pointer-events-none desk:before:absolute desk:before:inset-x-0 desk:before:bottom-0 desk:before:h-6 desk:before:bg-gradient-to-t desk:before:from-bg desk:before:to-transparent">
      <ConversationAnnouncer busy={busy} error={error} entries={entries} />
      <div ref={scrollRef} onScroll={onScroll} className="h-full overflow-y-auto">
        <div
          className={
            mobile
              ? 'mx-auto flex max-w-3xl flex-col gap-6 px-4 pt-3 pb-4'
              : 'mx-auto flex max-w-3xl flex-col gap-7 px-6 pt-8 pb-10 desk:max-w-[calc(var(--measure-prose)+48px)] desk:gap-8 desk:pb-12'
          }
        >
          {rows.map((entry, i) => {
            const isLast = i === lastRow
            const old = isOldRow(i, rows.length)
            if (entry.info.role === 'user') {
              const wake = shellBgWakeOf(entry.parts)
              if (wake) return <ShellBgWakeNote key={entry.info.id} info={wake} />
              const reminder = videoReminderOf(entry.parts)
              if (reminder) return <VideoReminderNote key={entry.info.id} text={reminder} />
              // Compactación: una tarjeta (qué se resumió y cuánto contexto se liberó) delante del resumen, que sigue como respuesta.
              const compaction = entry.parts.find((p) => p.type === 'compaction')
              if (compaction) {
                const next = rows[i + 1]
                const latest = isLast || (i === rows.length - 2 && next.info.role === 'assistant')
                // El compositor presenta la fase activa. Un fragmento del resumen no confirma su cierre.
                if (compacting && latest) return null
                const running = busy && latest && (!next || (next.info.role === 'assistant' && !next.info.time.completed))
                return <CompactionCard key={entry.info.id} meta={parseCompaction(compaction)} running={running} />
              }
              return (
                <ChatUserRow
                  key={entry.info.id}
                  entry={entry}
                  old={old}
                  animate={i >= firstRows.current.count}
                  onEdit={compacting ? undefined : onEdit}
                />
              )
            }
            if (compacting && isLast && entry.info.summary) return null
            return (
              <ChatAssistantRow
                key={entry.info.id}
                entry={entry as { info: AssistantMessage; parts: Part[] }}
                live={busy && isLast}
                isLast={isLast}
                animate={i >= firstRows.current.count}
                onRetry={isLast ? retry : undefined}
                onCompact={!compacting && isLast ? onCompact : undefined}
                old={old}
                source={rows[i - 1]?.info.role === 'user' ? rows[i - 1] : undefined}
              />
            )
          })}
          {questions.map((q) => (
            <QuestionCard
              key={q.id}
              questions={q.questions}
              onReply={(answers) => replyChatQuestion(q, answers)}
              onReject={() => rejectChatQuestion(q)}
            />
          ))}
          {elicitations.map((e) => (
            <ElicitationCard key={e.id} request={e} onSubmit={(action, content) => replyChatElicitation(e, action, content)} />
          ))}
          {elicitationNotices.map((n) => (
            <ElicitationNoticeRow key={n.id} notice={n} onDismiss={() => useChat.getState().dismissElicitationNotice(n.id)} />
          ))}
          {showThinking && <ThinkingIndicator label={retrying ? (retryLabel ?? t('chat.msg.retrying')) : undefined} />}
          {error && !errorAlreadyShown(entries, error) && (
            <ErrorNotice error={error} variant="chat" onRetry={retry} onCompact={onCompact} />
          )}
        </div>
      </div>
      {mobile && (
        <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-4 bg-gradient-to-t from-bg to-transparent" />
      )}
      <ScrollToEnd visible={!atBottom} onClick={scrollToBottom} fresh={busy} />
    </div>
  )
}
