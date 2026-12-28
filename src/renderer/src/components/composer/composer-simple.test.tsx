// @vitest-environment jsdom
/** Compositor simple (F8-B515) en los tres modos, con los componentes reales: qué se ve en la fila y qué hay en el «+». */
import '../../../../test/jsdom-first'
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Provider } from '@opencode-ai/sdk/v2/client'
import { DEFAULT_SETTINGS } from '@shared/types'
import { click, mount, pressKey, typeInto, type Mounted } from '../../../../test/dom-render'

vi.mock('../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

import { useLang } from '../../lib/i18n'
import { handleKeydown } from '../../keybindings/dispatch'
import { useProviders } from '../../stores/providers'
import { useServer } from '../../stores/server'
import { useSessions } from '../../stores/sessions'
import { useSettings } from '../../stores/settings'
import { useUi } from '../../stores/ui'
import { useExtrasPrefs } from '../../features/settings/preferences'
import { useChat } from '../../features/chat/store'
import { ChatView } from '../../features/chat/ChatView'
import { ChatComposer } from '../../features/chat/ChatComposer'
import { Composer } from '../../features/code/impl/Composer'
import { useCode } from '../../features/code/impl/store'
import { TasksComposer } from '../../features/tasks/impl/TasksComposer'
import { useTasks } from '../../features/tasks/impl/store'

Element.prototype.scrollIntoView = () => undefined
const MODEL = { providerID: 'p', modelID: 'm' }
const NAME = 'Modelo con un nombre real bastante largo 2026'
const SID = 'ses_1'
let m: Mounted
let n = 0

function provider(variants: Record<string, object> = { medium: {} }): void {
  const model = {
    id: 'm',
    providerID: 'p',
    name: NAME,
    status: 'active',
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 100_000, output: 8000 },
    variants,
    capabilities: { reasoning: Object.keys(variants).length > 0 }
  }
  useProviders.setState({
    providers: [{ id: 'p', name: 'Proveedor', models: { m: model } }] as unknown as Provider[],
    loaded: true,
    loading: false,
    client: null
  })
}
const reply = (input: number): unknown[] => [
  {
    info: {
      id: 'msg_1',
      sessionID: SID,
      role: 'assistant',
      ...MODEL,
      cost: 0,
      time: { created: 1, completed: 2 },
      tokens: { input, output: 10, reasoning: 0, cache: { read: 0, write: 0 } }
    },
    parts: []
  }
]
/** Conversación abierta en Code. `used`: tokens de la última respuesta (ventana de 100 000). */
function codeSession(run: 'busy' | 'idle', used = 0): void {
  useCode.setState({
    activeSessionID: SID,
    sessions: { [SID]: { id: SID, directory: '/repo/app' } },
    messages: { [SID]: used ? reply(used) : [] },
    runState: { [SID]: run }
  } as never)
}

beforeEach(() => {
  n++
  Object.assign(window, {
    api: {
      platform: 'darwin',
      invoke: vi.fn(() => Promise.resolve({ ok: true, data: undefined })),
      on: vi.fn(() => () => undefined),
      extras: { invoke: vi.fn(() => Promise.resolve(undefined)), on: vi.fn(() => () => undefined) },
      code: { git: { currentBranch: vi.fn(() => Promise.resolve('main')) } }
    }
  })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
  localStorage.clear()
  useLang.setState({ lang: 'es' })
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS, defaultModel: MODEL } })
  useServer.setState({ status: { state: 'ready' }, client: null } as never)
  provider()
  useExtrasPrefs.setState((s) => ({ prefs: { ...s.prefs, modelsByMode: {}, planExecModels: {} } }))
  useCode.setState({
    model: MODEL,
    variant: 'medium',
    agent: 'build',
    permissionMode: 'manual',
    activeSessionID: null,
    sessions: {},
    messages: {},
    runState: {},
    roleModels: {},
    directory: '/repo/app',
    openDirectories: ['/repo/app']
  } as never)
  useTasks.setState({ taskModel: MODEL, taskVariant: 'medium', activeTaskId: null, folder: null, draft: '', sending: false })
  useSessions.setState({ messages: {}, status: {} })
  useChat.setState({ activeSessionId: null, variants: {}, lastVariant: 'medium' })
})
afterEach(() => {
  m.unmount()
  delete (window as unknown as { api?: unknown }).api
  vi.unstubAllGlobals()
})

const field = (): HTMLTextAreaElement => m.q<HTMLTextAreaElement>('textarea[data-kb-composer]')!
const bar = (): HTMLElement => m.q('[data-composer-row]')!
const inBar = (name: string): HTMLButtonElement | undefined =>
  Array.from(bar().querySelectorAll('button')).find((b) => b.getAttribute('aria-label')?.startsWith(name))
const openPlus = (): string[] => {
  click(m.q('[data-composer-plus]'))
  return m.qa('[data-testid="composer-menu"] [data-action]').map((r) => r.dataset.action!)
}
const row = (id: string): HTMLButtonElement => m.q<HTMLButtonElement>(`[data-action="${id}"]`)!

const MODES = [
  ['Chat', () => createElement(ChatView), 'chat-permission-chip', 'Aprobar por mí'],
  ['Code', () => createElement(Composer, { busy: false }), 'permission-chip', 'Solicitar aprobación'],
  ['Overdrive', () => createElement(TasksComposer, { onSend: vi.fn(), busy: false }), 'auto-mode-chip', 'Solicitar aprobación'],
  [
    'Overdrive (inicio)',
    () => createElement(TasksComposer, { hero: true, onSend: vi.fn(), busy: false }),
    'auto-mode-chip',
    'Solicitar aprobación'
  ]
] as const

describe.each(MODES)('%s', (_mode, el, permission, access) => {
  it('una caja: texto arriba y debajo una sola fila con «+», permiso vigente, modelo, esfuerzo, voz y enviar, en ese orden', () => {
    m = mount(el())
    expect(m.qa('[data-composer-box]')).toHaveLength(1)
    expect(field().rows).toBe(1)
    expect(field().nextElementSibling).toBe(bar())
    const names = Array.from(bar().querySelectorAll('button')).map((b) => b.getAttribute('aria-label') ?? b.textContent)
    expect(names).toHaveLength(6)
    expect(names[0]).toBe('Más opciones')
    expect(names[1]).toBe(`Modo de permisos: ${access}`)
    expect(m.q(`[data-testid="${permission}"]`)).not.toBeNull()
    expect(bar().querySelector('[data-model-picker]')!.textContent).toBe(NAME)
    expect(bar().querySelector<HTMLElement>('[data-model-picker]')!.title).toContain(NAME)
    expect(bar().querySelector('[data-testid="effort-picker"]')!.textContent).toBe('Medio')
    expect(names[5]).toMatch(/^Enviar/)
    for (const b of bar().querySelectorAll('button')) expect(b.getAttribute('aria-label') || b.textContent).toBeTruthy()
  })

  it('el permiso se cambia desde la propia fila', () => {
    m = mount(el())
    click(m.q(`button[data-testid="${permission}"]`) ?? m.q(`[data-testid="${permission}"] button`))
    expect(m.qa('[role="menuitemradio"]').map((o) => o.dataset.option)).toEqual(['manual', 'auto', 'bypass'])
  })

  it('sin niveles de esfuerzo no se inventa ninguno', () => {
    provider({})
    m = mount(el())
    expect(bar().querySelector('[data-model-picker]')!.textContent).toBe(NAME)
    expect(m.q('[data-testid="effort-picker"]')).toBeNull()
  })

  it('sin modelo disponible lo dice y no muestra nombre ni esfuerzo inventados', () => {
    useProviders.setState({ providers: [], loaded: true })
    m = mount(el())
    const picker = bar().querySelector<HTMLButtonElement>('[data-model-picker]')!
    expect(picker.textContent).not.toContain(NAME)
    expect(picker.disabled).toBe(false)
    expect(m.q('[data-testid="effort-picker"]')).toBeNull()
    expect(inBar('Enviar')!.disabled).toBe(true)
  })
})

describe('Chat', () => {
  const chat = (props: Partial<Parameters<typeof ChatComposer>[0]> = {}): void => {
    m = mount(createElement(ChatComposer, { onSend: vi.fn(), busy: false, showAttach: true, autoFocusKey: `s${n}`, ...props }))
  }
  it('la flecha envía con texto; respondiendo la sustituye el cuadrado, que detiene (y Esc también)', async () => {
    const onSend = vi.fn()
    chat({ onSend })
    expect(inBar('Enviar')!.disabled).toBe(true)
    typeInto(field(), 'hola')
    click(inBar('Enviar')!)
    await act(async () => undefined)
    expect(onSend).toHaveBeenCalledWith('hola', [])
    m.unmount()
    const onAbort = vi.fn()
    chat({ busy: true, onAbort })
    expect(inBar('Enviar')).toBeUndefined()
    click(inBar('Detener')!)
    pressKey(field(), 'Escape')
    expect(onAbort).toHaveBeenCalledTimes(2)
  })

  it('adjuntar está en el «+» y abre el selector de archivos; los adjuntos se ven sobre el texto', () => {
    chat({ insert: { text: 'mira', key: 1, attachments: [{ id: 'a', name: 'plano.pdf', mime: 'application/pdf', url: 'data:,' }] } })
    expect(m.host.textContent).toContain('plano.pdf')
    const pick = vi.spyOn(m.q<HTMLInputElement>('[data-testid="chat-file-input"]')!, 'click')
    expect(openPlus()[0]).toBe('attach')
    click(row('attach'))
    expect(pick).toHaveBeenCalledTimes(1)
  })
})

describe('Code', () => {
  const abort = vi.fn(() => Promise.resolve())
  /** Tecla completa (con `code`), como la recibe el atajo global. */
  const pressOn = (target: Element, key: string): void =>
    act(() => void target.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true })))
  const press = (key: string): void => pressOn(document.activeElement ?? document.body, key)
  beforeEach(() => {
    abort.mockClear()
    useCode.setState({ abort } as never)
    useUi.setState({ mode: 'code', settingsOpen: false } as never)
    window.addEventListener('keydown', handleKeydown)
  })
  afterEach(() => window.removeEventListener('keydown', handleKeydown))

  it('el «+» reúne adjuntar, mencionar, modo de trabajo y proyecto', () => {
    m = mount(createElement(Composer, { busy: false }))
    expect(openPlus()).toEqual(['attach', 'mention', 'agent', 'project'])
    expect(row('agent').textContent).toContain('Hacer')
    click(row('mention'))
    expect(field().value).toContain('@')
  })

  it('Planear se elige en el «+» y, puesto, queda a la vista junto al permiso', () => {
    m = mount(createElement(Composer, { busy: false }))
    expect(m.q('[data-testid="agent-chip"]')).toBeNull()
    openPlus()
    click(row('agent'))
    click(m.q('[data-option="plan"]'))
    expect(useCode.getState().agent).toBe('plan')
    expect(m.q('[data-testid="agent-chip"]')!.textContent).toContain('Planear')
  })

  it('trabajando: sin nada escrito solo se puede detener; con algo escrito también ponerlo en cola', () => {
    codeSession('busy')
    m = mount(createElement(Composer, { busy: true }))
    expect(inBar('Detener')).toBeDefined()
    expect(inBar('Encolar')).toBeUndefined()
    typeInto(field(), 'y después esto')
    expect(inBar('Detener')).toBeDefined()
    expect(inBar('Encolar')!.disabled).toBe(false)
    click(inBar('Detener')!)
    expect(abort).toHaveBeenCalledTimes(1)
  })

  it('trabajando, el Esc que sale del «+» o de su panel NO detiene la tarea; sin panel abierto la detiene como siempre', () => {
    codeSession('busy', 20_000)
    m = mount(createElement(Composer, { busy: true }))
    openPlus()
    click(row('usage'))
    expect(m.q('[data-testid="composer-menu"]')!.getAttribute('role')).toBe('dialog')
    press('Escape')
    press('Escape')
    expect(m.q('[data-testid="composer-menu"]')).toBeNull()
    expect(document.activeElement).toBe(m.q('[data-composer-plus]'))
    expect(abort).not.toHaveBeenCalled()
    // Foco en el fondo con el panel abierto (el fallo observado): tampoco.
    openPlus()
    click(row('usage'))
    act(() => (document.activeElement as HTMLElement).blur())
    pressOn(document.body, 'Escape')
    expect(abort).not.toHaveBeenCalled()
    pressOn(document.body, 'Escape')
    expect(m.q('[data-testid="composer-menu"]')).toBeNull()
    expect(abort).not.toHaveBeenCalled()

    press('Escape')
    expect(abort).toHaveBeenCalledTimes(1)
  })

  it('el aro de uso solo sale cuando falta espacio (> 70 %); antes, el dato está en el «+». Su globo también se queda el Esc', () => {
    codeSession('busy', 20_000)
    m = mount(createElement(Composer, { busy: true }))
    expect(bar().querySelector('[data-usage-meter]')).toBeNull()
    openPlus()
    expect(row('usage').textContent).toContain('20 %')
    m.unmount()
    codeSession('busy', 80_000)
    m = mount(createElement(Composer, { busy: true }))
    const ring = bar().querySelector<HTMLButtonElement>('[data-usage-meter] button')!
    click(ring)
    act(() => ring.focus())
    press('Escape')
    expect(ring.getAttribute('aria-expanded')).toBe('false')
    expect(abort).not.toHaveBeenCalled()
  })
})

describe('Overdrive', () => {
  const mountTasks = (props: Partial<Parameters<typeof TasksComposer>[0]> = {}): void => {
    m = mount(createElement(TasksComposer, { onSend: vi.fn(), busy: false, ...props }))
  }
  it('sin carpeta, adjuntar sigue en el «+» no disponible, con el motivo y con el foco dentro', () => {
    mountTasks()
    expect(openPlus()).toEqual(['attach'])
    expect(row('attach').getAttribute('aria-disabled')).toBe('true')
    expect(row('attach').title).toMatch(/carpeta/i)
    expect(document.activeElement).toBe(row('attach'))
    act(() => useTasks.setState({ folder: '/repo/app' }))
    expect(row('attach').getAttribute('aria-disabled')).toBeNull()
  })

  it('trabajando se detiene; enviando, el botón espera', () => {
    const onAbort = vi.fn()
    mountTasks({ busy: true, onAbort })
    expect(inBar('Enviar')).toBeUndefined()
    click(inBar('Detener')!)
    expect(onAbort).toHaveBeenCalledTimes(1)
    m.unmount()
    useTasks.setState({ sending: true, draft: 'hola' })
    mountTasks()
    expect(m.q<HTMLButtonElement>('[data-testid="composer-sending"]')!.disabled).toBe(true)
    expect(m.q('[data-testid="composer-sending-note"]')).not.toBeNull()
  })
})
