// @vitest-environment jsdom
/**
 * Píldora: la respuesta a la tarjeta de permiso. «Permitir» manda `scope: 'session'` (como la tarjeta de la ventana), Esc y ✕
 * CANCELAN (no tocan ninguna concesión) y «Control total» pedido por el agente no viene preseleccionado.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => vi.unstubAllGlobals())
import type { AccessRequest, ComputerOverlayMessage } from '@shared/ipc-tasks'
import { setI18nPlatform, setLang } from '@shared/i18n'

const invoke = vi.fn((): Promise<{ ok: boolean; error?: string }> => Promise.resolve({ ok: true }))
let overlayHandler: ((m: ComputerOverlayMessage) => void) | null = null

beforeAll(async () => {
  document.body.innerHTML = '<div id="root"></div>'
  ;(window as unknown as { api: unknown }).api = {
    platform: 'darwin',
    tasks: {
      invoke,
      on: (ch: string, fn: (m: ComputerOverlayMessage) => void) => {
        if (ch === 'computer:overlay') overlayHandler = fn
        return () => undefined
      }
    }
  }
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  })) as never
  await import('./pill')
})
beforeEach(() => invoke.mockClear())
afterEach(() => overlayHandler?.({ type: 'waitingCleared' }))

const show = (req: Partial<AccessRequest>, collapsed = false): void =>
  overlayHandler?.({
    type: 'waiting',
    collapsed,
    request: { id: 'r1', apps: [{ bundleId: 'com.x.sheet', name: 'Hojas', requested: 'click' }], ...req } as AccessRequest
  })
const last = (): { id: string; decisions: unknown; scope?: string; cancel?: boolean } =>
  (invoke.mock.calls.at(-1) as unknown as [string, never])[1]
const q = (sel: string): HTMLButtonElement => document.querySelector(sel) as HTMLButtonElement

describe('pill.ts (control en curso)', () => {
  it.each([
    ['es', 'win32', 'Ctrl+Alt+Mayús+Esc'],
    ['en', 'win32', 'Ctrl+Alt+Shift+Esc'],
    ['es', 'darwin', '⌘⇧Esc'],
    ['en', 'darwin', '⌘⇧Esc']
  ] as const)('solo anuncia el atajo registrado en %s y %s', (lang, platform, shortcut) => {
    setLang(lang)
    setI18nPlatform(platform)
    try {
      for (const registered of [true, false, true, undefined]) {
        overlayHandler?.({ type: 'show', shortcutRegistered: registered })
        expect(q('.hint').hidden).toBe(!registered)
        expect(q('.hint').textContent).toBe(registered ? shortcut : '')
        expect(q('.stop').getAttribute('aria-describedby')).toBe(registered ? 'stop-hint' : null)
        expect(q('.stop').disabled).toBe(false)
      }
      q('.stop').click()
      expect(invoke).toHaveBeenCalledExactlyOnceWith('computer:stop')
    } finally {
      setLang('es')
      setI18nPlatform('darwin')
      overlayHandler?.({ type: 'show' })
    }
  })

  it('Ver chat abre la ventana solo al pulsarlo y mantiene disponible Detener', () => {
    overlayHandler?.({ type: 'show', label: 'Tarea en curso' })
    overlayHandler?.({ type: 'action', action: { tool: 'left_click', phase: 'start', at: 0 } })
    expect(invoke).not.toHaveBeenCalled()
    expect(document.title).toBe('Lazunox está controlando tu equipo')
    expect(q('.title').textContent).toBe(document.title)
    expect(q('.chat').textContent).toBe('Ver chat')
    q('.chat').click()
    expect(invoke).toHaveBeenCalledExactlyOnceWith('computer:showMainWindow')
    q('.stop').click()
    expect(invoke).toHaveBeenLastCalledWith('computer:stop')
  })

  it('la pregunta del chat pausa el estado sin mostrar una tarjeta y recupera el último paso', () => {
    overlayHandler?.({ type: 'show', label: 'Informe' })
    overlayHandler?.({ type: 'promptWaiting', waiting: true })
    expect(q('.title').textContent).toBe('Lazunox necesita tu respuesta')
    expect(q('.request').hidden).toBe(true)
    expect(q('.stop').disabled).toBe(false)
    overlayHandler?.({ type: 'action', action: { tool: 'left_click', phase: 'end', at: 1 } })
    expect(q('.step').textContent).toBe('En pausa')
    show({})
    overlayHandler?.({ type: 'waitingCleared' })
    expect(document.title).toBe('Lazunox necesita tu respuesta')
    overlayHandler?.({ type: 'promptWaiting', waiting: false })
    expect(document.title).toBe('Lazunox está controlando tu equipo')
    expect(q('.step').textContent).toBe('Informe')
    expect(invoke).not.toHaveBeenCalled()
  })

  it('el permiso conserva Editar y deja Ver chat y Detener accesibles sin responder', () => {
    overlayHandler?.({ type: 'show' })
    show({})
    expect(q('.pill').hidden).toBe(false)
    expect(q('.title').textContent).toBe('Lazunox necesita tu respuesta')
    expect(q('.step').textContent).toBe('En pausa')
    q('.req-edit').click()
    expect(invoke).toHaveBeenCalledExactlyOnceWith('computer:showMainWindow')
    expect(q('.request').hidden).toBe(false)
    q('.chat').click()
    expect(invoke).toHaveBeenCalledTimes(2)
    expect(invoke).toHaveBeenLastCalledWith('computer:showMainWindow')
    q('.stop').click()
    expect(invoke).toHaveBeenLastCalledWith('computer:stop')
    overlayHandler?.({ type: 'stopped' })
    expect(q('.request').hidden).toBe(true)
    expect(q('.title').textContent).toBe('Control detenido')
    overlayHandler?.({ type: 'waitingCleared' })
    expect(q('.title').textContent).toBe('Control detenido')
  })

  it('al plegar la tarjeta en el chat conserva la pausa y la elección hasta recibir la resolución', () => {
    overlayHandler?.({ type: 'show', label: 'Informe' })
    show({})
    q('.req-tier-view').click()
    show({}, true)
    expect(q('.request').hidden).toBe(true)
    expect(document.title).toBe('Lazunox necesita tu respuesta')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(invoke).not.toHaveBeenCalled()
    overlayHandler?.({ type: 'action', action: { tool: 'screenshot', phase: 'start', auto: true, at: 0 } })
    expect(q('.step').textContent).toBe('En pausa')
    show({})
    expect(q('.request').hidden).toBe(false)
    expect(q('.req-tier-view').classList.contains('active')).toBe(true)
    overlayHandler?.({ type: 'waitingCleared' })
    expect(q('.title').textContent).toBe('Lazunox está controlando tu equipo')
    expect(q('.step').textContent).toBe('Informe')
  })
})

describe('pill.ts (tarjeta de permiso)', () => {
  it.each([true, false])('al resolverse la respuesta de B (ok=%s) no cierra ni modifica la nueva tarjeta A', async (ok) => {
    let resolve!: () => void
    const pending = new Promise<{ ok: boolean; error?: string }>((done) => {
      resolve = () => done(ok ? { ok } : { ok, error: 'B caducó' })
    })
    invoke.mockReturnValueOnce(pending)
    show({ id: 'B' })
    q('.req-approve').click()
    expect(last().id).toBe('B')
    overlayHandler?.({ type: 'waitingCleared' })
    show({ id: 'A', kind: 'takeover' })
    resolve()
    await pending
    expect(q('.request').hidden).toBe(false)
    expect(q('.request-error').textContent).toBe('')
    expect(q('.title').textContent).toBe('Lazunox necesita tu respuesta')
    q('.req-approve').click()
    expect(last().id).toBe('A')
  })

  it('«Permitir» manda scope session con el nivel elegido', () => {
    show({})
    q('.req-approve').click()
    expect(invoke).toHaveBeenCalledWith('computer:respondAccess', expect.objectContaining({ id: 'r1', scope: 'session' }))
    expect(last().decisions).toEqual([{ bundleId: 'com.x.sheet', name: 'Hojas', decision: 'click' }])
  })

  it('Esc cancela (cancel:true, sin decisiones ni scope)', () => {
    show({})
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(last()).toMatchObject({ id: 'r1', decisions: [], cancel: true })
    expect(last().scope).toBeUndefined()
  })

  it('el ✕ también cancela', () => {
    show({})
    q('.req-close').click()
    expect(last()).toMatchObject({ decisions: [], cancel: true })
  })

  it('el agente pide Control total: viene «Ver y clic» y Permitir no lo concede', () => {
    show({ apps: [{ bundleId: 'a', name: 'Term', requested: 'full', current: null }] })
    expect(document.querySelector('.req-tier-full')?.classList.contains('active')).toBe(false)
    expect(document.querySelector('.req-tier-click')?.classList.contains('active')).toBe(true)
    q('.req-approve').click()
    expect(last().decisions).toEqual([{ bundleId: 'a', name: 'Term', decision: 'click' }])
  })
})
