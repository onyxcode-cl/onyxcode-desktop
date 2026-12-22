import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { seriousWarning } from './content-review'
import { createRenderProcess, type RenderJob, type RenderOutput } from './render-process'
import { missingRequested, trimmedReviewNote } from './requested-data'

// El proceso principal corta al worker que escribe más de 64 KiB: un video con mucho texto perdía la exportación entera.
// Procesos reales y las mismas funciones que usa el worker; solo se simula lo que se leyó en cada instante.
const resources = join(__dirname, '../../../resources/video')
const source = (file: string): string => readFileSync(join(resources, file), 'utf8').replace(/export /g, '')
type Item = { text: string; alpha: number }
type Sample = { time: number; items: Item[]; cut?: true }
type Readable = (limit: number) => { textos: string[]; recortado: boolean }
const { readableText, readableFrames, textSample } = new Function(
  source('inspect-frame.mjs') + ';return {readableText,readableFrames,textSample}'
)() as {
  readableText: (samples: Sample[], limit?: number) => ReturnType<Readable>
  readableFrames: (samples: Sample[]) => string[]
  textSample: (time: number, raw: unknown) => Sample
}
const offline = new Function(source('offline-tools.mjs') + ';return {boundedResponse,seriousWarning,RESPONSE_LIMIT}')() as {
  boundedResponse: (output: Partial<RenderOutput>, readable: Readable, sizes?: { limit?: number; reserve?: number }) => RenderOutput
  seriousWarning: (message: string) => boolean
  RESPONSE_LIMIT: number
}

/** Cinco renglones que cambian cada cuarto de segundo, con lo que más crece al escribirse en JSON. */
const SCENES = `(seconds) => Array.from({ length: seconds * 4 }, (_, i) => ({
  time: i / 4,
  items: Array.from({ length: 5 }, (_, j) => ({ text: ('fila ' + j + ' ' + i + ' "Ñandú" C:\\\\\\\\ año 🎉 ').padEnd(115, 'á'), alpha: 1 }))
}))`
const scenes = new Function('return ' + SCENES)() as (seconds: number) => Sample[]

let dir: string
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'lzx-video-respuesta-'))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const run = (name: string, body: string, seconds: number): Promise<RenderOutput> => {
  const worker = join(dir, name + '.mjs')
  const url = (file: string): string => JSON.stringify(pathToFileURL(join(resources, file)).href)
  writeFileSync(
    worker,
    `import { readableText, readableFrames } from ${url('inspect-frame.mjs')}
import { boundedResponse } from ${url('offline-tools.mjs')}
const samples = (${SCENES})(JSON.parse(process.argv[2]).seconds)
process.stdout.write(JSON.stringify(${body}))`
  )
  const job = { node: process.execPath, paths: {}, work: dir, seconds } as unknown as RenderJob
  return createRenderProcess(worker)(job, AbortSignal.timeout(20_000))
}

describe('la respuesta del worker cabe en el tope del proceso principal', () => {
  it.each([30, 120])('%s s de texto denso llegan enteros por el camino del worker, con el recorte declarado', async (seconds) => {
    const extras = `{ images: [], cobertura: samples.slice(0, 256).map((s) => ({ segundo: s.time + 1 / 3, proporcion: 2 / 3, inferior: 1 / 7, textoInferior: 1 / 9 })) }`
    const out = await run(`worker-${seconds}`, `boundedResponse(${extras}, (limit) => readableText(samples, limit))`, seconds)
    expect(out.recortes).toEqual({ textos: true })
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(64 * 1024)
    expect(out.cobertura).toHaveLength(Math.min(256, seconds * 4))
    // Lo que se conserva abarca todo el clip, no solo su comienzo.
    const last = Math.max(...out.textos!.map((t) => Number(/fila 0 (\d+)/.exec(t)?.[1] ?? 0)))
    expect(last).toBe(seconds * 4 - 1)
    expect(out.textos!.join('')).not.toContain('\ufffd')
  })
  it.each([30, 120])('%s s: la lista sola también cabe', async (seconds) => {
    const out = await run(`lista-${seconds}`, '{ images: [], textos: readableFrames(samples) }', seconds)
    expect(out.textos!.length).toBeGreaterThan(20)
  })
  it('conserva el corte de protección ante un proceso fuera de control', async () => {
    await expect(run('desbocado', `{ images: [], textos: ['x'.repeat(70000)] }`, 1)).rejects.toThrow()
  })
  it('el tope del worker es el del proceso principal', () => {
    expect(offline.RESPONSE_LIMIT).toBe(64 * 1024)
    expect(readFileSync(join(__dirname, 'render-process.ts'), 'utf8')).toContain('const MAX_RESPONSE = 64 * 1024')
  })
})

describe('qué se recorta', () => {
  const items = (...texts: string[]): Item[] => texts.map((text) => ({ text, alpha: 1 }))
  it('un video normal no pierde nada ni se marca', () => {
    const samples = [
      { time: 0, items: items('Don Tito') },
      { time: 1, items: items('Don Tito', 'Tomate') },
      { time: 2, items: items('$1.990') }
    ]
    expect(readableText(samples)).toEqual({ textos: ['Don Tito Tomate', '$1.990'], recortado: false })
    expect(readableFrames(samples)).toEqual(['Don Tito Tomate', '$1.990'])
    const out = offline.boundedResponse({ images: [], avisos: ['a'] }, (limit) => readableText(samples, limit))
    expect(out).toEqual({ images: [], avisos: ['a'], textos: ['Don Tito Tomate', '$1.990'] })
  })
  it('un texto que se escribe letra a letra cuenta una vez', () => {
    const phrase = 'Lo simple también es bonito'
    const samples = Array.from(phrase, (_, i) => ({ time: i, items: items(phrase.slice(0, i + 1)) }))
    expect(readableText(samples)).toEqual({ textos: [phrase], recortado: false })
  })
  it('un instante que no se pudo leer entero también marca el recorte', () => {
    const raw = { text: 'Hola', sel: '#a', block: '', size: 90, alpha: 1, rects: [[0, 0, 10, 10]] }
    expect(textSample(1, [raw])).not.toHaveProperty('cut')
    for (const partial of [null, [raw, { cut: true }]]) {
      const sample = textSample(1, partial)
      expect(sample.cut).toBe(true)
      expect(sample.items).toHaveLength(partial ? 1 : 0)
      expect(readableText([sample]).recortado).toBe(true)
    }
  })
  it('respeta cualquier límite, incluso uno mínimo', () => {
    for (const limit of [2, 40, 900, 5000]) {
      const { textos, recortado } = readableText(scenes(30), limit)
      expect(JSON.stringify(textos).length).toBeLessThanOrEqual(limit)
      expect(recortado).toBe(true)
    }
  })
  it('si no caben los avisos, retira antes los informativos y dice cuántos', () => {
    const graves = Array.from({ length: 10 }, (_, i) => `${i} s: el texto "${i}" queda tapado por otro elemento ${'x'.repeat(200)}`)
    const leves = Array.from({ length: 70 }, (_, i) => `consejo ${i} ${'y'.repeat(400)}`)
    const out = offline.boundedResponse({ images: [], avisos: [...graves, ...leves] }, () => ({ textos: ['z'], recortado: false }), {
      limit: 20_000,
      reserve: 2000
    })
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(20_000)
    expect(out.avisos!.slice(0, 10)).toEqual(graves)
    expect(out.recortes).toEqual({ avisos: 80 - out.avisos!.length })
  })
})

it('lo que quedó fuera de la lectura se nombra como no comprobado, no como un defecto', () => {
  const request = 'promo para la verdulería Don Tito: tomate a $1.990'
  const { textos } = readableText(scenes(120), 4000)
  const note = trimmedReviewNote({ textos: true }, missingRequested(request, textos))
  expect(note).toContain('No se pudo comprobar si se lee "$1.990", "Don Tito"')
  expect(note).toContain('no lo des por ausente')
  expect(seriousWarning(note)).toBe(false)
})

it('el worker y el proceso principal clasifican igual un aviso que cita texto ajeno', () => {
  for (const aviso of [
    'el texto "El Vacío" queda tapado por otro elemento (#b) [#a]',
    'texto demasiado pequeño para leerlo en un teléfono: "Vacío" (20 px) [textos]',
    'una línea del dibujo (#x) cruza las letras de "se sale" y parece tachado [#recortado]',
    '3 s: cuadro casi vacío: no hay contenido visible dentro del lienzo [#main]'
  ])
    expect(offline.seriousWarning(aviso), aviso).toBe(seriousWarning(aviso))
})
