/**
 * Calidad T2 · M2/H2: `editAndRetry` y `retryLast` revierten desde el mensaje y reenvían el texto (editado) con los
 * mismos adjuntos, sin duplicar el mensaje; si el envío falla se deshace el revert.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SHELL_BG_WAKE_KEY } from '@shared/shell-bg-wake-marker'
import { VIDEO_REMINDER_KEY } from '@shared/video-intent'
import {
  assistantMessage,
  makeSession,
  msgUpdated,
  nextEventId,
  partDelta,
  partUpdated,
  resetEventIds,
  sessionCreated,
  sessionDeleted,
  statusBusy,
  statusIdle,
  textPart,
  userMessage
} from '../../../../../test/fixtures/events'

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

type Store = typeof import('./store')
let useCode: Store['useCode']
let useServer: (typeof import('../../../stores/server'))['useServer']
const D = '/work/code'
const IMG = { id: 'prt_i', type: 'file', mime: 'image/png', filename: 'cap.png', url: 'data:image/png;base64,AAAA' }

function install(promptAsync: () => Promise<unknown> = () => Promise.resolve({ data: {} })) {
  const calls: string[] = []
  const session = {
    get: vi.fn(async () => ({ data: makeSession('s1', D) })),
    update: (a: { sessionID: string; permission?: unknown }) => Promise.resolve({ data: { id: a.sessionID, permission: a.permission } }),
    revert: vi.fn(
      async (p: { sessionID: string; messageID: string }) => (
        calls.push(`revert:${p.messageID}`),
        { data: makeSession(p.sessionID, D, { revert: { messageID: p.messageID } }) }
      )
    ),
    unrevert: vi.fn(async () => (calls.push('unrevert'), { data: makeSession('s1', D) })),
    promptAsync: vi.fn(async () => (calls.push('prompt'), promptAsync())),
    abort: vi.fn(async () => ({ data: true })),
    status: vi.fn(async () => ({ data: {} })),
    messages: vi.fn(async () => ({ data: [] }))
  }
  useServer.setState({ client: { session } as never })
  return { session, calls }
}

beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  resetEventIds()
  ;({ useCode } = await import('./store'))
  ;({ useServer } = await import('../../../stores/server'))
  useCode.setState({ directory: D })
  useCode.getState().applyEvent(sessionCreated(makeSession('s1', D)).event, D)
  useCode.setState({
    activeSessionID: 's1',
    messages: {
      s1: [
        { info: userMessage('m1', 's1'), parts: [textPart('p1', 'm1', 's1', 'uno')] },
        { info: assistantMessage('m2', 's1'), parts: [textPart('p2', 'm2', 's1', 'r1')] },
        { info: userMessage('m3', 's1'), parts: [textPart('p3', 'm3', 's1', 'dos'), IMG as never] },
        { info: assistantMessage('m4', 's1'), parts: [] }
      ]
    }
  })
})

describe('editAndRetry', () => {
  it('F8-B630 conserva el pedido anterior en la exportación mientras el reenvío está en curso', async () => {
    const gate = Promise.withResolvers<{ data: object }>()
    const { session } = install(() => gate.promise)
    session.update = async ({ sessionID, permission }) => ({ data: { ...useCode.getState().sessions[sessionID], permission } })
    const before = { info: userMessage('z9', 's1', { time: { created: 100 } }), parts: [textPart('p0', 'z9', 's1', 'antes')] }
    const target = { info: userMessage('m3', 's1', { time: { created: 200 } }), parts: [textPart('p3', 'm3', 's1', 'editar')] }
    useCode.setState({ messages: { s1: [before, target] } })
    const action = await import('../../../components/ExportConversation')
    const { exportCodeConversation } = await import('./export')
    const { visibleRevertID } = await import('./retry-history')
    const output = vi.spyOn(action, 'runExportAction').mockImplementation(async (_action, read) => {
      const doc = await read()
      expect(doc?.turns).toHaveLength(1)
      expect(doc?.turns[0]).toMatchObject({ role: 'user', at: 100 })
    })
    const retry = useCode.getState().editAndRetry('m3', 'edición')
    try {
      await vi.waitFor(() => expect(session.promptAsync).toHaveBeenCalledOnce())
      const st = useCode.getState()
      expect(st.sessions.s1.revert?.messageID).toBe('m3')
      expect(visibleRevertID(st, 's1')).toBeUndefined()
      expect(visibleRevertID({ ...st, localRetryCuts: {} }, 's1')).toBe('m3')
      expect(visibleRevertID({ ...st, localRetryCuts: { s1: { id: 'otro', pending: true } } }, 's1')).toBe('m3')
      await exportCodeConversation(st.sessions.s1, 'md')
      expect(output).toHaveBeenCalledOnce()
    } finally {
      output.mockRestore()
      gate.resolve({ data: {} })
      await retry
    }
    expect(useCode.getState().localRetryCuts).toEqual({})
  })

  it('F8-B630 conserva el prefijo si fallan envío, restauración y lectura, y respeta el recorte al reconectar', async () => {
    const { session } = install(async () => ({ error: 'sin conexión' }))
    session.update = async ({ sessionID, permission }) => ({ data: { ...useCode.getState().sessions[sessionID], permission } })
    session.unrevert.mockRejectedValueOnce(new Error('sin restauración'))
    session.messages.mockRejectedValueOnce(new Error('sin historial'))
    const before = { info: userMessage('z9', 's1', { time: { created: 100 } }), parts: [textPart('p0', 'z9', 's1', 'antes')] }
    const target = { info: userMessage('m3', 's1', { time: { created: 200 } }), parts: [textPart('p3', 'm3', 's1', 'editar')] }
    const { visibleRevertID } = await import('./retry-history')
    const { beforeMessage } = await import('../../../lib/session-reducer')
    const visible = () => {
      const st = useCode.getState()
      return beforeMessage(st.messages.s1, visibleRevertID(st, 's1')).map((m) => m.info.id)
    }
    useCode.setState({ messages: { s1: [before, target] } })
    expect(await useCode.getState().editAndRetry('m3', 'edición')).toBe(false)
    expect(session.unrevert).toHaveBeenCalledOnce()
    expect(session.messages).toHaveBeenCalledOnce()
    expect(visible()).toEqual(['z9'])
    session.messages.mockResolvedValueOnce({ data: [target, before] } as never)
    await useCode.getState().selectSession('s1')
    expect(useCode.getState().messages.s1).toHaveLength(2)
    expect(visible()).toEqual(['z9'])
    expect(useCode.getState().localRetryCuts).toEqual({})
  })

  it.each(['cliente nuevo', 'evento tardío'])('F8-B630 conserva solo el prefijo tras fallar la restauración con %s', async (caso) => {
    const { session } = install(async () => ({ error: 'sin conexión' }))
    session.update = async ({ sessionID, permission }) => ({ data: { ...useCode.getState().sessions[sessionID], permission } })
    const undo = Promise.withResolvers<Awaited<ReturnType<typeof session.unrevert>>>()
    session.unrevert.mockReturnValueOnce(undo.promise)
    session.messages.mockRejectedValueOnce(new Error('sin historial'))
    const before = { info: userMessage('z9', 's1', { time: { created: 100 } }), parts: [textPart('p0', 'z9', 's1', 'antes')] }
    const target = { info: userMessage('m3', 's1', { time: { created: 200 } }), parts: [textPart('p3', 'm3', 's1', 'editar')] }
    useCode.setState({ messages: { s1: [before, target] } })
    const { visibleRevertID } = await import('./retry-history')
    const { beforeMessage } = await import('../../../lib/session-reducer')
    const retry = useCode.getState().editAndRetry('m3', 'edición')
    try {
      await vi.waitFor(() => expect(session.unrevert).toHaveBeenCalledOnce())
      const next = caso === 'cliente nuevo' ? install() : undefined
      undo.reject(new Error('sin restauración'))
      expect(await retry).toBe(false)
      if (next) {
        expect(next.session.unrevert).not.toHaveBeenCalled()
        expect(next.session.promptAsync).not.toHaveBeenCalled()
        expect(useCode.getState().globalError).toBeTruthy()
      } else {
        const late = assistantMessage('a1', 's1', { time: { created: 210 }, parentID: 'm3' })
        useCode.getState().applyEvent(msgUpdated(late, D).event, D)
        useCode.getState().applyEvent(partUpdated(textPart('p5', 'a1', 's1', 'oculto'), D).event, D)
      }
      const state = useCode.getState()
      expect(state.sessions.s1.revert?.messageID).toBe('m3')
      expect(state.messages.s1.map((m) => m.info.id)).toEqual(next ? ['z9'] : ['z9', 'a1'])
      expect(beforeMessage(state.messages.s1, visibleRevertID(state, 's1')).map((m) => m.info.id)).toEqual(['z9'])
      const action = await import('../../../components/ExportConversation')
      const { exportCodeConversation } = await import('./export')
      const output = vi.spyOn(action, 'runExportAction').mockImplementation(async (_, read) => {
        const doc = await read()
        expect(doc?.turns.map((turn) => turn.parts)).toEqual([[{ kind: 'text', text: 'antes' }]])
      })
      try {
        await exportCodeConversation(state.sessions.s1, 'md')
        expect(output).toHaveBeenCalledOnce()
      } finally {
        output.mockRestore()
      }
    } finally {
      undo.resolve({ data: makeSession('s1', D) })
      await retry
    }
  })

  it('F8-B630 quita las respuestas del pedido editado aunque sus identificadores sean anteriores', async () => {
    const { session } = install()
    const before = { info: userMessage('z9', 's1', { time: { created: 100 } }), parts: [textPart('p0', 'z9', 's1', 'antes')] }
    const target = { info: userMessage('m3', 's1', { time: { created: 200 } }), parts: [textPart('p3', 'm3', 's1', 'editar')] }
    const after = { info: assistantMessage('a1', 's1', { time: { created: 201 }, parentID: 'm3' }), parts: [] }
    useCode.setState({ messages: { s1: [before, target, after] } })
    expect(await useCode.getState().editAndRetry('m3', 'edición')).toBe(true)
    expect(useCode.getState().messages.s1.map((x) => x.info.id)).toEqual(['z9'])
    expect(session.promptAsync).toHaveBeenCalledTimes(1)
  })

  it('F8-B630 restaura en orden de creación el tramo oculto si el envío y la recarga fallan', async () => {
    const { session } = install(async () => ({ error: 'cancelado' }))
    session.messages.mockRejectedValueOnce(new Error('sin historial'))
    const target = { info: userMessage('z9', 's1', { time: { created: 200 } }), parts: [textPart('p3', 'z9', 's1', 'editar')] }
    const after = { info: assistantMessage('a1', 's1', { time: { created: 201 }, parentID: 'z9' }), parts: [] }
    useCode.setState({ messages: { s1: [target, after] } })
    expect(await useCode.getState().editAndRetry('z9', 'edición')).toBe(false)
    expect(useCode.getState().localRetryCuts).toEqual({})
    expect(useCode.getState().messages.s1.map((x) => x.info.id)).toEqual(['z9', 'a1'])
    expect(session.unrevert).toHaveBeenCalledTimes(1)
  })

  it.each([SHELL_BG_WAKE_KEY, VIDEO_REMINDER_KEY])('F8-B629 el fallo de %s no vuelve a ejecutar el pedido terminado', async (lazunox) => {
    const { session } = install()
    const wake = { info: userMessage('m5', 's1'), parts: [textPart('p5', 'm5', 's1', 'aviso', { metadata: { lazunox } })] }
    const empty = { info: userMessage('m6', 's1'), parts: [textPart('p6', 'm6', 's1', 'continúa', { synthetic: true })] }
    useCode.setState((s) => ({ messages: { s1: [...s.messages.s1, wake, empty] } }))
    const history = useCode.getState().messages.s1
    expect(await useCode.getState().retryLast()).toBe(false)
    expect(session.abort).not.toHaveBeenCalled()
    expect(session.revert).not.toHaveBeenCalled()
    expect(session.promptAsync).not.toHaveBeenCalled()
    expect(useCode.getState().messages.s1).toBe(history)
  })

  it('F8-B629 tras recuperar una respuesta vacía reintenta solo el adjunto del último pedido', async () => {
    const { session, calls } = install()
    useCode.setState((s) => ({
      messages: {
        s1: [
          ...s.messages.s1,
          { info: userMessage('m5', 's1'), parts: [IMG as never] },
          { info: assistantMessage('m6', 's1'), parts: [] },
          {
            info: userMessage('m7', 's1'),
            parts: [textPart('p7', 'm7', 's1', 'continúa', { synthetic: true, metadata: { lazunox_respuesta_vacia: 'aviso' } })]
          },
          { info: assistantMessage('m8', 's1'), parts: [textPart('p8', 'm8', 's1', 'respuesta recuperada')] }
        ]
      }
    }))
    expect(await useCode.getState().retryLast()).toBe(true)
    expect(calls).toEqual(['revert:m5', 'prompt'])
    expect(session.promptAsync).toHaveBeenCalledWith(
      expect.objectContaining({ sessionID: 's1', parts: [expect.objectContaining({ type: 'file', url: IMG.url })] })
    )
  })

  it('F8-B629 Detener durante el recorte del pedido original cancela el reenvío tras el aviso', async () => {
    const { session } = install()
    const note = { info: userMessage('m5', 's1'), parts: [textPart('p5', 'm5', 's1', 'continúa', { synthetic: true })] }
    useCode.setState((s) => ({ messages: { s1: [...s.messages.s1, note] } }))
    const gate = Promise.withResolvers<Awaited<ReturnType<typeof session.revert>>>()
    session.revert.mockReturnValueOnce(gate.promise)
    const retry = useCode.getState().retryLast()
    await vi.waitFor(() => expect(session.revert).toHaveBeenCalledOnce())
    await useCode.getState().abort('s1')
    gate.resolve({ data: makeSession('s1', D, { revert: { messageID: 'm3' } }) })
    expect(await retry).toBe(false)
    expect(session.unrevert).toHaveBeenCalledOnce()
    expect(session.promptAsync).not.toHaveBeenCalled()
  })

  it.each(['propio', 'otro', 'sin recorte', 'previo', 'otro id', 'rechazo HTTP'])(
    'si se pierde el acuse de revert solo recupera el recorte propio y nuevo (%s)',
    async (caso) => {
      const { session } = install()
      const destino = caso === 'otro' ? 'm1' : 'm3'
      const recorte = caso === 'sin recorte' ? {} : { revert: { messageID: destino } }
      const fresh = makeSession('s1', D, recorte)
      if (caso === 'previo') {
        useCode.setState({ sessions: { s1: fresh } })
      }
      session.get.mockResolvedValueOnce({ data: caso === 'otro id' ? { ...fresh, id: 'distinta' } : fresh })
      if (caso === 'rechazo HTTP')
        session.revert.mockResolvedValueOnce({ error: { message: 'rechazado' }, response: { ok: false, status: 403 } } as never)
      else session.revert.mockRejectedValueOnce(new Error('sin red'))
      expect(await useCode.getState().retryLast()).toBe(false)
      expect(session.promptAsync).not.toHaveBeenCalled()
      expect(session.unrevert).toHaveBeenCalledTimes(caso === 'propio' ? 1 : 0)
      if (caso === 'propio')
        expect(session.unrevert).toHaveBeenCalledWith(
          { sessionID: 's1', directory: D },
          expect.objectContaining({ signal: expect.any(AbortSignal) })
        )
    }
  )
  it('revierte desde el mensaje, oculta lo posterior y envía el texto editado con el adjunto original', async () => {
    const { session, calls } = install()
    expect(await useCode.getState().editAndRetry('m3', ' dos editado ')).toBe(true)
    expect(calls).toEqual(['revert:m3', 'prompt'])
    expect((session.promptAsync.mock.calls[0] as unknown as [{ parts: unknown[] }])[0].parts).toEqual([
      { type: 'text', text: 'dos editado' },
      { type: 'file', mime: 'image/png', filename: 'cap.png', url: IMG.url }
    ])
    expect(useCode.getState().messages['s1'].map((m) => m.info.id)).toEqual(['m1', 'm2'])
  })

  it('retryLast reenvía el último mensaje del usuario sin cambiarlo', async () => {
    const { session } = install()
    expect(await useCode.getState().retryLast()).toBe(true)
    expect(session.revert).toHaveBeenCalledWith(
      expect.objectContaining({ messageID: 'm3' }),
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    )
    const parts = (session.promptAsync.mock.calls[0] as unknown as [{ parts: { type: string; text?: string }[] }])[0].parts
    expect(parts[0]).toEqual({ type: 'text', text: 'dos' })
  })

  it.each([
    ['abort rechazado', () => Promise.reject(new Error('sin conexión')), () => Promise.resolve({ data: {} })],
    ['abort denegado', async () => ({ data: false }), async () => ({ data: {} })],
    ['status rechazado', async () => ({ data: true }), () => Promise.reject(new Error('sin conexión'))],
    ['status con error', async () => ({ data: true }), async () => ({ data: {}, error: 'falló' })],
    ['status HTTP fallido', async () => ({ data: true }), async () => ({ data: {}, response: { ok: false } })],
    ['status inválido', async () => ({ data: true }), async () => ({ data: [] })],
    ['estado sin tipo', async () => ({ data: true }), async () => ({ data: { s1: {} } })]
  ] as const)('con %s conserva el turno, el historial y los pendientes', async (_, abort, status) => {
    const { session } = install()
    session.abort.mockImplementation(abort)
    session.status.mockImplementation(status)
    const pending = [{ id: 'q1', text: 'pendiente', files: [], attachments: [] }]
    useCode.setState({ runState: { s1: 'busy' }, queue: { s1: pending } })
    const messages = useCode.getState().messages.s1
    expect(await useCode.getState().editAndRetry('m3', 'edición')).toBe(false)
    expect(session.revert).not.toHaveBeenCalled()
    expect(session.promptAsync).not.toHaveBeenCalled()
    expect(useCode.getState().messages.s1).toBe(messages)
    expect(useCode.getState().queue.s1).toEqual(pending)
    expect(useCode.getState().runState.s1).toBe('busy')
    expect(useCode.getState().errors.s1).toBeTruthy()
  })

  it.each(['busy', 'retry'] as const)('si continúa en %s no revierte al vencer el plazo y permite otro intento', async (type) => {
    const { session, calls } = install()
    session.status.mockResolvedValue({ data: { s1: { type } } })
    useCode.setState({ runState: { s1: type } })
    vi.useFakeTimers()
    try {
      const retry = useCode.getState().retryLast()
      await vi.advanceTimersByTimeAsync(5100)
      expect(await retry).toBe(false)
      expect(calls).toEqual([])
      expect(useCode.getState().runState.s1).toBe(type)
      session.status.mockResolvedValue({ data: {} })
      expect(await useCode.getState().retryLast()).toBe(true)
      expect(calls).toEqual(['revert:m3', 'prompt'])
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['abort', 'status'] as const)('el plazo cubre también un %s colgado y descarta su respuesta tardía', async (method) => {
    const { session } = install()
    const late = Promise.withResolvers<{ data: boolean }>()
    session[method].mockReturnValueOnce(late.promise)
    useCode.setState({ runState: { s1: 'busy' } })
    vi.useFakeTimers()
    try {
      const result = vi.fn()
      const retry = useCode.getState().retryLast().then(result)
      await vi.advanceTimersByTimeAsync(5100)
      const completed = result.mock.calls.length
      late.resolve({ data: true })
      await retry
      expect(completed).toBe(1)
      expect(result).toHaveBeenCalledWith(false)
      expect(session.revert).not.toHaveBeenCalled()
      expect(session.promptAsync).not.toHaveBeenCalled()
      expect(useCode.getState().runState.s1).toBe('busy')
    } finally {
      vi.useRealTimers()
    }
  })

  it('espera el reposo del destino y acepta su ausencia en un mapa de otras conversaciones activas', async () => {
    const { session, calls } = install()
    useCode.setState({ runState: { s1: 'busy' } })
    session.status.mockResolvedValueOnce({ data: { s1: { type: 'busy' } } }).mockResolvedValueOnce({ data: { s2: { type: 'busy' } } })
    vi.useFakeTimers()
    try {
      const retry = useCode.getState().retryLast()
      await vi.advanceTimersByTimeAsync(100)
      expect(calls).toEqual([])
      await vi.advanceTimersByTimeAsync(150)
      expect(await retry).toBe(true)
      expect(calls).toEqual(['revert:m3', 'prompt'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('un reposo de la conexión anterior no marca idle ni revierte tras reconectar', async () => {
    const { session } = install()
    useCode.setState({ runState: { s1: 'busy' } })
    session.status.mockImplementationOnce(async () => {
      install()
      return { data: {} }
    })
    expect(await useCode.getState().retryLast()).toBe(false)
    expect(session.revert).not.toHaveBeenCalled()
    expect(useCode.getState().runState.s1).toBe('busy')
  })

  it('un doble clic no repite el corte ni el reenvío y otra conversación puede editar mientras tanto', async () => {
    const { session } = install()
    const status = Promise.withResolvers<{ data: object }>()
    session.status.mockReturnValueOnce(status.promise)
    useCode.getState().applyEvent(sessionCreated(makeSession('s2', D)).event, D)
    useCode.setState((s) => ({
      messages: { ...s.messages, s2: [{ info: userMessage('m9', 's2'), parts: [textPart('p9', 'm9', 's2', 'otro')] }] },
      runState: { s1: 'busy' }
    }))
    const first = useCode.getState().retryLast()
    const duplicate = useCode.getState().editAndRetry('m3', 'dos', 's1')
    expect(await useCode.getState().editAndRetry('m9', 'edición', 's2')).toBe(true)
    expect(session.revert).toHaveBeenCalledExactlyOnceWith(
      { sessionID: 's2', directory: D, messageID: 'm9' },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    )
    status.resolve({ data: { s1: { type: 'idle' } } })
    expect(await Promise.all([first, duplicate])).toEqual([true, false])
    expect(session.abort).toHaveBeenCalledTimes(1)
    expect(session.revert).toHaveBeenCalledTimes(2)
    expect(session.promptAsync).toHaveBeenCalledTimes(2)
  })

  describe.each(['Detener', 'compactar'])('%s durante el reintento', (action) => {
    it.each(['abort', 'status', 'revert'])('rescata el historial y conserva la cola mientras espera %s', async (stage) => {
      const { iniciarCompactacion } = await import('../../../lib/compactacion')
      const { session } = install()
      const pending = [{ id: 'q', text: 'pendiente', files: [], attachments: [] }]
      useCode.setState({ runState: { s1: 'busy' }, queue: { s1: pending } })
      const history = useCode.getState().messages.s1
      const paused = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const wait = async <T>(data: T) => {
        paused.resolve()
        await release.promise
        return { data }
      }
      if (stage === 'abort') session.abort.mockImplementationOnce(() => wait(true))
      if (stage === 'status') session.status.mockImplementationOnce(() => wait({}))
      if (stage === 'revert') session.revert.mockImplementationOnce(() => wait(makeSession('s1', D, { revert: { messageID: 'm3' } })))
      const retry = useCode.getState().retryLast()
      await paused.promise
      const finish = action === 'compactar' ? iniciarCompactacion('s1') : undefined
      try {
        if (!finish) await useCode.getState().abort('s1')
        release.resolve()
        expect(await retry).toBe(false)
        await new Promise((r) => setTimeout(r, 0))
        expect(session.revert).toHaveBeenCalledTimes(stage === 'revert' ? 1 : 0)
        expect(session.unrevert).toHaveBeenCalledTimes(stage === 'revert' ? 1 : 0)
        expect(session.promptAsync).not.toHaveBeenCalled()
        expect(useCode.getState().queue.s1).toEqual(pending)
        expect(useCode.getState().messages.s1).toBe(history)
        expect(useCode.getState().errors.s1).toBeFalsy()
      } finally {
        finish?.()
      }
    })
  })

  it('Detener y compactar otra sesión no cancelan el reintento', async () => {
    const { iniciarCompactacion } = await import('../../../lib/compactacion')
    const { session } = install()
    useCode.getState().applyEvent(sessionCreated(makeSession('s2', D)).event, D)
    useCode.setState({ runState: { s1: 'busy' } })
    const status = Promise.withResolvers<{ data: object }>()
    session.status.mockReturnValueOnce(status.promise)
    const retry = useCode.getState().retryLast()
    await useCode.getState().abort('s2')
    const finish = iniciarCompactacion('s2')
    try {
      status.resolve({ data: {} })
      expect(await retry).toBe(true)
      expect(session.promptAsync).toHaveBeenCalledTimes(1)
    } finally {
      finish()
    }
  })

  it('Detener mientras la cola comprueba el reposo tras un envío rechazado conserva el siguiente pedido', async () => {
    const { session } = install(() => Promise.resolve({ error: { message: 'envío rechazado' } }))
    const pending = [{ id: 'q', text: 'pendiente', files: [], attachments: [] }]
    useCode.setState({ runState: { s1: 'busy' }, queue: { s1: pending } })
    const status = Promise.withResolvers<{ data: object }>()
    session.status.mockResolvedValueOnce({ data: {} }).mockReturnValueOnce(status.promise)
    expect(await useCode.getState().retryLast()).toBe(false)
    expect(session.status).toHaveBeenCalledTimes(2)
    await useCode.getState().abort('s1')
    status.resolve({ data: {} })
    await new Promise((r) => setTimeout(r, 0))
    expect(session.promptAsync).toHaveBeenCalledTimes(1)
    expect(useCode.getState().queue.s1).toEqual(pending)
  })

  it.each(['perdido', 'tardío', 'ocupado'])(
    'un reposo temprano con acuse de parada %s solo libera la cola si se verifica el estado',
    async (caso) => {
      const { session } = install()
      const pending = [{ id: 'q', text: 'pendiente', files: [], attachments: [] }]
      useCode.setState({ runState: { s1: 'busy' }, queue: { s1: pending } })
      const gate = Promise.withResolvers<{ data: boolean }>()
      session.abort.mockImplementationOnce(async () => {
        useCode.getState().applyEvent(statusIdle('s1', D).event, D)
        if (caso === 'tardío') return gate.promise
        throw new Error('sin acuse')
      })
      if (caso === 'ocupado') session.status.mockResolvedValueOnce({ data: { s1: { type: 'busy' } } })
      vi.useFakeTimers()
      try {
        const first = useCode.getState().retryLast()
        await vi.advanceTimersByTimeAsync(5100)
        expect(await first).toBe(false)
        gate.resolve({ data: true })
        await vi.advanceTimersByTimeAsync(10)
        expect(session.revert).not.toHaveBeenCalled()
        expect(session.status).toHaveBeenCalledTimes(1)
        expect(session.promptAsync).toHaveBeenCalledTimes(caso === 'ocupado' ? 0 : 1)
        expect(useCode.getState().queue.s1).toEqual(caso === 'ocupado' ? pending : [])
      } finally {
        vi.useRealTimers()
      }
    }
  )

  it.each(['idle temprano', '403', 'recuperado'])('se reanuda una sola vez la cola tras %s y reposo confirmado', async (caseName) => {
    const { session } = install()
    const pending = [{ id: 'q', text: 'pendiente', files: [], attachments: [] }]
    useCode.setState({ runState: { s1: 'busy' }, queue: { s1: pending } })
    const messages = useCode.getState().messages.s1
    if (caseName === 'idle temprano') {
      session.status.mockImplementationOnce(async () => {
        useCode.getState().applyEvent(statusIdle('s1', D).event, D)
        throw new Error('fallo transitorio')
      })
    } else if (caseName === '403') {
      session.revert.mockResolvedValueOnce({ error: { message: 'rechazado' }, response: { ok: false, status: 403 } } as never)
    } else {
      session.revert.mockRejectedValueOnce(new Error('sin acuse'))
      session.get.mockResolvedValueOnce({ data: makeSession('s1', D, { revert: { messageID: 'm3' } }) })
    }
    expect(await useCode.getState().retryLast()).toBe(false)
    await new Promise((r) => setTimeout(r, 0))
    expect(session.status).toHaveBeenCalledTimes(2)
    expect(session.revert).toHaveBeenCalledTimes(caseName === 'idle temprano' ? 0 : 1)
    expect(session.unrevert).toHaveBeenCalledTimes(caseName === 'recuperado' ? 1 : 0)
    expect(session.promptAsync).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ parts: [{ type: 'text', text: 'pendiente' }] }))
    expect(useCode.getState().messages.s1).toBe(messages)
    expect(useCode.getState().queue.s1).toEqual([])
    expect(useCode.getState().errors.s1 || useCode.getState().globalError).toBeTruthy()
  })

  it.each(['incierto', 'sin reposo', 'compactación', 'reconexión', 'sin restaurar'])(
    'conserva los pendientes cuando no se puede reanudar la cola (%s)',
    async (caseName) => {
      const { iniciarCompactacion } = await import('../../../lib/compactacion')
      const { session } = install(() => Promise.resolve({ error: { message: 'envío rechazado' } }))
      const pending = [{ id: 'q', text: 'pendiente', files: [], attachments: [] }]
      useCode.setState({ runState: { s1: 'busy' }, queue: { s1: pending } })
      let finish: (() => void) | undefined
      let other: ReturnType<typeof install> | undefined
      if (caseName === 'incierto') session.revert.mockRejectedValueOnce(new Error('sin acuse'))
      else if (caseName === 'sin restaurar') session.unrevert.mockRejectedValueOnce(new Error('sin acuse'))
      else {
        session.revert.mockImplementationOnce(async () => {
          if (caseName === 'reconexión') other = install()
          if (caseName === 'compactación') finish = iniciarCompactacion('s1')
          return { error: { message: 'rechazado' }, response: { ok: false, status: 403 } } as never
        })
        if (caseName === 'sin reposo') session.status.mockResolvedValueOnce({ data: {} }).mockRejectedValueOnce(new Error('sin estado'))
      }
      try {
        expect(await useCode.getState().retryLast()).toBe(false)
        await new Promise((r) => setTimeout(r, 0))
        expect(session.promptAsync).toHaveBeenCalledTimes(caseName === 'sin restaurar' ? 1 : 0)
        if (other) expect(other.session.promptAsync).not.toHaveBeenCalled()
        expect(useCode.getState().queue.s1).toEqual(pending)
      } finally {
        finish?.()
      }
    }
  )

  it('F8-B517: una nota de bgshell tras Detener no es el pedido que se reintenta ni el que se deshace', async () => {
    const { session } = install()
    const meta = { lazunox: 'shell-bg-wake', event: 'exit', jobs: 1, note: true }
    const note = { info: userMessage('m5', 's1'), parts: [{ ...textPart('p5', 'm5', 's1', '[Aviso automático]'), metadata: meta }] }
    useCode.setState((s) => ({ messages: { s1: [...s.messages.s1!, note as never] } }))
    expect(await useCode.getState().retryLast()).toBe(true)
    expect(session.revert).toHaveBeenCalledWith(
      expect.objectContaining({ messageID: 'm3' }),
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    )
    session.revert.mockClear()
    await useCode.getState().revertLast()
    expect(session.revert.mock.calls[0]![0].messageID).not.toBe('m5')
  })

  it('si el envío falla deshace el revert y recarga', async () => {
    const { calls, session } = install(() => Promise.reject(new Error('red caída')))
    expect(await useCode.getState().editAndRetry('m3', 'dos')).toBe(false)
    expect(calls).toEqual(['revert:m3', 'prompt', 'unrevert'])
    expect(session.messages).toHaveBeenCalled()
    expect(useCode.getState().runState['s1']).toBe('idle')
  })

  it.each(['rechazo', 'plazo'])('tras deshacer el recorte, recupera el historial si la recarga falla por %s', async (fallo) => {
    const originales = useCode.getState().messages.s1.slice()
    let visibles: string[] = []
    const { session, calls } = install(async () => {
      visibles = useCode.getState().messages.s1.map((m) => m.info.id)
      return { error: { message: 'envío rechazado' }, response: { ok: false, status: 403 } }
    })
    const tarde = Promise.withResolvers<Awaited<ReturnType<typeof session.messages>>>()
    if (fallo === 'plazo') session.messages.mockReturnValueOnce(tarde.promise)
    else session.messages.mockRejectedValueOnce(new Error('historial no disponible'))
    vi.useFakeTimers()
    try {
      const fin = vi.fn()
      const intento = useCode.getState().editAndRetry('m3', 'texto editado').then(fin)
      if (fallo === 'plazo') {
        await vi.advanceTimersByTimeAsync(29_999)
        expect(session.messages).toHaveBeenCalledOnce()
        expect(useCode.getState().loadingMessages.s1).toBe(true)
        expect(fin).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
        expect(fin).toHaveBeenCalledExactlyOnceWith(false)
        expect(session.messages).toHaveBeenCalledWith(
          { sessionID: 's1', directory: D },
          expect.objectContaining({ signal: expect.objectContaining({ aborted: true }) })
        )
        expect(useCode.getState().messages.s1).toEqual(originales)
        tarde.resolve({ data: [] })
      }
      await intento
      await vi.advanceTimersByTimeAsync(0)
      expect(fin).toHaveBeenCalledExactlyOnceWith(false)
      expect(visibles).toEqual(['m1', 'm2'])
      expect(calls).toEqual(['revert:m3', 'prompt', 'unrevert'])
      expect(session.messages).toHaveBeenCalledOnce()
      expect(useCode.getState().sessions.s1.revert).toBeUndefined()
      expect(useCode.getState().loadingMessages.s1).toBe(false)
      expect(useCode.getState().runState.s1).toBe('idle')
      expect(useCode.getState().errors.s1).toBeTruthy()
      expect(useCode.getState().messages.s1).toEqual(originales)
    } finally {
      tarde.resolve({ data: [] })
      vi.useRealTimers()
    }
  })

  it('si el motor aún devuelve la marca de recorte y falla la lectura, no presenta el historial como restaurado', async () => {
    const { session } = install(async () => ({ error: { message: 'envío rechazado' }, response: { ok: false, status: 403 } }))
    const anteriores = useCode.getState().messages.s1.slice(0, 2)
    session.unrevert.mockResolvedValueOnce({ data: makeSession('s1', D, { revert: { messageID: 'm3' } }) })
    session.messages.mockRejectedValueOnce(new Error('historial no disponible'))
    expect(await useCode.getState().editAndRetry('m3', 'texto editado')).toBe(false)
    expect(session.revert).toHaveBeenCalledOnce()
    expect(session.promptAsync).toHaveBeenCalledOnce()
    expect(session.unrevert).toHaveBeenCalledOnce()
    expect(session.messages).toHaveBeenCalledOnce()
    expect(useCode.getState().sessions.s1.revert?.messageID).toBe('m3')
    expect(useCode.getState().messages.s1).toEqual(anteriores)
    expect(useCode.getState().errors.s1).toBeTruthy()
  })

  it.each(['promptAsync', 'unrevert'])('al recuperar sin lectura respeta bajas, altas y la parte actualizada durante %s', async (fase) => {
    const envio = Promise.withResolvers<unknown>()
    const { session } = install(() => envio.promise)
    const deshacer = Promise.withResolvers<Awaited<ReturnType<typeof session.unrevert>>>()
    session.unrevert.mockReturnValueOnce(deshacer.promise)
    session.messages.mockRejectedValueOnce(new Error('historial no disponible'))
    const [primero, segundo, tercero] = useCode.getState().messages.s1
    const cambiado = textPart('p3', 'm3', 's1', 'corrección recibida')
    const nuevo = userMessage('m5', 's1')
    const texto = textPart('p5', 'm5', 's1', 'nuevo')
    const emitir = useCode.getState().applyEvent
    const intento = useCode.getState().editAndRetry('m3', 'texto editado')
    try {
      await vi.waitFor(() => expect(session.promptAsync).toHaveBeenCalledOnce())
      expect(useCode.getState().messages.s1).toEqual([primero, segundo])
      emitir({ id: nextEventId(), type: 'message.removed', properties: { sessionID: 's1', messageID: 'm4' } }, D)
      emitir({ id: nextEventId(), type: 'message.part.removed', properties: { sessionID: 's1', messageID: 'm3', partID: IMG.id } }, D)
      emitir(partDelta({ sessionID: 's1', messageID: 'm2', partID: 'p2', delta: ' ampliada' }, D).event, D)
      emitir(msgUpdated(nuevo, D).event, D)
      emitir(partUpdated(texto, D).event, D)
      if (fase === 'promptAsync') emitir(partUpdated(cambiado, D).event, D)
      envio.resolve({ error: { message: 'envío rechazado' }, response: { ok: false, status: 403 } })
      await vi.waitFor(() => expect(session.unrevert).toHaveBeenCalledOnce())
      if (fase === 'unrevert') emitir(partUpdated(cambiado, D).event, D)
      deshacer.resolve({ data: makeSession('s1', D) })
      expect(await intento).toBe(false)
      expect(session.messages).toHaveBeenCalledOnce()
      expect(session.revert).toHaveBeenCalledOnce()
      expect(session.promptAsync).toHaveBeenCalledOnce()
      expect(session.unrevert).toHaveBeenCalledOnce()
      expect(useCode.getState().sessions.s1.revert).toBeUndefined()
      expect(useCode.getState().messages.s1).toEqual([
        primero,
        { info: segundo.info, parts: [textPart('p2', 'm2', 's1', 'r1 ampliada')] },
        { info: tercero.info, parts: [cambiado] },
        { info: nuevo, parts: [texto] }
      ])
    } finally {
      envio.resolve({ error: 'envío rechazado' })
      deshacer.resolve({ data: makeSession('s1', D) })
      await intento
    }
  })

  it('si cambia el cliente durante el envío, solo el de origen deshace su recorte y la conversación nueva queda intacta', async () => {
    const envio = Promise.withResolvers<unknown>()
    const origen = install(() => envio.promise)
    origen.session.messages.mockRejectedValueOnce(new Error('historial de origen no disponible'))
    const intento = useCode.getState().editAndRetry('m3', 'texto editado')
    try {
      await vi.waitFor(() => expect(origen.session.promptAsync).toHaveBeenCalledOnce())
      const nuevo = install()
      vi.spyOn(nuevo.session, 'update')
      nuevo.session.messages.mockRejectedValueOnce(new Error('historial nuevo no disponible'))
      const sesion = makeSession('s1', D, { title: 'Otra conversación' })
      const entradas = [{ info: userMessage('m9', 's1'), parts: [textPart('p9', 'm9', 's1', 'otro cliente')] }]
      useCode.setState({
        sessions: { s1: sesion },
        messages: { s1: entradas },
        runState: { s1: 'busy' },
        errors: { s1: null }
      })
      envio.resolve({ error: { message: 'envío rechazado' }, response: { ok: false, status: 403 } })
      expect(await intento).toBe(false)
      expect(origen.calls).toEqual(['revert:m3', 'prompt', 'unrevert'])
      expect(origen.session.unrevert).toHaveBeenCalledExactlyOnceWith(
        { sessionID: 's1', directory: D },
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      )
      for (const metodo of Object.values(nuevo.session)) expect(metodo).not.toHaveBeenCalled()
      expect(useCode.getState().sessions.s1).toEqual(sesion)
      expect(useCode.getState().messages.s1).toEqual(entradas)
      expect(useCode.getState().runState.s1).toBe('busy')
      expect(useCode.getState().errors.s1).toBeNull()
    } finally {
      envio.resolve({ error: 'envío rechazado' })
      await intento
    }
  })

  it('al cerrar el único proyecto durante el envío, compensa una vez en origen sin releer ni recrear la sesión', async () => {
    const envio = Promise.withResolvers<unknown>()
    const { session, calls } = install(() => envio.promise)
    useCode.setState({ openDirectories: [D] })
    const intento = useCode.getState().editAndRetry('m3', 'texto editado')
    try {
      await vi.waitFor(() => expect(session.promptAsync).toHaveBeenCalledOnce())
      expect(calls).toEqual(['revert:m3', 'prompt'])
      session.get.mockClear()
      useCode.getState().closeOneProject(D)
      expect(useCode.getState().directory).toBeNull()
      expect(useCode.getState().openDirectories).toEqual([])
      expect(useCode.getState().sessions.s1).toBeUndefined()
      envio.resolve({ error: { message: 'envío rechazado' }, response: { ok: false, status: 403 } })
      expect(await intento).toBe(false)
      expect(calls).toEqual(['revert:m3', 'prompt', 'unrevert'])
      expect(session.unrevert).toHaveBeenCalledExactlyOnceWith(
        { sessionID: 's1', directory: D },
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      )
      expect(session.get).not.toHaveBeenCalled()
      expect(session.messages).not.toHaveBeenCalled()
      const estado = useCode.getState()
      expect(estado.activeSessionID).toBeNull()
      expect(estado.sessions.s1).toBeUndefined()
      expect(estado.sessionProject.s1).toBeUndefined()
      expect(estado.messages.s1).toBeUndefined()
      expect(estado.loadingMessages.s1).toBeUndefined()
      expect(estado.errors.s1).toBeUndefined()
      expect(estado.runState.s1).toBeUndefined()
    } finally {
      envio.resolve({ error: 'envío rechazado' })
      await intento
    }
  })

  it('si se borra y reabre el mismo ID durante el envío, no deshace el recorte antiguo ni altera la sesión reabierta', async () => {
    const envio = Promise.withResolvers<unknown>()
    const { session, calls } = install(() => envio.promise)
    const intento = useCode.getState().editAndRetry('m3', 'texto editado')
    try {
      await vi.waitFor(() => expect(session.promptAsync).toHaveBeenCalledOnce())
      expect(calls).toEqual(['revert:m3', 'prompt'])
      const actualizar = vi.spyOn(session, 'update')
      const emitir = useCode.getState().applyEvent
      emitir(sessionDeleted(makeSession('s1', D)).event, D)
      expect(useCode.getState().sessions.s1).toBeUndefined()
      expect(useCode.getState().messages.s1).toBeUndefined()
      const reabierta = makeSession('s1', D, { title: 'Conversación reabierta' })
      const info = userMessage('m9', 's1')
      const parte = textPart('p9', 'm9', 's1', 'mensaje de la reabierta')
      emitir(sessionCreated(reabierta).event, D)
      emitir(msgUpdated(info, D).event, D)
      emitir(partUpdated(parte, D).event, D)
      emitir(statusBusy('s1', D).event, D)
      envio.resolve({ error: { message: 'envío rechazado' }, response: { ok: false, status: 403 } })
      expect(await intento).toBe(false)
      expect(calls).toEqual(['revert:m3', 'prompt'])
      expect(session.unrevert).not.toHaveBeenCalled()
      expect(actualizar).not.toHaveBeenCalled()
      expect(session.messages).not.toHaveBeenCalled()
      const estado = useCode.getState()
      expect(estado.sessions.s1).toEqual(reabierta)
      expect(estado.sessionProject.s1).toBe(D)
      expect(estado.messages.s1).toEqual([{ info, parts: [parte] }])
      expect(estado.runState.s1).toBe('busy')
      expect(estado.errors.s1).toBeUndefined()
      expect(estado.loadingMessages.s1).toBeUndefined()
    } finally {
      envio.resolve({ error: 'envío rechazado' })
      await intento
    }
  })

  function lecturaConPrefijoNuevo(session: ReturnType<typeof install>['session']) {
    // Foto independiente del almacén, tomada antes del recorte y de los eventos sobre m3.
    const copia = structuredClone(useCode.getState().messages.s1)
    const [primero, segundo, tercero, cuarto] = copia
    const actualizado = { info: primero.info, parts: [textPart('p1', 'm1', 's1', 'uno actualizado por la lectura')] }
    const respuesta = Promise.withResolvers<{ data: typeof copia }>()
    session.messages.mockReturnValueOnce(respuesta.promise as never)
    const responder = () => respuesta.resolve({ data: [actualizado, segundo, tercero, cuarto] })
    return { actualizado, segundo, tercero, cuarto, responder }
  }

  it.each(['baja', 'actualización'])('al deshacer conserva el prefijo de la lectura y la %s recibida sobre m3 oculto', async (cambio) => {
    const envio = Promise.withResolvers<unknown>()
    const { session, calls } = install(() => envio.promise)
    const { actualizado, segundo, tercero, cuarto, responder } = lecturaConPrefijoNuevo(session)
    session.messages.mockImplementationOnce(async () => {
      calls.push('recarga')
      throw new Error('historial no disponible')
    })
    const intento = useCode.getState().editAndRetry('m3', 'texto editado')
    const nueva = textPart('p3', 'm3', 's1', 'actualización posterior a la consulta')
    try {
      await vi.waitFor(() => expect(session.promptAsync).toHaveBeenCalledOnce())
      const lectura = useCode.getState().selectSession('s1')
      expect(session.messages).toHaveBeenCalledOnce()
      expect(useCode.getState().messages.s1.map((m) => m.info.id)).toEqual(['m1', 'm2'])
      const emitir = useCode.getState().applyEvent
      if (cambio === 'baja') {
        emitir({ id: nextEventId(), type: 'message.part.removed', properties: { sessionID: 's1', messageID: 'm3', partID: 'p3' } }, D)
      } else emitir(partUpdated(nueva, D).event, D)
      responder()
      await lectura
      const visibles = useCode.getState().messages.s1.map((m) => m.info.id)

      envio.resolve({ error: { message: 'envío rechazado' }, response: { ok: false, status: 403 } })
      expect(await intento).toBe(false)
      expect(calls).toEqual(['revert:m3', 'prompt', 'unrevert', 'recarga'])
      expect(session.messages).toHaveBeenCalledTimes(2)
      expect(useCode.getState().sessions.s1.revert).toBeUndefined()
      expect(useCode.getState().messages.s1).toEqual([
        actualizado,
        segundo,
        { info: tercero.info, parts: cambio === 'baja' ? [IMG] : [nueva, IMG] },
        cuarto
      ])
      expect(visibles).toEqual(['m1', 'm2'])
    } finally {
      responder()
      envio.resolve({ error: 'envío rechazado' })
      await intento
    }
  })

  it('una lectura anterior al recorte actualiza el prefijo sin reponer m3 tras aceptar el reintento', async () => {
    const { session, calls } = install()
    const { actualizado, segundo, responder } = lecturaConPrefijoNuevo(session)
    const lectura = useCode.getState().selectSession('s1')
    try {
      expect(session.messages).toHaveBeenCalledOnce()
      expect(useCode.getState().loadingMessages.s1).toBe(true)
      expect(await useCode.getState().editAndRetry('m3', 'texto editado')).toBe(true)
      expect(calls).toEqual(['revert:m3', 'prompt'])
    } finally {
      responder()
      await lectura
    }
    expect(session.messages).toHaveBeenCalledOnce()
    expect(session.unrevert).not.toHaveBeenCalled()
    expect(useCode.getState().messages.s1).toEqual([actualizado, segundo])
    expect(useCode.getState().loadingMessages.s1).toBe(false)
  })

  it.each(['m3', 'm1'])('tras reabrir el proyecto, compensa solo su recorte y conserva el historial nuevo (marca %s)', async (marca) => {
    const envio = Promise.withResolvers<unknown>()
    const { session, calls } = install(() => envio.promise)
    const cliente = useServer.getState().client!
    const reabierta = makeSession('s1', D, { title: 'Reabierta', revert: { messageID: marca } })
    Object.assign(session, { list: async () => ({ data: [reabierta] }) })
    Object.assign(cliente, { permission: { list: async () => ({ data: [] }) }, question: { list: async () => ({ data: [] }) } })
    useCode.setState({ openDirectories: [D] })
    const intento = useCode.getState().editAndRetry('m3', 'texto editado')
    try {
      await vi.waitFor(() => expect(session.promptAsync).toHaveBeenCalledOnce())
      expect(calls).toEqual(['revert:m3', 'prompt'])
      useCode.getState().closeOneProject(D)
      expect(useCode.getState().sessions.s1).toBeUndefined()
      await useCode.getState().openProject(D, { fresh: true })
      expect(useServer.getState().client).toBe(cliente)
      expect(useCode.getState().sessionProject.s1).toBe(D)
      expect(useCode.getState().sessions.s1.revert?.messageID).toBe(marca)
      const info = userMessage('m1', 's1')
      const parte = textPart('p1', 'm1', 's1', 'texto de la reapertura')
      useCode.getState().applyEvent(msgUpdated(info, D).event, D)
      useCode.getState().applyEvent(partUpdated(parte, D).event, D)
      session.get.mockResolvedValue({ data: structuredClone(reabierta) })
      envio.resolve({ error: { message: 'envío rechazado' }, response: { ok: false, status: 403 } })
      expect(await intento).toBe(false)
      expect(session.revert).toHaveBeenCalledOnce()
      expect(session.promptAsync).toHaveBeenCalledOnce()
      if (marca === 'm3') {
        expect(session.unrevert).toHaveBeenCalledExactlyOnceWith(
          { sessionID: 's1', directory: D },
          expect.objectContaining({ signal: expect.any(AbortSignal) })
        )
      } else {
        expect(session.unrevert).not.toHaveBeenCalled()
        expect(useCode.getState().sessions.s1.revert?.messageID).toBe('m1')
      }
      expect(useCode.getState().messages.s1).toEqual([{ info, parts: [parte] }])
      expect(useCode.getState().errors.s1).toBeFalsy()
    } finally {
      envio.resolve({ error: 'envío rechazado' })
      await intento
    }
  })

  it('una lectura anterior tampoco repone m4 si aún faltaba en la vista al aceptar la edición de m3', async () => {
    const { session, calls } = install()
    const { actualizado, segundo, cuarto, responder } = lecturaConPrefijoNuevo(session)
    expect(cuarto.info.id).toBe('m4')
    useCode.setState((s) => ({ messages: { ...s.messages, s1: s.messages.s1.slice(0, 3) } }))
    const lectura = useCode.getState().selectSession('s1')
    try {
      expect(session.messages).toHaveBeenCalledOnce()
      expect(useCode.getState().loadingMessages.s1).toBe(true)
      expect(useCode.getState().messages.s1.map((m) => m.info.id)).toEqual(['m1', 'm2', 'm3'])
      expect(await useCode.getState().editAndRetry('m3', 'texto editado')).toBe(true)
      expect(calls).toEqual(['revert:m3', 'prompt'])
    } finally {
      responder()
      await lectura
    }
    expect(session.messages).toHaveBeenCalledOnce()
    expect(session.unrevert).not.toHaveBeenCalled()
    expect(useCode.getState().messages.s1).toEqual([actualizado, segundo])
    expect(useCode.getState().loadingMessages.s1).toBe(false)
  })

  it('si el cliente anterior deja de responder avisa sin repetir una escritura en la conexión nueva', async () => {
    const { t } = await import('@shared/i18n')
    const envio = Promise.withResolvers<unknown>()
    const old = install(() => envio.promise)
    old.session.unrevert.mockRejectedValueOnce(new Error('mensaje privado de la conexión anterior'))
    const intento = useCode.getState().editAndRetry('m3', 'texto editado')
    try {
      await vi.waitFor(() => expect(old.session.promptAsync).toHaveBeenCalledOnce())
      const other = install()
      envio.resolve({ error: { message: 'rechazo' }, response: { ok: false, status: 403 } })
      expect(await intento).toBe(false)
      expect(old.session.unrevert).toHaveBeenCalledOnce()
      expect(other.session.unrevert).not.toHaveBeenCalled()
      expect(other.session.promptAsync).not.toHaveBeenCalled()
      expect(useCode.getState().globalError).toBe(t('common.error.retryUnconfirmed'))
    } finally {
      envio.resolve({ error: 'rechazo' })
      await intento
    }
  })

  it('si se reabre el mismo proyecto durante el deshacer confirmado se quita solo la marca anterior', async () => {
    const marca = 'm3'
    const undo = Promise.withResolvers<{ data: ReturnType<typeof makeSession> }>()
    const envio = Promise.withResolvers<unknown>()
    const { session, calls } = install(() => envio.promise)
    session.unrevert.mockReturnValueOnce(undo.promise)
    const cliente = useServer.getState().client!
    const reabierta = makeSession('s1', D, { title: 'Reabierta', revert: { messageID: marca } })
    Object.assign(session, { list: async () => ({ data: [reabierta] }) })
    Object.assign(cliente, { permission: { list: async () => ({ data: [] }) }, question: { list: async () => ({ data: [] }) } })
    useCode.setState({ openDirectories: [D] })
    const intento = useCode.getState().editAndRetry('m3', 'texto editado')
    try {
      await vi.waitFor(() => expect(session.promptAsync).toHaveBeenCalledOnce())
      expect(calls).toEqual(['revert:m3', 'prompt'])
      envio.resolve({ error: { message: 'rechazado' }, response: { ok: false, status: 403 } })
      await vi.waitFor(() => expect(session.unrevert).toHaveBeenCalledOnce())
      useCode.getState().closeOneProject(D)
      expect(useCode.getState().sessions.s1).toBeUndefined()
      await useCode.getState().openProject(D, { fresh: true })
      expect(useServer.getState().client).toBe(cliente)
      expect(useCode.getState().sessionProject.s1).toBe(D)
      expect(useCode.getState().sessions.s1.revert?.messageID).toBe(marca)
      const info = userMessage('m1', 's1')
      const parte = textPart('p1', 'm1', 's1', 'texto de la reapertura')
      useCode.getState().applyEvent(msgUpdated(info, D).event, D)
      useCode.getState().applyEvent(partUpdated(parte, D).event, D)
      undo.resolve({ data: makeSession('s1', D) })
      expect(await intento).toBe(false)
      expect(session.unrevert).toHaveBeenCalledOnce()
      expect(useCode.getState().sessions.s1.revert).toBeUndefined()
      expect(useCode.getState().sessions.s1.title).toBe('Reabierta')
      expect(useCode.getState().messages.s1).toEqual([{ info, parts: [parte] }])
      expect(useCode.getState().errors.s1).toBeFalsy()
    } finally {
      undo.resolve({ data: makeSession('s1', D) })
      envio.resolve({ error: 'envío rechazado' })
      await intento
    }
  })

  it('recupera el nuevo turno de la lectura concurrente si faltó su evento sin duplicar el envío', async () => {
    const envio = Promise.withResolvers<unknown>()
    const { session } = install(() => envio.promise)
    const latest = { info: userMessage('m5', 's1'), parts: [textPart('p5', 'm5', 's1', 'nuevo texto')] }
    const data = [...useCode.getState().messages.s1.slice(0, 2), latest]
    session.messages.mockResolvedValue({ data } as never)
    const intento = useCode.getState().editAndRetry('m3', 'nuevo texto')
    try {
      await vi.waitFor(() => expect(session.promptAsync).toHaveBeenCalledOnce())
      await useCode.getState().selectSession('s1')
      envio.resolve({ data: {} })
      expect(await intento).toBe(true)
      await vi.waitFor(() => expect(useCode.getState().messages.s1).toEqual(data))
      expect(session.promptAsync).toHaveBeenCalledOnce()
      expect(session.messages.mock.calls.length).toBeLessThanOrEqual(2)
      expect(session.unrevert).not.toHaveBeenCalled()
    } finally {
      envio.resolve({ data: {} })
      await intento
    }
  })

  it('texto vacío sin adjuntos no envía nada', async () => {
    const { session } = install()
    expect(await useCode.getState().editAndRetry('m1', '  ')).toBe(false)
    expect(session.revert).not.toHaveBeenCalled()
  })
})
