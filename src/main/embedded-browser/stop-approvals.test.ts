/**
 * Detener el navegador con una petición del agente esperando (F8-B605). Se usan de verdad el servidor MCP, las herramientas, el servicio y
 * la cola de aprobaciones; son dobles las pestañas, el CDP, el almacén y los avisos del sistema. Nada sale del equipo.
 */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserApprovalRequest, BrowserOwner } from '@shared/ipc-browser'

const h = vi.hoisted(() => ({
  tabs: new Map<string, Record<string, unknown>>(),
  sent: [] as [string, unknown][],
  loads: [] as string[],
  cdp: [] as [string, unknown][],
  dialog: null as null | { type: string; message: string; sensitive: boolean },
  notes: [] as { closed: number; click?: () => void }[],
  native: [] as { signal: AbortSignal; answer: (i: number) => void }[],
  store: {
    getPrefs: () => ({ viewMode: 'desktop', agentEnabled: { code: true, tasks: true } }),
    isSiteAllowed: vi.fn(() => false),
    isSiteDenied: vi.fn(() => false),
    isLocalOriginApproved: vi.fn(() => false),
    addSite: vi.fn(),
    denySite: vi.fn(),
    approveLocalOrigin: vi.fn()
  }
}))
vi.mock('electron', () => ({
  BrowserWindow: class {},
  shell: {},
  Notification: class {
    static isSupported = (): boolean => true
    me = { closed: 0, click: undefined as undefined | (() => void) }
    on(_e: string, fn: () => void): void {
      this.me.click = fn
    }
    show(): void {
      h.notes.push(this.me)
    }
    close(): void {
      this.me.closed++
    }
  }
}))
vi.mock('../ipc/event-bus', () => ({ emitTo: (_w: unknown, channel: string, payload: unknown) => h.sent.push([channel, payload]) }))
vi.mock('../ipc/schemas', () => ({ PICKED_ELEMENT_SCHEMA: {} }))
vi.mock('../tasks/policy', () => ({ loadManagedPolicy: () => null }))
vi.mock('../util/native-dialog', () => ({
  askButtons: ({ signal }: { signal: AbortSignal }) => new Promise<number>((answer) => h.native.push({ signal, answer }))
}))
vi.mock('./downloads', () => ({ initDownloads: () => undefined }))
vi.mock('./store', () => h.store)
vi.mock('./popout', () => ({
  popoutWindow: () => null,
  ensurePopoutWindow: () => null,
  pushOwnerToPopout: () => undefined,
  closePopout: () => undefined,
  setPopoutClosedListener: () => undefined,
  showPopoutInactive: () => null,
  isAutoPopoutFromPanel: () => false,
  planAutoPopoutReturn: () => ({ reclaim: [], close: false })
}))
vi.mock('./session', () => ({ isLoopbackOrPrivateHost: (host: string) => host === '127.0.0.1', sessionFor: () => null }))
vi.mock('./cdp', () => ({
  cdpSessionFor: () => ({
    send: async (method: string, params?: unknown) => {
      h.cdp.push([method, params])
      if (method === 'Page.handleJavaScriptDialog') h.dialog = null
      return {}
    },
    on: () => () => undefined,
    dialog: () => h.dialog,
    markSensitive: () => undefined
  })
}))
vi.mock('./surface', async () => {
  const { EventEmitter } = await import('node:events')
  const key = (o: BrowserOwner): string => (o.kind === 'code' ? o.directory : o.folder)
  return {
    surfaceEvents: new EventEmitter(),
    allTabs: () => [...h.tabs.values()],
    tabById: (id: string) => h.tabs.get(id),
    tabsForOwner: (o: BrowserOwner) => [...h.tabs.values()].filter((t) => key(t.owner as BrowserOwner) === key(o)),
    tabByWebContents: () => undefined,
    isUserActive: () => false,
    markAgentInputWindow: () => undefined,
    applyViewport: () => undefined,
    TabLimitError: class extends Error {},
    loadDirect: async (tab: { url: string }, url: string) => {
      h.loads.push(url)
      tab.url = url
    }
  }
})

import { agentControl, embeddedBrowser, getOwnerState, respond } from './service'
import { surfaceEvents } from './surface'
import { EmbeddedBrowserMcpServer } from './mcp-server'

const OWNERS = { code: { kind: 'code', directory: '/a' }, tasks: { kind: 'tasks', folder: '/b' } } as const
type Product = keyof typeof OWNERS
const other = (p: Product): Product => (p === 'code' ? 'tasks' : 'code')
const cards = (p: Product): BrowserApprovalRequest[] => getOwnerState(OWNERS[p]).approvals
const settle = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Cambia en cada prueba: así ninguna hereda los permisos «en esta tarea» de otra. */
let n = 0
let sidecar: Server
let server: EmbeddedBrowserMcpServer
const endpoints = {} as Record<Product, { url: string; headers: Record<string, string> }>
beforeAll(async () => {
  sidecar = createServer((_req, res) => res.end(JSON.stringify({ directory: '/a' })))
  await new Promise<void>((r) => sidecar.listen(0, '127.0.0.1', r))
  embeddedBrowser.init({
    getMainWindow: () => ({ isDestroyed: () => false, isVisible: () => true, isMinimized: () => false }) as never,
    getMainConnection: async () => ({ baseUrl: `http://127.0.0.1:${(sidecar.address() as AddressInfo).port}`, authorization: 'x' }) as never
  })
  server = new EmbeddedBrowserMcpServer()
  server.setApi(embeddedBrowser)
  endpoints.code = (await server.configFor({ product: 'code', folder: null, sandboxed: false })) as never
  endpoints.tasks = (await server.configFor({ product: 'tasks', folder: '/b', sandboxed: true })) as never
})
afterAll(() => void sidecar.close())

/** Lo que hace el agente: una llamada MCP de su sesión. */
async function agent(p: Product, name: string, args: object = {}, session = `s-${p}-${n}`): Promise<{ error: boolean; text: string }> {
  const r = await fetch(endpoints[p].url, {
    method: 'POST',
    headers: { ...endpoints[p].headers, 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: { ...args, lazunox_session: session } }
    })
  })
  const { result } = (await r.json()) as { result: { isError?: boolean; content: { text: string }[] } }
  return { error: result.isError === true, text: result.content[0].text }
}
const SITE = 'https://tienda.example.test/'
const ACTIONS = {
  confirmación: {
    start: (p: Product) => (
      (h.dialog = { type: 'confirm', message: '¿Pagar 50 €?', sensitive: true }),
      agent(p, 'handle_dialog', { action: 'accept' })
    ),
    yes: 'allow',
    done: () => h.cdp.filter(([m]) => m === 'Page.handleJavaScriptDialog').length
  },
  navegación: { start: (p: Product) => agent(p, 'navigate_page', { url: SITE }), yes: 'task', done: () => h.loads.length }
} as const
const cases = (['code', 'tasks'] as const).flatMap((p) => (['confirmación', 'navegación'] as const).map((a) => [a, p] as const))
const card = async (p: Product): Promise<BrowserApprovalRequest> => {
  await vi.waitFor(() => expect(cards(p)).toHaveLength(1))
  return cards(p)[0]
}

beforeEach(() => {
  for (const p of ['code', 'tasks'] as const) {
    agentControl(OWNERS[p], 'stop')
    agentControl(OWNERS[p], 'resume')
    cards(p).forEach((c) => respond(c.id, 'deny'))
  }
  h.tabs.clear()
  for (const p of ['code', 'tasks'] as const) {
    const id = `${p}-${++n}`
    const wc = {
      isDestroyed: () => false,
      isLoading: () => false,
      getURL: () => tab.url,
      on: (event: string, fn: unknown) => ((tab.handlers as Record<string, unknown>)[event] = fn),
      navigationHistory: { canGoBack: () => false, canGoForward: () => false }
    }
    const tab = {
      id,
      owner: OWNERS[p],
      url: 'about:blank',
      title: '',
      wc,
      openedBy: 'agent',
      agentSelected: true,
      blocked: { count: 0, last: new Map() },
      handlers: {}
    }
    h.tabs.set(id, tab)
    embeddedBrowser.selectAgentTab({ sessionId: `s-${p}`, product: p, owner: OWNERS[p], sandboxed: true }, id)
  }
  h.dialog = null
  for (const list of [h.sent, h.loads, h.cdp, h.notes, h.native]) list.length = 0
  vi.clearAllMocks()
})

describe('detener con una petición del agente esperando', () => {
  it.each(cases)('%s en %s: retira la tarjeta y los avisos, y la llamada termina sin actuar', async (action, p) => {
    const running = ACTIONS[action].start(p)
    const { id } = await card(p)
    const state = agentControl(OWNERS[p], 'stop')
    expect(state).toMatchObject({ control: 'paused', approvals: [] })
    expect(await running).toEqual({ error: true, text: expect.stringContaining('detuvo el navegador') })
    expect(h.sent.filter(([c]) => c === 'browser:approvalDone')).toEqual([['browser:approvalDone', { id }]])
    expect(h.native.map((x) => x.signal.aborted)).toEqual([true])
    expect(h.notes.map((x) => x.closed)).toEqual([1])
    expect(ACTIONS[action].done()).toBe(0)
  })

  it.each(cases)('%s en %s: tras reanudar, las respuestas tardías no hacen nada y el agente puede volver a pedirlo', async (action, p) => {
    const first = ACTIONS[action].start(p)
    const old = await card(p)
    agentControl(OWNERS[p], 'stop')
    agentControl(OWNERS[p], 'resume')
    h.sent.length = 0
    respond(old.id, action === 'navegación' ? 'always' : 'allow')
    h.native[0].answer(1)
    h.notes[0].click?.()
    expect((await first).error).toBe(true)
    await settle(200)
    expect(ACTIONS[action].done()).toBe(0)
    expect(h.sent.filter(([c]) => c === 'browser:approval')).toEqual([])
    // Detener no es una decisión sobre el sitio.
    for (const saved of [h.store.addSite, h.store.denySite, h.store.approveLocalOrigin]) expect(saved).not.toHaveBeenCalled()

    const again = ACTIONS[action].start(p)
    const fresh = await card(p)
    expect(fresh.id).not.toBe(old.id)
    respond(fresh.id, ACTIONS[action].yes)
    expect((await again).error).toBe(false)
    expect(ACTIONS[action].done()).toBe(1)
  })

  it.each(cases)('%s en %s: el otro contexto conserva su tarjeta y su acción', async (action, p) => {
    const mine = agent(p, 'navigate_page', { url: SITE })
    await card(p)
    const theirs = ACTIONS[action].start(other(p))
    const kept = await card(other(p))
    agentControl(OWNERS[p], 'stop')
    expect((await mine).error).toBe(true)
    expect(cards(other(p))).toEqual([kept])
    respond(kept.id, ACTIONS[action].yes)
    expect((await theirs).error).toBe(false)
    expect(ACTIONS[action].done()).toBe(1)
  })

  it.each(['code', 'tasks'] as const)('%s: detener y reanudar justo después de «Permitir» tampoco deja seguir la acción', async (p) => {
    const running = ACTIONS.confirmación.start(p)
    const { id } = await card(p)
    // El ritmo entre acciones deja un hueco entre la respuesta y el clic.
    await agent(p, 'navigate_page', { url: 'nada' })
    respond(id, 'allow')
    await settle()
    agentControl(OWNERS[p], 'stop')
    agentControl(OWNERS[p], 'resume')
    expect((await running).error).toBe(true)
    expect(ACTIONS.confirmación.done()).toBe(0)
  })

  it.each(['code', 'tasks'] as const)('%s: si se detiene y reanuda antes de que nazca la tarjeta, no llega a salir', async (p) => {
    await agent(p, 'navigate_page', { url: 'nada' })
    const running = agent(p, 'navigate_page', { url: SITE })
    await settle(40)
    expect(cards(p)).toEqual([])
    agentControl(OWNERS[p], 'stop')
    agentControl(OWNERS[p], 'resume')
    expect((await running).error).toBe(true)
    expect(h.sent.filter(([c]) => c === 'browser:approval')).toEqual([])
    expect(h.loads).toEqual([])
  })

  it('una navegación que lanzó la página del agente tampoco sigue', async () => {
    const tab = h.tabs.get([...h.tabs.keys()][0])!
    surfaceEvents.emit('created', tab)
    await agent('code', 'get_page_text')
    const prevent = vi.fn()
    ;(tab.handlers as Record<string, (d: object) => void>)['will-frame-navigate']({ url: SITE, isMainFrame: true, preventDefault: prevent })
    const { id } = await card('code')
    expect(prevent).toHaveBeenCalled()
    agentControl(OWNERS.code, 'stop')
    expect(cards('code')).toEqual([])
    agentControl(OWNERS.code, 'resume')
    respond(id, 'task')
    await settle(20)
    expect(h.loads).toEqual([])
    expect(h.store.denySite).not.toHaveBeenCalled()
  })

  it.each(cases)('%s en %s: pausar no cancela; al reanudar, «Permitir» sigue valiendo', async (action, p) => {
    const running = ACTIONS[action].start(p)
    const { id } = await card(p)
    expect(agentControl(OWNERS[p], 'pause').approvals.map((c) => c.id)).toEqual([id])
    agentControl(OWNERS[p], 'resume')
    respond(id, ACTIONS[action].yes)
    expect((await running).error).toBe(false)
    expect(ACTIONS[action].done()).toBe(1)
  })

  it('«No» de la persona sigue guardando la decisión sobre el sitio', async () => {
    const running = agent('tasks', 'navigate_page', { url: SITE })
    respond((await card('tasks')).id, 'deny')
    expect(await running).toEqual({ error: true, text: expect.stringContaining('no permitió abrir') })
    expect(h.store.denySite).toHaveBeenCalledWith('tasks', 'example.test')
  })
})
