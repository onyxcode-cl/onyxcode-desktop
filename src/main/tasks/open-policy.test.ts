import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { posixOnly, winOnly } from '../../test/platform'
import { resolveChatFile } from '../files/chat-files'
import { resolveDocFile } from '../files/doc-files'
import { windowsReadsOtherFile } from '../util/real-path'
import { assertSafeToOpen } from './open-policy'

let dir: string
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'lzx-abrir-')))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('windowsReadsOtherFile', () => {
  it.each([
    'C:\\p\\x.exe.',
    'C:\\p\\x.exe ',
    'C:\\p\\x.exe. .',
    'C:\\p\\x.exe::$DATA',
    'C:\\p\\nota.txt:oculto',
    'C:\\p.\\nota.txt',
    'C:/p /nota.txt'
  ])('Windows abriría otra cosa: %s', (p) => {
    expect(windowsReadsOtherFile(p, 'win32')).toBe(true)
    expect(windowsReadsOtherFile(p, 'darwin')).toBe(false)
  })
  it.each([
    'C:\\p\\nota.txt',
    'C:\\Mi carpeta v1.2\\a..b.txt',
    'C:\\p\\.\\..\\nota.txt',
    '\\\\servidor\\compartida\\nota.txt',
    '\\\\?\\C:\\p\\nota.txt',
    '.gitignore'
  ])('nombre normal: %s', (p) => expect(windowsReadsOtherFile(p, 'win32')).toBe(false))
})

describe('assertSafeToOpen', () => {
  it('abre documentos y carpetas; rechaza programas y accesos directos', () => {
    writeFileSync(join(dir, 'informe.pdf'), 'x')
    mkdirSync(join(dir, 'fotos'))
    expect(() => assertSafeToOpen(join(dir, 'informe.pdf'))).not.toThrow()
    expect(() => assertSafeToOpen(join(dir, 'fotos'))).not.toThrow()
    for (const n of ['x.exe', 'x.LNK', 'x.command']) {
      writeFileSync(join(dir, n), 'x')
      expect(() => assertSafeToOpen(join(dir, n))).toThrow()
    }
  })

  it.runIf(winOnly)('Windows: un señuelo junto al programa no se puede abrir en ningún modo', () => {
    writeFileSync(join(dir, 'x.exe'), 'programa')
    for (const n of ['x.exe.', 'x.exe ']) {
      const p = join(dir, n)
      writeFileSync(p, 'señuelo')
      expect(() => assertSafeToOpen(p)).toThrow()
      expect(resolveChatFile([dir], p)).toMatchObject({ kind: 'blocked', canOpen: false, canView: false })
      expect(() => resolveDocFile(dir, p)).toThrow()
    }
    expect(() => assertSafeToOpen(join(dir, 'x.exe::$DATA'))).toThrow()
  })

  it.runIf(posixOnly)('macOS y Linux: un punto o un «:» en el nombre no molestan', () => {
    for (const n of ['Acta 10:30.txt', 'nota.txt ']) {
      writeFileSync(join(dir, n), 'x')
      expect(() => assertSafeToOpen(join(dir, n))).not.toThrow()
    }
  })
})
