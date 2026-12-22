import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { otherSpelling } from '../../test/spelling'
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

it('los avisos se recuperan aunque la ruta del MP4 venga escrita de otra forma; dos rutas distintas siguen separadas', async () => {
  const mp4 = join(dir, 'Entrega.mp4')
  await writeFile(mp4, 'x')
  await saveVideoWarnings(mp4, ['Texto fuera de su caja'])
  const other = otherSpelling(mp4) // otra caja o nombre 8.3; `null` si el disco distingue mayúsculas y no hay otra forma
  if (other) expect(await readVideoWarnings(other)).toEqual(['Texto fuera de su caja'])
  const distinct = join(dir, 'ENTREGA-2.mp4')
  await writeFile(distinct, 'x')
  expect(await readVideoWarnings(distinct)).toEqual([])
  // Sin archivo no hay forma del disco que consultar: se compara el texto tal cual.
  await saveVideoWarnings(join(dir, 'no-existe.mp4'), ['A'])
  expect(await readVideoWarnings(join(dir, 'no-existe.mp4'))).toEqual(['A'])
  if (!other) expect(await readVideoWarnings(join(dir, 'No-Existe.mp4'))).toEqual([])
})
