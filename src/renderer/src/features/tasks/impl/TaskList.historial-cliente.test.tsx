// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mount, click, type Mounted } from '../../../../../test/dom-render'
import {
  assistantMessage,
  makeSession,
  partDelta,
  sessionCreated,
  sessionDeleted,
  textPart,
  userMessage,
  type TraceEvent
} from '../../../../../test/fixtures/events'
import { useSessions, type MessageEntry } from '../../../stores/sessions'
import { currentTasksModel, reconnectFolder, setTaskModel, useTasks } from './store'
import { openTask } from './actions'
import { resetChatIndexSync, useChatIndex } from './chatIndex'
import { useUnified } from './unified-state'
import { TaskList } from './TaskList'

const { ipc, create, stream } = vi.hoisted(() => ({ ipc: vi.fn(), create: vi.fn(), stream: vi.fn() }))
vi.mock('@opencode-ai/sdk/v2/client', async (original) => ({ ...(await original<object>()), createOpencodeClient: create }))
vi.mock('../../../lib/opencode', async (original) => ({ ...(await original<object>()), startEventStream: stream }))
vi.mock('../bridge', async (original) => ({ ...(await original<object>()), cw: ipc, onTasks: () => () => undefined }))
vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
vi.mock('../../../lib/compactacion', async (original) => ({ ...(await original<object>()), recuperarCompactaciones: vi.fn() }))

const folder = '/carpeta'
const baseUrl = 'http://motor.invalid'
const row = makeSession('guardada', folder, { title: 'Título recuperado' })
const local = { folder, sessionId: row.id, title: 'Entrada local previa', updatedAt: 2000 }
let view: Mounted | undefined
const historial = (t: string) => ({
  data: [{ info: assistantMessage('msg_1', row.id), parts: [textPart('prt_1', 'msg_1', row.id, t)] }]
})
const texto = () => useSessions.getState().messages[row.id]?.[0]?.parts.flatMap((p) => (p.type === 'text' ? [p.text] : []))
function conexion(url = baseUrl) {
  const roots = Promise.withResolvers<{ data: (typeof row)[] }>()
  const fetch = Promise.withResolvers<{ data: MessageEntry[] }>()
  const mensajes = vi.fn(async (req: { limit?: number }) => (req.limit === 1 ? { data: [] } : fetch.promise))
  const conn = {
    folder,
    baseUrl: url,
    sandboxed: true,
    fullAccess: false,
    authorization: '',
    computerUse: { available: false, accessibility: false, screenRecording: false }
  }
  const sdk = {
    session: { list: vi.fn(() => roots.promise), status: async () => ({ data: {} }), messages: mensajes, todo: async () => ({ data: [] }) },
    permission: { list: async () => ({ data: [] }) },
    question: { list: async () => ({ data: [] }) }
  }
  create.mockReturnValueOnce(sdk)
  ipc.mockImplementation(async (name) =>
    name === 'tasks:start'
      ? conn
      : name === 'tasks:chatIndex:list'
        ? [local]
        : name === 'tasks:learn:get'
          ? { usuario: [], proyecto: [] }
          : []
  )
  const done = reconnectFolder(folder, false)
  const emit = ({ event, directory }: TraceEvent) => stream.mock.calls.at(-1)![1](event, directory)
  return { sdk, done, roots, fetch, mensajes, emit }
}
async function primera(esperar: boolean) {
  let c!: ReturnType<typeof conexion>
  await act(async () => {
    c = conexion()
    if (esperar) {
      c.roots.resolve({ data: [row] })
      await c.done
    }
  })
  expect(useTasks.getState().phase).toBe('ready')
  expect(useTasks.getState().client).toBe(c.sdk)
  expect(c.sdk.session.list).toHaveBeenCalledOnce()
  // startEventStream avisa onOpen antes de entregar el primer evento. Se resincronizan las raíces.
  await act(async () => {
    stream.mock.calls.at(-1)![2].onOpen()
  })
  expect(useTasks.getState().streaming).toBe(true)
  return c
}
beforeEach(() => {
  Object.assign(window, { api: { platform: 'darwin' } })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
  stream.mockReset().mockImplementation(() => () => undefined)
  create.mockReset()
  useUnified.setState({ on: true, loaded: true })
})
afterEach(() => {
  view?.unmount()
  view = undefined
  resetChatIndexSync()
  useTasks.setState(useTasks.getInitialState())
  useSessions.setState(useSessions.getInitialState())
  useUnified.setState(useUnified.getInitialState())
  delete (window as { api?: unknown }).api
  vi.unstubAllGlobals()
})
function delta() {
  return partDelta({ sessionID: row.id, messageID: 'msg_1', partID: 'prt_1', delta: ' más' }, folder)
}
async function indice() {
  view = mount(<TaskList />)
  await act(async () => {
    await Promise.resolve()
  })
  expect(useChatIndex.getState().loaded).toBe(true)
  const button = view.q('[data-testid="index-row"] button')
  expect(button?.textContent).toContain(local.title)
  click(button)
  await act(async () => {
    await Promise.resolve()
  })
  expect(useTasks.getState().activeTaskId).toBe(row.id)
}
it('Overdrive recibe el delta de la tarea abierta desde una raíz ya conocida', async () => {
  const c = await primera(true)
  const open = openTask(row.id)
  expect(c.mensajes.mock.calls[0]?.[0]).toMatchObject({ sessionID: row.id, directory: folder })
  c.emit(delta())
  c.fetch.resolve(historial('Inicio'))
  await open
  expect(texto()).toEqual(['Inicio más'])
})
it('Overdrive conserva el delta al pulsar la fila local antes de terminar la lista de raíces', async () => {
  const c = await primera(false)
  await indice()
  expect(useSessions.getState().sessions[row.id]).toBeUndefined()
  expect(c.mensajes.mock.calls[0]?.[0]).toMatchObject({ sessionID: row.id, directory: folder })
  await act(async () => {
    c.emit(delta())
    c.roots.resolve({ data: [row] })
    await c.done
    c.fetch.resolve(historial('Inicio'))
  })
  expect(useSessions.getState().sessionSource[row.id]).toBe(baseUrl)
  expect(useChatIndex.getState().opening).toBeNull()
  expect(texto()).toEqual(['Inicio más'])
})
it('Overdrive descarta el historial si se elimina la sesión mientras sigue abierta desde el índice sin raíces', async () => {
  const c = await primera(false)
  await indice()
  expect(c.mensajes).toHaveBeenCalledOnce()
  await act(async () => {
    c.emit(sessionDeleted(row))
    c.roots.resolve({ data: [row] })
    await c.done
    c.fetch.resolve(historial('Eliminada'))
  })
  expect(useSessions.getState().sessions[row.id]).toBeUndefined()
  expect({ texto: texto(), loaded: useSessions.getState().loaded[row.id] }).toEqual({ texto: undefined, loaded: undefined })
})
it('Overdrive descarta el historial ante la misma baja con raíz conocida', async () => {
  const c = await primera(true)
  const open = openTask(row.id)
  expect(c.mensajes).toHaveBeenCalledOnce()
  c.emit(sessionDeleted(row))
  c.fetch.resolve(historial('Eliminada'))
  await open
  expect(useSessions.getState().sessions[row.id]).toBeUndefined()
  expect({ texto: texto(), loaded: useSessions.getState().loaded[row.id] }).toEqual({ texto: undefined, loaded: undefined })
})
it.each([baseUrl, 'http://otro.invalid'])('Overdrive solicita el historial al cliente de reemplazo en %s', async (url) => {
  const a = await primera(true)
  const open = openTask(row.id)
  expect(a.mensajes).toHaveBeenCalledOnce()
  const b = conexion(url)
  b.roots.resolve({ data: [row] })
  await b.done
  expect(useTasks.getState().client).toBe(b.sdk)
  const second = openTask(row.id)
  b.fetch.resolve(historial('Actual'))
  await Promise.resolve()
  a.fetch.resolve(historial('Anterior'))
  await Promise.all([open, second])
  expect({ peticiones: b.mensajes.mock.calls.length, contenido: texto() }).toEqual({ peticiones: 1, contenido: ['Actual'] })
})

it('Overdrive deja fuera el error de la tarea eliminada si se recupera con el mismo ID', async () => {
  const c = await primera(true)
  const old = openTask(row.id)
  expect(c.mensajes).toHaveBeenCalledOnce()
  c.emit(sessionDeleted(row))
  c.emit(sessionCreated(row))
  c.mensajes.mockResolvedValueOnce(historial('Actual'))
  await openTask(row.id)
  expect(texto()).toEqual(['Actual'])
  c.fetch.reject(new Error('Error del historial retirado'))
  await old
  expect({ contenido: texto(), error: useSessions.getState().errors[row.id] ?? null }).toEqual({ contenido: ['Actual'], error: null })
})

it('Overdrive tras una interrupción del stream de la activa solicita una lectura posterior al corte del mismo cliente', async () => {
  const c = await primera(true)
  const first = openTask(row.id)
  expect(c.mensajes).toHaveBeenCalledOnce()
  const hooks = stream.mock.calls.at(-1)![2]
  hooks.onError(new Error('Stream interrumpido'))
  c.mensajes.mockResolvedValue(historial('Actual'))
  await act(async () => {
    hooks.onOpen()
  })
  c.fetch.resolve(historial('Anterior'))
  await first
  await act(async () => {
    await Promise.resolve()
  })
  expect({ peticiones: c.mensajes.mock.calls.length, contenido: texto() }).toEqual({ peticiones: 2, contenido: ['Actual'] })
})

it('Overdrive recupera una tarea sin fila al reiniciar la misma carpeta con otra URL', async () => {
  const a = await primera(false)
  await indice()
  await act(async () => {
    a.fetch.resolve(historial('Anterior'))
    a.roots.reject(new Error('Sin lista de raíces'))
    await a.done
  })
  expect(texto()).toEqual(['Anterior'])
  expect(useSessions.getState().sessions[row.id]).toBeUndefined()
  expect(useChatIndex.getState().opening).toBeNull()

  const url = 'http://reinicio.invalid'
  let b!: ReturnType<typeof conexion>
  await act(async () => {
    b = conexion(url)
  })
  expect(useTasks.getState().client).toBe(b.sdk)
  await act(async () => {
    stream.mock.calls.at(-1)![2].onOpen()
  })
  click(view!.q('[data-testid="index-row"] button'))
  await act(async () => {
    b.emit(delta())
    b.fetch.resolve(historial('Actual'))
  })
  const antesDeLaLista = {
    fila: useSessions.getState().sessions[row.id],
    peticiones: b.mensajes.mock.calls.length,
    origen: useSessions.getState().sessionSource[row.id],
    contenido: texto()
  }
  await act(async () => {
    b.roots.resolve({ data: [row] })
    await b.done
  })
  expect(antesDeLaLista).toEqual({ fila: undefined, peticiones: 1, origen: url, contenido: ['Actual más'] })
  expect(texto()).toEqual(['Actual más'])
})

it.each(['historial B', 'elección C'])('Overdrive al reconectar mientras reabre la tarea con modelo A usa %s', async (caso) => {
  const c = await primera(true)
  const manual = caso === 'elección C'
  const id = manual ? 'tarea-manual' : 'tarea-restaurada'
  const tarea = makeSession(id, folder)
  c.emit(sessionCreated(tarea))
  c.sdk.session.list.mockResolvedValue({ data: [row, tarea] })
  const modelo = (modelID: string) => ({ providerID: 'p', modelID })
  const pedido = (n: string): MessageEntry => ({
    info: userMessage('msg_' + n, id, { model: modelo(n) }),
    parts: [textPart('prt_' + n, 'msg_' + n, id, 'Pedido ' + n)]
  })
  const anterior = { data: [pedido('A')] }
  c.mensajes.mockResolvedValueOnce(anterior)
  await openTask(id)
  expect(currentTasksModel()).toEqual(modelo('A'))
  expect(useTasks.getState().taskModels[id].model).toEqual(modelo('A'))

  const apertura = openTask(id)
  expect(c.mensajes).toHaveBeenCalledTimes(2)
  const nuevo = Promise.withResolvers<{ data: MessageEntry[] }>()
  c.mensajes.mockReturnValueOnce(nuevo.promise)
  const hooks = stream.mock.calls.at(-1)![2]
  hooks.onError(new Error('Stream interrumpido'))
  await act(async () => {
    hooks.onOpen()
  })
  expect(c.mensajes).toHaveBeenCalledTimes(3)
  if (manual) setTaskModel(modelo('C'))
  await act(async () => {
    nuevo.resolve({ data: [...anterior.data, pedido('B')] })
  })
  c.fetch.resolve(anterior)
  await apertura
  expect(useSessions.getState().messages[id].at(-1)?.info.id).toBe('msg_B')
  const vigente = modelo(manual ? 'C' : 'B')
  expect(useTasks.getState().taskModels[id].model).toEqual(vigente)
  expect(currentTasksModel()).toEqual(vigente)
})

it('una tarea con raíz anterior se puede reabrir por índice mientras cambia la URL y antes de la nueva lista', async () => {
  await primera(true)
  let b!: ReturnType<typeof conexion>
  await act(async () => {
    b = conexion('http://motor-nuevo.invalid')
  })
  await act(async () => {
    stream.mock.calls.at(-1)![2].onOpen()
  })
  view = mount(<TaskList />)
  await act(async () => {
    await Promise.resolve()
  })
  const button = view.qa('button').find((el) => el.textContent?.includes(row.title)) ?? view.q('[data-testid="index-row"] button')
  click(button ?? null)
  await act(async () => {
    await Promise.resolve()
  })
  expect(useTasks.getState().activeTaskId).toBe(row.id)
  await act(async () => {
    b.emit(delta())
    b.fetch.resolve(historial('Tras reinicio'))
  })
  const antes = { peticiones: b.mensajes.mock.calls.length, contenido: texto() }
  await act(async () => {
    b.roots.resolve({ data: [row] })
    await b.done
  })
  expect(antes).toEqual({ peticiones: 1, contenido: ['Tras reinicio más'] })
})

it('Overdrive separa los deltas en onOpen, antes de recibir las raíces', async () => {
  const a = await primera(true)
  const abrir = openTask(row.id)
  a.emit(partDelta({ sessionID: row.id, messageID: 'msg_1', partID: 'prt_1', delta: ' uno' }, folder))
  const hooks = stream.mock.calls.at(-1)![2]
  hooks.onError(new Error('corte'))
  a.mensajes.mockResolvedValue(historial('Texto uno dos tres'))
  await act(async () => {
    hooks.onOpen()
    a.emit(partDelta({ sessionID: row.id, messageID: 'msg_1', partID: 'prt_1', delta: ' tres' }, folder))
  })
  a.fetch.resolve(historial('Vieja'))
  await abrir
  expect(texto()).toEqual(['Texto uno dos tres'])
})
