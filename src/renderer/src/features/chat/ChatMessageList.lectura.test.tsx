// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { click, mount, type Mounted } from '../../../../test/dom-render'
import { assistantMessage, textPart, toolPart, userMessage } from '../../../../test/fixtures/events'
import { DISPLAY_NAME } from '@shared/brand'
import { t } from '@shared/i18n'
import { subscribeAnnouncements } from '../../lib/announce'
import { Markdown } from '../../components/Markdown'
import { ChatMessageList } from './ChatMessageList'

vi.mock('../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

const user = { info: userMessage('u', 's'), parts: [textPart('p', 'u', 's', 'Revisar')] }
const reply = (text: string, id = 'a') => ({ info: assistantMessage(id, 's'), parts: [textPart('t', id, 's', text)] })
const table = '| Campo | Importe |\n| --- | ---: |\n| **Sur** | -42 |\n| [Norte](https://example.com) | =A1 |'
const code = '```ts\nconst total: number = 42\n```'
const writeText = vi.fn<(text: string) => Promise<void>>()
let view: Mounted
const surface = (platform: string): void => {
  Object.assign(window, { api: { platform } })
}
const copy = async (selector: string): Promise<void> => {
  await act(async () => view.q<HTMLButtonElement>(selector)!.click())
}

beforeEach(() => {
  document.documentElement.dataset.shell = 'desktop'
  surface('darwin')
  writeText.mockReset().mockResolvedValue(undefined)
  Object.assign(navigator, { clipboard: { writeText } })
})
afterEach(() => {
  view?.unmount()
  Reflect.deleteProperty(navigator, 'clipboard')
  Reflect.deleteProperty(window, 'api')
  delete document.documentElement.dataset.shell
})

describe('lectura de respuestas', () => {
  it.each(['win32', 'darwin'])('%s: la firma acompaña los pasos reales y hay una sola por turno', (platform) => {
    surface(platform)
    const read = toolPart('r', 'a', 's', 'read', {
      status: 'completed',
      input: { filePath: 'cambios.ts' },
      output: 'ok',
      title: 'cambios.ts',
      time: { start: 1000, end: 3000 }
    })
    view = mount(
      <ChatMessageList entries={[user, { info: assistantMessage('a', 's'), parts: [read] }, reply('Terminé.', 'b')]} busy={false} />
    )
    expect(view.qa('.reply-author')).toHaveLength(1)
    expect(view.q('.reply-heading .reply-author')?.textContent).toBe(DISPLAY_NAME)
    const steps = view.q('.reply-heading button')
    expect(steps?.textContent).toContain('1 paso')
    expect(steps?.getAttribute('aria-expanded')).toBe('false')
    click(steps)
    expect(steps?.getAttribute('aria-expanded')).toBe('true')
    expect(view.host.textContent).toContain('cambios.ts')
    expect(view.q('[data-reply-start]')).toBeNull()
  })

  it('conserva la fila durante el streaming y copia solo el Markdown, sin controles ni propuestas internas', async () => {
    view = mount(<ChatMessageList entries={[user]} busy />)
    view.rerender(<ChatMessageList entries={[user, reply('Hola')]} busy />)
    const row = view.q('[data-reply-start]')
    expect(row).not.toBeNull()
    view.rerender(<ChatMessageList entries={[user, reply('Hola, mundo')]} busy />)
    expect(view.q('[data-reply-start]')).toBe(row)
    const content = ['Hola, mundo', table, code].join('\n\n')
    view.rerender(<ChatMessageList entries={[user, reply(content + '\n\n```lazunox-memoria\n[]\n```')]} busy={false} />)
    expect(view.q('[data-reply-start]')).toBe(row)
    expect(view.q('[data-work-fold]')).toBeNull()
    await copy('button[aria-label="Copiar respuesta"]')
    expect(writeText).toHaveBeenCalledWith(content)
  })

  it('copia celdas, conserva signos y evita que el texto se interprete como fórmula', async () => {
    view = mount(<Markdown text={table} />)
    expect(view.q('th:last-child')?.style.textAlign).toBe('right')
    await copy('button[aria-label="Copiar tabla"]')
    expect(writeText).toHaveBeenCalledWith("Campo\tImporte\nSur\t-42\nNorte\t'=A1")
  })

  it('el ajuste de línea no modifica ni el código copiado ni los otros bloques', async () => {
    view = mount(<Markdown text={code + '\n\n' + code} />)
    const toggle = view.q('button[aria-pressed]')
    click(toggle)
    expect(toggle?.getAttribute('aria-pressed')).toBe('true')
    expect(view.qa('pre.code-wrapped')).toHaveLength(1)
    await copy('.code-block-header button[aria-label="Copiar"]')
    expect(writeText).toHaveBeenCalledWith('const total: number = 42\n')
  })

  it('avisa si el portapapeles falla y permite reintentar', async () => {
    const announce = vi.fn()
    const off = subscribeAnnouncements(announce)
    try {
      view = mount(<Markdown text={table} />)
      writeText.mockRejectedValueOnce(new Error('denegado'))
      await copy('.answer-table-copy')
      expect(announce).toHaveBeenCalledWith(expect.objectContaining({ tone: 'assertive', text: t('chat.msg.copyFailed') }))
      expect(view.q('.answer-table-copy')?.title).toBe(t('chat.msg.copyFailed'))
      await copy('.answer-table-copy')
      expect(view.q('.answer-table-copy')?.title).toBe(t('common.copied'))
    } finally {
      off()
    }
  })

  it('la superficie remota conserva las tablas y bloques originales', () => {
    surface('remote')
    view = mount(<ChatMessageList entries={[user, reply(table + '\n\n' + code)]} busy={false} />)
    expect(view.q('.markdown > table')).not.toBeNull()
    expect(view.q('.markdown > .code-block pre')).not.toBeNull()
    expect(view.q('.answer-table, .reply-author, .code-wrap-toggle, [data-reply-start]')).toBeNull()
  })
})
