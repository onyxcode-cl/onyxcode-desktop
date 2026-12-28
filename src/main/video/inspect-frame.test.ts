import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Window } from 'happy-dom'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { contentWarnings, seriousWarning } from './content-review'
import { qualityComposition } from './fixtures/quality'
import { repairAdvice, warningCategory } from './refinement'

// Executes the exact browser function shipped with the worker, without a separate copy of its algorithm.
const source = readFileSync(join(__dirname, '../../../resources/video/inspect-frame.mjs'), 'utf8').replace(/export function /g, 'function ')
const previewAtEnd = new Function(source + ';return previewAtEnd')() as (times: number[], duration: number) => number[]
it('reparte la vista automática por el clip real sin duplicar cuadros en los clips cortos', () => {
  expect(previewAtEnd([], 15)).toEqual([0, 150 / 30, 299 / 30, 449 / 30])
  expect(previewAtEnd([], 1 / 30)).toEqual([0])
  expect(previewAtEnd([], 3 / 30)).toEqual([0, 1 / 30, 2 / 30])
  expect(previewAtEnd([], 120).at(-1)).toBe(3599 / 30)
})
it('el cierre representa el último fotograma y los instantes posteriores siguen fuera de rango', () => {
  expect(previewAtEnd([0, 14.96, 15, 15, 15.01], 15)).toEqual([0, 14.96, 449 / 30, 449 / 30, 15.01])
  expect(previewAtEnd([120], 120)).toEqual([3599 / 30])
  expect(previewAtEnd([0.01], 0.01)).toEqual([0])
  expect(previewAtEnd([1.01], 1.01)).toEqual([1])
})
const {
  conflictingIds,
  applyFrameClock,
  inspectFrame,
  colorVariation,
  needsSmallerFrames,
  measureMotion,
  layoutHint,
  transitionSamples,
  encodedEmptyFrames
} = new Function(
  source +
    ';return {conflictingIds,applyFrameClock,inspectFrame,colorVariation,needsSmallerFrames,measureMotion,layoutHint,transitionSamples,encodedEmptyFrames}'
)() as {
  conflictingIds: () => string[]
  applyFrameClock: (data: { time: number; js: boolean; css: boolean }) => void
  encodedEmptyFrames: (bytes: Uint8Array) => { time: number; message: string }[]
  measureMotion: (
    bytes: Uint8Array,
    duration: number
  ) => { porcentajeQuieto: number; tramos: { inicio: number; fin: number }[]; aviso: string | null }
  transitionSamples: () => number[]
  inspectFrame: (size: { width: number; height: number }) => {
    issues: string[]
    details: { message: string; selector: string; excess?: Partial<Record<'left' | 'right' | 'top' | 'bottom', number>> }[]
    visibleText: number
    unreadData: number
    coverage: number
    lowerText: number
  }
  needsSmallerFrames: (sizes: number[]) => boolean
  colorVariation: (rgb: Uint8Array) => number
  layoutHint: (bytes: Uint8Array, duration: number) => string | null
}
beforeEach(() => {
  const dom = new Window()
  vi.stubGlobal('document', dom.document)
  vi.stubGlobal('window', dom)
  vi.stubGlobal('Element', dom.Element)
  vi.stubGlobal('DOMRect', dom.DOMRect)
  vi.stubGlobal('getComputedStyle', dom.getComputedStyle.bind(dom))
})
it('detecta colisiones entre definiciones SVG y formas sin mezclar otros documentos ni emitir atributos arbitrarios', () => {
  document.body.innerHTML = `<div id="unico"></div><div data-composition-id="main">
    <svg><defs><linearGradient id="tinta"></linearGradient></defs><path id="tinta"></path></svg>
    <span id="unico"></span><div id="tinta"></div><p id="dato privado"></p><i id="dato privado"></i>
    <section></section></div>`
  document.querySelector('section')!.attachShadow({ mode: 'open' }).innerHTML = '<p id="unico"></p>'
  expect(conflictingIds()).toEqual(['tinta'])
  document.querySelector('svg')!.remove()
  expect(conflictingIds()).toEqual([])
})
function scene(kind: Parameters<typeof qualityComposition>[0]) {
  document.write(qualityComposition(kind).replace(/<script[\s\S]*?<\/script>/g, ''))
  const rect = (el: Element): DOMRect => {
    const style = (el as HTMLElement).style
    const parent = el.parentElement?.closest('section')
    const x = parseFloat(style.left) || 0,
      y = parseFloat(style.top) || 0
    return new DOMRect(x + (parent ? 90 : 0), y + (parent ? 220 : 0), parseFloat(style.width) || 1080, parseFloat(style.height) || 1920)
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
  document.elementsFromPoint = (x, y) =>
    [...document.querySelectorAll('*')].reverse().filter((e) => {
      const r = rect(e)
      return r.left <= x && r.right >= x && r.top <= y && r.bottom >= y
    })
  return () => inspectFrame({ width: 1080, height: 1920 })
}
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
describe('reloj de la captura', () => {
  it('sincroniza CSS y JavaScript en segundos absolutos, también cuando se vuelve atrás', () => {
    const draw = vi.fn()
    const animation = { pause: vi.fn(), currentTime: 0 }
    Object.assign(window, { lazunoxFrame: draw })
    Object.assign(document, { getAnimations: () => [animation] })
    for (const time of [0, 3.25, 1, 3.25]) {
      applyFrameClock({ time, js: true, css: true })
      expect(draw).toHaveBeenLastCalledWith(time)
      expect(animation.currentTime).toBe(time * 1000)
    }
    expect(animation.pause).toHaveBeenCalledTimes(4)
    applyFrameClock({ time: 2, js: false, css: false })
    expect(draw).toHaveBeenCalledTimes(4)
    expect(animation.currentTime).toBe(3250)
  })
  it('diagnostica un callback ausente o asíncrono en vez de codificar el cuadro anterior', () => {
    const seek = () => applyFrameClock({ time: 0, js: true, css: false })
    expect(seek).toThrow('función')
    Object.assign(window, { lazunoxFrame: async () => {} })
    expect(seek).toThrow('síncrona')
  })
})
describe('revisión automática de composiciones', () => {
  it('una composición limpia no genera avisos', () => expect(scene('clean')().issues).toEqual([]))
  it('cuenta los textos con datos que no llega a leer en un instante; los que no tienen datos no ocupan sitio', () => {
    const review = scene('clean')
    const section = document.querySelector('section')!
    const add = (text: string): void => {
      const row = document.createElement('p')
      row.textContent = text
      section.append(row)
    }
    expect(review().unreadData).toBe(0)
    for (const name of ['uno', 'dos', 'tres']) add('texto ' + name)
    for (let i = 0; i < 42; i++) add('$' + (1000 + i))
    const full = review()
    expect(full.details.filter((d) => d.message.startsWith('@video-text:'))).toHaveLength(40)
    expect(full.unreadData).toBe(2)
  })
  it('avisa de texto fuera del lienzo y de su caja', () => {
    const review = scene('overflow')
    const el = document.querySelector('p')!
    Object.defineProperties(el, { clientWidth: { value: 100 }, scrollWidth: { value: 900 } })
    expect(review().issues.join(' ')).toContain('se sale de su caja')
    expect(review().issues.join(' ')).toContain('área segura')
    expect(review().details.find((d) => d.message.includes('área segura'))?.excess).toEqual({ right: 310 })
  })
  it('mide cada borde desde el renglón más alejado y redondea hacia fuera sin descontar la tolerancia', () => {
    const review = scene('narrow')
    vi.mocked(document.createRange).mockReturnValueOnce({
      selectNodeContents: () => {},
      getClientRects: () => [new DOMRect(71.5, 175.75, 725, 62), new DOMRect(400, 260, 620.25, 70)]
    } as unknown as Range)
    const { details } = review()
    expect(details.find((d) => d.message.includes('área segura'))?.excess).toEqual({ left: 19, right: 31, top: 25 })
    expect(details.find((d) => d.message.includes('su caja'))?.excess).toEqual({ left: 29, right: 41 })
  })
  it.each([1080, 1920])('en %i×1080 respeta el margen de 54 px e ignora diferencias menores a la tolerancia', (width) => {
    scene('narrow')
    const title = document.querySelector('p')!
    title.style.left = '44px'
    title.style.top = '970px'
    const { details } = inspectFrame({ width, height: 1080 })
    expect(details.find((d) => d.message.includes('área segura'))?.excess).toEqual({ bottom: 44 })
  })
  it('detecta texto recortado por un contenedor durante una transición', () => {
    const review = scene('clean')
    const section = document.querySelector('section') as HTMLElement
    section.style.overflowX = 'hidden'
    section.style.overflowY = 'hidden'
    section.style.height = '40px'
    expect(review().issues.join(' ')).toContain('queda recortado por su contenedor')
    expect(review().details.find((d) => d.message.includes('recortado'))?.excess).toEqual({ bottom: 100 })
  })
  it('detecta textos tapándose y un adorno encima con pointer-events:none', () => {
    const review = scene('overlap')()
    expect(review.issues.join(' ')).toContain('"HORARIO" queda tapado')
    expect(document.querySelector('div div')?.getAttribute('style')).toContain('pointer-events: none')
  })
  it('detecta también un adorno dentro del elemento que contiene el texto', () => {
    const review = scene('overlap')
    const [label, second] = document.querySelectorAll('p')
    second.remove()
    const cover = document.querySelector('div div') as HTMLElement
    cover.style.height = '80px'
    label.appendChild(cover)
    expect(review().issues.join(' ')).toContain('"HORARIO" queda tapado')
  })
  // «Alimento (glucosa)» con una burbuja «O₂» opaca encima se leía «imento (glucosa)» hasta el final del video.
  it.each([
    ['etiqueta opaca sobre dos letras', 'left:80px;top:60px;width:90px;height:90px;background-color:rgb(255, 255, 255)', true],
    ['velo translúcido', 'left:80px;top:60px;width:90px;height:90px;background-color:rgba(255, 255, 255, 0.4)', false],
    ['etiqueta casi invisible', 'left:80px;top:60px;width:90px;height:90px;background-color:rgb(255, 255, 255);opacity:0.2', false],
    ['viñeta más angosta que una letra', 'left:95px;top:60px;width:24px;height:90px;background-color:rgb(255, 165, 0)', false],
    ['línea fina que tacha', 'left:80px;top:98px;width:300px;height:5px;background-color:rgb(255, 0, 0)', false],
    ['tarjeta que roza el pie de las letras', 'left:80px;top:125px;width:300px;height:90px;background-color:rgb(255, 255, 255)', false]
  ])('letras escondidas en un renglón largo: %s', (_, css, hidden) => {
    const review = scene('clean')
    const stage = document.querySelector('[data-composition-id]')!
    stage.innerHTML = '<p style="position:absolute;left:100px;top:70px;width:800px;height:60px;font-size:48px">Alimento (glucosa)</p>'
    const label = document.createElement('div')
    label.id = 'o2'
    label.style.cssText = 'position:absolute;pointer-events:none;' + css
    stage.append(label)
    const text = review().issues.join(' ')
    if (hidden) expect(text).toContain('"Alimento (glucosa)" queda tapado en parte por otro elemento (#o2)')
    else expect(text).not.toContain('tapado')
    expect(label.style.pointerEvents).toBe('none')
  })
  // Las cajas ya traen la escala aplicada y font-size no: el ancho de una eme se mide con lo que se ve.
  const label = (width: number, css = '') =>
    `<div id="o2" style="position:absolute;left:80px;top:60px;width:${width}px;height:90px;background-color:rgb(255, 255, 255);${css}"></div>`
  const line = '<p style="position:absolute;left:100px;top:70px;width:400px;height:60px;font-size:48px">Alimento (glucosa)</p>'
  const wrap = (css: string, html: string) => `<div style="${css}">${html}</div>`
  it.each([
    ['filtro que la hace invisible', line + label(90, 'filter:opacity(0)'), false],
    ['filtro en porcentaje junto a otra función', line + label(90, 'filter:blur(1px) opacity(20%)'), false],
    ['filtro invisible en un ancestro', line + wrap('filter:opacity(0)', label(90)), false],
    ['opacidad y filtro que juntos la dejan en un velo', line + wrap('opacity:0.7', label(90, 'filter:opacity(0.7)')), false],
    ['filtro que no la vuelve transparente', line + label(90, 'filter:brightness(0.9) opacity(1)'), true],
    ['tarjeta entera invisible por filtro', line + label(700, 'filter:opacity(0)'), false],
    ['a media escala, dos letras', wrap('transform:matrix(0.5, 0, 0, 0.5, 0, 0)', line + label(55)), true],
    ['media escala repartida en dos ancestros', wrap('transform:matrix(0.7, 0, 0, 0.7, 0, 0)', wrap('scale:0.7', line + label(55))), true],
    ['sin escala, menos de una eme', line + label(55), false],
    ['al doble de escala, menos de una eme', wrap('transform:matrix(2, 0, 0, 2, 0, 0)', line + label(90)), false]
  ])('letras escondidas según lo que se ve: %s', (_, html, hidden) => {
    const review = scene('clean')
    document.querySelector('[data-composition-id]')!.innerHTML = html
    const text = review().issues.join(' ')
    if (hidden) expect(text).toContain('"Alimento (glucosa)" queda tapado en parte por otro elemento (#o2)')
    else expect(text).not.toContain('tapado')
  })
  it('en una escena montada en un shadow root cuentan el filtro y la escala de fuera', () => {
    const review = scene('clean')
    const stage = document.querySelector('[data-composition-id]')!
    const mount = (css: string, html: string) => {
      stage.innerHTML = wrap(css, '<section></section>')
      const root = stage.querySelector('section')!.attachShadow({ mode: 'open' })
      root.innerHTML = html
      const inside = [...root.querySelectorAll('*')].reverse()
      Object.assign(root, {
        elementsFromPoint: (x: number, y: number) =>
          inside.filter((e) => {
            const r = e.getBoundingClientRect()
            return r.left <= x && r.right >= x && r.top <= y && r.bottom >= y
          })
      })
      return review().issues.join(' ')
    }
    expect(mount('transform:matrix(0.5, 0, 0, 0.5, 0, 0)', line + label(55))).toContain('tapado en parte por otro elemento (#o2)')
    expect(mount('', line + label(55))).not.toContain('tapado')
    expect(mount('', line + label(90))).toContain('tapado en parte')
    expect(mount('filter:opacity(0)', line + label(90))).not.toContain('tapado')
  })
  it('el borde de un marco reducido tapa lo que mide en pantalla', () => {
    const review = scene('clean')
    const frame =
      '<div style="position:absolute;left:90px;top:60px;width:420px;height:80px;border:36px solid red;background-color:rgba(0, 0, 0, 0)"></div>'
    const show = (css: string) => {
      document.querySelector('[data-composition-id]')!.innerHTML = wrap(css, line + frame)
      return review().issues.join(' ')
    }
    expect(show('')).toContain('tapado')
    expect(show('transform:matrix(0.25, 0, 0, 0.25, 0, 0)')).not.toContain('tapado')
  })
  it('detecta contenido en una franja angosta', () => {
    const review = scene('narrow')()
    expect(review.coverage).toBeLessThan(0.1)
    expect(review.issues.join(' ')).toContain('espacio vacío')
  })
  it('un vacío entre escenas carece de texto y tiene poca variación; una imagen contrastada no es vacía', () => {
    const review = scene('gap')
    ;(document.querySelector('section') as HTMLElement).style.opacity = '0'
    expect(review().visibleText).toBe(0)
    expect(colorVariation(new Uint8Array(768).fill(42))).toBe(0)
    expect(colorVariation(new Uint8Array(768).map((_, i) => (i % 2 ? 255 : 0)))).toBeGreaterThan(100)
  })
})

describe('índices de listas en el DOM', () => {
  function captions() {
    const review = scene('clean')
    return (html: string) => {
      document.querySelector('section')!.innerHTML = html
      return review()
        .details.filter((d) => d.message.startsWith('@video-text:'))
        .map((d) => d.message + ' [' + d.selector + ']')
    }
  }

  it.each(['.', ' ·', ')'])('distingue marcadores %s entre descripciones, también durante la entrada gradual', (symbol) => {
    const read = captions()
    const items = ['Remoja el arroz.', 'Añade los huevos.', 'Sirve caliente.'].map(
      (title, i) => `<div class="line">${i + 1}${symbol} ${title}</div><div>Descripción.</div>`
    )
    const stages = items.flatMap((_, i) => read('<div>Ejemplo</div>' + items.slice(0, i + 1).join('') + '<div>¿Cuánto tiempo?</div>'))
    expect(stages).toHaveLength(3)
    expect(contentWarnings(stages, 'Video de recetas')).toEqual([])
    expect(contentWarnings(read(items.join('') + '<div>Listo en 10 minutos</div>'), 'Video de recetas')).toHaveLength(1)
  })

  it('reconoce insignias de pasos y mantiene las cantidades del título y la explicación', () => {
    const read = captions()
    const row = (n: number, title: string, sub: string) =>
      `<div class="row" id="p${n}"><div class="num">${n}</div><div>${title}</div><div>${sub}</div></div>`
    const one = row(1, 'Tu situación', '¿Dónde estás?')
    const two = row(2, 'Tu tarea', '¿Qué necesitas?')
    const three = row(3, 'Tu formato', '¿Cómo lo quieres?')
    const stages = [...read(one), ...read(one + two), ...read(one + two + three)]
    expect(stages).toHaveLength(6)
    expect(contentWarnings(stages, 'Reel explicativo')).toEqual([])
    expect(contentWarnings(read(one + two + row(3, 'Tu formato', 'Dame 3 ejemplos')), 'Reel explicativo')).toHaveLength(1)
    expect(
      contentWarnings(read(row(1, 'Millón de usuarios', 'En marzo') + row(2, 'Millones de descargas', 'En abril')), 'Reel')
    ).toHaveLength(2)
  })

  it.each([
    '<div>1. Ejemplo</div><div style="display:none">2. Oculto</div>',
    '<div>1. Ejemplo</div><div>3. Otro</div>',
    '<div>1.5 litros</div><div>2.5 litros</div>',
    '<div>1.000 €</div><div>2.000 €</div>',
    '<div>1. Precio $300</div><div>2. Fin</div>',
    '<div>1. Tarifa</div><div>2. Ahorra 30 %</div>',
    '<div>1. Calle Mayor 15</div><div>2. Salida</div>',
    '<div>1. Desde las 8:00</div><div>2. Reserva</div>',
    '<div>1 botella</div><div>2 tazas</div>',
    '<div>1. Aplica 1.5 gramos</div><div>2. Mezcla</div>'
  ])('mantiene la alerta si hay datos o falta una secuencia visible en %s', (html) => {
    expect(contentWarnings(captions()(html), 'Reel explicativo')).toHaveLength(1)
  })
})

it('cada adjunto entra en los 256 KiB del motor, aunque el total sea pequeño', () => {
  expect(needsSmallerFrames([256 * 1024, 240000, 200000])).toBe(false)
  expect(needsSmallerFrames([256 * 1024 + 1])).toBe(true)
  expect(needsSmallerFrames([300000, 240000, 200000])).toBe(true)
  expect(needsSmallerFrames(Array(6).fill(600000))).toBe(true)
  expect(needsSmallerFrames([2100000])).toBe(true)
})

it('distingue animación repetitiva de cambios de plano y omite clips cortos o sin detalle', () => {
  const samples = (variable: boolean) =>
    Uint8Array.from({ length: 61 * 4096 }, (_, i) => {
      const frame = Math.floor(i / 4096)
      const y = Math.floor((i % 4096) / 64)
      const start = variable ? 3 + (Math.floor(frame / 15) % 4) * 14 : 45
      return y >= start && y < start + 8 && (i + frame) % 4 < 2 ? 210 : 20
    })
  const fixed = samples(false)
  expect(measureMotion(fixed, 15).aviso).toBeNull()
  expect(layoutHint(fixed, 15)).toContain('mismas zonas')
  expect(layoutHint(samples(true), 15)).toBeNull()
  expect(layoutHint(fixed.subarray(0, 25 * 4096), 6)).toBeNull()
  expect(layoutHint(new Uint8Array(fixed.length), 15)).toBeNull()
})

it('mide tiempo quieto, ignora pausas breves y avisa con sus tramos', () => {
  const frames = (values: number[]) => Uint8Array.from(values.flatMap((v) => Array(4096).fill(v)))
  expect(measureMotion(frames(Array(17).fill(42)), 4)).toMatchObject({ porcentajeQuieto: 100, tramos: [{ inicio: 0, fin: 4 }] })
  expect(measureMotion(frames(Array(17).fill(42)), 4).aviso).toContain('movimiento continuo')
  expect(measureMotion(frames(Array.from({ length: 17 }, (_, i) => (i % 2 ? 255 : 0))), 4).aviso).toBeNull()
  expect(measureMotion(frames([0, 0, 0, 255, 255, 255, 0, 0, 0]), 2).porcentajeQuieto).toBe(0)
  // A single long hold warns even below the percentage threshold.
  const values = Array.from({ length: 41 }, (_, i) => (i < 13 ? 0 : i % 2 ? 255 : 0))
  expect(measureMotion(frames(values), 10).aviso).toContain('0–3 s')
})
it('muestrea .clip, solapamientos y la mitad de tweens cortos', () => {
  document.write('<div class="clip" data-start="0" data-duration="4.4"></div><div class="clip" data-start="3.8" data-duration="4.2"></div>')
  Object.assign(window, {
    __timelines: { main: { globalTime: () => 0.04, getChildren: () => [{ duration: () => 0.6, globalTime: (t: number) => 3.84 + t }] } }
  })
  const times = transitionSamples()
  expect(times.some((t) => Math.abs(t - 4.1) < 0.001)).toBe(true)
  expect(times).toContain(2.2)
})

it('avisa desde 2 s quietos fuera del cierre; permite los últimos 1,5 s y las pausas de las referencias', () => {
  const frames = (duration: number, start: number, end: number) =>
    Uint8Array.from(
      Array.from({ length: duration * 4 + 1 }, (_, i) => Array(4096).fill(i >= start * 4 && i <= end * 4 ? 42 : i % 2 ? 255 : 0)).flat()
    )
  expect(measureMotion(frames(15, 6, 8), 15).aviso).not.toBeNull()
  expect(measureMotion(frames(15, 12.75, 15), 15).aviso).toBeNull()
  expect(measureMotion(frames(15, 6, 7.75), 15).aviso).toBeNull()
})
it('muestrea cada décima antes y después de TODOS los cortes, aun con muchas escenas', () => {
  document.write(Array.from({ length: 12 }, (_, i) => `<div class="clip" data-start="${i * 5}" data-duration="5"></div>`).join(''))
  const times = transitionSamples()
  for (const boundary of [5, 30, 55]) for (let i = -5; i <= 5; i++) expect(times).toContain(boundary + i / 10)
})
it('detecta una tarjeta vacía aunque su fondo tenga mucho contraste', () => {
  const review = scene('clean')
  for (const p of document.querySelectorAll('p')) (p as HTMLElement).style.opacity = '0'
  expect(review().issues.join(' ')).toContain('tarjeta sin contenido visible')
})

it('muestra típica de voseo avisa con corrección condicional; tú no genera aviso', () => {
  const review = scene('clean')
  const label = document.querySelector('p')!
  for (const text of ['Vení a probarlo', 'Pasá', 'Probalo', 'Tenés café']) {
    label.textContent = text
    expect(review().issues.join(' ')).toContain('si la persona no lo usó')
  }
  label.textContent = 'Ven a probarlo'
  expect(review().issues.join(' ')).not.toContain('voseo')
})
it('un set y un cambio breve se revisan cuadro a cuadro aunque no tengan .clip', () => {
  Object.assign(window, {
    __timelines: {
      main: {
        globalTime: () => 8,
        getChildren: () => [
          { duration: () => 0, globalTime: () => 13.3 },
          { duration: () => 0.3, globalTime: (t: number) => 13.3 + t }
        ]
      }
    }
  })
  const times = transitionSamples()
  for (let f = 159; f <= 167; f++) expect(times).toContain(f / 30)
})
it('MP4: detecta incluso un único cuadro vacío, con tiempo absoluto y sin depender de segundos pedidos', () => {
  const textured = Uint8Array.from({ length: 768 }, (_, i) => (i % 2 ? 255 : 0))
  const bytes = new Uint8Array(768 * 180)
  for (let i = 0; i < 180; i++) bytes.set(textured, i * 768)
  bytes.fill(42, 159 * 768, 162 * 768)
  expect(encodedEmptyFrames(bytes)).toEqual([
    { time: 5.3, message: 'MP4 final: cuadro casi vacío entre 5.30 y 5.40 s (poca variación de color)' }
  ])
  expect(() => encodedEmptyFrames(new Uint8Array(1))).toThrow('incompleta')
})

it('una fotografía a pantalla completa detrás del texto cuenta como contenido, sin texto tapado', () => {
  const review = scene('clean')
  const stage = document.querySelector('[data-composition-id]')!
  const image = document.createElement('img')
  image.setAttribute('aria-hidden', 'true')
  image.setAttribute('style', 'position:absolute;left:0;top:0;width:1080px;height:1920px')
  stage.prepend(image)
  expect(review().issues.join(' ')).not.toContain('tapado')
  expect(review().coverage).toBe(1)
})

it('el cierre a pantalla completa solo tapa cuando empieza a pintar, aunque tenga texto oculto dentro', () => {
  const review = scene('clean')
  const closing = document.createElement('div')
  closing.id = 'closing'
  closing.style.cssText = 'position:absolute;inset:0;width:1080px;height:1920px;pointer-events:none'
  closing.innerHTML = '<div style="opacity:0">Cierre</div>'
  document.querySelector('[data-composition-id]')!.append(closing)
  for (const color of ['rgba(11, 18, 32, 0)', 'rgba(11,18,32,0.0)', 'rgb(11 18 32 / 0%)']) {
    closing.style.backgroundColor = color
    expect(review().issues.join(' '), color).not.toContain('tapado')
  }
  for (const color of ['rgba(11, 18, 32, 0.01)', 'rgb(11 18 32 / 72%)', 'rgb(11, 18, 0)']) {
    closing.style.backgroundColor = color
    expect(review().issues.join(' '), color).toContain('tapado por otro elemento (#closing)')
  }
  expect(closing.style.pointerEvents).toBe('none')
})

it('el fondo de alfa cero no oculta un degradado opaco ni un borde que sí cubre el texto', () => {
  const review = scene('clean')
  const border = document.createElement('div')
  border.style.cssText =
    'position:absolute;left:40px;top:40px;width:820px;height:100px;border:2px solid red;background-color:rgba(11,18,32,0)'
  document.querySelector('section')!.append(border)
  expect(review().issues.join(' ')).not.toContain('tapado')
  // happy-dom descarta los degradados con rgba(). Inyecta la serialización de Chrome solo en esta propiedad.
  const computed = getComputedStyle
  let image = 'linear-gradient(rgba(11, 18, 32, 0), rgb(0, 0, 0))'
  vi.stubGlobal('getComputedStyle', (el: Element) => {
    const style = computed(el)
    return el === border
      ? new Proxy(style, { get: (target, key) => (key === 'backgroundImage' ? image : Reflect.get(target, key)) })
      : style
  })
  expect(review().issues.join(' ')).toContain('tapado')
  image = 'linear-gradient(rgba(11, 18, 32, 0), rgba(11, 18, 32, 0.5))'
  expect(review().issues.join(' ')).not.toContain('tapado')
  border.style.borderTop = '75px solid red'
  expect(review().issues.join(' ')).toContain('tapado')
  border.style.borderTop = '2px solid red'
  image = 'none'
  border.style.backgroundColor = 'red'
  expect(review().issues.join(' ')).toContain('tapado')
})
it('un scrollHeight tipográfico mayor que line-height sin recorte no es desbordamiento', () => {
  const review = scene('clean')
  const p = document.querySelector('p')!
  Object.defineProperties(p, { clientHeight: { value: 100 }, scrollHeight: { value: 120 } })
  expect(review().issues.join(' ')).not.toContain('se sale de su caja')
})

it('una escena sin texto no se llena por una barra de progreso o un aro hueco', () => {
  const review = scene('gap')
  ;(document.querySelector('section') as HTMLElement).style.opacity = '0'
  const stage = document.querySelector('[data-composition-id]')!
  const decoration = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  decoration.setAttribute('aria-hidden', 'true')
  decoration.setAttribute('style', 'position:absolute;left:240px;top:1180px;width:600px;height:600px')
  const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
  circle.setAttribute('style', 'fill:none;stroke:red;width:560px;height:560px')
  decoration.append(circle)
  stage.append(decoration)
  const bar = document.createElement('div')
  bar.setAttribute('style', 'position:absolute;left:0;top:0;width:600px;height:12px;background:red')
  stage.append(bar)
  expect(review().coverage).toBe(0)
  expect(review().issues.join(' ')).toContain('cuadro casi vacío')
})
it('un contenedor completamente recortado con clip-path no aporta texto ni cobertura', () => {
  const review = scene('clean')
  ;(document.querySelector('section') as HTMLElement).style.clipPath = 'inset(100% 0% 0% 0%)'
  expect(review().visibleText).toBe(0)
  expect(review().coverage).toBe(0)
})
it('tolera unos píxeles junto al margen recomendado sin ocultar desbordamientos reales', () => {
  const review = scene('clean')
  ;(document.querySelector('p') as HTMLElement).style.left = '-4px'
  expect(review().issues.join(' ')).not.toContain('área segura')
  ;(document.querySelector('p') as HTMLElement).style.left = '-60px'
  expect(review().issues.join(' ')).toContain('área segura')
})

it('un SVG a pantalla completa con un círculo arriba mide la figura y no el viewport transparente', () => {
  const review = scene('gap')
  ;(document.querySelector('section') as HTMLElement).style.opacity = '0'
  const stage = document.querySelector('[data-composition-id]')!
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('style', 'position:absolute;left:0;top:0;width:1080px;height:1920px')
  const circle = document.createElementNS(svg.namespaceURI!, 'circle')
  circle.setAttribute('style', 'position:absolute;left:200px;top:300px;width:660px;height:660px;fill:gold')
  svg.append(circle)
  stage.append(svg)
  expect(review().coverage).toBeCloseTo(660 / 1520)
})

it('un adorno tipográfico que asoma por el borde no es un texto cortado; una cifra o una palabra sí', () => {
  const review = scene('clean')
  const p = document.querySelector('p') as HTMLElement
  p.style.left = '-60px'
  for (const text of ['✦', '★ ★', '→', '🎈']) {
    p.textContent = text
    expect(review().issues.join(' ')).not.toContain('área segura')
  }
  for (const text of ['#1', '$', '★ Oferta', '7']) {
    p.textContent = text
    expect(review().issues.join(' ')).toContain('área segura')
  }
})

describe('dibujo cortado por el marco de su propio svg', () => {
  const draw = (frame: string, shape: string, extra = ''): string => {
    const review = scene('clean')
    const stage = document.querySelector('[data-composition-id]')!
    stage.insertAdjacentHTML(
      'beforeend',
      `<svg id="nave" style="position:absolute;left:600px;top:700px;width:300px;height:500px;${frame}">${extra}<g id="cuerpo"><polygon style="position:absolute;${shape}"></polygon></g></svg>`
    )
    return review()
      .details.filter((d) => /cortado por el borde de su propio <svg>/.test(d.message))
      .map((d) => `${d.selector} ${JSON.stringify(d.excess)}`)
      .join()
  }
  it('avisa cuando la figura sube por encima del svg y se corta en el aire', () => {
    expect(draw('', 'left:650px;top:500px;width:200px;height:400px')).toBe('#nave {"top":200}')
  })
  it('no avisa si el svg deja ver lo que sale o la figura cabe', () => {
    expect(draw('overflow:visible', 'left:650px;top:500px;width:200px;height:400px')).toBe('')
    expect(draw('', 'left:650px;top:710px;width:200px;height:400px')).toBe('')
  })
  it('no avisa si el svg es una ventana con fondo ni si la figura ya salió entera', () => {
    expect(draw('background-color:rgb(20, 30, 40)', 'left:650px;top:500px;width:200px;height:400px')).toBe('')
    expect(draw('', 'left:650px;top:100px;width:200px;height:400px')).toBe('')
  })
  it('no avisa de un fondo a pantalla completa que la cámara desplaza', () => {
    const fondo = 'left:-30px;top:30px;width:1080px;height:1920px'
    expect(draw(fondo, 'left:-200px;top:-90px;width:1500px;height:400px')).toBe('')
  })
  it('no avisa de una viñeta cuyo fondo es una figura que llena el svg', () => {
    const fondo = '<rect style="position:absolute;left:600px;top:700px;width:300px;height:500px"></rect>'
    expect(draw('', 'left:650px;top:500px;width:200px;height:400px', fondo)).toBe('')
  })
  it('es informativo: aconseja sin impedir exportar', () => {
    const aviso = '9.5–11 s: el dibujo queda cortado por el borde de su propio <svg>; haz visible lo que sobresale de ese svg [#nave]'
    expect(seriousWarning(aviso)).toBe(false)
    expect(warningCategory(aviso)).toBe('visibilidad')
    expect(repairAdvice([aviso])?.join()).toContain('overflow:visible')
  })
})

it('un círculo de relleno tenue de fondo no llena el alto útil', () => {
  const review = scene('gap')
  ;(document.querySelector('section') as HTMLElement).style.opacity = '0'
  const stage = document.querySelector('[data-composition-id]')!
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('style', 'width:1080px;height:1920px')
  const circle = document.createElementNS(svg.namespaceURI!, 'circle')
  circle.setAttribute('style', 'width:900px;height:1600px;fill:gold;fill-opacity:.12')
  svg.append(circle)
  stage.append(svg)
  expect(review().coverage).toBe(0)
})

it('recorre subcomposiciones en shadow DOM y respeta la visibilidad de su anfitrión', () => {
  const review = scene('gap')
  ;(document.querySelector('section') as HTMLElement).style.opacity = '0'
  const host = document.createElement('div')
  host.style.cssText = 'width:1080px;height:1920px'
  document.querySelector('[data-composition-id]')!.append(host)
  const shadow = host.attachShadow({ mode: 'open' })
  shadow.innerHTML = '<p style="position:absolute;left:100px;top:500px;width:800px;height:100px">Subcomposición visible</p>'
  expect(review().visibleText).toBe(1)
  expect(review().coverage).toBeCloseTo(100 / 1520)
  host.style.opacity = '0'
  expect(review().visibleText).toBe(0)
  expect(review().coverage).toBe(0)
})

it('un path abierto sin superficie de relleno no aporta su gran caja rotada a la cobertura', () => {
  const review = scene('gap')
  ;(document.querySelector('section') as HTMLElement).style.opacity = '0'
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('style', 'width:900px;height:1500px;fill:black')
  Object.defineProperties(path, {
    getBBox: { value: () => ({ x: 0, y: 0, width: 900, height: 1500 }) },
    isPointInFill: { value: () => false }
  })
  vi.stubGlobal(
    'DOMPoint',
    class {
      constructor(
        public x: number,
        public y: number
      ) {}
    }
  )
  document.querySelector('[data-composition-id]')!.append(path)
  expect(review().coverage).toBe(0)
})

it('mide solo la parte de cada renglón dentro del área inferior segura', () => {
  const review = scene('gap')
  ;(document.querySelector('section') as HTMLElement).style.opacity = '0'
  const title = document.createElement('div')
  title.style.cssText = 'position:absolute;left:90px;top:900px;width:900px;height:250px'
  title.textContent = 'El resultado'
  document.querySelector('[data-composition-id]')!.append(title)
  expect(review().lowerText).toBeCloseTo(190 / 760)
  title.style.top = '1725px'
  expect(review().lowerText).toBe(0)
})

it('mide el apoyo visual inferior sin contar una tarjeta con texto como producto', () => {
  const review = scene('gap')
  ;(document.querySelector('section') as HTMLElement).style.opacity = '0'
  const stage = document.querySelector('[data-composition-id]')!
  const product = document.createElement('div')
  product.style.cssText = 'position:absolute;left:200px;top:420px;width:700px;height:700px;background:gold'
  stage.append(product)
  const lower = () => (review() as ReturnType<typeof review> & { lowerCoverage: number }).lowerCoverage
  expect(lower()).toBeCloseTo(160 / 1920)
  product.style.top = '900px'
  expect(lower()).toBeCloseTo(640 / 1920)
  product.textContent = 'Una tarjeta de texto'
  expect(lower()).toBe(0)
})
// En un video entregado, los pies «Lleva tu botella…» cruzaban el borde inferior de su tarjeta y «comprada» el derecho, sin aviso:
// cada texto cabía en su propio elemento, nada lo recortaba y todo quedaba dentro del lienzo.
describe('texto que cruza el borde de su tarjeta', () => {
  const card = 'left:100px;top:400px;width:440px;height:500px;'
  const border = 'border:3px solid rgba(126, 230, 200, 0.55);'
  const inside = 'left:130px;top:460px;width:300px;height:80px'
  const low = 'left:130px;top:850px;width:300px;height:80px'
  const right = 'left:300px;top:460px;width:300px;height:80px'
  it.each([
    ['pie que cruza el borde inferior', card + border, low, true],
    ['palabra que cruza el borde derecho', card + border, right, true],
    ['tarjeta de fondo pleno sin borde', card + 'background-color:rgb(20, 90, 80);', low, true],
    ['texto dentro de su tarjeta', card + border, inside, false],
    ['texto puesto entero fuera, como el pie de un círculo', card + border, 'left:130px;top:920px;width:300px;height:80px', false],
    ['caja sin borde ni fondo a la vista', card, low, false],
    ['borde casi invisible', card + 'border:3px solid rgba(126, 230, 200, 0.1);', low, false],
    ['una sola línea divisoria', card + 'border-top:3px solid rgb(126, 230, 200);', low, false],
    ['franja de lado a lado', 'left:0;top:0;width:1080px;height:880px;background-color:rgb(20, 90, 80);', low, false],
    [
      'fondo de escena casi completo',
      'left:20px;top:0;width:1040px;height:1740px;' + border,
      'left:130px;top:1700px;width:300px;height:80px',
      false
    ],
    [
      'degradado recortado a las letras',
      card + 'background-color:rgb(20, 90, 80);background-clip:text;-webkit-background-clip:text;',
      low,
      false
    ]
  ])('%s', (_name, cardStyle, textStyle, expected) => {
    const review = scene('clean')
    const stage = document.querySelector('[data-composition-id]')!
    stage.innerHTML = `<div style="${cardStyle}"><p style="font-size:30px;color:white;${textStyle}">Lleva tu botella</p></div>`
    expect(review().issues.some((i) => i.includes('se sale de su caja'))).toBe(expected)
  })
  it('un rótulo a caballo del borde se mide contra su propio fondo', () => {
    const review = scene('clean')
    document.querySelector('[data-composition-id]')!.innerHTML =
      `<div style="${card + border}"><p style="font-size:30px;color:white;background-color:rgb(200, 30, 60);${low}">Lleva tu botella</p></div>`
    expect(review().issues.join(' ')).not.toContain('se sale de su caja')
  })
})
// La planta de una guía estaba dibujada con cajas de CSS dentro de su tarjeta y la revisión pidió cuatro veces rellenar una tarjeta «vacía».
describe('tarjeta con un dibujo de CSS y su texto todavía oculto', () => {
  const box = (left: number, top: number, width: number, height: number, extra = 'background-color:rgb(201, 124, 92);'): string =>
    `<i style="left:${left}px;top:${top}px;width:${width}px;height:${height}px;${extra}"></i>`
  const pot = [box(400, 1100, 240, 40), box(420, 1140, 200, 140), box(510, 900, 14, 200), box(400, 950, 115, 60)]
  it.each([
    ['maceta de cuatro piezas que se tocan', pot.join(''), false],
    ['sin dibujo', '', true],
    ['un filete y una burbuja sueltos', box(120, 820, 800, 6) + box(800, 1200, 120, 120), true],
    ['tres adornos separados', box(120, 820, 60, 60) + box(500, 820, 60, 60) + box(800, 1200, 120, 120), true],
    ['piezas casi transparentes', pot.join('').replaceAll('rgb(201, 124, 92)', 'rgba(201, 124, 92, 0.1)'), true],
    ['tres puntos minúsculos juntos', box(500, 1000, 10, 10) + box(510, 1000, 10, 10) + box(520, 1000, 10, 10), true]
  ])('%s', (_name, drawing, empty) => {
    const review = scene('clean')
    document.querySelector('[data-composition-id]')!.innerHTML =
      `<div style="left:100px;top:800px;width:880px;height:700px;background-color:rgb(250, 250, 245)">${drawing}` +
      '<p style="left:400px;top:1150px;width:200px;height:60px;font-size:40px;opacity:0">:)</p></div>'
    expect(review().issues.some((i) => i.includes('tarjeta sin contenido visible'))).toBe(empty)
  })
})
