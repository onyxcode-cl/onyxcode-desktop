import { describe, expect, it } from 'vitest'
import { GPT_DOCX, GPT_PPTX, GPT_XLSX, LONG_BULLET } from '../test/fixtures/chat-doc-gpt'
import { sanitizeDoc, sniffDocKind } from './chat-doc-sanitize'
import { isDocxSpec, isPptxSpec, isXlsxSpec, MAX_BULLET_CHARS, type DocxSpec, type PptxSpec, type XlsxSpec } from './chat-doc-spec'

describe('identidad conservada al sanear', () => {
  const identity = {
    concept: 'Editorial',
    palette: { bg: '#FFFFFF', text: '#222222', accent: '#703020' },
    fonts: { title: 'Georgia', body: 'Tahoma' },
    cover: 'band',
    headers: 'accent'
  }
  it.each(['pptx', 'docx'] as const)('%s conserva decisiones válidas entre normalización y reparación', (kind) => {
    const spec =
      kind === 'pptx'
        ? { slides: [{ title: 'Portada' }] }
        : { title: 'Portada', cover: true, blocks: [{ type: 'paragraph', text: 'Texto' }] }
    const result = sanitizeDoc(kind, { ...spec, identity })
    expect(result).toMatchObject({ identity })
    expect(sanitizeDoc(kind, result)).toEqual(result)
    expect(kind === 'pptx' ? isPptxSpec(result) : isDocxSpec(result)).toBe(true)
    if (kind === 'docx') expect(result).toMatchObject({ cover: true })
  })
  it('descarta claves desconocidas y una decisión inválida sin perder paleta y fuentes válidas', () => {
    const result = sanitizeDoc('pptx', { slides: [{ title: 'Portada' }], identity: { ...identity, command: 'file.delete', titles: 'bad' } })
    expect(result).toMatchObject({ identity })
    expect((result as PptxSpec).identity).not.toHaveProperty('command')
    expect((result as PptxSpec).identity).not.toHaveProperty('titles')
  })
})

describe('sanitizeDoc: pptx de GPT', () => {
  it.each([60, 200])('conserva las %i láminas en orden y sigue siendo válido', (count) => {
    const slides = Array.from({ length: count }, (_, i) => ({ title: `Lámina ${i + 1}` }))
    expect(sanitizeDoc('pptx', { slides })).toEqual({ slides })
    expect(isPptxSpec(sanitizeDoc('pptx', { slides }))).toBe(true)
  })
  it('rechaza 201 antes de sanear, sin perder láminas ni modificar el original', () => {
    const slides = Array.from({ length: 201 }, (_, i) => ({ title: `Lámina ${i + 1}` }))
    expect(() => sanitizeDoc('pptx', { slides })).toThrow('máximo de 200 láminas. No se recortó ninguna lámina.')
    expect(slides).toHaveLength(201)
    expect(isPptxSpec({ slides })).toBe(false)
  })
  const raw = GPT_PPTX
  it('sin sanear, el esquema estricto lo rechaza entero', () => {
    expect(isPptxSpec(raw)).toBe(false)
  })
  const out = sanitizeDoc('pptx', raw) as PptxSpec & Record<string, unknown>
  it('queda válido y sin claves desconocidas', () => {
    expect(isPptxSpec(out)).toBe(true)
    expect(out).not.toHaveProperty('title')
    expect(out).not.toHaveProperty('author')
    expect(out.theme).toBe('blue')
    for (const s of out.slides) {
      expect(s).not.toHaveProperty('notes')
      expect(s).not.toHaveProperty('speaker_notes')
      expect(s).not.toHaveProperty('image')
      expect(s).not.toHaveProperty('subtitle')
    }
  })
  it('el subtítulo de la portada pasa a ser su primera viñeta y el layout «title» a «cover»', () => {
    expect(out.slides[0]).toMatchObject({ layout: 'cover', title: 'Plan comercial 2026', bullets: ['Primer semestre'] })
  })
  it('recorta los textos largos a su límite y pasa números a texto', () => {
    const s = out.slides[1]
    expect(LONG_BULLET.length).toBeGreaterThan(MAX_BULLET_CHARS)
    expect(s.bullets?.[0].length).toBeLessThanOrEqual(MAX_BULLET_CHARS)
    expect(s.bullets?.[0].endsWith('…')).toBe(true)
    expect(s.bullets?.[2]).toBe('42')
    expect(s.note!.length).toBeLessThanOrEqual(140)
    expect(s.eyebrow!.length).toBeLessThanOrEqual(40)
  })
  it('KPI numérico → texto; descarta claves extra y recorta el valor largo', () => {
    const kpis = out.slides[2].kpis!
    expect(kpis[0]).toEqual({ label: 'Ventas', value: '1250000', delta: '+12%' })
    expect(kpis[2].value.length).toBeLessThanOrEqual(16)
  })
  it('gráfico: 12 puntos como máximo y valores en texto → número', () => {
    const c = out.slides[3].chart!
    expect(c.categories).toHaveLength(12)
    expect(c.values[3]).toBe(30)
    expect(c).not.toHaveProperty('color')
  })
  it('tabla: celdas numéricas a texto y filas ajustadas al número de columnas', () => {
    expect(out.slides[4].table).toEqual({
      columns: ['Plan', 'Precio'],
      rows: [
        ['Básico', '9990'],
        ['Pro', '29990']
      ]
    })
  })
  it('un diseño que necesita su dato y no lo tiene vuelve al predeterminado', () => {
    const r = sanitizeDoc('pptx', { slides: [{ title: 'x', layout: 'kpis', kpis: [{ label: 'a', value: '1' }] }] }) as PptxSpec
    expect(r.slides[0].layout).toBeUndefined()
    expect(isPptxSpec(r)).toBe(true)
  })
  it('NO relaja lo que protege: colores que no son hex se descartan, no se aceptan', () => {
    const r = sanitizeDoc('pptx', {
      palette: { bg: 'url(x)', text: '#FFFFFF', accent: '#000000' },
      slides: [{ title: 'x', background: 'javascript:alert(1)' }]
    }) as PptxSpec
    expect(r.palette).toBeUndefined()
    expect(r.slides[0].background).toBeUndefined()
  })
  it('sin la forma mínima (sin slides) lo devuelve tal cual y el esquema lo rechaza', () => {
    const r = sanitizeDoc('pptx', { diapositivas: [] })
    expect(isPptxSpec(r)).toBe(false)
  })
})

describe('sanitizeDoc: docx de GPT', () => {
  const out = sanitizeDoc('docx', GPT_DOCX) as DocxSpec
  it('sin sanear, el esquema estricto lo rechaza; saneado, pasa', () => {
    expect(isDocxSpec(GPT_DOCX)).toBe(false)
    expect(isDocxSpec(out)).toBe(true)
  })
  it('descarta claves de más del documento y de los bloques', () => {
    expect(out).not.toHaveProperty('language')
    expect(out.blocks[1]).toEqual({ type: 'paragraph', text: 'Las ventas crecieron **12,5%**.' })
  })
  it('nivel de encabezado como texto → número', () => {
    expect(out.blocks[0]).toEqual({ type: 'heading', level: 1, text: 'Resumen' })
  })
  it('un bloque de tipo desconocido con texto se conserva como párrafo', () => {
    expect(out.blocks[2]).toEqual({ type: 'paragraph', text: 'Una cita que GPT escribe como bloque propio' })
  })
  it('SEGURIDAD: un bloque «image» con ruta se descarta entero (la ruta nunca llega al resultado)', () => {
    expect(out.blocks.some((b) => (b as { type: string }).type === 'image')).toBe(false)
    expect(JSON.stringify(out)).not.toContain('.ssh')
  })
  it('listas y tablas: números a texto y filas al largo de las columnas', () => {
    expect(out.blocks[3]).toEqual({ type: 'bullets', items: ['Norte', '7', ['sub 1', 'sub 2']] })
    expect(out.blocks[4]).toMatchObject({
      type: 'table',
      rows: [
        ['Norte', 1234567],
        ['Sur', null],
        ['Centro', 'Sí']
      ]
    })
  })
  it('un documento sin ningún bloque utilizable sigue siendo inválido', () => {
    expect(isDocxSpec(sanitizeDoc('docx', { blocks: [{ type: 'image', path: 'a.png' }] }))).toBe(false)
  })
})

describe('sanitizeDoc: xlsx de GPT', () => {
  const out = sanitizeDoc('xlsx', GPT_XLSX) as XlsxSpec
  it('queda válido', () => {
    expect(isXlsxSpec(GPT_XLSX)).toBe(false)
    expect(isXlsxSpec(out)).toBe(true)
  })
  it('recorta el nombre de hoja (31), descarta claves extra, formatos desconocidos y gráficos inválidos', () => {
    const sheet = out.sheets[0]
    expect(sheet.name.length).toBeLessThanOrEqual(31)
    expect(sheet).not.toHaveProperty('description')
    expect(sheet.columnFormats).toEqual([null, 'currency', null])
    expect(sheet.charts).toEqual([{ type: 'column', range: 'A1:B3', title: 'Gastos' }])
    expect(sheet.rows[1]).toEqual(['2026-10-01', 85000, 'Sí'])
    expect(sheet.rows[2]).toEqual(['2026-10-02', null, null])
  })
})

describe('sanitizeDoc: resultado de una fórmula', () => {
  it('sin un resultado declarado utilizable queda vacío, nunca un 0 inventado; el 0 declarado se conserva', () => {
    const cells = [
      { formula: 'B2/B3' },
      { formula: 'B2/B3', value: null },
      { formula: 'B2/B3', value: NaN },
      { formula: 'B2/B3', value: true }
    ]
    const out = sanitizeDoc('xlsx', { sheets: [{ name: 'A', rows: [cells, [{ formula: 'B2-B3', value: 0 }]] }] }) as XlsxSpec
    expect(isXlsxSpec(out)).toBe(true)
    expect(out.sheets[0].rows[0]).toEqual(cells.map(() => ({ formula: 'B2/B3', value: '' })))
    expect(out.sheets[0].rows[1]).toEqual([{ formula: 'B2-B3', value: 0 }])
  })
})

describe('sniffDocKind', () => {
  it('reconoce la spec inequívoca de cada documento', () => {
    expect(sniffDocKind({ sheets: [{ name: 'A', rows: [] }] })).toBe('xlsx')
    expect(sniffDocKind({ slides: [{ title: 'x' }] })).toBe('pptx')
    expect(sniffDocKind({ blocks: [{ type: 'paragraph', text: 'x' }] })).toBe('docx')
  })
  it('un JSON cualquiera (configuración, datos) NO se confunde con un documento', () => {
    expect(sniffDocKind({ name: 'app', version: '1.0.0' })).toBeNull()
    expect(sniffDocKind({ slides: 3 })).toBeNull()
    expect(sniffDocKind({ blocks: [1, 2, 3] })).toBeNull()
    expect(sniffDocKind([{ slides: [] }])).toBeNull()
    expect(sniffDocKind({ sheets: [{ name: 'a' }] })).toBeNull()
  })
  it('ambiguo (dos formas a la vez) → null', () => {
    expect(sniffDocKind({ slides: [{ title: 'x' }], blocks: [{ type: 'paragraph' }] })).toBeNull()
  })
})
