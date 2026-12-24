/**
 * Lo que el archivo .xlsx FINAL muestra como resultado de cada fórmula, por las dos rutas: el respaldo (exceljs) y GridCraft. Se lee como lo hace
 * el visor (SheetJS → `workbookToGrid`), sin recalcular. Con `GRIDCRAFT_CLI=<ruta>` se comprueba además con el programa real, que sirve de
 * segundo calculador independiente.
 */
import { describe, expect, it } from 'vitest'
import XLSX from 'xlsx'
import type { XlsxCell, XlsxSpec } from '@shared/chat-doc-spec'
import { isXlsxSpec } from '@shared/chat-doc-spec'
import { sanitizeDoc } from '@shared/chat-doc-sanitize'
import { renderXlsx } from '../../main/extras/render-xlsx'
import { renderChatGrid } from '../../main/office/craft/chat-grid'
import { workbookToGrid } from './model'

const grid = process.env.GRIDCRAFT_CLI
const ROUTES: Array<[string, boolean, (s: XlsxSpec) => Promise<Buffer>]> = [
  ['respaldo', false, renderXlsx],
  ['GridCraft', !grid, (s) => renderChatGrid(grid!, s)]
]
const f = (formula: string, value: number | string): XlsxCell => ({ formula, value })
const spec = (rows: XlsxCell[][], extra: Partial<XlsxSpec['sheets'][0]> = {}): XlsxSpec => {
  const s = sanitizeDoc('xlsx', { sheets: [{ name: 'Hoja', rows, ...extra }] })
  if (!isXlsxSpec(s)) throw new Error('libro inválido')
  return s
}
interface Saved {
  f?: string
  v?: unknown
  text: string
}
function open(bytes: Buffer): (ref: string, sheet?: number) => Saved {
  const wb = XLSX.read(bytes, { type: 'buffer', dense: true, cellStyles: true, bookFiles: true })
  const g = workbookToGrid(wb)
  return (ref, sheet = 0) => {
    const { r, c } = XLSX.utils.decode_cell(ref)
    const raw = (wb.Sheets[wb.SheetNames[sheet]] as unknown as { '!data': XLSX.CellObject[][] })['!data'][r]?.[c]
    return { f: raw?.f, v: raw?.v, text: g.sheets[sheet].cells[r]?.[c]?.text ?? '' }
  }
}

describe.each(ROUTES)('valor guardado en el archivo: %s', (_name, skip, render) => {
  it.skipIf(skip)('suma mal declarada: el archivo guarda y muestra la correcta, con su fórmula y su formato', async () => {
    const cell = open(
      await render(
        spec(
          [
            ['Categoría', 'Monto'],
            ['A', 420000],
            ['B', 185500],
            ['C', 38700],
            ['D', 45000],
            ['E', 21990],
            ['Total', f('SUM(B2:B6)', 713190)]
          ],
          { columnFormats: [null, 'currency'] }
        )
      )
    )('B7')
    expect(cell).toEqual({ f: 'SUM(B2:B6)', v: 711190, text: '$711,190' })
  })

  it.skipIf(skip)('suma bien declarada: no cambia', async () => {
    const cell = open(
      await render(
        spec([
          ['x', 'y'],
          ['a', 5],
          ['b', 7],
          ['Total', f('SUM(B2:B3)', 12)]
        ])
      )
    )('B4')
    expect(cell).toMatchObject({ f: 'SUM(B2:B3)', v: 12, text: '12' })
  })

  it.skipIf(skip)('decimales, negativos, resultado cero y valor declarado como texto o ya redondeado', async () => {
    const cell = open(
      await render(
        spec(
          [
            ['a', 'b', 'c', 'd', 'e'],
            [0.1, 19.99, 5, 10.4, 1.005],
            [0.2, -5.01, -5, 10.4, 2.005],
            [f('SUM(A2:A3)', 0.31), f('SUM(B2:B3)', 15), f('SUM(C2:C3)', 10), f('SUM(D2:D3)', 21), f('SUM(E2:E3)', '3,01')]
          ],
          { columnFormats: ['decimal', 'decimal', 'integer', 'integer', null] }
        )
      )
    )
    expect(cell('A4').v).toBeCloseTo(0.3, 12)
    expect(cell('A4').text).toBe('0.30')
    expect(cell('B4').v).toBeCloseTo(14.98, 12)
    expect(cell('C4')).toMatchObject({ v: 0, text: '0' })
    // El formato redondea lo que se ve; el valor guardado conserva los decimales, como en Excel.
    expect(cell('D4').v).toBeCloseTo(20.8, 12)
    expect(cell('D4').text).toBe('21')
    expect(cell('E4').v).toBeCloseTo(3.01, 12)
  })

  it.skipIf(skip)('subtotales, varias columnas y total entre hojas', async () => {
    const s = sanitizeDoc('xlsx', {
      sheets: [
        {
          name: 'Resumen',
          rows: [
            ['Año', 'Total'],
            ['2026', f("SUM('Detalle 2026'!B5:C5)", 1)]
          ]
        },
        {
          name: 'Detalle 2026',
          rows: [
            ['x', 'n', 'm'],
            ['a', 1, 100],
            ['b', 2, 200],
            ['c', 3, 300],
            ['Total', f('SUM(B2:B4)', 7), f('SUM(C2:C4)', 700)]
          ]
        }
      ]
    }) as XlsxSpec
    const cell = open(await render(s))
    expect(cell('B2').v).toBe(606)
    expect([cell('B5', 1).v, cell('C5', 1).v]).toEqual([6, 600])
  })

  it.skipIf(skip)('tamaños de 1 a 5.000 filas con cifras variadas: siempre la suma del rango', async () => {
    let seed = 20261223
    const next = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647
    for (const n of [1, 2, 37, 400, 401, 4998]) {
      const cents = Array.from({ length: n }, () => Math.round((next() - 0.2) * 1e8))
      const rows: XlsxCell[][] = [['id', 'monto'], ...cents.map((c, i): XlsxCell[] => [`f${i}`, c / 100])]
      const real = cents.reduce((a, c) => a + c, 0) / 100
      rows.push(['Total', f(`SUM(B2:B${n + 1})`, real + 2000)])
      const cell = open(await render(spec(rows, { columnFormats: [null, 'decimal'] })))(`B${n + 2}`)
      expect(cell.f, `${n} filas`).toBe(`SUM(B2:B${n + 1})`)
      expect(cell.v as number, `${n} filas`).toBeCloseTo(real, 4)
    }
  })
})

describe('respaldo: lo que no se puede demostrar', () => {
  it('conserva la fórmula y el valor declarado, sin inventar otro', async () => {
    const cell = open(
      await renderXlsx(
        spec([
          ['a', 'b'],
          [2, 3],
          [f('A2*B2', 6), f('ROUND(SUM(A2:B2),0)', 5)],
          [f('SUM(A2:A3)', 8), f('=SUM(B2:B2)', 1)]
        ])
      )
    )
    expect(cell('A3')).toMatchObject({ f: 'A2*B2', v: 6 })
    expect(cell('B3')).toMatchObject({ f: 'ROUND(SUM(A2:B2),0)', v: 5 })
    expect(cell('A4')).toMatchObject({ f: 'SUM(A2:A3)', v: 8 }) // incluye una celda sin comprobar
    expect(cell('B4')).toMatchObject({ f: 'SUM(B2:B2)', v: 3 }) // el «=» de más no pasa al archivo
  })
  it('usa el nombre de hoja que queda en el archivo, no el que se recortó', async () => {
    const long = 'Un nombre de hoja demasiado largo para Excel'
    const s = {
      sheets: [
        { name: 'R', rows: [[f(`SUM('${long}'!A1)`, 4), f(`SUM('${long.slice(0, 31)}'!A1)`, 4)]] },
        { name: long, rows: [[9]] }
      ]
    } as XlsxSpec
    const cell = open(await renderXlsx(s))
    expect([cell('A1').v, cell('B1').v]).toEqual([4, 9])
  })
})
