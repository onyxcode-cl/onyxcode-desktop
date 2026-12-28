/** `tasks:previewFile` de un MP4: con las dos miniaturas ocupadas (o sin decodificador), los avisos del tercero llegan igual. */
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lzx-tasks-video-')))
const h = vi.hoisted(() => ({ pieces: vi.fn(), kids: [] as Array<() => void> }))

vi.mock('electron', () => ({
  app: { getPath: () => dir, getAppPath: () => '/x', isPackaged: false, getVersion: () => '0' },
  BrowserWindow: { getAllWindows: () => [] },
  Notification: class {},
  dialog: {},
  shell: {},
  powerSaveBlocker: { start: () => 1, stop: () => undefined, isStarted: () => false },
  safeStorage: { isEncryptionAvailable: () => false },
  net: {},
  powerMonitor: { on: () => undefined, removeListener: () => undefined }
}))
vi.mock('./guard', () => ({ guardInvoke: (_e: unknown, _c: string, a: unknown[]) => a[0], IpcGuardError: class extends Error {} }))
vi.mock('../embedded-browser/service', () => ({ embeddedBrowser: {} }))
vi.mock('../embedded-browser/mcp-server', () => ({ embeddedBrowserMcp: { setApi: () => undefined, configFor: async () => null } }))
vi.mock('../video/service', () => ({ videoService: () => ({ asegurarPiezasVideo: h.pieces }) }))
// Decodificador que no termina hasta que la prueba lo suelta.
vi.mock('node:child_process', async (orig) => {
  const { EventEmitter } = await import('node:events')
  const { PassThrough } = await import('node:stream')
  return {
    ...(await orig<typeof import('node:child_process')>()),
    spawn: () => {
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: () => true })
      h.kids.push(() => child.emit('close', 1))
      return child
    }
  }
})

import { IPC_SCHEMAS } from './schemas'
const { registerTasksHandlers } = await import('./tasks-handlers')
const { configureVideoReviews, saveVideoWarnings } = await import('../video/review-store')

function clip(name: string): string {
  const bytes = Buffer.alloc(80)
  bytes.writeUInt32BE(24)
  bytes.write('ftypisom', 4)
  bytes.writeUInt32BE(56, 24)
  bytes.write('moov', 28)
  bytes.writeUInt32BE(48, 32)
  bytes.write('mvhd', 36)
  bytes.writeUInt32BE(1000, 52)
  bytes.writeUInt32BE(15000, 56)
  const path = join(dir, name)
  writeFileSync(path, bytes)
  return path
}

async function revisar(path: string, avisos: string[]): Promise<void> {
  const bytes = readFileSync(path)
  await saveVideoWarnings(path, avisos, { sha: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length })
}

const handlers = new Map<string, (e: unknown, req: unknown) => Promise<{ ok: boolean; data?: { video?: unknown } }>>()
let mod: ReturnType<typeof registerTasksHandlers>
beforeAll(() => {
  mkdirSync(join(dir, 'avisos'))
  configureVideoReviews(join(dir, 'avisos'))
  const ipc = { removeHandler: () => undefined, handle: (ch: string, fn: never) => void handlers.set(ch, fn) }
  mod = registerTasksHandlers(ipc as never, () => null, {
    getMainConnection: async () => ({}) as never,
    chatDirectory: dir,
    computer: false
  })
  vi.spyOn(mod.tasks, 'assertInsideApproved').mockImplementation((p: string) => p)
})
afterAll(async () => {
  await mod.shutdown()
  rmSync(dir, { recursive: true, force: true })
})
const preview = async (path: string, posters?: boolean): Promise<unknown> =>
  (await handlers.get('tasks:previewFile')!({}, { path, ...(posters === undefined ? {} : { posters }) })).data?.video

it('dos miniaturas en curso no tapan los avisos del tercero', async () => {
  h.pieces.mockReturnValue({ state: 'ready', paths: { ffmpeg: '/piezas/ffmpeg' } })
  const third = clip('tres.mp4')
  await revisar(third, ['Texto fuera de su caja'])
  const busy = [preview(clip('uno.mp4')), preview(clip('dos.mp4'))]
  await vi.waitFor(() => expect(h.kids).toHaveLength(2))
  const esperado = { version: expect.any(String), duration: 15, warnings: ['Texto fuera de su caja'] }
  expect(await preview(third)).toEqual(esperado)
  expect(await preview(third, false)).toEqual(esperado)
  expect(h.kids).toHaveLength(2)
  // Suelta los decodificadores (candidatos y extracción) para vaciar los cupos.
  let next = 0
  const drain = setInterval(() => h.kids[next] && h.kids[next++]!(), 1)
  await Promise.all(busy)
  clearInterval(drain)
})

it('sin decodificador instalado, o si consultarlo falla, los avisos salen', async () => {
  const path = clip('sin-piezas.mp4')
  await revisar(path, ['Sin pista de audio'])
  h.pieces.mockReturnValue({ state: 'missing', missingBytes: 1 })
  expect(await preview(path, true)).toEqual({ version: expect.any(String), duration: 15, warnings: ['Sin pista de audio'] })
  h.pieces.mockImplementation(() => {
    throw new Error('piezas dañadas')
  })
  expect(await preview(path, false)).toEqual({ version: expect.any(String), duration: 15, warnings: ['Sin pista de audio'] })
})

it('el esquema admite `posters` y sigue rechazando lo demás', () => {
  const schema = IPC_SCHEMAS['tasks:previewFile']
  expect(schema({ path: '/p/a.mp4', posters: false })).toEqual({ path: '/p/a.mp4', posters: false })
  expect(() => schema({ path: '/p/a.mp4', posters: 'no' })).toThrow()
  expect(() => schema({ path: '/p/a.mp4', wait: true })).toThrow()
})
