// @vitest-environment jsdom
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { NO_AI_ERROR, friendlyError } from '@shared/ai-errors'
import { mount } from '../../../../test/dom-render'
import { ErrorDeEnvio } from '../../lib/conversation/errors'
import { ConversationAnnouncer } from './ConversationAnnouncer'
import { ErrorNotice } from './ErrorNotice'

const CAPTURE =
  'ProviderModelNotFoundError: Model not found: opencode-go/x. Did you mean: x?\n    at <anonymous> (/$bunfs/root/chunk.js:1:1)'

describe('ErrorNotice', () => {
  it('model-not-found: mensaje claro, botón de conectar y detalle plegado', () => {
    const html = renderToStaticMarkup(createElement(ErrorNotice, { error: { name: 'UnknownError', data: { message: CAPTURE } } }))
    expect(html).toContain('role="alert"')
    expect(html).toContain('El modelo elegido no está disponible')
    expect(html).toContain('Conectar una IA')
    expect(html).toContain('Ver detalle')
    expect(html).toContain('<details')
  })

  it('error propio de una línea: sin detalle ni botón', () => {
    const html = renderToStaticMarkup(createElement(ErrorNotice, { error: 'Se cayó' }))
    expect(html).toContain('Se cayó')
    expect(html).not.toContain('<details')
    expect(html).not.toContain('Conectar una IA')
  })

  it('sin IA: título propio y botón', () => {
    const html = renderToStaticMarkup(createElement(ErrorNotice, { error: NO_AI_ERROR, variant: 'chat' }))
    expect(html).toContain('Aún no conectaste ninguna IA')
    expect(html).toContain('Conectar una IA')
  })
})

it('límite gratuito sin statusCode: el detalle se abre y mantiene la redacción de secretos', () => {
  const html = renderToStaticMarkup(
    createElement(ErrorNotice, {
      error: { name: 'UnknownError', data: { message: 'Free usage limit reached. sk-abcdefghijklmnopqrstuvwxyz1234567890' } }
    })
  )
  expect(html).toMatch(/<details open=""/)
  expect(html).toContain('Free usage limit reached.')
  expect(html).not.toContain('sk-abcdefghijklmnopqrstuvwxyz1234567890')
})

it('la región de avisos anuncia la cuota del proveedor e ignora el cuerpo técnico', () => {
  const causa = { name: 'APIError', data: { statusCode: 429, message: 'Failure', responseBody: 'private diagnostic' } }
  const render = (error?: unknown) => createElement(ConversationAnnouncer, { busy: false, entries: [], error })
  const mounted = mount(render())
  try {
    mounted.rerender(render(new ErrorDeEnvio(causa)))
    expect(mounted.host.textContent).toContain(friendlyError(causa).message)
    expect(mounted.host.textContent).not.toContain('private diagnostic')
  } finally {
    mounted.unmount()
  }
})
