/**
 * C1 (revisión final 1.8.19): mientras corre una rutina de Tareas, su carpeta queda «sin nadie mirando»: `equipo` y los conectores
 * «preguntar» se niegan al momento y lo negado queda en el resultado de la rutina. Al terminar, la carpeta deja de estarlo.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ dir: '', disableAutoMode: false }))
vi.mock('../tasks/policy', () => ({ loadManagedPolicy: () => ({ disableAutoMode: state.disableAutoMode }) }))
vi.mock('electron', () => ({
  app: { getPath: () => state.dir, getAppPath: () => state.dir, isPackaged: false, getVersion: () => '0' },
  Notification: class {
    static isSupported = (): boolean => false
  },
  powerMonitor: { on: () => undefined, removeListener: () => undefined }
}))

const fakeClient = vi.hoisted(() => ({
  config: { providers: vi.fn() },
  session: {
    create: vi.fn(async () => ({ data: { id: 'sess-1' } })),
    get: vi.fn(),
    promptAsync: vi.fn(async () => ({ data: {} })),
    status: vi.fn(async () => ({ data: {} as Record<string, { type: string }> })),
    messages: vi.fn(async () => ({ data: [] as unknown[] })),
    children: vi.fn(async () => ({ data: [] as unknown[] })),
    abort: vi.fn(async () => ({}))
  },
  permission: {
    list: vi.fn(async () => ({ data: [] as unknown[] })),
    reply: vi.fn(async () => ({ data: true }))
  },
  question: { list: vi.fn(async () => ({ data: [] as unknown[] })), reject: vi.fn(async () => ({ data: true })) },
  v2: {
    session: {
      permission: { list: vi.fn(async () => ({ data: { data: [] as unknown[] } })) },
      question: { list: vi.fn(async () => ({ data: { data: [] as unknown[] } })) }
    }
  }
}))
vi.mock('@opencode-ai/sdk/v2/client', () => ({ createOpencodeClient: () => fakeClient }))

import type { RoutineRunRecord, ScheduledRoutine } from '@shared/ipc-tasks'
import { t } from '@shared/i18n'
import { DEFAULT_SETTINGS } from '@shared/types'
import { isRoutineSession, unattendedFor } from '../tasks/unattended'
import { IPC_SCHEMAS } from '../ipc/schemas'
import { SchedulerService, type RoutineTasksPort } from './service'

let projectDir: string

const routine = (over: Partial<ScheduledRoutine> = {}): ScheduledRoutine =>
  ({
    id: 'r1',
    name: 'Rutina de prueba',
    prompt: 'hola',
    mode: 'tasks',
    folder: projectDir,
    model: { providerID: 'p', modelID: 'm' },
    schedule: { kind: 'interval', hours: 1 },
    enabled: true,
    createdAt: 0,
    updatedAt: 0,
    allow: [],
    onAsk: 'reject',
    ...over
  }) as ScheduledRoutine

function makeTasksPort(): RoutineTasksPort {
  return {
    isApproved: () => true,
    canStartFullAccess: () => false,
    start: async (folder) => ({ baseUrl: 'http://x', authorization: 'tok', folder, directory: folder }),
    folderSet: (folder) => ({ primary: folder, linked: [], trusted: [], applied: true }),
    networkAllowOnce: () => undefined,
    network: { hasOnce: () => false, revokeOnce: () => undefined },
    on: () => undefined,
    off: () => undefined
  }
}

function makeService(learningEnabled: boolean, confirmCatalog = async (): Promise<boolean> => true): SchedulerService {
  return new SchedulerService({
    confirmCatalog,
    getMainConnection: () => Promise.reject(new Error('sin servidor')),
    chatDirectory: state.dir,
    tasks: makeTasksPort(),
    getSettings: () => ({ ...DEFAULT_SETTINGS, learningEnabled })
  })
}

const perform = (svc: SchedulerService, r: ScheduledRoutine, record: RoutineRunRecord, signal: AbortSignal): Promise<string> =>
  (svc as unknown as { perform: (r: ScheduledRoutine, rec: RoutineRunRecord, s: AbortSignal) => Promise<string> }).perform(
    r,
    record,
    signal
  )

const record = (): RoutineRunRecord => ({
  id: 'run-1',
  routineId: 'r1',
  routineName: 'Rutina de prueba',
  trigger: 'manual',
  status: 'running',
  startedAt: Date.now()
})

beforeEach(() => {
  state.dir = mkdtempSync(join(tmpdir(), 'sched-unatt-userdata-'))
  projectDir = mkdtempSync(join(tmpdir(), 'sched-unatt-proyecto-'))
  vi.clearAllMocks()
  fakeClient.session.get.mockResolvedValue({ data: { id: 'prev', directory: projectDir } })
  fakeClient.permission.list.mockResolvedValue({ data: [] })
  fakeClient.session.create.mockResolvedValue({ data: { id: 'sess-1' } })
})
afterEach(() => {
  vi.useRealTimers()
  state.disableAutoMode = false
  rmSync(state.dir, { recursive: true, force: true })
  rmSync(projectDir, { recursive: true, force: true })
})

describe('rutina sin nadie mirando', () => {
  it('valida y conserva la elección, sin convertir la opción en consentimiento de Control total', () => {
    const tasks = makeTasksPort()
    tasks.canStartFullAccess = () => true
    const svc = new SchedulerService({ tasks, chatDirectory: state.dir, getMainConnection: vi.fn() })
    const { name, prompt, mode, folder, model, schedule, enabled } = routine()
    const input = { name, prompt, mode, folder, model, schedule, enabled }
    const validate = IPC_SCHEMAS['routines:save']!
    expect(validate({ ...input, approvalMode: 'auto' })).toMatchObject({ approvalMode: 'auto' })
    expect(() => validate({ ...input, approvalMode: 'always' })).toThrow()
    const saved = svc.saveRoutine({ ...input, approvalMode: 'auto' })
    expect(svc.get(saved.id)).toMatchObject({ approvalMode: 'auto', fullAccess: false })
    expect(svc.saveRoutine({ ...input, id: saved.id, approvalMode: 'manual' })).toMatchObject({ approvalMode: 'manual' })
    expect(() => svc.saveRoutine({ ...input, approvalMode: 'bypass' })).toThrow()
    expect(() => svc.saveRoutine({ ...input, approvalMode: 'auto', fullAccess: true, fullAccessConsentAt: Date.now() })).toThrow()
    expect(() => svc.saveRoutine({ ...input, approvalMode: 'bypass', fullAccess: true })).toThrow()
    const full = { ...input, approvalMode: 'bypass' as const, fullAccess: true, fullAccessConsentAt: Date.now() }
    expect(svc.saveRoutine({ ...full, sessionMode: 'continue', allowHosts: ['example.org'] })).toMatchObject({
      sessionMode: 'fresh',
      allowHosts: []
    })
    expect(() => svc.saveRoutine({ ...full, mode: 'chat' })).toThrow()
    expect(() => svc.saveRoutine({ ...full, mode: 'code' })).toThrow()
    state.disableAutoMode = true
    expect(() => svc.saveRoutine({ ...input, approvalMode: 'auto' })).toThrow()
  })

  it.each([
    ['chat', 'auto', false, 'once'],
    ['code', 'auto', false, 'once'],
    ['chat', 'manual', false, 'reject'],
    ['code', 'manual', false, 'reject'],
    ['chat', undefined, false, 'reject'],
    ['code', undefined, false, 'reject'],
    ['tasks', 'auto', false, 'once'],
    ['tasks', 'manual', false, 'reject'],
    ['tasks', undefined, false, 'reject'],
    ['tasks', 'auto', true, 'reject']
  ] as const)('%s con modo %s y bloqueo %s: no contesta dos veces ni por otras sesiones', async (mode, approvalMode, blocked, reply) => {
    vi.useFakeTimers()
    const svc = new SchedulerService({
      tasks: makeTasksPort(),
      chatDirectory: state.dir,
      getMainConnection: async () => ({ baseUrl: 'http://test', authorization: 'test' }),
      getSettings: () => ({ ...DEFAULT_SETTINGS, learningEnabled: false })
    })
    const p = { permission: 'websearch', sessionID: 'sess-1', patterns: ['clima hoy'], metadata: {}, id: 'query' }
    const pending = [
      p,
      { ...p, id: 'protected', metadata: { lazunoxProtegido: true } },
      { ...p, id: 'child', sessionID: 'child' },
      { ...p, id: 'unrelated', sessionID: 'other' }
    ]
    fakeClient.permission.list.mockResolvedValue({ data: pending })
    fakeClient.session.children.mockResolvedValueOnce({ data: [{ id: 'child' }] })
    fakeClient.session.status.mockResolvedValueOnce({ data: { 'sess-1': { type: 'busy' } } })
    fakeClient.session.messages.mockResolvedValueOnce({
      data: [
        { info: { id: 'u1', role: 'user', time: { created: Date.now() } }, parts: [] },
        { info: { id: 'a1', role: 'assistant', parentID: 'u1', time: { completed: Date.now() } }, parts: [{ type: 'text', text: 'ok' }] }
      ]
    })
    state.disableAutoMode = blocked
    const rec = record()
    const task = perform(svc, routine({ mode, approvalMode }), rec, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(2100)
    expect(isRoutineSession(projectDir, 'sess-1')).toBe(mode === 'tasks')
    await vi.advanceTimersByTimeAsync(2100)
    expect(await task).toBe('ok')
    expect(isRoutineSession(projectDir, 'sess-1')).toBe(false)
    expect(fakeClient.permission.reply).toHaveBeenCalledTimes(3)
    expect(fakeClient.permission.reply).toHaveBeenCalledWith(expect.objectContaining({ requestID: 'query', reply }))
    expect(fakeClient.permission.reply).toHaveBeenCalledWith(expect.objectContaining({ requestID: 'protected', reply: 'reject' }))
    // En Chat el ayudante web sigue el modo de su conversación; en Code y Overdrive nadie aprueba por un ayudante.
    const helper = mode === 'chat' && approvalMode !== 'manual' ? 'once' : 'reject'
    expect(fakeClient.permission.reply).toHaveBeenCalledWith(expect.objectContaining({ requestID: 'child', reply: helper }))
    expect(rec.approved?.length ?? 0).toBe(reply === 'once' || helper === 'once' ? 1 : 0)
    if (mode !== 'tasks' && approvalMode)
      expect(fakeClient.session.create).toHaveBeenCalledWith(
        expect.objectContaining({
          permission: expect.arrayContaining([{ permission: 'websearch', pattern: '*', action: 'ask' }])
        })
      )
    else expect(fakeClient.session.create).not.toHaveBeenCalledWith(expect.objectContaining({ permission: expect.anything() }))
  })

  it('envía solo los identificadores al SDK y conserva la restricción de coste en los metadatos del turno', async () => {
    const ids = { providerID: 'opencode', modelID: 'alternativa' }
    const model = { ...ids, freeOnly: true as const }
    const chosen = routine({ model })
    const service = makeService(false)
    const execute = () => perform(service, chosen, record(), new AbortController().signal)
    fakeClient.config.providers.mockRejectedValueOnce(new Error('Sin catálogo'))
    await expect(execute()).rejects.toThrow(t('errors.freePrice'))
    expect(fakeClient.session.promptAsync).not.toHaveBeenCalled()
    const provider = { id: ids.providerID, source: 'custom', models: { alternativa: { cost: { input: 0, output: 0 } } } }
    fakeClient.config.providers.mockResolvedValueOnce({ data: { providers: [provider], default: {} } })
    fakeClient.session.promptAsync.mockRejectedValueOnce(new Error('Fin de prueba'))
    await expect(execute()).rejects.toThrow('Fin de prueba')
    expect(fakeClient.config.providers).toHaveBeenLastCalledWith({ directory: projectDir }, { signal: expect.any(AbortSignal) })
    expect(fakeClient.session.promptAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        model: ids,
        parts: [{ type: 'text', text: expect.stringContaining(chosen.prompt), metadata: { lazunox_free_only: true } }]
      })
    )
    expect(unattendedFor(projectDir)).toBeNull()
  })

  describe('la tarifa se decide con la copia del catálogo al día', () => {
    const ids = { providerID: 'opencode', modelID: 'alternativa' }
    /** El motor aislado contesta con su copia, atrasada (gratis) hasta que main la confirma. */
    const isolated = () => {
      let copy = 0
      fakeClient.config.providers.mockImplementation(async () => ({
        data: { providers: [{ id: ids.providerID, source: 'custom', models: { alternativa: { cost: { input: copy, output: copy } } } }] }
      }))
      return vi.fn(async () => ((copy = 1), true))
    }
    const run = (confirm: () => Promise<boolean>, model: ScheduledRoutine['model']) =>
      perform(makeService(false, confirm), routine({ model }), record(), new AbortController().signal)
    afterEach(() => fakeClient.config.providers.mockReset())

    it('«solo gratis» con un modelo que ya es de pago: ni crea la sesión ni envía, y lo explica', async () => {
      await expect(run(isolated(), { ...ids, freeOnly: true })).rejects.toThrow(t('errors.freePrice'))
      expect(fakeClient.session.create).not.toHaveBeenCalled()
      expect(fakeClient.session.promptAsync).not.toHaveBeenCalled()
    })
    it('si la copia no se puede confirmar, al empezar o justo antes de enviar, tampoco envía', async () => {
      isolated()
      await expect(run(async () => false, { ...ids, freeOnly: true })).rejects.toThrow(t('errors.freePrice'))
      const later = vi.fn(async () => false).mockResolvedValueOnce(true)
      await expect(run(later, { ...ids, freeOnly: true })).rejects.toThrow(t('errors.freePrice'))
      expect(later).toHaveBeenCalledTimes(2)
      expect(fakeClient.session.promptAsync).not.toHaveBeenCalled()
    })
    it('con pago explícito nada cambia: envía sin confirmar ni marcar el límite', async () => {
      isolated()
      const confirm = vi.fn(async () => false)
      fakeClient.session.promptAsync.mockRejectedValueOnce(new Error('Fin de prueba'))
      await expect(run(confirm, ids)).rejects.toThrow('Fin de prueba')
      expect(confirm).not.toHaveBeenCalled()
      expect(fakeClient.session.promptAsync).toHaveBeenCalledWith(
        expect.objectContaining({ model: ids, parts: [{ type: 'text', text: expect.any(String) }] })
      )
    })
  })

  it('durante la ejecución la carpeta está desatendida y lo negado se anota; después ya no', async () => {
    let during: boolean | null = null
    const sentAt = Date.now()
    fakeClient.session.promptAsync.mockImplementationOnce(async () => {
      const note = unattendedFor(projectDir)
      during = !!note
      note?.({ permission: 'equipo_ejecutar', detail: 'open informe.pdf' })
      fakeClient.session.messages.mockResolvedValueOnce({
        data: [
          { info: { id: 'u1', role: 'user', time: { created: sentAt } }, parts: [] },
          {
            info: { id: 'a1', role: 'assistant', parentID: 'u1', time: { completed: Date.now() } },
            parts: [{ type: 'text', text: 'listo' }]
          }
        ]
      })
      return { data: {} }
    })
    const svc = makeService(false)
    const rec = record()
    expect(unattendedFor(projectDir)).toBeNull()
    await perform(svc, routine(), rec, new AbortController().signal)
    expect(during).toBe(true)
    expect(rec.rejected).toEqual([{ permission: 'equipo_ejecutar', patterns: ['open informe.pdf'] }])
    expect(unattendedFor(projectDir)).toBeNull()
  })
})

describe('Continuar una rutina sin heredar las decisiones de la sesión anterior', () => {
  const old = { sessionID: 'prev', permission: 'websearch', patterns: ['clima hoy'], metadata: {}, id: 'old' }
  const next = (over: Partial<ScheduledRoutine> = {}) =>
    routine({ approvalMode: 'auto', sessionMode: 'continue', originSessionId: 'prev', ...over })
  const done = () => ({
    data: [
      { info: { id: 'u1', role: 'user', time: { created: Date.now() } }, parts: [] },
      { info: { id: 'a1', role: 'assistant', parentID: 'u1', time: { completed: Date.now() } }, parts: [{ type: 'text', text: 'ok' }] }
    ]
  })

  beforeEach(() => vi.useFakeTimers())

  it.each([
    'permiso',
    'pregunta',
    'permiso-v2',
    'pregunta-v2',
    'activa',
    'reintento',
    'hija',
    'ayudantes',
    'otra-carpeta',
    'otro-id',
    'sin-datos'
  ])('abre una nueva sin responder por la anterior ante %s', async (cause) => {
    const rec = record()
    if (cause === 'permiso') fakeClient.permission.list.mockResolvedValue({ data: [old] })
    if (cause === 'pregunta') fakeClient.question.list.mockResolvedValueOnce({ data: [old] })
    if (cause === 'permiso-v2') fakeClient.v2.session.permission.list.mockResolvedValueOnce({ data: { data: [old] } })
    if (cause === 'pregunta-v2') fakeClient.v2.session.question.list.mockResolvedValueOnce({ data: { data: [old] } })
    if (cause === 'activa' || cause === 'reintento')
      fakeClient.session.status.mockResolvedValueOnce({ data: { prev: { type: cause === 'activa' ? 'busy' : 'retry' } } })
    if (cause === 'hija') fakeClient.session.get.mockResolvedValueOnce({ data: { id: 'prev', directory: projectDir, parentID: 'root' } })
    if (cause === 'ayudantes') fakeClient.session.children.mockResolvedValueOnce({ data: [{ id: 'child' }] })
    if (cause === 'otra-carpeta') fakeClient.session.get.mockResolvedValueOnce({ data: { id: 'prev', directory: '/otra' } })
    if (cause === 'otro-id') fakeClient.session.get.mockResolvedValueOnce({ data: { id: 'different', directory: projectDir } })
    if (cause === 'sin-datos') fakeClient.permission.list.mockRejectedValueOnce(new Error('desconectado'))
    fakeClient.session.messages.mockResolvedValueOnce(done())
    const task = perform(makeService(false), next({ lastSessionId: 'prev', originSessionId: 'other' }), rec, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(2100)
    expect(await task).toBe('ok')
    expect(rec.sessionId).toBe('sess-1')
    expect(fakeClient.session.promptAsync).toHaveBeenCalledWith(expect.objectContaining({ sessionID: 'sess-1' }))
    // Una rutina no es un envío de la persona: no reabre una conversación detenida (F8-B546).
    expect(fakeClient.session.promptAsync).not.toHaveBeenCalledWith(expect.objectContaining({ messageID: expect.anything() }))
    expect(fakeClient.permission.reply).not.toHaveBeenCalled()
    expect(fakeClient.question.reject).not.toHaveBeenCalled()
  })

  it('no responde mientras espera el catálogo o la aceptación del turno y sí reutiliza una raíz inactiva', async () => {
    let releaseCatalog!: () => void
    let accept!: () => void
    fakeClient.config.providers.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseCatalog = resolve
        })
    )
    fakeClient.session.promptAsync.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        accept = resolve
      })
      return { data: {} }
    })
    const task = perform(makeService(false), next(), record(), new AbortController().signal)
    await vi.advanceTimersByTimeAsync(4200)
    expect(fakeClient.session.get).not.toHaveBeenCalled()
    expect(fakeClient.permission.list).not.toHaveBeenCalled()
    expect(isRoutineSession(projectDir, 'prev')).toBe(false)
    releaseCatalog()
    await vi.advanceTimersByTimeAsync(4200)
    expect(fakeClient.session.promptAsync).toHaveBeenCalledWith(expect.objectContaining({ sessionID: 'prev' }))
    expect(isRoutineSession(projectDir, 'prev')).toBe(true)
    expect(fakeClient.permission.list).toHaveBeenCalledTimes(1)
    expect(fakeClient.permission.reply).not.toHaveBeenCalled()
    fakeClient.session.messages.mockResolvedValueOnce(done())
    fakeClient.permission.list.mockResolvedValueOnce({ data: [{ ...old, id: 'new' }] })
    accept()
    await vi.advanceTimersByTimeAsync(2100)
    expect(await task).toBe('ok')
    expect(fakeClient.permission.reply).toHaveBeenCalledExactlyOnceWith({ directory: projectDir, requestID: 'new', reply: 'once' })
    expect(isRoutineSession(projectDir, 'prev')).toBe(false)
  })

  it('reserva la raíz para una sola rutina cuando dos arrancan a la vez', async () => {
    const service = makeService(false)
    const records = [record(), record()]
    fakeClient.session.messages.mockResolvedValueOnce(done()).mockResolvedValueOnce(done())
    const runs = records.map((rec, index) => perform(service, next({ id: String(index) }), rec, new AbortController().signal))
    await vi.advanceTimersByTimeAsync(10)
    expect(isRoutineSession(projectDir, 'prev')).toBe(true)
    expect(isRoutineSession(projectDir, 'sess-1')).toBe(true)
    expect(records.map((r) => r.sessionId).sort()).toEqual(['prev', 'sess-1'])
    await vi.advanceTimersByTimeAsync(2100)
    expect(await Promise.all(runs)).toEqual(['ok', 'ok'])
    expect(isRoutineSession(projectDir, 'prev')).toBe(false)
  })

  it('no registra como resueltas aprobaciones, rechazos ni preguntas que el motor respondió con false', async () => {
    const rec = record()
    fakeClient.session.messages.mockResolvedValueOnce(done())
    fakeClient.permission.list.mockResolvedValueOnce({
      data: [
        { ...old, sessionID: 'sess-1' },
        { ...old, sessionID: 'sess-1', id: 'reject', permission: 'edit' }
      ]
    })
    fakeClient.question.list.mockResolvedValueOnce({ data: [{ sessionID: 'sess-1', id: 'q', questions: [] }] })
    fakeClient.permission.reply.mockResolvedValueOnce({ data: false }).mockResolvedValueOnce({ data: false })
    fakeClient.question.reject.mockResolvedValueOnce({ data: false })
    const task = perform(makeService(false), routine({ approvalMode: 'auto' }), rec, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(2100)
    expect(await task).toBe('ok')
    expect(fakeClient.permission.reply).toHaveBeenCalledTimes(2)
    expect(fakeClient.question.reject).toHaveBeenCalledOnce()
    expect(rec.approved).toBeUndefined()
    expect(rec.rejected).toBeUndefined()
  })
})
