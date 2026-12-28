import { afterEach, describe, expect, it, vi } from 'vitest'
import { pickedElement } from '../../../../../test/fixtures/element'
import { makeElementAttachment } from '../../browser/element-context'

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

const sid = 'ses_control'
const folder = '/tmp/control'
const source = 'http://tasks'
const model = { providerID: 'opencode', modelID: 'gratis-free' }
const draft = 'Mira también el resumen'
const file = { name: 'a.txt', relPath: 'a.txt', path: folder + '/a.txt', size: 4, mtime: 1 }
const element = makeElementAttachment(pickedElement())

async function setup(fullAccess = true) {
  vi.resetModules()
  localStorage.clear()
  const check = vi.fn(async () => true)
  const invoke = vi.fn(async (channel: string, req?: unknown) => {
    if (channel === 'computer:chatLayout') {
      expect(req).toEqual({ sessionId: sid, layout: 'check' })
      return { ok: true, data: await check() }
    }
    if (channel === 'tasks:catalog:confirm') return { ok: true, data: true }
    return { ok: true, data: channel === 'computer:state' ? { stopped: false } : null }
  })
  ;(window as unknown as { api: unknown }).api = {
    invoke: async () => ({ ok: true, data: null }),
    tasks: { invoke, on: () => () => undefined }
  }
  const { useTasks } = await import('./store')
  const { useSessions } = await import('../../../stores/sessions')
  const { useProviders } = await import('../../../stores/providers')
  const { sendControlInstruction } = await import('./actions')
  const cost = { input: 0, output: 0, cache: { read: 0, write: 0 } }
  const catalog = [{ id: model.providerID, models: { [model.modelID]: { id: model.modelID, cost } } }]
  useProviders.setState({ providers: catalog as never, loaded: true })
  const providers = vi.fn(async () => ({ data: { providers: catalog } }))
  const session = {
    promptAsync: vi.fn(async (_body: unknown): Promise<{ error?: Error }> => ({})),
    status: vi.fn(async () => ({ data: { [sid]: { type: 'busy' } } })),
    abort: vi.fn(),
    create: vi.fn()
  }
  const agent = fullAccess ? 'computer' : 'tasks'
  const directory = fullAccess ? folder : '/win/c/control'
  const user = {
    info: { id: 'msg_1', role: 'user', agent, model: { ...model, variant: 'high' } },
    parts: [{ type: 'text', text: 'Revisa los datos', metadata: { lazunox_free_only: true } }]
  }
  useSessions.getState().upsertSession({ id: sid, directory, time: { created: 1, updated: 1 } } as never, source)
  useSessions.setState({ messages: { [sid]: [user as never] }, status: { [sid]: 'busy' } })
  useTasks.setState({
    client: { session, config: { providers } } as never,
    folder,
    conn: { folder, directory, baseUrl: source, fullAccess, sandboxed: !fullAccess } as never,
    phase: 'ready',
    activeTaskId: sid,
    chatStatus: { state: 'active', sessionId: sid },
    taskModel: { ...model, modelID: 'otro' },
    lastAction: { tool: 'screenshot', phase: 'start', at: 42 },
    draft,
    attachments: [file],
    elements: [element]
  })
  const send = () => sendControlInstruction(sid, draft)
  return { useTasks, useSessions, session, providers, invoke, check, send, agent, directory }
}

afterEach(() => {
  vi.restoreAllMocks()
  delete (window as unknown as { api?: unknown }).api
})

describe('Instrucción durante el control del equipo', () => {
  it.each([true, false])('registra su origen en main y declara si es de Control total (%s)', async (full) => {
    const { send, session, invoke } = await setup(full)
    const { api } = await import('../../../lib/api')
    const turns = vi.spyOn(api, 'invoke').mockImplementation((async (channel: string) => ({
      ok: true,
      data: channel === 'turns:start' ? 'msg_origen' : null
    })) as never)
    expect(await send()).toBe(true)
    expect(turns.mock.calls.filter(([c]) => c === 'turns:start')).toEqual([
      ['turns:start', full ? { sessionID: sid, fullAccess: true } : { sessionID: sid }]
    ])
    // El mensaje sale con el id que registró main.
    expect(session.promptAsync.mock.calls[0][0]).toMatchObject({ messageID: 'msg_origen' })
    expect(turns.mock.invocationCallOrder[0]).toBeLessThan(session.promptAsync.mock.invocationCallOrder[0])
    expect(invoke.mock.calls.map(([c]) => c)).toContain('computer:chatLayout')
  })

  it.each([true, false])('envía una vez al turno original con sus adjuntos, modelo y tarifa (control total %s)', async (full) => {
    const { useTasks, useSessions, session, providers, invoke, check, send, agent, directory } = await setup(full)
    const sending = send()
    expect(await send()).toBe(false)
    expect(await sending).toBe(true)
    expect(session.promptAsync).toHaveBeenCalledTimes(1)
    expect(session.promptAsync.mock.calls[0][0]).toMatchObject({
      sessionID: sid,
      directory,
      agent,
      model,
      variant: 'high',
      parts: [
        { type: 'text', text: expect.stringContaining(draft), metadata: { lazunox_free_only: true } },
        { type: 'text', synthetic: true, metadata: { kind: 'browser_element' } },
        { type: 'file', mime: 'image/jpeg' }
      ]
    })
    expect(JSON.stringify(session.promptAsync.mock.calls[0][0])).toContain(file.relPath)
    expect(providers).toHaveBeenCalledWith({ directory })
    expect(check).toHaveBeenCalledOnce()
    expect(check.mock.invocationCallOrder[0]).toBeLessThan(session.promptAsync.mock.invocationCallOrder[0])
    expect(session.abort).not.toHaveBeenCalled()
    expect(session.create).not.toHaveBeenCalled()
    expect(invoke.mock.calls.map(([ch]) => ch)).not.toContain('tasks:restore:create')
    expect(useSessions.getState().status[sid]).toBe('busy')
    expect(useTasks.getState()).toMatchObject({ draft: '', attachments: [], elements: [], sending: false, lastAction: { at: 42 } })
  })

  it.each(['rechazo', 'desconexión'])('conserva el turno y el borrador ante %s', async (kind) => {
    const { useTasks, useSessions, session, send } = await setup()
    const error = new Error('sin red')
    if (kind === 'rechazo') session.promptAsync.mockResolvedValueOnce({ error })
    else session.promptAsync.mockRejectedValueOnce(error)
    await expect(send()).rejects.toThrow('sin red')
    expect(useSessions.getState().status[sid]).toBe('busy')
    expect(useSessions.getState().errors[sid] ?? null).toBeNull()
    expect(useTasks.getState()).toMatchObject({ draft, attachments: [file], elements: [element], sending: false })
    expect(session.abort).not.toHaveBeenCalled()
  })

  it.each(['fin', 'edición', 'otra tarea', 'otra conexión'])('solo retira lo enviado al aceptar, incluso tras %s', async (change) => {
    const { useTasks, useSessions, session, send } = await setup()
    const other = { ...file, name: 'b.txt', relPath: 'b.txt' }
    session.promptAsync.mockImplementationOnce(async () => {
      useSessions.getState().setStatus(sid, 'idle')
      useTasks.setState({ chatStatus: { state: 'idle' } })
      if (change === 'edición') useTasks.setState({ draft: 'otro', attachments: [file, other] })
      if (change === 'otra tarea') useTasks.setState({ activeTaskId: 'otra' })
      if (change === 'otra conexión') useTasks.setState({ conn: { ...useTasks.getState().conn! } })
      return {}
    })
    expect(await send()).toBe(true)
    expect(useSessions.getState().status[sid]).toBe('idle')
    const now = useTasks.getState()
    if (change === 'fin') expect(now).toMatchObject({ draft: '', attachments: [], elements: [] })
    else if (change === 'edición') expect(now).toMatchObject({ draft: 'otro', attachments: [other], elements: [] })
    else expect(now).toMatchObject({ draft, attachments: [file], elements: [element] })
  })

  it.each(['retry', 'idle'])('el estado %s del motor prevalece sobre busy local sin abortar', async (type) => {
    const { session, send } = await setup()
    session.status.mockResolvedValueOnce({ data: { [sid]: { type } } })
    expect(await send()).toBe(false)
    expect(session.abort).not.toHaveBeenCalled()
    expect(session.promptAsync).not.toHaveBeenCalled()
  })

  it('verifica la tarifa del motor de destino incluso durante el control', async () => {
    const { providers, session, send } = await setup()
    providers.mockResolvedValueOnce({ data: { providers: [] } })
    await expect(send()).rejects.toThrow()
    expect(session.promptAsync).not.toHaveBeenCalled()
  })

  it.each([
    'main rechaza',
    'control detenido',
    'otra tarea',
    'otro control',
    'otra conexión',
    'otro motor',
    'permiso de un ayudante',
    'pregunta',
    'acceso',
    'compactación',
    'retry',
    'idle'
  ])('comprueba de nuevo antes del POST si cambia el estado durante la última consulta (%s)', async (change) => {
    const { useTasks, useSessions, session, check, send, directory } = await setup()
    const compact = await import('../../../lib/compactacion')
    check.mockImplementationOnce(async () => {
      if (change === 'control detenido') useTasks.setState({ controlStoppedAt: 123 })
      if (change === 'otra tarea') useTasks.setState({ activeTaskId: 'otra' })
      if (change === 'otro control') useTasks.setState({ chatStatus: { state: 'active', sessionId: 'otra' } })
      if (change === 'otra conexión') useTasks.setState({ conn: { ...useTasks.getState().conn! } })
      if (change === 'otro motor') useSessions.setState({ sessionSource: { [sid]: 'http://otro' } })
      if (change === 'permiso de un ayudante') {
        useSessions.getState().upsertSession({ id: 'hijo', parentID: sid, directory, time: { created: 1, updated: 1 } } as never, source)
        useTasks.setState({ permissions: { p: { sessionID: 'hijo' } as never } })
      }
      if (change === 'pregunta') useTasks.setState({ questions: { q: { sessionID: sid } as never } })
      if (change === 'acceso') useTasks.setState({ accessRequest: { id: 'req' } as never })
      if (change === 'compactación') vi.spyOn(compact, 'faseCompactacion').mockReturnValue('activa')
      if (change === 'retry' || change === 'idle') useSessions.getState().setStatus(sid, change)
      return change !== 'main rechaza'
    })
    expect(await send()).toBe(false)
    expect(check).toHaveBeenCalledOnce()
    expect(session.promptAsync).not.toHaveBeenCalled()
    expect(session.abort).not.toHaveBeenCalled()
    expect(useTasks.getState()).toMatchObject({ draft, attachments: [file], elements: [element], sending: false })
  })

  it.each([true, false])('conserva el esfuerzo del turno en curso; si lo puso la app (%s), sigue sin ser una elección', async (auto) => {
    const { useSessions, session, send } = await setup()
    const [entry] = useSessions.getState().messages[sid]!
    const metadata = { lazunox_free_only: true, ...(auto ? { lazunox_auto_variant: true } : {}) }
    useSessions.setState({
      messages: {
        [sid]: [
          {
            info: { ...entry!.info, model: { ...model, variant: 'low' } },
            parts: [{ type: 'text', text: 'Haz un video', metadata }]
          } as never
        ]
      }
    })
    expect(await send()).toBe(true)
    const body = session.promptAsync.mock.calls[0][0] as { parts: { metadata: unknown }[] }
    expect(body).toMatchObject({ variant: 'low' })
    expect(body.parts[0]!.metadata).toEqual(metadata)
  })
})
