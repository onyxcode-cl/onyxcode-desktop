/**
 * Calidad T2 · H2/M2/M10: «Reintentar» y «Editar y reintentar» deshacen la conversación (`session.revert`) y reenvían
 * las partes del mensaje de usuario sin duplicarlo ni perder adjuntos; «Compactar» resume con `session.summarize`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpencodeClient } from '../../lib/opencode'
import { assistantMessage, makeChatSession, textPart, userMessage } from '../../../../test/fixtures/events'

vi.mock('../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

const CHAT = '/data/chat-workspace'
const FILE = { id: 'prt_f', type: 'file', mime: 'image/png', filename: 'a.png', url: 'data:image/png;base64,AAAA' }

async function setup(opts: { promptAsync?: () => Promise<unknown> } = {}) {
  const calls: string[] = []
  const session = {
    create: vi.fn(async () => ({ data: makeChatSession('c3', CHAT) })),
    delete: vi.fn(async () => ({ data: true })),
    revert: vi.fn(
      async (p: { messageID: string }) => (
        calls.push(`revert:${p.messageID}`),
        { data: makeChatSession('c1', CHAT, { revert: { messageID: p.messageID } }) }
      )
    ),
    unrevert: vi.fn(async () => (calls.push('unrevert'), { data: makeChatSession('c1', CHAT) })),
    promptAsync: vi.fn(async (_p: unknown) => (calls.push('prompt'), opts.promptAsync ? opts.promptAsync() : { data: undefined })),
    abort: vi.fn(async () => ({ data: true })),
    status: vi.fn(async () => ({ data: {} })),
    summarize: vi.fn(async () => ({ data: true })),
    messages: vi.fn(async () => ({ data: [] }))
  }
  const { useServer } = await import('../../stores/server')
  useServer.setState({
    client: { session } as unknown as OpencodeClient,
    connection: { baseUrl: 'http://x', authorization: 'a', chatDirectory: CHAT } as never
  })
  const aiGate = await import('../../lib/ai-gate')
  vi.spyOn(aiGate, 'currentAiGate').mockReturnValue({ effective: { providerID: 'p', modelID: 'm' }, gate: { blocked: false } } as never)
  const { useSessions } = await import('../../stores/sessions')
  const { useChat } = await import('./store')
  useSessions.getState().upsertSession(makeChatSession('c1', CHAT))
  useSessions.setState({
    loaded: { c1: true },
    messages: {
      c1: [
        { info: userMessage('m1', 'c1'), parts: [textPart('p1', 'm1', 'c1', 'primero')] },
        { info: assistantMessage('m2', 'c1'), parts: [textPart('p2', 'm2', 'c1', 'resp 1')] },
        { info: userMessage('m3', 'c1'), parts: [textPart('p3', 'm3', 'c1', 'segundo'), FILE as never] },
        { info: assistantMessage('m4', 'c1', { error: { name: 'APIError', data: { message: 'x', statusCode: 429 } } as never }), parts: [] }
      ]
    }
  })
  useChat.getState().setActive('c1')
  const actions = await import('./actions')
  return { session, useSessions, useChat, useServer, calls, ...actions }
}

beforeEach(() => {
  vi.resetModules()
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('retryChat', () => {
  it('revierte hasta el último mensaje del usuario y reenvía texto y adjuntos (un solo mensaje, sin duplicar)', async () => {
    const { session, useSessions, calls, retryChat } = await setup()
    expect(await retryChat('c1')).toBe(true)
    expect(calls).toEqual(['revert:m3', 'prompt'])
    const parts = (session.promptAsync.mock.calls[0][0] as { parts: unknown[] }).parts
    expect(parts).toEqual([
      { type: 'text', text: 'segundo' },
      { type: 'file', mime: 'image/png', filename: 'a.png', url: FILE.url }
    ])
    // Lo posterior (y el propio mensaje, que el motor vuelve a crear) ya no está en pantalla.
    expect(useSessions.getState().messages['c1'].map((e) => e.info.id)).toEqual(['m1', 'm2'])
  })

  it('tras un bloqueo de «solo gratis», el reenvío conserva la marca', async () => {
    const { session, useServer, retryChat } = await setup()
    const aiGate = await import('../../lib/ai-gate')
    const model = { providerID: 'p', modelID: 'm', freeOnly: true as const }
    vi.mocked(aiGate.currentAiGate).mockReturnValue({ effective: model, gate: { blocked: false } } as never)
    const providers = vi.fn(async () => ({ data: { providers: [{ id: 'p', models: { m: { cost: { input: 0, output: 0 } } } }] } }))
    useServer.setState({ client: { session, config: { providers } } as unknown as OpencodeClient })
    expect(await retryChat('c1')).toBe(true)
    expect(session.promptAsync.mock.calls[0][0]).toMatchObject({
      parts: [{ type: 'text', text: 'segundo', metadata: { lazunox_free_only: true } }, { type: 'file' }]
    })
  })

  it('mantiene la conversación de origen aunque se abra otra mientras se espera revert', async () => {
    const { session, retryChat, useSessions, useChat } = await setup()
    const { setDraft, getDraft } = await import('../../stores/drafts')
    const second = makeChatSession('c2', CHAT)
    useSessions.getState().upsertSession(second)
    setDraft('chat:c2', 'borrador de c2')
    setDraft('chat-att:c2', [FILE])
    const gate = Promise.withResolvers<void>()
    const beforeRevert = session.revert.getMockImplementation()!
    session.revert.mockImplementationOnce(async (params) => {
      await gate.promise
      return beforeRevert(params)
    })
    const sending = retryChat('c1')
    await vi.waitFor(() => expect(session.revert).toHaveBeenCalled())
    useChat.getState().setActive('c2')
    gate.resolve()

    expect(await sending).toBe(true)
    expect(session.promptAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionID: 'c1',
        directory: CHAT,
        parts: expect.arrayContaining([expect.objectContaining({ text: 'segundo' }), expect.objectContaining({ filename: FILE.filename })])
      })
    )
    expect(useChat.getState().activeSessionId).toBe('c2')
    expect(useSessions.getState().sessions.c2).toBe(second)
    expect(getDraft('chat:c2', '')).toBe('borrador de c2')
    expect(getDraft('chat-att:c2', [])).toEqual([FILE])
  })

  it('si se reemplaza la conexión durante revert, deshace el recorte en el cliente original', async () => {
    const { session, retryChat, useServer } = await setup()
    const gate = Promise.withResolvers<void>()
    const beforeRevert = session.revert.getMockImplementation()!
    session.revert.mockImplementationOnce(async (params) => {
      await gate.promise
      return beforeRevert(params)
    })
    const sending = retryChat('c1')
    const rejected = expect(sending).rejects.toThrow()
    await vi.waitFor(() => expect(session.revert).toHaveBeenCalled())
    const nextPrompt = vi.fn()
    useServer.setState({ client: { session: { promptAsync: nextPrompt } } as never })
    gate.resolve()

    await rejected
    expect(session.promptAsync).not.toHaveBeenCalled()
    expect(nextPrompt).not.toHaveBeenCalled()
    expect(session.unrevert).toHaveBeenCalledWith({ sessionID: 'c1', directory: CHAT })
    expect(session.messages).toHaveBeenCalledWith({ sessionID: 'c1', directory: CHAT })
  })

  it('envía un PDF convertido a la conversación elegida antes de empezar la conversión', async () => {
    const { session, sendChatMessage, useChat } = await setup()
    const { useProviders } = await import('../../stores/providers')
    const pdf = await import('../../lib/pdf-pages')
    useProviders.setState({ providers: [{ id: 'p', models: { m: { capabilities: { input: { text: true } } } } }] as never })
    const gate = Promise.withResolvers<Awaited<ReturnType<typeof pdf.pdfToText>>>()
    const convert = vi.spyOn(pdf, 'pdfToText').mockReturnValueOnce(gate.promise)
    const sending = sendChatMessage('leer', [{ mime: 'application/pdf', filename: 'a.pdf', url: 'data:application/pdf;base64,AAAA' }])
    await vi.waitFor(() => expect(convert).toHaveBeenCalled())
    useChat.getState().setActive('c2')
    gate.resolve({
      ok: true,
      parts: [{ mime: 'text/plain', filename: 'a.txt', url: 'data:text/plain;base64,AAAA' }],
      truncated: false
    } as never)

    expect(await sending).toBe(true)
    expect(session.promptAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionID: 'c1',
        parts: [expect.objectContaining({ text: 'leer' }), expect.objectContaining({ filename: 'a.txt' })]
      })
    )
  })

  it('un mensaje solo con adjunto se reenvía sin bloque de texto vacío', async () => {
    const { session, useSessions, retryChat } = await setup()
    useSessions.setState((s) => ({
      messages: { c1: [...s.messages['c1'].slice(0, 2), { info: userMessage('m5', 'c1'), parts: [FILE as never] }] }
    }))
    expect(await retryChat('c1')).toBe(true)
    expect((session.promptAsync.mock.calls[0][0] as { parts: { type: string }[] }).parts.map((p) => p.type)).toEqual(['file'])
  })

  it('una respuesta perdida al iniciar un chat no borra la conversación en el servidor', async () => {
    const { session, useSessions, useChat, sendChatMessage } = await setup({
      promptAsync: async () => {
        throw new Error('sin red')
      }
    })
    useChat.getState().setActive(null)
    await expect(sendChatMessage('primer mensaje')).rejects.toThrow('sin red')
    expect(session.delete).not.toHaveBeenCalled()
    expect(useSessions.getState().sessions.c3).toBeDefined()
    expect(useSessions.getState().status.c3).toBe('idle')
    expect(useChat.getState().activeSessionId).toBeNull()
  })

  it('si el motor rechaza el envío deshace el revert y recarga (no deja la conversación recortada)', async () => {
    const { session, calls, retryChat } = await setup({ promptAsync: async () => ({ error: { message: 'boom' } }) })
    expect(await retryChat('c1')).toBe(false)
    expect(calls).toEqual(['revert:m3', 'prompt', 'unrevert'])
    expect(session.messages).toHaveBeenCalled()
  })

  it('sin mensajes de usuario no hace nada', async () => {
    const { session, useSessions, retryChat } = await setup()
    useSessions.setState({ messages: { c1: [] } })
    expect(await retryChat('c1')).toBe(false)
    expect(session.revert).not.toHaveBeenCalled()
  })
})

describe('resendFromMessage (editar y reintentar)', () => {
  it('editar un mensaje antiguo descarta lo posterior y envía el texto editado con los adjuntos de ese mensaje', async () => {
    const { session, useSessions, resendFromMessage } = await setup()
    expect(await resendFromMessage('c1', 'm1', '  primero editado ')).toBe(true)
    expect(session.revert).toHaveBeenCalledWith(expect.objectContaining({ messageID: 'm1' }))
    expect((session.promptAsync.mock.calls[0][0] as { parts: unknown[] }).parts).toEqual([{ type: 'text', text: 'primero editado' }])
    expect(useSessions.getState().messages['c1']).toEqual([])
  })

  it('si la conversación está ocupada la detiene antes de revertir', async () => {
    const { session, useSessions, resendFromMessage } = await setup()
    useSessions.getState().setStatus('c1', 'busy')
    await resendFromMessage('c1', 'm3', 'otra cosa')
    expect(session.abort).toHaveBeenCalled()
  })
})

describe('compactChat', () => {
  it('bloquea envíos y reintentos desde el POST manual, antes de recibir eventos', async () => {
    const { session, compactChat, sendChatMessage, retryChat } = await setup()
    const compact = await import('../../lib/compactacion')
    const done = Promise.withResolvers<{ data: boolean }>()
    session.summarize.mockReturnValueOnce(done.promise)
    const pending = compactChat('c1')
    expect(compact.faseCompactacion('c1')).toBe('activa')
    expect(await sendChatMessage('nuevo')).toBe(false)
    expect(await retryChat('c1')).toBe(false)
    expect(session.abort).not.toHaveBeenCalled()
    expect(session.promptAsync).not.toHaveBeenCalled()
    done.resolve({ data: true })
    await pending
    expect(compact.faseCompactacion('c1')).toBeUndefined()
  })

  it.each([true, false])('espera al motor antes de enviar y revisa si sigue seleccionada la conversación (%s)', async (same) => {
    const { session, sendChatMessage, useChat } = await setup()
    const compact = await import('../../lib/compactacion')
    const done = Promise.withResolvers<boolean>()
    const phase = vi.spyOn(compact, 'faseCompactacion').mockReturnValue('pausada')
    const prepare = vi.spyOn(compact, 'prepararEnvioCompactado').mockReturnValue(done.promise)
    const sending = sendChatMessage('continúa', [FILE])
    expect(prepare).toHaveBeenCalledWith('c1')
    expect(session.promptAsync).not.toHaveBeenCalled()
    if (!same) useChat.getState().setActive('c2')
    phase.mockReturnValue(undefined)
    done.resolve(true)
    expect(await sending).toBe(same)
    expect(session.promptAsync).toHaveBeenCalledTimes(same ? 1 : 0)
    if (same) {
      expect(session.promptAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionID: 'c1',
          parts: [expect.objectContaining({ text: 'continúa' }), expect.objectContaining({ url: FILE.url })]
        })
      )
    }
  })

  it('resume con session.summarize y deja la conversación ocupada hasta el evento de fin', async () => {
    const { session, useSessions, compactChat } = await setup()
    useSessions.getState().setError('c1', { name: 'ContextOverflowError', data: { message: 'x' } } as never)
    await compactChat('c1')
    expect(session.summarize).toHaveBeenCalledWith(expect.objectContaining({ sessionID: 'c1', providerID: 'p', modelID: 'm' }))
    expect(useSessions.getState().errors['c1']).toBeNull()
    expect(useSessions.getState().status['c1']).toBe('busy')
  })

  it('si falla vuelve a idle con el error', async () => {
    const { session, useSessions, compactChat } = await setup()
    session.summarize.mockResolvedValueOnce({ error: { message: 'no' } } as never)
    await compactChat('c1')
    expect(useSessions.getState().status['c1']).toBe('idle')
    expect(useSessions.getState().errors['c1']).toBeTruthy()
  })
})
