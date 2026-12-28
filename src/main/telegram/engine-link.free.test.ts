import { turnOrigins } from '../opencode/turn-origin'
import { getLang, setLang } from '@shared/i18n'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createEngineLink, describeEngineError, toEngineMessage } from './engine-link'

const client = vi.hoisted(() => ({
  config: { providers: vi.fn() },
  session: { promptAsync: vi.fn(async () => ({})) }
}))
vi.mock('@opencode-ai/sdk/v2/client', () => ({ createOpencodeClient: () => client }))

const ids = { providerID: 'opencode', modelID: 'gratuito' }
const model = { ...ids, freeOnly: true as const }
const metadata = { lazunox_free_only: true }
const engine = createEngineLink({
  getConnection: async () => ({ baseUrl: 'http://localhost', authorization: '', username: 'test', chatDirectory: '/chat' })
})

describe('turnos gratuitos desde Telegram', () => {
  beforeEach(() => vi.clearAllMocks())

  it('recupera la preferencia solo de los metadatos del texto, sin exponerlos en el mensaje', () => {
    const info = { id: 'm', role: 'user', model: ids }
    const part = { type: 'text', text: 'Hola', metadata }
    const parsed = toEngineMessage({ info, parts: [part] })
    expect(parsed?.model).toEqual(model)
    expect(parsed?.parts[0]).not.toHaveProperty('metadata')
    expect(toEngineMessage({ info, parts: [null, { type: 'text', text: JSON.stringify(metadata) }] })?.model).toEqual(ids)
    expect(toEngineMessage({ info, parts: [{ type: 'file', metadata }] })?.model).toEqual(ids)
  })

  it('consulta cada tarifa y no envía el mensaje si el catálogo desaparece o el modelo ya cobra', async () => {
    const rates = (input: number) => ({
      data: { providers: [{ id: ids.providerID, models: { gratuito: { cost: { input, output: 0 } } } }] }
    })
    client.config.providers.mockResolvedValueOnce(rates(0)).mockResolvedValueOnce(rates(1)).mockRejectedValueOnce(new Error('sin catálogo'))
    const send = () => engine.prompt('/proj', 's', { model, agent: 'build', text: 'Sigue', files: [] })
    await send()
    expect(client.config.providers).toHaveBeenCalledWith({ directory: '/proj' })
    expect(client.session.promptAsync).toHaveBeenCalledWith({
      directory: '/proj',
      sessionID: 's',
      messageID: expect.stringMatching(/^msg_/),
      agent: 'build',
      model: ids,
      parts: [{ type: 'text', text: 'Sigue', metadata }]
    })
    const { messageID } = (client.session.promptAsync.mock.calls as unknown as [[{ messageID: string }]])[0][0]
    expect(turnOrigins.has('s', messageID)).toBe(true)
    await expect(send()).rejects.toMatchObject({ reason: 'failed' })
    await expect(send()).rejects.toMatchObject({ reason: 'failed' })
    expect(client.session.promptAsync).toHaveBeenCalledTimes(1)
  })

  it('un adjunto sin texto conserva la restricción en una parte ignorada por el modelo', async () => {
    const file = { filename: 'ejemplo.txt', mime: 'text/plain', url: 'data:text/plain,hola' }
    client.config.providers.mockResolvedValueOnce({
      data: { providers: [{ id: ids.providerID, models: { gratuito: { cost: { input: 0, output: 0 } } } }] }
    })
    await engine.prompt('/chat', 's', { model, agent: 'chat', text: '', files: [file] })
    expect(client.session.promptAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        model: ids,
        parts: [
          { type: 'file', ...file },
          { type: 'text', text: '', synthetic: true, ignored: true, metadata }
        ]
      })
    )
  })
})

it('el bloqueo de «solo gratis» llega a Telegram en el idioma de la app', () => {
  const message = 'Lazunox no envió la solicitud: no pudo actualizar las tarifas y no sabe si este modelo sigue siendo gratuito.'
  const before = getLang()
  try {
    setLang('en')
    expect(describeEngineError({ name: 'UnknownError', data: { message } })).toMatch(/could not update prices/)
    expect(describeEngineError({ name: 'UnknownError', data: { message: 'otro fallo' } })).toBe('otro fallo')
  } finally {
    setLang(before)
  }
})
