import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { allEntries, assistantFull, userWithFile } from '../../../../../test/fixtures/entries'
import { stripDesk } from '../../../../../test/strip-desk'

// NO se importa el store real de Tareas (suscribe a useSessions al cargar): se sustituye por un
// stub mínimo para los módulos que lo arrastran (PermissionPrompt/actions/ProgressPanel/…).
vi.mock('./store', () => ({
  useTasks: Object.assign(() => undefined, { getState: () => ({}), setState: () => undefined, subscribe: () => () => undefined })
}))
vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

import { TaskConversation } from './TaskConversation'

describe('TaskConversation (render estático)', () => {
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
