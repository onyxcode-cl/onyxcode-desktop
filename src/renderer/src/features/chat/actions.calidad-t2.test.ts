/**
 * Calidad T2 · H2/M2/M10: «Reintentar» y «Editar y reintentar» deshacen la conversación (`session.revert`) y reenvían
 * las partes del mensaje de usuario sin duplicarlo ni perder adjuntos; «Compactar» resume con `session.summarize`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SHELL_BG_WAKE_HEAD, SHELL_BG_WAKE_KEY } from '@shared/shell-bg-wake-marker'
import { VIDEO_REMINDER_KEY } from '@shared/video-intent'
import { ELEMENT_MARKER } from '../browser/element-context'
import type { OpencodeClient } from '../../lib/opencode'
import { assistantMessage, makeChatSession, textPart, userMessage } from '../../../../test/fixtures/events'

vi.mock('../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

const CHAT = '/data/chat-workspace'
const FILE = { id: 'prt_f', type: 'file', mime: 'image/png', filename: 'a.png', url: 'data:image/png;base64,AAAA' }

async function setup(opts: { promptAsync?: () => Promise<unknown> } = {}) {
  const calls: string[] = []
  const session = {
    get: vi.fn(async () => ({ data: makeChatSession('c1', CHAT) })),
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
  it('F8-B629 si falla Compactar después de una respuesta completa, no deshace ni repite el pedido', async () => {
    const { useSessions, retryChat, session } = await setup()
    const compact = { id: 'p5', messageID: 'm5', sessionID: 'c1', type: 'compaction' as const, auto: false }
    const summary = assistantMessage('m6', 'c1', { summary: true, parentID: 'm5', error: { name: 'UnknownError', data: { message: 'x' } } })
    useSessions.setState((s) => ({
      messages: {
        c1: [...s.messages.c1.slice(0, 2), { info: userMessage('m5', 'c1'), parts: [compact] }, { info: summary, parts: [] }]
      }
    }))
    const history = useSessions.getState().messages.c1
    expect(await retryChat('c1')).toBe(false)
    expect(session.revert).not.toHaveBeenCalled()
    expect(session.promptAsync).not.toHaveBeenCalled()
    expect(useSessions.getState().messages.c1).toBe(history)
  })

  it.each([
    ['aviso activo', 'trabajo terminado', { metadata: { lazunox: SHELL_BG_WAKE_KEY } }],
    ['recordatorio', 'revisa el video', { metadata: { lazunox: VIDEO_REMINDER_KEY } }],
    ['encabezado ambiguo', SHELL_BG_WAKE_HEAD, {}],
    ['elemento sin texto', ELEMENT_MARKER, { synthetic: true }]
  ] as const)('F8-B629 conserva el pedido ya terminado ante un %s', async (_, value, extra) => {
    const { useSessions, retryChat, session } = await setup()
    const entry = { info: userMessage('m5', 'c1'), parts: [textPart('p5', 'm5', 'c1', value, extra)] }
    useSessions.setState((s) => ({ messages: { c1: [...s.messages.c1, entry, { info: assistantMessage('m6', 'c1'), parts: [] }] } }))
    const history = useSessions.getState().messages.c1
    expect(await retryChat('c1')).toBe(false)
    expect(session.abort).not.toHaveBeenCalled()
    expect(session.revert).not.toHaveBeenCalled()
    expect(session.promptAsync).not.toHaveBeenCalled()
    expect(useSessions.getState().messages.c1).toBe(history)
  })

  it('F8-B629 recupera el pedido y su archivo tras una respuesta vacía y otra continuación interna', async () => {
    const { session, useSessions, calls, retryChat } = await setup()
    useSessions.setState((s) => ({
      messages: {
        c1: [
          ...s.messages.c1,
          { info: userMessage('m5', 'c1'), parts: [textPart('p5', 'm5', 'c1', 'continúa', { synthetic: true })] },
          {
            info: userMessage('m6', 'c1'),
            parts: [textPart('p6', 'm6', 'c1', 'aviso', { synthetic: true, metadata: { lazunox_respuesta_vacia: 'aviso' } })]
          },
          { info: assistantMessage('m7', 'c1'), parts: [] }
        ]
      }
    }))
    expect(await retryChat('c1')).toBe(true)
    expect(calls).toEqual(['revert:m3', 'prompt'])
    expect(session.promptAsync.mock.calls[0][0]).toMatchObject({
      sessionID: 'c1',
      parts: [
        { type: 'text', text: 'segundo' },
        { type: 'file', url: FILE.url }
      ]
    })
  })

  it('F8-B629 nunca reenvía un pedido de otra sesión ni una continuación sola', async () => {
    const { session, useSessions, retryChat } = await setup()
    const note = { info: userMessage('m7', 'c1'), parts: [textPart('p7', 'm7', 'c1', 'continúa', { synthetic: true })] }
    const other = { info: userMessage('m6', 'c2'), parts: [textPart('p6', 'm6', 'c2', 'otro')] }
    useSessions.setState({ messages: { c1: [note], c2: [other] } })
    expect(await retryChat('c1')).toBe(false)
    useSessions.setState({ messages: { c1: [other, note] } })
    expect(await retryChat('c1')).toBe(false)
    expect(session.revert).not.toHaveBeenCalled()
    expect(session.promptAsync).not.toHaveBeenCalled()
  })

  it.each(['propio', 'otro', 'sin recorte', 'previo', 'otro id', 'rechazo HTTP'])(
    'si se pierde el acuse de revert solo recupera el recorte propio y nuevo (%s)',
    async (caso) => {
      const { session, retryChat, useSessions } = await setup()
      const destino = caso === 'otro' ? 'm1' : 'm3'
      const recorte = caso === 'sin recorte' ? {} : { revert: { messageID: destino } }
      const fresh = makeChatSession('c1', CHAT, recorte)
      if (caso === 'previo') {
        useSessions.getState().upsertSession(fresh)
      }
      session.get.mockResolvedValueOnce({ data: caso === 'otro id' ? { ...fresh, id: 'distinta' } : fresh })
      if (caso === 'rechazo HTTP')
        session.revert.mockResolvedValueOnce({ error: { message: 'rechazado' }, response: { ok: false, status: 403 } } as never)
      else session.revert.mockRejectedValueOnce(new Error('sin red'))
      await expect(retryChat('c1')).rejects.toThrow()
      expect(session.promptAsync).not.toHaveBeenCalled()
      expect(session.unrevert).toHaveBeenCalledTimes(caso === 'propio' ? 1 : 0)
      if (caso === 'propio')
        expect(session.unrevert).toHaveBeenCalledWith(
          { sessionID: 'c1', directory: CHAT },
          expect.objectContaining({ signal: expect.any(AbortSignal) })
        )
    }
  )
  it.each(['revert', 'lectura'])('libera el reintento ante un bloqueo de %s aunque el transporte ignore la cancelación', async (etapa) => {
    const { session, retryChat } = await setup()
    vi.useFakeTimers()
    try {
      if (etapa === 'revert') session.revert.mockReturnValueOnce(new Promise(() => {}))
      else {
        session.revert.mockRejectedValueOnce(new Error('sin red'))
        session.get.mockReturnValueOnce(new Promise(() => {}))
      }
      const fin = vi.fn()
      const first = retryChat('c1').catch(fin)
      await vi.advanceTimersByTimeAsync(63001)
      expect(fin).toHaveBeenCalledOnce()
      await first
      expect(session.promptAsync).not.toHaveBeenCalled()
      expect(session.unrevert).not.toHaveBeenCalled()
      expect(await retryChat('c1')).toBe(true)
      expect(session.revert).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('un doble clic en Reintentar ejecuta un solo revert y un solo prompt', async () => {
    const { retryChat, session } = await setup()
    const results = await Promise.all([retryChat('c1'), retryChat('c1')])
    expect(session.revert).toHaveBeenCalledTimes(1)
    expect(session.promptAsync).toHaveBeenCalledTimes(1)
    expect(results).toEqual([true, false])
  })

  it('mientras se regenera bloquea también las ediciones de ese chat, deja libre otro y permite reintentar tras un error', async () => {
    const { session, useSessions, resendFromMessage, retryChat } = await setup()
    useSessions.getState().upsertSession(makeChatSession('c2', CHAT))
    useSessions.setState((s) => ({
      messages: { ...s.messages, c2: [{ info: userMessage('m5', 'c2'), parts: [textPart('p5', 'm5', 'c2', 'otro')] }] }
    }))
    const gate = Promise.withResolvers<Awaited<ReturnType<typeof session.revert>>>()
    session.revert.mockReturnValueOnce(gate.promise)
    const failed = expect(resendFromMessage('c1', 'm3')).rejects.toThrow('sin red')
    await vi.waitFor(() => expect(session.revert).toHaveBeenCalled())
    const edit = await resendFromMessage('c1', 'm1', 'edición')
    session.revert.mockResolvedValueOnce({ data: makeChatSession('c2', CHAT, { revert: { messageID: 'm5' } }) })
    const other = await retryChat('c2')
    gate.reject(new Error('sin red'))
    await failed
    expect(edit).toBe(false)
    expect(other).toBe(true)
    expect(await retryChat('c1')).toBe(true)
    expect(session.promptAsync.mock.calls.map(([p]) => (p as { sessionID: string }).sessionID)).toEqual(['c2', 'c1'])
  })

  it('el reintento sigue protegido mientras se restaura el historial tras un rechazo del motor', async () => {
    const { session, retryChat } = await setup({ promptAsync: async () => ({ error: { message: 'rechazado' } }) })
    const gate = Promise.withResolvers<Awaited<ReturnType<typeof session.unrevert>>>()
    session.unrevert.mockReturnValueOnce(gate.promise)
    const pending = retryChat('c1')
    await vi.waitFor(() => expect(session.unrevert).toHaveBeenCalled())
    const duplicate = await retryChat('c1')
    gate.resolve({ data: makeChatSession('c1', CHAT) })
    expect(await pending).toBe(false)
    expect(duplicate).toBe(false)
    expect(session.revert).toHaveBeenCalledTimes(1)
    expect(session.promptAsync).toHaveBeenCalledTimes(1)
  })

  it('Detener mientras se espera el recorte impide enviar el turno y deshace el recorte', async () => {
    const { session, retryChat, abortChat } = await setup()
    const gate = Promise.withResolvers<Awaited<ReturnType<typeof session.revert>>>()
    session.revert.mockReturnValueOnce(gate.promise)
    const pending = retryChat('c1')
    await vi.waitFor(() => expect(session.revert).toHaveBeenCalled())
    await abortChat('c1')
    gate.resolve({ data: makeChatSession('c1', CHAT, { revert: { messageID: 'm3' } }) })
    expect(await pending).toBe(false)
    expect(session.promptAsync).not.toHaveBeenCalled()
    expect(session.unrevert).toHaveBeenCalledTimes(1)
  })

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
    const { session, retryChat, useServer, useSessions } = await setup()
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
    const nueva = makeChatSession('c1', CHAT, { title: 'Otra conexión' })
    useSessions.getState().upsertSession(nueva)
    const historial = [{ info: userMessage('m5', 'c1'), parts: [textPart('p5', 'm5', 'c1', 'Último mensaje')] }]
    useSessions.setState({ messages: { c1: historial } })
    gate.resolve()

    await rejected
    expect(session.promptAsync).not.toHaveBeenCalled()
    expect(nextPrompt).not.toHaveBeenCalled()
    expect(session.unrevert).toHaveBeenCalledWith(
      { sessionID: 'c1', directory: CHAT },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    )
    expect(session.messages).not.toHaveBeenCalled()
    expect(useSessions.getState().sessions.c1).toBe(nueva)
    expect(useSessions.getState().messages.c1).toBe(historial)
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

  it('si falla también el relevo de la lectura al deshacer, recupera el texto local sin repetir el envío', async () => {
    const { session, useServer, useSessions, retryChat } = await setup({ promptAsync: async () => ({ error: { message: 'rechazado' } }) })
    const messages = useSessions.getState().messages.c1
    const old = Promise.withResolvers<{ data: never[] }>()
    session.messages.mockReturnValueOnce(old.promise).mockRejectedValueOnce(new Error('sin conexión'))
    const sending = retryChat('c1')
    await vi.waitFor(() => expect(session.messages).toHaveBeenCalledOnce())
    const replacement = useSessions.getState().loadMessages(useServer.getState().client!, 'c1', CHAT, { reconnect: true })
    await expect(replacement).rejects.toThrow('sin conexión')
    old.resolve({ data: [] })
    expect(await sending).toBe(false)
    expect(session.promptAsync).toHaveBeenCalledOnce()
    expect(session.unrevert).toHaveBeenCalledOnce()
    expect(useSessions.getState().messages.c1).toEqual(messages)
    expect(useSessions.getState().loaded.c1).toBe(false)
  })

  it('sin mensajes de usuario no hace nada', async () => {
    const { session, useSessions, retryChat } = await setup()
    useSessions.setState({ messages: { c1: [] } })
    expect(await retryChat('c1')).toBe(false)
    expect(session.revert).not.toHaveBeenCalled()
  })
})

describe('resendFromMessage (editar y reintentar)', () => {
  it('F8-B630 mantiene solo los mensajes anteriores a la edición con IDs en orden inverso', async () => {
    const { useSessions, resendFromMessage } = await setup()
    const entries = useSessions.getState().messages.c1.map((entry, i) => {
      const id = ['z', 'y', 'x', 'a'][i]
      return {
        info: { ...entry.info, id, time: { created: 10 + i } },
        parts: entry.parts.map((p) => ({ ...p, messageID: id }))
      }
    })
    useSessions.setState({ messages: { c1: entries } })
    expect(await resendFromMessage('c1', 'x', 'corregido')).toBe(true)
    expect(useSessions.getState().messages.c1.map((m) => m.info.id)).toEqual(['z', 'y'])
  })

  it('si falla la consulta de parada conserva historial y estado hasta un nuevo intento confirmado', async () => {
    const { session, useSessions, resendFromMessage } = await setup()
    useSessions.getState().setStatus('c1', 'busy')
    const before = useSessions.getState().messages.c1
    session.status.mockRejectedValueOnce(new Error('sin conexión'))
    await expect(resendFromMessage('c1', 'm3', 'edición')).rejects.toThrow()
    expect(session.revert).not.toHaveBeenCalled()
    expect(session.promptAsync).not.toHaveBeenCalled()
    expect(useSessions.getState().messages.c1).toBe(before)
    expect(useSessions.getState().status.c1).toBe('busy')
    session.status.mockResolvedValueOnce({ data: { c1: { type: 'idle' } } })
    expect(await resendFromMessage('c1', 'm3', 'edición')).toBe(true)
    expect(session.revert).toHaveBeenCalledTimes(1)
    expect(session.promptAsync).toHaveBeenCalledTimes(1)
  })

  it('si la conexión cambia durante la consulta, el estado anterior no marca la nueva sesión como inactiva', async () => {
    const { useSessions, session, useServer, retryChat } = await setup()
    useSessions.getState().setStatus('c1', 'busy')
    session.status.mockImplementationOnce(async () => {
      useServer.setState({ client: { session } as unknown as OpencodeClient })
      return { data: {} }
    })
    await expect(retryChat('c1')).rejects.toThrow()
    expect(useSessions.getState().status.c1).toBe('busy')
    expect(session.revert).not.toHaveBeenCalled()
    expect(session.promptAsync).not.toHaveBeenCalled()
  })

  it('si el motor sigue ocupado después de cinco segundos no recorta la conversación ni reenvía', async () => {
    const { session, useSessions, retryChat } = await setup()
    useSessions.getState().setStatus('c1', 'busy')
    session.status.mockResolvedValue({ data: { c1: { type: 'busy' } } })
    vi.useFakeTimers()
    try {
      const result = retryChat('c1').catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(5200)
      expect(await result).toBeInstanceOf(Error)
      expect(session.status.mock.calls.length).toBeGreaterThan(1)
      expect(session.revert).not.toHaveBeenCalled()
      expect(session.promptAsync).not.toHaveBeenCalled()
      expect(useSessions.getState().status.c1).toBe('busy')
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['abort', 'status'] as const)('una respuesta tardía a %s no reactiva el envío y permite otro intento', async (method) => {
    const { session, useSessions, retryChat } = await setup()
    useSessions.getState().setStatus('c1', 'busy')
    const gate = Promise.withResolvers<void>()
    if (method === 'abort')
      session.abort.mockImplementationOnce(async () => {
        await gate.promise
        return { data: true }
      })
    else
      session.status.mockImplementationOnce(async () => {
        await gate.promise
        return { data: {} }
      })
    vi.useFakeTimers()
    try {
      const result = retryChat('c1').catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(5200)
      const timedOut = await Promise.race([result, Promise.resolve('pendiente')])
      gate.resolve()
      await result
      expect(timedOut).toBeInstanceOf(Error)
      expect(session.revert).not.toHaveBeenCalled()
      expect(session.promptAsync).not.toHaveBeenCalled()
      expect(useSessions.getState().status.c1).toBe('busy')
      expect(await retryChat('c1')).toBe(true)
      expect(session.revert).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('editar un mensaje antiguo descarta lo posterior y envía el texto editado con los adjuntos de ese mensaje', async () => {
    const { session, useSessions, resendFromMessage } = await setup()
    expect(await resendFromMessage('c1', 'm1', '  primero editado ')).toBe(true)
    expect(session.revert).toHaveBeenCalledWith(
      expect.objectContaining({ messageID: 'm1' }),
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    )
    expect((session.promptAsync.mock.calls[0][0] as { parts: unknown[] }).parts).toEqual([{ type: 'text', text: 'primero editado' }])
    expect(useSessions.getState().messages['c1']).toEqual([])
  })

  it('corte de permisos al reintentar en Chat permite solo la consulta del turno nuevo', async () => {
    const { session, useSessions, useServer, retryChat } = await setup()
    const { receiveChatApproval, useChatApprovals } = await import('./approvals')
    const reply = vi.fn(async () => ({ data: true }))
    Object.assign(useServer.getState().client!, { permission: { reply } })
    const p = { id: 'anterior', sessionID: 'c1', permission: 'websearch', patterns: ['pan'], metadata: { query: 'pan' }, always: [] }
    receiveChatApproval({ ...p, metadata: {} })
    expect(useChatApprovals.getState().pending.anterior).toBeDefined()
    useSessions.getState().setStatus('c1', 'busy')
    session.abort.mockRejectedValueOnce(new Error('sin red'))
    expect(await retryChat('c1')).toBe(true)
    receiveChatApproval(p)
    receiveChatApproval({ ...p, id: 'nuevo' })
    expect(reply).toHaveBeenCalledTimes(2)
    expect(reply).toHaveBeenNthCalledWith(1, { requestID: 'anterior', reply: 'reject', directory: CHAT })
    expect(reply).toHaveBeenNthCalledWith(2, { requestID: 'nuevo', reply: 'once', directory: CHAT })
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

it.each([500, 503, 504])('distingue el envío rechazado del último turno del historial (%i)', async (statusCode) => {
  const result = { error: { name: 'UnknownError', data: { message: 'Sin guardar' } }, response: new Response(null, { status: statusCode }) }
  const { useSessions, session, sendChatMessage } = await setup({ promptAsync: async () => result })
  const { ErrorDeEnvio } = await import('../../lib/conversation/errors')
  expect(await sendChatMessage('segundo')).toBe(false)
  expect(useSessions.getState().errors.c1).toBeInstanceOf(ErrorDeEnvio)
  expect(session.promptAsync).toHaveBeenCalledOnce()
  expect(session.revert).not.toHaveBeenCalled()
})

it('una excepción al editar no permite que el aviso vuelva a ejecutar el pedido restaurado', async () => {
  const causa = new TypeError('Failed to fetch')
  const { session, resendFromMessage } = await setup({
    promptAsync: async () => {
      throw causa
    }
  })
  const { ErrorDeEnvio } = await import('../../lib/conversation/errors')
  const editar = resendFromMessage('c1', 'm3', 'texto nuevo')
  await expect(editar).rejects.toBeInstanceOf(ErrorDeEnvio)
  await expect(editar).rejects.toHaveProperty('cause', causa)
  expect(session.unrevert).toHaveBeenCalledTimes(1)
  expect(session.promptAsync).toHaveBeenCalledTimes(1)
})

it.each(['excepción', 'rechazo'])('el lector de pantalla no recibe un fin sin error mientras se deshace la edición (%s)', async (tipo) => {
  const causa = new TypeError('Failed to fetch')
  const { session, useSessions, resendFromMessage } = await setup({
    promptAsync: async () => {
      if (tipo === 'excepción') throw causa
      return { error: causa, response: new Response(null, { status: 503 }) }
    }
  })
  const { ErrorDeEnvio } = await import('../../lib/conversation/errors')
  const gate = Promise.withResolvers<Awaited<ReturnType<typeof session.unrevert>>>()
  session.unrevert.mockReturnValueOnce(gate.promise)
  // ConversationAnnouncer anuncia «Respuesta terminada» si la transición a reposo llega sin error.
  const finales: unknown[] = []
  const unsubscribe = useSessions.subscribe((s, anterior) => {
    if (anterior.status.c1 === 'busy' && s.status.c1 === 'idle') finales.push(s.errors.c1)
  })
  const editar = resendFromMessage('c1', 'm3', 'texto nuevo').catch((err: unknown) => err)
  try {
    await vi.waitFor(() => expect(session.unrevert).toHaveBeenCalledOnce())
    expect(finales).toEqual([expect.any(ErrorDeEnvio)])
    expect(finales[0]).toHaveProperty('cause', causa)
    expect(useSessions.getState().errors.c1).toBe(finales[0])
  } finally {
    unsubscribe()
    gate.resolve({ data: makeChatSession('c1', CHAT) })
    await editar
  }
  // La vista vuelve a recibir el mismo error al terminar la restauración y lo anuncia una sola vez.
  expect(await editar).toBe(tipo === 'excepción' ? finales[0] : false)
})
