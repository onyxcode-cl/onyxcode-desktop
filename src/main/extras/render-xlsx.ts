/**
 * Datos estructurados del chat → `.xlsx` real (vía `exceljs`, sin Python): la Community Edition del
 * `xlsx` (SheetJS) que ya usa el visor para LEER no sabe escribir estilos de celda (confirmado en su
 * propio README — eso es exclusivo de la versión Pro de pago), así que para que el Excel se vea bien
 * (encabezado en negrita, ancho de columna) hace falta esta librería aparte, solo para escribir.
 */
import ExcelJS from 'exceljs'
import type { XlsxCell, XlsxColumnFormat, XlsxFormulaCell, XlsxSpec } from '@shared/chat-doc-spec'
import { analyzeFormulas, cellKey, DIV_ZERO } from '@shared/xlsx-sums'

export { isXlsxSpec, type XlsxSheetSpec, type XlsxSpec } from '@shared/chat-doc-spec'

const HEADER_FILL = 'FFE8ECF4'
const MAX_COL_WIDTH = 60
const MAX_SHEET_NAME = 31 // límite duro del formato .xlsx

/** Códigos de formato de número de Excel — nunca dependen de la configuración regional de quien lo abre. */
const NUM_FORMATS: Record<XlsxColumnFormat, string> = {
  currency: '"$"#,##0',
  integer: '#,##0',
  decimal: '#,##0.00',
  percent: '0.00%'
}

function isFormulaCell(cell: XlsxCell): cell is XlsxFormulaCell {
  return !!cell && typeof cell === 'object'
}

/**
 * El valor que ExcelJS necesita para esta celda — una fórmula se pasa como `{formula, result}` (su propio shape). Un resultado
 * vacío va como texto vacío, no ausente: los lectores (el visor también) muestran 0 si falta. `divZero` llega aparte porque una fórmula puede dar
 * el TEXTO «#DIV/0!», y eso no es un error de Excel.
 */
function cellValue(cell: XlsxCell, divZero: boolean): ExcelJS.CellValue {
  if (!isFormulaCell(cell)) return cell
  return { formula: cell.formula.replace(/^\s*=/, ''), result: divZero ? { error: DIV_ZERO } : cell.value }
}

/** Texto a mostrar para calcular el ancho de columna (de una fórmula, su resultado). La cola de decimales de un cociente no la ensancha. */
function cellDisplayText(cell: XlsxCell): string {
  const v = isFormulaCell(cell) ? cell.value : cell
  return String((isFormulaCell(cell) && typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v) ?? '')
}

/**
 * `data.sheets[].rows[0]` es el encabezado (negrita + fondo suave); el ancho de columna se ajusta al
 * contenido. `columnFormats` se aplica a la columna entera vía `col.numFmt` — un formato de número en
 * una celda de texto (el encabezado) no tiene ningún efecto visible, así que no hace falta saltarlo.
 */
export async function renderXlsx(data: XlsxSpec): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  // Excel y LibreOffice recalculan al abrir; el visor y las vistas previas muestran el valor guardado.
  wb.calcProperties.fullCalcOnLoad = true
  const usedNames = new Set<string>()
  const named = data.sheets.map((sheet) => {
    let name = (sheet.name || 'Hoja').slice(0, MAX_SHEET_NAME) || 'Hoja'
    while (usedNames.has(name)) name = `${name.slice(0, MAX_SHEET_NAME - 2)}·2`.slice(0, MAX_SHEET_NAME)
    usedNames.add(name)
    return { name, rows: sheet.rows }
  })
  // exceljs no calcula: guardaría el valor que escribió el modelo aunque la cuenta esté mal. Lo que se puede demostrar lleva su resultado
  // real (o su #DIV/0!) y una fórmula circular queda sin valor, porque no tiene ninguno. Las demás conservan el valor declarado, que la
  // revisión del documento NO da por comprobado.
  const found = analyzeFormulas(named)
  const resultOf = (key: string, declared: number | string): number | string =>
    found.divZero.has(key) ? DIV_ZERO : found.circular.has(key) ? '' : (found.values.get(key) ?? declared)
  for (const [sheetIndex, sheet] of data.sheets.entries()) {
    const ws = wb.addWorksheet(named[sheetIndex].name)
    const rows = sheet.rows.map((row, r) =>
      row.map((cell, c) => (isFormulaCell(cell) ? { ...cell, value: resultOf(cellKey(sheetIndex, r, c), cell.value) } : cell))
    )
    rows.forEach((row, r) => ws.addRow(row.map((cell, c) => cellValue(cell, found.divZero.has(cellKey(sheetIndex, r, c))))))
    if (rows.length > 0) {
      const header = ws.getRow(1)
      header.font = { bold: true }
      header.eachCell((cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_FILL } }
      })
    }
    sheet.columnFormats?.forEach((format, colIndex) => {
      if (format) ws.getColumn(colIndex + 1).numFmt = NUM_FORMATS[format]
    })
    ws.columns.forEach((col, colIndex) => {
      let max = 10
      for (const row of rows) {
        const len = cellDisplayText(row[colIndex]).length
        if (len > max) max = len
      }
      col.width = Math.min(max + 2, MAX_COL_WIDTH)
    })
  }
  const buf = await wb.xlsx.writeBuffer()
  return Buffer.from(buf)
}
