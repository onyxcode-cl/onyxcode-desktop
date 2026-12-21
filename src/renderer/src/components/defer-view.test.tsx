// @vitest-environment jsdom
import { click, mount } from '../../../test/dom-render'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { ErrorBoundary } from './ErrorBoundary'
import { deferView } from './defer-view'

vi.mock('../lib/report-problems', () => ({ reportProblem: vi.fn() }))

it('espera hasta abrir el panel, permite reintentar un fallo y reutiliza la vista con las propiedades actuales', async () => {
  const load = vi.fn(async () => ({ title }: { title: string }) => <div>{title}</div>)
  load.mockRejectedValueOnce(new Error('fallo transitorio de carga'))
  const Panel = deferView(load)
  const screen = (title: string): React.JSX.Element => (
    <ErrorBoundary>
      <Panel title={title} />
    </ErrorBoundary>
  )
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const ui = mount(<div />)
  try {
    expect(load).not.toHaveBeenCalled()
    await act(async () => ui.rerender(screen('Sesiones')))
    expect(load).toHaveBeenCalledTimes(1)
    const retry = ui.qa('button').find((el) => el.textContent === 'Reintentar')
    expect(retry).toBeDefined()
    await act(async () => click(retry!))
    expect(load).toHaveBeenCalledTimes(2)
    expect(ui.host.textContent).toBe('Sesiones')
    ui.rerender(<div />)
    ui.rerender(screen('Proyectos'))
    expect(ui.host.textContent).toBe('Proyectos')
    expect(load).toHaveBeenCalledTimes(2)
  } finally {
    ui.unmount()
    log.mockRestore()
  }
})
