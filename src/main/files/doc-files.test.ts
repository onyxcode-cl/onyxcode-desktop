import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { enlaceDeArchivo, posixOnly, winOnly } from '../../test/platform'
import { otherSpelling } from '../../test/spelling'

vi.mock('@shared/i18n', () => ({ t: (k: string) => k }))
import { docFilesInfo, resolveDocFile } from './doc-files'

function setup(): { root: string; outside: string } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'docfiles-')))
  onTestFinished(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, 'proyecto con ñ')
  const outside = join(base, 'fuera')
  mkdirSync(root)
  mkdirSync(outside)
  return { root, outside }
}

describe('resolveDocFile', () => {
  it('acepta un documento dentro del proyecto (espacios y acentos) con su peso real', () => {
    const { root } = setup()
    const f = join(root, 'Informe de ventas ñandú.xlsx')
    writeFileSync(f, 'x'.repeat(123))
    const info = resolveDocFile(root, f)
    expect(info.bytes).toBe(123)
    expect(info.name).toBe('Informe de ventas ñandú.xlsx')
  })
  it('rechaza rutas relativas, inexistentes y fuera de la carpeta', () => {
    const { root, outside } = setup()
    writeFileSync(join(outside, 'a.pdf'), 'x')
    expect(() => resolveDocFile(root, 'a.pdf')).toThrow()
    expect(() => resolveDocFile(root, join(root, 'nada.pdf'))).toThrow()
    expect(() => resolveDocFile(root, join(outside, 'a.pdf'))).toThrow(/fuera/)
  })
  it('rechaza extensiones que no son documento', () => {
    const { root } = setup()
    for (const n of ['run.sh', 'a.app', 'a.txt', 'a.command']) {
      writeFileSync(join(root, n), 'x')
      expect(() => resolveDocFile(root, join(root, n))).toThrow()
    }
  })
  // Windows no tiene bit de ejecución (`assertSafeToOpen` solo lo mira en POSIX): no hay equivalente que probar allí.
  it.skipIf(!posixOnly)('rechaza archivos con bit de ejecución', () => {
    const { root } = setup()
    const exec = join(root, 'x.pdf')
    writeFileSync(exec, 'x')
    chmodSync(exec, 0o755)
    expect(() => resolveDocFile(root, exec)).toThrow()
  })
  it('rechaza un documento leído mediante una carpeta enlazada fuera del proyecto', () => {
    const { root, outside } = setup()
    writeFileSync(join(outside, 'secreto.pdf'), 'x')
    symlinkSync(outside, join(root, 'alias'), 'junction')
    const alias = join(root, 'alias', 'secreto.pdf')
    expect(realpathSync(alias)).toBe(realpathSync(join(outside, 'secreto.pdf')))
    expect(() => resolveDocFile(root, alias)).toThrow(/fuera/)
  })
  it('rechaza un enlace simbólico que escapa del proyecto o apunta a otro tipo', ({ skip }) => {
    const { root, outside } = setup()
    writeFileSync(join(outside, 'secreto.pdf'), 'x')
    enlaceDeArchivo(() => symlinkSync(join(outside, 'secreto.pdf'), join(root, 'enlace.pdf'), 'file'), skip)
    expect(() => resolveDocFile(root, join(root, 'enlace.pdf'))).toThrow(/fuera/)
    writeFileSync(join(root, 'real.sh'), 'x')
    enlaceDeArchivo(() => symlinkSync(join(root, 'real.sh'), join(root, 'disfraz.pdf'), 'file'), skip)
    expect(() => resolveDocFile(root, join(root, 'disfraz.pdf'))).toThrow()
  })
})

describe('docFilesInfo', () => {
  it('omite inválidos y duplicados', () => {
    const { root, outside } = setup()
    const a = join(root, 'a.docx')
    writeFileSync(a, 'x')
    writeFileSync(join(outside, 'b.pdf'), 'x')
    const r = docFilesInfo(root, [a, a, join(outside, 'b.pdf'), join(root, 'c.pdf')])
    expect(r.map((i) => i.path)).toEqual([a])
  })
})

describe('nombre corto 8.3 del propio archivo (simulado)', () => {
  const native = realpathSync.native

  /** `short` es otra forma de escribir `long`: un enlace duro que la resolución nativa devuelve con el nombre largo. */
  function alias(root: string, name: string, short: string): { long: string; short: string } {
    const paths = { long: join(root, name), short: join(root, short) }
    writeFileSync(paths.long, 'PK')
    if (!existsSync(paths.short)) linkSync(paths.long, paths.short)
    // La resolución nativa expande también los alias de las carpetas padre, incluido el de %TEMP%.
    const long = native(paths.long)
    vi.spyOn(realpathSync, 'native').mockImplementation(((p: string) => (p === paths.short ? long : native(p))) as typeof native)
    return { long, short: paths.short }
  }
  afterEach(() => vi.restoreAllMocks())

  it('resuelve el alias del documento aunque el directorio padre también tenga otro nombre', () => {
    const { root } = setup()
    const real = realpathSync.native(root)
    const folder = otherSpelling(root)
    if (winOnly) expect(folder).not.toBeNull()
    const name = 'Informe anual.docx'
    const expected = join(real, name)
    const { short } = alias(folder ?? root, name, 'INFORM~7.DOC')
    expect(resolveDocFile(root, short).path).toBe(expected)
    expect(docFilesInfo(root, [short, expected])).toEqual([{ path: expected, name, bytes: 2 }])
  })

  it.each([
    ['Informe anual.docx', 'INFORM~7.DOC'],
    ['Informe anual.xlsx', 'INFORM~7.XLS'],
    ['Informe anual.xlsm', 'INFORM~8.XLS'],
    ['Informe anual.pptx', 'INFORM~7.PPT']
  ])('%s llega como %s y se ofrece con su ruta y nombre reales', (name, shortName) => {
    const { root } = setup()
    const { long, short } = alias(root, name, shortName)
    expect(docFilesInfo(root, [short])).toEqual([{ path: long, name, bytes: 2 }])
    expect(docFilesInfo(root, [short, long])).toHaveLength(1)
    expect(resolveDocFile(root, short).path).toBe(long)
  })
  it('un PDF nombrado corto y largo da una sola tarjeta, con el nombre real', () => {
    const { root } = setup()
    const { long, short } = alias(root, 'Informe anual.pdf', 'INFORM~7.PDF')
    expect(docFilesInfo(root, [short, long])).toEqual([{ path: short, name: 'Informe anual.pdf', bytes: 2 }])
  })
  it('sigue rechazando .doc/.xls/.ppt de verdad y los alias que no son ese documento', () => {
    const { root } = setup()
    for (const n of ['viejo.doc', 'viejo.xls', 'viejo.ppt', 'INFORM~1.DOC']) {
      writeFileSync(join(root, n), 'x')
      expect(() => resolveDocFile(root, join(root, n))).toThrow(/no permitido/)
    }
    const { short } = alias(root, 'hoja.xlsx', 'HOJA~1.DOC')
    expect(() => resolveDocFile(root, short)).toThrow(/no permitido/)
  })
  it('no acepta un enlace con extensión antigua que apunta a un DOCX', ({ skip }) => {
    const { root } = setup()
    writeFileSync(join(root, 'carta.docx'), 'x')
    enlaceDeArchivo(() => symlinkSync(join(root, 'carta.docx'), join(root, 'enlace.doc'), 'file'), skip)
    expect(() => resolveDocFile(root, join(root, 'enlace.doc'))).toThrow(/no permitido/)
  })
  it('una página abreviada solo cuenta si su nombre real dice que es un documento', () => {
    const { root } = setup()
    expect(resolveDocFile(root, alias(root, 'informe final.html', 'INFORM~1.HTM').short).name).toBe('informe final.html')
    const web = alias(root, 'index.html', 'INDEX~1.HTM')
    expect(() => resolveDocFile(root, web.short)).toThrow(/No es un documento/)
  })
})
