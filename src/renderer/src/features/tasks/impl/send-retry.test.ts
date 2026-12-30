import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
const MODEL = { providerID: 'opencode', modelID: 'nuevo' }
const ATT = { name: 'a.txt', relPath: 'a.txt', path: '/tmp/p/a.txt' }
let tasks: typeof import('./store')
let actions: typeof import('./actions')
let sessions: typeof import('../../../stores/sessions').useSessions
let abort: ReturnType<typeof vi.fn>
let prompt: ReturnType<typeof vi.fn>
const state = () => tasks.useTasks.getState()
const sent = () => prompt.mock.calls.map(([p]) => p.parts[0].text)
const status = (run: 'busy' | 'idle' | 'retry') => sessions.getState().setStatus('s1', run)

beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  tasks = await import('./store')
  actions = await import('./actions')
  ;({ useSessions: sessions } = await import('../../../stores/sessions'))
  abort = vi.fn(async () => {
    status('idle')
    return { data: true }
  })
  prompt = vi.fn(async () => ({ data: {} }))
  tasks.useTasks.setState({
    client: { session: { abort, promptAsync: prompt, status: vi.fn(async () => ({ data: {} })) } } as never,
    folder: '/tmp/p',
    activeTaskId: 's1',
    phase: 'ready',
    conn: {
      folder: '/tmp/p',
      directory: '/tmp/p',
      pathMap: { kind: 'identity' },
      baseUrl: 'http://x',
      fullAccess: false,
      sandboxed: false
    } as never
  })
})

describe('Overdrive: envío durante la compactación', () => {
  it.each(['éxito', 'fallo', 'cambio de tarea'])('espera la reanudación sin abortar retry ni perder adjuntos (%s)', async (result) => {
    const compact = await import('../../../lib/compactacion')
    const phase = vi.spyOn(compact, 'faseCompactacion').mockReturnValue('pausada')
    const done = Promise.withResolvers<boolean>()
    const prepare = vi.spyOn(compact, 'prepararEnvioCompactado').mockReturnValue(done.promise)
    tasks.useTasks.setState({ draft: 'continúa', attachments: [ATT as never] })
    status('retry')
    const sending = actions.sendToTask('continúa', MODEL)
    await actions.sendToTask('duplicado', MODEL)
    expect(prepare).toHaveBeenCalledTimes(1)
    expect(prepare).toHaveBeenCalledWith('s1')
    expect(prompt).not.toHaveBeenCalled()
    expect(abort).not.toHaveBeenCalled()
    if (result === 'cambio de tarea') tasks.useTasks.setState({ activeTaskId: 's2' })
    phase.mockReturnValue(undefined)
    done.resolve(result !== 'fallo')
    await sending
    expect(state().sending).toBe(false)
    if (result === 'éxito') {
      expect(sent()).toEqual([expect.stringContaining('continúa')])
      expect(sent()[0]).toContain(ATT.relPath)
      expect(state().draft).toBe('')
      expect(state().attachments).toEqual([])
    } else {
      expect(prompt).not.toHaveBeenCalled()
      expect(state().draft).toBe('continúa')
      expect(state().attachments).toEqual([ATT])
    }
  })

  it.each([true, false])('la consulta lateral solo envía en su propia sesión si sigue abierta (%s)', async (open) => {
    const compact = await import('../../../lib/compactacion')
    const phase = vi.spyOn(compact, 'faseCompactacion').mockImplementation((id) => (id === 'hija' ? 'pausada' : undefined))
    const done = Promise.withResolvers<boolean>()
    const prepare = vi.spyOn(compact, 'prepararEnvioCompactado').mockReturnValue(done.promise)
    sessions.setState({ loaded: { s1: true }, messages: { s1: [] } })
    tasks.useTasks.setState({ sideChat: { taskId: 's1', sessionId: 'hija' } })
    const sending = actions.sendSideChat('solo en la hija')
    expect(prepare).toHaveBeenCalledWith('hija')
    expect(prompt).not.toHaveBeenCalled()
    if (!open) tasks.useTasks.setState({ sideChat: null })
    phase.mockReturnValue(undefined)
    done.resolve(true)
    expect(await sending).toBe(open)
    expect(prompt).toHaveBeenCalledTimes(open ? 1 : 0)
    if (open) expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ sessionID: 'hija' }))
  })

  it('una compactación manual fallida libera el bloqueo y conserva el borrador', async () => {
    const { faseCompactacion } = await import('../../../lib/compactacion')
    const done = Promise.withResolvers<{ error: Error }>()
    state().client!.session.summarize = vi.fn(() => done.promise) as never
    tasks.useTasks.setState({ draft: 'sigue' })
    const manual = actions.compactTask('s1')
    expect(faseCompactacion('s1')).toBe('activa')
    await actions.sendToTask('sigue', MODEL)
    expect(prompt).not.toHaveBeenCalled()
    expect(state().draft).toBe('sigue')
    done.resolve({ error: new Error('sin red') })
    await manual
    expect(faseCompactacion('s1')).toBeUndefined()
    expect(sessions.getState().status.s1).toBe('idle')
  })

  it('una desconexión al enviar permite reintentar la consulta lateral', async () => {
    sessions.setState({ loaded: { s1: true }, messages: { s1: [] } })
    tasks.useTasks.setState({ sideChat: { taskId: 's1', sessionId: 'hija' } })
    prompt.mockRejectedValueOnce(new Error('sin red'))
    await expect(actions.sendSideChat('pregunta')).rejects.toThrow('sin red')
    expect(sessions.getState().status.hija).toBe('idle')
    expect(await actions.sendSideChat('pregunta')).toBe(true)
  })
})

describe('Overdrive: envío durante retry sin cola', () => {
  it('elige otro modelo durante retry, aborta y envía con ese modelo y adjuntos', async () => {
    status('retry')
    tasks.setTaskModel(MODEL)
    tasks.useTasks.setState({ attachments: [ATT as never], draft: 'continúa' })
    expect(state().taskModel).toEqual(MODEL)
    await actions.sendToTask('continúa', tasks.currentTasksModel())
    expect(abort.mock.calls[0][0]).toEqual({ sessionID: 's1', directory: '/tmp/p' })
    expect(prompt).toHaveBeenCalledTimes(1)
    expect(prompt.mock.calls[0][0]).toMatchObject({ sessionID: 's1', model: MODEL })
    expect(sent()[0]).toContain('continúa')
    expect(sent()[0]).toContain('a.txt')
    expect(abort.mock.invocationCallOrder[0]).toBeLessThan(prompt.mock.invocationCallOrder[0])
    expect(state().attachments).toEqual([])
    expect(state().draft).toBe('')
    expect(state().sending).toBe(false)
  })

  it('busy no aborta ni envía; conserva el borrador y los adjuntos sin envío automático posterior', async () => {
    status('busy')
    tasks.useTasks.setState({ attachments: [ATT as never], draft: 'uno' })
    await actions.sendToTask('uno', MODEL)
    await actions.sendToTask('dos', MODEL)
    expect(state().attachments).toEqual([ATT])
    expect(state().draft).toBe('uno')
    expect(state().sending).toBe(false)
    status('retry')
    status('idle')
    await Promise.resolve()
    expect(abort).not.toHaveBeenCalled()
    expect(prompt).not.toHaveBeenCalled()
  })

  it.each(['respuesta', 'excepción'])('un fallo de abort (%s) no envía ni borra el borrador y los adjuntos', async (failure) => {
    if (failure === 'respuesta') abort.mockResolvedValueOnce({ error: new Error('sin red') })
    else abort.mockRejectedValueOnce(new Error('sin red'))
    status('retry')
    tasks.useTasks.setState({ attachments: [ATT as never], draft: 'uno' })
    await expect(actions.sendToTask('uno', MODEL)).rejects.toThrow('sin red')
    expect(state().attachments).toEqual([ATT])
    expect(state().draft).toBe('uno')
    expect(state().sending).toBe(false)
    expect(prompt).not.toHaveBeenCalled()
  })

  it('el rechazo del proveedor conserva el error completo tras abortar retry', async () => {
    const error = { name: 'APIError', data: { message: 'Allowance exhausted', statusCode: 429, isRetryable: false } }
    prompt.mockResolvedValueOnce({ error } as never)
    status('retry')
    await actions.sendToTask('uno', MODEL)
    const { ErrorDeEnvio } = await import('../../../lib/conversation/errors')
    const aviso = sessions.getState().errors.s1
    expect(aviso).toBeInstanceOf(ErrorDeEnvio)
    expect((aviso as Error).cause).toBe(error)
    expect(sessions.getState().status.s1).toBe('idle')
    expect(state().sending).toBe(false)
  })

  it('un doble envío mientras aborta solo envía el primero', async () => {
    let release!: () => void
    abort.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ data: true })
        })
    )
    status('retry')
    const sending = actions.sendToTask('uno', MODEL)
    await actions.sendToTask('dos', MODEL)
    expect(state().sending).toBe(true)
    expect(prompt).not.toHaveBeenCalled()
    release()
    await sending
    expect(abort).toHaveBeenCalledTimes(1)
    expect(sent()).toEqual(['uno'])
  })

  it('Detener mientras se aborta el retry invalida el envío anterior y conserva el borrador', async () => {
    const pending = Promise.withResolvers<{ data: boolean }>()
    abort.mockReturnValueOnce(pending.promise)
    status('retry')
    tasks.useTasks.setState({ draft: 'continúa', attachments: [ATT as never] })
    const sending = actions.sendToTask('continúa', MODEL)
    expect(abort).toHaveBeenCalledTimes(1)
    await actions.abortTask()
    expect(abort).toHaveBeenCalledTimes(2)
    pending.resolve({ data: true })
    await sending
    expect(prompt).not.toHaveBeenCalled()
    expect(state()).toMatchObject({ sending: false, draft: 'continúa', attachments: [ATT] })
    const { permissionCycle } = await import('./permission-cycle')
    expect(permissionCycle(state().client!).stopped.has('s1')).toBe(true)
  })

  it('cambiar de conversación durante abort envía a la de origen, nunca a la otra, y una sola vez al volver', async () => {
    let release!: () => void
    abort.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ data: true })
        })
    )
    tasks.useTasks.setState({ attachments: [ATT as never], draft: 'uno' })
    status('retry')
    const sending = actions.sendToTask('uno', MODEL)
    tasks.useTasks.setState({ activeTaskId: 'otra' })
    release()
    await sending
    expect(prompt.mock.calls.map(([p]) => [p.sessionID, p.directory])).toEqual([['s1', '/tmp/p']])
    expect(state()).toMatchObject({ activeTaskId: 'otra', draft: '', attachments: [] })
    tasks.useTasks.setState({ activeTaskId: 's1' })
    await Promise.resolve()
    expect(prompt).toHaveBeenCalledTimes(1)
  })
})

it('error terminal del proveedor por evento persiste después de idle', () => {
  const error = { name: 'APIError', data: { message: 'Allowance exhausted', statusCode: 429, isRetryable: false } }
  sessions.getState().applyEvent({ id: 'quota-error', type: 'session.error', properties: { sessionID: 's1', error } } as never)
  status('idle')
  expect(sessions.getState().errors.s1).toEqual(error)
})

describe('Overdrive: parada confirmada antes de reemplazar un turno', () => {
  it.each(['retry', 'editar'])('%s no sustituye el turno si el motor deniega la parada o devuelve un estado inválido', async (mode) => {
    const sdk = state().client!.session
    sdk.revert = vi.fn(async () => ({ data: undefined })) as never
    tasks.setTaskModel(MODEL)
    tasks.useTasks.setState({ draft: 'nuevo', attachments: [ATT as never] })
    const replace = () => (mode === 'retry' ? actions.sendToTask('nuevo', MODEL) : actions.editAndRetry('s1', 'm1', 'nuevo'))
    status('retry')
    abort.mockResolvedValueOnce({ data: false })
    await expect(replace()).rejects.toThrow()
    expect(sdk.status).not.toHaveBeenCalled()
    abort.mockResolvedValueOnce({ data: true })
    vi.mocked(sdk.status).mockResolvedValueOnce({ data: { s1: {} } } as never)
    await expect(replace()).rejects.toThrow()
    expect(sdk.revert).not.toHaveBeenCalled()
    expect(prompt).not.toHaveBeenCalled()
    expect(sessions.getState().status.s1).toBe('retry')
    expect(state()).toMatchObject({ sending: false, draft: 'nuevo', attachments: [ATT] })
  })

  it.each(['abort', 'status'])('un %s sin respuesta libera el compositor y una respuesta tardía no dispara la edición', async (method) => {
    const sdk = state().client!.session
    sdk.revert = vi.fn() as never
    tasks.setTaskModel(MODEL)
    const pending = Promise.withResolvers<void>()
    status('busy')
    if (method === 'abort')
      abort.mockImplementationOnce(async () => {
        await pending.promise
        return { data: true }
      })
    else {
      abort.mockResolvedValueOnce({ data: true })
      vi.mocked(sdk.status).mockImplementationOnce(async () => {
        await pending.promise
        return { data: {} } as never
      })
    }
    vi.useFakeTimers()
    try {
      const sending = actions.editAndRetry('s1', 'm1', 'editar').catch((e: unknown) => e)
      await vi.advanceTimersByTimeAsync(5200)
      const result = await Promise.race([sending, Promise.resolve('pendiente')])
      pending.resolve()
      await sending
      expect(result).toBeInstanceOf(Error)
      expect(state().sending).toBe(false)
      expect(sessions.getState().status.s1).toBe('busy')
      expect(sdk.revert).not.toHaveBeenCalled()
      expect(prompt).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([false, true])('durante retry espera el reposo, ignora el doble clic y respeta Detener (%s)', async (stop) => {
    status('retry')
    tasks.useTasks.setState({ draft: 'uno', attachments: [ATT as never] })
    const pending = Promise.withResolvers<void>()
    const sdk = state().client!.session
    vi.mocked(sdk.status).mockImplementationOnce(async () => {
      await pending.promise
      return { data: {} } as never
    })
    const sending = actions.sendToTask('uno', MODEL)
    await actions.sendToTask('dos', MODEL)
    await vi.waitFor(() => expect(sdk.status).toHaveBeenCalledTimes(1))
    expect(prompt).not.toHaveBeenCalled()
    if (stop) await actions.abortTask()
    pending.resolve()
    await sending
    expect(state().sending).toBe(false)
    expect(prompt).toHaveBeenCalledTimes(stop ? 0 : 1)
    if (stop) expect(state()).toMatchObject({ draft: 'uno', attachments: [ATT] })
    else expect(sent()[0]).toContain('uno')
  })
})

describe('Overdrive: editar y reintentar conserva el destino', () => {
  it.each(['m1', 'm2'])('si se pierde el acuse de revert, solo recupera el recorte seleccionado (%s)', async (messageID) => {
    const sdk = state().client!.session
    tasks.setTaskModel(MODEL)
    sdk.revert = vi.fn(async () => {
      throw new Error('sin red')
    }) as never
    sdk.get = vi.fn(async () => ({ data: { id: 's1', revert: { messageID } } })) as never
    sdk.unrevert = vi.fn(async () => ({ data: { id: 's1' } })) as never
    await expect(actions.editAndRetry('s1', 'm1', 'texto')).rejects.toThrow('sin red')
    expect(sdk.unrevert).toHaveBeenCalledTimes(messageID === 'm1' ? 1 : 0)
    expect(prompt).not.toHaveBeenCalled()
    expect(state().sending).toBe(false)
  })
  async function pauseRevert() {
    const sdk = state().client!.session
    const gate = Promise.withResolvers<void>()
    sdk.revert = vi.fn(async () => {
      await gate.promise
      return { data: { id: 's1', revert: { messageID: 'm1' } } }
    }) as never
    sdk.unrevert = vi.fn(async () => ({ data: undefined })) as never
    sdk.messages = vi.fn(async () => ({ data: [] })) as never
    sdk.status = vi.fn(async () => ({ data: {} })) as never
    sdk.todo = vi.fn(async () => ({ data: [] })) as never
    tasks.setTaskModel(MODEL)
    const sending = actions.editAndRetry('s1', 'm1', 'editar tarea uno')
    await vi.waitFor(() =>
      expect(sdk.revert).toHaveBeenCalledWith(
        expect.objectContaining({ sessionID: 's1' }),
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      )
    )
    return { sdk, gate, sending }
  }

  it('no vuelve a enviar si empieza la compactación mientras se recorta el historial', async () => {
    const { iniciarCompactacion } = await import('../../../lib/compactacion')
    const { gate, sending, sdk } = await pauseRevert()
    const finish = iniciarCompactacion('s1')
    try {
      gate.resolve()
      await expect(sending).rejects.toThrow()
      expect(sdk.unrevert).toHaveBeenCalledOnce()
      expect(prompt).not.toHaveBeenCalled()
      expect(state().sending).toBe(false)
    } finally {
      finish()
    }
  })

  it('editar mientras espera un permiso retira la tarjeta y no aprovecha una aprobación del turno anterior', async () => {
    const reply = vi.fn(async () => ({ data: true }))
    const client = state().client!
    Object.assign(client, { permission: { reply } })
    const old = { id: 'per_old', sessionID: 's1', permission: 'bash', metadata: {}, patterns: ['cat notas.txt'] }
    tasks.useTasks.setState({ permissions: { [old.id]: old as never } })
    status('busy')
    const { gate, sending } = await pauseRevert()
    expect(state().permissions).toEqual({})
    expect(reply).toHaveBeenCalledWith({ requestID: old.id, directory: '/tmp/p', reply: 'reject' })
    gate.resolve()
    await sending
    await actions.replyPermission(old.id, 'once')
    expect(reply).toHaveBeenCalledTimes(1)
    expect(sent()).toEqual(['editar tarea uno'])
  })

  it('un aborto fallido no restaura archivos ni reenvía el mensaje editado', async () => {
    const session = state().client!.session
    session.revert = vi.fn() as never
    abort.mockResolvedValueOnce({ error: new Error('sin red') })
    status('busy')
    tasks.setTaskModel(MODEL)
    await expect(actions.editAndRetry('s1', 'm1', 'corrección')).rejects.toThrow('sin red')
    expect(session.revert).not.toHaveBeenCalled()
    expect(prompt).not.toHaveBeenCalled()
    expect(state().sending).toBe(false)
  })

  it.each(['aceptación', 'rechazo'])('editar tras Detener reanuda permisos solo al admitir el envío (%s)', async (outcome) => {
    const { permissionCycle } = await import('./permission-cycle')
    const cycle = permissionCycle(state().client!)
    const cw = vi.spyOn(await import('../bridge'), 'cw')
    const turn = { folder: '/tmp/p', fullAccess: false, sessionId: 's1' }
    const turns = () => cw.mock.calls.filter(([channel]) => channel === 'tasks:auto:turn').map(([, req]) => req)
    const stopped = { ...turn, stopped: true }
    try {
      await actions.abortTask()
      expect(turns()).toEqual([stopped])
      const admission = Promise.withResolvers<{ data: object } | { error: Error }>()
      prompt.mockReturnValueOnce(admission.promise)
      const { gate, sending } = await pauseRevert()
      gate.resolve()
      await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1))
      expect(turns()).toEqual([stopped])
      if (outcome === 'rechazo') {
        admission.resolve({ error: new Error('sin red') })
        await expect(sending).rejects.toThrow('sin red')
        expect(turns()).toEqual([stopped])
        expect(cycle.stopped.has('s1')).toBe(true)
      } else {
        admission.resolve({ data: {} })
        await sending
        expect(turns()).toEqual([stopped, { ...turn, stopped: false }])
        expect(cycle.stopped.has('s1')).toBe(false)
      }
    } finally {
      cw.mockRestore()
    }
  })

  it.each(['aceptación', 'rechazo'])('la %s afecta solo a la tarea editada si cambia la selección', async (outcome) => {
    if (outcome === 'rechazo') prompt.mockResolvedValueOnce({ error: new Error('sin red') })
    const { sdk, gate, sending } = await pauseRevert()
    const result = outcome === 'rechazo' ? expect(sending).rejects.toThrow('sin red') : sending
    tasks.useTasks.setState({ activeTaskId: 's2', draft: 'borrador de s2', attachments: [ATT as never] })
    gate.resolve()
    await result

    expect(prompt).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionID: 's1',
        directory: '/tmp/p',
        model: MODEL,
        parts: [{ type: 'text', text: 'editar tarea uno' }]
      })
    )
    expect(state()).toMatchObject({ activeTaskId: 's2', draft: 'borrador de s2', attachments: [ATT] })
    if (outcome === 'rechazo')
      expect(sdk.unrevert).toHaveBeenCalledWith(
        { sessionID: 's1', directory: '/tmp/p' },
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      )
    else expect(sdk.unrevert).not.toHaveBeenCalled()
  })

  it('un cambio de carpeta durante revert cancela el envío y recupera la conversación original', async () => {
    const { sdk, gate, sending } = await pauseRevert()
    const result = expect(sending).rejects.toThrow()
    const nextPrompt = vi.fn()
    tasks.useTasks.setState({
      folder: '/tmp/otra',
      client: { session: { promptAsync: nextPrompt } } as never,
      activeTaskId: 's2',
      draft: 'borrador de s2'
    })
    gate.resolve()
    await result

    expect(prompt).not.toHaveBeenCalled()
    expect(nextPrompt).not.toHaveBeenCalled()
    expect(sdk.unrevert).toHaveBeenCalledWith(
      { sessionID: 's1', directory: '/tmp/p' },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    )
    expect(state()).toMatchObject({ folder: '/tmp/otra', activeTaskId: 's2', draft: 'borrador de s2' })
  })
})

it.each([500, 503, 504])('distingue el envío rechazado del último turno del historial (%i)', async (statusCode) => {
  const result = { error: { name: 'UnknownError', data: { message: 'Sin guardar' } }, response: new Response(null, { status: statusCode }) }
  const { ErrorDeEnvio } = await import('../../../lib/conversation/errors')
  prompt.mockResolvedValueOnce(result)
  tasks.useTasks.setState({ draft: 'segundo' })
  await actions.sendToTask('segundo', MODEL)
  expect(sessions.getState().errors.s1).toBeInstanceOf(ErrorDeEnvio)
  expect(state().draft).toBe('segundo')
  expect(sent()).toEqual(['segundo'])
})
