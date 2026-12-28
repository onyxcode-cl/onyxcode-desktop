/** Avisos a main de las tareas con permisos o preguntas que esperan respuesta. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TasksConnection } from '@shared/ipc-tasks'
import { capsFor } from '@shared/platform-caps'
import { makeSession, permAsked } from '../../../../../test/fixtures/events'
import * as platform from '../../../lib/platform'
import { useSessions } from '../../../stores/sessions'
import { disconnect, handleEvent, pendingPromptCount, useTasks } from './store'

const cw = vi.hoisted(() => vi.fn(async (_channel: string, _req?: unknown) => ({ auto: false })))
vi.mock('../bridge', async (orig) => ({ ...(await orig<typeof import('../bridge')>()), cw }))

const perm = (id: string): never => ({ id }) as never

describe('pendingPromptCount', () => {
  it('cero cuando no hay nada', () => {
    expect(pendingPromptCount({ permissions: {}, questions: {}, autoPending: {} })).toBe(0)
  })

  it('suma permisos y preguntas', () => {
    expect(pendingPromptCount({ permissions: { a: perm('a'), b: perm('b') }, questions: { q: {} as never }, autoPending: {} })).toBe(3)
  })

  it('los permisos que el Modo auto está considerando no cuentan (no se le muestran al usuario)', () => {
    expect(pendingPromptCount({ permissions: { a: perm('a'), b: perm('b') }, questions: {}, autoPending: { a: true } })).toBe(1)
  })
})

const folder = '/proyecto'
const conn: TasksConnection = {
  folder,
  baseUrl: 'http://cw',
  authorization: '',
  sandboxed: false,
  fullAccess: true,
  computerUse: { available: true, accessibility: true, screenRecording: true }
}

function ask(id: string, sessionID: string): void {
  handleEvent({ id: 'evt_' + id, type: 'question.asked', properties: { id, sessionID, questions: [] } }, folder)
}

function prompts(): unknown[] {
  return cw.mock.calls.filter(([channel]) => channel === 'computer:promptVisible').map(([, req]) => req)
}

describe('computer:promptVisible', () => {
  beforeEach(() => {
    useTasks.setState({ conn, folder })
    useSessions.getState().upsertSession(makeSession('raiz', folder), conn.baseUrl)
  })

  afterEach(async () => {
    useTasks.setState(useTasks.getInitialState())
    useSessions.setState(useSessions.getInitialState())
    await Promise.resolve()
    vi.restoreAllMocks()
    cw.mockClear()
  })

  it('anuncia por raíz las tareas simultáneas y la siguiente tarjeta de un ayudante sin cerrar entre ambas', async () => {
    useSessions.getState().upsertSession(makeSession('hija', folder, { parentID: 'raiz' }), conn.baseUrl)
    useSessions.getState().upsertSession(makeSession('otra', folder), conn.baseUrl)
    ask('q', 'hija')
    await Promise.resolve()
    const show = { visible: true, sessionId: 'raiz' }
    expect(prompts()).toEqual([show])

    handleEvent(permAsked({ id: 'p', sessionID: 'hija' }, folder).event, folder)
    ask('q2', 'otra')
    await Promise.resolve()
    const other = { visible: true, sessionId: 'otra' }
    expect(prompts()).toEqual([show, other])

    handleEvent({ id: 'e1', type: 'question.replied', properties: { requestID: 'q', sessionID: 'hija', answers: [] } }, folder)
    handleEvent({ id: 'e2', type: 'question.rejected', properties: { requestID: 'q2', sessionID: 'otra' } }, folder)
    await Promise.resolve()
    expect(prompts()).toEqual([show, other, show, { visible: false, sessionId: 'otra' }])

    handleEvent({ id: 'e3', type: 'permission.replied', properties: { requestID: 'p', sessionID: 'hija', reply: 'once' } }, folder)
    await Promise.resolve()
    expect(prompts().at(-1)).toEqual({ visible: false, sessionId: 'raiz' })
  })

  it.each([true, false])('el Modo auto decide antes del aviso (aprobado: %s)', async (auto) => {
    useTasks.setState({
      autoMode: { settings: { enabled: true, folders: [folder], tasks: [], viewApps: [] }, log: [], policyDisabled: false }
    })
    cw.mockResolvedValueOnce({ auto })
    handleEvent(permAsked({ id: 'p', sessionID: 'raiz' }, folder).event, folder)
    expect(prompts()).toEqual([])
    await Promise.resolve()
    expect(prompts()).toEqual([])
    await Promise.resolve()
    expect(prompts()).toEqual(auto ? [] : [{ visible: true, sessionId: 'raiz' }])
    expect(useTasks.getState().autoPending).toEqual({})
    expect(Object.keys(useTasks.getState().permissions)).toEqual(auto ? [] : ['p'])
  })

  it('en modo aislado espera a conocer la raíz y descarta sesiones de otro servidor o directorio', async () => {
    useTasks.setState({ conn: { ...conn, sandboxed: true, fullAccess: false } })
    useSessions.getState().upsertSession(makeSession('ajena', folder), 'http://otro')
    useSessions.getState().upsertSession(makeSession('fuera', '/otra'), conn.baseUrl)
    ask('q1', 'ajena')
    ask('q2', 'fuera')
    ask('q3', 'hija')
    await Promise.resolve()
    expect(prompts()).toEqual([])
    useSessions.getState().upsertSession(makeSession('hija', folder, { parentID: 'raiz' }), conn.baseUrl)
    await Promise.resolve()
    expect(prompts()).toEqual([{ visible: true, sessionId: 'raiz' }])
  })

  it('al desconectar cierra el aviso y al reconectar revisa la solicitud que sigue pendiente', async () => {
    ask('q', 'raiz')
    await Promise.resolve()
    disconnect()
    await Promise.resolve()
    const show = { visible: true, sessionId: 'raiz' }
    const hide = { visible: false, sessionId: 'raiz' }
    expect(prompts()).toEqual([show, hide])
    useTasks.setState({ conn: { ...conn } })
    await Promise.resolve()
    useTasks.setState({ conn: { ...conn, baseUrl: 'http://nuevo' } })
    await Promise.resolve()
    expect(prompts()).toEqual([show, hide, show, hide])
  })

  it('avisa al incorporarse una segunda tarea y conserva su pregunta al quedar como única activa', async () => {
    const sessions = useSessions.getState()
    sessions.upsertSession(makeSession('otra', folder), conn.baseUrl)
    sessions.setStatus('raiz', 'busy')
    ask('q', 'otra')
    await Promise.resolve()
    const show = { visible: true, sessionId: 'otra' }
    expect(prompts()).toEqual([show])
    sessions.setStatus('otra', 'busy')
    await Promise.resolve()
    expect(prompts()).toEqual([show, show])
    expect(cw).toHaveBeenCalledWith('computer:session', expect.objectContaining({ folder, isolated: false, sessionIds: ['raiz', 'otra'] }))
    sessions.setStatus('raiz', 'idle')
    await Promise.resolve()
    expect(prompts()).toEqual([show, show])
    sessions.setStatus('otra', 'retry')
    await Promise.resolve()
    expect(prompts()).toEqual([show, show])
  })

  it('omite el canal en la superficie remota, sin control local', async () => {
    vi.spyOn(platform, 'platformCaps').mockReturnValue(capsFor('remote'))
    useSessions.getState().setStatus('raiz', 'busy')
    ask('q', 'raiz')
    await Promise.resolve()
    expect(prompts()).toEqual([])
    expect(cw.mock.calls.some(([ch]) => ch === 'computer:session')).toBe(false)
  })
})
