// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mount, type Mounted } from '../../../../../test/dom-render'
import { makeSession } from '../../../../../test/fixtures/events'
import { useSessions } from '../../../stores/sessions'
import { reconnectFolder, resync, useTasks } from './store'
import { resetChatIndexSync, useChatIndex } from './chatIndex'
import { useUnified } from './unified-state'
import { TaskList } from './TaskList'

const { ipc, create, stream } = vi.hoisted(() => ({ ipc: vi.fn(), create: vi.fn(), stream: vi.fn(() => () => undefined) }))
vi.mock('@opencode-ai/sdk/v2/client', async (original) => ({ ...(await original<object>()), createOpencodeClient: create }))
vi.mock('../../../lib/opencode', async (original) => ({ ...(await original<object>()), startEventStream: stream }))
vi.mock('../bridge', async (original) => ({ ...(await original<object>()), cw: ipc, onTasks: () => () => undefined }))
vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
vi.mock('../../../lib/compactacion', async (original) => ({ ...(await original<object>()), recuperarCompactaciones: vi.fn() }))

const folder = '/carpeta'
const baseUrl = 'http://motor.invalid'
const row = makeSession('guardada', folder, { title: 'Título recuperado' })
const list = vi.fn<() => Promise<{ data: (typeof row)[] }>>()
const local = { folder, sessionId: row.id, title: 'Entrada local previa', updatedAt: 2000 }
const other = { folder: '/otra', sessionId: 'otra', title: 'Otra carpeta', updatedAt: 1000 }
let view: Mounted | undefined

beforeEach(async () => {
  Object.assign(window, { api: { platform: 'darwin' } })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
  ipc
    .mockReset()
    .mockImplementation(async (name) =>
      name === 'tasks:chatIndex:list' ? [local, other] : name === 'tasks:learn:get' ? { usuario: [], proyecto: [] } : []
    )
  list.mockReset()
  create.mockReset()
  stream.mockClear()
  const client = {
    session: { list, status: async () => ({ data: {} }), messages: async () => ({ data: [] }) },
    permission: { list: async () => ({ data: [] }) },
    question: { list: async () => ({ data: [] }) }
  }
  const conn = { folder, baseUrl, sandboxed: true, fullAccess: false, authorization: '' }
  useUnified.setState({ on: true, loaded: true })
  useSessions.getState().setDirectorySource(folder, baseUrl)
  useTasks.setState({ client: client as never, conn: conn as never, folder, phase: 'ready', listLoading: true })
  view = mount(<TaskList />)
  await act(async () => {
    await Promise.resolve()
  })
  expect(useChatIndex.getState().loaded).toBe(true)
  expect(filas()).toEqual([local.title, other.title])
})
afterEach(() => {
  view?.unmount()
  view = undefined
  resetChatIndexSync()
  useTasks.setState(useTasks.getInitialState())
  useSessions.setState(useSessions.getInitialState())
  useUnified.setState(useUnified.getInitialState())
  delete (window as { api?: unknown }).api
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
function filas() {
  return view?.qa('[data-testid="index-row"]').map((el) => [local.title, other.title].find((title) => el.textContent?.includes(title)))
}

it('Overdrive conserva las filas del índice en la primera carga fallida y sustituye solo la recuperada', async () => {
  list.mockRejectedValueOnce(new Error('sin transporte')).mockResolvedValueOnce({ data: [row] })
  await act(async () => resync())
  expect(filas()).toEqual([local.title, other.title])
  await act(async () => resync())
  expect(filas()).toEqual([other.title])
  expect(view?.host.textContent).toContain(row.title)
  expect(view?.host.textContent).not.toContain(local.title)
})

it('Overdrive descarta la entrada de la carpeta conectada cuando la primera lista completa es vacía', async () => {
  list.mockResolvedValueOnce({ data: [] })
  await act(async () => resync())
  expect(filas()).toEqual([other.title])
})

it('Overdrive no vuelve a ofrecer una entrada ya descartada por lista completa al fallar la siguiente consulta', async () => {
  list.mockResolvedValueOnce({ data: [] }).mockRejectedValueOnce(new Error('sin transporte'))
  await act(async () => resync())
  expect(filas()).toEqual([other.title])
  await act(async () => resync())
  expect(filas()).toEqual([other.title])
})

it('Overdrive conserva la entrada local después del plazo aunque llegue tarde una lista vacía', async () => {
  const delayed = Promise.withResolvers<{ data: (typeof row)[] }>()
  list.mockReturnValueOnce(delayed.promise)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let done!: Promise<void>
  act(() => {
    done = resync()
  })
  try {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
    })
    expect(filas()).toEqual([local.title, other.title])
  } finally {
    await act(async () => {
      delayed.resolve({ data: [] })
      await done
    })
  }
  expect(filas()).toEqual([local.title, other.title])
})

it('Overdrive no muestra por un instante la entrada descartada mientras recarga la misma conexión', async () => {
  const delayed = Promise.withResolvers<{ data: (typeof row)[] }>()
  list.mockResolvedValueOnce({ data: [] }).mockReturnValueOnce(delayed.promise)
  await act(async () => resync())
  expect(filas()).toEqual([other.title])
  let done!: Promise<void>
  act(() => {
    done = resync()
  })
  const durante = filas()
  await act(async () => {
    delayed.resolve({ data: [] })
    await done
  })
  expect(filas()).toEqual([other.title])
  expect(durante).toEqual([other.title])
})

it('Overdrive reconoce una primera lista completa que termina después de otra fallida del mismo cliente', async () => {
  const delayed = Promise.withResolvers<{ data: (typeof row)[] }>()
  list.mockReturnValueOnce(delayed.promise).mockRejectedValueOnce(new Error('sin transporte'))
  let done!: Promise<void>
  act(() => {
    done = resync()
  })
  await act(async () => resync())
  await act(async () => {
    delayed.resolve({ data: [] })
    await done
  })
  expect(filas()).toEqual([other.title])
})

async function cambiar(destino: string, url: string, respuesta: () => Promise<{ data: (typeof row)[] }>) {
  const conn = {
    folder: destino,
    baseUrl: url,
    sandboxed: true,
    fullAccess: false,
    authorization: '',
    computerUse: { available: false, accessibility: false, screenRecording: false }
  }
  const siguiente = {
    session: { list: vi.fn(respuesta), status: async () => ({ data: {} }), messages: async () => ({ data: [] }) },
    permission: { list: async () => ({ data: [] }) },
    question: { list: async () => ({ data: [] }) }
  }
  create.mockReturnValueOnce(siguiente)
  ipc.mockImplementation(async (name) => (name === 'tasks:start' ? conn : name === 'tasks:learn:get' ? { usuario: [], proyecto: [] } : []))
  await act(async () => reconnectFolder(destino, false))
  expect(useTasks.getState().client).toBe(siguiente)
  expect(useTasks.getState().phase).toBe('ready')
  expect(siguiente.session.list).toHaveBeenCalledOnce()
}

it('Overdrive cambia de carpeta y solo oculta las entradas de la carpeta confirmada por el nuevo servidor', async () => {
  list.mockResolvedValueOnce({ data: [] })
  await act(async () => resync())
  expect(filas()).toEqual([other.title])
  await cambiar(other.folder, 'http://otro.invalid', async () => ({ data: [] }))
  expect(filas()).toEqual([local.title])
})

it.each([baseUrl, 'http://otro.invalid'])('Overdrive reinicia la confirmación al reconectar la misma carpeta en %s', async (url) => {
  list.mockResolvedValueOnce({ data: [] })
  await act(async () => resync())
  expect(filas()).toEqual([other.title])
  await cambiar(folder, url, async () => {
    throw new Error('nuevo cliente sin transporte')
  })
  expect(filas()).toEqual([local.title, other.title])
})

it.each([baseUrl, 'http://otro.invalid'])(
  'Overdrive ignora una lista de la conexión retirada al reabrir la misma carpeta en %s',
  async (url) => {
    const delayed = Promise.withResolvers<{ data: (typeof row)[] }>()
    list.mockReturnValueOnce(delayed.promise)
    let done!: Promise<void>
    act(() => {
      done = resync()
    })
    await cambiar(folder, url, async () => ({ data: [row] }))
    expect(view?.host.textContent).toContain(row.title)
    await act(async () => {
      delayed.resolve({ data: [{ ...row, title: 'Título de la conexión retirada' }] })
      await done
    })
    expect(view?.host.textContent).toContain(row.title)
    expect(view?.host.textContent).not.toContain('Título de la conexión retirada')
  }
)
