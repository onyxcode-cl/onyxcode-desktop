import { reintentoVigente, ErrorDeHistorial } from '../../lib/reintento-vigente'
import { ErrorDeEnvio } from '../../lib/conversation/errors'
/**
 * Acciones del modo Chat sobre el SDK de OpenCode (v2).
 * Patrón reutilizable para Code/Tareas: cambiar `directory` y `agent`.
 */
import { PERMISSION_REPLACE_BODY } from '@shared/permission-rules'
import { chatApprovalMode, chatApprovalRules, shownChatApproval } from '@shared/chat-approvals'
import { continueChat, loadChatApprovals, resumeChatApprovals, stopChatApprovals, selectChatApproval, useChatApprovals } from './approvals'
import { NO_AI_ERROR } from '@shared/ai-errors'
import { isShellBgNote } from '@shared/shell-bg-wake-marker'
import { lastRetryRequest } from '@shared/user-request'
import { isElementContextText } from '../browser/element-context'
import { t } from '@shared/i18n'
import { buildChatSystemPrompt } from '@shared/chat-prompt'
import { videoCorrection, videoEffort, withVideoCorrection, withVideoPrompt, type ReminderMessage } from '@shared/video-intent'
import type { ChatProjectContext } from '@shared/personal-context'
import type { ModelRef } from '@shared/types'
import { deferWorkingChange } from '../../lib/working-change'
import { latenciaAdmision, latenciaEnvio } from '../../lib/latencia'
import { faseCompactacion, iniciarCompactacion, prepararEnvioCompactado, recuperarCompactaciones } from '../../lib/compactacion'
import { CHAT_AGENT } from '@shared/types'
import { isRemoteSurface } from '../../lib/platform'
import { useSettings } from '../../stores/settings'
import { catalogModel } from '../../stores/providers'
import { loadPromptMemory } from '../memory/memory-client'
import { isSafeAttachmentUrl } from '../../lib/attachments'
import { setDraft } from '../../stores/drafts'
import { officeOriginalFiles, rememberOfficeOriginal, sentOfficeAttachments, sentOfficeKey, type OfficeOriginal } from './office-overdrive'
import { pdfRoute } from '@shared/attach-adapt'
import {
  elicitationsForReconciliation,
  listElicitations,
  replyElicitation,
  splitStillPending,
  type ElicitationAction,
  type ElicitationReplyResult,
  type ElicitationRequest,
  type ElicitationValue
} from '@shared/mcp-elicitation'
import { pdfToImages, pdfToText } from '../../lib/pdf-pages'
import { useProviders } from '../../stores/providers'
import { currentAiGate } from '../../lib/ai-gate'
import { errorMessage } from '../../lib/opencode'
import { HistoryTimeoutError } from '../../lib/history-reads'
import { readPending, pendingQuestionList } from '../../lib/pending-reads'
import { elicitationConn } from '../../lib/elicitation-conn'
import {
  beforeMessage,
  byMessage,
  interruptSettledSessions,
  reconcilePending,
  reconcileRunStatus,
  runStatusScope,
  unchangedSince
} from '../../lib/session-reducer'
import { sameDir } from '../../stores/eventRouter'
import { onOpencodeEvent, onStreamReconnect, useServer } from '../../stores/server'
import { registerVideoReminderMode } from '../../lib/video-reminder'
import { sameModel } from '@shared/model-change'
import { rootOf } from '../../lib/session-root'
import { acuseMensaje, idTransporte } from '../../lib/acuse-mensaje'
import { deshacerReintento, revertirParaReintento } from '../../lib/revertir-para-reintento'
import { esperarReposo } from '../../lib/esperar-reposo'
import { startTurn, stopMarker } from '../code/impl/turn-origin'
import { MAIN_SOURCE, sessionsKey, useSessions, type MessageEntry } from '../../stores/sessions'
import { compactLimitBody, freeRequestParts, verifyFreeRequest } from '@shared/free-request'
import {
  adoptFreeModel,
  chosenWithoutLimit,
  automaticMode,
  resolveModelForMode,
  setModeModel,
  trackModelPicks
} from '../settings/preferences'
import { isArchivedSession } from '../tasks/impl/util'
import { formReads, questionReads, useChat, type ChatPendingQuestion } from './store'
import { clearConversationInstructions, getConversationInstructions } from './conversation-instructions'
import { getExtras } from '../../lib/extrasApi'
import { useProjects } from '../projects/store'
import { markFirstStepDone, noteFirstStepsActivity } from '../../stores/first-steps'
import type { Part } from '@opencode-ai/sdk/v2/client'

function ctx() {
  const { client, connection } = useServer.getState()
  if (!client || !connection) throw new Error(t('chat.server.notReady'))
  return { client, connection, directory: connection.chatDirectory }
}

// Guarda del LRU de `messages`: la conversación abierta nunca se desaloja.
useSessions.getState().addEvictionGuard(() => {
  const id = useChat.getState().activeSessionId
  return id ? [id] : []
})

function pendingRead<T extends { id: string; sessionID: string }>(reads: typeof questionReads) {
  const { client, connection } = useServer.getState()
  const finish = reads.start()
  return (cur: Record<string, T>, server: T[] | undefined) => {
    const now = useServer.getState()
    const changes = finish(!!server && client === now.client && connection === now.connection)
    if (!changes || !server || !connection) return
    // Las tarjetas tocadas durante la lectura quedan fuera de su alcance, incluso si ya se retiraron.
    const inScope = (item: T) => !changes.has(item.id) && inChat(item.sessionID, connection.chatDirectory)
    return reconcilePending({ cur, before: cur, server: server.filter(inScope), inScope })
  }
}

class HistoryRefreshError extends ErrorDeHistorial {}

// El historial activo también se actualiza al reconectar con Ajustes abierto.
onStreamReconnect(() => {
  questionReads.reset()
  formReads.reset()
  const active = useChat.getState().activeSessionId
  const store = useSessions.getState()
  store.invalidateLoaded((src) => src === MAIN_SOURCE, active ? [active] : [])
  const { client, connection } = useServer.getState()
  if (active && client && connection) {
    const current = () => useServer.getState().client === client && useServer.getState().connection === connection
    void store.loadMessages(client, active, connection.chatDirectory, { source: MAIN_SOURCE, current, reconnect: true }).then(
      (applied) => {
        if (applied && current() && useSessions.getState().errors[active] instanceof HistoryRefreshError) store.setError(active, null)
      },
      (err) => {
        const previous = useSessions.getState().errors[active]
        if (current() && (!previous || previous instanceof HistoryRefreshError))
          store.setError(active, new HistoryRefreshError(errorMessage(err)))
      }
    )
  }
  void loadChatApprovals()
  void loadChatQuestions() // una pregunta pudo llegar (o contestarse desde otro cliente) mientras no había stream
  void loadChatElicitations() // y un formulario de conector, igual
})

/**
 * Recordatorio automático de video en Chat (`lib/video-reminder`): conversaciones raíz del agente de Chat, en reposo, sin
 * pregunta ni formulario pendientes y con la IA de Chat disponible. Nunca desde el celular (lo envía el escritorio).
 */
registerVideoReminderMode(
  {
    name: 'chat',
    client: () => useServer.getState().client,
    owns: (sid, directory, agent) =>
      agent === CHAT_AGENT &&
      sameDir(directory, useServer.getState().connection?.chatDirectory) &&
      !useSessions.getState().sessions[sid]?.parentID,
    ready: (sid) => {
      if (isRemoteSurface() || (useSessions.getState().status[sid] ?? 'idle') !== 'idle') return false
      const { questions, elicitations } = useChat.getState()
      if (Object.values(questions).some((q) => q.sessionID === sid) || Object.values(elicitations).some((e) => e.sessionID === sid))
        return false
      const { effective, gate } = currentAiGate(resolveModelForMode('chat'), { strict: true, automatic: automaticMode('chat') })
      return !gate.blocked && !!effective
    },
    // La puerta de IA se evalúa sobre el modelo del PEDIDO (con el que sale el recordatorio), no sobre el que Chat tenga elegido ahora.
    modelAllowed: (model) => {
      const { effective, gate } = currentAiGate(model, { strict: true })
      return !gate.blocked && !!effective && sameModel(effective, model)
    },
    markBusy: (sid) => useSessions.getState().setStatus(sid, 'busy'),
    markIdle: (sid) => useSessions.getState().setStatus(sid, 'idle')
  },
  onOpencodeEvent
)

function inChat(sid: string, directory: string): boolean {
  const { sessions, sessionSource } = useSessions.getState()
  const s = sessions[sid]
  return !!s && (sessionSource[sid] ?? MAIN_SOURCE) === MAIN_SOURCE && sameDir(s.directory, directory)
}

/**
 * Preguntas estructuradas pendientes del agente de Chat (herramienta `question`). Se RECONSTRUYEN desde el servidor
 * (como Code, F7-B16): lo contestado desde otro cliente no queda pegado y lo que llegó por evento durante la petición se
 * conserva. Si la petición falla no se toca nada.
 */
export async function loadChatQuestions(): Promise<void> {
  const { client, connection } = useServer.getState()
  if (!client || !connection) return
  const directory = connection.chatDirectory
  const finish = pendingRead<ChatPendingQuestion>(questionReads)
  const res = await readPending((signal) => client.question.list({ directory }, { signal })).catch(() => null)
  const server = pendingQuestionList(res)?.map((q) => ({ id: q.id, sessionID: q.sessionID, questions: q.questions }))
  const next = finish(useChat.getState().questions, server)
  if (next) useChat.getState().setQuestions(next)
}

/** Responde una pregunta del agente (una lista de respuestas por pregunta); la conversación sigue sola. */
export async function replyChatQuestion(q: ChatPendingQuestion, answers: string[][]): Promise<void> {
  const { client, directory } = ctx()
  const res = await client.question.reply({ requestID: q.id, answers, directory })
  if (res.error) throw new Error(errorMessage(res.error))
  useChat.getState().removeQuestion(q.id)
}

/** «Omitir»: rechaza la pregunta (el agente sigue sin esa respuesta). */
export async function rejectChatQuestion(q: ChatPendingQuestion): Promise<void> {
  const { client, directory } = ctx()
  const res = await client.question.reject({ requestID: q.id, directory })
  if (res.error) throw new Error(errorMessage(res.error))
  useChat.getState().removeQuestion(q.id)
}

/**
 * Formularios de conectores pendientes de Chat (`GET /mcp/elicitation`, ruta propia del motor: `fetch` y no SDK). Se reconstruyen desde
 * el servidor como las preguntas. Si el motor no tiene la ruta (oficial, externo o anterior) o falla, no se toca nada.
 */
export async function loadChatElicitations(): Promise<void> {
  const { connection } = useServer.getState()
  const conn = elicitationConn()
  if (!conn || !connection) return
  const directory = connection.chatDirectory
  const finish = pendingRead<ElicitationRequest>(formReads)
  const res = await listElicitations(conn, directory).catch(() => null)
  const current = useChat.getState().elicitations
  const next = finish(current, res?.available ? elicitationsForReconciliation(res, current) : undefined)
  if (next) useChat.getState().setElicitations(next)
}

/**
 * Contesta un formulario de conector. Contestado o inexistente (404): la tarjeta se va. 400 (contenido inválido) u otro error: queda
 * abierta y el resultado trae los motivos.
 */
export async function replyChatElicitation(
  e: ElicitationRequest,
  action: ElicitationAction,
  content?: Record<string, ElicitationValue>
): Promise<ElicitationReplyResult> {
  const conn = elicitationConn()
  if (!conn) return { ok: false, error: t('chat.server.notReady') }
  const res = await replyElicitation(conn, e.id, action, content, useServer.getState().connection?.chatDirectory)
  if (res.ok || 'gone' in res) useChat.getState().removeElicitation(e.id)
  return res
}

/** Detener: cancela los formularios de la conversación detenida y de sus ayudantes (el motor además los cierra al abortar la llamada). */
export async function cancelChatElicitationsOf(sessionID: string): Promise<void> {
  const sessions = useSessions.getState().sessions
  const mine = Object.values(useChat.getState().elicitations).filter(
    (e) => e.sessionID === sessionID || rootOf(sessions, e.sessionID) === sessionID
  )
  // Solo los que el motor aún tiene pendientes: los que cerró al abortar ya no existen y contestarlos daría 404 (error de red en consola).
  const conn = elicitationConn()
  const directory = useServer.getState().connection?.chatDirectory
  const { pending, closed } = conn ? await splitStillPending(conn, mine, () => directory) : { pending: mine, closed: [] }
  for (const e of closed) useChat.getState().removeElicitation(e.id)
  await Promise.allSettled(pending.map((e) => replyChatElicitation(e, 'cancel')))
}

let listRequest = 0
export async function loadChatSessions(more?: boolean): Promise<void> {
  const request = ++listRequest
  const chat = useChat.getState()
  const { client, connection } = useServer.getState()
  const current = () => useServer.getState().client === client && useServer.getState().connection === connection
  chat.setListState({ listLoading: true, listError: null })
  let listError: string | null = null
  try {
    if (!client || !connection) throw new Error(t('chat.server.notReady'))
    const sessions = useSessions.getState()
    const directory = connection.chatDirectory
    const applied =
      more === undefined
        ? await sessions.loadSessions(client, directory, undefined, current)
        : await sessions.loadMoreSessions(client, directory, undefined, more, current)
    if (applied && current()) {
      // Un error o una página parcial no confirman una baja. El evento de baja sí lo hace.
      const { activeSessionId } = useChat.getState()
      const now = useSessions.getState()
      if (
        activeSessionId &&
        (activeSessionId === chat.activeSessionId || sessions.sessions[activeSessionId]?.directory === directory) &&
        !now.sessions[activeSessionId] &&
        now.moreSessions[sessionsKey(directory)] === false
      )
        chat.setActive(null)
      if (request !== listRequest) chat.setListState({ listError: null })
    }
  } catch (err) {
    listError = errorMessage(err)
  } finally {
    if (request === listRequest) chat.setListState({ listLoading: false, ...(current() ? { listError } : {}) })
  }
}

/**
 * Tras reconectar el stream: lee `session.status` del servidor y limpia los spinners de sesiones de
 * Chat que quedaron `busy` porque se perdió el evento de fin (F6-B5). Errores de red se ignoran.
 */
export async function syncChatRunStatus(): Promise<void> {
  const { client, connection } = useServer.getState()
  if (!client || !connection) return
  const directory = connection.chatDirectory
  const before = useSessions.getState().status
  const res = await readPending((signal) => client.session.status({ directory }, { signal })).catch(() => null)
  const data = res?.data
  if (!data || useServer.getState().connection !== connection) return
  recuperarCompactaciones(connection, directory, data)
  // Se lee el estado JUSTO antes del `set` (no antes del fetch) y se excluyen las sesiones que cambiaron durante
  // la petición. El ámbito incluye las entradas de `status` sin sesión (huérfanas tras reiniciar el sidecar).
  const { sessions, sessionSource, status } = useSessions.getState()
  const scope = unchangedSince(
    runStatusScope({ sessions, sessionSource, status }, directory, (src) => src === MAIN_SOURCE),
    before,
    status
  )
  const next = reconcileRunStatus(status, data, scope)
  if (next) {
    const messages = interruptSettledSessions(status, next, useSessions.getState().messages)
    useSessions.setState(messages ? { status: next, messages } : { status: next })
  }
}

function resetDraftAccess(): void {
  if (useChatApprovals.getState().draft === 'bypass') useChatApprovals.setState({ draft: 'auto' })
}

useProjects.subscribe((current, previous) => {
  if (current.pendingId !== previous.pendingId || current.viewId !== previous.viewId) resetDraftAccess()
})

export async function openChatSession(sessionID: string | null): Promise<void> {
  resetDraftAccess()
  useChat.getState().setActive(sessionID)
  // Abrir una conversación saca de la pantalla de proyecto y suelta el proyecto elegido para la conversación nueva.
  useProjects.getState().closeProject()
  useProjects.getState().setPending(null)
  if (!sessionID) return
  const { client, directory } = ctx()
  const store = useSessions.getState()
  // Reabrir fija la sesión (activa + acceso) ANTES de cargar: así no se desaloja a mitad de la recarga.
  store.touchSession(sessionID)
  // `loaded` y no `messages[id]`: pueden existir mensajes parciales por eventos sueltos (F6-B12).
  if (!store.loaded[sessionID]) {
    try {
      const current = () => useServer.getState().client === client && useServer.getState().connection?.chatDirectory === directory
      if (!(await store.loadMessages(client, sessionID, directory, { source: MAIN_SOURCE, current }))) return
      if (current() && useSessions.getState().errors[sessionID] instanceof HistoryRefreshError) store.setError(sessionID, null)
    } catch (err) {
      store.setError(sessionID, err instanceof HistoryTimeoutError ? new HistoryRefreshError(errorMessage(err)) : errorMessage(err))
    }
  }
  void loadChatApprovals()
  void loadChatQuestions() // una pregunta pendiente de esta conversación (p. ej. la app estaba cerrada) se muestra al abrirla
  void loadChatElicitations() // y un formulario de conector pendiente
}

export function newChat(): void {
  resetDraftAccess()
  useChat.getState().setActive(null)
  useProjects.getState().closeProject()
  useProjects.getState().setPending(null)
}

/** Adjunto de un mensaje de usuario que se vuelve a enviar tal cual (reintento / edición). */
export interface ResendFile extends OfficeOriginal {
  mime: string
  filename?: string
  url: string
}

/**
 * Cada PDF viaja como el modelo lo sabe leer: directo si lo acepta (ve el diseño), si no como imágenes de las páginas, y
 * si el modelo solo lee texto, como texto. Si no se sabe qué lee el modelo, se envía tal cual (como antes).
 */
async function adaptFilesForModel(files: ResendFile[], providerID: string, modelID: string): Promise<ResendFile[]> {
  if (!files.some((f) => f.mime === 'application/pdf')) return files
  const caps = useProviders.getState().providers.find((p) => p.id === providerID)?.models[modelID]?.capabilities.input
  const route = pdfRoute(caps)
  if (!route || route === 'direct') return files
  const out: ResendFile[] = []
  for (const f of files) {
    if (f.mime !== 'application/pdf') {
      out.push(f)
      continue
    }
    const name = f.filename ?? t('chat.attach.defaultName')
    const r = route === 'images' ? await pdfToImages(f.url, name) : await pdfToText(f.url, name)
    if (!r.ok) throw new Error(t(`chat.attach.pdf.err.${r.reason}.${route}`, { name }))
    out.push(...r.parts)
    if (r.truncated)
      out.push({ mime: 'text/plain', filename: `${name}.nota.txt`, url: textNote(t(`chat.attach.pdf.truncated.${route}`, { name })) })
  }
  return out
}

function textNote(text: string): string {
  return `data:text/plain;base64,${btoa(unescape(encodeURIComponent(text)))}`
}

/** Nivel de esta conversación, o el último elegido si aún no se creó. */
export function currentChatVariant(sessionID = useChat.getState().activeSessionId): string | null {
  const s = useChat.getState()
  return sessionID ? (s.variants[sessionID] ?? null) : s.lastVariant
}

export function setChatVariant(variant: string | null): void {
  useChat.getState().setVariant(variant)
}

/** Un nivel incompatible vuelve a estándar; antes de cargar el catálogo no se descarta la elección. */
export function reconcileChatVariant(model: ModelRef, sessionID = useChat.getState().activeSessionId): string | null {
  const variant = currentChatVariant(sessionID)
  const { providers, loaded } = useProviders.getState()
  const info = providers.find((p) => p.id === model.providerID)?.models[model.modelID]
  if (variant && (info || loaded) && !Object.hasOwn(info?.variants ?? {}, variant)) {
    const chat = useChat.getState()
    chat.setVariant(null, sessionID, sessionID === chat.activeSessionId)
    return null
  }
  return variant
}

/** Devuelve `true` si el motor aceptó el mensaje; `false` si lo rechazó (el error queda en la sesión). Lanza si no pudo ni intentarlo. */
export async function sendChatMessage(text: string, files: ResendFile[] = []): Promise<boolean> {
  const id = useChat.getState().activeSessionId
  const target = captureChatSend(id)
  if (id && faseCompactacion(id)) {
    if (!(await prepararEnvioCompactado(id))) return false
    if (!sameChatConnection(target) || useChat.getState().activeSessionId !== id) return false
  }
  return sendChatTo(target, text, files)
}

function captureChatSend(sessionID: string | null) {
  const target = ctx()
  const { pendingId, viewId } = useProjects.getState()
  // Modelo efectivo en el momento de enviar, también cuando se reintenta un mensaje.
  const wanted = resolveModelForMode('chat')
  const { effective, gate } = currentAiGate(wanted, { strict: true, automatic: automaticMode('chat') })
  if (gate.reason === 'model-unavailable')
    throw new Error(wanted.freeOnly ? t('errors.freePrice') : t('chat.modelUnavailable.send', { model: wanted.modelID }))
  if (gate.blocked || !effective) throw NO_AI_ERROR
  const variant = reconcileChatVariant(effective, sessionID)
  const approval = useChatApprovals.getState().draft
  return { ...target, sessionID, pendingId, viewId, model: effective, variant, approval }
}

function sameChatConnection({ client, connection }: ReturnType<typeof ctx>): boolean {
  const current = useServer.getState()
  return current.client === client && current.connection === connection
}

async function sendChatTo(target: ReturnType<typeof captureChatSend>, text: string, files: ResendFile[]): Promise<boolean> {
  // Seguridad: el agente `chat` no tiene acceso al disco, pero el motor LEE cualquier parte `file` con URL `file://`
  // sin pasar por los permisos del agente. Desde Chat solo salen adjuntos `data:` (contenido ya leído en el compositor).
  if (files.some((f) => !isSafeAttachmentUrl(f.url))) throw new Error(t('chat.attach.errUrl'))
  const { client, directory, model, variant, pendingId, viewId } = target
  const sessions = useSessions.getState()
  const ensureConnected = (): void => {
    if (!sameChatConnection(target)) throw new Error(t('chat.server.notReady'))
  }
  files = await adaptFilesForModel(files, model.providerID, model.modelID)
  if (model.freeOnly) await verifyFreeRequest(client, directory, model)
  ensureConnected()
  noteFirstStepsActivity()

  if (target.sessionID) return sendChatPrompt(target, target.sessionID, text, files)

  const res = await client.session.create({
    directory,
    agent: CHAT_AGENT,
    ...(isRemoteSurface() ? {} : { permission: chatApprovalRules(target.approval), ...PERMISSION_REPLACE_BODY }),
    metadata: { mode: 'chat' }
  })
  if (res.error || !res.data) throw new Error(errorMessage(res.error))
  const sessionID = res.data.id
  ensureConnected()
  sessions.upsertSession(res.data)
  if (target.approval === 'bypass') resetDraftAccess()
  useSessions.setState((s) => ({
    messages: { ...s.messages, [sessionID]: s.messages[sessionID] ?? [] },
    loaded: { ...s.loaded, [sessionID]: true }
  }))
  // La conversación nace en el proyecto elegido al enviar, aunque cambie la selección durante la creación.
  if (pendingId) await useProjects.getState().assign(sessionID, pendingId)
  // Un fallo de transporte no prueba que el motor descartara el primer mensaje.
  // Conserva la sesión y el proyecto incluso si se perdió la respuesta.
  if (!(await sendChatPrompt(target, sessionID, text, files))) {
    throw useSessions.getState().errors[sessionID]
  }

  const projects = useProjects.getState()
  const stillSelected =
    sameChatConnection(target) && !useChat.getState().activeSessionId && projects.pendingId === pendingId && projects.viewId === viewId
  useChat.getState().setVariant(variant, sessionID, stillSelected)
  if (stillSelected) {
    useChat.getState().setActive(sessionID)
    projects.setPending(null)
  }
  return true
}

async function sendChatPrompt(
  target: ReturnType<typeof captureChatSend>,
  sessionID: string,
  text: string,
  files: ResendFile[]
): Promise<boolean> {
  const { client, directory, model, variant } = target
  const cut = stopMarker(sessionID)
  const vigente = () => sameChatConnection(target) && cut === stopMarker(sessionID)
  const effort = videoEffort(text, variant, catalogModel(model))
  const sessions = useSessions.getState()
  if (!sameChatConnection(target)) throw new Error(t('chat.server.notReady'))
  if (target.sessionID) {
    // Una conversación sin el modo de Chat (la de una rutina, una antigua) lo recibe al continuarla: el mismo que muestra el selector.
    const rules = sessions.sessions[sessionID]?.permission
    if (!isRemoteSurface() && !chatApprovalMode(rules)) await selectChatApproval(sessionID, shownChatApproval(rules))
    continueChat(sessionID)
  }
  if (useChatApprovals.getState().saving === sessionID) throw new Error(t('code.mode.chat.failed'))
  const system = await chatSystemPrompt(sessionID, text, files)
  if (!vigente()) return false
  const { messageID = idTransporte() } = await startTurn(sessionID)
  if (cut !== stopMarker(sessionID)) return false
  if (!sameChatConnection(target)) throw new Error(t('chat.server.notReady'))
  const effectiveApproval = chatApprovalMode(useSessions.getState().sessions[sessionID]?.permission)
  if (
    !isRemoteSurface() &&
    (useChatApprovals.getState().saving === sessionID || !effectiveApproval || (!target.sessionID && effectiveApproval !== target.approval))
  )
    throw new Error(t('code.mode.chat.failed'))
  if (faseCompactacion(sessionID)) return false
  sessions.touchSession(sessionID)
  sessions.setError(sessionID, null)
  sessions.setStatus(sessionID, 'busy')
  // El SDK admite ids de partes del cliente. Permiten recuperar exactamente ese original tras el envío,
  // aunque dos adjuntos tengan el mismo nombre o texto extraído. Solo el texto adaptado llega al modelo.
  const fileParts = files.map((f) => {
    const original = { ...f, id: '', name: f.filename ?? '' }
    const part = { type: 'file' as const, mime: f.mime, filename: f.filename, url: f.url }
    if (isRemoteSurface() || !officeOriginalFiles([original])) return part
    const id = `prt_${crypto.randomUUID().replace(/-/g, '')}`
    rememberOfficeOriginal(sessionID, id, { ...original, id })
    return { ...part, id }
  })
  const forgetOriginals = (): void => {
    for (const p of fileParts) if ('id' in p) setDraft(sentOfficeKey(sessionID, p.id), [])
  }
  let error: unknown
  latenciaEnvio('chat', sessionID, model, effort, { client, directory })
  const resume = resumeChatApprovals(sessionID)
  const fail = (cause: unknown): ErrorDeEnvio => {
    if (resume && sameChatConnection(target)) void stopChatApprovals(sessionID)
    forgetOriginals()
    const failure = ErrorDeEnvio.desde(cause)
    // Al deshacer una edición puede tardar la recarga. El lector de pantalla ya debe conocer el fallo al pasar a reposo.
    sessions.setError(sessionID, failure)
    sessions.setStatus(sessionID, 'idle')
    return failure
  }
  try {
    const envio = client.session.promptAsync({
      sessionID,
      messageID,
      directory,
      agent: CHAT_AGENT,
      model: { providerID: model.providerID, modelID: model.modelID },
      // El esfuerzo va al nivel del pedido (como en Code y Overdrive): dentro de `model` el motor lo ignora.
      ...(effort ? { variant: effort } : {}),
      system,
      // Un mensaje sin texto es válido si lleva adjuntos (reintento de un mensaje solo con archivos).
      parts: freeRequestParts(
        model,
        [...(text || files.length === 0 ? [{ type: 'text' as const, text }] : []), ...fileParts],
        !!effort && !variant && !isRemoteSurface()
      )
    })
    const res = await latenciaAdmision(sessionID, acuseMensaje(envio, { client, directory, sessionID, messageID, vigente }))
    error = (res as { error?: unknown }).error
  } catch (err) {
    throw fail(err)
  }
  if (error) {
    fail(error)
    return false
  }
  // El motor aceptó el mensaje: paso «Haz tu primera pregunta» de los primeros pasos.
  if (text.trim()) {
    markFirstStepDone('message')
    markFirstStepDone('model') // si el motor respondió, ya hay un modelo en uso (también el gratuito del asistente)
  }
  return true
}

/** Instrucciones y pasajes del proyecto de la conversación (`null` si no es de un proyecto o no hay puente). Nunca bloquea el envío. */
async function chatProjectContext(sessionID: string, text: string): Promise<ChatProjectContext | null> {
  const x = getExtras()
  if (!x) return null
  const known = useProjects.getState().state
  if (known && !known.assignments[sessionID]) return null // la mayoría de las conversaciones: sin llamada
  try {
    // Una pregunta de seguimiento muy corta se apoya en el mensaje anterior de la persona.
    const entries = useSessions.getState().messages[sessionID] ?? []
    const prevId = lastUserMessageId(entries)
    const prev = prevId ? entries.find((e) => e.info.id === prevId) : undefined
    const recent = prev ? userMessageContent(prev).text.slice(0, 1000) : ''
    const r = await x.invoke('projects:context', { sessionId: sessionID, query: text.slice(0, 20_000), ...(recent ? { recent } : {}) })
    if (!r) return null
    return { name: r.name, instructions: r.instructions, passages: r.passages, hasFiles: r.hasFiles }
  } catch {
    return null
  }
}

/** `system` de Chat: instrucciones de la persona + las de esta conversación + las del proyecto y sus pasajes + memoria de usuario aprobada. `undefined` desde el celular. */
async function chatSystemPrompt(sessionID: string, text: string, files: readonly ResendFile[]): Promise<string | undefined> {
  if (isRemoteSurface()) return undefined
  const s = useSettings.getState().settings
  const mem = s.learningEnabled === false ? null : await loadPromptMemory()
  const system = buildChatSystemPrompt({
    learningEnabled: s.learningEnabled,
    instructions: s.userInstructions,
    // Solo las de ESTA conversación (guardadas por sesión en este computador).
    conversationInstructions: getConversationInstructions(sessionID),
    learnedUser: mem?.usuario ?? null,
    project: await chatProjectContext(sessionID, text)
  })
  const correction = videoCorrection(text, files, (useSessions.getState().messages[sessionID] ?? []) as ReminderMessage[])
  return correction ? withVideoCorrection(system, text, correction) : withVideoPrompt(system, text, 'chat')
}

/** Texto (sin partes sintéticas) y adjuntos de un mensaje de usuario. */
export function userMessageContent(entry: MessageEntry): { text: string; files: ResendFile[] } {
  const originals = sentOfficeAttachments(entry)
  const text = entry.parts
    .filter((p): p is Extract<Part, { type: 'text' }> => p.type === 'text' && !p.synthetic && !p.ignored)
    .map((p) => p.text)
    .join('\n\n')
  const files = entry.parts
    .filter((p): p is Extract<Part, { type: 'file' }> => p.type === 'file')
    .map((p) => {
      const original = originals.find((f) => f.id === p.id)
      return {
        mime: p.mime,
        filename: p.filename,
        url: p.url,
        ...(original
          ? { originalDocx: original.originalDocx, originalXlsx: original.originalXlsx, originalPptx: original.originalPptx }
          : {})
      }
    })
  return { text, files }
}

/** Id del último mensaje del usuario de la conversación (o null). Una nota de `bgshell` tras Detener no es un pedido que se reenvíe. */
export function lastUserMessageId(entries: readonly MessageEntry[]): string | null {
  for (let i = entries.length - 1; i >= 0; i--)
    if (entries[i].info.role === 'user' && !isShellBgNote(entries[i].parts)) return entries[i].info.id
  return null
}

/** Si la conversación está ocupada la detiene y espera a que el motor la dé por inactiva. */
async function stopIfBusy(sessionID: string, target: ReturnType<typeof ctx>): Promise<void> {
  if ((useSessions.getState().status[sessionID] ?? 'idle') === 'idle') return
  const { client, directory } = target
  // El acuse de la parada puede perderse. Solo el estado de esta misma conexión confirma el reposo.
  const approvals = stopChatApprovals(sessionID)
  const idle = await esperarReposo({
    client,
    directory,
    sessionID,
    vigente: () => sameChatConnection(target),
    detener: (signal) => Promise.all([approvals, client.session.abort({ sessionID, directory }, { signal }).catch(() => null)])
  })
  if (!idle || !sameChatConnection(target)) throw new Error(t('chat.server.notReady'))
  useSessions.getState().setStatus(sessionID, 'idle')
}

// El recorte y su posible restauración afectan al historial entero de una conversación.
const resendsInFlight = new Set<string>()

/**
 * «Reintentar» / «Editar y reintentar»: deshace la conversación desde el mensaje de usuario `messageID`
 * (`session.revert`) y reenvía sus partes (texto, o `newText` si se editó, y los mismos adjuntos), de modo que
 * en el historial queda UN solo mensaje de usuario y no se pierden los archivos. Si el envío falla, deshace el
 * `revert` y recarga para no dejar la conversación recortada. Devuelve `false` si no se envió.
 */
export async function resendFromMessage(sessionID: string, messageID: string, newText?: string, vigente?: () => boolean): Promise<boolean> {
  if (resendsInFlight.has(sessionID)) return false
  resendsInFlight.add(sessionID)
  try {
    return await performResend(sessionID, messageID, newText, vigente)
  } catch (err) {
    // Si se restauró el historial tras editar, el último pedido no contiene el texto nuevo.
    if (newText !== undefined) throw ErrorDeEnvio.desde(err)
    throw err
  } finally {
    resendsInFlight.delete(sessionID)
  }
}

async function performResend(sessionID: string, messageID: string, newText?: string, vigente?: () => boolean): Promise<boolean> {
  if (faseCompactacion(sessionID)) return false
  const previous = useSessions.getState().messages[sessionID] ?? []
  const entry = previous.find((e) => e.info.id === messageID)
  if (!entry || entry.info.role !== 'user') return false
  const { text, files } = userMessageContent(entry)
  const sendText = newText === undefined ? text : newText.trim()
  if (!sendText && files.length === 0) return false
  const target = captureChatSend(sessionID)
  const { client, directory } = target
  // La parada propia se registra al invocar stopIfBusy. Otra parada posterior cancela el reenvío.
  const stopping = stopIfBusy(sessionID, target)
  const cut = stopMarker(sessionID)
  await stopping
  if (!sameChatConnection(target)) throw new Error(t('chat.server.notReady'))
  if (cut !== stopMarker(sessionID) || faseCompactacion(sessionID)) return false
  const store = useSessions.getState()
  if (vigente && !vigente()) return false
  const reverted = await revertirParaReintento({
    client,
    sessionID,
    directory,
    messageID,
    anterior: store.sessions[sessionID]?.revert,
    restaurada: (session) => {
      if (sameChatConnection(target)) useSessions.getState().upsertSession(session)
    }
  })
  // Si el servidor cambió durante el recorte, compensar solo en el cliente
  // original. Su historial no es el del cliente que ahora se ve en pantalla.
  if (!sameChatConnection(target)) {
    await deshacerReintento(client, sessionID, directory).catch(() => null)
    throw new Error(t('chat.server.notReady'))
  }
  store.upsertSession(reverted)
  // Lo posterior se descarta ya en pantalla (el motor lo borra al aceptar el nuevo prompt).
  useSessions.setState((s) => ({
    messages: { ...s.messages, [sessionID]: beforeMessage(s.messages[sessionID] ?? [], messageID) }
  }))
  const undo = async (): Promise<void> => {
    const un = await deshacerReintento(client, sessionID, directory).catch(() => null)
    if (!sameChatConnection(target)) return
    if (un?.data) useSessions.getState().upsertSession(un.data)
    await useSessions
      .getState()
      .loadMessages(client, sessionID, directory, {
        source: MAIN_SOURCE,
        follow: true,
        current: () => sameChatConnection(target)
      })
      .catch(() => {
        if (!sameChatConnection(target)) return
        useSessions.setState((s) => {
          if (!s.sessions[sessionID]) return s
          const entries = new Map(previous.map((entry) => [entry.info.id, entry]))
          for (const entry of s.messages[sessionID] ?? []) entries.set(entry.info.id, entry)
          const messages = [...entries.values()].sort((a, b) => byMessage(a.info, b.info))
          return { messages: { ...s.messages, [sessionID]: messages }, loaded: { ...s.loaded, [sessionID]: false } }
        })
      })
  }
  let ok = false
  try {
    if (cut === stopMarker(sessionID) && !faseCompactacion(sessionID)) ok = await sendChatTo(target, sendText, files)
  } catch (err) {
    await undo()
    throw err
  }
  if (!ok) await undo()
  return ok
}

/** Chat muestra los elementos del navegador, pero no puede reenviar un elemento suelto. */
export function chatRetryRequest(entries: readonly MessageEntry[], sessionID: string): MessageEntry | undefined {
  const request = lastRetryRequest(entries, sessionID, isElementContextText)
  return request?.parts.some(
    (p) => p.type === 'file' || (p.type === 'text' && !p.synthetic && !p.ignored && !!p.text.trim() && !isElementContextText(p.text))
  )
    ? request
    : undefined
}

/** «Reintentar» tras un error: reenvía el último mensaje del usuario sin duplicarlo. */
export async function retryChat(sessionID: string): Promise<boolean> {
  const target = chatRetryRequest(useSessions.getState().messages[sessionID] ?? [], sessionID)
  if (!target) return false
  const client = useServer.getState().client
  const vigente = () => {
    const state = useSessions.getState()
    const entries = state.messages[sessionID] ?? []
    return (
      client === useServer.getState().client &&
      chatRetryRequest(entries, sessionID)?.info.id === target.info.id &&
      reintentoVigente(client, sessionID, entries, target.info.id, state.loadingMessages[sessionID], state.errors[sessionID])
    )
  }
  return vigente() ? resendFromMessage(sessionID, target.info.id, undefined, vigente) : false
}

const limitPlace = (id: string | null) => ({ id, messages: id ? useSessions.getState().messages[id] : undefined })
trackModelPicks('chat', () => limitPlace(useChat.getState().activeSessionId))

/** «Compactar» (error de contexto): resume la conversación con `session.summarize`, como Code. */
export async function compactChat(sessionID: string): Promise<void> {
  if (faseCompactacion(sessionID)) return
  const { client, directory } = ctx()
  const sessions = useSessions.getState()
  sessions.setError(sessionID, null)
  sessions.setStatus(sessionID, 'busy')
  const finalizar = iniciarCompactacion(sessionID)
  try {
    const wanted = resolveModelForMode('chat')
    const model = currentAiGate(wanted, { strict: true, automatic: automaticMode('chat') }).effective
    if (wanted.freeOnly) {
      if (!model) throw new Error(t('errors.freePrice'))
      await verifyFreeRequest(client, directory, wanted)
    }
    const res = await client.session.summarize({
      sessionID,
      directory,
      providerID: model?.providerID,
      modelID: model?.modelID,
      ...compactLimitBody(wanted.freeOnly ? wanted : model, chosenWithoutLimit('chat', limitPlace(sessionID), model))
    })
    const err = (res as { error?: unknown }).error
    if (err) throw err
  } catch (err) {
    sessions.setStatus(sessionID, 'idle')
    sessions.setError(sessionID, typeof err === 'object' && err ? err : String(err))
  } finally {
    finalizar()
  }
}

export async function abortChat(sessionID: string): Promise<void> {
  const { client, directory } = ctx()
  await Promise.all([stopChatApprovals(sessionID), client.session.abort({ sessionID, directory })])
  // Un formulario de conector abierto no debe poder contestarse tras «Detenido».
  await cancelChatElicitationsOf(sessionID)
}

export async function renameChat(sessionID: string, title: string): Promise<void> {
  const { client, directory } = ctx()
  const res = await client.session.update({ sessionID, directory, title })
  if (res.data) useSessions.getState().upsertSession(res.data)
}

export async function deleteChat(sessionID: string): Promise<void> {
  const { client, directory } = ctx()
  await client.session.delete({ sessionID, directory })
  useSessions.getState().removeSession(sessionID)
  clearConversationInstructions(sessionID)
  if (useProjects.getState().state?.assignments[sessionID]) void useProjects.getState().assign(sessionID, null)
  if (useChat.getState().activeSessionId === sessionID) useChat.getState().setActive(null)
  if (useChat.getState().pinned[directory]?.includes(sessionID)) useChat.getState().togglePin(directory, sessionID)
}

/** Fija o quita de fijadas una conversación (solo en este equipo; el motor no se entera). */
export function toggleChatPin(sessionID: string): void {
  const { connection } = useServer.getState()
  if (connection) useChat.getState().togglePin(connection.chatDirectory, sessionID)
}

/** Archiva una conversación con `session.update({ time: { archived } })`, igual que Code y Tareas. Si estaba abierta, se cierra. */
export async function archiveChat(sessionID: string): Promise<void> {
  const { client, directory } = ctx()
  const res = await client.session.update({ sessionID, directory, time: { archived: Date.now() } })
  if (res.error) throw new Error(errorMessage(res.error))
  if (res.data) useSessions.getState().upsertSession(res.data)
  if (useChat.getState().activeSessionId === sessionID) useChat.getState().setActive(null)
}

/**
 * Restaura una conversación archivada (`archived: 0`). Si el servidor lo rechaza o sigue archivada, respaldo
 * `metadata.unarchivedAt` (como `restoreTask`).
 */
export async function restoreChat(sessionID: string): Promise<void> {
  const { client, directory } = ctx()
  const known = useSessions.getState().sessions[sessionID]
  const first = await client.session.update({ sessionID, directory, time: { archived: 0 } })
  let data = first.error ? undefined : first.data
  if (!data || isArchivedSession(data)) {
    const second = await client.session.update({
      sessionID,
      directory,
      metadata: { ...(data?.metadata ?? known?.metadata ?? {}), unarchivedAt: Date.now() }
    })
    if (second.error) throw new Error(errorMessage(second.error))
    data = second.data ?? data
  }
  if (data) useSessions.getState().upsertSession(data)
}

/** Cambio pedido en Chat: mismo estado y misma acción que el botón Detener. */
export function setChatModel(model: ModelRef, free = false): void {
  const id = useChat.getState().activeSessionId
  const connection = useServer.getState().connection
  if (
    deferWorkingChange(
      {
        busy: () => !!id && (useSessions.getState().status[id] ?? 'idle') !== 'idle',
        current: () => useChat.getState().activeSessionId === id && useServer.getState().connection === connection,
        stop: () => (id ? abortChat(id) : Promise.resolve()),
        subscribe: (listener) => {
          const offSessions = useSessions.subscribe(listener)
          const offChat = useChat.subscribe(listener)
          const offServer = useServer.subscribe(listener)
          return () => {
            offSessions()
            offChat()
            offServer()
          }
        },
        onError: (error) => {
          if (id) useSessions.getState().setError(id, error)
        }
      },
      () => setChatModel(model, free)
    )
  )
    return
  setModeModel('chat', model)
  reconcileChatVariant(model)
  if (free) adoptFreeModel(model)
}
