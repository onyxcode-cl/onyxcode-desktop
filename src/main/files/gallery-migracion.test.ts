/**
 * Perfiles anteriores a F8-B470: el índice guardaba la ruta como llegaba y ahora manda la forma del disco. Dos maneras de escribir otra
 * grafía: la real del equipo (`otherSpelling`: 8.3 en NTFS, otra caja en APFS/NTFS) y un alias 8.3 simulado que vale en cualquier sistema.
 */
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { posixOnly } from '../../test/platform'
import { otherSpelling } from '../../test/spelling'
import { assertNativeViewable } from './chat-files'
import { Gallery } from './gallery'
import { GalleryIndex, galleryKey, type GalleryEntry } from './gallery-index'

const h = vi.hoisted(() => ({ long: new Map<string, string>(), native: [] as string[] }))
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>()
  const patched = Object.assign((path: string): string => real.realpathSync(path), {
    native: (path: string): string => {
      h.native.push(path)
      return h.long.get(path) ?? real.realpathSync.native(path)
    }
  })
  return { ...real, default: real, realpathSync: patched }
})

const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'gallery-migracion-')))
let n = 0
let dir: string
let chat: string
let indexFile: string

beforeEach(() => {
  dir = join(base, `t${n++}`)
  chat = join(dir, 'Chat con documentos')
  indexFile = join(dir, 'gallery-index.json')
  mkdirSync(chat, { recursive: true })
  h.long.clear()
  h.native.length = 0
})
afterAll(() => rmSync(base, { recursive: true, force: true }))

const doc = (path: string, extra: Partial<GalleryEntry> = {}): GalleryEntry => ({
  path,
  type: 'document',
  origin: 'chat',
  createdAt: 100,
  ...extra
})
function put(path: string): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, 'PK\x03\x04')
  return path
}
function seed(items: GalleryEntry[], dismissed: string[] = []): void {
  writeFileSync(indexFile, JSON.stringify({ version: 1, items, dismissed }))
}
const saved = (): { items: GalleryEntry[]; dismissed: string[] } => JSON.parse(readFileSync(indexFile, 'utf8'))
const index = (win = process.platform === 'win32'): GalleryIndex => new GalleryIndex(indexFile, win)
function gallery(scanDirs: string[] = [], chatRoots = scanDirs, win?: boolean): Gallery {
  return new Gallery({ index: index(win), chatRoots: () => chatRoots, scanDirs: () => scanDirs, overdriveApproved: () => true })
}
/** Carpeta `short` (8.3) que el sistema resuelve a `long`, con el mismo archivo dentro. */
function aliasDir(long: string, short: string, name: string): string {
  mkdirSync(short, { recursive: true })
  linkSync(join(long, name), join(short, name))
  h.long.set(short, long)
  h.long.set(join(short, name), join(long, name))
  return join(short, name)
}

describe('perfil anterior con la carpeta escrita de otra forma (disco real)', () => {
  it('una sola ficha, con su título, sesión y fecha; al reabrir no se vuelve a escribir', () => {
    const spelled = otherSpelling(chat) // `null` si el disco distingue mayúsculas
    if (!spelled) return
    const file = put(join(chat, 'acta.docx'))
    seed([doc(join(spelled, 'acta.docx'), { title: 'Acta del día', session: 's1' })])
    const items = gallery([spelled]).list().items
    expect(items).toEqual([expect.objectContaining({ path: file, name: 'Acta del día', createdAt: 100, canView: true })])
    expect(saved().items).toEqual([doc(file, { title: 'Acta del día', session: 's1' })])
    utimesSync(indexFile, 1, 1)
    expect(gallery([spelled]).list().items).toHaveLength(1)
    expect(statSync(indexFile).mtimeMs).toBe(1000)
  })

  it('lo quitado de la lista sigue fuera, también si la versión intermedia ya lo había traído de vuelta', () => {
    const spelled = otherSpelling(chat)
    if (!spelled) return
    const file = put(join(chat, 'acta.docx'))
    const win = process.platform === 'win32'
    for (const items of [[], [doc(file)]]) {
      seed(items, [galleryKey(join(spelled, 'acta.docx'), win)])
      expect(gallery([spelled]).list().items).toEqual([])
      expect(saved()).toMatchObject({ items: [], dismissed: [galleryKey(file, win)] })
    }
  })

  it('la ficha duplicada por la versión intermedia se junta sin perder el título, en cualquier orden', () => {
    const spelled = otherSpelling(chat)
    if (!spelled) return
    const file = put(join(chat, 'acta.docx'))
    const old = doc(join(spelled, 'acta.docx'), { title: 'Acta del día', session: 's1' })
    for (const items of [
      [old, doc(file, { createdAt: 900 })],
      [doc(file, { createdAt: 900 }), old]
    ]) {
      seed(items)
      expect(index().entries()).toEqual([{ ...old, path: file }])
    }
  })
})

describe('perfil anterior con nombres cortos 8.3 (simulados)', () => {
  it('la ficha pasa al nombre largo: la galería y el visor ven el mismo .docx y se conserva el permiso exacto', () => {
    const file = put(join(chat, 'acta larga.docx'))
    const short = join(chat, 'ACTALA~7.DOC')
    linkSync(file, short)
    h.long.set(short, file)
    seed([doc(short, { root: short, title: 'Acta' })])
    const g = gallery()
    const [item] = g.list().items
    expect(item).toMatchObject({ path: file, name: 'Acta', canView: true })
    expect(g.extraRoots()).toEqual([file])
    expect(assertNativeViewable(g.extraRoots(), item.path)).toBe(file)
  })

  it('un descarte que no se pudo traducir al cargar se reconoce en el recorrido y queda corregido', () => {
    const file = put(join(chat, 'acta.docx'))
    const short = aliasDir(chat, join(dir, 'CHATCO~7'), 'acta.docx')
    // Clave de Windows en minúsculas: en este sistema no lleva de vuelta al archivo.
    seed([], [galleryKey(short, true)])
    expect(gallery([dirname(short)], undefined, true).list().items).toEqual([])
    expect(saved().dismissed).toEqual([galleryKey(file, true)])
  })

  it('dos fichas del mismo archivo: manda la que tiene título y no se pierde el permiso de la otra', () => {
    const file = put(join(chat, 'acta.docx'))
    const short = aliasDir(chat, join(dir, 'CHATCO~7'), 'acta.docx')
    seed([doc(short, { root: short, createdAt: 5 }), doc(file, { title: 'Acta', createdAt: 9 })])
    expect(index().entries()).toEqual([doc(file, { title: 'Acta', createdAt: 9, root: file })])
    seed([doc(short, { title: 'Primera' }), doc(file, { title: 'Segunda' })])
    expect(index().entries()).toEqual([doc(file, { title: 'Primera' })])
  })

  it('registrar un archivo conocido con otra grafía no lo duplica y completa el título', () => {
    const file = put(join(chat, 'acta.docx'))
    const short = aliasDir(chat, join(dir, 'CHATCO~7'), 'acta.docx')
    const g = gallery([], [chat])
    expect(g.record('chat', file)).toBe(true)
    expect(g.record('chat', short, { title: 'Acta' })).toBe(true)
    expect(g.list().items).toEqual([expect.objectContaining({ path: file, name: 'Acta' })])
  })
})

describe('lo que no se puede comprobar se conserva', () => {
  it('un perfil al día no cambia ni se reescribe, aunque falten archivos', () => {
    const file = put(join(chat, 'acta.docx'))
    seed(
      [doc(file, { title: 'Acta' }), doc(join(chat, 'borrado.docx')), doc(join(dir, 'sin-montar', 'x.docx'))],
      [galleryKey(join(chat, 'quitado.docx'), process.platform === 'win32')]
    )
    const before = readFileSync(indexFile, 'utf8')
    utimesSync(indexFile, 1, 1)
    expect(gallery([chat]).list().items).toHaveLength(3)
    expect(readFileSync(indexFile, 'utf8')).toBe(before)
    expect(statSync(indexFile).mtimeMs).toBe(1000)
  })

  it('un disco sin montar: un solo intento para todo lo que cuelga de él, y se corrige cuando vuelve', () => {
    const long = join(dir, 'Disco externo')
    const short = join(dir, 'DISCOE~7')
    const names = Array.from({ length: 40 }, (_, i) => `acta ${i}.docx`)
    seed(names.map((name) => doc(join(short, 'actas', name), { title: name })))
    const idx = index()
    expect(idx.entries().map((e) => e.path)).toEqual(names.map((name) => join(short, 'actas', name)))
    expect(h.native.filter((p) => p.startsWith(short))).toEqual([short])

    for (const name of names) put(join(long, 'actas', name))
    for (const name of names) put(join(short, 'actas', name))
    h.long.set(short, long)
    h.long.set(join(short, 'actas'), join(long, 'actas'))
    for (const name of names) h.long.set(join(short, 'actas', name), join(long, 'actas', name))
    idx.refresh()
    expect(idx.entries().map((e) => e.path)).toEqual(names.map((name) => join(long, 'actas', name)))
    h.native.length = 0
    idx.refresh()
    expect(h.native).toEqual([]) // todo comprobado: no se vuelve a mirar
  })

  it('un archivo borrado sigue en la lista, con la carpeta en su forma del disco', () => {
    const spelled = otherSpelling(chat)
    if (!spelled) return
    seed([doc(join(spelled, 'borrado.docx'), { title: 'Borrado' })])
    expect(gallery([spelled]).list().items).toEqual([
      expect.objectContaining({ path: join(chat, 'borrado.docx'), name: 'Borrado', missing: true })
    ])
  })

  it.skipIf(!posixOnly)('una ruta que ahora pasa por un enlace no se sigue: el permiso exacto no se muda de archivo', () => {
    const file = put(join(chat, 'acta.docx'))
    const other = put(join(dir, 'otra', 'ajeno.docx'))
    seed([doc(file, { root: file })])
    rmSync(file)
    symlinkSync(other, file)
    expect(index().entries()).toEqual([doc(file, { root: file })])
    // También si el enlace está en una carpeta intermedia.
    const moved = join(dir, 'mudada')
    renameSync(chat, moved)
    symlinkSync(moved, chat)
    expect(
      index()
        .entries()
        .map((e) => e.path)
    ).toEqual([file])
  })

  it.skipIf(!posixOnly)('quitar un archivo al que se llega por un enlace también se respeta', () => {
    const real = put(join(chat, 'sub', 'acta.docx'))
    symlinkSync(real, join(chat, 'enlace.docx'))
    const g = gallery([chat])
    const [item] = g.list().items
    expect(basename(item.path)).toBe('acta.docx')
    g.remove(item.path)
    expect(g.list().items).toEqual([])
    expect(existsSync(real)).toBe(true)
  })
})

describe('dos grafías que solo difieren en mayúsculas, con claves de Windows', () => {
  /** La otra caja: en un disco que la distingue se simula con un enlace duro y la tabla de la resolución nativa. */
  function otherCase(): { file: string; old: string } {
    const file = put(join(chat, 'acta.docx'))
    const oldDir = join(dir, 'CHAT CON DOCUMENTOS')
    const old = join(oldDir, 'acta.docx')
    if (!existsSync(old)) {
      mkdirSync(oldDir)
      linkSync(file, old)
    }
    h.long.set(oldDir, chat)
    h.long.set(old, file)
    return { file, old }
  }

  it.each(['una', 'primera', 'última'])('conserva título y sesión con la ficha titulada %s', (order) => {
    const { file, old } = otherCase()
    const titled = doc(old, { title: 'Acta del día', session: 'original' })
    const found = doc(file, { createdAt: 900 })
    seed(order === 'una' ? [titled] : order === 'primera' ? [titled, found] : [found, titled])
    const expected = [{ ...titled, path: file }]
    expect(index(true).entries()).toEqual(expected)
    expect(saved().items).toEqual(expected)
    utimesSync(indexFile, new Date(0), new Date(0))
    expect(index(true).entries()).toEqual(expected)
    expect(statSync(indexFile).mtimeMs).toBe(0)
  })
  it('lo que la persona quitó sigue fuera, y un descarte no hace reescribir el índice en cada carga', () => {
    const { file, old } = otherCase()
    seed([doc(old, { title: 'Acta del día' }), doc(file)], [galleryKey(file, true)])
    const first = index(true)
    expect(first.entries()).toEqual([])
    expect(first.isDismissed(file)).toBe(true)
    utimesSync(indexFile, new Date(0), new Date(0))
    expect(index(true).entries()).toEqual([])
    expect(statSync(indexFile).mtimeMs).toBe(0)
  })
})
