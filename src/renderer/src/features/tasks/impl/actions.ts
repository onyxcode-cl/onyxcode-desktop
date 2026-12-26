import { verifyTaskFree } from './free-price'
import { deferTaskChange } from './working-change'
import { faseCompactacion, iniciarCompactacion, prepararEnvioCompactado } from '../../../lib/compactacion'
/** Acciones del modo Tareas (carpetas, tareas, permisos). */
import { useRejectionNotices, rejectedPermissionDetail } from '../../../stores/rejection-notices'
import type { PasteRejected } from '@shared/paste-files'
import { subcommandRules } from '@shared/auto-review'
import type { PermissionRequest } from '@opencode-ai/sdk/v2/client'
import { getLang, t } from '@shared/i18n'
import { isProtectedPermission } from '@shared/protected-path'
import { TASKS_TERMS } from '@shared/tasks-glossary'
import { type AccessDecision, type TasksConnection, type TasksFolderSet, type FolderAccessMode } from '@shared/ipc-tasks'
import { COMPUTER_AGENT_ID, TASKS_AGENT_ID } from '@shared/agents'
import { buildTasksSystemPrompt } from '@shared/tasks-prompt'
import { videoEffort, withVideoPrompt } from '@shared/video-intent'
import { isRemoteSurface, platformCaps } from '../../../lib/platform'
import { formatForPrompt } from '@shared/memory-format'
import { sandboxSendBlocked } from '@shared/sandbox-providers'
import { NO_AI_ERROR } from '@shared/ai-errors'
import type { ModelRef } from '@shared/types'
import { sameModel, turnVariant } from '@shared/model-change'
import type { ApprovalMode } from '@shared/approval-mode'
import { confirmDialog } from '../../../components/ConfirmDialog'
import { compactLimitBody, freeRequestParts, lastLimitMessage } from '@shared/free-request'
import { currentAiGate } from '../../../lib/ai-gate'
import { latenciaAdmision, latenciaEnvio } from '../../../lib/latencia'
import type { VideoReminderRequest } from '../../../lib/video-reminder'
import { errorMessage } from '../../../lib/opencode'
import { useServer } from '../../../stores/server'
import { useSessions } from '../../../stores/sessions'
import { isChildRequest, liveBackgroundChildIds } from '../../code/impl/child-sessions'
import { useSettings } from '../../../stores/settings'
import { chosenWithoutLimit, conversationModel, resolveModelForMode, trackModelPicks } from '../../settings/preferences'
import { useUi } from '../../../stores/ui'
import { catalogModel } from '../../../stores/providers'
import { cw, hasTasksBridge } from '../bridge'
import { forgetChatSession } from './chatIndex'
import { ensureFolderReadable } from '../../code/impl/folder-access'
import { isChatFolderPath, rememberTaskMode, setConversationAuto, taskApprovalMode, useUnified } from './unified'
import type { PickedElement } from '@shared/ipc-browser'
import { addElementAttachment, elementPartsOf, makeElementAttachment, type ElementInclude } from '../../browser/element-context'
import { stopPicking } from '../../browser/pick-state'
import { folderModeLabel } from './folder-mode'
import { failedText, firstPoint, notCopiedWarningText, pickPointForMessage, restoreWarningText, type RestoreResult } from './restore-logic'
import {
  clearFolder,
  clearUnseen,
  connectFolder,
  currentTasksModel,
  currentTasksVariant,
  disconnect,
  forgetTaskMeta,
  fullAccessFor,
  lastFolder,
  loadFullAccessInfo,
  loadGrants,
  loadProjectAndMemory,
  loadTask,
  needsTaskFallbackRefresh,
  refreshComputerStatus,
  refreshTaskFallback,
  rememberFolder,
  rememberFullAccess,
  rootTaskId,
  setTaskMeta,
  taskModelOf,
  useTasks
} from './store'
import { markFirstStepDone } from '../../../stores/first-steps'
import { sdkDir, showPath } from './conn-paths'
import {
  CREATE_SKILL_PROMPT,
  buildContinuationPrompt,
  firstUserPrompt,
  lastUserPrompt,
  buildSideChatSystem,
  splitAttachments
} from './transcript'
import { runExportAction, type ExportAction } from '../../../components/ExportConversation'
import { entriesToExportDoc } from '../../../lib/conversation/export'
import { folderRequestPaths, isArchivedSession, rememberablePatterns } from './util'

// ── Red de Tareas (aviso "Se bloqueó el acceso a…") ──

/** Tras permitir un host, reanuda la tarea: la abre (si no es la activa) y le pide que reintente. */
export async function retryAfterNetworkAllow(taskId: string, host: string): Promise<void> {
  if (useTasks.getState().activeTaskId !== taskId) await openTask(taskId)
  await sendToTask(`Reintenta, ya tienes acceso a ${host}`, currentTasksModel()) // i18n-ignore: prompt al agente (se queda en español)
}

// ── "Permitir borrar" (Seatbelt: file-write-unlink) ──

export type DeleteGrantScope = { folder: string | null; conn: TasksConnection | null }

/**
 * Concede/retira "Permitir borrar" para la carpeta del botón pulsado. El proceso principal reinicia el
 * servidor sandboxeado para que el nuevo perfil Seatbelt tome efecto: si estaba en modo sandbox,
 * reconectamos (nuevo cliente/URL) y la tarea activa queda cerrada — el usuario debe reabrirla y
 * pedirle al agente que continúe.
 */
export async function setDeleteGrantAllowed(allowed: boolean, scope: DeleteGrantScope): Promise<void> {
  const { folder, conn } = scope
  const current = useTasks.getState()
  // El destino viene del botón renderizado; nunca se sustituye por la carpeta global tras navegar.
  if (!folder || current.folder !== folder || current.conn !== conn) throw new Error(t('tasksComputer.delete.changed'))
  useTasks.setState({ deleteGrantBusy: true })
  try {
    const now = await cw('tasks:deleteGrant:set', { folder, allowed })
    if (useTasks.getState().folder !== folder || useTasks.getState().conn !== conn) throw new Error(t('tasksComputer.delete.changed'))
    useTasks.setState({ deleteGrant: now })
    if (conn && !conn.fullAccess) await connectFolder(folder, false)
  } finally {
    useTasks.setState({ deleteGrantBusy: false })
  }
}

/** Agente a usar según el servidor conectado. */
export function currentAgent(): string {
  return useTasks.getState().conn?.fullAccess ? COMPUTER_AGENT_ID : TASKS_AGENT_ID
}

export async function loadFolders(): Promise<void> {
  try {
    useTasks.setState({ folders: await cw('tasks:listFolders') })
  } catch (err) {
    useTasks.setState({ error: errorMessage(err) })
  }
}

// Restaurar la carpeta previa solo si no hay otro envío ni una conexión en curso.
export async function restoreTasksFolder(): Promise<void> {
  await loadFolders()
  void loadFullAccessInfo()
  const st = useTasks.getState()
  if (st.sending || st.phase === 'starting') return
  if (st.folder) {
    if (st.phase !== 'ready') await selectFolder(st.folder)
    return
  }
  const last = lastFolder()
  if (last && st.folders.some((f) => f.path === last)) await selectFolder(last)
}

/** Abre el diálogo nativo; si la carpeta ya está autorizada, conecta; si no, pide confirmación. */
export async function chooseFolder(): Promise<void> {
  const picked = await cw('tasks:pickFolder')
  if (!picked) return
  await connectChosenFolder(picked)
}

/**
 * ¿Deja macOS leer esta carpeta? Si la persona dijo «No permitir» antes, vuelve a pedir el permiso (borra esa decisión de Lazunox y
 * de su motor y macOS pregunta otra vez) y, si sigue negado, deja la tarjeta «macOS no dejó a Lazunox leer esta carpeta» (Tareas).
 * `passive` (reintento tras «Volver a preguntar») no vuelve a borrar nada. Falla abierto fuera de macOS y ante errores propios.
 */
export async function ensureTasksFolderReadable(dir: string, opts: { passive?: boolean } = {}): Promise<boolean> {
  return ensureFolderReadable(dir, { reask: !opts.passive, owner: 'tasks' })
}

/** Elegir una carpeta ya conocida de la lista: antes se comprueba el permiso de macOS (acción de la persona). */
export async function selectFolderChecked(folder: string): Promise<void> {
  if (!(await ensureTasksFolderReadable(folder))) return
  await selectFolder(folder)
}

/** Reintento desde la tarjeta de permisos de macOS (Tareas): vuelve al mismo camino que «Elegir carpeta». */
export async function reopenBlockedFolder(dir: string, opts: { passive?: boolean } = {}): Promise<void> {
  await connectChosenFolder(dir, opts)
}

async function connectChosenFolder(picked: string, opts: { passive?: boolean } = {}): Promise<void> {
  useTasks.setState({ error: null })
  if (!(await ensureTasksFolderReadable(picked, opts))) return
  const { folders } = useTasks.getState()
  if (folders.some((f) => f.path === picked)) await selectFolder(picked)
  else useTasks.setState({ pendingApproval: picked })
}

/**
 * Una carpeta arrastrada a la ventana de Tareas: main la valida igual que cualquier otra (`tasks:folders:check`: política, unidades,
 * carpetas prohibidas) y sigue el MISMO camino que «Elegir carpeta» — si ya estaba autorizada se conecta, y si no se pide la confirmación
 * de siempre. En Control total solo cambia la carpeta de trabajo, como hace el selector.
 */
export async function dropFolder(path: string): Promise<void> {
  if (!path) return
  try {
    const chk = await cw('tasks:folders:check', { path })
    if (!chk.ok) {
      useTasks.setState({ error: chk.reason ?? t('tasks.act.cannotAddFolder') })
      return
    }
    if (useTasks.getState().conn?.fullAccess) {
      useTasks.setState({ error: null })
      rememberFullAccess(chk.normalized, true)
      await connectFolder(chk.normalized, true)
      return
    }
    await connectChosenFolder(chk.normalized)
  } catch (err) {
    useTasks.setState({ error: errorMessage(err) })
  }
}

/** Modo unificado: «Seguir en otra carpeta…» espera la aprobación de una carpeta nueva con el borrador a dejar. */
let continuation: { draft: string } | null = null

/** Conecta la carpeta aislada, abre una tarea nueva vacía y deja el borrador (si lo hay) sin enviarlo. El chat anterior no se toca. */
async function finishContinue(path: string, draft: string): Promise<void> {
  useUnified.setState({ wantAuto: false })
  await connectFolder(path, false)
  newTask()
  useTasks.setState({ draft })
}

/**
 * Modo unificado, chat ya abierto: un chat nunca cambia de carpeta. Abre el selector del sistema (mismos consentimientos que el inicio)
 * y en la carpeta elegida empieza una tarea NUEVA con el último mensaje del usuario como borrador. Cancelar no hace nada.
 */
export async function continueInOtherFolder(): Promise<void> {
  const st = useTasks.getState()
  const draft = st.activeTaskId ? lastUserPrompt(useSessions.getState().messages[st.activeTaskId] ?? []) : ''
  try {
    const picked = await cw('tasks:pickFolder')
    if (!picked) return
    useTasks.setState({ error: null })
    if (useTasks.getState().folders.some((f) => f.path === picked)) await finishContinue(picked, draft)
    else {
      continuation = { draft }
      useTasks.setState({ pendingApproval: picked })
    }
  } catch (err) {
    useTasks.setState({ error: errorMessage(err) })
  }
}

export async function approvePending(): Promise<void> {
  const folder = useTasks.getState().pendingApproval
  if (!folder) return
  useTasks.setState({ error: null })
  try {
    const approved = await cw('tasks:approveFolder', { folder })
    useTasks.setState({ pendingApproval: null })
    await loadFolders()
    if (continuation) {
      const c = continuation
      continuation = null
      await finishContinue(approved.path, c.draft)
    } else await selectFolder(approved.path)
  } catch (err) {
    useTasks.setState({ pendingApproval: null, error: errorMessage(err) })
  }
}

export function cancelPending(): void {
  continuation = null
  useTasks.setState({ pendingApproval: null })
}

export async function selectFolder(folder: string): Promise<void> {
  // La elección del borrador se conserva, pero no se habilita la aprobación para toda la carpeta.
  const st = useTasks.getState()
  if (st.folder === folder && st.phase === 'ready' && st.fullAccess === fullAccessFor(folder)) return
  await connectFolder(folder)
}

/**
 * Modo unificado: al enviar el primer mensaje sin carpeta, main crea una carpeta propia del chat (ya aprobada) y se conecta en
 * modo aislado. Los permisos se guardan al tener un ID de conversación, nunca en esta carpeta.
 */
export async function openChatFolder(): Promise<string | null> {
  const origin = useTasks.getState()
  const created = await cw('tasks:chatFolder:create')
  await loadFolders()
  const now = useTasks.getState()
  if (now.folder !== origin.folder || now.activeTaskId !== origin.activeTaskId || now.conn !== origin.conn) return null
  useUnified.setState({ chatFolder: created.path })
  await connectFolder(created.path, false)
  const connected = useTasks.getState()
  if (connected.folder && (connected.folder !== created.path || connected.activeTaskId)) return null
  return created.path
}

/**
 * Antes de enviar desde el inicio: ¿hay carpeta lista? Sin modo unificado, sin carpeta se abre el selector (devuelve false).
 * Con modo unificado se crea la carpeta propia del chat; si falla, lanza un error en español llano (el texto escrito se conserva).
 */
export async function ensureFolderForSend(): Promise<boolean> {
  const ok = await prepareFolderForSend()
  // 1.8.18: si la carpeta no pudo arrancar (p. ej. `.lazunox/trabajo` es un acceso directo), el aviso rojo de la pantalla ya trae el motivo
  // claro. Seguir con el envío solo añadía un segundo cartel opaco («Algo salió mal / El servidor de las tareas no está listo»).
  return ok && useTasks.getState().phase !== 'error'
}

async function prepareFolderForSend(): Promise<boolean> {
  const folder = useTasks.getState().folder
  if (!useUnified.getState().on) {
    if (folder) return true
    await chooseFolder()
    return false
  }
  if (folder) return true
  try {
    return (await openChatFolder()) !== null
  } catch (err) {
    throw new Error(t('tasksComputer.unified.chatFolderError', { detail: errorMessage(err) }))
  }
}

/** El diálogo de trabajo en curso también permite reemplazar una elección aplazada por el valor actual. */
export async function selectTaskApproval(mode: ApprovalMode): Promise<void> {
  const state = useTasks.getState()
  if (state.sending || state.changingApproval || state.pendingFullAccess || state.phase === 'starting') return
  if (mode === 'auto' && (state.autoMode?.policyDisabled || state.policy?.disableAutoMode)) return
  if (mode === 'bypass' && (!platformCaps().computer || state.fullAccessInfo?.disabled || state.policy?.disableFullAccess)) return
  const current = taskApprovalMode(state, useUnified.getState())
  if (deferTaskChange(() => selectTaskApproval(mode), mode === current) || mode === current) return
  // En el modo unificado se sale del aislamiento y se confirma cada vez, como en Ajustes. En el antiguo el consentimiento es único.
  if (mode === 'bypass') return setAccessMode(true, false, undefined, useUnified.getState().on)
  const on = mode === 'auto'
  if (current === 'bypass') return setAccessMode(false, false, on)
  useTasks.setState({ changingApproval: true })
  try {
    await chooseIsolatedAuto(on)
  } catch (err) {
    useTasks.setState({ error: errorMessage(err) })
  } finally {
    useTasks.setState({ changingApproval: false })
  }
}

async function chooseIsolatedAuto(on: boolean): Promise<void> {
  const { activeTaskId, conn, folder } = useTasks.getState()
  if (conn?.fullAccess) return
  if (activeTaskId) {
    await setConversationAuto(activeTaskId, on)
    const now = useTasks.getState()
    if (now.conn !== conn || now.folder !== folder || now.activeTaskId !== activeTaskId || now.autoMode?.policyDisabled) return
  }
  rememberTaskMode(on)
}

/** Cambiar de servidor no mueve sesiones ni envía mensajes. Solo se reabre una conversación en su propio servidor. */
async function switchTaskServer(folder: string, fullAccess: boolean): Promise<boolean> {
  const { activeTaskId, draft, attachments, elements, returnTask, folders, fullAccess: wasFull } = useTasks.getState()
  const restore = returnTask?.folder === folder && returnTask.fullAccess === fullAccess ? returnTask : null
  const previous =
    activeTaskId || (restore && (draft || attachments.length || elements.length))
      ? { folder, fullAccess: wasFull, activeTaskId, draft, attachments, elements }
      : null
  if (previous || restore) useTasks.setState({ draft: '' })
  rememberFullAccess(folder, fullAccess)
  if (!fullAccess && !folders.some((f) => f.path === folder)) {
    // La carpeta de trabajo de Acceso completo no implica autorización para el entorno aislado.
    clearFolder()
    useTasks.setState({ returnTask: previous })
    return true
  }
  await connectFolder(folder, fullAccess)
  const now = useTasks.getState()
  if (now.folder !== folder || now.activeTaskId || now.sending) return false
  // Si main rechazó el acceso y connectFolder volvió al entorno de origen, recupera ese mismo hilo.
  const returned = now.fullAccess !== fullAccess
  const resume = returned ? previous : restore
  useTasks.setState({ returnTask: returned ? null : previous })
  if (now.phase !== 'ready' || !now.conn || now.conn.fullAccess !== now.fullAccess) return false
  if (resume?.activeTaskId) {
    const id = resume.activeTaskId
    const { sessions, sessionSource } = useSessions.getState()
    const task = sessions[id]
    if (task && sessionSource[id] === now.conn.baseUrl && task.directory === sdkDir(folder) && !isArchivedSession(task)) {
      useTasks.setState({ draft: resume.draft, attachments: resume.attachments, elements: resume.elements })
      await openTask(id)
      const after = useTasks.getState()
      return !returned && after.conn === now.conn && after.activeTaskId === id
    }
  } else if (resume) {
    useTasks.setState({ draft: resume.draft, attachments: resume.attachments, elements: resume.elements })
  }
  return !returned
}

/**
 * El consentimiento de Acceso completo sigue siendo por equipo y solo lo registra main. Con `ask` (el selector de permisos) el cambio se
 * confirma siempre: sin consentimiento, con su diálogo; con él ya dado, con una confirmación corta, porque se pierde el aislamiento.
 */
export async function setAccessMode(fullAccess: boolean, confirmed = false, isolatedAuto?: boolean, ask = false): Promise<void> {
  if (deferTaskChange(() => setAccessMode(fullAccess, confirmed, isolatedAuto, ask))) return
  const origin = useTasks.getState()
  if (origin.changingApproval || origin.sending) return
  useTasks.setState({ changingApproval: true })
  try {
    if (!fullAccess) {
      const { folder } = origin
      if (!folder) return
      disconnect()
      const failure = await cw('tasks:revokeFullAccess', { folder }).then(
        () => null,
        (err: unknown) => errorMessage(err)
      )
      const now = useTasks.getState()
      if (now.folder !== folder || now.conn || now.activeTaskId !== origin.activeTaskId) return
      const ready = await switchTaskServer(folder, false)
      if (ready && isolatedAuto !== undefined) await chooseIsolatedAuto(isolatedAuto)
      if (failure && useTasks.getState().folder === folder) useTasks.setState({ error: failure })
      return
    }

    const current = (): boolean => {
      const now = useTasks.getState()
      return now.conn === origin.conn && now.folder === origin.folder && now.activeTaskId === origin.activeTaskId
    }
    const info = (await loadFullAccessInfo()) ?? origin.fullAccessInfo
    if (!current()) return
    if (!info) throw new Error(t('tasks.ws.noFull'))
    const target = origin.folder ?? info.workspace
    if (info.disabled || origin.policy?.disableFullAccess) throw new Error(t('merr.task.orgNoFullControl'))
    if (!info.consentAt && !confirmed) {
      useTasks.setState({ pendingFullAccess: target })
      return
    }
    if (ask && !confirmed) {
      const ok = await confirmDialog({
        title: t('tasks.act.noIsolationTitle'),
        message: t('tasks.act.noIsolationMessage'),
        confirmLabel: t('tasks.act.noIsolationConfirm'),
        focusCancel: true,
        danger: true
      })
      if (!ok || !current()) return
    }
    if (origin.pendingFullAccess && (target !== origin.pendingFullAccess || useTasks.getState().pendingFullAccess !== target)) {
      cancelFullAccess()
      return
    }
    useTasks.setState({ pendingFullAccess: null })
    if (!info.consentAt) {
      const granted = await cw('tasks:fullAccess:consent')
      if (!current() || !granted.consentAt || granted.disabled) return
      useTasks.setState({ fullAccessInfo: granted })
    }
    useUnified.setState({ wantAuto: false })
    await switchTaskServer(target, true)
  } catch (err) {
    useTasks.setState({ pendingFullAccess: null, error: errorMessage(err) })
  } finally {
    useTasks.setState({ changingApproval: false })
  }
}

/** Cambia la carpeta de trabajo de Control total (opcional): cualquier carpeta, sin autorizarla para Sandbox. */
export async function changeFullWorkspace(): Promise<void> {
  const picked = await cw('tasks:pickFolder')
  if (!picked) return
  useTasks.setState({ error: null })
  rememberFullAccess(picked, true)
  await connectFolder(picked, true)
}

export function cancelFullAccess(): void {
  useTasks.setState({ pendingFullAccess: null })
}

export async function checkComputer(): Promise<void> {
  await refreshComputerStatus()
}

/** Abre los prompts de macOS / Ajustes › Privacidad y vuelve a comprobar. */
export async function requestComputerPermissions(): Promise<void> {
  await cw('computer:requestPermissions')
  await refreshComputerStatus()
}

/** Sesiones de la carpeta actual que están trabajando. */
function busySessionIds(): string[] {
  const { folder } = useTasks.getState()
  const { sessions, status } = useSessions.getState()
  return Object.keys(status).filter((id) => status[id] !== 'idle' && (!folder || sessions[id]?.directory === sdkDir(folder)))
}

/** Aborta todas las tareas en curso de la carpeta (tras detener el control del Mac). */
export async function abortBusyTasks(): Promise<void> {
  const { client, folder, activeTaskId } = useTasks.getState()
  if (!client || !folder) return
  const ids = new Set(busySessionIds())
  if (activeTaskId) ids.add(activeTaskId)
  await Promise.all([...ids].map((sessionID) => client.session.abort({ sessionID, directory: sdkDir(folder) }).catch(() => undefined)))
}

/**
 * Botón "Detener": el proceso principal activa el kill-switch, aborta las sesiones de TODOS los
 * servidores de Control total y mata los helpers (igual que ⌘⇧Esc y la píldora). El abort local es
 * solo redundancia por si main tardara.
 */
export async function stopComputerControl(): Promise<void> {
  useTasks.setState({ controlStoppedAt: Date.now() })
  await Promise.allSettled([cw('computer:stop'), abortBusyTasks()])
}

/**
 * «Detener» en un chat aislado (modo unificado): aborta la tarea y, solo si la sesión usaba el control de apps, hace el Detener global
 * (kill-switch, concesiones revocadas, ayudantes parados) y deja el aviso «control detenido» con su «Reanudar control».
 */
export async function stopIsolatedTask(): Promise<void> {
  const { activeTaskId } = useTasks.getState()
  // Detener el control aunque el servidor del modelo tarde en contestar al aborto.
  await Promise.all([abortTask(), activeTaskId && stopTaskApps(activeTaskId)])
}

async function stopTaskApps(sessionId: string): Promise<void> {
  try {
    const r = await cw('computer:stopSession', { sessionId })
    if (r.stopped) useTasks.setState({ controlStoppedAt: Date.now() })
  } catch {
    // Sin servidor de control, el aborto de la tarea se solicita igualmente.
  }
}

/** "Reanudar control": acción explícita del usuario tras una parada. */
export async function resumeComputerControl(): Promise<void> {
  await cw('computer:resume')
  useTasks.setState({ controlStoppedAt: null, lastAction: null })
}

// ── Concesión por app ──

/**
 * Responde a la tarjeta `request_access` pendiente: una decisión por app (nivel o "denegar"), o
 * `feedback` si el usuario pidió cambios ("Editar" en vez de aprobar: no se concede nada, el
 * texto vuelve al agente para que replantee el plan). `approvePlan` aprueba el plan aunque no se
 * conceda ninguna app (plan sin apps); `cancel` (Esc, ✕, "Cancelar") no toca ninguna concesión ni
 * aprueba nada. Persiste en main y desbloquea la herramienta MCP que esperaba la respuesta (que ya
 * no tiene límite de tiempo: puede llevar rato).
 */
export async function respondAccessRequest(
  decisions: Array<{ bundleId: string; name: string; decision: AccessDecision }>,
  opts: { feedback?: string; approvePlan?: boolean; cancel?: boolean; scope?: 'session' | 'always'; alsoBlock?: boolean } = {}
): Promise<void> {
  const req = useTasks.getState().accessRequest
  if (!req) return
  useTasks.setState({ accessRequest: null })
  const { feedback, approvePlan, cancel, scope, alsoBlock } = opts
  try {
    await cw('computer:respondAccess', { id: req.id, decisions, feedback, approvePlan, cancel, scope, alsoBlock })
  } catch (err) {
    useTasks.setState({ error: errorMessage(err) })
  }
  if (!feedback && !cancel) await loadGrants()
}

/** Esc / ✕ / "Cancelar": no concede, no deniega y no aprueba nada (las concesiones quedan como estaban). */
export function dismissAccessRequest(): void {
  void respondAccessRequest([], { cancel: true })
}

/**
 * Desde un plan de Control total que no controla ninguna app: cancela el plan y vuelve a «Solo en tu carpeta».
 * Solo es posible con una carpeta autorizada para el sandbox; si no la hay, no cancela nada y lo explica.
 */
export async function switchPlanToFolderMode(): Promise<void> {
  const { folder, folders } = useTasks.getState()
  if (!folder || !folders.some((f) => f.path === folder)) {
    useTasks.setState({ error: t('tasksComputer.plan.toFolderNoFolder') })
    return
  }
  // La tarea vive en el servidor de Control total (otra lista que la de «Solo en tu carpeta»): se rescata el último mensaje del usuario
  // para dejarlo en el compositor y que se pueda reenviar sin reescribirlo.
  const taskId = useTasks.getState().activeTaskId
  const entries = (taskId ? useSessions.getState().messages[taskId] : undefined) ?? []
  const draft = useTasks.getState().draft
  const prompt = draft.trim() ? draft : firstUserPrompt([...entries].reverse())
  await respondAccessRequest([], { cancel: true })
  await setAccessMode(false)
  if (prompt && !useTasks.getState().activeTaskId && !useTasks.getState().draft.trim()) useTasks.setState({ draft: prompt })
}

/** "Revocar": la siguiente acción del agente en esa tarea vuelve a pedir el plan. */
export async function revokePlanApproval(sessionId: string): Promise<void> {
  try {
    await cw('computer:revokePlan', { sessionId })
  } catch (err) {
    useTasks.setState({ error: errorMessage(err) })
  }
}

/** Cambia (o concede a mano) el nivel de una app desde Ajustes. */
export async function setAppGrant(bundleId: string, name: string, tier: 'view' | 'click' | 'full'): Promise<void> {
  try {
    const grants = await cw('computer:setGrant', { bundleId, name, tier })
    useTasks.setState({ grants })
  } catch (err) {
    useTasks.setState({ error: errorMessage(err) })
  }
}

/** Quita la concesión (vuelve a "sin decidir": se preguntará de nuevo la próxima vez). */
export async function revokeAppGrant(bundleId: string): Promise<void> {
  try {
    const grants = await cw('computer:revokeGrant', { bundleId })
    useTasks.setState({ grants })
  } catch (err) {
    useTasks.setState({ error: errorMessage(err) })
  }
}

export async function denyApp(bundleId: string, name: string): Promise<void> {
  try {
    const grants = await cw('computer:denyApp', { bundleId, name })
    useTasks.setState({ grants })
  } catch (err) {
    useTasks.setState({ error: errorMessage(err) })
  }
}

export async function undenyApp(bundleId: string): Promise<void> {
  try {
    const grants = await cw('computer:undenyApp', { bundleId })
    useTasks.setState({ grants })
  } catch (err) {
    useTasks.setState({ error: errorMessage(err) })
  }
}

/** Mensaje de error en el idioma activo (se evalúa al fallar el envío). */
export const controlStoppedSendError = (): string => t('tasks.act.stopped')

export async function forgetFolder(folder: string): Promise<void> {
  try {
    await cw('tasks:removeFolder', { folder })
    if (useTasks.getState().folder === folder) {
      disconnect()
      rememberFolder(null)
      useTasks.setState({ folder: null, activeTaskId: null })
    }
    await loadFolders()
  } catch (err) {
    useTasks.setState({ error: errorMessage(err) })
  }
}

export function newTask(): void {
  // Modo unificado: «Nueva tarea» sin haber elegido carpeta parte SIN carpeta; si la actual es la carpeta automática de un chat
  // (ruta real guardada), se suelta para que el siguiente envío cree OTRA carpeta de chat y no comparta la del chat anterior.
  // Una carpeta que la persona eligió se respeta.
  const folder = useTasks.getState().folder
  if (useUnified.getState().on && folder && isChatFolderPath(folder)) clearFolder()
  // Sin tarea activa se vuelve al modelo del modo Tareas (que `setTaskModel` ya recuerda).
  useTasks.setState({ activeTaskId: null, taskModel: null, taskVariant: null, sideChat: null })
}

/** Modo unificado: «Sin carpeta (chat nuevo)» del menú. Suelta la carpeta actual (el historial queda en ella) y el próximo envío crea una carpeta de chat nueva. */
export function startChatWithoutFolder(): void {
  useUnified.setState({ wantAuto: false })
  clearFolder()
  newTask()
}

export async function openTask(sessionID: string): Promise<void> {
  useTasks.setState((s) => ({
    activeTaskId: sessionID,
    taskModel: s.taskModels[sessionID]?.model ?? null,
    taskVariant: s.taskModels[sessionID]?.variant ?? null,
    // La Consulta lateral pertenece a una tarea concreta.
    sideChat: s.sideChat && s.sideChat.taskId !== sessionID ? null : s.sideChat
  }))
  clearUnseen(sessionID)
  // Reabrir fija la sesión (activa + acceso) ANTES de cargar (LRU de `messages`).
  useSessions.getState().touchSession(sessionID)
  await loadTask(sessionID, true)
}

function ctx(): { client: NonNullable<ReturnType<typeof useTasks.getState>['client']>; folder: string } {
  const { client, folder } = useTasks.getState()
  if (!client || !folder) throw new Error(t('tasks.act.serverNotReady'))
  return { client, folder }
}

/** Diálogo nativo para adjuntar archivos: se copian a la carpeta y quedan listos para el próximo mensaje. */
export async function attachFiles(): Promise<void> {
  const { folder } = useTasks.getState()
  if (!folder) throw new Error(t('tasks.act.pickFolderFirst'))
  const files = await cw('tasks:importFiles', { folder })
  if (files.length === 0) return
  useTasks.setState((s) => {
    const seen = new Set(s.attachments.map((a) => a.path))
    return { attachments: [...s.attachments, ...files.filter((f) => !seen.has(f.path))] }
  })
}

/** Pegar en el compositor: main guarda en la carpeta los archivos/imagen del portapapeles (validados). Devuelve cuántos se añadieron y los rechazos. */
export async function pasteFromClipboard(): Promise<{ added: number; rejected: PasteRejected[] }> {
  const { folder } = useTasks.getState()
  if (!folder) return { added: 0, rejected: [] }
  const { files, rejected } = await cw('tasks:pasteFromClipboard', { folder })
  if (files.length > 0) {
    useTasks.setState((s) => {
      const seen = new Set(s.attachments.map((a) => a.path))
      return { attachments: [...s.attachments, ...files.filter((f) => !seen.has(f.path))] }
    })
  }
  return { added: files.length, rejected }
}

export function removeAttachment(path: string): void {
  useTasks.setState((s) => ({ attachments: s.attachments.filter((a) => a.path !== path) }))
}

/** Elemento elegido en el navegador integrado: queda como chip en el compositor (con captura y errores marcados por defecto). */
export function addPickedElement(el: PickedElement): void {
  const att = makeElementAttachment(el)
  useTasks.setState((s) => ({ elements: addElementAttachment(s.elements, att) }))
}

export function removeElement(id: string): void {
  useTasks.setState((s) => ({ elements: s.elements.filter((e) => e.id !== id) }))
}

export function setElementInclude(id: string, include: ElementInclude): void {
  useTasks.setState((s) => ({ elements: s.elements.map((e) => (e.id === id ? { ...e, include } : e)) }))
}

/** Carpetas adicionales (vinculadas y de confianza) de la carpeta actual; solo aplican en sandbox. */
function extraFolders(): Array<{ path: string; mode: FolderAccessMode; trusted?: boolean }> {
  const { folderSet, conn } = useTasks.getState()
  if (!folderSet || conn?.fullAccess) return []
  const out: Array<{ path: string; mode: FolderAccessMode; trusted?: boolean }> = []
  const seen = new Set<string>()
  for (const f of folderSet.linked) {
    seen.add(f.path)
    out.push({ path: f.path, mode: f.mode })
  }
  for (const f of folderSet.trusted) {
    if (!seen.has(f.path)) out.push({ path: f.path, mode: f.mode, trusted: true })
  }
  return out
}

/**
 * Prompt de sistema extra: instrucciones generales (Ajustes) + proyecto (instrucciones, enlaces) + memoria
 * (`.lazunox/memoria.md`, si está activada) + carpetas adicionales. Lo arma el módulo compartido con main
 * (rutinas). `undefined` si no hay nada que añadir.
 */
function buildSystemPrompt(): string | undefined {
  const { project, memory, learnedMemory } = useTasks.getState()
  return buildTasksSystemPrompt({
    globalInstructions: useSettings.getState().settings.tasksGlobalInstructions,
    project,
    memory: memory?.content,
    learningEnabled: useSettings.getState().settings.learningEnabled,
    learnedUser: learnedMemory ? formatForPrompt(learnedMemory.usuario) : null,
    learnedProject: learnedMemory ? formatForPrompt(learnedMemory.proyecto) : null,
    folders: extraFolders(),
    lang: getLang()
  })
}

/** Texto final del mensaje con la lista de adjuntos (rutas relativas a la carpeta). */
function withAttachments(text: string, files = useTasks.getState().attachments): string {
  if (files.length === 0) return text
  const list = files.map((f) => `- ${f.relPath}`).join('\n')
  return `${text}\n\nArchivos adjuntos (ya copiados en la carpeta de la tarea):\n${list}` // i18n-ignore: prompt al agente (se queda en español)
}

/**
 * Envía un mensaje; si no hay tarea activa, crea una nueva sesión con el agente `tasks`/`computer`.
 * `model` (por defecto `currentTasksModel()`) y `opts.variant` (esfuerzo; por defecto el de la tarea)
 * quedan guardados en la sesión; `metadata.folders` recuerda las carpetas adicionales de la tarea.
 */
export async function sendToTask(rawText: string, model?: ModelRef, opts?: { variant?: string }): Promise<void> {
  const state = useTasks.getState()
  // El compositor se bloquea durante las comprobaciones, la creación y el punto de restauración.
  if (state.sending) return
  const id = state.activeTaskId
  const run = id ? useSessions.getState().status[id] : undefined
  const compactando = id && faseCompactacion(id)
  if (run === 'busy' && !compactando) return
  const target = taskDestination()
  const registered = !!id && !!useSessions.getState().sessions[id]
  // El envío es de la tarea donde se pidió: abrir otra no lo desvía ni lo cancela. Sí se cancela, con el texto en la caja, si esa tarea
  // se borró o cambió la carpeta o la conexión.
  const current = (): boolean => sameTaskConnection(target) && (!id || !!useSessions.getState().sessions[id] === registered)
  const visible = (): boolean => sameTaskConnection(target) && useTasks.getState().activeTaskId === id
  const selected = currentTasksModel()
  const wanted = model ?? selected
  const variant = opts?.variant ?? (sameModel(wanted, selected) ? currentTasksVariant() : undefined)
  useTasks.setState({ sending: true })
  try {
    if (id && compactando) {
      if (!(await prepararEnvioCompactado(id)) || !visible() || faseCompactacion(id)) return
    } else if (id && run === 'retry') {
      const res = await target.client.session.abort({ sessionID: id, directory: target.directory })
      if (!current()) return
      if (res.error) throw new Error(errorMessage(res.error))
    }
    await sendToTaskNow(rawText, target, id, wanted, variant, current, { composer: state, visible })
  } finally {
    useTasks.setState({ sending: false })
  }
}

/** Una instrucción de la nota se incorpora al turno en curso. No crea ni reanuda una tarea. */
export async function sendControlInstruction(sessionId: string, rawText: string): Promise<boolean> {
  const composer = useTasks.getState()
  const { conn, folder } = composer
  const text = rawText.trim()
  if (!sessionId || !text || text !== composer.draft.trim() || composer.sending || isRemoteSurface()) return false
  if (!composer.client || !conn || !folder || conn.folder !== folder) return false
  const target = taskDestination()
  const lastUser = () => useSessions.getState().messages[sessionId]?.findLast((m) => m.info.role === 'user')?.info
  const turn = lastUser()
  const selection = taskModelOf(sessionId)
  if (turn?.role !== 'user' || turn.agent !== currentAgent() || !selection) return false

  const current = (): boolean => {
    const now = useTasks.getState()
    const { sessions, status, sessionSource } = useSessions.getState()
    const task = sessions[sessionId]
    return (
      sameTaskConnection(target) &&
      now.activeTaskId === sessionId &&
      now.phase === 'ready' &&
      now.chatStatus.state === 'active' &&
      now.chatStatus.sessionId === sessionId &&
      now.controlStoppedAt === null &&
      !now.interrupted[sessionId] &&
      !now.restoreSaving &&
      !now.accessRequest &&
      ![...Object.values(now.permissions), ...Object.values(now.questions)].some((req) => rootTaskId(req.sessionID) === sessionId) &&
      task?.directory === target.directory &&
      !task.parentID &&
      sessionSource[sessionId] === conn.baseUrl &&
      status[sessionId] === 'busy' &&
      !faseCompactacion(sessionId) &&
      !needsTaskFallbackRefresh(conn) &&
      lastUser()?.id === turn.id
    )
  }
  if (!current()) return false
  useTasks.setState({ sending: true })
  try {
    return await sendToTaskNow(text, target, sessionId, selection.model, selection.variant ?? undefined, current, {
      composer,
      instruction: true,
      // Se suma al turno en curso: conserva su esfuerzo aunque lo pusiera la app, sin volverlo una elección.
      autoVariant: selection.variant ? undefined : (turnVariant(turn) ?? undefined)
    })
  } finally {
    useTasks.setState({ sending: false })
  }
}

/**
 * Recordatorio automático de video (`video-reminder-tasks.ts`) por el MISMO camino que un mensaje de la persona
 * (`sendToTaskNow`): proveedores del entorno aislado, parada del control, memoria al día, punto de restauración, tarifa
 * cero verificada y compactación. No toca el compositor, no crea tareas, no cambia el modo automático de la tarea ni su
 * agente o modelo. Devuelve `true` solo si el motor aceptó el mensaje; ante cualquier duda o bloqueo, `false` sin enviar.
 */
export async function sendVideoReminderToTask(r: VideoReminderRequest): Promise<boolean> {
  const state = useTasks.getState()
  if (state.sending || state.phase !== 'ready' || !state.client || !state.folder) return false
  const target = taskDestination()
  if (target.directory !== r.directory || !target.connection) return false
  const sid = r.sessionID
  const lastID = (): string | undefined => useSessions.getState().messages[sid]?.at(-1)?.info.id
  const before = lastID()
  const valid = (): boolean => {
    const now = useTasks.getState()
    return (
      sameTaskConnection(target) &&
      (useSessions.getState().status[sid] ?? 'idle') === 'idle' &&
      !faseCompactacion(sid) &&
      !now.interrupted[sid] &&
      now.controlStoppedAt === null &&
      // La persona empezó a escribir mientras se preparaba el recordatorio (punto de restauración, tarifa…): se cancela.
      !(now.activeTaskId === sid && (now.draft.trim() || now.attachments.length > 0 || now.elements.length > 0)) &&
      lastID() === before
    )
  }
  if (!valid()) return false
  useTasks.setState({ sending: true })
  try {
    // La parada del control (botón Detener / ⌘⇧Esc) también vale para el puente de apps de una carpeta aislada.
    const control = await cw('computer:state').catch(() => null)
    if (control?.stopped || !valid()) return false
    return await sendToTaskNow(r.text, target, sid, r.model, r.autoVariant ? undefined : r.variant, valid, {
      autoVariant: r.autoVariant && r.variant,
      reminder: { agent: r.agent, request: r.request, metadata: r.metadata }
    })
  } finally {
    useTasks.setState({ sending: false })
  }
}

function taskDestination() {
  const { client, folder } = ctx()
  return { client, folder, connection: useTasks.getState().conn, directory: sdkDir(folder) }
}

function sameTaskConnection({ client, folder, connection }: ReturnType<typeof taskDestination>): boolean {
  const now = useTasks.getState()
  return now.client === client && now.folder === folder && now.conn === connection
}

/** Las guardas del envío conservan esta referencia. Solo se actualiza para el mismo destino. */
async function refreshTaskDestination(target: ReturnType<typeof taskDestination>): Promise<boolean> {
  if (!target.connection || !sameTaskConnection(target)) return false
  const next = await refreshTaskFallback(target.connection)
  if (!next || useTasks.getState().conn !== next || useTasks.getState().folder !== target.folder) return false
  Object.assign(target, taskDestination())
  return true
}

function assertTaskFallbackCurrent(connection: TasksConnection | null): void {
  if (needsTaskFallbackRefresh(connection)) throw new Error(t('merr.engine.fallback.pending'))
}

type TaskComposerSnapshot = Pick<ReturnType<typeof useTasks.getState>, 'attachments' | 'elements' | 'draft'>

function clearSentComposer(composer: TaskComposerSnapshot, folder: string, created?: string | null): void {
  useTasks.setState((now) => ({
    ...(created ? { activeTaskId: created } : {}),
    ...(now.draft === composer.draft ? { draft: '' } : {}),
    attachments: now.attachments.filter((item) => !composer.attachments.includes(item)),
    elements: now.elements.filter((item) => !composer.elements.includes(item))
  }))
  stopPicking({ kind: 'tasks', folder })
}

type TaskSendOptions = {
  composer?: TaskComposerSnapshot
  /** ¿Sigue delante la tarea donde se pidió? Solo decide qué se enseña, nunca a dónde va el mensaje. */
  visible?: () => boolean
  instruction?: boolean
  /** Esfuerzo que la app puso en el turno al que se responde: vale para este envío si la persona no eligió otro. */
  autoVariant?: string
  /** Recordatorio automático de video: misma ruta y controles, sin tocar el compositor ni cambiar agente o modelo. */
  reminder?: TaskReminderSend
}
type TaskReminderSend = {
  /** Agente del pedido de la persona: si el de la carpeta ya es otro (p. ej. pasó a Control total), no se envía. */
  agent: string
  /** Pedido de la persona: el `system` se arma con él, como en ese envío. */
  request: string
  metadata: Record<string, unknown>
}

/** «Solo gratis» activado en Ajustes también alcanza a las tareas abiertas que usan ese mismo modelo. */
const withModeLimit = (model: ModelRef): ModelRef => conversationModel(model, resolveModelForMode('tasks'))

/** Elección vigente de una tarea, abierta o no, con su límite: la que usa el siguiente envío. `null` = ni elección ni historial. */
function taskChoice(taskId: string): ReturnType<typeof taskModelOf> {
  const { activeTaskId, taskModel, taskModels, taskVariant } = useTasks.getState()
  const history = taskModelOf(taskId)
  const own =
    taskId !== activeTaskId
      ? (taskModels[taskId] ?? history)
      : taskModel || history
        ? { model: currentTasksModel(), variant: taskVariant }
        : null
  return own && { ...own, model: withModeLimit(own.model) }
}

async function sendToTaskNow(
  rawText: string,
  target: ReturnType<typeof taskDestination>,
  sessionID: string | null,
  wanted: ModelRef,
  requestedVariant: string | undefined,
  current: () => boolean,
  { composer, reminder, instruction, autoVariant, visible = current }: TaskSendOptions = {}
): Promise<boolean> {
  // La aprobación de una tarea nueva es la elegida al enviar, no la de la tarea que esté abierta cuando termine de crearse.
  const chosen = { state: useTasks.getState(), draft: useUnified.getState() }
  if (instruction && !current()) return false
  if (needsTaskFallbackRefresh(target.connection) && (!(await refreshTaskDestination(target)) || !current())) return false
  const { client, folder, connection, directory } = target
  wanted = withModeLimit(wanted)
  const aiGate = currentAiGate(wanted)
  if (aiGate.unavailable)
    throw new Error(wanted.freeOnly ? t('errors.freePrice') : t('chat.modelUnavailable.send', { model: wanted.modelID }))
  if (aiGate.gate.blocked || !aiGate.effective) throw NO_AI_ERROR
  const useModel = aiGate.effective
  const variant = sameModel(useModel, wanted) ? requestedVariant : undefined
  const effort = videoEffort(rawText, variant, catalogModel(useModel)) ?? (sameModel(useModel, wanted) ? autoVariant : undefined)
  const fullAccess = connection?.fullAccess === true
  const agent = fullAccess ? COMPUTER_AGENT_ID : TASKS_AGENT_ID
  // Tanto la nota como el recordatorio conservan el modelo y la tarifa del turno.
  if ((instruction || reminder) && (!sameModel(useModel, wanted) || !useModel.freeOnly !== !wanted.freeOnly)) return false
  if (reminder && (!sessionID || reminder.agent !== agent)) return false
  if (connection?.sandboxed && !fullAccess) {
    const providers = await client.config.providers({ directory }).catch(() => null)
    if (!current()) return false
    const available = providers?.data ? providers.data.providers.map((p) => p.id) : null
    const blocked = sandboxSendBlocked(available, useModel.providerID)
    if (blocked) throw new Error(blocked)
  }
  if (fullAccess) {
    // Tras una parada NO se reanuda solo: hace falta "Reanudar control" (estado en main).
    const st = await cw('computer:state').catch(() => null)
    if (!current()) return false
    const stopped = st ? st.stopped : !!useTasks.getState().controlStoppedAt
    useTasks.setState({ controlStoppedAt: stopped ? (st?.stoppedAt ?? Date.now()) : null })
    if (stopped) throw new Error(controlStoppedSendError())
  }
  // La memoria puede haber cambiado desde la conexión. Releerla antes de armar el prompt.
  await loadProjectAndMemory(folder)
  if (!current()) return false
  const text = withAttachments(rawText, composer?.attachments ?? [])
  const elementParts = elementPartsOf(composer?.elements ?? [])
  const submit = (id: string) =>
    client.session.promptAsync({
      sessionID: id,
      directory,
      agent,
      model: { providerID: useModel.providerID, modelID: useModel.modelID },
      ...(effort ? { variant: effort } : {}),
      system: withVideoPrompt(buildSystemPrompt(), reminder?.request ?? rawText, fullAccess || isRemoteSurface() ? undefined : 'tasks'),
      parts: freeRequestParts(
        useModel,
        [{ type: 'text', text, ...(reminder ? { metadata: reminder.metadata } : {}) }, ...elementParts],
        // El celular solo puede mandar la marca de tarifa (`remote/policy.ts`).
        !!effort && !variant && !isRemoteSurface()
      )
    })
  // Aislado, el motor ve un puente local; la configuración de cada proveedor está en el principal.
  const catalogo = connection?.sandboxed && !fullAccess ? { client: useServer.getState().client } : { client, directory }
  if (instruction) {
    if (!sessionID || !composer) return false
    if (useModel.freeOnly) await verifyTaskFree(connection, client, directory, useModel)
    // En retry el motor cancelaría la espera. Confirmar el estado aunque aún no haya llegado el evento.
    const run = await client.session.status({ directory })
    if (run.error || run.data?.[sessionID]?.type !== 'busy' || !current()) return false
    if (!(await cw('computer:chatLayout', { sessionId: sessionID, layout: 'check' })) || !current()) return false
    // El turno original conserva su punto de restauración y su estado, incluso si falla esta petición.
    latenciaEnvio('tasks', sessionID, useModel, effort, catalogo)
    const { error } = await latenciaAdmision(sessionID, submit(sessionID))
    if (error) throw new Error(errorMessage(error))
    // Puede haber llegado idle antes del acuse de recibo. Solo importa si sigue siendo el mismo compositor.
    if (sameTaskConnection(target) && useTasks.getState().activeTaskId === sessionID) clearSentComposer(composer, folder)
    return true
  }
  const sessions = useSessions.getState()
  let created: string | null = null
  let accepted = false
  let markedBusy = false
  try {
    if (!sessionID) {
      const folders = extraFolders()
      const res = await client.session.create({
        directory,
        agent,
        title: rawText.slice(0, 80),
        model: { id: useModel.modelID, providerID: useModel.providerID, ...(variant ? { variant } : {}) },
        metadata: {
          mode: 'tasks',
          fullAccess,
          ...(folders.length > 0 ? { folders: folders.map((f) => ({ path: f.path, mode: f.mode })) } : {})
        }
      })
      if (res.error || !res.data) throw new Error(errorMessage(res.error))
      created = sessionID = res.data.id
      if (!current()) return false
      sessions.upsertSession(res.data)
      const id = sessionID
      useSessions.setState((s) => ({ messages: { ...s.messages, [id]: s.messages[id] ?? [] }, loaded: { ...s.loaded, [id]: true } }))
      // Un consentimiento de control no es una petición de Auto. Ni siquiera una carpeta con Auto puede imponerse a la elección.
      const { autoMode, policy } = useTasks.getState()
      const { state, draft } = chosen
      if (
        !isRemoteSurface() &&
        !autoMode?.policyDisabled &&
        !policy?.disableAutoMode &&
        (draft.on || autoMode || draft.wantAuto || hasTasksBridge())
      ) {
        // La prohibición de la empresa, en cambio, vale la de ahora.
        const on = taskApprovalMode({ ...state, policy }, draft) === 'auto'
        await setConversationAuto(id, on, draft.wantAuto)
        if (current()) useUnified.setState({ wantAuto: false })
      }
      if (!current()) return false
    }
    if (fullAccess) useTasks.setState({ lastAction: null })
    // El punto se guarda en la carpeta capturada, antes de que el agente cambie archivos.
    await saveRestorePoint(folder, sessionID, reminder ? t('tasks.videoReminder.restoreLabel') : rawText.slice(0, 80))
    if (useModel.freeOnly) await verifyTaskFree(connection, client, directory, useModel)
    if (!current() || faseCompactacion(sessionID)) return false
    assertTaskFallbackCurrent(connection)
    sessions.touchSession(sessionID)
    sessions.setError(sessionID, null)
    sessions.setStatus(sessionID, 'busy')
    markedBusy = true
    useRejectionNotices.getState().clearConversation({ mode: 'tasks', directory: folder, sessionID })
    latenciaEnvio('tasks', sessionID, useModel, effort, catalogo)
    const { error } = await latenciaAdmision(sessionID, submit(sessionID))
    if (error) {
      if (reminder) {
        // El motor lo rechazó: la tarea vuelve a reposo sin aviso de error (no lo pidió la persona).
        sessions.setStatus(sessionID, 'idle')
        return false
      }
      if (created || !composer) throw new Error(errorMessage(error))
      sessions.setStatus(sessionID, 'idle')
      sessions.setError(sessionID, typeof error === 'object' ? error : errorMessage(error))
      return false
    }
    accepted = true
    if (current() && composer) clearSentComposer(composer, folder, visible() ? created : null)
    if (text.trim() && !reminder) {
      markFirstStepDone('message')
      markFirstStepDone('model')
    }
    return true
  } catch (err) {
    if (reminder) {
      // Sin rastro en la tarea: solo se deshace lo que hizo este envío.
      if (markedBusy && sessionID) sessions.setStatus(sessionID, 'idle')
      throw err
    }
    if (!created && sessionID) {
      sessions.setStatus(sessionID, 'idle')
      sessions.setError(sessionID, errorMessage(err))
    }
    if (!accepted && composer && visible()) {
      // El texto no sale de la caja hasta que se acepta. Solo vuelve si en ella no hay nada nuevo con lo que mezclarlo.
      const box = useTasks.getState()
      const added =
        box.attachments.some((a) => !composer.attachments.includes(a)) || box.elements.some((e) => !composer.elements.includes(e))
      if (!box.draft && !added) useTasks.setState({ draft: rawText })
    }
    throw err
  } finally {
    if (created && !accepted) {
      // Una tarea nueva sin primer mensaje se retira del servidor que la creó.
      void client.session.delete({ sessionID: created, directory }).catch(() => undefined)
      sessions.removeSession(created)
      forgetTaskMeta(created)
      void cw('tasks:restore:forget', { sessionId: created }).catch(() => undefined)
      setRestoreWarning(created, null)
    }
  }
}

// ── Puntos de restauración ──

function setRestoreWarning(sessionId: string, text: string | null): void {
  useTasks.setState((s) => {
    const restoreWarning = { ...s.restoreWarning }
    if (text) restoreWarning[sessionId] = text
    else delete restoreWarning[sessionId]
    return { restoreWarning }
  })
}

const RESTORE_SEND_GUARD_MS = 35_000

/** Crea el punto previo al envío. Nunca lanza: un fallo solo deja un aviso en la conversación. */
async function saveRestorePoint(folder: string, sessionId: string, label: string): Promise<void> {
  if (!hasTasksBridge()) return
  setRestoreWarning(sessionId, null)
  // Un mensaje nuevo cierra el «Cambios deshechos…» anterior: su «Rehacer» ya no tendría sentido.
  useTasks.setState((s) => ({ restoreSaving: true, ...(s.restoreResult?.taskId === sessionId ? { restoreResult: null } : {}) }))
  try {
    // Main ya limita crear a 30 s (queda «omitido»); esta cota evita que un main colgado retenga el envío.
    const point = await Promise.race([
      cw('tasks:restore:create', { folder, sessionId, label }),
      new Promise<null>((r) => setTimeout(() => r(null), RESTORE_SEND_GUARD_MS))
    ])
    if (!point) setRestoreWarning(sessionId, restoreWarningText('tardaba demasiado'))
    else if (point.status !== 'ok' && point.wholeHome) setRestoreWarning(sessionId, null)
    else if (point.status !== 'ok') setRestoreWarning(sessionId, restoreWarningText(point.reason ?? 'motivo desconocido'))
    else if (point.notCopied) setRestoreWarning(sessionId, notCopiedWarningText(point.notCopied))
  } catch (err) {
    setRestoreWarning(sessionId, restoreWarningText(errorMessage(err)))
  } finally {
    useTasks.setState((s) => ({ restoreSaving: false, restoreVersion: s.restoreVersion + 1 }))
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Aplica un punto; si el monitor aún ve la carpeta ocupada (sondeo cada 3 s) espera y reintenta. */
async function applyRestorePoint(
  folder: string,
  pointId: string,
  paths?: string[],
  ensureConnected?: () => void
): ReturnType<typeof applyOnce> {
  for (let i = 0; ; i++) {
    ensureConnected?.()
    try {
      return await applyOnce(folder, pointId, paths)
    } catch (err) {
      if (i < 6 && /sigue trabajando/.test(errorMessage(err))) {
        await sleep(1500)
        continue
      }
      throw err
    }
  }
}
function applyOnce(folder: string, pointId: string, paths?: string[]) {
  return cw('tasks:restore:apply', { folder, pointId, ...(paths ? { paths } : {}) })
}

async function listRestorePoints(folder: string, taskId: string) {
  return cw('tasks:restore:list', { folder, sessionId: taskId })
}

function messageCreatedAt(taskId: string, messageId: string): number | null {
  const e = (useSessions.getState().messages[taskId] ?? []).find((m) => m.info.id === messageId)
  return e ? e.info.time.created : null
}

async function stopIfBusy(taskId: string, target = taskDestination()): Promise<void> {
  const { client, directory } = target
  const run = useSessions.getState().status[taskId]
  if (run && run !== 'idle') {
    await client.session.abort({ sessionID: taskId, directory }).catch(() => undefined)
    await waitUntilIdle(taskId, target)
  }
}

/** «Deshacer los cambios de esta tarea»: vuelve la carpeta a como estaba antes del primer mensaje. */
export async function undoTaskChanges(taskId: string): Promise<void> {
  const { folder } = ctx()
  const point = firstPoint(await listRestorePoints(folder, taskId))
  if (!point) throw new Error(t('tasks.act.noRestorePoint'))
  const res = await applyRestorePoint(folder, point.id)
  useTasks.setState((s) => ({
    restoreVersion: s.restoreVersion + 1,
    restoreResult: {
      taskId,
      kind: 'undone',
      restored: res.restored,
      trashed: res.trashed,
      failed: res.failed,
      undoPointId: res.undoPointId
    }
  }))
}

/** «Deshacer desde aquí»: restaura los archivos al punto de ese mensaje y oculta los mensajes posteriores. */
export async function undoFromMessage(taskId: string, userMessageId: string): Promise<void> {
  const { client, folder } = ctx()
  if (useTasks.getState().activeTaskId !== taskId) await openTask(taskId)
  const at = messageCreatedAt(taskId, userMessageId)
  const point = at === null ? null : pickPointForMessage(await listRestorePoints(folder, taskId), at)
  if (!point) throw new Error(t('tasks.act.noRestorePointMsg'))
  await stopIfBusy(taskId)
  const res = await applyRestorePoint(folder, point.id)
  const rev = await client.session.revert({ sessionID: taskId, directory: sdkDir(folder), messageID: userMessageId })
  if (rev.error) throw new Error(errorMessage(rev.error))
  if (rev.data) useSessions.getState().upsertSession(rev.data)
  await loadTask(taskId)
  useTasks.setState((s) => ({
    restoreVersion: s.restoreVersion + 1,
    restoreResult: {
      taskId,
      kind: 'undone',
      restored: res.restored,
      trashed: res.trashed,
      failed: res.failed,
      undoPointId: res.undoPointId,
      revertedMessageId: userMessageId
    }
  }))
}

/** «Rehacer»: aplica el punto «Antes de deshacer» (y recupera los mensajes ocultos, si los había). */
export async function redoRestore(): Promise<void> {
  const { client, folder } = ctx()
  const prev: RestoreResult | null = useTasks.getState().restoreResult
  if (!prev || prev.kind !== 'undone') return
  const res = await applyRestorePoint(folder, prev.undoPointId)
  if (prev.revertedMessageId) {
    const un = await client.session.unrevert({ sessionID: prev.taskId, directory: sdkDir(folder) })
    if (un.error) throw new Error(errorMessage(un.error))
    if (un.data) useSessions.getState().upsertSession(un.data)
    await loadTask(prev.taskId)
  }
  useTasks.setState((s) => ({
    restoreVersion: s.restoreVersion + 1,
    restoreResult: {
      taskId: prev.taskId,
      kind: 'redone',
      restored: res.restored,
      trashed: res.trashed,
      failed: res.failed,
      undoPointId: res.undoPointId
    }
  }))
}

export async function abortTask(): Promise<void> {
  const { activeTaskId } = useTasks.getState()
  if (!activeTaskId) return
  const { client, folder } = ctx()
  // Detener la tarea también detiene a sus ayudantes en segundo plano (se piden aparte para no depender de que el motor lo propague).
  const { sessions, status, messages, errors } = useSessions.getState()
  const { permissions, questions } = useTasks.getState()
  const kids = liveBackgroundChildIds({
    rootId: activeTaskId,
    sessions,
    status,
    messages,
    errors,
    pending: [...Object.values(permissions), ...Object.values(questions)].map((x) => x.sessionID)
  })
  await client.session.abort({ sessionID: activeTaskId, directory: sdkDir(folder) })
  await Promise.allSettled(kids.map((sessionID) => client.session.abort({ sessionID, directory: sdkDir(folder) })))
}

export async function replyPermission(
  requestID: string,
  reply: 'once' | 'always' | 'reject',
  message?: string,
  quiet = false,
  /** V29: reglas de `subcommands` que se guardan con «no volver a preguntar en este proyecto». */
  rules?: string[]
): Promise<void> {
  const { client, folder } = ctx()
  const request = useTasks.getState().permissions[requestID]
  const root = request
    ? useSessions.getState().sessions[request.sessionID]
      ? rootTaskId(request.sessionID)
      : (useTasks.getState().activeTaskId ?? request.sessionID)
    : undefined
  const detail = request ? showPath(rejectedPermissionDetail(request)) : ''
  // `rules` no está en el SDK fijado: viaja en el cuerpo con el prefijo `$body_` del cliente generado.
  const res = await client.permission.reply({
    requestID,
    directory: sdkDir(folder),
    reply,
    ...(message ? { message } : {}),
    ...(reply === 'always' && rules?.length ? { $body_rules: rules } : {})
  } as never)
  if (res.error) throw new Error(errorMessage(res.error))
  // Una aprobación de la persona corta la racha de bloqueos seguidos del revisor automático (vive en main).
  if (reply !== 'reject' && root) cw('tasks:auto:personApproved', { sessionId: root }).catch(() => undefined)
  useTasks.setState((s) => {
    const permissions = { ...s.permissions }
    delete permissions[requestID]
    return { permissions }
  })
  if (reply === 'reject' && !quiet && request && root) {
    useRejectionNotices
      .getState()
      .add({ mode: 'tasks', directory: folder, sessionID: root, requestID, kind: 'permission', detail, hasComment: !!message?.trim() })
  }
}

/** Responde una pregunta estructurada (una respuesta -array de labels seleccionados o texto libre- por pregunta). */
export async function replyQuestion(requestID: string, answers: string[][]): Promise<void> {
  const { client, folder } = ctx()
  const res = await client.question.reply({ requestID, directory: sdkDir(folder), answers })
  if (res.error) throw new Error(errorMessage(res.error))
  useTasks.setState((s) => {
    const questions = { ...s.questions }
    delete questions[requestID]
    return { questions }
  })
}

export async function rejectQuestion(requestID: string): Promise<void> {
  const { client, folder } = ctx()
  const request = useTasks.getState().questions[requestID]
  const root = request
    ? useSessions.getState().sessions[request.sessionID]
      ? rootTaskId(request.sessionID)
      : (useTasks.getState().activeTaskId ?? request.sessionID)
    : undefined
  const res = await client.question.reject({ requestID, directory: sdkDir(folder) })
  if (res.error) throw new Error(errorMessage(res.error))
  useTasks.setState((s) => {
    const questions = { ...s.questions }
    delete questions[requestID]
    return { questions }
  })
  if (request && root)
    useRejectionNotices.getState().add({
      mode: 'tasks',
      directory: folder,
      sessionID: root,
      requestID,
      kind: 'question',
      detail: request.questions.map((question) => question.question).join('\n')
    })
}

export async function archiveTask(sessionID: string): Promise<void> {
  const { client, folder } = ctx()
  const res = await client.session.update({ sessionID, directory: sdkDir(folder), time: { archived: Date.now() } })
  if (res.error) throw new Error(errorMessage(res.error))
  if (res.data) useSessions.getState().upsertSession(res.data)
  if (useTasks.getState().activeTaskId === sessionID) useTasks.setState({ activeTaskId: null })
  if (useUnified.getState().on) forgetChatSession(folder, sessionID)
  // Una tarea archivada no debe conservar su plan aprobado.
  void cw('computer:revokePlan', { sessionId: sessionID }).catch(() => {})
}

/** Renombra una tarea (título mostrado en la lista; no cambia el prompt original). */
export async function renameTask(sessionID: string, title: string): Promise<void> {
  const { client, folder } = ctx()
  const trimmed = title.trim()
  if (!trimmed) return
  const res = await client.session.update({ sessionID, directory: sdkDir(folder), title: trimmed })
  if (res.error) throw new Error(errorMessage(res.error))
  if (res.data) useSessions.getState().upsertSession(res.data)
  // Si main conoce la tarea (fijada / en un grupo), su título se mantiene al día.
  if (useTasks.getState().taskMeta[sessionID]) void setTaskMeta(sessionID, { title: trimmed })
}

/** Borra una tarea (y su historial) de forma permanente. */
export async function deleteTask(sessionID: string): Promise<void> {
  const { client, folder } = ctx()
  const res = await client.session.delete({ sessionID, directory: sdkDir(folder) })
  if (res.error) throw new Error(errorMessage(res.error))
  // `removeSession` limpia sessions/messages/sessionSource/loaded/lastAccess; status y errors se limpian aquí también
  // (no dejar entradas huérfanas de una tarea borrada, F7-B36).
  useSessions.getState().removeSession(sessionID)
  useSessions.setState((s) => {
    const status = { ...s.status }
    const errors = { ...s.errors }
    delete status[sessionID]
    delete errors[sessionID]
    return { status, errors }
  })
  if (useTasks.getState().activeTaskId === sessionID) useTasks.setState({ activeTaskId: null })
  if (useUnified.getState().on) forgetChatSession(folder, sessionID)
  void cw('computer:revokePlan', { sessionId: sessionID }).catch(() => {})
  forgetTaskMeta(sessionID)
  void cw('tasks:restore:forget', { sessionId: sessionID }).catch(() => {})
  setRestoreWarning(sessionID, null)
  if (useTasks.getState().restoreResult?.taskId === sessionID) useTasks.setState({ restoreResult: null })
}

/**
 * "Programar esta tarea": abre el editor de rutinas (modo Rutinas) prellenado con la
 * instrucción original, la carpeta, el modo tasks y el modelo, enlazando la rutina a esta
 * tarea (`originSessionId`) para poder mostrar sus ejecuciones en el panel de la tarea.
 */
export async function scheduleActiveTask(): Promise<void> {
  const { activeTaskId, folder } = useTasks.getState()
  if (!activeTaskId || !folder) return
  const entries = useSessions.getState().messages[activeTaskId] ?? []
  const firstUser = entries.find((e) => e.info.role === 'user')
  const firstUserParts = firstUser?.parts ?? []
  const raw = firstUserParts
    .filter((p): p is Extract<(typeof firstUserParts)[number], { type: 'text' }> => p.type === 'text' && !p.synthetic)
    .map((p) => p.text)
    .join('\n')
  const markerIdx = raw.indexOf('\n\nArchivos adjuntos (ya copiados en la carpeta de la tarea):\n') // i18n-ignore: prompt al agente (se queda en español)
  const prompt = (markerIdx >= 0 ? raw.slice(0, markerIdx) : raw).trim()
  const title = useSessions.getState().sessions[activeTaskId]?.title || t('tasks.act.scheduledTitle')
  const model = currentTasksModel()
  const { openEditor } = await import('../../routines/impl/store')
  const { useUi } = await import('../../../stores/ui')
  openEditor(
    {
      name: title.slice(0, 200),
      prompt: prompt || title,
      mode: 'tasks',
      folder,
      model,
      schedule: { kind: 'daily', time: '09:00' },
      enabled: true,
      originSessionId: activeTaskId
    },
    t('tasks.act.scheduleHint')
  )
  useUi.getState().setMode('routines')
}

export async function reveal(path: string): Promise<void> {
  await cw('tasks:reveal', { path })
}

export async function openPath(path: string): Promise<void> {
  await cw('tasks:openPath', { path })
}

// ───────────────────────────── Carpetas adicionales (Lote B) ─────────────────────────────

/** Tareas raíz del servidor conectado que están trabajando (opcionalmente sin contar `exceptId`). */
function runningRootIds(exceptId?: string): string[] {
  const { conn, folder } = useTasks.getState()
  if (!conn || !folder) return []
  const { sessions, status, sessionSource } = useSessions.getState()
  return Object.keys(status).filter((id) => {
    const run = status[id]
    const sess = sessions[id]
    return (
      id !== exceptId &&
      (run === 'busy' || run === 'retry') &&
      !!sess &&
      !sess.parentID &&
      sess.directory === sdkDir(folder) &&
      sessionSource[id] === conn.baseUrl
    )
  })
}

/** Cambiar las carpetas del sandbox reinicia su servidor: pide confirmación si hay otras tareas en curso. */
export async function confirmInterruptRunning(exceptId?: string): Promise<boolean> {
  const n = runningRootIds(exceptId).length
  if (n === 0) return true
  return confirmDialog({
    title: t('tasks.act.interruptTitle'),
    message: t('tasks.act.interruptMsg', { count: n }),
    confirmLabel: t('tasks.act.interruptContinue'),
    danger: true
  })
}

function setFolderSetFrom(folder: string, res: TasksFolderSet): void {
  if (useTasks.getState().folder !== folder) return
  useTasks.setState({ folderSet: { primary: res.primary, linked: res.linked, trusted: res.trusted, applied: res.applied } })
}

/**
 * Vincula una carpeta adicional (y con `trust` la marca de confianza) a la carpeta actual. Si el sandbox
 * está en marcha main lo reinicia (las tareas en curso se interrumpen: se pide confirmación) y aquí se
 * reconecta. Los errores se muestran en `useTasks.error`. Devuelve true si se aplicó.
 */
export async function linkFolder(path: string, mode: FolderAccessMode, opts?: { trust?: boolean }): Promise<boolean> {
  const { folder, conn } = useTasks.getState()
  if (!folder) return false
  try {
    const sandbox = !!conn && !conn.fullAccess
    if (sandbox && !(await confirmInterruptRunning())) return false
    const chk = await cw('tasks:folders:check', { path })
    if (!chk.ok) throw new Error(chk.reason ?? t('tasks.act.cannotAddFolder'))
    const res = await cw('tasks:folders:link', {
      folder,
      path: chk.normalized,
      mode,
      restart: true,
      ...(opts?.trust !== undefined ? { trust: opts.trust } : {})
    })
    setFolderSetFrom(folder, res)
    if (res.restarted && sandbox) await connectFolder(folder, false)
    return true
  } catch (err) {
    useTasks.setState({ error: errorMessage(err) })
    return false
  }
}

/** El nivel de acceso de la Ficha cambió: main relanza el servidor aislado si está ocioso y aquí se reconecta a él. */
export async function applyAccessChange(folder: string): Promise<void> {
  try {
    const r = await cw('tasks:access:apply', { folder })
    const { conn } = useTasks.getState()
    if (r === 'restarted' && useTasks.getState().folder === folder && conn && !conn.fullAccess) await connectFolder(folder, false)
  } catch (err) {
    useTasks.setState({ error: errorMessage(err) })
  }
}

/** Quita una carpeta adicional de la carpeta actual (reinicia el sandbox si está en marcha). */
export async function unlinkFolder(path: string): Promise<void> {
  const { folder, conn } = useTasks.getState()
  if (!folder) return
  try {
    const sandbox = !!conn && !conn.fullAccess
    if (sandbox && !(await confirmInterruptRunning())) return
    const res = await cw('tasks:folders:unlink', { folder, path, restart: true })
    setFolderSetFrom(folder, res)
    if (res.restarted && sandbox) await connectFolder(folder, false)
  } catch (err) {
    useTasks.setState({ error: errorMessage(err) })
  }
}

export type FolderRequestDecision =
  { kind: 'deny' } | { kind: 'later' } | { kind: 'stay' } | { kind: 'allow'; path: string; mode: FolderAccessMode; trust: boolean }

/** Texto de rechazo que recibe el agente cuando el usuario no concede la carpeta. */
export function folderRefusal(kind: 'deny' | 'later' | 'stay', path: string): string {
  // `stay`: la carpeta pedida no se puede usar nunca (p. ej. contiene los chats). Solo NIEGA y orienta; no concede nada.
  if (kind === 'stay')
    return `La carpeta ${path} no se puede usar en esta tarea; no la vuelvas a pedir. Sigue trabajando dentro de la carpeta de la tarea y deja ahí el resultado; no uses \`cd\` ni rutas con \`..\` para salir de ella.` // i18n-ignore: prompt al agente (se queda en español)
  return kind === 'deny'
    ? `El usuario denegó el acceso a ${path}; no lo vuelvas a pedir; adapta el plan para trabajar sin esa carpeta.` // i18n-ignore: prompt al agente (se queda en español)
    : `El usuario prefiere no dar acceso a ${path} por ahora; sigue sin esa carpeta y menciónalo en el resumen.` // i18n-ignore: prompt al agente (se queda en español)
}

/**
 * Responde a la tarjeta «quiere trabajar en otra carpeta» (permiso `external_directory`).
 * - Denegar / Ahora no: rechaza con un mensaje que orienta al agente.
 * - Permitir en Control total: `once`, o `always` + carpeta de confianza si se marcó «No volver a preguntar».
 * - Permitir en sandbox: la carpeta hay que vincularla y reiniciar el servidor (Seatbelt fija el perfil al
 *   lanzarlo): se confirma si hay otras tareas en curso, se rechaza la petición («se está concediendo
 *   acceso»), se vincula con reinicio, se reconecta y se le pide a la tarea que continúe sola.
 */
export async function answerFolderRequest(req: PermissionRequest, d: FolderRequestDecision): Promise<void> {
  const { conn, folder } = useTasks.getState()
  if (!conn || !folder) return
  const requested = folderRequestPaths(req).requested
  try {
    if (d.kind !== 'allow') {
      await replyPermission(req.id, 'reject', folderRefusal(d.kind, requested || 'esa carpeta'))
      return
    }
    if (conn.fullAccess) {
      if (d.trust) {
        await cw('tasks:trusted:set', { path: d.path, mode: d.mode })
        await replyPermission(req.id, 'always')
      } else {
        await replyPermission(req.id, 'once')
      }
      return
    }
    // Sandbox.
    const taskId = rootTaskId(req.sessionID)
    if (!(await confirmInterruptRunning(taskId))) return
    const chk = await cw('tasks:folders:check', { path: d.path })
    if (!chk.ok) throw new Error(chk.reason ?? t('tasks.act.cannotAddFolder'))
    await replyPermission(req.id, 'reject', 'Se está concediendo acceso; la tarea se reanudará sola.', true) // i18n-ignore: prompt al agente (se queda en español)
    const res = await cw('tasks:folders:link', { folder, path: chk.normalized, mode: d.mode, trust: d.trust, restart: true })
    setFolderSetFrom(folder, res)
    if (res.restarted) {
      await connectFolder(folder, false)
      if (useTasks.getState().phase !== 'ready') return
    }
    await openTask(taskId)
    await sendToTask(
      `Ya tienes acceso a ${chk.normalized} (${folderModeLabel(d.mode).toLowerCase()}). Continúa la tarea donde la dejaste.` // i18n-ignore: prompt al agente (se queda en español)
    )
  } catch (err) {
    useTasks.setState({ error: errorMessage(err) })
  }
}

/**
 * «Siempre»: responde `always` en OpenCode y guarda la regla en main (`tasks:rules:add`) para que valga al
 * reabrir la carpeta. No se guardan `external_directory`, `doom_loop`, `computer_*` ni patrones de borrado
 * (solo vale para esta sesión). Con `policy.disableAlwaysAllow` se responde solo `once`.
 */
export async function replyPermissionAlways(req: PermissionRequest): Promise<void> {
  const { folder, policy, activeTaskId } = useTasks.getState()
  // Un ayudante (subagente) nunca amplía lo permitido a la tarea: «Siempre» desde una hija vale solo «una vez» y no guarda regla.
  if (
    policy?.disableAlwaysAllow ||
    isProtectedPermission(req.metadata) ||
    isChildRequest(useSessions.getState().sessions, req.sessionID, activeTaskId)
  ) {
    await replyPermission(req.id, 'once')
    return
  }
  const patterns = rememberablePatterns(req)
  const rules = req.permission === 'bash' || req.permission === 'bgshell_start' ? subcommandRules(req.metadata) : null
  await replyPermission(req.id, 'always', undefined, false, rules?.length ? patterns : undefined)
  if (folder && patterns.length > 0) {
    cw('tasks:rules:add', { folder, permission: req.permission, patterns }).catch(() => undefined)
  }
}

// ───────────────────────────── Conversación: editar, continuar, exportar ─────────────────────────────

/** Espera (hasta `ms`) a que la tarea deje de estar ocupada, consultando al servidor. */
async function waitUntilIdle(taskId: string, target: ReturnType<typeof taskDestination>, ms = 4000): Promise<void> {
  const { client, directory } = target
  const until = Date.now() + ms
  while (sameTaskConnection(target) && Date.now() < until) {
    const res = await client.session.status({ directory }).catch(() => null)
    const t = res?.data?.[taskId]?.type
    if (!t || t === 'idle') {
      useSessions.getState().setStatus(taskId, 'idle')
      return
    }
    await new Promise((r) => setTimeout(r, 250))
  }
}

/**
 * «Editar y reintentar»: aborta si la tarea está trabajando, restaura los archivos al punto de ese
 * turno (si se guardó uno), deshace la conversación desde ese mensaje (`session.revert`), recarga y
 * envía el texto nuevo.
 */
export async function editAndRetry(taskId: string, userMessageId: string, text: string): Promise<void> {
  const trimmed = text.trim()
  if (!trimmed || faseCompactacion(taskId)) return
  const state = useTasks.getState()
  if (state.sending) return
  const target = taskDestination()
  const current = (): boolean => sameTaskConnection(target)
  const ensureConnected = (): void => {
    if (!current()) throw new Error(t('tasks.act.serverNotReady'))
    assertTaskFallbackCurrent(target.connection)
  }
  const selection =
    taskId === state.activeTaskId
      ? { model: currentTasksModel(), variant: currentTasksVariant() }
      : (state.taskModels[taskId] ?? taskModelOf(taskId))
  const model = selection?.model ?? resolveModelForMode('tasks')
  const variant = selection?.variant ?? undefined
  useTasks.setState({ sending: true })
  try {
    await stopIfBusy(taskId, target)
    if (needsTaskFallbackRefresh(target.connection) && !(await refreshTaskDestination(target))) return
    const { client, folder, directory } = target
    ensureConnected()
    const at = messageCreatedAt(taskId, userMessageId)
    const point = at === null ? null : pickPointForMessage(await listRestorePoints(folder, taskId).catch(() => []), at)
    ensureConnected()
    const restored = point ? await applyRestorePoint(folder, point.id, undefined, ensureConnected) : null
    ensureConnected()
    const res = await client.session.revert({ sessionID: taskId, directory, messageID: userMessageId })
    if (res.error) throw new Error(errorMessage(res.error))
    if (res.data) useSessions.getState().upsertSession(res.data)
    try {
      ensureConnected()
      await loadTask(taskId)
      ensureConnected()
      if (!(await sendToTaskNow(trimmed, target, taskId, model, variant, current))) ensureConnected()
    } catch (err) {
      const un = await client.session.unrevert({ sessionID: taskId, directory }).catch(() => null)
      if (un?.data) useSessions.getState().upsertSession(un.data)
      if (current()) await loadTask(taskId)
      throw err
    }
    if (restored && restored.failed.length > 0) setRestoreWarning(taskId, failedText(restored.failed))
  } finally {
    useTasks.setState({ sending: false })
  }
}

const limitPlace = (id: string | null) => ({ id, last: id ? lastLimitMessage(useSessions.getState().messages[id]) : null })
trackModelPicks('tasks', () => limitPlace(useTasks.getState().activeTaskId))

/** «Compactar» (error de contexto): resume la conversación de la tarea con `session.summarize`, como Code. */
export async function compactTask(taskId: string): Promise<void> {
  if (faseCompactacion(taskId)) return
  const target = taskDestination()
  const sessions = useSessions.getState()
  sessions.setError(taskId, null)
  sessions.setStatus(taskId, 'busy')
  const finalizar = iniciarCompactacion(taskId)
  try {
    if (needsTaskFallbackRefresh(target.connection) && !(await refreshTaskDestination(target)))
      throw new Error(t('tasks.act.serverNotReady'))
    const { client, folder } = target
    const mode = resolveModelForMode('tasks')
    // Sin elección conocida decide el motor, salvo que haya un límite que respetar.
    const m = taskChoice(taskId)?.model ?? (mode.freeOnly ? mode : undefined)
    if (m?.freeOnly) await verifyTaskFree(target.connection, client, sdkDir(folder), m)
    if (!sameTaskConnection(target)) throw new Error(t('tasks.act.serverNotReady'))
    assertTaskFallbackCurrent(target.connection)
    const res = await client.session.summarize({
      sessionID: taskId,
      directory: sdkDir(folder),
      providerID: m?.providerID,
      modelID: m?.modelID,
      ...compactLimitBody(m, chosenWithoutLimit('tasks', limitPlace(taskId), m))
    })
    const err = (res as { error?: unknown }).error
    if (err) throw err
  } catch (err) {
    sessions.setStatus(taskId, 'idle')
    sessions.setError(taskId, typeof err === 'object' && err ? err : String(err))
  } finally {
    finalizar()
  }
}

async function ensureEntries(taskId: string): Promise<import('../../../stores/sessions').MessageEntry[]> {
  // `loaded` y no la presencia/longitud de la lista: puede ser parcial por eventos sueltos (F6-B14).
  if (!useSessions.getState().loaded[taskId]) await loadTask(taskId)
  return useSessions.getState().messages[taskId] ?? []
}

/** «Continuar en una tarea nueva»: nueva tarea (mismo modelo y límite) con el encargo original y lo último concluido. */
export async function continueInNewTask(taskId: string): Promise<void> {
  const entries = await ensureEntries(taskId)
  const title = useSessions.getState().sessions[taskId]?.title ?? ''
  const prompt = buildContinuationPrompt(title, entries)
  const m = taskChoice(taskId)
  newTask()
  if (m) useTasks.setState({ taskModel: m.model, taskVariant: m.variant })
  await sendToTask(prompt)
}

/** Copiar o guardar (Markdown/PDF) la conversación de la tarea, con las opciones de exportación compartidas con Chat y Code. */
export function exportTaskConversation(taskId: string, action: ExportAction): Promise<void> {
  return runExportAction(action, async () => {
    const entries = await ensureEntries(taskId)
    const session = useSessions.getState().sessions[taskId]
    if (!session) return null
    return entriesToExportDoc(entries, { title: session.title, createdAt: session.time.created, splitAttachments })
  })
}

/** «Crear skill de esta tarea»: le pide a la propia tarea que guarde `.opencode/skills/<nombre>/SKILL.md`. */
export async function createSkillFromTask(taskId: string): Promise<void> {
  if (useTasks.getState().activeTaskId !== taskId) await openTask(taskId)
  await sendToTask(CREATE_SKILL_PROMPT)
}

// ───────────────────────────── Consulta lateral ─────────────────────────────

/** Abre la Consulta lateral de la tarea (la sesión hija se crea con el primer mensaje). */
export function openSideChat(taskId: string): void {
  useTasks.setState((s) => (s.sideChat?.taskId === taskId ? s : { sideChat: { taskId, sessionId: null } }))
}

/**
 * Pregunta algo sobre la tarea sin modificarla: sesión hija (`parentID`, no sale en la lista) con el agente
 * `chat`, cuyo `system` lleva la conversación de la tarea condensada.
 */
export async function sendSideChat(text: string): Promise<boolean> {
  const trimmed = text.trim()
  const side = useTasks.getState().sideChat
  if (!trimmed || !side) return false
  const target = taskDestination()
  const sessions = useSessions.getState()
  let sessionID = side.sessionId
  const current = (): boolean => {
    const now = useTasks.getState()
    return (
      sameTaskConnection(target) &&
      now.activeTaskId === side.taskId &&
      now.sideChat?.taskId === side.taskId &&
      now.sideChat.sessionId === sessionID
    )
  }
  if (!current()) return false
  if (sessionID && faseCompactacion(sessionID) && (!(await prepararEnvioCompactado(sessionID)) || !current())) return false
  if (needsTaskFallbackRefresh(target.connection) && (!(await refreshTaskDestination(target)) || !current())) return false
  const { client, directory } = target
  if (!sessionID) {
    const res = await client.session.create({
      directory,
      parentID: side.taskId,
      title: TASKS_TERMS.sideChat,
      agent: 'chat'
    })
    if (res.error || !res.data) throw new Error(errorMessage(res.error))
    if (!current()) return false
    sessions.upsertSession(res.data)
    sessionID = res.data.id
    const id = sessionID
    useSessions.setState((s) => ({ messages: { ...s.messages, [id]: s.messages[id] ?? [] }, loaded: { ...s.loaded, [id]: true } }))
    useTasks.setState((s) => (s.sideChat?.taskId === side.taskId ? { sideChat: { taskId: side.taskId, sessionId: id } } : {}))
  }
  const entries = await ensureEntries(side.taskId)
  if (!current() || faseCompactacion(sessionID)) return false
  const title = useSessions.getState().sessions[side.taskId]?.title ?? ''
  const model = withModeLimit(currentTasksModel())
  const variant = currentTasksVariant()
  if (model.freeOnly) {
    await verifyTaskFree(target.connection, client, directory, model)
    if (!current() || faseCompactacion(sessionID)) return false
  }
  assertTaskFallbackCurrent(target.connection)
  sessions.setError(sessionID, null)
  sessions.setStatus(sessionID, 'busy')
  try {
    const res = await client.session.promptAsync({
      sessionID,
      directory,
      agent: 'chat',
      model: { providerID: model.providerID, modelID: model.modelID },
      ...(variant ? { variant } : {}),
      system: buildSideChatSystem(title, entries),
      parts: freeRequestParts(model, [{ type: 'text', text: trimmed }])
    })
    if (res.error) throw new Error(errorMessage(res.error))
    return true
  } catch (err) {
    sessions.setStatus(sessionID, 'idle')
    sessions.setError(sessionID, errorMessage(err))
    throw err
  }
}

/** Cierra la Consulta lateral (aborta la respuesta en curso; la sesión hija se conserva). */
export function closeSideChat(): void {
  const side = useTasks.getState().sideChat
  useTasks.setState({ sideChat: null })
  const { client, folder } = useTasks.getState()
  if (side?.sessionId && client && folder) {
    const run = useSessions.getState().status[side.sessionId]
    if (run && run !== 'idle') void client.session.abort({ sessionID: side.sessionId, directory: sdkDir(folder) }).catch(() => undefined)
  }
}

// ───────────────────────────── Archivadas, grupos y navegación ─────────────────────────────

/**
 * Restaura una tarea archivada con `session.update({time:{archived:0}})`. Si el servidor lo rechaza o la
 * sesión sigue archivada, respaldo: `metadata.unarchivedAt` (ver `isArchivedSession`).
 */
export async function restoreTask(sessionId: string): Promise<void> {
  const { client, folder } = ctx()
  const known = useSessions.getState().sessions[sessionId]
  const first = await client.session.update({ sessionID: sessionId, directory: sdkDir(folder), time: { archived: 0 } })
  let data = first.error ? undefined : first.data
  if (!data || isArchivedSession(data)) {
    const second = await client.session.update({
      sessionID: sessionId,
      directory: sdkDir(folder),
      metadata: { ...(data?.metadata ?? known?.metadata ?? {}), unarchivedAt: Date.now() }
    })
    if (second.error) throw new Error(errorMessage(second.error))
    data = second.data ?? data
  }
  if (data) useSessions.getState().upsertSession(data)
}

/** «Mover a grupo…»: asigna (o quita con `null`/vacío) el grupo de la tarea. Persistido en main. */
export async function moveTaskToGroup(sessionId: string, group: string | null): Promise<void> {
  const clean = group?.trim().slice(0, 80) || null
  await setTaskMeta(sessionId, { group: clean })
}

/** Abre una tarea de cualquier carpeta/modo (vistas «Fijadas»/«Activas»): cambia a Tareas y conecta si hace falta. */
export async function openTaskAnywhere(t: { sessionId: string; folder: string; fullAccess: boolean }): Promise<void> {
  useUi.getState().openSettings(false)
  useUi.getState().setMode('tasks')
  const st = useTasks.getState()
  if (st.folder !== t.folder || st.fullAccess !== t.fullAccess || st.phase !== 'ready') {
    rememberFullAccess(t.folder, t.fullAccess)
    await connectFolder(t.folder, t.fullAccess)
  }
  if (useTasks.getState().phase !== 'ready') return
  await openTask(t.sessionId)
}
