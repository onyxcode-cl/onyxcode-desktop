// @vitest-environment jsdom
import { vi } from 'vitest'

vi.hoisted(() => vi.unstubAllGlobals())
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Provider } from '@opencode-ai/sdk/v2/client'
import { DEFAULT_SETTINGS } from '@shared/types'
import { translate } from '@shared/i18n'
import { useLang } from '../../../lib/i18n'
import { useProviders } from '../../../stores/providers'
import { useSettings } from '../../../stores/settings'
import { useExtrasPrefs } from '../../settings/preferences'
import { AgentChip, ModelControls, PermissionChip, useCodeAiGate } from './ComposerControls'
import { ConfirmDialogHost } from '../../../components/ConfirmDialog'
import { NoAiBanner } from '../../../components/NoAiBanner'
import { useCode } from './store'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const setPermissionMode = vi.fn(() => Promise.resolve())
const onAgent = vi.fn()

beforeEach(() => {
  useLang.setState({ lang: 'es' })
  setPermissionMode.mockClear()
  onAgent.mockClear()
  useCode.setState({ permissionMode: 'manual', setPermissionMode } as never)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const render = (el: React.ReactElement): void => act(() => root.render(el))
const trigger = (): HTMLButtonElement => host.querySelector('button[aria-haspopup="menu"]') as HTMLButtonElement
const items = (): HTMLButtonElement[] => Array.from(host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'))

describe('PermissionChip (Code)', () => {
  it('muestra el modo de permisos con texto y su nombre accesible; solo se oculta por clase de contenedor', () => {
    render(createElement(PermissionChip))
    expect(trigger().textContent).toContain('Solicitar aprobación')
    expect(trigger().getAttribute('aria-label')).toBe('Modo de permisos: Solicitar aprobación')
    const label = Array.from(trigger().querySelectorAll('span')).find((s) => s.textContent === 'Solicitar aprobación')!
    expect(label.className).toContain('desk:@max-[30rem]:sr-only')
    expect(trigger().title).toBe('Modo de permisos: Solicitar aprobación')
  })

  it('al no caber la etiqueta completa queda una etiqueta corta («Preguntar») en el mismo punto de corte, sin cambiar el nombre accesible', () => {
    render(createElement(PermissionChip))
    const short = Array.from(trigger().querySelectorAll('span')).find((x) => x.textContent === 'Preguntar')!
    expect(short.className).toContain('desk:@max-[30rem]:inline')
    expect(short.className).toContain('desk:@max-[20rem]:sr-only')
    // Compositor simple: sin flecha; el escudo solo aparece cuando ya no cabe ni la etiqueta corta.
    expect(trigger().querySelector('.lucide-chevron-down')).toBeNull()
    expect(trigger().querySelector('svg')?.classList.contains('desk:@max-[20rem]:block')).toBe(true)
    expect(short.className).toContain('hidden')
    expect(short.getAttribute('aria-hidden')).toBe('true')
    expect(trigger().getAttribute('aria-label')).toBe('Modo de permisos: Solicitar aprobación')
  })

  it('el menú explica cada modo con una frase, marca el actual y mantiene el orden y los valores', () => {
    render(createElement(PermissionChip))
    act(() => trigger().click())
    expect(items().map((i) => i.dataset.option)).toEqual(['manual', 'auto', 'bypass'])
    expect(items().map((i) => i.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false'])
    expect(items()[0]!.textContent).toContain('Solicitar aprobación')
    expect(items()[1]!.textContent).toContain('Aprobar por mí')
    expect(items()[2]!.textContent).toContain('Acceso completo')
    expect(items()[0]!.textContent).toContain(translate('es', 'code.mode.manual.hint'))
    expect(items()[1]!.textContent).toContain(translate('es', 'code.mode.auto.hint'))
    expect(items()[2]!.textContent).toContain(translate('es', 'code.mode.bypass.hint'))
  })

  it('«Aprobar por mí» se elige con clic o con la tecla 2', () => {
    render(createElement(PermissionChip))
    act(() => trigger().click())
    act(() => items()[1]!.click())
    expect(setPermissionMode).toHaveBeenCalledWith('auto')
    act(() => trigger().click())
    act(() => {
      items()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true, cancelable: true }))
    })
    expect(setPermissionMode).toHaveBeenCalledTimes(2)
    expect(setPermissionMode).toHaveBeenLastCalledWith('auto')
  })

  it.each(['cancelar', 'cambiar de sesión', 'confirmar'])('la tecla 3 requiere confirmar en la misma conversación (%s)', async (action) => {
    useCode.setState({ activeSessionID: 'a' })
    render(
      <>
        <PermissionChip />
        <ConfirmDialogHost />
      </>
    )
    act(() => trigger().click())
    act(() => {
      items()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true, cancelable: true }))
    })
    const dialog = host.querySelector('[role="alertdialog"]')!
    expect(dialog.textContent).toContain('¿Activar acceso completo?')
    expect(setPermissionMode).not.toHaveBeenCalled()
    if (action === 'cambiar de sesión') act(() => useCode.setState({ activeSessionID: 'b' }))
    await act(async () => dialog.querySelectorAll('button')[action === 'cancelar' ? 0 : 1]!.click())
    if (action === 'confirmar') expect(setPermissionMode).toHaveBeenCalledWith('bypass')
    else expect(setPermissionMode).not.toHaveBeenCalled()
  })

  it('«Acceso completo» se destaca con el color de aviso', () => {
    useCode.setState({ permissionMode: 'bypass' } as never)
    render(createElement(PermissionChip))
    expect(trigger().className).toContain('text-warning')
    expect(trigger().querySelector('svg')!.classList.contains('hidden')).toBe(false)
  })
})

describe('AgentChip (Build / Plan)', () => {
  it('Build y Plan con su frase; el atajo ⇧Tab está en el title', () => {
    render(createElement(AgentChip, { agent: 'build', onChange: onAgent }))
    expect(trigger().title).toBe('Modo de trabajo: Hacer (⇧Tab)')
    act(() => trigger().click())
    expect(items().map((i) => i.dataset.option)).toEqual(['build', 'plan'])
    expect(items()[1]!.textContent).toContain('no edita archivos mientras planifica')
    act(() => items()[1]!.click())
    expect(onAgent).toHaveBeenCalledWith('plan')
  })

  it('muestra el atajo que se configuró y quita la pista al desactivarlo', () => {
    const prefs = useExtrasPrefs.getState().prefs
    try {
      render(createElement(AgentChip, { agent: 'plan', onChange: onAgent }))
      act(() => useExtrasPrefs.setState({ prefs: { ...prefs, keybindings: { 'code.togglePlanBuild': 'Mod+Alt+B' } } }))
      expect(trigger().title).toBe('Modo de trabajo: Planear (⌘⌥B)')
      act(() => useExtrasPrefs.setState({ prefs: { ...prefs, keybindings: { 'code.togglePlanBuild': null } } }))
      expect(trigger().title).toBe('Modo de trabajo: Planear')
    } finally {
      act(() => useExtrasPrefs.setState({ prefs }))
    }
  })

  it('en Plan el chip se destaca con el acento', () => {
    render(createElement(AgentChip, { agent: 'plan', onChange: onAgent }))
    expect(trigger().className).toContain('text-accent')
    expect(trigger().textContent).toContain('Planear')
  })

  it.each(['build', 'plan'] as const)('%s cede el texto después de permisos, conservando nombre y tooltip', (agent) => {
    render(createElement(AgentChip, { agent, onChange: onAgent }))
    expect(trigger().querySelector('span')?.classList.contains('desk:@max-[24rem]:sr-only')).toBe(true)
    expect(trigger().querySelector('.lucide-chevron-down')).toBeNull()
    const name = `Modo de trabajo: ${agent === 'build' ? 'Hacer' : 'Planear'}`
    expect(trigger().getAttribute('aria-label')).toBe(name)
    expect(trigger().title).toBe(`${name} (⇧Tab)`)
  })
})

describe('ModelControls (Code)', () => {
  it('si falta el modelo de un paso se ve el aviso y se puede elegir otro en el selector', () => {
    const conversation = { providerID: 'p', modelID: 'm' }
    const missing = { providerID: 'opencode', modelID: 'retirado' }
    const model = { id: 'm', name: 'Modelo disponible', capabilities: {}, cost: { input: 1, output: 1 } }
    useProviders.setState({
      providers: [{ id: 'p', name: 'Proveedor', models: { m: model } }] as unknown as Provider[],
      loaded: true,
      client: null
    })
    useCode.setState({ activeSessionID: null, model: conversation, agent: 'build', roleModels: { '': { exec: missing } } })
    function Controls(): React.JSX.Element {
      const { gate, wanted, free } = useCodeAiGate()
      return (
        <div>
          <NoAiBanner gate={gate} wanted={wanted} freeModel={free} onUseFree={vi.fn()} />
          <ModelControls />
        </div>
      )
    }
    render(<Controls />)
    expect(host.querySelector('[data-testid="model-unavailable-notice"]')?.textContent).toContain('retirado')
    const picker = host.querySelector<HTMLButtonElement>('[data-model-picker]')!
    expect(picker.disabled).toBe(false)
    const scroll = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = vi.fn()
    try {
      act(() => picker.click())
      const option = document.querySelector<HTMLButtonElement>('[role="option"]')!
      act(() => option.click())
      expect(host.querySelector('[data-testid="model-unavailable-notice"]')).toBeNull()
      expect(picker.textContent).toContain(model.name)
      expect(useCode.getState().roleModels['']?.exec).toEqual(conversation)
    } finally {
      HTMLElement.prototype.scrollIntoView = scroll
    }
  })
  it.each(['Claude Haiku 5.5', 'DeepSeek V4.1 Flash 1017'])(
    'reserva espacio para %s y conserva Estándar hasta después de Hacer/Planear',
    (name) => {
      const model = { providerID: 'p', modelID: 'm' }
      useSettings.setState({ settings: { ...DEFAULT_SETTINGS, defaultModel: model } })
      useProviders.setState({
        providers: [
          { id: 'p', name: 'Proveedor', models: { m: { id: 'm', name, status: 'active', variants: { medium: {} } } } }
        ] as unknown as Provider[],
        loaded: true,
        loading: false,
        client: null
      })
      useExtrasPrefs.setState((s) => ({ prefs: { ...s.prefs, modelsByMode: {}, planExecModels: {} } }))
      useCode.setState({ model, variant: null, activeSessionID: null, roleModels: {}, directory: null })
      render(createElement(ModelControls))
      const picker = host.querySelector<HTMLButtonElement>('[data-model-picker]')!
      expect(picker.textContent).toBe(name)
      const modelBox = picker.parentElement!.parentElement!
      expect(modelBox.classList.contains('desk:shrink')).toBe(true)
      expect(picker.parentElement!.className).toContain('desk:min-w-[4rem] desk:@max-[24rem]:min-w-7')
      expect(picker.title).toContain(name)
      expect(modelBox.classList.contains('desk:flex-1')).toBe(false)
      const effort = host.querySelector<HTMLButtonElement>('[data-testid="effort-picker"]')!
      expect(effort.textContent).toBe('Estándar')
      expect(effort.querySelector('span')?.classList.contains('desk:@max-[24rem]:sr-only')).toBe(true)
      expect(effort.querySelector('.lucide-chevron-down')).toBeNull()
      expect(effort.className).toContain('text-[color:var(--effort)]')
      expect(effort.getAttribute('aria-label')).toBe('Esfuerzo del modelo: Estándar')
      expect(effort.title).toBe('Esfuerzo del modelo: Estándar (⌘E)')
    }
  )
})
