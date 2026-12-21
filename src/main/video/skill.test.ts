import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { Window } from 'happy-dom'
import { expect, it } from 'vitest'
import { CHAT_PHOTOS_SERVER, DOCUMENTS_SERVER } from '@shared/documents-permissions'
import { validateSearch } from '../documents/free-images'
import { parseGraphics } from './graphics/score'
import { photoMontage } from './montage'
import { narrationInputs } from './narration'
import { photoInputs } from './project-input'

const dir = join(__dirname, '../../../resources/opencode/skills/video')
const skill = readFileSync(join(dir, 'SKILL.md'), 'utf8')
const animation = readFileSync(join(dir, 'references/animacion.md'), 'utf8')
const format = readFileSync(join(dir, 'references/formato.md'), 'utf8')
const sound = readFileSync(join(dir, 'references/sonido.md'), 'utf8')

function sampleAfter(text: string, heading: string) {
  const section = text.split(heading)[1]?.split('\n##')[0]
  const sample = section?.match(/```json\n([\s\S]+?)\n```/)?.[1]
  if (!sample) throw new Error('Falta el ejemplo JSON de ' + heading)
  return JSON.parse(sample)
}

it('la skill enseña el ciclo con las herramientas reales y reglas de calidad', () => {
  expect(skill).toMatch(/^---\nname: video\n/)
  expect(skill).toContain('video_cuadros')
  expect(skill).toContain('video_render')
  expect(skill).toContain('no inventes comandos')
  expect(skill).toContain('Nunca un cuadro vacío')
  // Medido en 34 MP4 reales (video-calidad/ronda5): primer cuadro liso, textos cruzados en fundidos y pies diminutos.
  expect(skill).toContain('el texto que sale se va antes de que entre otro en su zona')
  expect(skill).toContain('El cuadro 0 es la miniatura')
  expect(skill).toContain('Ningún texto bajo el mínimo, ni notas ni rótulos')
  expect(skill).toContain('Cada escena lleva un elemento visual')
  expect(skill).toContain('No entregues con avisos pendientes sin corregirlos o explicarlos')
  expect(skill).toContain('aceptar_avisos: true` únicamente si la persona pide expresamente')
  expect(skill).toContain('El audio de la persona tiene prioridad')
  expect(skill).toContain('video_musica_buscar')
  expect(skill).toContain('Una promo lleva música por defecto')
  expect(skill).toContain('URL HTTPS pública')
  expect(skill).toContain('No pongas créditos ni pies de foto')
})

it('la skill no manda a la CLI, Studio, servicios en línea ni telemetría', () => {
  const all = [
    skill,
    animation,
    ...['movimiento', 'estilo', 'historia', 'especificacion', 'cine', 'formato', 'revision', 'sonido', 'overlays'].map((f) =>
      readFileSync(join(dir, 'references', `${f}.md`), 'utf8')
    )
  ].join('\n')
  for (const banned of ['npx hyperframes', 'HeyGen', 'Framey', 'hyperframes-registry', 'telemetr']) expect(all).not.toContain(banned)
})

it('las guías citadas existen y hay aviso de licencia', () => {
  for (const ref of skill.matchAll(/references\/([a-z/]+\.md)/g)) expect(existsSync(join(dir, 'references', ref[1]!))).toBe(true)
  expect(readFileSync(join(dir, 'NOTICE.md'), 'utf8')).toContain('Apache')
})

it('incluye reglas breves para cualquier modelo: música, datos, idioma, personas y movimiento', () => {
  for (const rule of [
    'no descartes una pista por licencia',
    'licenciaFrase',
    'Días, precios, horarios y cifras: solo los que dio la persona',
    'español neutro',
    'Fotos sin personas reconocibles en primer plano',
    'Biblioteca opcional para promos',
    'movimiento continuo durante toda la escena',
    'entrada y salida con causa',
    'nueva_version: true',
    'Ejemplo completo: 15 s con piezas'
  ])
    expect(skill).toContain(rule)
})

it('solo usa una foto genérica para un tipo de producto sin identidad concreta', () => {
  expect(skill).toContain('busca 2–3 fotos del sujeto antes de componer')
  expect(skill).toContain('Una foto genérica sirve para ilustrar el tipo de producto')
  expect(skill).toContain('Nunca sustituyas una foto obligatoria por un dibujo o una foto genérica')
  expect(skill).toContain('«sin fotos», «sin internet» y «solo mis archivos»')
  expect(skill).toContain('No descartes los avisos de texto tapado o escena vacía')
  expect(skill).toContain('español neutro con «tú»')
  expect(skill).toContain('Por defecto compón a medida')
  expect(skill).toContain('planos')
  for (const guide of [skill, animation]) expect(guide).toContain('Reserva `grafica` para una plantilla solicitada')
  expect(skill).toContain('assets/vendor/lazunox-piezas.js')
  expect(skill).toContain('en una escena propia, no de fondo')
  expect(skill).toContain('Si el pedido trae horario, apertura o dirección')
  const example = skill.slice(skill.indexOf('## Ejemplo completo:'))
  for (const name of ['dorar', 'cartelAbierto', 'reloj', 'pinMapa']) expect(example).toContain('P.' + name + '(tl,')
  for (const value of [
    'todos los días',
    '8:00',
    '20:00',
    'Calle Lira',
    'DESDE 2014',
    'cada lunes',
    'VENTAS 2026',
    'de crecimiento en el año'
  ])
    expect(format).not.toContain(value)
})

it('las guías usan las herramientas de cada modo y la búsqueda real conserva el sujeto y las exclusiones', () => {
  for (const guide of [skill, format]) {
    for (const server of [CHAT_PHOTOS_SERVER, DOCUMENTS_SERVER]) {
      for (const action of ['buscar', 'ver', 'usar']) expect(guide).toContain(server + '_imagenes_' + action)
    }
    expect(guide).toContain('imagen:ID')
  }
  const search: Parameters<typeof validateSearch>[0] = sampleAfter(animation, '### Ejemplo de búsqueda')
  validateSearch(search)
  expect(search.uso).toBe('video')
  expect(search.requirements.realPhoto).toBe(true)
  expect(search.requirements.required).toContain(search.requirements.subject)
  expect(search.requirements.excluded).toContain('personas')
  expect(search.queries.every((query) => query.includes('Humboldt'))).toBe(true)
  expect(skill).toContain('Sin visión, solo para video')
  expect(skill).toContain('mode: "metadata"` después de `imagenes_ver` cuando el título identifica al sujeto exacto')
  expect(skill).toContain('No afirmes que viste la foto')
})

it('el montaje documentado pasa la validación real y genera la composición con la ruta local', () => {
  const request = sampleAfter(format, '### Montaje fotográfico')
  expect(Object.keys(request).sort()).toEqual(['formato', 'fotos', 'montaje', 'segundos'])
  expect(request.formato).toBe('horizontal')
  const photos = photoInputs(request.fotos)
  const { html, duration } = photoMontage(request.montaje, photos, [1920, 1080])
  expect(duration).toBe(6)
  expect(html).toContain(photos[0].destino)
  expect(html).not.toContain('imagen:ID')
  expect(request.segundos[0]).toBe(0)
  expect(request.segundos.at(-1)).toBeCloseTo(duration - 1 / 30)
})

it('valida los dos ejemplos de gráfica y los tiempos de la locución con el motor', () => {
  const simple = sampleAfter(animation, '## Gráfica animada')
  const layers = sampleAfter(format, '### Gráfica animada')
  for (const request of [simple, layers]) {
    expect(Object.keys(request).sort()).toEqual(['formato', 'grafica', 'segundos'])
    const { duration } = parseGraphics(request.grafica)
    expect(request.segundos[0]).toBe(0)
    expect(request.segundos.length).toBeLessThanOrEqual(6)
    expect(request.segundos.at(-1)).toBeCloseTo(duration - 1 / 30)
  }
  expect(parseGraphics(simple.grafica).scenes[0]?.layers).toMatchObject([{ tipo: 'recortes' }])
  const { duration, scenes } = parseGraphics(layers.grafica)
  expect(scenes[1]?.layers.map((layer) => layer.tipo)).toEqual(['reticula', 'espectro', 'particulas'])
  expect(scenes[2]?.style).toBe('tipografia')
  const { narracion } = sampleAfter(sound, '### Narración local')
  expect(narrationInputs(narracion, duration)).toMatchObject([{ idioma: 'es' }, { idioma: 'es' }])
  for (const guide of [skill, animation, format, sound]) expect(guide).toContain('narracion')
  for (const guide of [skill, animation, format]) expect(guide).toContain('`grafica`')
})

// La documentación debe usar la API pública completa, sin enseñar a copiar la biblioteca.
it('documenta las 13 piezas y el ejemplo de promo usa solo la línea de tiempo entregada', () => {
  const names = [
    'dorar',
    'vapor',
    'servir',
    'armar',
    'llenar',
    'sellar',
    'cartelAbierto',
    'reloj',
    'pinMapa',
    'contador',
    'transformarEn',
    'escenaFoto',
    'escenaCierre'
  ]
  for (const name of names) expect(skill).toContain('P.' + name + '(tl,')
  const example = skill.slice(skill.indexOf('## Ejemplo completo:'), skill.indexOf('## Si faltan piezas'))
  expect(example).toContain('data-duration="15"')
  expect(example).toContain('window.__timelines={main:tl}')
  expect(example).not.toMatch(/tl\.(?:from|fromTo|to|set)\(/)
  expect(Buffer.byteLength(skill)).toBeLessThanOrEqual(30762)
})

it('permite animación original sin imponer fotos, piezas ni cierre comercial', () => {
  expect(skill).toContain('references/animacion.md')
  expect(skill).not.toContain('Receta obligatoria por escena')
  expect(skill).toContain('Las fotos, la marca y el cierre comercial son opcionales')
  for (const mode of ['Chat', 'Code', 'Overdrive']) expect(animation).toContain(mode)
  for (const operation of ['video_cuadros', 'video_render', 'archivos', 'composicion']) expect(animation).toContain(operation)
  for (const guide of [skill, animation, format]) {
    expect(guide).toContain('data-lazunox-clock="css"')
    expect(guide).toContain('window.lazunoxFrame(t)')
  }
  expect(format).not.toMatch(/onUpdate\s*:/)
})

it('el ejemplo SVG reconstruye la misma escena al saltar de tiempo y mantiene el casco sobre la ola', () => {
  const html = animation.match(/```html\n([\s\S]+?)\n```/)?.[1]
  const script = html?.match(/<script>([\s\S]+?)<\/script>/)?.[1]
  if (!html || !script) throw new Error('Falta la composición HTML completa')
  expect(html).toContain('<script src="assets/vendor/gsap.min.js"></script>')
  expect(html).not.toMatch(/lazunox-piezas|https?:|Math\.random|\bDate\b|setTimeout|requestAnimationFrame|onUpdate|fetch\(/)
  const dom = new Window()
  try {
    const document = dom.document
    document.body.innerHTML = html.split('<body>')[1]!.split('<script')[0]!
    const root = document.querySelector('[data-composition-id="main"]')!
    const attr = (name: string) => Number(root.getAttribute('data-' + name))
    expect(['width', 'height', 'start', 'duration', 'fps'].map(attr)).toEqual([1080, 1080, 0, 6, 30])
    const clock = {
      fromTo(selector: string, _from: unknown, tween: { duration: number }, start: number) {
        expect(document.querySelector(selector)).toBeTruthy()
        expect(start + tween.duration).toBe(attr('duration'))
      }
    }
    const gsap = {
      timeline(options: { paused: boolean }) {
        expect(options.paused).toBe(true)
        return clock
      }
    }
    const window = {} as { lazunoxFrame: (t: number) => void; __timelines: { main: unknown } }
    runInNewContext(script, { document, window, gsap }, { timeout: 1000 })
    expect(window.__timelines.main).toBe(clock)
    const frame = (t: number) => {
      expect(window.lazunoxFrame(t)).toBeUndefined()
      const read = (id: string, key = 'd') => document.getElementById(id)!.getAttribute(key)!
      const state = { boat: read('barco', 'transform'), sail: read('vela'), wake: read('estela'), water: read('ola') }
      for (const value of Object.values(state)) {
        expect(value).toBeTruthy()
        expect(value).not.toMatch(/NaN|Infinity|undefined/)
      }
      return state
    }
    const first = frame(0)
    const middle = frame(3)
    const last = frame(attr('duration') - 1 / attr('fps'))
    expect(middle.sail).not.toBe(first.sail)
    expect(middle.wake).not.toBe(first.wake)
    expect(last.boat).not.toBe(middle.boat)
    expect(last.water).not.toBe(middle.water)
    const y = Number(middle.boat.match(/translate\(540 ([\d.]+)\)/)?.[1])
    expect(Number(middle.water.match(/ L540 ([\d.]+)/)?.[1])).toBeCloseTo(y, 2)
    expect(frame(3)).toEqual(middle)
    expect(frame(0)).toEqual(first)
  } finally {
    dom.happyDOM.abort()
  }
})
