// @vitest-environment jsdom
import { vi } from 'vitest'

vi.hoisted(() => vi.unstubAllGlobals())
vi.mock('./client', async (orig) => ({
  ...(await orig<typeof import('./client')>()),
  nativeCode: () => null,
  useClient: () => null
}))
vi.mock('./folder-access', async (orig) => ({
  ...(await orig<typeof import('./folder-access')>()),
  ensureFolderReadable: () => Promise.resolve(true)
}))
vi.mock('./panels/TerminalPanel', () => ({ TerminalPanel: () => null }))
vi.mock('@xterm/xterm', () => ({ Terminal: class {} }))
vi.mock('./Composer', () => ({ Composer: () => null }))
vi.mock('../../project-profile/ProjectCard', () => ({ ProjectCard: () => null }))
vi.mock('../../project-profile/useLinkedFolders', () => ({ useLinkedFolders: () => [] }))
const engine = vi.hoisted(() => ({ jobs: [] as unknown[] }))
vi.mock('../../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../../lib/api')>()),
  call: vi.fn(async (ch: string) => (ch === 'jobs:list' ? { available: true, jobs: engine.jobs } : { ok: true }))
}))
vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { translate } from '@shared/i18n'
import { makeSession, userMessage } from '../../../../../test/fixtures/events'
import { call } from '../../../lib/api'
import { useLang } from '../../../lib/i18n'
import { CodeWorkspace } from './CodeWorkspace'
import { useCode } from './store'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  engine.jobs = []
  useLang.setState({ lang: 'es' } as never)
  localStorage.clear()
  localStorage.setItem('code.panelWidth', '280')
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useCode.setState({
    directory: '/work/toolbar',
    restoredFocus: null,
    projectPickerOpen: false,
    activeSessionID: null,
    openDirectories: ['/work/toolbar'],
    trustedFolders: ['/work/toolbar'],
    panel: null,
    sessions: {},
    messages: {},
    runState: {},
    errors: {},
    permissions: {},
    questions: {},
    elicitations: {},
    elicitationNotices: {},
    todos: {}
  })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const mount = async (): Promise<void> => {
  await act(async () => root.render(createElement(CodeWorkspace, { showSessionList: false })))
}

describe.each(['darwin', 'win32'])('barra de Código con panel lateral (%s)', (platform) => {
  beforeEach(() => {
    Object.defineProperty(window, 'api', { value: { platform }, configurable: true })
  })
  it('oculta los accesos repetidos con el panel abierto y los recupera al cerrarlo', async () => {
    await mount()
    const group = host.querySelector('[role="group"]')!
    expect(group.parentElement!.className).toBe('contents')
    const summary = group.querySelector('button')!
    await act(async () => summary.click())
    expect(group.parentElement!.className).toBe('hidden')
    const close = host.querySelector('[role="complementary"] button[title]') as HTMLButtonElement
    expect(close).not.toBeNull()
    await act(async () => close.click())
    expect(group.parentElement!.className).toBe('contents')
  })

  it('reserva el margen de controles de Windows fuera del scroll y mantiene el cierre como hermano fijo', async () => {
    useCode.setState({ panel: 'summary' })
    await mount()
    const panel = host.querySelector('[role="complementary"]') as HTMLElement
    expect(panel.style.width).toBe('280px')
    const close = panel.querySelector('button[title]') as HTMLButtonElement
    const header = close.parentElement!
    const scroll = header.querySelector('.overflow-x-auto')!
    expect(header.classList.contains('flex')).toBe(true)
    expect(header.className).toContain('desk:pr-[calc(var(--controls-inset,0px)+12px)]')
    expect(header.className).not.toContain('overflow-x-auto')
    expect(scroll.classList.contains('min-w-0')).toBe(true)
    expect(scroll.classList.contains('flex-1')).toBe(true)
    expect(scroll.querySelectorAll('button')).toHaveLength(5)
    expect(scroll.contains(close)).toBe(false)
    expect(scroll.parentElement).toBe(header)
    expect(close.classList.contains('shrink-0')).toBe(true)
    expect(close.classList.contains('sticky')).toBe(false)
  })
})

describe.each(['darwin', 'win32'])('trabajos en Resumen (%s)', (platform) => {
  beforeEach(() => {
    Object.defineProperty(window, 'api', { value: { platform }, configurable: true })
  })

  it('con el panel cerrado cuenta los vivos, abre su tarjeta y le lleva el foco', async () => {
    const now = Date.now()
    useCode.setState({
      activeSessionID: 'root',
      sessions: { root: { id: 'root', title: 'Prueba', directory: '/work/toolbar', time: { created: now, updated: now } } as never },
      sessionProject: { root: '/work/toolbar' }
    })
    engine.jobs = [
      { id: 'live', kind: 'shell', title: 'Servidor vivo', state: 'en_curso', code: null, startedAt: now, endedAt: null },
      { id: 'stopped', kind: 'shell', title: 'Servidor parado', state: 'terminado_por_ti', code: null, startedAt: now, endedAt: now }
    ]
    await mount()
    expect(host.querySelector('[data-testid="code-jobs-indicator"]')?.textContent).toBe('1')
    expect(host.querySelector('section[aria-label="En segundo plano"]')).toBeNull()
    const button = host.querySelector('button[aria-label^="Resumen ·"]') as HTMLButtonElement
    expect(button.getAttribute('aria-label')).toContain('Trabajos en segundo plano')
    const reads = vi.mocked(call).mock.calls.filter(([ch]) => ch === 'jobs:list').length
    await act(async () => button.click())
    expect(vi.mocked(call).mock.calls.filter(([ch]) => ch === 'jobs:list')).toHaveLength(reads)
    const card = host.querySelector('[data-testid="code-summary-jobs"]')!
    expect(card.textContent).toContain('Servidor vivo')
    expect(card.textContent).toContain('Servidor parado')
    expect(card.closest('[data-testid="code-summary"]')).not.toBeNull()
    expect(document.activeElement).toBe(card)
    expect(host.querySelectorAll('section[aria-label="En segundo plano"]')).toHaveLength(1)
  })

  it('incluye ayudantes vivos aunque la raíz esté inactiva', async () => {
    const now = Date.now()
    useCode.setState({
      activeSessionID: 'root',
      sessions: {
        root: { id: 'root', directory: '/work/toolbar', time: { created: now - 30_000, updated: now } } as never,
        child: { id: 'child', parentID: 'root', time: { created: now - 30_000, updated: now } } as never
      },
      sessionProject: { root: '/work/toolbar' },
      runState: { root: 'idle', child: 'busy' },
      messages: {
        root: [
          {
            info: { id: 'm' } as never,
            parts: [
              {
                type: 'tool',
                tool: 'task',
                state: { status: 'completed', input: { description: 'Ayudante vivo' }, metadata: { sessionId: 'child', background: true } }
              } as never
            ]
          }
        ]
      }
    })
    await mount()
    expect(host.querySelector('[data-testid="code-jobs-indicator"]')?.textContent).toBe('1')
    await act(async () => (host.querySelector('button[aria-label^="Resumen ·"]') as HTMLButtonElement).click())
    expect(host.querySelector('[data-testid="code-summary-jobs"]')?.textContent).toContain('Ayudante vivo')
  })

  it('los trabajos parados o por reanudar no encienden el indicador', async () => {
    const now = Date.now()
    useCode.setState({
      activeSessionID: 'root',
      sessions: { root: { id: 'root', title: 'Prueba', directory: '/work/toolbar', time: { created: now, updated: now } } as never },
      sessionProject: { root: '/work/toolbar' }
    })
    engine.jobs = [
      { id: 'stopped', kind: 'shell', title: 'Servidor parado', state: 'terminado_por_ti', code: null, startedAt: now, endedAt: now },
      { id: 'lost', kind: 'ayudante', title: 'Por reanudar', state: 'perdido', code: null, startedAt: now, endedAt: now }
    ]
    await mount()
    expect(host.querySelector('[data-testid="code-jobs-indicator"]')).toBeNull()
    const button = host.querySelector('button[aria-label="Resumen"]') as HTMLButtonElement
    await act(async () => button.click())
    expect(host.querySelector('[data-testid="code-summary-jobs"]')?.textContent).toContain('Por reanudar')
  })
})

describe('solicitudes en la conversación abierta de Código', () => {
  const dir = '/work/toolbar'
  const sessions = { a: makeSession('a', dir), b: makeSession('b', dir) }
  const transcript = (id: string) => [{ info: userMessage('m_' + id, id), parts: [] }]
  const permission = (sessionID: string) => ({
    id: 'perm_' + sessionID,
    sessionID,
    api: 'v1' as const,
    permission: 'bash',
    patterns: ['echo permiso_' + sessionID],
    metadata: { command: 'echo permiso_' + sessionID },
    always: []
  })
  beforeEach(() => {
    Object.defineProperty(window, 'api', { value: { platform: 'darwin' }, configurable: true })
    useCode.setState({
      activeSessionID: 'a',
      sessions,
      sessionProject: { a: dir, b: dir, hija: dir },
      messages: { a: transcript('a'), b: transcript('b') }
    })
  })

  it('mantiene en espera el permiso sin sesión conocida y lo muestra solo al identificar a su raíz', async () => {
    const permissions = { perm_hija: permission('hija'), perm_a: permission('a'), perm_b: permission('b') }
    useCode.setState({ permissions })
    await mount()
    expect(host.textContent).toContain('permiso_a')
    expect(host.textContent).not.toContain('permiso_b')
    expect(host.textContent).not.toContain('permiso_hija')
    await act(async () => useCode.setState({ activeSessionID: 'b' }))
    expect(host.textContent).toContain('permiso_b')
    expect(host.textContent).not.toContain('permiso_hija')
    expect(useCode.getState().permissions).toEqual(permissions)
    const hija = makeSession('hija', '/trees/b', { parentID: 'b' })
    await act(async () => useCode.setState({ sessions: { ...sessions, hija } }))
    expect(host.textContent).toContain('permiso_hija')
    await act(async () => useCode.setState({ activeSessionID: 'a' }))
    expect(host.textContent).not.toContain('permiso_hija')
  })

  it('no asigna al foco una petición de otro proyecto ni acepta una raíz pendiente o circular', async () => {
    const hija = makeSession('hija', dir, { parentID: 'a' })
    useCode.setState({
      sessions: { hija },
      openDirectories: [dir, '/work/otro'],
      sessionProject: { a: dir, hija: dir, otra: '/work/otro' },
      permissions: { perm_hija: permission('hija'), perm_otra: permission('otra') }
    })
    await mount()
    expect(host.textContent).not.toContain('permiso_hija')
    expect(host.textContent).not.toContain('permiso_otra')
    const a = makeSession('a', dir, { parentID: 'a' })
    await act(async () => useCode.setState({ sessions: { a, hija } }))
    expect(host.textContent).not.toContain('permiso_hija')
    await act(async () => useCode.setState({ sessions: { ...sessions, hija } }))
    expect(host.textContent).toContain('permiso_hija')
    expect(host.textContent).not.toContain('permiso_otra')
  })

  it('espera al eslabón intermedio antes de mostrar solicitudes y avisos de una nieta', async () => {
    const sessionID = 'hija'
    const hija = makeSession(sessionID, dir, { parentID: 'madre' })
    useCode.setState({
      sessions: { ...sessions, hija },
      permissions: { perm_hija: permission(sessionID) },
      questions: { q: { id: 'q', sessionID, questions: [{ question: 'Pregunta pendiente', header: '', options: [] }] } },
      elicitations: {
        e: { id: 'e', sessionID, server: 'test', message: 'Formulario pendiente', fields: [], expiresAt: Date.now() + 60000 }
      },
      elicitationNotices: { n: { id: 'n', sessionID, reason: 'timeout' } }
    })
    await mount()
    const labels = ['permiso_hija', 'Pregunta pendiente', 'Formulario pendiente', translate('es', 'code.elicitation.notice.timeout')]
    for (const label of labels) expect(host.textContent).not.toContain(label)
    const madre = makeSession('madre', dir, { parentID: 'a' })
    await act(async () => useCode.setState({ sessions: { ...sessions, hija, madre } }))
    for (const label of labels) expect(host.textContent).toContain(label)
    await act(async () => useCode.setState({ activeSessionID: 'b' }))
    for (const label of labels) expect(host.textContent).not.toContain(label)
  })
})
