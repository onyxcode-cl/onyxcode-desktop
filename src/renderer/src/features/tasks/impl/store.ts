import { compartirAcuses, ErrorDeHistorial } from '../../../lib/reintento-vigente'
import { todoUpdate, type TodoUpdate } from './work-progress'
import {
  bindPermissionCycle,
  closeRequest,
  isStoppedRequest,
  knownTaskRoot,
  permissionCycle,
  rejectStopped,
  sharePermissionCycle,
  stopTaskApprovals
} from './permission-cycle'
import { useRejectionNotices } from '../../../stores/rejection-notices'
import { deferTaskChangeFor } from './task-change'
import { navigate, setTrip } from './navigation'
import { shelveWaiting, type TaskBox } from './boxes'
/**
 * Estado del modo Tareas. Los mensajes/partes de las sesiones viven en el store genérico
 * `useSessions` (alimentado aquí con el stream SSE del servidor sandboxeado de la carpeta);
 * este store guarda lo específico: carpeta, conexión, todos, permisos y entregables.
 */
import type { ElementAttachment } from '../../browser/element-context'
import { create } from 'zustand'
import { createOpencodeClient, type PermissionRequest, type QuestionRequest, type Todo } from '@opencode-ai/sdk/v2/client'
import {
  DEFAULT_TASKS_PREFS,
  FULL_ACCESS_NOT_GRANTED,
  type AccessRequest,
  type AutoApprovalRecord,
  type BlockedAppKind,
  type AutoModeState,
  type ComputerActionEvent,
  type TasksEventContract,
  type ComputerKillState,
  type ComputerStatus,
  type TasksActivitySnapshot,
  type TasksConnection,
  type SandboxDenial,
  type TasksDeliverable,
  type TasksFolder,
  type TasksFolderSet,
  type TasksFullAccessState,
  type TasksMemory,
  type LearnedMemoryBundle,
  type TasksPrefs,
  type TasksProject,
  type TasksTaskMeta,
  type GrantsSnapshot,
  type ManagedPolicy,
  type NetworkBlockedEvent
} from '@shared/ipc-tasks'
import { DISPLAY_NAME } from '@shared/brand'
import { t } from '@shared/i18n'
import type { ModelRef } from '@shared/types'
import { engineSelection, modelSelection, parseModelChanged, restoredSelection, sameModel } from '@shared/model-change'
import { modelFallbackKey } from '@shared/model-fallback'
import { matchesTodoTurn } from '../../../lib/conversation/parts'
import { lastUserID, unusedPick, withLimit } from '@shared/model-pick'
import { currentAiGate } from '../../../lib/ai-gate'
import { modelChangeAnchor, type ModelChangeNotice } from '../../../lib/model-change-notes'
import { errorMessage, startEventStream, type OcEvent, type OpencodeClient } from '../../../lib/opencode'
import { HistoryTimeoutError } from '../../../lib/history-reads'
import { readPending, pendingQuestionList, pendingReads } from '../../../lib/pending-reads'
import { checkLaterTurn } from '../../code/impl/turn-origin'
import { recuperarCompactaciones } from '../../../lib/compactacion'
import { sendNotification } from '../../../lib/notify'
import { noteRetryStatus } from '../../../lib/retry-info'
import { rootOf } from '../../../lib/session-root'
import {
  interruptSettledSessions,
  reconcilePending,
  reconcileRunStatus,
  runStatusScope,
  unchangedSince
} from '../../../lib/session-reducer'
import { MAIN_SOURCE, markHistoryReconnect, useSessions } from '../../../stores/sessions'
import { useSettings } from '../../../stores/settings'
import { automaticMode, conversationModel, resolveModelForMode, setModeModel, useExtrasPrefs } from '../../settings/preferences'
import { cw, onTasks } from '../bridge'
import { useSandbox } from './sandbox-store'
import { endedMidTurn, isArchivedSession, isHelperFile, isViewerExt, lastCreatedDocument } from './util'
import { platformCaps } from '../../../lib/platform'
import { permsStage } from '@shared/mac-permissions'
import { hostFolderOf, sdkDirOf } from './path-map'
import type { RestoreResult } from './restore-logic'

export type TasksServerPhase = 'idle' | 'starting' | 'ready' | 'error'

/** Aviso de red bloqueada pendiente/resuelto para una tarea (evento `tasks:networkBlocked`). */
export interface NetworkBlockedEntry {
  host: string
  port: number
  at: number
  /** Cómo se resolvió (sin decidir aún = `undefined`); "Mantener bloqueado" quita la entrada. */
  resolved?: 'once' | 'always'
}

/** Aviso «app bloqueada» en el hilo de una tarea (evento `computer:blockedApps`). Uno por app y tipo. */
export interface BlockedAppEntry {
  bundleId: string
  name: string
  kind: BlockedAppKind
}

interface TaskModelSelection {
  model: ModelRef
  variant: string | null
}

/** Tarea que continúa sola al reiniciarse el motor de su carpeta, por permitir otra carpeta o permitir borrar. */
export interface FolderResume {
  taskId: string
}

interface TasksState {
  folders: TasksFolder[]
  folder: string | null
  conn: TasksConnection | null
  client: OpencodeClient | null
  phase: TasksServerPhase
  error: string | null
  streaming: boolean
  activeTaskId: string | null
  /**
   * Tarea que continuará sola tras vincular una carpeta, desde que se concede hasta que el motor acepta el envío. Durante el reinicio no
   * hay tarea activa: «Detener» depende de este dato. Cada vínculo crea su objeto y solo ese puede reanudarla.
   */
  folderResume: FolderResume | null
  /** El cambio de permisos está pendiente de la respuesta de main. */
  changingApproval: boolean
  /** Al alternar entre los dos servidores se puede reabrir la conversación de origen, solo en su propio entorno. */
  returnTask: Pick<TasksState, 'folder' | 'fullAccess' | 'activeTaskId' | 'draft' | 'attachments' | 'elements'> | null
  /** Carpeta elegida pendiente de confirmación ("¿Permitir Tareas en…?"). */
  pendingApproval: string | null
  todos: Record<string, Todo[]>
  todoUpdates: Record<string, TodoUpdate | undefined>
  permissions: Record<string, PermissionRequest>
  /** Preguntas estructuradas pendientes (herramienta `question`), por id de solicitud. */
  questions: Record<string, QuestionRequest>
  deliverables: Record<string, TasksDeliverable[]>
  listLoading: boolean
  rootsConfirmed: { client: OpencodeClient; folder: string; directory: string; source?: string } | null
  /** Modo de acceso solicitado para la carpeta actual (persistido por carpeta). */
  fullAccess: boolean
  /** Carpeta de trabajo con la que se activará Control total cuando el usuario acepte el diálogo (una vez por equipo). */
  pendingFullAccess: string | null
  /** Estado de Control total de este equipo (consentimiento, carpeta de trabajo por defecto, política). */
  fullAccessInfo: TasksFullAccessState | null
  /** Último estado de `computer:status` (null = sin comprobar). */
  computerStatus: ComputerStatus | null
  computerChecking: boolean
  /** Última acción del agente sobre el Mac (evento `computer:action`). */
  lastAction: ComputerActionEvent | null
  chatStatus: TasksEventContract['computer:chatStatus']
  /**
   * Momento en que se detuvo el control (Detener / Cmd+Shift+Esc). Refleja el kill-switch del
   * proceso principal (`computer:state` / `computer:killState`): solo se limpia con "Reanudar control".
   */
  controlStoppedAt: number | null
  /** Solo se anuncia el atajo de parada tras confirmarlo el proceso principal. null mientras se consulta. */
  shortcutRegistered: boolean | null
  /** Lo que espera sin enviar en las tareas con caja propia (`boxes.ts`). La que está delante usa los tres campos siguientes. */
  boxes: Record<string, TaskBox>
  /** Texto del compositor (permite rellenarlo desde sugerencias / seguimientos). */
  draft: string
  /** Archivos adjuntos (ya copiados a la carpeta) para el próximo mensaje. */
  attachments: TasksDeliverable[]
  /** Elementos elegidos en el navegador integrado para el próximo mensaje (chips del compositor). */
  elements: ElementAttachment[]
  /** Panel derecho (Plan / Entregables / Actividad) visible. */
  panelOpen: boolean
  /** Ids de tareas cuyo resultado aún no se ha visto (terminaron en segundo plano). */
  unseen: Record<string, true>
  /** F8-B32: tareas que quedaron a medias al cerrarse la app (ver `scanInterrupted`). */
  interrupted: Record<string, true>
  /** Ids de tareas fijadas ("Pin"), persistido en localStorage (no hay campo equivalente en el SDK). */
  pinned: Record<string, true>
  /** Proyecto (nombre + instrucciones) de la carpeta actual. */
  project: TasksProject | null
  /** Memoria (`.lazunox/memoria.md`) de la carpeta actual. */
  memory: TasksMemory | null
  /** Memoria APRENDIDA (propuesta/aprobada; 2026-10-07): global + de esta carpeta. */
  learnedMemory: LearnedMemoryBundle | null
  /** Panel "Proyecto y memoria" visible. */
  projectPanelOpen: boolean
  /** Apps concedidas/denegadas (concesión por app, `computer:grants`). */
  grants: GrantsSnapshot | null
  /** Tarjeta "¿Permitir que el agente use X?" pendiente (herramienta MCP `request_access`). */
  accessRequest: AccessRequest | null
  /** Avisos "acceso bloqueado" del proxy de egress, por tarea (id de sesión raíz). Dedupe por host. */
  networkBlocked: Record<string, NetworkBlockedEntry[]>
  /** Avisos «app bloqueada» por tarea (id de sesión raíz), deduplicados por app y tipo. */
  blockedApps: Record<string, BlockedAppEntry[]>
  /** "Permitir borrar" de la carpeta actual (`tasks:deleteGrant:get`; null = aún sin cargar). */
  deleteGrant: boolean | null
  deleteGrantBusy: boolean
  /** Últimas negaciones del servidor de la carpeta; el registro no identifica sesiones. */
  sandboxDenials: Record<string, SandboxDenial[]>
  denialMonitorUnavailable: Record<string, boolean>
  /** Tareas (id de sesión raíz) con el plan aprobado en Control total (`computer:planState`). */
  approvedPlans: Record<string, true>
  /** Tareas activas y servidores de TODAS las carpetas (monitor de main, evento `tasks:activity`). */
  activity: TasksActivitySnapshot | null
  /** Metadatos persistidos en main por id de sesión (fijada, grupo, título, carpeta y modo). */
  taskMeta: Record<string, TasksTaskMeta>
  /** Carpetas principal / vinculadas / de confianza de la carpeta actual (null = sin cargar). */
  folderSet: TasksFolderSet | null
  /** Modelo elegido para la tarea (null = el del modo Tareas, ver `currentTasksModel`). */
  taskModel: ModelRef | null
  /** Esfuerzo (variante) elegido para la tarea (null = el predeterminado del modelo). */
  taskVariant: string | null
  taskModels: Record<string, TaskModelSelection>
  modelChanges: Record<string, ModelChangeNotice[]>
  /** Preferencias de Tareas (null = sin cargar; usar `DEFAULT_TASKS_PREFS`). */
  prefs: TasksPrefs | null
  /** Política gestionada por la organización (null = ninguna o sin cargar). */
  policy: ManagedPolicy | null
  /** Consulta lateral abierta: tarea principal y su sesión hija (null hasta el primer mensaje). */
  sideChat: { taskId: string; sessionId: string | null } | null
  /** La lista de la carpeta muestra las tareas archivadas. */
  showArchived: boolean
  /** Texto de búsqueda de la lista de tareas (en escritorio lo escribe la caja «Buscar…» de la barra lateral; en el celular, la de la lista). */
  listQuery: string

  /** Lote C: estado del Modo auto (null = sin cargar; usar como apagado). */
  autoMode: AutoModeState | null
  /**
   * Ids de peticiones de permiso (`permission.asked`) que el Modo auto está considerando ahora
   * mismo (vía rápida, `tasks:auto:consider`): mientras están aquí, `PermissionPrompt` oculta su
   * tarjeta (se resuelve solo, sin que el usuario tenga que tocar nada) o, si el Modo auto no la
   * aprueba, vuelve a aparecer.
   */
  autoPending: Record<string, true>
  /** V29: motivo del revisor por IA cuando ya se llegó al tope de bloqueos y la tarjeta queda para la persona, por petición. */
  autoNotes: Record<string, string>
  /** Último aviso "Aprobado por el modo auto: …" (evento `tasks:auto:approved`), para un toast. */
  autoApprovedNotice: AutoApprovalRecord | null

  /** Se está guardando el punto de restauración previo al envío (el compositor lo indica). */
  restoreSaving: boolean
  /** Hay un envío en curso (de ahí hasta que el mensaje sale): bloquea el compositor y un segundo envío no crea otra tarea. */
  sending: boolean
  /** Windows: el arranque se pospuso porque el entorno aislado necesita instalarse/actualizarse; al quedar listo se reconecta. */
  awaitingSandbox: boolean
  /** Motivo por el que el último envío de cada tarea no guardó un punto de restauración. */
  restoreWarning: Record<string, string>
  /** Sube al crear o aplicar un punto: el panel «Cambios en archivos» vuelve a consultar. */
  restoreVersion: number
  /** Último «Cambios deshechos…» (con «Rehacer»). */
  restoreResult: RestoreResult | null

  /**
   * Pedido de abrir un archivo en el visor de documentos (Fase 0 del plan del visor): lo dispara
   * `Deliverables.tsx`, lo consume `TasksWorkspace.tsx` (cambia a la pestaña «Documento» y monta
   * `DocumentViewerPanel`). `nonce` fuerza una nueva apertura aunque sea la misma ruta.
   */
  viewerRequest: { path: string; nonce: number; auto?: boolean; taskId?: string } | null

  set: (patch: Partial<TasksState>) => void
}

const PINNED_KEY = 'tasks.pinned'

function readPinned(): Record<string, true> {
  try {
    const raw = localStorage.getItem(PINNED_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, true>) : {}
  } catch {
    return {}
  }
}

function writePinned(map: Record<string, true>): void {
  try {
    localStorage.setItem(PINNED_KEY, JSON.stringify(map))
  } catch {
    // sin storage
  }
}

/** Fijadas del formato antiguo (localStorage) que aún no se han migrado a main. */
const legacyPinned: Record<string, true> = readPinned()

/** `pinned` derivado: fijadas de `taskMeta` más las antiguas todavía sin migrar. */
function derivePinned(taskMeta: Record<string, TasksTaskMeta>): Record<string, true> {
  const pinned: Record<string, true> = { ...legacyPinned }
  for (const m of Object.values(taskMeta)) {
    if (m.pinned) pinned[m.sessionId] = true
    // Una tarea con metadatos de main que no está fijada manda sobre la lista antigua.
    else delete pinned[m.sessionId]
  }
  return pinned
}

const PANEL_KEY = 'tasks.panelOpen'

function readPanelOpen(): boolean {
  try {
    return localStorage.getItem(PANEL_KEY) !== '0'
  } catch {
    return true
  }
}

export function setPanelOpen(open: boolean): void {
  try {
    localStorage.setItem(PANEL_KEY, open ? '1' : '0')
  } catch {
    // sin storage
  }
  useTasks.setState({ panelOpen: open })
}

export const useTasks = create<TasksState>((set) => ({
  folders: [],
  folder: null,
  conn: null,
  client: null,
  phase: 'idle',
  error: null,
  streaming: false,
  activeTaskId: null,
  folderResume: null,
  changingApproval: false,
  returnTask: null,
  boxes: {},
  pendingApproval: null,
  todos: {},
  todoUpdates: {},
  permissions: {},
  questions: {},
  deliverables: {},
  listLoading: false,
  rootsConfirmed: null,
  fullAccess: false,
  pendingFullAccess: null,
  fullAccessInfo: null,
  computerStatus: null,
  computerChecking: false,
  lastAction: null,
  chatStatus: { state: 'idle' },
  controlStoppedAt: null,
  shortcutRegistered: null,
  draft: '',
  attachments: [],
  elements: [],
  panelOpen: readPanelOpen(),
  unseen: {},
  interrupted: {},
  pinned: readPinned(),
  project: null,
  memory: null,
  learnedMemory: null,
  projectPanelOpen: false,
  grants: null,
  accessRequest: null,
  networkBlocked: {},
  blockedApps: {},
  deleteGrant: null,
  deleteGrantBusy: false,
  sandboxDenials: {},
  denialMonitorUnavailable: {},
  approvedPlans: {},
  activity: null,
  taskMeta: {},
  folderSet: null,
  taskModel: null,
  taskVariant: null,
  taskModels: {},
  modelChanges: {},
  prefs: null,
  policy: null,
  sideChat: null,
  showArchived: false,
  listQuery: '',
  viewerRequest: null,
  autoMode: null,
  autoPending: {},
  autoNotes: {},
  autoApprovedNotice: null,
  restoreSaving: false,
  sending: false,
  awaitingSandbox: false,
  restoreWarning: {},
  restoreVersion: 0,
  restoreResult: null,
  set: (patch) => set(patch)
}))

/** Pide abrir `path` en el visor de documentos (`Deliverables.tsx`); `TasksWorkspace.tsx` lo consume. */
export function requestViewerOpen(path: string, auto = false, taskId?: string | null): void {
  // `taskId`: la tarea a la que pertenece el documento (por defecto, la activa); el visor solo se muestra en ESA tarea.
  const owner = taskId ?? useTasks.getState().activeTaskId
  useTasks.setState((s) => ({
    viewerRequest: {
      path,
      nonce: s.viewerRequest ? s.viewerRequest.nonce + 1 : 1,
      ...(auto ? { auto } : {}),
      ...(owner ? { taskId: owner } : {})
    }
  }))
}

/** Tareas a las que la app ya les abrió el visor sola (una sola vez por tarea: si la persona lo cierra, no se vuelve a abrir). */
const autoOpened = new Set<string>()

/**
 * Al terminar el turno (`session.idle`), abre en el visor el entregable principal (el documento .pdf/.docx/.xlsx/.pptx más reciente de la
 * tarea) aunque no haya salido de `write`/`edit` (`documentos_crear`, scripts de las skills por `bash`: ahí no hay ruta en el input).
 * Una vez por tarea y sin robar el foco: si el visor ya muestra algo (la persona abrió otra cosa, o se abrió solo al escribir) no hace nada,
 * y `TasksWorkspace` no cambia de pestaña si la persona está en el navegador integrado.
 */
export async function autoOpenMainDeliverable(taskId: string): Promise<void> {
  if (autoOpened.has(taskId) || !platformCaps().docViewer) return
  await refreshDeliverables(taskId)
  const st = useTasks.getState()
  if (st.activeTaskId !== taskId || st.viewerRequest || autoOpened.has(taskId)) return
  const docs = (st.deliverables[taskId] ?? []).filter((f) => !isHelperFile(f) && isViewerExt(f.path))
  if (!docs.length) return
  // La entrega es el ÚLTIMO documento creado con `documentos_crear`; sin eso, el más reciente por fecha.
  const main =
    lastCreatedDocument(useSessions.getState().messages[taskId] ?? [], docs) ?? docs.reduce((a, b) => (b.mtime > a.mtime ? b : a))
  autoOpened.add(taskId)
  requestViewerOpen(main.path, true, taskId)
}

/** El visor se cerró (botón «Cerrar» o se cambió de carpeta): nadie más tiene que hacer nada. */
export function clearViewerRequest(): void {
  useTasks.setState({ viewerRequest: null })
}

export function setProjectPanelOpen(open: boolean): void {
  useTasks.setState({ projectPanelOpen: open })
  // Al abrir el panel se relee la memoria: el agente pudo escribir `.lazunox/memoria.md` mientras estaba cerrado.
  if (open) {
    const { folder } = useTasks.getState()
    if (folder) void loadProjectAndMemory(folder)
  }
}

/** Carga proyecto + memoria (vieja y aprendida) de la carpeta actual (no bloquea la conexión si falla). */
export async function loadProjectAndMemory(folder: string): Promise<void> {
  try {
    const [project, memory, learnedMemory] = await Promise.all([
      cw('tasks:project:get', { folder }),
      cw('tasks:memory:get', { folder }),
      cw('tasks:learn:get', { folder })
    ])
    if (useTasks.getState().folder === folder) useTasks.setState({ project, memory, learnedMemory })
  } catch {
    if (useTasks.getState().folder === folder) useTasks.setState({ project: null, memory: null, learnedMemory: null })
  }
}

export async function saveMemoryNotes(content: string): Promise<void> {
  const { folder } = useTasks.getState()
  if (!folder) return
  const memory = await cw('tasks:memory:save', { folder, content })
  if (useTasks.getState().folder === folder) useTasks.setState({ memory })
}

export async function deleteMemoryNotes(): Promise<void> {
  const { folder } = useTasks.getState()
  if (!folder) return
  const memory = await cw('tasks:memory:delete', { folder })
  if (useTasks.getState().folder === folder) useTasks.setState({ memory })
}

/** Carga "Permitir borrar" de la carpeta actual (no bloquea la conexión si falla). */
export async function loadDeleteGrant(folder: string): Promise<void> {
  try {
    const allowed = await cw('tasks:deleteGrant:get', { folder })
    if (useTasks.getState().folder === folder) useTasks.setState({ deleteGrant: allowed })
  } catch {
    if (useTasks.getState().folder === folder) useTasks.setState({ deleteGrant: null })
  }
}

// ── Red de Tareas (avisos de bloqueo por tarea) ──

/**
 * Asocia un `tasks:networkBlocked` a la tarea raíz que esté trabajando en esa carpeta (la
 * activa si lo está; si no, la primera tarea raíz ocupada). Ignora eventos de otra carpeta y
 * deduplica por host dentro de la misma tarea.
 */
export function addNetworkBlocked(ev: NetworkBlockedEvent): void {
  const st = useTasks.getState()
  if (ev.folder !== st.folder) return
  const { sessions, status } = useSessions.getState()
  const isBusyRoot = (id: string | null | undefined): boolean =>
    !!id && status[id] !== undefined && status[id] !== 'idle' && !sessions[id]?.parentID
  let taskId = st.activeTaskId
  if (!isBusyRoot(taskId)) {
    const directory = sdkDirOf(st.conn, ev.folder)
    taskId =
      Object.keys(status).find((id) => status[id] !== 'idle' && !sessions[id]?.parentID && sessions[id]?.directory === directory) ?? taskId
  }
  if (!taskId) return
  const id = taskId
  useTasks.setState((s) => {
    const list = s.networkBlocked[id] ?? []
    if (list.some((b) => b.host === ev.host)) return s
    return { networkBlocked: { ...s.networkBlocked, [id]: [...list, { host: ev.host, port: ev.port, at: ev.at }] } }
  })
}

/** Marca cómo se resolvió el aviso ("Permitir esta vez"/"Permitir siempre"), sin quitar la tarjeta. */
export function resolveNetworkBlocked(taskId: string, host: string, resolved: 'once' | 'always'): void {
  useTasks.setState((s) => {
    const list = s.networkBlocked[taskId]
    if (!list) return s
    return { networkBlocked: { ...s.networkBlocked, [taskId]: list.map((b) => (b.host === host ? { ...b, resolved } : b)) } }
  })
}

/** Quita el aviso ("Mantener bloqueado" tras persistirlo, o tras "Reintentar"). */
export function dismissNetworkBlocked(taskId: string, host: string): void {
  useTasks.setState((s) => {
    const list = s.networkBlocked[taskId]
    if (!list) return s
    return { networkBlocked: { ...s.networkBlocked, [taskId]: list.filter((b) => b.host !== host) } }
  })
}

/** Fija/desfija una tarea en la barra lateral (persistido en main con `tasks:tasks:setMeta`). */
export function togglePinned(sessionID: string): void {
  void setTaskMeta(sessionID, { pinned: !isPinned(sessionID) })
}

export function isPinned(sessionID: string): boolean {
  return !!useTasks.getState().pinned[sessionID]
}

// ── Metadatos de tareas (fijadas, grupos) ──

/** Carpeta y modo de una tarea: de su sesión / metadatos, o de la conexión actual. null = desconocida. */
function taskOrigin(sessionId: string): { folder: string; fullAccess: boolean } | null {
  const st = useTasks.getState()
  const meta = st.taskMeta[sessionId]
  const dir = useSessions.getState().sessions[sessionId]?.directory
  const folder = (dir !== undefined ? hostFolderOf(st.conn, dir) : undefined) ?? meta?.folder ?? st.folder
  if (!folder) return null
  return { folder, fullAccess: meta ? meta.fullAccess : (st.conn?.fullAccess ?? false) }
}

/**
 * Cambia fijada / grupo / título de una tarea en main (`tasks:tasks:setMeta`). Actualización
 * optimista: si main falla se restaura el valor anterior y se muestra el error.
 */
export async function setTaskMeta(sessionId: string, patch: { pinned?: boolean; group?: string | null; title?: string }): Promise<void> {
  const origin = taskOrigin(sessionId)
  if (!origin) return
  const prev = useTasks.getState().taskMeta[sessionId]
  const title = (patch.title ?? prev?.title ?? useSessions.getState().sessions[sessionId]?.title ?? '').slice(0, 500)
  const optimistic: TasksTaskMeta = {
    sessionId,
    folder: origin.folder,
    fullAccess: origin.fullAccess,
    title,
    pinned: patch.pinned ?? prev?.pinned,
    group: patch.group !== undefined ? patch.group : prev?.group,
    updatedAt: Date.now()
  }
  const apply = (meta: TasksTaskMeta | undefined): void =>
    useTasks.setState((s) => {
      const taskMeta = { ...s.taskMeta }
      if (meta) taskMeta[sessionId] = meta
      else delete taskMeta[sessionId]
      return { taskMeta, pinned: derivePinned(taskMeta) }
    })
  apply(optimistic)
  try {
    const saved = await cw('tasks:tasks:setMeta', {
      sessionId,
      folder: origin.folder,
      fullAccess: origin.fullAccess,
      ...(title ? { title } : {}),
      ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
      ...(patch.group !== undefined ? { group: patch.group } : {})
    })
    apply(saved)
  } catch (err) {
    apply(prev)
    useTasks.setState({ error: errorMessage(err) })
  }
}

/** Quita los metadatos de una tarea borrada (main y estado local). */
export function forgetTaskMeta(sessionId: string): void {
  useTasks.setState((s) => {
    if (!s.taskMeta[sessionId] && !s.pinned[sessionId]) return s
    const taskMeta = { ...s.taskMeta }
    delete taskMeta[sessionId]
    delete legacyPinned[sessionId]
    return { taskMeta, pinned: derivePinned(taskMeta) }
  })
  void cw('tasks:tasks:forget', { sessionId }).catch(() => undefined)
}

let legacyMigrating = false

/**
 * Migra UNA vez las fijadas de localStorage (`tasks.pinned`) a main. Solo se migran las tareas cuya
 * carpeta se conoce (las de la conexión actual); el resto queda pendiente hasta que se conecte su
 * carpeta. Cuando no queda ninguna pendiente se borra la clave antigua.
 */
async function migrateLegacyPinned(): Promise<void> {
  if (legacyMigrating || Object.keys(legacyPinned).length === 0) return
  const { conn, taskMeta } = useTasks.getState()
  if (!conn) return
  legacyMigrating = true
  try {
    const { sessions, sessionSource } = useSessions.getState()
    for (const id of Object.keys(legacyPinned)) {
      if (taskMeta[id]) {
        delete legacyPinned[id] // main ya la conoce
        continue
      }
      const sess = sessions[id]
      if (!sess || sessionSource[id] !== conn.baseUrl || sess.directory !== sdkDirOf(conn, conn.folder)) continue
      try {
        const saved = await cw('tasks:tasks:setMeta', {
          sessionId: id,
          folder: conn.folder,
          fullAccess: conn.fullAccess,
          title: (sess.title || '').slice(0, 500),
          pinned: true
        })
        delete legacyPinned[id]
        useTasks.setState((s) => {
          const next = { ...s.taskMeta, [id]: saved }
          return { taskMeta: next, pinned: derivePinned(next) }
        })
      } catch {
        // main no disponible: se reintenta en la próxima carga
      }
    }
    if (Object.keys(legacyPinned).length === 0) {
      try {
        localStorage.removeItem(PINNED_KEY)
      } catch {
        // sin storage
      }
    } else {
      writePinned(legacyPinned)
    }
  } finally {
    legacyMigrating = false
  }
}

/** Carga los metadatos de tareas de main y migra las fijadas antiguas. */
export async function loadTaskMetas(): Promise<void> {
  try {
    const list = await cw('tasks:tasks:list')
    const taskMeta: Record<string, TasksTaskMeta> = {}
    for (const m of list) taskMeta[m.sessionId] = m
    useTasks.setState({ taskMeta, pinned: derivePinned(taskMeta) })
  } catch {
    return // sin puente o main aún sin implementar: se conserva lo local
  }
  await migrateLegacyPinned()
}

/** Marca una tarea como no leída a propósito (acción manual, además del "unseen" automático). */
export function markUnread(sessionID: string): void {
  useTasks.setState((s) => ({ unseen: { ...s.unseen, [sessionID]: true } }))
}

const LAST_FOLDER_KEY = 'tasks.lastFolder'
const FULL_ACCESS_KEY = 'tasks.fullAccess'
let stopStream: (() => void) | null = null
const questionReads = pendingReads()
const deliverablesTimers = new Map<string, ReturnType<typeof setTimeout>>()

export function rememberFolder(folder: string | null): void {
  try {
    if (folder) localStorage.setItem(LAST_FOLDER_KEY, folder)
    else localStorage.removeItem(LAST_FOLDER_KEY)
  } catch {
    // sin storage
  }
}

export function lastFolder(): string | null {
  try {
    return localStorage.getItem(LAST_FOLDER_KEY)
  } catch {
    return null
  }
}

function readFullAccessMap(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(FULL_ACCESS_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, boolean>) : {}
  } catch {
    return {}
  }
}

/** ¿El usuario eligió Control total del Mac para esta carpeta? */
export function fullAccessFor(folder: string): boolean {
  return readFullAccessMap()[folder] === true
}

export function rememberFullAccess(folder: string, fullAccess: boolean): void {
  try {
    const map = readFullAccessMap()
    if (fullAccess) map[folder] = true
    else delete map[folder]
    localStorage.setItem(FULL_ACCESS_KEY, JSON.stringify(map))
  } catch {
    // sin storage
  }
}

export function makeClient(conn: TasksConnection, replaces?: OpencodeClient | null): OpencodeClient {
  const client = createOpencodeClient({ baseUrl: conn.baseUrl, headers: { Authorization: conn.authorization } })
  if (replaces) {
    sharePermissionCycle(replaces, client)
    compartirAcuses(replaces, client)
  }
  bindPermissionCycle(client, conn)
  return client
}

function openTaskStream(client: OpencodeClient, conn: TasksConnection): void {
  const current = (): boolean => useTasks.getState().conn === conn
  stopStream = startEventStream(
    client,
    (event, directory) => {
      if (current()) handleEvent(event, directory)
    },
    {
      connection: conn,
      onOpen: () => {
        if (!current()) return
        // Solo caducan las consultas de preguntas ya iniciadas, incluso si el cliente sigue siendo el mismo.
        questionReads.reset()
        useTasks.setState({ streaming: true })
        void refreshTasks(undefined, true)
      },
      onError: () => {
        if (current()) useTasks.setState({ streaming: false })
      }
    }
  )
}

// Volver de A a B y a A también puede haber retirado el servidor original. Una generación
// detecta ese caso y los cambios de preferencias mientras `tasks:start` está en vuelo.
let fallbackRevision = 0
const staleFallbacks = new WeakSet<TasksConnection>()
const refreshingFallbacks = new WeakMap<TasksConnection, Promise<TasksConnection | null>>()

export function needsTaskFallbackRefresh(conn: TasksConnection | null): conn is TasksConnection {
  return !!conn && staleFallbacks.has(conn)
}

/** Revalida la configuración con main, que espera el fin del turno antes de sustituir el motor.
 * Cambia solo el transporte de la misma carpeta y modo, sin limpiar la tarea ni el compositor. */
export function refreshTaskFallback(conn: TasksConnection): Promise<TasksConnection | null> {
  const pending = refreshingFallbacks.get(conn)
  if (pending) return pending
  const revision = fallbackRevision
  const { folder, fullAccess } = conn
  const refresh = cw('tasks:start', { folder, fullAccess })
    .then((next) => {
      const state = useTasks.getState()
      if (state.conn !== conn || state.folder !== folder || state.phase !== 'ready') return null
      const directory = sdkDirOf(conn, folder)
      if (
        revision !== fallbackRevision ||
        next.folder !== folder ||
        next.fullAccess !== fullAccess ||
        next.sandboxed !== conn.sandboxed ||
        sdkDirOf(next, folder) !== directory
      )
        throw new Error(t('merr.engine.fallback.pending'))
      if (conn.baseUrl === next.baseUrl && conn.authorization === next.authorization) {
        staleFallbacks.delete(conn)
        return conn
      }
      const client = makeClient(next, state.client)
      stopStream?.()
      // La sesión o su consulta hija pueden recibir eventos antes de que se recargue la lista.
      useSessions.setState((s) => {
        const sessionSource = { ...s.sessionSource }
        for (const [id, source] of Object.entries(sessionSource)) {
          if (source === conn.baseUrl && s.sessions[id]?.directory === directory) sessionSource[id] = next.baseUrl
        }
        return { sessionSource, directorySource: { ...s.directorySource, [directory]: next.baseUrl } }
      })
      useTasks.setState({ conn: next, client, streaming: false, computerStatus: null, computerChecking: false })
      if (next.fullAccess) void refreshComputerStatus()
      openTaskStream(client, next)
      return next
    })
    .finally(() => refreshingFallbacks.delete(conn))
  refreshingFallbacks.set(conn, refresh)
  return refresh
}

/** Programa una recarga (con debounce) de los entregables de la tarea activa AHORA: si la persona cambia de tarea, sigue siendo la suya. */
export function scheduleDeliverablesRefresh(delay = 800): void {
  const { folder, activeTaskId: id } = useTasks.getState()
  if (!folder || !id) return
  clearTimeout(deliverablesTimers.get(id))
  deliverablesTimers.set(
    id,
    setTimeout(() => {
      deliverablesTimers.delete(id)
      if (useTasks.getState().folder === folder) void refreshDeliverables(id)
    }, delay)
  )
}

let deliverablesRequest = 0
/** Última petición aplicada por tarea: una respuesta más vieja que llega tarde no la pisa. */
const deliverablesApplied = new Map<string, number>()

export async function refreshDeliverables(sessionID?: string): Promise<void> {
  const { folder, activeTaskId } = useTasks.getState()
  const id = sessionID ?? activeTaskId
  if (!folder || !id) return
  const session = useSessions.getState().sessions[id]
  if (!session) return
  const request = ++deliverablesRequest
  try {
    // Pequeño margen por diferencias de reloj/mtime.
    const files = await cw('tasks:deliverables', { folder, since: session.time.created - 2000 })
    if (useTasks.getState().folder !== folder || (deliverablesApplied.get(id) ?? 0) > request) return
    deliverablesApplied.set(id, request)
    useTasks.setState((s) => ({ deliverables: { ...s.deliverables, [id]: files } }))
  } catch {
    // ignorar: carpeta quizá movida
  }
}

/**
 * Notificación nativa (proceso principal, ver `lib/notify.ts`): un clic restaura/enfoca la
 * ventana y reenvía `app:openTarget` (mode 'tasks', id de la tarea raíz, modo de acceso), que
 * `App.tsx` usa para cambiar de modo y seleccionar la tarea. Respeta `prefs.notify` por tipo.
 */
export type TasksNotifyKind = 'done' | 'error' | 'approval' | 'question'

export function notifyTask(sessionID: string, kind: TasksNotifyKind, title: string, body: string): void {
  const { folder, conn, prefs } = useTasks.getState()
  if (!(prefs?.notify ?? DEFAULT_TASKS_PREFS.notify)[kind]) return
  sendNotification(title, body, { mode: 'tasks', id: sessionID, directory: folder ?? undefined, fullAccess: conn?.fullAccess === true })
}

export function rootTaskId(sessionID: string): string {
  return rootOf(useSessions.getState().sessions, sessionID, 5)
}

function taskTitle(sessionID: string): string {
  return useSessions.getState().sessions[sessionID]?.title || t('tasks.ws.untitled')
}

export function clearUnseen(sessionID: string): void {
  if (!useTasks.getState().unseen[sessionID]) return
  useTasks.setState((s) => {
    const unseen = { ...s.unseen }
    delete unseen[sessionID]
    return { unseen }
  })
}

/**
 * Lo que la persona eligió en cada tarea y todavía no ha enviado. Vive fuera del estado porque cambiar de carpeta vacía `taskModels`.
 * `since`: último mensaje que había al elegir (`null` = historial sin leer; lo fija la siguiente carga). `sending`: ver `unusedPick`.
 */
const unsentPicks = new Map<string, { selection: TaskModelSelection; since: string | null; sending: boolean }>()

/** Elección sin enviar de la tarea recién cargada, o `null` si no hay o ya se usó. */
function unsentPick(sessionID: string, pickedWhileLoading: boolean): TaskModelSelection | null {
  const pick = unsentPicks.get(sessionID)
  if (!pick) return null
  const messages = useSessions.getState().messages[sessionID] ?? []
  if (pick.since === null || pickedWhileLoading) pick.since = lastUserID(messages)
  const selection = unusedPick(messages, pick.selection, pick.since, pick.sending)
  if (selection) pick.selection = selection
  else unsentPicks.delete(sessionID)
  return selection
}

/** Aplica la elección de la persona a la tarea abierta, o a la siguiente si no hay ninguna. */
function pickTaskSelection(selection: TaskModelSelection): void {
  const { activeTaskId: id, sending } = useTasks.getState()
  if (id) {
    const { messages, loaded } = useSessions.getState()
    unsentPicks.set(id, { selection, since: lastUserID(messages[id]) || (loaded[id] ? '' : null), sending })
  }
  useTasks.setState((s) => ({
    taskModel: selection.model,
    taskVariant: selection.variant,
    ...(id ? { taskModels: { ...s.taskModels, [id]: selection } } : {})
  }))
}

const taskEventListeners = new Set<(event: OcEvent, directory: string) => void>()

/**
 * Escucha los eventos del motor de la carpeta actual de Overdrive, ya aplicados al store (el recordatorio automático de
 * video, `video-reminder-tasks.ts`). Devuelve la baja.
 */
export function onTaskEvent(listener: (event: OcEvent, directory: string) => void): () => void {
  taskEventListeners.add(listener)
  return () => void taskEventListeners.delete(listener)
}

/** De una tarea detenida aquí: se rechaza, salvo que venga de un envío posterior hecho desde otra superficie. La parada global manda. */
function settleStopped(client: OpencodeClient, directory: string, p: PermissionRequest): void {
  const settle = (later: boolean): void => {
    if (!later) rejectStopped(client, directory, p.id)
    // Entra como recién llegada: vuelve a pasar por la parada global, los cierres y la conexión actual.
    else if (useTasks.getState().client === client) handleEvent({ type: 'permission.asked', properties: p } as OcEvent, directory)
  }
  const parentOf = (id: string): string | undefined => useSessions.getState().sessions[id]?.parentID
  if (fullControlStopped() || !checkLaterTurn(p, rootTaskId(p.sessionID), { client, directory, parentOf }, settle)) settle(false)
}

export function handleEvent(event: OcEvent, directory: string): void {
  const st = useTasks.getState()
  if (!st.folder || directory !== sdkDirOf(st.conn, st.folder) || !st.conn) return
  if (st.client && event.type === 'permission.asked') {
    const p = event.properties
    const cycle = permissionCycle(st.client)
    if (cycle.closed.has(p.id)) return
    if (fullControlStopped() || isStoppedRequest(st.client, p)) return settleStopped(st.client, directory, p)
  }
  if ((event.type as string) === 'session.modelo.cambiado') {
    const change = parseModelChanged((event as { properties?: unknown }).properties)
    if (!change) return
    const { sessions, sessionSource } = useSessions.getState()
    // Una sesión ajena, desconocida o hija no cambia el modelo de la tarea raíz.
    const session = sessions[change.sessionID]
    if (!session || session.directory !== directory || sessionSource[change.sessionID] !== st.conn.baseUrl) return
    if (event.id && st.modelChanges[change.sessionID]?.some((c) => c.eventID === event.id)) return
    // Si el motor no incluye la variante, se descarta el esfuerzo del modelo anterior.
    const messages = useSessions.getState().messages[change.sessionID] ?? []
    // «Solo gratis» elegido sin enviar o puesto en Ajustes para el modelo anterior. El ya enviado lo da el historial.
    const limited = (unsentPick(change.sessionID, false)?.model ?? conversationModel(change.anterior, resolveModelForMode('tasks')))
      .freeOnly
    const selection = withLimit(engineSelection(modelSelection({ model: change.nuevo }), messages), limited)
    // El motor manda sobre lo elegido sin enviar, y el límite sigue también al reabrir.
    const pick = unsentPicks.get(change.sessionID)
    if (pick || limited) unsentPicks.set(change.sessionID, { since: lastUserID(messages), sending: false, ...pick, selection })
    useTasks.setState((s) => ({
      taskModels: { ...s.taskModels, [change.sessionID]: selection },
      modelChanges: {
        ...s.modelChanges,
        [change.sessionID]: [
          ...(s.modelChanges[change.sessionID] ?? []),
          { ...change, eventID: event.id, afterUserID: modelChangeAnchor(useSessions.getState().messages[change.sessionID] ?? []) }
        ]
      },
      ...(s.activeTaskId === change.sessionID ? { taskModel: selection.model, taskVariant: selection.variant } : {})
    }))
    return
  }
  const prevRun =
    event.type === 'session.idle' || event.type === 'session.status' ? useSessions.getState().status[event.properties.sessionID] : undefined
  // Origen = servidor de esta carpeta/modo (no mezclar con sesiones de Code/Chat, B2).
  useSessions.getState().applyEvent(event, st.conn.baseUrl)
  if (st.client && (event.type === 'session.created' || event.type === 'session.updated')) {
    for (const p of Object.values(st.permissions)) {
      if (!knownTaskRoot(p.sessionID, st.conn) || !isStoppedRequest(st.client, p)) continue
      clearTaskPermission(p.id)
      rejectStopped(st.client, directory, p.id)
    }
  }
  for (const listener of taskEventListeners) {
    try {
      listener(event, directory)
    } catch {
      // un oyente con fallo no corta el resto del tratamiento del evento
    }
  }
  // Avisos: tarea terminada / necesita aprobación / error (solo tareas raíz).
  if (event.type === 'session.idle' || (event.type === 'session.status' && event.properties.status.type === 'idle')) {
    const id = event.properties.sessionID
    const isRoot = !useSessions.getState().sessions[id]?.parentID
    if (isRoot && prevRun && prevRun !== 'idle') {
      if (id !== st.activeTaskId || !document.hasFocus()) {
        useTasks.setState((s) => ({ unseen: { ...s.unseen, [id]: true } }))
      }
      const failed = useSessions.getState().errors[id]
      notifyTask(id, failed ? 'error' : 'done', failed ? t('tasks.notify.failed') : t('tasks.notify.done'), taskTitle(id))
      // El agente pudo guardar memoria (`.lazunox/memoria.md`): si el panel está cerrado se relee; si está
      // abierto no se pisa lo que el usuario esté editando.
      if (!st.projectPanelOpen) void loadProjectAndMemory(st.folder)
    }
  } else if (event.type === 'permission.asked' && !st.permissions[event.properties.id]) {
    const id = rootTaskId(event.properties.sessionID)
    // Un ayudante (subagente) pide permiso: el aviso lo dice y abre la tarea raíz.
    const sub = id !== event.properties.sessionID
    notifyTask(id, 'approval', t(sub ? 'tasks.notify.approvalSub' : 'tasks.notify.approval'), taskTitle(id))
  } else if (event.type === 'question.asked' && !st.questions[event.properties.id]) {
    const id = rootTaskId(event.properties.sessionID)
    const sub = id !== event.properties.sessionID
    notifyTask(id, 'question', t(sub ? 'tasks.notify.questionSub' : 'tasks.notify.question'), taskTitle(id))
  }
  switch (event.type) {
    case 'todo.updated': {
      const { sessionID, todos } = event.properties
      const messages = useSessions.getState().messages[sessionID] ?? []
      if (!matchesTodoTurn(event.properties, messages)) return
      const update = todoUpdate(messages, todos, 'turno' in event.properties)
      useTasks.setState((s) => ({
        todos: { ...s.todos, [sessionID]: todos },
        todoUpdates: { ...s.todoUpdates, [sessionID]: update }
      }))
      break
    }
    case 'permission.asked':
      useTasks.setState((s) => ({ permissions: { ...s.permissions, [event.properties.id]: event.properties } }))
      maybeAutoConsider(event.properties)
      break
    case 'permission.replied':
      if (st.client) closeRequest(st.client, event.properties.requestID)
      clearTaskPermission(event.properties.requestID)
      break
    case 'question.asked':
      questionReads.changed(event.properties.id)
      useTasks.setState((s) => ({
        questions: {
          ...s.questions,
          [event.properties.id]: {
            id: event.properties.id,
            sessionID: event.properties.sessionID,
            questions: event.properties.questions,
            tool: event.properties.tool
          }
        }
      }))
      break
    case 'question.replied':
    case 'question.rejected':
      clearTaskQuestion(event.properties.requestID)
      break
    case 'session.status':
      if (st.folder)
        useRejectionNotices
          .getState()
          .turnStatus(
            { mode: 'tasks', directory: st.folder, sessionID: rootTaskId(event.properties.sessionID) },
            event.properties.status.type !== 'idle'
          )
      break
    case 'session.idle':
      if (st.folder)
        useRejectionNotices
          .getState()
          .turnStatus({ mode: 'tasks', directory: st.folder, sessionID: rootTaskId(event.properties.sessionID) }, false)
      if (event.properties.sessionID === st.activeTaskId) {
        scheduleDeliverablesRefresh(300)
        void autoOpenMainDeliverable(event.properties.sessionID)
      }
      break
    case 'message.part.updated': {
      const part = event.properties.part
      // El MP4 ya está validado y publicado en la carpeta: se lista ahora, no al cerrar el turno.
      if (
        part.type === 'tool' &&
        part.sessionID === st.activeTaskId &&
        part.state.status === 'completed' &&
        /video_render$/.test(part.tool)
      )
        scheduleDeliverablesRefresh(0)
      if (st.folder && ['text', 'tool'].includes(part.type))
        useRejectionNotices.getState().turnStatus({ mode: 'tasks', directory: st.folder, sessionID: rootTaskId(part.sessionID) }, true)
      if (
        part.type === 'tool' &&
        part.sessionID === st.activeTaskId &&
        part.state.status === 'completed' &&
        ['write', 'edit', 'bash', 'patch', 'apply_patch', 'multiedit'].includes(part.tool)
      ) {
        scheduleDeliverablesRefresh()
        // Como los Artifacts de Claude: si lo que el agente acaba de terminar de escribir es un
        // documento que el visor sabe mostrar, se abre solo (sin que el usuario tenga que ir a
        // buscarlo a la lista de entregables). `bash` no trae una ruta directa en su `input`, así
        // que se deja fuera a propósito — mejor no abrir nada que abrir el archivo equivocado.
        if (part.tool !== 'bash') {
          const input = (part.state.input ?? {}) as Record<string, unknown>
          const rawPath = input.filePath ?? input.path
          const path = typeof rawPath === 'string' ? rawPath : ''
          if (path && isViewerExt(path) && platformCaps().docViewer) {
            requestViewerOpen(path, false, rootTaskId(part.sessionID))
            autoOpened.add(part.sessionID)
          }
        }
      }
      break
    }
    default:
      break
  }
}

/**
 * Quita de `useSessions.status` los estados de sesiones de OTROS servidores de Tareas (su stream ya
 * no está abierto). Las sesiones de Chat/Code (origen principal) no se tocan.
 */
function purgeForeignTasksStatus(): void {
  // F7-B14: ya no llega ningún evento de esos servidores: su historial cargado puede quedar obsoleto (y al
  // reconectar el mismo origen debe recargarse al reabrir la tarea). Las de Chat/Code (origen principal) no se tocan.
  useSessions.getState().invalidateLoaded((src) => src !== MAIN_SOURCE)
  const { status, sessionSource } = useSessions.getState()
  let changed = false
  const next: typeof status = {}
  for (const [id, run] of Object.entries(status)) {
    const src = sessionSource[id]
    if (src && src !== MAIN_SOURCE) {
      changed = true
      continue
    }
    next[id] = run
  }
  if (changed) useSessions.setState({ status: next })
}

/** Último intento de conexión: la respuesta de uno anterior ya no vale. */
let lastConnection: symbol | null = null
/** Lo que esperan quienes van al destino actual. Sobrevive a los reinicios de su motor y termina en cuanto la persona va a otro. */
let arrival: PromiseWithResolvers<void> | null = null

/**
 * Lleva a la carpeta: conecta con su servidor (sandboxeado, o de Control total si así se eligió) y abre su stream de eventos.
 * `fullAccess` por defecto = preferencia guardada de la carpeta. Devuelve si la persona sigue ahí, sin haber ido después a otro sitio:
 * solo entonces se puede abrir una tarea o dejar un borrador. No dice si conectó; eso está en `phase`.
 */
export async function connectFolder(folder: string, fullAccess = fullAccessFor(folder)): Promise<boolean> {
  const here = navigate()
  arrival?.resolve()
  arrival = null
  await reconnectFolder(folder, fullAccess)
  const now = useTasks.getState()
  return here() && !now.activeTaskId && !now.sending
}

/** Conecta con el motor de la carpeta y el modo en los que ya se está. No es navegar: quien iba a ese destino sigue con esta conexión. */
export function reconnectFolder(folder: string, fullAccess: boolean, folderResume: FolderResume | null = null): Promise<void> {
  const attempt = Symbol()
  lastConnection = attempt
  const mine = (arrival ??= Promise.withResolvers<void>())
  setTrip(mine.promise)
  const settle = (end: () => void): void => {
    // Uno sustituido no decide nada, ni aunque no conteste nunca.
    if (lastConnection !== attempt) return
    if (arrival === mine) {
      arrival = null
      setTrip(null)
    }
    end()
  }
  connectOnce(attempt, folder, fullAccess, folderResume).then(
    () => settle(mine.resolve),
    (err: unknown) => settle(() => mine.reject(err))
  )
  return mine.promise
}

async function connectOnce(attempt: symbol, folder: string, fullAccess: boolean, folderResume: FolderResume | null): Promise<void> {
  // La persona pudo cambiar de carpeta o modo, o haber otro reinicio de la misma carpeta que contestó antes: solo vale el último.
  const current = (): boolean => {
    const now = useTasks.getState()
    return lastConnection === attempt && now.folder === folder && now.fullAccess === fullAccess
  }
  stopStream?.()
  stopStream = null
  // Ya no llegan eventos de los demás servidores de Tareas: sus estados `busy` quedarían congelados
  // (y mantendrían el Mac despierto). El estado de fondo lo da el monitor de main (`activity`).
  purgeForeignTasksStatus()
  syncActivity()
  // Un reinicio de la misma carpeta y modo no se lleva lo que la persona tenía sin enviar: los archivos ya están copiados en ella.
  const { folder: lastOne, fullAccess: lastAccess, attachments, elements } = useTasks.getState()
  const unsent = lastOne === folder && lastAccess === fullAccess ? { attachments, elements } : { attachments: [], elements: [] }
  useTasks.setState({
    folder,
    fullAccess,
    computerStatus: null,
    computerChecking: false,
    lastAction: null,
    conn: null,
    client: null,
    listLoading: false,
    rootsConfirmed: null,
    phase: 'starting',
    error: null,
    awaitingSandbox: false,
    streaming: false,
    activeTaskId: null,
    folderResume,
    // Lo que espera en el otro modo de esta carpeta sigue esperando aunque haya que reintentar. Al ir a otra, espera en su tarea.
    ...(lastOne === folder ? {} : shelveWaiting(useTasks.getState())),
    pendingFullAccess: null,
    autoPending: {},
    autoNotes: {},
    todos: {},
    todoUpdates: {},
    permissions: {},
    questions: {},
    deliverables: {},
    ...unsent,
    unseen: {},
    project: null,
    memory: null,
    learnedMemory: null,
    networkBlocked: {},
    blockedApps: {},
    deleteGrant: null,
    folderSet: null,
    taskModel: null,
    taskVariant: null,
    // Reabrir una tarea muestra y usa lo elegido sin esperar a su historial.
    taskModels: Object.fromEntries([...unsentPicks].map(([id, pick]) => [id, pick.selection])),
    modelChanges: {},
    sideChat: null,
    viewerRequest: null
  })
  try {
    const revision = fallbackRevision
    const conn = await cw('tasks:start', { folder, fullAccess })
    if (!current()) return
    if (revision !== fallbackRevision) staleFallbacks.add(conn)
    const client = makeClient(conn)
    rememberFolder(conn.folder)
    useSessions.getState().setDirectorySource(sdkDirOf(conn, conn.folder), conn.baseUrl)
    useTasks.setState({ folder: conn.folder, conn, client, phase: 'ready' })
    void loadProjectAndMemory(conn.folder)
    void loadDeleteGrant(conn.folder)
    void loadFolderSet(conn.folder)
    if (conn.fullAccess) {
      void loadFullAccessInfo()
      void refreshComputerStatus()
      void syncKillState()
    }
    openTaskStream(client, conn)
    await resync()
  } catch (err) {
    // Preferencia local de Control total sin consentimiento registrado en main: volver a sandbox.
    if (fullAccess && current() && errorMessage(err).includes(FULL_ACCESS_NOT_GRANTED)) {
      rememberFullAccess(folder, false)
      // Carpeta sin autorizar para Sandbox (p. ej. la carpeta personal de Control total): no hay sandbox al que volver.
      if (!useTasks.getState().folders.some((f) => f.path === folder)) {
        clearFolder()
        useTasks.setState({ error: errorMessage(err) })
        return
      }
      return reconnectFolder(folder, false)
    }
    if (current()) {
      // Windows: si el entorno aislado necesita instalarse o actualizarse, la puerta de integridad cierra el arranque (correcto)
      // pero la causa ya la explica `SandboxSetupCard`; un banner rojo «no disponible» sería engañoso. El estado de la tarjeta
      // se consulta SIN caché; con la puerta de `setup` ya se comprobaron elevado/paquete, así que otras razones siguen con su error.
      if (!fullAccess && (await sandboxNeedsSetup())) {
        if (current()) useTasks.setState({ phase: 'idle', error: null, awaitingSandbox: true })
        return
      }
      useTasks.setState({ phase: 'error', error: errorMessage(err) })
    }
  }
}

/** Windows con aislamiento WSL: ¿el entorno está pendiente de instalar/actualizar (lo que muestra la tarjeta)? Nunca en macOS. */
async function sandboxNeedsSetup(): Promise<boolean> {
  if (platformCaps().tasksSandbox !== 'wsl') return false
  await useSandbox.getState().refresh(true)
  return useSandbox.getState().status?.state === 'needsSetup'
}

// ── Sesión de control del Mac (overlay + píldora del proceso principal) ──
let computerSession: { sessionId?: string; sessionIds?: string[]; label?: string; key?: string } = {}

/** Comunica las raíces activas del servidor local. Solo main puede decidir qué tarea tiene el control. */
function syncComputerSession(): void {
  if (!platformCaps().computer) return
  const { conn, folder, questions } = useTasks.getState()
  const { status, sessions, sessionSource } = useSessions.getState()
  const sessionIds =
    conn && folder
      ? Object.keys(status)
          .filter((id) => {
            const sess = sessions[id]
            return (
              status[id] !== 'idle' && sess?.directory === sdkDirOf(conn, folder) && !sess.parentID && sessionSource[id] === conn.baseUrl
            )
          })
          .slice(0, 128)
      : []
  const sessionId = sessionIds.at(0)
  const asking = sessionId && Object.values(questions).some((q) => rootTaskId(q.sessionID) === sessionId)
  const label = asking ? t('tasks.pill.asking', { app: DISPLAY_NAME }) : sessionId ? sessions[sessionId]?.title || undefined : undefined
  const key = sessionId ? JSON.stringify([conn?.baseUrl, folder, conn?.fullAccess, sessionIds]) : undefined
  const changedTask = computerSession.key !== key
  if (computerSession.key === key && computerSession.label === label) return
  computerSession = { sessionId, label, key, sessionIds }
  const req =
    sessionId && conn && folder ? { active: true, label, sessionId, folder, isolated: !conn.fullAccess, sessionIds } : { active: false }
  cw('computer:session', req).catch(() => undefined)
  // Una tarea que toma el relevo puede tener una pregunta anterior a su entrada al control.
  if (changedTask) queuePromptSync()
}

useSessions.subscribe((s, prev) => {
  if (s.status !== prev.status || s.sessions !== prev.sessions || s.sessionSource !== prev.sessionSource) syncComputerSession()
})
useTasks.subscribe((s, prev) => {
  if (s.conn !== prev.conn || s.client !== prev.client || s.folder !== prev.folder) questionReads.reset()
  if (s.conn !== prev.conn || s.folder !== prev.folder || s.questions !== prev.questions) syncComputerSession()
})

// ── Mantener el Mac despierto (powerSaveBlocker en main) mientras haya tareas en curso ──
let keepAwakeActive = false

/**
 * true si alguna tarea del servidor actualmente conectado está corriendo o reintentando. Solo cuenta el
 * origen actual: el resto lo cubre el monitor de main, que hace el OR con esta señal.
 */
function anyTasksTaskRunning(): boolean {
  const conn = useTasks.getState().conn
  if (!conn) return false
  const { status, sessionSource } = useSessions.getState()
  for (const id of Object.keys(status)) {
    const st = status[id]
    if ((st === 'busy' || st === 'retry') && sessionSource[id] === conn.baseUrl) return true
  }
  return false
}

function syncKeepAwake(): void {
  const active = anyTasksTaskRunning()
  if (active === keepAwakeActive) return
  keepAwakeActive = active
  cw('tasks:keepAwakeActive', { active }).catch(() => undefined)
}

useSessions.subscribe((s, prev) => {
  if (s.status !== prev.status) syncKeepAwake()
})
useTasks.subscribe((s, prev) => {
  if (s.conn !== prev.conn) syncKeepAwake()
})

/** Vuelve al estado «sin carpeta» (Sandbox pide elegir una): sin servidor, sin carpeta recordada. */
export function clearFolder(): void {
  navigate()
  disconnect()
  rememberFolder(null)
  useTasks.setState({
    folder: null,
    fullAccess: false,
    activeTaskId: null,
    folderResume: null,
    ...shelveWaiting(useTasks.getState()),
    pendingFullAccess: null,
    autoPending: {},
    autoNotes: {},
    computerStatus: null,
    computerChecking: false,
    lastAction: null,
    todos: {},
    todoUpdates: {},
    permissions: {},
    questions: {},
    deliverables: {},
    attachments: [],
    elements: [],
    project: null,
    memory: null,
    learnedMemory: null,
    networkBlocked: {},
    blockedApps: {},
    deleteGrant: null,
    folderSet: null,
    taskModel: null,
    taskVariant: null,
    taskModels: {},
    modelChanges: {}
  })
}

/** Lee (y guarda en el store) el estado de Control total de este equipo. */
export async function loadFullAccessInfo(): Promise<TasksFullAccessState | null> {
  try {
    const fullAccessInfo = await cw('tasks:fullAccess:state')
    useTasks.setState({ fullAccessInfo })
    return fullAccessInfo
  } catch {
    return null
  }
}

export function disconnect(): void {
  stopStream?.()
  stopStream = null
  purgeForeignTasksStatus()
  useTasks.setState({
    conn: null,
    client: null,
    phase: 'idle',
    listLoading: false,
    rootsConfirmed: null,
    streaming: false,
    computerChecking: false,
    computerStatus: null
  })
}

/** La conexión identifica una instancia del motor. Si se reutiliza su URL tras un reinicio, hay que volver a revisar. */
const interruptedScans = new WeakMap<TasksConnection, { checked: Set<string>; running: boolean }>()
const INTERRUPTED_MAX_SCAN = 12
const INTERRUPTED_PARALLEL = 3
const INTERRUPTED_MAX_AGE_MS = 3 * 24 * 3600_000

/** Incluye a las tareas con un ayudante activo o esperando una respuesta. */
function busyOrWaitingRoots(): Set<string> {
  const { permissions, questions, accessRequest } = useTasks.getState()
  const { sessions, status } = useSessions.getState()
  const blocked = new Set<string>()
  for (const [id, run] of Object.entries(status)) if (run !== 'idle') blocked.add(rootOf(sessions, id))
  for (const req of [...Object.values(permissions), ...Object.values(questions)]) blocked.add(rootOf(sessions, req.sessionID))
  if (accessRequest?.sessionId) blocked.add(rootOf(sessions, accessRequest.sessionId))
  return blocked
}

/**
 * F8-B32 (H6). Solo importa el último mensaje. Uno posterior de la persona, incluso sintético, invalida
 * el diagnóstico de un asistente antiguo. No descargar los historiales completos ni llenar la caché.
 */
export async function scanInterrupted(client: OpencodeClient, folder: string): Promise<void> {
  const { conn } = useTasks.getState()
  const current = (): boolean => {
    const now = useTasks.getState()
    return now.client === client && now.conn === conn && now.folder === folder
  }
  if (!conn?.baseUrl || !current()) return
  const directory = sdkDirOf(conn, folder)
  const scan = interruptedScans.get(conn) ?? { checked: new Set<string>(), running: false }
  if (scan.running) return
  interruptedScans.set(conn, scan)
  const { sessions, sessionSource } = useSessions.getState()
  const blocked = busyOrWaitingRoots()
  const now = Date.now()
  const candidates = Object.values(sessions)
    .filter(
      (s) =>
        s.directory === directory &&
        !s.parentID &&
        !isArchivedSession(s) &&
        sessionSource[s.id] === conn.baseUrl &&
        now - s.time.updated < INTERRUPTED_MAX_AGE_MS &&
        !blocked.has(s.id)
    )
    .sort((a, b) => b.time.updated - a.time.updated)
    .slice(0, INTERRUPTED_MAX_SCAN)
    .filter((s) => !scan.checked.has(s.id))
  const inspect = async (): Promise<void> => {
    while (current()) {
      const s = candidates.shift()
      if (!s) return
      const { id } = s
      const eligible = (): boolean => {
        const live = useSessions.getState()
        const task = live.sessions[id]
        return (
          current() &&
          !!task &&
          live.sessionSource[id] === conn.baseUrl &&
          task.directory === directory &&
          !task.parentID &&
          !isArchivedSession(task) &&
          task.time.updated === s.time.updated &&
          !busyOrWaitingRoots().has(id)
        )
      }
      if (!eligible()) continue
      const before = useSessions.getState().messages[id]
      const res = await client.session.messages({ sessionID: id, directory, limit: 1 }).catch(() => null)
      if (!res?.data || !eligible()) continue // La siguiente sincronización puede reintentar una lectura fallida.
      scan.checked.add(id)
      const last = res.data.at(-1)
      if (!last || !endedMidTurn([last])) continue
      const entries = useSessions.getState().messages[id]
      const tail = entries?.at(-1)
      // Un evento o una carga del historial puede haber completado el mensaje o añadido otro más reciente.
      if (tail?.info.id === last.info.id) {
        if (!endedMidTurn([tail])) continue
      } else if (entries !== before || (tail && tail.info.time.created >= last.info.time.created)) continue
      useTasks.setState((st) => ({ interrupted: { ...st.interrupted, [id]: true } }))
    }
  }
  scan.running = true
  try {
    await Promise.all(Array.from({ length: Math.min(INTERRUPTED_PARALLEL, candidates.length) }, inspect))
  } finally {
    scan.running = false
  }
}

/** Quita la marca «Interrumpida» (al continuar o cuando la tarea vuelve a trabajar). */
export function clearInterrupted(taskId: string): void {
  if (!useTasks.getState().interrupted[taskId]) return
  useTasks.setState((st) => {
    const next = { ...st.interrupted }
    delete next[taskId]
    return { interrupted: next }
  })
}

// Una tarea marcada que vuelve a estar ocupada ya no está interrumpida.
useSessions.subscribe((s, prev) => {
  if (s.status === prev.status) return
  const marked = useTasks.getState().interrupted
  for (const id of Object.keys(marked)) if (s.status[id] && s.status[id] !== 'idle') clearInterrupted(id)
})

/** Una respuesta local o por evento cuenta incluso si la lista aún no mostró la pregunta. */
export function clearTaskQuestion(id: string): void {
  questionReads.changed(id)
  useTasks.setState((s) => {
    const questions = { ...s.questions }
    delete questions[id]
    return { questions }
  })
}

async function syncQuestions(client: OpencodeClient, folder: string): Promise<void> {
  const { conn } = useTasks.getState()
  const directory = sdkDirOf(conn, folder)
  const finish = questionReads.start()
  const res = await readPending((signal) => client.question.list({ directory }, { signal })).catch(() => null)
  const now = useTasks.getState()
  const server = pendingQuestionList(res)
  const changed = finish(!!server && now.client === client && now.conn === conn && now.folder === folder)
  if (!server || !changed) return
  // Una lista paralela no es un evento. Solo se conservan los cambios locales o del flujo de esta lectura.
  const inScope = (q: QuestionRequest) => !changed.has(q.id)
  const cur = now.questions
  useTasks.setState({ questions: reconcilePending({ cur, before: cur, server: server.filter(inScope), inScope }) })
}

let listRequest = 0
let listError: { message: string; sync: boolean; valid: () => boolean } | undefined
type ResyncRead = { valid: () => boolean; active: number; applied: boolean; resume?: () => void }
let resyncRead: ResyncRead | undefined

/** Recarga la lista. Paginar nunca vuelve a consultar ni resolver permisos. */
export async function loadMoreTasks(all = false): Promise<void> {
  await refreshTasks(all)
}

export async function resync(): Promise<void> {
  await refreshTasks()
}

async function refreshTasks(more?: boolean, reconnect = false): Promise<void> {
  const { client, folder, activeTaskId, conn } = useTasks.getState()
  if (!client || !folder) return
  if (reconnect && activeTaskId) markHistoryReconnect(activeTaskId)
  const request = ++listRequest
  const current = () => {
    const state = useTasks.getState()
    return state.client === client && state.folder === folder && state.conn?.baseUrl === conn?.baseUrl
  }
  useTasks.setState({ listLoading: true })
  let reading = true
  let failedResync = false
  try {
    const directoryAtStart = sdkDirOf(conn, folder)
    const valid = () => current() && sdkDirOf(useTasks.getState().conn, folder) === directoryAtStart
    const sessions = useSessions.getState()
    if (more === undefined) {
      const attempt: ResyncRead = { valid, active: 0, applied: false }
      resyncRead = attempt
      try {
        await sessions.loadSessions(client, directoryAtStart, conn?.baseUrl, valid)
      } catch (err) {
        // Una página del mismo origen también aporta raíces completas hasta su límite.
        // Si se pidió durante esta recarga, la sincronización original aún puede continuar.
        if (!valid() || resyncRead !== attempt) throw err
        // También cuenta una búsqueda iniciada mientras esperamos otra página. La
        // primera respuesta útil desbloquea la recarga sin esperar a las más lentas.
        if (attempt.active && !attempt.applied)
          await new Promise<void>((resolve) => {
            attempt.resume = resolve
          })
        if (!valid() || resyncRead !== attempt) throw err
        if (!attempt.applied) {
          // Todas las páginas solapadas fallaron. La última paginación no sustituye
          // la sincronización pendiente, aunque su número de petición sea mayor.
          failedResync = true
          throw err
        }
      } finally {
        if (resyncRead === attempt) resyncRead = undefined
      }
    } else {
      const attempt = resyncRead?.valid() ? resyncRead : undefined
      if (attempt) attempt.active++
      try {
        if (!(await sessions.loadMoreSessions(client, directoryAtStart, conn?.baseUrl, more, valid))) return
        if (attempt) attempt.applied = true
      } finally {
        if (attempt) {
          attempt.active--
          if (!attempt.active || attempt.applied) attempt.resume?.()
        }
      }
    }
    if (!current()) return
    reading = false
    if (valid()) {
      // Una página por sí sola no recupera preguntas ni permisos perdidos.
      const resolved = more === undefined || !listError?.sync || !listError.valid()
      const cleared = resolved && useTasks.getState().error === listError?.message
      useTasks.setState({
        rootsConfirmed: { client, folder, directory: directoryAtStart, source: conn?.baseUrl },
        ...(cleared ? { error: null } : {})
      })
      if (resolved) listError = undefined
    }
    if (more !== undefined) return
    await syncRunStatus(client, folder)
    if (!current()) return
    void migrateLegacyPinned()
    // La conexión puede cambiar entre peticiones. Resolver la ruta al realizar cada llamada.
    if (useTasks.getState().client !== client) return
    const snapshot = useTasks.getState().permissions
    const directory = sdkDirOf(useTasks.getState().conn, folder)
    const perms = await readPending((signal) => client.permission.list({ directory }, { signal })).catch(() => null)
    if (!current()) return
    if (perms && !perms.error && perms.data) {
      const { closed } = permissionCycle(client)
      const permissions: Record<string, PermissionRequest> = {}
      for (const p of perms.data) {
        if (closed.has(p.id)) continue
        if (fullControlStopped() || isStoppedRequest(client, p)) {
          settleStopped(client, directory, p)
          continue
        }
        permissions[p.id] = p
      }
      // Una solicitud llegada por el stream mientras se consultaba la lista sigue vigente.
      for (const [id, p] of Object.entries(useTasks.getState().permissions)) {
        if (!snapshot[id] && !closed.has(id)) permissions[id] = p
      }
      useTasks.setState({ permissions })
    }
    await syncQuestions(client, folder)
    if (!current()) return
    void scanInterrupted(client, folder)
    if (activeTaskId && useTasks.getState().activeTaskId === activeTaskId) await loadTask(activeTaskId, false, reconnect)
  } catch (err) {
    if (current() && (request === listRequest || failedResync)) {
      const message = errorMessage(err)
      const sync = more === undefined || !!(listError?.sync && listError.valid())
      listError = reading ? { message, sync, valid: current } : undefined
      useTasks.setState({ error: message })
    }
  } finally {
    if (current() && request === listRequest) useTasks.setState({ listLoading: false })
  }
}

/**
 * Lee `session.status` del servidor y lo vuelca en `useSessions.status` (al conectar/reconectar hay
 * tareas que ya estaban trabajando y de las que no llegó ningún evento).
 */
async function syncRunStatus(client: OpencodeClient, folder: string): Promise<void> {
  const { conn } = useTasks.getState()
  const baseUrl = conn?.baseUrl
  if (!baseUrl) return
  const before = useSessions.getState().status
  const res = await readPending((signal) => client.session.status({ directory: sdkDirOf(conn, folder) }, { signal })).catch(() => null)
  const data = res?.data
  if (!data || !conn || useTasks.getState().conn !== conn) return
  recuperarCompactaciones(conn, sdkDirOf(conn, folder), data)
  // El motivo del reintento también viaja en la foto del estado (una sesión que ya reintentaba al conectar).
  for (const [sessionID, status] of Object.entries(data)) {
    if (status?.type === 'retry') noteRetryStatus({ type: 'session.status', properties: { sessionID, status } })
  }
  // F7-B10: el ámbito incluye las entradas de `status` huérfanas de este servidor y excluye lo que cambió durante la petición.
  const { sessions, sessionSource, status } = useSessions.getState()
  const scope = unchangedSince(
    runStatusScope({ sessions, sessionSource, status }, sdkDirOf(useTasks.getState().conn, folder), (src) => src === baseUrl),
    before,
    status
  )
  const next = reconcileRunStatus(status, data, scope)
  if (next) {
    const messages = interruptSettledSessions(status, next, useSessions.getState().messages)
    useSessions.setState(messages ? { status: next, messages } : { status: next })
  }
}

export async function loadTask(
  sessionID: string,
  restoreModel = false,
  reconnect = false,
  scope: 'all' | 'history' = 'all'
): Promise<void> {
  const { client, folder, conn, taskModels } = useTasks.getState()
  const selectionAtLoad = taskModels[sessionID]
  const pickAtLoad = unsentPicks.get(sessionID)
  if (!client || !folder) return
  const directory = sdkDirOf(conn, folder)
  const sessions = useSessions.getState()
  const current = (): boolean => {
    const now = useTasks.getState()
    return now.client === client && now.folder === folder && now.conn === conn
  }
  const restore = () => {
    const now = useTasks.getState()
    const unsent = unsentPick(sessionID, unsentPicks.get(sessionID) !== pickAtLoad)
    // No restaurar un snapshot anterior sobre un evento/elección manual recibido durante la carga.
    if (!now.taskModels[sessionID] || (restoreModel && now.taskModels[sessionID] === selectionAtLoad)) {
      // Manda el historial, salvo sobre lo que la persona eligió después de su último mensaje.
      const selection = unsent ?? taskModelOf(sessionID)
      if (selection)
        useTasks.setState((s) => ({
          taskModels: { ...s.taskModels, [sessionID]: selection },
          ...(s.activeTaskId === sessionID ? { taskModel: selection.model, taskVariant: selection.variant } : {})
        }))
    }
  }
  try {
    if (
      !(await sessions.loadMessages(client, sessionID, directory, {
        source: conn?.baseUrl,
        current,
        reconnect,
        follow: scope === 'history',
        restore: restoreModel ? restore : undefined
      })) ||
      !current()
    )
      return
    if (!restoreModel && !useTasks.getState().taskModels[sessionID]) restore()
    if (current() && useSessions.getState().errors[sessionID] instanceof ErrorDeHistorial) sessions.setError(sessionID, null)
    // Exportar o continuar necesita los mensajes, nunca las consultas de tareas, estado ni entregables.
    if (scope === 'history' || !current()) return
    const previousTodos = useTasks.getState().todos[sessionID]
    const { data: todos } = await client.session.todo({ sessionID, directory })
    if (!current()) return
    // Un evento recibido durante la consulta ya es más reciente que el snapshot solicitado.
    if (todos && useTasks.getState().todos[sessionID] === previousTodos)
      useTasks.setState((s) => {
        const update = s.todoUpdates[sessionID]
        return {
          todos: { ...s.todos, [sessionID]: todos },
          todoUpdates: update ? { ...s.todoUpdates, [sessionID]: { ...update, todos } } : s.todoUpdates
        }
      })
    const status = await client.session.status({ directory })
    if (!current()) return
    const st = status.data?.[sessionID]
    if (st) sessions.setStatus(sessionID, st.type === 'busy' || st.type === 'retry' ? st.type : 'idle')
  } catch (err) {
    if (!current()) return
    if (scope === 'history') throw err
    const previous = useSessions.getState().errors[sessionID]
    if (!previous || previous instanceof ErrorDeHistorial)
      sessions.setError(sessionID, err instanceof HistoryTimeoutError ? err : new ErrorDeHistorial(errorMessage(err)))
  }
  if (current()) await refreshDeliverables(sessionID)
}

// ── Kill-switch (estado en el proceso principal) ──
export function fullControlStopped(): boolean {
  const { conn, controlStoppedAt } = useTasks.getState()
  return !!conn?.fullAccess && controlStoppedAt !== null
}

function applyKillState(st: ComputerKillState): void {
  useTasks.setState({
    controlStoppedAt: st.stopped ? (st.stoppedAt ?? Date.now()) : null,
    shortcutRegistered: st.shortcutRegistered === true
  })
  // La vista de Overdrive puede estar desmontada. El permiso se invalida de todas formas.
  const { client, conn, folder, permissions } = useTasks.getState()
  if (!st.stopped || !conn?.fullAccess || !client || !folder) return
  const pending = Object.values(permissions)
  if (pending.length) stopTaskApprovals(client, new Set(pending.map((p) => rootTaskId(p.sessionID))))
  for (const p of pending) {
    clearTaskPermission(p.id)
    rejectStopped(client, sdkDirOf(conn, folder), p.id)
  }
}

// El atajo global también corta a la tarea aislada que tenía el control físico.
// Las otras sesiones conservan sus permisos, aunque compartan la carpeta o la aplicación.
function stopIsolatedControl({ at, sessionIds }: { at: number; sessionIds: string[] }): void {
  const { client, conn, permissions } = useTasks.getState()
  if (!client || !conn || conn.fullAccess) return
  const ids = new Set(sessionIds.filter((id) => knownTaskRoot(id, conn)))
  if (!ids.size) return
  stopTaskApprovals(client, ids, undefined, at)
  for (const p of Object.values(permissions)) {
    if (!ids.has(p.sessionID) && !ids.has(rootTaskId(p.sessionID))) continue
    clearTaskPermission(p.id)
    rejectStopped(client, sdkDirOf(conn, conn.folder), p.id)
  }
}

/** La continuación pendiente de lo que se está viendo: la de la tarea abierta o, en el inicio, la que se está reconectando. */
export function visibleFolderResume({
  folderResume,
  activeTaskId
}: Pick<TasksState, 'folderResume' | 'activeTaskId'>): FolderResume | null {
  return folderResume && (!activeTaskId || activeTaskId === folderResume.taskId) ? folderResume : null
}

/** Cancela la continuación pendiente. Con el motor conectado, la marca de parada descarta también un envío que se esté preparando. */
export function stopFolderResume(): void {
  const { folderResume, client } = useTasks.getState()
  if (!folderResume) return
  useTasks.setState({ folderResume: null })
  if (client) stopTaskApprovals(client, new Set([folderResume.taskId]))
}

/** Continuaciones que todavía no han nacido: la persona permitió la carpeta y main la está comprobando. */
const preparing = new Map<FolderResume, () => void>()

/** Mientras se prepara `resume`, una parada en vivo que la alcance llama a `cancel`. Devuelve cómo dejar de vigilarla. */
export function prepareFolderResume(resume: FolderResume, cancel: () => void): () => void {
  preparing.set(resume, cancel)
  return () => void preparing.delete(resume)
}

let killStateListening = false
let killStateVersion = 0

// Una tarea aislada puede tomar el control antes de que se monte la vista de Overdrive.
function listenKillState(): void {
  if (killStateListening) return
  killStateListening = true
  onTasks('computer:isolatedStopped', stopIsolatedControl)
  onTasks('computer:killState', (state) => {
    ++killStateVersion
    // Solo una parada en vivo cancela el reenvío. Leer el estado histórico no detiene una tarea nueva.
    // Detener otra tarea aislada para el control, pero no a la que se está reanudando. Con Control total cae todo.
    if (state.stopped) {
      const { folderResume, conn } = useTasks.getState()
      const reaches = ({ taskId }: FolderResume): boolean => !state.requestedBy || state.requestedBy === taskId || !!conn?.fullAccess
      if (folderResume && reaches(folderResume)) stopFolderResume()
      for (const [resume, cancel] of preparing) if (reaches(resume)) cancel()
    }
    applyKillState(state)
  })
}

/** Lee el kill-switch de main y se suscribe (una vez) a sus cambios, en cualquier vista. */
export async function syncKillState(): Promise<void> {
  listenKillState()
  await refreshKillState()
}

/** Un evento de parada recibido durante la consulta prevalece sobre la respuesta anterior. */
export async function refreshKillState(): Promise<void> {
  const version = ++killStateVersion
  const before = useTasks.getState().controlStoppedAt
  const state = await cw('computer:state').catch(() => null)
  if (state && version === killStateVersion && before === useTasks.getState().controlStoppedAt) applyKillState(state)
}

// ── Concesión por app ──

let accessRequestListening = false

/**
 * Se suscribe (una vez) a las tarjetas `request_access` del agente y a su resolución (también desde la
 * píldora: `computer:accessResolved` cierra la tarjeta de la ventana), y al estado de aprobación del
 * plan por tarea (`computer:planState`), en cualquier vista.
 */
export function syncAccessRequests(): void {
  if (accessRequestListening) return
  accessRequestListening = true
  // Ids con evento `planState` recibido durante la carga inicial: mandan sobre la lista cargada.
  const touched = new Set<string>()
  let loaded = false
  onTasks('computer:chatStatus', (chatStatus) => useTasks.setState({ chatStatus }))
  onTasks('computer:accessRequest', (req) => useTasks.setState({ accessRequest: req }))
  onTasks('computer:accessResolved', ({ id }) => {
    if (useTasks.getState().accessRequest?.id === id) useTasks.setState({ accessRequest: null })
  })
  onTasks('computer:blockedApps', ({ sessionId, apps }) => {
    // Sin sessionId no se sabe de qué tarea es: se descarta (pintarlo en la tarea activa podía mentir sobre otra tarea).
    if (!sessionId) return
    const taskId = sessionId
    useTasks.setState((s) => {
      const list = s.blockedApps[taskId] ?? []
      const fresh = apps.filter((a) => !list.some((b) => b.bundleId === a.bundleId && b.kind === a.kind))
      if (!fresh.length) return s
      // Una sola fila por app: si cambió el tipo de bloqueo, la nueva reemplaza a la anterior.
      return {
        blockedApps: { ...s.blockedApps, [taskId]: [...list.filter((b) => !fresh.some((a) => a.bundleId === b.bundleId)), ...fresh] }
      }
    })
  })
  // Al desbloquear una app en Ajustes («Bloqueadas por ti › Quitar») se retiran sus avisos de tipo «user».
  useTasks.subscribe((s, prev) => {
    if (s.grants === prev.grants || !s.grants) return
    const denied = new Set(s.grants.denied)
    const next: Record<string, BlockedAppEntry[]> = {}
    let changed = false
    for (const [id, list] of Object.entries(s.blockedApps)) {
      const keep = list.filter((b) => b.kind !== 'user' || denied.has(b.bundleId))
      if (keep.length !== list.length) changed = true
      if (keep.length) next[id] = keep
      else if (list.length) changed = true
    }
    if (changed) useTasks.setState({ blockedApps: next })
  })
  onTasks('computer:planState', ({ sessionId, approved }) => {
    if (!loaded) touched.add(sessionId)
    useTasks.setState((s) => {
      // Fin de la tarea / revocar el plan: main borra también los «No» de esa sesión, así que sus avisos de bloqueo ya no valen.
      if (!approved && s.blockedApps[sessionId]) {
        const blockedApps = { ...s.blockedApps }
        delete blockedApps[sessionId]
        const approvedPlans = { ...s.approvedPlans }
        delete approvedPlans[sessionId]
        return { blockedApps, approvedPlans }
      }
      if (!!s.approvedPlans[sessionId] === approved) return s
      const approvedPlans = { ...s.approvedPlans }
      if (approved) approvedPlans[sessionId] = true
      else delete approvedPlans[sessionId]
      return { approvedPlans }
    })
  })
  cw('computer:approvedPlans')
    .then((ids) => {
      useTasks.setState((s) => {
        const approvedPlans = { ...s.approvedPlans }
        for (const id of ids) if (!touched.has(id)) approvedPlans[id] = true
        return { approvedPlans }
      })
    })
    .catch(() => undefined)
    .finally(() => {
      loaded = true
    })
}

/** Carga la lista de apps concedidas/denegadas (pantalla de permisos). */
export async function loadGrants(): Promise<void> {
  try {
    useTasks.setState({ grants: await cw('computer:grants') })
  } catch {
    // sin puente: nada que cargar
  }
}

// ── Lote C: Modo auto (vía rápida desde `permission.asked` + estado para Ajustes/AutoModeChip) ──

export function clearTaskPermission(id: string): void {
  useTasks.setState((s) => {
    const permissions = { ...s.permissions }
    const autoPending = { ...s.autoPending }
    const autoNotes = { ...s.autoNotes }
    delete permissions[id]
    delete autoPending[id]
    delete autoNotes[id]
    return { permissions, autoPending, autoNotes }
  })
}

/** Mismo orden que en main: política, interruptor maestro y elección por conversación antes que carpeta. */
export function taskAutoEnabled(autoMode: AutoModeState | null, folder: string | null, root: string): boolean {
  const settings = autoMode?.settings
  if (autoMode?.policyDisabled || !settings?.enabled) return false
  if (settings.taskModes && Object.hasOwn(settings.taskModes, root)) return settings.taskModes[root]!
  return (!!folder && settings.folders.includes(folder)) || settings.tasks.includes(root)
}

/**
 * Vía rápida: ante un `permission.asked` con el Modo auto activo para esa carpeta/tarea, oculta la
 * tarjeta (`autoPending`) y le pide a main que la considere (`tasks:auto:consider`). Si no la
 * aprueba, la tarjeta vuelve a aparecer con normalidad.
 */
function maybeAutoConsider(perm: PermissionRequest): void {
  const { folder, conn, autoMode, policy } = useTasks.getState()
  if (!folder || !conn || policy?.disableAutoMode || !taskAutoEnabled(autoMode, folder, rootTaskId(perm.sessionID))) return
  useTasks.setState((s) => ({ autoPending: { ...s.autoPending, [perm.id]: true } }))
  const clear = (): void =>
    useTasks.setState((s) => {
      if (s.conn !== conn || !s.autoPending[perm.id]) return s
      const autoPending = { ...s.autoPending }
      delete autoPending[perm.id]
      return { autoPending }
    })
  cw('tasks:auto:consider', { folder, fullAccess: conn.fullAccess, requestId: perm.id })
    .then((r) => {
      const now = useTasks.getState()
      if (now.conn !== conn || now.permissions[perm.id]?.sessionID !== perm.sessionID) return
      // La vía rápida o el sondeo de main ya contestaron, aunque no llegue permission.replied por el stream.
      if (r.auto) {
        if (now.client) closeRequest(now.client, perm.id)
        return clearTaskPermission(perm.id)
      }
      if (r.note) useTasks.setState((s) => ({ autoNotes: { ...s.autoNotes, [perm.id]: r.note! } }))
      clear()
    })
    .catch(() => clear())
}

/** Carga el estado del Modo auto (ajustes + registro) desde main. */
export async function loadAutoMode(): Promise<void> {
  try {
    useTasks.setState({ autoMode: await cw('tasks:auto:state') })
  } catch {
    // sin puente: se conserva null (equivale a apagado)
  }
}

let autoModeSynced = false

/** Suscripción única (cualquier vista) al aviso "Aprobado por el modo auto: …" + carga inicial. */
export function syncAutoMode(): void {
  if (autoModeSynced) return
  autoModeSynced = true
  onTasks('tasks:auto:approved', (rec) => {
    useTasks.setState((s) => ({
      autoMode: s.autoMode ? { ...s.autoMode, log: [...s.autoMode.log, rec] } : s.autoMode,
      autoApprovedNotice: rec
    }))
  })
  void loadAutoMode()
}

/** Cambia los ajustes del Modo auto (interruptor maestro, carpeta, tarea o lista de apps). */
export async function setAutoModeSettings(req: {
  enabled?: boolean
  folder?: { path: string; on: boolean }
  task?: { sessionId: string; on: boolean }
  viewApps?: string[]
}): Promise<void> {
  const autoMode = await cw('tasks:auto:set', req)
  useTasks.setState({ autoMode })
}

// Guarda del LRU de `messages`: tarea activa, Consulta lateral y sesiones con permiso/pregunta pendiente
// (el store añade su raíz e hijas). Se registra al importar este módulo.
useSessions.getState().addEvictionGuard(() => {
  const { activeTaskId, sideChat, permissions, questions } = useTasks.getState()
  const ids: string[] = []
  if (activeTaskId) ids.push(activeTaskId)
  if (sideChat) {
    ids.push(sideChat.taskId)
    if (sideChat.sessionId) ids.push(sideChat.sessionId)
  }
  for (const p of Object.values(permissions)) ids.push(p.sessionID)
  for (const q of Object.values(questions)) ids.push(q.sessionID)
  return ids
})

/**
 * Conteo combinado (para el badge del Dock): tareas raíz con resultado sin ver (terminaron) o que
 * esperan algo del usuario (permiso o pregunta pendiente), sin duplicar la misma raíz.
 */
export function selectTasksAttentionCount(s: Pick<TasksState, 'unseen' | 'permissions' | 'questions'>): number {
  const ids = new Set<string>(Object.keys(s.unseen))
  for (const p of Object.values(s.permissions)) ids.add(rootTaskId(p.sessionID))
  for (const q of Object.values(s.questions)) ids.add(rootTaskId(q.sessionID))
  return ids.size
}

let computerRead = 0

/** Una comprobación al volver de Ajustes invalida las que empezaron antes, incluso si fallan después. */
export async function refreshComputerStatus(signal?: AbortSignal): Promise<void> {
  const read = ++computerRead
  const { conn } = useTasks.getState()
  const current = (): boolean => !signal?.aborted && read === computerRead && conn === useTasks.getState().conn
  useTasks.setState({ computerChecking: true })
  try {
    const status = await cw('computer:status')
    if (current()) useTasks.setState({ computerStatus: status })
  } catch {
    if (current()) {
      // El fallo del canal deja ambos permisos sin comprobar. No afirmar que el usuario los revocó.
      useTasks.setState({ computerStatus: { helperOk: false, accessibility: false, screenRecording: false, screens: [] } })
    }
  } finally {
    if (read === computerRead) useTasks.setState({ computerChecking: false })
  }
  // Solo la tarjeta del Mac solicita una confirmación tras volver de Ajustes o pulsar un botón.
  // No repetir la solicitud de permisos ni sustituir la primera lectura válida por un fallo transitorio.
  if (!signal || !current() || !conn?.fullAccess || platformCaps().computerBackend !== 'ax') return
  const first = useTasks.getState().computerStatus
  if (first && (first.location || permsStage(first) === 'ready')) return
  const timer = setTimeout(async () => {
    if (!current()) return
    const status = await cw('computer:status').catch(() => null)
    if (current() && status?.helperOk) useTasks.setState({ computerStatus: status })
  }, 1200)
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
}

// ── Estado nuevo del Lote B: actividad, carpetas, preferencias, política y modelo ──

let activitySynced = false
let viewingKey = ''

/** Avisa a main qué servidor se está mirando (no se notifica lo que el usuario ya ve). */
function reportViewing(): void {
  const { conn } = useTasks.getState()
  const key = conn ? `${conn.folder}|${conn.fullAccess}` : ''
  if (key === viewingKey) return
  viewingKey = key
  cw('tasks:viewing', conn ? { folder: conn.folder, fullAccess: conn.fullAccess } : { folder: null }).catch(() => undefined)
}

/**
 * Suscripción única a `tasks:activity` (tareas y servidores de todas las carpetas) + carga inicial de
 * actividad, metadatos de tareas, preferencias y política. También reporta `tasks:viewing` cada vez
 * que cambia la conexión. Idempotente: `connectFolder` la llama y puede llamarse desde cualquier vista.
 */
export function syncActivity(): void {
  if (activitySynced) return
  activitySynced = true
  listenKillState()
  useSettings.subscribe((next, prev) => {
    if (modelFallbackKey(next.settings.modelFallback) === modelFallbackKey(prev.settings.modelFallback)) return
    fallbackRevision++
    const { conn } = useTasks.getState()
    if (conn) staleFallbacks.add(conn)
  })
  onTasks('tasks:server', (info) => {
    const { conn, phase, sending } = useTasks.getState()
    if (sending || phase !== 'ready' || info.state !== 'ready' || !needsTaskFallbackRefresh(conn)) return
    if (conn.folder !== info.folder || conn.fullAccess !== !!info.fullAccess) return
    void refreshTaskFallback(conn).catch((err) => {
      if (useTasks.getState().conn === conn) useTasks.setState({ error: errorMessage(err) })
    })
  })
  onTasks('tasks:activity', (activity) => useTasks.setState({ activity }))
  cw('tasks:activity')
    .then((snap) => {
      // Un evento más reciente que la respuesta inicial manda.
      if ((useTasks.getState().activity?.at ?? 0) < snap.at) useTasks.setState({ activity: snap })
    })
    .catch(() => undefined)
  void loadTaskMetas()
  void loadTasksPrefs()
  void loadPolicy()
  syncAutoMode()
  useTasks.subscribe((s, prev) => {
    if (s.conn !== prev.conn) reportViewing()
  })
  reportViewing()
}

/** Carga carpeta principal, vinculadas y de confianza de `folder` (y si el servidor ya las aplicó). */
export async function loadFolderSet(folder: string): Promise<void> {
  try {
    const folderSet = await cw('tasks:folders:get', { folder })
    if (useTasks.getState().folder === folder) useTasks.setState({ folderSet })
  } catch {
    if (useTasks.getState().folder === folder) useTasks.setState({ folderSet: null })
  }
}

export async function loadTasksPrefs(): Promise<void> {
  try {
    useTasks.setState({ prefs: await cw('tasks:prefs:get') })
  } catch {
    // sin puente: se usan los valores por defecto
  }
}

export async function saveTasksPrefs(patch: Partial<TasksPrefs>): Promise<void> {
  const req: {
    autoArchiveDays?: number
    idleStopMinutes?: number
    stallWarnMinutes?: number
    maxServers?: number
    notify?: Partial<TasksPrefs['notify']>
  } = {}
  if (patch.autoArchiveDays !== undefined) req.autoArchiveDays = patch.autoArchiveDays
  if (patch.idleStopMinutes !== undefined) req.idleStopMinutes = patch.idleStopMinutes
  if (patch.stallWarnMinutes !== undefined) req.stallWarnMinutes = patch.stallWarnMinutes
  if (patch.maxServers !== undefined) req.maxServers = patch.maxServers
  if (patch.notify !== undefined) req.notify = patch.notify
  const prefs = await cw('tasks:prefs:set', req)
  useTasks.setState({ prefs })
}

export async function loadPolicy(): Promise<void> {
  try {
    useTasks.setState({ policy: await cw('tasks:policy') })
  } catch {
    // sin puente: sin política
  }
}

/** Modelo persistido por el motor: último usuario (también sintético), antes que el de creación de la sesión. */
export function taskModelOf(sessionID: string): TaskModelSelection | null {
  const st = useSessions.getState()
  const restored = restoredSelection(st.messages[sessionID] ?? [])
  if (restored) return restored
  const m = st.sessions[sessionID]?.model
  return m ? { model: { providerID: m.providerID, modelID: m.id }, variant: m.variant ?? null } : null
}

/**
 * Elección vigente de una tarea, abierta o no: la que usa su siguiente mensaje, con el límite «solo gratis» de Ajustes si usa ese mismo
 * modelo. `null` = ni elección ni historial.
 */
export function taskSelection(sessionID: string): TaskModelSelection | null {
  const { activeTaskId, taskModel, taskVariant, taskModels } = useTasks.getState()
  const own =
    activeTaskId === sessionID && taskModel ? { model: taskModel, variant: taskVariant } : (taskModels[sessionID] ?? taskModelOf(sessionID))
  return own && { ...own, model: conversationModel(own.model, resolveModelForMode('tasks')) }
}

/** ¿Se conoce ya la elección de la tarea? Falso recién abierta, hasta leer su historial. */
export function taskSelectionKnown(sessionID: string): boolean {
  const { activeTaskId, taskModel, taskModels } = useTasks.getState()
  return !!taskModels[sessionID] || (activeTaskId === sessionID && !!taskModel) || !!useSessions.getState().loaded[sessionID]
}

/**
 * `taskSelection` para enviar: si aún no se conoce, espera al historial. Sin él no se sabe qué modelo ni qué límite tenía, y usar el del
 * modo sería usar lo elegido en otra tarea: lanza y no debe salir nada.
 */
export async function readyTaskSelection(sessionID: string): Promise<TaskModelSelection | null> {
  if (!taskSelectionKnown(sessionID)) await loadTask(sessionID, true)
  if (!taskSelectionKnown(sessionID)) throw new Error(t('tasks.act.serverNotReady'))
  return taskSelection(sessionID)
}

export function hasTaskModel(): boolean {
  const { activeTaskId, taskModel } = useTasks.getState()
  return !!taskModel || !!(activeTaskId && taskSelection(activeTaskId)?.model)
}

/** Modelo de la tarea abierta o, si no se conoce o no hay ninguna, el configurado para el modo Tareas. */
export function currentTasksModel(): ModelRef {
  const { activeTaskId, taskModel } = useTasks.getState()
  return (activeTaskId && taskSelection(activeTaskId)?.model) || conversationModel(taskModel, resolveModelForMode('tasks'))
}

/** Esfuerzo (variante) elegido para la tarea; undefined = el predeterminado del modelo. */
export function currentTasksVariant(): string | undefined {
  const { activeTaskId, taskVariant } = useTasks.getState()
  const own = activeTaskId ? taskSelection(activeTaskId) : null
  return (own ? own.variant : taskVariant) ?? undefined
}

/**
 * Elige el modelo de la tarea y lo recuerda como modelo del modo Tareas (`modelsByMode.tasks`).
 * NUNCA toca `settings.defaultModel` (es el de Chat). Si cambia de modelo, se descarta el esfuerzo.
 */
export function setTaskModel(m: ModelRef): void {
  if (deferTaskChangeFor(useTasks, () => setTaskModel(m), false, true)) return
  pickTaskSelection({ model: m, variant: sameModel(currentTasksModel(), m) ? (currentTasksVariant() ?? null) : null })
  setModeModel('tasks', m)
}

export function setTaskVariant(v: string | null): void {
  if (deferTaskChangeFor(useTasks, () => setTaskVariant(v))) return
  const wanted = currentTasksModel()
  pickTaskSelection({
    model: currentAiGate(wanted, { strict: true, automatic: !hasTaskModel() && automaticMode('tasks') }).effective ?? wanted,
    variant: v
  })
}

/** ¿La tarea está usando el Mac ahora? (Control total, corriendo y con una acción de hace < 15 s.) */
export function isUsingComputer(taskId: string): boolean {
  const { conn, lastAction } = useTasks.getState()
  if (!conn?.fullAccess || !lastAction) return false
  const run = useSessions.getState().status[taskId]
  return !!run && run !== 'idle' && Date.now() - lastAction.at < 15_000
}

/** ¿Hay un plan esperando la aprobación del usuario para esta tarea? */
export function isPlanPending(taskId: string): boolean {
  const req = useTasks.getState().accessRequest
  return !!req?.plan && req.sessionId === taskId
}

// Si el modelo del modo Tareas cambia desde fuera del selector (Ajustes › Modelos), una tarea nueva lo toma: se descarta el
// modelo/esfuerzo en memoria. Dentro de una tarea abierta manda el modelo de la tarea.
useExtrasPrefs.subscribe((s, prev) => {
  const next = s.prefs.modelsByMode.tasks
  if (next === prev.prefs.modelsByMode.tasks || sameModel(next, prev.prefs.modelsByMode.tasks)) return
  const st = useTasks.getState()
  if (st.activeTaskId || sameModel(st.taskModel, next)) return
  useTasks.setState({ taskModel: null, taskVariant: null })
})

type PromptState = Pick<TasksState, 'permissions' | 'questions' | 'autoPending'>

/** Solo las tarjetas que esperan a la persona. El Modo auto puede seguir evaluando un permiso. */
function pendingPrompts(s: PromptState): (PermissionRequest | QuestionRequest)[] {
  return [...Object.values(s.permissions).filter((p) => !s.autoPending[p.id]), ...Object.values(s.questions)]
}

export function pendingPromptCount(s: PromptState): number {
  return pendingPrompts(s).length
}

type PromptByTask = Map<string, { conn: TasksConnection; requestId: string; active: boolean }>
let visiblePrompts: PromptByTask = new Map()
let promptSyncQueued = false

function promptsByTask(s: TasksState): PromptByTask {
  const next: PromptByTask = new Map()
  const { conn, folder } = s
  if (!conn || !folder || conn.folder !== folder) return next
  const { sessions, sessionSource } = useSessions.getState()
  const directory = sdkDirOf(conn, folder)
  const current = (id: string): boolean => sessionSource[id] === conn.baseUrl && sessions[id]?.directory === directory
  for (const req of pendingPrompts(s)) {
    const sessionId = rootTaskId(req.sessionID)
    if (!current(req.sessionID) || !current(sessionId) || sessions[sessionId]?.parentID) continue
    // Conserva la tarjeta en curso si hay varias en el mismo chat. Al contestarla se anuncia la siguiente.
    if (!next.has(sessionId) || visiblePrompts.get(sessionId)?.requestId === req.id)
      next.set(sessionId, { conn, requestId: req.id, active: computerSession.sessionIds?.includes(sessionId) ?? false })
  }
  return next
}

function syncPromptVisibility(): void {
  promptSyncQueued = false
  if (!platformCaps().computer) {
    visiblePrompts.clear()
    return
  }
  // Solo main sabe qué tarea controla la pantalla, también cuando el chat tiene acceso aislado por app.
  const next = promptsByTask(useTasks.getState())
  for (const [sessionId, { conn, requestId, active }] of next) {
    const previous = visiblePrompts.get(sessionId)
    if (previous?.conn === conn && previous.requestId === requestId && (!active || previous.active)) continue
    void cw('computer:promptVisible', { visible: true, sessionId }).catch(() => undefined)
  }
  for (const sessionId of visiblePrompts.keys()) {
    if (!next.has(sessionId)) void cw('computer:promptVisible', { visible: false, sessionId }).catch(() => undefined)
  }
  visiblePrompts = next
}

// `permission.asked` guarda el permiso y `maybeAutoConsider` lo marca después, en el mismo turno.
// Leer el estado definitivo evita abrir y volver a ocultar la ventana durante esa evaluación.
function queuePromptSync(): void {
  if (promptSyncQueued) return
  promptSyncQueued = true
  queueMicrotask(syncPromptVisibility)
}

useTasks.subscribe((s, prev) => {
  if (
    s.conn !== prev.conn ||
    s.folder !== prev.folder ||
    s.permissions !== prev.permissions ||
    s.questions !== prev.questions ||
    s.autoPending !== prev.autoPending
  )
    queuePromptSync()
})
useSessions.subscribe((s, prev) => {
  // El vínculo de un ayudante con su tarea puede llegar después de la pregunta.
  if ((s.sessions !== prev.sessions || s.sessionSource !== prev.sessionSource) && pendingPromptCount(useTasks.getState())) queuePromptSync()
})
