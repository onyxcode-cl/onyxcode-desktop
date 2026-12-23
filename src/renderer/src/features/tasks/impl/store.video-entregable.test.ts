/** El MP4 aparece entre los entregables al terminar `video_render`, sin esperar a que la tarea cierre el turno. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { partUpdated, toolPart } from '../../../../../test/fixtures/events'

const h = vi.hoisted(() => ({ cw: vi.fn() }))
vi.mock('../bridge', () => ({ cw: h.cw, onTasks: () => () => undefined, onTasksPush: vi.fn() }))

const D = '/proj'
const mp4 = { path: '/proj/promo.mp4', name: 'promo.mp4' }
let C: typeof import('./store')

beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers()
  localStorage.clear()
  h.cw.mockReset().mockResolvedValue([mp4])
  ;(globalThis as { window?: unknown }).window = { api: { platform: 'darwin' } }
  C = await import('./store')
  const { useSessions } = await import('../../../stores/sessions')
  useSessions.setState({ sessions: { t1: { id: 't1', time: { created: 5000 } } } as never })
  C.useTasks.setState({ folder: D, conn: { baseUrl: 'http://cw1' } as never, activeTaskId: 't1', deliverables: {}, viewerRequest: null })
})
afterEach(() => vi.useRealTimers())

async function termina(tool: string, status = 'completed', sesion = 't1'): Promise<unknown> {
  const { event, directory } = partUpdated(toolPart('p1', 'm1', sesion, tool, { status, input: { nombre: 'promo' } } as never), D)
  C.handleEvent(event, directory)
  await vi.advanceTimersByTimeAsync(1000)
  return C.useTasks.getState().deliverables.t1
}

describe('entregable de video durante la tarea', () => {
  it.each(['video_render', 'lazunox_video_video_render'])('%s terminado: el MP4 ya se lista, sin abrir el visor', async (tool) => {
    expect(await termina(tool)).toEqual([mp4])
    expect(h.cw).toHaveBeenCalledWith('tasks:deliverables', { folder: D, since: 3000 })
    expect(C.useTasks.getState().viewerRequest).toBeNull()
  })

  it.each([
    ['una exportación rechazada', 'video_render', 'error', 't1'],
    ['una exportación en curso', 'video_render', 'running', 't1'],
    ['una vista previa', 'video_cuadros', 'completed', 't1'],
    ['otra tarea', 'video_render', 'completed', 't2']
  ])('%s no la lista', async (_, tool, status, sesion) => {
    expect(await termina(tool, status, sesion)).toBeUndefined()
  })
})

describe('cambiar de sesión o de carpeta durante el refresco', () => {
  const otro = { path: '/proj/otro.mp4', name: 'otro.mp4' }
  /** Respuestas de main retenidas, en el orden en que se pidieron. */
  let respuestas: Array<{ since: number; ok: (files: unknown[]) => void }>
  beforeEach(async () => {
    respuestas = []
    h.cw.mockImplementation(
      (channel: string, req: { since: number }) =>
        new Promise((resolve) =>
          channel === 'tasks:deliverables' ? respuestas.push({ since: req.since, ok: resolve }) : resolve(undefined)
        )
    )
    const { useSessions } = await import('../../../stores/sessions')
    useSessions.setState({
      sessions: { t1: { id: 't1', time: { created: 5000 } }, t2: { id: 't2', time: { created: 9000 } } } as never
    })
  })
  const lista = (id: string): unknown => C.useTasks.getState().deliverables[id]
  const renderTerminado = (id: string): void => {
    const { event, directory } = partUpdated(toolPart('p1', 'm1', id, 'video_render', { status: 'completed', input: {} } as never), D)
    C.handleEvent(event, directory)
  }

  it('el MP4 de la tarea A se anota en A aunque la persona pase a B antes del refresco', async () => {
    renderTerminado('t1')
    C.useTasks.setState({ activeTaskId: 't2' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(respuestas.map((r) => r.since)).toEqual([3000])
    respuestas[0]!.ok([mp4])
    await vi.advanceTimersByTimeAsync(0)
    expect(lista('t1')).toEqual([mp4])
    expect(lista('t2')).toBeUndefined()
  })

  it('el refresco pendiente de A no se pierde si B programa el suyo', async () => {
    renderTerminado('t1')
    C.useTasks.setState({ activeTaskId: 't2' })
    renderTerminado('t2')
    await vi.advanceTimersByTimeAsync(1000)
    expect(respuestas.map((r) => r.since)).toEqual([3000, 7000])
  })

  it('una respuesta vieja que llega tarde no borra el MP4 que ya se veía', async () => {
    void C.refreshDeliverables('t1')
    void C.refreshDeliverables('t1')
    respuestas[1]!.ok([mp4, otro])
    await vi.advanceTimersByTimeAsync(0)
    respuestas[0]!.ok([otro])
    await vi.advanceTimersByTimeAsync(0)
    expect(lista('t1')).toEqual([mp4, otro])
  })

  it('una respuesta de la carpeta anterior no entra en la nueva, ni un refresco programado consulta la nueva por la tarea vieja', async () => {
    void C.refreshDeliverables('t1')
    renderTerminado('t1')
    C.useTasks.setState({ folder: '/otra', activeTaskId: null, deliverables: {} })
    respuestas[0]!.ok([mp4])
    await vi.advanceTimersByTimeAsync(1000)
    expect(C.useTasks.getState().deliverables).toEqual({})
    expect(respuestas).toHaveLength(1)
  })
})
