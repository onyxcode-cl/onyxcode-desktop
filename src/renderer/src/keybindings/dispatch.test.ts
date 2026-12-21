// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCode } from '../features/code/impl/store'
import { useExtrasPrefs } from '../features/settings/preferences'
import { useUi } from '../stores/ui'
import { kbPlatform } from './bindings'
import { handleKeydown } from './dispatch'
import { registerAction } from './registry'

const prefs = useExtrasPrefs.getState().prefs

describe.each(['darwin', 'win32'])('atajo de búsqueda en Code con proyecto (%s)', (platform) => {
  const mac = platform === 'darwin'

  beforeEach(() => {
    vi.stubGlobal('api', { platform })
    expect(kbPlatform()).toBe(mac ? 'mac' : 'win')
    useCode.setState({ directory: '/project' })
    useUi.setState({ mode: 'code', paletteOpen: false })
    useExtrasPrefs.setState({ prefs: { ...prefs, keybindings: {} } })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    useCode.setState({ directory: null })
    useUi.setState({ mode: 'chat', paletteOpen: false })
    useExtrasPrefs.setState({ prefs })
  })

  function pressSearch(): void {
    const event = new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: mac, ctrlKey: !mac, cancelable: true })
    expect(handleKeydown(event)).toBe(true)
    expect(event.defaultPrevented).toBe(true)
  }

  it('abre la paleta mientras la lista de sesiones está plegada o cargando', () => {
    pressSearch()
    expect(useUi.getState().paletteOpen).toBe(true)
  })

  it('cede al selector de sesiones solo mientras está montado y habilitado', () => {
    const run = vi.fn()
    const enabled = vi.fn(() => true)
    const unmount = registerAction('code.sessionSwitcher', { enabled, run })
    try {
      pressSearch()
      expect(run).toHaveBeenCalledOnce()
      expect(useUi.getState().paletteOpen).toBe(false)

      enabled.mockReturnValue(false)
      pressSearch()
      expect(run).toHaveBeenCalledOnce()
      expect(useUi.getState().paletteOpen).toBe(true)
    } finally {
      unmount()
    }
  })

  it('respeta que la persona asigne al selector otro atajo', () => {
    useExtrasPrefs.setState({ prefs: { ...prefs, keybindings: { 'code.sessionSwitcher': 'Mod+J' } } })
    const run = vi.fn()
    const unmount = registerAction('code.sessionSwitcher', { run })
    try {
      pressSearch()
      expect(useUi.getState().paletteOpen).toBe(true)
      expect(run).not.toHaveBeenCalled()
    } finally {
      unmount()
    }
  })
})
