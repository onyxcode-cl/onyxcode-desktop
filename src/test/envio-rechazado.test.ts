// @vitest-environment jsdom
/**
 * F8-B518: el motor que guarda el pedido antes de confirmarlo contesta 400, 409, 503 o 504 si no quedó guardado, con el motivo en
 * `data.message`. En Chat, Code y Overdrive la persona ve ese motivo y no pierde lo que escribió ni sus adjuntos. El SDK y el transporte son
 * los reales, contra un motor simulado en 127.0.0.1.
 */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { act, createElement, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOpencodeClient, type OpencodeClient } from '@opencode-ai/sdk/v2/client'
import { friendlyError } from '@shared/ai-errors'
import { assistantMessage, makeChatSession, makeSession, resetEventIds, sessionCreated, textPart, userMessage } from './fixtures/events'
import { click, mount, typeInto, type Mounted } from './dom-render'

vi.mock('../renderer/src/lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

const SUFFIX = 'El mensaje no se guardó ni se envió.'
const REJECTIONS: [number, string][] = [
  [400, `No se pudo leer el adjunto «informe.pdf». ${SUFFIX}`],
  [409, `El identificador de este mensaje ya pertenece a otro. ${SUFFIX}`],
  [503, `El mensaje anterior de esta conversación todavía se está preparando. Vuelve a intentarlo en un momento. ${SUFFIX}`],
  [504, `Un archivo o recurso adjunto tardó más de 30 segundos en leerse. ${SUFFIX}`]
]
const D = '/work/p'
const MODEL = { providerID: 'p', modelID: 'm' }
const IMG = { id: 'a1', name: 'captura.png', mime: 'image/png', url: 'data:image/png;base64,AAAA' }

let srv: Server
let answer: [number, string]
let prompts: number
let client: OpencodeClient
let m: Mounted | null = null
const show = (el: ReactElement): Mounted => (m = mount(el))

beforeEach(async () => {
  vi.resetModules()
  vi.unstubAllGlobals() // jsdom real en vez del `window` de setup.ts
  ;(window as unknown as { api: unknown }).api = { on: () => () => undefined, invoke: async () => undefined }
  localStorage.clear()
  resetEventIds()
  prompts = 0
  srv = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      const send = (status: number, body: unknown): void => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(body))
      }
      const path = new URL(req.url!, 'http://x').pathname
      if (path.endsWith('/prompt_async')) {
        prompts++
        return send(answer[0], { name: 'UnknownError', data: { message: answer[1] } })
      }
      if (path === '/config/providers') return send(200, { providers: [], default: {} })
      if (req.method === 'DELETE') return send(200, true)
      send(200, { id: 'ses_new', title: 'hola', directory: D, time: { created: 1, updated: 1 } })
    })
  })
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok))
  client = createOpencodeClient({ baseUrl: `http://127.0.0.1:${(srv.address() as AddressInfo).port}` })
})
afterEach(() => {
  m?.unmount()
  m = null
  vi.restoreAllMocks()
  srv.closeAllConnections()
  srv.close()
})

async function codeSession(): Promise<typeof import('../renderer/src/features/code/impl/store').useCode> {
  const { useCode } = await import('../renderer/src/features/code/impl/store')
  const { useServer } = await import('../renderer/src/stores/server')
  useServer.setState({ client })
  useCode.setState({ directory: D, activeSessionID: 's1' })
  useCode.getState().applyEvent(sessionCreated(makeSession('s1', D)).event, D)
  useCode.getState().setModel(MODEL)
  return useCode
}

describe.each(REJECTIONS)('envío rechazado con %i', (status, message) => {
  beforeEach(() => void (answer = [status, message]))

  it('Chat: muestra el motivo, queda en reposo y el texto vuelve a la caja', async () => {
    const { useServer } = await import('../renderer/src/stores/server')
    useServer.setState({ client, connection: { baseUrl: 'http://x', authorization: 'a', chatDirectory: D } as never })
    vi.spyOn(await import('../renderer/src/lib/ai-gate'), 'currentAiGate').mockReturnValue({
      effective: MODEL,
      gate: { blocked: false }
    } as never)
    const { useSessions } = await import('../renderer/src/stores/sessions')
    const { useChat } = await import('../renderer/src/features/chat/store')
    const { sendChatMessage } = await import('../renderer/src/features/chat/actions')
    const { ChatComposer } = await import('../renderer/src/features/chat/ChatComposer')
    useSessions.getState().upsertSession(makeChatSession('c1', D))
    useChat.getState().setActive('c1')
    const onSend = vi.fn((text: string) => sendChatMessage(text))
    const ui = show(createElement(ChatComposer, { onSend, busy: false, autoFocusKey: 'c1' } as never))
    const box = ui.q<HTMLTextAreaElement>('textarea')!
    typeInto(box, 'mi pregunta larga')
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await vi.waitFor(() => expect(useSessions.getState().errors.c1).toBeTruthy())
    await vi.waitFor(() => expect(box.value).toBe('mi pregunta larga'))
    expect(friendlyError(useSessions.getState().errors.c1).message).toBe(message)
    expect(useSessions.getState().status.c1).toBe('idle')
    expect(prompts).toBe(1)
  })

  it('Code: muestra el motivo, queda en reposo y devuelve «no enviado»', async () => {
    const useCode = await codeSession()
    expect(await useCode.getState().send('mi pedido', [], [IMG])).toBe(false)
    expect(friendlyError(useCode.getState().errors.s1).message).toBe(message)
    expect(useCode.getState().runState.s1).toBe('idle')
    expect(prompts).toBe(1)
  })

  it('Code: un mensaje de la cola vuelve a su sitio con sus adjuntos', async () => {
    const useCode = await codeSession()
    const run = (type: 'busy' | 'idle', id: string): void =>
      useCode.getState().applyEvent({ id, type: 'session.status', properties: { sessionID: 's1', status: { type } } } as never, D)
    run('busy', 'e1')
    await useCode.getState().submit('en cola', [], [IMG])
    run('idle', 'e2')
    await vi.waitFor(() => expect(prompts).toBe(1))
    await vi.waitFor(() => expect(useCode.getState().queue.s1).toMatchObject([{ text: 'en cola', attachments: [IMG] }]))
    expect(friendlyError(useCode.getState().errors.s1).message).toBe(message)
  })

  it('Code: «Enviar ahora» desde la cola no pierde el mensaje', async () => {
    const useCode = await codeSession()
    const { QueueList } = await import('../renderer/src/features/code/impl/Composer')
    const { translate } = await import('@shared/i18n')
    const { useLang } = await import('../renderer/src/lib/i18n')
    for (const text of ['uno', 'dos', 'tres']) useCode.getState().enqueue('s1', text, [], [IMG])
    const ui = show(createElement(QueueList, { sessionID: 's1' }))
    const label = translate(useLang.getState().lang, 'code.queue.sendNow')
    click(ui.host.querySelectorAll<HTMLButtonElement>(`button[title="${label}"]`)[1])
    await vi.waitFor(() => expect(useCode.getState().errors.s1).toBeTruthy())
    await vi.waitFor(() => expect(useCode.getState().queue.s1.map((q) => q.text)).toEqual(['uno', 'dos', 'tres']))
    expect(useCode.getState().queue.s1[1].attachments).toEqual([IMG])
    expect(friendlyError(useCode.getState().errors.s1).message).toBe(message)
    expect(prompts).toBe(1)
  })

  it('Code: el compositor recupera el texto y la salida de terminal adjunta', async () => {
    const useCode = await codeSession()
    const { Composer } = await import('../renderer/src/features/code/impl/Composer')
    const { usePendingTerminalOutput } = await import('../renderer/src/features/code/impl/terminal-output')
    vi.spyOn(await import('../renderer/src/lib/ai-gate'), 'useAiGate').mockReturnValue({
      effective: MODEL,
      gate: { blocked: false }
    } as never)
    const output = { text: 'salida del comando', lineCount: 1, source: 'command' as const }
    usePendingTerminalOutput.getState().setPending(D, output)
    const ui = show(createElement(Composer, { busy: false }))
    const box = ui.q<HTMLTextAreaElement>('textarea')!
    typeInto(box, 'mira esto')
    act(() => void box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    await vi.waitFor(() => expect(useCode.getState().errors.s1).toBeTruthy())
    await vi.waitFor(() => expect(box.value).toBe('mira esto'))
    expect(usePendingTerminalOutput.getState().byDir[D]).toEqual(output)
    expect(prompts).toBe(1)
  })

  it.each([
    ['una tarea existente', 'ses_old'],
    ['una tarea nueva', null]
  ])('Overdrive, %s: muestra el motivo y conserva borrador y adjuntos', async (_n, active) => {
    const { useSessions } = await import('../renderer/src/stores/sessions')
    const { useTasks } = await import('../renderer/src/features/tasks/impl/store')
    const { sendToTask } = await import('../renderer/src/features/tasks/impl/actions')
    const file = { name: 'a.txt', relPath: 'a.txt', path: `${D}/a.txt` } as never
    useTasks.setState({
      client,
      folder: D,
      conn: { folder: D, directory: D, pathMap: { kind: 'identity' }, baseUrl: 'http://x', fullAccess: false, sandboxed: false } as never,
      activeTaskId: active,
      phase: 'ready',
      draft: 'mi tarea',
      attachments: [file]
    })
    const thrown = await sendToTask('mi tarea', MODEL).then(
      () => null,
      (e: unknown) => e
    )
    expect(friendlyError(active ? useSessions.getState().errors[active] : thrown).message).toBe(message)
    expect(useTasks.getState()).toMatchObject({ draft: 'mi tarea', attachments: [file], activeTaskId: active, sending: false })
    if (active) expect(useSessions.getState().status[active]).toBe('idle')
    expect(prompts).toBe(1)
  })
})

describe('el motivo se ve aunque la respuesta anterior también fallara', () => {
  const failed = { name: 'APIError', data: { message: 'El modelo no contestó.', isRetryable: false } }
  const rejected = { name: 'UnknownError', data: { message: REJECTIONS[2][1] } }
  const entries = [
    { info: userMessage('msg_1', 's'), parts: [textPart('p1', 'msg_1', 's', 'hola')] },
    { info: assistantMessage('msg_2', 's', { error: failed } as never), parts: [] }
  ]
  const views: Record<string, (error: unknown) => Promise<ReactElement>> = {
    Chat: async (error) => {
      const { ChatMessageList } = await import('../renderer/src/features/chat/ChatMessageList')
      return createElement(ChatMessageList, { entries, busy: false, error } as never)
    },
    Code: async (error) => {
      const { MessageStream } = await import('../renderer/src/features/code/impl/MessageStream')
      const rest = { root: D, permissions: [], questions: [], onUnrevert: () => undefined, loading: false }
      return createElement(MessageStream, { entries, busy: false, error, ...rest } as never)
    },
    Overdrive: async (error) => {
      const { TaskConversation } = await import('../renderer/src/features/tasks/impl/TaskConversation')
      return createElement(TaskConversation, { entries, busy: false, permissions: [], error } as never)
    }
  }
  // Lo que se ve: sin la región oculta que solo leen los lectores de pantalla.
  const count = (text: string): number => {
    const seen = m!.host.cloneNode(true) as HTMLElement
    seen.querySelectorAll('.sr-only').forEach((el) => el.remove())
    return seen.textContent!.split(text).length - 1
  }

  it.each(Object.keys(views))('%s', async (mode) => {
    show(await views[mode](rejected))
    expect(count('todavía se está preparando')).toBe(1)
    m!.unmount()
    // El mismo fallo que ya enseña la respuesta sigue sin repetirse.
    show(await views[mode](null))
    const once = count('El modelo no contestó.')
    m!.unmount()
    show(await views[mode](failed))
    expect(count('El modelo no contestó.')).toBe(once)
  })
})
