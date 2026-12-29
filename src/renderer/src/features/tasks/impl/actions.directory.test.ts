/**
 * Rutas de Tareas en la interfaz (W8): el SDK y las sesiones usan la ruta del sandbox (`conn.directory`, `/win/c/…`) y la
 * interfaz conserva y muestra la del anfitrión (`C:\…`). En macOS todo es identidad (misma cadena, byte a byte).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionRequest } from '@opencode-ai/sdk/v2/client'
import { assistantMessage, makeSession, textPart, userMessage } from '../../../../../test/fixtures/events'
import { toSandboxPath } from '@shared/wsl-paths'
import type { PathMapWire } from '@shared/tasks-path-map'

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

const WIN = 'C:\\Users\\ana\\proyecto'
const WIN_SB = '/win/c/Users/ana/proyecto'
const WIN_MAP: PathMapWire = { kind: 'wsl', mounts: [{ win: WIN, linux: WIN_SB }] }
const MAC = '/Users/ana/proyecto'
const SRC = 'http://cw1'

let S: typeof import('../../../stores/sessions')
let C: typeof import('./store')
let A: typeof import('./actions')
let P: typeof import('./conn-paths')
let U: typeof import('./util')
let T: typeof import('./transcript')
let PP: typeof import('./PermissionPrompt')
let SB: typeof import('./SidebarSections')

beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  S = await import('../../../stores/sessions')
  C = await import('./store')
  A = await import('./actions')
  P = await import('./conn-paths')
  U = await import('./util')
  T = await import('./transcript')
  PP = await import('./PermissionPrompt')
  SB = await import('./SidebarSections')
})

function connect(kind: 'win' | 'mac'): { calls: Array<Record<string, unknown>> } {
  const calls: Array<Record<string, unknown>> = []
  const rec = (o: Record<string, unknown>): Promise<{ data: unknown }> => {
    calls.push(o)
    return Promise.resolve({ data: {} })
  }
  const client = { session: { abort: rec } }
  const folder = kind === 'win' ? WIN : MAC
  const conn =
    kind === 'win'
      ? { folder, directory: WIN_SB, pathMap: WIN_MAP, baseUrl: SRC, fullAccess: false }
      : { folder, directory: folder, pathMap: { kind: 'identity' }, baseUrl: SRC, fullAccess: false }
  C.useTasks.setState({ client: client as never, folder, conn: conn as never, activeTaskId: null })
  return { calls }
}

describe('sdkDir / hostFolder / showPath', () => {
  it('Windows: directory del sandbox para el SDK, ruta de Windows para mostrar', () => {
    connect('win')
    expect(P.sdkDir(WIN)).toBe(WIN_SB)
    expect(P.hostFolder(WIN_SB)).toBe(WIN)
    expect(P.showPath(WIN_SB)).toBe(WIN)
    expect(P.showPath(`${WIN_SB}/sub`)).toBe(`${WIN}\\sub`)
    // una carpeta que no es la conectada no se traduce a la ligera
    expect(P.sdkDir('C:\\otra')).toBe('C:\\otra')
  })
  it('macOS: identidad exacta', () => {
    connect('mac')
    expect(P.sdkDir(MAC)).toBe(MAC)
    expect(P.hostFolder(MAC)).toBe(MAC)
    expect(P.showPath('/Users/ana/x y/ñ')).toBe('/Users/ana/x y/ñ')
  })
  it('sin conexión: identidad (un store sin conn no cambia nada)', () => {
    C.useTasks.setState({ conn: null })
    expect(P.sdkDir(MAC)).toBe(MAC)
    expect(P.showPath(MAC)).toBe(MAC)
  })
  it('el mapa traduce pero no autoriza: ruta sin forma válida se devuelve igual', () => {
    connect('win')
    expect(P.showPath('relativa/x')).toBe('relativa/x')
    expect(toSandboxPath('\\\\srv\\x').ok).toBe(false)
  })
})

describe('acciones: directory enviado al SDK', () => {
  it('Windows: abortBusyTasks envía la ruta del sandbox, no C:\\…', async () => {
    const { calls } = connect('win')
    S.useSessions.getState().upsertSession(makeSession('t1', WIN_SB), SRC)
    S.useSessions.getState().setStatus('t1', 'busy')
    await A.abortBusyTasks()
    expect(calls).toEqual([{ sessionID: 't1', directory: WIN_SB }])
  })
  it('macOS: abortBusyTasks envía la carpeta tal cual', async () => {
    const { calls } = connect('mac')
    S.useSessions.getState().upsertSession(makeSession('t1', MAC), SRC)
    S.useSessions.getState().setStatus('t1', 'busy')
    await A.abortBusyTasks()
    expect(calls).toEqual([{ sessionID: 't1', directory: MAC }])
  })
  it('la lectura de historial para continuar espera el relevo de la misma conexión', async () => {
    connect('win')
    S.useSessions.getState().upsertSession(makeSession('t1', WIN_SB), SRC)
    const old = Promise.withResolvers<{ data: never[] }>()
    const fresh = Promise.withResolvers<{ data: never[] }>()
    const messages = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise)
    C.useTasks.setState({ client: { session: { messages } } as never, activeTaskId: 't1' })
    const done = vi.fn()
    const first = C.loadTask('t1', false, false, 'history').then(done)
    const second = C.loadTask('t1', false, true, 'history')
    try {
      expect(messages).toHaveBeenCalledTimes(2)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(done).not.toHaveBeenCalled()
      expect(S.useSessions.getState().loaded.t1).toBeFalsy()
      fresh.resolve({ data: [] })
      await Promise.all([first, second])
      expect(done).toHaveBeenCalledOnce()
      expect(S.useSessions.getState().loaded.t1).toBe(true)
    } finally {
      old.resolve({ data: [] })
      fresh.resolve({ data: [] })
    }
  })
  it('cargar solo el historial no espera a los indicadores ni borra errores ajenos', async () => {
    connect('win')
    const messages = vi.fn().mockResolvedValue({ data: [] })
    const todo = vi.fn()
    const status = vi.fn()
    const client = { session: { messages, todo, status } }
    C.useTasks.setState({ client: client as never, activeTaskId: 't1' })
    S.useSessions.getState().upsertSession(makeSession('t1', WIN_SB), SRC)
    S.useSessions.getState().setError('t1', 'otro fallo')
    await C.loadTask('t1', false, false, 'history')
    expect(messages).toHaveBeenCalledOnce()
    expect(S.useSessions.getState().loaded.t1).toBe(true)
    expect(S.useSessions.getState().errors.t1).toBe('otro fallo')
    expect(todo).not.toHaveBeenCalled()
    expect(status).not.toHaveBeenCalled()
  })
  it.each([true, false])('exporta solo los turnos visibles con IDs desordenados (historial cargado %s)', async (loaded) => {
    connect('win')
    const entries = [
      { info: userMessage('m9', 't1', { time: { created: 1 } }), parts: [textPart('p1', 'm9', 't1', 'Anterior')] },
      { info: userMessage('m5', 't1', { time: { created: 2 } }), parts: [textPart('p2', 'm5', 't1', 'En edición')] },
      {
        info: assistantMessage('m1', 't1', { time: { created: 3 }, parentID: 'm5' }),
        parts: [textPart('p3', 'm1', 't1', 'Respuesta oculta')]
      }
    ]
    const messages = vi.fn().mockResolvedValue({ data: entries })
    C.useTasks.setState({ client: { session: { messages } } as never })
    S.useSessions.getState().upsertSession(makeSession('t1', WIN_SB, { revert: { messageID: 'm5' } }), SRC)
    if (loaded) S.useSessions.setState({ messages: { t1: entries }, loaded: { t1: true } })
    const exportar = await import('../../../components/ExportConversation')
    const salida = vi.spyOn(exportar, 'runExportAction').mockImplementation(async (_, getDoc) => {
      const doc = await getDoc()
      expect(doc?.turns.map((turn) => turn.parts)).toEqual([[{ kind: 'text', text: 'Anterior' }]])
    })
    try {
      await A.exportTaskConversation('t1', 'md')
      expect(salida).toHaveBeenCalledOnce()
      expect(messages).toHaveBeenCalledTimes(loaded ? 0 : 1)
      expect(S.useSessions.getState().messages.t1).toHaveLength(3)
    } finally {
      salida.mockRestore()
    }
  })
  it.each(['Lectura interrumpida', ''])('no continúa con un fragmento si falla la lectura del historial (%j)', async (detalle) => {
    connect('win')
    const { t } = await import('@shared/i18n')
    const bridge = await import('../bridge')
    const messages = vi.fn().mockRejectedValue(new Error(detalle))
    const create = vi.fn()
    const promptAsync = vi.fn()
    const client = { session: { messages, create, promptAsync } }
    const info = userMessage('m1', 't1')
    const fragmento = [{ info, parts: [textPart('p1', 'm1', 't1', 'Solo llegó este fragmento')] }]
    S.useSessions.getState().upsertSession(makeSession('t1', WIN_SB), SRC)
    S.useSessions.setState({ messages: { t1: fragmento }, errors: { t1: 'otro fallo' } })
    // El modelo ya se conoce. La ausencia de historial completo debe impedir la continuación por sí sola.
    C.useTasks.setState({ client: client as never, activeTaskId: 't1', taskModel: info.model })
    const ipc = vi.spyOn(bridge, 'cw').mockResolvedValue([])
    const preparar = vi.spyOn(T, 'buildContinuationPrompt')
    try {
      await expect(A.continueInNewTask('t1')).rejects.toThrow(new Error(detalle || t('common.error.historyUnavailable')))
      expect(messages).toHaveBeenCalledWith({ sessionID: 't1', directory: WIN_SB }, expect.anything())
      expect(S.useSessions.getState().loaded.t1).toBeFalsy()
      expect(S.useSessions.getState().messages.t1).toEqual(fragmento)
      expect(C.useTasks.getState().activeTaskId).toBe('t1')
      expect(preparar).not.toHaveBeenCalled()
      expect(create).not.toHaveBeenCalled()
      expect(promptAsync).not.toHaveBeenCalled()
    } finally {
      preparar.mockRestore()
      ipc.mockRestore()
    }
  })
})

describe('store: comparaciones por carpeta', () => {
  it.each([
    { kind: 'win', folder: WIN, directory: WIN_SB },
    { kind: 'mac', folder: MAC, directory: MAC }
  ] as const)(
    '$kind: la recarga usa el directorio del motor y al fijar se guarda la carpeta del anfitrión',
    async ({ kind, folder, directory }) => {
      connect(kind)
      const now = Date.now()
      const session = makeSession('t1', directory, { time: { created: now, updated: now } })
      const list = vi.fn(async () => ({ data: [session] }))
      const status = vi.fn(async () => ({ data: {} }))
      const messages = vi.fn(async () => ({ data: [] }))
      const permissions = vi.fn(async () => ({ data: [] }))
      const questions = vi.fn(async () => ({ data: [] }))
      const client = { session: { list, status, messages }, permission: { list: permissions }, question: { list: questions } }
      C.useTasks.setState({ client: client as never })
      await C.resync()
      expect(C.useTasks.getState().error).toBeNull()
      expect(list).toHaveBeenCalledWith(
        expect.objectContaining({ directory }),
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      )
      for (const call of [status, permissions, questions])
        expect(call).toHaveBeenCalledWith(
          expect.objectContaining({ directory }),
          expect.objectContaining({ signal: expect.any(AbortSignal) })
        )
      expect(messages).toHaveBeenCalledWith({ sessionID: 't1', directory, limit: 1 })
      const bridge = await import('../bridge')
      const saved = { sessionId: 't1', folder, fullAccess: false, pinned: true, title: session.title }
      const save = vi.spyOn(bridge, 'cw').mockResolvedValue({ ...saved, updatedAt: now })
      try {
        await C.setTaskMeta('t1', { pinned: true })
        expect(save).toHaveBeenCalledWith('tasks:tasks:setMeta', saved)
      } finally {
        save.mockRestore()
      }
    }
  )

  it('al reconectar la misma carpeta durante la recarga se consulta el mapa vigente en cada llamada', async () => {
    connect('win')
    const conn = C.useTasks.getState().conn!
    const remap = (directory: string): void => C.useTasks.setState({ conn: { ...conn, directory } })
    const list = vi.fn(async () => {
      remap('/nuevo')
      return { data: [] }
    })
    const status = vi.fn(async () => {
      remap('/permisos')
      return { data: {} }
    })
    const permissions = vi.fn(async () => {
      remap('/preguntas')
      return { data: [] }
    })
    const questions = vi.fn(async () => ({ data: [] }))
    const client = { session: { list, status }, permission: { list: permissions }, question: { list: questions } }
    C.useTasks.setState({ client: client as never })
    await C.resync()
    expect(C.useTasks.getState().error).toBeNull()
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ directory: WIN_SB }),
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    )
    expect(status).toHaveBeenCalledWith({ directory: '/nuevo' }, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(permissions).toHaveBeenCalledWith({ directory: '/permisos' }, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(questions).toHaveBeenCalledWith({ directory: '/preguntas' }, expect.objectContaining({ signal: expect.any(AbortSignal) }))
  })

  it('Windows: addNetworkBlocked casa la sesión (directory del sandbox) con la carpeta de Windows', () => {
    connect('win')
    S.useSessions.getState().upsertSession(makeSession('t1', WIN_SB), SRC)
    S.useSessions.getState().setStatus('t1', 'busy')
    C.addNetworkBlocked({ folder: WIN, host: 'example.com' } as never)
    expect(C.useTasks.getState().networkBlocked.t1?.map((b) => b.host)).toEqual(['example.com'])
  })
  it('pinnedEntries: la carpeta de una fijada es la del anfitrión, no la del sandbox', () => {
    connect('win')
    const s = makeSession('t1', WIN_SB)
    const meta = { sessionId: 't1', folder: WIN, pinned: true, fullAccess: false, title: 'x', updatedAt: 1 } as never
    expect(SB.pinnedEntries({ t1: meta }, { t1: s }, P.hostFolder)[0].folder).toBe(WIN)
    // sin traductor (macOS): igual que antes
    expect(SB.pinnedEntries({ t1: meta }, { t1: makeSession('t1', MAC) })[0].folder).toBe(MAC)
  })
})

describe('mostrar rutas del usuario (H5/H6)', () => {
  const perm = (permission: string, metadata: Record<string, unknown>): PermissionRequest =>
    ({ id: 'p', sessionID: 's', permission, patterns: [], metadata, always: [] }) as unknown as PermissionRequest
  it('describePermission: otra carpeta y edición muestran C:\\…', () => {
    connect('win')
    const show = P.showPath
    expect(PP.describePermission(perm('external_directory', { parentDir: '/win/d/datos' }), [], show).detail).toBe('D:\\datos')
    expect(PP.describePermission(perm('edit', { filepath: `${WIN_SB}/a.txt` }), [], show).detail).toBe(`${WIN}\\a.txt`)
    // por omisión (macOS) la ruta sale igual
    expect(PP.describePermission(perm('edit', { filepath: '/Users/ana/a.txt' })).detail).toBe('/Users/ana/a.txt')
  })
  it('folderRequestPaths sigue calculando sobre la ruta Linux (lo que valida main)', () => {
    const r = U.folderRequestPaths(perm('external_directory', { parentDir: '/win/d/datos/a/b' }))
    expect(r.requested).toBe('/win/d/datos/a/b')
    expect(r.candidates[0]).toBe('/win/d/datos/a/b')
  })
  it('friendlyTool: listar muestra la ruta traducida', () => {
    connect('win')
    const part = { type: 'tool', tool: 'list', state: { status: 'completed', input: { path: `${WIN_SB}` } } } as never
    expect(U.friendlyTool(part, P.showPath).detail).toContain('proyecto')
    expect(U.friendlyTool(part, P.showPath).detail).not.toContain('/win/')
  })
  it('transcriptToMarkdown: la carpeta exportada es la de Windows', () => {
    connect('win')
    const s = { title: 't', directory: WIN_SB, time: { created: 1 } }
    expect(T.transcriptToMarkdown(s, [], { showPath: P.showPath })).toContain(WIN)
    expect(T.transcriptToMarkdown(s, [])).toContain(WIN_SB)
  })
})
