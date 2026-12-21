import { describe, expect, it, vi } from 'vitest'
import { locateText } from './screen-text'

const img = Buffer.from('imagen')
const label = { text: 'Revisar edición', x: 0.5, y: 0.25, width: 0.25, height: 0.5 }
const other = { ...label, text: 'contenido privado' }
const lookup = (rows: unknown, query = label.text) => locateText(img, 800, 600, query, { read: async () => rows })

describe('texto ya visible en la captura concedida', () => {
  it('normaliza Unicode y espacios, calcula el centro en píxeles de captura y omite el resto del contenido', async () => {
    expect(await lookup([label, other], ' REVISAR  EDICIO\u0301N ')).toEqual({ status: 'unique', point: { x: 500, y: 300 } })
  })
  it('no selecciona la primera de dos coincidencias', async () => {
    expect(await lookup([label, other, { ...label, y: 0.5 }])).toEqual({ status: 'ambiguous' })
  })
  it.each(['edición', 'Revisar edicion', 'Revisar edición 2', 'Revisar edición!'])(
    'no deduce una coordenada a partir de %s',
    async (query) => {
      expect(await lookup([label], query)).toEqual({ status: 'missing' })
    }
  )
  it.each([
    null,
    {},
    [],
    { ...other, x: NaN },
    { ...other, width: -1 },
    { ...other, x: '0.2' },
    { ...other, height: 1 },
    { ...other, text: 'x'.repeat(260) }
  ])('rechaza líneas dañadas sin rescatar una coincidencia incompleta %j', async (bad) => {
    expect(await lookup([label, bad])).toEqual({ status: 'unavailable' })
  })
  it('descarta respuestas truncables, vacías o ilegibles', async () => {
    for (const result of [null, '', {}, [label, ...Array(350).fill(other)]]) expect(await lookup(result)).toEqual({ status: 'unavailable' })
    expect(await lookup([])).toEqual({ status: 'missing' })
  })
  it('no arranca el lector con entradas excesivas o sin imagen', async () => {
    const read = vi.fn(async () => [])
    for (const [buf, w, h, query] of [
      [img, 10000, 10000, 'texto'],
      [img, 0, 100, 'texto'],
      [img, 2, 1, '?'],
      [Buffer.alloc(0), 100, 100, 'texto'],
      [Buffer.alloc(12 * 1024 * 1024 + 1), 1, 1, 'texto']
    ] as const)
      expect(await locateText(buf, w, h, query, { read })).toEqual({ status: 'unavailable' })
    expect(read).not.toHaveBeenCalled()
  })
  it('no transmite errores privados del lector', async () => {
    expect(
      await locateText(img, 8, 6, 'texto', {
        read: async () => {
          throw Error('dato privado')
        }
      })
    ).toEqual({ status: 'unavailable' })
  })
})
