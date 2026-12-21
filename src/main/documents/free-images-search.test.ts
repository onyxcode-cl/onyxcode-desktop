import { describe, expect, it } from 'vitest'
import {
  fallbackImageQueries,
  hasImageOverlay,
  matchesOrientation,
  normalizeOrientation,
  rankImageCandidates,
  videoSubjectQueries,
  videoTitleQueries
} from './free-images-search'
import { parseOpenverseReferences } from './free-images-openverse'
import type { FreeImageRequirements } from './free-images'
it('busca el nombre repetido en el título sin perder el encuadre ni introducir operadores del pedido', () => {
  const r = req('Torres del Paine granite towers and lake, Patagonia Chile', { required: ['Torres del Paine', 'mountains', 'landscape'] })
  const queries = ['Torres del Paine Patagonia Chile', 'Torres del Paine granite towers lake']
  expect(videoTitleQueries(r, queries)).toEqual(['intitle:"Torres del Paine" mountains', 'intitle:"Torres del Paine" lake'])
  expect(videoTitleQueries({ ...r, excluded: ['lake'] }, queries)).toEqual(['intitle:"Torres del Paine" mountains'])
  expect(videoTitleQueries(req('Fotos bonitas'), queries)).toEqual([])
  expect(videoTitleQueries(req('Foo "a" lake'), ['Foo "a" lake', 'Foo "a" lake mountain'])).toEqual([])
})
const req = (subject: string, rest: Partial<FreeImageRequirements> = {}): FreeImageRequirements => ({
  subject,
  required: [],
  excluded: [],
  usage: 'portada',
  realPhoto: true,
  ...rest
})
describe('planificador y orden local de candidatas', () => {
  it('expande inglés/general sin borrar lugar, acción ni requisitos, y deduplica', () => {
    const r = req('pingüino de Humboldt', { place: 'Chile', required: ['costa'], action: 'nadando' })
    const queries = fallbackImageQueries(r, ['pingüino de Humboldt nadando en costa Chile'])
    expect(queries).toEqual(['Humboldt penguin nadando Chile costa', 'Spheniscus humboldti nadando Chile costa'])
    expect(fallbackImageQueries(req('cafetería'), ['coffee shop interior'])).toEqual(['cafe interior'])
    expect(fallbackImageQueries(req('objeto especial', { place: 'Santiago' }), ['consulta muy compleja'])).toEqual([
      'objeto especial Santiago'
    ])
  })
  it('orientaciones excluyentes incluyen cuadrados reales', () => {
    expect(matchesOrientation(1000, 1000, 'cuadrada')).toBe(true)
    expect(matchesOrientation(1000, 1000, 'horizontal')).toBe(false)
    expect(matchesOrientation(1000, 1000, 'vertical')).toBe(false)
    expect(matchesOrientation(1200, 800, 'cualquiera')).toBe(true)
  })
  it('no confunde reserva chilena, otro pingüino o zoológico extranjero con Humboldt en Chile', () => {
    const photos = [
      { title: 'Humboldt penguin at zoo', description: 'England' },
      {
        title: 'Jote',
        description: 'Reserva Nacional Pingüino de Humboldt, Chile',
        categories: 'Pingüino de Humboldt Nature Reserve|Birds of Chile'
      },
      { title: 'Young Magellanic penguins', description: 'Chile' },
      { title: 'Humboldt penguin', description: 'Spheniscus humboldti at Isla Damas, Chile' }
    ]
    expect(rankImageCandidates(photos, req('pingüino de Humboldt', { place: 'Chile' }))).toEqual([photos[3]])
  })
  it('descarta polilla colibrí, excluidos, y prioriza barrio/interior frente a cadena', () => {
    expect(rankImageCandidates([{ title: 'Hummingbird hawk-moth', description: 'Macroglossum' }], req('colibrí'))).toEqual([])
    const photos = [
      { title: 'Starbucks coffee shop interior', description: 'Tables' },
      { title: 'Café en barrio Yungay', description: '', categories: 'Interiors of shops in Chile' },
      { title: 'Café con taza aislada', description: '' }
    ]
    expect(rankImageCandidates(photos, req('cafetería de barrio', { excluded: ['taza aislada'] }))).toEqual([photos[1], photos[0]])
  })
  it('marca de agua explícita, copyright en título y texto superpuesto; permite copyright del autor', () => {
    expect(hasImageOverlay('Photo', { ImageDescription: { value: 'Text overlay on photograph' } })).toBe(true)
    expect(hasImageOverlay('Photo', { Watermark: { value: 'true' } })).toBe(true)
    expect(hasImageOverlay('Photo', { ObjectName: { value: '© Keven Law' } })).toBe(true)
    expect(hasImageOverlay('Photo', { Artist: { value: '© Keven Law' } })).toBe(false)
  })
  it('PDM del índice sólo es una referencia provisional, no inventa fundamento PD', () => {
    const reference = {
      id: '00000000-0000-4000-8000-000000000001',
      provider: 'wikimedia',
      source: 'wikimedia',
      foreign_landing_url: 'https://commons.wikimedia.org/wiki/File:Old_photo.jpg',
      url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Old.jpg',
      license: 'pdm',
      license_version: '1.0',
      license_url: 'https://creativecommons.org/publicdomain/mark/1.0/'
    }
    expect(parseOpenverseReferences({ results: [reference] })[0].license.name).toBe('Dominio público')
    expect(
      parseOpenverseReferences({ results: [{ ...reference, foreign_landing_url: 'https://commons.wikimedia.org/wiki/File:A%7CB.jpg' }] })
    ).toEqual([])
  })
})

it('Humboldt fuera de un pedido de pingüinos no activa filtro de especie; una foto real excluye composiciones estéreo', () => {
  const university = { title: 'Humboldt University', description: 'Berlin' }
  expect(rankImageCandidates([university], req('Universidad Humboldt'))).toEqual([university])
  expect(
    rankImageCandidates(
      [{ title: 'Dinosaur fossil 3D', description: 'Museum', categories: 'Stereoscopic 3D files (side-by-side parallel)' }],
      req('dinosaur fossil museum')
    )
  ).toEqual([])
})

it.each(['__proto__', 'constructor', 'toString', 'diagonal'])(
  'rechaza orientación desconocida %s sin heredar claves del objeto',
  (value) => {
    expect(normalizeOrientation(value)).toBeUndefined()
  }
)

it('video acorta el sujeto en inglés/español sin perder requisitos', () => {
  expect(videoSubjectQueries(req('pan amasado recién horneado chileno cesta pan dorado'), ['consulta larga'])).toEqual(['bread', 'pan'])
  expect(videoSubjectQueries(req('cafetería interior moderna café acogedor'), ['consulta larga'])).toEqual(['coffee', 'café'])
  expect(videoSubjectQueries(req('Fortnite batalla de videojuegos'), ['consulta larga'])).toEqual(['Fortnite batalla', 'Fortnite'])
  expect(videoSubjectQueries(req('panadería', { place: 'Chile', required: ['horno'] }), [])).toEqual([
    'bread Chile horno',
    'pan Chile horno'
  ])
})

it('un concepto local prevalece sobre una etiqueta ambigua del catálogo', () => {
  expect(videoSubjectQueries(req('pan amasado'), [], 'Panama')).toEqual(['bread', 'pan'])
})

describe('reintentos de video con identidad específica', () => {
  it.each([
    ['pingüino de Humboldt', 'penguin'],
    ['Humboldt penguin', 'Humboldt'],
    ['torres del paine', 'towers'],
    ['Torre Eiffel', 'tower'],
    ['Parque Nacional Los Glaciares', 'park'],
    ['playa Las Catedrales', 'beach'],
    ['modelo ABC-420', 'model'],
    ['«mariposa monarca»', 'butterfly']
  ])('mantiene %s aunque el catálogo sugiera solo la primera palabra', (subject, label) => {
    const variants = videoSubjectQueries(req(subject), [], label)
    expect(variants.length).toBeGreaterThan(0)
    for (const query of variants) expect(query).toContain(subject)
  })

  it('conserva la identidad, acción y lugar al acortar una búsqueda con restricciones', () => {
    const subject = 'pingüino de Humboldt'
    const result = videoSubjectQueries(
      req('una foto de ' + subject, { action: 'nadando', place: 'Chile', required: [subject, 'costa'] }),
      ['PINGUINO DE HUMBOLDT NADANDO CHILE COSTA'],
      'penguin'
    )
    expect(result).toEqual(['pingüino de Humboldt photo nadando Chile costa'])
  })

  it('mantiene el nombre en minúsculas repetido por la persona y respeta el límite de consulta', () => {
    expect(videoSubjectQueries(req('mariposa monarca'), ['mariposa monarca naranja', 'mariposa monarca vuelo'], 'butterfly')).toEqual([
      'mariposa monarca',
      'mariposa monarca photo'
    ])
    expect(videoSubjectQueries(req('Cerro ' + 'Nevado '.repeat(30)), [], 'hill')).toEqual([])
  })

  it('mantiene la ampliación bilingüe para temas genéricos', () => {
    expect(videoSubjectQueries(req('pingüino'), [], 'penguin')).toEqual(['penguin', 'pingüino'])
    expect(videoSubjectQueries(req('bicicleta urbana con canasto rojo'), [], 'bicycle')).toEqual([
      'bicycle',
      'bicicleta urbana',
      'bicicleta'
    ])
  })
})
