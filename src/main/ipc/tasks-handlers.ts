import { videoCardInfo } from '../video/card-info'
/**
 * Handlers IPC de Tareas (`tasks:*`), Rutinas (`routines:*`) y computer use (`computer:*`).
 * Contrato en src/shared/ipc-tasks.ts; expuesto en `window.api.tasks`.
 */
import { t } from '@shared/i18n'
import { engineFlagEnvFor } from '@shared/engine-experiments'
import { engineLimitEnvFor } from '@shared/engine-limits'
import { permissionPersistEnvFor } from '@shared/permission-persist'
import { engineTrust } from '../opencode/engine-trust'
import { permissionDir } from '../opencode/permission-store'
import { hooksFile } from '../opencode/user-hooks-store'
import { userHooksEnvFor } from '@shared/user-hooks'
import { type BrowserWindow, dialog, shell, type IpcMain } from 'electron'
import type { TasksEventChannel, TasksEventContract } from '@shared/ipc-tasks'
import type { NotifyTarget } from '@shared/types'
import { extrasPrefs } from '../extras/prefs'
import { settingsStore } from '../store'
import { TasksManager } from '../tasks/manager'
import { importFilesInto, previewFile } from '../tasks/files'
import { prepareChatOffice } from '../tasks/chat-office'
import { attachDroppedFile } from '../tasks/dropped-file'
import { reviewFile } from '../tasks/review-file'
import { confirmConfigModels } from '../tasks/models-cache'
import { assertSafeToOpen } from '../tasks/open-policy'
import { getOpencodeConfigDir } from '../tasks/opencode-config'
import { TasksProjectsStore, deleteMemory, getMemory, saveMemory } from '../tasks/projects'
import { acceptLearnedMemory, clearLearnedMemory, getLearnedMemory, removeLearnedMemoryEntry } from '../tasks/learned-memory'
import { approvedSkillNames, removeSkill, trustSkill, writeApprovedSkill } from '../tasks/learned-skills'
import {
  acceptPendingMemory,
  acceptPendingSkill,
  ackPendingDropped,
  discardAllPending,
  discardPending,
  listPending
} from '../tasks/learned-pending'
import { KeepAwakeService } from '../tasks/keep-awake'
import type { ComputerService } from '../computer/service'
import type { WinBackendProvider } from '../tasks/backends'
import { createComputerParts, wireComputer } from './tasks-computer-wiring'
import { SchedulerService, type SchedulerDeps } from '../scheduler/service'
import { registerRoutineChannels } from './routines-handlers'
import { emit, emitTo } from './event-bus'
import { makeTasksHandle, type TasksIpcContext, type TasksSubmodule } from './tasks-handle'
import { registerTasksFoldersHandlers } from './tasks-folders-handlers'
import { registerTasksCraftHandlers } from './tasks-craft-handlers'
import { registerTasksViewerHandlers } from './tasks-viewer-handlers'
import { registerTasksLifecycleHandlers } from './tasks-lifecycle-handlers'
import { registerTasksJobsHandlers } from './tasks-jobs-handlers'
import { registerTasksProjectHandlers } from './tasks-project-handlers'
import { registerTasksMemoryHandlers } from './tasks-memory-handlers'
import { registerTasksFilesHandlers } from './tasks-files-handlers'
import { registerTasksAutoHandlers } from './tasks-auto-handlers'
import { registerTasksHostExecHandlers } from './tasks-host-exec-handlers'
import { registerTasksConnectorHandlers } from './tasks-connector-handlers'
import { registerTasksSandboxHandlers } from './tasks-sandbox-handlers'
import { registerTasksPreflightHandlers } from './tasks-preflight-handlers'
import { createRestorePoints, registerTasksRestoreHandlers } from './tasks-restore-handlers'
import { windowOfSender } from './sender-window'
import { configureGalleryOverdrive, galleryRecordOverdrive } from '../files/gallery-runtime'

export interface TasksHandlerDeps {
  /** Conexión al sidecar principal (p.ej. `() => server.start()`). */
  getMainConnection: SchedulerDeps['getMainConnection']
  /** userData/chat-workspace. */
  chatDirectory: string
  /** Orígenes CORS extra para los servidores de Tareas (dev server de Vite). */
  corsOrigins?: string[]
  /**
   * ¿Hay Control del PC (`caps.computer`)? Ausente = sí (macOS, como siempre). Con `false` NO se construye ni se cablea nada
   * de `computer:*` (helper nativo, overlay, atajo global, grabadora…): los stubs de `unsupported-handlers` los cubren.
   */
  computer?: boolean
  /** Bandera efectiva `tasksWin` y proveedor del backend de Windows (los calcula `main/index.ts`). */
  tasksWin?: boolean
  /** Bandera efectiva `computerWin` (Control del PC en Windows; solo con `tasksWin` y el helper). */
  computerWin?: boolean
  winBackend?: WinBackendProvider
}

export interface TasksModule {
  tasks: TasksManager
  /** Ausente sin Control del PC (`caps.computer` apagada). */
  computer?: ComputerService
  scheduler: SchedulerService
  /** Llamar en before-quit. */
  shutdown: () => Promise<void>
  /** Nº de tareas en curso ahora mismo (para confirmar al salir). */
  busyTaskCount: () => number
  /** Llamar en process.on('exit'). */
  killSync: () => void
}

/**
 * Registra los canales `tasks:*` y `routines:*`, crea el gestor de Tareas y arranca el
 * scheduler. Devuelve el módulo para apagarlo al salir.
 */
export function registerTasksHandlers(ipcMain: IpcMain, getWindow: () => BrowserWindow | null, deps: TasksHandlerDeps): TasksModule {
  const projects = new TasksProjectsStore()
  const keepAwake = new KeepAwakeService()
  const cu = deps.computer === false ? null : createComputerParts()
  const computer = cu?.computer
  const restore = createRestorePoints()
  const tasks = new TasksManager({
    deleteBaseline: (folder, sessionId, created) => restore.deleteBaseline(folder, sessionId, created),
    corsOrigins: deps.corsOrigins,
    computer: computer
      ? { mcpConfig: () => computer.mcpConfig(), info: () => computer.info(), planGateUrl: () => computer.planGateUrl() }
      : undefined,
    tasksWin: deps.tasksWin,
    computerWin: deps.computerWin,
    winBackend: deps.winBackend,
    prepareSandbox: () => sandboxModule.prepare(),
    modelFallback: () => settingsStore.get().modelFallback,
    extraEngineEnv: () => ({
      ...engineFlagEnvFor(settingsStore.get(), 'tasks'),
      ...engineLimitEnvFor(settingsStore.get()),
      ...permissionPersistEnvFor(settingsStore.get(), permissionDir()),
      // Ganchos (archivo + huella): el manager SOLO los pasa a servidores de Control total (sin sandbox), y solo si vienen las dos; ver
      // `onlyUserHooksEnv`. Búsqueda web, sugerencia y política del administrador (`engineLastMileEnv`) NO se pasan a Overdrive en la 1.8.12.
      ...userHooksEnvFor(settingsStore.get(), hooksFile())
    })
  })
  // Abre una tarea/sesión en la ventana principal (clic en una notificación): la trae al frente y
  // avisa al renderer con `app:openTarget` (mismo canal que usa `ipc/notify.ts`).
  const openTarget = (target: NotifyTarget): void => {
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    emitTo(win, 'app:openTarget', target)
  }
  const scheduler = new SchedulerService({
    getMainConnection: deps.getMainConnection,
    declareTrust: (d) => engineTrust.declare(d),
    chatDirectory: deps.chatDirectory,
    confirmCatalog: () => confirmConfigModels(getOpencodeConfigDir()),
    tasks,
    projects,
    getSettings: () => settingsStore.get(),
    notificationsEnabled: () => extrasPrefs.get().notificationsEnabled,
    deliverables: (folder, since) => tasks.deliverables(folder, since).map((d) => d.relPath),
    openTarget
  })

  const send = <C extends TasksEventChannel>(channel: C, payload: TasksEventContract[C]): void => {
    emit(channel, payload)
  }

  // Contexto compartido con los submódulos de handlers (carpetas, ciclo de vida, proyecto, archivos).
  const handle = makeTasksHandle(ipcMain)
  const ctx: TasksIpcContext = {
    handle,
    send,
    getWindow,
    tasks,
    computer,
    scheduler,
    projects,
    keepAwake,
    restore,
    isFolderBusy: () => false,
    busyTaskCount: () => 0
  }

  tasks.on('server', (info) => send('tasks:server', info))
  tasks.on('networkBlocked', (ev) => send('tasks:networkBlocked', ev))
  scheduler.on('changed', (list) => send('routines:changed', list))
  scheduler.on('inbox', (list) => send('routines:inbox', list))
  scheduler.on('run', (run) => {
    send('routines:run', run)
    // La cola de pendientes solo puede cambiar al terminar (`perform()` encola justo antes de devolver el
    // resumen): no hace falta nada más fino que "al terminar, re-mandar el estado actual".
    if (run.status !== 'running') send('tasks:learn:pending:changed', listPending())
  })

  // ── Tareas ──
  handle('tasks:pickFolder', async (_req, event) => {
    const win = windowOfSender(event.sender) ?? getWindow()
    const options: Electron.OpenDialogOptions = {
      title: t('merr.dialog.pickFolder'),
      buttonLabel: t('merr.dialog.pick'),
      properties: ['openDirectory', 'createDirectory']
    }
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return res.canceled ? null : (res.filePaths[0] ?? null)
  })
  handle('tasks:listFolders', () => tasks.listFolders())
  handle('tasks:approveFolder', async ({ folder }) => {
    await tasks.refreshPolicy() // Windows: unidades al día antes de decidir (macOS: sin efecto)
    return tasks.approveFolder(folder)
  })
  // Modo unificado: carpeta propia del chat cuando la persona no elige una (ambas plataformas; exige las puertas vigentes).
  handle('tasks:chatFolder:create', () => tasks.createChatFolder())
  handle('tasks:chatOffice:prepare', (req) => prepareChatOffice(req, tasks))
  // Modo unificado (ola 2b): índice de chats en main (sin bandera: vacío y sin efecto). Clase X: el celular no lo ve.
  handle('tasks:chatIndex:list', () => tasks.listChatIndex())
  handle('tasks:chatIndex:upsert', (req) => tasks.upsertChatIndex(req))
  handle('tasks:chatIndex:remove', ({ folder, sessionId }) => tasks.removeChatIndex(folder, sessionId))
  handle('tasks:removeFolder', ({ folder }) => tasks.removeFolder(folder))
  handle('tasks:start', ({ folder, fullAccess }) => tasks.start(folder, fullAccess === true))
  handle('tasks:catalog:confirm', () => confirmConfigModels(getOpencodeConfigDir()))
  handle('tasks:grantFullAccess', ({ folder }) => tasks.grantFullAccess(folder))
  handle('tasks:revokeFullAccess', ({ folder }) => tasks.revokeFullAccess(folder))
  handle('tasks:fullAccess:state', () => tasks.fullAccessState())
  handle('tasks:fullAccess:consent', () => {
    tasks.grantFullAccessConsent()
    return tasks.fullAccessState()
  })
  handle('tasks:fullAccess:revokeAll', async () => {
    await tasks.revokeFullAccessConsent()
    return tasks.fullAccessState()
  })
  // Galería «Lo que has creado»: Overdrive solo aporta carpetas que él mismo autoriza (se revalida al listar y al abrir).
  configureGalleryOverdrive((root) => {
    tasks.assertInsideApproved(root)
    return true
  })
  handle('tasks:deliverables', ({ folder, since }) => {
    const files = tasks.deliverables(folder, since)
    galleryRecordOverdrive(folder, files)
    return files
  })
  handle('tasks:reveal', ({ path }) => {
    shell.showItemInFolder(tasks.assertInsideApproved(path))
  })
  handle('tasks:openPath', async ({ path }) => {
    const real = tasks.assertInsideApproved(path)
    assertSafeToOpen(real) // ejecutables/lanzadores: solo "Mostrar en Finder" (S4)
    const err = await shell.openPath(real)
    if (err) throw new Error(err)
  })
  handle('tasks:importFiles', async ({ folder }, event) => {
    const root = tasks.assertInsideApproved(folder)
    const win = windowOfSender(event.sender) ?? getWindow()
    const options: Electron.OpenDialogOptions = {
      title: t('merr.dialog.attachTitle'),
      buttonLabel: t('merr.dialog.attachButton'),
      message: t('merr.dialog.attachMessage'),
      properties: ['openFile', 'multiSelections']
    }
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (res.canceled) return []
    return importFilesInto(root, res.filePaths)
  })
  handle('tasks:attachDroppedFile', (req) => attachDroppedFile(req, tasks))
  handle('tasks:reviewFile', ({ path }) => reviewFile(tasks.assertInsideApproved(path)))
  handle('tasks:previewFile', async ({ path, maxBytes, posters }) => {
    const real = tasks.assertInsideApproved(path)
    if (/\.mp4$/i.test(real)) {
      const video = await videoCardInfo(real, (p) => tasks.assertInsideApproved(p), posters)
      return { path, size: 0, kind: 'unsupported' as const, video }
    }
    return previewFile(real, maxBytes)
  })

  // ── Proyecto (por carpeta) y memoria ──
  handle('tasks:project:get', ({ folder }) => projects.get(tasks.assertInsideApproved(folder)))
  // `rest` lleva también `links` y `memoryEnabled` (Lote B): `projects.save` los toma cuando W2-D los soporte.
  handle('tasks:project:save', ({ folder, ...rest }) => projects.save(tasks.assertInsideApproved(folder), rest))
  handle('tasks:memory:get', ({ folder }) => getMemory(tasks.assertInsideApproved(folder)))
  handle('tasks:memory:save', ({ folder, content }) => saveMemory(tasks.assertInsideApproved(folder), content))
  handle('tasks:memory:delete', ({ folder }) => deleteMemory(tasks.assertInsideApproved(folder)))

  // ── Memoria APRENDIDA (propuesta por el agente, aprobada por el usuario; decisión del dueño, 2026-10-07) ──
  // `folder` es opcional (solo memoria global); cuando llega, se valida igual que cualquier otra carpeta de Tareas.
  const approvedOrNull = (folder: string | undefined): string | null => (folder ? tasks.assertInsideApproved(folder) : null)
  handle('tasks:learn:get', ({ folder }) => getLearnedMemory(approvedOrNull(folder)))
  handle('tasks:learn:accept', ({ folder, proposals }) => acceptLearnedMemory(approvedOrNull(folder), proposals).bundle)
  handle('tasks:learn:remove', ({ alcance, folder, id }) => removeLearnedMemoryEntry(alcance, approvedOrNull(folder), id))
  handle('tasks:learn:clear', ({ alcance, folder }) => clearLearnedMemory(alcance, approvedOrNull(folder)))
  handle('tasks:skill:accept', ({ folder, name, description, body }) =>
    writeApprovedSkill(tasks.assertInsideApproved(folder), { name, description, body })
  )
  handle('tasks:skill:approved', ({ folder }) => approvedSkillNames(tasks.assertInsideApproved(folder)))
  handle('tasks:skill:trust', ({ folder, name }) => {
    const approved = tasks.assertInsideApproved(folder)
    trustSkill(approved, name)
    return approvedSkillNames(approved)
  })
  handle('tasks:skill:remove', ({ folder, name }) => {
    const approved = tasks.assertInsideApproved(folder)
    removeSkill(approved, name)
    return approvedSkillNames(approved)
  })

  // ── Cola de pendientes de Rutinas (propuesto en una ejecución desatendida; decisión del dueño, 2026-10-07) ──
  const assertFolder = (folder: string): string => tasks.assertInsideApproved(folder)
  handle('tasks:learn:pending:list', () => listPending())
  handle('tasks:learn:pending:acceptMemory', ({ id, proposals }) => {
    const result = acceptPendingMemory(id, proposals, assertFolder)
    send('tasks:learn:pending:changed', listPending())
    return result
  })
  handle('tasks:learn:pending:acceptSkill', ({ id, name, description, body }) => {
    const result = acceptPendingSkill(id, { name, description, body }, assertFolder)
    send('tasks:learn:pending:changed', listPending())
    return result
  })
  handle('tasks:learn:pending:discard', ({ id }) => {
    discardPending(id)
    const state = listPending()
    send('tasks:learn:pending:changed', state)
    return state
  })
  handle('tasks:learn:pending:discardAll', () => {
    discardAllPending()
    const state = listPending()
    send('tasks:learn:pending:changed', state)
    return state
  })
  handle('tasks:learn:pending:ackDropped', () => {
    ackPendingDropped()
    const state = listPending()
    send('tasks:learn:pending:changed', state)
    return state
  })

  // ── Red de Tareas (egress) ──
  handle('tasks:network:state', () => tasks.networkState())
  handle('tasks:network:setToggle', ({ key, value }) => tasks.networkSetToggle(key, value))
  handle('tasks:network:setHost', ({ host, decision }) => tasks.networkSetHost(host, decision))
  handle('tasks:network:setException', (entry, event) => {
    if (!event.senderFrame) throw new Error(t('misc.net.localOnly'))
    return tasks.networkSetException(entry)
  })
  handle('tasks:network:allowOnce', ({ folder, host }) => {
    tasks.networkAllowOnce(tasks.assertInsideApproved(folder), host)
  })

  // ── Borrado (Seatbelt file-write-unlink) ──
  handle('tasks:deleteGrant:get', ({ folder }) => tasks.hasDeleteGrant(tasks.assertInsideApproved(folder)))
  handle('tasks:deleteGrant:set', async ({ folder, allowed }) => {
    const f = tasks.assertInsideApproved(folder)
    await tasks.setDeleteGrant(f, allowed)
    return tasks.hasDeleteGrant(f)
  })

  // ── Rutinas ──
  registerRoutineChannels(handle, scheduler)

  // ── Mantener el Mac despierto ──
  handle('tasks:keepAwakeState', () => keepAwake.state())
  handle('tasks:keepAwakeSetting', ({ enabled }) => keepAwake.setEnabled(enabled))
  handle('tasks:keepAwakeActive', ({ active }) => keepAwake.setActive(active))

  // ── Computer use (solo con `caps.computer`) ──
  const computerWiring = cu ? wireComputer(cu, { tasks, send, handle, getWindow }) : null

  // ── Lote B/C: submódulos (carpetas, ciclo de vida, proyecto/MCP/reglas, archivos, Modo auto) ──
  const sandboxModule = registerTasksSandboxHandlers(ctx, { tasksWin: deps.tasksWin, winBackend: deps.winBackend })
  const submodules: TasksSubmodule[] = [
    registerTasksFoldersHandlers(ctx),
    registerTasksCraftHandlers(ctx),
    registerTasksLifecycleHandlers(ctx),
    registerTasksProjectHandlers(ctx),
    registerTasksJobsHandlers(ctx),
    registerTasksMemoryHandlers(ctx),
    registerTasksFilesHandlers(ctx),
    registerTasksAutoHandlers(ctx),
    registerTasksHostExecHandlers(ctx),
    registerTasksConnectorHandlers(ctx),
    registerTasksRestoreHandlers(ctx),
    sandboxModule,
    registerTasksPreflightHandlers(ctx, {
      computer,
      // En Windows solo versión/lista: el probe y la carga siguen al primer uso de Overdrive.
      sandboxStatus: process.platform === 'win32' ? sandboxModule.startupStatus : sandboxModule.status
    }),
    registerTasksViewerHandlers(ctx)
  ]

  scheduler.start()
  // En Windows la última carpeta de Overdrive se prepara cuando se usa: nunca se arranca WSL al abrir la app.
  // En Mac la precarga sigue igual que antes (no toca ninguna distro).
  if (process.platform !== 'win32') tasks.startBackgroundWarmup()

  return {
    tasks,
    computer,
    scheduler,
    shutdown: async () => {
      tasks.stopBackgroundWarmup()
      scheduler.stop()
      // Los submódulos (p.ej. el monitor) se detienen antes de parar los servidores.
      await Promise.all(submodules.map((m) => Promise.resolve(m.dispose?.()).catch((err) => console.error('[tasks] dispose:', err))))
      await tasks.stopAll()
      computerWiring?.dispose()
      keepAwake.dispose()
    },
    busyTaskCount: () => ctx.busyTaskCount(),
    killSync: () => tasks.killAllSync()
  }
}
