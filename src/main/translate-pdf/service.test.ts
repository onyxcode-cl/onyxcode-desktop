import { mkdtempSync, existsSync, readFileSync, writeFileSync, rmSync, readdirSync, utimesSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getAppPath: () => tmpdir(), isPackaged: false },
  dialog: { showSaveDialog: vi.fn() },
  shell: { openPath: vi.fn(async () => '') }
}))
vi.mock('../tasks/python-runtime', () => ({ bundledPythonEnv: () => ({ LAZUNOX_PYTHON: '/fake/python3' }) }))
vi.mock('../extras/chat-docs', () => ({ chatDocsRoot: () => join(tmpdir(), 'lzx-chat-docs-unused') }))

import { dialog, shell } from 'electron'
import { PdfTranslateService, type RunResult, type ServiceDeps } from './service'
import { assertNativeViewable } from '../files/chat-files'

const PDF_B64 = Buffer.from('%PDF-1.7\n%fake\n').toString('base64')
const ok = (extra: Partial<RunResult> = {}): RunResult => ({ code: 0, stdout: '', stderr: '', timedOut: false, ...extra })

let root: string
let script: string
let now = 1_000_000

function deps(run: ServiceDeps['run']): ServiceDeps {
  return {
    jobsDir: () => join(root, 'jobs'),
    chatDocsDir: () => join(root, 'chat-docs'),
    python: () => '/fake/python3',
    script: () => script,
    run,
    now: () => now,
    renderHtml: async () => Buffer.from('%PDF-1.7\n%limpio ' + 'x'.repeat(200))
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lzx-tpdf-'))
  script = join(root, 'translate_pdf.py')
  writeFileSync(script, '# fake')
  now = 1_000_000
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const segJson = (n: number) =>
  JSON.stringify({
    paginas: 3,
    segmentos: Array.from({ length: n }, (_, i) => ({ id: `p${i < 2 ? 1 : 3}-${i}`, pagina: i < 2 ? 1 : 3, texto: `texto ${i}` }))
  })

describe('extract (Word)', () => {
  const DOCX_B64 = Buffer.from('PK\u0003\u0004fake').toString('base64')
  it('un .docx usa su propia herramienta y archivos .docx; ids d<parte>-<n>', async () => {
    const run = vi.fn(async (_py: string, args: string[], cwd: string) => {
      expect(args.slice(1)).toEqual(['extraer', 'input.docx', '-o', 'segmentos.json'])
      writeFileSync(join(cwd, 'segmentos.json'), JSON.stringify({ paginas: 1, segmentos: [{ id: 'd1-0', pagina: 1, texto: 'Hola' }] }))
      return ok()
    })
    const r = await new PdfTranslateService(deps(run)).extract({ name: 'a.docx', base64: DOCX_B64, kind: 'docx' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.segments.map((s) => s.id)).toEqual(['d1-0'])
    expect(existsSync(join(root, 'jobs', r.jobId, 'input.docx'))).toBe(true)
  })
  it('un PDF presentado como Word (y al revés) se rechaza sin llamar a Python', async () => {
    const run = vi.fn()
    const s = new PdfTranslateService(deps(run))
    expect(await s.extract({ name: 'a.docx', base64: PDF_B64, kind: 'docx' })).toEqual({ ok: false, reason: 'unreadable' })
    expect(await s.extract({ name: 'a.pdf', base64: DOCX_B64 })).toEqual({ ok: false, reason: 'unreadable' })
    expect(run).not.toHaveBeenCalled()
  })
})

describe('Excel', () => {
  const XLSX_B64 = Buffer.from('PK\u0003\u0004fake').toString('base64')
  // Forma REAL de `translate_xlsx.py extraer` (comprobada con un libro de prueba): sin `pagina` ni `paginas`, ids s<n> / i|c|g<parte>-<n>.
  const xlsxSegs = {
    segmentos: [
      { id: 'g1-0', texto: 'Ventas por producto', parte: 'texto de gráfico' },
      { id: 'c1-0', texto: 'Fruta fresca', parte: 'comentario' },
      { id: 's3', texto: 'Producto', celdas: ['Ventas!A1'] },
      { id: 'i1-7', texto: 'Informe', parte: 'texto en línea' },
      { id: '../x', texto: 'ajeno' }
    ],
    nombres_de_hoja_no_traducidos: ['Ventas'],
    omitidos: {}
  }
  const run2 =
    (applyCode = 0, extractCode = 0, stderr = ''): ServiceDeps['run'] =>
    async (_p, args, cwd) => {
      if (args[1] === 'extraer') {
        writeFileSync(join(cwd, 'segmentos.json'), JSON.stringify(xlsxSegs))
        return ok({ code: extractCode, stderr })
      }
      writeFileSync(join(cwd, 'salida.xlsx'), 'PK-out')
      writeFileSync(
        join(cwd, 'informe.json'),
        JSON.stringify({
          traducidos: 4,
          sin_traduccion: [],
          iguales: 0,
          formato_simplificado: ['s3'],
          posible_recorte: ['Ventas!B1', 'Ventas!C1']
        })
      )
      return ok({ code: applyCode })
    }

  it('extrae con translate_xlsx.py, normaliza los segmentos (pagina 1) y descarta ids ajenos', async () => {
    const run = vi.fn(run2())
    const r = await new PdfTranslateService(deps(run)).extract({ name: 'v.xlsx', base64: XLSX_B64, kind: 'xlsx' })
    expect(run.mock.calls[0][1].slice(1)).toEqual(['extraer', 'input.xlsx', '-o', 'segmentos.json'])
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.pages).toBe(1)
    expect(r.pagesWithoutText).toEqual([])
    expect(r.segments).toEqual([
      { id: 'g1-0', pagina: 1, texto: 'Ventas por producto' },
      { id: 'c1-0', pagina: 1, texto: 'Fruta fresca' },
      { id: 's3', pagina: 1, texto: 'Producto' },
      { id: 'i1-7', pagina: 1, texto: 'Informe' }
    ])
    expect(r.pageClasses).toBeUndefined()
    expect(existsSync(join(root, 'jobs', r.jobId, 'input.xlsx'))).toBe(true)
  })
  it('un PDF presentado como Excel se rechaza sin llamar a Python', async () => {
    const run = vi.fn()
    expect(await new PdfTranslateService(deps(run)).extract({ name: 'a.xlsx', base64: PDF_B64, kind: 'xlsx' })).toEqual({
      ok: false,
      reason: 'unreadable'
    })
    expect(run).not.toHaveBeenCalled()
  })
  it('libro sin texto (código 2) → noText; cifrado → encrypted', async () => {
    const s = new PdfTranslateService(deps(async () => ok({ code: 2 })))
    expect(await s.extract({ name: 'a.xlsx', base64: XLSX_B64, kind: 'xlsx' })).toEqual({ ok: false, reason: 'noText' })
    const e = new PdfTranslateService(deps(async () => ok({ code: 1, stderr: 'ERROR: el libro está cifrado con contraseña' })))
    expect(await e.extract({ name: 'a.xlsx', base64: XLSX_B64, kind: 'xlsx' })).toEqual({ ok: false, reason: 'encrypted' })
  })
  it('aplica con la herramienta xlsx, nombra «x (en).xlsx» e informa formato y recortes', async () => {
    const run = vi.fn(run2())
    const svc = new PdfTranslateService(deps(run))
    const ex = await svc.extract({ name: 'Ventas.xlsx', base64: XLSX_B64, kind: 'xlsx' })
    if (!ex.ok) throw new Error('extract falló')
    const r = await svc.apply({ jobId: ex.jobId, target: 'en', translations: { s3: 'Product', 'i1-7': 'Report', 'g1-0': 'Sales' } })
    expect(run.mock.calls.at(-1)![1].slice(1)).toEqual([
      'aplicar',
      'input.xlsx',
      '-t',
      'traduccion.json',
      '-o',
      'salida.xlsx',
      '--informe',
      'informe.json'
    ])
    expect(r).toEqual({
      ok: true,
      outName: 'Ventas (en).xlsx',
      report: { translated: 4, untranslated: 0, shrunk: 0, overflow: [], linksDropped: 0, formatLost: 1, cutOff: 2 }
    })
    expect(existsSync(join(root, 'jobs', ex.jobId, 'Ventas (en).xlsx'))).toBe(true)
    // Excel no tiene imagen de página ni versión limpia
    expect(await svc.pageImage(ex.jobId, 1)).toEqual({ ok: false })
    expect(await svc.clean({ jobId: ex.jobId, html: '<p>x</p>' })).toEqual({ ok: false, reason: 'failed' })
  })
  it('un texto que Python no pudo aplicar exige entrega explícita y conserva el archivo', async () => {
    const run = vi.fn(async (py: string, args: string[], cwd: string) => {
      const r = await run2()(py, args, cwd)
      if (args[1] === 'aplicar') writeFileSync(join(cwd, 'informe.json'), JSON.stringify({ traducidos: 3, sin_traduccion: ['s3'] }))
      return r
    })
    const svc = new PdfTranslateService(deps(run))
    const ex = await svc.extract({ name: 'Ventas.xlsx', base64: XLSX_B64, kind: 'xlsx' })
    if (!ex.ok) throw new Error('extract falló')
    const req = { jobId: ex.jobId, target: 'en' as const, translations: { s3: 'Product' } }
    expect(await svc.apply(req)).toMatchObject({ ok: false, canDeliver: true, level: 'aviso' })
    expect(await svc.open(ex.jobId)).toEqual({ opened: false })
    const calls = run.mock.calls.length
    expect(await svc.apply({ ...req, deliver: true })).toMatchObject({ ok: true, report: { untranslated: 1 } })
    expect(run).toHaveBeenCalledTimes(calls)
  })
  it('si la estructura cambia (código 1) no hay archivo y se informa el fallo', async () => {
    const svc = new PdfTranslateService(deps(run2(1)))
    const ex = await svc.extract({ name: 'v.xlsx', base64: XLSX_B64, kind: 'xlsx' })
    if (!ex.ok) throw new Error('extract falló')
    const r = await svc.apply({ jobId: ex.jobId, target: 'en', translations: { s3: 'x' } })
    expect(r).toMatchObject({ ok: false, reason: 'failed', level: 'grave', canDeliver: false })
    // el trabajo NO se borra (se puede reintentar) pero la salida mala sí
    expect(existsSync(join(root, 'jobs', ex.jobId, 'input.xlsx'))).toBe(true)
    expect(existsSync(join(root, 'jobs', ex.jobId, 'salida.xlsx'))).toBe(false)
  })
  it('un fallo que no es grave (código 4) deja el archivo y se puede «entregar igual» sin volver a escribir', async () => {
    const run = vi.fn(async (...a: Parameters<ServiceDeps['run']>) => {
      const [, args, cwd] = a
      if (args[1] === 'extraer') {
        writeFileSync(join(cwd, 'segmentos.json'), JSON.stringify(xlsxSegs))
        return ok({})
      }
      writeFileSync(join(cwd, 'salida.xlsx'), 'PK-out')
      writeFileSync(
        join(cwd, 'informe.json'),
        JSON.stringify({
          traducidos: 4,
          sin_traduccion: [],
          avisos: ['se descartaron 1 partes que el documento no usaba ([trash]/0000.dat)'],
          error: { nivel: 'aviso', motivos: ['no se pudo revisar la estructura del resultado (x)'] }
        })
      )
      return ok({ code: 4 })
    })
    const svc = new PdfTranslateService(deps(run))
    const ex = await svc.extract({ name: 'v.xlsx', base64: XLSX_B64, kind: 'xlsx' })
    if (!ex.ok) throw new Error('extract falló')
    const r1 = await svc.apply({ jobId: ex.jobId, target: 'en', translations: { s3: 'x' } })
    expect(r1).toMatchObject({ ok: false, level: 'aviso', canDeliver: true })
    const llamadas = run.mock.calls.length
    const r2 = await svc.apply({ jobId: ex.jobId, target: 'en', translations: { s3: 'x' }, deliver: true })
    expect(r2).toMatchObject({ ok: true, outName: 'v (en).xlsx' })
    if (r2.ok) expect(r2.report.warnings).toHaveLength(1)
    expect(run.mock.calls.length).toBe(llamadas) // entregar igual no vuelve a correr el script
    expect(await svc.open(ex.jobId)).toEqual({ opened: true })
  })
  it('si el script falla por algo inesperado, se reintenta UNA vez con la copia limpia (--modo limpio) sin volver al modelo', async () => {
    const calls: string[][] = []
    const run: ServiceDeps['run'] = async (_p, args, cwd) => {
      calls.push(args)
      if (args[1] === 'extraer') {
        writeFileSync(join(cwd, 'segmentos.json'), JSON.stringify(xlsxSegs))
        return ok({})
      }
      if (!args.includes('--modo')) return ok({ code: 1, stderr: 'ERROR: no se pudo procesar el Excel (KeyError: x)' })
      writeFileSync(join(cwd, 'salida.xlsx'), 'PK-out')
      writeFileSync(join(cwd, 'informe.json'), JSON.stringify({ traducidos: 1, sin_traduccion: [] }))
      return ok({})
    }
    const svc = new PdfTranslateService(deps(run))
    const ex = await svc.extract({ name: 'v.xlsx', base64: XLSX_B64, kind: 'xlsx' })
    if (!ex.ok) throw new Error('extract falló')
    expect(await svc.apply({ jobId: ex.jobId, target: 'en', translations: { s3: 'x' } })).toMatchObject({ ok: true })
    expect(calls.filter((a) => a[1] === 'aplicar').map((a) => a.includes('limpio'))).toEqual([false, true])
  })
  it('«entregar igual» no sirve tras un fallo grave', async () => {
    const svc = new PdfTranslateService(deps(run2(1)))
    const ex = await svc.extract({ name: 'v.xlsx', base64: XLSX_B64, kind: 'xlsx' })
    if (!ex.ok) throw new Error('extract falló')
    await svc.apply({ jobId: ex.jobId, target: 'en', translations: { s3: 'x' } })
    expect(await svc.apply({ jobId: ex.jobId, target: 'en', translations: { s3: 'x' }, deliver: true })).toEqual({
      ok: false,
      reason: 'failed'
    })
  })
  it('guardar usa el filtro «Excel»', async () => {
    const svc = new PdfTranslateService(deps(run2()))
    const ex = await svc.extract({ name: 'v.xlsx', base64: XLSX_B64, kind: 'xlsx' })
    if (!ex.ok) throw new Error('extract falló')
    await svc.apply({ jobId: ex.jobId, target: 'en', translations: { s3: 'x' } })
    vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({ canceled: true, filePath: '' })
    await svc.save(ex.jobId, null)
    expect(vi.mocked(dialog.showSaveDialog).mock.calls.at(-1)![0]).toMatchObject({ filters: [{ name: 'Excel', extensions: ['xlsx'] }] })
  })
})

describe('extract', () => {
  it('guarda el PDF en una carpeta propia y devuelve los textos y las páginas sin texto', async () => {
    const run = vi.fn(async (_py: string, args: string[], cwd: string) => {
      expect(args.slice(1)).toEqual(['extraer', 'input.pdf', '-o', 'segmentos.json'])
      writeFileSync(join(cwd, 'segmentos.json'), segJson(3))
      return ok()
    })
    const r = await new PdfTranslateService(deps(run)).extract({ name: 'a.pdf', base64: PDF_B64 })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.jobId).toMatch(/^[a-f0-9]{16}$/)
    expect(r.pages).toBe(3)
    expect(r.segments).toHaveLength(3)
    expect(r.pagesWithoutText).toEqual([2])
    expect(existsSync(join(root, 'jobs', r.jobId, 'input.pdf'))).toBe(true)
  })

  it('rechaza lo que no es un PDF, sin llamar a Python', async () => {
    const run = vi.fn()
    const r = await new PdfTranslateService(deps(run)).extract({ name: 'a.pdf', base64: Buffer.from('hola mundo').toString('base64') })
    expect(r).toEqual({ ok: false, reason: 'unreadable' })
    expect(run).not.toHaveBeenCalled()
  })

  it('sin Python incluido avisa y no crea carpetas', async () => {
    const d = { ...deps(vi.fn()), python: () => null }
    expect(await new PdfTranslateService(d).extract({ name: 'a.pdf', base64: PDF_B64 })).toEqual({ ok: false, reason: 'noPython' })
    expect(existsSync(join(root, 'jobs'))).toBe(false)
  })

  it.each([
    [{ code: 2, stderr: 'AVISO: ESCANEADO' }, 'scanned'],
    [{ code: 1, stderr: 'ERROR: el PDF tiene contraseña' }, 'encrypted'],
    [{ code: 1, stderr: 'ERROR: no se pudo abrir x' }, 'unreadable'],
    [{ code: 1, stderr: 'algo raro' }, 'failed'],
    [{ code: 1, timedOut: true }, 'timeout']
  ] as [Partial<RunResult>, string][])('fallos de Python %j → %s y se borra el trabajo', async (res, reason) => {
    const r = await new PdfTranslateService(deps(vi.fn(async () => ok(res)))).extract({ name: 'a.pdf', base64: PDF_B64 })
    expect(r).toEqual({ ok: false, reason })
    expect(readdirSync(join(root, 'jobs'))).toEqual([])
  })

  it('un PDF con demasiados textos se rechaza', async () => {
    const run = async (_p: string, _a: string[], cwd: string): Promise<RunResult> => {
      writeFileSync(
        join(cwd, 'segmentos.json'),
        JSON.stringify({ paginas: 1, segmentos: [{ id: 'p1-0', pagina: 1, texto: 'x'.repeat(450_000) }] })
      )
      return ok()
    }
    expect(await new PdfTranslateService(deps(run)).extract({ name: 'a.pdf', base64: PDF_B64 })).toEqual({ ok: false, reason: 'tooLong' })
  })

  it('descarta segmentos con ids raros', async () => {
    const run = async (_p: string, _a: string[], cwd: string): Promise<RunResult> => {
      writeFileSync(
        join(cwd, 'segmentos.json'),
        JSON.stringify({
          paginas: 1,
          segmentos: [
            { id: '../../x', pagina: 1, texto: 'a' },
            { id: 'p1-0', pagina: 1, texto: 'b' }
          ]
        })
      )
      return ok()
    }
    const r = await new PdfTranslateService(deps(run)).extract({ name: 'a.pdf', base64: PDF_B64 })
    expect(r.ok && r.segments.map((s) => s.id)).toEqual(['p1-0'])
  })
})

describe('apply / open / save / discard', () => {
  async function extracted(svc: PdfTranslateService): Promise<string> {
    const r = await svc.extract({ name: 'Informe.pdf', base64: PDF_B64 })
    if (!r.ok) throw new Error('extract falló')
    return r.jobId
  }
  const runBoth =
    (applyCode = 0): ServiceDeps['run'] =>
    async (_p, args, cwd) => {
      if (args[1] === 'extraer') writeFileSync(join(cwd, 'segmentos.json'), segJson(2))
      else {
        writeFileSync(join(cwd, 'salida.pdf'), '%PDF-out')
        writeFileSync(
          join(cwd, 'informe.json'),
          JSON.stringify({
            traducidos: 2,
            sin_traduccion: [],
            letra_reducida: [{}, {}, {}],
            no_cabe: ['p1-1', '../x'],
            enlaces_quitados: [1]
          })
        )
      }
      return ok({ code: args[1] === 'aplicar' ? applyCode : 0 })
    }

  it('escribe las traducciones válidas y devuelve el informe (código 3 = algo no cabe, pero hay PDF)', async () => {
    const svc = new PdfTranslateService(deps(runBoth(3)))
    const jobId = await extracted(svc)
    const r = await svc.apply({ jobId, target: 'en', translations: { 'p1-0': 'one', 'p1-1': 'two', '../../etc': 'x', 'p1-9': '   ' } })
    expect(r).toEqual({
      ok: true,
      outName: 'Informe (en).pdf',
      viewPath: join(root, 'chat-docs', `translate-${jobId}`, 'Informe (en).pdf'),
      report: { translated: 2, untranslated: 0, shrunk: 3, overflow: ['p1-1'], linksDropped: 1, formatLost: 0 }
    })
    const sent = JSON.parse(readFileSync(join(root, 'jobs', jobId, 'traduccion.json'), 'utf8'))
    expect(sent).toEqual({ 'p1-0': 'one', 'p1-1': 'two' })
    expect(existsSync(join(root, 'jobs', jobId, 'Informe (en).pdf'))).toBe(true)
    if (!r.ok || !r.viewPath) throw new Error('Falta la copia para el visor')
    expect(readFileSync(r.viewPath)).toEqual(readFileSync(join(root, 'jobs', jobId, r.outName)))
    expect(assertNativeViewable([join(root, 'chat-docs')], r.viewPath)).toBe(realpathSync.native(r.viewPath))
    expect(() => assertNativeViewable([join(root, 'chat-docs')], join(root, 'jobs', jobId, r.outName))).toThrow()
  })

  it('si falla la copia de vista previa, el PDF sigue disponible para abrir y guardar', async () => {
    const d = deps(runBoth())
    const blocked = join(root, 'no-es-carpeta')
    writeFileSync(blocked, 'x')
    d.chatDocsDir = () => blocked
    const svc = new PdfTranslateService(d)
    const jobId = await extracted(svc)
    const r = await svc.apply({ jobId, target: 'en', translations: { 'p1-0': 'one' } })
    expect(r.ok).toBe(true)
    expect(r).not.toHaveProperty('viewPath')
    expect(await svc.open(jobId)).toEqual({ opened: true })
    const dest = join(root, 'guardado.pdf')
    vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({ canceled: false, filePath: dest })
    expect(await svc.save(jobId, null)).toEqual({ saved: true })
    expect(readFileSync(dest, 'utf8')).toBe('%PDF-out')
  })

  it('un jobId inventado o con ruta no hace nada', async () => {
    const svc = new PdfTranslateService(deps(runBoth()))
    expect(await svc.apply({ jobId: '../../../etc', target: 'en', translations: { 'p1-0': 'x' } })).toEqual({ ok: false, reason: 'failed' })
    expect(await svc.apply({ jobId: '0123456789abcdef', target: 'en', translations: { 'p1-0': 'x' } })).toEqual({
      ok: false,
      reason: 'failed'
    })
    expect(await svc.open('../../etc')).toEqual({ opened: false })
  })

  it('sin traducciones válidas no ejecuta Python', async () => {
    const run = vi.fn(runBoth())
    const svc = new PdfTranslateService(deps(run))
    const jobId = await extracted(svc)
    run.mockClear()
    expect(await svc.apply({ jobId, target: 'en', translations: { zz: 'x' } })).toEqual({ ok: false, reason: 'failed' })
    expect(run).not.toHaveBeenCalled()
  })

  it('open abre el PDF traducido con el visor del sistema; save copia donde elija la persona', async () => {
    const svc = new PdfTranslateService(deps(runBoth()))
    const jobId = await extracted(svc)
    expect(await svc.open(jobId)).toEqual({ opened: false }) // todavía no hay traducción
    await svc.apply({ jobId, target: 'fr', translations: { 'p1-0': 'un' } })
    expect(await svc.open(jobId)).toEqual({ opened: true })
    expect(vi.mocked(shell.openPath)).toHaveBeenCalledWith(join(root, 'jobs', jobId, 'Informe (fr).pdf'))
    const dest = join(root, 'elegido.pdf')
    vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({ canceled: false, filePath: dest })
    expect(await svc.save(jobId, null)).toEqual({ saved: true })
    expect(readFileSync(dest, 'utf8')).toBe('%PDF-out')
    vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({ canceled: true, filePath: '' })
    expect(await svc.save(jobId, null)).toEqual({ saved: false })
  })

  it('discard borra el trabajo y cleanup borra los de más de 24 h', async () => {
    const svc = new PdfTranslateService(deps(runBoth()))
    const a = await extracted(svc)
    const b = await extracted(svc)
    await svc.apply({ jobId: a, target: 'en', translations: { 'p1-0': 'one' } })
    await svc.apply({ jobId: b, target: 'en', translations: { 'p1-0': 'one' } })
    expect(readdirSync(join(root, 'chat-docs'))).toHaveLength(2)
    await svc.discard(a)
    expect(existsSync(join(root, 'chat-docs', `translate-${a}`))).toBe(false)
    expect(existsSync(join(root, 'chat-docs', `translate-${b}`))).toBe(true)
    expect(existsSync(join(root, 'jobs', a))).toBe(false)
    expect(existsSync(join(root, 'jobs', b))).toBe(true)
    now += 25 * 60 * 60 * 1000
    await svc.cleanup()
    expect(readdirSync(join(root, 'jobs'))).toEqual([])
    expect(readdirSync(join(root, 'chat-docs'))).toEqual([])
  })

  it('cleanup borra también carpetas ajenas al formato', async () => {
    const svc = new PdfTranslateService(deps(runBoth()))
    await extracted(svc)
    const ajena = join(root, 'jobs', 'cualquier-cosa')
    writeFileSync(join(root, 'jobs', 'suelto.txt'), 'x')
    utimesSync(join(root, 'jobs', 'suelto.txt'), new Date(), new Date())
    await svc.cleanup()
    expect(existsSync(ajena)).toBe(false)
    expect(existsSync(join(root, 'jobs', 'suelto.txt'))).toBe(false)
  })
})

describe('clases de página y imagen de página (hojas escaneadas)', () => {
  it('extract devuelve la clase de cada página y descarta valores raros', async () => {
    const run = vi.fn(async (_py: string, _args: string[], cwd: string) => {
      writeFileSync(
        join(cwd, 'segmentos.json'),
        JSON.stringify({
          paginas: 3,
          clases: { '1': 'escaneada_ocr', '2': 'digital', '3': 'inventada', '9': 'digital' },
          segmentos: [{ id: 'p1-0', pagina: 1, texto: 'Hola' }]
        })
      )
      return ok()
    })
    const r = await new PdfTranslateService(deps(run)).extract({ name: 'a.pdf', base64: PDF_B64 })
    expect(r.ok && r.pageClasses).toEqual({ 1: 'escaneada_ocr', 2: 'digital' })
  })

  it('pageImage pide la página a Python, devuelve el PNG en base64 y repite sin chocar con el archivo anterior', async () => {
    const png = Buffer.from('\x89PNG\r\n\x1a\nfake')
    const run = vi.fn(async (_py: string, args: string[], cwd: string) => {
      if (args[1] === 'imagen') {
        expect(args.slice(1)).toEqual(['imagen', 'input.pdf', '--pagina', '2', '-o', 'pagina-2.png'])
        writeFileSync(join(cwd, 'pagina-2.png'), png)
        return ok()
      }
      writeFileSync(join(cwd, 'segmentos.json'), segJson(2))
      return ok()
    })
    const svc = new PdfTranslateService(deps(run))
    const ex = await svc.extract({ name: 'a.pdf', base64: PDF_B64 })
    if (!ex.ok) throw new Error('extract')
    const a = await svc.pageImage(ex.jobId, 2)
    expect(a).toEqual({ ok: true, mime: 'image/png', base64: png.toString('base64') })
    expect(await svc.pageImage(ex.jobId, 2)).toMatchObject({ ok: true })
  })

  it('pageImage rechaza un id ajeno, una página inválida, un Word o un fallo de Python', async () => {
    const run = vi.fn(async (_py: string, args: string[], cwd: string) => {
      if (args[1] === 'imagen') return ok({ code: 1 })
      writeFileSync(join(cwd, 'segmentos.json'), segJson(2))
      return ok()
    })
    const svc = new PdfTranslateService(deps(run))
    expect(await svc.pageImage('../../etc/passwd', 1)).toEqual({ ok: false })
    const ex = await svc.extract({ name: 'a.pdf', base64: PDF_B64 })
    if (!ex.ok) throw new Error('extract')
    expect(await svc.pageImage(ex.jobId, 0)).toEqual({ ok: false })
    expect(await svc.pageImage(ex.jobId, 1.5)).toEqual({ ok: false })
    expect(await svc.pageImage(ex.jobId, 1)).toEqual({ ok: false })
  })
})

describe('versión limpia (PDF nuevo desde HTML)', () => {
  async function jobWithOutput(renderHtml?: ServiceDeps['renderHtml']): Promise<{ svc: PdfTranslateService; jobId: string }> {
    const run = vi.fn(async (_py: string, args: string[], cwd: string) => {
      if (args[1] === 'extraer') writeFileSync(join(cwd, 'segmentos.json'), segJson(2))
      if (args[1] === 'aplicar') {
        writeFileSync(join(cwd, 'salida.pdf'), '%PDF-1.7 salida')
        writeFileSync(join(cwd, 'informe.json'), JSON.stringify({ traducidos: 2 }))
      }
      return ok()
    })
    const svc = new PdfTranslateService({ ...deps(run), ...(renderHtml ? { renderHtml } : {}) })
    const ex = await svc.extract({ name: 'poliza.pdf', base64: PDF_B64 })
    if (!ex.ok) throw new Error('extract')
    const ap = await svc.apply({ jobId: ex.jobId, translations: { 'p1-0': 'hola', 'p1-1': 'chao' }, target: 'es' })
    if (!ap.ok) throw new Error('apply')
    return { svc, jobId: ex.jobId }
  }

  it('imprime el HTML, lo guarda como «… (es, limpio).pdf» y se abre/guarda por separado del fiel', async () => {
    const { svc, jobId } = await jobWithOutput()
    const r = await svc.clean({ jobId, html: '<p>x</p>' })
    expect(r).toEqual({ ok: true, outName: 'poliza (es, limpio).pdf' })
    expect(existsSync(join(root, 'jobs', jobId, 'poliza (es, limpio).pdf'))).toBe(true)
    expect((await svc.open(jobId, true)).opened).toBe(true)
    expect(vi.mocked(shell.openPath).mock.calls.at(-1)?.[0]).toContain('limpio')
    await svc.open(jobId)
    expect(vi.mocked(shell.openPath).mock.calls.at(-1)?.[0]).not.toContain('limpio')
  })

  it('rechaza un id ajeno, HTML vacío o enorme, un Word, y un motor que no devuelve un PDF', async () => {
    const { svc, jobId } = await jobWithOutput(async () => Buffer.from('no soy un pdf '.repeat(20)))
    expect(await svc.clean({ jobId: '../x', html: '<p>x</p>' })).toEqual({ ok: false, reason: 'failed' })
    expect(await svc.clean({ jobId, html: '   ' })).toEqual({ ok: false, reason: 'tooLong' })
    expect(await svc.clean({ jobId, html: 'x'.repeat(4 * 1024 * 1024 + 1) })).toEqual({ ok: false, reason: 'tooLong' })
    expect(await svc.clean({ jobId, html: '<p>x</p>' })).toEqual({ ok: false, reason: 'failed' })
    expect((await svc.open(jobId, true)).opened).toBe(false)
  })
})
