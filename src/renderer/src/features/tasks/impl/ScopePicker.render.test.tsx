/** La carpeta y la aprobación tienen funciones diferentes en el inicio. */
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

import { Home } from './Home'
import { ScopePicker } from './ScopePicker'
import { TasksComposer } from './TasksComposer'

describe('Permisos de Overdrive', () => {
  it('inicio: una sola elección de permisos, en la caja de escribir, sin la pareja de radios anterior', () => {
    const picker = renderToStaticMarkup(<ScopePicker />)
    expect(picker).toContain('Elegir carpeta')
    expect(picker).not.toContain('auto-mode-chip')
    const html = renderToStaticMarkup(<Home onSend={async () => undefined} sendError={null} folderBusy={false} />)
    expect(html).not.toContain('radiogroup')
    expect(html).toContain('Elegir carpeta')
    expect(html).toContain('Solicitar aprobación')
    expect(html.match(/data-testid="auto-mode-chip"/g)).toHaveLength(1)
  })

  it('conversación: un único selector de permisos y ningún selector de alcance repetido', () => {
    const html = renderToStaticMarkup(<TasksComposer busy={false} onSend={() => undefined} />)
    expect(html.match(/data-testid="auto-mode-chip"/g)).toHaveLength(1)
    expect(html).not.toContain('data-testid="access-chip"')
  })

  it('con la carpeta ocupada bloquea ambos controles del inicio', () => {
    expect(renderToStaticMarkup(<ScopePicker disabled />).match(/<button[^>]+disabled=""/g)).toHaveLength(1)
    const chip = (folderBusy: boolean): string =>
      renderToStaticMarkup(<Home onSend={async () => undefined} sendError={null} folderBusy={folderBusy} />).match(
        /data-testid="auto-mode-chip".*?<button[^>]*>|<button[^>]*data-testid="auto-mode-chip"[^>]*>/s
      )![0]
    expect(chip(true)).toContain('disabled=""')
    expect(chip(false)).not.toContain('disabled=""')
  })
})
