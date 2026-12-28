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
import { reviewDocument } from '../../main/documents/review'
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
  t?: string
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
    return { ...(raw?.t === 'e' ? { t: 'e' } : {}), f: raw?.f, v: raw?.v, text: g.sheets[sheet].cells[r]?.[c]?.text ?? '' }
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

  it.skipIf(skip)('planilla real de una IA: las participaciones guardan su cociente, no el redondeo declarado', async () => {
    const amounts = [420000, 185500, 38700, 45000, 21990]
    const declared = [0.59056, 0.260831, 0.054416, 0.063273, 0.03092]
    const cell = open(
      await render(
        spec(
          [
            ['Concepto', 'Monto (CLP)', '% del total'],
            ...amounts.map((n, i): XlsxCell[] => [`g${i}`, n, f(`B${i + 2}/$B$7`, declared[i])]),
            ['Total', f('SUM(B2:B6)', 711190), f('SUM(C2:C6)', 1)]
          ],
          { columnFormats: [null, 'currency', 'percent'] }
        )
      )
    )
    amounts.forEach((n, i) => expect(cell(`C${i + 2}`)).toMatchObject({ f: `B${i + 2}/$B$7`, v: n / 711190 }))
    expect(cell('C5').text).toBe('6.33%')
    expect([cell('B7').v, cell('C7').v, cell('C7').text]).toEqual([711190, 1, '100.00%'])
  })

  it.skipIf(skip)('denominador relativo o con la suma dentro, margen, IVA y variación; el total está antes o en otra hoja', async () => {
    const s = sanitizeDoc('xlsx', {
      sheets: [
        {
          name: 'Ventas',
          rows: [
            ['Mes', 'Venta', 'Costo', 'Margen', 'IVA', 'Parte', 'Variación'],
            ['Total', f('SUM(B3:B4)', 1), f('SUM(C3:C4)', 1), f('(B2-C2)/B2', 0.9), f('B2*19%', 1), f('SUM(F3:F4)', 2), null],
            ['Ene', 1200, 900, f('(B3-C3)/B3', 0.9), f("B3*'Datos base'!$A$1", 1), f('B3/SUM(B$3:B$4)', 0.9), null],
            ['Feb', 1500, 1000, f('(B4-C4)/B4', 0.9), f("B4*'Datos base'!A1", 1), f('=B4/B$2', 0.9), f('B4/B3-1', 0.9)]
          ]
        },
        { name: 'Datos base', rows: [[0.19]] }
      ]
    }) as XlsxSpec
    const cell = open(await render(s))
    const want = {
      B2: 2700,
      C2: 1900,
      D2: 800 / 2700,
      E2: 513,
      F2: 1,
      D3: 0.25,
      E3: 228,
      F3: 1200 / 2700,
      D4: 1 / 3,
      E4: 285,
      F4: 1500 / 2700,
      G4: 0.25
    }
    for (const [ref, n] of Object.entries(want)) expect(cell(ref).v, ref).toBeCloseTo(n, 12)
  })

  it.skipIf(skip)('división por cero: el archivo guarda el error de Excel, no la cifra declarada (ni un 0 si no se declaró)', async () => {
    for (const value of [0.437, 0, undefined]) {
      const bytes = await render(
        spec([
          ['Grupo', 'Valor', 'Tasa'],
          ['Norte', 12, { formula: 'B2/$B$3', value } as XlsxCell],
          ['Sur', 0, { formula: 'SUM(C2)', value } as XlsxCell]
        ])
      )
      const cell = open(bytes)
      expect(cell('C2'), String(value)).toMatchObject({ t: 'e', f: 'B2/$B$3', text: '#DIV/0!' })
      expect(cell('C3'), String(value)).toMatchObject({ t: 'e', f: 'SUM(C2)', text: '#DIV/0!' })
      const r = await reviewDocument('xlsx', bytes)
      expect(r.items.filter((i) => !i.ok).map((i) => i.text)).toEqual(['Celdas con error: Hoja!C2 (#DIV/0!), Hoja!C3 (#DIV/0!)'])
      expect(r.items.some((i) => /recalculadas/.test(i.text))).toBe(false)
    }
  })

  it.skipIf(skip)('ciclo: ninguna cifra en el archivo, y la revisión lo marca aunque el modelo declare 0 o nada', async () => {
    const books: Array<[string, (value: number | undefined) => XlsxCell[][], string[]]> = [
      [
        'indirecto',
        (value) => [
          ['x', 'y', 'z'],
          ['Uno', 9, { formula: 'B2/C3', value } as XlsxCell],
          ['Dos', 11, { formula: 'SUM(C2)', value } as XlsxCell]
        ],
        ['C2', 'C3']
      ],
      [
        'por rango, con un dependiente',
        (value) => [['x'], [1], [{ formula: 'SUM(A2:A3)', value } as XlsxCell], [{ formula: 'A3*2', value } as XlsxCell]],
        ['A3', 'A4']
      ],
      [
        'con otra función',
        (value) => [['x'], [{ formula: 'ROUND(A3,0)', value } as XlsxCell], [{ formula: 'A2+1', value } as XlsxCell]],
        ['A2', 'A3']
      ]
    ]
    for (const [name, rows, refs] of books)
      for (const value of [0.617, 0, undefined]) {
        const s = spec(rows(value))
        const bytes = await render(s)
        const cell = open(bytes)
        for (const ref of refs) expect([cell(ref).v, cell(ref).text], `${name} ${ref} ${value}`).toEqual(['', ''])
        for (const r of [await reviewDocument('xlsx', bytes), await reviewDocument('xlsx', bytes, s)]) {
          expect(r.ok, `${name} ${value}`).toBe(false)
          expect(r.items.find((i) => /Referencia circular/.test(i.text))?.text).toContain(refs.map((x) => `Hoja!${x}`).join(', '))
          expect(r.items.some((i) => /recalculadas|coinciden con|calculado por/.test(i.text))).toBe(false)
        }
      }
  })

  it.skipIf(skip)('ciclo entre hojas: solo pierden el valor las celdas que dependen de él', async () => {
    const s = sanitizeDoc('xlsx', {
      sheets: [
        { name: 'A & B', rows: [[f("'Dos'!A1*2", 5), f('SUM(C1:D1)', 9), 3, 4]] },
        { name: 'Dos', rows: [[f("SUM('A & B'!A1:A1)", 5), 'nota <1>']] }
      ]
    }) as XlsxSpec
    const cell = open(await render(s))
    expect([cell('A1').v, cell('A1', 1).v]).toEqual(['', ''])
    expect([cell('B1').v, cell('C1').v, cell('B1', 1).v]).toEqual([7, 3, 'nota <1>'])
  })

  it.skipIf(skip)(
    'un libro grande con miles de fórmulas, en tiempo acotado',
    async () => {
      const n = 3000
      const rows: XlsxCell[][] = [['id', 'monto', 'parte', 'saldo']]
      for (let i = 2; i <= n + 1; i++) rows.push([`f${i}`, i, f(`B${i}/$B$${n + 2}`, 0), f(i > 2 ? `D${i - 1}+B${i}` : 'B2', 0)])
      const total = ((n + 1) * (n + 2)) / 2 - 1
      rows.push(['Total', f(`SUM(B2:B${n + 1})`, 0), f(`SUM(C2:C${n + 1})`, 0)])
      const bytes = await render(spec(rows))
      const cell = open(bytes)
      expect([cell(`B${n + 2}`).v, cell(`D${n + 1}`).v]).toEqual([total, total])
      expect(cell('C100').v).toBeCloseTo(100 / total, 15)
      expect((await reviewDocument('xlsx', bytes)).items.some((i) => i.text.startsWith(`${2 * n + 2} de ${2 * n + 2} `))).toBe(true)
    },
    20_000
  )
})

describe.skipIf(!grid)('GridCraft como segundo calculador', () => {
  it('cientos de fórmulas generadas con semilla dan lo mismo por las dos rutas', async () => {
    let seed = 20261224
    const next = (n: number): number => (seed = (seed * 48271) % 2147483647) % n
    const pick = <T>(xs: readonly T[]): T => xs[next(xs.length)]
    const ref = (row: number): string => `${pick(['', '', '$'])}${pick(['A', 'B', 'C'])}${pick(['', '$'])}${row}`
    const term = (row: number, depth: number): string => {
      const kind = next(depth > 2 ? 3 : 7)
      if (kind < 2) return ref(1 + next(row))
      if (kind === 2) return pick(['2', '0.19', '19%', '1.5E-3', '100', '7.25'])
      if (kind === 3) return `SUM(${ref(1 + next(row))}:${ref(1 + next(row))})`
      if (kind === 4) return `-${term(row, depth + 1)}`
      const e = `${term(row, depth + 1)}${pick(['+', '-', '*', '/', ' - ', ' / '])}${term(row, depth + 1)}`
      return kind === 5 ? `(${e})` : e
    }
    // Los datos van en A:C; la columna D encadena fórmulas que a veces citan resultados de más arriba.
    const rows: XlsxCell[][] = Array.from({ length: 600 }, (_, r) => [
      next(20000) / 100,
      (next(9000) - 4500) / 10,
      next(12) ? 1 + next(500) : null,
      f(r > 3 && !next(4) ? `D${1 + next(r)}/${1 + next(9)}+${term(r + 1, 0)}` : term(r + 1, 0), 777)
    ])
    const s = spec(rows)
    const [ours, theirs] = [open(await renderXlsx(s)), open(await renderChatGrid(grid!, s))]
    let numbers = 0
    let errors = 0
    rows.forEach((row, i) => {
      const [a, b] = [ours(`D${i + 1}`), theirs(`D${i + 1}`)]
      const formula = (row[3] as { formula: string }).formula
      expect([a.t, a.t && a.text], formula).toEqual([b.t, b.t && b.text])
      if (a.t) return void errors++
      const [x, y] = [a.v as number, b.v as number]
      expect(Math.abs(x - y), `${formula}: ${x} y ${y}`).toBeLessThanOrEqual(1e-12 * Math.max(1, Math.abs(x)))
      numbers++
    })
    expect(numbers).toBeGreaterThan(500)
    expect(errors).toBeGreaterThan(0)
  })
})

describe.each(ROUTES)('tipo de la celda en el archivo: %s', (name, skip, render) => {
  it.skipIf(skip)('un texto que imita un error sigue siendo texto; una división por cero demostrada es un error de Excel', async () => {
    const bytes = await render(
      spec([
        ['x', 'y', 'z'],
        [5, f('"#DIV/0!"', '#DIV/0!'), f('A2/0', 123)],
        [0, f('IF(A2>1,"#DIV/0!","")', '#DIV/0!'), f('A2/A3', '#DIV/0!')],
        [null, 'nota', f('SUM(C2:C3)', 9)]
      ])
    )
    const cell = open(bytes)
    for (const ref of ['B2', 'B3']) expect(cell(ref), ref).toEqual({ f: expect.any(String), v: '#DIV/0!', text: '#DIV/0!' })
    for (const ref of ['C2', 'C3', 'C4']) expect(cell(ref), ref).toMatchObject({ t: 'e', text: '#DIV/0!' })
    // Quien abre el archivo ve lo mismo en las dos: la revisión marca ambas y distingue cuál es texto.
    const r = await reviewDocument('xlsx', bytes)
    expect(r.items.find((i) => !i.ok)?.text).toBe(
      'Celdas con error: Hoja!B2 (texto «#DIV/0!»), Hoja!C2 (#DIV/0!), Hoja!B3 (texto «#DIV/0!»), Hoja!C3 (#DIV/0!), Hoja!C4 (#DIV/0!)'
    )
  })
  it.skipIf(skip)(
    'división por cero dentro de una función que no se recalcula: el respaldo conserva lo declarado, sin volverlo error',
    async () => {
      const cell = open(await render(spec([['x'], [5], [f('ROUND(A2/0,2)', '#DIV/0!')], [f('ROUND(A2/0,2)', 'sin base')]])))
      if (name === 'GridCraft') expect([cell('A3').t, cell('A4').t]).toEqual(['e', 'e'])
      else
        expect([cell('A3'), cell('A4')].map((x) => [x.t, x.v])).toEqual([
          [undefined, '#DIV/0!'],
          [undefined, 'sin base']
        ])
    }
  )
})

describe('respaldo: lo que no se puede demostrar', () => {
  it('conserva la fórmula y el valor declarado, sin inventar otro', async () => {
    const cell = open(
      await renderXlsx(
        spec([
          ['a', 'b'],
          [2, 3],
          [f('ABS(A2*B2)', 6), f('ROUND(SUM(A2:B2),0)', 5)],
          [f('SUM(A2:A3)', 8), f('=SUM(B2:B2)', 1)]
        ])
      )
    )
    expect(cell('A3')).toMatchObject({ f: 'ABS(A2*B2)', v: 6 })
    expect(cell('B3')).toMatchObject({ f: 'ROUND(SUM(A2:B2),0)', v: 5 })
    expect(cell('A4')).toMatchObject({ f: 'SUM(A2:A3)', v: 8 }) // incluye una celda sin comprobar
    expect(cell('B4')).toMatchObject({ f: 'SUM(B2:B2)', v: 3 }) // el «=» de más no pasa al archivo
  })
  it('sin valor declarado la celda queda vacía: ni 0 ni otra cifra, y la revisión lo dice', async () => {
    const s = spec([
      ['x'],
      [4],
      [{ formula: 'ROUND(A2,0)' } as XlsxCell],
      [{ formula: 'NOEXISTE(A2)' } as XlsxCell],
      [{ formula: 'A2/Ausente!A1' } as XlsxCell]
    ])
    const bytes = await renderXlsx(s)
    const cell = open(bytes)
    for (const ref of ['A3', 'A4', 'A5']) expect([cell(ref).v, cell(ref).text], ref).toEqual(['', ''])
    const r = await reviewDocument('xlsx', bytes)
    expect(r.items.find((i) => !i.ok && /sin valor recalculado/.test(i.text))?.text).toContain('3 fórmula(s)')
  })
  it('un ciclo que quizá no llega a leerse conserva el valor, pero no se da por comprobado', async () => {
    const bytes = await renderXlsx(spec([['x'], [f('IF(1>0,1,A3)', 1)], [f('IF(1>0,1,A2)', 1)]]))
    expect(open(bytes)('A2').v).toBe(1)
    const r = await reviewDocument('xlsx', bytes)
    expect([r.ok, r.items.find((i) => i.note)?.text]).toEqual([
      true,
      expect.stringContaining('Posible referencia circular, sin comprobar: Hoja!A2, Hoja!A3')
    ])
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
