// @vitest-environment jsdom
import { vi } from 'vitest'

vi.hoisted(() => vi.unstubAllGlobals())
vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
const cw = vi.hoisted(() => vi.fn())
vi.mock('../bridge', async (orig) => ({ ...(await orig<typeof import('../bridge')>()), cw }))

import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, type Mounted } from '../../../../../test/dom-render'
import { setI18nPlatform } from '@shared/i18n'
import { applyLangPref } from '../../../lib/i18n'
import { AutoModeChip } from './AutoModeChip'
import { useTasks } from './store'
import { useUnified } from './unified'
import { FullAccessDialog } from './ComputerAccess'

let mounted: Mounted
const trigger = (): HTMLButtonElement => mounted.q<HTMLButtonElement>('[data-testid="auto-mode-chip"]')!
const items = (): HTMLButtonElement[] => Array.from(mounted.host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'))
const options = (): void => act(() => trigger().click())
const pick = async (id: string): Promise<void> => {
  options()
  await act(async () => mounted.q<HTMLButtonElement>(`[data-option="${id}"]`)!.click())
}
beforeEach(() => {
  applyLangPref('es')
  localStorage.clear()
  cw.mockReset()
  cw.mockResolvedValue({ home: '/home', workspace: '/home', disabled: false, consentAt: null })
  useTasks.setState(useTasks.getInitialState())
  useUnified.setState({ on: true, lastAuto: false, wantAuto: false, loaded: true })
  Object.defineProperty(window, 'api', { configurable: true, value: { platform: 'darwin' } })
})
afterEach(() => {
  mounted?.unmount()
  Reflect.deleteProperty(window, 'api')
  vi.unstubAllGlobals()
})

describe('Permisos de Overdrive', () => {
  it.each([true, false])('tres opciones en orden, sin depender del puente de apps (%s)', async (on) => {
    useUnified.setState({ on })
    mounted = mount(<AutoModeChip />)
    expect(trigger().getAttribute('aria-label')).toBe('Modo de permisos: Solicitar aprobación')
    options()
    expect(items().map((item) => item.dataset.option)).toEqual(['manual', 'auto', 'bypass'])
    expect(items().map((item) => item.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false'])
    expect(items()[0]!.textContent).toContain('Solicitar aprobación')
    expect(items()[1]!.textContent).toContain('Aprobar por mí')
    expect(items()[2]!.textContent).toContain('Acceso completo')
    await act(async () => items()[1]!.click())
    expect(trigger().textContent).toContain('Aprobar por mí')
    expect(cw).not.toHaveBeenCalled()
    await pick('manual')
    expect(trigger().textContent).toContain('Solicitar aprobación')
    expect(cw).not.toHaveBeenCalled()
  })

  it('cancelar el consentimiento deja intactos el estado y la elección del borrador', async () => {
    mounted = mount(
      <>
        <AutoModeChip />
        <FullAccessDialog />
      </>
    )
    await pick('auto')
    await pick('bypass')
    expect(mounted.q('[role="alertdialog"]')).toBeTruthy()
    expect(useTasks.getState().pendingFullAccess).toBe('/home')
    expect(trigger().textContent).toContain('Aprobar por mí')
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(useTasks.getState()).toMatchObject({ pendingFullAccess: null, fullAccess: false, folder: null })
    expect(useUnified.getState().wantAuto).toBe(true)
    expect(cw.mock.calls).toEqual([['tasks:fullAccess:state']])
  })

  it('la política bloquea las dos opciones sin quitar el selector', () => {
    useTasks.setState({ policy: { source: 'managed.json', disableFullAccess: true, disableAutoMode: true } })
    mounted = mount(<AutoModeChip />)
    options()
    expect(items().map((item) => item.disabled)).toEqual([false, true, true])
  })

  it('sin Control del PC en Windows se conserva el tercer nivel deshabilitado', () => {
    Object.defineProperty(window, 'api', { configurable: true, value: { platform: 'win32', capsFlags: { tasksWin: true } } })
    mounted = mount(<AutoModeChip />)
    options()
    expect(items().map((item) => item.disabled)).toEqual([false, false, true])
  })

  it('con Control del PC en Windows, Acceso completo pide el consentimiento con textos del PC y cancelar no cambia nada', async () => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { platform: 'win32', capsFlags: { tasksWin: true, computerWin: true } }
    })
    setI18nPlatform('win32')
    try {
      mounted = mount(
        <>
          <AutoModeChip />
          <FullAccessDialog />
        </>
      )
      await pick('bypass')
      const dialog = mounted.q('[role="alertdialog"]')!
      expect(dialog.querySelector('[data-testid="full-consent-once"]')).toBeTruthy()
      expect(dialog.textContent).not.toContain('Mac')
      act(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      })
      expect(useTasks.getState()).toMatchObject({ pendingFullAccess: null, fullAccess: false, folder: null })
      expect(cw.mock.calls.map(([channel]) => channel)).not.toContain('tasks:fullAccess:consent')
    } finally {
      setI18nPlatform('darwin')
    }
  })

  it('en Acceso completo prevalece el estado real de la conexión sobre la preferencia automática', () => {
    useUnified.setState({ wantAuto: true, lastAuto: true })
    useTasks.setState({ conn: { fullAccess: true } as never })
    mounted = mount(<AutoModeChip disabled />)
    expect(trigger().textContent).toContain('Acceso completo')
    expect(trigger().className).toContain('text-warning')
    expect(trigger().disabled).toBe(true)
  })
})
