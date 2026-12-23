/** La carpeta y la aprobación tienen funciones diferentes en el inicio. */
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

import { ScopePicker } from './ScopePicker'
import { TasksComposer } from './TasksComposer'

describe('Permisos de Overdrive', () => {
  it('inicio: una sola elección de permisos junto a la carpeta, sin la pareja de radios anterior', () => {
    const html = renderToStaticMarkup(<ScopePicker />)
    expect(html).not.toContain('radiogroup')
    expect(html).toContain('Elegir carpeta')
    expect(html).toContain('Solicitar aprobación')
    expect(html.match(/data-testid="auto-mode-chip"/g)).toHaveLength(1)
    expect(renderToStaticMarkup(<TasksComposer hero busy={false} onSend={() => undefined} />)).not.toContain('auto-mode-chip')
  })

  it('conversación: un único selector de permisos y ningún selector de alcance repetido', () => {
    const html = renderToStaticMarkup(<TasksComposer busy={false} onSend={() => undefined} />)
    expect(html.match(/data-testid="auto-mode-chip"/g)).toHaveLength(1)
    expect(html).not.toContain('data-testid="access-chip"')
  })

  it('con la carpeta ocupada bloquea ambos controles del inicio', () => {
    const html = renderToStaticMarkup(<ScopePicker disabled />)
    expect(html.match(/<button[^>]+disabled=""/g)).toHaveLength(2)
  })
})
