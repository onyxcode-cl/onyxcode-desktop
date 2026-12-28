// @vitest-environment jsdom
/**
 * F8-B520: un envío pertenece a la conversación donde se pulsó. Cambiar de vista mientras el motor contesta no lo desvía ni le cambia
 * carpeta, agente, modelo, permisos o archivos; si su destino deja de estar, el mensaje se conserva aparte, una vez y sin salir solo.
 * Almacén y SDK reales; el transporte es simulado y se detiene en el punto de espera que pide cada caso.
 */
import { transferableAbortController } from 'node:util'
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOpencodeClient, type OpencodeClient } from '@opencode-ai/sdk/v2/client'
import { makeChatSession, makeSession, resetEventIds, sessionCreated } from './fixtures/events'
import { click, mount, typeInto, type Mounted } from './dom-render'
import type { Attachment, QueuedMessage } from '../renderer/src/features/code/impl/types'

vi.mock('../renderer/src/lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
vi.mock('../renderer/src/features/code/impl/trust', async (original) => ({
  ...(await original<object>()),
  verifyTrustedFolder: async () => true
}))

const A = '/proyecto/uno'
const B = '/proyecto/dos'
const MODEL = { providerID: 'p', modelID: 'm' }
const OTHER = { providerID: 'p', modelID: 'otro' }
const file = (name: string): Attachment =>
  ({ id: name, name, mime: 'text/plain', url: `data:text/plain;base64,${btoa(name)}` }) as Attachment
const MINE = [file('mio.txt')]
const TEXT = 'Resume @nota.txt'
const SESSIONS = [
  ['s1', A],
  ['s2', B],
  ['s3', A]
]

type Call = { op: string; id: string; dir: string | null; body: Record<string, unknown> | null }
let calls: Call[]
/** Operación en la que el motor simulado no contesta hasta `release`. */
let hold: string | null
let release: () => void
let reject: number | null
let ui: Mounted | null = null

beforeEach(() => {
  vi.resetModules()
  vi.unstubAllGlobals()
  // El SDK construye Request con Node. jsdom instala su propia señal, incompatible con ese constructor.
  // Conservamos la cancelación real del SDK al usar en estas pruebas las dos clases del mismo entorno.
  const controller = transferableAbortController()
  vi.stubGlobal('AbortController', controller.constructor)
  vi.stubGlobal('AbortSignal', controller.signal.constructor)
  ;(window as unknown as { api: unknown }).api = { on: () => () => undefined, invoke: async () => undefined }
  localStorage.clear()
  sessionStorage.clear()
  resetEventIds()
  calls = []
  hold = null
  reject = null
  release = () => undefined
})
afterEach(() => {
  ui?.unmount()
  ui = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function engine(): OpencodeClient {
  let gate: Promise<void> | null = null
  return createOpencodeClient({
    baseUrl: 'http://local.invalid',
    fetch: (async (req: Request) => {
      const url = new URL(req.url)
      const parts = url.pathname.split('/')
      const op =
        parts[1] !== 'session'
          ? url.pathname
          : (parts[3] ??
            (req.method === 'PATCH' ? 'update' : req.method === 'POST' ? 'create' : req.method === 'DELETE' ? 'delete' : 'read'))
      const id = parts[1] === 'session' ? (parts[2] ?? '') : ''
      const dir = url.searchParams.get('directory') ?? req.headers.get('x-opencode-directory')
      const body = req.method === 'GET' ? null : await req.json().catch(() => null)
      if (['abort', 'update', 'prompt_async', 'create', 'command', 'delete'].includes(op)) calls.push({ op, id, dir, body })
      if (op === hold) {
        gate ??= new Promise((ok) => (release = ok))
        await gate
      }
      if (op === 'prompt_async')
        return reject
          ? Response.json({ name: 'UnknownError', data: { message: 'No se guardó.' } }, { status: reject })
          : new Response(null, { status: 204 })
      if (op === 'abort' || op === 'delete') return Response.json(true)
      if (op === 'update') return Response.json({ ...makeSession(id, dir!), permission: body.permission })
      if (op === 'create') return Response.json(makeSession('s9', dir!))
      if (op === 'command') return Response.json({ info: {}, parts: [] })
      if (url.pathname === '/session') return Response.json(SESSIONS.filter((x) => x[1] === dir).map(([x, d]) => makeSession(x, d)))
      return Response.json([])
    }) as typeof fetch
  })
}

/** s1 (uno, Hacer, Manual, m), s2 (dos, Planear, Todo permitido, otro) y s3 (uno, Planear, Todo permitido, otro). */
async function setup() {
  const { useCode } = await import('../renderer/src/features/code/impl/store')
  const { useServer } = await import('../renderer/src/stores/server')
  const drafts = await import('../renderer/src/stores/drafts')
  useServer.setState({ client: engine() })
  useCode.setState({ directory: A, activeSessionID: 's1', openDirectories: [A, B], trustedFolders: [A, B] })
  for (const [id, dir] of SESSIONS) useCode.getState().applyEvent(sessionCreated(makeSession(id, dir)).event, dir)
  useCode.getState().setModel(MODEL)
  useCode.setState({
    activeSessionID: 's1',
    directory: A,
    agent: 'build',
    runState: { s1: 'busy', s2: 'busy', s3: 'busy' },
    sessionAgents: { s1: 'build', s2: 'plan', s3: 'plan' },
    permissionMode: 'manual',
    sessionPermissionModes: { s1: 'manual', s2: 'bypass', s3: 'bypass' },
    sessionModels: Object.fromEntries(
      Object.entries({ s1: MODEL, s2: OTHER, s3: OTHER }).map(([id, model]) => [id, { model, variant: null, requested: true }])
    )
  })
  localStorage.setItem(`code.session.${B}`, 's2')
  return { useCode, useServer, ...drafts }
}
type App = Awaited<ReturnType<typeof setup>>

const toB = async ({ useCode }: App): Promise<void> => {
  await useCode.getState().focusProject(B)
  await useCode.getState().selectSession('s2')
  expect(useCode.getState()).toMatchObject({ directory: B, activeSessionID: 's2', agent: 'plan' })
}
const VIEWS: Record<string, (app: App) => Promise<void>> = {
  'otro proyecto': toB,
  'otro chat de la misma carpeta': async ({ useCode }) => {
    await useCode.getState().selectSession('s3')
    expect(useCode.getState()).toMatchObject({ directory: A, activeSessionID: 's3', agent: 'plan' })
  },
  'ida y vuelta': async (app) => {
    await toB(app)
    await app.useCode.getState().focusProject(A)
    await app.useCode.getState().selectSession('s1')
  }
}
const ACTIONS: Record<string, { waits: string[]; run: (app: App) => Promise<boolean>; idle?: true }> = {
  'Enviar ahora': {
    waits: ['abort', 'update', 'prompt_async'],
    run: ({ useCode }) => useCode.getState().sendNow(TEXT, ['nota.txt'], MINE, 's1')
  },
  'envío directo': {
    waits: ['update', 'prompt_async'],
    idle: true,
    run: ({ useCode }) => useCode.getState().submit(TEXT, ['nota.txt'], MINE, 's1')
  },
  comando: {
    waits: ['update', 'command'],
    idle: true,
    run: ({ useCode }) => useCode.getState().runCommand('revisar', 'todo', undefined, 's1')
  }
}

async function record(action: string, wait: string, move?: (app: App) => Promise<void>): Promise<Call[]> {
  const app = await setup()
  if (ACTIONS[action].idle) app.useCode.setState({ runState: { s1: 'idle', s2: 'busy', s3: 'busy' } })
  calls = []
  hold = wait
  const done = ACTIONS[action].run(app)
  await vi.waitFor(() => expect(calls.at(-1)?.op).toBe(wait))
  await move?.(app)
  release()
  expect(await done).toBe(true)
  return calls
}

describe.each(Object.entries(ACTIONS))('%s: cambiar de vista no cambia lo que se pide', (action, { waits }) => {
  it.each(waits.flatMap((wait) => Object.keys(VIEWS).map((view) => [wait, view])))('esperando %s, %s', async (wait, view) => {
    const still = await record(action, wait)
    vi.resetModules()
    localStorage.clear()
    const moved = await record(action, wait, VIEWS[view])
    const stable = (list: Call[]): unknown => JSON.parse(JSON.stringify(list).replace(/"(msg|prt)_[^"]+"/g, '"id"'))
    expect(stable(moved)).toEqual(stable(still))
    expect(moved.every((c) => c.id === 's1' && c.dir === A)).toBe(true)
  })
})

describe('envíos cruzados y rechazo tardío', () => {
  it('dos «Enviar ahora» a la vez: cada uno con lo suyo', async () => {
    const app = await setup()
    hold = 'abort'
    const one = app.useCode.getState().sendNow('uno', [], [], 's1')
    await toB(app)
    const two = app.useCode.getState().sendNow('dos', [], [], 's2')
    await vi.waitFor(() => expect(calls.filter((c) => c.op === 'abort')).toHaveLength(2))
    release()
    expect(await Promise.all([one, two])).toEqual([true, true])
    const sent = calls.filter((c) => c.op === 'prompt_async')
    expect(sent.map((c) => [c.id, c.dir, c.body!.agent, (c.body!.model as typeof MODEL).modelID]).sort()).toEqual([
      ['s1', A, 'build', 'm'],
      ['s2', B, 'plan', 'otro']
    ])
  })

  it('el rechazo que llega con otra conversación delante se enseña en la suya', async () => {
    const app = await setup()
    hold = 'prompt_async'
    reject = 503
    app.useCode.getState().enqueue('s1', TEXT, ['nota.txt'], MINE)
    const done = app.useCode.getState().sendQueuedNow('s1', app.useCode.getState().queue.s1[0].id)
    await vi.waitFor(() => expect(calls.at(-1)?.op).toBe('prompt_async'))
    await toB(app)
    release()
    expect(await done).toBe(false)
    const s = app.useCode.getState()
    expect([!!s.errors.s1, !!s.errors.s2, s.runState.s2]).toEqual([true, false, 'busy'])
    expect(s.queue.s1).toMatchObject([{ text: TEXT, files: ['nota.txt'], attachments: MINE, held: true }])
  })

  it('Detener con la pantalla ya en otra conversación detiene la de origen', async () => {
    const app = await setup()
    await toB(app)
    await app.useCode.getState().abort('s1')
    expect(calls.filter((c) => c.op === 'abort').map((c) => [c.id, c.dir])).toEqual([['s1', A]])
  })
})

describe('un mensaje que no salió no toca el borrador ni se reenvía', () => {
  const DRAFTS: [string, string, Attachment[]][] = [
    ['vacío', '', []],
    ['solo texto', 'otra idea', []],
    ['solo adjunto', '', [file('previo.txt')]],
    ['texto y adjunto', 'otra idea', [file('previo.txt')]]
  ]
  const ENDS: Record<string, (app: App) => void> = {
    cerrar: ({ useCode }) => useCode.getState().closeOneProject(A),
    desconectar: ({ useServer }) => useServer.setState({ client: null }),
    rechazo: () => void (reject = 503)
  }
  const cases = DRAFTS.flatMap((d) =>
    [[], MINE].flatMap((atts) => Object.keys(ENDS).map((end) => [d[0], atts.length, end, d, atts] as const))
  )

  it.each(cases)('borrador %s, mensaje con %i adjuntos, %s', async (_d, _n, end, [, text, prior], atts) => {
    const app = await setup()
    const key = `code:${A}:s1`
    app.setDraft(key, text)
    app.setDraft(`${key}:att`, prior)
    app.useCode.getState().enqueue('s1', TEXT, ['nota.txt'], atts)
    app.useCode.getState().enqueue('s1', 'segundo', [], [])
    hold = 'abort'
    const done = app.useCode.getState().sendQueuedNow('s1', app.useCode.getState().queue.s1[0].id)
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    await toB(app)
    ENDS[end](app)
    release()
    expect(await done).toBe(false)
    expect(app.getDraft(key, '')).toBe(text)
    expect(app.getDraft(`${key}:att`, [])).toEqual(prior)
    const kept = app.useCode.getState().queue.s1
    expect(kept.map((m: QueuedMessage) => m.text)).toEqual([TEXT, 'segundo'])
    expect(kept[0]).toMatchObject({ files: ['nota.txt'], attachments: atts, held: true })
    if (end !== 'rechazo') expect(calls.map((c) => c.op)).toEqual(['abort'])
    expect(calls.every((c) => c.id === 's1')).toBe(true)
  })

  it('sobrevive a reabrir el proyecto y a recargar la ventana, sin salir solo ni frenar a los demás', async () => {
    let app = await setup()
    app.useCode.getState().enqueue('s1', TEXT, ['nota.txt'], MINE)
    app.useCode.getState().enqueue('s1', 'segundo', [], [])
    app.useCode.getState().closeOneProject(A)
    vi.resetModules()
    app = await setup()
    expect(app.useCode.getState().queue.s1).toBeUndefined()
    await app.useCode.getState().loadSessions(B)
    expect(app.useCode.getState().queue.s1).toBeUndefined()
    // Guardar otra cosa antes de cargar su proyecto no lo borra.
    app.useCode.getState().holdUnsent('s2', B, { text: 'de dos', files: [], attachments: [] })
    await app.useCode.getState().loadSessions(A)
    await app.useCode.getState().loadSessions(A)
    expect(app.useCode.getState().queue.s1).toMatchObject([
      { text: TEXT, files: ['nota.txt'], attachments: MINE, held: true },
      { text: 'segundo', held: true }
    ])
    app.useCode.getState().enqueue('s1', 'tercero', [], [])
    calls = []
    const run = (type: string, id: string): void =>
      app.useCode.getState().applyEvent({ id, type: 'session.status', properties: { sessionID: 's1', status: { type } } } as never, A)
    run('busy', 'e1')
    run('idle', 'e2')
    await vi.waitFor(() => expect(calls.filter((c) => c.op === 'prompt_async')).toHaveLength(1))
    expect(JSON.stringify(calls.find((c) => c.op === 'prompt_async')!.body)).toContain('tercero')
    expect(app.useCode.getState().queue.s1.map((m: QueuedMessage) => m.text)).toEqual([TEXT, 'segundo'])
    // Al decidirlo la persona, sale una vez y deja de constar.
    app.useCode.setState({ runState: {} })
    expect(await app.useCode.getState().sendQueuedNow('s1', app.useCode.getState().queue.s1[0].id)).toBe(true)
    expect(app.useCode.getState().queue.s1.map((m: QueuedMessage) => m.text)).toEqual(['segundo'])
    expect(sessionStorage.getItem('code.unsent')).not.toContain('Resume')
  })

  it('el que salía solo de la cola tampoco se pierde si se cierra su proyecto', async () => {
    const app = await setup()
    app.useCode.getState().enqueue('s1', TEXT, [], MINE)
    hold = 'update'
    app.useCode
      .getState()
      .applyEvent({ id: 'e1', type: 'session.status', properties: { sessionID: 's1', status: { type: 'idle' } } } as never, A)
    await vi.waitFor(() => expect(calls.at(-1)?.op).toBe('update'))
    expect(app.useCode.getState().queue.s1).toEqual([])
    app.useCode.getState().closeOneProject(A)
    release()
    await vi.waitFor(() => expect(app.useCode.getState().queue.s1).toMatchObject([{ text: TEXT, attachments: MINE, held: true }]))
    expect(calls.map((c) => c.op)).toEqual(['update'])
  })

  it('si no cabe al guardarlo, tras recargar dice cuántos adjuntos faltan', async () => {
    const app = await setup()
    const real = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (k === 'code.unsent' && v.includes('base64')) throw new Error('QuotaExceededError')
      real.call(this, k, v)
    })
    app.useCode.getState().holdUnsent('s1', A, { text: TEXT, files: [], attachments: MINE })
    expect(app.useCode.getState().queue.s1[0].attachments).toEqual(MINE)
    vi.resetModules()
    const again = await setup()
    await again.useCode.getState().loadSessions(A)
    expect(again.useCode.getState().queue.s1).toMatchObject([{ text: TEXT, attachments: [], lost: 1 }])
  })

  it('si la conversación se borró, queda en la pantalla de conversación nueva de su proyecto', async () => {
    const app = await setup()
    app.useCode.getState().enqueue('s1', TEXT, [], MINE)
    hold = 'abort'
    const done = app.useCode.getState().sendQueuedNow('s1', app.useCode.getState().queue.s1[0].id)
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    await toB(app)
    await app.useCode.getState().deleteSession('s1')
    release()
    expect(await done).toBe(false)
    expect(app.useCode.getState().queue[`:new:${A}`]).toMatchObject([{ text: TEXT, attachments: MINE, held: true }])
    expect(calls.map((c) => [c.op, c.id])).toEqual([
      ['abort', 's1'],
      ['delete', 's1']
    ])
  })
})

describe('destino cerrado frente a conversación nueva', () => {
  it('nada sale hacia una conversación cerrada o borrada', async () => {
    for (const end of ['cerrada', 'borrada']) {
      vi.resetModules()
      const app = await setup()
      await toB(app)
      if (end === 'cerrada') app.useCode.getState().closeOneProject(A)
      else await app.useCode.getState().deleteSession('s1')
      calls = []
      const s = app.useCode.getState()
      const tried = [
        () => s.sendNow(TEXT, ['nota.txt'], [], 's1'),
        () => s.submit(TEXT, [], [], 's1'),
        () => s.runCommand('revisar', '', undefined, 's1'),
        () => s.editAndRetry('msg_1', TEXT, 's1'),
        () => s.abort('s1')
      ]
      for (const go of tried) expect((await Promise.resolve(go()).catch(() => false)) || false).toBe(false)
      expect(calls).toEqual([])
      expect(app.useCode.getState()).toMatchObject({ directory: B, activeSessionID: 's2' })
    }
  })

  it('reabrir el proyecto devuelve el vínculo', async () => {
    const app = await setup()
    await toB(app)
    app.useCode.getState().closeOneProject(A)
    app.useCode.setState({ openDirectories: [A, B] })
    await app.useCode.getState().loadSessions(A)
    app.useCode.setState({ activeSessionID: 's1', directory: A, runState: {} })
    app.useCode.getState().setModel(MODEL)
    expect(await app.useCode.getState().submit('hola', [], [], 's1')).toBe(true)
    expect(calls.at(-1)).toMatchObject({ op: 'prompt_async', id: 's1', dir: A })
  })

  it('una conversación a la vista que aún no consta en el almacén sí envía', async () => {
    const app = await setup()
    app.useCode.setState({ activeSessionID: 's7' })
    app.useCode.getState().setModel(MODEL)
    expect(await app.useCode.getState().sendNow('hola', [], [], 's7')).toBe(true)
    expect(calls.at(-1)).toMatchObject({ op: 'prompt_async', id: 's7', dir: A })
  })

  it.each([
    ['sin moverse', false],
    ['cambiando de vista mientras se crea', true]
  ])('la primera petición de un proyecto nuevo crea su conversación y llega a ella, %s', async (_name, move) => {
    const app = await setup()
    await app.useCode.getState().selectSession(null)
    app.useCode.getState().setModel(MODEL)
    app.useCode.setState({ agent: 'build' })
    calls = []
    hold = 'create'
    const done = app.useCode.getState().submit('hola', [], [], null)
    await vi.waitFor(() => expect(calls.at(-1)?.op).toBe('create'))
    if (move) await toB(app)
    release()
    expect(await done).toBe(true)
    const last = calls.at(-1)!
    expect([last.op, last.id, last.dir, last.body!.agent, (last.body!.model as typeof MODEL).modelID]).toEqual([
      'prompt_async',
      's9',
      A,
      'build',
      'm'
    ])
    expect(app.useCode.getState().activeSessionID).toBe(move ? 's2' : 's9')
  })
})

describe('en pantalla: el mensaje devuelto y el borrador nuevo no se mezclan', () => {
  const enter = (box: HTMLTextAreaElement): void =>
    act(() => void box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  const back = (): HTMLButtonElement | null => ui!.q('[data-unsent] button[aria-label]')

  it('Code', async () => {
    const app = await setup()
    const { Composer } = await import('../renderer/src/features/code/impl/Composer')
    app.useCode.setState({ runState: {} })
    hold = 'prompt_async'
    reject = 503
    ui = mount(createElement(Composer, {} as never))
    const box = ui.q<HTMLTextAreaElement>('textarea')!
    typeInto(box, 'mi pedido')
    enter(box)
    await vi.waitFor(() => expect(calls.at(-1)?.op).toBe('prompt_async'))
    const key = `code:${A}:s1`
    act(() => app.setDraft(`${key}:att`, MINE)) // adjunta algo para el siguiente mientras espera
    await act(async () => release())
    await vi.waitFor(() => expect(ui!.q('[data-unsent]')?.textContent).toContain('mi pedido'))
    expect([box.value, app.getDraft(`${key}:att`, [])]).toEqual(['', MINE])
    expect(back()!.disabled).toBe(true)
    act(() => app.setDraft(`${key}:att`, []))
    expect(back()!.disabled).toBe(false)
    click(back())
    expect([box.value, ui.q('[data-unsent]')]).toEqual(['mi pedido', null])
    expect(calls.filter((c) => c.op === 'prompt_async')).toHaveLength(1)
  })

  it('Chat', async () => {
    const { getDraft, setDraft } = await import('../renderer/src/stores/drafts')
    const { ChatComposer } = await import('../renderer/src/features/chat/ChatComposer')
    let answer!: (ok: boolean) => void
    const onSend = vi.fn(() => new Promise<boolean>((ok) => (answer = ok)))
    ui = mount(createElement(ChatComposer, { onSend, busy: false, autoFocusKey: 'c1' } as never))
    const box = ui.q<HTMLTextAreaElement>('textarea')!
    typeInto(box, 'mi pregunta')
    enter(box)
    await vi.waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    act(() => setDraft('chat-att:c1', MINE))
    await act(async () => answer(false))
    expect(ui.q('[data-unsent]')?.textContent).toContain('mi pregunta')
    expect([box.value, getDraft('chat-att:c1', [])]).toEqual(['', MINE])
    act(() => setDraft('chat-att:c1', []))
    click(back())
    expect([box.value, ui.q('[data-unsent]')]).toEqual(['mi pregunta', null])
    expect(onSend).toHaveBeenCalledTimes(1)
  })

  it('Chat: cambiar de conversación mientras se envía no desvía el mensaje', async () => {
    const { useServer } = await import('../renderer/src/stores/server')
    const { useSessions } = await import('../renderer/src/stores/sessions')
    const { useChat } = await import('../renderer/src/features/chat/store')
    const { sendChatMessage } = await import('../renderer/src/features/chat/actions')
    useServer.setState({ client: engine(), connection: { baseUrl: 'http://x', authorization: 'a', chatDirectory: A } as never })
    vi.spyOn(await import('../renderer/src/lib/ai-gate'), 'currentAiGate').mockReturnValue({
      effective: MODEL,
      gate: { blocked: false }
    } as never)
    for (const id of ['c1', 'c2']) useSessions.getState().upsertSession(makeChatSession(id, A))
    useChat.getState().setActive('c1')
    const done = sendChatMessage('hola')
    useChat.getState().setActive('c2')
    expect(await done).toBe(true)
    expect(calls.filter((c) => c.op === 'prompt_async').map((c) => c.id)).toEqual(['c1'])
    expect(useChat.getState().activeSessionId).toBe('c2')
  })
})
