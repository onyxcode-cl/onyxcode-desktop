// @vitest-environment jsdom
/**
 * `latencia.ts` busca en la página la respuesta y la tarjeta del MP4 por las marcas que ponen los componentes de cada modo. Aquí se montan los
 * de verdad: si uno cambia su marcado, la medición dejaría de anotar en silencio. jsdom no maqueta: solo se comprueba QUÉ se observa.
 */
import { act, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Part } from '@opencode-ai/sdk/v2/client'
import { mount, type Mounted } from '../../../test/dom-render'
import { assistantMessage, textPart, toolPart, userMessage } from '../../../test/fixtures/events'

vi.hoisted(() => {
  vi.unstubAllGlobals() // `src/test/setup.ts` sustituye `document` y `window` por dobles sin DOM
  ;(window as unknown as { lzxLatencia: boolean }).lzxLatencia = true
})
vi.mock('./notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

import { ChatFiles } from '../features/chat/ChatFiles'
import { ChatMessageList } from '../features/chat/ChatMessageList'
import { GeneratedFiles } from '../features/code/impl/GeneratedFiles'
import { MessageStream } from '../features/code/impl/MessageStream'
import { ResultCard } from '../features/tasks/impl/ResultCard'
import { TaskConversation } from '../features/tasks/impl/TaskConversation'
import { useTasks } from '../features/tasks/impl/store'
import { latenciaEnvio, latenciaEvento } from './latencia'

const S = 's1'
const MP4 = '/work/salida/cierre.mp4'
let observados: Set<Element>
let vista: Mounted | undefined
class Observador {
  observe(el: Element): void {
    observados.add(el)
  }
  disconnect(): void {
    observados.clear()
  }
}
const ev = (type: string, properties: object): void => latenciaEvento({ id: '', type, properties } as never)
const usuario = { info: userMessage('u1', S), parts: [textPart('pu', 'u1', S, 'Haz un video')] }
const trabajo = toolPart('ph', 'a1', S, 'documentos_crear', {
  status: 'completed',
  input: {},
  output: `Documento creado: ${MP4} (2 KB).`,
  title: '',
  metadata: {},
  time: { start: 1, end: 2 }
})
const respuesta = { info: assistantMessage('a1', S), parts: [trabajo, textPart('pt', 'a1', S, 'Listo, este es el cierre.')] }
const textos = (): (string | null)[] => [...observados].map((el) => el.textContent)
/** Deja llegar la información de los archivos, que es asíncrona. */
const asentar = (): Promise<void> =>
  act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })

beforeEach(() => {
  observados = new Set()
  vi.stubGlobal('IntersectionObserver', Observador)
  const info = [{ path: MP4, name: 'cierre.mp4', bytes: 1000, kind: 'other', canView: true, canOpen: true, video: { duration: 3 } }]
  Object.assign(window, {
    api: {
      platform: 'darwin',
      code: { git: { status: vi.fn() }, files: { docInfo: () => Promise.resolve(info) } },
      extras: { invoke: () => Promise.resolve(info), on: () => () => undefined }
    }
  })
  latenciaEnvio('chat', S, { providerID: 'p', modelID: 'm' }, null, { client: null })
  ev('message.updated', { info: { ...usuario.info, time: { created: Date.now() } } })
  ev('message.updated', { info: { ...respuesta.info, parentID: 'u1' } })
  for (const part of respuesta.parts) ev('message.part.updated', { part })
})
afterEach(() => {
  vista?.unmount()
  vista = undefined
})

describe('lo que se observa en cada modo', () => {
  const nada = (): void => undefined
  it.each<[string, (entradas: (typeof usuario | typeof respuesta)[]) => ReactElement]>([
    ['Chat', (e) => <ChatMessageList entries={e} busy={false} />],
    [
      'Code',
      (e) => (
        <MessageStream
          entries={e}
          busy={false}
          error={null}
          root="/work"
          permissions={[]}
          questions={[]}
          onUnrevert={nada}
          loading={false}
        />
      )
    ],
    ['Overdrive', (e) => <TaskConversation entries={e} busy={false} permissions={[]} taskId={S} />]
  ])('%s: el texto de la respuesta, no el pedido ni los pasos', async (_modo, lista) => {
    vista = mount(lista([usuario]))
    expect(textos()).toEqual([])
    vista.rerender(lista([usuario, respuesta]))
    expect(textos()).toContain('Listo, este es el cierre.')
    expect(textos().join(' ')).not.toContain('Haz un video')
    await asentar()
  })

  it.each<[string, () => ReactElement]>([
    ['Chat', () => <ChatFiles parts={respuesta.parts as Part[]} done />],
    ['Code', () => <GeneratedFiles parts={respuesta.parts as Part[]} root="/work" done />],
    ['Overdrive', () => <ResultCard taskId={S} />]
  ])('%s: la tarjeta del MP4', async (_modo, tarjeta) => {
    useTasks.setState({ deliverables: { [S]: [{ path: MP4, mtime: Date.now() + 5, size: 1000 }] } } as never)
    vista = mount(tarjeta())
    await asentar()
    expect(textos()).toEqual([expect.stringContaining('cierre.mp4')])
  })
})
