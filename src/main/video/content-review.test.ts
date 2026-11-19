import { describe, expect, it } from 'vitest'
import { contentWarnings, coverageWarnings, needsMusic, unsupportedData, visibleFacts } from './content-review'

it.each(['ABRIMOS CADA DÍA', 'Todos los días de 8:00 a 20:00', 'Lunes a viernes', 'Sábados y domingos'])(
  'detecta datos no dados: %s',
  (text) => {
    expect(unsupportedData(text, 'Una promo para la cafetería en Av. Siempre Viva 742. De 8 a 20 h.')).toBe(true)
  }
)
it.each(['ABRIMOS CADA DÍA', 'Todos los días', 'Diariamente', 'A diario', 'De lunes a domingo'])('normaliza días: %s', (text) => {
  expect(unsupportedData(text, 'Abrimos todos los días')).toBe(false)
})
it.each([
  ['8:00 a 20:00', 'Horario de 8 a 20 h'],
  ['LUNES A VIERNES', 'lunes a viernes'],
  ['Av. Siempre Viva 742', 'Avenida Siempre Viva 742'],
  ['Calle Mayor 12', 'Calle Mayor 12, Madrid'],
  ['Calle Mayor', 'En Calle Mayor 12'],
  ['612 345 678', '612345678'],
  ['9 1234 5678', '912345678'],
  ['$2.500', 'Precio: $2.500'],
  ['12,50 euros', '€12,50'],
  ['2500 pesos', '$2.500'],
  ['20 %', 'descuento del 20 %'],
  ['hola@cafe.cl', 'HOLA@CAFE.CL'],
  ['+56 9 1234 5678', '+56 9 1234 5678']
])('acepta datos humanos de Chile y España: %s', (text, evidence) => expect(unsupportedData(text, evidence)).toBe(false))
it.each([
  '$3.500',
  '12,50 euros',
  '20 %',
  'hola@cafe.es',
  '+34 612 345 678',
  'Av. Siempre Viva 742',
  'Calle Mayor',
  '612 345 678',
  '2 por 1'
])('detecta montos, contacto y cifras nuevos: %s', (text) => {
  expect(unsupportedData(text, 'Una cafetería nueva')).toBe(true)
})
it.each(['Ven a probarlo', 'Nueva en el barrio', 'El sabor de lo hecho en casa'])('no marca frases comerciales: %s', (text) => {
  expect(visibleFacts(text)).toEqual([])
})
it('sustituye los metadatos internos por avisos de datos con elemento', () => {
  expect(
    contentWarnings(['@video-text:"ABRIMOS CADA DÍA" [#dias]', '@video-text:"8:00 a 20:00" [#hora]', 'Otro aviso'], 'de 8 a 20 h')
  ).toEqual(['Dato que la persona no dio: "ABRIMOS CADA DÍA" [#dias]', 'Otro aviso'])
})
it('la cobertura exige más de dos segundos continuos; no une escenas separadas', () => {
  const samples = Array.from({ length: 13 }, (_, i) => ({ segundo: i / 4, proporcion: 0.4 }))
  expect(coverageWarnings(samples)[0]).toContain('0–3 s')
  expect(coverageWarnings(samples.slice(0, 9))).toEqual([])
  expect(coverageWarnings(samples.map((s, i) => ({ ...s, proporcion: i === 6 ? 0.8 : 0.4 })))).toEqual([])
  expect(
    coverageWarnings([
      { segundo: 0, proporcion: 0.1 },
      { segundo: 10, proporcion: 0.1 }
    ])
  ).toEqual([])
})
it('música solo obligatoria en promos/reels sin petición de silencio', () => {
  for (const request of ['Una promo', 'Reel para mi panadería', 'Anuncio de una cafetería', 'Un video para anunciar una cafetería'])
    expect(needsMusic(request)).toBe(true)
  for (const text of ['sin música', 'sin audio', 'mudo', 'en silencio', 'no pongas sonido'])
    expect(needsMusic('Una promo ' + text)).toBe(false)
  expect(needsMusic('Un tutorial')).toBe(false)
})

it('un porcentaje no se autoriza por coincidir con una hora o con parte de otra cifra', () => {
  expect(unsupportedData('20 %', 'De 8 a 20 h')).toBe(true)
  expect(unsupportedData('742', 'Dirección 17420')).toBe(true)
})
it('una corrección puede pedir música después de un reel mudo y volver a pedir silencio', () => {
  expect(needsMusic('Un reel sin música\nAhora que la música sea alegre')).toBe(true)
  expect(needsMusic('Un reel con música\nMejor déjalo sin audio')).toBe(false)
  expect(needsMusic('Una promo sin música o audio')).toBe(false)
})

describe('seriousWarning y la revisión oficial', () => {
  it('container_overflow oficial no es grave; el texto que se sale sí', async () => {
    const { seriousWarning } = await import('./content-review')
    expect(
      seriousWarning('0–5.47 s: Revisión oficial (container_overflow): Element extends outside a clipping layout container. [#horno]')
    ).toBe(false)
    expect(seriousWarning('10.6 s: MP4 final: el texto "Ven" se sale del área segura del lienzo [#fin]')).toBe(true)
  })
})

describe('datos que pasan de largo', () => {
  it('ignora valores intermedios de un reloj y conserva los que se leen', () => {
    const w = contentWarnings(
      ['@video-text:"9:07" (4.3–4.3 s) [#reloj]', '@video-text:"Todos los días" (2–5 s) [#t]'],
      'promo de cafetería'
    )
    expect(w).toEqual(['Dato que la persona no dio: "Todos los días" (2–5 s) [#t]'])
  })
})

it('sin evidencia no acusa a la persona de omitir datos, y el límite de cobertura incluye la mitad', () => {
  expect(unsupportedData('Av. Siempre Viva 742. 8:00 a 20:00', '  \n')).toBe(false)
  expect(contentWarnings(['@video-text:"Todos los días" (5–11 s) [#datos]'], '')).toEqual([])
  const samples = (value: number) => Array.from({ length: 13 }, (_, i) => ({ segundo: i / 4, proporcion: value }))
  expect(coverageWarnings(samples(0.45))).toHaveLength(1)
  expect(coverageWarnings(samples(0.5))).toHaveLength(1)
  expect(coverageWarnings(samples(0.71))).toEqual([])
})

it('una escena con título y sujeto abajo conserva espacio; texto solo arriba avisa', () => {
  const samples = (inferior: number) => Array.from({ length: 13 }, (_, i) => ({ segundo: i / 4, proporcion: 0.69, inferior }))
  expect(coverageWarnings(samples(0.2))).toEqual([])
  expect(coverageWarnings(samples(0).map(({ segundo, proporcion }) => ({ segundo, proporcion })))).toEqual([])
  expect(coverageWarnings(samples(0.08))).toHaveLength(1)
})
