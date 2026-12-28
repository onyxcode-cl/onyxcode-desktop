/**
 * Orquestador del navegador integrado (Lote D, D1 paso 9): junta `surface.ts` (mecánica de la
 * pestaña), `cdp.ts`, `session.ts`, `store.ts`, `approvals.ts`, `downloads.ts`, `popout.ts` y
 * `dev-servers.ts`. Expone dos superficies:
 *
 * - `embeddedBrowser` (`EmbeddedBrowserApi`, B.5): lo usa el agente (D2, vía MCP).
 * - `browserService`: lo usa `browser-handlers.ts` (IPC del renderer, B.4).
 *
 * Política de atribución y aprobación por sitio (B.8): una navegación reactiva (clic, redirección)
 * en una pestaña con una concesión de agente activa cuenta como AGENTE salvo que haya habido
 * entrada humana real en la ventana `userActive` (`surface.isUserActive`); toda navegación que
 * nosotros mismos decidimos (barra de URL del usuario, o el agente tras aprobación) pasa por
 * `navBypass` (URL exacta, un solo uso) para no volver a pedir aprobación sobre algo que ya se decidió.
 */
import { emitTo } from '../ipc/event-bus'
import { t } from '@shared/i18n'
import { PICKED_ELEMENT_SCHEMA } from '../ipc/schemas'
import { BrowserWindow, shell, type WebContentsView } from 'electron'
import type {
  BrowserCapture,
  BrowserDecision,
  BrowserOwner,
  BrowserProduct,
  BrowserRect,
  BrowserSitesState,
  BrowserTab,
  BrowserToChat,
  DevServerCandidate
} from '@shared/ipc-browser'
import type { BrowserEventChannel, BrowserEventContract, BrowserViewMode } from '@shared/ipc-browser'
import type { OpencodeConnection } from '@shared/types'
import { loadManagedPolicy } from '../tasks/policy'
import { hostOf, schemeOf, siteOf } from './sites'
import { BrowserBusyError, type AgentActor, type AgentLease, type CdpSession, type EmbeddedBrowserApi } from './api'
import { cdpSessionFor } from './cdp'
import { buildPickedElement, capPicked, captureElementImage, planElementClip, type PickRaw } from './pick'
import { pickInPageSource, pickLimitsForPage } from './pick-script'
import { startDiagnostics, type DiagnosticsCollector } from './pick-diagnostics'
import { sleep } from '../util/async'
import { inputScaleOf } from './viewport'
import { findDevServers } from './dev-servers'
import { isLoopbackOrPrivateHost, sessionFor } from './session'
import { isAbortedNavigation, NavBypass } from './nav-bypass'
import {
  closePopout,
  ensurePopoutWindow,
  isAutoPopoutFromPanel,
  planAutoPopoutReturn,
  popoutWindow,
  setPopoutClosedListener,
  showPopoutInactive
} from './popout'
import { cancelApprovals, initApprovals, pendingFor, requestApproval, respondApproval, type ApprovalOutcome } from './approvals'
import { initDownloads } from './downloads'
import * as store from './store'
import {
  allTabs,
  applyViewport,
  createTab,
  destroyTab,
  isUserActive,
  loadDirect,
  markAgentInputWindow,
  surfaceEvents,
  tabById,
  tabByWebContents,
  tabsForOwner,
  TabLimitError,
  type TabRuntime
} from './surface'

// ───────────────────────────── estado por owner ─────────────────────────────

interface OwnerRuntime {
  owner: BrowserOwner
  activeTabId: string | null
  agentTabId: string | null
  control: 'idle' | 'agent' | 'paused'
  agentSessionId: string | null
  agentLabel: string | null
  /** Cuántas veces lo detuvo la persona: una llamada empezada antes de la última no actúa, tampoco después de reanudar. */
  stops: number
  picking: boolean
  /** Sesión de «Seleccionar elemento» en curso (oyentes, diagnóstico); `picking` es su reflejo para la UI. */
  pick: PickSession | null
  hostWindow: BrowserWindow | null
  attachedTo: BrowserWindow | null
  /** Pestaña cuya vista está colgada de `attachedTo` ahora mismo (una sola por owner). */
  attachedTabId: string | null
  attachedView: WebContentsView | null
  hostKind: 'panel' | 'popout' | 'none'
  /**
   * `true` cuando la ventana aparte la abrió el AGENTE (con la principal oculta) desde un panel que estaba en la principal:
   * al volver la principal, el panel regresa solo. Un popout pedido a mano (`browser:popOut`) lo deja en `false`.
   */
  popoutAuto: boolean
  rect: BrowserRect | null
  visible: boolean
  taskApprovedSites: Set<string>
  /** Origenes locales aprobados solo "para esta tarea" (B.8): NO se persisten en disco, a
   * diferencia de `store.approveLocalOrigin` (decisión "siempre"). Sin esto, `siteApprovalGate`
   * guardaba ambas decisiones igual (bug encontrado en la revisión del Lote D: el botón "Permitir
   * en esta tarea" de la tarjeta/diálogo de origen local terminaba siendo permanente igual que
   * "Permitir siempre"). Clave `sessionId:origin`, igual patrón que `taskApprovedSites`. */
  taskApprovedLocalOrigins: Set<string>
  userVisitedHosts: Set<string>
  lastAgentActivityAt: number
  /** Último aviso al usuario en el panel. */
  notice?: { id: number; text: string }
}

/** Selección de elemento activa: todo lo que hay que soltar al terminar o cancelar (F8-B71). */
interface PickSession {
  tabId: string
  active: boolean
  busy: boolean
  cleanups: (() => void)[]
  collector: DiagnosticsCollector | null
}

const owners = new Map<string, OwnerRuntime>()

function ownerKeyOf(owner: BrowserOwner): string {
  return owner.kind === 'code' ? `code:${owner.directory}` : `tasks:${owner.folder}`
}

function ownerRuntime(owner: BrowserOwner): OwnerRuntime {
  const key = ownerKeyOf(owner)
  let rt = owners.get(key)
  if (!rt) {
    rt = {
      owner,
      activeTabId: null,
      agentTabId: null,
      control: 'idle',
      agentSessionId: null,
      agentLabel: null,
      stops: 0,
      picking: false,
      pick: null,
      hostWindow: null,
      attachedTo: null,
      attachedTabId: null,
      attachedView: null,
      hostKind: 'none',
      popoutAuto: false,
      rect: null,
      visible: false,
      taskApprovedSites: new Set(),
      taskApprovedLocalOrigins: new Set(),
      userVisitedHosts: new Set(),
      lastAgentActivityAt: 0
    }
    owners.set(key, rt)
  }
  return rt
}

function agentEnabled(product: BrowserProduct): boolean {
  const policy = loadManagedPolicy()
  if (policy?.disableBrowser === true) return false
  return store.getPrefs().agentEnabled[product]
}

function disabledReasonFor(product: BrowserProduct): string | undefined {
  const policy = loadManagedPolicy()
  if (policy?.disableBrowser === true) return 'La organización desactivó el navegador integrado.'
  if (!store.getPrefs().agentEnabled[product]) return 'Activa "Permitir que el agente use el navegador" en Ajustes.'
  return undefined
}

// ───────────────────────────── deps de main/index.ts ─────────────────────────────

let getMainWindowFn: (() => BrowserWindow | null) | null = null
let getMainConnectionFn: (() => Promise<OpencodeConnection>) | null = null

function windowsToNotify(): BrowserWindow[] {
  const out: BrowserWindow[] = []
  const mw = getMainWindowFn?.()
  if (mw && !mw.isDestroyed()) out.push(mw)
  const pw = popoutWindow()
  if (pw && pw !== mw) out.push(pw)
  return out
}

function sendEvent<C extends BrowserEventChannel>(channel: C, payload: BrowserEventContract[C]): void {
  emitTo(windowsToNotify(), channel, payload)
}

function broadcastState(owner: BrowserOwner): void {
  // La selección es solo del usuario: si el agente toma el control de la pestaña, se cancela.
  const rt = ownerRuntime(owner)
  if (rt.pick && rt.control === 'agent') endPicking(rt)
  sendEvent('browser:state', stateFor(owner))
}

// ───────────────────────────── proyección a los tipos del IPC ─────────────────────────────

function toBrowserTab(tab: TabRuntime): BrowserTab {
  const destroyed = tab.wc.isDestroyed()
  const url = destroyed ? '' : tab.wc.getURL()
  const secure = /^https:\/\//i.test(url) ? true : /^http:\/\//i.test(url) ? false : null
  return {
    id: tab.id,
    url,
    title: tab.title || url,
    loading: !destroyed && tab.wc.isLoading(),
    canGoBack: !destroyed && tab.wc.navigationHistory.canGoBack(),
    canGoForward: !destroyed && tab.wc.navigationHistory.canGoForward(),
    secure,
    openedBy: tab.openedBy,
    agentSelected: tab.agentSelected,
    crashed: tab.crashed || undefined
  }
}

function stateFor(owner: BrowserOwner) {
  const rt = ownerRuntime(owner)
  const tabs = tabsForOwner(owner)
  const active = rt.activeTabId ? tabById(rt.activeTabId) : null
  return {
    owner,
    tabs: tabs.map(toBrowserTab),
    activeTabId: rt.activeTabId,
    control: rt.control,
    agentSessionId: rt.agentSessionId,
    agentLabel: rt.agentLabel,
    userActive: !!active && isUserActive(active),
    picking: rt.picking,
    hostedIn: rt.hostKind,
    disabledReason: agentEnabled(owner.kind) ? undefined : disabledReasonFor(owner.kind),
    notice: rt.notice,
    approvals: pendingFor(owner),
    viewMode: store.getPrefs().viewMode
  }
}

// ───────────────────────────── navegación: aprobación y atribución (B.8) ─────────────────────────────

/** Navegaciones que NOSOTROS ya decidimos (usuario en la barra de URL, o agente ya aprobado). */
const navBypass = new NavBypass()

async function navigateBypassing(tab: TabRuntime, url: string): Promise<void> {
  // Solo esta URL exacta y una vez (F8-B68): una redirección del servidor a otro destino vuelve a pasar por la puerta.
  navBypass.allow(tab.id, url)
  try {
    await loadDirect(tab, url)
  } catch (err) {
    // La puerta abortó una redirección y relanza la navegación por su cuenta: no es un fallo de esta carga.
    if (!isAbortedNavigation(err)) throw err
  } finally {
    navBypass.revoke(tab.id, url)
  }
}

/** Atrás/adelante/recargar: exime solo la URL de destino de la entrada de historial (o la actual), 2 s. */
function allowHistoryTarget(tab: TabRuntime, action: 'back' | 'forward' | 'reload'): void {
  const nav = tab.wc.navigationHistory
  const idx = nav.getActiveIndex()
  const target = action === 'reload' ? tab.wc.getURL() : (nav.getEntryAtIndex(idx + (action === 'back' ? -1 : 1))?.url ?? '')
  if (!target) return
  navBypass.allow(tab.id, target, 2_000)
  setTimeout(() => navBypass.revoke(tab.id, target), 2_000)
}

interface ParsedNav {
  host: string
  site: string
  origin: string
  isLocal: boolean
}

function parseNav(url: string): ParsedNav | null {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    const host = u.hostname.toLowerCase()
    const port = u.port || (u.protocol === 'https:' ? '443' : '80')
    const originHost = host === '::1' ? '[::1]' : host
    return { host, site: siteOf(host), origin: `${originHost}:${port}`, isLocal: isLoopbackOrPrivateHost(host) }
  } catch {
    return null
  }
}

async function siteApprovalGate(rt: OwnerRuntime, tab: TabRuntime, url: string, parsed: ParsedNav): Promise<boolean> {
  const product = tab.owner.kind
  if (parsed.isLocal) {
    if (store.isLocalOriginApproved(parsed.origin)) return true
    const localTaskKey = `${rt.agentSessionId ?? ''}:${parsed.origin}`
    if (rt.taskApprovedLocalOrigins.has(localTaskKey)) return true
    const decision = await requestApproval({
      owner: tab.owner,
      sessionId: rt.agentSessionId ?? '',
      kind: 'local-origin',
      url,
      host: parsed.origin,
      site: parsed.site
    })
    // "Permitir siempre" persiste en disco (store.approveLocalOrigin); "Permitir en esta tarea"
    // NO debe persistir (era el mismo bug que ya distingue `taskApprovedSites` de `store.addSite`
    // para sitios remotos, pero faltaba aquí: ambas decisiones acababan llamando a
    // `store.approveLocalOrigin`, así que "esta tarea" quedaba aprobado para siempre).
    if (decision === 'always') {
      store.approveLocalOrigin(parsed.origin)
      return true
    }
    if (decision === 'task') {
      rt.taskApprovedLocalOrigins.add(localTaskKey)
      return true
    }
    return false
  }
  if (store.isSiteAllowed(product, parsed.site)) return true
  if (store.isSiteDenied(product, parsed.site)) return false
  const taskKey = `${rt.agentSessionId ?? ''}:${parsed.site}`
  if (rt.taskApprovedSites.has(taskKey)) return true
  if (rt.userVisitedHosts.has(parsed.host)) return true
  const decision: ApprovalOutcome = await requestApproval({
    owner: tab.owner,
    sessionId: rt.agentSessionId ?? '',
    kind: 'site',
    url,
    host: parsed.host,
    site: parsed.site
  })
  if (decision === 'always') {
    store.addSite(product, parsed.site)
    return true
  }
  if (decision === 'task') {
    rt.taskApprovedSites.add(taskKey)
    return true
  }
  if (decision === 'deny') store.denySite(product, parsed.site)
  return false
}

async function resolveNavigationApproval(tab: TabRuntime, url: string): Promise<void> {
  if (tab.destroyed) return
  const rt = ownerRuntime(tab.owner)
  const parsed = parseNav(url)
  if (!parsed) return // esquema ya filtrado por surface.ts (about:blank, etc.): nada que aprobar
  const attributedToUser = rt.control !== 'agent' || isUserActive(tab)
  if (attributedToUser) {
    rt.userVisitedHosts.add(parsed.host)
    await navigateBypassing(tab, url)
    return
  }
  const ok = await siteApprovalGate(rt, tab, url, parsed)
  if (ok) await navigateBypassing(tab, url)
  else console.warn(`[embedded-browser] navegación de agente denegada: ${parsed.site}`)
}

/** Repinta las vistas que están colgadas de una ventana (al volver a primer plano o al terminar de cargar una página). */
function repaintAttachedViews(onlyTabId?: string): void {
  for (const rt of owners.values()) {
    const view = rt.attachedView
    if (!view || view.webContents.isDestroyed() || !rt.attachedTo || rt.attachedTo.isDestroyed()) continue
    if (onlyTabId && rt.attachedTabId !== onlyTabId) continue
    const b = view.getBounds()
    nudgePaint(view, b)
  }
}

/** La ventana principal volvió a primer plano: una página cargada mientras estaba tapada puede haber quedado sin pintar. */
export function repaintOnWindowFocus(): void {
  repaintAttachedViews()
}

function installNavigationGate(tab: TabRuntime): void {
  tab.wc.on('did-stop-loading', () => repaintAttachedViews(tab.id))
  const handle = (url: string, isMainFrame: boolean, prevent: () => void): void => {
    if (!isMainFrame) return
    if (navBypass.take(tab.id, url)) return // decidida ya (esa URL exacta, una vez); surface.ts ya validó el esquema
    prevent()
    void resolveNavigationApproval(tab, url).catch((err) => console.error('[embedded-browser] navegación:', err))
  }
  tab.wc.on('will-frame-navigate', (d) => handle(d.url, d.isMainFrame, () => d.preventDefault()))
  tab.wc.on('will-redirect', (d) => {
    // Redirección de algo que escribió el usuario (google.cl → www.google.cl): se deja seguir. Cancelarla y relanzarla
    // hacía fallar ambas cargas con ERR_FAILED (-2) y la página no abría. Las del agente siguen pasando por la puerta.
    if (d.isMainFrame) {
      const rt = ownerRuntime(tab.owner)
      const parsed = parseNav(d.url)
      if (parsed && (rt.control !== 'agent' || isUserActive(tab))) {
        rt.userVisitedHosts.add(parsed.host)
        return
      }
    }
    handle(d.url, d.isMainFrame, () => d.preventDefault())
  })
}

function waitForLoad(tab: TabRuntime, timeoutMs: number): Promise<void> {
  if (tab.wc.isDestroyed() || !tab.wc.isLoading()) return Promise.resolve()
  return new Promise((resolve) => {
    let settled = false
    const done = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      tab.wc.removeListener('did-finish-load', done)
      tab.wc.removeListener('did-fail-load', done)
      tab.wc.removeListener('did-stop-loading', done)
      resolve()
    }
    const timer = setTimeout(done, Math.max(1_000, timeoutMs))
    tab.wc.once('did-finish-load', done)
    tab.wc.once('did-fail-load', done)
    tab.wc.once('did-stop-loading', done)
  })
}

// ───────────────────────────── alojamiento (bounds × zoom, B.1/A.5) ─────────────────────────────

function ensureActiveTab(owner: BrowserOwner): TabRuntime | null {
  const rt = ownerRuntime(owner)
  if (rt.activeTabId) {
    const existing = tabById(rt.activeTabId)
    if (existing) return existing
  }
  const first = tabsForOwner(owner)[0]
  if (first) {
    rt.activeTabId = first.id
    return first
  }
  try {
    const tab = createTab(owner, { openedBy: 'user' })
    endPicking(rt)
    rt.activeTabId = tab.id
    return tab
  } catch (err) {
    console.error('[embedded-browser] no se pudo crear la pestaña inicial:', err)
    return null
  }
}

/** Quita de su ventana la vista nativa que este owner tenía colgada (si hay), sea de la pestaña que sea. */
function detachShownView(rt: OwnerRuntime): void {
  const shown = rt.attachedTabId ? tabById(rt.attachedTabId) : undefined
  const view = shown?.view ?? rt.attachedView
  if (view && rt.attachedTo && !rt.attachedTo.isDestroyed()) {
    try {
      rt.attachedTo.contentView.removeChildView(view)
    } catch (err) {
      console.error('[embedded-browser] removeChildView:', err)
    }
  }
  rt.attachedTo = null
  rt.attachedTabId = null
  rt.attachedView = null
}

/** Últimos bounds puestos a cada vista (para saber si layoutView la movió de verdad). */
const lastBounds = new WeakMap<WebContentsView, string>()
/** Ventana en que la entrada del puntero tras mover/mostrar la vista se considera sintética (no humana). */
const LAYOUT_SYNTH_INPUT_MS = 400

function layoutView(rt: OwnerRuntime): void {
  // Pestaña activa; si la anotada ya no existe (cerrada), la primera viva del owner.
  let tab = rt.activeTabId ? tabById(rt.activeTabId) : undefined
  if (!tab || tab.destroyed) {
    tab = tabsForOwner(rt.owner)[0]
    rt.activeTabId = tab?.id ?? null
  }
  const win = rt.hostWindow
  const shouldShow = !!tab && !!win && !win.isDestroyed() && rt.visible
  // Una sola vista colgada por owner: si cambia la pestaña, la ventana o ya no hay nada que mostrar, la anterior se quita
  // (antes solo se quitaba al cambiar de ventana: la vista de una pestaña cerrada o no activa seguía pintada encima).
  if (!shouldShow || rt.attachedTo !== win || rt.attachedTabId !== tab.id) detachShownView(rt)
  if (!shouldShow) return
  const hostWin = win as BrowserWindow
  let wasAttached = true
  if (rt.attachedTo !== hostWin) {
    wasAttached = false
    hostWin.contentView.addChildView(tab!.view)
    rt.attachedTo = hostWin
    rt.attachedTabId = tab!.id
    rt.attachedView = tab!.view
  }
  const rect = rt.rect ?? { x: 0, y: 0, width: 0, height: 0 }
  const zoom = hostWin.webContents.getZoomFactor() || 1
  const bounds = {
    x: Math.round(rect.x * zoom),
    y: Math.round(rect.y * zoom),
    width: Math.round(rect.width * zoom),
    height: Math.round(rect.height * zoom)
  }
  const key = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`
  const moved = lastBounds.get(tab!.view) !== key || !wasAttached
  if (moved) {
    lastBounds.set(tab!.view, key)
    // Si la vista aparece o se mueve bajo un puntero quieto (p. ej. al cerrarse la tarjeta de aprobación sobre ella),
    // Chromium sintetiza `mouseMove`/`mouseLeave` que NO son una persona: no cuentan como «usuario activo».
    tab!.suppressUserActiveUntil = Math.max(tab!.suppressUserActiveUntil, Date.now() + LAYOUT_SYNTH_INPUT_MS)
  }
  tab!.view.setBounds(bounds)
  applyViewport(tab!, store.getPrefs().viewMode, { width: bounds.width, height: bounds.height })
  tab!.view.setVisible(true)
  if (moved) nudgePaint(tab!.view, bounds)
}

/**
 * Fuerza un repintado de la vista. Medido en vivo: si la página se carga mientras la vista NO está colgada de la ventana (el agente
 * navega con el panel cerrado o en otra pestaña) y luego se cuelga, Chromium no emite ningún fotograma y el panel queda en BLANCO aunque la
 * página esté cargada y el agente la lea; recargar lo arreglaba. `invalidate()` pide ese primer fotograma; se repite una vez poco
 * después porque el primero puede perderse mientras la vista termina de colocarse.
 */
function nudgePaint(view: WebContentsView, bounds: { x: number; y: number; width: number; height: number }): void {
  const paint = (): void => {
    try {
      if (!view.webContents.isDestroyed()) view.webContents.invalidate?.()
    } catch (err) {
      console.error('[embedded-browser] invalidate:', err)
    }
  }
  paint()
  setTimeout(paint, 120).unref?.()
  // Ocultar y volver a mostrar la vista reenvía al renderer el «ahora eres visible» (WasShown): una página cargada mientras
  // estaba suelta o tapada se considera oculta y no produce fotogramas hasta recibirlo.
  setTimeout(() => {
    try {
      if (view.webContents.isDestroyed()) return
      view.setVisible(false)
      setTimeout(() => {
        try {
          if (!view.webContents.isDestroyed()) view.setVisible(true)
        } catch {
          // la vista pudo cerrarse entre medias
        }
      }, 40).unref?.()
    } catch {
      // la vista pudo cerrarse entre medias
    }
  }, 80).unref?.()
  // `invalidate()` solo no basta si la página se cargó con la vista suelta: un cambio de tamaño de un píxel obliga a
  // Chromium a generar un fotograma nuevo (medido en vivo: el panel seguía en blanco hasta recargar). Se deshace enseguida.
  setTimeout(() => {
    try {
      if (view.webContents.isDestroyed() || bounds.width < 3 || bounds.height < 3) return
      view.setBounds({ ...bounds, width: bounds.width - 1 })
      setTimeout(() => {
        try {
          // Si mientras tanto la vista se recolocó (otro `layoutView`), esos bounds ya son los buenos: no se pisan.
          const stale = lastBounds.get(view) !== `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`
          if (!view.webContents.isDestroyed() && !stale) {
            view.setBounds(bounds)
            view.webContents.invalidate?.()
          }
        } catch {
          // la vista pudo cerrarse entre medias
        }
      }, 60).unref?.()
    } catch {
      // la vista pudo cerrarse entre medias
    }
  }, 200).unref?.()
}

/**
 * Cierra una pestaña de verdad: primero saca su vista de la ventana, luego `destroyTab` cierra su webContents; después el
 * owner elige otra pestaña activa y se recoloca la vista. Antes la vista de una pestaña cerrada seguía colgada y visible.
 */
function discardTab(rt: OwnerRuntime, tab: TabRuntime): void {
  if (rt.pick?.tabId === tab.id) endPicking(rt)
  if (rt.attachedTabId === tab.id) detachShownView(rt)
  destroyTab(tab)
  if (rt.activeTabId === tab.id) rt.activeTabId = tabsForOwner(rt.owner)[0]?.id ?? null
  if (rt.agentTabId === tab.id) rt.agentTabId = null
  layoutView(rt)
  // El aviso `destroyed` de `destroyTab` salió ANTES de reelegir la pestaña activa: se vuelve a emitir ya coherente.
  broadcastState(rt.owner)
}

/**
 * Empuja el `owner` a la ventana «Navegador» aparte por `browser:state` (la página no lo recibe
 * por la URL: la ventana es única y se reutiliza para el owner que la pida cada vez). Si acaba de
 * crearse, espera a que termine de cargar; si ya existía, se manda de inmediato.
 */
function pushOwnerToPopout(win: BrowserWindow, owner: BrowserOwner): void {
  const push = (): void => {
    if (!win.isDestroyed()) emitTo(win, 'browser:state', stateFor(owner))
  }
  if (win.webContents.isLoadingMainFrame()) win.webContents.once('did-finish-load', push)
  else push()
}

/** La ventana principal está minimizada/oculta: abre la ventana «Navegador» sin robar el foco (A.5). */
function ensureHostForAgent(owner: BrowserOwner): void {
  const mw = getMainWindowFn?.()
  const mainHidden = !mw || mw.isDestroyed() || mw.isMinimized() || !mw.isVisible()
  if (!mainHidden) return
  const rt = ownerRuntime(owner)
  if (rt.hostKind === 'popout' && rt.visible) return
  // Antes de abrir: si el panel estaba en la principal, este popout es automático y vuelve al panel al restaurarla.
  const fromPanel = isAutoPopoutFromPanel(rt.hostKind, rt.visible)
  const win = showPopoutInactive()
  if (fromPanel) rt.popoutAuto = true
  pushOwnerToPopout(win, owner)
  sendEvent('browser:reveal', { owner, tabId: rt.activeTabId ?? '', reason: 'agent' })
}

/**
 * La ventana principal volvió a mostrarse (`restore`/`show` en main/index.ts): el panel de cada owner cuyo popout fue automático
 * regresa a la principal. Se cambia el anfitrión a «ninguno» y el panel (que ahora ya no está en modo «ventana aparte») monta
 * su vista y la coloca con sus propios bounds. No se roba el foco. Un popout pedido a mano no se toca.
 */
export function returnAutoPopoutsToPanel(): void {
  const mw = getMainWindowFn?.()
  const mainVisible = !!mw && !mw.isDestroyed() && !mw.isMinimized() && mw.isVisible()
  const { reclaim, close } = planAutoPopoutReturn([...owners.values()], mainVisible)
  for (const rt of reclaim) {
    rt.popoutAuto = false
    rt.hostKind = 'none'
    rt.hostWindow = null
    rt.visible = false
    layoutView(rt)
    broadcastState(rt.owner)
  }
  if (close) closePopout()
}

// ───────────────────────────── entrada humana / normalización de URL ─────────────────────────────

function normalizeInput(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) return 'about:blank'
  // `mailto:`/`tel:` escritos a mano no son una búsqueda: se devuelven tal cual y `refuseExternalTyped` avisa (`localhost:5173` no encaja).
  if (/^(mailto|tel):/i.test(trimmed)) return trimmed
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/i.test(trimmed)) return `https://${trimmed}`
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`
}

let noticeSeq = 0

const externalText = (scheme: string | null): string =>
  `El navegador integrado no abre enlaces ${scheme ?? 'de ese tipo'} (abrirían otra aplicación).`

/** Aviso visible en el panel (sin canal nuevo: viaja en `BrowserOwnerState.notice`). */
function setNotice(owner: BrowserOwner, scheme: string | null): void {
  const rt = ownerRuntime(owner)
  rt.notice = {
    id: ++noticeSeq,
    text: externalText(scheme)
  }
  broadcastState(owner)
}

/** `mailto:`/`tel:` escritos en la barra: no se navega, se avisa. */
function refuseExternalTyped(owner: BrowserOwner, url: string): boolean {
  const scheme = schemeOf(url)
  if (scheme !== 'mailto:' && scheme !== 'tel:') return false
  console.warn(`[embedded-browser] navegación bloqueada: ${scheme} (barra de URL)`)
  setNotice(owner, scheme)
  return true
}

// ───────────────────────────── API del agente (`EmbeddedBrowserApi`, B.5) ─────────────────────────────

function requireOwnerMatch(actor: AgentActor, tabId: string): TabRuntime {
  const tab = tabById(tabId)
  if (!tab || tab.destroyed) throw new Error('La pestaña ya no existe')
  if (ownerKeyOf(tab.owner) !== ownerKeyOf(actor.owner)) throw new Error('La pestaña no pertenece a esta tarea')
  return tab
}

function assertAgentEnabled(product: BrowserProduct): void {
  if (!agentEnabled(product)) {
    throw new BrowserBusyError('disabled', 'El navegador del agente está desactivado. Actívalo en Ajustes → Navegador.')
  }
}

function startCall(actor: AgentActor): AgentActor {
  return { ...actor, stops: ownerRuntime(actor.owner).stops }
}

function assertNotStopped(actor: AgentActor): void {
  if (actor.stops !== undefined && actor.stops !== ownerRuntime(actor.owner).stops) {
    throw new BrowserBusyError('stopped', 'El usuario detuvo el navegador: esta acción se canceló.')
  }
}

const AGENT_IDLE_MS = 20_000
const agentIdleTimers = new Map<string, ReturnType<typeof setTimeout>>()

/** Marca actividad del agente y, si se queda quieto, devuelve el control al usuario (quita el aviso «el agente está usando…»). */
function touchAgent(rt: OwnerRuntime): void {
  rt.lastAgentActivityAt = Date.now()
  const key = ownerKeyOf(rt.owner)
  const prev = agentIdleTimers.get(key)
  if (prev) clearTimeout(prev)
  const t = setTimeout(() => {
    agentIdleTimers.delete(key)
    if (rt.control === 'agent' && Date.now() - rt.lastAgentActivityAt >= AGENT_IDLE_MS - 50) {
      rt.control = 'idle'
      broadcastState(rt.owner)
    }
  }, AGENT_IDLE_MS)
  t.unref?.()
  agentIdleTimers.set(key, t)
}

function beginAgentAction(actor: AgentActor, tabId: string, kind: 'read' | 'input'): AgentLease {
  assertAgentEnabled(actor.product)
  const rt = ownerRuntime(actor.owner)
  assertNotStopped(actor)
  if (rt.control === 'paused') throw new BrowserBusyError('paused', 'El usuario pausó el navegador.')
  if (rt.agentSessionId && rt.agentSessionId !== actor.sessionId && Date.now() - rt.lastAgentActivityAt < 60_000) {
    throw new BrowserBusyError('otherTask', 'Otra tarea está usando el navegador ahora mismo; espera un momento.')
  }
  const tab = requireOwnerMatch(actor, tabId)
  if (kind === 'input' && isUserActive(tab)) {
    throw new BrowserBusyError('userActive', 'El usuario está usando el navegador; espera o pregúntale.')
  }
  ensureHostForAgent(actor.owner)
  rt.control = 'agent'
  rt.agentSessionId = actor.sessionId
  rt.agentLabel = actor.label ?? rt.agentLabel
  rt.agentTabId = tab.id
  tab.agentSelected = true
  touchAgent(rt)
  broadcastState(actor.owner)
  let released = false
  return {
    tabId: tab.id,
    blockedBefore: tab.blocked.count,
    release: () => {
      if (released) return
      released = true
      touchAgent(rt)
    }
  }
}

async function navigateAsAgent(actor: AgentActor, tabId: string, url: string, timeoutMs: number): Promise<{ url: string; title: string }> {
  assertAgentEnabled(actor.product)
  const tab = requireOwnerMatch(actor, tabId)
  const rt = ownerRuntime(actor.owner)
  assertNotStopped(actor)
  if (rt.control === 'paused') throw new BrowserBusyError('paused', 'El usuario pausó el navegador.')
  ensureHostForAgent(actor.owner)
  rt.control = 'agent'
  rt.agentSessionId = actor.sessionId
  touchAgent(rt)
  const parsed = parseNav(url)
  if (!parsed) throw new Error(`URL inválida o esquema no permitido: ${url.slice(0, 200)}`)
  const allowed = await siteApprovalGate(rt, tab, url, parsed)
  assertNotStopped(actor)
  if (!allowed) throw new Error(`El usuario no permitió abrir «${parsed.site}».`)
  await navigateBypassing(tab, url)
  await waitForLoad(tab, timeoutMs)
  return { url: tab.wc.isDestroyed() ? url : tab.wc.getURL(), title: tab.title }
}

async function openTabAsAgent(actor: AgentActor, url: string, timeoutMs: number): Promise<string> {
  assertAgentEnabled(actor.product)
  const rt = ownerRuntime(actor.owner)
  assertNotStopped(actor)
  if (rt.control === 'paused') throw new BrowserBusyError('paused', 'El usuario pausó el navegador.')
  let tab: TabRuntime
  try {
    tab = createTab(actor.owner, { openedBy: 'agent' })
  } catch (err) {
    if (err instanceof TabLimitError) throw err
    throw err
  }
  rt.activeTabId = tab.id
  // La pestaña recién abierta queda seleccionada para el agente (B.5/B.6: `new_page` "la selecciona"),
  // igual que hace `beginAgentAction`/`selectAgentTab`. Sin esto, `requireTab()` (tools.ts) no
  // encuentra ninguna pestaña "seleccionada" tras `new_page` y cualquier herramienta posterior
  // (take_snapshot, click, fill…) falla con «No hay ninguna pestaña seleccionada» (bug encontrado
  // en D5 al probar contra la EmbeddedBrowserApi real en vez de la de prueba de D2).
  rt.agentTabId = tab.id
  tab.agentSelected = true
  layoutView(rt)
  try {
    await navigateAsAgent(actor, tab.id, url, timeoutMs)
  } catch (err) {
    discardTab(rt, tab)
    throw err
  }
  return tab.id
}

async function historyAsAgent(
  actor: AgentActor,
  tabId: string,
  a: 'back' | 'forward' | 'reload',
  timeoutMs: number
): Promise<{ url: string; title: string }> {
  assertAgentEnabled(actor.product)
  const tab = requireOwnerMatch(actor, tabId)
  const rt = ownerRuntime(actor.owner)
  assertNotStopped(actor)
  if (rt.control === 'paused') throw new BrowserBusyError('paused', 'El usuario pausó el navegador.')
  ensureHostForAgent(actor.owner)
  rt.control = 'agent'
  rt.agentSessionId = actor.sessionId
  touchAgent(rt)
  const nav = tab.wc.navigationHistory
  allowHistoryTarget(tab, a) // ya visitado antes (aprobado); no se vuelve a preguntar por ESA URL
  if (a === 'back' && nav.canGoBack()) nav.goBack()
  else if (a === 'forward' && nav.canGoForward()) nav.goForward()
  else if (a === 'reload') tab.wc.reload()
  await waitForLoad(tab, timeoutMs)
  return { url: tab.wc.isDestroyed() ? '' : tab.wc.getURL(), title: tab.title }
}

function closeTabAsAgent(actor: AgentActor, tabId: string): void {
  const tab = requireOwnerMatch(actor, tabId)
  if (tab.openedBy !== 'agent') throw new Error('Solo se pueden cerrar pestañas que abrió el agente.')
  const rt = ownerRuntime(actor.owner)
  discardTab(rt, tab)
}

function selectAgentTab(actor: AgentActor, tabId: string): void {
  requireOwnerMatch(actor, tabId)
  const rt = ownerRuntime(actor.owner)
  for (const t of tabsForOwner(actor.owner)) t.agentSelected = t.id === tabId
  rt.agentTabId = tabId
  rt.activeTabId = tabId
  layoutView(rt)
  broadcastState(actor.owner)
}

/** ¿Se bloqueó algo de ese esquema en la pestaña desde entonces? */
const blockedScheme = (tab: TabRuntime, scheme: string, before: number): boolean => (tab.blocked.last.get(scheme) ?? 0) > before

/** Espera al bloqueo que provoca un enlace externo: su evento puede llegar después de la respuesta al clic. */
function waitBlocked(tab: TabRuntime, scheme: string, before: number, timeoutMs: number): Promise<void> {
  if (blockedScheme(tab, scheme, before)) return Promise.resolve()
  return new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(timer)
      surfaceEvents.off('blocked', check)
      resolve()
    }
    const check = (t: TabRuntime): void => {
      if (t === tab && blockedScheme(tab, scheme, before)) finish()
    }
    // Tope por si la página anuló el enlace: entonces no hay nada que esperar.
    const timer = setTimeout(finish, timeoutMs)
    surfaceEvents.on('blocked', check)
  })
}

async function verifyAfterAction(
  actor: AgentActor,
  tabId: string,
  opts: { blockedBefore: number; external?: string }
): Promise<string | null> {
  const tab = tabById(tabId)
  if (!tab || tab.destroyed) return 'La pestaña ya no existe.'
  const { external, blockedBefore } = opts
  if (external) await waitBlocked(tab, external, blockedBefore, 1_000)
  const msg = await verifyNavigation(actor, tab)
  // Solo lo bloqueado en ESTA pestaña desde que empezó ESTA acción: ni lo anterior ni lo de otra pestaña.
  // Si activó un enlace externo, solo cuenta ese esquema: la página puede lanzar otro por su cuenta mientras se espera.
  const happened = external ? blockedScheme(tab, external, blockedBefore) : tab.blocked.count > blockedBefore
  const noticeText = happened ? externalText(external ?? tab.blocked.scheme) : null
  return noticeText ? (msg ? `${noticeText}\n${msg}` : noticeText) : msg
}

async function verifyNavigation(actor: AgentActor, tab: TabRuntime): Promise<string | null> {
  const parsed = parseNav(tab.wc.getURL())
  if (!parsed) return null
  const rt = ownerRuntime(actor.owner)
  if (parsed.isLocal) {
    const localTaskKey = `${rt.agentSessionId ?? ''}:${parsed.origin}`
    if (store.isLocalOriginApproved(parsed.origin) || rt.taskApprovedLocalOrigins.has(localTaskKey)) return null
    await navigateBypassing(tab, 'about:blank')
    return `Se bloqueó ${parsed.origin}: no es un origen local aprobado.`
  }
  const taskKey = `${rt.agentSessionId ?? ''}:${parsed.site}`
  const ok = store.isSiteAllowed(actor.product, parsed.site) || rt.taskApprovedSites.has(taskKey) || rt.userVisitedHosts.has(parsed.host)
  if (ok) return null
  if (tab.wc.navigationHistory.canGoBack()) tab.wc.navigationHistory.goBack()
  else await navigateBypassing(tab, 'about:blank')
  return `Se bloqueó ${parsed.site}: el usuario no lo ha permitido.`
}

async function confirmSensitive(actor: AgentActor, tabId: string, summary: string): Promise<boolean> {
  assertNotStopped(actor)
  const tab = requireOwnerMatch(actor, tabId)
  const url = tab.wc.isDestroyed() ? '' : tab.wc.getURL()
  const host = hostOf(url) ?? ''
  const decision = await requestApproval({
    owner: actor.owner,
    sessionId: actor.sessionId,
    kind: 'sensitive',
    url,
    host,
    site: host ? siteOf(host) : '',
    summary
  })
  assertNotStopped(actor)
  return decision === 'allow'
}

async function cdp(tabId: string): Promise<CdpSession> {
  const tab = tabById(tabId)
  if (!tab || tab.destroyed) throw new Error('La pestaña ya no existe')
  return cdpSessionFor(tab.wc, {
    onInputSent: () => markAgentInputWindow(tab.id),
    inputScale: () => inputScaleOf(tab.emulation),
    viewport: { current: () => tab.emulation, restore: () => applyViewport(tab, tab.viewMode, null, true) }
  })
}

function webContentsOf(tabId: string) {
  return tabById(tabId)?.wc ?? null
}

async function capture(tabId: string, maxLongSide: number): Promise<{ jpeg: Buffer; width: number; height: number }> {
  const tab = tabById(tabId)
  if (!tab || tab.destroyed) throw new Error('La pestaña ya no existe')
  // D0 corrección 1: NUNCA `webContents.capturePage` (cuelga si la vista no está visible). Siempre CDP.
  const session = await cdp(tabId)
  const metrics = await session.send<{
    contentSize: { width: number; height: number }
    cssContentSize?: { width: number; height: number }
  }>('Page.getLayoutMetrics')
  // `clip` va en píxeles CSS. `contentSize` (obsoleto) viene en píxeles de dispositivo: en una pantalla Retina (x2) medía el doble y la
  // captura salía con la página en una esquina y el resto en blanco. `cssContentSize` es el valor correcto; el otro solo es respaldo.
  const content = metrics.cssContentSize ?? metrics.contentSize
  const cw = Math.max(1, Math.round(content.width))
  const ch = Math.max(1, Math.round(content.height))
  const scale = Math.min(1, maxLongSide / Math.max(cw, ch))
  const res = await session.send<{ data: string }>('Page.captureScreenshot', {
    format: 'jpeg',
    quality: 80,
    clip: { x: 0, y: 0, width: cw, height: ch, scale }
  })
  return { jpeg: Buffer.from(res.data, 'base64'), width: Math.round(cw * scale), height: Math.round(ch * scale) }
}

function init(deps: { getMainWindow(): BrowserWindow | null; getMainConnection(): Promise<OpencodeConnection> }): void {
  getMainWindowFn = deps.getMainWindow
  getMainConnectionFn = deps.getMainConnection

  // Si el usuario cierra la ventana «Navegador» aparte con la X, el anfitrión «popout» ya no existe: sin esto el panel de la
  // ventana principal seguía en «Abierto en ventana aparte» y las aprobaciones creían tener un anfitrión visible (sin diálogo nativo).
  setPopoutClosedListener(() => {
    for (const rt of owners.values()) {
      rt.popoutAuto = false
      if (rt.hostKind !== 'popout') continue
      rt.hostKind = 'none'
      rt.hostWindow = null
      rt.visible = false
      layoutView(rt)
      broadcastState(rt.owner)
    }
  })

  initApprovals({
    hasVisibleHost: (owner) => {
      const rt = ownerRuntime(owner)
      const win = rt.hostWindow
      return rt.visible && rt.hostKind !== 'none' && !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()
    },
    showHost: (owner) => {
      // Una ventana propia garantiza que la tarjeta sea visible aunque la principal muestre otra carpeta o modo.
      const host = ensurePopoutWindow()
      const reveal = (): void => {
        if (!host.isDestroyed()) emitTo(host, 'browser:reveal', { owner, tabId: ownerRuntime(owner).activeTabId ?? '', reason: 'approval' })
      }
      if (host.webContents.isLoadingMainFrame()) host.webContents.once('did-finish-load', reveal)
      else reveal()
      pushOwnerToPopout(host, owner)
      if (host.isMinimized()) host.restore()
      host.show()
      host.focus()
    },
    broadcastApproval: (req) => sendEvent('browser:approval', req),
    broadcastApprovalDone: (id) => sendEvent('browser:approvalDone', { id })
  })

  initDownloads({
    ownerOf: (wc) => tabByWebContents(wc)?.owner ?? null,
    attributionFor: (owner) => {
      const rt = ownerRuntime(owner)
      const active = rt.activeTabId ? tabById(rt.activeTabId) : null
      const agent = rt.control === 'agent' && !(active && isUserActive(active))
      return { agent, sessionId: rt.agentSessionId }
    }
  })

  surfaceEvents.on('created', (tab: TabRuntime) => installNavigationGate(tab))
  // `window.open`/target=_blank: la pestaña nueva se abre vacía y su destino pasa por la MISMA puerta (F8-B68).
  surfaceEvents.on(
    'open-request',
    (tab: TabRuntime, url: string) =>
      void resolveNavigationApproval(tab, url).catch((err) => console.error('[embedded-browser] window.open:', err))
  )
  surfaceEvents.on('destroyed', (tab: TabRuntime) => navBypass.clearTab(tab.id))
  surfaceEvents.on('updated', (tab: TabRuntime) => broadcastState(tab.owner))
  surfaceEvents.on('crashed', (tab: TabRuntime) => broadcastState(tab.owner))
  surfaceEvents.on('blocked', (tab: TabRuntime, scheme: string | null, repeated: boolean) => {
    if (!repeated) setNotice(tab.owner, scheme)
  })
  surfaceEvents.on('destroyed', (tab: TabRuntime) => broadcastState(tab.owner))
  surfaceEvents.on('escape', (tab: TabRuntime, ev: { handled: boolean }) => {
    const rt = ownerRuntime(tab.owner)
    if (!rt.pick || rt.pick.tabId !== tab.id) return
    ev.handled = true
    endPicking(rt)
    broadcastState(tab.owner)
  })
  surfaceEvents.on('shortcut', (tab: TabRuntime, key: string) => sendEvent('browser:shortcut', { owner: tab.owner, key: key as never }))
}

async function mainConnection(): Promise<OpencodeConnection> {
  if (!getMainConnectionFn) throw new Error('embeddedBrowser no está inicializado')
  return getMainConnectionFn()
}

export const embeddedBrowser: EmbeddedBrowserApi = {
  init,
  mainConnection,
  startCall,
  listTabs: (owner) => tabsForOwner(owner).map(toBrowserTab),
  agentTabId: (owner) => ownerRuntime(owner).agentTabId,
  selectAgentTab,
  closeTabAsAgent,
  openTabAsAgent,
  navigateAsAgent,
  historyAsAgent,
  beginAgentAction,
  verifyAfterAction,
  confirmSensitive,
  cdp,
  webContentsOf,
  capture,
  agentEnabled
}

// ───────────────────────────── API de la UI (`browser-handlers.ts`, B.4) ─────────────────────────────

export function getOwnerState(owner: BrowserOwner) {
  return stateFor(owner)
}

export function attachView(owner: BrowserOwner, hostWindow: BrowserWindow, rect: BrowserRect, visible: boolean): void {
  const rt = ownerRuntime(owner)
  rt.hostWindow = hostWindow
  rt.hostKind = hostWindow === popoutWindow() ? 'popout' : 'panel'
  rt.rect = rect
  rt.visible = visible
  ensureActiveTab(owner)
  layoutView(rt)
}

export function detachView(owner: BrowserOwner): void {
  const rt = ownerRuntime(owner)
  endPicking(rt)
  rt.visible = false
  layoutView(rt)
}

export function newTab(owner: BrowserOwner, input?: string) {
  const rt = ownerRuntime(owner)
  try {
    const tab = createTab(owner, { openedBy: 'user' })
    rt.activeTabId = tab.id
    if (input) {
      const url = normalizeInput(input)
      if (refuseExternalTyped(owner, url)) {
        layoutView(rt)
        return stateFor(owner)
      }
      const host = hostOf(url)
      if (host) rt.userVisitedHosts.add(host)
      void navigateBypassing(tab, url).catch((err) => console.error('[embedded-browser] newTab:', err))
    }
    layoutView(rt)
  } catch (err) {
    console.error('[embedded-browser] newTab:', err)
  }
  return stateFor(owner)
}

export function closeTab(owner: BrowserOwner, tabId: string) {
  const tab = tabById(tabId)
  const rt = ownerRuntime(owner)
  if (tab && ownerKeyOf(tab.owner) === ownerKeyOf(owner)) {
    discardTab(rt, tab)
  }
  return stateFor(owner)
}

export function selectTab(owner: BrowserOwner, tabId: string) {
  const rt = ownerRuntime(owner)
  if (rt.pick && rt.pick.tabId !== tabId) endPicking(rt)
  if (tabById(tabId)) rt.activeTabId = tabId
  layoutView(rt)
  return stateFor(owner)
}

export async function navigate(owner: BrowserOwner, tabId: string, input: string) {
  const tab = tabById(tabId)
  if (tab) {
    const url = normalizeInput(input)
    if (refuseExternalTyped(owner, url)) return stateFor(owner)
    const rt = ownerRuntime(owner)
    const host = hostOf(url)
    if (host) rt.userVisitedHosts.add(host)
    await navigateBypassing(tab, url).catch((err) => console.error('[embedded-browser] navigate:', err))
  }
  return stateFor(owner)
}

export function history(owner: BrowserOwner, tabId: string, action: 'back' | 'forward' | 'reload' | 'stop'): void {
  const tab = tabById(tabId)
  if (!tab) return
  const nav = tab.wc.navigationHistory
  if (action === 'stop') {
    tab.wc.stop()
    return
  }
  allowHistoryTarget(tab, action)
  if (action === 'back' && nav.canGoBack()) nav.goBack()
  else if (action === 'forward' && nav.canGoForward()) nav.goForward()
  else if (action === 'reload') tab.wc.reload()
  const host = hostOf(tab.wc.getURL())
  if (host) ownerRuntime(owner).userVisitedHosts.add(host)
}

export function agentControl(owner: BrowserOwner, action: 'pause' | 'resume' | 'stop') {
  const rt = ownerRuntime(owner)
  if (action === 'pause' || action === 'stop') rt.control = 'paused'
  else rt.control = rt.agentSessionId ? 'agent' : 'idle'
  if (action === 'stop') {
    rt.agentSessionId = null
    rt.stops++
    cancelApprovals(owner)
  }
  broadcastState(owner)
  return stateFor(owner)
}

/** Termina (o cancela) la selección de elemento de un owner: suelta oyentes y diagnóstico y apaga el modo de inspección. */
function endPicking(rt: OwnerRuntime): void {
  const ps = rt.pick
  rt.pick = null
  rt.picking = false
  if (!ps) return
  ps.active = false
  for (const off of ps.cleanups) {
    try {
      off()
    } catch {
      /* ya soltado */
    }
  }
  ps.cleanups = []
  ps.collector?.dispose()
  ps.collector = null
  const tab = tabById(ps.tabId)
  if (tab && !tab.destroyed && !tab.wc.isDestroyed()) {
    void cdp(ps.tabId)
      .then((s) => s.send('Overlay.setInspectMode', { mode: 'none' }))
      .catch(() => undefined)
  }
}

function setPickNotice(owner: BrowserOwner, text: string): void {
  const rt = ownerRuntime(owner)
  rt.notice = { id: ++noticeSeq, text }
}

export async function setPicking(owner: BrowserOwner, tabId: string, on: boolean): Promise<void> {
  const tab = tabById(tabId)
  if (!tab) return
  const rt = ownerRuntime(owner)
  if (!on) {
    endPicking(rt)
    broadcastState(owner)
    return
  }
  // Solo el usuario elige, y no mientras el agente tiene la pestaña.
  if (ownerKeyOf(tab.owner) !== ownerKeyOf(owner) || rt.control === 'agent') {
    endPicking(rt)
    broadcastState(owner)
    return
  }
  endPicking(rt)
  const ps: PickSession = { tabId, active: true, busy: false, cleanups: [], collector: null }
  rt.pick = ps
  rt.picking = true
  try {
    const session = await cdp(tabId)
    await session.send('DOM.enable')
    await session.send('Overlay.enable')
    // Consola y red solo desde ahora (no se activan al crear la pestaña); si falla, se elige igual sin diagnóstico.
    ps.collector = await startDiagnostics(session).catch(() => null)
    if (rt.pick !== ps) {
      ps.collector?.dispose()
      ps.collector = null
      return
    }
    // Una navegación de primer nivel cancela la selección.
    const onNav = (details: { isMainFrame: boolean; isSameDocument: boolean }): void => {
      if (details.isMainFrame && !details.isSameDocument && rt.pick === ps) {
        endPicking(rt)
        broadcastState(owner)
      }
    }
    tab.wc.on('did-start-navigation', onNav)
    ps.cleanups.push(() => tab.wc.removeListener('did-start-navigation', onNav))
    ps.cleanups.push(
      session.on('Overlay.inspectNodeRequested', (params) => {
        if (!ps.active || ps.busy) return
        ps.busy = true
        void handleInspectNodeRequested(owner, tab, session, params, ps)
          .catch((err) => console.error('[embedded-browser] elemento elegido:', err))
          .finally(() => {
            if (rt.pick === ps) {
              endPicking(rt)
              broadcastState(owner)
            }
          })
      })
    )
    await session.send('Overlay.setInspectMode', {
      mode: 'searchForNode',
      highlightConfig: { contentColor: { r: 76, g: 128, b: 230, a: 0.25 }, showInfo: true }
    })
  } catch (err) {
    console.error('[embedded-browser] Seleccionar elemento:', err)
    if (rt.pick === ps) endPicking(rt)
  }
  broadcastState(owner)
}

async function handleInspectNodeRequested(
  owner: BrowserOwner,
  tab: TabRuntime,
  session: CdpSession,
  params: unknown,
  ps: PickSession
): Promise<void> {
  const backendNodeId = (params as { backendNodeId?: number }).backendNodeId
  if (typeof backendNodeId !== 'number') return
  const worldId = await session.isolatedContext()
  const resolved = await session.send<{ object: { objectId: string } }>('DOM.resolveNode', {
    backendNodeId,
    executionContextId: worldId
  })
  let raw: PickRaw | undefined
  try {
    const result = await session.send<{ result?: { value?: PickRaw }; exceptionDetails?: unknown }>('Runtime.callFunctionOn', {
      objectId: resolved.object.objectId,
      functionDeclaration: pickInPageSource(),
      arguments: [{ value: pickLimitsForPage() }],
      returnByValue: true
    })
    if (result.exceptionDetails) throw new Error('La recogida del elemento falló en la página')
    raw = result.result?.value
  } finally {
    await session.send('Runtime.releaseObject', { objectId: resolved.object.objectId }).catch(() => undefined)
  }
  if (!raw || typeof raw !== 'object') throw new Error('La página no devolvió el elemento')
  if (raw.flags?.inIframe) {
    setPickNotice(owner, t('merr.browser.pickIframe'))
    return
  }
  const url = tab.wc.isDestroyed() ? '' : tab.wc.getURL()
  let element = buildPickedElement(raw, { url, title: tab.title, diagnostics: ps.collector?.snapshot() })
  // Se apaga el resaltado ANTES de capturar (si no, la tinta azul sale en la imagen).
  await session.send('Overlay.setInspectMode', { mode: 'none' }).catch(() => undefined)
  await session.send('Overlay.hideHighlight').catch(() => undefined)
  if (!element.flags.sensitive) {
    const plan = planElementClip(raw.rect, { x: Number(raw.scrollX), y: Number(raw.scrollY) })
    if (plan) {
      await sleep(80)
      const image = await captureElementImage(async (quality, p) => {
        const res = await session.send<{ data: string }>('Page.captureScreenshot', { format: 'jpeg', quality, clip: p.clip })
        return res.data
      }, plan)
      if (image) element = capPicked({ ...element, image })
    }
  }
  try {
    PICKED_ELEMENT_SCHEMA(element)
  } catch (err) {
    console.error('[embedded-browser] el elemento elegido no cumple el contrato:', err)
    return
  }
  sendEvent('browser:picked', { owner, tabId: tab.id, element })
}

export async function captureForUi(_owner: BrowserOwner, tabId: string): Promise<BrowserCapture> {
  const tab = tabById(tabId)
  if (!tab) throw new Error('La pestaña ya no existe')
  const { jpeg, width, height } = await capture(tabId, 1600)
  return {
    url: tab.wc.isDestroyed() ? '' : tab.wc.getURL(),
    title: tab.title,
    dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}`,
    width,
    height
  }
}

export function toChat(payload: BrowserToChat): void {
  const mw = getMainWindowFn?.()
  if (mw && !mw.isDestroyed()) emitTo(mw, 'browser:toChat', payload)
}

export function respond(id: string, decision: BrowserDecision): void {
  respondApproval(id, decision)
}

export async function popOut(owner: BrowserOwner, on: boolean) {
  const rt = ownerRuntime(owner)
  // Pedido a mano por el usuario: no es un popout del agente, así que no vuelve solo al panel.
  rt.popoutAuto = false
  if (on) {
    const win = ensurePopoutWindow()
    pushOwnerToPopout(win, owner)
    win.show()
  } else {
    closePopout()
    if (rt.hostKind === 'popout') rt.hostKind = 'none'
  }
  return stateFor(owner)
}

export function openExternalTab(_owner: BrowserOwner, tabId: string): void {
  const tab = tabById(tabId)
  if (!tab) return
  const url = tab.wc.isDestroyed() ? '' : tab.wc.getURL()
  if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
}

/** «Escritorio / Móvil» (F8-B46): global y persistente; se aplica a todas las pestañas vivas y recarga las que cambian de user agent. */
export function setViewMode(mode: BrowserViewMode): void {
  const next: BrowserViewMode = mode === 'mobile' ? 'mobile' : 'desktop'
  if (store.getPrefs().viewMode === next) return
  store.setViewModePref(next)
  for (const tab of allTabs()) {
    if (tab.destroyed) continue
    applyViewport(tab, next, null, true)
    const url = tab.wc.isDestroyed() ? '' : tab.wc.getURL()
    if (/^https?:\/\//i.test(url)) tab.wc.reload()
  }
  for (const rt of owners.values()) broadcastState(rt.owner)
  broadcastSites()
}

export async function devServersFor(directory: string): Promise<DevServerCandidate[]> {
  return findDevServers(directory)
}

// ───────────────────────────── Ajustes → Navegador (B.10) ─────────────────────────────

export function sitesState(): BrowserSitesState {
  const policy = loadManagedPolicy()
  return {
    prefs: store.getPrefs(),
    sites: { code: store.sitesFor('code'), tasks: store.sitesFor('tasks') },
    denied: { code: store.deniedFor('code'), tasks: store.deniedFor('tasks') },
    localOrigins: store.localOrigins(),
    policyDisabled: policy?.disableBrowser === true
  }
}

function broadcastSites(): BrowserSitesState {
  const s = sitesState()
  sendEvent('browser:sites', s)
  return s
}

export function setSitesPrefs(patch: { agentEnabled?: { code?: boolean; tasks?: boolean } }): BrowserSitesState {
  store.setPrefs(patch)
  return broadcastSites()
}

export function removeSiteFor(product: BrowserProduct, site: string): BrowserSitesState {
  store.removeSite(product, site)
  return broadcastSites()
}

export function undenySiteFor(product: BrowserProduct, site: string): BrowserSitesState {
  store.undenySite(product, site)
  return broadcastSites()
}

export function removeLocalOriginFor(origin: string): BrowserSitesState {
  store.removeLocalOrigin(origin)
  return broadcastSites()
}

/** `before-quit` (D0 corrección 5): cierra la ventana aparte y limpia vista+debugger de cada pestaña. */
export function shutdown(): void {
  for (const rt of owners.values()) detachShownView(rt)
  for (const tab of allTabs()) destroyTab(tab)
  closePopout()
}

export function clearProductData(product: BrowserProduct): BrowserSitesState {
  store.clearProductData(product)
  const ses = sessionFor(product)
  void ses.clearStorageData().catch((err) => console.error('[embedded-browser] clearStorageData:', err))
  return broadcastSites()
}
