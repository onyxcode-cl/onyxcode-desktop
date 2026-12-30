import { ErrorDeEnvio } from '../../../lib/conversation/errors'
import { permissionClosed } from '../../../lib/permission-closed'
import { verifyTaskFree } from './free-price'
import { closeRequest, permissionCycle, rejectStopped, isStoppedRequest, stopTaskApprovals, knownTaskRoot } from './permission-cycle'
import { deferTaskChange } from './working-change'
import { faseCompactacion, iniciarCompactacion, prepararEnvioCompactado } from '../../../lib/compactacion'
/** Acciones del modo Tareas (carpetas, tareas, permisos). */
import { useRejectionNotices, rejectedPermissionDetail } from '../../../stores/rejection-notices'
import type { PasteRejected } from '@shared/paste-files'
import { subcommandRules } from '@shared/auto-review'
import type { Message, PermissionRequest } from '@opencode-ai/sdk/v2/client'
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
import { compactLimitBody, freeRequestParts } from '@shared/free-request'
import { currentAiGate } from '../../../lib/ai-gate'
import { acuseMensaje, idTransporte } from '../../../lib/acuse-mensaje'
import { deshacerReintento, revertirParaReintento } from '../../../lib/revertir-para-reintento'
import { esperarReposo } from '../../../lib/esperar-reposo'
import { latenciaAdmision, latenciaEnvio } from '../../../lib/latencia'
import type { VideoReminderRequest } from '../../../lib/video-reminder'
import { errorMessage, type OpencodeClient } from '../../../lib/opencode'
import { useServer } from '../../../stores/server'
import { useSessions } from '../../../stores/sessions'
import { isChildRequest, liveBackgroundChildIds } from '../../code/impl/child-sessions'
import { laterTurnAdmitted, startTurn } from '../../code/impl/turn-origin'
import { useSettings } from '../../../stores/settings'
import { automaticMode, chosenWithoutLimit, resolveModelForMode, trackModelPicks } from '../../settings/preferences'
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
  prepareFolderResume,
  stopFolderResume,
  visibleFolderResume,
  type FolderResume,
  hasTaskModel,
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
  reconnectFolder,
  readyTaskSelection,
  taskSelection,
  taskSelectionKnown,
  needsTaskFallbackRefresh,
  refreshComputerStatus,
  refreshTaskFallback,
  rememberFullAccess,
  rootTaskId,
  clearTaskPermission,
  clearTaskQuestion,
  fullControlStopped,
  refreshKillState,
  setTaskMeta,
  taskModelOf,
  useTasks
} from './store'
import { choose, navigate, sinceNow } from './navigation'
import { boxOwner, enterBox, joinBoxes, moveBox, newBoxOwner, shelveWaiting, type TaskBox } from './boxes'
import {
  boxStays,
  giveFolder,
  leaveBox,
  loseAccess,
  moveNewTask,
  newDraftRequests,
  newTaskWaits,
  requestAttachments,
  setAside
} from './late-attachments'
import { markFirstStepDone } from '../../../stores/first-steps'
import { sdkDir, showPath } from './conn-paths'
import { hideRevertedEntries } from './conversation-logic'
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

/** Texto de la app que la persona pidió enviar con un botón. Va a esa tarea aunque después se abra otra, y sin lo que haya en la caja. */
export const APP_MESSAGE = { automatic: (): boolean => true }

// ── Red de Tareas (aviso "Se bloqueó el acceso a…") ──

/** Tras permitir un host, reanuda la tarea: la abre (si no es la activa) y le pide que reintente. */
export async function retryAfterNetworkAllow(taskId: string, host: string): Promise<void> {
  if (useTasks.getState().activeTaskId !== taskId) await openTask(taskId)
  // Si mientras se abría la persona pasó a otra cosa, el mensaje no se desvía allí.
  if (useTasks.getState().activeTaskId !== taskId) return
  await sendToTask(`Reintenta, ya tienes acceso a ${host}`, currentTasksModel(), APP_MESSAGE) // i18n-ignore: prompt al agente (se queda en español)
}

// ── "Permitir borrar" (Seatbelt: file-write-unlink) ──

export type DeleteGrantScope = { folder: string | null; conn: TasksConnection | null }

/**
 * Concede/retira "Permitir borrar" para la carpeta del botón pulsado. El proceso principal reinicia el
 * servidor sandboxeado para que el nuevo perfil Seatbelt tome efecto: si estaba en modo sandbox,
 * reconectamos (nuevo cliente/URL) y la tarea activa queda cerrada — el usuario debe reabrirla y
 * pedirle al agente que continúe, salvo desde «Activar permiso y reintentar» (`resuming`).
 */
export async function setDeleteGrantAllowed(
  allowed: boolean,
  scope: DeleteGrantScope,
  /** La continuación que sigue pendiente al reconectar. Si la persona la canceló, se queda en la tarea que esté viendo. */
  resuming?: () => FolderResume | null
): Promise<void> {
  const { folder, conn } = scope
  const current = useTasks.getState()
  // El destino viene del botón renderizado; nunca se sustituye por la carpeta global tras navegar.
  if (!folder || current.folder !== folder || current.conn !== conn) throw new Error(t('tasksComputer.delete.changed'))
  useTasks.setState({ deleteGrantBusy: true })
  try {
    let restarted = true
    const now = await cw('tasks:deleteGrant:set', { folder, allowed }).catch(async (err: unknown) => {
      // main guarda antes de reiniciar. Si lo que falló fue el arranque, el motor anterior ya no está y hay que volver a conectar.
      const saved = current.deleteGrant !== allowed && (await cw('tasks:deleteGrant:get', { folder }).catch(() => null)) === allowed
      if (!saved) throw err
      restarted = false
      return allowed
    })
    const state = useTasks.getState()
    if (state.folder !== folder) throw new Error(t('tasksComputer.delete.changed'))
    useTasks.setState({ deleteGrant: now })
    // Aunque la conexión haya cambiado mientras tanto, main reinició el motor aislado de esta carpeta.
    if (state.conn && !state.conn.fullAccess) {
      const resume = (restarted && state.conn === conn && resuming?.()) || null
      await (resuming ? reconnectRestarted(folder, resume) : connectFolder(folder, false))
    }
    if (!restarted || state.conn !== conn) throw new Error(t('tasksComputer.delete.restartError'))
  } finally {
    useTasks.setState({ deleteGrantBusy: false })
  }
}

/**
 * Conecta con el motor aislado que main acaba de reiniciar. Con `resume`, la tarea vuelve sola. Sin ella, la persona la canceló o ya no
 * procede: sigue en la tarea que esté viendo, o en el inicio, sin pasar por otra vista. Lo que dejó sin enviar en el otro modo la espera.
 */
async function reconnectRestarted(folder: string, resume: FolderResume | null): Promise<void> {
  const { activeTaskId, returnTask } = useTasks.getState()
  const connecting = reconnectFolder(folder, false, resume)
  if (returnTask) useTasks.setState({ returnTask })
  if (!resume && activeTaskId) await showTask(activeTaskId)
  await connecting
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
export async function ensureTasksFolderReadable(dir: string, opts: { passive?: boolean; current?: () => boolean } = {}): Promise<boolean> {
  return ensureFolderReadable(dir, { reask: !opts.passive, owner: 'tasks', current: opts.current })
}

/** Elegir una carpeta ya conocida de la lista: antes se comprueba el permiso de macOS (acción de la persona). */
export async function selectFolderChecked(folder: string): Promise<void> {
  const here = choose()
  if (!(await ensureTasksFolderReadable(folder, { current: here })) || !here()) return
  await selectFolder(folder)
}

/** Reintento desde la tarjeta de permisos de macOS (Tareas): vuelve al mismo camino que «Elegir carpeta». */
export async function reopenBlockedFolder(dir: string, opts: { passive?: boolean; current?: () => boolean } = {}): Promise<void> {
  await connectChosenFolder(dir, opts)
}

async function connectChosenFolder(picked: string, opts: { passive?: boolean; current?: () => boolean } = {}): Promise<void> {
  const here = opts.current ?? choose()
  useTasks.setState({ error: null })
  if (!(await ensureTasksFolderReadable(picked, { ...opts, current: here })) || !here()) return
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
  let here = choose()
  try {
    const chk = await cw('tasks:folders:check', { path })
    if (!here()) return
    // Desde aquí es ir a ella, y lo que falle es de esta carpeta.
    here = () => true
    if (!chk.ok) {
      useTasks.setState({ error: chk.reason ?? t('tasks.act.cannotAddFolder') })
      return
    }
    if (useTasks.getState().conn?.fullAccess) {
      useTasks.setState({ error: null })
      rememberFullAccess(chk.normalized, true)
      await goToFolder(chk.normalized, true)
      return
    }
    await connectChosenFolder(chk.normalized)
  } catch (err) {
    if (here()) useTasks.setState({ error: errorMessage(err) })
  }
}

/** Modo unificado: «Seguir en otra carpeta…» espera la aprobación de una carpeta nueva con el borrador a dejar. */
let continuation: { folder: string; draft: string } | null = null

/**
 * Conecta la carpeta aislada, abre una tarea nueva vacía y deja el borrador (si lo hay) sin enviarlo. El chat anterior no se toca.
 * Si la persona va a otro sitio mientras conecta, o escribe algo, manda eso.
 */
async function finishContinue(path: string, draft: string): Promise<void> {
  useUnified.setState({ wantAuto: false })
  leaveBox(newBoxOwner({ folder: path, fullAccess: false }))
  const before = useTasks.getState().draft
  if ((await connectFolder(path, false)) === false) return
  showNewTask()
  if (useTasks.getState().draft === before) useTasks.setState({ draft })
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
      choose()
      continuation = { folder: picked, draft }
      useTasks.setState({ pendingApproval: picked })
    }
  } catch (err) {
    useTasks.setState({ error: errorMessage(err) })
  }
}

export async function approvePending(): Promise<void> {
  const folder = useTasks.getState().pendingApproval
  if (!folder) return
  let here = choose()
  // Mientras main la registra puede haberse elegido otra, con su propia pregunta.
  const answered = (): void => {
    if (useTasks.getState().pendingApproval === folder) useTasks.setState({ pendingApproval: null })
  }
  // La que espera puede ser de otra carpeta que se eligió antes y no se llegó a aprobar.
  const c = continuation?.folder === folder ? continuation : null
  continuation = null
  useTasks.setState({ error: null })
  try {
    const approved = await cw('tasks:approveFolder', { folder })
    answered()
    await loadFolders()
    if (!here()) return
    here = () => true
    if (c) await finishContinue(approved.path, c.draft)
    else await selectFolder(approved.path)
  } catch (err) {
    answered()
    if (here()) useTasks.setState({ error: errorMessage(err) })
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
  await goToFolder(folder, fullAccessFor(folder))
}

/** La persona elige una carpeta: llega a su tarea nueva, y lo que se quedó en otra tarea no la acompaña. */
async function goToFolder(folder: string, fullAccess: boolean): Promise<void> {
  leaveBox(newBoxOwner({ folder, fullAccess }))
  if ((await connectFolder(folder, fullAccess)) !== false) useTasks.setState((s) => enterBox(s, newBoxOwner(s)))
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
  giveFolder(created.path)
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

/** Devuelve a la caja lo que quedó sin enviar. Si la persona escribió algo mientras tanto, va detrás. */
function putBack(box: TaskBox): void {
  useTasks.setState((now) => joinBoxes(box, now))
}

/**
 * Cambiar de servidor no mueve sesiones ni envía mensajes. Solo se reabre una conversación en su propio servidor, y no si la persona fue a
 * otro sitio desde que pidió el cambio (`here`).
 */
async function switchTaskServer(folder: string, fullAccess: boolean, here = sinceNow()): Promise<boolean> {
  const start = useTasks.getState()
  const { folder: from, activeTaskId, draft, attachments, elements, returnTask, folders, fullAccess: wasFull } = start
  const restore = returnTask?.folder === folder && returnTask.fullAccess === fullAccess ? returnTask : null
  const allowed = fullAccess || folders.some((f) => f.path === folder)
  // Una tarea nueva con algo que llegó tarde o está por llegar, o a la que en el otro sitio ya la espera otra, no se mezcla con ninguna.
  const there = newBoxOwner(allowed ? { folder, fullAccess } : { folder: null, fullAccess: false })
  const waits = start.boxes[there]
  const own = boxStays()
  const apart =
    boxOwner(start) === newBoxOwner(start) && newBoxOwner(start) !== there && (own || (!!waits && !(allowed && restore && from)))
  const previous =
    !apart && (activeTaskId || (from && restore && (draft || attachments.length || elements.length)))
      ? {
          folder,
          fullAccess: wasFull,
          activeTaskId,
          ...(own ? { draft: '', attachments: [], elements: [] } : { draft, attachments, elements })
        }
      : null
  // El borrador de una tarea nueva no se queda esperando en su modo: va con la persona, y con él sus archivos, que son de esta carpeta.
  const moving = !apart && !previous && !restore ? { draft: '', attachments, elements } : null
  const moveRequests = moving && newDraftRequests()
  // Lo que llegó tarde a una tarea espera en su caja, no con lo que vuelve al deshacer el cambio.
  if (previous && own) setAside()
  // Lo escrito sin carpeta no es de ningún modo: se queda en la caja, detrás de lo que esperaba aquí.
  if (previous || (restore && from && !apart)) useTasks.setState({ draft: '' })
  rememberFullAccess(folder, fullAccess)
  if (!allowed) {
    if (apart) {
      dropPlace()
      return true
    }
    // La carpeta de trabajo de Acceso completo no implica autorización para el entorno aislado.
    clearFolder()
    // Sin carpeta no hay dónde usar los archivos: esperan en ella.
    const files = moving && (attachments.length || elements.length) ? { folder, fullAccess: wasFull, activeTaskId, ...moving } : null
    useTasks.setState((s) => ({ ...enterBox(s, newBoxOwner(s)), returnTask: previous ?? files }))
    return true
  }
  // Si allí ya hay otra tarea, esta se queda en su sitio. Si no, va con la persona. Los archivos que dejó allí al quedarse sin carpeta son suyos.
  const stays = apart && (restore ? !!from || !!restore.activeTaskId : !!waits && (!!from || !!waits.draft))
  const move = apart && !stays ? moveNewTask() : null
  move?.({ folder, fullAccess })
  if (stays) setAside()
  // Lo que vuelve se coloca al llegar, una sola vez, aunque la persona abra antes esa tarea.
  if (restore) useTasks.setState({ returnTask: null })
  // Si ya fue a otro sitio, solo falta reponer la conexión: no es otra elección que deje atrás la suya.
  const arrived = here() ? (await connectFolder(folder, fullAccess)) !== false : (await reconnectFolder(folder, fullAccess), false)
  let now = useTasks.getState()
  // Si main lo rechazó, vuelve a donde haya quedado la persona.
  if (now.folder === folder ? now.fullAccess !== fullAccess : now.folder === from) move?.(now)
  const landed = now.folder === folder && now.fullAccess === fullAccess
  if (!now.activeTaskId && !now.sending && (landed ? !restore : apart)) useTasks.setState((s) => enterBox(s, newBoxOwner(s)))
  now = useTasks.getState()
  if (now.folder !== folder) {
    if (restore) useTasks.setState(({ boxes }) => shelveWaiting({ boxes, returnTask: restore }))
    // El texto acompaña a la persona a otra carpeta, como siempre. Los adjuntos son de la anterior.
    if (previous?.draft) putBack({ draft: previous.draft, attachments: [], elements: [] })
    return false
  }
  if (moving) {
    putBack(moving)
    moveRequests?.({ fullAccess: now.fullAccess })
  }
  if (!arrived || now.activeTaskId || now.sending) {
    // Fue a otra tarea, o «Cambiar a Control total y continuar» ya está enviando. Lo que dejó sin enviar en este modo vuelve a la caja, y lo
    // del otro la espera al volver.
    const [box, waiting] = now.fullAccess === fullAccess ? [restore, previous] : [previous, restore]
    const free = !now.draft && !now.attachments.length && !now.elements.length
    useTasks.setState({ returnTask: waiting })
    if (box && (free || !now.sending)) putBack(box)
    return false
  }
  // Si main rechazó el acceso y connectFolder volvió al entorno de origen, recupera ese mismo hilo. Lo del otro modo sigue esperando allí.
  const returned = now.fullAccess !== fullAccess
  const resume = returned ? previous : restore
  useTasks.setState({ returnTask: returned ? restore : previous })
  // Vuelve a la caja aunque el motor no arranque o la tarea ya no esté.
  if (resume) putBack(resume)
  if (resume && !resume.activeTaskId) useTasks.setState((s) => enterBox(s, newBoxOwner(s)))
  if (now.phase !== 'ready' || !now.conn || now.conn.fullAccess !== now.fullAccess) return false
  if (resume?.activeTaskId) {
    const id = resume.activeTaskId
    const { sessions, sessionSource } = useSessions.getState()
    const task = sessions[id]
    if (task && sessionSource[id] === now.conn.baseUrl && task.directory === sdkDir(folder) && !isArchivedSession(task)) {
      await showTask(id)
      const after = useTasks.getState()
      return !returned && after.conn === now.conn && after.activeTaskId === id
    }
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
      const here = choose()
      disconnect()
      const failure = await cw('tasks:revokeFullAccess', { folder }).then(
        () => null,
        (err: unknown) => errorMessage(err)
      )
      const now = useTasks.getState()
      // Otra conexión ya se encarga. Si solo cambió de tarea, hay que conectar igual: el servidor anterior ya no está.
      if (now.folder !== folder || now.phase !== 'idle') return
      const ready = await switchTaskServer(folder, false, here)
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
  await goToFolder(picked, true)
}

export function cancelFullAccess(): void {
  useTasks.setState({ pendingFullAccess: null })
}

export async function checkComputer(signal?: AbortSignal): Promise<void> {
  await refreshComputerStatus(signal)
}

/** Abre los prompts de macOS / Ajustes › Privacidad y vuelve a comprobar. */
export async function requestComputerPermissions(signal?: AbortSignal): Promise<void> {
  await cw('computer:requestPermissions')
  if (!signal?.aborted) await refreshComputerStatus(signal)
}

/** Sesiones de la carpeta actual que están trabajando. */
function busySessionIds(): string[] {
  const { folder } = useTasks.getState()
  const { sessions, status } = useSessions.getState()
  return Object.keys(status).filter((id) => status[id] !== 'idle' && (!folder || sessions[id]?.directory === sdkDir(folder)))
}

/** Aborta todas las tareas en curso de la carpeta (tras detener el control del Mac). */
export async function abortBusyTasks(): Promise<void> {
  stopFolderResume()
  const { client, folder, activeTaskId } = useTasks.getState()
  if (!client || !folder) return
  const ids = new Set(busySessionIds())
  if (activeTaskId) ids.add(activeTaskId)
  await stopTaskSessions(client, sdkDir(folder), ids)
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
  const state = useTasks.getState()
  // Durante la reconexión no hay tarea activa, pero sí la que se va a reanudar.
  const taskId = state.activeTaskId ?? visibleFolderResume(state)?.taskId
  // Detener el control aunque el servidor del modelo tarde en contestar al aborto.
  await Promise.all([abortTask(), taskId && stopTaskApps(taskId)])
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

/** La persona se queda sin la carpeta en la que estaba. */
function dropPlace(): void {
  loseAccess(null)
  clearFolder()
  useTasks.setState((s) => enterBox(s, newBoxOwner(s)))
}

/**
 * Tras retirar el Control total en Ajustes: quien seguía en esa carpeta pasa al entorno aislado, o a «sin carpeta» si no estaba autorizada.
 * Si mientras tanto fue a otra, se queda en ella.
 */
export async function leaveRevokedFolder(folder: string): Promise<void> {
  rememberFullAccess(folder, false)
  const now = useTasks.getState()
  if (now.folder !== folder || !now.fullAccess) return
  if (!now.folders.some((f) => f.path === folder)) return dropPlace()
  loseAccess(folder)
  // Los archivos de una tarea nueva ya están en esta carpeta, que sigue autorizada: siguen con ella, o esperan aquí si la persona se va.
  const { attachments, elements, ...left } = useTasks.getState()
  const files = { folder, fullAccess: false, activeTaskId: null, draft: '', attachments, elements }
  await goToFolder(folder, false)
  if (boxOwner(left) !== newBoxOwner(left) || !(attachments.length || elements.length)) return
  const here = useTasks.getState()
  if (boxOwner(here) === newBoxOwner(files)) putBack({ draft: '', attachments, elements })
  else useTasks.setState(({ boxes, returnTask }) => ({ ...shelveWaiting({ boxes, returnTask: files }), returnTask }))
}

export async function forgetFolder(folder: string): Promise<void> {
  try {
    await cw('tasks:removeFolder', { folder })
    if (useTasks.getState().folder === folder) dropPlace()
    await loadFolders()
  } catch (err) {
    useTasks.setState({ error: errorMessage(err) })
  }
}

export function newTask(): void {
  const { folder } = newTaskPlace()
  // Lo que espera en la carpeta de otro chat sin enviar solo sirve en ella.
  if (folder && folder !== useTasks.getState().folder) return void goToFolder(folder, false)
  leaveForNewTask()
}

function leaveForNewTask(): void {
  navigate()
  leaveBox(newBoxOwner(newTaskPlace()))
  showNewTask()
}

/**
 * Dónde empieza la próxima tarea nueva. Modo unificado: sin haber elegido carpeta parte SIN carpeta; si la actual es la carpeta automática
 * de un chat (ruta real guardada), se suelta para que el siguiente envío cree OTRA y no comparta la del chat anterior. Una carpeta que la
 * persona eligió se respeta. Si una tarea nueva dejó algo esperando, es a esa.
 */
function newTaskPlace(): { folder: string | null; fullAccess: boolean } {
  const { folder, fullAccess, folders, activeTaskId, folderResume } = useTasks.getState()
  const here = { folder, fullAccess }
  if (!useUnified.getState().on || (folder && !isChatFolderPath(folder))) return here
  if (!activeTaskId && !folderResume && boxStays()) return here
  if (newTaskWaits(null)) return { folder: null, fullAccess: false }
  const waiting = (folders ?? []).find((f) => isChatFolderPath(f.path) && newTaskWaits(f.path))
  return { folder: waiting?.path ?? null, fullAccess: false }
}

/** Deja delante una tarea nueva tras conectar su carpeta, sin que cuente como navegación de la persona. */
export function showNewTask(): void {
  if (useTasks.getState().folder && !newTaskPlace().folder) clearFolder()
  // Sin tarea activa se vuelve al modelo del modo Tareas (que `setTaskModel` ya recuerda).
  // Como al abrir otra tarea, la que se estaba reconectando ya no vuelve a ponerse delante.
  useTasks.setState((s) => ({
    ...enterBox(s, newBoxOwner(s)),
    activeTaskId: null,
    folderResume: null,
    taskModel: null,
    taskVariant: null,
    sideChat: null
  }))
}

/** Modo unificado: «Sin carpeta (chat nuevo)» del menú. Suelta la carpeta actual (el historial queda en ella) y el próximo envío crea una carpeta de chat nueva. */
export function startChatWithoutFolder(): void {
  useUnified.setState({ wantAuto: false })
  leaveBox(newBoxOwner({ folder: null, fullAccess: false }))
  clearFolder()
  newTask()
}

export async function openTask(sessionID: string): Promise<void> {
  navigate()
  leaveBox(sessionID)
  await showTask(sessionID)
}

/** Pone la tarea delante sin que cuente como navegación de la persona. */
export async function showTask(sessionID: string): Promise<void> {
  useTasks.setState((s) => ({
    ...enterBox(s, sessionID),
    activeTaskId: sessionID,
    folderResume: s.folderResume?.taskId === sessionID ? s.folderResume : null,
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

/**
 * Diálogo nativo para adjuntar archivos: se copian a la carpeta y quedan listos para el próximo mensaje de donde se pidieron. Devuelve si
 * la persona sigue ahí; si no, tampoco se le enseña el error de otra tarea.
 */
export async function attachFiles(): Promise<boolean> {
  const { folder } = useTasks.getState()
  if (!folder) throw new Error(t('tasks.act.pickFolderFirst'))
  const { here, deliver, end } = requestAttachments()
  try {
    deliver(await cw('tasks:importFiles', { folder }))
  } catch (err) {
    if (here()) throw err
  } finally {
    end()
  }
  return here()
}

/** Pegar en el compositor: main guarda en la carpeta los archivos/imagen del portapapeles (validados). Devuelve cuántos se añadieron, los rechazos y si la persona sigue donde pegó. */
export async function pasteFromClipboard(): Promise<{ added: number; rejected: PasteRejected[]; here: boolean }> {
  const { folder } = useTasks.getState()
  if (!folder) return { added: 0, rejected: [], here: true }
  const { here, deliver, end } = requestAttachments()
  try {
    const { files, rejected } = await cw('tasks:pasteFromClipboard', { folder })
    deliver(files)
    return { added: files.length, rejected: here() ? rejected : [], here: here() }
  } catch (err) {
    if (here()) throw err
    return { added: 0, rejected: [], here: false }
  } finally {
    end()
  }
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
 * `opts.automatic`: el mensaje lo pone la app para continuar y dice si sigue pendiente. No usa ni vacía lo que la persona tenga sin enviar.
 */
export async function sendToTask(rawText: string, model?: ModelRef, opts?: { variant?: string; automatic?: () => boolean }): Promise<void> {
  const state = useTasks.getState()
  // El compositor se bloquea durante las comprobaciones, la creación y el punto de restauración.
  if (state.sending) return
  const id = state.activeTaskId
  const run = id ? useSessions.getState().status[id] : undefined
  const compactando = id && faseCompactacion(id)
  if (run === 'busy' && !compactando) return
  const target = taskDestination()
  const registered = !!id && !!useSessions.getState().sessions[id]
  const { stopped } = permissionCycle(target.client)
  const before = id ? stopped.get(id) : undefined
  const replace = Symbol()
  // El envío es de la tarea donde se pidió: abrir otra no lo desvía ni lo cancela. Sí se cancela, con el texto en la caja, si esa tarea
  // se borró o cambió la carpeta o la conexión.
  const current = (): boolean =>
    sameTaskConnection(target) &&
    (!id ||
      (!!useSessions.getState().sessions[id] === registered &&
        (!stopped.has(id) || stopped.get(id) === before || stopped.get(id) === replace)))
  const visible = (): boolean => sameTaskConnection(target) && useTasks.getState().activeTaskId === id
  const selected = currentTasksModel()
  let wanted = model ?? selected
  // Se captura antes de cualquier espera. Abrir otra tarea no cambia el permiso de usar el valor de fábrica.
  const automatic = !model && !hasTaskModel() && automaticMode('tasks')
  let variant = opts?.variant ?? (sameModel(wanted, selected) ? currentTasksVariant() : undefined)
  const unknown = !!id && !taskSelectionKnown(id) && sameModel(wanted, selected)
  useTasks.setState({ sending: true })
  try {
    // Recién abierta, el selector aún puede mostrar el modelo del modo: sale con el de su historial o no sale.
    const own = id && unknown ? await readyTaskSelection(id) : null
    if (own) {
      wanted = own.model
      variant = opts?.variant ?? own.variant ?? undefined
    }
    if (!current()) return
    if (id && compactando) {
      if (!(await prepararEnvioCompactado(id)) || !visible() || faseCompactacion(id)) return
    } else if (id && run === 'retry') {
      sendableModel(wanted, automatic && !own)
      if (!(await stopForReplacement(id, target, replace))) return
    }
    if (!current()) return
    await sendToTaskNow(rawText, target, id, wanted, variant, current, {
      allowFactory: automatic && !own,
      composer: opts?.automatic ? undefined : state,
      pending: opts?.automatic,
      visible
    })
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

/** Quita lo enviado de la caja de `owner`: la suya propia, si se quedó en ella, o la que va con la persona. */
function clearSentComposer(composer: TaskBox, folder: string, owner: string, created?: string | null): void {
  const rest = (box: TaskBox): TaskBox => ({
    draft: box.draft === composer.draft ? '' : box.draft,
    attachments: box.attachments.filter((item) => !composer.attachments.includes(item)),
    elements: box.elements.filter((item) => !composer.elements.includes(item))
  })
  useTasks.setState((now) => {
    const own = boxOwner(now) === owner ? undefined : now.boxes[owner]
    return {
      ...(created ? { activeTaskId: created } : {}),
      ...(own ? { boxes: { ...now.boxes, [owner]: rest(own) } } : rest(now)),
      // Lo que se envió ya es de la tarea creada: la próxima nueva empieza como siempre.
      ...(created && !own ? moveBox(now, owner, null) : {})
    }
  })
  stopPicking({ kind: 'tasks', folder })
}

type TaskSendOptions = {
  allowFactory?: boolean
  composer?: TaskBox
  /** ¿Sigue delante la tarea donde se pidió? Solo decide qué se enseña, nunca a dónde va el mensaje. */
  visible?: () => boolean
  /** Continuación automática: deja de estar pendiente si la persona la cancela o pasa a otra cosa antes de que salga. */
  pending?: () => boolean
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

const TURN_READ_MS = 1500

/**
 * Averigua si una conversación detenida ya va por un turno posterior al mensaje enviado, p. ej. uno pedido desde el celular.
 * `later` mira lo que se sabe en ese instante: los eventos, la lectura y los permisos que main ya acreditó. Hay que llamarla justo
 * antes de actuar, porque ese turno puede aparecer durante `read`. Si nada lo demuestra, Detener manda.
 */
function turnWatch(client: OpencodeClient, directory: string) {
  let reading: Promise<void> | undefined
  let last: Message | undefined
  const after = (info: Message | undefined, messageID: string): boolean =>
    !!info && (info.role === 'assistant' ? info.parentID : info.id) > messageID
  const later = (sessionID: string, messageID?: string): boolean =>
    laterTurnAdmitted(client, sessionID) ||
    (!!messageID && (after(useSessions.getState().messages[sessionID]?.at(-1)?.info, messageID) || after(last, messageID)))
  /** Una sola lectura por envío. El plazo no depende de que el motor respete la señal. */
  const read = (sessionID: string, messageID?: string): Promise<void> => {
    if (!messageID || later(sessionID, messageID)) return Promise.resolve()
    return (reading ??= new Promise<void>((resolve) => {
      const limit = new AbortController()
      const timer = setTimeout(() => {
        limit.abort()
        resolve()
      }, TURN_READ_MS)
      void Promise.resolve()
        .then(() => client.session.messages({ sessionID, directory, limit: 1 }, { signal: limit.signal }))
        .then((r) => void (last = r.data?.at(-1)?.info))
        .catch(() => undefined)
        .finally(() => {
          clearTimeout(timer)
          resolve()
        })
    }))
  }
  return { later, read }
}

/** Modelo con el que sale un envío. Lanza si el elegido no está disponible: no se cambia por otro sin que la persona lo pida. */
function sendableModel(wanted: ModelRef, automatic = false): ModelRef {
  const { effective, gate, unavailable } = currentAiGate(wanted, { strict: true, automatic })
  if (unavailable) throw new Error(wanted.freeOnly ? t('errors.freePrice') : t('chat.modelUnavailable.send', { model: wanted.modelID }))
  if (gate.blocked || !effective) throw NO_AI_ERROR
  return effective
}

async function sendToTaskNow(
  rawText: string,
  target: ReturnType<typeof taskDestination>,
  sessionID: string | null,
  wanted: ModelRef,
  requestedVariant: string | undefined,
  current: () => boolean,
  { composer, reminder, instruction, autoVariant, visible = current, pending, allowFactory }: TaskSendOptions = {}
): Promise<boolean> {
  // La aprobación de una tarea nueva es la elegida al enviar, no la de la tarea que esté abierta cuando termine de crearse.
  const chosen = { state: useTasks.getState(), draft: useUnified.getState() }
  // Lo mismo con los archivos pedidos para ella que aún no han llegado.
  const moveRequests = sessionID ? null : newDraftRequests()
  const owner = sessionID ?? boxOwner(useTasks.getState())
  const { stopped } = permissionCycle(target.client)
  const stopAtStart = sessionID ? stopped.get(sessionID) : undefined
  const resumed = new Map<string, symbol>()
  if (instruction && !current()) return false
  if (needsTaskFallbackRefresh(target.connection) && (!(await refreshTaskDestination(target)) || !current())) return false
  const { client, folder, connection, directory } = target
  const useModel = sendableModel(wanted, allowFactory)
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
    await refreshKillState()
    if (!current()) return false
    if (fullControlStopped()) throw new Error(controlStoppedSendError())
  }
  // La memoria puede haber cambiado desde la conexión. Releerla antes de armar el prompt.
  await loadProjectAndMemory(folder)
  const ready = (): boolean => current() && (!pending || pending())
  if (!ready()) return false
  const text = withAttachments(rawText, composer?.attachments ?? [])
  const elementParts = elementPartsOf(composer?.elements ?? [])
  let uncertain = false
  const submit = (id: string, origin: { messageID?: string }) => {
    if (fullAccess && fullControlStopped()) throw new Error(controlStoppedSendError())
    // Solo puede reanudar un envío explícito iniciado después de la última parada.
    if (stopped.get(id) !== stopAtStart || ((reminder || instruction) && stopped.has(id))) throw new Error(t('tasks.conv.stopped'))
    if (stopAtStart) {
      for (const [sid, stop] of stopped) {
        if (sid !== id && rootTaskId(sid) !== id) continue
        resumed.set(sid, stop)
        stopped.delete(sid)
      }
    }
    const messageID = origin.messageID ?? (reminder ? undefined : idTransporte())
    const envio = client.session.promptAsync({
      sessionID: id,
      ...(messageID ? { messageID } : {}),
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
    return acuseMensaje(envio, {
      client,
      directory,
      sessionID: id,
      messageID,
      vigente: () => current() && !stopped.has(id) && !(fullAccess && fullControlStopped()),
      incierto: () => {
        uncertain = true
      }
    })
  }
  // Aislado, el motor ve un puente local; la configuración de cada proveedor está en el principal.
  const catalogo = connection?.sandboxed && !fullAccess ? { client: useServer.getState().client } : { client, directory }
  if (instruction) {
    if (!sessionID || !composer) return false
    if (useModel.freeOnly) await verifyTaskFree(connection, client, directory, useModel)
    const origin = await startTurn(sessionID, fullAccess)
    // En retry el motor cancelaría la espera. Confirmar el estado aunque aún no haya llegado el evento.
    const run = await client.session.status({ directory })
    if (run.error || run.data?.[sessionID]?.type !== 'busy' || !current()) return false
    if (!(await cw('computer:chatLayout', { sessionId: sessionID, layout: 'check' })) || !current()) return false
    // El turno original conserva su punto de restauración y su estado, incluso si falla esta petición.
    latenciaEnvio('tasks', sessionID, useModel, effort, catalogo)
    const { error } = await latenciaAdmision(sessionID, submit(sessionID, origin))
    if (error) throw new Error(errorMessage(error))
    // Puede haber llegado idle antes del acuse de recibo. Solo importa si sigue siendo el mismo compositor.
    const now = useTasks.getState()
    if (sameTaskConnection(target) && (now.activeTaskId === sessionID || now.boxes[sessionID])) clearSentComposer(composer, folder, owner)
    return true
  }
  const sessions = useSessions.getState()
  let created: string | null = null
  let accepted = false
  let markedBusy = false
  let turnID: string | undefined
  // La respuesta de un envío detenido puede llegar cuando otra superficie ya empezó un turno nuevo. Ese turno no se toca.
  const turns = turnWatch(client, directory)
  const superseded = (id: string): boolean => stopped.has(id) && turns.later(id, turnID)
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
    await saveRestorePoint(folder, sessionID, reminder ? t('tasks.videoReminder.restoreLabel') : rawText.slice(0, 80), pending)
    if (useModel.freeOnly) await verifyTaskFree(connection, client, directory, useModel)
    if (!ready()) return false
    // Un recordatorio no es un envío de la persona.
    const origin = reminder ? {} : await startTurn(sessionID, fullAccess)
    turnID = origin.messageID
    if (!ready() || faseCompactacion(sessionID)) return false
    assertTaskFallbackCurrent(connection)
    sessions.touchSession(sessionID)
    sessions.setError(sessionID, null)
    sessions.setStatus(sessionID, 'busy')
    markedBusy = true
    useRejectionNotices.getState().clearConversation({ mode: 'tasks', directory: folder, sessionID })
    latenciaEnvio('tasks', sessionID, useModel, effort, catalogo)
    const { error } = await latenciaAdmision(sessionID, submit(sessionID, origin))
    if (stopped.has(sessionID)) await turns.read(sessionID, turnID)
    if (error) {
      if (superseded(sessionID)) return false
      if (reminder) {
        // El motor lo rechazó: la tarea vuelve a reposo sin aviso de error (no lo pidió la persona).
        sessions.setStatus(sessionID, 'idle')
        return false
      }
      if (created || !composer) throw new Error(errorMessage(error))
      sessions.setStatus(sessionID, 'idle')
      sessions.setError(sessionID, new ErrorDeEnvio(error))
      return false
    }
    accepted = true
    // Hasta aquí el borrador seguía siendo el de la tarea nueva.
    if (created) moveRequests?.({ taskId: created })
    // Una parada con el envío en camino pudo llegar al motor antes que el mensaje: se repite una vez aceptado.
    if (stopped.has(sessionID) && !superseded(sessionID) && sameTaskConnection(target))
      await stopTaskSessions(client, directory, new Set([sessionID]))
    if (!reminder && !instruction && !stopped.has(sessionID) && !isRemoteSurface()) {
      void cw('tasks:auto:turn', { sessionId: sessionID, folder, fullAccess, stopped: false }).catch(() => undefined)
    }
    if (current() && composer) clearSentComposer(composer, folder, owner, visible() ? created : null)
    else if (created && current() && visible()) useTasks.setState({ activeTaskId: created })
    if (text.trim() && !reminder) {
      markFirstStepDone('message')
      markFirstStepDone('model')
    }
    return true
  } catch (err) {
    if (reminder) {
      // Sin rastro en la tarea: solo se deshace lo que hizo este envío.
      if (markedBusy && sessionID && !superseded(sessionID)) sessions.setStatus(sessionID, 'idle')
      throw err
    }
    if (sessionID && markedBusy && stopped.has(sessionID)) {
      await turns.read(sessionID, turnID)
      if (superseded(sessionID)) return false
    }
    if ((!created || uncertain) && sessionID) {
      sessions.setStatus(sessionID, 'idle')
      sessions.setError(sessionID, accepted ? errorMessage(err) : new ErrorDeEnvio(err))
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
    if (!accepted) {
      for (const [sid, stop] of resumed) if (!stopped.has(sid)) stopped.set(sid, stop)
    }
    // Perder la respuesta no demuestra que el servidor descartara el primer mensaje.
    if (created && !accepted && !uncertain && !superseded(created)) {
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

/**
 * Crea el punto previo al envío. Nunca lanza: un fallo solo deja un aviso en la conversación. Una continuación cancelada (`pending`) deja
 * de esperarlo: main termina el punto por su cuenta y la caja vuelve a la persona.
 */
async function saveRestorePoint(folder: string, sessionId: string, label: string, pending?: () => boolean): Promise<void> {
  if (!hasTasksBridge()) return
  setRestoreWarning(sessionId, null)
  // Un mensaje nuevo cierra el «Cambios deshechos…» anterior: su «Rehacer» ya no tendría sentido.
  useTasks.setState((s) => ({ restoreSaving: true, ...(s.restoreResult?.taskId === sessionId ? { restoreResult: null } : {}) }))
  let drop = (): void => undefined
  const dropped = new Promise<'dropped'>((r) => (drop = () => r('dropped')))
  const unwatch =
    pending &&
    useTasks.subscribe(() => {
      if (!pending()) drop()
    })
  try {
    // Main ya limita crear a 30 s (queda «omitido»); esta cota evita que un main colgado retenga el envío.
    const point = await Promise.race([
      cw('tasks:restore:create', { folder, sessionId, label }),
      new Promise<null>((r) => setTimeout(() => r(null), RESTORE_SEND_GUARD_MS)),
      dropped
    ])
    if (point === 'dropped') return
    if (!point) setRestoreWarning(sessionId, restoreWarningText('tardaba demasiado'))
    else if (point.status !== 'ok' && point.wholeHome) setRestoreWarning(sessionId, null)
    else if (point.status !== 'ok') setRestoreWarning(sessionId, restoreWarningText(point.reason ?? 'motivo desconocido'))
    else if (point.notCopied) setRestoreWarning(sessionId, notCopiedWarningText(point.notCopied))
  } catch (err) {
    setRestoreWarning(sessionId, restoreWarningText(errorMessage(err)))
  } finally {
    unwatch?.()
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

async function stopIfBusy(taskId: string, target: ReturnType<typeof taskDestination>, mark: symbol): Promise<void> {
  if (!sameTaskConnection(target)) throw new Error(t('tasks.act.serverNotReady'))
  const run = useSessions.getState().status[taskId]
  const pending = Object.values(useTasks.getState().permissions).some((p) => rootTaskId(p.sessionID) === taskId)
  if (pending || (run && run !== 'idle')) {
    if (!(await stopForReplacement(taskId, target, mark))) throw new Error(t('tasks.conv.stopped'))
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
  const target = taskDestination()
  const { client, folder } = target
  if (useTasks.getState().activeTaskId !== taskId) await openTask(taskId)
  const at = messageCreatedAt(taskId, userMessageId)
  const point = at === null ? null : pickPointForMessage(await listRestorePoints(folder, taskId), at)
  if (!point) throw new Error(t('tasks.act.noRestorePointMsg'))
  await stopIfBusy(taskId, target, Symbol())
  if (!sameTaskConnection(target)) throw new Error(t('tasks.act.serverNotReady'))
  const res = await applyRestorePoint(folder, point.id)
  if (!sameTaskConnection(target)) throw new Error(t('tasks.act.serverNotReady'))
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

async function stopTaskSessions(
  client: ReturnType<typeof ctx>['client'],
  directory: string,
  ids: Set<string>,
  mark?: symbol,
  signal?: AbortSignal
): Promise<void> {
  const pending = Object.values(useTasks.getState().permissions).filter((p) => ids.has(p.sessionID) || ids.has(rootTaskId(p.sessionID)))
  for (const p of pending) ids.add(p.sessionID)
  const { folder, conn } = useTasks.getState()
  stopTaskApprovals(client, ids, mark)
  for (const id of ids) {
    if (folder && conn && !isRemoteSurface()) {
      void cw('tasks:auto:turn', { folder, fullAccess: conn.fullAccess, sessionId: id, stopped: true }).catch(() => undefined)
    }
  }
  // Retirar primero las tarjetas, sin esperar al servidor. También se aborta cada hija si falla la raíz.
  for (const p of pending) clearTaskPermission(p.id)
  const aborts = [...ids].map(async (sessionID) => {
    const params = { sessionID, directory }
    const res = signal ? await client.session.abort(params, { signal }) : await client.session.abort(params)
    if (res?.error) throw new Error(errorMessage(res.error))
    if (mark && (res?.data !== true || res.response?.ok === false)) throw new Error(t('tasks.act.serverNotReady'))
  })
  for (const p of pending) rejectStopped(client, directory, p.id)
  const failed = (await Promise.allSettled(aborts)).find((r) => r.status === 'rejected')
  if (signal?.aborted) return
  if (failed && useTasks.getState().client === client) useTasks.setState({ error: errorMessage(failed.reason) })
  if (failed && mark) throw failed.reason
}

/** Solo el ayudante que pertenece a la tarea y a la conexión que mostraron el botón. */
export async function abortTaskHelper(
  client: ReturnType<typeof ctx>['client'],
  id: string,
  directory: string,
  root: string
): Promise<void> {
  const state = useTasks.getState()
  if (state.client !== client || !state.folder || directory !== sdkDir(state.folder) || id === root || rootTaskId(id) !== root) {
    throw new Error(t('tasks.act.serverNotReady'))
  }
  await stopTaskSessions(client, directory, new Set([id]), Symbol())
}

export async function abortTask(): Promise<void> {
  const state = useTasks.getState()
  const { activeTaskId } = state
  // Durante el reinicio no hay cliente con el que abortar, aunque la tarea se haya reabierto. Basta con retirar el reenvío pendiente.
  if (visibleFolderResume(state)) {
    stopFolderResume()
    if (!state.client) return
  }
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
  await stopTaskSessions(client, sdkDir(folder), new Set([activeTaskId, ...kids]))
}

export async function replyPermission(
  requestID: string,
  reply: 'once' | 'always' | 'reject',
  message?: string,
  quiet = false,
  /** V29: reglas de `subcommands` que se guardan con «no volver a preguntar en este proyecto». */
  rules?: string[]
): Promise<void> {
  await resolveTaskPermission(requestID, reply, message, quiet, rules)
}

/** Solo una respuesta confirmada por el motor permite guardar confianza, vincular otra carpeta o permitir borrar. */
export async function resolveTaskPermission(
  requestID: string,
  reply: 'once' | 'always' | 'reject',
  message?: string,
  quiet = false,
  /** V29: reglas de `subcommands` que se guardan con «no volver a preguntar en este proyecto». */
  rules?: string[]
): Promise<boolean> {
  const { client, folder } = ctx()
  const request = useTasks.getState().permissions[requestID]
  const cycle = permissionCycle(client)
  if (cycle.closed.has(requestID)) {
    if (request) clearTaskPermission(requestID)
    return false
  }
  if (request && (fullControlStopped() || isStoppedRequest(client, request))) {
    clearTaskPermission(requestID)
    rejectStopped(client, sdkDir(folder), requestID)
    return false
  }
  if (fullControlStopped()) return false
  if (isRemoteSurface() && reply !== 'reject' && (!request || !knownTaskRoot(request.sessionID, useTasks.getState().conn))) return false
  const root = request
    ? useSessions.getState().sessions[request.sessionID]
      ? rootTaskId(request.sessionID)
      : (useTasks.getState().activeTaskId ?? request.sessionID)
    : undefined
  const detail = request ? showPath(rejectedPermissionDetail(request)) : ''
  // `rules` no está en el SDK fijado: viaja en el cuerpo con el prefijo `$body_` del cliente generado.
  const res = await client.permission
    .reply({
      requestID,
      directory: sdkDir(folder),
      reply,
      ...(message ? { message } : {}),
      ...(reply === 'always' && rules?.length ? { $body_rules: rules } : {})
    } as never)
    .catch((error: unknown) => {
      if (!permissionClosed(error)) throw error
      return { data: false, error, status: 404 }
    })
  if (useTasks.getState().client !== client) return false
  if (permissionClosed(res) || res.error || res.data !== true) {
    if (permissionClosed(res) || cycle.closed.has(requestID)) {
      closeRequest(client, requestID)
      clearTaskPermission(requestID)
      return false
    }
    if (res.error) throw new Error(errorMessage(res.error))
    return false
  }
  closeRequest(client, requestID)
  if (fullControlStopped() || (request && isStoppedRequest(client, request))) return false
  // Una aprobación de la persona corta la racha de bloqueos seguidos del revisor automático (vive en main).
  if (reply !== 'reject' && root) cw('tasks:auto:personApproved', { sessionId: root }).catch(() => undefined)
  clearTaskPermission(requestID)
  if (reply === 'reject' && !quiet && request && root) {
    useRejectionNotices
      .getState()
      .add({ mode: 'tasks', directory: folder, sessionID: root, requestID, kind: 'permission', detail, hasComment: !!message?.trim() })
  }
  return true
}

/** Responde una pregunta estructurada (una respuesta -array de labels seleccionados o texto libre- por pregunta). */
export async function replyQuestion(requestID: string, answers: string[][]): Promise<void> {
  const { client, folder } = ctx()
  const res = await client.question.reply({ requestID, directory: sdkDir(folder), answers })
  if (res.error) throw new Error(errorMessage(res.error))
  if (client !== useTasks.getState().client) return
  clearTaskQuestion(requestID)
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
  if (client !== useTasks.getState().client) return
  clearTaskQuestion(requestID)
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
 * Las carpetas de `folder` cambiaron desde el panel. Si main reinició su motor aislado se conecta con el nuevo, pero solo si la persona
 * sigue en esa carpeta y ese modo: pudo irse, o ir y volver, mientras main contestaba. Una tarea que ya esperaba ese motor sigue pendiente.
 */
async function folderSetChanged(folder: string, res: TasksFolderSet & { restarted: boolean }): Promise<void> {
  setFolderSetFrom(folder, res)
  const now = useTasks.getState()
  if (!res.restarted || now.folder !== folder || (now.conn ?? now).fullAccess || (!now.conn && now.phase === 'idle')) return
  await reconnectRestarted(folder, now.activeTaskId ? null : now.folderResume)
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
    await folderSetChanged(folder, res)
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
    if (r === 'restarted' && useTasks.getState().folder === folder && conn && !conn.fullAccess) await reconnectFolder(folder, false)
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
    await folderSetChanged(folder, res)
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
  const { conn, folder, client } = useTasks.getState()
  if (!conn || !folder || !client) return
  const taskId = rootTaskId(req.sessionID)
  const cycle = permissionCycle(client)
  // La solicitud admitida de un turno posterior convive con la marca de la parada anterior. Solo la invalida una nueva.
  const mark = cycle.stopped.get(taskId)
  const stoppedAgain = (now: typeof client): boolean => permissionCycle(now).stopped.get(taskId) !== (now === client ? mark : undefined)
  const current = (): boolean => {
    const now = useTasks.getState()
    return (
      now.client === client &&
      now.conn === conn &&
      now.folder === folder &&
      !fullControlStopped() &&
      !stoppedAgain(client) &&
      !isStoppedRequest(client, req)
    )
  }
  if (!current() || cycle.closed.has(req.id)) return
  const resume = { taskId }
  const pending = (): boolean => useTasks.getState().folderResume === resume
  const requested = folderRequestPaths(req).requested
  // La continuación nace al comprobar la carpeta. Si antes la persona pasa a otra cosa o para el control, ya no nace, aunque vuelva.
  let left = false
  const unwatch = useTasks.subscribe((s, prev) => {
    if (s.activeTaskId !== prev.activeTaskId && s.activeTaskId !== taskId) left = true
  })
  const unprepare = prepareFolderResume(resume, () => (left = true))
  try {
    if (d.kind !== 'allow') {
      await replyPermission(req.id, 'reject', folderRefusal(d.kind, requested || 'esa carpeta'))
      return
    }
    if (conn.fullAccess) {
      if (d.trust) {
        if (!(await resolveTaskPermission(req.id, 'always')) || !current()) return
        await cw('tasks:trusted:set', { path: d.path, mode: d.mode })
      } else {
        await replyPermission(req.id, 'once')
      }
      return
    }
    // Sandbox.
    if (!(await confirmInterruptRunning(taskId)) || !current()) return
    const chk = await cw('tasks:folders:check', { path: d.path })
    if (!chk.ok) throw new Error(chk.reason ?? t('tasks.act.cannotAddFolder'))
    if (!current()) return
    if (!left) useTasks.setState({ folderResume: resume })
    const accepted = await resolveTaskPermission(req.id, 'reject', 'Se está concediendo acceso; la tarea se reanudará sola.', true) // i18n-ignore: prompt al agente (se queda en español)
    if (!accepted || !current()) return
    const res = await cw('tasks:folders:link', { folder, path: chk.normalized, mode: d.mode, trust: d.trust, restart: true })
    const linked = useTasks.getState()
    if (linked.folder !== folder || !linked.conn || linked.conn.fullAccess) return
    setFolderSetFrom(folder, res)
    // Aunque se haya detenido la tarea o cambiado la conexión, main ya cerró el motor anterior: hay que conectar con el nuevo. Solo se
    // pierde la continuación.
    if (res.restarted) await reconnectRestarted(folder, current() && pending() ? resume : null)
    else if (!current()) return
    const state = useTasks.getState()
    const next = state.client
    if (!pending() || state.phase !== 'ready' || state.folder !== folder || state.fullAccess || !next || stoppedAgain(client)) return
    await showTask(taskId)
    const now = useTasks.getState()
    if (!pending() || now.client !== next || now.activeTaskId !== taskId || stoppedAgain(next)) return
    await sendToTask(
      `Ya tienes acceso a ${chk.normalized} (${folderModeLabel(d.mode).toLowerCase()}). Continúa la tarea donde la dejaste.`, // i18n-ignore: prompt al agente (se queda en español)
      undefined,
      { automatic: pending }
    )
  } catch (err) {
    useTasks.setState({ error: errorMessage(err) })
  } finally {
    unwatch()
    unprepare()
    if (pending()) useTasks.setState({ folderResume: null })
  }
}

/**
 * «Siempre»: responde `always` en OpenCode y guarda la regla en main (`tasks:rules:add`) para que valga al
 * reabrir la carpeta. No se guardan `external_directory`, `doom_loop`, `computer_*` ni patrones de borrado
 * (solo vale para esta sesión). Con `policy.disableAlwaysAllow` se responde solo `once`.
 */
export async function replyPermissionAlways(req: PermissionRequest): Promise<void> {
  const { folder, policy, activeTaskId, client } = useTasks.getState()
  if (!client) return
  const { closed } = permissionCycle(client)
  if (isStoppedRequest(client, req) || closed.has(req.id)) return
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
  if (!(await resolveTaskPermission(req.id, 'always', undefined, false, rules?.length ? patterns : undefined))) return
  if (folder && patterns.length > 0 && useTasks.getState().client === client && !fullControlStopped() && !isStoppedRequest(client, req)) {
    cw('tasks:rules:add', { folder, permission: req.permission, patterns }).catch(() => undefined)
  }
}

// ───────────────────────────── Conversación: editar, continuar, exportar ─────────────────────────────

/** Antes de editar o reemplazar un turno en retry, confirma la parada. Otra parada manual cancela el reemplazo. */
async function stopForReplacement(taskId: string, target: ReturnType<typeof taskDestination>, mark: symbol): Promise<boolean> {
  const { client, directory } = target
  const { stopped } = permissionCycle(client)
  let stopping = false
  let failure: unknown
  const idle = await esperarReposo({
    client,
    directory,
    sessionID: taskId,
    ms: 4000,
    vigente: () => sameTaskConnection(target) && (!stopping || stopped.get(taskId) === mark),
    detener: async (signal) => {
      stopping = true
      try {
        await stopTaskSessions(client, directory, new Set([taskId]), mark, signal)
      } catch (error) {
        failure = error
        throw error
      }
    }
  })
  if (failure != null) throw failure
  if (stopping && stopped.get(taskId) !== mark) return false
  if (!idle || !sameTaskConnection(target)) throw new Error(t('tasks.act.serverNotReady'))
  useSessions.getState().setStatus(taskId, 'idle')
  return true
}

/**
 * «Editar y reintentar»: aborta si la tarea está trabajando, restaura los archivos al punto de ese
 * turno (si se guardó uno), deshace la conversación desde ese mensaje (`session.revert`), recarga y
 * envía el texto nuevo.
 */
export async function editAndRetry(taskId: string, userMessageId: string, text: string, vigente?: () => boolean): Promise<void> {
  const trimmed = text.trim()
  if (!trimmed || faseCompactacion(taskId)) return
  const state = useTasks.getState()
  if (state.sending) return
  const target = taskDestination()
  const { stopped } = permissionCycle(target.client)
  const before = stopped.get(taskId)
  const replace = Symbol()
  const current = (): boolean =>
    sameTaskConnection(target) &&
    !faseCompactacion(taskId) &&
    (!stopped.has(taskId) || stopped.get(taskId) === before || stopped.get(taskId) === replace)
  const ensureConnected = (): void => {
    if (!current()) throw new Error(t('tasks.act.serverNotReady'))
    assertTaskFallbackCurrent(target.connection)
  }
  const selection = taskSelection(taskId)
  const model = selection?.model ?? resolveModelForMode('tasks')
  const variant = selection?.variant ?? undefined
  // Antes de detener la tarea y restaurar archivos: sin modelo no habría envío que los reemplace.
  const allowFactory = !selection && automaticMode('tasks')
  sendableModel(model, allowFactory)
  useTasks.setState({ sending: true })
  try {
    await stopIfBusy(taskId, target, replace)
    if (needsTaskFallbackRefresh(target.connection) && !(await refreshTaskDestination(target))) return
    const { client, folder, directory } = target
    ensureConnected()
    if (vigente && !vigente()) return
    const at = messageCreatedAt(taskId, userMessageId)
    const point = at === null ? null : pickPointForMessage(await listRestorePoints(folder, taskId).catch(() => []), at)
    ensureConnected()
    const comprobarDestino = () => {
      ensureConnected()
      if (vigente && !vigente()) throw new ErrorDeEnvio(t('common.error.retryUnconfirmed'))
    }
    const restored = point ? await applyRestorePoint(folder, point.id, undefined, comprobarDestino) : null
    comprobarDestino()
    const reverted = await revertirParaReintento({
      client,
      sessionID: taskId,
      directory,
      messageID: userMessageId,
      anterior: useSessions.getState().sessions[taskId]?.revert,
      restaurada: (session) => {
        if (sameTaskConnection(target)) useSessions.getState().upsertSession(session)
      }
    })
    if (sameTaskConnection(target)) useSessions.getState().upsertSession(reverted)
    try {
      ensureConnected()
      await loadTask(taskId)
      ensureConnected()
      if (!(await sendToTaskNow(trimmed, target, taskId, model, variant, current, { allowFactory }))) ensureConnected()
    } catch (err) {
      const un = await deshacerReintento(client, taskId, directory).catch(() => null)
      if (un?.data) useSessions.getState().upsertSession(un.data)
      if (current()) await loadTask(taskId)
      throw err
    }
    if (restored && restored.failed.length > 0) setRestoreWarning(taskId, failedText(restored.failed))
  } finally {
    useTasks.setState({ sending: false })
  }
}

const limitPlace = (id: string | null) => ({ id, messages: id ? useSessions.getState().messages[id] : undefined })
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
    const m = (await readyTaskSelection(taskId))?.model ?? (mode.freeOnly ? mode : undefined)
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
  if (!useSessions.getState().loaded[taskId]) {
    const { client, folder, conn } = useTasks.getState()
    try {
      await loadTask(taskId, false, false, 'history')
    } catch (err) {
      if (err instanceof Error && !err.message.trim()) throw new Error(t('common.error.historyUnavailable'))
      throw err
    }
    const now = useTasks.getState()
    if (client !== now.client || folder !== now.folder || conn !== now.conn) throw new Error(t('common.error.historyUnavailable'))
  }
  const { loaded, messages, sessions } = useSessions.getState()
  if (!loaded[taskId]) throw new Error(t('common.error.historyUnavailable'))
  // La vista ya oculta los turnos pendientes de recorte. La exportación y las consultas leen el historial completo del store.
  return hideRevertedEntries(messages[taskId] ?? [], sessions[taskId]?.revert?.messageID)
}

/** «Continuar en una tarea nueva»: nueva tarea (mismo modelo y límite) con el encargo original y lo último concluido. */
export async function continueInNewTask(taskId: string): Promise<void> {
  const entries = await ensureEntries(taskId)
  const title = useSessions.getState().sessions[taskId]?.title ?? ''
  const prompt = buildContinuationPrompt(title, entries)
  const m = await readyTaskSelection(taskId)
  leaveForNewTask()
  if (m) useTasks.setState({ taskModel: m.model, taskVariant: m.variant })
  await sendToTask(prompt, undefined, APP_MESSAGE)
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
  const entries = await ensureEntries(side.taskId).catch((err: unknown) => {
    if (!current()) return null
    throw err
  })
  if (!entries || !current() || faseCompactacion(sessionID)) return false
  const title = useSessions.getState().sessions[side.taskId]?.title ?? ''
  const own = await readyTaskSelection(side.taskId)
  if (!current() || faseCompactacion(sessionID)) return false
  const model = own?.model ?? currentTasksModel()
  const variant = own?.variant ?? undefined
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
    const pending = Object.values(useTasks.getState().permissions).some((p) => p.sessionID === side.sessionId)
    if (pending || (run && run !== 'idle')) void stopTaskSessions(client, sdkDir(folder), new Set([side.sessionId]))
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
  let open = openTask
  if (st.folder !== t.folder || st.fullAccess !== t.fullAccess || st.phase !== 'ready') {
    leaveBox(t.sessionId)
    rememberFullAccess(t.folder, t.fullAccess)
    if ((await connectFolder(t.folder, t.fullAccess)) === false) return
    open = showTask
  }
  if (useTasks.getState().phase !== 'ready') return
  await open(t.sessionId)
}
