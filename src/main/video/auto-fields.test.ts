import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Window } from 'happy-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

function workerFunction(file: string) {
  const source = readFileSync(join(__dirname, '../../../resources/video', file + '.mjs'), 'utf8')
  return new Function(source.replace('export function', 'return function'))()
}
const fields = workerFunction('auto-fields') as (hide: boolean) => { campos: number; selectores: number }
const focus = workerFunction('auto-focus') as (spans: { inicio: number; fin: number }[]) => number
beforeEach(() => {
  const dom = new Window()
  vi.stubGlobal('window', dom)
  vi.stubGlobal('document', dom.document)
  vi.stubGlobal('getComputedStyle', (el: HTMLElement) => ({
    position: 'absolute',
    whiteSpace: 'pre-wrap',
    fontSize: '20px',
    transform: 'none',
    scale: 'none',
    overflow: el.id === 'screen' ? 'hidden' : 'visible',
    backgroundColor: el.style.backgroundColor
  }))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function screen() {
  document.body.innerHTML =
    '<main data-composition-id="main" data-width="1080" data-height="1920" data-duration="8"><div id="screen"><img><div style="background-color:rgb(8,8,8)"></div><div data-lazunox-input></div></div></main>'
  const stage = document.querySelector('main')!
  const card = document.getElementById('screen')!
  const [img, back, field] = Array.from(card.children) as HTMLElement[]
  function rect(el: HTMLElement, x: number, y: number, w: number, h: number) {
    Object.defineProperties(el, {
      offsetLeft: { value: x },
      offsetTop: { value: y },
      offsetParent: { value: el.parentElement },
      offsetWidth: { value: w },
      offsetHeight: { value: h }
    })
  }
  rect(stage, 0, 0, 1080, 1920)
  rect(card, 90, 420, 900, 620)
  rect(img, 0, 0, 900, 620)
  rect(back, 95, 196, 605, 38)
  rect(field, 100, 200, 600, 0)
  Object.defineProperties(img, { naturalWidth: { value: 900 }, naturalHeight: { value: 620 } })
  const pixels = new Uint8ClampedArray(600 * 110 * 4)
  for (let i = 0; i < pixels.length; i += 4) pixels.set([20, 30, 40, 255], i)
  const paint = (left: number, top: number, right: number, bottom: number) => {
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) pixels.set([255, 255, 255, 255], (600 * y + x) * 4)
  }
  paint(455, 57, 538, 69)
  paint(555, 50, 585, 80)
  const ctx = { drawImage: vi.fn(), getImageData: () => ({ data: pixels }) }
  const canvas = Object.getPrototypeOf(document.createElement('canvas'))
  vi.spyOn(canvas, 'getContext').mockReturnValue(ctx)
  const main = { duration: () => 8, paused: () => true, getChildren: () => [], fromTo: vi.fn() }
  Object.assign(window, { __timelines: { main } })
  return { card, field, back, ctx, pixels, main }
}

it('ajusta el fondo a la captura y conserva los controles sin una orden explícita', () => {
  const { card, back } = screen()
  expect(fields(false)).toEqual({ campos: 1, selectores: 0 })
  expect(back.style.backgroundColor).toMatch(/20,\s*30,\s*40/)
  expect(card.children).toHaveLength(3)
})
it('cubre la etiqueta separada del botón únicamente al pedirlo', () => {
  const { card } = screen()
  expect(fields(true)).toEqual({ campos: 1, selectores: 1 })
  const cover = (card.lastElementChild as HTMLElement).style
  expect(parseFloat(cover.left)).toBeLessThan(555)
  const end = parseFloat(cover.left) + parseFloat(cover.width)
  expect(end).toBeGreaterThan(638)
  expect(end).toBeLessThan(655)
})
it('evita intervenir en texturas, áreas ambiguas o píxeles inaccesibles', () => {
  const { ctx, pixels } = screen()
  for (let i = 0; i < pixels.length; i += 12) pixels[i] = 220
  expect(fields(true).campos).toBe(0)
  ctx.drawImage.mockImplementation(() => {
    throw Error('unavailable')
  })
  expect(fields(true).campos).toBe(0)
})
it('solo acerca una ventana reconocida con pausa suficiente y sin audio', () => {
  const { main } = screen()
  const still = [{ inicio: 1, fin: 3 }]
  expect(focus(still)).toBe(0)
  fields(false)
  expect(focus([{ inicio: 1, fin: 1.7 }])).toBe(0)
  expect(focus(still)).toBe(1)
  expect(main.fromTo).toHaveBeenCalledOnce()
  document.body.append(document.createElement('audio'))
  expect(focus(still)).toBe(0)
})
