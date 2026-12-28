import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { realpathSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { enlaceDeArchivo } from '../../test/platform'
import { otherSpelling } from '../../test/spelling'
import { prepareArtifactPhotos, type ArtifactPhotoResolvers } from './artifact-photos'
let dir: string, root: string, path: string
const resolvers: ArtifactPhotoResolvers = { standalone: vi.fn(async (s) => s), chat: vi.fn(async (s) => s), file: vi.fn(async (s) => s) }
beforeEach(async () => {
  vi.clearAllMocks()
  dir = await mkdtemp(join(tmpdir(), 'artifact-context-'))
  root = join(dir, 'project')
  await mkdir(root)
  root = await realpath(root)
  path = join(root, 'deck.html')
  await writeFile(path, 'html')
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})
describe('contexto autorizado para fotos HTML', () => {
  it('lleva la conversación exacta al resolvedor, sin buscar otras', async () => {
    await prepareArtifactPhotos('imagen:a', { kind: 'chat', sessionId: 'ses_one' }, [], resolvers)
    expect(resolvers.chat).toHaveBeenCalledWith('imagen:a', 'ses_one')
    expect(resolvers.file).not.toHaveBeenCalled()
  })
  it('rechaza identificadores usados como rutas', async () => {
    await expect(prepareArtifactPhotos('', { kind: 'chat', sessionId: '../other' }, [], resolvers)).rejects.toThrow('inválida')
  })
  it('resuelve solo dentro de la carpeta autorizada que contiene el HTML', async () => {
    await prepareArtifactPhotos('html', { kind: 'file', path, root }, [root], resolvers)
    expect(resolvers.file).toHaveBeenCalledWith('html', { root, agentRoots: [root], baseDir: '' })
  })
  it('reconoce el HTML y su carpeta aunque la ruta esté escrita de otra forma', async () => {
    const other = otherSpelling(root) ?? root
    await prepareArtifactPhotos('html', { kind: 'file', path: join(other, 'deck.html'), root: other }, [other], resolvers)
    const real = realpathSync.native(root)
    expect(resolvers.file).toHaveBeenCalledWith('html', { root: real, agentRoots: [real], baseDir: '' })
  })
  it('ancla las rutas relativas al directorio del HTML sin cambiar el ámbito del registro', async () => {
    await mkdir(join(root, 'decks'))
    const nested = join(root, 'decks', 'cafe.html')
    await writeFile(nested, 'html')
    await prepareArtifactPhotos('html', { kind: 'file', path: nested, root }, [root], resolvers)
    expect(resolvers.file).toHaveBeenCalledWith('html', { root, agentRoots: [root], baseDir: 'decks' })
  })
  it('ignora el borrador cacheado en todas las acciones y lee las rutas corregidas como Ver', async () => {
    const initial = '<section class="slide"><img src="img/free-placeholder.jpg"></section>'
    const corrected = '<section class="slide"><img src="img/free-preparada.jpg"></section>'
    await writeFile(path, corrected)
    await prepareArtifactPhotos(initial, { kind: 'file', path, root }, [root], resolvers)
    expect(resolvers.file).toHaveBeenCalledWith(corrected, { root, agentRoots: [root], baseDir: '' })
  })
  it('no transforma permiso sobre un archivo exacto en permiso de carpeta', async () => {
    await prepareArtifactPhotos('html', { kind: 'file', path }, [path], resolvers)
    expect(resolvers.standalone).toHaveBeenCalledWith('html')
    expect(resolvers.file).not.toHaveBeenCalled()
  })
  it('rechaza carpeta de fotos ajena, aun con HTML autorizado', async () => {
    await expect(prepareArtifactPhotos('html', { kind: 'file', path, root: dir }, [root], resolvers)).rejects.toThrow('fuera del ámbito')
    expect(resolvers.file).not.toHaveBeenCalled()
  })
  it('no entrega a los resolvedores el HTML externo accesible desde una carpeta enlazada', async () => {
    const outside = join(dir, 'fuera')
    await mkdir(outside)
    await writeFile(join(outside, 'deck.html'), '<main>externo</main>')
    await symlink(outside, join(root, 'alias'), 'junction')
    const linked = join(root, 'alias', 'deck.html')
    expect(await readFile(linked, 'utf8')).toBe('<main>externo</main>')
    await expect(prepareArtifactPhotos('html', { kind: 'file', path: linked }, [root], resolvers)).rejects.toThrow('fuera')
    expect(resolvers.file).not.toHaveBeenCalled()
    expect(resolvers.standalone).not.toHaveBeenCalled()
    expect(resolvers.chat).not.toHaveBeenCalled()
  })
  it('revalida enlaces al abrir, sin autorizar el destino por el nombre del enlace', async ({ skip }) => {
    const outside = join(dir, 'outside.html')
    await writeFile(outside, 'x')
    const link = join(root, 'linked.html')
    enlaceDeArchivo(() => symlinkSync(outside, link, 'file'), skip)
    expect(await readFile(link, 'utf8')).toBe('x')
    await expect(prepareArtifactPhotos('html', { kind: 'file', path: link }, [root], resolvers)).rejects.toThrow('fuera')
    expect(resolvers.file).not.toHaveBeenCalled()
    expect(resolvers.standalone).not.toHaveBeenCalled()
    expect(resolvers.chat).not.toHaveBeenCalled()
  })
})
