import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { displayTitle } from '@shared/session-title'
import { BookOpen, Languages, Lightbulb, ListChecks, PenLine, type LucideIcon } from 'lucide-react'
import { ApprovalNotice } from '../../app/mobile/ApprovalNotice'
import { ChatComposer, type ChatComposerTools } from './ChatComposer'
import { TranslateJobs } from '../translate-pdf/TranslateJobs'
import { SessionsBackgroundJobs } from '../code/impl/BackgroundJobsConnectors'
import { rootOf } from '../../lib/session-root'
import { ErrorNotice } from '../../components/conversation/ErrorNotice'
import { LogoMark } from '../../components/Logo'
import { ChatMessageList } from './ChatMessageList'
import { shownChatApproval } from '@shared/chat-approvals'
import { ChatApprovalChip, ChatApprovalRequest } from './ChatApproval'
import { useChatApprovals } from './approvals'
import { ModelPicker } from '../../components/ModelPicker'
import { EffortPicker } from '../../components/EffortPicker'
import { NoAiBanner } from '../../components/NoAiBanner'
import { TranscriptLoader } from '../../components/TranscriptLoader'
import { UsageMeter, useUsageAction } from '../../components/UsageMeter'
import { t as tr, type MsgKey } from '@shared/i18n'
import { isRemoteSurface } from '../../lib/platform'
import { useAiGate } from '../../lib/ai-gate'
import { useT } from '../../lib/i18n'
import { useFaseCompactacion } from '../../lib/compactacion'
import { useRetryLabel } from '../../lib/retry-info'
import { onStreamReconnect, useServer } from '../../stores/server'
import { ExportMenuButton } from '../../components/ExportConversation'
import { exportChatConversation } from './export'
import { useSessions, type MessageEntry } from '../../stores/sessions'
import { useModeModel } from '../settings/preferences'
import type { ChatAttachment } from '../../lib/attachments'
import {
  CompareConfirmDialog,
  CompareControls,
  CompareView,
  RecoveryBanner,
  requestCompare,
  useCompare,
  useCompareAction,
  useCompareBoot,
  useShownCompare
} from '../compare'
import {
  abortChat,
  setChatModel,
  setChatVariant,
  reconcileChatVariant,
  compactChat,
  loadChatSessions,
  openChatSession,
  renameChat,
  resendFromMessage,
  retryChat,
  sendChatMessage
} from './actions'
import { useChat } from './store'
import { useProviders } from '../../stores/providers'
import { ReadingModeSwitch } from '../../components/ReadingModeSwitch'
import { MemoryProposalCard } from '../memory/MemoryProposalCard'
import { PersonalizeButton } from '../memory/PersonalizeButton'
import { ConversationInstructionsButton } from './ConversationInstructionsButton'
import { ChatDocPanel } from './ChatDocPanel'
import { ChatFilePanel } from './ChatFilePanel'
import { ChatProgressHud } from './ChatProgressHud'
import { ChatHomeBlocks, useChatHome } from './ChatHomeBlocks'
import { HomeIdeas } from '../../components/HomeBlocks'
import { useChatDocPanel } from './useChatDocPanel'
import { ProjectChip, useProjectAction } from '../projects/ProjectChip'
import { ProjectView } from '../projects/ProjectView'
import { useProjects } from '../projects/store'
import { chatSendFiles } from './office-overdrive'

const EMPTY: MessageEntry[] = []

function greeting(date = new Date()): string {
  const h = date.getHours()
  if (h >= 5 && h < 12) return tr('chat.greeting.morning')
  if (h >= 12 && h < 20) return tr('chat.greeting.afternoon')
  return tr('chat.greeting.evening')
}

const SUGGESTIONS: { icon: LucideIcon; label: MsgKey; prompt: MsgKey }[] = [
  { icon: PenLine, label: 'chat.suggest.write', prompt: 'chat.suggest.write.prompt' },
  { icon: Lightbulb, label: 'chat.suggest.brainstorm', prompt: 'chat.suggest.brainstorm.prompt' },
  { icon: BookOpen, label: 'chat.suggest.explain', prompt: 'chat.suggest.explain.prompt' },
  { icon: ListChecks, label: 'chat.suggest.plan', prompt: 'chat.suggest.plan.prompt' },
  { icon: Languages, label: 'chat.suggest.translate', prompt: 'chat.suggest.translate.prompt' }
]

/** Ancho (chat + panel) por debajo del cual el panel de documento se superpone al chat en vez de apretarlo (52rem = 832 px). */
const DOC_OVERLAY_BELOW = 832
function useNarrowRoot(): [(el: HTMLDivElement | null) => void, boolean] {
  const [el, setEl] = useState<HTMLDivElement | null>(null)
  const [narrow, setNarrow] = useState(false)
  useEffect(() => {
    if (!el) return
    const ro = new ResizeObserver(() => setNarrow(el.clientWidth < DOC_OVERLAY_BELOW))
    ro.observe(el)
    setNarrow(el.clientWidth < DOC_OVERLAY_BELOW)
    return () => ro.disconnect()
  }, [el])
  return [setEl, narrow]
}

export function ChatView(): React.JSX.Element {
  const t = useT()
  const ready = useServer((s) => s.status.state === 'ready' && !!s.client)
  const savingApproval = useChatApprovals((s) => s.saving)
  const activeId = useChat((s) => s.activeSessionId)
  const session = useSessions((s) => (activeId ? s.sessions[activeId] : undefined))
  const allQuestions = useChat((s) => s.questions)
  const allSessions = useSessions((s) => s.sessions)
  // Las preguntas de un ayudante (sesión hija) se ven en la conversación de su raíz.
  const questions = useMemo(
    () =>
      Object.values(allQuestions).filter((q) => !!activeId && (q.sessionID === activeId || rootOf(allSessions, q.sessionID) === activeId)),
    [allQuestions, allSessions, activeId]
  )
  const allElicitations = useChat((s) => s.elicitations)
  const allNotices = useChat((s) => s.elicitationNotices)
  // Igual que las preguntas: los formularios de un ayudante se ven en la conversación de su raíz.
  const elicitations = useMemo(
    () =>
      Object.values(allElicitations).filter(
        (e) => !!activeId && (e.sessionID === activeId || rootOf(allSessions, e.sessionID) === activeId)
      ),
    [allElicitations, allSessions, activeId]
  )
  const elicitationNotices = useMemo(
    () =>
      Object.values(allNotices).filter((n) => !!activeId && (n.sessionID === activeId || rootOf(allSessions, n.sessionID) === activeId)),
    [allNotices, allSessions, activeId]
  )
  const entries = useSessions((s) => (activeId ? (s.messages[activeId] ?? EMPTY) : EMPTY))
  const busy = useSessions((s) => (activeId ? (s.status[activeId] ?? 'idle') !== 'idle' : false))
  /** El motor está reintentando (p. ej. el modelo no está disponible): se dice en vez de quedarse en «Pensando…». */
  const retrying = useSessions((s) => (activeId ? s.status[activeId] === 'retry' : false))
  const compacting = !!useFaseCompactacion(activeId)
  const retryLabel = useRetryLabel(activeId)
  const error = useSessions((s) => (activeId ? s.errors[activeId] : null))
  const docPanel = useChatDocPanel(activeId, entries)
  const [rootRef, narrowRoot] = useNarrowRoot()
  // Cada modo recuerda su propio modelo (`modelsByMode.chat`); sin elección propia vale el predeterminado global.
  const model = useModeModel('chat')
  const variant = useChat((s) => (s.activeSessionId ? (s.variants[s.activeSessionId] ?? null) : s.lastVariant))
  const providers = useProviders((s) => s.providers)
  const { effective, gate, free, unavailable } = useAiGate(model, { strict: true })
  useEffect(() => {
    if (effective) reconcileChatVariant(effective)
  }, [effective, activeId, providers])
  const [sendError, setSendError] = useState<unknown>(null)
  const [insert, setInsert] = useState<{ text: string; key: number } | null>(null)
  // «Comparar modelos» (solo texto): activo únicamente en escritorio.
  useCompareBoot()
  const compareId = useShownCompare('chat', null)
  const home = useChatHome()
  const projectViewId = useProjects((s) => s.viewId)
  const pendingProject = useProjects((s) => s.pendingId)

  // Si la conversación abierta se eliminó (aquí o desde otro cliente), volver a "nueva".
  const listLoading = useChat((s) => s.listLoading)
  useEffect(() => {
    if (activeId && !session && !listLoading) useChat.getState().setActive(null)
  }, [activeId, session, listLoading])

  // Tras reconectar el stream, recargar los mensajes de la conversación abierta.
  useEffect(
    () =>
      onStreamReconnect(() => {
        const id = useChat.getState().activeSessionId
        const { client, connection } = useServer.getState()
        if (id && client && connection) void useSessions.getState().loadMessages(client, id, connection.chatDirectory)
      }),
    []
  )

  /** `false` = no se envió: el compositor restaura el borrador. */
  const send = async (text: string, files: ChatAttachment[] = []): Promise<boolean> => {
    setSendError(null)
    // Con una comparación armada el envío lo hace la comparación (con su diálogo previo); si se cancela, el borrador vuelve.
    if (!compacting && useCompare.getState().armed['chat:']) {
      // `false`: el compositor devuelve el mensaje a SU conversación, sin pisar lo que haya ahora en la caja.
      return await requestCompare({
        mode: 'chat',
        directory: null,
        text,
        attachments: files,
        permissionMode: activeId ? shownChatApproval(session?.permission) : useChatApprovals.getState().draft,
        freeOnly: shownModel.freeOnly
      })
    }
    const id = useChat.getState().activeSessionId
    try {
      return await sendChatMessage(text, chatSendFiles(files))
    } catch (err) {
      if (id) useSessions.getState().setError(id, typeof err === 'object' && err ? err : String(err))
      else if (!useChat.getState().activeSessionId) setSendError(err)
      return false
    }
  }

  // Reintentar / editar deshacen la conversación desde el mensaje (sin duplicarlo) y lo reenvían con sus adjuntos.
  // Si el motor no pudo ni recibirlo, el fallo se muestra como error de la conversación.
  const guarded = useCallback(
    async <T,>(fn: (id: string) => Promise<T>): Promise<T | undefined> => {
      if (!activeId) return undefined
      try {
        return await fn(activeId)
      } catch (err) {
        useSessions.getState().setError(activeId, typeof err === 'object' && err ? err : String(err))
        throw err
      }
    },
    [activeId]
  )
  const retry = useCallback(() => guarded((id) => retryChat(id)), [guarded])
  const compact = useCallback(() => guarded((id) => compactChat(id)), [guarded])
  const edit = useCallback((messageID: string, text: string) => guarded((id) => resendFromMessage(id, messageID, text)), [guarded])

  const shownModel = effective ?? model
  const plusRef = useRef<HTMLButtonElement>(null)
  const [comparing, setComparing] = useState(false)
  const projectAction = useProjectAction()
  const compareAction = useCompareAction(() => setComparing(true))
  const usageAction = useUsageAction(entries, shownModel)
  const remote = isRemoteSurface()
  const picker = remote ? (
    <div className="flex w-full items-center">
      <ModelPicker value={shownModel} unavailable={unavailable} onChange={setChatModel} />
      <EffortPicker model={shownModel} variant={variant} onChange={setChatVariant} />
      <span className="ml-auto" />
      <UsageMeter messages={entries} model={shownModel} />
    </div>
  ) : undefined
  const tools: ChatComposerTools | undefined = remote
    ? undefined
    : {
        plusRef,
        onPlusOpen: () => setComparing(false),
        actions: [projectAction, compareAction, usageAction].filter((a) => a !== null),
        access: (
          <ChatApprovalChip key={JSON.stringify([activeId, projectViewId, pendingProject])} id={activeId} disabled={busy || compacting} />
        ),
        context: (
          <>
            <ProjectChip onlyActive />
            <CompareControls
              mode="chat"
              directory={null}
              current={shownModel}
              open={comparing}
              onClose={() => setComparing(false)}
              anchor={plusRef}
            />
          </>
        ),
        model: (
          <>
            <UsageMeter messages={entries} model={shownModel} onlyHigh />
            <ModelPicker value={shownModel} unavailable={unavailable} onChange={setChatModel} plain />
            <EffortPicker
              model={shownModel}
              variant={variant}
              onChange={setChatVariant}
              collapseClass="inline desk:@max-[24rem]:sr-only"
              plain
            />
          </>
        )
      }
  const composerEl = (hero: boolean): React.JSX.Element => (
    <>
      <CompareConfirmDialog mode="chat" directory={null} />
      {!hero && <ChatBackgroundJobs sessionId={activeId} />}
      {activeId && <ChatApprovalRequest id={activeId} />}
      <TranslateJobs />
      <ChatComposer
        onSend={send}
        onAbort={() => activeId && void abortChat(activeId)}
        busy={busy}
        disabled={!ready || gate.blocked || !!savingApproval}
        placeholder={
          !ready
            ? t('chat.placeholder.connecting')
            : unavailable
              ? t('chat.placeholder.modelUnavailable')
              : gate.blocked
                ? t('chat.placeholder.noAi')
                : t('chat.placeholder.message')
        }
        footer={picker}
        tools={tools}
        autoFocusKey={activeId}
        showAttach
        insert={insert}
        hero={hero}
      />
    </>
  )
  const composer = composerEl(false)

  const notices = (
    <div className={`mx-auto w-full max-w-3xl desk:max-w-[calc(var(--measure-prose)+48px)] ${isRemoteSurface() ? 'px-4' : 'px-6'}`}>
      <RecoveryBanner mode="chat" directory={null} />
      {activeId && !busy && !isRemoteSurface() && (
        <div className="mb-2">
          <MemoryProposalCard sessionId={activeId} messages={entries} />
        </div>
      )}
      {sendError != null && (
        <div className="mb-2">
          <ErrorNotice error={sendError} variant="chat" />
        </div>
      )}
      {unavailable && (
        <div role="status" data-testid="model-unavailable-notice" className="mb-2 px-1 text-xs text-warning">
          {t('chat.modelUnavailable.notice', { model: model.modelID })}
        </div>
      )}
      <NoAiBanner
        gate={unavailable ? { blocked: false, reason: null, freeNote: false } : gate}
        freeModel={free}
        onUseFree={(m) => {
          setChatModel(m, true)
        }}
      />
    </div>
  )

  if (projectViewId && !isRemoteSurface()) return <ProjectView />

  if (compareId) {
    return (
      <div className="flex h-full flex-col">
        <RecoveryBanner mode="chat" directory={null} />
        <CompareView
          id={compareId}
          onAdopted={(info) => {
            // La sesión elegida pasa a ser una conversación normal: con título del mensaje, en la lista y abierta.
            const sid = info.column.sessionID
            if (!sid) return
            void (async () => {
              await renameChat(sid, info.promptPreview.replace(/\s+/g, ' ').trim().slice(0, 60)).catch(() => undefined)
              await loadChatSessions()
              await openChatSession(sid)
            })()
          }}
        />
        <CompareConfirmDialog mode="chat" directory={null} />
      </div>
    )
  }

  if (!activeId && isRemoteSurface()) {
    // Celular (Inicio): aviso de aprobaciones arriba, saludo a la izquierda, rejilla 2×2 de sugerencias y compositor abajo.
    return (
      <div className="flex h-full flex-col">
        <div className="shrink-0 px-4 pt-2 empty:hidden">
          <ApprovalNotice />
        </div>
        <div className="flex min-h-0 flex-1 animate-rise-in flex-col justify-center px-5">
          <h1 className="font-display text-[28px] leading-9 font-semibold tracking-[-0.02em]">{greeting()}</h1>
          <p className="mt-1 text-[16px] leading-6 text-muted">{t('chat.empty.prompt')}</p>
        </div>
        {notices}
        <div className="grid grid-cols-2 gap-2 px-4 pb-3" data-m="suggest-grid">
          {SUGGESTIONS.slice(0, 4).map(({ icon: Icon, label, prompt }) => (
            <button
              key={label}
              type="button"
              disabled={!ready}
              title={t(prompt)}
              onClick={() => setInsert({ text: t(prompt), key: Date.now() })}
              className="flex min-h-11 flex-col items-start gap-2 rounded-xl bg-elevated p-3.5 text-left shadow-sm active:bg-hover disabled:opacity-50"
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-active">
                <Icon size={16} className="text-accent" aria-hidden="true" />
              </span>
              <span className="min-w-0">
                <span className="block text-[15px] leading-5 font-medium text-fg">{t(label)}</span>
                <span className="block text-[13px] leading-4 text-muted">{t(`${label}.desc` as MsgKey)}</span>
              </span>
            </button>
          ))}
        </div>
        {composerEl(true)}
      </div>
    )
  }

  const docFullscreen = docPanel.open && docPanel.fullscreen
  const docPanelEl = docPanel.open && (
    <div
      className={`hidden shrink-0 desk:block ${docFullscreen ? 'w-full' : narrowRoot ? 'absolute inset-y-0 right-0 z-20 w-[min(100%,28rem)] bg-bg shadow-2xl' : 'w-[42%] min-w-[360px] max-w-[640px]'}`}
    >
      {' '}
      {docPanel.file && docPanel.file.mode === 'inline' ? (
        <ChatFilePanel
          file={docPanel.file}
          fullscreen={docPanel.fullscreen}
          onToggleFullscreen={docPanel.toggleFullscreen}
          onClose={docPanel.close}
        />
      ) : (
        <ChatDocPanel
          creating={docPanel.creating}
          title={docPanel.title}
          doc={docPanel.doc}
          problem={docPanel.problem}
          file={docPanel.file}
          onRetry={docPanel.retry}
          fullscreen={docPanel.fullscreen}
          onToggleFullscreen={docPanel.toggleFullscreen}
          onClose={docPanel.close}
        />
      )}
    </div>
  )

  if (!activeId) {
    return (
      <div ref={rootRef} className="relative flex h-full">
        <div className={`chat-home flex h-full min-w-0 flex-1 flex-col ${docFullscreen ? 'hidden' : ''}`}>
          <div className="drag h-12 shrink-0" data-mobile="hide" />
          <div
            className="chat-home-scroll flex min-h-0 flex-1 flex-col items-center [justify-content:safe_center] overflow-y-auto"
            data-history={home.hasChats || undefined}
          >
            <div className="chat-home-greeting flex flex-col items-center px-6 text-center">
              <div className="chat-home-gem">
                <LogoMark size={76} variant="glass" />
              </div>
              <h1>{greeting()}</h1>
              <p className="text-muted">{t('chat.empty.prompt')}</p>
            </div>
            <div className="chat-home-input w-full">
              {home.working.length > 0 && (
                <div className="chat-home-block">
                  <ChatHomeBlocks home={home} part="working" />
                </div>
              )}
              {notices}
              {composerEl(true)}
            </div>
            {home.recent.length > 0 && (
              <div className="chat-home-block">
                <ChatHomeBlocks home={home} part="resume" />
              </div>
            )}
            <div className="chat-home-block">
              <HomeIdeas
                storageKey="chat.hideIdeas"
                secondary={home.hasChats}
                label={t('chat.home.ideas')}
                showLabel={t('chat.home.ideas.show')}
                hideLabel={t('chat.home.ideas.hide')}
              >
                <div className="chat-home-ideas" role="group" aria-label={t('chat.home.ideas')}>
                  {SUGGESTIONS.slice(0, 4).map(({ icon: Icon, label, prompt }) => (
                    <button
                      key={label}
                      type="button"
                      disabled={!ready}
                      title={t(prompt)}
                      onClick={() => setInsert({ text: t(prompt), key: Date.now() })}
                      className="chat-home-idea no-drag flex items-start text-left disabled:opacity-50"
                    >
                      <span className="chat-home-icon">
                        <Icon size={19} aria-hidden="true" />
                      </span>
                      <span className="min-w-0">
                        <span className="chat-home-label block">{t(label)}</span>
                        <span className="chat-home-description block text-muted">{t(`${label}.desc` as MsgKey)}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </HomeIdeas>
            </div>
          </div>
        </div>

        {docPanelEl}
      </div>
    )
  }

  return (
    <div ref={rootRef} className="relative flex h-full">
      <div className={`relative flex h-full min-w-0 flex-1 flex-col @container ${docFullscreen ? 'hidden' : ''}`}>
        <header
          data-mobile="hide"
          className={`drag relative flex h-12 shrink-0 items-center gap-3 desk:@container border-b border-border/70 bg-bg/80 pl-4 backdrop-blur desk:pl-[calc(var(--header-inset,0px)+16px)] ${docPanel.open ? 'pr-3' : 'pr-3 desk:pr-[calc(var(--controls-inset,0px)+12px)]'}`}
        >
          <span className="min-w-0 flex-1 truncate text-left text-[13.5px] font-medium">
            {displayTitle(session?.title, t('chat.newConversation'))}
          </span>
          {!compacting && <ChatProgressHud entries={entries} busy={busy} />}
          <div
            className={`hidden h-12 shrink-0 items-center justify-end gap-1.5 desk:flex ${docPanel.open && narrowRoot ? ' desk:hidden!' : ''}`}
          >
            <ConversationInstructionsButton sessionId={activeId} />
            <PersonalizeButton />
            {session && <ExportMenuButton onAction={(a) => void exportChatConversation(session, a)} />}
            <ReadingModeSwitch surface="chat" />
          </div>
        </header>
        <TranscriptLoader sessionId={activeId} />
        <ChatMessageList
          entries={entries}
          busy={busy}
          retrying={retrying}
          retryLabel={retryLabel}
          error={error}
          onRetry={retry}
          onCompact={compact}
          onEdit={edit}
          questions={questions}
          elicitations={elicitations}
          elicitationNotices={elicitationNotices}
        />
        {notices}
        {composer}
      </div>
      {docPanelEl}
    </div>
  )
}

/** Trabajos en segundo plano de la conversación abierta (hoy el agente de Chat no lanza subagentes: sin trabajos no pinta nada). */
function ChatBackgroundJobs({ sessionId }: { sessionId: string | null }): React.JSX.Element | null {
  const client = useServer((s) => s.client)
  const directory = useServer((s) => s.connection?.chatDirectory)
  if (!sessionId || !directory) return null
  return <SessionsBackgroundJobs rootId={sessionId} directory={directory} client={client} />
}
