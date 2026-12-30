import type { Message } from '@opencode-ai/sdk/v2/client'
import { describe, expect, it } from 'vitest'
import { lastAssistantFailed, errorAlreadyShown, ErrorDeEnvio } from './errors'

const asst = (error?: { name: string }): { info: Message } => ({
  info: { id: 'a', role: 'assistant', ...(error ? { error } : {}) } as unknown as Message
})

describe('lastAssistantFailed', () => {
  it('detecta un error en el último mensaje del asistente', () => {
    expect(lastAssistantFailed([asst({ name: 'APIError' })])).toBe(true)
  })
  it('ignora abortos, mensajes sin error y listas vacías', () => {
    expect(lastAssistantFailed([asst({ name: 'MessageAbortedError' })])).toBe(false)
    expect(lastAssistantFailed([asst()])).toBe(false)
    expect(lastAssistantFailed([])).toBe(false)
  })
})

it('un rechazo del nuevo envío es distinto aunque repita el error de la respuesta previa', () => {
  const causa = { name: 'APIError', data: { message: 'Overloaded', statusCode: 503 } }
  const historial = [asst(causa)]
  expect(errorAlreadyShown(historial, causa)).toBe(true)
  const envio = new ErrorDeEnvio(causa)
  expect(errorAlreadyShown(historial, envio)).toBe(false)
  expect(envio.cause).toBe(causa)
})

it('en los diagnósticos conserva solo el mensaje y omite el cuerpo de la respuesta', () => {
  const aviso = new ErrorDeEnvio({ name: 'APIError', data: { message: 'No se guardó.', responseBody: 'privado' } })
  expect(JSON.stringify(aviso)).toBe(JSON.stringify('No se guardó.'))
})
