import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Window } from 'happy-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { seriousWarning } from './content-review'
import { warningCategory } from './refinement'

// Las funciones exactas que el worker usa (resources/video/inspect-frame.mjs), sin copia del algoritmo.
const source = readFileSync(join(__dirname, '../../../resources/video/inspect-frame.mjs'), 'utf8').replace(/export function /g, 'function ')
type Item = { text: string; sel: string; block: string; size: number; alpha: number; rects: number[][] }
type Sample = { time: number; items: Item[] }
const { textSamples, cleanTextSamples, smallTextFindings, crossingTextFindings } = new Function(
  source + ';return {textSamples,cleanTextSamples,smallTextFindings,crossingTextFindings}'
)() as {
  textSamples: (size: { width: number; height: number }) => Item[]
  cleanTextSamples: (raw: unknown) => Item[]
  smallTextFindings: (samples: Sample[], size: { width: number; height: number }) => { code: string; message: string }[]
  crossingTextFindings: (samples: Sample[]) => { code: string; message: string }[]
}
const item = (text: string, sel: string, size: number, alpha: number, rect: number[]): Item => ({
  text,
  sel,
  block: sel,
  size,
  alpha,
  rects: [rect]
})

describe('texto demasiado pequeño (aviso leve)', () => {
  const vertical = { width: 1080, height: 1920 }
  it('avisa del pie de 22 px de un cartel vertical con su tamaño y el mínimo del lienzo', () => {
    // Caso real m37-gato-perdido: «Ilustración · no es una foto real» a 22 px en 1080×1920.
    const samples = [0, 0.25, 0.5].map((time) => ({
      time,
      items: [
        item('¡SE PERDIÓ MI GATO!', '#s1title', 126, 1, [64, 278, 1016, 420]),
        item('Ilustración · no es una foto real', '#bandIllus', 22, 1, [100, 1740, 980, 1767])
      ]
    }))
    const [finding] = smallTextFindings(samples, vertical)
    expect(finding?.code).toBe('texto-pequeno')
    expect(finding?.message).toContain('"Ilustración · no es una foto real" (22 px)')
    expect(finding?.message).toContain('El mínimo es 28 px')
    expect(finding?.message).toContain('48 px')
    expect(finding?.message).not.toContain('SE PERDIÓ')
    expect(seriousWarning(finding!.message)).toBe(false)
    expect(warningCategory(finding!.message)).toBe('pulido')
  })
  it('cuenta el tamaño asentado: una entrada con escala, un texto apagado o letras sueltas no avisan', () => {
    const samples = [
      { time: 0, items: [item('Bienvenidos al barrio', '#t', 14, 0.3, [0, 0, 10, 10]), item('ab', '#l', 12, 1, [0, 0, 10, 10])] },
      {
        time: 0.5,
        items: [item('Bienvenidos al barrio', '#t', 60, 1, [0, 0, 10, 10]), item('Marca de agua', '#w', 18, 0.2, [0, 0, 10, 10])]
      }
    ]
    expect(smallTextFindings(samples, vertical)).toEqual([])
  })
  it('el mínimo es proporcional al lado corto en los tres formatos y el cuerpo sugerido sigue la guía', () => {
    const at = (size: number) => [{ time: 0, items: [item('Ventas del trimestre', '#k', size, 1, [0, 0, 10, 10])] }]
    for (const format of [
      { width: 1080, height: 1920 },
      { width: 1080, height: 1080 },
      { width: 1920, height: 1080 }
    ]) {
      expect(smallTextFindings(at(28), format)).toEqual([])
      expect(smallTextFindings(at(26), format)).toHaveLength(1)
    }
    expect(smallTextFindings(at(26), { width: 1920, height: 1080 })[0]!.message).toContain('40 px')
  })
})

describe('textos que se cruzan (aviso leve)', () => {
  // Caso real m37-gato-perdido 6,47–6,75 s: «MICHI» sale y «Barrio Yungay» entra en el mismo sitio.
  const fade = (time: number, out: number) => ({
    time,
    items: [item('MICHI', '#s2name', 182, out, [300, 330, 780, 521]), item('Barrio Yungay', '#s3place', 132, 1 - out, [200, 330, 880, 473])]
  })
  it('avisa del fundido que deja ambos legibles con el tramo y la corrección', () => {
    const samples = Array.from({ length: 10 }, (_, i) => fade(6.47 + i / 30, 0.8 - i * 0.05))
    const [finding, ...rest] = crossingTextFindings(samples)
    expect(rest).toEqual([])
    expect(finding?.code).toBe('textos-cruzados')
    expect(finding?.message).toMatch(/^6\.57–6\.77 s: los textos "Barrio Yungay" y "MICHI" se ven a la vez/)
    expect(finding?.message).toContain('termine de salir antes de que entre el otro')
    expect(seriousWarning(finding!.message)).toBe(false)
    expect(warningCategory(finding!.message)).toBe('pulido')
  })
  it('no avisa de un corte rápido, de un texto ya tapado por la escena nueva ni de renglones apilados sin tocarse', () => {
    expect(crossingTextFindings([0.5, 0.4].map((out, i) => fade(2 + i / 30, out)))).toEqual([])
    const ghost = [0, 1, 2, 3, 4].map((i) => ({
      time: 8 + i / 30,
      items: [item('EN MARCHA', '#a', 48, 0.2, [722, 203, 990, 262]), item('REVISAR', '#b', 48, 0.9, [782, 206, 990, 265])]
    }))
    expect(crossingTextFindings(ghost)).toEqual([])
    // Título a 1,0 de interlineado sobre su bajada: las cajas de fuente se tocan, la tinta no.
    const stacked = [0, 0.25, 0.5, 0.75].map((time) => ({
      time,
      items: [item('Feliz cumpleaños', '#t', 120, 1, [90, 300, 990, 446]), item('Antonia cumple siete', '#s', 60, 1, [90, 420, 900, 493])]
    }))
    expect(crossingTextFindings(stacked)).toEqual([])
  })
  it('avisa de una maquetación encimada que dura todo el plano', () => {
    // Caso real par37-sin-formato: «La temperatura» en dos renglones de 140 px y «Regula el calor» debajo, a 559 px.
    const samples = [12.5, 12.75, 13, 13.25].map((time) => ({
      time,
      items: [
        {
          text: 'La temperatura',
          sel: '#s4-titulo',
          block: 't',
          size: 140,
          alpha: 1,
          rects: [
            [90, 275, 255, 446],
            [90, 436, 974, 607]
          ]
        },
        item('Regula el calor', '#s4-linea', 64, 1, [90, 559, 563, 637])
      ]
    }))
    expect(crossingTextFindings(samples)[0]?.message).toMatch(/^12\.5–13\.25 s: los textos "La temperatura" y "Regula el calor"/)
  })
})

describe('muestras de texto de la página', () => {
  it('descarta datos malformados de la página y acota cadenas y listas', () => {
    const raw = [
      {
        text: 'Hola\u0000mundo',
        sel: '#a',
        block: 'b',
        size: 40,
        alpha: 1,
        rects: [
          [0, 0, 10, 10],
          [0, 0, Number.NaN, 1]
        ]
      },
      { text: 'x'.repeat(500), sel: '#b', block: 'b', size: Infinity, alpha: 1, rects: [[0, 0, 1, 1]] },
      { text: 'sin cajas', sel: '#c', block: 'b', size: 30, alpha: 1, rects: 'no' },
      'basura'
    ]
    expect(cleanTextSamples(raw)).toEqual([{ text: 'Hola mundo', sel: '#a', block: 'b', size: 40, alpha: 1, rects: [[0, 0, 10, 10]] }])
    expect(cleanTextSamples({ length: 3 })).toEqual([])
  })

  let win: Window
  beforeEach(() => {
    win = new Window({ width: 1080, height: 1920 })
    vi.stubGlobal('window', win)
    vi.stubGlobal('document', win.document)
    vi.stubGlobal('getComputedStyle', win.getComputedStyle.bind(win))
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })
  it('la opacidad visible baja cuando la escena siguiente entra con fondo opaco encima', () => {
    document.body.innerHTML = `<div data-composition-id="main">
      <section id="s1" style="position:absolute"><h1 id="old" style="font-size:80px">Pide.</h1></section>
      <section id="s2" style="position:absolute;background-color:rgb(20,20,20);opacity:0.75"><h1 id="new" style="font-size:80px;transform:scale(1.5)">Revisa.</h1></section>
    </div>`
    const old = document.getElementById('old')!,
      fresh = document.getElementById('new')!,
      s2 = document.getElementById('s2')!
    const rect = { left: 90, top: 300, right: 500, bottom: 400, width: 410, height: 100, x: 90, y: 300 } as DOMRect
    const proto = win.Element.prototype as unknown as { getBoundingClientRect: (this: unknown) => DOMRect }
    vi.spyOn(proto, 'getBoundingClientRect').mockImplementation(function (this: unknown) {
      return this === fresh ? ({ ...rect, width: 615 } as DOMRect) : rect
    })
    Object.defineProperty(win.HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 410 })
    vi.spyOn(document, 'createRange').mockImplementation(
      () => ({ selectNodeContents: () => undefined, getClientRects: () => [rect] }) as unknown as Range
    )
    document.elementsFromPoint = () => [fresh, s2, old, document.getElementById('s1')!]
    const items = textSamples({ width: 1080, height: 1920 })
    const byText = Object.fromEntries(items.map((t) => [t.text, t]))
    expect(byText['Pide.']!.alpha).toBe(0.25)
    expect(byText['Revisa.']!.alpha).toBe(0.75)
    expect(byText['Revisa.']!.size).toBe(120)
    expect(document.querySelectorAll('style')).toHaveLength(0)
  })
})
