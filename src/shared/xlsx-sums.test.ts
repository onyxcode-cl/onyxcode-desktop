import { describe, expect, it } from 'vitest'
import type { XlsxCell } from './chat-doc-spec'
import { analyzeFormulas, cellKey, provenSums, type SumSheet } from './xlsx-sums'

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
    const r = provenSums([{ name: 'H', rows: [[1], [f('ABS(A1)', 2)], [f('SUM(A1:A2)', 3)], [f('SUM(A1:A1)', 9)]] }])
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

describe('operaciones: lo que se puede demostrar', () => {
  it.each([
    ['A1+A2', 3],
    ['=A1+A2', 3],
    ['SUM(A1:A3)*2', 12],
    ['SUM(A1:A3)+SUM(B1:B3)', 66],
    ['B2/SUM(B$1:B$3)', 20 / 60],
    ['B2/$B$3', 20 / 30],
    ['(B2-A2)/B2', 0.9],
    ['2+3*4', 14],
    ['(2+3)*4', 20],
    ['8-4-2', 2],
    ['8/4/2', 1],
    ['8/(4/2)', 4],
    ['8-(4-2)', 6],
    ['2*3/4*2', 3],
    ['1-2*3+4/2', -3],
    ['-A3+B1', 7],
    ['-(A3+B1)', -13],
    ['2*-3', -6],
    ['2--3', 5],
    ['--A2', 2],
    ['+A2', 2],
    ['-A2*-A3', 6],
    ['((((A2))))', 2],
    ['19%', 0.19],
    ['B1*19%', 1.9],
    ['-5%', -0.05],
    ['B1*0.19', 1.9],
    ['.5+1.', 1.5],
    ['1.5E-3*2', 0.003],
    ['1e3', 1000],
    ['A1 +\n B1', 11],
    ['hoja!b2*2', 40],
    ["'Hoja'!$B$2*2", 40],
    ['A9', 0], // una celda vacía vale 0
    ['A9+C2+5', 5],
    ['A9/A1', 0],
    ['-A9', 0],
    ['1/3', 1 / 3],
    ['0.1*3', 0.1 * 3], // como Excel: sin recortar
    ['1.1-1', 1.1 - 1],
    ['0.5-0.4-0.1', 0], // el resto binario de la última resta, Excel lo da por 0…
    ['(0.5-0.4-0.1)', 0.5 - 0.4 - 0.1], // …salvo entre paréntesis
    ['1*(0.5-0.4-0.1)', 0.5 - 0.4 - 0.1]
  ])('%s = %d', (formula, expected) => expect(at(formula)).toBe(expected))

  it('hojas con espacios, paréntesis o apóstrofo en el nombre', () => {
    const others = [
      { name: 'Año (2)', rows: [[5], [6]] },
      { name: "D'Elía", rows: [[7]] }
    ]
    expect(at("SUM('Año (2)'!A1:A2)*'D''Elía'!A1", others)).toBe(77)
    expect(at("A1/'Año (2)'!$A$1", others)).toBe(0.2)
  })

  it('cadenas de fórmulas en cualquier orden, sin límite de largo', () => {
    const n = 5000
    const down = provenSums([{ name: 'H', rows: Array.from({ length: n }, (_, i) => [i ? f(`A${i}+1`) : 1]) }])
    const up = provenSums([{ name: 'H', rows: Array.from({ length: n }, (_, i) => [i < n - 1 ? f(`A${i + 2}+1`) : 1]) }])
    expect([down.size, down.get(cellKey(0, n - 1, 0))]).toEqual([n - 1, n])
    expect([up.size, up.get(cellKey(0, 0, 0))]).toEqual([n - 1, n])
  })

  it('una fórmula muy larga o muy anidada no agota la pila', () => {
    expect(at('A1' + '+A1'.repeat(3000))).toBe(3001)
    expect(at('('.repeat(3000) + 'A2' + ')'.repeat(3000))).toBe(2)
    expect(at('-'.repeat(3000) + 'A2')).toBe(2)
    expect(at('('.repeat(3000) + 'A2')).toBeUndefined()
  })
})

describe('operaciones: lo que queda fuera', () => {
  it.each([
    'B2*0,19',
    'A1^2',
    '-A2^2',
    'A1%',
    '2%%',
    'A1&B1',
    'A1=1',
    'A1>B1',
    'A1 B1',
    'A1:A3',
    'A1:A3*2',
    'A:A',
    'A1+',
    '*A1',
    'A1*/2',
    '(A1',
    'A1)',
    '()',
    '1 2',
    '1.2.3',
    '1E',
    '==A1',
    'A1+ventas',
    'TRUE+1',
    '"3"*2',
    'C1+1', // texto
    'C3*2', // texto que parece un número: Excel lo convertiría, aquí no se supone nada
    'C1',
    'A0+1',
    'A9999999+1',
    'ZZZ1+1',
    'Otra!A1+1',
    '[libro.xlsx]Hoja!A1+1',
    'Hoja!A1:Hoja!A3',
    'SUM (A1:A3)', // GridCraft la da por #NAME?
    'SUM(A1:A3)(2)',
    'SUM(1:3)',
    'SUM(A1:A3,B2*0,19)',
    'SUM(A1:A3)/ROUND(B1,0)',
    'IF(A1>0,1,2)',
    'LOG10(A1)',
    'Math.max(1,2)',
    'constructor',
    '1e308*10',
    '1e999',
    'A1/D1'
  ])('%s', (formula) => {
    expect(at(formula)).toBeUndefined()
    expect(analyzeFormulas([{ name: 'Hoja', rows: [[...DATA[0], f(formula)], DATA[1], DATA[2]] }]).divZero.size).toBe(0)
  })

  it('una hoja de nombre repetido no se usa en una operación', () => {
    const rep = [
      { name: 'H', rows: [[f('X!A1/2'), f('4/X!A1')]] },
      { name: 'X', rows: [[1]] },
      { name: 'x', rows: [[2]] }
    ]
    const r = analyzeFormulas(rep)
    expect([r.values.size, r.divZero.size, r.circular.size]).toEqual([0, 0, 0])
  })
})

/** Clasifica cada fórmula de una hoja: su valor, «÷0», «ciclo», «ciclo?» o «—» (sin comprobar). */
function kinds(rows: XlsxCell[][], others: SumSheet[] = []): Array<number | string> {
  const r = analyzeFormulas([{ name: 'H', rows }, ...others])
  return rows.flatMap((row, i) =>
    row.flatMap((cell, c) => {
      if (!cell || typeof cell !== 'object') return []
      const k = cellKey(0, i, c)
      const found = [r.values.get(k), r.divZero.has(k) && '÷0', r.circular.has(k) && 'ciclo', r.maybeCircular.has(k) && 'ciclo?']
      const only = found.filter((x) => x !== undefined && x !== false)
      expect(only.length, 'una sola clase').toBeLessThan(2)
      return [(only[0] as number | string | undefined) ?? '—']
    })
  )
}

describe('división por cero demostrada', () => {
  it('directa, por celda vacía, por resta y heredada; con algo sin comprobar delante no se afirma', () => {
    expect(kinds([[1, 0, f('A1/B1'), f('A1/Z9'), f('0/0'), f('A1/(A1-1)'), f('C1+1'), f('SUM(C1,A1)'), f('0*C1'), f('-C1')]])).toEqual(
      Array(8).fill('÷0')
    )
    expect(kinds([[1, 'x', f('A1/0+B1'), f('A1/0+F1'), f('SUM(C1,G1)'), f('ABS(1)'), f('1/0')]])).toEqual(['—', '—', '—', '—', '÷0'])
  })
  it('dividir por el resto de una resta que Excel da por 0', () => {
    expect(kinds([[f('0.5-0.4-0.1'), f('1/A1')]])).toEqual([0, '÷0'])
  })
})

describe('referencias circulares', () => {
  it('directa, indirecta, por rango, por columna entera y quien depende de ellas', () => {
    expect(kinds([[f('A1+1')]])).toEqual(['ciclo'])
    expect(kinds([[9, f('A1/C1'), f('SUM(B1)'), f('C1*2'), f('A1*2')]])).toEqual(['ciclo', 'ciclo', 'ciclo', 18])
    expect(kinds([[1], [2], [f('SUM(A1:A3)')], [f('SUM(A1:A2)')]])).toEqual(['ciclo', 3])
    expect(kinds([[1, f('SUM(B:B)')]])).toEqual(['ciclo'])
    expect(kinds([[f('B1'), f('C1'), f('D1'), f('B1')]])).toEqual(Array(4).fill('ciclo'))
  })
  it('entre hojas', () => {
    expect(kinds([[f('Otra!A1*2'), f('Otra!B1')]], [{ name: 'Otra', rows: [[f("SUM('H'!A1:A1)"), 4]] }])).toEqual(['ciclo', 4])
  })
  it('también con funciones que no se recalculan aquí, si siempre leen lo que citan', () => {
    expect(kinds([[f('ROUND(B1,0)'), f('AVERAGE(A1:A1)'), f('ROUND(5,0)')]])).toEqual(['ciclo', 'ciclo', '—'])
    expect(kinds([[f('ROUND(B1,0)'), f('A1+1')]])).toEqual(['ciclo', 'ciclo'])
  })
  it('a través de una condición o de una función que quizá no la lee: solo posible', () => {
    expect(kinds([[f('IF(1>0,1,B1)'), f('IF(1>0,1,A1)'), f('A1*2')]])).toEqual(['ciclo?', 'ciclo?', 'ciclo?'])
    expect(kinds([[f('ROW(A1)'), f('IFERROR(C1,5)'), f('C1+1')]])).toEqual(['ciclo?', 'ciclo?', 'ciclo'])
  })
  it('un texto entre comillas, una función con cifras o un libro ajeno no son una referencia', () => {
    expect(kinds([[f('IF(1>0,"A1","")'), f("'[otro.xlsx]H'!B1"), f('[otro.xlsx]H!C1'), f('LOG10(5)')]])).toEqual(['—', '—', '—', '—'])
  })
  it('usar dos veces la misma celda no es un ciclo', () => {
    expect(kinds([[2, f('A1+A1'), f('B1*B1+SUM(A1:B1)'), f('SUM(B1:C1)/SUM(B1:C1)')]])).toEqual([4, 22, 1])
  })
})

it('libro grande: proporciones y saldos sobre miles de filas, en tiempo acotado', () => {
  const n = 5000
  const rows: XlsxCell[][] = Array.from({ length: n }, (_, i) => [
    i + 1,
    f(`A${i + 1}*2`),
    f(`B${i + 1}/SUM(B$1:B$${n})`),
    f(`B${i + 1}/$B$${n + 1}`),
    f(i ? `E${i}+A${i + 1}` : 'A1')
  ])
  rows.push([null, f(`SUM(B1:B${n})`), f(`SUM(C1:C${n})`), f(`SUM(D1:D${n})`)])
  const t = Date.now()
  const r = analyzeFormulas([{ name: 'H', rows }])
  expect(Date.now() - t).toBeLessThan(3000)
  expect(r.values.size).toBe(4 * n + 3)
  const total = n * (n + 1)
  expect([r.values.get(cellKey(0, n, 1)), r.values.get(cellKey(0, n - 1, 4))]).toEqual([total, total / 2])
  expect(r.values.get(cellKey(0, 6, 2))).toBe(14 / total)
  expect(r.values.get(cellKey(0, 6, 3))).toBe(14 / total)
  expect(r.values.get(cellKey(0, n, 2))).toBeCloseTo(1, 12)
})
