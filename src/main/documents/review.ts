/**
 * Revisión de calidad de un documento recién creado con `documentos_crear` (Word, Excel, PowerPoint), sobre los bytes del archivo y sin
 * Python: la misma lista corta ✔/✘ que `resources/opencode/skills/_shared/verificar_office.py` (que corre el agente con `bash`), pero
 * hecha por la propia herramienta, así el cierre de la tarea puede citar una revisión que de verdad aparece en la salida de una herramienta.
 * Mismo criterio que el verificador de Python: título con estilo, encabezados, viñetas con estilo de lista y tablas sin celdas vacías
 * (Word); marcador de título en cada diapositiva y nada fuera de los bordes (PowerPoint); totales con fórmula viva, sin errores y con valor
 * calculado guardado (Excel). Si no se puede abrir el archivo, lo dice («NO corrida»): nunca finge una revisión.
 */
import JSZip from 'jszip'
import { htmlFontSizesPt, pdfPageCount } from '../extras/pdf-options'
import type { PptxSpec } from '@shared/chat-doc-spec'
import { foldSubtitles, layoutOf } from '../office/craft/chat-deck'
import { isXlsxSpec, type XlsxCell } from '@shared/chat-doc-spec'
import { analyzeFormulas, DIV_ZERO, XLSX_MAX_COL, XLSX_MAX_ROW, type SumSheet } from '@shared/xlsx-sums'
import { colLetter } from '../office/craft/chat-grid'
import { sheetFiles, unescapeXml } from '../office/craft/xlsx-parts'
import { reviewFormulas } from './formula-review'
import {
  docxContrastProblems,
  docxSmallRuns,
  formulaSheetRefs,
  headingJumps,
  headingStyleIssue,
  blankRuns,
  countWords,
  slideTitleIssues,
  listRuns,
  monotonousLayouts,
  denseBullets,
  percentMisfits,
  sheetShapeIssues,
  isNaCell,
  fontFamilies,
  hasFixedPosition,
  wideHeaderRows,
  overlappingPairs,
  pptxBackground,
  pptxContrastProblems,
  pptxPanels,
  textExtentBox,
  pptxTextShapes,
  templateLeftovers,
  textNearEdge,
  type ContrastProblem
} from './review-checks'

export interface ReviewItem {
  ok: boolean
  text: string
  /** Aviso que no es ✔ ni ✘ (no obliga a recrear el archivo): se muestra como «ℹ». */
  note?: boolean
}
export interface ReviewResult {
  items: ReviewItem[]
  /** `false` si algún punto falló. */
  ok: boolean
}

// La etiqueta es TODA la celda: «Media» o «Suma» sueltas en una fila de una tabla de prioridades no son un total.
const TOTAL_LABEL = /^\s*(total|subtotal|suma|promedio|total general)\s*:?\s*$/i
const HAND_BULLET = /^\s*([•·▪●◦\-–*]|\d+[.)])\s+\S/
const DRAWS_FIRST_BULLET: string[] = ['cover', 'closing', 'bullets', 'steps', 'cards', 'stat']
const ERRORS = ['#DIV/0!', '#REF!', '#NAME?', '#VALUE!', '#N/A', '#NUM!', '#NULL!']

const ratioText = (p: ContrastProblem): string =>
  `${p.where} ${p.ratio.toFixed(1).replace('.', ',')}:1 (mínimo ${String(p.need).replace('.', ',')}:1)`

/** Las tres revisiones que valen para cualquier formato: restos de plantilla en el texto. */
function checkTemplate(r: Builder, text: string): void {
  const left = templateLeftovers(text)
  r.check(
    left.length === 0,
    'Sin restos de plantilla («lorem», «TODO», «[insertar…]»)',
    `Restos de plantilla en el texto: ${left.join(', ')}. Escribe el contenido real`
  )
}

function short(list: string[], n = 5): string {
  return list.slice(0, n).join(', ') + (list.length > n ? ` y ${list.length - n} más` : '')
}

function textOf(xml: string): string {
  // Los tramos de estilo pueden partir una palabra. Solo un párrafo o salto explícito separa el texto.
  const parts = xml.matchAll(/<(?:w|a):t(?:\s[^>]*)?>([^<]*)<\/(?:w|a):t>|<\/(?:w|a):p>|<(?:w|a):br\b[^>]*>/g)
  return unescapeXml(Array.from(parts, (m) => m[1] ?? '\n').join('')).trim()
}

class Builder {
  items: ReviewItem[] = []
  check(cond: boolean, good: string, bad: string): void {
    this.items.push({ ok: cond, text: cond ? good : bad })
  }
  /** Aviso que no obliga a recrear el archivo (se muestra como «ℹ»). */
  note(text: string): void {
    this.items.push({ ok: true, text, note: true })
  }
  done(): ReviewResult {
    return { items: this.items, ok: this.items.every((i) => i.ok) }
  }
}

// ---------------------------------------------------------------- Word
async function reviewDocx(zip: JSZip): Promise<ReviewResult> {
  const r = new Builder()
  const doc = (await zip.file('word/document.xml')?.async('string')) ?? ''
  const stylesXml = (await zip.file('word/styles.xml')?.async('string')) ?? ''
  const names = new Map<string, string>()
  for (const m of stylesXml.matchAll(/<w:style\b[^>]*\sw:styleId="([^"]+)"[^>]*>[\s\S]*?<w:name w:val="([^"]+)"/g)) names.set(m[1], m[2])
  const tables = doc.match(/<w:tbl>[\s\S]*?<\/w:tbl>/g) ?? []
  const outside = doc.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, '')
  const paras = [...outside.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)]
    .map((m) => {
      const xml = m[0]
      const id = /<w:pStyle w:val="([^"]+)"/.exec(xml)?.[1] ?? ''
      const style = names.get(id) ?? id
      // Word guarda el nombre del estilo en minúsculas («heading 1», «title», «list paragraph»): se compara sin mayúsculas ni espacios.
      const numbered = /<w:numPr>/.test(xml)
      const numId = numbered ? (/<w:numId w:val="(\d+)"/.exec(xml)?.[1] ?? null) : null
      return { style, key: style.toLowerCase().replace(/\s+/g, ''), text: textOf(xml), numbered, numId, xml }
    })
    .filter((p) => p.text.trim())
  if (!paras.length) {
    r.check(false, '', 'El documento no tiene texto')
    return r.done()
  }
  const first = paras[0].style
  const firstKey = paras[0].key
  r.check(
    firstKey === 'title' || firstKey.startsWith('heading'),
    `El título usa un estilo de título («${first}»)`,
    `El primer párrafo («${paras[0].text.slice(0, 40)}») está en estilo «${first || 'Normal'}», no Title/Heading: no entra al índice ni a la navegación`
  )
  const heads = paras.filter((p) => p.key.startsWith('heading')).length
  if (paras.length > 12)
    r.check(
      heads > 0,
      `Tiene encabezados reales (${heads})`,
      `Documento de ${paras.length} párrafos sin encabezados Heading: usa estilos de encabezado`
    )
  else r.items.push({ ok: true, text: `Encabezados reales: ${heads}` })
  const hs = paras.filter((p) => /^heading\d$/.test(p.key))
  for (const i of headingJumps(hs.map((p) => Number(p.key.slice(7)))))
    r.note(
      `Salto de nivel en «${hs[i].text.slice(0, 30)}» (nivel ${hs[i].key.slice(7)} después de nivel ${hs[i - 1].key.slice(7)}): falta un encabezado de nivel ${Number(hs[i - 1].key.slice(7)) + 1} antes`
    )
  // Párrafos vacíos (sin texto, sin salto de página ni imagen): se cuentan antes de quitarlos, para avisar del Enter usado como espacio.
  const blanks = blankRuns(
    [...outside.matchAll(/<w:p\b[^>]*\/>|<w:p[ >][\s\S]*?<\/w:p>/g)].map(
      (m) => !textOf(m[0]).trim() && !/<w:br\b|<w:drawing|<w:pict|<w:sectPr/.test(m[0])
    )
  )
  if (blanks) r.note(`${blanks} sitio(s) con dos o más párrafos vacíos seguidos: usa el espacio del estilo en vez de varios Enter`)
  const runs = listRuns(paras.map((p) => p.numId)).filter((n) => n > 7)
  if (runs.length) r.note(`Lista de ${runs.join(' y ')} ítems seguidos (más de 7): divide la lista en grupos con un título o usa una tabla`)
  const wordy = paras.filter((p) => p.numbered && countWords(p.text) > 30)
  if (wordy.length)
    r.note(
      `${wordy.length} ítem(s) de lista de más de 30 palabras (${short(
        wordy.map((p) => `«${p.text.trim().slice(0, 24)}…»`),
        3
      )}): acórtalos o pásalos a párrafos`
    )
  const long = paras.filter((p) => !/^(list|heading|title)/.test(p.key) && countWords(p.text) > 140)
  if (long.length)
    r.note(
      `${long.length} párrafo(s) de más de 140 palabras (${short(
        long.map((p) => `«${p.text.trim().slice(0, 24)}…» ${countWords(p.text)} palabras`),
        3
      )}): divídelos o pasa las ideas a una lista`
    )
  for (const p of paras.filter((x) => x.key === 'title' || /^heading\d$/.test(x.key))) {
    const issue = headingStyleIssue(p.text)
    if (issue)
      r.note(
        issue === 'punto'
          ? `El título «${p.text.trim().slice(0, 30)}» termina en punto: los títulos no llevan punto final`
          : `El título «${p.text.trim().slice(0, 30)}» va en mayúsculas sostenidas: úsalas solo para siglas`
      )
  }
  const manual = paras
    .filter((p) => !/^(list|heading|title)/.test(p.key) && !p.numbered && HAND_BULLET.test(p.text))
    .map((p) => p.text.slice(0, 30))
  r.check(
    manual.length === 0,
    'Las viñetas y listas usan estilo de lista',
    `${manual.length} párrafo(s) con viñeta o número escritos a mano sin estilo de lista: ${short(manual)}`
  )
  const empty: string[] = []
  tables.forEach((t, i) => {
    const rows = t.match(/<w:tr[ >][\s\S]*?<\/w:tr>/g) ?? []
    if (rows.length < 2) return
    rows.forEach((row, ri) => {
      ;(row.match(/<w:tc>[\s\S]*?<\/w:tc>/g) ?? []).forEach((tc, ci) => {
        if (/<w:vMerge|<w:gridSpan/.test(tc)) return
        if (!textOf(tc).trim()) empty.push(`tabla ${i + 1} fila ${ri + 1} col ${ci + 1}`)
      })
    })
  })
  if (tables.length)
    r.check(
      empty.length === 0,
      `Las ${tables.length} tabla(s) no tienen celdas vacías`,
      `Celdas vacías en tablas: ${short(empty)} (pon el dato o «—»)`
    )
  checkTemplate(r, textOf(doc))
  const tiny = docxSmallRuns(doc, 8)
  r.check(
    tiny.length === 0,
    'Sin texto de menos de 8 pt entre los tamaños comprobados',
    `Letra demasiado chica (menos de 8 pt): ${short(tiny.map((t) => `«${t.text}» ${t.sizePt} pt`))}`
  )
  const low = docxContrastProblems(doc)
  r.check(
    low.length === 0,
    'Contraste suficiente en los colores de texto comprobables (WCAG 4,5:1 / 3:1)',
    `Contraste bajo (WCAG): ${short(low.map(ratioText))}`
  )
  return r.done()
}

// ---------------------------------------------------------------- PowerPoint
/** Fondo sólido explícito de la diapositiva o, si no tiene, el de su diseño y el de su patrón; `null` si es de tema, degradado o imagen. */
async function slideBackground(zip: JSZip, slidePath: string, slideXml: string): Promise<string | null> {
  const own = pptxBackground(slideXml)
  if (own) return own
  const relTarget = async (path: string, type: RegExp): Promise<string | null> => {
    const dir = path.slice(0, path.lastIndexOf('/'))
    const base = path.slice(path.lastIndexOf('/') + 1)
    const rels = (await zip.file(`${dir}/_rels/${base}.rels`)?.async('string')) ?? ''
    for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
      if (!type.test(m[0])) continue
      const t = /\sTarget="([^"]+)"/.exec(m[0])?.[1]
      if (!t) continue
      const parts = `${dir}/${t}`.split('/')
      const stack: string[] = []
      for (const part of parts) {
        if (part === '..') stack.pop()
        else if (part !== '.') stack.push(part)
      }
      return stack.join('/')
    }
    return null
  }
  const layout = await relTarget(slidePath, /slideLayout/)
  if (!layout) return null
  const layoutXml = (await zip.file(layout)?.async('string')) ?? ''
  const fromLayout = pptxBackground(layoutXml)
  if (fromLayout) return fromLayout
  const master = await relTarget(layout, /slideMaster/)
  return master ? pptxBackground((await zip.file(master)?.async('string')) ?? '') : null
}

async function reviewPptx(zip: JSZip, spec?: unknown): Promise<ReviewResult> {
  const r = new Builder()
  const pres = (await zip.file('ppt/presentation.xml')?.async('string')) ?? ''
  const sw = Number(/<p:sldSz[^>]*\scx="(\d+)"/.exec(pres)?.[1]) || 12192000
  const sh = Number(/<p:sldSz[^>]*\scy="(\d+)"/.exec(pres)?.[1]) || 6858000
  const names = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]))
  if (!names.length) {
    r.check(false, '', 'La presentación no tiene diapositivas')
    return r.done()
  }
  const noTitle: string[] = []
  const outside: string[] = []
  const tiny: string[] = []
  const smallFooters: string[] = []
  const stacked: string[] = []
  const tight: string[] = []
  const lowContrast: ContrastProblem[] = []
  const titles: Array<string | null> = []
  let lastSlideText = ''
  let allText = ''
  const TOL = 22860
  const EDGE = 274320 // 0,3 pulgadas: más cerca del borde que esto se ve apretado
  const FOOTER_PH = new Set(['ftr', 'sldNum', 'dt'])
  for (const [i, name] of names.entries()) {
    const xml = (await zip.file(name)!.async('string')) ?? ''
    const sps = xml.match(/<p:sp>[\s\S]*?<\/p:sp>/g) ?? []
    const textShapes = pptxTextShapes(xml)
    if (i === names.length - 1)
      lastSlideText = [
        ...xml
          .replace(/<p:sp>[\s\S]*?<\/p:sp>/g, (shape) => (/<p:ph[^>]*\stype="(?:ftr|sldNum|dt)"/.test(shape) ? '' : shape))
          .matchAll(/<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>/g)
      ]
        .map((match) => unescapeXml(match[1]))
        .filter((text) => !/^\s*\d+(\s*\/\s*\d+)?\s*$/.test(text))
        .join(' ')
    allText += '\n' + textOf(xml)
    for (const ts of textShapes) {
      if (ts.placeholder && FOOTER_PH.has(ts.placeholder)) continue
      for (const run of ts.runs) {
        // El número de página («2 / 3») y el pie son texto de apoyo: se admite más chico.
        if (run.sizePt == null || /^\s*\d+(\s*\/\s*\d+)?\s*$/.test(run.text)) continue
        // Los motores generan notas y créditos a 11 pt: en el pie es un aviso, no obliga a rehacer la presentación.
        if (run.sizePt === 11 && ts.box && ts.box.y >= sh * 0.85 && run.text.trim().length <= 240) {
          smallFooters.push(`${i + 1} («${run.text.trim().slice(0, 20)}»)`)
          continue
        }
        if (run.sizePt < 12) tiny.push(`${i + 1} («${run.text.trim().slice(0, 20)}» ${run.sizePt} pt)`)
      }
      // El número de página («02», «2 / 9») pegado a la esquina es normal: no se avisa.
      const pageNumber = ts.runs.every((r) => /^\s*\d+(\s*\/\s*\d+)?\s*$/.test(r.text))
      const b = ts.box
      if (
        !pageNumber &&
        b &&
        b.x >= -TOL &&
        b.y >= -TOL &&
        b.x + b.w <= sw + TOL &&
        b.y + b.h <= sh + TOL &&
        textNearEdge(ts, sw, sh, EDGE)
      )
        tight.push(`${i + 1} («${ts.name}»)`)
    }
    const boxed = textShapes.filter((t) => t.box && !(t.placeholder && FOOTER_PH.has(t.placeholder)))
    for (const [a, c] of overlappingPairs(boxed.map((t) => textExtentBox(t)!)))
      stacked.push(`${i + 1} («${boxed[a].name}» con «${boxed[c].name}»)`)
    lowContrast.push(...pptxContrastProblems(textShapes, await slideBackground(zip, name, xml), `diapositiva ${i + 1}`, pptxPanels(xml)))
    const hasTitle = sps.some((s) => /<p:ph[^>]*\stype="(title|ctrTitle)"/.test(s) && textOf(s).trim())
    if (!hasTitle) noTitle.push(String(i + 1))
    const titleShape = textShapes.find((t) => t.placeholder === 'title' || t.placeholder === 'ctrTitle')
    titles.push(titleShape ? titleShape.runs.map((x) => x.text).join('') : null)
    const shapes = [
      ...sps,
      ...(xml.match(/<p:pic>[\s\S]*?<\/p:pic>/g) ?? []),
      ...(xml.match(/<p:graphicFrame>[\s\S]*?<\/p:graphicFrame>/g) ?? [])
    ]
    for (const s of shapes) {
      const relevant = s.startsWith('<p:sp>') ? !!textOf(s).trim() : true
      if (!relevant) continue
      const off = /<a:off x="(-?\d+)" y="(-?\d+)"\/>\s*<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(s)
      if (!off) continue
      const [x, y, cx, cy] = off.slice(1).map(Number)
      if (x < -TOL || y < -TOL || x + cx > sw + TOL || y + cy > sh + TOL)
        outside.push(`${i + 1} («${/<p:cNvPr[^>]*\sname="([^"]*)"/.exec(s)?.[1] ?? 'forma'}»)`)
    }
  }
  r.check(
    noTitle.length === 0,
    `Las ${names.length} diapositivas tienen marcador de título`,
    `${noTitle.length} diapositiva(s) sin marcador de título con texto (nº ${short(noTitle, 12)}): sin él no hay esquema ni lectores de pantalla`
  )
  // Lo que se pidió en la portada (subtítulo o primera viñeta) tiene que estar en el archivo.
  const first =
    spec && typeof spec === 'object' && Array.isArray((spec as PptxSpec).slides) ? foldSubtitles(spec as PptxSpec).slides[0] : undefined
  // Solo se exige si el diseño de la primera diapositiva dibuja su primera viñeta (section, kpis, chart, table, quote… no la dibujan).
  const wanted = first && DRAWS_FIRST_BULLET.includes(layoutOf(first, 0)) ? first.bullets?.[0] : undefined
  if (wanted) {
    const cover = textOf((await zip.file(names[0])!.async('string')) ?? '')
    const norm = (t: string): string => t.replace(/\s+/g, ' ').trim().toLowerCase()
    r.check(
      norm(cover).includes(norm(wanted).slice(0, 30)),
      'El subtítulo pedido de la portada está en el archivo',
      `El subtítulo pedido de la portada («${wanted.slice(0, 40)}») no aparece en la diapositiva 1`
    )
  }
  r.check(
    outside.length === 0,
    'Las cajas comprobadas quedan dentro de la diapositiva',
    `Contenido fuera de los bordes en diapositiva ${short(outside)}`
  )
  r.check(
    stacked.length === 0,
    'Sin superposición aparente entre los textos comprobados',
    `Textos montados unos sobre otros en diapositiva ${short(stacked)}: sepáralos o acorta el contenido`
  )
  r.check(
    tiny.length === 0,
    'El texto del cuerpo comprobado tiene al menos 12 pt',
    `Letra demasiado chica (menos de 12 pt) en diapositiva ${short(tiny)}: usa 14 pt o más para el cuerpo; si una tabla o lista no cabe, pon menos filas o divídela en dos láminas, no achiques la letra`
  )
  if (smallFooters.length)
    r.note(`Pie de 11 pt en diapositiva ${short(smallFooters)}: comprueba su legibilidad; no hace falta recrear por este tamaño.`)
  r.check(
    lowContrast.length === 0,
    'Contraste suficiente en los colores de texto comprobables (WCAG 4,5:1 / 3:1)',
    `Contraste bajo (WCAG) en ${short(lowContrast.map(ratioText))}: cambia el color del texto o del fondo`
  )
  checkTemplate(r, allText)
  const specSlides = spec && typeof spec === 'object' && Array.isArray((spec as PptxSpec).slides) ? (spec as PptxSpec).slides : null
  // Se cuenta el texto que llegó al archivo, no el prometido en el spec. Pie, número y contacto no convierten «Gracias» en un cierre.
  const lastSpec = specSlides?.at(-1)
  if (names.length > 1 || lastSpec?.layout === 'closing' || /^\s*(gracias|preguntas)\b/i.test(lastSlideText)) {
    const words = countWords(lastSlideText.replace(/\S+@\S+|https?:\/\/\S+/g, ' '))
    r.check(
      words >= 8,
      'El cierre tiene contenido (al menos 8 palabras)',
      `Cierre casi vacío (${words} palabras): la última lámina debe incluir la decisión o 2–3 mensajes clave; nunca solo «Gracias» ni un contacto`
    )
  }
  if (specSlides && monotonousLayouts(specSlides.map((s) => s.layout)))
    r.note(
      `Las ${specSlides.length - 1} láminas de contenido son todas de viñetas: varía el tipo de lámina (cifras, pasos, tarjetas, tabla o gráfico) donde el contenido lo pida`
    )
  const dense = (specSlides ?? []).flatMap((s, i) => (denseBullets(s.bullets) ? [i + 1] : []))
  if (dense.length)
    r.note(
      `Láminas con más de 6 viñetas o más de 60 palabras de cuerpo (nº ${short(dense.map(String), 6)}): reparte el contenido en dos láminas`
    )
  const titleIssues = slideTitleIssues(titles)
  if (titleIssues.repeated.length)
    r.note(
      `Título repetido en varias diapositivas: ${short(
        titleIssues.repeated.map((t) => `«${t.slice(0, 30)}»`),
        3
      )}: cada lámina necesita su propio título`
    )
  if (titleIssues.dotted.length)
    r.note(
      `Título que termina en punto: ${short(
        titleIssues.dotted.map((t) => `«${t.slice(0, 30)}»`),
        3
      )}: los títulos no llevan punto final`
    )
  if (tight.length)
    r.note(`Texto a menos de 0,3 pulgadas del borde en diapositiva ${short(tight)}: déjale al menos 0,5 pulgadas de margen si puedes`)
  return r.done()
}

// ---------------------------------------------------------------- Excel
function colNumber(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? 'A'
  return [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0)
}

/** Celda leída del archivo para recalcular sus fórmulas. Lo que no se sabe interpretar (fórmula compartida, error, lógico) va como fórmula opaca. */
function storedCell(c: { type: string; f: boolean; fText?: string; v?: string; text: string | null }): XlsxCell {
  if (c.f) return { formula: c.fText || '?', value: 0 }
  if (c.text !== null) return c.text
  if (c.v === undefined || c.v === '') return null
  return c.type === 'n' && Number.isFinite(Number(c.v)) ? Number(c.v) : { formula: '?', value: 0 }
}

async function reviewXlsx(zip: JSZip, spec?: unknown): Promise<ReviewResult> {
  const r = new Builder()
  const sst = (await zip.file('xl/sharedStrings.xml')?.async('string')) ?? ''
  const shared = (sst.match(/<si>[\s\S]*?<\/si>/g) ?? []).map((s) =>
    unescapeXml([...s.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => m[1]).join(''))
  )
  const sheets = await sheetFiles(zip)
  if (!sheets.length) {
    r.check(false, '', 'El libro no tiene hojas')
    return r.done()
  }
  const errors: string[] = []
  const pasted: string[] = []
  const noValue: Array<{ at: string; label: string }> = []
  const brokenRefs: string[] = []
  const textAsNumber: string[] = []
  const naCells: string[] = []
  /** Valor guardado en el archivo para cada fórmula, por posición de hoja y celda. Los errores no entran: van en `errors`. */
  const withValue = new Map<string, number | string>()
  /** Contenido leído del archivo, para recalcular sobre lo que de verdad quedó guardado. */
  const stored: SumSheet[] = []
  const known = new Set(sheets.map((x) => x.title.toLowerCase()))
  let allText = ''
  let formulas = 0
  for (const [sheetIndex, { path: name, title }] of sheets.entries()) {
    const xml = (await zip.file(name)!.async('string')) ?? ''
    const sheet = title
    const rows: (XlsxCell | undefined)[][] = []
    stored.push({ name: title, rows })
    for (const row of xml.match(/<row\b[\s\S]*?<\/row>/g) ?? []) {
      const cells = [...row.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((m) => {
        const attrs = m[1]
        const body = m[2] ?? ''
        const ref = /\sr="([A-Z]+\d+)"/.exec(attrs)?.[1] ?? ''
        const type = /\st="([^"]+)"/.exec(attrs)?.[1] ?? 'n'
        const fText = /<f\b[^>]*>([^<]*)<\/f>/.exec(body)?.[1]
        const f = /<f\b/.test(body)
        const v = /<v>([^<]*)<\/v>/.exec(body)?.[1]
        let text: string | null = null
        if (type === 's' && v !== undefined) text = shared[Number(v)] ?? null
        else if (type === 'inlineStr') text = unescapeXml([...body.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => m[1]).join(''))
        else if (type === 'str' && v !== undefined) text = unescapeXml(v)
        return { ref, type, f, fText: fText === undefined ? undefined : unescapeXml(fText), v, text }
      })
      const label = cells.find((c) => c.text && !c.f && TOTAL_LABEL.test(c.text))
      for (const c of cells) {
        const at = Number(/\d+$/.exec(c.ref)?.[0] ?? 0)
        const col = colNumber(c.ref)
        if (at && at <= XLSX_MAX_ROW && col <= XLSX_MAX_COL) (rows[at - 1] ??= [])[col - 1] = storedCell(c)
        if (c.text) allText += '\n' + c.text
        if (c.text && isNaCell(c.text)) naCells.push(`${sheet}!${c.ref}`)
        // Número escrito como texto en una celda que no es un encabezado ni un código con ceros a la izquierda.
        if (c.text && c.type !== 'n' && !c.f && /^-?[1-9]\d{0,14}([.,]\d+)?$/.test(c.text.trim()) && Number(/\d+/.exec(c.ref)?.[0]) > 1)
          textAsNumber.push(`${sheet}!${c.ref}`)
        if (c.fText !== undefined) {
          if (/#REF!/.test(c.fText)) brokenRefs.push(`${sheet}!${c.ref} (#REF! dentro de la fórmula)`)
          for (const target of formulaSheetRefs(c.fText))
            if (!known.has(target.toLowerCase())) brokenRefs.push(`${sheet}!${c.ref} (la hoja «${target}» no existe)`)
        }
        if (c.f) {
          formulas++
          if (c.v === undefined || c.v === '') noValue.push({ at: `${sheetIndex}:${c.ref}`, label: `${sheet}!${c.ref}` })
          else if (c.type !== 'e' && !(c.text && ERRORS.includes(c.text.trim())))
            withValue.set(`${sheetIndex}:${c.ref}`, c.type === 'n' && Number.isFinite(Number(c.v)) ? Number(c.v) : (c.text ?? c.v))
        }
        // Un texto que imita un error se sigue marcando: quien abre el archivo ve lo mismo. Se dice que es texto.
        if (c.type === 'e') errors.push(`${sheet}!${c.ref} (${c.v})`)
        else if (c.text && ERRORS.includes(c.text.trim())) errors.push(`${sheet}!${c.ref} (texto «${c.text.trim()}»)`)
        if (label && c !== label && colNumber(c.ref) > colNumber(label.ref) && !c.f && c.type === 'n' && c.v !== undefined)
          pasted.push(`${sheet}!${c.ref}`)
      }
    }
  }
  // Solo se da por comprobado lo que se vuelve a demostrar con las celdas del propio archivo. Que `docProps/app.xml` diga GridCraft no cuenta:
  // es un dato más del archivo, no prueba quién calculó, y GridCraft pone 0 en un ciclo.
  const analysis = analyzeFormulas(stored)
  const place = (key: string): { at: string; label: string } => {
    const [si, ri, ci] = key.split(':').map(Number)
    const ref = `${colLetter(ci)}${ri + 1}`
    return { at: `${si}:${ref}`, label: `${stored[si].name}!${ref}` }
  }
  const checked = new Set<string>()
  const wrong = new Map<string, string>()
  const near = new Map<string, string>()
  /** Resultado recalculado aquí, en las celdas donde el archivo guarda ese mismo número. */
  const settled = new Map<string, number>()
  for (const [key, value] of analysis.values) {
    const { at, label } = place(key)
    const saved = withValue.get(at)
    if (saved === undefined) continue
    const says = `${label} (guarda ${typeof saved === 'number' ? saved : `«${saved}»`}, la fórmula da ${value})`
    const diff = typeof saved === 'number' ? Math.abs(saved - value) : Infinity
    if (diff > Math.max(1e-6, Math.abs(value) * 1e-6)) {
      wrong.set(at, says)
      continue
    }
    settled.set(at, value)
    if (diff <= Math.max(1e-9, Math.abs(value) * 1e-9)) checked.add(at)
    // Puede ser el resto binario de otro calculador al restar cifras grandes: ni se certifica ni es un fallo.
    else near.set(at, says)
  }
  for (const key of analysis.divZero) {
    const { at, label } = place(key)
    const saved = withValue.get(at)
    if (saved !== undefined)
      wrong.set(at, `${label} (guarda ${typeof saved === 'number' ? saved : `«${saved}»`}, la fórmula da ${DIV_ZERO})`)
  }
  const circular = new Map([...analysis.circular].map((key) => [place(key).at, place(key).label]))
  const maybeCircular = new Map([...analysis.maybeCircular].map((key) => [place(key).at, place(key).label]))
  /** Con un valor guardado que aquí no se pudo ni confirmar ni desmentir. */
  const pending = [...withValue.keys()].filter((at) => !settled.has(at) && !wrong.has(at) && !circular.has(at))
  r.check(errors.length === 0, 'Ninguna celda con error', `Celdas con error: ${short(errors)}`)
  r.check(
    brokenRefs.length === 0,
    'Ninguna fórmula apunta a una hoja que no existe',
    `Fórmulas con referencias rotas: ${short(brokenRefs)}`
  )
  checkTemplate(r, allText)
  if (naCells.length)
    r.check(false, '', `Celdas con «N/A» como texto de plantilla (${short(naCells)}): pon el valor real, «—» o quita la columna`)
  if (isXlsxSpec(spec)) {
    const found = reviewFormulas(spec)
    const errs = found.filter((x) => x.severity === 'error')
    r.check(
      errs.length === 0,
      'Las fórmulas pasan la revisión (referencias, rangos y totales)',
      `Fórmulas con problemas: ${short(
        errs.map((x) => `${x.sheet}!${x.cell} (${x.message})`),
        4
      )}`
    )
    for (const w of found.filter((x) => x.severity === 'warning').slice(0, 3)) r.note(`${w.sheet}!${w.cell}: ${w.message}`)
    const shape = sheetShapeIssues(spec.sheets)
    r.check(
      shape.empty.length === 0,
      'Todas las hojas tienen datos además del encabezado',
      `Hoja sin datos (solo el encabezado): ${short(shape.empty)}. Pon los datos o quita la hoja`
    )
    if (shape.longHeader.length)
      r.note(`Encabezado de más de 25 caracteres: ${short(shape.longHeader, 3)}: en la columna se corta; acórtalo`)
    if (shape.wide.length) r.note(`Hoja de más de 12 columnas: ${short(shape.wide, 3)}: cuesta leerla en pantalla; reparte en dos hojas`)
    if (spec.sheets.some((sh) => sh.columnFormats?.includes('percent'))) {
      const misfits = percentMisfits(spec.sheets)
      r.check(
        misfits.length === 0,
        'Las columnas en porcentaje llevan fracciones (0,22 = 22 %)',
        `Columnas en porcentaje con cifras mayores que 1,5 (¿quisiste 22 % o 0,22?): ${short(misfits, 4)}. Escribe 0,22 para el 22 %`
      )
    }
    // Valor declarado (`value`) contra el recalculado aquí: si el modelo se equivocó en la cuenta, también se equivocará en su resumen.
    // Contra uno que solo está guardado también se compara, pero no se sabe cuál vale: se muestran los dos y no se elige.
    const unproven = new Set(pending)
    const big: string[] = []
    const small: string[] = []
    const open: string[] = []
    let compared = 0
    spec.sheets.forEach((sh, si) =>
      sh.rows.forEach((row, ri) =>
        row.forEach((cell, ci) => {
          if (cell === null || typeof cell !== 'object' || typeof cell.value !== 'number') return
          const ref = `${colLetter(ci)}${ri + 1}`
          const at = `${si}:${ref}`
          const real = settled.get(at)
          const other = real ?? (unproven.has(at) ? withValue.get(at) : undefined)
          if (other === undefined) return
          if (real !== undefined) compared++
          const diff = typeof other === 'number' ? Math.abs(cell.value - other) : Infinity
          if (typeof other === 'number' && diff <= Math.max(1e-6, Math.abs(other) * 1e-6)) return
          if (real === undefined) {
            open.push(`${sh.name}!${ref} (declaraste ${cell.value}, el archivo guarda ${typeof other === 'number' ? other : `«${other}»`})`)
            return
          }
          const label = `${sh.name}!${ref} (declaraste ${cell.value}, la fórmula da ${Math.round(real * 1e6) / 1e6})`
          if (diff > Math.max(0.01, Math.abs(real) * 0.01)) big.push(label)
          else small.push(label)
        })
      )
    )
    if (compared)
      r.check(
        big.length === 0,
        `Los valores declarados coinciden con los recalculados (${compared} fórmula(s) comparada(s))`,
        `Valores declarados que no coinciden con el cálculo real: ${short(big, 4)}. El archivo ya guarda el valor recalculado; usa ESE en tu resumen o corrige la fórmula`
      )
    if (small.length) r.note(`Diferencia menor al 1 % o a 0,01 entre lo declarado y lo recalculado: ${short(small, 3)}`)
    if (open.length)
      r.note(
        `Lo declarado y lo guardado difieren, y ninguno de los dos está comprobado: ${short(open, 4)}. Que uno esté en el archivo no lo hace correcto. Calcula el resultado por separado antes de citar cualquiera de los dos`
      )
  }
  if (textAsNumber.length)
    r.note(
      `${textAsNumber.length} celda(s) guardan un número como texto (${short(textAsNumber, 4)}): no se suman ni se ordenan bien; pásalos como número de JSON`
    )
  r.check(
    pasted.length === 0,
    formulas ? 'Los totales son fórmulas vivas' : 'Sin filas de total',
    `Fila de total con número pegado, no fórmula: ${short(pasted)}`
  )
  if (formulas) {
    if (circular.size)
      r.check(
        false,
        '',
        `Referencia circular en ${circular.size} fórmula(s): ${short([...circular.values()])}. Dependen de sí mismas o de otra que lo hace, así que no tienen resultado: ` +
          'cualquier número guardado ahí no es un cálculo. Corrige la fórmula para que no se cite, ni directa ni indirectamente'
      )
    const empty = noValue.filter((x) => !circular.has(x.at)).map((x) => x.label)
    if (empty.length)
      r.check(false, '', `${empty.length} fórmula(s) sin valor recalculado (se verán vacías en visores que no calculan): ${short(empty)}`)
    if (wrong.size) r.check(false, '', `Fórmulas cuyo valor guardado no es el que dan sus celdas: ${short([...wrong.values()], 4)}`)
    if (checked.size)
      r.check(true, `${checked.size} de ${formulas} fórmula(s) recalculadas con las celdas del archivo: el valor guardado coincide`, '')
    const unsure = pending.filter((at) => maybeCircular.has(at))
    if (unsure.length)
      r.note(
        `Posible referencia circular, sin comprobar: ${short(unsure.map((at) => maybeCircular.get(at)!))}. Se citan a sí mismas dentro de una condición o de otra función; no des su valor por bueno sin revisarlas`
      )
    if (near.size) r.note(`Diferencia mínima entre lo guardado y lo recalculado, sin dar por buena: ${short([...near.values()], 3)}`)
    const rest = pending.length - unsure.length
    if (rest)
      r.note(
        `El archivo guarda resultados para ${rest} fórmula${rest === 1 ? '' : 's'} sin comprobar. El valor de cada una NO se recalculó en esta revisión: no se sabe si está bien o mal. ` +
          'Compruébalos por separado antes de citarlos como verificados. Indica en «Para revisar» los que no puedas comprobar.'
      )
  } else r.items.push({ ok: true, text: 'No hay fórmulas que recalcular' })
  return r.done()
}

// ---------------------------------------------------------------- PDF
/** Revisión de un PDF hecho desde HTML: se juzga el HTML (que es lo que escribió quien lo pide) y el número de páginas del PDF. */
export function reviewPdf(html: string, bytes: Buffer): ReviewResult {
  const r = new Builder()
  r.check(bytes.subarray(0, 4).toString('latin1') === '%PDF', 'El archivo es un PDF válido', 'El archivo no es un PDF válido')
  const pages = pdfPageCount(bytes)
  if (pages > 0) r.note(`${pages} página${pages === 1 ? '' : 's'}`)
  const sizes = htmlFontSizesPt(html)
  const min = sizes.length ? Math.min(...sizes) : null
  r.check(
    min === null || min >= 7.5,
    'Letra de al menos 10 px',
    `Hay letra de ${Math.round((min ?? 0) / 0.75)} px, ilegible impresa. Sube todo a 10 px o más (11 px o más en tablas): si una tabla no cabe, acorta las celdas o quita columnas en vez de achicar la letra`
  )
  r.check(
    !/\b(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\//i.test(html) && !/url\(\s*["']?\s*https?:/i.test(html),
    'Sin recursos de internet',
    'Hay recursos de internet (src/href/url http): el PDF no tiene red; usa data: o quítalos'
  )
  const longTables = (html.match(/<table\b[\s\S]*?<\/table>/gi) ?? []).filter((t) => (t.match(/<tr\b/gi) ?? []).length > 12)
  r.check(
    longTables.every((t) => /<thead\b/i.test(t)),
    'Las tablas largas tienen <thead> (se repite en cada página)',
    'Una tabla de más de 12 filas no tiene <thead>: sin él el encabezado no se repite en las páginas siguientes'
  )
  const styleText =
    (html.match(/<style[\s\S]*?<\/style>/gi) ?? []).join(' ') + ' ' + (html.match(/\bstyle\s*=\s*"[^"]*"/gi) ?? []).join(' ')
  const overlaps = /margin(?:-top|-bottom)?\s*:[^;}"]*-\d|translateY\(\s*-\d/i.test(styleText)
  r.check(
    !(overlaps && /overflow\s*:\s*hidden/i.test(styleText)),
    'Nada que cruce una franja queda cortado',
    'Hay elementos que se montan sobre otra franja (margen negativo o translateY) y un overflow: hidden: la franja los corta. Quita overflow: hidden y haz la franja más alta (padding-bottom mayor que lo que sobresalen) en vez de montar tarjetas'
  )
  if (overlaps && !/break-inside\s*:\s*avoid|page-break-inside\s*:\s*avoid/i.test(styleText))
    r.note('Hay tarjetas que cruzan franjas: ponles break-inside: avoid para que no se partan entre páginas')
  r.check(/@page\b/i.test(html), 'Define @page (márgenes y tamaño)', 'Falta @page con tamaño A4 y márgenes de unos 18 a 22 mm')
  r.check(
    !hasFixedPosition(styleText),
    'Sin elementos con posición fija',
    'Hay elementos con position: fixed: en un PDF se repiten en cada página y tapan el contenido. Usa el encabezado y el pie de @page'
  )
  // Hojas de estilo y atributos style, unidos con «}» y «;» para que una declaración no se coma la siguiente.
  const fontCss =
    (html.match(/<style[\s\S]*?<\/style>/gi) ?? []).map((s) => s.replace(/<\/?style[^>]*>/gi, '')).join('}') +
    ';' +
    [...html.matchAll(/\bstyle\s*=\s*"([^"]*)"/gi)].map((m) => m[1]).join(';')
  const families = fontFamilies(fontCss)
  if (families.length > 2)
    r.note(`Hay ${families.length} familias de letra distintas (${short(families, 4)}): con una o dos se ve más ordenado`)
  const wide = wideHeaderRows(html)
  if (wide) r.note(`${wide} fila(s) de tabla con más de 8 encabezados: se salen de la página; acorta los títulos o parte la tabla`)
  r.check(
    /<html\b[^>]*\blang\s*=/i.test(html),
    'Declara el idioma (<html lang>)',
    'Falta <html lang="es"> (accesibilidad y separación de sílabas)'
  )
  const noAlt = (html.match(/<img\b[^>]*>/gi) ?? []).filter((t) => !/\balt\s*=/i.test(t)).length
  if (noAlt) r.note(`${noAlt} imagen${noAlt === 1 ? '' : 'es'} sin texto alternativo (alt)`)
  checkTemplate(r, html.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' '))
  return r.done()
}

export async function reviewDocument(kind: 'docx' | 'xlsx' | 'pptx', bytes: Buffer, spec?: unknown): Promise<ReviewResult> {
  const zip = await JSZip.loadAsync(bytes)
  if (kind === 'docx') return reviewDocx(zip)
  if (kind === 'pptx') return reviewPptx(zip, spec)
  return reviewXlsx(zip, spec)
}

/** Texto que se agrega a la respuesta de `crear`: la lista ✔/✘ o, si no se pudo, una frase explícita de que NO se corrió. */
export async function reviewSummary(
  tipo: string,
  bytes: Buffer,
  review: typeof reviewDocument = reviewDocument,
  spec?: unknown
): Promise<string> {
  if (tipo === 'pdf' && typeof spec !== 'string')
    return '\nRevisión de calidad: NO corrida (no se recibió el HTML del PDF). No la cites como hecha.'
  if (tipo !== 'docx' && tipo !== 'xlsx' && tipo !== 'pptx' && tipo !== 'pdf')
    return '\nRevisión de calidad: NO corrida (tipo no revisable). No la cites como hecha.'
  try {
    const res = tipo === 'pdf' ? reviewPdf(spec as string, bytes) : await review(tipo, bytes, spec)
    const lines = res.items.map((i) => `  ${i.note ? 'ℹ' : i.ok ? '✔' : '✘'} ${i.text}`).join('\n')
    return (
      '\nRevisión de calidad de la herramienta (solo estructura). Cítala como revisión estructural en «Cómo se verificó». ' +
      'La revisión visual requiere inspeccionar las imágenes de esta versión. Indica en «Para revisar» qué quedó sin ver.\n' +
      `${lines}\n` +
      (res.ok
        ? 'RESULTADO: OK (solo estructura)'
        : 'RESULTADO: hay puntos ✘. Corrígelos creando el documento de nuevo con el MISMO nombre, tipo y subcarpeta (todo de una vez); solo se reemplaza el archivo propio sin cambios. En el cierre di qué corregiste.')
    )
  } catch {
    return '\nRevisión de calidad: NO corrida (no se pudo abrir el archivo creado para revisarlo). No la cites como hecha.'
  }
}
