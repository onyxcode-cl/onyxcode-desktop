/**
 * Fórmulas demostrables de un libro: cuáles se resuelven solo con números que ya están en el libro, y cuánto dan. El generador de respaldo
 * no calcula fórmulas y el modelo a veces escribe mal el resultado o lo redondea; con esto el archivo guarda el de verdad.
 *
 * NO es un motor de fórmulas ni ejecuta texto de entrada. Gramática cerrada: números (con `%` detrás), referencias a UNA celda, `+ - * /`,
 * signo, paréntesis y `SUM` de celdas, rangos o columnas. Cualquier otra cosa (otra función, `^`, un nombre, un texto en una operación, una
 * celda que no se puede demostrar) queda FUERA del resultado: quien llama no debe presentarla como comprobada.
 *
 * Aparte dice qué fórmulas dependen de sí mismas: no tienen resultado, aunque el archivo traiga un número (GridCraft exporta 0).
 */
import type { XlsxCell } from './chat-doc-spec'

export interface SumSheet {
  /** Nombre con el que queda la hoja en el archivo: es el que usan las fórmulas. */
  name: string
  /** Puede tener huecos: una fila sin celdas no hace falta crearla. */
  rows: readonly (readonly (XlsxCell | undefined)[])[]
}

/** Todo va por `cellKey`. Una fórmula que no aparece en ninguno no se pudo comprobar. */
export interface FormulaAnalysis {
  values: Map<string, number>
  /** Se demuestra que dan #DIV/0!. */
  divZero: Set<string>
  /** Dependen de sí mismas, o de otra que lo hace: no tienen resultado. */
  circular: Set<string>
  /** Igual, pero a través de una función que quizá no llega a leer esa celda (la rama no elegida de un `IF`). */
  maybeCircular: Set<string>
}

/** Clave de una celda en el resultado, con índices desde 0. */
export const cellKey = (sheet: number, row: number, col: number): string => `${sheet}:${row}:${col}`

export const DIV_ZERO = '#DIV/0!'
/** Límites de una hoja de Excel. */
export const XLSX_MAX_ROW = 1_048_576
export const XLSX_MAX_COL = 16_384
/** Tope de trabajo: un libro con miles de sumas acumuladas no puede trabar la app. Lo que no alcance queda sin demostrar. */
const MAX_VISITS = 20_000_000

interface Area {
  sheet: number
  r1: number
  c1: number
  r2: number
  c2: number
}
type Operator = '+' | '-' | '*' | '/' | 'neg'
/** Un paso de la fórmula en notación posfija: número, celda, `SUM` de áreas u operación. */
type Step = number | Area | Area[] | Operator
interface Program {
  steps: Step[]
  /** La última operación es una suma o resta fuera de paréntesis: ahí Excel convierte en 0 el resto binario. */
  snap: boolean
}
type Value = number | typeof DIV_ZERO

const SHEET = String.raw`(?:(?:'((?:[^']|'')+)'|([\p{L}_][\p{L}\p{N}_.]*))!)?`
const CELLS = String.raw`\$?([A-Z]{1,3})\$?(\d{1,7})(?::\$?([A-Z]{1,3})\$?(\d{1,7}))?`
const COLUMNS = String.raw`\$?([A-Z]{1,3}):\$?([A-Z]{1,3})`
const ROWS = String.raw`\$?(\d{1,7}):\$?(\d{1,7})`
const ONE_REF = new RegExp(`${SHEET}(?:${CELLS}|${COLUMNS})`, 'iuy')
const ANY_REF = new RegExp(String.raw`(?<![\p{L}\p{N}_.$!'\]])${SHEET}(?:${CELLS}|${COLUMNS}|${ROWS})(?![\p{L}\p{N}_.(!])`, 'giu')
const SPACE = /[ \t\r\n]*/y
const SUM_CALL = /SUM\(/iy
const NUMBER = /((?:\d+\.?\d*|\.\d+)(?:E[+-]?\d+)?)(%?)/iy
const PRECEDENCE: Record<Operator, number> = { '+': 1, '-': 1, '*': 2, '/': 2, neg: 3 }
/** Funciones que siempre leen todo lo que citan: con ellas, citarse a sí misma es un ciclo seguro. */
const READS_ALL = new Set(
  (
    'SUM SUMIF SUMIFS SUMPRODUCT PRODUCT AVERAGE AVERAGEIF AVERAGEIFS MIN MAX MEDIAN LARGE SMALL RANK STDEV STDEVP VAR VARP COUNT COUNTA ' +
    'COUNTIF COUNTIFS ROUND ROUNDUP ROUNDDOWN MROUND INT TRUNC ABS SQRT POWER EXP LN LOG LOG10 MOD VLOOKUP HLOOKUP MATCH'
  ).split(' ')
)

const colIndex = (letters: string): number => [...letters.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0)

/** Área (índices desde 0) de una referencia reconocida, o `null` si la hoja no existe, su nombre se repite o se sale de los límites. */
function toArea(m: RegExpExecArray | RegExpMatchArray, own: number, byName: Map<string, number>): Area | null {
  const named = m[1]?.replace(/''/g, "'") ?? m[2]
  const sheet = named === undefined ? own : byName.get(named.toLowerCase())
  if (sheet === undefined || sheet < 0) return null
  const c = m[3] ? [colIndex(m[3]), colIndex(m[5] ?? m[3])] : m[7] ? [colIndex(m[7]), colIndex(m[8])] : [1, XLSX_MAX_COL]
  const r = m[3] ? [Number(m[4]), Number(m[6] ?? m[4])] : m[7] ? [1, XLSX_MAX_ROW] : [Number(m[9]), Number(m[10])]
  if (Math.max(...c) > XLSX_MAX_COL || Math.min(...r) < 1 || Math.max(...r) > XLSX_MAX_ROW) return null
  return { sheet, r1: Math.min(...r) - 1, r2: Math.max(...r) - 1, c1: Math.min(...c) - 1, c2: Math.max(...c) - 1 }
}

/** Lee un texto por trozos: prueba cada expresión regular justo donde quedó la anterior. */
class Reader {
  private at = 0
  constructor(private readonly text: string) {}
  take(re: RegExp): RegExpExecArray | null {
    re.lastIndex = this.at
    const m = re.exec(this.text)
    if (m) this.at += m[0].length
    return m
  }
  done(): boolean {
    return this.at >= this.text.length
  }
}

/** Áreas de los argumentos de un `SUM`, hasta su paréntesis, o `null` si alguno no es una referencia. */
function sumAreas(text: Reader, own: number, byName: Map<string, number>): Area[] | null {
  const areas: Area[] = []
  for (;;) {
    text.take(SPACE)
    const m = text.take(ONE_REF)
    const area = m && toArea(m, own, byName)
    if (!area) return null
    areas.push(area)
    text.take(SPACE)
    const next = text.take(/[,)]/y)?.[0]
    if (next !== ',') return next ? areas : null
  }
}

/** Fórmula → pasos en notación posfija (algoritmo de la playa de maniobras: sin recursión), o `null` si se sale de la gramática. */
function compile(formula: string, own: number, byName: Map<string, number>): Program | null {
  const text = new Reader(formula.replace(/^\s*=/, ''))
  const steps: Step[] = []
  const pending: Array<Operator | '('> = []
  let operand = true
  for (;;) {
    text.take(SPACE)
    if (operand) {
      const sign = text.take(/[-+(]/y)?.[0]
      if (sign) {
        if (sign !== '+') pending.push(sign === '-' ? 'neg' : '(')
        continue
      }
      const sum = text.take(SUM_CALL)
      const ref = sum ? null : text.take(ONE_REF)
      const num = sum || ref ? null : text.take(NUMBER)
      if (sum) {
        const areas = sumAreas(text, own, byName)
        if (!areas) return null
        steps.push(areas)
      } else if (ref) {
        const area = ref[3] && !ref[5] ? toArea(ref, own, byName) : null
        if (!area) return null
        steps.push(area)
      } else if (num) steps.push(num[2] ? Number(num[1]) / 100 : Number(num[1]))
      else return null
      operand = false
      continue
    }
    if (text.done()) break
    const next = text.take(/[-+*/)]/y)?.[0]
    if (!next) return null
    if (next === ')') {
      let op = pending.pop()
      for (; op && op !== '('; op = pending.pop()) steps.push(op)
      if (!op) return null
      continue
    }
    for (let top = pending.at(-1); top && top !== '(' && PRECEDENCE[top] >= PRECEDENCE[next as Operator]; top = pending.at(-1)) {
      steps.push(top)
      pending.pop()
    }
    pending.push(next as Operator)
    operand = true
  }
  const snap = pending[0] === '+' || pending[0] === '-'
  for (let op = pending.pop(); op; op = pending.pop()) {
    if (op === '(') return null
    steps.push(op)
  }
  return { steps, snap }
}

/** Celdas que cita una fórmula fuera de la gramática, y si es seguro que las lee todas. */
function looseRefs(formula: string, own: number, byName: Map<string, number>): { refs: Area[]; readsAll: boolean } {
  const plain = formula.replace(/"(?:[^"]|"")*"/g, '""')
  const refs = [...plain.matchAll(ANY_REF)].map((m) => toArea(m, own, byName)).filter((a) => a !== null)
  const calls = [...plain.replace(/'(?:[^']|'')+'!/g, '').matchAll(/([\p{L}_][\p{L}\p{N}_.]*)\s*\(/gu)]
  return { refs, readsAll: calls.every((m) => READS_ALL.has(m[1].toUpperCase())) }
}

/** Suma compensada, a las 15 cifras significativas que guarda Excel respecto del mayor sumando: 0,1 + 0,2 da 0,3 y 0,1 + 0,2 − 0,3 da 0. */
class Total {
  private sum = 0
  private lost = 0
  private top = 0
  add(x: number): void {
    const t = this.sum + x
    this.lost += Math.abs(this.sum) >= Math.abs(x) ? this.sum - t + x : x - t + this.sum
    this.sum = t
    this.top = Math.max(this.top, Math.abs(x))
  }
  value(): number {
    const v = this.sum + this.lost
    if (!v || !Number.isFinite(v)) return v
    const decimals = 15 - Math.ceil(Math.log10(Math.max(this.top, Math.abs(v))))
    return (decimals > 0 ? Number(v.toFixed(Math.min(decimals, 100))) : Number(v.toPrecision(15))) || 0
  }
}

/** Una operación en doble precisión, como Excel. `null`: el resultado no es un número finito (Excel daría #NUM!). */
function operate(op: '+' | '-' | '*' | '/', a: Value, b: Value): Value | null {
  if (a === DIV_ZERO || b === DIV_ZERO || (op === '/' && b === 0)) return DIV_ZERO
  const v = op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : a / b
  return Number.isFinite(v) ? v : null
}

interface Formula {
  key: string
  program: Program | null
  refs: Area[]
  readsAll: boolean
}

export function analyzeFormulas(sheets: readonly SumSheet[]): FormulaAnalysis {
  const byName = new Map<string, number>()
  // Dos hojas con el mismo nombre: no se sabe a cuál apunta la fórmula.
  sheets.forEach((s, i) => byName.set(s.name.toLowerCase(), byName.has(s.name.toLowerCase()) ? -1 : i))
  const formulas: Formula[] = []
  /** Número de fórmula por hoja, fila y columna. */
  const ids: number[][][] = sheets.map(() => [])
  /** Por hoja y columna, las filas con fórmula (en orden): un rango de miles de datos no se recorre para buscar dependencias. */
  const byColumn: Array<Array<{ row: number; id: number }[]>> = sheets.map(() => [])
  sheets.forEach((sheet, s) =>
    sheet.rows.forEach((row, r) =>
      row.forEach((cell, c) => {
        if (!cell || typeof cell !== 'object') return
        const program = compile(cell.formula, s, byName)
        const loose = program
          ? { refs: program.steps.flatMap((x) => (typeof x === 'object' ? x : [])), readsAll: true }
          : looseRefs(cell.formula, s, byName)
        ;(byColumn[s][c] ??= []).push({ row: r, id: formulas.length })
        ;(ids[s][r] ??= [])[c] = formulas.length
        formulas.push({ key: cellKey(s, r, c), program, ...loose })
      })
    )
  )

  // Los rangos son nodos del grafo: mil fórmulas que dividen por el mismo SUM lo recorren una sola vez.
  const areas: Area[] = []
  const areaNodes = new Map<string, number>()
  const areaNode = (a: Area): number => {
    const key = `${a.sheet}:${a.r1}:${a.c1}:${a.r2}:${a.c2}`
    let node = areaNodes.get(key)
    if (node === undefined) {
      node = formulas.length + areas.push(a) - 1
      areaNodes.set(key, node)
    }
    return node
  }
  function* dependencies(node: number): Generator<number> {
    if (node < formulas.length) {
      for (const a of formulas[node].refs) {
        if (a.r1 !== a.r2 || a.c1 !== a.c2) yield areaNode(a)
        else {
          const id = ids[a.sheet][a.r1]?.[a.c1]
          if (id !== undefined) yield id
        }
      }
      return
    }
    const a = areas[node - formulas.length]
    const columns = byColumn[a.sheet]
    for (let c = a.c1; c <= Math.min(a.c2, columns.length - 1); c++) {
      const cells = columns[c] ?? []
      let from = 0
      for (let to = cells.length; from < to;) {
        const mid = (from + to) >> 1
        if (cells[mid].row < a.r1) from = mid + 1
        else to = mid
      }
      for (let i = from; i < cells.length && cells[i].row <= a.r2; i++) yield cells[i].id
    }
  }

  /** Recorre las dependencias en profundidad, sin recursión. `order`: fórmulas sin ciclos, cada una después de lo que necesita. */
  const walk = (skip: (id: number) => boolean): { order: number[]; blocked: Set<number> } => {
    const OPEN = 1
    const DONE = 2
    const BLOCKED = 3
    const state: number[] = []
    const order: number[] = []
    const blocked = new Set<number>()
    let visits = 0
    for (let first = 0; first < formulas.length; first++) {
      if (state[first] || skip(first)) continue
      state[first] = OPEN
      const stack = [{ node: first, next: dependencies(first), bad: false }]
      while (stack.length) {
        // Al cortar, lo que quedó terminado sigue siendo cierto; el resto queda sin comprobar.
        if (++visits > MAX_VISITS) return { order, blocked }
        const at = stack[stack.length - 1]
        const { value: child, done } = at.next.next()
        if (!done) {
          if (child < formulas.length && skip(child)) continue
          if (state[child] === OPEN || state[child] === BLOCKED) at.bad = true
          else if (!state[child]) {
            state[child] = OPEN
            stack.push({ node: child, next: dependencies(child), bad: false })
          }
          continue
        }
        stack.pop()
        state[at.node] = at.bad ? BLOCKED : DONE
        if (at.bad && stack.length) stack[stack.length - 1].bad = true
        if (at.node < formulas.length) {
          if (at.bad) blocked.add(at.node)
          else order.push(at.node)
        }
      }
    }
    return { order, blocked }
  }
  const { order, blocked } = walk(() => false)
  const certain = blocked.size ? walk((id) => !blocked.has(id) || !formulas[id].readsAll).blocked : blocked

  const results: Array<Value | null | undefined> = []
  let visits = 0
  const cellValue = (s: number, r: number, c: number): Value | null => {
    const cell = sheets[s].rows[r]?.[c]
    if (cell === null || cell === undefined) return 0
    if (typeof cell === 'object') return results[ids[s][r][c]] ?? null
    return typeof cell === 'number' && Number.isFinite(cell) ? cell : null
  }
  const sums = new Map<string, Value | null>()
  const widths = sheets.map((s) => s.rows.reduce((n, r) => Math.max(n, r.length), 0))
  const sum = (list: Area[]): Value | null => {
    const key = list.map(areaNode).join()
    const known = sums.get(key)
    if (known !== undefined) return known
    const add = (): Value | null => {
      const total = new Total()
      let divZero = false
      for (const a of list) {
        const { rows } = sheets[a.sheet]
        for (let r = a.r1; r <= Math.min(a.r2, rows.length - 1); r++) {
          for (let c = a.c1; c <= Math.min(a.c2, widths[a.sheet] - 1); c++) {
            if (++visits > MAX_VISITS) return null
            // Como en Excel, SUM salta los textos y las celdas vacías de un rango.
            if (typeof rows[r]?.[c] === 'string') continue
            const v = cellValue(a.sheet, r, c)
            if (v === null) return null
            if (v === DIV_ZERO) divZero = true
            else total.add(v)
          }
        }
      }
      const v = total.value()
      return divZero ? DIV_ZERO : Number.isFinite(v) ? v : null
    }
    const value = add()
    sums.set(key, value)
    return value
  }
  const run = ({ steps, snap }: Program): Value | null => {
    const stack: Value[] = []
    for (const [i, step] of steps.entries()) {
      let v: Value | null
      if (typeof step === 'number') v = Number.isFinite(step) ? step : null
      else if (Array.isArray(step)) v = sum(step)
      else if (typeof step === 'object') v = cellValue(step.sheet, step.r1, step.c1)
      else if (step === 'neg') {
        const a = stack.pop()!
        v = a === DIV_ZERO ? a : -a
      } else {
        const b = stack.pop()!
        const a = stack.pop()!
        v = operate(step, a, b)
        // 0,5 − 0,4 − 0,1 da 0 en Excel, no −2,8E−17: solo si es lo último que se calcula.
        if (snap && i === steps.length - 1 && typeof v === 'number' && Math.abs(v) < 1e-15 * Math.abs(a as number)) v = 0
      }
      if (v === null) return null
      stack.push(v)
    }
    return stack[0]
  }

  const out: FormulaAnalysis = { values: new Map(), divZero: new Set(), circular: new Set(), maybeCircular: new Set() }
  for (const id of order) {
    const { program } = formulas[id]
    results[id] = program && run(program)
  }
  formulas.forEach(({ key }, id) => {
    const v = results[id]
    if (blocked.has(id)) (certain.has(id) ? out.circular : out.maybeCircular).add(key)
    else if (v === DIV_ZERO) out.divZero.add(key)
    else if (typeof v === 'number') out.values.set(key, v || 0)
  })
  return out
}

/** Solo los resultados demostrados, por `cellKey`. Lo que no aparece no está comprobado. */
export const provenSums = (sheets: readonly SumSheet[]): Map<string, number> => analyzeFormulas(sheets).values
