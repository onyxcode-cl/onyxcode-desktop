// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApprovalModeChip } from './ApprovalModeChip'
import { confirmDialog } from './ConfirmDialog'

vi.mock('./ConfirmDialog', () => ({ confirmDialog: vi.fn() }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let host: HTMLDivElement
const select = vi.fn()
beforeEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
function show(scope: 'code' | 'tasks' | 'chat' | 'routines', disableFull = false): HTMLButtonElement[] {
  act(() => root.render(<ApprovalModeChip scope={scope} value="auto" onSelect={select} testId="mode" disableFull={disableFull} />))
  act(() => host.querySelector('button')!.click())
  return Array.from(host.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]'))
}
it.each(['code', 'tasks', 'chat', 'routines'] as const)('mismo menú en %s', (scope) => {
  const options = show(scope)
  expect(options.map((o) => o.dataset.option)).toEqual(['manual', 'auto', 'bypass'])
  expect(options.map((o) => o.querySelector('span>span')?.textContent)).toEqual([
    'Solicitar aprobación',
    'Aprobar por mí',
    'Acceso completo'
  ])
  expect(options.map((o) => o.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false'])
  expect(document.activeElement).toBe(options[1])
  act(() => options[0].click())
  expect(select).toHaveBeenCalledWith('manual')
  expect(confirmDialog).not.toHaveBeenCalled()
})
it('no cambia de acceso con el atajo si la organización lo bloquea', () => {
  const options = show('tasks', true)
  expect(options[2].disabled).toBe(true)
  act(() => options[1].dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true })))
  expect(select).not.toHaveBeenCalled()
})
it.each([false, true])('confirma una vez antes de conceder acceso completo, respuesta %s', async (ok) => {
  vi.mocked(confirmDialog).mockResolvedValue(ok)
  const options = show('code')
  await act(async () => options[2].click())
  expect(confirmDialog).toHaveBeenCalledOnce()
  expect(select).toHaveBeenCalledTimes(ok ? 1 : 0)
})
it('descarta confirmaciones de una conversación desmontada', async () => {
  const pending = Promise.withResolvers<boolean>()
  vi.mocked(confirmDialog).mockReturnValue(pending.promise)
  const options = show('chat')
  act(() => options[2].click())
  act(() => root.render(null))
  await act(async () => pending.resolve(true))
  expect(select).not.toHaveBeenCalled()
})
