import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_COMPOSITION_FILES, MAX_WALK_ENTRIES, appEntry, copyComposition } from './composition'

let dir: string, project: string
const signal = new AbortController().signal
const copy = async (n: number) => {
  const dest = join(dir, 'copia-' + n)
  await mkdir(dest)
  return { dest, ...(await copyComposition(project, 'index.html', dest, signal)) }
}
const review = async (from: number, to: number): Promise<void> => {
  for (let i = from; i < to; i++) {
    const frames = join(project, '.lazunox/trabajo/video', i.toString(16).padStart(16, '0'))
    await mkdir(frames, { recursive: true })
    await writeFile(join(frames, 'cuadro-1.png'), 'x')
  }
}
const fill = (n: number): Promise<unknown> => Promise.all(Array.from({ length: n }, (_, i) => writeFile(join(project, `${i}.css`), '')))
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'lzx-composicion-')))
  project = join(dir, 'proyecto')
  await mkdir(project)
  await writeFile(join(project, 'index.html'), '<html></html>')
})
afterEach(() => rm(dir, { recursive: true, force: true }))

// Cientos de archivos reales: en un disco ocupado (o en Windows) tardan más que una prueba corriente.
describe('presupuesto de archivos de la composición', { timeout: 60_000 }, () => {
  it('las revisiones que guarda la app no gastan el límite de la persona ni cambian la huella', async () => {
    await fill(MAX_COMPOSITION_FILES - 1)
    const clean = await copy(1)
    await review(0, 300)
    const { dest, digest } = await copy(2)
    expect(digest).toBe(clean.digest)
    expect(await readdir(join(dest, '.lazunox/trabajo/video'))).toEqual([])
    expect((await copyComposition(project, 'index.html', undefined, signal)).digest).toBe(digest)
  })
  it('el límite de la persona sigue igual, y lo que ella guarde en esas carpetas también cuenta', async () => {
    await fill(MAX_COMPOSITION_FILES - 1)
    await mkdir(join(project, '.lazunox/trabajo/video'), { recursive: true })
    await writeFile(join(project, '.lazunox/trabajo/video/propio.css'), '')
    await expect(copy(1)).rejects.toThrow('256')
  })
  it('el recorrido conserva un tope propio', async () => {
    await mkdir(join(project, '.lazunox/trabajo/video'), { recursive: true })
    const names = Array.from({ length: MAX_WALK_ENTRIES }, (_, i) =>
      join(project, '.lazunox/trabajo/video', i.toString(16).padStart(16, '0'))
    )
    for (let i = 0; i < names.length; i += 500) await Promise.all(names.slice(i, i + 500).map((p) => mkdir(p)))
    await expect(copy(1)).rejects.toThrow('demasiados elementos')
  })
  it.each(['/', '\\'])('reconoce las carpetas de la app con el separador %s', (sep) => {
    const path = (...parts: string[]): string => parts.join(sep)
    expect(appEntry(path('.lazunox', 'trabajo', 'video', '0123456789abcdef'))).toBe('cuadros')
    for (const own of [['.lazunox'], ['.lazunox', 'trabajo'], ['.lazunox', 'trabajo', 'video']])
      expect(appEntry(path(...own))).toBe('carpeta')
    for (const human of [
      ['.lazunox', 'trabajo', 'video', 'composicion-1'],
      ['.lazunox', 'trabajo', 'promo'],
      ['assets', '.lazunox'],
      ['assets', '0123456789abcdef']
    ])
      expect(appEntry(path(...human))).toBeUndefined()
  })
})
