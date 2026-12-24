/**
 * Sumas demostrables de un libro: qué celdas con fórmula son un `SUM(...)` sobre referencias cuyo contenido se conoce entero, y cuánto dan.
 * El generador de respaldo no calcula fórmulas y el modelo a veces suma mal; con esto el archivo guarda la suma de verdad.
 *
 * NO es un motor de fórmulas ni evalúa texto de entrada: reconoce una sola forma (`SUM` de celdas, rangos o columnas, separados por coma) y
 * suma números que ya están en el libro. Cualquier otra cosa (otra función, una operación, un nombre, un ciclo, una celda del rango que no se
 * puede demostrar) queda FUERA del resultado: quien llama no debe presentarla como comprobada.
 */
import type { XlsxCell } from './chat-doc-spec'

export interface SumSheet {
  /** Nombre con el que queda la hoja en el archivo: es el que usan las fórmulas. */
  name: string
  /** Puede tener huecos: una fila sin celdas no hace falta crearla. */
  rows: readonly (readonly (XlsxCell | undefined)[])[]
}

/** Clave de una celda en el resultado, con índices desde 0. */
export const cellKey = (sheet: number, row: number, col: number): string => `${sheet}:${row}:${col}`

/** Límites de una hoja de Excel. */
export const XLSX_MAX_ROW = 1_048_576
export const XLSX_MAX_COL = 16_384
/** Topes de trabajo: un libro con miles de sumas acumuladas no puede trabar la app. Lo que no alcance queda sin demostrar. */
const MAX_VISITS = 20_000_000
const MAX_DEPTH = 400

const SHEET = String.raw`(?:(?:'((?:[^']|'')+)'|([\p{L}_][\p{L}\p{N}_.]*))!)?`
const CELLS = new RegExp(String.raw`\s*${SHEET}\$?([A-Z]{1,3})\$?(\d{1,7})(?::\$?([A-Z]{1,3})\$?(\d{1,7}))?\s*(?=,|$)`, 'iuy')
const COLUMNS = new RegExp(String.raw`\s*${SHEET}\$?([A-Z]{1,3}):\$?([A-Z]{1,3})\s*(?=,|$)`, 'iuy')

interface Area {
  sheet: number
  r1: number
  c1: number
  r2: number
  c2: number
}

const colIndex = (letters: string): number => [...letters.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0)

/** Áreas de un `SUM(...)` (índices desde 0), o `null` si la fórmula no es exactamente eso. */
function sumAreas(formula: string, own: number, byName: Map<string, number>): Area[] | null {
  const args = /^\s*=?\s*SUM\s*\(([^()]*)\)\s*$/i.exec(formula)?.[1]
  if (!args?.trim()) return null
  const areas: Area[] = []
  for (let at = 0; ; at++) {
    CELLS.lastIndex = COLUMNS.lastIndex = at
    const cells = CELLS.exec(args)
    const m = cells ?? COLUMNS.exec(args)
    if (!m) return null
    const named = m[1]?.replace(/''/g, "'") ?? m[2]
    const sheet = named === undefined ? own : byName.get(named.toLowerCase())
    if (sheet === undefined || sheet < 0) return null
    const c = [colIndex(m[3]), colIndex(cells ? (m[5] ?? m[3]) : m[4])]
    const r = cells ? [Number(m[4]), Number(m[6] ?? m[4])] : [1, XLSX_MAX_ROW]
    if (Math.max(...c) > XLSX_MAX_COL || Math.min(...r) < 1 || Math.max(...r) > XLSX_MAX_ROW) return null
    areas.push({ sheet, r1: Math.min(...r) - 1, r2: Math.max(...r) - 1, c1: Math.min(...c) - 1, c2: Math.max(...c) - 1 })
    at += m[0].length
    if (at >= args.length) return areas
  }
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

/** Resultado de cada suma demostrable del libro, por `cellKey`. Lo que no aparece no está comprobado. */
export function provenSums(sheets: readonly SumSheet[]): Map<string, number> {
  const byName = new Map<string, number>()
  // Dos hojas con el mismo nombre: no se sabe a cuál apunta la fórmula.
  sheets.forEach((s, i) => byName.set(s.name.toLowerCase(), byName.has(s.name.toLowerCase()) ? -1 : i))
  const widths = sheets.map((s) => s.rows.reduce((n, r) => Math.max(n, r.length), 0))
  const proven = new Map<string, number>()
  const rejected = new Set<string>()
  const open = new Set<string>()
  let visits = 0
  let cut = false

  const solve = (s: number, r: number, c: number, formula: string, depth: number): number | null => {
    const key = cellKey(s, r, c)
    const known = proven.get(key)
    if (known !== undefined) return known
    if (rejected.has(key) || open.has(key)) return null
    if (depth > MAX_DEPTH) {
      cut = true
      return null
    }
    const areas = sumAreas(formula, s, byName)
    open.add(key)
    const value = areas && addAreas(areas, depth)
    open.delete(key)
    if (value !== null && Number.isFinite(value)) {
      proven.set(key, value)
      return value
    }
    // Un corte por profundidad no dice nada de la celda: se puede volver a intentar cuando sus dependencias ya estén resueltas.
    if (!cut) rejected.add(key)
    return null
  }

  const addAreas = (areas: Area[], depth: number): number | null => {
    const total = new Total()
    for (const a of areas) {
      const { rows } = sheets[a.sheet]
      for (let r = a.r1; r <= Math.min(a.r2, rows.length - 1); r++) {
        for (let c = a.c1; c <= Math.min(a.c2, widths[a.sheet] - 1); c++) {
          if (++visits > MAX_VISITS) return null
          const cell = rows[r]?.[c]
          // Como en Excel, SUM salta los textos y las celdas vacías de un rango.
          if (cell === null || cell === undefined || typeof cell === 'string') continue
          const v = typeof cell === 'number' ? cell : solve(a.sheet, r, c, cell.formula, depth + 1)
          if (v === null || !Number.isFinite(v)) return null
          total.add(v)
        }
      }
    }
    return total.value()
  }

  sheets.forEach((sheet, s) =>
    sheet.rows.forEach((row, r) =>
      row.forEach((cell, c) => {
        if (!cell || typeof cell !== 'object') return
        cut = false
        solve(s, r, c, cell.formula, 0)
      })
    )
  )
  return proven
}
