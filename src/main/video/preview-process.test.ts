import { PassThrough } from 'node:stream'
import { EventEmitter } from 'node:events'
import { mkdtempSync, writeFileSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
type FakeChild = EventEmitter & { stdin: PassThrough; stdout: PassThrough; kill: ReturnType<typeof vi.fn> }
const state = vi.hoisted(() => ({
  child: null as FakeChild | null,
  args: [] as string[],
  calls: [] as string[][],
  children: [] as FakeChild[]
}))
vi.mock('node:child_process', () => ({
  spawn: (_bin: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      kill: vi.fn((signal: string) => {
        if (signal === 'SIGKILL') queueMicrotask(() => child.emit('close', null))
        return true
      })
    })
    state.child = child
    state.args = args
    state.calls.push(args)
    state.children.push(child as FakeChild)
    return child
  }
}))
import { videoPreview } from './preview'
let dir: string | undefined
afterEach(() => {
  vi.useRealTimers()
  if (dir) rmSync(dir, { recursive: true, force: true })
})
function clip(): string {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'video-preview-process-')))
  const ftyp = Buffer.alloc(24)
  ftyp.writeUInt32BE(24)
  ftyp.write('ftypisom', 4)
  const moov = Buffer.alloc(56)
  moov.writeUInt32BE(56)
  moov.write('moov', 4)
  moov.writeUInt32BE(48, 8)
  moov.write('mvhd', 12)
  moov.writeUInt32BE(1000, 28)
  moov.writeUInt32BE(15000, 32)
  const path = join(dir, 'clip.mp4')
  writeFileSync(path, Buffer.concat([ftyp, moov]))
  return path
}
const seekOf = (args: string[]): string | undefined => (args.includes('-ss') ? args[args.indexOf('-ss') + 1] : undefined)
afterEach(() => {
  state.child = null
  state.calls = []
  state.children = []
})

it('mata con SIGKILL al decodificador atascado y libera el cupo; sin candidatos vuelve al 40 %', async () => {
  const path = clip()
  vi.useFakeTimers()
  const pending = videoPreview(path, realpathSync, '/piezas/ffmpeg')
  // Primera pasada: miniaturas grises de los candidatos, solo por pipe y sin la ruta del archivo.
  await vi.waitFor(() => expect(state.calls).toHaveLength(1))
  expect(state.args.slice(0, state.args.indexOf('-i'))).toContain('-threads')
  expect(state.args).toContain('pipe')
  expect(state.args).not.toContain(path)
  expect(state.args.join(' ')).toMatch(/select=gte\(t\\,3\.750\)/)
  await vi.advanceTimersByTimeAsync(5000)
  expect(state.children[0]!.kill).toHaveBeenCalledWith('SIGKILL')
  // Segunda: la extracción de siempre, en el 40 % (6 s de 15).
  await vi.waitFor(() => expect(state.calls).toHaveLength(2))
  expect(seekOf(state.args)).toBe('6')
  expect(state.args).not.toContain(path)
  await vi.advanceTimersByTimeAsync(8000)
  await expect(pending).resolves.toEqual({ version: expect.any(String), duration: 15 })
  expect(state.children[1]!.kill).toHaveBeenCalledWith('SIGKILL')
  await expect(videoPreview(path, realpathSync)).resolves.toEqual({ version: expect.any(String), duration: 15 })
})

it('la miniatura usa el candidato con más contenido, no un fundido con solo el fondo', async () => {
  const path = clip()
  const pending = videoPreview(path, realpathSync, '/piezas/ffmpeg')
  await vi.waitFor(() => expect(state.calls).toHaveLength(1))
  // Seis cuadros de 64×64: todos lisos salvo el cuarto (55 % de 15 s = 8,25 s), con un rótulo de rayas.
  const frames = Buffer.alloc(6 * 4096, 40)
  for (let y = 20; y < 40; y++) for (let x = 8; x < 56; x += 4) frames[3 * 4096 + y * 64 + x] = 230
  state.children[0]!.stdout.end(frames)
  await new Promise((resolve) => setTimeout(resolve, 0))
  state.children[0]!.emit('close', 0)
  await vi.waitFor(() => expect(state.calls).toHaveLength(2))
  expect(seekOf(state.args)).toBe('8.25')
  state.children[1]!.emit('close', 1)
  await expect(pending).resolves.toEqual({ version: expect.any(String), duration: 15 })
})
