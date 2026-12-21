import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Window } from 'happy-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Use the worker's actual serialized function. happy-dom has no layout engine, so supply
// line rectangles that respond to width, wrapping, positioning and a GSAP entrance.
const source = readFileSync(join(__dirname, '../../../resources/video/auto-layout.mjs'), 'utf8')
const refineLayout = new Function(source.replace('export function', 'function') + ';return refineLayout')() as () => number

let stage: HTMLElement
const widths = new WeakMap<HTMLElement, () => number>()
function layer(style: string, text: string, textWidth = 120, tag = 'p', parent = stage) {
  const el = document.createElement(tag)
  el.textContent = text
  el.style.cssText = 'position:absolute;left:60px;top:300px;width:960px;font-size:40px;opacity:1;' + style
  parent.appendChild(el)
  const w = () => parseFloat(el.style.width)
  const measured = () => (el.matches('h1') ? textWidth * (parseFloat(el.style.fontSize) / 100) : textWidth)
  const lines = () => (el.style.whiteSpace === 'nowrap' ? 1 : Math.ceil(measured() / w()))
  Object.defineProperties(el, {
    offsetParent: { value: parent },
    offsetLeft: { get: () => parseFloat(el.style.left) },
    offsetTop: { get: () => parseFloat(el.style.top) },
    offsetWidth: { get: w },
    offsetHeight: { get: () => parseFloat(el.style.height) || lines() * 52 },
    clientWidth: { get: w },
    scrollWidth: { get: () => (el.style.whiteSpace === 'nowrap' ? Math.max(w(), measured()) : w()) }
  })
  el.getBoundingClientRect = () => new DOMRect(el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight)
  widths.set(el, measured)
  return el
}
beforeEach(() => {
  const dom = new Window()
  vi.stubGlobal('window', dom)
  vi.stubGlobal('document', dom.document)
  vi.stubGlobal('DOMRect', dom.DOMRect)
  vi.stubGlobal('getComputedStyle', (el: HTMLElement) => ({
    position: el.style.position || 'static',
    display: el.style.display || 'block',
    direction: 'ltr',
    transform: el.style.transform || 'none',
    transitionDuration: '0s',
    animationName: 'none',
    backgroundImage: el.style.backgroundImage || 'none',
    left: el.style.left,
    top: el.style.top,
    width: el.style.width,
    fontSize: el.style.fontSize,
    whiteSpace: el.style.whiteSpace,
    opacity: el.style.opacity
  }))
  stage = document.createElement('main')
  Object.assign(stage.dataset, { compositionId: 'main', width: '1080', height: '1920' })
  stage.getBoundingClientRect = () => new DOMRect(0, 0, Number(stage.dataset.width), Number(stage.dataset.height))
  document.body.appendChild(stage)
  vi.spyOn(document, 'createRange').mockImplementation(() => {
    let el: HTMLElement
    return {
      selectNodeContents(n: Node) {
        el = n.parentElement!
      },
      getClientRects() {
        const text = widths.get(el)!()
        const max = el.style.whiteSpace === 'nowrap' ? text : el.offsetWidth
        return Array.from(
          { length: Math.ceil(text / max) },
          (_, i) => new DOMRect(el.offsetLeft, el.offsetTop + i * 52, Math.min(max, text - i * max), 52)
        )
      }
    } as unknown as Range
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('encuadre automático para video vertical', () => {
  it('ajusta un título indivisible aunque la animación de fondo tenga muchos pasos y respeta títulos ya sanos', () => {
    const bar = layer('top:1400px', '', 0, 'div')
    const main = { getChildren: () => Array(1100).fill({ vars: { scaleY: 0.5 }, targets: () => [bar] }) }
    Object.assign(window, { __timelines: { main } })
    const column = layer('left:90px;width:900px;top:540px', '', 0, 'section')
    const style = 'position:static;left:90px;width:900px;top:540px;font-size:100px;white-space:nowrap'
    const title = layer(style, 'Arquitectura', 1050, 'h1', column)
    const normal = layer(style, 'Breve', 350, 'h1', column)
    expect(refineLayout()).toBe(1)
    expect(title.style.fontSize).toBe('85px')
    expect(normal.style.fontSize).toBe('100px')
    expect(refineLayout()).toBe(0)
  })
  it('no encoge en exceso ni modifica títulos que siguen fuera del área segura', () => {
    const column = layer('left:90px;width:900px;top:540px', '', 0, 'section')
    const style = 'position:static;left:90px;width:900px;top:540px;font-size:100px;white-space:nowrap'
    layer(style, 'Palabramuylarga', 1600, 'h1', column)
    layer(style + ';top:60px', 'Arquitectura', 1050, 'h1', column)
    const before = stage.innerHTML
    expect(refineLayout()).toBe(0)
    expect(stage.innerHTML).toBe(before)
  })
  it('corrige el margen de textos en escenas aún transparentes, sin mover una entrada GSAP ni repetir la corrección', () => {
    const title = layer('opacity:0;transform:matrix(1,0,0,1,0,40)', 'Un titular', 460)
    const caption = layer('top:1740px;left:130px', 'Cierre')
    const transform = title.style.transform
    expect(refineLayout()).toBe(2)
    expect(title.style.left).toBe('90px')
    expect(title.style.transform).toBe(transform)
    expect(title.style.opacity).toBe('0')
    expect(caption.offsetTop + caption.offsetHeight).toBe(1720)
    expect(refineLayout()).toBe(0)
  })
  it('redistribuye un pie largo sin cambiar el texto, tipografía ni tamaño de letra', () => {
    const caption = layer('top:1550px;white-space:nowrap;', 'Un mensaje en dos líneas', 1020)
    expect(refineLayout()).toBe(1)
    expect(caption.textContent).toBe('Un mensaje en dos líneas')
    expect(caption.offsetHeight).toBe(104)
    expect(caption.style.fontSize).toBe('40px')
    expect(caption.offsetLeft + caption.offsetWidth).toBe(990)
  })
  it('revierte la propuesta si el salto de línea tapa otro bloque o si el texto no cabe', () => {
    layer('white-space:nowrap', 'Mensaje', 1000)
    layer('top:370px;left:200px;width:500px', 'Subtítulo')
    layer('top:1000px;height:52px;white-space:nowrap', 'Mensaje', 1200)
    const before = stage.innerHTML
    expect(refineLayout()).toBe(0)
    expect(stage.innerHTML).toBe(before)
  })
  it('no desplaza texto asociado a una captura ni etiquetas dentro de un zoom de cámara', () => {
    layer('left:20px;top:260px;height:180px', '', 0, 'img')
    layer('', 'Indicador')
    const camera = layer('left:0;top:0;width:1080px;height:1920px;transform:matrix(2,0,0,2,0,0)', '', 0, 'section')
    layer('top:600px', 'Dentro de cámara', 320, 'p', camera)
    const before = stage.innerHTML
    expect(refineLayout()).toBe(0)
    expect(stage.innerHTML).toBe(before)
  })
  it('respeta la cámara aunque su escala inicial sea neutra y distingue la escena sin zoom', () => {
    const scene = layer('left:0;top:0;width:1080px;height:1920px', '', 0, 'section')
    const label = layer('', 'Indicador', 260, 'p', scene)
    const main = { getChildren: () => [{ vars: { scale: 1.4 }, targets: () => [scene] }] }
    Object.assign(window, { __timelines: { main } })
    expect(refineLayout()).toBe(0)
    expect(label.offsetLeft).toBe(60)
    Object.assign(window, { __timelines: {} })
    expect(refineLayout()).toBe(1)
    expect(label.offsetLeft).toBe(90)
  })
  it('admite un título si una imagen pequeña oculta coincide con otra escena', () => {
    layer('left:390px;top:320px;width:180px;height:180px;opacity:0', '', 0, 'img')
    const title = layer('', 'Titular', 790)
    expect(refineLayout()).toBe(1)
    expect(title.offsetLeft).toBe(90)
  })
  it('preserva los márgenes intencionales de una escena sana y los formatos horizontales', () => {
    const title = layer('left:120px', 'Mensaje')
    expect(refineLayout()).toBe(0)
    title.style.left = '60px'
    Object.assign(stage.dataset, { width: '1920', height: '1080' })
    expect(refineLayout()).toBe(0)
    expect(title.style.left).toBe('60px')
  })
})
