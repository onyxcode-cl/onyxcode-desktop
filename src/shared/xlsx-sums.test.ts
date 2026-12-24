import { describe, expect, it } from 'vitest'
import type { XlsxCell } from './chat-doc-spec'
import { cellKey, provenSums, type SumSheet } from './xlsx-sums'

const f = (formula: string, value: number | string = 0): XlsxCell => ({ formula, value })
/** Resultado de una fórmula puesta en D1, con números en A1:B3. */
const DATA: XlsxCell[][] = [
  [1, 10, 'texto'],
  [2, 20, null],
  [3, 30, '99']
]
const at = (formula: string, others: SumSheet[] = []): number | undefined =>
  provenSums([{ name: 'Hoja', rows: [[...DATA[0], f(formula, 777)], DATA[1], DATA[2]] }, ...others]).get(cellKey(0, 0, 3))

describe('provenSums: sumas que se pueden demostrar', () => {
  it.each([
    ['SUM(A1:A3)', 6],
    ['=SUM(A1:A3)', 6],
    [' sum( $A$1:$A$3 ) ', 6],
    ['SUM(A3:A1)', 6],
    ['SUM(A1:B3)', 66],
    ['SUM(A1,B2,A3)', 24],
    ['SUM(A1:A3, B1:B2)', 36],
    ['SUM(A1:A2,A2:A3)', 8], // un rango repetido se cuenta dos veces, como en Excel
    ['SUM(A1:A900)', 6],
    ['SUM(A:A)', 6],
    ['SUM($A:$B)', 66],
    ['SUM(C1:C3)', 0] // SUM salta los textos, aunque parezcan números
  ])('%s = %d', (formula, expected) => expect(at(formula)).toBe(expected))

  it('otra hoja, con comillas, tildes y apóstrofo; sin mirar mayúsculas', () => {
    const others = [
      { name: 'Año 2026', rows: [[5], [6]] },
      { name: "D'Elía", rows: [[7]] }
    ]
    expect(at("SUM('Año 2026'!A1:A2)", others)).toBe(11)
    expect(at("SUM('año 2026'!A1:A2,'D''Elía'!A1,A1)", others)).toBe(19)
    expect(at('SUM(Hoja!A1:A3)')).toBe(6)
  })

  it('suma de sumas, aunque el total esté antes que los subtotales', () => {
    const r = provenSums([{ name: 'H', rows: [[f('SUM(A2,A5)')], [f('SUM(A3:A4)')], [1], [2], [f('SUM(A6:A6)')], [40]] }])
    expect([0, 1, 4].map((row) => r.get(cellKey(0, row, 0)))).toEqual([43, 3, 40])
  })

  it('decimales: sin restos binarios, sin redondear lo que sí es cifra', () => {
    const sum = (...n: number[]): number | undefined => provenSums([{ name: 'H', rows: [n, [f('SUM(A1:Z1)')]] }]).get(cellKey(0, 1, 0))
    expect(sum(0.1, 0.2)).toBe(0.3)
    expect(sum(0.1, 0.2, -0.3)).toBe(0)
    expect(sum(19.99, 5.01, 0.005)).toBe(25.005)
    expect(sum(1e15, 0.25, -1e15)).toBe(0.25)
    expect(sum(1e-9, 2e-9)).toBe(3e-9)
    expect(sum(123456789.12, 0.01)).toBe(123456789.13)
    expect(sum(-5, 5)).toBe(0)
  })
})

describe('provenSums: lo que no se puede demostrar queda fuera', () => {
  it.each([
    'A1+A2',
    'SUM(A1:A3)*2',
    'SUM(A1:A3)+SUM(B1:B3)',
    'ROUND(SUM(A1:A3),0)',
    'AVERAGE(A1:A3)',
    'SUMA(A1:A3)',
    'SUM(A1:A3;B1:B3)',
    'SUM(A1:A3 B1:B3)',
    'SUM(ventas)',
    'SUM(A1:A3,2)',
    'SUM(OFFSET(A1,0,0,3,1))',
    'SUM(Otra!A1:A3)',
    'SUM([libro.xlsx]Hoja!A1)',
    'SUM(Hoja:Otra!A1)',
    'SUM(#REF!)',
    'SUM(A0:A3)',
    'SUM(A1:A9999999)',
    'SUM(ZZZ1)',
    'SUM()',
    'SUM(,A1)',
    'SUM(A1,)',
    'SUM(A1:A3',
    'process.exit(1)',
    'SUM(D1:D3)', // se cita a sí misma
    ''
  ])('%s', (formula) => expect(at(formula)).toBeUndefined())

  it('una suma que incluye una celda sin comprobar tampoco se comprueba', () => {
    const r = provenSums([{ name: 'H', rows: [[1], [f('A1*2', 2)], [f('SUM(A1:A2)', 3)], [f('SUM(A1:A1)', 9)]] }])
    expect(r.has(cellKey(0, 2, 0))).toBe(false)
    expect(r.get(cellKey(0, 3, 0))).toBe(1)
  })
  it('ciclo entre dos celdas, número no finito y hojas con el mismo nombre', () => {
    expect(provenSums([{ name: 'H', rows: [[f('SUM(B1)'), f('SUM(A1)')]] }]).size).toBe(0)
    expect(
      provenSums([
        {
          name: 'H',
          rows: [
            [NaN, 1e308, 1e308],
            [f('SUM(A1)'), f('SUM(B1:C1)')]
          ]
        }
      ]).size
    ).toBe(0)
    const rep = [
      { name: 'H', rows: [[f('SUM(X!A1)')]] },
      { name: 'X', rows: [[1]] },
      { name: 'x', rows: [[2]] }
    ]
    expect(provenSums(rep).size).toBe(0)
  })
  it('miles de sumas acumuladas y cadenas largas: termina, y lo que da es correcto', () => {
    const rows: XlsxCell[][] = Array.from({ length: 5000 }, (_, i) => [
      i + 1,
      f(`SUM(A$1:A${i + 1})`),
      f(i ? `SUM(C${i},A${i + 1})` : 'SUM(A1)'),
      f(`SUM(D${i + 2},A${i + 1})`)
    ])
    const t = Date.now()
    const r = provenSums([{ name: 'H', rows }])
    expect(Date.now() - t).toBeLessThan(5000)
    expect(r.get(cellKey(0, 4999, 1))).toBe(12_502_500)
    expect(r.get(cellKey(0, 4999, 2))).toBe(12_502_500)
    // Al revés la cadena supera el tope de profundidad: o se resuelve bien o queda fuera, nunca a medias.
    for (const [i] of rows.entries()) {
      const v = r.get(cellKey(0, i, 3))
      if (v !== undefined) expect(v).toBe(12_502_500 - (i * (i + 1)) / 2)
    }
  })
})
