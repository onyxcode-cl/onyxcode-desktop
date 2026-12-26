// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { click, mount, pressKey, typeInto, type Mounted } from '../../../../test/dom-render'
import { assistantMessage, textPart, userMessage } from '../../../../test/fixtures/events'
import { ChatComposer } from '../../features/chat/ChatComposer'
import { ChatMessageList } from '../../features/chat/ChatMessageList'
import { Composer } from '../../features/code/impl/Composer'
import { MessageStream } from '../../features/code/impl/MessageStream'
import { useCode } from '../../features/code/impl/store'
import * as taskActions from '../../features/tasks/impl/actions'
import { SideChat } from '../../features/tasks/impl/SideChat'
import { TasksComposer } from '../../features/tasks/impl/TasksComposer'
import { useTasks } from '../../features/tasks/impl/store'
import { desconectarCompactaciones, eventoCompactacion, iniciarCompactacion, prepararEnvioCompactado } from '../../lib/compactacion'

vi.mock('../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
vi.mock('../../lib/ai-gate', async (load) => ({
  ...(await load<typeof import('../../lib/ai-gate')>()),
  useAiGate: (model: unknown) => ({ effective: model, gate: { blocked: false }, avail: 'available' })
}))
vi.mock('../VoiceDictationButton', () => ({ VoiceDictationButton: () => <button data-voice="" /> }))

const conn = { baseUrl: 'http://localhost:1234' }
const request = vi.fn<typeof fetch>()
const send = vi.fn(async () => true)
const sendNow = vi.fn(async () => true)
const sendTask = vi.fn()
let id: string
let page: Mounted
const input = (): HTMLTextAreaElement => page.q<HTMLTextAreaElement>('textarea')!
const response = (estado: string): Response => Response.json({ estado, messageID: 'msg_1' })

beforeEach(() => {
  vi.unstubAllGlobals()
  Object.defineProperty(window, 'api', { value: { platform: 'darwin' }, configurable: true })
  vi.stubGlobal('fetch', request.mockReset())
  vi.clearAllMocks()
  id = crypto.randomUUID()
  useCode.setState({ activeSessionID: id, submit: send, sendNow, queue: {} })
  useTasks.setState({ activeTaskId: id, draft: '' })
})
afterEach(() => {
  page?.unmount()
  desconectarCompactaciones(conn)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function start(): Promise<void> {
  request.mockResolvedValueOnce(response('activa'))
  await act(async () => {
    eventoCompactacion(conn, '', {
      type: 'message.part.updated',
      properties: { part: { type: 'compaction', sessionID: id, messageID: 'msg_1' } }
    })
  })
}

async function pause(): Promise<void> {
  const pending = Promise.withResolvers<Response>()
  request.mockReturnValueOnce(pending.promise)
  click(page.q('[data-compaction] button'))
  expect(page.q('[data-compaction="pausando"]')).toBeTruthy()
  expect(input().disabled).toBe(true)
  await act(async () => pending.resolve(response('pausada')))
}

it.each(['Chat', 'Code', 'Overdrive'])('%s recupera el foco y el borrador solo tras confirmar la pausa (F8-B537)', async (mode) => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  page = mount(
    mode === 'Chat' ? (
      <ChatComposer autoFocusKey={id} busy onSend={send} showAttach />
    ) : mode === 'Code' ? (
      <Composer busy />
    ) : (
      <TasksComposer onSend={sendTask} busy />
    )
  )
  typeInto(input(), 'Primera versión')
  expect(page.q('[data-voice]')).toBeTruthy()
  await start()
  expect(page.host.textContent).toContain('Compactando conversación')
  expect(page.qa('button').map((b) => b.textContent)).toEqual(['Pausar'])
  expect(input().disabled).toBe(true)
  expect(input().value).toBe('Primera versión')
  pressKey(input(), 'Enter')
  expect(send).not.toHaveBeenCalled()
  expect(sendTask).not.toHaveBeenCalled()
  await pause()
  expect(document.activeElement).toBe(input())
  expect(input().selectionStart).toBe(input().value.length)
  expect(input().disabled).toBe(false)
  expect(input().value).toBe('Primera versión')
  expect(page.q('[data-compaction] button')?.textContent).toBe('Reanudar')
  typeInto(input(), 'Cambio confirmado')
  await act(async () => pressKey(input(), 'Enter'))
  expect(mode === 'Overdrive' ? sendTask : send).toHaveBeenCalledWith(
    'Cambio confirmado',
    ...(mode === 'Overdrive' ? [] : mode === 'Chat' ? [[]] : [[], [], id])
  )
  expect(sendNow).not.toHaveBeenCalled()
})

it.each(['misma', 'otra'])('una pausa tardía respeta el foco de una confirmación en %s sesión (F8-B537)', async (destino) => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const editor = (key: string) => (
    <>
      <button data-confirmar="">Revisar permiso</button>
      <ChatComposer autoFocusKey={key} busy onSend={send} />
    </>
  )
  page = mount(editor(id))
  await start()
  const pending = Promise.withResolvers<Response>()
  request.mockReturnValueOnce(pending.promise)
  click(page.q('[data-compaction] button'))
  if (destino === 'otra') page.rerender(editor('otra'))
  const confirmar = page.q('button[data-confirmar]')!
  act(() => confirmar.focus())
  await act(async () => pending.resolve(response('pausada')))
  expect(document.activeElement).toBe(confirmar)
})

it('mantiene el bloqueo sin ofrecer Pausar si el motor no confirma esa capacidad', () => {
  const done = iniciarCompactacion(id)
  page = mount(<ChatComposer autoFocusKey={id} busy={false} onSend={send} />)
  expect(input().disabled).toBe(true)
  expect(page.q('button')).toBeNull()
  page.rerender(<ChatComposer autoFocusKey="otra" busy={false} onSend={send} />)
  expect(input().disabled).toBe(false)
  act(done)
})

it('Code conserva la cola y el borrador en pausa ante comandos y durante una reanudación manual', async () => {
  useCode.getState().enqueue(id, 'pendiente')
  page = mount(<Composer busy />)
  await start()
  await pause()
  expect(page.host.textContent).not.toContain('pendiente')
  typeInto(input(), '/plan')
  pressKey(input(), 'Enter')
  expect(input().value).toBe('/plan')
  typeInto(input(), 'seguir')
  act(() => {
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }))
  })
  expect(sendNow).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
  expect(useCode.getState().queue[id][0].text).toBe('pendiente')
  const pending = Promise.withResolvers<Response>()
  request.mockReturnValueOnce(pending.promise)
  click(page.q('[data-compaction] button'))
  expect(page.q('[data-compaction="reanudando"]')).toBeTruthy()
  expect(input().disabled).toBe(true)
  await act(async () => pending.resolve(response('activa')))
  act(() => eventoCompactacion(conn, '', { type: 'session.compacted', properties: { sessionID: id } }))
  expect(page.q('[data-compaction]')).toBeNull()
  expect(input().value).toBe('seguir')
  expect(page.host.textContent).toContain('pendiente')
})

it('no pierde el borrador cuando el motor rechaza la reanudación para enviar', async () => {
  page = mount(<ChatComposer autoFocusKey={id} busy onSend={() => prepararEnvioCompactado(id)} />)
  await start()
  await pause()
  typeInto(input(), 'No perder')
  const pending = Promise.withResolvers<Response>()
  request.mockReturnValueOnce(pending.promise)
  await act(async () => pressKey(input(), 'Enter'))
  expect(input().disabled).toBe(true)
  expect(input().value).toBe('No perder')
  expect(page.host.textContent).toContain('Tu mensaje se enviará al terminar')
  await act(async () => pending.resolve(response('error')))
  expect(page.q('[role="alert"]')?.textContent).toContain('No se envió el mensaje')
  expect(input().value).toBe('No perder')
})

it.each(['Chat', 'Code'])('%s no anuncia un resumen terminado al recibir el primer fragmento', async (mode) => {
  const entries = [
    {
      info: userMessage('msg_1', id),
      parts: [{ id: 'part_marker', type: 'compaction' as const, messageID: 'msg_1', sessionID: id, auto: true }]
    },
    {
      info: assistantMessage('msg_2', id, { summary: true, parentID: 'msg_1' }),
      parts: [textPart('part_2', 'msg_2', id, 'Resumen parcial')]
    }
  ]
  page = mount(
    mode === 'Chat' ? (
      <>
        <ChatMessageList entries={entries} busy />
        <ChatComposer autoFocusKey={id} busy onSend={send} />
      </>
    ) : (
      <>
        <MessageStream
          entries={entries}
          busy
          error={null}
          root={null}
          permissions={[]}
          questions={[]}
          onUnrevert={() => undefined}
          loading={false}
        />
        <Composer busy />
      </>
    )
  )
  expect(page.host.textContent).toContain('Resumiendo la conversación')
  await start()
  expect(page.host.textContent).not.toContain('Se resumió')
  expect(page.host.textContent).not.toContain('Resumen parcial')
  expect(page.q('[data-testid="compaction-card"]')).toBeNull()
  expect(page.qa('[data-compaction]')).toHaveLength(1)
})

it('la consulta lateral observa su propia sesión y conserva el texto si falla el envío', async () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const sendSide = vi.spyOn(taskActions, 'sendSideChat').mockResolvedValue(false)
  useTasks.setState({ activeTaskId: 'raiz', sideChat: { taskId: 'raiz', sessionId: id } })
  page = mount(<SideChat />)
  typeInto(input(), 'Consultar')
  await start()
  expect(input().disabled).toBe(true)
  await pause()
  expect(document.activeElement).toBe(input())
  expect(input().selectionStart).toBe('Consultar'.length)
  await act(async () => pressKey(input(), 'Enter'))
  expect(sendSide).toHaveBeenCalledWith('Consultar')
  expect(input().value).toBe('Consultar')
})
