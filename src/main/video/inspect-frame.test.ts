import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Window } from 'happy-dom'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { qualityComposition } from './fixtures/quality'

// Executes the exact browser function shipped with the worker, without a separate copy of its algorithm.
const source = readFileSync(join(__dirname, '../../../resources/video/inspect-frame.mjs'), 'utf8').replace(/export function /g, 'function ')
const { inspectFrame, colorVariation, needsSmallerFrames, measureMotion, transitionSamples, encodedEmptyFrames } = new Function(
  source + ';return {inspectFrame,colorVariation,needsSmallerFrames,measureMotion,transitionSamples,encodedEmptyFrames}'
)() as {
  encodedEmptyFrames: (bytes: Uint8Array) => { time: number; message: string }[]
  measureMotion: (
    bytes: Uint8Array,
    duration: number
  ) => { porcentajeQuieto: number; tramos: { inicio: number; fin: number }[]; aviso: string | null }
  transitionSamples: () => number[]
  inspectFrame: (size: { width: number; height: number }) => { issues: string[]; visibleText: number; coverage: number }
  needsSmallerFrames: (sizes: number[]) => boolean
  colorVariation: (rgb: Uint8Array) => number
}
beforeEach(() => {
  const dom = new Window()
  vi.stubGlobal('document', dom.document)
  vi.stubGlobal('window', dom)
  vi.stubGlobal('Element', dom.Element)
  vi.stubGlobal('DOMRect', dom.DOMRect)
  vi.stubGlobal('getComputedStyle', dom.getComputedStyle.bind(dom))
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
describe('revisión automática de composiciones', () => {
  it('una composición limpia no genera avisos', () => expect(scene('clean')().issues).toEqual([]))
  it('avisa de texto fuera del lienzo y de su caja', () => {
    const review = scene('overflow')
    const el = document.querySelector('p')!
    Object.defineProperties(el, { clientWidth: { value: 100 }, scrollWidth: { value: 900 } })
    expect(review().issues.join(' ')).toContain('se sale de su caja')
    expect(review().issues.join(' ')).toContain('área segura')
  })
  it('detecta texto recortado por un contenedor durante una transición', () => {
    const review = scene('clean')
    const section = document.querySelector('section') as HTMLElement
    section.style.overflowX = 'hidden'
    section.style.overflowY = 'hidden'
    section.style.height = '40px'
    expect(review().issues.join(' ')).toContain('queda recortado por su contenedor')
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

it('cada adjunto entra en los 256 KiB del motor, aunque el total sea pequeño', () => {
  expect(needsSmallerFrames([256 * 1024, 240000, 200000])).toBe(false)
  expect(needsSmallerFrames([256 * 1024 + 1])).toBe(true)
  expect(needsSmallerFrames([300000, 240000, 200000])).toBe(true)
  expect(needsSmallerFrames(Array(6).fill(600000))).toBe(true)
  expect(needsSmallerFrames([2100000])).toBe(true)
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

it('un borde hueco sobre texto no lo tapa; una superficie opaca sí', () => {
  const review = scene('clean')
  const border = document.createElement('div')
  border.setAttribute('style', 'position:absolute;left:40px;top:40px;width:820px;height:100px;border:2px solid red')
  document.querySelector('section')!.append(border)
  expect(review().issues.join(' ')).not.toContain('tapado')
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
