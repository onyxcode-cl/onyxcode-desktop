import { describe, expect, it } from 'vitest'
import {
  contentWarnings,
  coverageWarnings,
  expectedAudio,
  needsMusic,
  seriousWarning,
  unsupportedData,
  visibleFacts
} from './content-review'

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
it('distingue el índice de un rótulo de los datos del título y de la narración', () => {
  const evidence = 'Video de presentación'
  const title = (text: string): string => `@video-text:"${text}" (3–6 s) [#titulo]`
  expect(contentWarnings([title('01 · CLONA'), title('02 · DISEÑA'), title('03 · Éxito')], evidence)).toEqual([])
  for (const text of ['01 · AHORRA 20 %', '02 · Desde las 8:00', '01 · 646 idiomas', '01 plaza', '01', '646 idiomas']) {
    expect(contentWarnings([title(text)], evidence)).toEqual([`Dato que la persona no dio: "${text}" (3–6 s) [#titulo]`])
  }
  expect(contentWarnings(['@video-text:"01 · CLONA" en narración (3–6 s)'], evidence)).toHaveLength(1)
})
describe('rótulos de pasos en un tutorial', () => {
  const check = (text: string, scope = '') => contentWarnings(['@video-text:"' + text + '"' + scope + ' (3–6 s) [#step]'], 'Tutorial')

  it('distingue el número de paso del contenido y permite una insignia que repite ese índice', () => {
    for (const label of ['1 PASO 1', '2 PASO 2', 'Paso 1 · Pide', 'Paso 02 · Revisa', 'Step 3: Review', 'PASO 12']) {
      expect(check(label)).toEqual([])
    }
  })

  it('conserva los avisos de datos adyacentes, números ambiguos y narración', () => {
    for (const label of [
      '1 PASO 2',
      'Paso 1 · Ahorra 20 %',
      'Paso 1 · Calle Mayor 5',
      'Paso 1:30',
      'Paso 1.5',
      'Paso 2 €',
      'Paso 3 %',
      'Paso 2 · 3 huevos',
      'Paso 2: 3 llamadas',
      '1 PASO 1 · $500',
      'Paso 1 · Abierto todos los días'
    ]) {
      expect(check(label)).toHaveLength(1)
    }
    expect(check('Paso 2', ' en narración')).toHaveLength(1)
  })
})

describe('listas visuales revisadas por el motor', () => {
  const evidence = 'Tutorial de cocina'
  const first = 'Respuesta 1 · Pon el arroz a cocer.'
  const full = first + ' 2 · Añade el tomate.'
  const orders = 'ord=' + first.indexOf('1') + ',' + full.indexOf('2')
  const complete = `@video-text:"${full}" ${orders} (9–12 s) [#lista]`

  it('aplica la secuencia al mismo bloque mientras aparece y conserva el resto de avisos', () => {
    const partial = `@video-text:"${first}" (8–9 s) [#lista]`
    expect(contentWarnings([partial, complete, 'Otro aviso'], evidence)).toEqual(['Otro aviso'])
    expect(contentWarnings([partial.replace('#lista', '#otro'), complete], evidence)).toEqual([
      `Dato que la persona no dio: "${first}" (8–9 s) [#otro]`
    ])
    expect(contentWarnings([partial.replace('Pon el arroz a cocer.', 'Dato distinto.'), complete], evidence)).toHaveLength(1)
  })

  it('un importe o una dirección siguen comprobándose aunque el paso esté al lado', () => {
    const street = '1 · Calle Mayor 2 · Salida'
    const streetCaption = `@video-text:"${street}" ord=0,${street.indexOf('2')} (8–9 s) [#lista]`
    expect(contentWarnings([streetCaption], evidence)).toHaveLength(1)
    expect(contentWarnings([streetCaption], 'Calle Mayor')).toEqual([])
    expect(contentWarnings(['@video-text:"$ 1. Oferta" ord=2 (8–9 s) [#lista]'], evidence)).toHaveLength(1)
  })

  it('no elimina cifras no justificadas de un texto parcial, de la narración o del cuerpo de los pasos', () => {
    expect(contentWarnings([`@video-text:"${first}" en narración (8–8.3 s)`, complete], evidence)).toHaveLength(1)
    expect(contentWarnings([`@video-text:"${full}" (9–12 s) [#sin-datos-dom]`], evidence)).toHaveLength(1)
    for (const fact of ['1.5 litros', '1.000 €', '3 huevos', '20 %', 'Calle Mayor 12', '8:30', '2 por 1']) {
      const warning = `@video-text:"${full} ${fact}" ${orders} (9–12 s) [#lista]`
      expect(contentWarnings([warning], evidence)).toEqual([`Dato que la persona no dio: "${full} ${fact}" (9–12 s) [#lista]`])
    }
  })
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

it.each([
  ['silent', 'sin voz ni música'],
  ['silent', 'con texto cortito, sin musica ni voz'],
  ['silent', 'sin musica'],
  ['silent', 'Un video sobre bicicletas sin sonido'],
  ['silent', 'English text only, no voice and no music'],
  ['silent', 'Una promo en silencio'],
  ['silent', 'Un reel con música\nMejor déjalo sin audio'],
  ['silent', 'Sin música, sobre la historia de la música'],
  ['required', 'Un anuncio con música'],
  ['required', 'Un video con narración de voz, sin música'],
  ['required', 'Un video con música sobre el silencio en la biblioteca'],
  ['required', 'Un reel sin música\nAhora que la música sea alegre'],
  ['required', 'A short video with upbeat music'],
  ['any', 'Un anuncio de bicicletas'],
  ['any', 'Un video sin voz'],
  ['any', 'Un video sobre la historia de la música'],
  ['any', 'Un video sobre el silencio'],
  ['any', 'Un video sobre leer en silencio'],
  ['any', 'Consejos para ver cine mudo'],
  ['any', 'Una escuela con clases de música para niños']
])('pista de audio «%s»: %s', (audio, request) => expect(expectedAudio(request)).toBe(audio))
it('una promoción con música que habla del silencio sigue necesitando su música', () => {
  expect(needsMusic('Una promo con música sobre el silencio en la biblioteca')).toBe(true)
})

it('un porcentaje no se autoriza por coincidir con una hora o con parte de otra cifra', () => {
  expect(unsupportedData('20 %', 'De 8 a 20 h')).toBe(true)
  expect(unsupportedData('742', 'Dirección 17420')).toBe(true)
})
it('una corrección puede pedir música después de un reel mudo y volver a pedir silencio', () => {
  expect(needsMusic('Un reel sin música\nAhora que la música sea alegre')).toBe(true)
  expect(needsMusic('Un reel con música\nMejor déjalo sin audio')).toBe(false)
  expect(needsMusic('Una promo sin música o audio')).toBe(false)
  expect(needsMusic('Haz un reel sin voz ni música')).toBe(false)
  expect(needsMusic('Make a reel without music')).toBe(false)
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

it('un cierre tipográfico puede ocupar la mitad inferior, una firma diminuta no', () => {
  const frames = (proporcion: number, textoInferior: number) =>
    Array.from({ length: 13 }, (_, i) => ({ segundo: i / 4, proporcion, inferior: 0, textoInferior }))
  expect(coverageWarnings(frames(0.47, 0.19))).toEqual([])
  expect(coverageWarnings(frames(0.46, 0.092))).toEqual([])
  expect(coverageWarnings(frames(0.47, 0.02))).toHaveLength(1)
  expect(coverageWarnings(frames(0.22, 0.13))).toHaveLength(1)
})

it('una escena con título y sujeto abajo conserva espacio; texto solo arriba avisa', () => {
  const samples = (inferior: number) => Array.from({ length: 13 }, (_, i) => ({ segundo: i / 4, proporcion: 0.69, inferior }))
  expect(coverageWarnings(samples(0.2))).toEqual([])
  expect(coverageWarnings(samples(0).map(({ segundo, proporcion }) => ({ segundo, proporcion })))).toEqual([])
  expect(coverageWarnings(samples(0.08))).toHaveLength(1)
})

it('un día con su hora no se confunde con un horario, y un rango seguido de texto conserva su cierre', () => {
  // Ensayo real (invitación a la junta de vecinos): «18:00» se marcaba como dato inventado.
  const invite = 'hazme una invitacion en video para la junta de vecinos: sabado 14 a las 18:00 en la sede social, traer propuestas'
  for (const shown of ['18:00', 'a las 18:00', 'Sábado 14 a las 18:00', 'Sábado 14'])
    expect(unsupportedData(shown, invite), shown).toBe(false)
  for (const invented of ['a las 19:00', '14:00', 'de 14:00 a 18:00']) expect(unsupportedData(invented, invite), invented).toBe(true)
  const hours = 'Abrimos de lunes a viernes de 9 a 18 y sabados de 10 a 14. Reunion el dia 5 a las 19:30'
  expect(visibleFacts(hours)).toEqual(expect.arrayContaining(['9:00 a 18:00', '10:00 a 14:00', '19:30']))
  for (const shown of ['9:00 a 18:00', 'Sábados 10 a 14', 'día 5 a las 19:30']) expect(unsupportedData(shown, hours), shown).toBe(false)
  for (const invented of ['de 9 a 20', '5:00 a 19:00']) expect(unsupportedData(invented, hours), invented).toBe(true)
})

describe('cifras que la persona escribió con palabras', () => {
  it.each([
    ['3 pasos para ahorrar agua', 'Hazme un video explicando tres pasos para ahorrar agua'],
    ['5 consejos', 'Crea un reel con cinco consejos para dormir mejor'],
    ['Top 3', 'Crea un reel con el top tres de lugares'],
    ['45 años', 'Celebra cuarenta y cinco años de historia'],
    ['21 days', 'A twenty-one days challenge reel'],
    ['50% de descuento', 'Haz una promo con cincuenta por ciento de descuento'],
    ['50% de descuento', 'Haz una promo con 50 por ciento de descuento'],
    ['20% off', 'Make a promo with twenty percent off'],
    ['Abrimos a las 18:00', 'Haz una promo: abrimos a las 6 de la tarde'],
    ['Abrimos a las 6 PM', 'Haz una promo: abrimos a las 6 de la tarde'],
    ['Hasta las 22:00', 'Cerramos a las diez de la noche'],
    ['Open 9:00–17:30', 'Promo: open 9 am to 5:30 pm']
  ])('acepta «%s» si el pedido dice «%s»', (text, evidence) => {
    expect(unsupportedData(text, evidence)).toBe(false)
  })
  it.each([
    ['4 pasos', 'Hazme un video explicando tres pasos'],
    ['70% de descuento', 'Haz una promo con cincuenta por ciento de descuento'],
    ['Abrimos a las 19:00', 'Abrimos a las 6 de la tarde'],
    ['Open 9:00–18:30', 'Promo: open 9 am to 5:30 pm'],
    ['1 video', 'Haz un video de una tienda'],
    ['Desde 1998', 'Hazme un video de mi panadería con veinte años'],
    ['El 97% del agua es salada', 'Video del ciclo del agua']
  ])('sigue avisando «%s» si el pedido dice «%s»', (text, evidence) => {
    expect(unsupportedData(text, evidence)).toBe(true)
  })
})

describe('cobertura del lienzo con el mismo criterio en todos los formatos', () => {
  const frames = (proporcion: number) =>
    Array.from({ length: 13 }, (_, i) => ({ segundo: i * 0.5, proporcion, inferior: undefined, textoInferior: undefined }))
  const square = { width: 1080, height: 1080 },
    landscape = { width: 1920, height: 1080 }
  it('un plano centrado del 40 % no es un lienzo vacío en cuadrado ni en horizontal, pero sí en vertical', () => {
    expect(coverageWarnings(frames(0.4), square)).toEqual([])
    expect(coverageWarnings(frames(0.4), landscape)).toEqual([])
    expect(coverageWarnings(frames(0.4))).toHaveLength(1)
    expect(coverageWarnings(frames(0.5), { width: 1080, height: 1920 })).toHaveLength(1)
  })
  it('sigue avisando, como grave, de un cuadro casi vacío en cualquier formato', () => {
    for (const format of [square, landscape]) {
      const [warning] = coverageWarnings(frames(0.25), format)
      expect(warning).toContain('lienzo casi vacío en buena parte del alto')
      expect(seriousWarning(warning!)).toBe(true)
    }
  })
})

// Avisos falsos leídos en ensayos guardados: el modelo mostraba lo pedido y la app le decía que lo había inventado.
describe('datos dados con otra forma de escribirlos', () => {
  const salon = 'historia con el horario de mi peluqueria: lunes a viernes 10 a 19, sabado 10 a 14, domingo cerrado. que dure 12 segundos'
  it.each([
    ['LUNES A VIERNES 10:00 – 19:00', salon],
    ['SÁBADOS 10:00 – 14:00 ABIERTO', salon],
    ['CERRADO DOMINGOS', salon],
    ['08:00 – 20:00', 'Abierto de 8:00 a 20:00'],
    ['Ventas 120 180 260 Enero Febrero Marzo', 'vendimos 120 en enero, 180 en febrero y 260 en marzo'],
    ['DE LUNES A VIERNES', 'menú: lunes lentejas, martes pollo, miércoles porotos, jueves pescado, viernes lasaña'],
    ['7', 'una cuenta regresiva del 10 al 1 y que despegue un cohete'],
    ['4', 'make a countdown from 5 for our launch'],
    ['7', 'una cuenta regresiva de 10 segundos con un cohete'],
    ['6.º BÁSICO', 'para una clase de 6to basico'],
    ['6° básico', 'para una clase de sexto básico']
  ])('no avisa «%s»', (text, evidence) => expect(unsupportedData(text, evidence)).toBe(false))
  it.each([
    ['LUNES A VIERNES 10:00 – 20:00', salon],
    ['LUNES A SÁBADO 9:00', salon],
    ['Lunes a domingo', salon],
    ['DE LUNES A SÁBADO', 'menú: lunes lentejas, martes pollo, miércoles porotos, jueves pescado, viernes lasaña'],
    ['DE LUNES A VIERNES', 'menú: lunes lentejas, martes pollo, jueves pescado, viernes lasaña'],
    ['120 180 999', 'vendimos 120 en enero, 180 en febrero y 260 en marzo'],
    ['600 700 800', 'una tienda nueva'],
    ['12', 'una cuenta regresiva del 10 al 1'],
    ['7', 'una cuenta regresiva para mi local, 12 segundos'],
    ['19:00', 'sábado 14 a las 18:00 en la sede'],
    ['7.º básico', 'para una clase de 6to basico'],
    ['2 clientes', 'el segundo local de la marca']
  ])('sigue avisando «%s»', (text, evidence) => expect(unsupportedData(text, evidence)).toBe(true))
})

describe('rangos de días', () => {
  it.each([
    ['Viernes a Lunes', 'Lunes'],
    ['Viernes a Lunes', 'Abrimos viernes y lunes'],
    ['Viernes a Lunes', 'Viernes, sábado y lunes'],
    ['Viernes – Lunes', 'Viernes y lunes'],
    ['Viernes a Domingos', 'Solo los viernes'],
    ['Sábado a Martes', 'Sábado, domingo y martes'],
    ['Lunes a Lunes', 'Lunes'],
    ['Lunes a Viernes', 'Lunes y viernes']
  ])('«%s» no se respalda con «%s»', (shown, request) => expect(unsupportedData(shown, request)).toBe(true))
  it.each([
    ['Viernes a Lunes', 'De viernes a lunes'],
    ['Viernes a Lunes', 'Abrimos viernes, sábado, domingo y lunes'],
    ['Sábado a Lunes', 'De viernes a martes'],
    ['Domingo', 'De viernes a lunes'],
    ['Viernes a Lunes', 'Viernes - lunes, desde la mañana'],
    ['Lunes a Viernes', 'Lunes, martes, miércoles, jueves y viernes'],
    ['Miércoles', 'De lunes a viernes']
  ])('«%s» se respalda con «%s»', (shown, request) => expect(unsupportedData(shown, request)).toBe(false))
})

describe('la gravedad depende del tipo de aviso, no de lo que cita', () => {
  it.each([
    'El pedido menciona "El Vacío" y no aparece escrito en ningún momento del video. Si la persona espera verlo, añádelo a un tamaño legible.',
    'El pedido menciona "Se sale", "Todo tapado" y no aparece escrito en ningún momento del video.',
    'texto demasiado pequeño para leerlo en un teléfono: "Envasado al vacío" (20 px). El mínimo es 40 px en este lienzo [textos]',
    'posible voseo en el texto "Tenés un vacío": si la persona no lo usó, corrige a español neutro con tú [#recortado]'
  ])('informativo: %s', (warning) => {
    expect(seriousWarning(warning)).toBe(false)
  })
  it.each([
    'el texto "El Vacío" queda tapado por otro elemento (#b) [#a]',
    'el texto "Hola" queda recortado por su contenedor [#a]',
    'Dato que la persona no dio: "20 %" (0–3 s) [#a]',
    '3 s: cuadro casi vacío: no hay contenido visible dentro del lienzo [#main]',
    '0–15 s: promo o reel sin pista de audio; agrega música o respeta el pedido de silencio [audio].'
  ])('grave: %s', (warning) => expect(seriousWarning(warning)).toBe(true))
})

describe('índices tras un encabezado repetido en cada escena', () => {
  const pedido = 'haz un video vertical de 20 segundos con 4 consejos para gastar menos luz en la casa, con dibujos simples'
  const tips = [
    'Apaga la luz Al salir de una pieza, apaga la luz.',
    'Usa luz natural Abre cortinas.',
    'Cambia a LED Consumen menos.',
    'Desenchufa Si no lo usas.'
  ]
  const scene = (n: number, tip: string, at = n * 5, id = n): string =>
    `@video-text:"Ahorra luz en casa ${n} ${tip}" (${at}–${at + 4} s) [#scene${id}]`
  it('los consejos numerados que pidió la persona no son datos inventados', () => {
    const all = tips.map((tip, i) => scene(i + 1, tip))
    expect(contentWarnings(all, pedido)).toEqual([])
    // Una escena que se revela por etapas repite su índice.
    expect(contentWarnings([scene(1, 'Apaga la luz', 4.5), ...all], pedido)).toEqual([])
    // El número asoma antes que su título.
    expect(contentWarnings(['@video-text:"Ahorra luz en casa 2" (9–9.8 s) [#scene2]', ...all], pedido)).toEqual([])
    expect(contentWarnings(['@video-text:"Ahorra luz en casa 2" (9–9.8 s) [#otro]', ...all], pedido)).toHaveLength(1)
  })
  it('dos consejos pueden empezar con el mismo verbo', () => {
    const all = ['Usa luz natural', 'Usa ampolletas LED', 'Aleja el refrigerador del horno'].map((t, i) => scene(i + 1, t))
    expect(contentWarnings(all, pedido)).toEqual([])
  })
  it.each(['kWh', 'UF', 'bicicletas vendidas'])('tres cifras seguidas al inicio con «%s» son datos, no pasos', (unit) => {
    const all = [1, 2, 3].map((n) => `@video-text:"${n} ${unit}" (${n * 4}–${n * 4 + 4} s) [#scene${n}]`)
    expect(contentWarnings(all, pedido)).toHaveLength(3)
    const steps = tips.map((tip, i) => `@video-text:"${i + 1} ${tip}" (${i * 4}–${i * 4 + 4} s) [#scene${i}]`)
    expect(contentWarnings(steps, pedido)).toEqual([])
  })
  describe.each([
    ['minúsculas', (t: string) => t.toLowerCase()],
    ['minúsculas, salvo las siglas', (t: string) => t.toLowerCase().replace(/\bled\b/g, 'LED')],
    ['mayúsculas', (t: string) => t.toUpperCase()]
  ])('todo en %s', (_, style) => {
    const headed = (titles: string[]): string[] =>
      titles.map((t, i) => `@video-text:"${style(`Ahorra luz en casa ${i + 1} ${t}`)}" (${i * 4}–${i * 4 + 3} s) [#scene${i}]`)
    const plain = (titles: string[]): string[] =>
      titles.map((t, i) => `@video-text:"${style(`${i + 1} ${t}`)}" (${i * 4}–${i * 4 + 3} s) [#scene${i}]`)
    it.each([
      [['Usa luz natural', 'Usa luces LED', 'Usa temporizadores']],
      [['Apaga la luz', 'Luz natural', 'Desenchufa el cargador']],
      [['Cerrar cortinas', 'Abrir ventanas', 'No dejes nada en espera']]
    ])('los consejos pedidos son índices: %s', (titles) => {
      expect(contentWarnings(headed(titles), pedido)).toEqual([])
      expect(contentWarnings(plain(titles), pedido)).toEqual([])
    })
    it.each([
      [['kWh', 'kWh', 'kWh']],
      [['UF enero', 'UF febrero', 'UF marzo']],
      [['bicicleta', 'motos', 'autos']],
      [['cliente nuevo', 'clientes nuevos', 'clientes felices']]
    ])('las cantidades se siguen avisando: %s', (titles) => {
      expect(contentWarnings(headed(titles), pedido).length).toBeGreaterThan(0)
    })
    it('sin una lista en el pedido no se dan por buenos', () => {
      expect(
        contentWarnings(headed(['Usa luz natural', 'Usa luces LED', 'Usa temporizadores']), 'un video de mi tienda').length
      ).toBeGreaterThan(0)
    })
    it('una cifra inventada dentro de un consejo se avisa', () => {
      expect(contentWarnings(headed(['Usa luz natural', 'Usa LED y ahorra 80 %', 'Usa temporizadores']), pedido)).toHaveLength(1)
    })
  })
  it('un dato inventado dentro de un consejo se sigue avisando', () => {
    const all = [scene(1, tips[0]!), scene(2, tips[1]!), scene(3, 'Cambia a LED y ahorra 80 %')]
    expect(contentWarnings(all, pedido)).toEqual([expect.stringContaining('ahorra 80 %')])
  })
  it.each([
    ['huecos en la secuencia', [scene(1, tips[0]!), scene(3, tips[1]!), scene(7, tips[2]!)]],
    ['solo dos escenas', [scene(1, tips[0]!), scene(2, tips[1]!)]],
    ['un contador en el mismo elemento', [1, 2, 3].map((n) => scene(n, 'Focos', n * 5, 1))],
    ['todas a la vez, como una tabla', [1, 2, 3].map((n) => scene(n, 'Focos', 5, n))],
    ['cantidades', [1, 2, 3].map((n) => scene(n, 'horas menos'))],
    ['una unidad con sigla', [1, 2, 3].map((n) => scene(n, 'kWh'))],
    ['una unidad en mayúsculas', [1, 2, 3].map((n) => scene(n, 'UF'))],
    ['una unidad con su fecha', ['UF Enero', 'UF Febrero', 'UF Marzo'].map((t, i) => scene(i + 1, t))],
    ['lo que se cuenta', [1, 2, 3].map((n) => scene(n, 'bicicletas vendidas'))],
    ['lo que se cuenta, distinto en cada escena', ['bicicletas', 'motos', 'autos'].map((t, i) => scene(i + 1, t))]
  ])('no acepta como índices: %s', (_, captions) => {
    expect(contentWarnings(captions, 'consejos para gastar menos luz').length).toBeGreaterThan(0)
  })
})
