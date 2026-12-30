import { ErrorDeEnvio } from '../../../lib/conversation/errors'
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { allEntries, assistantFull, userWithFile } from '../../../../../test/fixtures/entries'
import { textPart, userMessage } from '../../../../../test/fixtures/events'
import { VIDEO_REMINDER_KEY } from '@shared/video-intent'
import { stripDesk } from '../../../../../test/strip-desk'

// NO se importa el store real de Tareas (suscribe a useSessions al cargar): se sustituye por un
// stub mínimo para los módulos que lo arrastran (PermissionPrompt/actions/ProgressPanel/…).
vi.mock('./store', () => ({
  useTasks: Object.assign(() => undefined, { getState: () => ({}), setState: () => undefined, subscribe: () => () => undefined })
}))
vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

import { TaskConversation } from './TaskConversation'

describe('TaskConversation (render estático)', () => {
  it('un envío sin confirmar no ofrece repetir el pedido anterior desde el aviso', () => {
    const render = (error: string | Error) =>
      renderToStaticMarkup(
        <TaskConversation
          entries={[userWithFile, assistantFull]}
          permissions={[]}
          busy={false}
          taskId={userWithFile.info.sessionID}
          error={error}
        />
      )
    const fallo = 'No se pudo guardar el pedido nuevo'
    expect(render(fallo)).toContain('>Reintentar<')
    const html = render(new ErrorDeEnvio(fallo))
    expect(html).toContain(fallo)
    expect(html).not.toContain('>Reintentar<')
  })

  it('F8-B629 ofrece reintentar el pedido tras un aviso y evita el pedido anterior si el último solo tenía adjuntos', () => {
    const id = userWithFile.info.sessionID
    const note = { info: userMessage('m5', id), parts: [textPart('p5', 'm5', id, 'continúa', { synthetic: true })] }
    const file = { info: userMessage('m4', id), parts: userWithFile.parts.filter((p) => p.type === 'file') }
    const retry = (entries: (typeof userWithFile)[]) =>
      renderToStaticMarkup(<TaskConversation entries={entries} busy={false} permissions={[]} taskId={id} error="Fallo" />).includes(
        '>Reintentar<'
      )
    expect(retry([userWithFile, note])).toBe(true)
    expect(retry([userWithFile, file, note])).toBe(false)
    const reminder = {
      info: userMessage('m6', id),
      parts: [textPart('p6', 'm6', id, 'aviso', { metadata: { lazunox: VIDEO_REMINDER_KEY } })]
    }
    expect(retry([userWithFile, reminder, note])).toBe(false)
    expect(retry([note])).toBe(false)
  })

  it('conversación completa', () => {
    expect(stripDesk(renderToStaticMarkup(<TaskConversation entries={allEntries} busy={false} permissions={[]} />))).toMatchSnapshot()
  })
  it('mientras espera una respuesta mantiene la pregunta y no muestra «Pensando»', () => {
    const html = renderToStaticMarkup(
      <TaskConversation entries={[userWithFile]} busy waitingForReply permissions={[]} footer={<p>Pregunta pendiente</p>} />
    )
    expect(html).toContain('Pregunta pendiente')
    expect(html).not.toContain('working-card')
  })
  it('ocupado con error y footer', () => {
    const html = renderToStaticMarkup(
      <TaskConversation entries={[userWithFile, assistantFull]} busy error="Fallo" permissions={[]} footer={<p>pie</p>} taskId="t1" />
    )
    expect(html).toContain('pie')
    expect(stripDesk(html)).toMatchSnapshot()
  })
})

const QUOTA = {
  name: 'APIError' as const,
  data: {
    message: 'Provider allowance exhausted for this account',
    statusCode: 429,
    isRetryable: false,
    responseBody: '{"error":"usage_limit_reached"}'
  }
}

it.each(['session', 'assistant'])('cuota terminal (%s): detalle del proveedor visible una sola vez', (source) => {
  const entries = source === 'assistant' ? [{ ...assistantFull, info: { ...assistantFull.info, error: QUOTA } }] : [userWithFile]
  const html = renderToStaticMarkup(<TaskConversation busy={false} permissions={[]} entries={entries} error={QUOTA} />)
  expect(html).toContain('role="alert"')
  expect(html).toMatch(/<details open=""/)
  expect(html).toContain(QUOTA.data.message)
  expect(html.match(/Provider allowance exhausted/g)).toHaveLength(1)
})
