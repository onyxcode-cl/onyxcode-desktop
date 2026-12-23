import { createHash } from 'node:crypto'
import { appendFile, mkdtemp, open, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { otherSpelling } from '../../test/spelling'
import { safeWriteOps } from '../tasks/safe-write'
import { configureVideoReviews, readVideoHistory, readVideoWarnings, saveVideoHistory, saveVideoWarnings } from './review-store'

let dir: string
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'lazunox-review-'))
  configureVideoReviews(dir)
})
afterAll(() => rm(dir, { recursive: true, force: true }))

it('guarda y recupera el historial de intentos; descarta entradas malformadas', async () => {
  const attempt = { n: 1, composition: 'a/index.html', digest: 'h', score: 5, total: 1, keys: ['pulido::x'] }
  await saveVideoHistory('pedido-1', { attempts: [attempt, { n: 'mal' }] })
  expect(await readVideoHistory('pedido-1')).toEqual({ attempts: [attempt] })
  expect(await readVideoHistory('otro')).toBeUndefined()
})

it('un historial que no cabe se recorta antes de guardar y nunca deja la versión anterior en disco', async () => {
  const keys = Array.from({ length: 24 }, (_, i) => `datos:dato:${'x'.repeat(150)}${i}`)
  const attempts = Array.from({ length: 8 }, (_, i) => ({
    n: i + 1,
    composition: `c${i}/index.html`,
    digest: `d${i}`,
    score: 60,
    total: 24,
    keys
  }))
  expect(Buffer.byteLength(JSON.stringify({ attempts }))).toBeGreaterThan(16384)
  await saveVideoHistory('pedido-grande', { attempts: attempts.slice(0, 1) })
  await saveVideoHistory('pedido-grande', { attempts })
  const stored = await readVideoHistory('pedido-grande')
  expect(stored?.attempts).toHaveLength(8)
  expect((stored?.attempts.at(-1) as { n: number; keys: string[] }).n).toBe(8)
  // Se conservan primero las claves más graves (las primeras de la lista).
  expect((stored?.attempts[0] as { keys: string[] }).keys[0]).toBe(
    keys[0]!.slice(0, (stored?.attempts[0] as { keys: string[] }).keys[0]!.length)
  )
})

it('si ni recortado cabe, borra el archivo anterior en vez de dejarlo desactualizado', async () => {
  const { compactHistory } = await import('./review-store')
  expect(compactHistory({ attempts: [{ n: 1, composition: 'y'.repeat(20000), digest: 'd', score: 1, total: 1, keys: [] }] })).toBeNull()
  await saveVideoHistory('pedido-enorme', { attempts: [{ n: 1, composition: 'a/index.html', digest: 'd', score: 1, total: 0, keys: [] }] })
  expect(await readVideoHistory('pedido-enorme')).toBeDefined()
  await saveVideoHistory('pedido-enorme', {
    attempts: [{ n: 2, composition: 'y'.repeat(20000), digest: 'd', score: 1, total: 1, keys: [] }]
  })
  expect(await readVideoHistory('pedido-enorme')).toBeUndefined()
})

/** Publica como la app: escribe el MP4 y registra su revisión con la huella de lo escrito. */
async function publicar(path: string, contenido: string, avisos: string[]): Promise<void> {
  await writeFile(path, contenido)
  await saveVideoWarnings(path, avisos, {
    sha: createHash('sha256').update(contenido).digest('hex'),
    bytes: Buffer.byteLength(contenido)
  })
}

it('los avisos se recuperan aunque la ruta del MP4 venga escrita de otra forma; dos rutas distintas siguen separadas', async () => {
  const mp4 = join(dir, 'Entrega.mp4')
  await publicar(mp4, 'x', ['Texto fuera de su caja'])
  const other = otherSpelling(mp4) // otra caja o nombre 8.3; `null` si el disco distingue mayúsculas y no hay otra forma
  if (other) expect(await readVideoWarnings(other)).toEqual(['Texto fuera de su caja'])
  const distinct = join(dir, 'ENTREGA-2.mp4')
  await writeFile(distinct, 'x')
  expect(await readVideoWarnings(distinct)).toBeUndefined()
})

describe('la revisión pertenece a una versión del archivo, no a la ruta', () => {
  it.each([
    ['con otro tamaño', 'contenido nuevo más largo'],
    ['con el mismo tamaño', 'B'.repeat(8)]
  ])('reemplazar el archivo %s deja la revisión sin conocer', async (_, nuevo) => {
    const mp4 = join(dir, 'reemplazo.mp4')
    await publicar(mp4, 'A'.repeat(8), [])
    expect(await readVideoWarnings(mp4)).toEqual([])
    await writeFile(mp4, nuevo)
    expect(await readVideoWarnings(mp4)).toBeUndefined()
    // Volver al contenido revisado recupera su revisión.
    await writeFile(mp4, 'A'.repeat(8))
    expect(await readVideoWarnings(mp4)).toEqual([])
  })

  it('mismo tamaño y misma hora: tampoco hereda, ni sobrescrito ni sustituido por otro archivo', async () => {
    const mp4 = join(dir, 'misma-hora.mp4')
    await publicar(mp4, 'A'.repeat(8), [])
    const hora = new Date(1_700_000_000_000)
    await utimes(mp4, hora, hora)
    expect(await readVideoWarnings(mp4)).toEqual([])
    await writeFile(mp4, 'B'.repeat(8))
    await utimes(mp4, hora, hora)
    expect(await readVideoWarnings(mp4)).toBeUndefined()
    await writeFile(join(dir, 'otro.tmp'), 'C'.repeat(8))
    await utimes(join(dir, 'otro.tmp'), hora, hora)
    await rename(join(dir, 'otro.tmp'), mp4)
    expect((await stat(mp4)).mtimeMs).toBe(hora.getTime())
    expect(await readVideoWarnings(mp4)).toBeUndefined()
  })

  it.each([
    ['distinto', 'B'.repeat(8)],
    ['idéntico', 'A'.repeat(8)]
  ])('si falla el registro de la revisión nueva, un contenido %s no hereda «sin avisos»', async (_, nuevo) => {
    const mp4 = join(dir, 'registro-falla.mp4')
    await publicar(mp4, 'A'.repeat(8), [])
    const spy = vi.spyOn(safeWriteOps, 'rename').mockImplementation(() => {
      throw Object.assign(new Error('disco lleno'), { code: 'ENOSPC' })
    })
    try {
      await expect(publicar(mp4, nuevo, ['Texto fuera de su caja'])).rejects.toThrow('disco lleno')
    } finally {
      spy.mockRestore()
    }
    expect(await readVideoWarnings(mp4)).toBeUndefined()
  })

  it('un registro antiguo, sin versión, queda por revisar y no se borra', async () => {
    const mp4 = join(dir, 'antiguo.mp4')
    const antes = new Set(await readdir(dir))
    await publicar(mp4, 'x', [])
    const registro = join(
      dir,
      (await readdir(dir)).find((f) => !antes.has(f) && f.endsWith('.json'))!
    )
    for (const viejo of ['[]', '["Sin pista de audio"]']) {
      await writeFile(registro, viejo)
      expect(await readVideoWarnings(mp4)).toBeUndefined()
      expect(await readFile(registro, 'utf8')).toBe(viejo)
    }
  })

  it('consultar muchas veces lee el video una sola vez por versión', async () => {
    const mp4 = join(dir, 'una-lectura.mp4')
    await publicar(mp4, 'A'.repeat(8), ['Sin pista de audio'])
    const handle = await open(mp4, 'r')
    const spy = vi.spyOn(Object.getPrototypeOf(handle) as { createReadStream: () => unknown }, 'createReadStream')
    await handle.close()
    try {
      await Promise.all(Array.from({ length: 5 }, () => readVideoWarnings(mp4)))
      for (let i = 0; i < 5; i++) expect(await readVideoWarnings(mp4)).toEqual(['Sin pista de audio'])
      expect(spy).toHaveBeenCalledTimes(1)
      await appendFile(mp4, 'más')
      expect(await readVideoWarnings(mp4)).toBeUndefined()
      expect(spy).toHaveBeenCalledTimes(1) // otro tamaño: ni siquiera hace falta leerlo
    } finally {
      spy.mockRestore()
    }
  })
})
