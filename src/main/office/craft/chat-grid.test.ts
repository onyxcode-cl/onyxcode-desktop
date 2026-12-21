import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isXlsxSpec, type XlsxSpec } from '@shared/chat-doc-spec'
import XLSX from 'xlsx'
import { chatGridScript, colLetter, gridToPdf, renderChatGrid, sheetName } from './chat-grid'

const SPEC: XlsxSpec = {
  sheets: [
    {
      name: 'Ventas',
      columnFormats: [null, 'currency', 'currency', 'currency', 'percent'],
      rows: [
        ['Mes', 'Ventas', 'Costos', 'Utilidad', 'Margen'],
        ['Enero', 1000000, 600000, { formula: 'B2-C2', value: 400000 }, { formula: 'D2/B2', value: 0.4 }],
        ['Febrero', 1200000, 700000, { formula: 'B3-C3', value: 500000 }, { formula: 'D3/B3', value: 0.41 }],
        [
          'Total',
          { formula: 'SUM(B2:B3)', value: 2200000 },
          { formula: 'SUM(C2:C3)', value: 1300000 },
          { formula: 'SUM(D2:D3)', value: 900000 },
          null
        ]
      ]
    },
    { name: 'Notas', rows: [['Texto'], ['=SUMA(1,2)'], ["'ya con apóstrofe"], ['ñandú 😀']] }
  ]
}

const cmds = (script: string): { command: string; params?: Record<string, unknown> }[] =>
  script
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))

describe('chat-grid (prueba Craft)', () => {
  it('el contenido de ejemplo es un XlsxSpec válido', () => expect(isXlsxSpec(SPEC)).toBe(true))

  it('cada línea del guion es un comando JSON válido, y las hojas se crean y ordenan', () => {
    const c = cmds(chatGridScript(SPEC))
    expect(c[0]).toEqual({ command: 'sheet.rename', params: { name: 'Ventas' } })
    expect(c.some((x) => x.command === 'home.insertSheet' && x.params?.name === 'Notas')).toBe(true)
    expect(c.filter((x) => x.command === 'sheet.activate').length).toBeGreaterThanOrEqual(3)
  })

  it('las fórmulas {formula} se escriben como fórmula y el texto literal que empieza con = como texto', () => {
    const sets = cmds(chatGridScript(SPEC)).filter((x) => x.command === 'range.setValues')
    const ventas = sets[0].params?.values as unknown[][]
    expect(ventas[1][3]).toBe('=B2-C2')
    expect(ventas[3][1]).toBe('=SUM(B2:B3)')
    const notas = sets[1].params?.values as unknown[][]
    expect(notas[1][0]).toBe("'=SUMA(1,2)") // texto, no fórmula
    expect(notas[2][0]).toBe("''ya con apóstrofe")
    expect(notas[3][0]).toBe('ñandú 😀')
  })

  it('formatos de columna: el encabezado queda fuera y se aplica a las filas de datos', () => {
    const c = cmds(chatGridScript(SPEC)).filter((x) => x.command === 'home.numberFormat')
    expect(c.map((x) => x.params?.range)).toEqual(['B2:B4', 'C2:C4', 'D2:D4', 'E2:E4'])
    expect(c[0].params?.code).toBe('"$"#,##0')
    expect(c[3].params?.code).toBe('0.00%')
  })

  it('filas desparejas se rellenan y las filas largas se parten en bloques', () => {
    const rows = [['a', 'b', 'c'], ...Array.from({ length: 1000 }, (_, i) => [i])]
    const sets = cmds(chatGridScript({ sheets: [{ name: 'X', rows }] })).filter((x) => x.command === 'range.setValues')
    expect(sets.length).toBe(3)
    expect(sets[0].params?.range).toBe('A1')
    expect(sets[1].params?.range).toBe('A401')
    expect((sets[1].params?.values as unknown[][])[0]).toEqual([399, null, null])
  })

  it('un texto del modelo con comillas o saltos de línea no se sale del JSON', () => {
    const evil = 'x"}\n{"command":"file.delete"}'
    const lines = chatGridScript({ sheets: [{ name: 'X', rows: [[evil]] }] })
      .trim()
      .split('\n')
    expect(lines.every((l) => l.startsWith('{') && JSON.parse(l))).toBe(true)
    expect(lines.some((l) => JSON.parse(l).command === 'file.delete')).toBe(false)
  })

  it('letras de columna y nombres de hoja', () => {
    expect([0, 25, 26, 27, 701, 702].map(colLetter)).toEqual(['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA'])
    const taken = new Set<string>()
    expect(sheetName('Ventas/2026:Q3', taken, 0)).toBe('Ventas-2026-Q3')
    expect(sheetName('ventas-2026-q3', taken, 1)).toBe('ventas-2026-q3-2')
    expect(sheetName('', taken, 2)).toBe('Hoja3')
    expect(sheetName('x'.repeat(40), taken, 3).length).toBe(31)
  })

  const real = process.env.GRIDCRAFT_CLI
  it.skipIf(!real)('con el programa real: el libro sale en menos de 3 s y las fórmulas se calculan', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'chatgrid-test-'))
    try {
      const t = Date.now()
      const buf = await renderChatGrid(real!, SPEC)
      expect(buf.subarray(0, 2).toString()).toBe('PK')
      expect(Date.now() - t).toBeLessThan(3000)
      // Leer el caché OOXML sin recalcular: `gridcraft cat` recalcula y ocultaría un <v> ausente.
      const saved = XLSX.read(buf, { type: 'buffer', cellFormula: true }).Sheets.Ventas
      expect(saved.D4).toMatchObject({ f: 'SUM(D2:D3)', v: 900000 })
      // El spec trae 0.41: el valor guardado debe proceder del cálculo de GridCraft.
      expect(saved.E3.f).toBe('D3/B3')
      expect(saved.E3.v).toBeCloseTo(500000 / 1200000, 12)
      const file = join(dir, 'a.xlsx')
      writeFileSync(file, buf)
      const home = mkdtempSync(join(dir, 'h-'))
      const env = { PATH: '/usr/bin:/bin', HOME: home }
      const csv = execFileSync(real!, ['cat', file, '--sheet', 'Ventas', '--csv'], { env, encoding: 'utf8' })
      expect(csv).toContain('$900,000') // utilidad total: la fórmula se calculó y salió con formato de moneda
      expect(csv).toContain('$2,200,000')
      expect(csv).toContain('40.00%') // margen de enero: D2/B2 con formato de porcentaje
      const notas = execFileSync(real!, ['cat', file, '--sheet', 'Notas', '--csv'], { env, encoding: 'utf8' })
      expect(notas).toContain('=SUMA(1,2)')
      expect(notas).toContain('ñandú 😀')
      // Vista previa: PDF con las dos hojas
      const pdf = await gridToPdf(real!, file, join(dir, 'a.pdf'))
      expect(pdf).toBe(join(dir, 'a.pdf'))
      expect(readFileSync(join(dir, 'a.pdf')).subarray(0, 4).toString()).toBe('%PDF')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('gráficos en el Excel del Chat', () => {
  const withChart = (c: unknown): unknown => ({
    sheets: [
      {
        name: 'V',
        rows: [
          ['Mes', 'A'],
          ['x', 1]
        ],
        charts: [c]
      }
    ]
  })
  it('valida el gráfico', () => {
    expect(isXlsxSpec(withChart({ type: 'column', range: 'A1:C7', title: 'Ok', at: 'F2', width: 500, height: 300 }))).toBe(true)
    for (const bad of [
      { type: 'radar', range: 'A1:C7' },
      { type: 'column', range: 'A1' },
      { type: 'column', range: 'A1:C7,E1:E7' },
      { type: 'column', range: 'A1:C7', at: 'F2:G3' },
      { type: 'column', range: 'A1:C7', width: 5 },
      { type: 'column', range: 'A1:C7', title: 'x'.repeat(81) }
    ])
      expect(isXlsxSpec(withChart(bad))).toBe(false)
  })
  it('más de 4 gráficos por hoja no es válido', () => {
    const c = { type: 'line', range: 'A1:B2' }
    expect(isXlsxSpec({ sheets: [{ name: 'V', rows: [['a']], charts: [c, c, c, c, c] }] })).toBe(false)
  })
  it('genera insert.chart con posición por defecto a la derecha de los datos y uno debajo del otro', () => {
    const spec = {
      sheets: [
        {
          name: 'V',
          rows: [
            ['Mes', 'A', 'B'],
            ['x', 1, 2]
          ],
          charts: [
            { type: 'column', range: 'A1:C2', title: 'T' },
            { type: 'pie', range: 'A1:B2' }
          ]
        }
      ]
    } as XlsxSpec
    const ch = cmds(chatGridScript(spec)).filter((x) => x.command === 'insert.chart')
    expect(ch.map((x) => x.params?.at)).toEqual(['E2', 'E22'])
    expect(ch[0].params).toMatchObject({ type: 'column', range: 'A1:C2', title: 'T', width: 520, height: 300 })
    expect(ch[1].params).not.toHaveProperty('title')
  })
})

describe('vista previa en PDF', () => {
  it('si el programa no existe devuelve null en vez de lanzar', async () => {
    expect(await gridToPdf('/no/existe/gridcraft-cli', '/tmp/x.xlsx', '/tmp/x.pdf')).toBeNull()
  })
})

describe('formato condicional, congelado, anchos y validaciones', () => {
  const base = (extra: object): unknown => ({
    sheets: [
      {
        name: 'V',
        rows: [
          ['Nombre', 'Monto', 'Estado'],
          ['a', 5, 'ok'],
          ['b', 9, 'mal']
        ],
        ...extra
      }
    ]
  })
  it('valida lo bueno y rechaza lo malo', () => {
    expect(
      isXlsxSpec(
        base({
          freeze: 'both',
          filter: true,
          columnWidths: [20, null, 12],
          conditional: [
            { range: 'B2:B3', rule: 'greater', value: 6, color: 'amber' },
            { range: 'C2:C3', rule: 'text', text: 'mal' }
          ],
          validations: [
            { range: 'C2:C3', type: 'list', values: ['ok', 'mal'] },
            { range: 'B2:B3', type: 'whole', min: 0, max: 100 }
          ]
        })
      )
    ).toBe(true)
    for (const bad of [
      { freeze: 'diagonal' },
      { columnWidths: [200] },
      { conditional: [{ range: 'B2:B3', rule: 'greater' }] },
      { conditional: [{ range: 'B2:B3', rule: 'inventada' }] },
      { conditional: [{ range: 'B2:B3', rule: 'above', color: 'azul' }] },
      { validations: [{ range: 'C2:C3', type: 'list', values: ['a,b'] }] },
      { validations: [{ range: 'B2:B3', type: 'whole', min: 5, max: 1 }] },
      { validations: [{ range: 'B2:B3', type: 'custom', formula: '1' }] }
    ])
      expect(isXlsxSpec(base(bad))).toBe(false)
  })
  it('traduce a comandos de GridCraft', () => {
    const c = cmds(
      chatGridScript(
        base({
          freeze: 'both',
          filter: true,
          columnWidths: [20],
          conditional: [{ range: 'B2:B3', rule: 'below' }],
          validations: [{ range: 'C2:C3', type: 'list', values: ['ok', 'mal'] }]
        }) as XlsxSpec
      )
    )
    const by = (n: string) => c.filter((x) => x.command === n)
    expect(by('view.freezePanes')[0].params).toEqual({ cell: 'B2' })
    expect(by('view.freezeTopRow')).toHaveLength(0)
    expect(by('data.filter')).toHaveLength(1)
    expect(by('home.columnWidth')[0].params).toMatchObject({ cols: 'A:A', chars: 20 })
    expect(by('data.validation')[0].params).toMatchObject({ type: 'list', formula1: 'ok,mal' })
    const cf = by('home.conditionalFormat').find((x) => (x.params?.rule as { type: string }).type === 'aboveAverage')
    expect(cf?.params?.rule).toMatchObject({ below: true, preset: 'lightRedFillDarkRedText' })
  })
  it('usa los operadores cortos de GridCraft (con lessThan salía «mayor que»)', () => {
    const ops = (rule: string): unknown =>
      (
        cmds(chatGridScript(base({ conditional: [{ range: 'B2:B3', rule, value: 2 }] }) as XlsxSpec)).find(
          (x) => x.command === 'home.conditionalFormat' && (x.params?.rule as { type: string }).type === 'cellIs'
        )?.params?.rule as { operator: string }
      ).operator
    expect(ops('greater')).toBe('greater')
    expect(ops('less')).toBe('less')
  })
  it('sin freeze, mantiene la fila de encabezado congelada', () => {
    expect(cmds(chatGridScript(base({}) as XlsxSpec)).some((x) => x.command === 'view.freezeTopRow')).toBe(true)
    expect(cmds(chatGridScript(base({ freeze: 'none' }) as XlsxSpec)).some((x) => x.command === 'view.freezeTopRow')).toBe(false)
  })
})
