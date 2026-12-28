import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({ app: { getPath: () => h.userData }, nativeImage: {} }))

import { configureGalleryOverdrive, galleryRecordOverdrive, getGallery } from './gallery-runtime'

const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'gallery-runtime-')))
afterAll(() => rmSync(base, { recursive: true, force: true }))

it('un entregable quitado de la galería no vuelve cuando la app consulta otra vez los de la tarea', () => {
  h.userData = join(base, 'perfil')
  const tarea = join(base, 'tarea')
  mkdirSync(tarea)
  const files = ['informe.pdf', 'promo.mp4'].map((name) => {
    const path = join(tarea, name)
    writeFileSync(path, 'x')
    return { path, mtime: 100 }
  })
  configureGalleryOverdrive((root) => root === tarea)
  const nombres = (): string[] =>
    getGallery()
      .list()
      .items.map((i) => i.name)
      .sort()

  galleryRecordOverdrive(tarea, files)
  expect(nombres()).toEqual(['informe.pdf', 'promo.mp4'])
  getGallery().remove(files[0].path)
  galleryRecordOverdrive(tarea, files)
  expect(nombres()).toEqual(['promo.mp4'])
})
