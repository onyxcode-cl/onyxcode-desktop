// @vitest-environment jsdom
/** La tarjeta de un MP4 en Chat no espera al póster; los avisos llegan con ella. */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Part } from '@opencode-ai/sdk/v2/client'
import type { ChatFileInfo } from '@shared/ipc-extras'
import { ChatFiles } from './ChatFiles'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
let invoke: ReturnType<typeof vi.fn>
/** Póster pendiente de cada ruta: se resuelve (o falla) a mano. */
let posters: Map<string, { ok: (poster?: string) => void; fail: () => void }>

const info = (path: string, warnings?: string[]): ChatFileInfo => ({
  path,
  name: path.split('/').pop()!,
  bytes: 1000,
  kind: 'other',
  canView: true,
  canOpen: true,
  video: { duration: 15, ...(warnings ? { warnings } : {}) }
})

/** Main de mentira: sin póster responde enseguida; con póster no responde hasta que se genera cada uno. */
function fakeMain(catalog: ChatFileInfo[]): void {
  invoke.mockImplementation(async (channel: string, req: { paths: string[]; posters?: boolean }) => {
    if (channel !== 'extras:chatFile:info') return undefined
    const found = req.paths.map((p) => catalog.find((f) => f.path === p)!)
    if (req.posters === false) return found
    return Promise.all(
      found.map(
        (f) =>
          new Promise<ChatFileInfo>((resolve, reject) =>
            posters.set(f.path, {
              ok: (poster) => resolve({ ...f, video: { duration: 15, ...(poster ? { poster } : {}) } }),
              fail: () => reject(new Error('sin póster'))
            })
          )
      )
    )
  })
}

const flush = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
}
const render = async (...paths: string[]): Promise<void> => {
  const parts = [{ type: 'text', text: paths.join(' ') }] as unknown as Part[]
  act(() => root.render(createElement(ChatFiles, { parts, done: true })))
  await flush()
}
const cards = (): HTMLElement[] => Array.from(host.querySelectorAll<HTMLElement>('[data-chat-file]'))
const poster = (card: HTMLElement): string | null => card.querySelector('img')?.getAttribute('src') ?? null

beforeEach(() => {
  vi.unstubAllGlobals()
  posters = new Map()
  invoke = vi.fn()
  ;(window as unknown as { api: unknown }).api = { extras: { invoke } }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  delete (window as unknown as { api?: unknown }).api
})

it('si el póster nunca responde, la tarjeta completa y sus avisos están igual', async () => {
  fakeMain([info('/p/nunca.mp4', ['Texto fuera de su caja'])])
  await render('/p/nunca.mp4')
  expect(cards()).toHaveLength(1)
  const [card] = cards()
  expect(card.textContent).toContain('nunca.mp4')
  expect(card.textContent).toContain('0:15')
  expect(card.textContent).toContain('Avisos sin corregir: Texto fuera de su caja')
  expect(card.textContent).toContain('Ver aquí')
  expect(card.textContent).toContain('Abrir con tu programa')
  expect(card.textContent).toContain('Mostrar en la carpeta')
  expect(poster(card)).toBeNull()
})

it('el póster llega después y conserva los avisos', async () => {
  fakeMain([info('/p/despues.mp4', ['Sin pista de audio'])])
  await render('/p/despues.mp4')
  posters.get('/p/despues.mp4')!.ok('data:image/jpeg;base64,listo')
  await flush()
  expect(poster(cards()[0])).toBe('data:image/jpeg;base64,listo')
  expect(cards()[0].textContent).toContain('Avisos sin corregir: Sin pista de audio')
})

it('un póster que falla no oculta la tarjeta ni sus avisos', async () => {
  fakeMain([info('/p/falla.mp4', ['Texto fuera de su caja'])])
  await render('/p/falla.mp4')
  posters.get('/p/falla.mp4')!.fail()
  await flush()
  expect(cards()).toHaveLength(1)
  expect(cards()[0].textContent).toContain('Texto fuera de su caja')
})

it('con varios videos, un póster lento no frena a los demás', async () => {
  const paths = ['/v/lento.mp4', '/v/b.mp4', '/v/c.mp4']
  fakeMain(paths.map((p) => info(p)))
  await render(...paths)
  expect(cards()).toHaveLength(3)
  posters.get('/v/b.mp4')!.ok('data:image/jpeg;base64,b')
  await flush()
  posters.get('/v/c.mp4')!.ok('data:image/jpeg;base64,c')
  await flush()
  expect(cards().map(poster)).toEqual([null, 'data:image/jpeg;base64,b', 'data:image/jpeg;base64,c'])
})

it('al cambiar de conversación, el póster tardío no se pinta ni se piden más', async () => {
  const old = ['/old/1.mp4', '/old/2.mp4', '/old/3.mp4']
  fakeMain([...old, '/new/1.mp4'].map((p) => info(p)))
  await render(...old)
  await render('/new/1.mp4')
  posters.get('/old/1.mp4')!.ok('data:image/jpeg;base64,viejo')
  await flush()
  expect(cards()).toHaveLength(1)
  expect(cards()[0].textContent).toContain('1.mp4')
  expect(poster(cards()[0])).toBeNull()
  expect(posters.has('/old/3.mp4')).toBe(false)
})

it('un MP4 sin revisión registrada lo dice; uno revisado y limpio, no', async () => {
  fakeMain([info('/r/ajeno.mp4'), info('/r/limpio.mp4', []), { ...info('/r/ilegible.mp4'), video: undefined }])
  await render('/r/ajeno.mp4', '/r/limpio.mp4', '/r/ilegible.mp4')
  expect(cards().map((c) => c.textContent!.includes('Sin revisar'))).toEqual([true, false, true])
})

it('el MP4 se reemplaza por otro del mismo peso: ni la miniatura ni el «sin avisos» anteriores pasan al nuevo', async () => {
  const v = (version: string, warnings?: string[]): ChatFileInfo => {
    const f = info('/s/promo.mp4', warnings)
    return { ...f, video: { ...f.video, version } }
  }
  fakeMain([v('1', [])])
  await render('/s/promo.mp4')
  posters.get('/s/promo.mp4')!.ok('data:image/jpeg;base64,v1')
  await flush()
  expect(poster(cards()[0])).toBe('data:image/jpeg;base64,v1')
  fakeMain([v('2')])
  posters.clear()
  act(() => root.render(createElement(ChatFiles, { parts: [], done: true })))
  await render('/s/promo.mp4')
  expect(poster(cards()[0])).toBeNull()
  expect(cards()[0].textContent).toContain('Sin revisar')
})

it('si el MP4 cambia mientras se prepara su miniatura, la tarjeta pasa a la versión nueva entera', async () => {
  const base = info('/w/promo.mp4', [])
  let responder!: (files: ChatFileInfo[]) => void
  invoke.mockImplementation(async (_: string, req: { posters?: boolean }) =>
    req.posters === false
      ? [{ ...base, video: { ...base.video, version: '1' } }]
      : new Promise((resolve) => {
          responder = resolve
        })
  )
  await render('/w/promo.mp4')
  expect(cards()[0].textContent).not.toContain('Sin revisar')
  responder([{ ...base, video: { duration: 9, version: '2', poster: 'data:image/jpeg;base64,v2' } }])
  await flush()
  expect(poster(cards()[0])).toBe('data:image/jpeg;base64,v2')
  expect(cards()[0].textContent).toContain('0:09')
  expect(cards()[0].textContent).toContain('Sin revisar')
})
