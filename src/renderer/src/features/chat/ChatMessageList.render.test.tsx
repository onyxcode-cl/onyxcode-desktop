import { ErrorDeEnvio } from '../../lib/conversation/errors'
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { ChatMessageList } from './ChatMessageList'
import { VIDEO_REMINDER_KEY } from '@shared/video-intent'
import { textPart, userMessage } from '../../../../test/fixtures/events'
import { allEntries, assistantFull, userWithFile } from '../../../../test/fixtures/entries'
import { stripDesk } from '../../../../test/strip-desk'

describe('ChatMessageList (render estático)', () => {
  it('un envío sin confirmar no ofrece repetir el pedido anterior desde el aviso', () => {
    const render = (error: string | Error) =>
      renderToStaticMarkup(<ChatMessageList entries={[userWithFile, assistantFull]} busy={false} error={error} onRetry={() => undefined} />)
    const fallo = 'No se pudo guardar el pedido nuevo'
    expect(render(fallo)).toContain('>Reintentar<')
    const html = render(new ErrorDeEnvio(fallo))
    expect(html).toContain(fallo)
    expect(html).not.toContain('>Reintentar<')
  })

  it('F8-B629 no ofrece reenviar el pedido anterior cuando falla una compactación manual', () => {
    const sessionID = userWithFile.info.sessionID
    const compact = {
      info: userMessage('m5', sessionID),
      parts: [{ id: 'p5', sessionID, messageID: 'm5', type: 'compaction' as const, auto: false }]
    }
    const html = renderToStaticMarkup(
      <ChatMessageList entries={[userWithFile, assistantFull, compact]} busy={false} error="Fallo al resumir" onRetry={() => undefined} />
    )
    expect(html).toContain('Fallo al resumir')
    expect(html).not.toContain('>Reintentar<')
    expect(html).not.toContain('aria-label="Reintentar"')
  })

  it('F8-B629 oculta Reintentar tras el fallo de un recordatorio de video', () => {
    const id = userWithFile.info.sessionID
    const reminder = {
      info: userMessage('m2', id),
      parts: [textPart('p2', 'm2', id, 'aviso', { metadata: { lazunox: VIDEO_REMINDER_KEY } })]
    }
    const html = renderToStaticMarkup(
      <ChatMessageList entries={[userWithFile, reminder, assistantFull]} busy={false} error="Fallo" onRetry={() => undefined} />
    )
    expect(html).toContain('Fallo')
    expect(html).not.toContain('>Reintentar<')
    expect(html).not.toContain('aria-label="Reintentar"')
  })

  it('conversación completa: usuario con archivo, reasoning, tools, error y abortado', () => {
    expect(stripDesk(renderToStaticMarkup(<ChatMessageList entries={allEntries} busy={false} />))).toMatchSnapshot()
  })
  it('ocupado con la última respuesta en curso', () => {
    expect(stripDesk(renderToStaticMarkup(<ChatMessageList entries={[userWithFile, assistantFull]} busy={true} />))).toMatchSnapshot()
  })
  it('con error de sesión y botón de reintentar', () => {
    const html = renderToStaticMarkup(
      <ChatMessageList entries={[userWithFile, assistantFull]} busy={false} error="Falló la conexión" onRetry={() => undefined} />
    )
    expect(html).toContain('Falló la conexión')
    expect(stripDesk(html)).toMatchSnapshot()
  })
})
