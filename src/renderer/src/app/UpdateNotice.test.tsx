// @vitest-environment jsdom
import '../../../test/jsdom-first'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { UpdateState } from '@shared/update-check'
import { IDLE_INSTALL } from '@shared/update-install'
import { t } from '@shared/i18n'

vi.mock('../lib/i18n', () => ({ useT: () => t }))
vi.mock('../stores/server', () => ({ useServer: () => null }))
vi.mock('../stores/settings', () => ({ useSettings: () => true }))
vi.mock('../lib/opencode', () => ({ errorMessage: String }))
vi.mock('../features/settings/impl/EngineRow', () => ({ EngineRow: () => null }))
vi.mock('../features/settings/impl/extras', () => ({ getExtras: () => null }))

const events = new Map<string, Set<(value: unknown) => void>>()
const invoke = vi.fn()
const rejected = { ok: false, code: 'ERROR', error: t('merr.update.cleaning') }
let state: UpdateState
let host: HTMLDivElement
let root: Root
function send(channel: string, value: unknown): void {
  events.get(channel)?.forEach((fn) => fn(value))
}
const progress = (phase: UpdateState['install']['phase']): void => {
  state = { ...state, install: { ...state.install, phase, code: null } }
  send('app:updateProgress', state.install)
}
const alert = (surface: string): string | undefined =>
  host.querySelector(surface + ' [data-testid="update-action-error"]')?.textContent ?? undefined
async function click(surface: string, label: string): Promise<void> {
  const button = [...host.querySelectorAll(surface + ' button')].find((b) => b.textContent === label)
  expect(button).toBeDefined()
  await act(async () => (button as HTMLButtonElement).click())
}

function deferReply(previous: UpdateState): () => void {
  let resolve!: () => void
  const response = new Promise((done) => {
    resolve = () => done({ ok: true, data: previous })
  })
  invoke.mockReturnValueOnce(response)
  return resolve
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  events.clear()
  state = {
    available: true,
    configured: true,
    enabled: true,
    current: '1.9.2',
    latest: { version: '2.0.0', url: 'https://github.com/o/r/releases/tag/v2.0.0' },
    dismissed: null,
    lastCheck: 1,
    checking: false,
    installable: true,
    install: { ...IDLE_INSTALL, phase: 'cancelled', version: '2.0.0' }
  }
  invoke.mockReset().mockImplementation(async (channel: string) => {
    if (channel === 'app:updateDownload') return rejected
    if (channel === 'app:updateState') return { ok: true, data: state }
    if (channel === 'app:info') return { ok: false }
    throw new Error(channel)
  })
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      invoke,
      platform: 'darwin',
      on(channel: string, fn: (value: unknown) => void) {
        const callbacks = events.get(channel) ?? new Set()
        callbacks.add(fn)
        events.set(channel, callbacks)
        return () => callbacks.delete(fn)
      }
    }
  })
  const { UpdateNotice } = await import('./UpdateNotice')
  const { AboutSection } = await import('../features/settings/impl/AboutSection')
  host = document.createElement('div')
  root = createRoot(host)
  await act(async () =>
    root.render(
      <>
        <div id="banner">
          <UpdateNotice />
        </div>
        <div id="about">
          <AboutSection />
        </div>
      </>
    )
  )
})
afterEach(() => {
  act(() => root.unmount())
  expect([...events.values()].every((set) => set.size === 0)).toBe(true)
})

it.each([
  ['#banner', '#about'],
  ['#about', '#banner']
])('el error de %s se retira si se reintenta desde %s', async (first, second) => {
  await click(first, 'Actualizar')
  expect(alert(first)).toBe(rejected.error)
  expect(alert(second)).toBeUndefined()
  act(() => send('app:updateState', { ...state, checking: true }))
  expect(alert(first)).toBe(rejected.error)
  invoke.mockImplementationOnce(async () => {
    progress('downloading')
    return { ok: true, data: state }
  })
  await click(second, 'Actualizar')
  expect(alert(first)).toBeUndefined()
  act(() => progress('ready'))
  expect(host.querySelectorAll('[data-phase="ready"]')).toHaveLength(2)
  expect(host.querySelector('[role="alert"]')).toBeNull()
})

it('un reintento fallido conserva el mensaje hasta que cambia la versión ofrecida', async () => {
  state = { ...state, install: { ...state.install, phase: 'error', code: 'zip' } }
  act(() => send('app:updateState', state))
  await click('#banner', t('common.retry'))
  expect(alert('#banner')).toBe(rejected.error)
  act(() => send('app:updateState', { ...state, latest: { version: '2.0.1', url: 'https://github.com/o/r/releases/tag/v2.0.1' } }))
  expect(alert('#banner')).toBeUndefined()
})

it('un rechazo tardío no tapa el progreso ni vuelve a leer el estado anterior', async () => {
  let finish!: (r: typeof rejected) => void
  invoke.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  await click('#banner', 'Actualizar')
  act(() => progress('downloading'))
  const count = invoke.mock.calls.length
  await act(async () => finish(rejected))
  expect(alert('#banner')).toBeUndefined()
  expect(invoke.mock.calls).toHaveLength(count)
})

it('la relectura de un rechazo no pisa la descarga posterior desde la otra vista', async () => {
  const previous = state
  invoke.mockResolvedValueOnce(rejected)
  const finish = deferReply(previous)
  await click('#about', 'Actualizar')
  expect(alert('#about')).toBe(rejected.error)
  act(() => progress('downloading'))
  await act(async () => finish())
  expect(host.querySelectorAll('[data-phase="downloading"]')).toHaveLength(2)
  expect(alert('#about')).toBeUndefined()
})

it('un Buscar ahora anterior no devuelve la descarga en curso a cancelada', async () => {
  const finish = deferReply(state)
  await click('#about', 'Buscar ahora')
  act(() => progress('downloading'))
  await act(async () => finish())
  expect(host.querySelectorAll('[data-phase="downloading"]')).toHaveLength(2)
})

it('al ocultar la oferta y volver a mostrarla no reaparece el error', async () => {
  await click('#banner', 'Actualizar')
  expect(alert('#banner')).toBe(rejected.error)
  act(() => send('app:updateState', { ...state, available: false }))
  expect(alert('#banner')).toBeUndefined()
  act(() => send('app:updateState', state))
  expect(alert('#banner')).toBeUndefined()
})

it('conserva el motivo si main rechaza la instalación por la ubicación de la aplicación', async () => {
  const error = t('merr.update.notSelf')
  invoke.mockImplementationOnce(async () => {
    state = { ...state, installable: false }
    send('app:updateState', state)
    return { ...rejected, error }
  })
  await click('#about', 'Actualizar')
  expect(alert('#about')).toBe(error)
})

it('cuando vuelve el permiso de la carpeta se retira el rechazo de ubicación', async () => {
  invoke.mockImplementationOnce(async () => {
    state = { ...state, installable: false }
    send('app:updateState', state)
    return { ...rejected, error: t('merr.update.notSelf') }
  })
  await click('#about', 'Actualizar')
  expect(alert('#about')).toBe(t('merr.update.notSelf'))
  act(() => send('app:updateState', { ...state, installable: true }))
  expect(alert('#about')).toBeUndefined()
})

it('Buscar ahora no retrocede el porcentaje si la descarga sigue en la misma fase', async () => {
  state = { ...state, install: { ...state.install, phase: 'downloading', received: 10, total: 100 } }
  act(() => send('app:updateState', state))
  const finish = deferReply(state)
  await click('#about', 'Buscar ahora')
  act(() => send('app:updateProgress', { ...state.install, received: 70 }))
  expect(host.querySelector('#about [data-testid="update-status"]')?.textContent).toContain('70 %')
  await act(async () => finish())
  expect(host.querySelector('#about [data-testid="update-status"]')?.textContent).toContain('70 %')
})

it('una respuesta antigua no vuelve a ofrecer la instalación al perder el permiso', async () => {
  const finish = deferReply(state)
  await click('#about', 'Buscar ahora')
  act(() => send('app:updateState', { ...state, installable: false }))
  await act(async () => finish())
  expect(host.querySelector('#about [data-testid="update-actions"]')?.textContent).not.toContain('Actualizar')
})

it('una relectura anterior al último evento no deja Buscar ahora desactivado', async () => {
  const previous = { ...state, checking: true }
  act(() => send('app:updateState', previous))
  invoke.mockResolvedValueOnce(rejected)
  const finish = deferReply(previous)
  await click('#about', 'Actualizar')
  act(() => send('app:updateState', state))
  await act(async () => finish())
  const check = [...host.querySelectorAll<HTMLButtonElement>('#about button')].find((b) => b.textContent === 'Buscar ahora')
  expect(check?.disabled).toBe(false)
  expect(alert('#about')).toBe(rejected.error)
})

it('abrir la página de descarga manual no oculta el resultado de un reintento en curso', async () => {
  state = { ...state, install: { ...state.install, phase: 'error', code: 'zip' } }
  act(() => send('app:updateState', state))
  let finish!: (r: typeof rejected) => void
  invoke
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    .mockResolvedValueOnce({ ok: true })
  await click('#about', t('common.retry'))
  await click('#about', t('notices.update.downloadManual'))
  expect(invoke).toHaveBeenLastCalledWith('app:openExternal', { url: state.latest!.url })
  await act(async () => finish(rejected))
  expect(alert('#about')).toBe(rejected.error)
})

it('Buscar ahora usa el resultado de la consulta aunque el evento final de main llegue después', async () => {
  const checked = { ...state, latest: { version: '2.0.1', url: 'https://github.com/o/r/releases/tag/v2.0.1' }, lastCheck: 2 }
  invoke.mockImplementationOnce(async () => {
    send('app:updateState', { ...state, checking: true })
    return { ok: true, data: checked }
  })
  await click('#about', 'Buscar ahora')
  act(() => send('app:updateState', checked))
  expect(host.querySelector('#banner [data-testid="update-notice-text"]')?.textContent).toContain('2.0.1')
  expect(host.querySelector('#about [data-testid="update-result"]')?.textContent).toContain('2.0.1')
})

it('una respuesta anterior no anuncia una versión más antigua que la última comprobación', async () => {
  const finish = deferReply(state)
  await click('#about', 'Buscar ahora')
  act(() =>
    send('app:updateState', { ...state, latest: { version: '2.0.1', url: 'https://github.com/o/r/releases/tag/v2.0.1' }, lastCheck: 2 })
  )
  await act(async () => finish())
  expect(host.querySelector('#about [data-testid="update-result"]')?.textContent).toContain('2.0.1')
})
