import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  assistantMessage,
  makeSession,
  nextEventId,
  resetEventIds,
  statusIdle,
  textPart,
  userMessage
} from '../../../../../test/fixtures/events'
import type { TextPart, UserMessage } from '@opencode-ai/sdk/v2/client'
import type { OcEvent } from '../../../lib/opencode'
import type { CodeMessage } from './types'

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
let useCode: (typeof import('./store'))['useCode']
let useExtrasPrefs: (typeof import('../../settings/preferences'))['useExtrasPrefs']
let useSettings: (typeof import('../../../stores/settings'))['useSettings']
const D = '/work/code'
const old = { providerID: 'p', modelID: 'old' }
const next = { providerID: 'p', modelID: 'new' }
const promptAsync = vi.fn(async (_args: unknown) => ({ data: {} }))
const command = vi.fn(async (_args: unknown) => ({ data: {} }))
const messages = vi.fn(async (_args: unknown): Promise<{ data: CodeMessage[] }> => ({ data: [] }))
const payload = (sessionID = 's1') => ({ sessionID, anterior: old, nuevo: { ...next, variant: 'high' }, motivo: 'Lo pidió la persona' })
const event = (properties: unknown): OcEvent => ({ id: nextEventId(), type: 'session.modelo.cambiado', properties }) as unknown as OcEvent
const apply = (properties: unknown = payload(), dir = D) => useCode.getState().applyEvent(event(properties), dir)
const history = (synthetic = true): CodeMessage[] => [
  { info: userMessage('m1', 's1', { model: old }), parts: [textPart('p1', 'm1', 's1', 'hola')] },
  {
    info: { ...userMessage('m2', 's1', { model: next }), variant: 'high' } as UserMessage,
    parts: [{ ...(textPart('p2', 'm2', 's1', 'seguir') as TextPart), synthetic }]
  },
  { info: assistantMessage('m3', 's1'), parts: [textPart('p3', 'm3', 's1', 'listo')] }
]

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  localStorage.clear()
  resetEventIds()
  ;({ useCode } = await import('./store'))
  ;({ useExtrasPrefs } = await import('../../settings/preferences'))
  ;({ useSettings } = await import('../../../stores/settings'))
  const { useServer } = await import('../../../stores/server')
  const { useProviders } = await import('../../../stores/providers')
  messages.mockImplementation(async () => ({ data: [] }))
  useProviders.setState({
    loaded: true,
    providers: [
      { id: 'p', name: 'Proveedor', models: { old: { id: 'old', name: 'Anterior' }, new: { id: 'new', name: 'Nuevo visible' } } }
    ] as never
  })
  useServer.setState({
    client: {
      session: {
        messages,
        promptAsync,
        command,
        create: async () => ({ data: makeSession('new-session', D) }),
        update: async ({ sessionID }: { sessionID: string }) => ({ data: { id: sessionID } }),
        todo: async () => ({ data: [] })
      }
    } as never
  })
  ;(await import('./permission-rules')).setFolderMcp(D, { items: [], complete: true })
  useCode.setState({
    directory: D,
    sessions: { s1: makeSession('s1', D), s2: makeSession('s2', D) },
    sessionProject: { s1: D, s2: D },
    activeSessionID: 's1',
    model: old,
    variant: 'low'
  })
})

describe('cambio de modelo pedido con palabras en Código', () => {
  it('bloquea un cobro sobrevenido y conserva el modelo gratuito frente al rol de ejecución', async () => {
    const { useProviders } = await import('../../../stores/providers')
    const { useServer } = await import('../../../stores/server')
    const catalog = (output: number) => [
      { id: 'p', models: { old: { cost: { input: 0, output } }, new: { cost: { input: 1, output: 2 } } } }
    ]
    useProviders.setState({ providers: catalog(0) as never })
    const providers = vi
      .fn()
      .mockResolvedValueOnce({ data: { providers: catalog(1) } })
      .mockResolvedValue({ data: { providers: catalog(0) } })
    useServer.setState({ client: { ...useServer.getState().client, config: { providers } } as never })
    useCode.setState({ model: { ...old, freeOnly: true }, agent: 'build' })
    useExtrasPrefs.setState({ prefs: { ...useExtrasPrefs.getState().prefs, planExecModels: { exec: next } } })
    expect(await useCode.getState().send('genera un video')).toBe(false)
    expect(promptAsync).not.toHaveBeenCalled()
    expect(useCode.getState().runState.s1).toBe('idle')
    expect(await useCode.getState().send('genera un video')).toBe(true)
    expect(providers).toHaveBeenCalledWith({ directory: D })
    expect(promptAsync.mock.calls[0][0]).toMatchObject({
      model: old,
      parts: [{ type: 'text', text: 'genera un video', metadata: { lazunox_free_only: true } }]
    })
  })
  it('marcar «solo gratis» en Ajustes vale para una conversación ya abierta con ese modelo', async () => {
    const { useProviders } = await import('../../../stores/providers')
    const { useServer } = await import('../../../stores/server')
    // Lo que hace `setModeModel` con el puente de la app.
    const update = vi.fn(async (patch: object) => useExtrasPrefs.setState({ prefs: { ...useExtrasPrefs.getState().prefs, ...patch } }))
    useExtrasPrefs.setState({ update } as never)
    const { setModeModel } = await import('../../settings/preferences')
    const catalog = (output: number) => [
      { id: 'p', models: { old: { cost: { input: 0, output } }, new: { cost: { input: 1, output: 2 } } } }
    ]
    const cobra = (output: number) => {
      useProviders.setState({ providers: catalog(output) as never })
      const providers = vi.fn().mockResolvedValue({ data: { providers: catalog(output) } })
      useServer.setState({ client: { ...useServer.getState().client, config: { providers } } as never })
    }
    cobra(0)
    expect(await useCode.getState().send('uno')).toBe(true)
    promptAsync.mockClear()
    useCode.setState({ runState: { s1: 'idle' } })
    setModeModel('code', { ...old, freeOnly: true })
    cobra(1)
    expect(await useCode.getState().send('dos')).toBe(false)
    expect(promptAsync).not.toHaveBeenCalled()
    expect(useCode.getState().errors.s1).toBeTruthy()
    // Elegirlo a mano, ya de pago, es una decisión de la persona y también cambia el ajuste.
    useCode.setState({ runState: { s1: 'idle' } })
    useCode.getState().setModel(old)
    expect(await useCode.getState().send('tres')).toBe(true)
    expect(JSON.stringify(promptAsync.mock.calls[0])).not.toContain('lazunox_free_only')
  })
  it('el filtro de Ajustes no alcanza a una conversación que usa otro modelo', async () => {
    const { conversationModel } = await import('../../settings/preferences')
    expect(conversationModel(next, { ...old, freeOnly: true })).toEqual(next)
    expect(conversationModel(old, { ...old, freeOnly: true })).toEqual({ ...old, freeOnly: true })
    expect(conversationModel({ ...old, freeOnly: true }, old)).toEqual({ ...old, freeOnly: true })
    expect(conversationModel(null, old)).toEqual(old)
  })
  it.each([true, false])('un /comando como primer mensaje lleva la elección «solo gratis» (%s) al motor', async (freeOnly) => {
    const { useProviders } = await import('../../../stores/providers')
    const { useServer } = await import('../../../stores/server')
    const catalog = [{ id: 'p', models: { old: { cost: { input: 0, output: 0 } } } }]
    useProviders.setState({ providers: catalog as never })
    const providers = vi.fn(async () => ({ data: { providers: catalog } }))
    useServer.setState({ client: { ...useServer.getState().client, config: { providers } } as never })
    useCode.setState({ model: freeOnly ? { ...old, freeOnly: true } : old, variant: null })
    expect(await useCode.getState().runCommand('revisa', '', {})).toBe(true)
    expect(command).toHaveBeenCalledTimes(1)
    expect((command.mock.calls[0]![0] as Record<string, unknown>).$body_freeOnly).toBe(freeOnly ? true : undefined)
  })
  it('«Reintentar» un /comando bloqueado como primer mensaje reenvía el texto expandido con la marca', async () => {
    const { useProviders } = await import('../../../stores/providers')
    const { useServer } = await import('../../../stores/server')
    const catalog = [{ id: 'p', models: { old: { cost: { input: 0, output: 0 } } } }]
    useProviders.setState({ providers: catalog as never })
    const config = { providers: async () => ({ data: { providers: catalog } }) }
    const session = {
      ...useServer.getState().client!.session,
      revert: async () => ({ data: makeSession('s1', D, { revert: { messageID: 'm1' } }) }),
      status: async () => ({ data: {} })
    }
    useServer.setState({ client: { session, config } as never })
    useCode.setState({
      model: { ...old, freeOnly: true },
      variant: null,
      messages: {
        s1: [
          {
            info: userMessage('m1', 's1', { model: old }),
            parts: [
              textPart('p1', 'm1', 's1', 'Revisa el proyecto entero'),
              { ...(textPart('p2', 'm1', 's1', '') as TextPart), synthetic: true, metadata: { lazunox_free_only: true } }
            ]
          }
        ]
      }
    })
    expect(await useCode.getState().retryLast()).toBe(true)
    expect(command).not.toHaveBeenCalled()
    expect(promptAsync.mock.calls[0][0]).toMatchObject({
      model: old,
      parts: [{ type: 'text', text: 'Revisa el proyecto entero', metadata: { lazunox_free_only: true } }]
    })
  })
  it('«Reintentar» un /comando de ayudante bloqueado vuelve a encargarlo, con el modelo elegido ahora y la marca', async () => {
    const encargo = { prompt: 'Revisa el proyecto entero', description: 'Revisión', agent: 'general', command: 'revisa' }
    const { useProviders } = await import('../../../stores/providers')
    const { useServer } = await import('../../../stores/server')
    const catalog = [{ id: 'p', models: { old: { cost: { input: 0, output: 0 } } } }]
    useProviders.setState({ providers: catalog as never })
    const config = { providers: async () => ({ data: { providers: catalog } }) }
    const session = {
      ...useServer.getState().client!.session,
      revert: async () => ({ data: makeSession('s1', D, { revert: { messageID: 'm1' } }) }),
      status: async () => ({ data: {} })
    }
    useServer.setState({ client: { session, config } as never })
    useCode.setState({
      model: { ...old, freeOnly: true },
      variant: null,
      messages: {
        s1: [
          {
            info: userMessage('m1', 's1', { model: { providerID: 'p', modelID: 'vencido' } }),
            parts: [
              {
                id: 'p1',
                messageID: 'm1',
                sessionID: 's1',
                type: 'subtask',
                ...encargo,
                model: { providerID: 'p', modelID: 'vencido' }
              } as never,
              { ...(textPart('p2', 'm1', 's1', '') as TextPart), synthetic: true, metadata: { lazunox_free_only: true } }
            ]
          }
        ]
      }
    })
    expect(await useCode.getState().retryLast()).toBe(true)
    expect(command).not.toHaveBeenCalled()
    expect(promptAsync.mock.calls[0][0]).toMatchObject({
      model: old,
      parts: [
        { type: 'subtask', ...encargo },
        { type: 'text', synthetic: true, metadata: { lazunox_free_only: true } }
      ]
    })
    expect((promptAsync.mock.calls[0]![0] as { parts: object[] }).parts[0]).not.toHaveProperty('model')
  })
  it('un cambio de modelo del motor no retira «solo gratis»; la elección de la persona sí', () => {
    const asked = history()
      .slice(0, 1)
      .map((m) => ({
        ...m,
        parts: m.parts.map((p) => ({ ...p, metadata: { lazunox_free_only: true } }) as typeof p)
      }))
    useCode.setState({ messages: { s1: asked } })
    apply()
    expect(useCode.getState().model).toEqual({ ...next, freeOnly: true })
    useCode.setState({ messages: { s1: history().slice(0, 1) } })
    apply()
    expect(useCode.getState().model).toEqual(next)
  })
  it('actualiza solo esa conversación sin tocar ajustes y sin requerir modo plan', async () => {
    const prefs = useExtrasPrefs.getState().prefs
    const settings = useSettings.getState().settings
    apply()
    expect(useCode.getState()).toMatchObject({ model: next, variant: 'high' })
    expect(useCode.getState().sessionModels.s2).toBeUndefined()
    expect(useExtrasPrefs.getState().prefs).toBe(prefs)
    expect(useSettings.getState().settings).toBe(settings)
    await useCode.getState().selectSession('s2')
    expect(useCode.getState().model).toBeNull()
    await useCode.getState().selectSession('s1')
    expect(useCode.getState().model).toEqual(next)
  })
  it('el siguiente envío usa el nuevo modelo/esfuerzo aunque haya modelo de ejecutar en ajustes', async () => {
    useExtrasPrefs.setState({ prefs: { ...useExtrasPrefs.getState().prefs, planExecModels: { exec: old } } })
    apply()
    expect(await useCode.getState().send('dale', [])).toBe(true)
    expect(promptAsync).toHaveBeenCalledWith(expect.objectContaining({ sessionID: 's1', model: next, variant: 'high' }))
  })
  it('sin variante descarta el esfuerzo anterior', async () => {
    apply({ ...payload(), nuevo: next })
    await useCode.getState().send('dale', [])
    expect(promptAsync).toHaveBeenCalledWith(expect.objectContaining({ model: next, variant: undefined }))
  })
  it('un evento de otra sesión conocida no mueve el selector activo; su cola usa el modelo propio', async () => {
    apply(payload('s2'))
    expect(useCode.getState()).toMatchObject({ model: old, variant: 'low' })
    expect(useCode.getState().modelChanges.s1).toBeUndefined()
    useCode.getState().enqueue('s2', 'dale', [])
    const idle = statusIdle('s2', D)
    useCode.getState().applyEvent(idle.event, D)
    await vi.waitFor(() =>
      expect(promptAsync).toHaveBeenCalledWith(expect.objectContaining({ sessionID: 's2', model: next, variant: 'high' }))
    )
  })
  it('ignora sesiones desconocidas, directorios ajenos y payloads mal formados', () => {
    const state = useCode.getState()
    apply(payload('unknown'))
    apply(payload(), '/other')
    apply({ ...payload(), nuevo: { modelID: 'bad' } })
    expect(useCode.getState()).toBe(state)
  })
  it('un evento repetido no duplica el aviso', () => {
    const ev = event(payload())
    useCode.getState().applyEvent(ev, D)
    useCode.getState().applyEvent(ev, D)
    expect(useCode.getState().modelChanges.s1).toHaveLength(1)
  })
  it.each([true, false])('reabre con el último usuario del motor (sintético: %s), no con el asistente', async (synthetic) => {
    useExtrasPrefs.setState({ prefs: { ...useExtrasPrefs.getState().prefs, planExecModels: { exec: old } } })
    messages.mockResolvedValue({ data: history(synthetic) })
    useCode.setState({ activeSessionID: null, model: null })
    await useCode.getState().selectSession('s1')
    expect(useCode.getState()).toMatchObject({ model: next, variant: 'high' })
    await useCode.getState().send('continúa', [])
    expect(promptAsync).toHaveBeenCalledWith(expect.objectContaining({ model: next, variant: 'high' }))
  })
  it('recupera el esfuerzo guardado dentro de model por el motor y lo reenvía al nivel del pedido', async () => {
    messages.mockResolvedValue({
      data: [{ info: userMessage('m1', 's1', { model: { ...next, variant: 'high' } }), parts: [] }]
    })
    useCode.setState({ activeSessionID: null, model: null, variant: null })
    await useCode.getState().selectSession('s1')
    expect(useCode.getState().variant).toBe('high')
    expect(useCode.getState().model).toEqual(next)
    await useCode.getState().send('continúa', [])
    expect(promptAsync).toHaveBeenCalledWith(expect.objectContaining({ model: next, variant: 'high' }))
  })
  it('recargar la conversación no deshace el modelo recién elegido hasta que se usa', async () => {
    messages.mockImplementation(async () => ({ data: history(false) }))
    await useCode.getState().selectSession('s1')
    expect(useCode.getState().model).toMatchObject(next)
    useCode.getState().setModel(old)
    // La resincronización vuelve a seleccionar la conversación abierta; también vale irse a otra y volver.
    await useCode.getState().selectSession('s1')
    expect(useCode.getState().model).toMatchObject(old)
    await useCode.getState().selectSession('s2')
    await useCode.getState().selectSession('s1')
    expect(useCode.getState().model).toMatchObject(old)
    // Llegó otro mensaje (p. ej. desde el celular, con otro modelo): vuelve a mandar el historial.
    const otro = { info: userMessage('m4', 's1', { model: next }), parts: [textPart('p4', 'm4', 's1', 'más')] }
    messages.mockImplementation(async () => ({ data: [...history(false), otro] }))
    await useCode.getState().selectSession('s1')
    expect(useCode.getState().model).toMatchObject(next)
  })

  it.each([
    ['una continuación tras compactar', { compaction_continue: true, lazunox_compactacion: 'm3' }],
    ['una tarea programada', { lazunoxSigue: true }]
  ])('%s con el modelo de antes no descarta el modelo elegido; un cambio pedido con palabras sí', async (_name, metadata) => {
    const engine = (id: string, model: typeof old) => ({
      info: userMessage(id, 's1', { model }),
      parts: [{ ...textPart(`p-${id}`, id, 's1', 'del motor'), synthetic: true, metadata } as never]
    })
    const otro = { providerID: 'p', modelID: 'otro' }
    messages.mockImplementation(async () => ({ data: history(false) }))
    await useCode.getState().selectSession('s1')
    useCode.getState().setModel(otro)
    messages.mockImplementation(async () => ({ data: [...history(false), engine('m4', next)] }))
    await useCode.getState().selectSession('s2')
    await useCode.getState().selectSession('s1')
    expect(useCode.getState().model).toMatchObject(otro)
    messages.mockImplementation(async () => ({ data: [...history(false), engine('m4', next), engine('m5', old)] }))
    await useCode.getState().selectSession('s1')
    expect(useCode.getState().model).toMatchObject(old)
  })
  it('un cambio de modelo del motor no quita «solo gratis» elegido sin enviar, tampoco al reabrir', async () => {
    const free = { ...old, freeOnly: true as const }
    messages.mockImplementation(async () => ({ data: history(false).slice(0, 1) }))
    await useCode.getState().selectSession('s1')
    useCode.getState().setModel(free)
    apply()
    expect(useCode.getState().model).toEqual({ ...next, freeOnly: true })
    messages.mockImplementation(async () => ({ data: history(true) }))
    await useCode.getState().selectSession('s2')
    await useCode.getState().selectSession('s1')
    expect(useCode.getState().model).toEqual({ ...next, freeOnly: true })
  })

  it('al reabrir sustituye una elección antigua en memoria por el último usuario del motor', async () => {
    useCode.getState().setModel(old, false)
    await useCode.getState().selectSession('s2')
    messages.mockResolvedValue({ data: history() })
    await useCode.getState().selectSession('s1')
    expect(useCode.getState()).toMatchObject({ model: next, variant: 'high' })
  })
  it('una elección manual posterior al evento sigue visible y se usa al enviar', async () => {
    useExtrasPrefs.setState({ prefs: { ...useExtrasPrefs.getState().prefs, planExecModels: { exec: next } } })
    apply()
    useCode.getState().setModel(old, false)
    await useCode.getState().send('dale', [])
    expect(useCode.getState().model).toEqual(old)
    expect(promptAsync).toHaveBeenCalledWith(expect.objectContaining({ model: old }))
  })
  it('un snapshot antiguo en vuelo no pisa el evento y su resolución no cambia otra conversación', async () => {
    let resolve!: (v: { data: CodeMessage[] }) => void
    messages.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r
        })
    )
    useCode.setState({ activeSessionID: null, model: null })
    const loading = useCode.getState().selectSession('s1')
    apply()
    await useCode.getState().selectSession('s2')
    resolve({ data: history().slice(0, 1) })
    await loading
    expect(useCode.getState().model).toBeNull()
    expect(useCode.getState().sessionModels.s1.model).toEqual(next)
  })
  it('preserva la elección del borrador al crear la primera sesión', async () => {
    useCode.setState({ activeSessionID: null, model: next, variant: 'high' })
    await useCode.getState().send('hola', [])
    expect(promptAsync).toHaveBeenCalledWith(expect.objectContaining({ sessionID: 'new-session', model: next, variant: 'high' }))
  })
  it.each([
    { providerID: 'openai', modelID: 'gpt-6-astra', source: 'api' },
    { providerID: 'opencode', modelID: 'free', source: 'custom' }
  ])('permite elegir solo el esfuerzo de $modelID antes del primer envío', async ({ providerID, modelID, source }) => {
    const model = { providerID, modelID }
    const { useProviders } = await import('../../../stores/providers')
    useProviders.setState({
      providers: [{ id: providerID, source, models: { [modelID]: { id: modelID, variants: { high: {} } } } }] as never
    })
    useExtrasPrefs.setState({ prefs: { ...useExtrasPrefs.getState().prefs, modelsByMode: { code: model } } })
    useCode.setState({ activeSessionID: null, model: null, variant: null })
    const prefs = useExtrasPrefs.getState().prefs
    useCode.getState().setVariant('high')
    // El compositor fija el modelo efectivo al enviar si aún no hay una elección local.
    if (!useCode.getState().model) useCode.getState().setModel(model, false)
    await useCode.getState().send('hola', [])
    expect(promptAsync).toHaveBeenCalledWith(expect.objectContaining({ sessionID: 'new-session', model, variant: 'high' }))
    expect(useExtrasPrefs.getState().prefs).toBe(prefs)
  })
  it('conserva el esfuerzo al volver a elegir el mismo modelo y lo limpia al cambiarlo', () => {
    useCode.getState().setModel({ ...old }, false)
    expect(useCode.getState().variant).toBe('low')
    useCode.getState().setModel(next, false)
    expect(useCode.getState().variant).toBeNull()
    expect(useCode.getState().sessionModels.s1.variant).toBeNull()
  })
  it.each([
    ['otro servicio gratuito', { id: 'p', source: 'api' }],
    ['solo el servicio preinstalado', { id: 'opencode', source: 'custom' }]
  ])('si el modelo elegido desaparece (%s) no se envía con otro, y sale con su esfuerzo al reaparecer', async (_name, provider) => {
    const { useProviders } = await import('../../../stores/providers')
    const chosen = { providerID: provider.id, modelID: 'ausente' }
    const free = { cost: { input: 0, output: 0 } }
    const catalog = (models: object) => useProviders.setState({ providers: [{ ...provider, models }] as never })
    catalog({ libre: free })
    useCode.setState({ model: chosen, variant: 'low' })
    useCode.getState().setVariant('high')
    expect(useCode.getState()).toMatchObject({ model: chosen, variant: 'high' })
    expect(await useCode.getState().send('sigue', [])).toBe(false)
    expect(promptAsync).not.toHaveBeenCalled()
    expect(useCode.getState().errors.s1).toContain('ausente')
    expect(useCode.getState().model).toEqual(chosen)
    catalog({ libre: free, ausente: {} })
    expect(await useCode.getState().send('sigue', [])).toBe(true)
    expect(promptAsync).toHaveBeenCalledWith(expect.objectContaining({ model: chosen, variant: 'high' }))
  })
  it('sin el modelo elegido, «Enviar ahora» y «Reintentar» no cortan el turno en curso ni deshacen mensajes', async () => {
    const { useProviders } = await import('../../../stores/providers')
    const { useServer } = await import('../../../stores/server')
    const abort = vi.fn(async () => ({ data: true }))
    const revert = vi.fn(async () => ({ data: makeSession('s1', D) }))
    useServer.setState({ client: { session: { ...useServer.getState().client!.session, abort, revert } } as never })
    // Como el selector: la elección consta en la conversación y sobrevive al cambio de servicios conectados.
    useCode.getState().setModel(old, false)
    useProviders.setState({ providers: [{ id: 'q', source: 'api', models: { libre: { cost: { input: 0, output: 0 } } } }] as never })
    expect(useCode.getState()).toMatchObject({ model: old, variant: 'low' })
    useCode.setState({ messages: { s1: history(false) }, runState: { s1: 'busy' } })
    for (const attempt of [() => useCode.getState().sendNow('ya'), () => useCode.getState().retryLast()]) {
      useCode.setState({ errors: {} })
      expect(await attempt()).toBe(false)
      expect(useCode.getState().errors.s1).toContain('«old»')
    }
    expect(abort).not.toHaveBeenCalled()
    expect(revert).not.toHaveBeenCalled()
    expect(promptAsync).not.toHaveBeenCalled()
    expect(useCode.getState().runState.s1).toBe('busy')
  })
  it('si desaparece un modelo gratuito, espera una elección explícita antes de usar otro de coste desconocido', async () => {
    useCode.setState({ model: { providerID: 'opencode', modelID: 'retirado' }, variant: 'high' })
    expect(await useCode.getState().send('sigue', [])).toBe(false)
    expect(promptAsync).not.toHaveBeenCalled()
    expect(useCode.getState().errors.s1).toContain('retirado')
    useCode.getState().setModel(next, false)
    expect(await useCode.getState().send('sigue', [])).toBe(true)
    expect(promptAsync).toHaveBeenCalledWith(expect.objectContaining({ model: next, variant: undefined }))
  })
  it('envía el esfuerzo también para comandos que usan el modelo de la conversación', async () => {
    await useCode.getState().runCommand('revisar', 'cambios', {})
    expect(command).toHaveBeenCalledWith(expect.objectContaining({ command: 'revisar', model: 'p/old', variant: 'low' }))
  })
  it('los comandos respetan el modelo del paso y no eligen otro de pago cuando falta', async () => {
    useCode.getState().setRoleModel('exec', { providerID: 'opencode', modelID: 'retirado' })
    await useCode.getState().runCommand('revisar', 'cambios', {})
    expect(command).not.toHaveBeenCalled()
    useCode.getState().setRoleModel('exec', next)
    await useCode.getState().runCommand('revisar', 'cambios', {})
    expect(command).toHaveBeenCalledWith(expect.objectContaining({ model: 'p/new' }))
    expect(command.mock.calls[0][0]).not.toHaveProperty('variant')
  })
  it.each([{ agent: 'especial' }, { model: 'p/new' }])('omite el esfuerzo para comandos con otra configuración (%j)', async (config) => {
    await useCode.getState().runCommand('revisar', 'cambios', config)
    expect(command.mock.calls[0][0]).not.toHaveProperty('variant')
  })
  it('cerrar el proyecto purga modelos y avisos por sesión', () => {
    apply()
    useCode.getState().closeOneProject(D)
    expect(useCode.getState().sessionModels).toEqual({})
    expect(useCode.getState().modelChanges).toEqual({})
  })
})

describe('esfuerzo automático de un pedido de video en Código', () => {
  const pedido = 'hazme un video vertical de 15 segundos de un faro'
  beforeEach(async () => {
    const { useProviders } = await import('../../../stores/providers')
    const tight = { id: 'old', name: 'Anterior', limit: { context: 200_000, output: 32_000 }, variants: { low: {}, high: {} } }
    useProviders.setState({ loaded: true, providers: [{ id: 'p', name: 'Proveedor', models: { old: tight } }] as never })
  })
  /** Lo que el motor guarda de ese envío: el modelo con su esfuerzo y las partes tal cual. */
  const saved = (id: string): CodeMessage => {
    const body = promptAsync.mock.calls.at(-1)![0] as { variant?: string; parts: { text: string }[] }
    return {
      info: userMessage(id, 's1', { model: { ...old, ...(body.variant ? { variant: body.variant } : {}) } }),
      parts: body.parts.map((p, i) => ({ ...textPart(`${id}-${i}`, id, 's1', p.text), ...p }) as TextPart)
    }
  }
  const reopen = async (data: CodeMessage[]): Promise<void> => {
    messages.mockResolvedValue({ data })
    await useCode.getState().selectSession('s2')
    await useCode.getState().selectSession('s1')
  }

  it('al reabrir no aparece como elección ni lo hereda el siguiente mensaje', async () => {
    useCode.setState({ variant: null })
    expect(await useCode.getState().send(pedido, [])).toBe(true)
    expect(promptAsync.mock.calls[0][0]).toMatchObject({ variant: 'low' })
    const first = saved('m1')
    const engine = { ...saved('m3'), parts: [{ ...textPart('p3', 'm3', 's1', 'sigue'), synthetic: true } as TextPart] }
    for (const history of [[first], [first, { info: assistantMessage('m2', 's1'), parts: [] }, engine]]) {
      await reopen(history)
      expect(useCode.getState()).toMatchObject({ model: old, variant: null })
      await useCode.getState().send('gracias, ahora explica el código', [])
      expect(promptAsync).toHaveBeenLastCalledWith(expect.objectContaining({ variant: undefined }))
    }
  })
  it('el mismo nivel elegido por la persona sí se conserva', async () => {
    expect(await useCode.getState().send(pedido, [])).toBe(true)
    await reopen([saved('m1')])
    expect(useCode.getState()).toMatchObject({ model: old, variant: 'low' })
    await useCode.getState().send('gracias, ahora explica el código', [])
    expect(promptAsync).toHaveBeenCalledTimes(2)
    expect(promptAsync).toHaveBeenLastCalledWith(expect.objectContaining({ variant: 'low' }))
  })
  it('el evento del motor que repite ese nivel tampoco lo vuelve una elección', async () => {
    useCode.setState({ variant: null })
    await useCode.getState().send(pedido, [])
    useCode.setState({ messages: { s1: [saved('m1')] } })
    apply({ sessionID: 's1', anterior: next, nuevo: { ...old, variant: 'low' }, motivo: 'Lo pidió la persona' })
    expect(useCode.getState()).toMatchObject({ model: old, variant: null })
  })
})
