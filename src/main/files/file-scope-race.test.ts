import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resolveChatFile } from './chat-files'
import { resolveDocFile } from './doc-files'

/** Se ejecuta justo después de la primera resolución: el hueco entre resolver y autorizar. */
const h = vi.hoisted(() => ({ after: null as null | ((path: string) => void) }))
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>()
  const patched = Object.assign(
    (path: string): string => {
      const out = real.realpathSync(path)
      h.after?.(path)
      return out
    },
    { native: real.realpathSync.native }
  )
  return { ...real, default: real, realpathSync: patched }
})

const dirLink = (target: string, path: string): void => symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir')
let root: string
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lzx-scope-race-')))
})
afterEach(() => {
  h.after = null
  rmSync(root, { recursive: true, force: true })
})

it.each([
  ['Chat', (folder: string, file: string) => resolveChatFile([folder], file).path],
  ['Code', (folder: string, file: string) => resolveDocFile(folder, file).path]
])('%s: un enlace que cambia entre resolver y autorizar no entrega el archivo de fuera', (_mode, open) => {
  const project = join(root, 'proyecto')
  const outside = join(root, 'fuera')
  mkdirSync(join(project, 'bueno'), { recursive: true })
  mkdirSync(outside)
  writeFileSync(join(project, 'bueno', 'a.pdf'), 'dentro')
  writeFileSync(join(outside, 'a.pdf'), 'ajeno')
  const link = join(project, 'x')
  dirLink(outside, link)
  const file = join(link, 'a.pdf')
  let swapped = false
  h.after = (path) => {
    if (swapped || path !== file) return
    swapped = true
    rmSync(link)
    dirLink(join(project, 'bueno'), link)
  }
  expect(() => open(project, file)).toThrow('fuera')
  expect(swapped).toBe(true)
})
