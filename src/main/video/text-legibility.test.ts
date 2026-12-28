import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Window } from 'happy-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { seriousWarning } from './content-review'
import { warningCategory } from './refinement'
import { missingRequested } from './requested-data'

// Las funciones exactas que el worker usa (resources/video/inspect-frame.mjs), sin copia del algoritmo.
const source = readFileSync(join(__dirname, '../../../resources/video/inspect-frame.mjs'), 'utf8').replace(/export function /g, 'function ')
type Item = { text: string; sel: string; block: string; size: number; alpha: number; rects: number[][]; line?: string }
type Frame = { ink: Uint8Array; back: Uint8Array; mold?: Uint8Array; width: number; height: number; scale?: number }
type Sample = { time: number; items: Item[] }
const {
  textSamples,
  cleanTextSamples,
  smallTextFindings,
  crossingTextFindings,
  crossedByLineFindings,
  contrastTimes,
  paleShare,
  paleTextFindings,
  readableFrames,
  toggleTextInk
} = new Function(
  source +
    ';return {textSamples,cleanTextSamples,smallTextFindings,crossingTextFindings,crossedByLineFindings,contrastTimes,paleShare,paleTextFindings,readableFrames,toggleTextInk}'
)() as {
  textSamples: (size: { width: number; height: number }) => Item[]
  cleanTextSamples: (raw: unknown) => Item[]
  smallTextFindings: (samples: Sample[], size: { width: number; height: number }) => { code: string; message: string }[]
  crossingTextFindings: (samples: Sample[]) => { code: string; message: string }[]
  crossedByLineFindings: (samples: Sample[]) => { code: string; message: string }[]
  contrastTimes: (samples: Sample[], limit?: number) => Sample[]
  readableFrames: (samples: Sample[]) => string[]
  toggleTextInk: (mode: boolean | 'molde') => void
  paleShare: (frame: Frame, rects: number[][]) => number
  paleTextFindings: (shots: (Sample & Frame)[]) => { time: number; code: string; message: string }[]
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

  it('una palabra con una letra en su propia etiqueta se lee en orden', () => {
    // Caso real logo-raiz: «Raíz» con la «í» en otro color se leía «Ra z í» y la app avisaba de que el nombre no aparecía.
    document.body.innerHTML = '<div data-composition-id="main"><div id="marca">Ra<span>í</span>z</div><p>Marca de <b>plan</b>tas</p></div>'
    const rect = { left: 90, top: 300, right: 500, bottom: 400, width: 410, height: 100, x: 90, y: 300 } as DOMRect
    vi.spyOn(document, 'createRange').mockImplementation(
      () => ({ selectNodeContents: () => undefined, getClientRects: () => [rect] }) as unknown as Range
    )
    document.elementsFromPoint = () => []
    const items = cleanTextSamples(textSamples({ width: 1080, height: 1080 }))
    expect(items.map((t) => t.text)).toEqual(['Ra', 'í', 'z', 'Marca de', 'plan', 'tas'])
    expect(missingRequested('un logo para mi marca que se llama Raíz', readableFrames([{ time: 1, items }]))).toEqual([])
  })

  /** Un texto de 400×100 en (100, 300) y una línea con el rectángulo y el orden de capas que se indiquen. */
  const crossed = (
    line: { left: number; right: number; y: number; style?: string },
    layers: (els: Element[]) => Element[]
  ): string | undefined => {
    document.body.innerHTML = `<div data-composition-id="main"><p id="t" style="font-size:60px">Reserva tu cupo</p>
      <div id="chip" style="background-color:rgb(0,0,0)"></div><div id="raya" style="${line.style ?? 'background-color:rgb(0,200,255)'}"></div></div>`
    const box = (left: number, top: number, right: number, bottom: number): DOMRect =>
      ({ left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top }) as DOMRect
    const text = box(100, 300, 500, 400)
    const proto = win.Element.prototype as unknown as { getBoundingClientRect: (this: unknown) => DOMRect }
    vi.spyOn(proto, 'getBoundingClientRect').mockImplementation(function (this: unknown) {
      return (this as Element).id === 'raya' ? box(line.left, line.y - 2, line.right, line.y + 2) : text
    })
    vi.spyOn(document, 'createRange').mockImplementation(
      () => ({ selectNodeContents: () => undefined, getClientRects: () => [text] }) as unknown as Range
    )
    document.elementsFromPoint = (_x, y) =>
      layers(['raya', 't', 'chip'].map((id) => document.getElementById(id)!)).filter((el) => el.id !== 'raya' || Math.abs(y - line.y) <= 2)
    return textSamples({ width: 1080, height: 1920 }).find((t) => t.text === 'Reserva tu cupo')?.line
  }
  it('una línea que atraviesa las letras se marca, pase por delante o por detrás', () => {
    expect(crossed({ left: 0, right: 1080, y: 355 }, ([raya, t]) => [raya!, t!])).toBe('#raya')
    expect(crossed({ left: 0, right: 1080, y: 355 }, ([raya, t]) => [t!, raya!])).toBe('#raya')
  })
  it('no se marca un subrayado, un tachado a propósito, una línea tenue ni la que tapa el fondo del rótulo', () => {
    expect(crossed({ left: 0, right: 1080, y: 396 }, ([raya, t]) => [raya!, t!])).toBeUndefined()
    expect(crossed({ left: 90, right: 510, y: 355 }, ([raya, t]) => [raya!, t!])).toBeUndefined()
    expect(
      crossed({ left: 0, right: 1080, y: 355, style: 'background-color:rgba(0,200,255,0.2)' }, ([raya, t]) => [raya!, t!])
    ).toBeUndefined()
    expect(crossed({ left: 0, right: 1080, y: 355 }, ([raya, t, chip]) => [t!, chip!, raya!])).toBeUndefined()
  })
})

describe('línea sobre un texto y contraste con el dibujo (avisos leves)', () => {
  it('avisa si la línea cruza el texto medio segundo o más, no si solo pasa por él', () => {
    const at = (time: number, line?: string): Sample => ({
      time,
      items: [{ ...item('Reserva tu cupo', '#t', 60, 1, [100, 300, 500, 400]), line }]
    })
    const [finding, ...more] = crossedByLineFindings([at(1), at(1.25, '#raya'), at(1.5, '#raya'), at(1.75, '#raya'), at(2)])
    expect(more).toEqual([])
    expect(finding!.code).toBe('linea-sobre-texto')
    expect(finding!.message).toContain('1.25–1.75 s')
    expect(finding!.message).toContain('"Reserva tu cupo"')
    expect(seriousWarning(finding!.message)).toBe(false)
    expect(warningCategory(finding!.message)).toBe('superposicion')
    expect(crossedByLineFindings([at(1), at(1.25, '#raya'), at(1.5)])).toEqual([])
  })

  it('mide cada texto una vez, ya quieto y opaco, con los menos cuadros posibles', () => {
    const a = (y: number, alpha = 1): Item => item('Primer título', '#a', 60, alpha, [0, y, 400, y + 80])
    const b = item('Segundo título', '#b', 60, 1, [0, 500, 400, 580])
    const samples = [
      { time: 0, items: [a(200, 0.4)] },
      { time: 0.25, items: [a(140)] },
      { time: 0.5, items: [a(100)] },
      { time: 0.75, items: [a(100), b] },
      { time: 1, items: [a(100), b] }
    ]
    expect(contrastTimes(samples).map((s) => [s.time, s.items.map((t) => t.sel)])).toEqual([[0.75, ['#a', '#b']]])
    expect(contrastTimes([samples[0]!, samples[1]!])).toEqual([])
  })

  /** Letras simuladas: barras verticales de 6 px cada 12 sobre un fondo cuyo color depende de x. */
  const frame = (letters: number[], back: (x: number) => number[]): Frame => {
    const width = 400,
      height = 60
    const plain = new Uint8Array(width * height * 3),
      ink = new Uint8Array(width * height * 3)
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 3
        plain.set(back(x), i)
        ink.set(y > 10 && y < 50 && x % 12 < 6 ? letters : back(x), i)
      }
    return { ink, back: plain, width, height }
  }
  it('el texto que se pierde sobre parte del dibujo avisa con la parte afectada; el legible no', () => {
    const night = [30, 0, 60],
      sun = [240, 205, 20],
      cyan = [0, 229, 255]
    const half = frame(cyan, (x) => (x < 200 ? night : sun))
    expect(paleShare(half, [[0, 0, 400, 60]])).toBeCloseTo(0.5, 1)
    expect(
      paleShare(
        frame(cyan, () => night),
        [[0, 0, 400, 60]]
      )
    ).toBe(0)
    expect(
      paleShare(
        frame([255, 255, 255], (x) => (x < 200 ? night : [200, 40, 40])),
        [[0, 0, 400, 60]]
      )
    ).toBe(0)
    const items = [item('Gran apertura', '#g', 50, 1, [0, 0, 400, 60])]
    const [finding] = paleTextFindings([{ time: 2, items, ...half }])
    expect(finding).toMatchObject({ time: 2, code: 'contraste-dibujo' })
    // Media frase perdida equivale a un texto tapado: frena el primer render. Menos de la mitad solo avisa.
    expect(finding!.message).toContain('"Gran apertura" queda casi ilegible: se confunde con lo que tiene detrás')
    expect(seriousWarning(finding!.message)).toBe(true)
    const third = frame(cyan, (x) => (x < 250 ? night : sun))
    const [mild] = paleTextFindings([{ time: 2, items, ...third }])
    expect(mild!.message).toContain('"Gran apertura" se confunde con lo que tiene detrás')
    expect(seriousWarning(mild!.message)).toBe(false)
    expect(warningCategory(finding!.message)).toBe('superposicion')
  })
  it('la letra casi del color del fondo cuenta como perdida, no como un espacio', () => {
    // Caso real m45-invitacion-junta: «Cuándo y dónde» en verde, con la mitad sobre un fondo verde parecido.
    const green = [63, 106, 88]
    const at = (x: number) => (x < 216 ? [50, 98, 78] : [240, 230, 210]) // el cambio de fondo cae entre dos tramos medidos
    const seen = frame(green, at)
    const mold = frame([255, 0, 255], at).ink
    expect(paleShare(seen, [[0, 0, 400, 60]])).toBe(0)
    expect(paleShare({ ...seen, mold }, [[0, 0, 400, 60]])).toBeCloseTo(0.5, 1)
    // Sin letras en el molde sigue siendo un hueco, aunque el rectángulo sea ancho.
    expect(paleShare({ ...seen, mold: seen.back }, [[0, 0, 400, 60]])).toBe(0)
  })
  it('el molde no pinta lo tenue ni lo de solo contorno, y al terminar no deja rastro', () => {
    const window = new Window()
    vi.stubGlobal('document', window.document)
    vi.stubGlobal('getComputedStyle', window.getComputedStyle.bind(window))
    try {
      window.document.body.innerHTML =
        '<div data-composition-id="main"><p id="normal" style="color: rgb(38, 38, 72)">Texto perdido</p>' +
        '<p id="agua" style="color: rgba(255, 255, 255, 0.05)">Marca de agua</p><p id="contorno" style="color: transparent">Contorno</p></div>'
      const before = window.document.documentElement.outerHTML
      toggleTextInk('molde')
      const marks = ['normal', 'agua', 'contorno'].map((id) => window.document.getElementById(id)!.getAttribute('data-lzx-tinta'))
      expect(marks).toEqual([null, 'tenue', 'tenue'])
      expect(window.document.getElementById('lzx-sin-letras')!.textContent).toContain(':not([data-lzx-tinta=tenue])')
      toggleTextInk(false)
      expect(window.document.documentElement.outerHTML).toBe(before)
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('sin letras visibles no afirma nada', () => {
    const empty = frame([30, 0, 60], () => [30, 0, 60])
    expect(paleShare(empty, [[0, 0, 400, 60]])).toBe(0)
  })
})
