import { readFileSync } from 'node:fs'
import { join, posix, win32 } from 'node:path'
import { runInNewContext } from 'node:vm'
import { Window } from 'happy-dom'
import { describe, expect, it } from 'vitest'
import { bakerySample, cafeSample, pieceNames, pieceSample, productSample } from './fixtures/piezas'

const resource = join(__dirname, '../../../resources/video')
const source = readFileSync(join(resource, 'lazunox-piezas.js'), 'utf8')
const vendor = readFileSync(join(resource, 'vendor-assets.mjs'), 'utf8')
const vendorAsset = new Function('path', vendor.replace("import path from 'node:path'", '').replace('export ', '') + ';return vendorAsset')(
  posix
)

it.each([
  ['macOS', posix, '/app/resources/video', '/installed/node_modules'],
  ['Windows', win32, 'C:\app\resources\video', 'D:\installed\node_modules']
] as const)('sirve solo las bibliotecas exactas sin depender del separador de %s', (_platform, paths, resources, modules) => {
  expect(vendorAsset('composition/assets/vendor/lazunox-piezas.js', modules, resources, paths)).toBe(
    paths.join(resources, 'lazunox-piezas.js')
  )
  expect(vendorAsset('composition/assets/vendor/gsap.min.js', modules, resources, paths)).toBe(paths.join(modules, 'gsap/dist/gsap.min.js'))
  for (const rel of [
    'composition/assets/vendor/../pin.json',
    'composition/assets/vendor/pin.json',
    'composition/assets/vendor/lazunox-piezas.js/extra',
    'composition\\assets\\vendor\\lazunox-piezas.js'
  ])
    expect(vendorAsset(rel, modules, resources, paths)).toBeUndefined()
})
it('el worker usa el resolvedor probado y la licencia propia viaja junto al recurso', () => {
  const worker = readFileSync(join(resource, 'render-worker.mjs'), 'utf8')
  expect(worker).toContain("import { vendorAsset } from './vendor-assets.mjs'")
  expect(worker).toContain("file = vendorAsset(rel, modules, fileURLToPath(new URL('.', import.meta.url))) ?? file")
  expect(readFileSync(join(resource, 'lazunox-piezas.LICENSE.txt'), 'utf8')).toContain('MIT License')
})
it('no hay azar, reloj, callbacks de cuadro ni animaciones CSS', () => {
  expect(source).not.toMatch(
    /Math\.random|\bDate\b|requestAnimationFrame|setTimeout|setInterval|@keyframes|animation\s*:|onUpdate|onComplete/
  )
})

describe('todas las piezas agregan tweens a la línea de tiempo recibida', () => {
  for (const name of pieceNames)
    it(name, () => {
      const window = new Window()
      const html = pieceSample(name)
      window.document.body.innerHTML = html.slice(html.indexOf('<div id="main"'), html.indexOf('<script src='))
      const methods: unknown[][] = []
      const timeline = {
        fromTo: (...args: unknown[]) => {
          methods.push(args)
          return timeline
        },
        to: (...args: unknown[]) => {
          methods.push(args)
          return timeline
        }
      }
      const context = { window, document: window.document, getComputedStyle: window.getComputedStyle.bind(window) }
      runInNewContext(source, context)
      const api = (window as unknown as { LazunoxPiezas: Record<string, (tl: unknown, node: unknown, options: unknown) => unknown> })
        .LazunoxPiezas
      expect(Object.keys(api)).toEqual([...pieceNames])
      expect(Object.isFrozen(api)).toBe(true)
      const target = window.document.querySelector(name.startsWith('escena') ? '#main' : '#objeto')!
      expect(api[name]!(timeline, name === 'dorar' ? '#objeto' : target, { inicio: 1, duracion: 2, hasta: 25 })).toBe(target)
      expect(methods.length).toBeGreaterThan(0)
      expect(methods.every((args) => typeof args[args.length - 1] === 'number')).toBe(true)
      expect(methods.every((args) => !JSON.stringify(args.slice(1)).includes('"repeat":-1'))).toBe(true)
      expect(() => api[name]!(timeline, '#no-existe', {})).toThrow()
      expect(() => api[name]!(timeline, target, { duracion: -1 })).toThrow()
      window.happyDOM.abort()
    })
})
it('las tres muestras solo animan con piezas y tienen el contrato de 15 segundos', () => {
  for (const make of [bakerySample, cafeSample, productSample]) {
    const html = make()
    expect(html).toContain('data-duration="15"')
    expect(html).toContain('assets/vendor/lazunox-piezas.js')
    expect(html).not.toMatch(/tl\.(?:to|from|fromTo|set)\(|https?:|Math\.random|onUpdate/)
  }
})

it('el cuadro cero conserva el formato del contador y de la hora al construir la línea', () => {
  const window = new Window()
  window.document.body.innerHTML = '<div id="precio"></div><div id="hora"></div>'
  runInNewContext(source, { window, document: window.document, getComputedStyle: window.getComputedStyle.bind(window) })
  const api = (window as unknown as { LazunoxPiezas: Record<string, (...args: unknown[]) => unknown> }).LazunoxPiezas
  // El startAt de GSAP escribe el valor numérico antes del primer seek: el autor ve ya el formato final.
  const timeline = {
    fromTo: (target: { textContent: unknown }, from: { textContent?: unknown }) => {
      if (from.textContent !== undefined) target.textContent = from.textContent
    }
  }
  api.contador!(timeline, '#precio', { desde: 0, hasta: 2490, prefijo: '$' })
  api.reloj!(timeline, '#hora', { desde: 8, hasta: 20 })
  expect(window.document.querySelector('#precio')!.textContent).toBe('$0')
  expect(window.document.querySelector('[data-pieza="hora"]')!.textContent).toBe('8:00')
  window.happyDOM.abort()
})
