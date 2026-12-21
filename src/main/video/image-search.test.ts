import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile, mkdir, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { VideoImagesService } from './image-search'
import { searchWebImages } from './image-search-providers'
import { ImageSearchStore } from './image-search-store'
import { FreeImageRegistry } from '../documents/free-image-registry'
import type { FreeImageSearch } from '../documents/free-images'
import type { downloadVideoMedia } from './web-media'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})
const temp = async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'lzx-video-search-test-')))
  dirs.push(dir)
  return dir
}
function jpg() {
  const b = Buffer.alloc(30)
  b.set([255, 216, 255, 192])
  b.writeUInt16BE(17, 4)
  b[6] = 8
  b.writeUInt16BE(800, 7)
  b.writeUInt16BE(1200, 9)
  return b
}
const photo = {
  title: 'Fortnite Battle Royale',
  source: 'https://www.epicgames.com/fortnite',
  url: 'https://cdn.example.com/fortnite.jpg',
  thumb: 'https://cdn.example.com/thumb.jpg',
  width: 1200,
  height: 800
}
const input: FreeImageSearch = {
  uso: 'video',
  queries: ['Fortnite Battle Royale', 'Fortnite juego'],
  requirements: { subject: 'Fortnite', usage: 'Promo', realPhoto: false }
}
const evaluation = { mode: 'visual' as const, observed: 'Se ve el juego.', meets: ['Fortnite'], doubts: '' }
const processor = { normalize: vi.fn(async () => jpg()), sheet: vi.fn(async () => Buffer.from('hoja numerada')) }
const download: typeof downloadVideoMedia = vi.fn(async (origin, kind) => ({
  bytes: jpg(),
  ext: 'jpg',
  provenance: { origen: origin, urlFinal: origin, tipo: kind, sha256: createHash('sha256').update(jpg()).digest('hex') }
}))
function service(extra = {}) {
  return new VideoImagesService({
    config: () => ({ provider: 'serper', keys: { serper: 'test-placeholder' } }),
    processor,
    search: vi.fn(async () => [photo]),
    download,
    ...extra
  })
}

const fotoWeb = (id: number, title: string) => ({
  ...photo,
  title,
  url: `https://cdn.example.org/foto-${id}.jpg`,
  thumb: `https://cdn.example.org/mini-${id}.jpg`
})

it('reserva espacio para el referente específico y no descarga miniaturas genéricas innecesarias', async () => {
  const search = vi
    .fn<typeof searchWebImages>()
    .mockResolvedValueOnce(Array.from({ length: 10 }, (_, i) => fotoWeb(i, 'Puerto de otra ciudad')))
    .mockResolvedValueOnce(Array.from({ length: 6 }, (_, i) => fotoWeb(20 + i, `Valparaiso puerto ${i}`)))
  const media = vi.fn<typeof downloadVideoMedia>(download)
  const result = await service({ search, download: media }).search({
    uso: 'video',
    queries: ['puertos del Pacífico', 'puerto Valparaíso', 'otro puerto'],
    requirements: { subject: 'Puerto de Valparaíso', usage: 'Video' }
  })
  expect(search).toHaveBeenCalledTimes(2)
  expect(result.candidates.map((p) => p.title)).toEqual(Array.from({ length: 6 }, (_, i) => `Valparaiso puerto ${i}`))
  expect(media.mock.calls.map(([url]) => url)).toEqual(Array.from({ length: 6 }, (_, i) => fotoWeb(20 + i, '').thumb))
})

it('reutiliza una consulta suficiente en la segunda ronda sin repetir fotos ni gastar otra llamada', async () => {
  const search = vi.fn<typeof searchWebImages>(async () => Array.from({ length: 12 }, (_, i) => fotoWeb(i, `Fortnite ${i}`)))
  const media = vi.fn<typeof downloadVideoMedia>(download)
  const s = service({ search, download: media })
  const first = await s.search(input)
  const second = await s.search({ queries: input.queries, searchId: first.searchId })
  expect(search).toHaveBeenCalledTimes(1)
  expect(first.candidates).toHaveLength(6)
  expect(second.candidates.map((p) => p.title)).toEqual(Array.from({ length: 6 }, (_, i) => `Fortnite ${i + 6}`))
  expect(new Set(media.mock.calls.map(([url]) => url)).size).toBe(12)
  expect(media).toHaveBeenCalledTimes(12)
})

it('en consultas nuevas descarta URLs ya ofrecidas y conserva la variedad si los títulos no identifican al sujeto', async () => {
  const search = vi
    .fn<typeof searchWebImages>()
    .mockResolvedValueOnce(Array.from({ length: 6 }, (_, i) => fotoWeb(i, `Fortnite ${i}`)))
    .mockResolvedValueOnce([fotoWeb(1, 'Repetida'), ...Array.from({ length: 7 }, (_, i) => fotoWeb(i + 10, `A${i}`))])
    .mockResolvedValueOnce([fotoWeb(2, 'Repetida'), ...Array.from({ length: 7 }, (_, i) => fotoWeb(i + 20, `B${i}`))])
  const s = service({ search })
  const first = await s.search(input)
  const second = await s.search({ queries: ['otra opción', 'segunda opción'], searchId: first.searchId })
  expect(second.candidates.map((p) => p.title)).toEqual(['A0', 'B0', 'A1', 'B1', 'A2', 'B2'])
  expect(search).toHaveBeenCalledTimes(3)
})

it('buscador general: tema de juego, hoja, revisión, persistencia y exclusión de documentos', async () => {
  const s = service(),
    found = await s.search(input),
    id = found.candidates[0]!.id
  expect(found.sheet).toEqual(Buffer.from('hoja numerada'))
  expect(found.candidates[0]).toMatchObject({ title: 'Fortnite Battle Royale', uso: 'video', license: 'Sin dato' })
  await expect(s.use(id, evaluation)).rejects.toThrow('Primero')
  expect(await s.view([id])).toHaveLength(1)
  const asset = await s.use(id, evaluation)
  expect(asset.provenance).toMatchObject({ uso: 'video', provider: 'Serper', status: 'licencia-registrada' })
  const dir = await temp(),
    root = join(dir, 'project'),
    registry = new FreeImageRegistry(join(dir, 'private'))
  await mkdir(root)
  await registry.remember(root, id, 'img/free-01234567890123456789.jpg', asset)
  expect((await registry.findId(root, id, 'video'))?.asset.bytes).toEqual(jpg())
  expect(await registry.findId(root, id)).toBeNull()
  expect(await registry.get(root, asset.provenance.sha256)).toBeNull()
})
it('rechaza usar si cambió la foto después de verla', async () => {
  let sha = 'a'
  const s = service({
    download: async (origin: string, kind: 'photo' | 'audio') => ({
      bytes: jpg(),
      ext: 'jpg',
      provenance: { origen: origin, urlFinal: origin, tipo: kind, sha256: sha }
    })
  })
  const found = await s.search(input),
    id = found.candidates[0]!.id
  await s.view([id])
  sha = 'b'
  await expect(s.use(id, evaluation)).rejects.toThrow('Cambió')
})
it('una ampliación mixta fallida no autoriza fotos de catálogo sin entregar sus píxeles', async () => {
  let fail = false
  const fallback = { search: vi.fn(), view: vi.fn(), use: vi.fn() }
  const s = service({
    fallback,
    download: async (...args: Parameters<typeof downloadVideoMedia>) => {
      if (fail) throw Error('falló original')
      return download(...args)
    }
  })
  const id = (await s.search(input)).candidates[0]!.id
  fail = true
  await expect(s.view(['catalogo-id', id])).rejects.toThrow('falló original')
  expect(fallback.view).not.toHaveBeenCalled()
  await expect(s.use(id, evaluation)).rejects.toThrow('Primero')
})
it('sin clave avisa y usa catálogos; documentos nunca consultan el proveedor general', async () => {
  const fallback = {
      search: vi.fn(async () => ({ searchId: 'fallback', round: 1, candidates: [], mimeType: 'image/png' as const })),
      view: vi.fn(),
      use: vi.fn()
    },
    search = vi.fn()
  const s = service({ config: () => ({ provider: 'serper', keys: {} }), fallback, search })
  expect((await s.search(input)).notice).toContain('Sin clave')
  await s.search({ ...input, uso: 'documento' })
  expect(fallback.search).toHaveBeenCalledTimes(2)
  expect(search).not.toHaveBeenCalled()
})
it('limita rondas, rechaza ids ajenos y conserva uso video', async () => {
  const s = service(),
    first = await s.search(input)
  await expect(s.search({ ...input, uso: 'documento', searchId: first.searchId })).rejects.toThrow('uso')
  await expect(s.search({ ...input, searchId: 'web-falso' })).rejects.toThrow('searchId')
  expect((await s.search({ queries: input.queries, searchId: first.searchId })).candidates).toEqual([])
  await expect(s.search({ ...input, searchId: first.searchId })).rejects.toThrow('límite')
})
it.each(['serper', 'brave'] as const)('%s usa su API, clave solo hacia ese destino y parámetros del proveedor', async (provider) => {
  const fetcher = vi.fn(async (url, init) => {
    const u = new URL(String(url))
    expect(init.redirect).toBe('error')
    expect(u.href).not.toContain('test-placeholder')
    if (provider === 'serper') {
      expect(u.href).toBe('https://google.serper.dev/images')
      expect(init.headers['X-API-KEY']).toBe('test-placeholder')
      expect(JSON.parse(init.body).q).toBe('Fortnite')
    } else {
      expect(u.hostname).toBe('api.search.brave.com')
      expect(u.searchParams.get('q')).toBe('Fortnite')
      expect(init.headers['X-Subscription-Token']).toBe('test-placeholder')
    }
    return Response.json(
      provider === 'serper'
        ? {
            images: [
              { title: photo.title, link: photo.source, imageUrl: photo.url, thumbnailUrl: photo.thumb, imageWidth: 1200, imageHeight: 800 }
            ]
          }
        : {
            results: [
              {
                title: photo.title,
                url: photo.source,
                properties: { url: photo.url, width: 1200, height: 800 },
                thumbnail: { src: photo.thumb }
              }
            ]
          }
    )
  }) as unknown as typeof fetch
  expect(await searchWebImages(provider, 'test-placeholder', 'Fortnite', new AbortController().signal, fetcher)).toEqual([photo])
})
it('claves cifradas, estado sin secretos, cambio de proveedor y borrado', async () => {
  const dir = await temp()
  const safe = {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(Buffer.from(s).map((n) => n ^ 0xaa)),
    decryptString: (b: Buffer) => Buffer.from(b.map((n) => n ^ 0xaa)).toString()
  }
  const store = new ImageSearchStore(dir, safe)
  store.save('serper', 'test-placeholder')
  expect((await readFile(join(dir, 'video-image-search.bin'))).includes(Buffer.from('test-placeholder'))).toBe(false)
  expect(JSON.stringify(store.status())).not.toContain('test-placeholder')
  store.save('brave', 'other-placeholder')
  store.save('serper')
  expect(store.read().keys).toEqual({ serper: 'test-placeholder', brave: 'other-placeholder' })
  store.save('serper', '')
  expect(store.status().configured).toEqual({ serper: false, brave: true })
  const unavailable = new ImageSearchStore(dir, { ...safe, isEncryptionAvailable: () => false })
  await writeFile(join(dir, 'video-image-search.bin'), 'unchanged')
  expect(() => unavailable.save('serper', 'x')).toThrow('seguro')
  expect(await readFile(join(dir, 'video-image-search.bin'), 'utf8')).toBe('unchanged')
})

it('prefiere búsquedas sin personas en primer plano para sujetos que no son personas', async () => {
  const search = vi.fn<typeof searchWebImages>(async () => [photo])
  await service({ search }).search({ uso: 'video', queries: ['coffee', 'cappuccino'], requirements: { subject: 'café', usage: 'promo' } })
  expect(search.mock.calls[0][2]).toBe('coffee -people -portrait')
  search.mockClear()
  await service({ search }).search({
    uso: 'video',
    queries: ['portrait', 'retrato'],
    requirements: { subject: 'retratos de personas', usage: 'promo' }
  })
  expect(search.mock.calls[0][2]).toBe('portrait')
})

it('solo para video se admite la selección por título, nunca antes de la ampliación', async () => {
  const s = service({ search: vi.fn(async () => [{ ...photo, title: 'Lago de los Cisnes al amanecer' }]) })
  const evaluation = {
    mode: 'metadata' as const,
    observed: 'Título del catálogo',
    meets: ['Lago de los Cisnes'],
    doubts: 'Sin inspección visual.'
  }
  for (const [subject, excluded, ok] of [
    ['Lago de los cisnes', [], true],
    ['Lago de los cisnes', ['amanecer'], false],
    ['Lago Verde', [], false],
    ['lag', [], false]
  ] as [string, string[], boolean][]) {
    const found = await s.search({ uso: 'video', queries: ['lago', 'lake'], requirements: { subject, usage: 'Paisaje', excluded } })
    const id = found.candidates[0]?.id
    if (!id) {
      expect(ok).toBe(false)
      continue
    }
    await expect(s.use(id, evaluation)).rejects.toThrow('Primero')
    await s.view([id])
    if (ok) expect((await s.use(id, evaluation)).provenance.evaluationStatus).toBe('solo-metadatos')
    else await expect(s.use(id, evaluation)).rejects.toThrow('título')
  }
  const { normalizeImageEvaluation } = await import('../documents/free-images')
  expect(() => normalizeImageEvaluation(evaluation, 'documento')).toThrow('evaluation.mode')
})
