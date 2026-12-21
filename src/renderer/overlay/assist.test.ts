// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import type { AssistMessage } from '@shared/ipc-tasks'

const tasks = vi.hoisted(() => {
  vi.unstubAllGlobals()
  return { invoke: vi.fn(), on: vi.fn<(_channel: string, _handler: (msg: AssistMessage) => void) => void>() }
})
vi.mock('./shared', () => ({ tasks }))

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  document.body.className = ''
  document.body.innerHTML = '<div id="root"></div>'
})

async function openAssist(hash: string): Promise<(msg: AssistMessage) => void> {
  window.history.replaceState({}, '', '/?lang=es#' + hash)
  await import('./assist')
  expect(tasks.on).toHaveBeenCalledWith('computer:assist', expect.any(Function))
  return tasks.on.mock.calls[0][1]
}

it('la marca breve solo dibuja el anillo en el punto recibido, sin botones ni texto del agente', async () => {
  const send = await openAssist('point')
  send({ type: 'teach', step: { id: '1', text: 'Guía' } })
  expect(document.body.classList.contains('on')).toBe(false)
  send({ type: 'point', x: 41, y: 27 })
  const ring = document.querySelector<HTMLElement>('.point-ring')
  expect(document.body.classList.contains('on')).toBe(true)
  expect(ring?.style.left).toBe('41px')
  expect(ring?.style.top).toBe('27px')
  expect(document.querySelector('button')).toBeNull()
  expect(document.body.textContent).toBe('')
  expect(tasks.invoke).not.toHaveBeenCalled()
})

it('la guía paso a paso conserva su botón Siguiente y descarta las marcas temporales', async () => {
  const send = await openAssist('teach')
  send({ type: 'point', x: 25, y: 50 })
  expect(document.querySelector('.point-ring')).toBeNull()
  send({ type: 'teach', step: { id: '2', text: 'Revisa este control' } })
  expect(document.querySelector('.teach-text')?.textContent).toBe('Revisa este control')
  document.querySelector<HTMLButtonElement>('.teach-next')?.click()
  expect(tasks.invoke).toHaveBeenCalledWith('computer:teachRespond', { id: '2', action: 'next' })
})
