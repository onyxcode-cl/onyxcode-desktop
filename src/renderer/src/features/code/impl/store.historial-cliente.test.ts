import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Todo } from '@opencode-ai/sdk/v2/client'
import { REMOTE_SURFACE } from '@shared/platform-caps'
import {
  makeSession,
  partDelta,
  resetEventIds,
  sessionCreated,
  sessionDeleted,
  textPart,
  userMessage
} from '../../../../../test/fixtures/events'

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

const dir = '/work/historial'
const root = makeSession('ses_historial', dir)
const sid = root.id
const historial = (id: string) => ({
  data: [
    {
      info: userMessage(id, sid, { model: { providerID: 'local', modelID: id } }),
      parts: [textPart('parte_' + id, id, sid, id)]
    }
  ]
})
type Respuesta = ReturnType<typeof historial>
const retenida = () => Promise.withResolvers<Respuesta>()
function cliente() {
  return {
    session: {
      list: async () => ({ data: [root] }),
      status: async () => ({ data: {} }),
      messages: vi.fn(async (_consulta: unknown, _opciones?: { signal?: AbortSignal }) => historial('actual')),
      todo: vi.fn(async (_consulta: unknown, _opciones?: { signal?: AbortSignal }) => ({ data: [] as Todo[] }))
    },
    permission: { list: async () => ({ data: [] }) },
    question: { list: async () => ({ data: [] }) }
  }
}

const plataformaInicial = Object.getOwnPropertyDescriptor(window.api, 'platform')
beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  resetEventIds()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([]))
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  if (plataformaInicial) Object.defineProperty(window.api, 'platform', plataformaInicial)
  else Reflect.deleteProperty(window.api, 'platform')
})

async function preparar(movil = false) {
  Object.defineProperty(window.api, 'platform', { value: movil ? REMOTE_SURFACE : 'darwin', configurable: true })
  const { useCode } = await import('./store')
  const { useServer } = await import('../../../stores/server')
  const conectar = (client: ReturnType<typeof cliente>) => useServer.setState({ client: client as never, connection: null })
  const primero = cliente()
  const anterior = retenida()
  primero.session.messages.mockReturnValueOnce(anterior.promise)
  conectar(primero)
  useCode.setState({ directory: dir, openDirectories: [dir], sessions: { [sid]: root }, sessionProject: { [sid]: dir } })
  const estado = () => useCode.getState()
  const carga = estado().selectSession(sid)
  expect(primero.session.messages.mock.calls[0]?.[0]).toMatchObject({ sessionID: sid, directory: dir })
  expect(estado().loadingMessages[sid]).toBe(true)
  return { conectar, primero, anterior, estado, carga }
}

describe('Code · vigencia de la lectura del historial', () => {
  it.each(['respuesta', 'rechazo'] as const)(
    'descarta el resultado tardío del cliente sustituido (%s) aunque aún no haya otra lectura',
    async (fin) => {
      const { primero, anterior, conectar, estado, carga } = await preparar()
      conectar(cliente())
      if (fin === 'rechazo') anterior.reject(new Error('fallo de la conexión anterior'))
      else anterior.resolve(historial('anterior'))
      await carga
      expect(estado().loadingMessages[sid]).toBeFalsy()
      expect(estado().messages[sid]).toBeUndefined()
      expect(estado().sessionModels[sid]).toBeUndefined()
      expect(estado().errors[sid]).toBeFalsy()
      expect(primero.session.todo).not.toHaveBeenCalled()
    }
  )

  it.each(['sustitución', 'borrado', 'cierre de carpeta', 'cierre móvil'] as const)(
    'tras %s la lectura nueva del mismo ID sigue en curso al terminar la anterior',
    async (cambio) => {
      const { primero, anterior, conectar, estado, carga } = await preparar(cambio === 'cierre móvil')
      const actual = cambio === 'sustitución' ? cliente() : primero
      const nueva = retenida()
      actual.session.messages.mockReturnValueOnce(nueva.promise)
      if (cambio === 'sustitución') conectar(actual)
      else if (cambio === 'borrado') {
        for (const e of [sessionDeleted(root), sessionCreated(root)]) estado().applyEvent(e.event, e.directory)
      } else {
        if (cambio === 'cierre móvil') estado().closeProject()
        else estado().closeOneProject(dir)
        await estado().openProject(dir, { fresh: true })
      }
      const b = estado().selectSession(sid)
      const c = estado().selectSession(sid)
      try {
        anterior.resolve(historial('anterior'))
        await carga
        expect(actual.session.messages).toHaveBeenCalledTimes(actual === primero ? 2 : 1)
        expect(estado().loadingMessages[sid]).toBe(true)
        expect(estado().messages[sid]).toBeUndefined()
        expect(primero.session.todo).not.toHaveBeenCalled()
      } finally {
        nueva.resolve(historial('actual'))
        await Promise.all([b, c])
      }
      expect(estado().loadingMessages[sid]).toBeFalsy()
      expect(estado().messages[sid]).toEqual(historial('actual').data)
      expect(estado().model?.modelID).toBe('actual')
      expect(actual.session.todo).toHaveBeenCalledTimes(1)
    }
  )

  it('si termina primero la lectura nueva, la respuesta vieja no reemplaza sus mensajes ni el modelo', async () => {
    const { primero, anterior, conectar, estado, carga } = await preparar()
    const segundo = cliente()
    conectar(segundo)
    const nueva = estado().selectSession(sid)
    try {
      expect(segundo.session.messages).toHaveBeenCalledTimes(1)
      await nueva
      expect(estado().messages[sid]).toEqual(historial('actual').data)
    } finally {
      anterior.resolve(historial('anterior'))
      await Promise.all([carga, nueva])
    }
    expect(primero.session.todo).not.toHaveBeenCalled()
    expect(estado().messages[sid]).toEqual(historial('actual').data)
    expect(estado().model?.modelID).toBe('actual')
    expect(estado().loadingMessages[sid]).toBeFalsy()
  })

  it.each([
    { caso: 'restaura B desde el historial si el modelo guardado era A', elegir: false, esperado: 'B' },
    { caso: 'conserva C si la persona lo eligió antes del relevo', elegir: true, esperado: 'C' }
  ])('al relevar una reapertura pendiente con resync, $caso', async ({ elegir, esperado }) => {
    const { primero, anterior, estado, carga } = await preparar()
    anterior.resolve(historial('A'))
    await carga
    await estado().selectSession(null)
    expect(estado().sessionModels[sid]?.model.modelID).toBe('A')

    const pendiente = retenida()
    const actualizado = [...historial('A').data, ...historial('B').data]
    primero.session.messages.mockReturnValueOnce(pendiente.promise).mockResolvedValueOnce({ data: actualizado })
    const reapertura = estado().selectSession(sid)
    expect(estado().loadingMessages[sid]).toBe(true)
    expect(estado().model?.modelID).toBe('A')
    if (elegir) {
      estado().setModel({ providerID: 'local', modelID: 'C' })
      expect(estado().model?.modelID).toBe('C')
    }

    const recarga = estado().resync()
    try {
      await vi.waitFor(() => expect(primero.session.messages).toHaveBeenCalledTimes(3))
      await recarga
      expect(estado().messages[sid]).toEqual(actualizado)
      expect(estado().model?.modelID).toBe(esperado)
    } finally {
      pendiente.resolve(historial('A'))
      await Promise.all([reapertura, recarga])
    }
    expect(estado().messages[sid]).toEqual(actualizado)
    expect(estado().model?.modelID).toBe(esperado)
    expect(estado().sessionModels[sid]?.model.modelID).toBe(esperado)
  })

  it('al cerrar el único proyecto móvil, la lectura pendiente no publica historial ni inicia tareas', async () => {
    const { primero, anterior, estado, carga } = await preparar(true)
    estado().closeProject()
    anterior.resolve(historial('anterior'))
    await carga
    expect(estado().directory).toBeNull()
    expect(estado().activeSessionID).toBeNull()
    expect(estado().loadingMessages[sid]).toBeFalsy()
    expect(estado().messages[sid]).toBeUndefined()
    expect(estado().sessionModels[sid]).toBeUndefined()
    expect(primero.session.todo).not.toHaveBeenCalled()
  })
})

it('Code separa los deltas al abrir el stream, antes de actualizar raíces', async () => {
  const { primero, anterior, estado, carga } = await preparar()
  const emitir = (delta: string) => {
    const e = partDelta({ sessionID: sid, messageID: 'Texto uno dos tres', partID: 'parte_Texto uno dos tres', delta }, dir)
    estado().applyEvent(e.event, e.directory)
  }
  primero.session.messages.mockResolvedValue(historial('Texto uno dos tres'))
  emitir(' uno')
  const reabrir = estado().resync()
  emitir(' tres')
  await reabrir
  anterior.resolve(historial('Vieja'))
  await carga
  expect(estado().messages[sid]?.[0].parts[0]).toMatchObject({ text: 'Texto uno dos tres' })
})

it('Code libera el historial a los 30 s aunque el transporte ignore el aborto y protege el reintento', async () => {
  vi.useFakeTimers()
  const { primero, anterior, estado, carga } = await preparar()
  const fin = vi.fn()
  const espera = carga.then(fin)
  try {
    const { t } = await import('@shared/i18n')
    const signal = primero.session.messages.mock.calls[0][1]?.signal
    await vi.advanceTimersByTimeAsync(29_999)
    expect(signal?.aborted).toBe(false)
    expect(estado().loadingMessages[sid]).toBe(true)
    expect(estado().errors[sid]).toBeFalsy()
    expect(fin).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(signal?.aborted).toBe(true)
    expect(fin).toHaveBeenCalledOnce()
    expect(estado().loadingMessages[sid]).toBe(false)
    expect(estado().errors[sid]).toMatchObject({ message: t('common.error.historyTimeout') })
    expect(estado().messages[sid]).toBeUndefined()
    expect(primero.session.todo).not.toHaveBeenCalled()

    await estado().selectSession(sid)
    expect(primero.session.messages).toHaveBeenCalledTimes(2)
    expect(estado().messages[sid]).toEqual(historial('actual').data)
    const errorTrasReintento = estado().errors[sid]
    expect(errorTrasReintento).toBeFalsy()
    anterior.resolve(historial('anterior'))
    await vi.advanceTimersByTimeAsync(0)
    expect(estado().messages[sid]).toEqual(historial('actual').data)
    expect(estado().model?.modelID).toBe('actual')
    expect(estado().errors[sid]).toBe(errorTrasReintento)
    expect(estado().loadingMessages[sid]).toBe(false)
    expect(primero.session.todo).toHaveBeenCalledOnce()
  } finally {
    anterior.resolve(historial('anterior'))
    await espera
  }
})

it('Code conserva la consulta de tareas si el historial llegó justo antes de su plazo de 30 s', async () => {
  vi.useFakeTimers()
  const { primero, anterior, estado, carga } = await preparar()
  const pendientes = Promise.withResolvers<{ data: Todo[] }>()
  const tareas = [{ content: 'Revisar', status: 'pending', priority: 'medium' }]
  primero.session.todo.mockReturnValueOnce(pendientes.promise)
  try {
    await vi.advanceTimersByTimeAsync(29_999)
    anterior.resolve(historial('actual'))
    await vi.advanceTimersByTimeAsync(0)
    expect(estado().messages[sid]).toEqual(historial('actual').data)
    expect(primero.session.todo).toHaveBeenCalledOnce()
    const signal = primero.session.todo.mock.calls[0][1]?.signal
    await vi.advanceTimersByTimeAsync(1)
    expect(signal?.aborted).toBe(false)
    pendientes.resolve({ data: tareas })
    await carga
    expect(estado().todos[sid]).toEqual(tareas)
    expect(estado().errors[sid]).toBeFalsy()
    expect(estado().loadingMessages[sid]).toBe(false)
  } finally {
    anterior.resolve(historial('actual'))
    pendientes.resolve({ data: tareas })
    await carga
  }
})
