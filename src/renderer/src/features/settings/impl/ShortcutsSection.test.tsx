// @vitest-environment jsdom
import '../../../../../test/jsdom-first'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_EXTRAS_PREFS, defaultQuickEntryShortcut } from '@shared/ipc-extras'
import { t } from '@shared/i18n'
import { useExtrasPrefs } from './extras'
import { ShortcutsSection } from './ShortcutsSection'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const invoke = vi.fn()
const update = vi.fn()
function quickEntry(): HTMLElement {
  return host.querySelector<HTMLElement>('section[aria-label="Quick Entry"]')!
}

async function mount(platform: string): Promise<void> {
  ;(window as unknown as { api: unknown }).api = { platform, extras: { invoke } }
  useExtrasPrefs.setState({
    loaded: true,
    prefs: { ...DEFAULT_EXTRAS_PREFS, quickEntryShortcut: defaultQuickEntryShortcut(platform) },
    shortcutError: null,
    update
  })
  await act(async () => root.render(<ShortcutsSection />))
}

async function click(label: string): Promise<void> {
  const button = Array.from(quickEntry().querySelectorAll('button')).find((el) => el.textContent?.trim() === label)
  expect(button).toBeDefined()
  await act(async () => button!.click())
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.clearAllMocks()
})

describe('Quick Entry en Ajustes', () => {
  it.each(['darwin', 'win32'])('muestra un único atajo global en %s y permite probarlo y desactivarlo', async (platform) => {
    await mount(platform)
    expect(host.querySelectorAll('section[aria-label]')).toHaveLength(1)
    expect(quickEntry().querySelectorAll('kbd')).toHaveLength(platform === 'darwin' ? 2 : 3)
    await act(async () => useExtrasPrefs.setState({ shortcutError: 'Atajo ocupado' }))
    expect(quickEntry().textContent).toContain('Atajo ocupado')
    await click(t('settings.shortcuts.try'))
    expect(invoke.mock.calls).toEqual([['extras:quickToggle']])
    await click(t('settings.shortcuts.disable'))
    expect(update).toHaveBeenCalledWith({ quickEntryShortcut: '' })
  })

  it('suspende los atajos al grabar la combinación y los reanuda al terminar o cancelar', async () => {
    await mount('win32')
    await click(t('settings.shortcuts.change'))
    expect(invoke.mock.calls).toEqual([['extras:suspendShortcut', { suspended: true }]])
    expect(host.querySelector<HTMLButtonElement>('[data-action] button')?.disabled).toBe(true)
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', shiftKey: true, ctrlKey: true }))
    })
    expect(update.mock.calls).toEqual([[{ quickEntryShortcut: 'Control+Shift+B' }]])
    expect(invoke.mock.calls).toEqual([
      ['extras:suspendShortcut', { suspended: true }],
      ['extras:suspendShortcut', { suspended: false }]
    ])
    await click(t('settings.shortcuts.change'))
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape' }))
    })
    expect(update).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenLastCalledWith('extras:suspendShortcut', { suspended: false })
  })
})
