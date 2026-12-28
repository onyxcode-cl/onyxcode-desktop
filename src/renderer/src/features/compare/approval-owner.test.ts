/** Chat y Comparar escuchan el mismo stream: cada solicitud tiene un solo responsable. Aquí corren los dos, como en la app. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CompareColumnManifest, CompareManifest } from '@shared/ipc-code'
import type { ApprovalMode } from '@shared/approval-mode'
import { chatApprovalRules } from '@shared/chat-approvals'
import { makeSession } from '../../../../test/fixtures/events'
import { routeEventToSessions } from '../../stores/eventRouter'
import { useServer } from '../../stores/server'
import { useSessions } from '../../stores/sessions'
import { answerChatApproval, chatsWaiting, loadChatApprovals, selectChatApproval, useChatApprovals } from '../chat/approvals'
import { useChat } from '../chat/store'
import { fakeCompare, installApi, mkCol, mkManifest } from './testkit'
import { applyManifest, bootCompare, handleEvent, keepColumn, replyPermission, resetCompareForTests, useCompare } from './store'

const reconnect = vi.hoisted(() => new Set<() => void>())
vi.mock('../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
vi.mock('../../stores/server', async (original) => ({
  ...(await original<typeof import('../../stores/server')>()),
  onStreamReconnect: (f: () => void) => {
    reconnect.add(f)
    return () => reconnect.delete(f)
  }
}))

type Api = 'v1' | 'v2'
const dir = '/chat'
const CID = 'c1'
const reply = vi.fn(async (_: unknown) => ({ data: true as unknown }))
const replyV2 = vi.fn(async (_: unknown) => ({ data: undefined as unknown }))
const get = vi.fn(async (_: { sessionID: string }): Promise<unknown> => ({ error: 'no está' }))
let open: { id: string; sessionID: string; api: Api; directory: string }[] = []
/** API cuya lista falla, y lo que ocurre mientras el motor prepara las listas. */
let broken: Api | null = null
let duringList: (() => void) | null = null
let slow: Promise<void> | null = null
let fake: ReturnType<typeof fakeCompare>
let dispose = (): void => undefined

const query = { query: 'receta de pan' }
const v1 = (id: string, sessionID: string) => ({
  id,
  sessionID,
  permission: 'websearch',
  patterns: [query.query],
  metadata: query,
  always: ['*']
})
const v2 = (id: string, sessionID: string) => ({ id, sessionID, action: 'websearch', resources: [query.query], metadata: query })
const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
}
const list = async <T>(api: Api, directory: string, map: (id: string, sessionID: string) => T): Promise<T[]> => {
  const found = open.filter((p) => p.api === api && p.directory === directory).map((p) => map(p.id, p.sessionID))
  duringList?.()
  await slow
  if (broken === api) throw new Error('sin lista')
  return found
}
const answers = (): number => reply.mock.calls.length + replyV2.mock.calls.length
const cards = (): string[] => Object.keys(useCompare.getState().permissions).sort()
const waiting = (): string[] => [...chatsWaiting(useChatApprovals.getState().pending)]
/** Los dos oyentes del stream, en cualquiera de los dos órdenes en que se suscriben. */
function emit(event: unknown, directory = dir, compareFirst = false): void {
  const listeners = [routeEventToSessions, handleEvent]
  for (const listener of compareFirst ? listeners.reverse() : listeners) listener(event as never, directory)
}
const ask = (api: Api, id: string, sessionID = 'ses_0', compareFirst = false, directory = dir): void =>
  emit(
    api === 'v1'
      ? { type: 'permission.asked', properties: v1(id, sessionID) }
      : { type: 'permission.v2.asked', properties: v2(id, sessionID) },
    directory,
    compareFirst
  )
const manifest = (permissionMode: ApprovalMode, adopted: boolean, over: Partial<CompareColumnManifest> = {}): CompareManifest =>
  mkManifest({ id: CID, mode: 'chat', cwd: null, permissionMode }, [
    mkCol(0, { worktree: null, adopted, state: adopted ? 'done' : 'running', ...over }),
    mkCol(1, { worktree: null })
  ])
const session = (mode: ApprovalMode): void =>
  useSessions
    .getState()
    .upsertSession(makeSession('ses_0', dir, { metadata: { mode: 'chat', compare: CID }, permission: chatApprovalRules(mode) }))
const helper = (id = 'hija', parentID = 'ses_0'): void => useSessions.getState().upsertSession(makeSession(id, dir, { parentID }))
const restore = async (): Promise<void> => {
  reconnect.forEach((f) => f())
  await loadChatApprovals()
  await flush()
}

beforeEach(async () => {
  vi.clearAllMocks()
  resetCompareForTests()
  open = []
  broken = null
  duringList = null
  slow = null
  fake = fakeCompare({ close: vi.fn(async () => ({ closed: false, kept: [1] })) })
  installApi(fake.api)
  useServer.setState({
    connection: { chatDirectory: dir } as never,
    client: {
      session: {
        get,
        messages: async () => ({ data: [] }),
        update: async ({ sessionID, permission }: { sessionID: string; permission: never }) => ({
          data: { ...useSessions.getState().sessions[sessionID], permission }
        })
      },
      permission: { reply, list: async ({ directory }: { directory: string }) => ({ data: await list('v1', directory, v1) }) },
      v2: {
        session: { permission: { reply: replyV2 } },
        permission: {
          request: {
            list: async ({ location }: { location: { directory: string } }) => ({
              data: { data: await list('v2', location.directory, v2) }
            })
          }
        }
      }
    } as never
  })
  useChatApprovals.setState({ pending: {}, draft: 'auto', saving: null })
  useSessions.setState({ status: {}, sessions: {}, messages: {}, sessionSource: {} })
  useChat.getState().setActive('ses_0')
  dispose = bootCompare()
  await flush()
})
afterEach(() => {
  dispose()
  resetCompareForTests()
  installApi(null)
})

describe.each(['v1', 'v2'] as const)('un solo responsable por solicitud (%s)', (api) => {
  const other: Api = api === 'v1' ? 'v2' : 'v1'

  it.each([
    ['auto', false, 1],
    ['auto', true, 1],
    ['manual', false, 0],
    ['manual', true, 0]
  ] as const)('modo %s, elegida %s: %i respuestas de la conversación y otras tantas de su ayudante', async (mode, adopted, expected) => {
    session(mode)
    helper()
    applyManifest(manifest(mode, adopted))
    for (const compareFirst of [false, true])
      for (const who of ['ses_0', 'hija']) {
        const before = answers()
        const id = `${api}-${who}-${compareFirst}`
        ask(api, id, who, compareFirst)
        ask(api, id, who, compareFirst)
        await flush()
        ask(api, id, who, compareFirst)
        await flush()
        expect(answers() - before).toBe(expected)
      }
    expect(cards()).toHaveLength(expected || adopted ? 0 : 4)
    expect(waiting()).toEqual(!expected && adopted ? ['ses_0'] : [])
  })
  it.each(['auto', 'bypass'] as const)('si falla el cierre, manda el modo elegido en Chat y no el de la comparación (%s)', async (mode) => {
    session(mode)
    helper()
    applyManifest(manifest(mode, false))
    vi.mocked(fake.api.adopt).mockImplementation(async () => {
      fake.emit(manifest(mode, true))
      return { ok: true, files: [] }
    })
    expect(await keepColumn(CID, 0)).toMatchObject({ kind: 'ok', closed: false })
    expect(useCompare.getState().manifests[CID]).toBeDefined()
    await selectChatApproval('ses_0', 'manual')
    ask(api, 'madre')
    ask(api, 'ayudante', 'hija')
    await flush()
    expect(answers()).toBe(0)
    expect(cards()).toEqual([])
    expect(waiting()).toEqual(['ses_0'])
  })
  it('elegir con una solicitud abierta la pasa de la tarjeta a la conversación, y a mano sale una respuesta', async () => {
    session('manual')
    applyManifest(manifest('manual', false))
    ask(api, 'abierta')
    const card = useCompare.getState().permissions.abierta!
    expect(waiting()).toEqual([])
    // Desde Chat no se contesta lo que es de una columna.
    await answerChatApproval(useChatApprovals.getState().pending.abierta!, 'once')
    expect(answers()).toBe(0)
    applyManifest(manifest('manual', true))
    expect(cards()).toEqual([])
    expect(waiting()).toEqual(['ses_0'])
    const p = useChatApprovals.getState().pending.abierta!
    await Promise.all([replyPermission(card, 'once'), answerChatApproval(p, 'reject'), answerChatApproval(p, 'once')])
    expect(answers()).toBe(1)
    expect((api === 'v1' ? reply : replyV2).mock.calls[0]![0]).toMatchObject({ reply: 'reject' })
    expect(waiting()).toEqual([])
  })
  it('la elección llega mientras Comparar contesta: no sale otra desde Chat', async () => {
    session('manual')
    applyManifest(manifest('manual', false))
    ask(api, 'carrera')
    const sending = replyPermission(useCompare.getState().permissions.carrera!, 'once')
    applyManifest(manifest('manual', true))
    await answerChatApproval(useChatApprovals.getState().pending.carrera!, 'once')
    await sending
    expect(answers()).toBe(1)
    expect(waiting()).toEqual([])
  })
  it('mientras se guarda otro modo no se aprueba sola', async () => {
    session('auto')
    applyManifest(manifest('auto', true))
    const saving = selectChatApproval('ses_0', 'manual')
    ask(api, 'cambio')
    await saving
    await flush()
    expect(answers()).toBe(0)
    expect(waiting()).toEqual(['ses_0'])
  })
  it('una nieta se muestra en la vista de su raíz y no se aprueba sola', async () => {
    session('auto')
    helper()
    helper('nieta', 'hija')
    applyManifest(manifest('auto', false))
    ask(api, 'nieta-columna', 'nieta')
    expect(cards()).toEqual(['nieta-columna'])
    expect(waiting()).toEqual([])
    applyManifest(manifest('auto', true))
    ask(api, 'nieta-chat', 'nieta')
    await flush()
    expect(waiting()).toEqual(['ses_0'])
    expect(answers()).toBe(0)
  })
  it.each([
    ['cancelada sin confirmar la parada', { state: 'cancelled', stopUnconfirmed: true }, 0],
    ['con error', { state: 'error' }, 0],
    ['terminada', { state: 'done' }, 0],
    ['interrumpida', { interrupted: true }, 0],
    ['en curso', { state: 'running' }, 1],
    ['a la espera de cupo', { state: 'rateLimited' }, 1]
  ] as const)('una columna %s en Auto: lo que llega tarde no pasa a Chat ni se aprueba si está detenida', async (_name, over, expected) => {
    session('auto')
    helper()
    applyManifest(manifest('auto', false, over))
    ask(api, 'tardia')
    ask(api, 'tardia-hija', 'hija')
    await flush()
    expect(answers()).toBe(expected * 2)
    expect(waiting()).toEqual([])
    for (const card of Object.values(useCompare.getState().permissions)) await replyPermission(card, 'once')
    for (const p of Object.values(useChatApprovals.getState().pending)) await answerChatApproval(p, 'once')
    expect(answers()).toBe(expected * 2)
  })

  describe('en la duda no se aprueba sola y queda a la vista', () => {
    it('sin manifiestos: espera en Chat; al llegar el suyo pasa a la columna', async () => {
      useCompare.setState({ loaded: false })
      session('auto')
      ask(api, 'temprana')
      await flush()
      expect(waiting()).toEqual(['ses_0'])
      applyManifest(manifest('auto', false))
      await flush()
      expect(cards()).toEqual(['temprana'])
      expect(waiting()).toEqual([])
      expect(answers()).toBe(0)
    })
    it('si los manifiestos no se pudieron leer, espera en Chat', async () => {
      useCompare.setState({ loadError: 'boom' })
      session('auto')
      ask(api, 'sin-lista')
      await flush()
      expect(answers()).toBe(0)
      expect(waiting()).toEqual(['ses_0'])
    })
    it.each([
      [false, ['huerfana'], []],
      [true, [], ['ses_0']]
    ] as const)('la madre llega después de la solicitud (elegida %s)', async (adopted, inCompare, inChat) => {
      applyManifest(manifest('auto', adopted))
      ask(api, 'huerfana', 'hija')
      await flush()
      expect([answers(), cards(), waiting()]).toEqual([0, [], []])
      helper()
      session('auto')
      await flush()
      expect([answers(), cards(), waiting()]).toEqual([0, inCompare, inChat])
    })
    it('la cadena que falta se pide al motor', async () => {
      applyManifest(manifest('auto', true))
      const engine: Record<string, unknown> = {
        hija: makeSession('hija', dir, { parentID: 'ses_0' }),
        ses_0: makeSession('ses_0', dir, { permission: chatApprovalRules('auto'), metadata: { compare: CID } })
      }
      get.mockImplementation(async ({ sessionID }) => ({ data: engine[sessionID] }))
      ask(api, 'pedida', 'hija')
      await flush()
      get.mockImplementation(async () => ({ error: 'no está' }))
      expect(waiting()).toEqual(['ses_0'])
      expect(answers()).toBe(0)
    })
  })

  describe('al reconectar', () => {
    it.each([
      [false, ['a', 'b'], []],
      [true, [], ['ses_0']]
    ] as const)('recupera las abiertas en su vista, sin aprobarlas ni repetirlas (elegida %s)', async (adopted, inCompare, inChat) => {
      session('auto')
      helper()
      applyManifest(manifest('auto', adopted))
      open = [
        { id: 'a', sessionID: 'ses_0', api, directory: dir },
        { id: 'b', sessionID: 'hija', api, directory: dir }
      ]
      await restore()
      const first = useCompare.getState().permissions.a
      await restore()
      expect(answers()).toBe(0)
      expect([cards(), waiting()]).toEqual([inCompare, inChat])
      expect(useCompare.getState().permissions.a).toBe(first)
      // Un evento repetido de lo recuperado tampoco la aprueba.
      ask(api, 'a')
      await flush()
      expect(answers()).toBe(0)
      open = []
      await restore()
      expect([cards(), waiting()]).toEqual([[], []])
      expect(useChatApprovals.getState().pending).toEqual({})
    })
    it('una lista atrasada no devuelve lo que ya se contestó', async () => {
      session('auto')
      applyManifest(manifest('auto', false))
      ask(api, 'contestada')
      await flush()
      open = [
        { id: 'contestada', sessionID: 'ses_0', api, directory: dir },
        { id: 'fuera', sessionID: 'ses_0', api, directory: dir }
      ]
      emit({ type: api === 'v1' ? 'permission.replied' : 'permission.v2.replied', properties: { requestID: 'fuera', sessionID: 'ses_0' } })
      await restore()
      expect(answers()).toBe(1)
      expect([cards(), waiting()]).toEqual([[], []])
    })
    it('una adelantada que se resolvió sin stream no reaparece al llegar su sesión', async () => {
      session('manual')
      applyManifest(manifest('manual', false))
      ask(api, 'fantasma', 'hija')
      await restore()
      helper()
      await flush()
      expect([cards(), waiting(), answers()]).toEqual([[], [], 0])
    })
    it('una adelantada que sigue abierta sí aparece al llegar su sesión', async () => {
      session('manual')
      applyManifest(manifest('manual', false))
      ask(api, 'viva', 'hija')
      open = [{ id: 'viva', sessionID: 'hija', api, directory: dir }]
      await restore()
      helper()
      await flush()
      expect([cards(), answers()]).toEqual([['viva'], 0])
    })
    it('si su sesión llega durante la consulta, la tarjeta resuelta también se retira', async () => {
      session('manual')
      applyManifest(manifest('manual', false))
      ask(api, 'fantasma', 'hija')
      duringList = () => {
        duringList = null
        helper()
      }
      await restore()
      expect([cards(), waiting()]).toEqual([[], []])
    })
    it('lo que llega durante la consulta se conserva, con su sesión conocida o no', async () => {
      session('manual')
      applyManifest(manifest('manual', false))
      ask(api, 'vieja', 'hija')
      duringList = () => {
        duringList = null
        ask(api, 'nueva-hija', 'hija')
        ask(api, 'nueva')
      }
      await restore()
      expect(cards()).toEqual(['nueva'])
      helper()
      await flush()
      expect([cards(), answers()]).toEqual([['nueva', 'nueva-hija'], 0])
    })
    it('si falla una API, lo suyo se conserva y lo de la otra se reconcilia', async () => {
      session('manual')
      applyManifest(manifest('manual', false))
      for (const each of [api, other]) {
        ask(each, `${each}-raiz`)
        ask(each, `${each}-hija`, 'hija')
      }
      broken = api
      await restore()
      helper()
      await flush()
      expect([cards(), answers()]).toEqual([[`${api}-hija`, `${api}-raiz`], 0])
    })
    it('dos reconexiones seguidas: la lista vieja que llega tarde no devuelve lo resuelto', async () => {
      session('manual')
      applyManifest(manifest('manual', false))
      open = [{ id: 'resuelta', sessionID: 'ses_0', api, directory: dir }]
      let release = (): void => undefined
      slow = new Promise((r) => (release = r))
      reconnect.forEach((f) => f())
      await flush()
      slow = null
      open = []
      await restore()
      release()
      await flush()
      expect(cards()).toEqual([])
    })
  })

  it('Comparar en Code nunca aprueba sola, recupera al reconectar y contesta por un ayudante en su copia', async () => {
    const WT = '/repo-wt/lazunox-compare-0'
    applyManifest(mkManifest({ id: CID, permissionMode: 'bypass' }))
    ask(api, 'codigo', 'hija-de-code', false, WT)
    open = [
      { id: 'codigo', sessionID: 'hija-de-code', api, directory: WT },
      { id: 'perdida', sessionID: 'ses_1', api, directory: '/repo-wt/lazunox-compare-1' }
    ]
    await restore()
    expect(answers()).toBe(0)
    expect(useCompare.getState().permissions).toMatchObject({ codigo: { index: 0, api }, perdida: { index: 1, api } })
    expect(useChatApprovals.getState().pending).toEqual({})
    const card = useCompare.getState().permissions.codigo!
    await Promise.all([replyPermission(card, 'once'), replyPermission(card, 'reject')])
    expect(answers()).toBe(1)
    if (api === 'v1') expect(reply).toHaveBeenCalledWith({ requestID: 'codigo', reply: 'once', directory: WT })
    else expect(replyV2).toHaveBeenCalledWith({ sessionID: 'hija-de-code', requestID: 'codigo', reply: 'once' })
    expect(cards()).toEqual(['perdida'])
  })
})

it('al volver a la vista, la lista de main sustituye a los manifiestos viejos y se recuperan sus tarjetas', async () => {
  session('manual')
  applyManifest(manifest('manual', false, { sessionID: null, state: 'queued' }))
  dispose()
  open = [{ id: 'ausente', sessionID: 'ses_0', api: 'v1', directory: dir }]
  vi.mocked(fake.api.list).mockResolvedValue([manifest('manual', false)])
  dispose = bootCompare()
  await flush()
  expect(cards()).toEqual(['ausente'])
  expect(answers()).toBe(0)
})
