/**
 * Cableado de Control del PC (`computer:*`) del módulo de Tareas: servicio, overlay, ventana de asistencia, grabadora de
 * skills y visibilidad de apps. Se construye SOLO si `caps.computer` (macOS; Windows con `tasksWin` y `computerWin`): sin él
 * no se carga ni se instancia nada del helper nativo, no se registra ningún `computer:*` (los stubs de
 * `unsupported-handlers.ts` responden «no disponible»; un doble `ipcMain.handle` lanzaría) y no se arma el atajo global.
 * Código movido de `tasks-handlers.ts` sin cambios de comportamiento.
 */
import { t } from '@shared/i18n'
import { BrowserWindow, Notification, app, clipboard, dialog, nativeImage, screen, shell } from 'electron'
import { APP_ID, DISPLAY_NAME } from '@shared/brand'
import type { AccessRequest, TasksEventContract, TasksRequest } from '@shared/ipc-tasks'
import { ControlChatWindow } from '../computer/chat-window'
import { exeKey, aumidKey } from '../computer/policy/app-key'
import { emitTo } from './event-bus'
import { guideAppAccess } from '../computer/app-guide'
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ComputerService } from '../computer/service'
import { ComputerOverlay } from '../computer/overlay'
import { AssistWindow } from '../computer/assist-window'
import { SkillRecorder } from '../computer/recorder'
import { AppVisibility } from '../computer/app-visibility'
import { createAppIconResolver, createMacAppFinder } from '../computer/app-icons'
import { SYSTEM_EXEMPT_BUNDLE_IDS } from '../computer/grants'
import { abortFullAccessSessions, abortIsolatedSession } from '../computer/abort'
import { turnOrigins } from '../opencode/turn-origin'
import { getAutoApprover } from '../tasks/auto-approver'
import { createBridgeSessionProbe } from '../computer/bridge-session-probe'
import { getBridgeSecret } from '../tasks/bridge-secret'
import { isUnifiedAppsEnabled } from '@shared/unified-bridge'
import { normalizeTasksPrefs } from '../tasks/prefs'
import { extrasPrefs } from '../extras/prefs'
import type { TasksManager } from '../tasks/manager'
import { IpcError } from './handle'
import type { TasksIpcContext } from './tasks-handle'

/**
 * ¿Debe salir la notificación nativa de una petición de permisos (`request_access`)?
 * Respeta el interruptor global de notificaciones y `prefs.notify.approval` de Tareas. Las
 * preferencias las gestiona `tasks-lifecycle-handlers.ts` (con caché en memoria); aquí se lee
 * el JSON en cada petición (sin caché, así siempre refleja el último cambio) y se normaliza con la
 * misma función. Ante cualquier fallo de lectura vale el valor por defecto (activada).
 */
function approvalNotificationsEnabled(): boolean {
  try {
    if (!extrasPrefs.get().notificationsEnabled) return false
  } catch {
    // sin preferencias globales legibles: se sigue con las de Tareas
  }
  let raw: unknown = null
  try {
    raw = JSON.parse(readFileSync(join(app.getPath('userData'), 'tasks-prefs.json'), 'utf8'))
  } catch {
    // archivo ausente o ilegible: valores por defecto
  }
  return normalizeTasksPrefs(raw).notify.approval
}

export interface ComputerParts {
  computer: ComputerService
  overlay: ComputerOverlay
  assist: AssistWindow
  recorder: SkillRecorder
  appVisibility: AppVisibility
  keepVisibleBundleIds: () => string[]
  maybeUnhideApps: () => void
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([p, new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new Error('timeout')), ms)))]).finally(() =>
    clearTimeout(timer)
  )
}

/** Construye los objetos de Control del PC (nada de esto existe sin `caps.computer`). */
export function createComputerParts(): ComputerParts {
  const computer = new ComputerService()
  // Modo unificado (ola 1; encendido por defecto, se apaga con LAZUNOX_UNIFIED_APPS=0): el servidor de control reconoce las peticiones que pasaron por el proxy del servidor aislado
  // con este secreto de la ejecución. Con el modo apagado no se fija ningún secreto y todo queda como en la 1.7.x.
  if (isUnifiedAppsEnabled()) computer.setBridgeSecret(getBridgeSecret())
  // Overlay "la IA está controlando tu Mac" (borde, onda de clics, píldora con Detener).
  const overlay = new ComputerOverlay({
    instant: computer.instant,
    shortcutRegistered: () => computer.state().shortcutRegistered,
    hideOnCapture: process.env.LAZUNOX_OVERLAY_HIDE_ON_CAPTURE === '1',
    // Windows: el helper habla en píxeles físicos; el overlay, en DIP. macOS: sin conversión.
    physicalToDip: computer.ownConsent ? (p) => screen.screenToDipPoint(p) : undefined
  })
  computer.captureGuard = () => overlay.beforeCapture()
  // Icono real de la app para la tarjeta de permiso. macOS: `mdfind` por bundleId acotado a las carpetas de apps (regex estricta; execFile, sin shell).
  computer.appIcon = createAppIconResolver({
    platform: process.platform,
    // Búsqueda acotada a las carpetas de apps del sistema (`-onlyin`), nunca en todo Spotlight (suplantación de icono).
    findMacAppPath: createMacAppFinder({ execFile, home: homedir() }),
    winSystemDir: process.env.SystemRoot,
    pathExists: existsSync,
    fileIconDataUrl: async (path) => {
      // macOS: `getFileIcon` devuelve un icono genérico igual para todas las apps en versiones recientes; la miniatura es el logo real.
      // (No usar `getFileIcon` con tamaño 'large': cierra Electron.) Windows: `getFileIcon`.
      let img: Electron.NativeImage | null = null
      if (process.platform === 'darwin') {
        try {
          img = await withTimeout(nativeImage.createThumbnailFromPath(path, { width: 64, height: 64 }), 1_400)
        } catch {
          img = null
        }
      }
      if (!img || img.isEmpty()) img = await app.getFileIcon(path, { size: 'normal' })
      if (img.isEmpty()) return null
      return nativeImage.createFromBuffer(img.resize({ width: 64, height: 64, quality: 'best' }).toPNG()).toDataURL()
    }
  })
  // Lote C: ventana "assist" (globo de Teach mode + píldora de grabar una skill), grabadora de
  // skills y ocultar/mostrar las demás apps mientras el agente controla la pantalla.
  const assist = new AssistWindow()
  computer.showPoint = async (point, valid) => {
    const pixel = { x: Math.round(point.x), y: Math.round(point.y) }
    return assist.showPoint(computer.ownConsent ? screen.screenToDipPoint(pixel) : pixel, valid)
  }
  const recorder = new SkillRecorder(() => computer.helperPath(), join(app.getPath('userData'), 'skill-recordings'))
  const appVisibility = new AppVisibility(() => computer.helperPath(), join(app.getPath('userData'), 'computer-hidden.json'))
  recorder.purgeOld()
  // Recuperación tras un crash: si quedó un archivo de una sesión anterior que no cerró bien, vuelve
  // a mostrar esas apps (independiente de `unhideOnFinish`: es limpieza, no una preferencia).
  void appVisibility.recoverAtStartup()
  // Modo auto (Lote C, C3): antes de mostrar la tarjeta `request_access`/`request_full_control`,
  // se le da la oportunidad de conceder "Solo ver" efímero sin preguntar (≤1,5 s, ver service.ts).
  computer.autoAccess = (q) => getAutoApprover()?.considerAccess(q) ?? Promise.resolve(null)
  /**
   * Bundle ids que NUNCA se ocultan: apps con concesión, las exentas del sistema y Finder. Windows: las claves de las apps con
   * concesión (las exentas por ejecutable las respeta el helper: el shell nunca se minimiza); sin Finder ni bundle ids.
   */
  // Solo para la lista de ventanas que se conservan visibles. No concede acceso a la app.
  const ownKeys = [exeKey(process.execPath), aumidKey(APP_ID)].flatMap((r) => (r.ok ? [r.key] : []))
  const keepVisibleBundleIds = (): string[] =>
    computer.ownConsent
      ? [...ownKeys, ...computer.grants.snapshot().grants.map((g) => g.bundleId), ...computer.allSessionGrantedApps()]
      : [
          ...computer.grants.snapshot().grants.map((g) => g.bundleId),
          ...computer.allSessionGrantedApps(),
          ...SYSTEM_EXEMPT_BUNDLE_IDS,
          'com.apple.finder'
        ]
  const maybeUnhideApps = (): void => {
    if (computer.prefs.get().unhideOnFinish) void appVisibility.unhide()
  }
  return { computer, overlay, assist, recorder, appVisibility, keepVisibleBundleIds, maybeUnhideApps }
}

export interface ComputerWiringDeps {
  tasks: TasksManager
  send: TasksIpcContext['send']
  handle: TasksIpcContext['handle']
  getWindow: () => BrowserWindow | null
}

/** Escuchas y canales `computer:*`. Devuelve lo que hay que apagar al salir. */
export function wireComputer(parts: ComputerParts, deps: ComputerWiringDeps): { dispose: () => void } {
  const { computer, overlay, assist, recorder, appVisibility, keepVisibleBundleIds, maybeUnhideApps } = parts
  const { tasks, send, handle, getWindow } = deps
  // Modo unificado (H4): el puente solo acepta sesiones que el servidor aislado de origen conoce (sin bandera no se usa nunca).
  if (isUnifiedAppsEnabled()) computer.bridgeSessionProbe = createBridgeSessionProbe({ server: (k) => tasks.bridgeServerRef(k) })
  const chat = new ControlChatWindow(getWindow, screen, (win, id) => emitTo(win, 'app:openTarget', { mode: 'tasks', id }))
  type Session = TasksRequest<'computer:session'>
  type Waiting = { sessionId?: string; access?: AccessRequest }
  let sessionWanted: Session | null = null
  let acting: { sessionId?: string; isolatedFolder?: string } | null = null
  computer.isolatedController = () =>
    acting?.sessionId && acting.isolatedFolder ? { sessionId: acting.sessionId, folder: acting.isolatedFolder } : undefined
  computer.abortSessions = async (owner, requestedBy) => {
    // Detener una tarea aislada no es la parada global: no puede invalidar los turnos de conversaciones que siguen trabajando.
    if (requestedBy) turnOrigins.stopControl(owner ? [requestedBy, owner.sessionId] : [requestedBy])
    else turnOrigins.stopAll()
    // El servidor de Control total sigue teniendo parada de emergencia incluso si no responde.
    const full = abortFullAccessSessions(
      tasks.fullAccessConnections(),
      (srv) => tasks.stop(srv.folder, true),
      (ids) => ids.forEach((id) => turnOrigins.stop(id))
    )
    if (!owner) return full
    const { folder, sessionId, at } = owner
    const server = tasks.bridgeServerRef(folder)
    if (!server) return full
    getAutoApprover()?.setTurn({ folder, fullAccess: false, sessionId, stopped: true })
    const isolated = abortIsolatedSession(server, sessionId)
    const win = getWindow()
    if (win && !win.isDestroyed()) {
      const event: TasksEventContract['computer:isolatedStopped'] = { at, sessionIds: [sessionId] }
      emitTo(win, 'computer:isolatedStopped', event)
    }
    const [a, b] = await Promise.all([full, isolated])
    return { aborted: a.aborted + b.aborted, failed: a.failed + b.failed }
  }
  const accesses = new Map<string, Waiting>()
  const prompts = new Map<string, Waiting>()
  let displayed: Waiting | undefined
  let status: TasksEventContract['computer:chatStatus'] | undefined
  // Ocultar el duplicado únicamente después de que el renderer haya medido la nota real.
  let noteOwner: string | undefined
  const syncNote = (): void => {
    if (!noteOwner) return
    const win = getWindow()
    const visible = win && !win.isDestroyed() && win.isVisible() && chat.isNote && !displayed && acting?.sessionId === noteOwner
    overlay.setNoteDisplay(visible ? screen.getDisplayMatching(win.getBounds()).id : undefined)
  }
  const clearNote = (): void => {
    if (!noteOwner) return
    noteOwner = undefined
    overlay.setNoteDisplay(undefined)
  }

  const syncStatus = (): void => {
    const state = displayed ? 'waiting' : acting ? 'active' : 'idle'
    const sessionId = displayed ? displayed.sessionId : acting?.sessionId
    if (status?.state === state && status.sessionId === sessionId) return
    clearNote()
    status = sessionId ? { state, sessionId } : { state }
    send('computer:chatStatus', status)
  }

  const includesSession = (turn: Session, id?: string): boolean => turn.sessionId === id || (!!id && !!turn.sessionIds?.includes(id))
  // Una acción sin id solo se puede atribuir si no hay varias tareas en curso. La preferencia
  // global de Control total no sustituye a la concesión individual de un chat aislado.
  const controlFor = (id?: string): { sessionId?: string } | null => {
    const turn = sessionWanted
    if (!turn || (!id && (turn.sessionIds?.length ?? 0) > 1)) return null
    const sessionId = id ?? turn.sessionId
    if (!includesSession(turn, sessionId) || (!turn.isolated && !computer.isPlanApproved(sessionId))) return null
    return computer.isForeground(sessionId, turn.isolated) ? { sessionId } : null
  }
  const toDip = (point: Electron.Point): Electron.Point => {
    const pt = { x: Math.round(point.x), y: Math.round(point.y) }
    return computer.ownConsent ? screen.screenToDipPoint(pt) : pt
  }
  const displaysChanged = (): void => {
    chat.displaysChanged()
    syncNote()
  }
  screen.on('display-added', displaysChanged)
  screen.on('display-removed', displaysChanged)
  screen.on('display-metrics-changed', displaysChanged)

  computer.on('preparePoint', (point, sessionId, from) => {
    const owner = controlFor(sessionId)
    if (owner) chat.action(toDip(point), undefined, false, owner.sessionId, from && toDip(from))
  })
  computer.on('action', (ev, displayId, sessionId) => {
    // Un helper que se está cerrando aún puede notificar acciones después de Detener.
    if (computer.isStopped()) return
    const owner = controlFor(sessionId)
    const passive = ev.auto === true || ev.phase === 'end'
    const point = ev.x !== undefined && ev.y !== undefined ? toDip({ x: ev.x, y: ev.y }) : undefined
    const monitor = point ? screen.getDisplayNearestPoint(point).id : displayId
    // Primera acción real sobre la pantalla: recién ahora aparecen el borde, la píldora y se aparta la ventana. Las capturas
    // automáticas (`auto`) no cuentan: las hace la app sola al aprobar el plan, sin que el agente toque nada.
    if (owner && !passive && (!acting || acting.sessionId !== owner.sessionId)) {
      const first = !acting
      acting = owner
      overlay.setSession(true, sessionWanted?.sessionId === owner.sessionId ? sessionWanted?.label : undefined, monitor)
      syncStatus()
      // Lote C: "Ocultar las demás apps" solo en modo "Control de la pantalla" (en segundo plano no se oculta ni se
      // minimiza nada; ver B.7 del plan) y, como la ventana, solo cuando el agente actúa de verdad sobre la pantalla:
      // una tarea de documentos o de navegador no deja el escritorio en negro. El takeover (`request_full_control`) las
      // oculta aparte, en el listener de `computer.on('foreground', …)`.
      const prefs = computer.prefs.get()
      if (first && !sessionWanted?.isolated && prefs.mode === 'full' && prefs.hideOtherApps) void appVisibility.hide(keepVisibleBundleIds())
    }
    if (owner && acting && owner.sessionId === acting.sessionId) {
      // Solo una acción identificada puede detener una tarea aislada. No basta la selección o una concesión sin uso.
      if (!passive && sessionId && sessionWanted?.isolated) acting.isolatedFolder = sessionWanted.folder
      const from = !passive && ev.fromX !== undefined && ev.fromY !== undefined ? toDip({ x: ev.fromX, y: ev.fromY }) : undefined
      chat.action(point, displayId, passive, owner.sessionId, from)
      syncNote()
    }
    if (process.platform === 'win32' && ev.tool === 'screenshot') chat.capture(ev.phase === 'start')
    send('computer:action', ev)
    overlay.handleAction(ev, monitor)
  })
  computer.on('killState', (st) => {
    getAutoApprover()?.setComputerStopped(st.stopped)
    send('computer:killState', st)
  })
  // Lote C: Teach mode (globo junto al elemento) y "Grabar una skill" (píldora arriba, bajo la de
  // control): la ventana `assist` los muestra; `computer:recordDone` además se difunde para que la
  // ventana principal pinte la tarjeta de revisión (`RecordSkill.tsx`, C5).
  computer.on('teachStep', (step) => assist.showTeach(step))
  computer.on('teachClear', () => assist.clearTeach())
  recorder.on('state', (st) => assist.showRecording(st))
  recorder.on('done', (rec) => send('computer:recordDone', rec))
  // Tarjeta "¿Permitir que el agente use X?" (herramienta MCP request_access): se difunde a todas
  // las ventanas y a la píldora (que la muestra solo si la app no está al frente, ver overlay.ts);
  // `computer:respondAccess` la resuelve. Además, notificación nativa con acción "Revisar" (si el
  // usuario no tiene el foco en Lazunox) y aviso a la píldora para el estado "Esperando tu permiso".
  // ¿La ventana principal está al frente? Entonces su tarjeta es la única (la píldora no la duplica);
  // si no (minimizada, oculta o el agente se llevó el foco a otra app), la píldora muestra la tarjeta.
  const mainIsFront = (): boolean => {
    const w = getWindow()
    return !!w && !w.isDestroyed() && w.isVisible() && !w.isMinimized() && w.isFocused()
  }
  const boundWindows = new WeakSet<BrowserWindow>()
  const followMainFocus = (): void => {
    const w = getWindow()
    if (!w || w.isDestroyed() || boundWindows.has(w)) return
    boundWindows.add(w)
    const sync = (): void => {
      if (displayed?.access) overlay.setRequestFloating(!mainIsFront())
      syncNote()
    }
    w.on('focus', sync)
    w.on('blur', sync)
    w.on('minimize', sync)
    w.on('restore', sync)
    w.on('show', sync)
    w.on('hide', sync)
    w.on('closed', clearNote)
    w.on('unresponsive', clearNote)
    w.webContents.on?.('render-process-gone', clearNote)
    w.webContents.on?.('did-start-loading', clearNote)
  }
  // La tarjeta de acceso es única en el renderer y en la píldora. Una pregunta de otra
  // tarea queda en espera hasta que se cierre esa tarjeta. Las tres superficies siguen
  // siempre la misma selección, también al pulsar una notificación anterior.
  const showPending = ({ reset = false, focus = false } = {}): void => {
    const access = Array.from(accesses.values()).at(-1)
    const next =
      access ?? Array.from(prompts.values()).findLast((p) => !sessionWanted?.isolated || computer.isForeground(p.sessionId, true))
    if (displayed === next && !reset) return
    if (!access) {
      // Al cerrar una tarjeta puede quedar una pregunta en el chat. Mantener la pausa sin interrupción.
      overlay.setPromptWaiting(!!next)
      if (displayed?.access) overlay.clearAccessRequest()
    }
    displayed = next
    if (next) chat.prompt('waiting', next.sessionId, focus)
    else chat.answered('waiting')
    syncStatus()
    const req = access?.access
    if (req) {
      send('computer:accessRequest', req)
      followMainFocus()
      // La píldora no pinta iconos: no se le mandan (no infla el evento).
      overlay.showAccessRequest({ ...req, apps: req.apps.map(({ icon: _icon, ...rest }) => (void _icon, rest)) }, !mainIsFront())
      overlay.setPromptWaiting(false)
    }
  }
  computer.on('foreground', () => {
    if (computer.prefs.get().hideOtherApps) void appVisibility.hide(keepVisibleBundleIds())
    // Una pregunta pudo llegar antes de que la persona concediera el control de una app.
    showPending()
  })
  computer.on('requestAccess', (req) => {
    const item = { sessionId: req.sessionId, access: req }
    accesses.set(req.id, item)
    showPending()
    if (!approvalNotificationsEnabled()) return
    try {
      const n = new Notification({
        title: req.plan ? t('merr.notif.planPending') : t('merr.notif.allowApps'),
        body:
          (req.apps.length ? req.apps.map((a) => a.name).join(', ') : t('merr.notif.planNoApps')) + (req.reason ? ` — ${req.reason}` : ''),
        actions: process.platform === 'darwin' ? [{ type: 'button', text: t('merr.notif.review') }] : undefined
      })
      const review = (): void => {
        if (accesses.get(req.id) !== item) return
        if (displayed !== item) {
          accesses.delete(req.id)
          accesses.set(req.id, item)
          showPending({ focus: true })
        } else chat.open(item.sessionId)
      }
      n.on('click', review)
      n.on('action', review)
      n.show()
    } catch (err) {
      console.error('[computer] notificación de request_access:', err)
    }
  })
  // Resuelta (desde la ventana, la píldora o Detener): la píldora la cierra y las ventanas también
  // (si se respondió desde la píldora, la tarjeta de la ventana principal queda obsoleta).
  computer.on('requestAccessResolved', ({ id }) => {
    if (!accesses.delete(id)) return
    send('computer:accessResolved', { id })
    // Detener resuelve todas juntas. No volver a abrir la anterior mientras se cancelan.
    if (!computer.isStopped()) showPending()
  })
  // Aprobación del plan por sesión (aprobado / revocado): el renderer pinta "Plan aprobado · Revocar".
  computer.on('planState', (st) => {
    send('computer:planState', st)
    if (st.approved || sessionWanted?.isolated || !acting || acting.sessionId !== st.sessionId) return
    acting = null
    overlay.setSession(false)
    chat.finish()
    maybeUnhideApps()
    showPending({ reset: true })
  })
  // App bloqueada pedida por el agente (sin tarjeta): el hilo muestra por qué y qué hacer.
  computer.on('blockedApps', (ev) => send('computer:blockedApps', ev))
  // Tras los listeners: si el atajo global no se registra, `killState` llega a la UI (que además
  // lo consulta con `computer:state` al montar Tareas, por si la ventana aún no existía).
  computer.init()
  // ── Computer use ──
  handle('computer:status', () => computer.status())
  handle('computer:requestPermissions', () => computer.requestPermissions())
  handle('computer:repairPermissions', (_req, event) => {
    const parent = getWindow()
    if (!parent || process.platform !== 'darwin' || computer.ownConsent) return 'unavailable'
    const active = (): boolean =>
      !parent.isDestroyed() && parent === getWindow() && parent.webContents === event.sender && parent.isFocused()
    return computer.repairPermissions(active, async (scope) => {
      const answer = await dialog.showMessageBox(parent, {
        type: 'warning',
        message: t('wizard.perms.confirm.title', { app: DISPLAY_NAME }),
        detail: t('wizard.perms.confirm.detail', { app: DISPLAY_NAME, permissions: t(`wizard.perms.confirm.${scope}`) }),
        buttons: [t('common.cancel'), t('wizard.perms.confirm.reset')],
        defaultId: 0,
        cancelId: 0,
        noLink: true
      })
      return answer.response === 1
    })
  })
  handle('computer:reportPermsStall', () => computer.reportPermsStall())
  handle('computer:guideAppAccess', ({ pane }) =>
    guideAppAccess(pane, {
      execPath: process.execPath,
      openPane: (url) => shell.openExternal(url),
      reveal: (p) => shell.showItemInFolder(p),
      copy: (t) => clipboard.writeText(t)
    })
  )
  // Windows: consentimiento propio de la app y registro auditable (sin soporte en macOS, que usa TCC y no tiene registro).
  const winOnly = (): void => {
    if (!computer.ownConsent) throw new IpcError('PLATFORM_UNSUPPORTED', t('merr.platform.unsupported'))
  }
  handle('computer:winConsent', ({ action }) => {
    winOnly()
    return computer.winConsent(action)
  })
  handle('computer:auditLog', () => {
    winOnly()
    return computer.auditEntries()
  })
  handle('computer:stop', async () => {
    await computer.stop()
  })
  // «Detener» de un chat aislado: solo para el control si esa sesión lo estaba usando (ver el contrato en ipc-tasks.ts).
  handle('computer:stopSession', async ({ sessionId }) => {
    if (!computer.hasSessionActivity(sessionId)) return { stopped: false }
    await computer.stop(undefined, sessionId)
    return { stopped: true }
  })
  handle('computer:resume', () => computer.resume())
  handle('computer:state', () => computer.state())
  // El renderer sigue una conexión. El monitor puede apagar cualquier otro servidor
  // por inactividad, incluso el de otro modo de la misma carpeta.
  const updateSession = (next: Session | null, reason: 'turn' | 'server' | 'stop' = 'turn'): void => {
    const old = sessionWanted
    sessionWanted = next
    const changed = !!old && !!next && (old.folder !== next.folder || !!old.isolated !== !!next.isolated)
    for (const [key, p] of prompts) {
      if (!next || changed || !includesSession(next, p.sessionId)) prompts.delete(key)
    }
    if (reason !== 'turn') {
      for (const [id, req] of accesses) {
        if (reason === 'server' && (!old || !includesSession(old, req.sessionId))) continue
        accesses.delete(id)
        send('computer:accessResolved', { id })
      }
      // También pueden quedar tarjetas preparando sus iconos que todavía no vimos.
      // Al detener el control, el propio servicio ya ha cancelado todas las esperas.
      if (reason === 'server' && old) {
        const ids = new Set(old.sessionIds)
        if (old.sessionId) ids.add(old.sessionId)
        for (const id of ids) computer.cancelPendingAccess(id)
      }
    }
    const reset = !next || changed || (!!old && !includesSession(next, acting?.sessionId ?? old.sessionId))
    if (reset) {
      if (reason === 'turn') overlay.setSession(false)
      acting = null
      chat.finish()
      maybeUnhideApps()
    }
    showPending({ reset })
  }
  tasks.on('server', (info) => {
    if (info.state !== 'stopped' && info.state !== 'error') return
    if (!sessionWanted || info.folder !== sessionWanted.folder) return
    const isolated = !info.fullAccess
    if (isolated !== !!sessionWanted.isolated) return
    overlay.serverGone()
    updateSession(null, 'server')
  })
  computer.on('stopped', (ev) => {
    getAutoApprover()?.setComputerStopped(true)
    send('computer:stopped', ev)
    overlay.stopped()
    updateSession(null, 'stop')
  })
  handle('computer:session', (req) => {
    updateSession(req.active ? req : null)
    // La aprobación del plan dura toda la tarea. Solo se apaga el respaldo global.
    if (!req.active) computer.endLegacyPlan()
  })
  handle('computer:revokePlan', ({ sessionId }) => {
    computer.revokePlan(sessionId)
  })
  handle('computer:approvedPlans', () => computer.approvedPlanSessions())
  // ── Concesión por app ──
  handle('computer:grants', () => computer.grants.snapshot())
  handle('computer:setGrant', ({ bundleId, name, tier }) => {
    computer.grants.grant(bundleId, name, tier)
    return computer.grants.snapshot()
  })
  handle('computer:revokeGrant', ({ bundleId }) => {
    computer.grants.revoke(bundleId)
    return computer.grants.snapshot()
  })
  handle('computer:denyApp', ({ bundleId, name }) => {
    // El nombre se guarda para que Ajustes muestre «Bloqueadas por ti» con nombres legibles.
    computer.grants.deny(bundleId, name)
    return computer.grants.snapshot()
  })
  handle('computer:undenyApp', ({ bundleId }) => {
    computer.grants.undeny(bundleId)
    return computer.grants.snapshot()
  })
  handle('computer:respondAccess', ({ id, decisions, feedback, approvePlan, cancel, scope, alsoBlock }) => {
    computer.resolveAccessRequest(id, decisions, { feedback, approvePlan, cancel, scope, alsoBlock })
  })
  // La raíz debe seguir ocupada en la conexión actual. Una petición aislada espera
  // además su propia concesión de pantalla antes de abrir la conversación.
  handle('computer:promptVisible', ({ visible, sessionId }) => {
    const key = sessionId ?? ''
    if (visible) {
      if (!sessionWanted || (!sessionId && (sessionWanted.sessionIds?.length ?? 0) > 1)) return
      const owner = sessionId ?? sessionWanted.sessionId
      if (!includesSession(sessionWanted, owner)) return
      prompts.delete(key)
      prompts.set(key, { sessionId: owner })
    } else {
      prompts.delete(key)
    }
    showPending()
  })
  handle('computer:showMainWindow', () => {
    if (acting?.sessionId && !displayed && (chat.isNote || noteOwner === acting.sessionId)) {
      clearNote()
      chat.setLayout('chat')
      send('computer:chatStatus', { state: 'active', sessionId: acting.sessionId, expand: true })
    }
    chat.open(displayed ? displayed.sessionId : (acting?.sessionId ?? sessionWanted?.sessionId))
  })
  handle('computer:chatLayout', ({ sessionId, layout, height }) => {
    if (acting?.sessionId !== sessionId || displayed || computer.isStopped()) return false
    // Siempre permitir salir de la nota si se revocó la concesión durante este turno.
    if (layout !== 'chat' && !controlFor(sessionId)) return false
    if (layout === 'check') return true
    if (layout === 'chat') clearNote()
    const applied = chat.setLayout(layout, height)
    if (layout === 'note' && applied && height !== undefined) {
      noteOwner = sessionId
      followMainFocus()
    }
    syncNote()
    return applied
  })

  // ── Lote C: preferencias, Teach mode y grabar una skill ──
  handle('computer:prefs:get', () => computer.prefs.get())
  handle('computer:prefs:set', (patch) => computer.prefs.set(patch))
  // Rol `assist`: la respuesta a un paso de Teach mode ("Siguiente"/"Salir de la guía").
  handle('computer:teachRespond', ({ id, action }) => {
    computer.resolveTeach(id, action)
  })
  // Windows (v1): sin «Grabar una skill» (el helper no tiene `record`/`transcribe`): PLATFORM_UNSUPPORTED.
  const noRecordWin = (): void => {
    if (computer.ownConsent) throw new IpcError('PLATFORM_UNSUPPORTED', t('merr.platform.unsupported'))
  }
  handle('computer:record:start', ({ mic }) => {
    noRecordWin()
    return recorder.start(mic)
  })
  // Rol `assist`: "Terminar"/"Descartar" en la píldora de grabación.
  handle('computer:record:stop', (req) => {
    noRecordWin()
    return recorder.stop(req?.discard === true)
  })
  handle('computer:record:prepare', ({ id, folder, includeTyped }) => {
    noRecordWin()
    const root = tasks.assertInsideApproved(folder)
    return recorder.prepare(id, root, includeTyped)
  })

  return {
    dispose: () => {
      screen.removeListener('display-added', displaysChanged)
      screen.removeListener('display-removed', displaysChanged)
      screen.removeListener('display-metrics-changed', displaysChanged)
      clearNote()
      accesses.clear()
      prompts.clear()
      overlay.dispose()
      recorder.dispose()
      assist.dispose()
      maybeUnhideApps()
      computer.dispose()
    }
  }
}
