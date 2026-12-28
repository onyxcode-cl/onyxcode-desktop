/**
 * Handlers de actividad, tareas, preferencias y almacenamiento
 * (`tasks:activity`, `tasks:viewing`, `tasks:tasks:*`, `tasks:prefs:*`, `tasks:storage:*`).
 *
 * Aquí vive el `TasksMonitor` (sondeo de todos los servidores vivos, ver `tasks/monitor.ts`):
 * este archivo le inyecta lo que depende de Electron (notificaciones, ventana, mantener despierto,
 * parada de servidores, revocar planes al archivar) y reenvía su actividad al renderer.
 */
import { app, Notification } from 'electron'
import { lstatSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { TasksActivitySnapshot } from '@shared/ipc-tasks'
import { TasksMonitor, type MonitorWindowState } from '../tasks/monitor'
import { getAutoApprover } from '../tasks/auto-approver'
import { createOsNotifier } from '../tasks/os-notify'
import { TasksPrefsStore } from '../tasks/prefs'
import { TasksTasksStore } from '../tasks/tasks-meta'
import { storageClean, storageReport, type StorageEnv } from '../tasks/storage'
import { tasksUsageSummary } from '../tasks/usage-summary'
import { cacheXlsxFormulaValues } from '../tasks/review-file'
import { loadManagedPolicy } from '../tasks/policy'
import { sandboxKey } from '../tasks/sandbox'
import { extrasPrefs } from '../extras/prefs'
import { emitTo } from './event-bus'
import type { TasksIpcContext, TasksSubmodule } from './tasks-handle'

/** Tiempo sin tareas de Control total en curso antes de borrar las capturas temporales. */
const SCREENSHOT_CLEAN_DELAY_MS = 60_000

function realOrResolved(p: string): string {
  const abs = resolve(p)
  try {
    return realpathSync(abs)
  } catch {
    return abs
  }
}

export function registerTasksLifecycleHandlers(ctx: TasksIpcContext): TasksSubmodule {
  const { handle, send, getWindow, tasks: tasksManager, computer, keepAwake } = ctx
  const userData = app.getPath('userData')

  const prefs = new TasksPrefsStore(join(userData, 'tasks-prefs.json'), {
    policyMaxAutoArchiveDays: () => loadManagedPolicy()?.maxAutoArchiveDays
  })
  tasksManager.setDenialNotices(prefs.get().sandboxDenialNotices)
  const tasks = new TasksTasksStore(join(userData, 'tasks-meta.json'))

  const windowState = (): MonitorWindowState => {
    const win = getWindow()
    if (!win || win.isDestroyed()) return 'none'
    return win.isVisible() && !win.isMinimized() && win.isFocused() ? 'focused' : 'visible'
  }

  // Notificación nativa de una tarea en segundo plano; clic = traer la ventana y abrir la tarea.
  const notify = createOsNotifier({
    isSupported: () => Notification.isSupported(),
    create: (opts) => new Notification(opts),
    appEnabled: () => extrasPrefs.get().notificationsEnabled,
    tasksEnabled: () => prefs.get().notify.enabled,
    silent: () => !extrasPrefs.get().soundEnabled,
    windowFocused: () => windowState() === 'focused',
    open: (target) => {
      const win = getWindow()
      if (!win || win.isDestroyed()) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      emitTo(win, 'app:openTarget', target)
    }
  })

  // Capturas temporales de Control total: se borran a los 60 s sin tareas de ese modo en curso.
  let shotTimer: ReturnType<typeof setTimeout> | null = null
  const syncScreenshotCleanup = (): void => {
    if (monitor.anyBusyFullAccess()) {
      if (shotTimer) clearTimeout(shotTimer)
      shotTimer = null
      return
    }
    if (shotTimer) return
    shotTimer = setTimeout(() => {
      shotTimer = null
      if (!monitor.anyBusyFullAccess()) computer?.cleanScreenshots()
    }, SCREENSHOT_CLEAN_DELAY_MS)
    shotTimer.unref?.()
  }

  const monitor: TasksMonitor = new TasksMonitor({
    servers: () => tasksManager.liveServers(),
    stop: (folder, fullAccess) => tasksManager.stop(folder, fullAccess),
    keepWarm: (folder, fullAccess) => tasksManager.keepWarm(folder, fullAccess),
    prefs,
    tasks,
    notify,
    // Archivada = sin plan aprobado (la puerta de Control total vuelve a pedirlo).
    onArchived: (sessionId) => computer?.revokePlan(sessionId),
    onTurnEnded: async ({ folder, since }) => {
      for (const file of tasksManager.deliverables(folder, Math.max(0, since - 1_000))) {
        if (!/\.xlsx$/i.test(file.path) || file.size > 25 * 1024 * 1024) continue
        try {
          if (!lstatSync(file.path).isFile()) continue
          const real = realpathSync(file.path)
          tasksManager.assertInsideApproved(real)
          await cacheXlsxFormulaValues(real)
        } catch {
          // Un enlace, una ruta que salió del espacio aprobado o un archivo que desapareció no se modifica.
        }
      }
    },
    onActivity: (snap: TasksActivitySnapshot) => {
      send('tasks:activity', snap)
      syncScreenshotCleanup()
    },
    onBusyChange: (busy) => {
      keepAwake.setActive(busy, 'monitor')
      syncScreenshotCleanup()
    },
    windowState,
    normalizeFolder: realOrResolved,
    // Lote C: Modo auto (paquete C3); si está desactivado o sin opt-in, no hace nada.
    permissionEpoch: () => getAutoApprover()?.permissionEpoch(),
    onPermissions: (s, p, epoch) => getAutoApprover()?.considerPermissions(s, p, epoch),
    log: (...args) => console.log(...args)
  })
  tasksManager.setBeforeSpawn((folder, fullAccess) => monitor.ensureCapacity(folder, fullAccess))
  monitor.start()
  ctx.isFolderBusy = (folder) => monitor.isFolderBusy(folder)
  ctx.busyTaskCount = () => monitor.busyRootCount()

  const storageEnv = (): StorageEnv => ({
    userData,
    // Sin Control del PC no hay capturas: ruta inexistente (el informe la cuenta como 0 y limpiar no borra nada).
    screenshotsDir: computer?.screenshotsDir ?? join(userData, 'computer-screenshots'),
    restorePointsDir: join(userData, 'restore-points'),
    sandboxKey
  })
  const folderPaths = (): string[] => tasksManager.listFolders().map((f) => f.path)
  const report = () => storageReport(storageEnv(), folderPaths(), tasksManager.liveServers())

  handle('tasks:activity', () => monitor.snapshot())
  handle('tasks:viewing', ({ folder, fullAccess }) => {
    monitor.setViewing(folder, fullAccess)
  })
  handle('tasks:tasks:list', () => tasks.list())
  handle('tasks:tasks:setMeta', (req) => tasks.set(req))
  handle('tasks:tasks:forget', async ({ sessionId }) => {
    tasks.forget(sessionId)
    await ctx.restore.forget(sessionId)
  })
  handle('tasks:prefs:get', () => prefs.get())
  handle('tasks:prefs:set', (patch) => {
    const next = prefs.set(patch)
    tasksManager.setDenialNotices(next.sandboxDenialNotices)
    return next
  })
  handle('tasks:storage:report', () => report())
  handle('tasks:usage:summary', () => tasksUsageSummary({ userData, sandboxKey }, folderPaths()))
  handle('tasks:storage:clean', ({ key, scope }) => storageClean(storageEnv(), folderPaths(), tasksManager.liveServers(), key, scope))
  handle('tasks:storage:cleanScreenshots', () => {
    computer?.cleanScreenshots()
    return report()
  })

  handle('tasks:storage:cleanRestorePoints', async () => {
    await ctx.restore.clearAll()
    return report()
  })

  return {
    dispose: () => {
      monitor.stop()
      tasksManager.setBeforeSpawn(null)
      keepAwake.setActive(false, 'monitor')
      if (shotTimer) clearTimeout(shotTimer)
      shotTimer = null
    }
  }
}
