import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Window } from 'happy-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { seriousWarning } from './content-review'
import { warningCategory, warningKey } from './refinement'

// Ejecuta las funciones exactas que el worker envía a Chromium o usa en Node (resources/video/*.mjs).
// Caso real: banco/despues-chat-nemotron-3.5-lightning-free, vista previa 53267 y exportación 116081:
// tres frases de 48 px sobre #111 en 1080×1920, con posiciones "+=5" y "+=10" que llevan la timeline a 25 s.
const read = (file: string): string => readFileSync(join(__dirname, '../../../resources/video', file), 'utf8').replace(/export /g, '')
const frame = new Function(
  read('inspect-frame.mjs') + ';return {inspectFrame,sparseDesignNote,averageColor,colorVariation,textOnlyNote}'
)() as {
  textOnlyNote: (samples: ({ texts: number; shapes: number; pictures?: number } | null)[]) => string
  inspectFrame: (size: { width: number; height: number }) => {
    visibleText: number
    design: { font: number; area: number; texts: number; shapes: number }
  }
  sparseDesignNote: (samples: object[], size: { width: number; height: number }) => string
  averageColor: (rgb: Uint8Array) => string
  colorVariation: (rgb: Uint8Array) => number
}
const timeline = new Function(read('auto-timeline.mjs') + ';return {timelineOverrun,timelineFindings}')() as {
  timelineOverrun: (duration: number) => { total: number; late: { sel: string; start: number; end: number }[]; relative: boolean } | null
  timelineFindings: (data: object) => { message: string; code?: string }[]
}
const tools = new Function(read('offline-tools.mjs') + ';return {groupWarnings}')() as {
  groupWarnings: (items: { time?: number; message: string; selector?: string }[]) => string[]
}

let win: Window
beforeEach(() => {
  win = new Window({ width: 1080, height: 1920 })
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', win.document)
  vi.stubGlobal('Element', win.Element)
  vi.stubGlobal('DOMRect', win.DOMRect)
  vi.stubGlobal('getComputedStyle', win.getComputedStyle.bind(win))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** happy-dom no maqueta: la geometría sale del estilo en línea, como en inspect-frame.test.ts. */
function layout() {
  const rect = (el: Element): DOMRect => {
    const style = (el as HTMLElement).style
    return new DOMRect(
      parseFloat(style.left) || 0,
      parseFloat(style.top) || 0,
      parseFloat(style.width) || 1080,
      parseFloat(style.height) || 1920
    )
  }
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return rect(this)
  })
  vi.spyOn(document, 'createRange').mockImplementation(() => {
    let node: Node
    return {
      selectNodeContents: (n: Node) => {
        node = n
      },
      getClientRects: () => [rect(node.parentElement!)]
    } as unknown as Range
  })
  document.elementsFromPoint = () => []
}

const nemotron = `<style>html,body{margin:0;width:1080px;height:1920px;background:#111;color:#fff}
  .container{position:relative;width:1080px;height:1920px}.bg{position:absolute;left:0;top:0;width:1080px;height:1920px;background:#111}
  .text{position:absolute;left:100px;top:900px;width:880px;height:58px;font-size:48px;line-height:1.2;text-align:center}</style>
  <div data-composition-id="main" data-width="1080" data-height="1920" data-duration="15" class="container">
    <div class="bg"></div><div class="text step1" style="left:250px;top:900px;width:580px;height:58px">Abre la app en tu escritorio</div>
    <div class="text step2" style="opacity:0">Escribe tu petición</div><div class="text step3" style="opacity:0">Revisa el resultado</div>
  </div>
  <script>tl.fromTo('.step1',{opacity:0},{opacity:1,duration:5});tl.fromTo('.step2',{opacity:0},{opacity:1,duration:5},"+=5")</script>`

/** Doble mínimo de una timeline GSAP con tweens en tiempos globales. */
function fakeTimeline(tweens: { sel: string; start: number; duration: number }[]) {
  const children = tweens.map(({ sel, start, duration }) => ({
    targets: () => [document.querySelector(sel)!],
    duration: () => duration,
    globalTime: (t: number) => start + t
  }))
  return {
    duration: () => Math.max(0, ...tweens.map((t) => t.start + t.duration)),
    globalTime: (t: number) => t,
    getChildren: () => children
  }
}

describe('diagnóstico de diseño de un cuadro casi liso', () => {
  it('mide el texto mayor, el área ocupada y los elementos visibles del caso real', () => {
    document.write(nemotron)
    layout()
    const review = frame.inspectFrame({ width: 1080, height: 1920 })
    expect(review.visibleText).toBeGreaterThan(0)
    expect(review.design.font).toBe(48)
    expect(review.design.area).toBeGreaterThan(0)
    expect(review.design.area).toBeLessThan(0.1)
    // El fondo a pantalla completa no es una forma con superficie propia.
    expect(review.design.shapes).toBe(0)
  })

  it('da cifras y una corrección proporcional al formato, sin cambiar la gravedad ni la identidad del aviso', () => {
    const note = frame.sparseDesignNote(
      [
        { font: 48, area: 0.03, texts: 1, shapes: 0, background: '#111111' },
        { font: 48, area: 0.05, texts: 2, shapes: 0, background: '#111111' }
      ],
      { width: 1080, height: 1920 }
    )
    expect(note).toContain('texto mayor 48 px = 4.4 % del ancho')
    expect(note).toContain('contenido en el 5 % del lienzo')
    expect(note).toContain('textos 2, formas 0')
    expect(note).toContain('fondo #111111')
    expect(note).toContain('títulos de 120+ px')
    expect(note).toContain('texto de 60+ px')
    expect(frame.sparseDesignNote([{ font: 40, area: 0.02, texts: 1, shapes: 0 }], { width: 1920, height: 1080 })).toContain(
      'títulos de 120+ px'
    )
    expect(frame.sparseDesignNote([], { width: 1080, height: 1920 })).toBe('')
    const base = 'cuadro casi vacío: poca variación de color en la imagen, aunque el DOM declare texto'
    const grouped = tools.groupWarnings([0, 0.25, 0.5, 0.75, 1, 1.25].map((time) => ({ time, message: base + ' ' + note })))
    expect(grouped).toHaveLength(1)
    // Cabe entero en el tope de 320 caracteres por aviso (sin cortar la corrección).
    expect(grouped[0]).toContain('fondo con degradado')
    expect(seriousWarning(grouped[0]!)).toBe(true)
    expect(warningCategory(grouped[0]!)).toBe('visibilidad')
    // Las cifras cambian entre intentos; la identidad del aviso no.
    const other = frame.sparseDesignNote([{ font: 64, area: 0.2, texts: 3, shapes: 1, background: '#202020' }], {
      width: 1080,
      height: 1920
    })
    expect(warningKey('0–4 s: ' + base + ' ' + other)).toBe(warningKey(grouped[0]!))
  })

  it('calcula el color medio de la miniatura', () => {
    const rgb = new Uint8Array(16 * 16 * 3).fill(17)
    expect(frame.averageColor(rgb)).toBe('#111111')
    expect(frame.colorVariation(rgb)).toBeLessThan(8)
  })
})

describe('timeline más larga que el video', () => {
  it('nombra las escenas que empiezan o terminan después del final y detecta posiciones relativas', () => {
    document.write(nemotron)
    ;(window as unknown as { __timelines: object }).__timelines = {
      main: fakeTimeline([
        { sel: '.step1', start: 0, duration: 5 },
        { sel: '.step2', start: 10, duration: 5 },
        { sel: '.step3', start: 20, duration: 5 }
      ])
    }
    const overrun = timeline.timelineOverrun(15)!
    expect(overrun.total).toBe(25)
    expect(overrun.relative).toBe(true)
    expect(overrun.late).toEqual([{ sel: 'div.text.step3', start: 20, end: 25 }])
    const [finding] = timeline.timelineFindings({ overrun, duration: 15 })
    expect(finding!.code).toBe('timeline-larga')
    expect(finding!.message).toContain('duración de 25 s y el video de 15 s')
    expect(finding!.message).toContain('empieza en 20 s y nunca aparece')
    expect(finding!.message).toContain('"+=5"')
    expect(finding!.message).toContain('tl.fromTo(sel, {...}, {...}, 4)')
    expect(tools.groupWarnings([finding!])[0]).toBe(finding!.message)
    // Informa la causa; no añade un bloqueo nuevo.
    expect(seriousWarning(finding!.message)).toBe(false)
    expect(warningCategory(finding!.message)).toBe('tiempos')
  })

  it('no dice nada cuando la timeline cabe en el video o falta', () => {
    document.write(nemotron)
    ;(window as unknown as { __timelines: object }).__timelines = { main: fakeTimeline([{ sel: '.step1', start: 0, duration: 15 }]) }
    expect(timeline.timelineOverrun(15)).toBeNull()
    ;(window as unknown as { __timelines: object }).__timelines = {}
    expect(timeline.timelineOverrun(15)).toBeNull()
    expect(timeline.timelineFindings({ overrun: null, duration: 15 })).toEqual([])
  })

  it('una pieza que termina tarde sin posiciones relativas recibe el arreglo sin mencionarlas', () => {
    document.write(nemotron.replace(/<script>[\s\S]*<\/script>/, ''))
    ;(window as unknown as { __timelines: object }).__timelines = { main: fakeTimeline([{ sel: '.step1', start: 12, duration: 6 }]) }
    const overrun = timeline.timelineOverrun(15)!
    expect(overrun.relative).toBe(false)
    const [finding] = timeline.timelineFindings({ overrun, duration: 15 })
    expect(finding!.message).toContain('termina en 18 s y queda cortado')
    expect(finding!.message).not.toContain('+=')
    expect(finding!.message).toContain('Sin posición cada tween va tras el anterior: ')
  })
})

it('el HTML se sirve como UTF-8 aunque el modelo olvide declararlo: «7 años» salía «7 aÃ±os» en el video', () => {
  expect(read('render-worker.mjs')).toContain("'.html': 'text/html; charset=utf-8'")
})

describe('raíz en el documento', () => {
  it('el worker explica la causa de root_missing_* cuando data-composition-id está en <html> o <body> (banco/calidad-1 y calidad-5)', () => {
    const worker = read('render-worker.mjs')
    expect(worker).toContain('el === document.documentElement || el === document.body')
    expect(worker).toContain('Causa de root_missing_composition_id y root_missing_dimensions')
    expect(worker).toContain('a un <div id="root"> dentro de <body>')
  })
})

it('la composición por componentes escribe el detalle a tamaño legible en un móvil', async () => {
  const { stageSource } = await import('./graphics/stage')
  // A 1080 px de lado corto: 56 px en vertical y 48 px en cuadrado u horizontal (antes 38 y 42 px).
  expect(stageSource).toContain('size*(portrait?.052:.044)')
  expect(Math.round(1080 * 0.052)).toBe(56)
  expect(Math.round(1080 * 0.044)).toBe(48)
})

describe('ocupación del lienzo por franjas (miniaturas grises 64×64 a 4 fps)', () => {
  const { emptyBands } = new Function(read('inspect-frame.mjs') + ';return {emptyBands}')() as {
    emptyBands: (
      bytes: Uint8Array,
      duration: number,
      step?: number,
      opts?: { width?: number; height?: number }
    ) => { aviso: string; grave: boolean; tramos: { desde: number; hasta: number }[] } | null
  }
  // Fondo con degradado vertical suave (no cuenta) y «texto» de alto contraste entre las filas indicadas.
  const clip = (seconds: number, rows: [number, number]) => {
    const n = seconds * 4,
      bytes = new Uint8Array(n * 4096)
    for (let i = 0; i < n; i++)
      for (let y = 0; y < 64; y++)
        for (let x = 0; x < 64; x++) bytes[i * 4096 + y * 64 + x] = y >= rows[0] && y < rows[1] && (x + y) % 4 < 2 ? 230 : 30 + y / 2
    return bytes
  }
  it('avisa con cifras cuando la parte inferior queda vacía durante la escena', () => {
    const r = emptyBands(clip(6, [4, 40]), 6, 0.25, { height: 1920 })!
    expect(r.aviso).toMatch(
      /^0–6 s: lienzo vacío en la parte inferior, del 66 % al 97 % del alto \(unos 600 px\) durante el 100 % del clip/
    )
    expect(r.aviso.length).toBeLessThanOrEqual(320)
    expect(seriousWarning(r.aviso)).toBe(true)
    expect(warningKey(r.aviso)).toBe(warningKey(emptyBands(clip(9, [4, 44]), 9, 0.25, { height: 1920 })!.aviso))
  })
  it('no avisa si el contenido ocupa el alto, si el hueco dura poco o en fundidos lisos', () => {
    expect(emptyBands(clip(6, [4, 60]), 6)).toBeNull()
    expect(emptyBands(clip(2.5, [4, 40]), 2.5)).toBeNull()
    // Un plano de 4 s dentro de un clip de 13 s: sugerencia sin bloquear (no dice «vacío»).
    const bytes = new Uint8Array(52 * 4096)
    bytes.set(clip(9, [4, 60]))
    bytes.set(clip(4, [4, 40]), 36 * 4096)
    const minor = emptyBands(bytes, 13)!
    expect(minor.aviso).toMatch(/^9–13 s: franja sin contenido en la parte inferior/)
    expect(seriousWarning(minor.aviso)).toBe(false)
    expect(emptyBands(clip(6, [0, 0]), 6)).toBeNull()
    // Un hueco del 25 % no es un fallo en horizontal (plano centrado) y sí en vertical; uno del 40 % sí lo es.
    expect(emptyBands(clip(6, [4, 46]), 6, 0.25, { width: 1920, height: 1080 })).toBeNull()
    expect(emptyBands(clip(6, [4, 46]), 6, 0.25, { width: 1080, height: 1920 })).not.toBeNull()
    expect(emptyBands(clip(6, [4, 36]), 6, 0.25, { width: 1920, height: 1080 })).not.toBeNull()
  })
  it('mismo criterio proporcional en todos los formatos: un plano centrado no es un hueco, uno descentrado o vacío sí', () => {
    const vertical = { width: 1080, height: 1920 },
      square = { width: 1080, height: 1080 },
      landscape = { width: 1920, height: 1080 }
    // Tarjeta centrada en el 40 % del alto: márgenes simétricos del 30 %.
    expect(emptyBands(clip(6, [19, 45]), 6, 0.25, square)).toBeNull()
    expect(emptyBands(clip(6, [19, 45]), 6, 0.25, landscape)).toBeNull()
    // En 9:16 esos márgenes miden más de un tercio del ancho: sigue siendo un lienzo vacío.
    expect(emptyBands(clip(6, [19, 45]), 6, 0.25, vertical)?.grave).toBe(true)
    // El mismo bloque pegado arriba deja vacía la mitad inferior en cualquier formato.
    for (const format of [vertical, square, landscape]) {
      const r = emptyBands(clip(6, [4, 30]), 6, 0.25, format)!
      expect(r.grave).toBe(true)
      expect(r.aviso).toContain('parte inferior')
    }
    // Hueco interior entre dos bloques de un cuarto del alto.
    const split = (rows: [number, number][]) => {
      const bytes = clip(6, rows[0]!),
        other = clip(6, rows[1]!)
      for (let i = 0; i < bytes.length; i++) if (other[i] === 230) bytes[i] = 230
      return bytes
    }
    expect(
      emptyBands(
        split([
          [4, 22],
          [40, 60]
        ]),
        6,
        0.25,
        landscape
      )?.aviso
    ).toContain('el centro')
    expect(
      emptyBands(
        split([
          [4, 22],
          [40, 60]
        ]),
        6,
        0.25,
        square
      )?.aviso
    ).toContain('el centro')
    // Un cuadro realmente vacío (un renglón centrado, menos de un tercio del alto) sigue avisando en todos.
    for (const format of [vertical, square, landscape]) expect(emptyBands(clip(6, [28, 36]), 6, 0.25, format)?.grave).toBe(true)
  })
})

it('un video entero de texto sin ninguna forma se avisa sin bloquear; con una sola escena dibujada, no', () => {
  const bare = { texts: 2, shapes: 0 }
  const note = frame.textOnlyNote([null, bare, bare, bare, bare])
  expect(note).toContain('no hay ninguna ilustración, forma ni imagen')
  expect(note).toContain('Si el pedido no es solo tipográfico')
  expect(seriousWarning(note)).toBe(false)
  expect(frame.textOnlyNote([bare, bare, bare, { texts: 1, shapes: 3 }])).toBe('')
  expect(frame.textOnlyNote([bare, bare])).toBe('')
})

it('un círculo y un texto en todo el clip tampoco son una ilustración; una foto o una escena, sí', () => {
  const single = { texts: 1, shapes: 1, pictures: 0 }
  const note = frame.textOnlyNote([single, single, { texts: 1, shapes: 0 }, single])
  expect(note).toContain('una sola figura simple')
  expect(note).toContain('tipográfico o minimalista')
  expect(seriousWarning(note)).toBe(false)
  expect(frame.textOnlyNote([single, single, single, { texts: 1, shapes: 1, pictures: 1 }])).toBe('')
  expect(frame.textOnlyNote([single, single, single, { texts: 1, shapes: 2 }])).toBe('')
})

it('una escena sin texto cuenta: las fotos intercaladas entre títulos son imágenes del video', () => {
  const title = { texts: 1, shapes: 0, pictures: 0 }
  const four = [title, title, title, title]
  expect(frame.textOnlyNote([...four, { texts: 0, shapes: 2, pictures: 1 }])).toBe('')
  expect(frame.textOnlyNote([...four, { texts: 0, shapes: 5, pictures: 0 }])).toBe('')
  // Un instante vacío o sin medir no aporta imágenes ni sustituye a los cuatro con texto.
  const blank = { texts: 0, shapes: 0, pictures: 0 }
  expect(frame.textOnlyNote([...four, blank, null])).toContain('no hay ninguna ilustración')
  expect(frame.textOnlyNote([title, title, title, blank, blank])).toBe('')
})

it('el worker entrega a la nota todos los instantes, también los que no tienen texto', () => {
  const worker = read('render-worker.mjs')
  expect(worker).toContain('scenes.push(designSample(review.design))')
  expect(worker).toContain('textOnlyNote(scenes)')
  const sample = new Function(read('inspect-frame.mjs') + ';return designSample')() as (design: unknown) => unknown
  expect(sample({ font: 0, area: 0.9, texts: 0, shapes: 1, pictures: 1, ajeno: 'x' })).toEqual({
    font: 0,
    area: 0.9,
    texts: 0,
    shapes: 1,
    pictures: 1
  })
  expect(sample(undefined)).toBeNull()
})
