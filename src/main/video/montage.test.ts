import { runInNewContext } from 'node:vm'
import { Window } from 'happy-dom'
import { expect, it, vi } from 'vitest'
import { photoMontage } from './montage'
import { photoInputs } from './project-input'

const foto = 'assets/café central.jpg'
const photos = photoInputs([
  { origen: 'imagen:fotografia', destino: foto },
  { origen: 'https://photos.example.org/foto.jpg?token=privado', destino: 'assets/otra.jpg' }
])
const shot = { foto, duracion: 2 }
const make = (raw: unknown) => photoMontage(raw, photos, [1080, 1920])

it.each([
  [1920, 1080],
  [1080, 1920],
  [1080, 1080]
])('compone %i × %i con tiempos exactos, solo rutas locales y texto escapado', (width, height) => {
  const { duration, html } = photoMontage(
    [
      { ...shot, duracion: 31 / 30, titulo: 'Café & <b>té</b>', detalle: '</p><script>error()</script>', focoX: 0, focoY: 1 },
      { foto: 'assets/otra.jpg', duracion: 59 / 30 }
    ],
    photos,
    [width, height]
  )
  expect(duration).toBe(3)
  expect(html).toContain(`data-width="${width}" data-height="${height}" data-duration="3" data-fps="30"`)
  expect(html).toContain(`data-at="${31 / 30}"`)
  expect(html).toContain('src="assets/caf%C3%A9%20central.jpg"')
  expect(html).toContain('src="assets/otra.jpg"')
  expect(html).toContain('object-position:0% 100%')
  expect(html).toContain('object-position:50% 50%')
  expect(html).toContain('<h1>Café &amp; &lt;b&gt;té&lt;/b&gt;</h1>')
  expect(html).toContain('&lt;/p&gt;&lt;script&gt;error()&lt;/script&gt;')
  expect(html).not.toMatch(/https?:|privado|imagen:fotografia|<script>error|<b>/)
})

it('solo permite referenciar destinos declarados y validados, sin orígenes ni rutas arbitrarias', () => {
  for (const path of ['imagen:fotografia', photos[1]!.origen, '../assets/otra.jpg', '/foto.jpg', 'assets/ajena.jpg'])
    expect(() => make([{ ...shot, foto: path }])).toThrow(/destino/)
  for (const destino of ['assets/../otra.jpg', '/assets/otra.jpg', 'assets/foto.js', 'https://example.org/foto.jpg'])
    expect(() => photoInputs([{ origen: 'imagen:foto', destino }])).toThrow()
  expect(() => make([{ ...shot, html: '<p>extra</p>' }])).toThrow()
  expect(() => make([null])).toThrow()
  expect(() => make('texto')).toThrow()
})

it('acota el montaje a 12 planos, 120 segundos y duraciones positivas en cuadros completos', () => {
  expect(make(Array(12).fill({ ...shot, duracion: 10 })).duration).toBe(120)
  expect(() => make([])).toThrow()
  expect(() => make(Array(13).fill(shot))).toThrow()
  expect(() =>
    make([
      { ...shot, duracion: 119 },
      { ...shot, duracion: 31 / 30 }
    ])
  ).toThrow(/120/)
  for (const duracion of [0, -1, 29 / 30, 1.01, 121, NaN, Infinity, '2', null]) expect(() => make([{ ...shot, duracion }])).toThrow()
})

it('valida el foco, el tamaño y los controles del texto y permite omitirlo', () => {
  expect(make([shot]).html).not.toMatch(/<h1>|<p>/)
  for (const key of ['focoX', 'focoY'])
    for (const value of [-0.01, 1.01, NaN, Infinity, '0.1', null]) expect(() => make([{ ...shot, [key]: value }])).toThrow(/foco/)
  for (const invalid of [{ titulo: 'A'.repeat(59) }, { detalle: 'A'.repeat(85) }, { titulo: 'hola\n' }, { detalle: 123 }])
    expect(() => make([{ ...shot, ...invalid }])).toThrow(/texto/)
})

it('la cámara, el fundido y el texto se pueden muestrear fuera de orden, sin cargar recursos externos', () => {
  const { html, duration } = make([
    { ...shot, titulo: 'Vista' },
    { ...shot, foto: 'assets/otra.jpg' }
  ])
  const dom = new Window({ settings: { disableJavaScriptFileLoading: true, disableJavaScriptEvaluation: true } })
  try {
    const { document } = dom
    document.body.innerHTML = html.split('<body>')[1]!.split('<script')[0]!
    const script = html.split('<script>')[1]!.split('</script>')[0]!
    const timeline = { to: vi.fn() }
    const gsap = { timeline: vi.fn(() => timeline) }
    const window = {} as { lazunoxFrame: (t: number) => void; __timelines: { main: unknown } }
    runInNewContext(script, { document, window, gsap }, { timeout: 1000 })
    expect(gsap.timeline).toHaveBeenCalledWith({ paused: true })
    expect(window.__timelines.main).toBe(timeline)
    expect(timeline.to).toHaveBeenCalledWith({}, expect.objectContaining({ duration }), 0)
    const scenes = document.querySelectorAll('section')
    const images = document.querySelectorAll('img')
    const main = document.querySelector('main')!
    expect(() => window.lazunoxFrame(0)).toThrow(/Foto no disponible/)
    for (const image of images) Object.defineProperty(image, 'naturalWidth', { value: 1200 })
    const frame = (t: number) => {
      expect(window.lazunoxFrame(t)).toBeUndefined()
      return {
        visible: Array.from(scenes, (el) => el.style.visibility),
        scale: images[0]!.style.transform,
        shade: main.style.getPropertyValue('--shade')
      }
    }
    const first = frame(0)
    expect(first.visible).toEqual(['visible', 'hidden'])
    expect(first.shade).toBe('1')
    expect(frame(1).scale).not.toBe(first.scale)
    expect(frame(2).visible).toEqual(['visible', 'visible'])
    expect(Number(scenes[1]!.style.opacity)).toBeCloseTo(0.5)
    const last = frame(duration - 1 / 30)
    expect(last.visible).toEqual(['hidden', 'visible'])
    expect(last.shade).toBe('0')
    expect(frame(0)).toEqual(first)
  } finally {
    dom.happyDOM.abort()
  }
})
