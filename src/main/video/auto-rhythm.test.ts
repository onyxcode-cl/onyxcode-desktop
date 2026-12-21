import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Window } from 'happy-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The worker sends just this function to Chromium. No GSAP installation is required for the unit tests.
const source = readFileSync(join(__dirname, '../../../resources/video/auto-rhythm.mjs'), 'utf8')
const refine = new Function(source.replace('export function', 'return function'))() as () => { entradas: number; listas: number }

beforeEach(() => {
  const dom = new Window()
  vi.stubGlobal('window', dom)
  vi.stubGlobal('document', dom.document)
  vi.stubGlobal('Element', dom.Element)
  vi.stubGlobal('getComputedStyle', dom.getComputedStyle.bind(dom))
})
afterEach(() => vi.unstubAllGlobals())

function scene() {
  document.body.innerHTML = `
    <main data-composition-id="main" data-height="1920" data-width="1080" data-duration="30">
      <section data-start="10" data-duration="5">
        <h1 style="top:240px">Tu jardín</h1>
        <svg><path /></svg>
        <p style="top:1200px">Planta al sol</p>
      </section>
      <article>
        <b>Variedades</b>
        <div>1. Chile</div><p>Picante</p>
        <div>2. Albahaca</div><p>Aromática</p>
        <div>3. Tomate</div><p>Rojo</p>
      </article>
    </main>`
  const panel = document.querySelector('article')!
  const footer = document.querySelector('section p')!
  const entry = { startAt: { opacity: 0 }, opacity: 1 }
  function tween(target: object, start: number, vars: object = entry) {
    return {
      targets: () => (Array.isArray(target) ? target : [target]),
      startTime: (time?: number) => (start = time ?? start),
      duration: () => 0.5,
      endTime: () => start + 0.5,
      vars
    }
  }
  const heading = tween(document.querySelector('h1')!, 10.2)
  const stroke = tween(document.querySelector('path')!, 11.9, { strokeDashoffset: 0 })
  const caption = tween(footer, 12.3)
  const enter = tween(panel, 17)
  const exit = tween(panel, 23.3, { opacity: 0 })
  const tweens = [heading, stroke, caption, enter, exit]
  const fromTo = vi.fn((item: Element, begin: object, end: { duration: number }, at: number) => {
    tweens.push(tween(item, at, { startAt: begin, ...end }))
  })
  const main = {
    time: () => 0,
    paused: () => true,
    duration: () => 30,
    getChildren: (_nested: boolean, includeTweens: boolean) => (includeTweens ? tweens : []),
    fromTo
  }
  Object.assign(window, { __timelines: { main } })
  return { tween, tweens, fromTo, heading, stroke, caption, enter, exit, panel, footer, main }
}

it('adelanta la entrada inferior y su trazo sin mover el título, los cortes ni el texto', () => {
  const { heading, stroke, caption, enter, exit } = scene()
  const original = document.body.innerHTML
  expect(refine().entradas).toBe(2)
  expect(heading.startTime()).toBe(10.2)
  expect(stroke.startTime()).toBeGreaterThan(heading.startTime())
  expect(stroke.startTime()).toBeLessThan(caption.startTime())
  expect(caption.startTime()).toBeGreaterThan(11.5)
  expect(caption.startTime()).toBeLessThan(12)
  expect([enter.startTime(), exit.startTime()]).toEqual([17, 23.3])
  expect(document.body.innerHTML).toBe(original)
})

it('revela la lista por grupos, conserva la primera fila y reserva tiempo de lectura al final', () => {
  const { fromTo, exit } = scene()
  expect(refine().listas).toBe(1)
  const calls = fromTo.mock.calls
  expect(calls.map(([el]) => el.textContent)).toEqual(['Picante', '2. Albahaca', 'Aromática', '3. Tomate', 'Rojo'])
  const [first, title, detail] = calls
  expect(first![1]).toEqual({ opacity: 0 })
  expect(first![2]).toMatchObject({ opacity: 1 })
  expect(first![3]).toBeCloseTo(17.4)
  expect(detail![3] - title![3]).toBeCloseTo(0.4)
  const last = calls.at(-1)!
  expect(last[3] + last[2].duration).toBeLessThan(exit.startTime() - 1.5)
  expect(refine()).toEqual({ entradas: 0, listas: 0 })
})

it('acota la entrada vertical al espacio libre y respeta capas que ya tienen transformaciones', () => {
  const { panel, fromTo } = scene()
  Object.defineProperty(panel, 'clientHeight', { value: 356 })
  Array.from(panel.children).forEach((el, i) => {
    Object.defineProperties(el, { offsetParent: { value: panel }, offsetTop: { value: 50 * i }, offsetHeight: { value: 40 } })
    ;(el as HTMLElement).style.transform = i === 2 ? 'rotate(4deg)' : 'none'
  })
  expect(refine().listas).toBe(1)
  const calls = fromTo.mock.calls
  expect(calls[0]![1]).toEqual({ opacity: 0 })
  expect(calls[1]![1]).toEqual({ opacity: 0, y: 8 })
  expect(calls[1]![2]).toMatchObject({ opacity: 1, y: 0 })
  expect(calls.at(-1)![1]).toEqual({ opacity: 0, y: 14 })
})

it.each(['audio', 'video', 'div data-composition-src="scene.html"'])('respeta composiciones con %s', (tag) => {
  scene()
  document.body.insertAdjacentHTML('beforeend', '<' + tag + '>')
  expect(refine()).toEqual({ entradas: 0, listas: 0 })
})

it('evita adelantar contenido que espera callbacks o efectos del mismo objeto', () => {
  const { tween, tweens, footer, caption } = scene()
  tweens.push(tween({}, 11, { onUpdate: vi.fn() }))
  expect(refine().entradas).toBe(0)
  tweens.splice(5, 1, tween(footer, 13, { rotation: 5 }))
  expect(refine().entradas).toBe(0)
  expect(caption.startTime()).toBe(12.3)
})

it('adelanta el pie sin comprimir un panel que ya tiene su propia secuencia de entrada', () => {
  const { tween, tweens, stroke, caption } = scene()
  document.querySelector('section')!.insertAdjacentHTML('beforeend', '<div><p>Sembrar</p><p>Regar</p></div>')
  const entries = Array.from(document.querySelectorAll('section div p'), (p, i) => tween(p, 11 + i))
  tweens.push(...entries)
  expect(refine().entradas).toBe(1)
  expect(caption.startTime()).toBeLessThan(12)
  expect(stroke.startTime()).toBe(11.9)
  expect(entries.map((t) => t.startTime())).toEqual([11, 12])
})

it('preserva listas animadas, textos largos y tiempos insuficientes', () => {
  const { panel, tween, tweens, exit } = scene()
  tweens.push(tween(panel.lastElementChild!, 18))
  expect(refine().listas).toBe(0)
  tweens.pop()
  panel.lastElementChild!.textContent = 'Texto largo '.repeat(12)
  expect(refine().listas).toBe(0)
  panel.lastElementChild!.textContent = 'Rojo'
  exit.startTime(19)
  expect(refine().listas).toBe(0)
})

it('no retoca una captura intermedia, un reloj personalizado ni párrafos independientes', () => {
  const { main, panel, caption } = scene()
  main.time = () => 1
  expect(refine()).toEqual({ entradas: 0, listas: 0 })
  main.time = () => 0
  Object.assign(window, { lazunoxFrame: vi.fn() })
  expect(refine()).toEqual({ entradas: 0, listas: 0 })
  Object.assign(window, { lazunoxFrame: undefined })
  caption.startTime(11)
  panel.innerHTML = '<p>Uno</p><p>Dos</p><p>Tres</p>'
  expect(refine()).toEqual({ entradas: 0, listas: 0 })
})
