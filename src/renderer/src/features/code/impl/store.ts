/**
 * Estado del modo Code (Zustand).
 *
 * Mantiene su propio reductor de eventos (idempotente por id de evento) para no depender
 * de quién más esté aplicando eventos al store genérico de sesiones.
 */
import { useRejectionNotices, rejectedPermissionDetail } from '../../../stores/rejection-notices'
import { create } from 'zustand'
import { engineSelection, modelSelection, parseModelChanged, restoredSelection, sameModel, type ModelSelection } from '@shared/model-change'
import { lastUserID, unusedPick, withLimit } from '@shared/model-pick'
import { modelChangeAnchor, type ModelChangeNotice } from '../../../lib/model-change-notes'
import { deferWorkingChange } from '../../../lib/working-change'
import { latenciaAdmision, latenciaEnvio } from '../../../lib/latencia'
import {
  compactacionConfirmada,
  faseCompactacion,
  iniciarCompactacion,
  prepararEnvioCompactado,
  recuperarCompactaciones
} from '../../../lib/compactacion'
import { useServer } from '../../../stores/server'
import type { Command, FilePart, Session, SessionStatus, SubtaskPart, SubtaskPartInput, TextPart } from '@opencode-ai/sdk/v2/client'
import { useProjectProfile } from '../../project-profile/store'
import {
  isVerifying,
  canAutoApproveWeb,
  projectAskOf,
  refreshGlobalConfigRules,
  rulesetForState,
  sessionRulesUpToDate,
  noteRulesReplaced,
  setVerifying
} from './permission-rules'

/**
 * Carpetas que la persona añadió al proyecto (Ficha): las reglas de la sesión las dejan pasar sin preguntar. Se lee lo ya cargado (sin esperar
 * nada: el envío de mensajes no puede demorarse); si aún no está, se pide en segundo plano y, mientras tanto, esas carpetas preguntan como siempre.
 */
function linkedOf(dir: string): Array<{ path: string; mode: 'rw' | 'ro' }> {
  const have = useProjectProfile.getState().byFolder[dir]
  if (!have) void useProjectProfile.getState().ensure(dir)
  return have?.linked ?? []
}
import {
  PERMISSION_REPLACE_BODY,
  approvalKindOf,
  isAutoApprovableCommand,
  endsWithModeBlock,
  rulesetForMode
} from '@shared/permission-rules'
import { isRoutineWebRequest, isSeenAddress } from '@shared/approval-mode'
import { isProtectedPermission } from '@shared/protected-path'
import { classifyAutoCommand } from './auto-command'
import { approvalSession, autoHelperEdit } from './helper-auto'
import { ReviewTracker, decideAuto, requestReview } from '@shared/auto-review'
import { NO_AI_ERROR } from '@shared/ai-errors'
import { isShellBgNote } from '@shared/shell-bg-wake-marker'
import { AUTOMATIC_ABORT } from '@shared/automatic-abort'
import { buildCodeSystemPrompt } from '@shared/code-prompt'
import { videoEffort, withVideoPrompt } from '@shared/video-intent'
import { t } from '@shared/i18n'
import {
  listElicitations,
  parseElicitationRejected,
  parseElicitationReplied,
  parseElicitationRequest,
  rejectionNeedsNotice,
  replyElicitation,
  splitStillPending,
  type ElicitationAction,
  type ElicitationNotice,
  type ElicitationReplyResult,
  type ElicitationValue
} from '@shared/mcp-elicitation'
import {
  fetchRewindReview,
  fetchTurnDiff,
  listTurns,
  postRewind,
  postUndoRewind,
  type RewindMode,
  type RewindOutcome,
  type RewindReviewResult,
  type TurnDiffResult,
  type TurnSummary
} from '@shared/rewind'
import { mergeTurns, noticeFromResult, noticeFromUndo, type RewindNotice } from './rewind-logic'
import { compactBlockReason, postSummarize, type CompactBlockReason } from '@shared/compaction'
import type { ModelRef } from '@shared/types'
import { FREE_ONLY_BODY, compactLimit, compactLimitBody, freeRequestParts, verifyFreeRequest } from '@shared/free-request'
import { chooseRoleModel, withRoleModel, type PlanExecModels, type PlanExecRole } from '@shared/plan-exec-models'
import { currentAiGate } from '../../../lib/ai-gate'
import { catalogModel, useProviders } from '../../../stores/providers'
import { useSettings } from '../../../stores/settings'
import {
  chosenWithoutLimit,
  conversationModel,
  resolveModelForMode,
  setModeModel,
  trackModelPicks,
  useExtrasPrefs
} from '../../settings/preferences'
import { readCodeLearnedMemory, useCodeLearnedMemory } from './learned-memory-store'
import { hasTasksBridge } from '../../tasks/bridge'
import { sendNotification } from '../../../lib/notify'
import { debounce } from '../../../lib/debounce'
import { lruMax } from '../../../lib/lru'
import { createFrameQueue } from '../../../lib/frame-queue'
import { isNewQueueKey, newQueueKey, saveHeld, takeHeld } from './held-queue'
import { elicitationConn } from '../../../lib/elicitation-conn'
import { findPlanQuestion, parsePlanDecided, parsePlanReady, planAnswers, type PlanReady } from '@shared/plan-mode'
import {
  byId,
  createBuffers,
  createLoadTracker,
  evictMessages,
  forgetOrphansOf,
  markSeen,
  mergeSnapshot,
  pickEvictions,
  pinClosure,
  messageEventSessionID,
  reconcilePending,
  interruptRunningParts,
  interruptSettledSessions,
  reconcileRunStatus,
  reduceEvent,
  unchangedSince,
  type ConvError,
  type ConvSlice,
  type LoadTracker
} from '../../../lib/session-reducer'
import { nextSessionsLimit, SESSIONS_PAGE, sessionsMayHaveMore } from '../../../lib/session-paging'
import { isRemoteSurface, platformCaps } from '../../../lib/platform'
import { registerVideoReminderMode } from '../../../lib/video-reminder'
import { phoneSafeAttachments } from './mobile-logic'
import { codeAttachmentPart, codeMentionPart } from './attachments'
import { rootOf as rootSessionID } from '../../../lib/session-root'
import { backgroundBusyRoots, effectiveRun, isChildRequest, liveBackgroundChildIds, type RunStatus } from './child-sessions'
import { acceptFilesIn, acceptSessionIn, parseReviewed, trimReviewed, withBaseline, type ReviewRecord } from './review-logic'
import { noteRetryStatus } from '../../../lib/retry-info'
import { getClient, requireClient, sdkData, errorMessage, subscribeEvents, subscribeReconnect, type OcEvent } from './client'
import { ELEMENT_METADATA, elementPartsOf, elementTextsOf, isElementAttachment } from '../../browser/element-context'
import { markFirstStepDone } from '../../../stores/first-steps'
import { MAX_OPEN_PROJECTS, nextFocusAfterClose, parseOpenProjects, planOpen, sameDir } from './open-projects'
import {
  findOpenDir,
  isFocusedProjectDir,
  isOpenDir,
  mergeProjectSessions,
  openDirs,
  projectForSession,
  projectSessionIDs,
  selectProjectIsLive,
  sessionDirectory,
  sessionToResume
} from './project-sessions'
import type {
  Attachment,
  FileAttachment,
  CodeAgent,
  CodeMessage,
  PendingElicitation,
  PendingPermission,
  PendingQuestion,
  PermissionMode,
  PermissionReplyExtra,
  QueuedMessage,
  RightPanel,
  RunState,
  Todo
} from './types'

const LS_PROJECT = 'code.project'
/** Proyectos abiertos a la vez (plural) + cuál tiene el foco: `{v:1, open:string[], focus:string|null}`. `LS_PROJECT` se sigue
 *  escribiendo como espejo del foco (solo lectura para una versión anterior de la app: migración sin pérdida). */
const LS_PROJECTS = 'code.projects'
const LS_AGENT = 'code.agent'
const LS_PANEL = 'code.panel'
const LS_SESSION = 'code.session.'
const LS_PERM_MODE = 'code.permissionMode'
const LS_SESSION_MODES = 'code.sessionPermissionModes'
const LS_SESSION_AGENTS = 'code.sessionAgents'
const LS_PINNED = 'code.pinned'
const LS_TRUSTED = 'code.trustedFolders'
/** Lo que se vio de cada carpeta de confianza al confiar (`TrustedScan`): huella y conectores/complementos aceptados (W-A2). */
const LS_TRUSTED_SCANS = 'code.trustedScans'
/** Lo que el usuario ya revisó («Aceptar») en el panel Cambios, por sesión. Solo estado de interfaz: no toca el disco. */
const LS_REVIEWED = 'code.reviewed'
/** Cuándo empezó a existir ese registro: lo anterior se da por revisado (ver `sessionNeedsReview`). */
const LS_REVIEWED_SINCE = 'code.reviewed.since'

/** Primera ejecución con el registro de revisión (no hay `code.reviewed`): se fija «desde cuándo» y se guarda. */
function initReviewedSince(): number | null {
  const saved = Number(lsGet(LS_REVIEWED_SINCE))
  if (Number.isFinite(saved) && saved > 0) return saved
  if (lsGet(LS_REVIEWED) !== null) return null
  const now = Date.now()
  lsSet(LS_REVIEWED_SINCE, String(now))
  return now
}

function lsGet(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function lsSet(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // sin storage
  }
}

function lsGetJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}
function lsSetJSON(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // sin storage
  }
}

/** Lo que se vio de una carpeta al confiar: huella de la lista y `id` de cada elemento que pide volver a preguntar si cambia. */
export interface TrustedScan {
  huella: string
  ids: string[]
}
const MAX_TRUSTED_IDS = 400
/** Lee `code.trustedScans` de disco sin fiarse de su forma: lo que no cuadre se descarta (esa carpeta vuelve a escanearse como «confianza antigua»). */
function readTrustedScans(raw: unknown): Record<string, TrustedScan> {
  const out: Record<string, TrustedScan> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [dir, v] of Object.entries(raw as Record<string, unknown>)) {
    const o = v as { huella?: unknown; ids?: unknown } | null
    if (!o || typeof o.huella !== 'string' || !Array.isArray(o.ids)) continue
    out[dir] = { huella: o.huella, ids: o.ids.filter((x): x is string => typeof x === 'string').slice(0, MAX_TRUSTED_IDS) }
  }
  return out
}

function toRunState(s: SessionStatus): RunState {
  return s.type === 'busy' || s.type === 'retry' ? s.type : 'idle'
}

/** `unusedSince`: último mensaje que había cuando la persona lo eligió. `unusedPick` dice qué queda de ella. */
interface SessionModel {
  model: ModelRef
  variant: string | null
  requested: boolean
  unusedSince?: string
}

export interface CodeState {
  /** Carpeta del proyecto CON FOCO (chat, barra superior, paneles, compositor). `null` solo si no hay ninguno abierto. */
  directory: string | null
  /**
   * Carpeta que tenía el foco al cerrar la app y que se restaura al arrancar. NO es `directory` (el foco) hasta que pasa por el escaneo y la
   * decisión de confianza (`restoreFocusedProject`, `trust.ts`). Mientras está puesta, el compositor y los paneles (que piden al motor con
   * `directory`) no se activan y Code muestra «revisando» en vez del selector de recientes. El motor carga la carpeta (complementos de código
   * con cualquier petición con `directory`, conectores con `command.list` / `GET /mcp`) apenas algo le pide con ella.
   */
  restoredFocus: string | null
  /** Proyectos abiertos a la vez en la barra lateral, en orden de apertura. En escritorio `directory`, si no es `null`,
   *  siempre está incluido aquí; en el celular como mucho hay uno (abrir otro reemplaza, como antes). */
  openDirectories: string[]
  /** Se muestra la pantalla de "Proyectos recientes" ENCIMA del proyecto con foco, para agregar uno más (no reemplaza). */
  projectPickerOpen: boolean
  sessions: Record<string, Session>
  /** Proyecto al que pertenece cada sesión conocida. */
  sessionProject: Record<string, string>
  activeSessionID: string | null
  messages: Record<string, CodeMessage[]>
  runState: Record<string, RunState>
  errors: Record<string, ConvError | null>
  permissions: Record<string, PendingPermission>
  /** Momento (ms) del último permiso que la persona rechazó a mano; 0 si ninguno. Lo usa Revisar cambios para explicar por qué se cortó. */
  permissionRejectedAt: number
  /** V29: motivo del revisor automático cuando ya se llegó al tope de bloqueos (3 seguidos o 20) y la decisión pasó a la persona. */
  reviewNotes: Record<string, string>
  questions: Record<string, PendingQuestion>
  /** Formularios de conectores pendientes (`mcp.elicitation.asked`), por id. Solo texto plano; ver `ElicitationCard`. */
  elicitations: Record<string, PendingElicitation>
  /** Avisos breves (rechazos que la persona no llegó a ver o formularios caducados), por id, hasta que se cierran. */
  elicitationNotices: Record<string, ElicitationNotice>
  /** Plan listo del modo plan (`session.plan.listo`, solo con la bandera `modoPlan`), por sesión. Texto plano; ver `PlanReadyCard`. */
  plans: Record<string, PlanReady>
  /** «Cambios de este turno» (motor propio): turnos con sus archivos, por sesión. Solo escritorio; el celular no los pide. */
  turnsBySession: Record<string, readonly TurnSummary[]>
  /** `true` si el motor tiene las rutas de rebobinar para esa sesión; `false` (404) = se usa «Revertir» de siempre; ausente = aún no se sabe. */
  rewindSupport: Record<string, boolean>
  /** Diálogo «Volver a antes de este turno» abierto (uno a la vez). */
  rewindDialog: { sessionID: string; messageID: string } | null
  /** Aviso tras rebobinar o deshacer, por sesión, hasta que se cierra. */
  rewindNotices: Record<string, RewindNotice>
  /** Archivos que el último rebobinado de esa sesión dejó como estaban antes del turno `fromMessageID` (y de los siguientes). Sale al deshacer. */
  rewoundFiles: Record<string, { fromMessageID: string; files: readonly string[] }>
  todos: Record<string, Todo[]>
  agent: CodeAgent
  model: ModelRef | null
  /** Elección local por conversación; `requested` prima sobre modelos de Planear/Hacer. Nunca se escribe en ajustes. */
  sessionModels: Record<string, SessionModel>
  modelChanges: Record<string, ModelChangeNotice[]>
  /** Modelo de planear/ejecutar cambiado en la conversación (D2), por sesión (`''` = aún sin sesión). Solo memoria; no toca los ajustes. */
  roleModels: Record<string, PlanExecModels>
  /** Aviso (no bloquea) de que el modelo de planear/ejecutar ya no existe o no tiene clave y se usó el de la conversación. */
  roleNotices: Record<string, { role: PlanExecRole; wanted: ModelRef; used: ModelRef }>
  variant: string | null
  panel: RightPanel | null
  /** Se incrementa cuando cambian archivos (para refrescar Cambios/Archivos). */
  fsVersion: number
  /** Antes era un solo booleano (un proyecto a la vez); ahora por carpeta. */
  loadingSessionsByDir: Record<string, boolean>
  loadingMessages: Record<string, boolean>
  globalError: string | null

  /** Modo de permisos aplicado a la sesión activa (ver `types.ts`). */
  permissionMode: PermissionMode
  lastPermissionMode: PermissionMode
  sessionPermissionModes: Record<string, PermissionMode>
  /** Elección explícita de Planear/Hacer, independiente del permiso de ejecución. */
  sessionAgents: Record<string, CodeAgent>
  /** Mensajes en cola por sesión (se envían cuando la sesión queda libre, o con "Enviar ahora"). */
  queue: Record<string, QueuedMessage[]>
  /** Sesiones con actividad sin ver (terminó de trabajar o pide algo mientras no estaba activa/enfocada). */
  unread: Record<string, boolean>
  /** Sesiones fijadas (por proyecto). */
  pinned: Record<string, string[]>
  /** Revisión del panel Cambios por sesión (persistida): qué archivos se aceptaron y con qué contenido. */
  reviewed: Record<string, ReviewRecord>
  /** Desde cuándo existe el registro de revisión (null: desde siempre). Las sesiones sin tocar desde antes no salen «por revisar». */
  reviewedSince: number | null
  /** Carpetas en las que el usuario ya confirmó "confiar" (workspace trust). */
  trustedFolders: string[]
  /**
   * Por carpeta de confianza: la huella de lo que traía cuando se confió y las identidades (`ProjectScanItem.id`) de lo que pide volver a
   * preguntar si cambia (conectores, complementos, programas). Aparte de `trustedFolders` (que sigue siendo una lista de textos) para no romper
   * a quien la lee. Una carpeta de confianza SIN registro es una confianza anterior a esta versión: el primer escaneo decide (W-A2).
   */
  trustedScans: Record<string, TrustedScan>

  /** Agrega `directory` a los proyectos abiertos (si no lo estaba ya) y le da el foco. En el celular reemplaza, como antes. */
  /** `fresh`: abre el proyecto con un chat NUEVO listo para escribir (no retoma la última sesión). Lo usan «Nuevo proyecto» y «Agregar carpeta». */
  openProject: (directory: string, opts?: { fresh?: boolean }) => Promise<void>
  /** Solo para el celular (un proyecto a la vez): vuelve a la pantalla de elegir proyecto. En escritorio no la usa nadie. */
  closeProject: () => void
  /** Cierra UN proyecto de los abiertos (escritorio). Si tenía el foco, lo pasa a otro abierto o, si no queda ninguno,
   *  a `null` (pantalla de recientes a pantalla completa). Libera de memoria sus sesiones, mensajes, cola, etc. */
  closeOneProject: (directory: string) => void
  /** Pasa el foco a un proyecto YA abierto, sin recargar sus sesiones desde el servidor. No hace nada si no está abierto. */
  focusProject: (directory: string) => Promise<void>
  /** Al arrancar (o reconectar con un cliente nuevo): carga en paralelo las sesiones de los proyectos abiertos que NO
   *  tienen el foco (el que tiene foco lo maneja `openProjectTrusted` como siempre). Descarta los que no son de confianza. */
  restoreOpenProjects: () => Promise<void>
  /** El usuario NO confió en el proyecto con foco restaurado al arrancar: lo quita de los abiertos y el foco pasa a uno
   *  de confianza (o a `null`: pantalla de elegir proyecto). Nunca deja enfocada una carpeta sin confianza. */
  declineFocusedProject: (directory: string) => void
  /** Muestra la pantalla de recientes ENCIMA del proyecto con foco, para agregar uno más. */
  showProjectPicker: () => void
  hideProjectPicker: () => void
  loadSessions: (dir?: string) => Promise<void>
  /** «Cargar más» (o todas con `all`) en la lista de sesiones de `dir` (por defecto, el proyecto con foco). */
  loadMoreSessions: (all?: boolean, dir?: string) => Promise<void>
  /** Puede haber más sesiones en el servidor que las cargadas, por carpeta (antes era un solo booleano). */
  moreSessionsByDir: Record<string, boolean>
  newSession: () => Promise<string | null>
  /** Crea la sesión en `dir` en vez de `directory` (usado para worktrees nuevos). */
  newSessionAt: (dir: string, title?: string) => Promise<string | null>
  selectSession: (sessionID: string | null, opts?: { keepAgent?: boolean }) => Promise<void>
  deleteSession: (sessionID: string) => Promise<void>
  /** Envía un prompt. `files` = rutas relativas al proyecto mencionadas con @. */
  /** Devuelve `true` si el motor aceptó el mensaje (el compositor restaura el borrador si no). */
  // `from`: conversación desde la que se pide (`null`: una nueva). Sin él, la visible en ese instante. Lo que define el envío se fija al
  // llamar; cambiar de conversación o de proyecto después no lo desvía.
  send: (text: string, files?: string[], attachments?: Attachment[], from?: string | null) => Promise<boolean>
  /** Envío normal del compositor: busy encola, retry interrumpe la espera y respeta FIFO. */
  submit: (text: string, files?: string[], attachments?: Attachment[], from?: string | null) => Promise<boolean>
  /** Ejecuta un comando del servidor (`/nombre args`). */
  /** `false` si el comando no se ejecutó o el motor lo rechazó. */
  runCommand: (name: string, args: string, config?: Pick<Command, 'agent' | 'model'>, from?: string | null) => Promise<boolean>
  abort: (sessionID?: string | null) => Promise<void>
  revertLast: () => Promise<void>
  /** Revierte la sesión hasta (e incluyendo) el mensaje de usuario indicado. */
  revertTo: (messageID: string) => Promise<void>
  /** Con rebobinado deshacible, «Restaurar»/«Deshacer» usan la ruta nueva (solo los archivos tocados); si no, `unrevert` de siempre. */
  unrevert: () => Promise<void>
  /** Recarga los turnos de la sesión (`GET …/turnos`). Un 404 marca el motor como sin soporte y deja todo como antes. */
  loadTurns: (sessionID: string) => Promise<void>
  loadTurnDiff: (sessionID: string, messageID: string, file: string) => Promise<TurnDiffResult>
  /** Abre el diálogo de rebobinar si el motor lo soporta; devuelve `false` si no (quien llama sigue con «Revertir» de siempre). */
  openRewind: (messageID: string) => boolean
  closeRewind: () => void
  rewindReview: (sessionID: string, messageID: string) => Promise<RewindReviewResult>
  /** Rebobina. `overwrite` = SOLO lo que la persona marcó. Con éxito deja el aviso con «Deshacer». */
  rewindTo: (sessionID: string, messageID: string, modo: RewindMode, overwrite: readonly string[]) => Promise<RewindOutcome>
  /** `fallback`: el motor no tiene nada que deshacer por esta vía (se usa `unrevert`); `error`: ya quedó en `globalError`. */
  undoRewind: () => Promise<'undone' | 'fallback' | 'error'>
  dismissRewindNotice: (sessionID: string) => void
  /** Olvida qué archivos dejó el último rebobinado (la conversación volvió a trabajar y ya no se puede deshacer limpio). */
  clearRewoundFiles: (sessionID: string) => void
  /** El motor contestó 404 a una ruta de rebobinar: se recuerda y se vuelve al flujo antiguo. */
  markRewindUnavailable: (sessionID: string) => void
  replyPermission: (
    p: PendingPermission,
    reply: 'once' | 'always' | 'reject',
    quiet?: boolean,
    extra?: PermissionReplyExtra
  ) => Promise<void>
  replyQuestion: (q: PendingQuestion, answers: string[][]) => Promise<void>
  rejectQuestion: (q: PendingQuestion) => Promise<void>
  /** Contesta la pregunta del plan con la respuesta exacta del botón. `false` si la pregunta aún no llegó o no cuadra (no se responde a ciegas). */
  decidePlan: (plan: PlanReady, decision: 'aprobado' | 'seguir') => Promise<boolean>
  /** Contesta un formulario de conector. 400 deja el formulario abierto (el resultado trae los motivos); 404 lo quita. */
  replyElicitation: (
    e: PendingElicitation,
    action: ElicitationAction,
    content?: Record<string, ElicitationValue>
  ) => Promise<ElicitationReplyResult>
  dismissElicitationNotice: (id: string) => void
  setAgent: (agent: CodeAgent) => void
  /** `remember` (por defecto sí): lo guarda como el modelo del modo Code (`modelsByMode.code`); nunca toca el predeterminado global. */
  setModel: (model: ModelRef, remember?: boolean) => void
  /** Cambia en ESTA conversación el modelo de planear o de ejecutar (`null` = volver al de los ajustes). No toca los ajustes. */
  setRoleModel: (role: PlanExecRole, model: ModelRef | null) => void
  dismissRoleNotice: (sessionID: string) => void
  setVariant: (variant: string | null) => void
  togglePanel: (panel: RightPanel) => void
  /** Abre el panel del navegador (sin alternar/cerrar si ya estaba abierto) y sin robar el foco. */
  revealBrowserPanel: () => void
  setGlobalError: (error: string | null) => void
  /** Fuerza el refresco de Cambios/Archivos/rama (p. ej. tras un commit). */
  touchFs: () => void
  applyEvent: (event: OcEvent, directory: string) => void
  resync: () => Promise<void>

  // -- Cola de mensajes --
  /** Devuelve `false` si no había nada que encolar (sin texto ni adjuntos). */
  enqueue: (sessionID: string, text: string, files?: string[], attachments?: Attachment[]) => boolean
  dequeue: (sessionID: string, id: string) => void
  /** Guarda aparte un mensaje que no se envió, sin tocar el borrador ni reenviarlo. `sessionID` `null`: no llegó a tener conversación. */
  holdUnsent: (sessionID: string | null, directory: string | null, message: Omit<QueuedMessage, 'id' | 'held'> & { id?: string }) => void
  moveQueued: (sessionID: string, id: string, dir: -1 | 1) => void
  /** Interrumpe la ejecución actual (si la hay) y envía el texto de inmediato, saltando la cola. */
  sendNow: (text: string, files?: string[], attachments?: Attachment[], from?: string | null) => Promise<boolean>
  /** `sendNow` con un mensaje de la cola: si el motor no lo acepta, vuelve a su sitio. */
  sendQueuedNow: (sessionID: string, id: string) => Promise<boolean>

  // -- Modo de permisos --
  setPermissionMode: (mode: PermissionMode) => Promise<void>

  // -- Sesiones: renombrar / fijar / archivar --
  renameSession: (sessionID: string, title: string) => Promise<void>
  togglePin: (sessionID: string) => void
  /** «Aceptar»: marca archivos (ruta → huella de su contenido) como revisados en esa sesión. No toca el disco. */
  acceptFiles: (sessionID: string, entries: Record<string, string>) => void
  /** «Aceptar todo»: además de los archivos, guarda la huella del resumen de la sesión (la lista deja de marcarla «por revisar»). */
  acceptSession: (sessionID: string, sig: string | null, entries: Record<string, string>) => void
  /** Migración: fija como revisadas las sesiones anteriores al registro (sesión → huella del resumen), sin pisar nada. */
  baselineReviewed: (entries: Record<string, string>) => void
  isPinned: (sessionID: string) => boolean
  archiveSession: (sessionID: string) => Promise<void>
  unarchiveSession: (sessionID: string) => Promise<void>

  // -- Fork / compactar --
  forkSession: (sessionID: string, messageID?: string) => Promise<string | null>
  compactSession: (sessionID: string) => Promise<void>
  /**
   * «Compactar hasta aquí»: resume todo lo anterior al mensaje `upTo` (de la persona) y conserva lo posterior íntegro. Solo con el motor
   * propio nuevo (el SDK fijado no conoce `upTo`). `true` = el motor empezó a compactar; `false` = no, y `globalError` dice por qué.
   */
  compactUpTo: (sessionID: string, upTo: string) => Promise<boolean>
  /**
   * «Editar y reintentar»: detiene si hace falta, revierte desde ese mensaje (archivos incluidos, como «Revertir»)
   * y reenvía el texto editado con los mismos adjuntos. `false` = no se envió (la sesión queda como estaba).
   */
  editAndRetry: (messageID: string, text: string, sessionID?: string) => Promise<boolean>
  /** «Reintentar» tras un error: igual que `editAndRetry` con el texto original del último mensaje del usuario. */
  retryLast: () => Promise<boolean>

  // -- Confianza de carpeta --
  isTrusted: (dir: string) => boolean
  /** Marca la carpeta de confianza. Con `scan` guarda también lo que se vio (si ya era de confianza, lo actualiza). */
  trustFolder: (dir: string, scan?: TrustedScan) => void
  /** Quita la confianza (y lo visto) de la carpeta: vuelve a pedir confirmación al entrar. */
  untrustFolder: (dir: string) => void

  // -- No leído --
  markRead: (sessionID: string) => void

  // -- LRU de `messages` (docs/LRU-PLAN.md) --
  /** Marca la sesión como usada ahora. NO hace `set` (Map de módulo); solo desaloja si hay exceso. Un evento NO cuenta. */
  touchSession: (sessionID: string) => void
  /** Desaloja `messages`/`loadingMessages` de las sesiones no fijadas que sobran del tope (un solo `set`). */
  evictIdle: () => void
}

/** Tope de sesiones con contenido no fijadas en `useCode` (`localStorage['lazunox.lru.max']` lo sobrescribe). */
/** Límite de la lista de sesiones por proyecto (sube con «Cargar más»). */
const codeSessionLimits = new Map<string, number>()

export const CODE_LRU_MAX = 20
/** Ventana para reconocer `session.status→idle` y `session.idle` de una misma terminación (F7-B18). */
const IDLE_DUP_WINDOW_MS = 2000
/** Último acceso por sesión (contador monótono; sin registro = nunca abierta). Estado de módulo, sin `set`. */
const lastAccess = new Map<string, number>()
let accessTick = 0
let evictScheduled = false
/** Vacía ya la cola de deltas del store (se asigna al crearlo; uso interno y de tests). */
let flushDeltas: () => void = () => undefined
export function flushPendingDeltas(): void {
  flushDeltas()
}

/** Buffers de este store (partes huérfanas, ids de evento vistos). Instancia propia, no compartida con useSessions. */
const buffers = createBuffers({ seenMax: 2000 })

/** Paneles que existen en esta superficie: la PWA del celular no tiene terminal (pty) ni vista nativa del navegador. */
function panelAllowed(p: RightPanel): boolean {
  const caps = platformCaps()
  return (p !== 'terminal' || caps.terminal) && (p !== 'browser' || caps.nativeBrowser)
}
function initialPanel(): RightPanel | null {
  const p = lsGet(LS_PANEL)
  return (p === 'summary' || p === 'changes' || p === 'terminal' || p === 'files' || p === 'browser') && panelAllowed(p) ? p : null
}
function isPermissionMode(value: unknown): value is PermissionMode {
  return value === 'manual' || value === 'auto' || value === 'bypass'
}

/** «Editar sin preguntar» nunca se convierte en aprobación de comandos. «Solo explorar» conserva Planear por separado. */
function readPermissionState(): Pick<
  CodeState,
  'permissionMode' | 'lastPermissionMode' | 'sessionPermissionModes' | 'agent' | 'sessionAgents'
> {
  const saved = lsGet(LS_PERM_MODE)
  const permissionMode = isPermissionMode(saved) ? saved : 'manual'
  const agent = saved === 'plan' || lsGet(LS_AGENT) === 'plan' ? 'plan' : 'build'
  if (saved === 'plan') lsSet(LS_AGENT, agent)
  if (saved && saved !== permissionMode) lsSet(LS_PERM_MODE, permissionMode)

  const entries = (key: string): [string, unknown][] => {
    const raw = lsGetJSON<unknown>(key, {})
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? Object.entries(raw) : []
  }
  const sessionAgents: Record<string, CodeAgent> = Object.fromEntries(
    entries(LS_SESSION_AGENTS).filter((e): e is [string, CodeAgent] => e[1] === 'plan' || e[1] === 'build')
  )
  const modes = entries(LS_SESSION_MODES)
  const sessionPermissionModes = Object.fromEntries(
    modes.map(([id, mode]): [string, PermissionMode] => {
      if (mode === 'plan') sessionAgents[id] = 'plan'
      return [id, isPermissionMode(mode) ? mode : 'manual']
    })
  )
  if (modes.some(([, mode]) => !isPermissionMode(mode))) {
    lsSetJSON(LS_SESSION_AGENTS, sessionAgents)
    lsSetJSON(LS_SESSION_MODES, sessionPermissionModes)
  }
  return { permissionMode, lastPermissionMode: permissionMode, agent, sessionPermissionModes, sessionAgents }
}

/** Pedido de la persona: una nota de `bgshell` guardada tras Detener no se reintenta ni se deshace como si lo fuera. */
const isRequest = (m: CodeMessage): boolean => m.info.role === 'user' && !isShellBgNote(m.parts)

function sessionMode(s: CodeState, sid: string): PermissionMode {
  const saved = s.sessionPermissionModes[sid]
  if (isPermissionMode(saved)) return saved
  const rules = s.sessions[sid]?.permission
  for (const mode of ['auto', 'bypass'] as const) {
    if (rules && endsWithModeBlock(rules, rulesetForMode(mode))) return mode
  }
  // Una sesión antigua o sin reglas propias nunca hereda el acceso de la conversación anterior.
  return 'manual'
}

function sessionAgent(s: CodeState, sid: string): CodeAgent {
  const saved = s.sessionAgents[sid]
  if (saved === 'plan' || saved === 'build') return saved
  return approvalKindOf(s.sessions[sid]?.permission) === 'plan' ? 'plan' : 'build'
}

/** ¿La ventana tiene el foco Y la pestaña/sesión referida está actualmente visible al usuario? */
function windowIsFocused(): boolean {
  try {
    return document.hasFocus() && document.visibilityState === 'visible'
  } catch {
    return true
  }
}

/** Debounce de `fsVersion` para eventos externos (Pf1): 400 ms tras el último, como mucho 2 s de espera. */
export const FS_BUMP_WAIT_MS = 400
export const FS_BUMP_MAX_WAIT_MS = 2000
const bumpFsDebounced = debounce(() => useCode.setState((s) => ({ fsVersion: s.fsVersion + 1 })), {
  wait: FS_BUMP_WAIT_MS,
  maxWait: FS_BUMP_MAX_WAIT_MS
})

/** Recarga de turnos (`GET …/turnos`) 700 ms después del último `session.diff` de cada sesión. Sin soporte (404) o en el celular no hace nada. */
const turnsTimers = new Map<string, ReturnType<typeof setTimeout>>()
function scheduleTurnsLoad(sessionID: string): void {
  if (isRemoteSurface() || useCode.getState().rewindSupport[sessionID] === false) return
  const prev = turnsTimers.get(sessionID)
  if (prev) clearTimeout(prev)
  turnsTimers.set(
    sessionID,
    setTimeout(() => {
      turnsTimers.delete(sessionID)
      void useCode.getState().loadTurns(sessionID)
    }, 700)
  )
}

/** Último foco por carpeta (contador monótono; sin registro = nunca tuvo el foco). Estado de módulo, sin `set`. */
const focusAt = new Map<string, number>()
let focusTick = 0
const focusRank = (dir: string): number => focusAt.get(dir) ?? -Infinity
const touchFocus = (dir: string): void => {
  focusAt.set(dir, ++focusTick)
}

/** Escribe `code.projects` (clave nueva) y, como espejo, `code.project` (clave vieja: solo el foco, para una versión anterior). */
function writeOpenProjects(open: string[], focus: string | null): void {
  lsSetJSON(LS_PROJECTS, { v: 1, open, focus })
  lsSet(LS_PROJECT, focus)
}

/** Copia del registro sin esa clave (devuelve el mismo objeto si no estaba). */
function withoutKey<V>(rec: Record<string, V>, key: string): Record<string, V> {
  if (!(key in rec)) return rec
  const out = { ...rec }
  delete out[key]
  return out
}

const limitPlace = (s: CodeState, id: string | null) => ({ id, messages: id ? s.messages[id] : undefined })

/** La sesión y el paso actual mandan también en comandos y ayudas de Code. */
export function codeSendModel(state: CodeState, sid = state.activeSessionID, agent = state.agent, model = state.model) {
  const selection = sid ? state.sessionModels[sid] : undefined
  // En la conversación abierta manda el modelo que muestra el selector (`null` = el del modo).
  const own = sid === state.activeSessionID ? model : (selection?.model ?? model)
  const conversation = conversationModel(own, resolveModelForMode('code'))
  const choice = chooseRoleModel({
    agent,
    config: selection?.requested ? undefined : useExtrasPrefs.getState().prefs.planExecModels,
    override: selection?.requested ? undefined : (state.roleModels[sid ?? ''] ?? state.roleModels['']),
    conversation
  })
  const aiGate = currentAiGate(choice.model, { conversation: choice.source === 'conversation' ? undefined : conversation })
  const effective = aiGate.effective
  const keepVariant = sameModel(effective, conversation) && sameModel(effective, choice.model)
  const error = choice.model.freeOnly
    ? t('errors.freePrice')
    : aiGate.unavailable
      ? t('chat.modelUnavailable.send', { model: choice.model.modelID })
      : NO_AI_ERROR
  return { choice, effective, keepVariant, error, selection }
}

export const useCode = create<CodeState>((set, get) => {
  const projectIsLive = (dir: string): boolean => selectProjectIsLive(get(), dir)

  const resumeProjectSession = (directory: string, previousSession?: string | null): Promise<void> => {
    const last = lsGet(LS_SESSION + directory)
    const sessionID = sessionToResume(get(), directory, last)
    return get().selectSession(sessionID, { keepAgent: sessionID === previousSession })
  }

  /** Desalojo agrupado: varios eventos en el mismo tick producen un único `evictIdle`. */
  const scheduleEvict = (): void => {
    if (evictScheduled) return
    evictScheduled = true
    queueMicrotask(() => {
      evictScheduled = false
      get().evictIdle()
    })
  }

  const known = (sessionID: string): boolean => sessionID in get().sessionProject

  /**
   * Deltas de texto pendientes (F7-B43): se encolan en `applyEvent` y se aplican en lote una vez por frame con un
   * solo `set`. Cualquier otro evento, `loadMessages`, `deleteSession` y el desalojo vacían la cola ANTES de actuar
   * (mismo orden relativo que aplicando uno a uno). El dedupe por `event.id` y la guarda `known` se aplican al encolar.
   */
  const deltaQueue = createFrameQueue<OcEvent>((events) => {
    const cur = get()
    let slice: ConvSlice = { messages: cur.messages, status: cur.runState, errors: cur.errors, sessions: cur.sessions }
    for (const ev of events) slice = reduceEvent(slice, ev, buffers, { accept: known, dedupe: false }).slice
    if (slice.messages === cur.messages) return
    set({ messages: slice.messages })
    // Un delta no crea claves en `messages`, pero se mantiene la misma comprobación que el resto de eventos.
    for (const ev of events) {
      const sid = messageEventSessionID(ev)
      if (sid && !(sid in cur.messages)) {
        scheduleEvict()
        break
      }
    }
  })
  flushDeltas = deltaQueue.flush

  /**
   * Para permisos/preguntas: acepta sesiones desconocidas (p. ej. subagentes creados antes de
   * cargar la lista) si el evento viene del directorio de CUALQUIER proyecto abierto (con foco o no).
   */
  const adopt = (sessionID: string, eventDir: string): boolean => {
    if (known(sessionID)) return true
    const s = get()
    const dir = findOpenDir(s, eventDir)
    if (!dir) return false
    set((st) => ({ sessionProject: { ...st.sessionProject, [sessionID]: dir } }))
    return true
  }

  /** `mcp.elicitation.asked|replied|rejected` → estado. Un evento mal formado se ignora (no se muestra nada que no cumpla el contrato). */
  const applyElicitationEvent = (type: string, props: unknown, eventDir: string): void => {
    if (type === 'mcp.elicitation.asked') {
      const req = parseElicitationRequest(props)
      if (!req || !adopt(req.sessionID, eventDir)) return
      markUnread(rootSessionID(get().sessions, req.sessionID))
      notifyCode(req.sessionID, t('code.store.notifyElicitation'), t('code.store.notifyElicitationSub'))
      set((s) => ({ elicitations: { ...s.elicitations, [req.id]: req } }))
    } else if (type === 'mcp.elicitation.replied') {
      const r = parseElicitationReplied(props)
      if (!r || !(r.id in get().elicitations)) return
      set((s) => {
        const elicitations = { ...s.elicitations }
        delete elicitations[r.id]
        return { elicitations }
      })
    } else if (type === 'mcp.elicitation.rejected') {
      const r = parseElicitationRejected(props)
      if (!r) return
      const hadCard = r.id in get().elicitations
      // Un rechazo inmediato (secreto, esquema, ambiguo) llega SIN `asked`: se acepta si la sesión es de un proyecto abierto.
      const mine = hadCard || adopt(r.sessionID, eventDir)
      if (!mine) return
      set((s) => {
        const patch: Partial<CodeState> = {}
        if (hadCard) {
          const elicitations = { ...s.elicitations }
          delete elicitations[r.id]
          patch.elicitations = elicitations
        }
        if (rejectionNeedsNotice(r.reason, hadCard)) {
          patch.elicitationNotices = { ...s.elicitationNotices, [r.id]: { id: r.id, sessionID: r.sessionID, reason: r.reason } }
        }
        return patch
      })
    }
  }

  /**
   * `session.plan.listo|decidido` → estado. Solo con la bandera `modoPlan` encendida (por defecto apagada: el motor tampoco los manda
   * mientras la app no arranque con `LAZUNOX_PLAN`). Un evento mal formado se ignora.
   */
  const applyPlanEvent = (type: string, props: unknown, eventDir: string): void => {
    if (useSettings.getState().settings.modoPlan !== true) return
    if (type === 'session.plan.listo') {
      const plan = parsePlanReady(props)
      if (!plan || !adopt(plan.sessionID, eventDir)) return
      markUnread(rootSessionID(get().sessions, plan.sessionID))
      notifyCode(plan.sessionID, t('code.store.notifyQuestion'), t('code.store.notifyQuestionSub'))
      set((s) => ({ plans: { ...s.plans, [plan.sessionID]: plan } }))
    } else if (type === 'session.plan.decidido') {
      const d = parsePlanDecided(props)
      const cur = d ? get().plans[d.sessionID] : undefined
      if (!d || !cur) return
      if (d.callID && cur.callID && d.callID !== cur.callID) return // decisión de un plan anterior
      set((s) => {
        const plans = { ...s.plans }
        delete plans[d.sessionID]
        return { plans }
      })
    }
  }

  const setError = (sessionID: string, error: ConvError | null): void => set((s) => ({ errors: { ...s.errors, [sessionID]: error } }))

  const setLocalModel = (model: ModelRef | null, variant: string | null, picked = true): void =>
    set(({ activeSessionID: id, sessionModels, messages }) => ({
      model,
      variant,
      ...(id && model
        ? {
            sessionModels: {
              ...sessionModels,
              [id]: {
                model,
                variant,
                requested: sessionModels[id]?.requested ?? false,
                unusedSince: picked ? lastUserID(messages[id]) : sessionModels[id]?.unusedSince
              }
            }
          }
        : {})
    }))

  /** Cargas de `loadMessages` en vuelo por sesión (F7-B11): una segunda llamada reutiliza la promesa. */
  const inflightLoads = new Map<string, Promise<void>>()
  /** Abiertas sin que se haya podido leer su historial: la carga sigue en curso o falló. */
  const unread = new Set<string>()
  /** Modelo de un paso elegido en una conversación: qué modelo y tras qué mensaje, para saber si ya se usó (`unusedPick`). */
  const rolePicks = new Map<string, { selection: ModelSelection; since: string }>()

  const loadMessages = (sessionID: string, restoreModel = false): Promise<void> => {
    const client = getClient()
    const dir = sessionDirectory(get(), sessionID)
    if (!client || !dir) return Promise.resolve()
    // F7-B11: antes cada llamada abría su propio tracker (pisaba al anterior) y el `finally` de la que
    // terminaba antes apagaba `loadingMessages` de la otra.
    const running = inflightLoads.get(sessionID)
    if (running) {
      lastAccess.set(sessionID, ++accessTick)
      return running
    }
    const selectionAtLoad = get().sessionModels[sessionID]
    unread.add(sessionID)
    const p: Promise<void> = (async () => {
      lastAccess.set(sessionID, ++accessTick) // cargar es acceder
      deltaQueue.flush() // los deltas anteriores a la carga no deben registrarse en el tracker
      set((s) => ({ loadingMessages: { ...s.loadingMessages, [sessionID]: true } }))
      // Registra lo que llega por el stream durante la carga y lo fusiona con el snapshot (F6-B6).
      const tracker: LoadTracker = createLoadTracker()
      buffers.loading.set(sessionID, tracker)
      // Si se borró la sesión mientras se esperaba, `purgeSession` retiró el tracker: no resucitarla (F7-B17).
      const dropped = (): boolean => buffers.loading.get(sessionID) !== tracker
      try {
        const data = sdkData(await client.session.messages({ sessionID, directory: dir }))
        if (dropped()) return
        deltaQueue.flush() // los deltas de la carga ya están en `messages` y en el tracker
        const entries = data.map((m) => ({ info: m.info, parts: [...m.parts].sort(byId) })).sort((a, b) => byId(a.info, b.info))
        set((s) => {
          const merged = mergeSnapshot(entries, s.messages[sessionID] ?? [], tracker)
          // El último usuario también puede ser sintético: es como el motor persiste un cambio de modelo.
          // Al reabrir manda el historial; una elección/evento recibido DURANTE la carga gana al snapshot anterior.
          // Tampoco pisa lo que la persona eligió y todavía no ha usado: ese mensaje es de antes de elegirlo.
          const own = s.sessionModels[sessionID]
          const since = own?.unusedSince
          const unused = own && since !== undefined ? unusedPick(merged, own, since) : null
          const restored = !own || (restoreModel && own === selectionAtLoad) ? (unused ?? restoredSelection(merged)) : null
          // Reabrir debe mostrar y usar el último modelo del motor, también con ajustes de Planear/Hacer. Salvo que la persona haya elegido el
          // de un paso y aún no lo haya usado: sigue siendo lo siguiente que sale.
          const step = rolePicks.get(sessionID)
          const stepUnused = !!step && unusedPick(merged, step.selection, step.since) === step.selection
          const selection =
            restored && restored !== own ? { ...restored, requested: !stepUnused, ...(unused ? { unusedSince: since } : {}) } : undefined
          // Sesión que SE SABE ociosa: lo «en curso» que traiga la base del motor es un fantasma (reinicio del motor).
          return {
            ...(selection
              ? {
                  sessionModels: { ...s.sessionModels, [sessionID]: selection },
                  ...(s.activeSessionID === sessionID ? { model: selection.model, variant: selection.variant } : {})
                }
              : {}),
            messages: { ...s.messages, [sessionID]: s.runState[sessionID] === 'idle' ? (interruptRunningParts(merged) ?? merged) : merged }
          }
        })
        unread.delete(sessionID)
        retryPendingPermissions(dir, sessionID)
        scheduleEvict()
        const todo = await client.session.todo({ sessionID, directory: dir }).catch(() => null)
        if (todo?.data && !dropped()) {
          const todos = todo.data
          set((s) => ({ todos: { ...s.todos, [sessionID]: todos } }))
        }
      } catch (err) {
        if (!dropped()) setError(sessionID, errorMessage(err))
      } finally {
        if (!dropped()) {
          buffers.loading.delete(sessionID)
          set((s) => ({ loadingMessages: { ...s.loadingMessages, [sessionID]: false } }))
        }
      }
    })().finally(() => {
      if (inflightLoads.get(sessionID) === p) inflightLoads.delete(sessionID)
    })
    inflightLoads.set(sessionID, p)
    return p
  }

  /**
   * Último paso a idle procesado por sesión y por qué evento llegó (`session.status` o `session.idle`). El servidor
   * emite AMBOS al terminar: el segundo, si llega tras `maybeAutoSend` (que deja la sesión `busy` en local), lo
   * confundía con un fin de ejecución nuevo (F7-B18). Se descarta como duplicado si es del OTRO tipo, llegó hace
   * menos de `IDLE_DUP_WINDOW_MS` y no hubo un `busy` confirmado por el servidor entre medias.
   */
  const idleSeen = new Map<string, { kind: 'status' | 'idle' | 'compact'; at: number }>()
  const isDupIdle = (sessionID: string, kind: 'status' | 'idle'): boolean => {
    const e = idleSeen.get(sessionID)
    return !!e && e.kind !== kind && Date.now() - e.at < IDLE_DUP_WINDOW_MS
  }

  /**
   * Último turno pedido por conversación. Tras interrumpir otro (`waiting`), un reposo solo es de ESTE cuando el motor ya confirmó su
   * `busy`: antes puede ser el del turno cortado, que llega tarde. Si no hay `busy`, se le pregunta al motor (`checkTurn`).
   */
  interface Turn {
    client: ReturnType<typeof requireClient>
    dir: string
    /** Último mensaje de la persona antes de este pedido (`''`: ninguno). Sin él, la conversación no estaba cargada. */
    before: string | undefined
    waiting: boolean
    accepted: boolean
    /** Llegó un reposo o un error que aún no se puede atribuir. */
    doubt: boolean
    failed: boolean
    checking: boolean
  }
  const turns = new Map<string, Turn>()
  /** Conversaciones con un turno cortado por la app o la persona: su reposo puede llegar después del siguiente pedido. */
  const interrupted = new Set<string>()

  /** Fin de turno acreditado: reposo, avisos y siguiente de la cola. */
  const turnEnded = (sessionID: string): void => {
    turns.delete(sessionID)
    const running = get().runState[sessionID] !== 'idle'
    set((s) => ({ runState: { ...s.runState, [sessionID]: 'idle' }, fsVersion: s.fsVersion + 1 }))
    if (running) {
      markUnread(sessionID)
      notifyCode(sessionID, t('code.store.notifyDone'))
    }
    void maybeAutoSend(sessionID)
  }

  /**
   * Pregunta al motor si `turn` acabó: en reposo Y con su respuesta cerrada (o con un error que le impidió empezar). Si aún no empezó,
   * vuelve a mirar; si trabaja, su reposo llegará por el canal de eventos.
   */
  const checkTurn = async (sessionID: string, turn: Turn): Promise<void> => {
    if (!turn.accepted || turn.checking) return
    turn.checking = true
    const current = (): boolean => turns.get(sessionID) === turn && getClient() === turn.client && known(sessionID)
    try {
      for (let wait = 200; current(); wait = Math.min(wait * 2, 5000)) {
        const [status, history] = await Promise.all([
          turn.client.session.status({ directory: turn.dir }).catch(() => null),
          turn.client.session.messages({ sessionID, directory: turn.dir, limit: 20 }).catch(() => null)
        ])
        if (!current()) return
        const run = status?.data?.[sessionID]?.type
        if (run && run !== 'idle') return
        const last = history?.data?.map((m) => m.info).findLast((m) => m.role === 'assistant')
        const answered =
          !!last?.time.completed && (turn.before !== undefined ? last.parentID > turn.before : last.error?.name !== 'MessageAbortedError')
        if (status?.data && (answered || turn.failed)) {
          // Lo que quede por llegar de este turno no puede cerrar el siguiente.
          interrupted.add(sessionID)
          return turnEnded(sessionID)
        }
        if (!turn.waiting) return
        await new Promise((r) => setTimeout(r, wait))
      }
    } finally {
      turn.checking = false
    }
  }

  const lastRequest = (sid: string): string | undefined => {
    const entries = get().messages[sid]
    return entries && (entries.findLast((m) => m.info.role === 'user')?.info.id ?? '')
  }

  /** ¿Este reposo (o error) puede no ser del turno en curso? Entonces no lo cierra: se comprueba con el motor. */
  const doubtful = (sessionID: string, failed = false): boolean => {
    const turn = turns.get(sessionID)
    if (!turn?.waiting) return false
    turn.doubt = true
    if (failed && turn.accepted) turn.failed = true
    void checkTurn(sessionID, turn)
    return true
  }

  /** Parche que borra TODO el estado de varios ids a la vez (F7-B17 generalizado a varios: antes solo se quitaban
   *  `sessions` y `sessionProject`; cerrar un proyecto entero purga todas sus sesiones en un solo `set`). */
  const purgeManyPatch = (s: CodeState, ids: ReadonlySet<string>): Partial<CodeState> => {
    const without = <V>(rec: Record<string, V>): Record<string, V> => {
      if (![...ids].some((id) => id in rec)) return rec
      const next = { ...rec }
      for (const id of ids) delete next[id]
      return next
    }
    const bySession = <V extends { sessionID: string }>(rec: Record<string, V>): Record<string, V> =>
      Object.fromEntries(Object.entries(rec).filter(([, v]) => !ids.has(v.sessionID)))
    return {
      sessions: without(s.sessions),
      sessionProject: without(s.sessionProject),
      messages: without(s.messages),
      queue: without(s.queue),
      todos: without(s.todos),
      runState: without(s.runState),
      errors: without(s.errors),
      unread: without(s.unread),
      loadingMessages: without(s.loadingMessages),
      permissions: bySession(s.permissions),
      questions: bySession(s.questions),
      plans: without(s.plans),
      sessionModels: without(s.sessionModels),
      modelChanges: without(s.modelChanges),
      elicitations: bySession(s.elicitations),
      elicitationNotices: bySession(s.elicitationNotices),
      turnsBySession: without(s.turnsBySession),
      rewindSupport: without(s.rewindSupport),
      rewindNotices: without(s.rewindNotices),
      rewoundFiles: without(s.rewoundFiles),
      rewindDialog: s.rewindDialog && ids.has(s.rewindDialog.sessionID) ? null : s.rewindDialog,
      activeSessionID: s.activeSessionID && ids.has(s.activeSessionID) ? null : s.activeSessionID
    }
  }
  const purgePatch = (s: CodeState, id: string): Partial<CodeState> => purgeManyPatch(s, new Set([id]))
  /** Lo que no vive en el estado de Zustand: acceso LRU, cargas en vuelo, partes huérfanas, marcas de idle. */
  const purgeManySideState = (ids: ReadonlySet<string>): void => {
    for (const id of ids) {
      lastAccess.delete(id)
      buffers.loading.delete(id)
      inflightLoads.delete(id)
      idleSeen.delete(id)
      turns.delete(id)
      interrupted.delete(id)
      unreplaced.delete(id)
    }
    forgetOrphansOf(buffers, ids)
  }
  const purgeSessionSideState = (id: string): void => purgeManySideState(new Set([id]))

  const externalApprovals = new Map<
    string,
    { command: string; workdir: unknown; awaitingInput: boolean; directories: string[]; project: string | undefined }
  >()
  const callKey = (p: PendingPermission): string | undefined =>
    p.tool ? JSON.stringify([p.sessionID, p.tool.messageID, p.tool.callID]) : undefined
  const resolvedPermissions = new Set<string>()
  const replyingPermissions = new Set<string>()
  /** V29: peticiones en revisión por IA (sin tarjeta mientras tanto) y las que ya quedaron para la persona (no se revisan otra vez). */
  const reviewing = new Set<string>()
  const toPerson = new Set<string>()
  const notifiedPermissions = new Set<string>()
  const reviewTracker = new ReviewTracker()
  const remember = (list: Set<string>, id: string): void => {
    if (list.size >= 1000) list.delete(list.values().next().value!)
    list.add(id)
  }
  // El stream y las listas comparten identificadores entre proyectos. Si el origen no coincide,
  // una repetición (o la entrada tardía de la herramienta) no puede volver a habilitar Auto.
  const permissionProjects = new Map<string, string | null>()
  const matchesSessionDir = (sid: string, dir: string, fromList = false): boolean => {
    const s = get()
    const project = s.sessionProject[sid]
    const worktree = s.sessions[sid]?.directory
    return !!dir && !!project && (sameDir(project, dir) || (!fromList && !!worktree && sameDir(worktree, dir)))
  }
  const trackPermission = (p: PendingPermission, dir: string, fromList = false): PendingPermission => {
    const project = get().sessionProject[p.sessionID]
    const before = permissionProjects.get(p.id)
    const valid =
      project && matchesSessionDir(p.sessionID, dir, fromList) && (before === undefined || (!!before && sameDir(before, project)))
    if (permissionProjects.size >= 1000 && before === undefined) permissionProjects.delete(permissionProjects.keys().next().value!)
    permissionProjects.set(p.id, valid ? project : null)
    if (!valid) reviewing.delete(p.id)
    return p
  }
  const inPermissionProject = (p: PendingPermission): boolean => {
    const project = permissionProjects.get(p.id)
    return !!project && matchesSessionDir(p.sessionID, project, true)
  }
  const resolvePermission = (id: string): void => {
    permissionProjects.delete(id)
    resolvedPermissions.add(id)
    reviewing.delete(id)
    set((s) => {
      const permissions = { ...s.permissions }
      delete permissions[id]
      if (!(id in s.reviewNotes)) return { permissions }
      const reviewNotes = { ...s.reviewNotes }
      delete reviewNotes[id]
      return { permissions, reviewNotes }
    })
  }
  /** La misma petición puede reaparecer al reconectar o al acabar la revisión con datos tardíos. Avisar una sola vez. */
  const showPermissionCard = (p: PendingPermission, note?: string): void => {
    if (resolvedPermissions.has(p.id) || replyingPermissions.has(p.id)) return
    if (!notifiedPermissions.has(p.id)) {
      remember(notifiedPermissions, p.id)
      markUnread(rootSessionID(get().sessions, p.sessionID))
      notifyCode(p.sessionID, t('code.store.notifyApproval'), t('code.store.notifyApprovalSub'))
    }
    set((s) => ({ permissions: { ...s.permissions, [p.id]: p }, ...(note ? { reviewNotes: { ...s.reviewNotes, [p.id]: note } } : {}) }))
  }
  const endReviewWithCard = (p: PendingPermission, note?: string): void => {
    reviewing.delete(p.id)
    remember(toPerson, p.id)
    showPermissionCard(p, note)
  }
  const retryPendingPermissions = (dir: string, sid?: string): void => {
    for (const p of Object.values(get().permissions)) {
      if (!matchesSessionDir(p.sessionID, dir, !sid)) continue
      if (!sid || p.sessionID === sid || rootSessionID(get().sessions, p.sessionID) === sid) autoApprovePermission(p)
    }
  }

  /** Permisos y preguntas pendientes + estado de ejecución de `dir` (por defecto, el proyecto con foco). */
  const loadPending = async (dir?: string): Promise<void> => {
    const client = getClient()
    dir = dir ?? get().directory ?? undefined
    if (!client || !dir) return
    const beforePerms = get().permissions
    const beforeQs = get().questions
    const beforeEls = get().elicitations
    const beforeRun = get().runState
    const conn = elicitationConn()
    const [perms, questions, status, forms] = await Promise.all([
      client.permission.list({ directory: dir }).catch(() => null),
      client.question.list({ directory: dir }).catch(() => null),
      client.session.status({ directory: dir }).catch(() => null),
      // Ruta propia del motor (el SDK no la trae): si no existe o falla, simplemente no hay formularios que reconstruir.
      conn ? listElicitations(conn, dir).catch(() => null) : Promise.resolve(null)
    ])
    if (forms?.available) {
      const list = forms.list.filter((e) => known(e.sessionID))
      set((s) => ({
        elicitations: reconcilePending({
          cur: s.elicitations,
          before: beforeEls,
          server: list,
          inScope: (e) => s.sessionProject[e.sessionID] === dir
        })
      }))
    }
    // F7-B16: se RECONSTRUYEN desde el servidor (filtrando por proyecto) en vez de solo acumular: uno respondido
    // desde otro cliente o mientras la app no escuchaba quedaba pegado. Si la petición falló no se toca nada.
    if (perms?.data) {
      const list: PendingPermission[] = perms.data
        .filter((p) => known(p.sessionID) && !resolvedPermissions.has(p.id))
        .map((p) => trackPermission({ ...p, metadata: p.metadata ?? {}, api: 'v1' }, dir, true))
        .filter((p) => !reviewing.has(p.id))
      set((s) => ({
        permissions: reconcilePending({
          cur: s.permissions,
          before: beforePerms,
          server: list,
          inScope: (p) => s.sessionProject[p.sessionID] === dir
        })
      }))
    }
    retryPendingPermissions(dir)
    if (questions?.data) {
      const list: PendingQuestion[] = questions.data
        .filter((q) => known(q.sessionID))
        .map((q) => ({ id: q.id, sessionID: q.sessionID, questions: q.questions, ...questionTool(q) }))
      set((s) => ({
        questions: reconcilePending({
          cur: s.questions,
          before: beforeQs,
          server: list,
          inScope: (q) => s.sessionProject[q.sessionID] === dir
        })
      }))
    }
    if (status?.data) {
      const map = status.data
      const connection = useServer.getState().connection
      if (connection && getClient() === client) recuperarCompactaciones(connection, dir, map)
      // Lo ausente del mapa en el proyecto pasa a idle: evita el `busy` pegado (F6-B5).
      set((s) => {
        // F7-B10: también las entradas de `runState` sin sesión (huérfanas: `loadSessions` ya las quitó), y solo las
        // que no cambiaron durante la petición (una sesión que pasó a busy por evento no debe degradarse).
        const scope = unchangedSince(
          [
            ...Object.entries(s.sessionProject)
              .filter(([, proj]) => proj === dir)
              .map(([sid]) => sid)
              // Pedido tras un corte y sin empezar todavía: lo aclara `checkTurn`, aquí abajo.
              .filter((sid) => !turns.get(sid)?.waiting),
            ...Object.keys(s.runState).filter((sid) => !(sid in s.sessionProject))
          ],
          beforeRun,
          s.runState
        )
        const runState = reconcileRunStatus(s.runState, map, scope)
        if (!runState) return {}
        const messages = interruptSettledSessions(s.runState, runState, s.messages)
        return messages ? { runState, messages } : { runState }
      })
      // Si el reposo se perdió con el canal de eventos, la cola lo seguiría esperando.
      for (const [sid, turn] of turns)
        if (turn.dir === dir && turn.client === client && (map[sid]?.type ?? 'idle') === 'idle') void checkTurn(sid, turn)
    }
  }

  /** Conversaciones que la app soltó: al borrarlas o al cerrar su proyecto. Un id que solo falta en el almacén puede ser nuevo; estos no. */
  const released = new Map<string, 'borrada' | 'cerrada'>()
  /**
   * Carpeta a la que pertenece `sid`, o `null` si perdió su vínculo. La carpeta a la vista solo vale para la conversación a la vista que
   * aún no consta en el almacén, nunca para una soltada ni para otra cualquiera.
   */
  const linkedDir = (sid: string): string | null => {
    const s = get()
    return s.sessionProject[sid] ?? (sid === s.activeSessionID && !released.has(sid) ? s.directory : null)
  }

  const activeDir = (sid = get().activeSessionID): { client: ReturnType<typeof requireClient>; dir: string; sid: string } => {
    const client = requireClient()
    if (!get().directory) throw new Error(t('code.store.noProject'))
    const dir = sid && linkedDir(sid)
    if (!sid || !dir) throw new Error(t('code.store.noSession'))
    return { client, dir, sid }
  }

  /**
   * Destino y elecciones de un envío, leídos una sola vez al pedirlo. Tras una espera la conversación visible puede ser otra: nada de lo
   * que sigue la consulta. El modo de permisos no se copia: se lee por el id de ESTA conversación, para que valga lo último que eligió la
   * persona en ella.
   */
  interface SendTarget {
    client: ReturnType<typeof requireClient>
    dir: string
    sid: string
    registered: boolean
    agent: CodeAgent
    model: ModelRef | null
    variant: string | null
    choice: ReturnType<typeof codeSendModel>
    /** Último mensaje de la persona antes de deshacer (editar y reintentar): lo deshecho no cuenta como respuesta al nuevo. */
    before?: string
  }
  /** `created`: la conversación la acaba de crear este envío, con esas elecciones y en esa carpeta. */
  const captureSend = (sid: string, created?: Pick<CodeState, 'agent' | 'model' | 'variant'> & { dir: string }): SendTarget | null => {
    const s = get()
    const client = getClient()
    const dir = linkedDir(sid) ?? (released.has(sid) ? null : created?.dir)
    if (!client || !dir) return null
    const own = s.sessionModels[sid]
    const from =
      created ?? (sid === s.activeSessionID ? s : { agent: sessionAgent(s, sid), model: own?.model ?? null, variant: own?.variant ?? null })
    const choice = codeSendModel(s, sid, from.agent, from.model)
    return { client, dir, sid, registered: known(sid), agent: from.agent, model: from.model, variant: from.variant, choice }
  }
  /** ¿Sigue existiendo el destino? Falso si se borró la conversación, se cerró su proyecto o cambió la conexión con el motor. */
  const stillThere = (x: SendTarget): boolean => {
    if (getClient() !== x.client) return false
    // Una recién creada puede no constar todavía (`registered` falso); una que constaba y ya no, se soltó.
    return known(x.sid) ? get().sessionProject[x.sid] === x.dir : !x.registered && !released.has(x.sid)
  }
  /** El envío ya no es aplicable: no va a ningún otro sitio. Quien lo pidió conserva el mensaje. */
  const gone = (x: SendTarget, markedBusy = false): false => {
    if (known(x.sid)) {
      setError(x.sid, t('code.client.notConnected'))
      if (markedBusy) set((s) => ({ runState: { ...s.runState, [x.sid]: 'idle' } }))
    }
    return false
  }
  /** Sin su historial no se sabe con qué modelo ni con qué límite sigue: se lee antes. Falso si no se pudo (`loadMessages` deja el motivo). */
  const modelKnown = async (sid: string): Promise<boolean> => {
    if (modelPending(sid) && linkedDir(sid) && unread.has(sid)) await loadMessages(sid, true)
    return !modelPending(sid) || !unread.has(sid)
  }
  const modelPending = (sid: string): boolean => !get().sessionModels[sid] && !(sid === get().activeSessionID && get().model)

  /** Destino de `from` o, si no hay conversación, de una nueva con lo elegido en el momento de pedirlo. */
  const sendTargetOf = async (from: string | null): Promise<SendTarget | null> => {
    if (from) {
      if (getClient() && !(await modelKnown(from))) return null
      // Un destino soltado no se sustituye por la carpeta a la vista: no se hace nada y quien lo pidió conserva el mensaje.
      const target = linkedDir(from) ? captureSend(from) : null
      if (!target && linkedDir(from)) requireClient() // lanza con el motivo
      return target
    }
    const { agent, model, variant, directory } = get()
    const sid = await get().newSession()
    return sid && directory ? captureSend(sid, { agent, model, variant, dir: directory }) : null
  }

  /** Una actualización fallida o en vuelo no debe autorizar con un bloque automático que la persona ya desactivó. */
  const approvalRoot = (s: CodeState, id: string): Session | undefined => {
    const root = approvalSession(s.sessions, s.sessionProject, id)
    // Las sesiones programadas y sus ayudantes los resuelve el planificador, aunque compartan carpeta con Code.
    if (!root || root.title?.startsWith('⏰')) return undefined
    const mode = s.sessionPermissionModes[root.id]
    const agent = s.activeSessionID === root.id ? s.agent : s.sessionAgents[root.id]
    if (approvalKindOf(root.permission) === 'auto' && ((mode && mode !== 'auto') || agent === 'plan')) return undefined
    return root
  }

  /**
   * El motor conserva `bash * ask`: la app comprueba el comando COMPLETO. V29, «Automático» en tres salidas
   * (`classifyAutoCommand`): `allow` → «una vez»; `hard` → tarjeta; `doubt` → revisión por IA (`decideAuto`): aprueba,
   * rechaza con el motivo para que la IA cambie de camino, o tarjeta si no está disponible o ya hubo demasiados bloqueos.
   * Planear conserva su lista de lectura. Las rutas protegidas siempre quedan a la persona. Devuelve `true` si la
   * petición no debe mostrarse ahora (respondida, en respuesta o en revisión).
   */
  const autoApprovePermission = (p: PendingPermission): boolean => {
    if (resolvedPermissions.has(p.id) || replyingPermissions.has(p.id) || reviewing.has(p.id)) return true
    if (toPerson.has(p.id) || !inPermissionProject(p)) return false
    const background = p.permission === 'bgshell_start'
    // Motor viejo: la salida del proyecto del MISMO comando llega como `external_directory` con el comando en metadata.
    const exteriorAsk = p.permission === 'external_directory'
    if (isProtectedPermission(p.metadata)) return false
    const state = get()
    const root = approvalRoot(state, p.sessionID)
    const child = state.sessions[p.sessionID]
    if (root && child && autoHelperEdit(p, root, child, state.sessionProject[p.sessionID] ?? '')) {
      void get().replyPermission(p, 'once', false, { auto: true })
      return true
    }
    const web = p.permission === 'webfetch' || p.permission === 'websearch' ? p.permission : undefined
    if (p.permission !== 'bash' && !background && !exteriorAsk && !web) return false
    const kind = approvalKindOf(root?.permission)
    if (!kind || ((background || exteriorAsk || web) && kind !== 'auto')) return false
    const md = p.metadata as Record<string, unknown> | undefined
    const commandMetadata = typeof md?.command === 'string' ? md.command : undefined
    if (exteriorAsk && !commandMetadata) return false
    const tool = p.tool
      ? get()
          .messages[p.sessionID]?.find((m) => m.info.id === p.tool!.messageID)
          ?.parts.find((part) => part.type === 'tool' && part.callID === p.tool!.callID)
      : undefined
    const input = tool?.type === 'tool' ? tool.state.input : undefined
    if (kind === 'auto' && p.tool && !input) return false
    const project = state.sessionProject[p.sessionID]
    if (web) {
      // Solo la herramienta web de la raíz en escritorio. No se amplían las reglas de ayudantes ni del celular.
      if (isRemoteSurface() || !project || root?.id !== p.sessionID || !isRoutineWebRequest(web, p.patterns)) return false
      const field = web === 'webfetch' ? 'url' : 'query'
      const pattern = p.patterns[0]!
      if (md?.command !== undefined || (md?.[field] !== undefined && md[field] !== pattern)) return false
      if (p.tool && (tool?.type !== 'tool' || tool.tool !== web || input?.[field] !== pattern)) return false
      // Aquí el modelo ve archivos del proyecto: una dirección que compuso él podría llevarse algo. Solo pasa la que ya estaba en la charla.
      if (web === 'webfetch' && !isSeenAddress(pattern, get().messages[p.sessionID])) return false
      if (!canAutoApproveWeb(project, web, pattern, root.permission, linkedOf(project))) return false
      void get().replyPermission(p, 'once', false, { auto: true })
      return true
    }
    // El motor manda `command` en metadata pero el cwd vive en la entrada de la herramienta.
    const command = background ? (typeof input?.command === 'string' ? input.command : undefined) : commandMetadata
    // Motor viejo: la salida exterior solo se resuelve sola si está ligada a la llamada de terminal y a su comando.
    if (exteriorAsk && (!input || input.command !== command)) return false
    // `todowrite` ejecuta su verificación con el mismo callID; el comando real
    // viene del permiso de shell, no de input.command (la entrada contiene todos).
    const verification = tool?.type === 'tool' && tool.tool === 'todowrite' && Array.isArray(input?.todos)
    if (kind === 'auto' && input && !verification && input.command !== command) return false
    if (background && (!input || typeof input.cwd !== 'string' || tool?.type !== 'tool' || tool.tool !== 'bgshell_start')) return false
    if (kind !== 'auto') {
      if (!isAutoApprovableCommand(kind, command)) return false
      void get().replyPermission(p, 'once', false, { auto: true })
      return true
    }
    const workdir = (background ? input?.cwd : input?.workdir) ?? md?.workdir
    const exterior = externalApprovals.get(callKey(p) ?? '')
    // Motor viejo: la respuesta exterior puede terminar antes de que llegue la entrada por SSE.
    // Se liga al primer input coincidente, nunca a otro comando, proyecto o callID.
    if (exterior?.awaitingInput && input && exterior.command === command && exterior.project === project) {
      exterior.workdir = workdir
      exterior.awaitingInput = false
    }
    const approvedDirectories =
      !exteriorAsk && exterior && exterior.command === command && exterior.workdir === workdir && exterior.project === project
        ? exterior.directories
        : []
    const verdict = classifyAutoCommand(command, project, {
      workdir,
      externalDirectories: Array.isArray(md?.externalDirectories) ? md.externalDirectories : exteriorAsk ? p.patterns : undefined,
      approvedDirectories,
      shell: typeof md?.shell === 'string' ? md.shell : undefined,
      unparsed: md?.unparsed === true
    })
    if (verdict.verdict === 'allow') {
      void get().replyPermission(p, 'once', false, { auto: true })
      return true
    }
    // La salida exterior del motor viejo no se revisa: si el comando no pasa solo, la persona ve la tarjeta.
    // En el celular tampoco: la revisión la hace la app del equipo y su respuesta quita la tarjeta.
    // El motor solo revisa `bash`; para `bgshell_start` responde «unavailable», así que se va directo a tarjeta (M4).
    const conn = verdict.verdict === 'doubt' && !exteriorAsk && !background && !isRemoteSurface() ? elicitationConn() : null
    if (!conn) {
      remember(toPerson, p.id)
      return false
    }
    remember(reviewing, p.id)
    set((s) => {
      if (!(p.id in s.permissions)) return {}
      const permissions = { ...s.permissions }
      delete permissions[p.id]
      return { permissions }
    })
    const key = get().sessions[p.sessionID] ? rootSessionID(get().sessions, p.sessionID) : p.sessionID
    const target = { id: p.id, sessionID: p.sessionID, api: p.api, directory: project ?? get().directory ?? undefined }
    void decideAuto(verdict, () => requestReview(conn, target), reviewTracker, key).then((decision) => {
      if (resolvedPermissions.has(p.id) || !reviewing.has(p.id)) return
      // I4: la revisión tarda hasta 25 s; si la conversación dejó de estar en «Automático», la decide la persona.
      if (decision.action === 'card') return endReviewWithCard(p, decision.note)
      if (!inPermissionProject(p) || approvalKindOf(approvalRoot(get(), p.sessionID)?.permission) !== 'auto') return endReviewWithCard(p)
      reviewing.delete(p.id)
      if (decision.action === 'once') void get().replyPermission(p, 'once', false, { auto: true })
      else void get().replyPermission(p, 'reject', true, { auto: true, message: decision.message })
    })
    return true
  }

  /** Envía un prompt a `sid` (no necesariamente la sesión activa: lo usa también el auto-envío de la cola). */
  const doSend = async (
    target: SendTarget,
    trimmed: string,
    files: string[],
    attachments: Attachment[],
    /** Bloques de elemento ya armados (reintentar un mensaje que los llevaba): se reenvían tal cual. */
    keptElementTexts: string[] = [],
    /** Encargo a un ayudante que creó un `/comando` (reintentar): no tiene texto, el motor lo vuelve a ejecutar tal cual. */
    keptSubtasks: SubtaskPartInput[] = []
  ): Promise<boolean> => {
    const { client, dir, sid, agent, variant } = target
    if (faseCompactacion(sid)) return false
    if (!stillThere(target)) return gone(target)
    lastAccess.set(sid, ++accessTick)
    const { choice, effective: sendModel, keepVariant, error, selection } = target.choice
    const sendVariant = selection ? selection.variant : variant
    if (!sendModel) {
      setError(sid, error)
      return false
    }
    {
      const had = !!get().roleNotices[sid]
      if (choice.source !== 'conversation' && !sameModel(choice.model, sendModel)) {
        const notice = { role: choice.role, wanted: choice.model, used: sendModel }
        set((s) => ({ roleNotices: { ...s.roleNotices, [sid]: notice } }))
      } else if (had) {
        get().dismissRoleNotice(sid)
      }
    }
    setError(sid, null)
    // El modo de permisos es de la interfaz, pero el ruleset vive en la sesión del motor: una sesión creada antes (o por otra vía) puede
    // no tenerlo y «Manual» no preguntaría nada. Se iguala ANTES de enviar; en Manual, si no se puede, no se envía (falla cerrado).
    // El bloque de reglas es autosuficiente (anula lo de bloques anteriores) y el motor lo AÑADE: solo se reenvía si la sesión no
    // termina ya con él, así no crece la lista en cada mensaje. El agente `plan` manda sobre el modo (ver `effectiveModeFor`).
    {
      const rf = refreshGlobalConfigRules()
      if (rf) await rf
    }
    if (!stillThere(target)) return gone(target)
    const wantRules = rulesetForState(sessionMode(get(), sid), agent, linkedOf(dir), projectAskOf(dir, agent))
    if (!sessionRulesUpToDate(sid, get().sessions[sid]?.permission, wantRules)) {
      try {
        const updated = sdkData(
          await client.session.update({ sessionID: sid, directory: dir, permission: wantRules, ...PERMISSION_REPLACE_BODY })
        )
        if (!stillThere(target)) return gone(target)
        noteRulesReplaced(sid)
        set((st) => ({ sessions: { ...st.sessions, [updated.id]: updated } }))
      } catch (err) {
        if (!stillThere(target)) return gone(target)
        // Falla cerrado en TODOS los modos (D4): sin las reglas del modo y las `ask` de proyecto en la sesión no se envía.
        setError(sid, errorMessage(err))
        return false
      }
    }
    const turn: Turn = {
      client,
      dir,
      before: target.before ?? lastRequest(sid),
      waiting: interrupted.delete(sid),
      accepted: false,
      doubt: false,
      failed: false,
      checking: false
    }
    turns.set(sid, turn)
    /** No salió: el reposo del turno cortado sigue pendiente para el próximo envío. */
    const dropTurn = (): void => {
      if (turns.get(sid) !== turn) return
      turns.delete(sid)
      if (turn.waiting) interrupted.add(sid)
    }
    set((s) => ({ runState: { ...s.runState, [sid]: 'busy' } }))
    const fileParts = [...new Set(files)].flatMap((rel) => {
      const start = trimmed.indexOf(`@${rel}`)
      return start < 0 ? [] : [codeMentionPart(dir, rel, start)]
    })
    // Desde el celular solo salen adjuntos `data:` (nunca `file://`: el motor los leería del disco del Mac sin pasar por permisos).
    const fileAttachments = attachments.filter((a): a is FileAttachment => a.kind !== 'element')
    const attachParts = (isRemoteSurface() ? phoneSafeAttachments(fileAttachments) : fileAttachments).map(codeAttachmentPart)
    // Elementos del navegador: un texto sintético (con metadata) y, si la casilla está marcada, la captura `data:`. El
    // celular no puede elegir elementos, pero sí reintentar uno: su política solo admite `{type,text}`, así que allí el
    // bloque sale sin `synthetic`/`metadata` (la burbuja lo reconoce igualmente por su marcador).
    const remote = isRemoteSurface()
    // Memoria aprobada al día (de usuario y de este proyecto): se relee justo antes de enviar, así lo que se aprobó hace un
    // momento ya vale en este mensaje. Nunca desde el celular (ver el comentario de `system` más abajo).
    const memory = !remote && hasTasksBridge() ? await readCodeLearnedMemory(dir) : useCodeLearnedMemory.getState()
    if (!stillThere(target)) return (dropTurn(), gone(target, true))
    if (sendModel.freeOnly) {
      try {
        await verifyFreeRequest(client, dir, sendModel)
      } catch (err) {
        dropTurn()
        setError(sid, errorMessage(err))
        set((s) => ({ runState: { ...s.runState, [sid]: 'idle' } }))
        return false
      }
      if (!stillThere(target)) return (dropTurn(), gone(target, true))
    }
    if (faseCompactacion(sid)) return (dropTurn(), false)
    const elementParts = [
      ...elementPartsOf(attachments.filter(isElementAttachment)),
      ...keptElementTexts.map((text) => ({ type: 'text' as const, text, synthetic: true as const, metadata: ELEMENT_METADATA }))
    ].map((p) => (remote && p.type === 'text' ? { type: 'text' as const, text: p.text } : p))
    const chosenVariant = keepVariant ? sendVariant : null
    const effort = videoEffort(trimmed, chosenVariant, catalogModel(sendModel))
    try {
      useRejectionNotices.getState().clearConversation({ mode: 'code', directory: dir, sessionID: sid })
      latenciaEnvio('code', sid, sendModel, effort, { client, directory: dir })
      const envio = client.session.promptAsync({
        sessionID: sid,
        directory: dir,
        agent,
        model: { providerID: sendModel.providerID, modelID: sendModel.modelID },
        // El esfuerzo es del modelo elegido, nunca de un sustituto por disponibilidad o por rol.
        variant: effort,
        // Memoria aprendida (decisión del dueño, 2026-10-07): nunca desde el celular. `PROMPT_KEYS` en
        // `remote/policy.ts` no incluye `system`, así que un `system` armado en el celular (con memoria
        // que ese mismo celular pudo manipular en su copia local de los ajustes) sería una forma de colar
        // instrucciones con el peso de "sistema" sin pasar por la aprobación del dueño en el Mac/PC.
        system: remote
          ? undefined
          : withVideoPrompt(
              buildCodeSystemPrompt({
                learningEnabled: useSettings.getState().settings.learningEnabled,
                instructions: useSettings.getState().settings.userInstructions,
                learnedUser: memory.learnedUser,
                learnedProject: memory.learnedProject,
                projectName: dir.split(/[\\/]/).filter(Boolean).pop() ?? null
              }),
              trimmed,
              agent === 'build' ? 'code' : undefined
            ),
        // H1: un adjunto sin texto es un mensaje válido (solo partes `file`); no se manda un bloque de texto vacío.
        parts: freeRequestParts(
          sendModel,
          [...(trimmed ? [{ type: 'text' as const, text: trimmed }] : []), ...fileParts, ...elementParts, ...attachParts, ...keptSubtasks],
          !!effort && !chosenVariant && !remote
        )
      })
      sdkData(await latenciaAdmision(sid, envio))
      turn.accepted = true
      if (turn.waiting && turn.doubt) void checkTurn(sid, turn)
      if (trimmed) {
        markFirstStepDone('message')
        markFirstStepDone('model')
      }
      return true
    } catch (err) {
      dropTurn()
      // La conversación pudo cerrarse mientras el motor contestaba: no se le recrea estado.
      if (target.registered && !known(sid)) return false
      setError(sid, errorMessage(err))
      set((s) => ({ runState: { ...s.runState, [sid]: 'idle' } }))
      return false
    }
  }

  /** Marca `sessionID` como no leída, salvo que sea la activa y la ventana tenga el foco. */
  const markUnread = (sessionID: string): void => {
    const s = get()
    if (s.activeSessionID === sessionID && windowIsFocused()) return
    if (s.unread[sessionID]) return
    set((st) => ({ unread: { ...st.unread, [sessionID]: true } }))
  }

  /** Notificación nativa para `sessionID` (salvo que sea la activa y la ventana tenga el foco). */
  const notifyCode = (sessionID: string, title: string, subTitle?: string): void => {
    const s = get()
    const root = rootSessionID(s.sessions, sessionID)
    // La petición de un subagente se ve en la conversación de su raíz: si esa está abierta y con foco, no se avisa.
    if (s.activeSessionID === root && windowIsFocused()) return
    const directory = sessionDirectory(s, root) ?? undefined
    // Una hija avisa con el título de la conversación (raíz) y dice que es un ayudante; el aviso abre la raíz.
    const isSub = root !== sessionID
    const body = s.sessions[isSub ? root : sessionID]?.title || t('code.store.sessionTitle')
    sendNotification(isSub && subTitle ? subTitle : title, body, { mode: 'code', id: root, directory })
  }

  // El idle que produce abort no debe sacar otro mensaje mientras se interrumpe la espera.
  const restarting = new Map<string, number>()
  const restartingQueue = {
    has: (sid: string): boolean => restarting.has(sid),
    add: (sid: string): void => void restarting.set(sid, (restarting.get(sid) ?? 0) + 1),
    delete: (sid: string): void => {
      const left = (restarting.get(sid) ?? 0) - 1
      if (left > 0) restarting.set(sid, left)
      else restarting.delete(sid)
    }
  }

  /** Último envío que se adelanta a la cola («Enviar ahora», editar y reintentar), por conversación. */
  const jumps = new Map<string, Promise<boolean>>()
  /** Conversaciones cuyo turno se cortó y aún no tiene relevo aceptado. */
  const unreplaced = new Set<string>()
  /**
   * Un envío que se adelanta a la cola: mientras corta el turno y se acepta no sale ningún otro. Los que se piden seguidos van uno tras
   * otro; `joined` dice que el anterior se aceptó mientras este esperaba, así que ya no queda nada viejo que cortar. `send` devuelve si
   * salió, y llama a `cut` si corta un turno; la cola sigue tras el turno nuevo, o ya mismo si ese turno no llegó a existir o ya acabó.
   */
  const jumpQueue = async (sid: string, send: (joined: boolean, cut: () => void) => Promise<boolean>): Promise<boolean> => {
    const previous = jumps.get(sid)
    restartingQueue.add(sid)
    const job = (async () => send(previous ? await previous.catch(() => false) : false, () => void unreplaced.add(sid)))()
    jumps.set(sid, job)
    let ok = false
    try {
      ok = await job
      return ok
    } finally {
      restartingQueue.delete(sid)
      if (jumps.get(sid) === job) jumps.delete(sid)
      if (ok) {
        unreplaced.delete(sid)
        // El turno nuevo pudo empezar y acabar antes de que se confirmara el envío.
        if (known(sid) && get().runState[sid] === 'idle') void maybeAutoSend(sid)
      } else if (unreplaced.has(sid)) void resumeAfterReject(sid)
    }
  }

  /** Se cortó un turno y el envío que lo relevaba no salió: la cola sigue, si el motor de verdad quedó en reposo. */
  const resumeAfterReject = async (sid: string): Promise<void> => {
    const client = getClient()
    const dir = linkedDir(sid)
    if (!client || !dir) return
    const status = await client.session.status({ directory: dir }).catch(() => null)
    if (getClient() !== client || !known(sid) || restartingQueue.has(sid) || get().runState[sid] !== 'idle') return
    unreplaced.delete(sid)
    const run = status?.data?.[sid]?.type
    // El corte no llegó a parar el turno: su reposo hará seguir la cola.
    if (run && run !== 'idle') return set((s) => ({ runState: { ...s.runState, [sid]: run } }))
    const reason = get().errors[sid]
    await maybeAutoSend(sid)
    // Que siga la cola no esconde por qué no salió el otro.
    if (reason && known(sid) && !get().errors[sid]) setError(sid, reason)
  }

  /** Envía un solo pendiente; el resto conserva su orden hasta que termine ese turno. */
  const maybeAutoSend = (sessionID: string, from?: SendTarget): Promise<void> => {
    const s = get()
    const q = s.queue[sessionID]
    if (faseCompactacion(sessionID) || (!from && restartingQueue.has(sessionID))) return Promise.resolve()
    // Lo que quedó sin enviar espera a la persona: no sale solo ni frena a los demás.
    const at = q?.findIndex((m) => !m.held) ?? -1
    if (!q || at < 0) return Promise.resolve()
    // Si la cola se vacía en segundo plano, no adopta el agente ni el modelo de la conversación visible.
    const target = from ?? captureSend(sessionID)
    if (!target) return Promise.resolve()
    const next = q[at]
    set((st) => ({ queue: { ...st.queue, [sessionID]: q.filter((m) => m !== next) } }))
    const restore = (): void => {
      // Su proyecto se cerró mientras salía: espera aparte, como el resto de esa cola.
      if (!known(sessionID)) return get().holdUnsent(sessionID, target.dir, next)
      const list = get().queue[sessionID] ?? []
      set((st) => ({ queue: { ...st.queue, [sessionID]: [...list.slice(0, at), next, ...list.slice(at)] } }))
    }
    return doSend(target, next.text, next.files, next.attachments).then(
      (ok) => {
        if (!ok) restore()
      },
      (err: unknown) => {
        setError(sessionID, errorMessage(err))
        restore()
      }
    )
  }

  /** Retry es una espera, no trabajo: interrumpirla permite usar ya el modelo del selector. */
  const resumeRetryQueue = async (sessionID: string): Promise<void> => {
    const s = get()
    if (faseCompactacion(sessionID) || restartingQueue.has(sessionID) || !s.queue[sessionID]?.some((m) => !m.held)) return
    const target = captureSend(sessionID)
    if (!target) return
    restartingQueue.add(sessionID)
    try {
      interrupted.add(sessionID)
      sdkData(await target.client.session.abort({ sessionID, directory: target.dir, ...AUTOMATIC_ABORT }))
      if (stillThere(target)) await maybeAutoSend(sessionID, target)
    } catch (err) {
      // No sacar nada de la cola si no se pudo interrumpir la espera.
      setError(sessionID, errorMessage(err))
      return
    } finally {
      restartingQueue.delete(sessionID)
    }
  }

  /** El del siguiente envío de esa conversación, con su límite. Si no está disponible se manda el elegido y el motor lo explica. */
  const modelToCompact = (sid: string): ModelRef => {
    const s = get()
    const active = sid === s.activeSessionID
    const { choice, effective } = codeSendModel(s, sid, active ? s.agent : sessionAgent(s, sid), active ? s.model : null)
    return effective ?? choice.model
  }

  // Solo un envío explícito puede reanudar. El idle del resumen no debe sacar otro mensaje en paralelo.
  const sendAfterCompaction = async (sid: string, text: string, files: string[], attachments: Attachment[]): Promise<boolean> => {
    const trimmed = text.trim()
    if ((!trimmed && !attachments.length) || restartingQueue.has(sid)) return false
    const target = captureSend(sid)
    if (!target) return false
    restartingQueue.add(sid)
    try {
      if (!(await prepararEnvioCompactado(sid))) return false
      const now = get()
      if (now.activeSessionID !== sid || !stillThere(target)) return false
      if (faseCompactacion(sid)) return false
      // La confirmación HTTP de fin puede adelantarse a los dos idle por SSE.
      // El próximo busy confirmado por el motor abre el turno nuevo.
      idleSeen.set(sid, { kind: 'compact', at: Date.now() })
      if (now.queue[sid]?.some((m) => !m.held)) {
        if (!now.enqueue(sid, trimmed, files, attachments)) return false
        await maybeAutoSend(sid, target)
        return true
      }
      return await doSend(target, trimmed, files, attachments)
    } finally {
      restartingQueue.delete(sid)
    }
  }

  const initialProjects = parseOpenProjects(lsGet(LS_PROJECTS), lsGet(LS_PROJECT), MAX_OPEN_PROJECTS)
  if (initialProjects.focus) touchFocus(initialProjects.focus)

  return {
    // El foco restaurado NO se publica como `directory` hasta verificar su confianza (ver `restoredFocus`).
    directory: null,
    restoredFocus: initialProjects.focus,
    openDirectories: initialProjects.open,
    projectPickerOpen: false,
    sessions: {},
    sessionProject: {},
    activeSessionID: null,
    messages: {},
    runState: {},
    errors: {},
    permissions: {},
    permissionRejectedAt: 0,
    reviewNotes: {},
    questions: {},
    plans: {},
    elicitations: {},
    elicitationNotices: {},
    turnsBySession: {},
    rewindSupport: {},
    rewindDialog: null,
    rewindNotices: {},
    rewoundFiles: {},
    todos: {},
    model: null,
    sessionModels: {},
    modelChanges: {},
    roleModels: {},
    roleNotices: {},
    variant: null,
    panel: initialPanel(),
    fsVersion: 0,
    loadingSessionsByDir: {},
    loadingMessages: {},
    globalError: null,
    ...readPermissionState(),
    queue: {},
    unread: {},
    moreSessionsByDir: {},
    pinned: lsGetJSON<Record<string, string[]>>(LS_PINNED, {}),
    trustedFolders: lsGetJSON<string[]>(LS_TRUSTED, []),
    trustedScans: readTrustedScans(lsGetJSON<unknown>(LS_TRUSTED_SCANS, {})),
    // Antes de leer el registro: su ausencia es la que marca la primera ejecución.
    reviewedSince: initReviewedSince(),
    reviewed: parseReviewed(lsGetJSON<unknown>(LS_REVIEWED, {})),

    openProject: async (directory, opts) => {
      // Al volver de Ajustes se verifica y recarga la misma carpeta. El borrador (null) también conserva el agente.
      const before = get()
      const previousSession = !before.directory || sameDir(before.directory, directory) ? before.activeSessionID : undefined
      // Celular: un solo proyecto a la vez, reemplaza (como siempre). Escritorio: agrega y da el foco.
      if (isRemoteSurface()) {
        touchFocus(directory)
        writeOpenProjects([directory], directory)
        set({
          directory,
          restoredFocus: null,
          openDirectories: [directory],
          activeSessionID: null,
          globalError: null,
          projectPickerOpen: false
        })
      } else {
        const s = get()
        const plan = planOpen(openDirs(s), directory, MAX_OPEN_PROJECTS, projectIsLive, focusRank)
        if (plan.refused) {
          set({ globalError: t('code.store.tooManyProjects', { max: MAX_OPEN_PROJECTS }) })
          return
        }
        if (plan.evict) get().closeOneProject(plan.evict)
        touchFocus(directory)
        writeOpenProjects(plan.open, directory)
        set({
          directory,
          restoredFocus: null,
          openDirectories: plan.open,
          activeSessionID: null,
          globalError: null,
          projectPickerOpen: false
        })
      }
      void window.api.invoke('settings:addRecentFolder', { path: directory }).catch(() => undefined)
      await get().loadSessions(directory)
      // Una elección posterior de carpeta o sesión tiene prioridad sobre esta carga.
      const current = get()
      if (!current.directory || !sameDir(current.directory, directory) || current.activeSessionID !== null) return
      // Chat nuevo pedido por la persona: se queda sin sesión activa (el compositor listo; la sesión se crea al enviar el primer mensaje).
      if (opts?.fresh) {
        await get().selectSession(null)
        return
      }
      await resumeProjectSession(directory, previousSession)
    },

    closeProject: () => {
      // Solo lo usa el celular. En escritorio nadie la llama: ver `closeOneProject`.
      writeOpenProjects([], null)
      set({ directory: null, restoredFocus: null, openDirectories: [], activeSessionID: null })
    },

    closeOneProject: (directory) => {
      const s = get()
      if (!isOpenDir(s, directory)) return
      deltaQueue.flush()
      const ids = projectSessionIDs(s, directory)
      const openDirectories = openDirs(s).filter((d) => !sameDir(d, directory))
      focusAt.delete(directory)
      codeSessionLimits.delete(directory)
      const wasFocused = sameDir(s.directory ?? '', directory)
      // El foco no pasa a una carpeta de confianza que aún espera su verificación (su re-pregunta): con el foco el compositor ya hablaría con el motor.
      const candidates = openDirs(s).filter((d) => sameDir(d, directory) || !isVerifying(d))
      const next = wasFocused ? nextFocusAfterClose(candidates, directory, focusRank) : (s.directory ?? null)
      // Si se cierra el proyecto con foco, el foco pasa al siguiente EN LA MISMA actualización: si no, `openDirs` seguiría
      // contando la carpeta cerrada (por ser `directory`) y `focusProject` la volvía a guardar en la lista (reaparecía al reiniciar).
      for (const id of ids) released.set(id, 'cerrada')
      // Lo que estaba en cola ya no puede salir solo, pero lo escribió la persona: la espera al reabrir el proyecto.
      const waiting = Object.fromEntries(
        Object.entries(s.queue)
          .filter(([id, list]) => ids.has(id) && list.length)
          .map(([id, list]) => [id, list.map((m) => ({ ...m, held: true as const, dir: s.sessionProject[id] ?? directory }))])
      )
      set((st) => ({
        ...purgeManyPatch(st, ids),
        queue: { ...purgeManyPatch(st, ids).queue, ...waiting },
        openDirectories,
        ...(st.restoredFocus && sameDir(st.restoredFocus, directory) ? { restoredFocus: null } : {}),
        ...(wasFocused ? { directory: next ?? null, activeSessionID: null } : {})
      }))
      purgeManySideState(ids)
      writeOpenProjects(openDirectories, next)
      if (wasFocused && next) {
        touchFocus(next)
        void resumeProjectSession(next)
      }
    },

    focusProject: async (directory) => {
      const s = get()
      if (!isOpenDir(s, directory) || sameDir(s.directory ?? '', directory)) return
      // Una carpeta sin confianza (p. ej. a la que se le canceló la re-pregunta) no recibe el foco sin preguntar: pasa por el diálogo.
      if (!s.isTrusted(directory)) {
        void (await import('./trust')).openProjectTrusted(directory)
        return
      }
      // Carpeta de confianza que no pasó por `openProjectTrusted` en esta ejecución: se escanea (y, si trae algo nuevo, se repregunta) ANTES de darle el foco.
      if (!(await (await import('./trust')).verifyTrustedFolder(directory))) return
      // Tras esperar (puede haber un diálogo en medio) el estado cambió: se vuelve a leer y se comprueba que la carpeta sigue abierta.
      const s2 = get()
      if (!isOpenDir(s2, directory) || sameDir(s2.directory ?? '', directory)) return
      touchFocus(directory)
      writeOpenProjects(openDirs(s2), directory)
      set({ directory, activeSessionID: null, projectPickerOpen: false })
      await resumeProjectSession(directory)
    },

    restoreOpenProjects: async () => {
      const s = get()
      // Los proyectos que el usuario ya tenía abiertos NO se quitan de la barra aunque aún no consten como de confianza (antes
      // desaparecían sin avisar al reiniciar): quedan visibles y piden confirmar al entrar. Solo se cargan sus sesiones (lo que
      // inicia el motor en esa carpeta) si son de confianza.
      const all = openDirs(s)
      // La carpeta con foco restaurada al arrancar (`restoredFocus`) la verifica `restoreFocusedProject`, no este bucle.
      const others = all.filter(
        (d) => !sameDir(d, s.directory ?? '') && !(s.restoredFocus && sameDir(d, s.restoredFocus)) && s.isTrusted(d)
      )
      for (const d of others) setVerifying(d, true) // hasta que cada una se verifique, nada les pasa el foco
      // Antes de que el motor cargue cada carpeta se escanea (una a una: si trae algo nuevo, se repregunta); si no se acepta, no se carga.
      const { verifyTrustedFolder } = await import('./trust')
      const ok: string[] = []
      for (const d of others) {
        // Mientras el bucle espera, la persona pudo rechazar o cerrar esta carpeta desde otra vía: no se verifica ni se carga.
        if (!get().isTrusted(d) || !isOpenDir(get(), d)) {
          setVerifying(d, false)
          continue
        }
        if (await verifyTrustedFolder(d)) ok.push(d)
      }
      await Promise.all(ok.filter((d) => get().isTrusted(d) && isOpenDir(get(), d)).map((d) => get().loadSessions(d)))
    },

    declineFocusedProject: (directory) => {
      const s = get()
      if (!s.directory || !sameDir(s.directory, directory) || s.isTrusted(directory)) return
      get().closeOneProject(directory)
      const after = get()
      // `closeOneProject` pasa el foco a otro abierto: si tampoco es de confianza, no se le da el foco sin preguntar.
      if (after.directory && (!after.isTrusted(after.directory) || isVerifying(after.directory))) {
        writeOpenProjects(openDirs(after), null)
        set({ directory: null, activeSessionID: null })
      }
    },

    showProjectPicker: () => set({ projectPickerOpen: true }),
    hideProjectPicker: () => set({ projectPickerOpen: false }),

    loadSessions: async (dirArg) => {
      const client = getClient()
      const dir = dirArg ?? get().directory
      if (!client || !dir) return
      for (const [id, list] of Object.entries(takeHeld(dir)))
        set((s) => ({ queue: { ...s.queue, [id]: [...list, ...(s.queue[id] ?? [])] } }))
      set((s) => ({ loadingSessionsByDir: { ...s.loadingSessionsByDir, [dir]: true } }))
      try {
        const limit = codeSessionLimits.get(dir) ?? SESSIONS_PAGE
        const list = sdkData(await client.session.list({ directory: dir, roots: true, limit }))
        set((s) => ({ moreSessionsByDir: { ...s.moreSessionsByDir, [dir]: sessionsMayHaveMore(list.length, limit) } }))
        set((s) => mergeProjectSessions(s, dir, list))
        await loadPending(dir)
      } catch (err) {
        set({ globalError: errorMessage(err) })
      } finally {
        set((s) => ({ loadingSessionsByDir: { ...s.loadingSessionsByDir, [dir]: false } }))
      }
    },

    loadMoreSessions: async (all = false, dirArg) => {
      const dir = dirArg ?? get().directory
      if (!dir) return
      codeSessionLimits.set(dir, nextSessionsLimit(codeSessionLimits.get(dir) ?? SESSIONS_PAGE, all))
      await get().loadSessions(dir)
    },

    newSession: async () => {
      const dir = get().directory
      if (!dir) return null
      return get().newSessionAt(dir)
    },

    newSessionAt: async (dir, title) => {
      const before = get().activeSessionID
      const mode = get().lastPermissionMode
      const draftModel =
        !get().activeSessionID && get().model ? { model: get().model!, variant: get().variant, requested: false } : undefined
      const agent = get().activeSessionID ? 'build' : get().agent
      try {
        const client = requireClient()
        {
          const rf = refreshGlobalConfigRules()
          if (rf) await rf
        }
        const sess = sdkData(
          await client.session.create({
            directory: dir,
            title,
            permission: rulesetForState(mode, agent, linkedOf(dir), projectAskOf(dir, agent)),
            ...PERMISSION_REPLACE_BODY
          })
        )
        noteRulesReplaced(sess.id)
        const sessionPermissionModes = { ...get().sessionPermissionModes, [sess.id]: mode }
        lsSetJSON(LS_SESSION_MODES, sessionPermissionModes)
        set((s) => ({
          sessionPermissionModes,
          ...(draftModel ? { sessionModels: { ...s.sessionModels, [sess.id]: draftModel } } : {}),
          // El modelo del paso elegido en el borrador es de esta conversación, no de las siguientes.
          ...(!before && s.roleModels[''] ? { roleModels: { ...withoutKey(s.roleModels, ''), [sess.id]: s.roleModels[''] } } : {}),
          sessions: { ...s.sessions, [sess.id]: sess },
          sessionProject: { ...s.sessionProject, [sess.id]: dir },
          messages: { ...s.messages, [sess.id]: s.messages[sess.id] ?? [] }
        }))
        // Si la persona abrió otra conversación mientras se creaba, no se la quita de delante.
        if (dir === get().directory && get().activeSessionID === before) {
          const loading = get().selectSession(sess.id)
          if (get().activeSessionID === sess.id) set({ agent })
          await loading
        }
        return sess.id
      } catch (err) {
        set({ globalError: errorMessage(err) })
        return null
      }
    },

    selectSession: async (sessionID, opts) => {
      const mode = sessionID ? sessionMode(get(), sessionID) : get().lastPermissionMode
      const sessionPermissionModes = sessionID ? { ...get().sessionPermissionModes, [sessionID]: mode } : get().sessionPermissionModes
      lsSetJSON(LS_SESSION_MODES, sessionPermissionModes)
      const before = get()
      const sessionModels = { ...before.sessionModels }
      if (before.activeSessionID && before.model) {
        const id = before.activeSessionID
        // «Solo gratis» puesto en Ajustes valía ya aquí: no se pierde si después cambia el modelo del modo.
        const model = conversationModel(before.model, resolveModelForMode('code'))
        sessionModels[id] = {
          model,
          variant: before.variant,
          requested: sessionModels[id]?.requested ?? false,
          unusedSince: model.freeOnly && !before.model.freeOnly ? lastUserID(before.messages[id]) : sessionModels[id]?.unusedSince
        }
      }
      const selection = sessionID ? sessionModels[sessionID] : undefined
      set({
        activeSessionID: sessionID,
        permissionMode: mode,
        sessionPermissionModes,
        sessionModels,
        model: selection?.model ?? null,
        variant: selection?.variant ?? null,
        agent: opts?.keepAgent ? before.agent : sessionID ? sessionAgent(before, sessionID) : 'build'
      })
      const dir = get().directory
      if (dir) lsSet(LS_SESSION + dir, sessionID)
      if (!sessionID) return
      // Reabrir fija la sesión (activa + acceso) ANTES de cargar: no se desaloja a mitad de la recarga.
      get().touchSession(sessionID)
      get().markRead(sessionID)
      await loadMessages(sessionID, true)
    },

    deleteSession: async (sessionID) => {
      const dir = sessionDirectory(get(), sessionID)
      try {
        const client = requireClient()
        sdkData(await client.session.delete({ sessionID, directory: dir ?? undefined }))
      } catch (err) {
        set({ globalError: errorMessage(err) })
        return
      }
      deltaQueue.flush()
      released.set(sessionID, 'borrada')
      set((s) => purgePatch(s, sessionID))
      purgeSessionSideState(sessionID)
    },

    submit: async (text, files = [], attachments = [], from = get().activeSessionID) => {
      const sid = from
      if (sid && faseCompactacion(sid)) return sendAfterCompaction(sid, text, files, attachments)
      if (
        sid &&
        (restartingQueue.has(sid) ||
          get().runState[sid] === 'busy' ||
          get().runState[sid] === 'retry' ||
          get().queue[sid]?.some((m) => !m.held))
      ) {
        const accepted = get().enqueue(sid, text, files, attachments)
        if (accepted && get().runState[sid] === 'idle') void maybeAutoSend(sid)
        return accepted
      }
      return get().send(text, files, attachments, sid)
    },

    send: async (text, files = [], attachments = [], from = get().activeSessionID) => {
      const trimmed = text.trim()
      if (!trimmed && attachments.length === 0) return false
      if (from && faseCompactacion(from)) return sendAfterCompaction(from, trimmed, files, attachments)
      const target = await sendTargetOf(from)
      return !!target && doSend(target, trimmed, files, attachments)
    },

    runCommand: async (name, args, config, from = get().activeSessionID) => {
      const target = await sendTargetOf(from)
      if (!target || faseCompactacion(target.sid)) return false
      const { client, dir, sid, variant } = target
      const agent = config?.agent === 'plan' ? 'plan' : target.agent
      const {
        effective: model,
        error,
        keepVariant
      } = agent === target.agent ? target.choice : codeSendModel(get(), sid, agent, target.model)
      if (!model) {
        setError(sid, error)
        return false
      }
      const modelID = `${model.providerID}/${model.modelID}`
      // Un comando con agente propio puede elegir otro modelo dentro del motor.
      const inheritsModel = config && !config.agent && (!config.model || config.model === modelID)
      if (model.freeOnly && !inheritsModel) {
        setError(sid, t('errors.freePrice'))
        return false
      }
      setError(sid, null)
      // Igual que `doSend`: el comando `/…` también puede usar herramientas de los conectores de la carpeta, así que la sesión debe llevar ya
      // las reglas del modo y las `ask` de proyecto. Aquí, si no se pueden igualar, NO se ejecuta (falla cerrado en todos los modos).
      {
        const rf = refreshGlobalConfigRules()
        if (rf) await rf
      }
      if (!stillThere(target)) return gone(target)
      const wantRules = rulesetForState(sessionMode(get(), sid), agent, linkedOf(dir), projectAskOf(dir, agent))
      if (!sessionRulesUpToDate(sid, get().sessions[sid]?.permission, wantRules)) {
        try {
          const updated = sdkData(
            await client.session.update({ sessionID: sid, directory: dir, permission: wantRules, ...PERMISSION_REPLACE_BODY })
          )
          if (!stillThere(target)) return gone(target)
          noteRulesReplaced(sid)
          set((st) => ({ sessions: { ...st.sessions, [updated.id]: updated } }))
        } catch (err) {
          if (!stillThere(target)) return gone(target)
          setError(sid, errorMessage(err))
          return false
        }
      }
      set((s) => ({ runState: { ...s.runState, [sid]: 'busy' } }))
      try {
        if (model.freeOnly) await verifyFreeRequest(client, dir, model)
        if (!stillThere(target)) return gone(target, true)
        useRejectionNotices.getState().clearConversation({ mode: 'code', directory: dir, sessionID: sid })
        sdkData(
          await client.session.command({
            sessionID: sid,
            directory: dir,
            command: name,
            arguments: args,
            agent,
            model: modelID,
            ...(inheritsModel && keepVariant && variant ? { variant } : {}),
            ...(model.freeOnly ? FREE_ONLY_BODY : {})
          })
        )
        return true
      } catch (err) {
        if (target.registered && !known(sid)) return false
        setError(sid, errorMessage(err))
        set((s) => ({ runState: { ...s.runState, [sid]: 'idle' } }))
        return false
      }
    },

    abort: async (sessionID) => {
      try {
        const { client, dir, sid } = activeDir(sessionID ?? undefined)
        // Detener la conversación también detiene a sus ayudantes en segundo plano (el motor lo hace con la raíz; aquí se pide
        // explícitamente para no depender de ello y para cubrir hijas que sigan vivas tras abortar).
        const s = get()
        const kids = liveBackgroundChildIds({
          rootId: sid,
          sessions: s.sessions,
          status: s.runState,
          messages: s.messages,
          errors: s.errors,
          pending: [...Object.values(s.permissions), ...Object.values(s.questions), ...Object.values(s.elicitations)].map(
            (x) => x.sessionID
          )
        })
        const turn = turns.get(sid)
        interrupted.add(sid)
        sdkData(await client.session.abort({ sessionID: sid, directory: dir }))
        // Un turno cortado antes de confirmar su `busy` no tendrá respuesta que lo acredite: el motor acaba de cerrarlo.
        if (turn?.waiting && turn.accepted && turns.get(sid) === turn) turnEnded(sid)
        await Promise.allSettled(kids.map((id) => client.session.abort({ sessionID: id, directory: s.sessionProject[id] ?? dir })))
        // Detener con una tarjeta de permiso abierta: el motor sigue esperando esa respuesta y, si la persona la aprobaba después, la acción
        // se ejecutaba tras «Detenido». Se rechazan las pendientes de la conversación detenida y de sus ayudantes (la tarjeta se va).
        const stopped = new Set([sid, ...kids])
        await Promise.allSettled(
          Object.values(get().permissions)
            .filter((p) => stopped.has(p.sessionID))
            .map((p) => get().replyPermission(p, 'reject', true))
        )
        // Lo mismo con los formularios de conectores: el motor ya los cancela al abortar la llamada, pero aquí se piden explícitamente
        // (`cancel`) para no depender de él ni dejar una tarjeta a la que se podría contestar tras «Detenido».
        const mine = Object.values(get().elicitations)
          // Ayudantes en segundo plano vivos Y cualquier hija de la conversación (también las de primer plano).
          .filter((e) => stopped.has(e.sessionID) || rootSessionID(get().sessions, e.sessionID) === sid)
        // Solo se cancelan los que el motor aún tiene pendientes: los que cerró al abortar ya no existen y contestarlos daría 404.
        const conn = elicitationConn()
        const { pending, closed } = conn
          ? await splitStillPending(conn, mine, (e) => sessionDirectory(get(), e.sessionID) ?? undefined)
          : { pending: mine, closed: [] }
        if (closed.length) {
          set((s) => {
            const elicitations = { ...s.elicitations }
            for (const e of closed) delete elicitations[e.id]
            return { elicitations }
          })
        }
        await Promise.allSettled(pending.map((e) => get().replyElicitation(e, 'cancel')))
      } catch (err) {
        set({ globalError: errorMessage(err) })
      }
    },

    revertLast: async () => {
      try {
        const { client, dir, sid } = activeDir()
        const sess = get().sessions[sid]
        const boundary = sess?.revert?.messageID
        const users = (get().messages[sid] ?? []).filter((m) => isRequest(m) && (!boundary || m.info.id < boundary))
        const target = users[users.length - 1]
        if (!target) throw new Error(t('code.store.nothingToRevert'))
        const updated = sdkData(await client.session.revert({ sessionID: sid, directory: dir, messageID: target.info.id }))
        set((s) => ({ sessions: { ...s.sessions, [updated.id]: updated }, fsVersion: s.fsVersion + 1 }))
      } catch (err) {
        set({ globalError: errorMessage(err) })
      }
    },

    revertTo: async (messageID) => {
      try {
        const { client, dir, sid } = activeDir()
        const updated = sdkData(await client.session.revert({ sessionID: sid, directory: dir, messageID }))
        set((s) => ({ sessions: { ...s.sessions, [updated.id]: updated }, fsVersion: s.fsVersion + 1 }))
      } catch (err) {
        set({ globalError: errorMessage(err) })
      }
    },

    editAndRetry: async (messageID, text, sessionID) => {
      try {
        const { client, dir, sid } = activeDir(sessionID)
        const target = captureSend(sid)
        if (!target || faseCompactacion(sid)) return false
        const entry = (get().messages[sid] ?? []).find((m) => m.info.id === messageID && m.info.role === 'user')
        if (!entry) return false
        const trimmed = text.trim()
        // Los adjuntos (imágenes pegadas y archivos por ruta) vuelven como partes `file` tal cual estaban.
        const attachments: Attachment[] = entry.parts
          .filter((p): p is FilePart => p.type === 'file')
          .map((p) => ({ id: p.id, name: p.filename ?? p.url, mime: p.mime, url: p.url }))
        const elementTexts = elementTextsOf(entry.parts)
        const subtasks = entry.parts
          .filter((p): p is SubtaskPart => p.type === 'subtask')
          .map(({ prompt, description, agent, command, model }): SubtaskPartInput => {
            // Con el modelo de la conversación, el reintento usa el de ahora: la persona pudo cambiarlo por el fallo.
            const own = model && entry.info.role === 'user' && !sameModel(model, entry.info.model)
            return { type: 'subtask', prompt, description, agent, command, ...(own ? { model } : {}) }
          })
        if (!trimmed && attachments.length === 0 && elementTexts.length === 0 && subtasks.length === 0) return false
        return await jumpQueue(sid, async (_joined, cut) => {
          if (get().runState[sid] && get().runState[sid] !== 'idle') {
            cut()
            interrupted.add(sid)
            await client.session.abort({ sessionID: sid, directory: dir }).catch(() => null)
            const until = Date.now() + 5000
            while (Date.now() < until) {
              const st = await client.session.status({ directory: dir }).catch(() => null)
              const ty = st?.data?.[sid]?.type
              if (!ty || ty === 'idle') break
              await new Promise((r) => setTimeout(r, 200))
            }
            set((st) => ({ runState: { ...st.runState, [sid]: 'idle' } }))
          }
          if (!stillThere(target)) return gone(target)
          const before = lastRequest(sid)
          const reverted = sdkData(await client.session.revert({ sessionID: sid, directory: dir, messageID }))
          set((st) => ({
            sessions: { ...st.sessions, [reverted.id]: reverted },
            // Lo posterior se descarta ya en pantalla (el motor lo borra al aceptar el nuevo prompt).
            messages: { ...st.messages, [sid]: (st.messages[sid] ?? []).filter((m) => m.info.id < messageID) },
            fsVersion: st.fsVersion + 1
          }))
          // Los bloques de elemento (texto sintético) también vuelven, o el modelo perdería el contexto de la página.
          const ok = await doSend({ ...target, before }, trimmed, [], attachments, elementTexts, subtasks)
          if (ok) {
            // El motor consolidó el revert al aceptar el prompt: se quita la marca para no ocultar el mensaje nuevo.
            set((st) => {
              const cur = st.sessions[sid]
              return cur?.revert ? { sessions: { ...st.sessions, [sid]: { ...cur, revert: undefined } } } : {}
            })
          } else {
            // No se pudo enviar: se deshace el `revert` y se recarga para no dejar la sesión recortada.
            // Con la conexión de ahora: si el motor se reinició a mitad, el `revert` sigue guardado y hay que quitarlo igual.
            const un = await (getClient() ?? client).session.unrevert({ sessionID: sid, directory: dir }).catch(() => null)
            if (un?.data) set((st) => ({ sessions: { ...st.sessions, [un.data!.id]: un.data! } }))
            if (known(sid)) await loadMessages(sid)
          }
          return ok
        })
      } catch (err) {
        set({ globalError: errorMessage(err) })
        return false
      }
    },

    retryLast: async () => {
      const sid = get().activeSessionID
      if (!sid) return false
      const users = (get().messages[sid] ?? []).filter(isRequest)
      const target = users[users.length - 1]
      if (!target) return false
      const text = target.parts
        .filter((p): p is TextPart => p.type === 'text' && !p.synthetic)
        .map((p) => p.text)
        .join('\n')
      return get().editAndRetry(target.info.id, text, sid)
    },

    unrevert: async () => {
      try {
        const { client, dir, sid } = activeDir()
        // Tras un rebobinado nuevo se deshace con la ruta del motor (solo los archivos tocados); sin él, `unrevert` de siempre.
        if (get().rewindNotices[sid]?.puedeDeshacer && get().rewindSupport[sid]) {
          if ((await get().undoRewind()) !== 'fallback') return
        }
        const updated = sdkData(await client.session.unrevert({ sessionID: sid, directory: dir }))
        set((s) => ({
          sessions: { ...s.sessions, [updated.id]: updated },
          rewoundFiles: withoutKey(s.rewoundFiles, sid),
          fsVersion: s.fsVersion + 1
        }))
      } catch (err) {
        set({ globalError: errorMessage(err) })
      }
    },

    loadTurns: async (sessionID) => {
      const conn = elicitationConn()
      const dir = sessionDirectory(get(), sessionID) ?? undefined
      if (!conn || isRemoteSurface() || get().rewindSupport[sessionID] === false) return
      try {
        const r = await listTurns(conn, { sessionID, directory: dir })
        if (!r.available) {
          set((s) => ({ rewindSupport: { ...s.rewindSupport, [sessionID]: false } }))
          return
        }
        set((s) => {
          const merged = mergeTurns(s.turnsBySession[sessionID], r.turns)
          if (merged === s.turnsBySession[sessionID] && s.rewindSupport[sessionID] === true) return {}
          return { turnsBySession: { ...s.turnsBySession, [sessionID]: merged }, rewindSupport: { ...s.rewindSupport, [sessionID]: true } }
        })
      } catch {
        // Un fallo pasajero (red, 5xx) no cambia nada: se reintenta en el próximo cambio.
      }
    },

    loadTurnDiff: async (sessionID, messageID, file) => {
      const conn = elicitationConn()
      if (!conn) return { ok: false, kind: 'error', error: t('code.client.notConnected') }
      const dir = sessionDirectory(get(), sessionID) ?? undefined
      return fetchTurnDiff(conn, { sessionID, messageID, file, directory: dir })
    },

    openRewind: (messageID) => {
      const sid = get().activeSessionID
      if (!sid || isRemoteSurface() || get().rewindSupport[sid] !== true) return false
      set({ rewindDialog: { sessionID: sid, messageID } })
      return true
    },

    closeRewind: () => set({ rewindDialog: null }),

    rewindReview: async (sessionID, messageID) => {
      const conn = elicitationConn()
      if (!conn) return { ok: false, kind: 'error', error: t('code.client.notConnected') }
      const dir = sessionDirectory(get(), sessionID) ?? undefined
      return fetchRewindReview(conn, { sessionID, messageID, directory: dir })
    },

    rewindTo: async (sessionID, messageID, modo, overwrite) => {
      const conn = elicitationConn()
      if (!conn) return { ok: false, kind: 'error', error: t('code.client.notConnected') }
      const dir = sessionDirectory(get(), sessionID) ?? undefined
      const res = await postRewind(conn, { sessionID, messageID, modo, sobrescribir: overwrite, directory: dir })
      if (!res.ok) return res
      set((s) => {
        const files = res.result.modo === 'conversacion' ? [] : [...res.result.restaurados, ...res.result.borrados]
        const rewoundFiles = { ...s.rewoundFiles }
        if (files.length > 0) rewoundFiles[sessionID] = { fromMessageID: messageID, files }
        else delete rewoundFiles[sessionID]
        return {
          rewindNotices: { ...s.rewindNotices, [sessionID]: noticeFromResult(res.result) },
          rewoundFiles,
          fsVersion: s.fsVersion + 1
        }
      })
      // La sesión ahora puede traer `revert` (ocultar mensajes): se relee para no depender de que llegue el evento.
      const client = getClient()
      if (client && dir) {
        const fresh = await client.session.get({ sessionID, directory: dir }).catch(() => null)
        if (fresh?.data) set((s) => ({ sessions: { ...s.sessions, [fresh.data!.id]: fresh.data! } }))
      }
      void get().loadTurns(sessionID)
      return res
    },

    undoRewind: async () => {
      try {
        const { dir, sid } = activeDir()
        const conn = elicitationConn()
        if (!conn) throw new Error(t('code.client.notConnected'))
        const res = await postUndoRewind(conn, { sessionID: sid, directory: dir })
        if (!res.ok) {
          // «Nada que deshacer» (o motor sin la ruta): el aviso deja de ofrecer «Deshacer» y `unrevert` de siempre se encarga.
          if (res.kind === 'unavailable' || (res.kind === 'conflict' && res.motivo === 'nada-que-deshacer')) {
            set((s) => {
              const cur = s.rewindNotices[sid]
              return cur ? { rewindNotices: { ...s.rewindNotices, [sid]: { ...cur, puedeDeshacer: false } } } : {}
            })
            return 'fallback'
          }
          throw new Error(res.kind === 'error' ? res.error : res.message || t('code.rewind.undoFailed'))
        }
        set((s) => ({
          rewindNotices: { ...s.rewindNotices, [sid]: noticeFromUndo(res.result) },
          rewoundFiles: withoutKey(s.rewoundFiles, sid),
          fsVersion: s.fsVersion + 1
        }))
        const client = getClient()
        const fresh = client ? await client.session.get({ sessionID: sid, directory: dir }).catch(() => null) : null
        if (fresh?.data) set((s) => ({ sessions: { ...s.sessions, [fresh.data!.id]: fresh.data! } }))
        void get().loadTurns(sid)
        return 'undone'
      } catch (err) {
        set({ globalError: errorMessage(err) })
        return 'error'
      }
    },

    dismissRewindNotice: (sessionID) =>
      set((s) => {
        if (!(sessionID in s.rewindNotices)) return {}
        const rewindNotices = { ...s.rewindNotices }
        delete rewindNotices[sessionID]
        return { rewindNotices }
      }),

    clearRewoundFiles: (sessionID) =>
      set((s) => (sessionID in s.rewoundFiles ? { rewoundFiles: withoutKey(s.rewoundFiles, sessionID) } : {})),

    markRewindUnavailable: (sessionID) => set((s) => ({ rewindSupport: { ...s.rewindSupport, [sessionID]: false }, rewindDialog: null })),

    replyPermission: async (p, requested, quiet = false, extra = {}) => {
      if (resolvedPermissions.has(p.id) || replyingPermissions.has(p.id)) return
      replyingPermissions.add(p.id)
      try {
        const client = requireClient()
        const dir = sessionDirectory(get(), p.sessionID) ?? undefined
        // «Siempre» desde un subagente NO se concede: el motor lo guardaría para todo el proyecto y ampliaría lo que la persona
        // permitió a la conversación. Una hija solo recibe «una vez» o «rechazar» (la tarjeta tampoco ofrece «siempre»).
        const reply =
          requested === 'always' &&
          (isProtectedPermission(p.metadata) || isChildRequest(get().sessions, p.sessionID, get().activeSessionID))
            ? 'once'
            : requested
        const root = get().sessions[p.sessionID] ? rootSessionID(get().sessions, p.sessionID) : (get().activeSessionID ?? p.sessionID)
        const key = callKey(p)
        const part = p.tool
          ? get()
              .messages[p.sessionID]?.find((m) => m.info.id === p.tool!.messageID)
              ?.parts.find((part) => part.type === 'tool' && part.callID === p.tool!.callID)
          : undefined
        const input = part?.type === 'tool' ? part.state.input : undefined
        const command = p.metadata?.command
        const directories = p.metadata?.directories
        const workdir = (part?.type === 'tool' && part.tool === 'bgshell_start' ? input?.cwd : input?.workdir) ?? p.metadata?.workdir
        // Capturar el ámbito ANTES del await: una actualización en vuelo no lo amplía.
        const exterior =
          reply !== 'reject' &&
          p.permission === 'external_directory' &&
          !isProtectedPermission(p.metadata) &&
          key &&
          typeof command === 'string' &&
          (input?.command === undefined || input.command === command) &&
          Array.isArray(directories) &&
          directories.every((dir) => typeof dir === 'string')
            ? {
                command,
                workdir,
                awaitingInput: input?.command === undefined && workdir === undefined,
                directories: [...directories],
                project: get().sessionProject[p.sessionID]
              }
            : undefined
        // Contrato V29 §2: `reject` + `message` (la IA lo recibe y sigue) y `always` + `rules` (reglas por proyecto).
        // `rules` no está en el SDK fijado: viaja en el cuerpo con el prefijo `$body_` del cliente generado.
        const message = reply === 'reject' && extra.message?.trim() ? extra.message.trim() : undefined
        const rules = reply === 'always' && extra.rules?.length ? extra.rules : undefined
        const body = { ...(message ? { message } : {}), ...(rules ? { $body_rules: rules } : {}) }
        if (p.api === 'v2') {
          sdkData(await client.v2.session.permission.reply({ sessionID: p.sessionID, requestID: p.id, reply, ...body } as never))
        } else {
          const accepted = sdkData(await client.permission.reply({ requestID: p.id, reply, directory: dir, ...body } as never))
          if (accepted === false) throw new Error(t('ovl.req.respondFailed', { error: t('common.error.unknown') }))
        }
        // Una aprobación de la persona corta la racha de bloqueos seguidos del revisor automático.
        if (!extra.auto && reply !== 'reject') reviewTracker.personApproved(root)
        if (key && exterior) {
          if (externalApprovals.size >= 100) externalApprovals.delete(externalApprovals.keys().next().value!)
          externalApprovals.set(key, exterior)
        }
        permissionProjects.delete(p.id)
        resolvedPermissions.add(p.id)
        if (key && exterior) {
          // Motor viejo: solo reclasificar el comando de la llamada autorizada, nunca otros permisos ni un rechazo.
          for (const q of Object.values(get().permissions)) {
            if (callKey(q) !== key || q.permission !== 'bash' || q.metadata.command !== exterior.command) continue
            toPerson.delete(q.id)
            autoApprovePermission(q)
          }
        }
        set((s) => {
          const permissions = { ...s.permissions }
          delete permissions[p.id]
          const reviewNotes = p.id in s.reviewNotes ? { ...s.reviewNotes } : s.reviewNotes
          if (reviewNotes !== s.reviewNotes) delete reviewNotes[p.id]
          return reply === 'reject' && !extra.auto
            ? { permissions, reviewNotes, permissionRejectedAt: Date.now() }
            : { permissions, reviewNotes }
        })
        if (reply === 'reject' && !quiet && dir) {
          useRejectionNotices.getState().add({
            mode: 'code',
            directory: dir,
            sessionID: root,
            requestID: p.id,
            kind: 'permission',
            detail: rejectedPermissionDetail(p),
            hasComment: !!message
          })
        }
      } catch (err) {
        if (!resolvedPermissions.has(p.id)) {
          // Después de un fallo, dejar la decisión a la persona incluso si se repite el evento.
          remember(toPerson, p.id)
          set((s) => ({ permissions: { ...s.permissions, [p.id]: p }, globalError: errorMessage(err) }))
        }
      } finally {
        replyingPermissions.delete(p.id)
      }
    },

    replyQuestion: async (q, answers) => {
      try {
        const client = requireClient()
        const dir = sessionDirectory(get(), q.sessionID) ?? undefined
        sdkData(await client.question.reply({ requestID: q.id, answers, directory: dir }))
        set((s) => {
          const questions = { ...s.questions }
          delete questions[q.id]
          return { questions }
        })
      } catch (err) {
        set({ globalError: errorMessage(err) })
      }
    },

    decidePlan: async (plan, decision) => {
      const q = findPlanQuestion(plan, Object.values(get().questions))
      if (!q) return false
      await get().replyQuestion(q, planAnswers(decision))
      // Si la respuesta falló, la pregunta sigue pendiente (y el error ya se mostró): la tarjeta se queda para reintentar.
      if (q.id in get().questions) return false
      set((s) => {
        const plans = { ...s.plans }
        delete plans[plan.sessionID]
        return { plans }
      })
      return true
    },

    rejectQuestion: async (q) => {
      try {
        const client = requireClient()
        const dir = sessionDirectory(get(), q.sessionID) ?? undefined
        const root = get().sessions[q.sessionID] ? rootSessionID(get().sessions, q.sessionID) : (get().activeSessionID ?? q.sessionID)
        sdkData(await client.question.reject({ requestID: q.id, directory: dir }))
        set((s) => {
          const questions = { ...s.questions }
          delete questions[q.id]
          return { questions }
        })
        if (dir)
          useRejectionNotices.getState().add({
            mode: 'code',
            directory: dir,
            sessionID: root,
            requestID: q.id,
            kind: 'question',
            detail: q.questions.map((question) => question.question).join('\n')
          })
      } catch (err) {
        set({ globalError: errorMessage(err) })
      }
    },

    replyElicitation: async (e, action, content) => {
      const conn = elicitationConn()
      if (!conn) return { ok: false, error: t('code.client.notConnected') }
      const dir = sessionDirectory(get(), e.sessionID) ?? undefined
      const res = await replyElicitation(conn, e.id, action, content, dir)
      // Contestado, o ya no existe (caducó o se cerró en otro lado): la tarjeta se va. Con 400 u otro error queda abierta.
      if (res.ok || 'gone' in res) {
        set((s) => {
          if (!(e.id in s.elicitations)) return {}
          const elicitations = { ...s.elicitations }
          delete elicitations[e.id]
          return { elicitations }
        })
      }
      return res
    },

    dismissElicitationNotice: (id) =>
      set((s) => {
        if (!(id in s.elicitationNotices)) return {}
        const elicitationNotices = { ...s.elicitationNotices }
        delete elicitationNotices[id]
        return { elicitationNotices }
      }),

    setAgent: (agent) => {
      if (deferCodeChange(() => get().setAgent(agent), agent === get().agent)) return
      lsSet(LS_AGENT, agent)
      const { activeSessionID, sessionAgents } = get()
      if (!activeSessionID) return set({ agent })
      const next = { ...sessionAgents, [activeSessionID]: agent }
      lsSetJSON(LS_SESSION_AGENTS, next)
      set({ agent, sessionAgents: next })
    },

    setModel: (model, remember = true) => {
      // El compositor fija el modelo que muestra. Sin el historial aún es el del modo, no el de esta conversación (`modelKnown`).
      const open = get().activeSessionID
      if (!remember && open && modelPending(open) && unread.has(open)) return
      if (remember && deferCodeChange(() => get().setModel(model), false, true)) return
      setLocalModel(model, sameModel(get().model, model) ? get().variant : null, remember)
      if (remember) setModeModel('code', model)
    },
    setRoleModel: (role, model) => {
      if (deferCodeChange(() => get().setRoleModel(role, model))) return
      const key = get().activeSessionID ?? ''
      if (key && model) rolePicks.set(key, { selection: { model, variant: null }, since: lastUserID(get().messages[key]) })
      else rolePicks.delete(key)
      set((s) => ({ roleModels: { ...s.roleModels, [key]: withRoleModel(s.roleModels[key], role, model) } }))
    },
    dismissRoleNotice: (sessionID) =>
      set((s) => {
        if (!(sessionID in s.roleNotices)) return {}
        const roleNotices = { ...s.roleNotices }
        delete roleNotices[sessionID]
        return { roleNotices }
      }),
    setVariant: (variant) => {
      if (deferCodeChange(() => get().setVariant(variant), variant === get().variant)) return
      // El selector muestra el modelo efectivo incluso antes de la primera conversación.
      const wanted = conversationModel(get().model, resolveModelForMode('code'))
      setLocalModel(variant ? (currentAiGate(wanted).effective ?? wanted) : get().model, variant)
    },

    // -- Cola de mensajes --
    enqueue: (sessionID, text, files = [], attachments = []) => {
      const trimmed = text.trim()
      if (!trimmed && attachments.length === 0) return false
      const item: QueuedMessage = { id: `q${Date.now()}${Math.random().toString(36).slice(2, 6)}`, text: trimmed, files, attachments }
      set((s) => ({ queue: { ...s.queue, [sessionID]: [...(s.queue[sessionID] ?? []), item] } }))
      if (get().runState[sessionID] === 'retry') void resumeRetryQueue(sessionID)
      return true
    },
    dequeue: (sessionID, id) => {
      set((s) => ({ queue: { ...s.queue, [sessionID]: (s.queue[sessionID] ?? []).filter((m) => m.id !== id) } }))
    },
    moveQueued: (sessionID, id, dir) => {
      set((s) => {
        const list = s.queue[sessionID] ?? []
        const idx = list.findIndex((m) => m.id === id)
        const j = idx + dir
        if (idx < 0 || j < 0 || j >= list.length) return s
        const next = list.slice()
        ;[next[idx], next[j]] = [next[j], next[idx]]
        return { queue: { ...s.queue, [sessionID]: next } }
      })
    },
    sendNow: async (text, files = [], attachments = [], from = get().activeSessionID) => {
      const trimmed = text.trim()
      if (!trimmed && attachments.length === 0) return false
      if (from && faseCompactacion(from)) return sendAfterCompaction(from, trimmed, files, attachments)
      const target = await sendTargetOf(from)
      if (!target) return false
      const { client, dir, sid } = target
      return jumpQueue(sid, async (joined, cut) => {
        const run = get().runState[sid]
        if (!joined && stillThere(target) && (run === 'busy' || run === 'retry')) {
          cut()
          interrupted.add(sid)
          try {
            sdkData(await client.session.abort({ sessionID: sid, directory: dir }))
          } catch {
            // si ya había terminado, seguimos igual
          }
        }
        return doSend(target, trimmed, files, attachments)
      })
    },
    sendQueuedNow: async (sessionID, id) => {
      const index = (get().queue[sessionID] ?? []).findIndex((m) => m.id === id)
      const item = get().queue[sessionID]?.[index]
      if (!item || item.command) return false
      const isNew = isNewQueueKey(sessionID)
      const directory = item.dir ?? (isNew ? get().directory : linkedDir(sessionID))
      get().dequeue(sessionID, id)
      const ok = await get()
        .sendNow(item.text, item.files, item.attachments, isNew ? null : sessionID)
        .catch((err: unknown) => {
          if (known(sessionID)) setError(sessionID, errorMessage(err))
          return false
        })
      if (ok) return true
      // No salió: vuelve a su sitio y espera a la persona. Si su conversación se borró, a la pantalla de conversación nueva del proyecto.
      if (released.get(sessionID) === 'borrada' && !known(sessionID)) get().holdUnsent(null, directory, item)
      else {
        const list = get().queue[sessionID] ?? []
        const unsent = { held: true as const, ...(directory ? { dir: directory } : {}) }
        if (!list.some((m) => m.id === id))
          set((s) => ({ queue: { ...s.queue, [sessionID]: [...list.slice(0, index), { ...item, ...unsent }, ...list.slice(index)] } }))
      }
      return false
    },
    holdUnsent: (sessionID, directory, message) => {
      const gone = !!sessionID && released.get(sessionID) === 'borrada' && !known(sessionID)
      const key = sessionID && !gone ? sessionID : newQueueKey(directory)
      const item: QueuedMessage = {
        ...message,
        id: message.id ?? `q${Date.now()}${Math.random().toString(36).slice(2, 6)}`,
        held: true,
        ...(directory ? { dir: directory } : {})
      }
      set((s) => ({ queue: { ...s.queue, [key]: [...(s.queue[key] ?? []).filter((m) => m.id !== item.id), item] } }))
    },

    // -- Modo de permisos --
    setPermissionMode: async (mode) => {
      if (!isPermissionMode(mode) || deferCodeChange(() => get().setPermissionMode(mode), mode === get().permissionMode)) return
      lsSet(LS_PERM_MODE, mode)
      const { activeSessionID: sid, agent } = get()
      const sessionPermissionModes = sid ? { ...get().sessionPermissionModes, [sid]: mode } : get().sessionPermissionModes
      lsSetJSON(LS_SESSION_MODES, sessionPermissionModes)
      set({ permissionMode: mode, lastPermissionMode: mode, sessionPermissionModes })
      if (!sid) return
      // El permiso elegido nunca saca a la persona de Planear. Sus reglas siguen mandando hasta que elija Hacer.
      // No se reenvía si la sesión ya termina con él. Durante una respuesta se espera al fin del trabajo o a Detener.
      const { client, dir } = activeDir()
      {
        const rf = refreshGlobalConfigRules()
        if (rf) await rf
      }
      if (get().activeSessionID !== sid || get().agent !== agent || get().permissionMode !== mode) return
      const permission = rulesetForState(mode, agent, linkedOf(dir), projectAskOf(dir, agent))
      if (sessionRulesUpToDate(sid, get().sessions[sid]?.permission, permission)) return
      try {
        const updated = sdkData(await client.session.update({ sessionID: sid, directory: dir, permission, ...PERMISSION_REPLACE_BODY }))
        noteRulesReplaced(sid)
        set((s) => ({ sessions: { ...s.sessions, [updated.id]: updated } }))
      } catch (err) {
        set({ globalError: errorMessage(err) })
      }
    },

    // -- Sesiones: renombrar / fijar / archivar --
    renameSession: async (sessionID, title) => {
      const trimmed = title.trim()
      if (!trimmed) return
      try {
        const client = requireClient()
        const dir = sessionDirectory(get(), sessionID) ?? undefined
        const updated = sdkData(await client.session.update({ sessionID, directory: dir, title: trimmed }))
        set((s) => ({ sessions: { ...s.sessions, [updated.id]: updated } }))
      } catch (err) {
        set({ globalError: errorMessage(err) })
      }
    },
    togglePin: (sessionID) => {
      const dir = sessionDirectory(get(), sessionID)
      if (!dir) return
      set((s) => {
        const list = s.pinned[dir] ?? []
        const next = list.includes(sessionID) ? list.filter((x) => x !== sessionID) : [...list, sessionID]
        const pinned = { ...s.pinned, [dir]: next }
        lsSetJSON(LS_PINNED, pinned)
        return { pinned }
      })
    },
    acceptFiles: (sessionID, entries) => {
      set((s) => {
        const prev = s.reviewed[sessionID]
        // Reinserta la sesión al final: el tope descarta primero las más antiguas.
        const { [sessionID]: _old, ...rest } = s.reviewed
        const reviewed = trimReviewed({ ...rest, [sessionID]: acceptFilesIn(prev, entries) })
        lsSetJSON(LS_REVIEWED, reviewed)
        return { reviewed }
      })
    },
    acceptSession: (sessionID, sig, entries) => {
      set((s) => {
        const prev = s.reviewed[sessionID]
        const { [sessionID]: _old, ...rest } = s.reviewed
        const reviewed = trimReviewed({ ...rest, [sessionID]: acceptSessionIn(acceptFilesIn(prev, entries), sig) })
        lsSetJSON(LS_REVIEWED, reviewed)
        return { reviewed }
      })
    },
    baselineReviewed: (entries) => {
      set((s) => {
        const reviewed = withBaseline(s.reviewed, entries)
        if (reviewed === s.reviewed) return {}
        lsSetJSON(LS_REVIEWED, reviewed)
        return { reviewed }
      })
    },
    isPinned: (sessionID) => {
      const s = get()
      const dir = sessionDirectory(s, sessionID)
      return !!dir && (s.pinned[dir] ?? []).includes(sessionID)
    },
    archiveSession: async (sessionID) => {
      try {
        const client = requireClient()
        const dir = sessionDirectory(get(), sessionID) ?? undefined
        const updated = sdkData(await client.session.update({ sessionID, directory: dir, time: { archived: Date.now() } }))
        set((s) => ({
          sessions: { ...s.sessions, [updated.id]: updated },
          activeSessionID: s.activeSessionID === sessionID ? null : s.activeSessionID
        }))
      } catch (err) {
        set({ globalError: errorMessage(err) })
      }
    },
    unarchiveSession: async (sessionID) => {
      try {
        const client = requireClient()
        const dir = sessionDirectory(get(), sessionID) ?? undefined
        // `archived: 0` es un timestamp falsy: `selectProjectSessions`/la vista de archivadas lo tratan
        // como "no archivada" (mismo criterio `!x.time.archived` que ya usa el resto del código).
        const updated = sdkData(await client.session.update({ sessionID, directory: dir, time: { archived: 0 } }))
        set((s) => ({ sessions: { ...s.sessions, [updated.id]: updated } }))
      } catch (err) {
        set({ globalError: errorMessage(err) })
      }
    },

    // -- Fork / compactar --
    forkSession: async (sessionID, messageID) => {
      try {
        const client = requireClient()
        const dir = sessionDirectory(get(), sessionID) ?? undefined
        const from = get()
        const own = from.sessionModels[sessionID]
        const unused = own?.unusedSince !== undefined && !!unusedPick(from.messages[sessionID] ?? [], own, own.unusedSince)
        const shown = sessionID === from.activeSessionID ? from : own
        const forked = sdkData(await client.session.fork({ sessionID, directory: dir, messageID }))
        const targetDir = dir ?? get().directory
        if (targetDir) {
          set((s) => ({
            sessions: { ...s.sessions, [forked.id]: forked },
            sessionProject: { ...s.sessionProject, [forked.id]: targetDir }
          }))
          await get().selectSession(forked.id)
          // Lo elegido y todavía sin usar no está en el historial copiado.
          if (unused && shown?.model && get().activeSessionID === forked.id) setLocalModel(shown.model, shown.variant)
        }
        return forked.id
      } catch (err) {
        set({ globalError: errorMessage(err) })
        return null
      }
    },
    compactSession: async (sessionID) => {
      if (faseCompactacion(sessionID)) return
      const finalizar = iniciarCompactacion(sessionID)
      try {
        const { client, dir } = activeDir(sessionID)
        if (!(await modelKnown(sessionID))) return
        setError(sessionID, null)
        set((s) => ({ runState: { ...s.runState, [sessionID]: 'busy' } }))
        // El motor publicado (hasta lazunox.9) EXIGE el modelo en `summarize`; sin él respondía 400 y «Compactar historial» no hacía nada.
        // Se manda el modelo elegido en esta sesión (o el de Code); los motores nuevos también aceptan que falte.
        const m = modelToCompact(sessionID)
        if (m.freeOnly) await verifyFreeRequest(client, dir, m)
        if (getClient() !== client) throw new Error(t('code.client.notConnected'))
        sdkData(
          await client.session.summarize({
            sessionID,
            directory: dir,
            providerID: m.providerID,
            modelID: m.modelID,
            ...compactLimitBody(m, chosenWithoutLimit('code', limitPlace(get(), sessionID), m))
          })
        )
      } catch (err) {
        set({ globalError: errorMessage(err) })
        set((s) => ({ runState: { ...s.runState, [sessionID]: 'idle' } }))
      } finally {
        finalizar()
      }
    },

    compactUpTo: async (sessionID, upTo) => {
      if (faseCompactacion(sessionID)) return false
      const conn = elicitationConn()
      const dir = linkedDir(sessionID)
      if (!conn || !dir || isRemoteSurface() || get().rewindSupport[sessionID] !== true) return false
      // Misma comprobación que hará el motor (409): si ya se sabe que no, no se molesta.
      const blocked = compactBlockOf(get(), sessionID)
      if (blocked) {
        set({ globalError: t(`code.compaction.upTo.blocked.${blocked}`) })
        return false
      }
      const m = modelToCompact(sessionID)
      if (m.freeOnly) {
        const client = getClient()
        try {
          if (!client) throw new Error(t('errors.freePrice'))
          await verifyFreeRequest(client, dir, m)
          if (getClient() !== client || faseCompactacion(sessionID) || compactBlockOf(get(), sessionID)) return false
        } catch (err) {
          set({ globalError: errorMessage(err) })
          return false
        }
      }
      set((s) => ({ runState: { ...s.runState, [sessionID]: 'busy' } }))
      const finalizar = iniciarCompactacion(sessionID)
      const res = await postSummarize(conn, {
        sessionID,
        providerID: m.providerID,
        modelID: m.modelID,
        upTo,
        freeOnly: compactLimit(m, chosenWithoutLimit('code', limitPlace(get(), sessionID), m)),
        directory: dir,
        enCurso: () => compactacionConfirmada(sessionID)
      }).finally(finalizar)
      if (res.ok) return true
      set((s) => ({ runState: { ...s.runState, [sessionID]: 'idle' } }))
      let text: string
      if (res.kind === 'conflict') text = t(`code.compaction.upTo.blocked.${res.motivo ?? 'ocupada'}`)
      else if (res.kind === 'invalid') text = t(`code.compaction.upTo.err.${res.reason ?? 'invalido'}`)
      else text = t('code.compaction.upTo.err.generic', { detail: res.error })
      set({ globalError: text })
      return false
    },

    // -- Confianza de carpeta --
    isTrusted: (dir) => get().trustedFolders.includes(dir),
    trustFolder: (dir, scan) => {
      set((s) => {
        const patch: Partial<Pick<CodeState, 'trustedFolders' | 'trustedScans'>> = {}
        if (!s.trustedFolders.includes(dir)) {
          patch.trustedFolders = [...s.trustedFolders, dir]
          lsSetJSON(LS_TRUSTED, patch.trustedFolders)
        }
        if (scan) {
          patch.trustedScans = { ...s.trustedScans, [dir]: scan }
          lsSetJSON(LS_TRUSTED_SCANS, patch.trustedScans)
        }
        return Object.keys(patch).length ? patch : s
      })
    },

    untrustFolder: (dir) => {
      set((s) => {
        if (!s.trustedFolders.includes(dir) && !s.trustedScans[dir]) return s
        const trustedFolders = s.trustedFolders.filter((d) => d !== dir)
        const { [dir]: _gone, ...trustedScans } = s.trustedScans
        void _gone
        lsSetJSON(LS_TRUSTED, trustedFolders)
        lsSetJSON(LS_TRUSTED_SCANS, trustedScans)
        return { trustedFolders, trustedScans }
      })
    },

    // -- No leído --
    markRead: (sessionID) => {
      if (!get().unread[sessionID]) return
      set((s) => {
        const unread = { ...s.unread }
        delete unread[sessionID]
        return { unread }
      })
    },

    touchSession: (sessionID) => {
      lastAccess.set(sessionID, ++accessTick)
      get().evictIdle()
    },

    evictIdle: () => {
      const max = lruMax(CODE_LRU_MAX)
      if (Object.keys(get().messages).length <= max) return // atajo: ni con todas sin fijar hay exceso
      deltaQueue.flush() // un delta encolado de una sesión que se desaloja debe aplicarse antes, como uno a uno
      const cur = get()
      // Fijadas: activa, ejecutando, carga en vuelo, cola no vacía y permisos/preguntas pendientes (+ raíz e hijas).
      const seeds = new Set<string>()
      if (cur.activeSessionID) seeds.add(cur.activeSessionID)
      for (const [id, run] of Object.entries(cur.runState)) if (run === 'busy' || run === 'retry') seeds.add(id)
      for (const [id, on] of Object.entries(cur.loadingMessages)) if (on) seeds.add(id)
      for (const id of buffers.loading.keys()) seeds.add(id)
      for (const [id, q] of Object.entries(cur.queue)) if (q.length > 0) seeds.add(id)
      for (const p of Object.values(cur.permissions)) seeds.add(p.sessionID)
      for (const q of Object.values(cur.questions)) seeds.add(q.sessionID)
      for (const e of Object.values(cur.elicitations)) seeds.add(e.sessionID)
      const ids = pickEvictions({
        candidates: Object.keys(cur.messages),
        pinned: pinClosure(cur.sessions, seeds),
        lastAccess,
        max
      })
      if (ids.length === 0) return
      // Code no tiene `loaded` (selectSession siempre recarga): se reutiliza `evictMessages` con un `loaded` vacío.
      const next = evictMessages({ messages: cur.messages, loaded: {}, loadingMessages: cur.loadingMessages }, ids)
      set({ messages: next.messages, loadingMessages: next.loadingMessages })
      forgetOrphansOf(buffers, new Set(ids))
    },

    togglePanel: (panel) => {
      if (!panelAllowed(panel)) return
      const next = get().panel === panel ? null : panel
      lsSet(LS_PANEL, next)
      set({ panel: next })
    },

    revealBrowserPanel: () => {
      if (get().panel === 'browser' || !panelAllowed('browser')) return
      lsSet(LS_PANEL, 'browser')
      set({ panel: 'browser' })
    },

    setGlobalError: (globalError) => set({ globalError }),

    touchFs: () => set((s) => ({ fsVersion: s.fsVersion + 1 })),

    resync: async () => {
      const s = get()
      if (!s.directory) return
      // Solo se recargan las carpetas de confianza YA verificadas en esta ejecución (las que esperan una re-pregunta no se cargan).
      const { isFolderVerified } = await import('./trust')
      await Promise.all(
        openDirs(s)
          .filter((d) => sameDir(d, s.directory ?? '') || (s.isTrusted(d) && isFolderVerified(d)))
          .map((d) => get().loadSessions(d))
      )
      const sid = get().activeSessionID
      if (sid) await loadMessages(sid)
    },

    applyEvent: (event, eventDir) => {
      if (event.id && !markSeen(buffers.seen, event.id)) return
      if (event.type === 'message.part.delta') {
        if (known(event.properties.sessionID)) deltaQueue.push(event)
        return
      }
      deltaQueue.flush() // orden: lo encolado va antes que este evento
      if ((event.type as string) === 'session.modelo.cambiado') {
        const change = parseModelChanged((event as { properties?: unknown }).properties)
        if (!change) return
        const state = get()
        const project = state.sessionProject[change.sessionID]
        // No adoptar sesiones desconocidas ni aceptar el id de otra carpeta/servidor.
        if (!project || !(sameDir(project, eventDir) || sameDir(state.sessions[change.sessionID]?.directory ?? '', eventDir))) return
        const own = state.sessionModels[change.sessionID]
        const messages = state.messages[change.sessionID] ?? []
        const picked = own?.unusedSince !== undefined ? unusedPick(messages, own, own.unusedSince) : null
        // «Solo gratis» elegido sin enviar o puesto en Ajustes para el modelo anterior. El ya enviado lo da el historial.
        const limited = (picked?.model ?? conversationModel(change.anterior, resolveModelForMode('code'))).freeOnly
        const since = picked ? own?.unusedSince : limited ? lastUserID(messages) : undefined
        const selection = {
          ...withLimit(engineSelection(modelSelection({ model: change.nuevo }), messages), limited),
          requested: true,
          ...(since === undefined ? {} : { unusedSince: since })
        }
        set((s) => ({
          sessionModels: { ...s.sessionModels, [change.sessionID]: selection },
          modelChanges: {
            ...s.modelChanges,
            [change.sessionID]: [
              ...(s.modelChanges[change.sessionID] ?? []),
              { ...change, afterUserID: modelChangeAnchor(s.messages[change.sessionID] ?? []) }
            ]
          },
          ...(s.activeSessionID === change.sessionID ? { model: selection.model, variant: selection.variant } : {})
        }))
        return
      }
      // Modo plan (motor propio, bandera experimental `modoPlan`): eventos que no están en la unión de tipos del SDK fijado.
      if ((event.type as string).startsWith('session.plan.')) {
        applyPlanEvent(event.type as string, (event as { properties?: unknown }).properties, eventDir)
        return
      }
      // Formularios de conectores: eventos del motor propio que no están en la unión de tipos del SDK fijado.
      if ((event.type as string).startsWith('mcp.elicitation.')) {
        applyElicitationEvent(event.type as string, (event as { properties?: unknown }).properties, eventDir)
        return
      }
      switch (event.type) {
        case 'session.created':
        case 'session.updated': {
          const info = event.properties.info
          // Sesión efímera del flujo de PR (mensaje de commit, revisión…): nunca entra en la lista de Code.
          if ((info as { metadata?: { mode?: unknown } }).metadata?.mode === 'pr-helper') return
          const proj = projectForSession(get(), info)
          if (!proj) return
          set((s) => ({
            sessions: { ...s.sessions, [info.id]: info },
            sessionProject: { ...s.sessionProject, [info.id]: proj }
          }))
          break
        }
        case 'session.deleted': {
          const id = event.properties.info.id
          if (!known(id)) return
          released.set(id, 'borrada')
          set((s) => purgePatch(s, id))
          purgeSessionSideState(id)
          break
        }
        case 'session.status': {
          const { sessionID, status } = event.properties
          if (!known(sessionID)) return
          noteRetryStatus(event as never)
          const next = toRunState(status)
          if (next === 'idle' && doubtful(sessionID)) return
          const turn = turns.get(sessionID)
          if (turn && next !== 'idle') turn.waiting = false
          const dir = sessionDirectory(get(), sessionID)
          if (dir)
            useRejectionNotices
              .getState()
              .turnStatus({ mode: 'code', directory: dir, sessionID: rootSessionID(get().sessions, sessionID) }, next !== 'idle')
          if (next === 'idle' && isDupIdle(sessionID, 'status')) return // duplicado de `session.idle` ya tratado (F7-B18)
          if (next !== 'idle') idleSeen.delete(sessionID) // `busy` confirmado por el servidor: nueva ejecución
          const prev = get().runState[sessionID]
          if (prev !== 'idle' && next === 'idle') {
            idleSeen.set(sessionID, { kind: 'status', at: Date.now() })
            turnEnded(sessionID)
          } else set((s) => ({ runState: { ...s.runState, [sessionID]: next } }))
          if (next === 'retry') void resumeRetryQueue(sessionID)
          break
        }
        case 'session.idle': {
          const { sessionID } = event.properties
          if (!known(sessionID) || doubtful(sessionID)) return
          const dir = sessionDirectory(get(), sessionID)
          if (dir)
            useRejectionNotices
              .getState()
              .turnStatus({ mode: 'code', directory: dir, sessionID: rootSessionID(get().sessions, sessionID) }, false)
          const prev = get().runState[sessionID]
          // F7-B18: ya está idle, o es el duplicado de un `session.status→idle` ya tratado (tras el cual `maybeAutoSend`
          // dejó la sesión `busy` en local): no hacer nada (ni pisar ese `busy`, ni notificar ni lanzar otro ítem).
          if (prev === 'idle') {
            // Solo refresca Cambios/Archivos (como antes); sin notificar ni lanzar el siguiente de la cola.
            set((s) => ({ fsVersion: s.fsVersion + 1 }))
            return
          }
          if (isDupIdle(sessionID, 'idle')) return
          idleSeen.set(sessionID, { kind: 'idle', at: Date.now() })
          turnEnded(sessionID)
          break
        }
        case 'session.error': {
          const { sessionID, error } = event.properties
          if (sessionID && known(sessionID) && error && error.name !== 'MessageAbortedError') {
            setError(sessionID, error)
            doubtful(sessionID, true)
          }
          break
        }
        case 'session.diff':
        case 'file.edited':
        case 'file.watcher.updated':
          // Pf1: solo eventos del proyecto (o del worktree de una de sus sesiones) y con debounce.
          if (isFocusedProjectDir(get(), eventDir)) bumpFsDebounced()
          // «Cambios de este turno»: el diff de la sesión cambió, se vuelve a pedir la lista de turnos de esa sesión (con espera).
          if (event.type === 'session.diff' && known(event.properties.sessionID)) scheduleTurnsLoad(event.properties.sessionID)
          break
        case 'message.updated':
        case 'message.removed':
        case 'message.part.updated':
        case 'message.part.removed': {
          // Reductor común (lib/session-reducer). El dedupe ya se hizo arriba para TODOS los eventos.
          const cur = get()
          if (event.type === 'message.part.updated' && ['text', 'tool'].includes(event.properties.part.type)) {
            const sid = event.properties.part.sessionID
            const dir = sessionDirectory(cur, sid)
            if (dir)
              useRejectionNotices.getState().turnStatus({ mode: 'code', directory: dir, sessionID: rootSessionID(cur.sessions, sid) }, true)
          }
          const { slice } = reduceEvent(
            { messages: cur.messages, status: cur.runState, errors: cur.errors, sessions: cur.sessions },
            event,
            buffers,
            { accept: known, dedupe: false }
          )
          if (slice.messages !== cur.messages) {
            set({ messages: slice.messages })
            retryPendingPermissions(eventDir, messageEventSessionID(event) ?? undefined)
            // Clave nueva en `messages` (sesión que empieza a tener contenido): puede pasarse del tope.
            const sid = messageEventSessionID(event)
            if (sid && !(sid in cur.messages)) scheduleEvict()
          }
          break
        }
        case 'todo.updated': {
          const { sessionID, todos } = event.properties
          if (!known(sessionID)) return
          set((s) => ({ todos: { ...s.todos, [sessionID]: todos } }))
          break
        }
        case 'permission.asked': {
          const p = event.properties
          if (!adopt(p.sessionID, eventDir) || resolvedPermissions.has(p.id)) return
          const pending: PendingPermission = {
            id: p.id,
            sessionID: p.sessionID,
            permission: p.permission,
            patterns: p.patterns,
            metadata: p.metadata ?? {},
            always: p.always,
            tool: p.tool,
            api: 'v1'
          }
          trackPermission(pending, eventDir)
          if (!autoApprovePermission(pending)) showPermissionCard(pending)
          break
        }
        case 'permission.v2.asked': {
          const p = event.properties
          if (!adopt(p.sessionID, eventDir) || resolvedPermissions.has(p.id)) return
          const pending: PendingPermission = {
            id: p.id,
            sessionID: p.sessionID,
            permission: p.action,
            patterns: p.resources,
            metadata: p.metadata ?? {},
            always: p.save ?? [],
            tool: p.source ? { messageID: p.source.messageID, callID: p.source.callID } : undefined,
            api: 'v2'
          }
          trackPermission(pending, eventDir)
          if (!autoApprovePermission(pending)) showPermissionCard(pending)
          break
        }
        case 'permission.replied':
        case 'permission.v2.replied': {
          resolvePermission(event.properties.requestID)
          break
        }
        case 'question.asked': {
          const q = event.properties
          if (!adopt(q.sessionID, eventDir)) return
          markUnread(rootSessionID(get().sessions, q.sessionID))
          notifyCode(q.sessionID, t('code.store.notifyQuestion'), t('code.store.notifyQuestionSub'))
          set((s) => ({
            questions: { ...s.questions, [q.id]: { id: q.id, sessionID: q.sessionID, questions: q.questions, ...questionTool(q) } }
          }))
          break
        }
        case 'question.replied':
        case 'question.rejected': {
          const { requestID } = event.properties
          if (!(requestID in get().questions)) return
          const gone = get().questions[requestID]
          set((s) => {
            const questions = { ...s.questions }
            delete questions[requestID]
            // Contestada o rechazada la pregunta del plan: la tarjeta ya no tiene a qué responder.
            const plan = s.plans[gone.sessionID]
            if (plan && plan.callID && plan.callID === gone.tool?.callID) {
              const plans = { ...s.plans }
              delete plans[gone.sessionID]
              return { questions, plans }
            }
            return { questions }
          })
          break
        }
        default:
          break
      }
    }
  }
})

// Lo que quedó sin enviar sobrevive a recargar la ventana.
useCode.subscribe((s, before) => {
  if (s.queue !== before.queue) saveHeld(s.queue)
})

/** `tool` de una pregunta del motor (`{ messageID, callID }`), solo si trae ids de texto; el SDK fijado puede no tenerlo tipado. */
function questionTool(q: unknown): { tool?: { messageID?: string; callID?: string } } {
  const tool = (q as { tool?: { messageID?: unknown; callID?: unknown } } | null)?.tool
  if (!tool || typeof tool !== 'object') return {}
  const out: { messageID?: string; callID?: string } = {}
  if (typeof tool.messageID === 'string') out.messageID = tool.messageID
  if (typeof tool.callID === 'string') out.callID = tool.callID
  return Object.keys(out).length > 0 ? { tool: out } : {}
}

/** Sesión raíz (sube por `parentID`) de una sesión; útil para agrupar permisos de subagentes. */
/**
 * Por qué no se puede compactar ahora la sesión (el motor responde 409 por lo mismo): trabajando, algo esperando respuesta (permiso,
 * pregunta o formulario, de la sesión o de sus ayudantes) o un revert sin confirmar. `null` = se puede.
 */
export function compactBlockOf(
  s: Pick<CodeState, 'sessions' | 'runState' | 'permissions' | 'questions' | 'elicitations'>,
  sessionID: string
): CompactBlockReason | null {
  const root = rootSessionID(s.sessions, sessionID)
  const mine = (id: string): boolean => rootSessionID(s.sessions, id) === root
  const pending =
    Object.values(s.permissions).some((p) => mine(p.sessionID)) ||
    Object.values(s.questions).some((q) => mine(q.sessionID)) ||
    Object.values(s.elicitations).some((e) => mine(e.sessionID))
  return compactBlockReason({
    busy: (s.runState[sessionID] ?? 'idle') !== 'idle',
    pending,
    revertPending: !!s.sessions[sessionID]?.revert
  })
}

export { rootSessionID }

/** Raíces que figuran `idle` pero cuyas hijas (subagentes en segundo plano) siguen trabajando. Para `useShallow`. */
export function selectCodeBackgroundBusyRoots(s: Pick<CodeState, 'sessions' | 'runState' | 'messages' | 'errors'>): string[] {
  return backgroundBusyRoots({ sessions: s.sessions, status: s.runState, messages: s.messages, errors: s.errors })
}

/** Estado de ejecución «visible» de una conversación: el suyo, o `busy` si solo trabajan sus ayudantes en segundo plano. */
export function selectCodeRunOf(
  s: Pick<CodeState, 'sessions' | 'runState' | 'messages' | 'errors'>,
  sessionID: string | null | undefined
): RunStatus | undefined {
  if (!sessionID) return undefined
  const run = s.runState[sessionID] as RunStatus | undefined
  if (run === 'busy' || run === 'retry') return run
  return effectiveRun(run, sessionID, selectCodeBackgroundBusyRoots(s))
}

/** Cuántos ayudantes en segundo plano de `sessionID` siguen vivos (trabajando o esperando permiso). */
export function liveHelperCount(
  s: Pick<CodeState, 'sessions' | 'runState' | 'messages' | 'errors' | 'permissions' | 'questions'>,
  sessionID: string
): number {
  // Salida rápida (es el caso normal): sin ninguna hija trabajando no hay nada que contar.
  if (!selectCodeBackgroundBusyRoots(s).includes(sessionID) && !(s.runState[sessionID] === 'busy' || s.runState[sessionID] === 'retry'))
    return 0
  return liveBackgroundChildIds({
    rootId: sessionID,
    sessions: s.sessions,
    status: s.runState,
    messages: s.messages,
    errors: s.errors,
    pending: [...Object.values(s.permissions), ...Object.values(s.questions)].map((x) => x.sessionID)
  }).length
}

export { selectProjectSessions, selectProjectIsLive } from './project-sessions'

/**
 * ¿Hay que mostrar el loader del historial de `sid`? Sesión conocida cuyo contenido no está en `messages` (nunca abierta
 * o desalojada por el LRU) mientras se carga: `selectSession` marca `loadingMessages` en el mismo tick que la activa,
 * así que cubre también el instante «recién seleccionada». Con historial ya presente (aunque recargue) o sin carga en
 * curso (sesión nueva vacía, error) es falso y se ve la vista de siempre.
 */
export function isCodeTranscriptLoading(
  s: Pick<CodeState, 'sessions' | 'messages' | 'loadingMessages'>,
  sid: string | null | undefined
): boolean {
  return !!sid && !!s.sessions[sid] && s.messages[sid] === undefined && !!s.loadingMessages[sid]
}

/**
 * Conteo combinado (para el badge del Dock): sesiones raíz con actividad sin ver (terminaron) o
 * que esperan algo del usuario (permiso o pregunta pendiente), sin duplicar la misma raíz.
 */
export function selectCodeAttentionCount(
  s: Pick<CodeState, 'unread' | 'permissions' | 'questions' | 'sessions'> & Partial<Pick<CodeState, 'elicitations'>>
): number {
  const ids = new Set<string>(Object.keys(s.unread))
  for (const p of Object.values(s.permissions)) ids.add(rootSessionID(s.sessions, p.sessionID))
  for (const q of Object.values(s.questions)) ids.add(rootSessionID(s.sessions, q.sessionID))
  // Un formulario de conector también espera a la persona.
  for (const e of Object.values(s.elicitations ?? {})) ids.add(rootSessionID(s.sessions, e.sessionID))
  return ids.size
}

let subscribers = 0
let unsubscribe: (() => void) | null = null

/**
 * Conecta el store al stream global de eventos (con conteo de referencias: se puede llamar
 * desde varios componentes). Devuelve la función para soltar la referencia.
 */
export function ensureCodeSubscription(): () => void {
  subscribers++
  if (!unsubscribe) {
    const offEvents = subscribeEvents((event, directory) => useCode.getState().applyEvent(event, directory))
    const offReconnect = subscribeReconnect(() => void useCode.getState().resync())
    unsubscribe = () => {
      bumpFsDebounced.cancel()
      offEvents()
      offReconnect()
    }
  }
  let released = false
  return () => {
    if (released) return
    released = true
    subscribers--
    if (subscribers === 0 && unsubscribe) {
      unsubscribe()
      unsubscribe = null
    }
  }
}

trackModelPicks('code', () => limitPlace(useCode.getState(), useCode.getState().activeSessionID))

// Si el modelo del modo Code cambia desde fuera del selector (Ajustes › Modelos, «Usar el predeterminado»), manda el del modo:
// se descarta el elegido en memoria y su esfuerzo.
useExtrasPrefs.subscribe((s, prev) => {
  const next = s.prefs.modelsByMode.code
  const before = prev.prefs.modelsByMode.code
  if (next?.providerID === before?.providerID && next?.modelID === before?.modelID) return
  const cur = useCode.getState().model
  if (cur && next && cur.providerID === next.providerID && cur.modelID === next.modelID) return
  // También en la conversación abierta, y como elección sin usar: al recargarla o volver a ella no reaparece la anterior.
  useCode.setState(({ activeSessionID: id, sessionModels, messages }) => ({
    model: null,
    variant: null,
    ...(id && sessionModels[id]
      ? {
          sessionModels: {
            ...sessionModels,
            [id]: { ...sessionModels[id], model: resolveModelForMode('code'), variant: null, unusedSince: lastUserID(messages[id]) }
          }
        }
      : {})
  }))
})

// Si cambia el conjunto de proveedores conectados (conectar o desconectar una cuenta), el modelo elegido en memoria (p. ej. el que el
// compositor fijó con `setModel(eff, false)`) puede ser de la cuenta anterior: se descarta y manda el del modo (ya reconciliado).
let providerIdsSig: string | null = null
useProviders.subscribe((s) => {
  if (!s.loaded) return
  const sig = s.providers
    .map((p) => p.id)
    .sort()
    .join(',')
  const changed = providerIdsSig !== null && sig !== providerIdsSig
  providerIdsSig = sig
  // Una conversación con elección propia la conserva: conectar una cuenta no le cambia el modelo, el esfuerzo ni el límite.
  if (changed && useCode.getState().model)
    useCode.setState(({ activeSessionID: id, sessionModels }) => {
      const own = id ? sessionModels[id] : undefined
      return { model: own?.model ?? null, variant: own?.variant ?? null }
    })
})

/** Protege también los atajos y los modelos de Planear/Hacer, con el estado visible del compositor. */
export function deferCodeChange(apply: () => void | Promise<void>, unchanged = false, allowRetry = false): boolean {
  const { activeSessionID: id, directory } = useCode.getState()
  const client = useServer.getState().client
  return deferWorkingChange(
    {
      busy: () => {
        const run = selectCodeRunOf(useCode.getState(), id)
        return run === 'busy' || (run === 'retry' && !allowRetry)
      },
      current: () =>
        useCode.getState().activeSessionID === id && useCode.getState().directory === directory && useServer.getState().client === client,
      stop: () => useCode.getState().abort(id),
      subscribe: (listener) => {
        const offCode = useCode.subscribe(listener)
        const offServer = useServer.subscribe(listener)
        return () => {
          offCode()
          offServer()
        }
      },
      onError: (globalError) => useCode.setState({ globalError })
    },
    apply,
    unchanged
  )
}

/**
 * Recordatorio automático de video en Code (`lib/video-reminder`): solo conversaciones raíz de Code, en reposo, sin permiso,
 * pregunta ni formulario en la interfaz, y con las reglas del modo de permisos AL DÍA en la sesión (si la persona cambió el
 * modo después del turno, no se envía nada: el recordatorio no pasa por la actualización de reglas de `doSend`).
 */
registerVideoReminderMode(
  {
    name: 'code',
    client: () => getClient(),
    owns: (sid, _dir, agent) => {
      const session = useCode.getState().sessions[sid]
      return (agent === 'build' || agent === 'plan') && !!session && !session.parentID
    },
    ready: (sid, dir, agent) => {
      const s = useCode.getState()
      const of = (items: Record<string, { sessionID: string }>): boolean => Object.values(items).some((x) => x.sessionID === sid)
      if (isRemoteSurface() || (s.runState[sid] ?? 'idle') !== 'idle') return false
      if (of(s.permissions) || of(s.questions) || of(s.elicitations)) return false
      const wanted = rulesetForState(sessionMode(s, sid), agent, linkedOf(dir), projectAskOf(dir, agent))
      return sessionRulesUpToDate(sid, s.sessions[sid]?.permission, wanted)
    },
    // La puerta de IA se evalúa sobre el modelo del PEDIDO (con el que sale el recordatorio), no sobre el elegido ahora.
    modelAllowed: (model) => {
      const { effective, gate } = currentAiGate(model, { strict: true })
      return !gate.blocked && !!effective && sameModel(effective, model)
    },
    markBusy: (sid) => useCode.setState((s) => ({ runState: { ...s.runState, [sid]: 'busy' } })),
    markIdle: (sid) => useCode.setState((s) => ({ runState: { ...s.runState, [sid]: 'idle' } }))
  },
  (listener) => subscribeEvents(listener)
)
