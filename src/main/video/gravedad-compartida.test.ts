import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { contentWarnings, seriousWarning } from './content-review'
import type { RenderOutput, ReviewCuts } from './render-process'
import { readFunctions } from './fixtures/worker'

// El worker decide qué recorta y main decide qué bloquea: si no llaman grave a lo mismo, se pierde un bloqueo y el video parece limpio.
type Finding = { code?: string; selector?: string; time?: number; message: string }
const worker = readFunctions('offline-tools.mjs', ['seriousWarning', 'groupWarnings', 'reviewWarnings', 'boundedResponse']) as {
  seriousWarning: (message: string) => boolean
  groupWarnings: (findings: Finding[]) => string[]
  reviewWarnings: (findings: Finding[], unread?: number) => { avisos: string[]; recortes: ReviewCuts }
  boundedResponse: (
    output: Partial<RenderOutput>,
    readable: (limit: number) => { textos: string[]; recortado: boolean },
    sizes?: { limit?: number; reserve?: number }
  ) => RenderOutput
}
const nothing = (): { textos: string[]; recortado: boolean } => ({ textos: [], recortado: false })
const pale = (text: string): string =>
  `el texto "${text}" queda casi ilegible: se confunde con lo que tiene detrás en el 80 % de sus letras. Cambia su color [#a]`

describe('un solo criterio de gravedad', () => {
  /** Expresiones regulares del criterio, tal como están escritas en cada archivo. */
  const criterion = (file: string, end: RegExp): string[] => {
    const code = readFileSync(join(__dirname, file), 'utf8').replace(/^\s*(?:\/\/|\/?\*).*$/gm, '')
    const from = code.search(/export (?:const|function) withoutCitations/)
    const block = code.slice(from).split(end)[0]!
    return [...block.matchAll(/(?<=[(!\s])\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\\n[])+\/[a-z]*/g)].map((m) => m[0])
  }
  it('worker y main usan las mismas expresiones, en el mismo orden', () => {
    const main = criterion('content-review.ts', /\nexport const (?!withoutCitations|seriousWarning)/)
    const resource = criterion('../../../resources/video/offline-tools.mjs', /\nfunction sampledDefect/)
    expect(main).toHaveLength(5)
    expect(resource).toEqual(main)
  })
  it.each([
    pale('Evento'),
    '0–3 s: el texto "Hola" queda tapado por otro elemento (#b) [#a]',
    '0–5 s: Revisión oficial (container_overflow): Element extends outside [#horno]',
    'Dato que la persona no dio: "$99" (0–3 s) [#a]',
    '0–15 s: promo o reel sin pista de audio; agrega música [audio].',
    '4 s: el contenido ocupa solo el 9 % y deja un vacío',
    'el texto "casi ilegible" se confunde con lo que tiene detrás en el 35 % de sus letras [#a]',
    'consejo'
  ])('coinciden, caso %#', (warning) => expect(worker.seriousWarning(warning)).toBe(seriousWarning(warning)))
})

describe('el recorte conserva primero los bloqueos', () => {
  const lint = (n: number, size = 100): Finding[] =>
    Array.from({ length: n }, (_, i) => ({ code: 'c' + i, message: `Revisión oficial (x): ${i} ${'a'.repeat(size)}` }))
  it('un contraste casi ilegible medido en un solo instante sobrevive a cien consejos', () => {
    const { avisos, recortes } = worker.reviewWarnings([...lint(100), { time: 1, message: pale('Evento') }])
    expect(avisos).toHaveLength(80)
    expect(avisos[0]).toBe('1 s: ' + pale('Evento'))
    expect(recortes).toEqual({ avisos: 21 })
    const out = worker.boundedResponse({ avisos, recortes }, nothing, { limit: 4000, reserve: 500 })
    expect(out.avisos).toContain('1 s: ' + pale('Evento'))
    // Lo que ya faltaba se suma a lo que se recorta después.
    expect(out.recortes).toEqual({ avisos: 101 - out.avisos!.length })
  })
  it('un bloqueo que no cabe se cuenta aparte', () => {
    const avisos = Array.from({ length: 10 }, (_, i) => `${i} s: ${pale('x'.repeat(30) + i)}`)
    const out = worker.boundedResponse({ avisos }, nothing, { limit: 1200, reserve: 100 })
    const lost = 10 - out.avisos!.length
    expect(lost).toBeGreaterThan(0)
    expect(out.recortes).toEqual({ avisos: lost, bloqueos: lost })
  })
  it('las intersecciones de la revisión oficial siguen sin llegar al modelo', () => {
    expect(worker.groupWarnings([{ time: 1, message: 'Revisión oficial (container_overflow): sale de su caja [#a]' }])).toEqual([])
    expect(worker.groupWarnings([{ time: 1, message: 'el texto "a" queda tapado por otro elemento' }])).toEqual([])
  })
})

describe('datos en pantalla: antes los que se quedan que los de paso', () => {
  const show = (text: string, from: number, to: number, selector = '#n'): Finding[] =>
    Array.from({ length: Math.round((to - from) * 4) + 1 }, (_, i) => ({
      code: 'visible-text',
      selector,
      time: from + i / 4,
      message: '@video-text:' + JSON.stringify(text)
    }))
  const counter = Array.from({ length: 60 }, (_, i) => show(String(i), i / 4, i / 4)).flat()
  const request = 'Crea una promoción de mi tienda'

  it.each(['$99', 'Oferta (0–0.1 s) [x] $99'])('un precio inventado tras un contador se avisa, caso %#', (price) => {
    const { avisos, recortes } = worker.reviewWarnings([...counter, ...show(price, 15, 18)])
    expect(avisos).toHaveLength(40)
    expect(contentWarnings(avisos, request)).toEqual([expect.stringContaining('$99')])
    // Main ignora las cifras de paso: perderlas no deja nada sin comprobar.
    expect(recortes).toEqual({})
  })
  it('un precio que sí dio la persona no se avisa aunque haya un contador', () => {
    const { avisos } = worker.reviewWarnings([...counter, ...show('$99', 15, 18)])
    expect(contentWarnings(avisos, request + ' a $99')).toEqual([])
  })
  it('si sobran cifras fijas se declara cuántas quedaron sin comprobar, y caen antes las más breves', () => {
    const fixed = Array.from({ length: 45 }, (_, i) => show('$' + i, 0, 1 + i, '#p' + i)).flat()
    const { avisos, recortes } = worker.reviewWarnings(fixed)
    expect(avisos).toHaveLength(40)
    expect(avisos[0]).toContain('"$5"')
    expect(recortes).toEqual({ datos: 5 })
    const out = worker.boundedResponse({ avisos, recortes }, nothing, { limit: 1000, reserve: 100 })
    expect(out.avisos!.at(-1)).toContain('"$44"')
    expect(out.recortes).toEqual({ datos: 45 - out.avisos!.length })
  })
  it('suma los textos con datos que un solo instante no alcanzó a leer', () => {
    expect(worker.reviewWarnings(show('$99', 0, 3), 7).recortes).toEqual({ datos: 7 })
  })
})
