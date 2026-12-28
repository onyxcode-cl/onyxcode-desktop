import { describe, expect, it } from 'vitest'
import { contentWarnings } from './content-review'

// Reproduce, sin gastar cuota, el ensayo lazunox-lightning374 (331711-cuadros.json): tres escenas con
// «1. Abre…», «2. Escribe…», «3. Revisa…» se marcaban como cifras inventadas.
const PEDIDO =
  'Lazunox es una app de escritorio para trabajar con IA. Crea un video vertical de 15 segundos para TikTok que explique cómo pedirle una tarea y revisar el resultado. Usa una estética cuidada y texto breve en español. Sin voz ni música. Entrégame el MP4.'
const caption = (text: string, selector: string, range = '(0–14.97 s)'): string =>
  `@video-text:${JSON.stringify(text)} ${range} [${selector}]`
const dato = (text: string, selector: string, range = '(0–14.97 s)'): string =>
  `Dato que la persona no dio: "${text}" ${range} [${selector}]`

describe('secuencia de pasos repartida en escenas distintas', () => {
  const scenes = [
    caption('Lazunox 1. Abre Lazunox en tu escritorio', '#s1'),
    caption('Pide una tarea 2. Escribe tu petición', '#s2'),
    caption('Revisa el resultado 3. Revisa la respuesta', '#s3')
  ]

  it('el ensayo lightning374 deja de producir tres avisos falsos', () => {
    expect(contentWarnings(scenes, PEDIDO)).toEqual([])
  })

  it.each([
    ['punto', ['Abre 1. Inicio', 'Pide 2. Escribe', 'Mira 3. Revisa']],
    ['paréntesis', ['Abre 1) Inicio', 'Pide 2) Escribe', 'Mira 3) Revisa']],
    ['entre paréntesis', ['(1) Abre Lazunox', '(2) Escribe tu petición', '(3) Revisa la respuesta']],
    ['Paso N con dos puntos', ['Paso 1: Abre', 'Paso 2: Escribe', 'Paso 3: Revisa']],
    ['Paso N tras el título', ['Inicio Paso 1 · Abre', 'Pide Paso 2 · Escribe', 'Mira Paso 3 · Revisa']],
    ['ordinales', ['Abre 1º Inicio', 'Pide 2.º Escribe', 'Mira 3er Revisa']],
    ['sin puntuación (tres o más)', ['1 Abre Lazunox', '2 Escribe tu petición', '3 Revisa la respuesta']],
    ['mezcla de estilos', ['Abre 1. Inicio', 'Paso 2 · Escribe', '3) Revisa']]
  ])('acepta una secuencia consecutiva en escenas distintas: %s', (_, texts) => {
    const warnings = texts.map((text, i) => caption(text, `#s${i + 1}`))
    expect(contentWarnings(warnings, PEDIDO)).toEqual([])
  })

  it('acepta la secuencia completa dentro de una sola escena', () => {
    expect(contentWarnings([caption('Cómo se hace 1. Abre 2. Escribe 3. Revisa', '#todo')], PEDIDO)).toEqual([])
  })

  it('dos pasos consecutivos desde 1 bastan; los pasos con «Paso» no necesitan secuencia', () => {
    expect(contentWarnings([caption('Pide 1. Escribe', '#a'), caption('Mira 2. Revisa', '#b')], PEDIDO)).toEqual([])
    expect(contentWarnings([caption('Paso 4 · Solo este', '#a')], PEDIDO)).toEqual([])
  })

  it('el mismo índice repetido en la insignia y en la escena sigue valiendo', () => {
    const warnings = [...scenes, caption('Lazunox 1. Abre Lazunox en tu escritorio', '#resumen', '(14–15 s)')]
    expect(contentWarnings(warnings, PEDIDO)).toEqual([])
  })
})

describe('lo que NO es una secuencia sigue avisándose', () => {
  const sequence = [caption('Abre 1. Inicio', '#s1'), caption('Pide 2. Escribe', '#s2'), caption('Mira 3. Revisa', '#s3')]
  const bad = (text: string, selector = '#dato'): string => dato(text, selector, '(2–4 s)')

  it.each([
    '3 de cada 4',
    '2 por 1',
    'Top 3',
    '24/7',
    '1.200 usuarios',
    '$9',
    '9 €',
    '50 %',
    '2026',
    '555-1234',
    '12 de marzo',
    '10:30',
    '3 usuarios',
    'Solo 3. Luego decide',
    'Hasta 2. Gracias',
    '1 por 1'
  ])('con una secuencia legítima en otra escena, «%s» sigue marcado', (text) => {
    expect(contentWarnings([...sequence, caption(text, '#dato', '(2–4 s)')], PEDIDO)).toEqual([bad(text)])
  })

  it('«1. 50 % de descuento»: el índice se acepta pero el 50 % no', () => {
    const text = '1. 50 % de descuento'
    expect(contentWarnings([...sequence, caption(text, '#dato', '(2–4 s)')], PEDIDO)).toEqual([bad(text)])
    // Sin el porcentaje no queda nada que avisar: el aviso viene del 50 %, no del índice.
    expect(contentWarnings([...sequence, caption('1. Descuento de bienvenida', '#dato', '(2–4 s)')], PEDIDO)).toEqual([])
    // El 50 % sí estaba en el pedido: se acepta.
    expect(contentWarnings([...sequence, caption(text, '#dato', '(2–4 s)')], 'Oferta del 50 %')).toEqual([])
  })

  it('un precio o una cantidad junto al índice sigue marcado', () => {
    for (const text of ['Plan 2. Cuesta $9 al mes', 'Abre 1. Gana 20 %', '3. Llama al 555-1234', '2. Desde las 8:30']) {
      expect(contentWarnings([...sequence, caption(text, '#dato', '(2–4 s)')], PEDIDO)).toEqual([bad(text)])
    }
  })

  it('una secuencia incompleta o no consecutiva no es «pasos»', () => {
    for (const texts of [
      ['Abre 1. Inicio', 'Mira 3. Revisa', 'Cierra 7. Fin'],
      ['Pide 2. Escribe', 'Mira 3. Revisa', 'Cierra 4. Fin'],
      ['Abre 1. Inicio', 'Cierra 3. Fin'],
      ['Solo 1. Inicio'],
      ['Mira 3. Revisa']
    ]) {
      const warnings = texts.map((text, i) => caption(text, `#s${i + 1}`))
      expect(contentWarnings(warnings, PEDIDO)).toHaveLength(texts.length)
    }
  })

  it('con la secuencia 1, 2, 3 un índice fuera de ella se avisa', () => {
    const warnings = [...sequence, caption('Cierra 7. Fin', '#s7')]
    expect(contentWarnings(warnings, PEDIDO)).toEqual([dato('Cierra 7. Fin', '#s7')])
  })

  it('un número suelto o un par de números sin punto no es una secuencia', () => {
    expect(contentWarnings([caption('1', '#a'), caption('2', '#b'), caption('3', '#c')], PEDIDO)).toHaveLength(3)
    expect(contentWarnings([caption('1 Abre', '#a'), caption('2 Escribe', '#b')], PEDIDO)).toHaveLength(2)
    expect(contentWarnings([caption('3 de cada 4', '#a'), caption('2 por 1', '#b'), caption('1 vez', '#c')], PEDIDO)).toHaveLength(3)
  })

  it('insignias numeradas, una por escena y en orden, son el índice de un tutorial', () => {
    const badge = (n: string, i: number, selector = `#panel${i + 2}`): string => caption(n, selector, `(${6 * (i + 1)}–${6 * (i + 2)} s)`)
    expect(
      contentWarnings(
        ['1', '2', '3', '4', '5'].map((n, i) => badge(n, i)),
        PEDIDO
      )
    ).toEqual([])
    // Dos escenas no bastan, un orden distinto no es un índice, y un contador cambia dentro del mismo elemento.
    expect(
      contentWarnings(
        ['1', '2'].map((n, i) => badge(n, i)),
        PEDIDO
      )
    ).toHaveLength(2)
    expect(
      contentWarnings(
        ['3', '2', '1'].map((n, i) => badge(n, i)),
        PEDIDO
      )
    ).toHaveLength(3)
    expect(
      contentWarnings(
        ['1', '2', '3'].map((n, i) => badge(n, i, '#clientes')),
        PEDIDO
      )
    ).toHaveLength(3)
    // Un dato ajeno a la secuencia se sigue avisando, aunque repita uno de sus números.
    expect(
      contentWarnings([...['1', '2', '3'].map((n, i) => badge(n, i)), caption('3', '#ventas'), caption('90', '#kpi')], PEDIDO)
    ).toEqual([dato('3', '#ventas'), dato('90', '#kpi')])
  })

  it('«PASO 1 Texto» sin separador necesita la secuencia completa y no tapa los datos del paso', () => {
    const steps = ['PASO 1 Las placas se mueven', 'PASO 2 El magma sube con gases', 'PASO 3 La presión causa la erupción']
    expect(
      contentWarnings(
        steps.map((t, i) => caption(t, `#p${i}`)),
        PEDIDO
      )
    ).toEqual([])
    expect(
      contentWarnings(
        steps.slice(0, 2).map((t, i) => caption(t, `#p${i}`)),
        PEDIDO
      )
    ).toHaveLength(2)
    const wrong = [...steps.slice(0, 2), 'PASO 3 Ahorra 20 %']
    expect(
      contentWarnings(
        wrong.map((t, i) => caption(t, `#p${i}`)),
        PEDIDO
      )
    ).toEqual([dato('PASO 3 Ahorra 20 %', '#p2')])
  })

  it('«1 · TÍTULO» repartido en escenas es un índice; las cifras que lo acompañan se comprueban igual', () => {
    const at = (texts: string[]): string[] =>
      contentWarnings(
        texts.map((t, i) => caption(t, `#c${i}`)),
        PEDIDO
      )
    expect(at(['1 · EVAPORACIÓN El sol calienta', '2 · CONDENSACIÓN', '3 · LLUVIA'])).toEqual([])
    expect(at(['MARCA 01 · PEDIR', 'MARCA 02 · EJECUTAR', 'MARCA 03 · REVISAR'])).toEqual([])
    expect(at(['1 · EVAPORACIÓN', '3 · LLUVIA'])).toHaveLength(2)
    expect(at(['1 · Abre', '2 · Gana 500 $', '3 · Cierra'])).toEqual([dato('2 · Gana 500 $', '#c1')])
    expect(at(['PASO 1 Mezcla', 'PASO 2 Calienta', 'PASO 3 2 minutos por lado', 'PASO 4 Sirve'])).toEqual([
      dato('PASO 3 2 minutos por lado', '#c2')
    ])
  })

  it('la narración nunca se beneficia de la secuencia visual', () => {
    const narration = '@video-text:"Paso 1 y 2. Escribe 3" en narración (0–3 s)'
    expect(contentWarnings([...sequence, narration], PEDIDO)).toHaveLength(1)
  })

  it('un valor que desaparece en menos de 0,4 s sigue siendo un paso intermedio y no un dato', () => {
    expect(contentWarnings([caption('7', '#reloj', '(1–1.2 s)')], PEDIDO)).toEqual([])
  })
})

it('la exención de una insignia vale para esa aparición, no para otra cifra del mismo elemento', () => {
  const steps = ['1', '2', '3'].map((n, i) => caption(n, `#p${i}`, `(${i}–${i + 1} s)`))
  expect(contentWarnings(steps, PEDIDO)).toEqual([])
  expect(contentWarnings([...steps, caption('99', '#p0', '(3–4 s)')], PEDIDO)).toEqual([dato('99', '#p0', '(3–4 s)')])
  // El orden en que llegan los avisos no cambia cuál es el paso.
  expect(contentWarnings([caption('99', '#p0', '(3–4 s)'), ...steps], PEDIDO)).toEqual([dato('99', '#p0', '(3–4 s)')])
})
