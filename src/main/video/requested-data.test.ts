import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { seriousWarning } from './content-review'
import { warningCategory } from './refinement'
import { missingRequested, missingRequestedWarning, previewReadyAction, requestedItems } from './requested-data'

const items = (request: string): string[] => requestedItems(request).map((i) => i.text)

describe('datos del pedido que deben verse', () => {
  it('reconoce nombre, precio, teléfono, correo y citas, no el tema ni el formato', () => {
    expect(
      items('necesito un video cuadrado de 10 seg para la verduleria Don Tito: esta semana 2 kilos de tomate a $1.990. sin voz ni musica')
    ).toEqual(['$1.990', 'Don Tito'])
    expect(items('se perdio mi gato, que llamen al 9 1234 5678 o escriban a hola@casa.cl, video 1080x1920 de 12 s')).toEqual([
      'hola@casa.cl',
      '9 1234 5678'
    ])
    expect(items("anima la frase 'lo simple tambien es bonito', cuadrado")).toEqual(['lo simple tambien es bonito'])
    expect(items('Make a 15 second promo for Quillo, a notes app. Modern and playful, English text only, for Instagram')).toEqual([
      'Quillo'
    ])
    expect(items('Haz un video sobre el agua. Que sea bonito')).toEqual([])
  })
  it('no pide mostrar lo que la persona excluye o usa de referencia', () => {
    expect(items('cambia el fondo y quita el nombre Don Tito')).toEqual([])
    expect(items('una promo de zapatos, estilo Apple, sin mencionar a Falabella')).toEqual([])
  })
  it('un encargo largo lleno de nombres no genera una lista de exigencias', () => {
    const brief = Array.from({ length: 20 }, (_, i) => `habla con Persona${String.fromCharCode(65 + i)}`).join(', ')
    expect(items(brief)).toEqual([])
  })
  it('ningún pedido del banco exige algo ajeno a su contenido', () => {
    const { pedidos } = JSON.parse(readFileSync(join(__dirname, '../../../scripts/video/banco/pedidos.json'), 'utf8')) as {
      pedidos: { id: string; texto: string }[]
    }
    const found = Object.fromEntries(pedidos.map((p) => [p.id, items(p.texto)]))
    expect(found['receta']).toEqual([])
    expect(found['comparacion']).toEqual([])
    expect(found['cumpleanos']).toEqual(['Antonia'])
    expect(found['logo-raiz']).toEqual(['Raíz'])
    expect(found['cafe-detallado']).toEqual(expect.arrayContaining(['$1.800', '$2.600', '$3.000']))
    for (const list of Object.values(found)) for (const text of list) expect(text).not.toMatch(/video|escena|segundo/i)
  })
})

describe('datos del pedido que el video no muestra', () => {
  const request = 'promo cuadrada para la verduleria Don Tito: tomate a $1.990'
  it('caso real: el MP4 decía el precio y nunca el nombre del negocio', () => {
    expect(missingRequested(request, ['2 kilos de tomate a $1.990'])).toEqual(['Don Tito'])
    const warning = missingRequestedWarning(['Don Tito'])
    expect(warning).toContain('"Don Tito"')
    expect(seriousWarning(warning)).toBe(false)
    expect(warningCategory(warning)).toBe('datos')
  })
  it('lo encuentra con otra grafía, letra a letra o repartido en escenas', () => {
    expect(missingRequested(request, ['VERDULERÍA DON TITO', '$ 1.990 los 2 kg'])).toEqual([])
    expect(missingRequested(request, ['D o n T i t o $1.990'])).toEqual([])
    expect(missingRequested("anima 'lo simple es bonito'", ['lo simple', 'es bonito'])).toEqual([])
  })
  it('un precio partido no basta y sin textos leídos no afirma nada', () => {
    expect(missingRequested(request, ['Don Tito', '$1', '990'])).toEqual(['$1.990'])
    expect(missingRequested(request, [])).toEqual([])
  })
})

it('una vista previa sin bloqueos lleva a exportar, salvo que falte un dato o el video sea casi solo texto', () => {
  expect(previewReadyAction([], ['La imagen está quieta el 60 % del tiempo'])).toMatch(/^Sin bloqueos técnicos\. .*pasa a video_render/)
  const both = previewReadyAction(['Don Tito'], ['Todo el video es texto y una sola figura simple: no llega a ser una ilustración.'])
  expect(both).toContain('"Don Tito" viene en el pedido')
  expect(both).toContain('casi solo texto')
  // Nunca obliga: un pedido tipográfico o minimalista se exporta igual.
  expect(both).toContain('si el pedido lo quiere así, pasa a video_render')
})
