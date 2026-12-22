/**
 * Nombres cortos 8.3 de Windows (`INFORM~1.DOC` es el mismo archivo que «informe largo.docx»). Se reproducen en cualquier sistema:
 * el alias es un enlace duro y la resolución nativa (la «forma del disco») devuelve el nombre largo, como en NTFS.
 */
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { otherSpelling } from '../../test/spelling'
import { sniffDocKind } from '../viewer/doc-kind'
import { assertNativeViewable, assertOpenable, assertRevealable, chatFilesInfo, readChatFile } from './chat-files'

const h = vi.hoisted(() => ({ long: new Map<string, string>() }))
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>()
  const patched = Object.assign((path: string): string => real.realpathSync(path), {
    native: (path: string): string => h.long.get(real.realpathSync.native(path)) ?? real.realpathSync.native(path)
  })
  return { ...real, default: real, realpathSync: patched }
})

let root: string
beforeAll(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lzx-alias-')))
  mkdirSync(join(root, 'chat'))
  root = join(root, 'chat')
})
afterAll(() => rmSync(join(root, '..'), { recursive: true, force: true }))

/** Crea `long` y su alias corto `short`. */
function alias(long: string, short: string, content = 'PK\x03\x04'): { long: string; short: string } {
  const out = { long: join(root, long), short: join(root, short) }
  writeFileSync(out.long, content)
  linkSync(out.long, out.short)
  h.long.set(out.short, out.long)
  return out
}

describe('alias cortos de Windows: se anuncia y se actúa sobre la misma ruta', () => {
  it.each([
    ['informe largo.docx', 'INFORM~7.DOC'],
    ['cuentas largas.xlsx', 'CUENTA~7.XLS'],
    ['charla larga.pptx', 'CHARLA~7.PPT']
  ])('%s: «Ver aquí» por su alias llega al visor', (long, short) => {
    const f = alias(long, short)
    const [info] = chatFilesInfo([root], [f.short])
    expect(info).toMatchObject({ path: f.short, name: long, canView: true })
    const real = assertNativeViewable([root], f.short)
    expect(real).toBe(f.long)
    expect(sniffDocKind(real, Buffer.from('PK\x03\x04'))).not.toBeNull()
    expect(assertOpenable([root], f.short)).toBe(f.long)
    expect(assertRevealable([root], f.short)).toBe(f.long)
  })

  it('una imagen por su alias conserva su tipo', () => {
    const f = alias('captura larga.webp', 'CAPTUR~7.WEB', 'RIFF')
    const r = readChatFile([root], f.short)
    expect(r.ok && r.kind === 'image' && r.dataUrl.startsWith('data:image/webp;')).toBe(true)
  })

  it.each([
    ['el nombre del disco', 'programa disfrazado.exe', 'PROGRA~7.PDF'],
    ['el nombre pedido', 'apariencia de documento.pdf', 'APARIE~7.EXE']
  ])('un ejecutable por %s sigue bloqueado', (_from, long, short) => {
    const f = alias(long, short, 'MZ')
    expect(chatFilesInfo([root], [f.short])[0]).toMatchObject({ kind: 'blocked', canView: false, canOpen: false })
    expect(() => assertNativeViewable([root], f.short)).toThrow()
    expect(() => assertOpenable([root], f.short)).toThrow()
  })
})

it('con la otra forma real del disco (8.3 en NTFS, otra caja en macOS) se actúa sobre el nombre del disco', () => {
  const file = join(root, 'informe real largo.docx')
  writeFileSync(file, 'PK\x03\x04')
  const spelled = otherSpelling(file) // `null` si el disco no admite otra forma
  if (!spelled) return
  expect(chatFilesInfo([root], [spelled])[0]).toMatchObject({ name: 'informe real largo.docx', canView: true })
  expect(assertNativeViewable([root], spelled)).toBe(file)
})
