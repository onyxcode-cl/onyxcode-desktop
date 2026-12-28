/**
 * Valor declarado (`value`) contra el del archivo. Solo lo que la revisión vuelve a calcular puede dar ✔/✘ o decirle al modelo qué número usar;
 * lo que solo está guardado se compara y se avisa sin elegir, lleve o no el archivo la marca de GridCraft.
 */
import { describe, expect, it, vi } from 'vitest'
import JSZip from 'jszip'
import type { XlsxSpec } from '@shared/chat-doc-spec'

vi.mock('../extras/artifact-window', () => ({ renderHtmlToPdf: vi.fn() }))
vi.mock('../office/craft/service', () => ({
  craftService: () => ({ status: () => ({ state: 'missing', bins: {} }), installNow: async () => ({ ok: false }) })
}))
vi.mock('../office/craft/craft-problems', () => ({ recordCraftProblem: () => undefined }))

import { renderBytes } from './engine'
import { reviewDocument, reviewSummary, type ReviewResult } from './review'

const book = (formula: string, value: number | string): XlsxSpec =>
  ({
    sheets: [
      {
        name: 'Resumen',
        rows: [
          ['Región', 'Monto'],
          ['Norte', 100],
          ['Sur', 765],
          ['Resultado', { formula, value }]
        ]
      }
    ]
  }) as unknown as XlsxSpec

/** El archivo de `spec` con otro valor guardado en su fórmula y, si se pide, la marca de GridCraft. */
async function storing(spec: XlsxSpec, saved: number | string, mark: boolean): Promise<Buffer> {
  const zip = await JSZip.loadAsync(await renderBytes({ kind: 'xlsx', data: spec }, 'prueba'))
  if (mark) zip.file('docProps/app.xml', '<Properties><Application>GridCraft</Application></Properties>')
  const path = 'xl/worksheets/sheet1.xml'
  const xml = await zip.file(path)!.async('string')
  const type = typeof saved === 'number' ? '' : ' t="str"'
  const changed = xml.replace(/<c r="B4"[^>]*>(<f>[^<]*<\/f>)<v>[^<]*<\/v><\/c>/, `<c r="B4"${type}>$1<v>${saved}</v></c>`)
  expect(changed).toContain(`</f><v>${saved}</v>`)
  zip.file(path, changed)
  return zip.generateAsync({ type: 'nodebuffer' })
}
const review = async (formula: string, declared: number, saved: number | string, mark: boolean): Promise<ReviewResult> =>
  reviewDocument('xlsx', await storing(book(formula, declared), saved, mark), book(formula, declared))
const texts = (r: ReviewResult): string => r.items.map((i) => i.text).join('\n')
const CERTIFIES = /la fórmula da|cálculo real|usa ESE|coinciden con|recalculadas|calculado por/

const NOT_RECALCULATED = [
  'ROUND(SUM(B2:B3),0)',
  'MAX(B2:B3)',
  'AVERAGE(B2:B3)',
  'IF(B2>50,B2+B3,0)',
  'PRODUCT(B2,B3)',
  'SUMIF(B2:B3,">0")',
  'B2^2'
]

describe.each([
  ['con la marca de GridCraft', true],
  ['sin marca', false]
])('valor guardado que aquí no se recalcula, %s', (_name, mark) => {
  it.each(NOT_RECALCULATED)('%s: si difiere, se muestran los dos sin elegir ninguno', async (formula) => {
    // Las dos direcciones, y una diferencia menor: la revisión no sabe cuál está bien.
    for (const [declared, saved] of [
      [865, 800],
      [800, 865],
      [800, 803]
    ]) {
      const r = await review(formula, declared, saved, mark)
      const note = r.items.find((i) => /difieren/.test(i.text))
      expect(note).toMatchObject({ ok: true, note: true })
      expect(note?.text).toContain(`Resumen!B4 (declaraste ${declared}, el archivo guarda ${saved})`)
      expect(note?.text).toContain('ninguno de los dos está comprobado')
      expect(texts(r)).toContain('1 fórmula sin comprobar')
      expect(texts(r)).not.toMatch(CERTIFIES)
      expect(r.items.filter((i) => !i.ok)).toEqual([])
    }
  })
  it.each(NOT_RECALCULATED)('%s: si coincide, tampoco hay ✔', async (formula) => {
    const r = await review(formula, 800, 800, mark)
    expect(texts(r)).toContain('1 fórmula sin comprobar')
    expect(texts(r)).not.toMatch(/difieren|declarados/)
    expect(texts(r)).not.toMatch(CERTIFIES)
  })
  it('un texto guardado donde se declaró un número también se avisa', async () => {
    const r = await review('IF(B2>50,B2,0)', 100, 'alto', mark)
    expect(texts(r)).toContain('(declaraste 100, el archivo guarda «alto»)')
  })
})

describe.each([
  ['con la marca de GridCraft', true],
  ['sin marca', false]
])('valor recalculado aquí, %s', (_name, mark) => {
  it.each(['SUM(B2:B3)', 'B2+B3', 'B3-B2*-1'])('%s: ✔ si coincide, ✘ con el valor real si no, aviso si es poco', async (formula) => {
    const good = await review(formula, 865, 865, mark)
    expect(good.items.find((i) => /valores declarados/i.test(i.text))).toMatchObject({ ok: true })
    expect(texts(good)).toContain('1 de 1 fórmula(s) recalculadas')
    const bad = await review(formula, 800, 865, mark)
    expect(bad.items.filter((i) => !i.ok).map((i) => i.text)).toEqual([
      expect.stringMatching(/declaraste 800, la fórmula da 865\).*usa ESE/)
    ])
    const close = await review(formula, 862, 865, mark)
    expect(close.ok).toBe(true)
    expect(close.items.some((i) => i.note && /menor al 1 %/.test(i.text))).toBe(true)
  })
  it.each([800, 'alto'])('el archivo guarda otra cosa (%s): ✘, aunque el modelo la haya declarado', async (saved) => {
    const r = await review('SUM(B2:B3)', 800, saved, mark)
    expect(r.items.filter((i) => !i.ok).map((i) => i.text)).toEqual([expect.stringContaining('la fórmula da 865')])
    expect(texts(r)).not.toMatch(/coincide/)
  })
  it('una diferencia mínima con lo guardado ni se certifica ni es un fallo', async () => {
    const r = await review('SUM(B2:B3)', 865, 865.0001, mark)
    expect(r.ok).toBe(true)
    expect(texts(r)).toContain('Diferencia mínima')
    expect(texts(r)).not.toMatch(/recalculadas con las celdas/)
  })
})

it('el resumen que recibe el modelo no le manda usar un valor sin comprobar', async () => {
  const spec = book('ROUND(SUM(B2:B3),0)', 865)
  const summary = await reviewSummary('xlsx', await storing(spec, 800, true), undefined, spec)
  expect(summary).toContain('ℹ Lo declarado y lo guardado difieren')
  expect(summary).toContain('RESULTADO: OK (solo estructura)')
  expect(summary).not.toMatch(CERTIFIES)
})
