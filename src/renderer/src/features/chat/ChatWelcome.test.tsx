// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { t } from '@shared/i18n'
import { REMOTE_SURFACE } from '@shared/platform-caps'
import { click, mount, type Mounted } from '../../../../test/dom-render'
import type { OpencodeClient } from '../../lib/opencode'
import { clearDrafts } from '../../stores/drafts'
import { useProviders } from '../../stores/providers'
import { useServer } from '../../stores/server'
import { ChatView } from './ChatView'

vi.mock('../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

let view: Mounted | undefined
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0)
    return 0
  })
  useProviders.setState({ load: vi.fn() })
})

afterEach(() => {
  view?.unmount()
  view = undefined
  clearDrafts()
  useServer.setState(useServer.getInitialState())
  useProviders.setState(useProviders.getInitialState())
  delete (window as { api?: unknown }).api
  vi.unstubAllGlobals()
})

it.each(['darwin', 'win32'])('bienvenida en %s: la sugerencia deja un borrador editable al conectarse', (platform) => {
  Object.assign(window, { api: { platform } })
  view = mount(<ChatView />)
  expect(view.q('.chat-home-gem svg')?.getAttribute('aria-hidden')).toBe('true')
  expect(view.q('.chat-home-greeting p')?.textContent).toBe(t('chat.empty.prompt'))
  const cards = view.qa<HTMLButtonElement>('.chat-home-ideas button')
  expect(cards).toHaveLength(4)
  expect(cards.every((card) => card.disabled)).toBe(true)

  act(() => useServer.setState({ status: { state: 'ready', restarts: 0 }, client: {} as OpencodeClient }))
  expect(cards.every((card) => !card.disabled)).toBe(true)
  click(cards.find((card) => card.textContent?.includes(t('chat.suggest.write'))) ?? null)
  const input = view.q<HTMLTextAreaElement>('textarea')
  expect(input?.value).toBe(t('chat.suggest.write.prompt'))
  expect(document.activeElement).toBe(input)
})

it('el celular conserva su propia cuadrícula y su compositor bajo las sugerencias', () => {
  Object.assign(window, { api: { platform: REMOTE_SURFACE } })
  view = mount(<ChatView />)
  expect(view.q('.chat-home')).toBeNull()
  expect(view.qa('[data-m="suggest-grid"] button')).toHaveLength(4)
  expect(view.host.innerHTML.indexOf('suggest-grid')).toBeLessThan(view.host.innerHTML.indexOf('<textarea'))
})
