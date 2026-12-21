import { EventEmitter } from 'node:events'
import { type BrowserWindow, type WebContents } from 'electron'
import { DEFAULT_EXTRAS_PREFS } from '@shared/ipc-extras'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Electron y las ventanas se sustituyen: aquí solo importa si se ABRE algo o no.
const created: unknown[] = []
vi.mock('electron', () => {
  class FakeWindow {
    static getAllWindows = () => []
    webContents = {
      send: vi.fn(),
      isLoading: () => false,
      once: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      isDevToolsOpened: () => false
    }
    constructor() {
      created.push(this)
    }
    setAlwaysOnTop = vi.fn()
    setVisibleOnAllWorkspaces = vi.fn()
    on = vi.fn()
    setBounds = vi.fn()
    isDestroyed = () => false
    isVisible = () => false
    isFocused = () => false
    hide = vi.fn()
    destroy = vi.fn()
  }
  return {
    BrowserWindow: FakeWindow,
    globalShortcut: { isRegistered: vi.fn(() => false), register: vi.fn(() => true), unregister: vi.fn() },
    screen: {
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 800 } })
    },
    app: { quit: vi.fn(), on: vi.fn(), isPackaged: false, getPath: () => '/tmp' }
  }
})
vi.mock('../ipc/guard', () => ({ registerWindowRole: vi.fn() }))
vi.mock('../e2e-headless', () => ({ E2E_HEADLESS: false, presentWindow: vi.fn() }))

const showMainWindow = vi.fn(() => ({
  win: { isDestroyed: (): boolean => false, webContents: { isLoading: (): boolean => false, send: vi.fn(), once: vi.fn() } },
  fresh: false
}))
vi.mock('./windows', () => ({
  extrasWindows: new Set(),
  loadRendererPage: vi.fn(async () => undefined),
  loadLocalizedPage: vi.fn(async () => undefined),
  isLangStale: () => false,
  preloadPath: () => '/preload.js',
  showMainWindow: (...a: unknown[]) => (showMainWindow as (...x: unknown[]) => unknown)(...a)
}))

beforeEach(() => {
  created.length = 0
  showMainWindow.mockClear()
})

describe('Quick Entry sin puerta de cuenta', () => {
  it('el atajo (toggle) abre Quick Entry', async () => {
    const qe = await import('./quick-entry')
    qe.toggleQuickEntry()
    expect(created).toHaveLength(1)
    qe.destroyQuickEntry()
  })

  it('showQuickEntry abre la ventana', async () => {
    const qe = await import('./quick-entry')
    qe.showQuickEntry()
    expect(created).toHaveLength(1)
    qe.destroyQuickEntry()
  })

  it('encola incluso con ventana lista y la despierta sin enviar el payload por el evento', async () => {
    const qe = await import('./quick-entry')
    const send = vi.fn()
    showMainWindow.mockReturnValueOnce({
      win: { isDestroyed: () => false, webContents: { isLoading: () => false, send, once: vi.fn() } },
      fresh: false
    })
    qe.deliverQuickPrompt({ createMainWindow: vi.fn(), getMainWindow: () => null }, { text: ' hola ' })
    expect(showMainWindow).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith('extras:quick-prompt', null)
    expect(qe.takePendingPrompt()).toEqual({ text: 'hola' })
    expect(qe.takePendingPrompt()).toBeNull()
  })

  it('mantiene la misma cola mientras carga y después de estar lista', async () => {
    const qe = await import('./quick-entry')
    const send = vi.fn()
    const once = vi.fn<(event: string, wake: () => void) => void>()
    let loading = true
    const win = { isDestroyed: () => false, webContents: { isLoading: () => loading, send, once } }
    showMainWindow
      .mockReturnValueOnce({ win, fresh: true })
      .mockReturnValueOnce({ win, fresh: false })
      .mockReturnValueOnce({ win, fresh: false })
    const deps = { createMainWindow: vi.fn(), getMainWindow: () => null }
    qe.deliverQuickPrompt(deps, { text: 'uno' })
    qe.deliverQuickPrompt(deps, { text: 'dos' })
    expect(once).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
    loading = false
    once.mock.calls[0][1]()
    qe.deliverQuickPrompt(deps, { text: 'tres' })
    expect(send.mock.calls).toEqual([
      ['extras:quick-prompt', null],
      ['extras:quick-prompt', null]
    ])
    expect([qe.takePendingPrompt(), qe.takePendingPrompt(), qe.takePendingPrompt(), qe.takePendingPrompt()]).toEqual([
      { text: 'uno' },
      { text: 'dos' },
      { text: 'tres' },
      null
    ])
  })

  it('un prompt vacío no se entrega', async () => {
    const qe = await import('./quick-entry')
    qe.deliverQuickPrompt({ createMainWindow: vi.fn(), getMainWindow: () => null }, { text: '   ' })
    expect(showMainWindow).not.toHaveBeenCalled()
  })
})

describe('bandeja sin puerta de cuenta', () => {
  it('«Nueva conversación», «Quick Entry», «Ajustes», «Abrir» y «Salir» actúan siempre', async () => {
    vi.resetModules()
    const actions: Record<string, () => void> = {}
    vi.doMock('./tray', () => ({
      createTray: (a: Record<string, () => void>) => Object.assign(actions, a),
      destroyTray: vi.fn(),
      updateTrayShortcut: vi.fn(),
      setTrayRemoteActive: vi.fn()
    }))
    const toggle = vi.fn()
    const register = vi.fn(() => null)
    const unregister = vi.fn()
    vi.doMock('./quick-entry', () => ({
      destroyQuickEntry: vi.fn(),
      registerQuickEntryShortcut: register,
      unregisterQuickEntryShortcut: unregister,
      toggleQuickEntry: toggle,
      warmQuickEntry: vi.fn()
    }))
    vi.doMock('./prefs', () => ({
      extrasPrefs: { get: () => DEFAULT_EXTRAS_PREFS, onChange: vi.fn() }
    }))
    vi.doMock('./artifact-window', () => ({ openArtifact: vi.fn(), ARTIFACT_CSP: '' }))
    vi.doMock('./mcp-config', () => ({ appOpencodeConfigEnv: vi.fn(), appOpencodeConfigPath: vi.fn(), ensureAppOpencodeConfig: vi.fn() }))
    const send = vi.fn()
    showMainWindow.mockReturnValue({
      win: { isDestroyed: () => false, webContents: { isLoading: () => false, send, once: vi.fn() } },
      fresh: false
    })
    const { initExtras, suspendExtrasShortcuts } = await import('./index')
    const owner = new EventEmitter() as WebContents
    const win = { isDestroyed: () => false, webContents: { isLoadingMainFrame: () => false, send } } as unknown as BrowserWindow
    const deps = { createMainWindow: vi.fn(), getMainWindow: () => win }
    initExtras(deps)
    expect(actions).not.toHaveProperty('onOpenLive')
    expect(register).toHaveBeenCalledExactlyOnceWith(DEFAULT_EXTRAS_PREFS.quickEntryShortcut)
    suspendExtrasShortcuts(deps, true, owner)
    expect(unregister).toHaveBeenCalledOnce()
    owner.emit('destroyed')
    expect(register).toHaveBeenCalledTimes(2)
    expect(owner.listenerCount('did-start-loading')).toBe(0)

    actions.onQuickEntry()
    expect(toggle).toHaveBeenCalledTimes(1)
    actions.onNewConversation()
    expect(send).toHaveBeenCalledWith('extras:new-conversation')
    actions.onOpenSettings()
    expect(send).toHaveBeenCalledWith('extras:open-settings')
    actions.onOpenApp()
    expect(showMainWindow).toHaveBeenCalledTimes(3)
    expect(typeof actions.onQuit).toBe('function')
    vi.doUnmock('./tray')
    vi.doUnmock('./quick-entry')
    vi.doUnmock('./prefs')
  })
})
