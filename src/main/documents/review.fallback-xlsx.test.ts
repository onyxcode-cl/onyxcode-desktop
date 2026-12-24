/**
 * Respaldo sin ArtCraft (F8-B246): lo que sale de `renderBytes` cuando DeckCraft/GridCraft no están (pptxgenjs, exceljs) tiene que pasar por la
 * revisión de `documentos_crear` sin ✘ que el modelo no pueda corregir desde el spec.
 */
import { describe, expect, it, vi } from 'vitest'
import type { XlsxSpec } from '@shared/chat-doc-spec'

vi.mock('../extras/artifact-window', () => ({ renderHtmlToPdf: vi.fn() }))
vi.mock('../office/craft/service', () => ({
  craftService: () => ({ status: () => ({ state: 'missing', bins: {} }), installNow: async () => ({ ok: false }) })
}))
vi.mock('../office/craft/craft-problems', () => ({ recordCraftProblem: () => undefined }))

import { renderBytes } from './engine'
import JSZip from 'jszip'
import { reviewDocument, reviewSummary } from './review'

describe('sin GridCraft: el valor de una fórmula no se da por calculado', () => {
  it('una suma mal hecha por el modelo sale corregida en el archivo, y la revisión avisa si declaró otra cifra', async () => {
    const spec = {
      sheets: [
        {
          name: 'Resumen',
          rows: [
            ['Región', 'Monto'],
            ['Norte', 100],
            ['Sur', 765],
            ['Total', { formula: 'SUM(B2:B3)', value: 800 }],
            ['Redondeo', { formula: 'ROUND(B4,-1)', value: 9 }]
          ]
        }
      ]
    } as unknown as XlsxSpec
    const bytes = await renderBytes({ kind: 'xlsx', data: spec }, 'prueba')
    const r = await reviewDocument('xlsx', bytes)
    expect(r.items.some((i) => i.ok && !i.note && /1 de 2 fórmula\(s\) recalculadas/.test(i.text))).toBe(true)
    expect(r.items.find((i) => i.note)?.text).toContain('1 fórmula sin comprobar') // la otra no se da por comprobada
    expect((await reviewDocument('xlsx', bytes, spec)).items.find((i) => !i.ok && /declaraste/.test(i.text))?.text).toContain(
      'declaraste 800, la fórmula da 865'
    )
    // Un valor guardado que no es la suma de su rango se dice.
    const zip = await JSZip.loadAsync(bytes)
    const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string')
    expect(xml).toContain('<v>865</v>')
    zip.file('xl/worksheets/sheet1.xml', xml.replace('<v>865</v>', '<v>800</v>'))
    const bad = await reviewDocument('xlsx', await zip.generateAsync({ type: 'nodebuffer' }))
    expect(bad.ok).toBe(false)
    expect(bad.items.find((i) => !i.ok)?.text).toContain('Resumen!B4 (guarda 800, la fórmula da 865)')
  })

  it('exceljs guarda el valor que puso el modelo en lo que no se puede recalcular: la revisión no lo marca ✔', async () => {
    const spec = {
      sheets: [
        {
          name: 'Resumen',
          rows: [
            ['Región', 'Monto'],
            ['Norte', 100],
            ['Sur', 765],
            ['Total', { formula: 'ROUND(B2+B3,0)', value: 800 }]
          ]
        }
      ]
    } as unknown as XlsxSpec
    const bytes = await renderBytes({ kind: 'xlsx', data: spec }, 'prueba')
    const r = await reviewDocument('xlsx', bytes)
    const note = r.items.find((i) => i.note)
    expect(note?.text).toContain('NO se recalculó')
    expect(note?.text).not.toContain('escribió el modelo')
    expect(r.items.some((i) => /tienen su valor calculado/.test(i.text))).toBe(false)
    expect(r.ok).toBe(true) // aviso, no ✘: no empuja a recrear el archivo
    const summary = await reviewSummary('xlsx', bytes)
    expect(summary).toContain('ℹ')
    expect(summary).toContain('RESULTADO: OK (solo estructura)')
    // El mismo libro con la marca de GridCraft: la marca no prueba nada, la revisión dice lo mismo.
    const zip = await JSZip.loadAsync(bytes)
    zip.file('docProps/app.xml', '<Properties><Application>GridCraft</Application></Properties>')
    const grid = await reviewDocument('xlsx', await zip.generateAsync({ type: 'nodebuffer' }))
    expect(grid).toEqual(r)
  })

  it('un porcentaje declarado con redondeo no es un fallo; uno equivocado, sí', async () => {
    const book = (declared: number): XlsxSpec =>
      ({
        sheets: [
          {
            name: 'Gastos',
            rows: [
              ['Categoría', 'Monto', '% del total'],
              ['Arriendo', 666190, { formula: 'B2/$B$4', value: 0.9367 }],
              ['Transporte', 45000, { formula: 'B3/$B$4', value: declared }],
              ['Total', { formula: 'SUM(B2:B3)', value: 711190 }, { formula: 'SUM(C2:C3)', value: 1 }]
            ],
            columnFormats: [null, 'currency', 'percent']
          }
        ]
      }) as unknown as XlsxSpec
    const review = async (declared: number): Promise<Awaited<ReturnType<typeof reviewDocument>>> =>
      reviewDocument('xlsx', await renderBytes({ kind: 'xlsx', data: book(declared) }, 'prueba'), book(declared))
    for (const rounded of [0.0633, 0.063, 0.06, 0.063273]) {
      const r = await review(rounded)
      expect(
        r.items.filter((i) => !i.ok),
        String(rounded)
      ).toEqual([])
      expect(r.items.some((i) => /4 de 4 fórmula\(s\) recalculadas/.test(i.text))).toBe(true)
    }
    expect((await review(0.33)).items.find((i) => !i.ok)?.text).toContain('declaraste 0.33, la fórmula da 0.063274')
  })
})
