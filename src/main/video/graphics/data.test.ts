import { Script } from 'node:vm'
import { expect, it } from 'vitest'
import { motionGraphics } from '../motion-graphics'
import { graphicsSchema, parseGraphics } from './score'

const sales = {
  tipo: 'barras',
  valores: [
    { etiqueta: 'Enero', valor: 120 },
    { etiqueta: 'Febrero', valor: 180 },
    { etiqueta: 'Marzo', valor: 260 }
  ]
}

it('ofrece al modelo un componente de cifras que no inventa datos', () => {
  const datos = graphicsSchema.properties.escenas.items.properties.datos
  expect(datos.properties.tipo.enum).toEqual(['barras', 'linea', 'cifra'])
  expect(datos.description).toContain('Nunca inventes')
  expect(datos.properties.valores.items.properties.rotulo.description).toContain('igual que lo dio la persona')
})

it('muestra exactamente los valores recibidos, con el rótulo de la persona o la unidad', () => {
  const r = parseGraphics({
    duracion: 6,
    escenas: [
      { texto: 'Ventas', datos: sales },
      { texto: 'Crecimos', datos: { tipo: 'cifra', unidad: '%', valores: [{ etiqueta: 'en el trimestre', valor: 117 }] } },
      { texto: 'Precio', datos: { tipo: 'cifra', valores: [{ etiqueta: '2 kilos', valor: 1990, rotulo: '$1.990' }] } }
    ]
  })
  expect(r.scenes[0]!.data!.values.map((v) => v.text)).toEqual(['120', '180', '260'])
  expect(r.scenes[1]!.data!.values[0]!.text).toBe('117 %')
  expect(r.scenes[2]!.data!.values[0]!.text).toBe('$1.990')
  expect(
    parseGraphics({ duracion: 2, escenas: [{ texto: 'x', datos: { tipo: 'cifra', valores: [{ etiqueta: 'a', valor: 2.5 }] } }] }).scenes[0]!
      .data!.values[0]!.text
  ).toBe('2,5')
  expect(parseGraphics({ duracion: 2, escenas: [{ texto: 'Sin cifras' }] }).scenes[0]!.data).toBeNull()
})

it('rechaza comparaciones de un solo valor y campos desconocidos', () => {
  const one = { tipo: 'linea', valores: [{ etiqueta: 'Enero', valor: 1 }] }
  expect(() => parseGraphics({ duracion: 2, escenas: [{ texto: 'x', datos: one }] })).toThrow('al menos 2 valores; para uno usa cifra')
  expect(() => parseGraphics({ duracion: 2, escenas: [{ texto: 'x', datos: { ...sales, color: '#ffffff' } }] })).toThrow(
    'Campo no admitido'
  )
  expect(() =>
    parseGraphics({
      duracion: 2,
      escenas: [{ texto: 'x', datos: { tipo: 'barras', valores: Array(9).fill({ etiqueta: 'a', valor: 1 }) } }]
    })
  ).toThrow('entre 1 y 8')
})

it.each([
  [1080, 1920],
  [1080, 1080],
  [1920, 1080]
])('dibuja las cifras como texto del DOM en %i × %i, sin contadores intermedios', (w, h) => {
  const { html } = motionGraphics({ duracion: 4, escenas: [{ texto: 'Ventas', datos: sales }, { texto: 'Fin' }] }, [w, h])
  const script = html.split('<script>')[1]!.split('</script>')[0]!
  expect(() => new Script(script)).not.toThrow()
  expect(script).toContain('function drawData')
  expect(script).toContain('el.style.opacity')
  // El número que se ve es siempre el texto final: no se interpola ni se reescribe por fotograma.
  expect(script).not.toMatch(/textContent\s*=\s*(?:Math|String\(|.*toFixed)/)
  expect(html).not.toMatch(/innerHTML|Math\.random|Date\.now/)
})
