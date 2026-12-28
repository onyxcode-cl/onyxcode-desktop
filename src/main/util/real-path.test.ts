import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveChatFile } from '../files/chat-files'
import { resolveDocFile } from '../files/doc-files'
import { checkProjectUpdate, readMedia } from '../video/project-input'
import { copyComposition } from '../video/composition'
import { winOnly } from '../../test/platform'
import { otherSpelling } from '../../test/spelling'
import { canonicalPath, hasNoLinks, isInsideCanonical } from './real-path'

let root: string
let project: string
/** `null` solo donde el disco no admite otra forma de la misma ruta (Linux). */
let alias: string | null
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lzx-real-path-')))
  project = join(root, 'Proyecto de Prueba')
  mkdirSync(join(project, 'Fotos Verano'), { recursive: true })
  writeFileSync(join(project, 'Informe.pdf'), '%PDF-1.4')
  writeFileSync(join(project, 'Fotos Verano', 'a.png'), PNG)
  alias = otherSpelling(project)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

/** Una carpeta que apunta a otra: junction en Windows (no pide privilegios), enlace simbólico en el resto. */
const link = (target: string, path: string): void => symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir')

describe('forma de la ruta y enlaces', () => {
  it('en Windows y macOS la prueba usa de verdad dos formas de la misma ruta', () => {
    if (process.platform !== 'linux') expect(alias).not.toBeNull()
  })

  it('otra forma de escribirla no es un enlace y sigue siendo el mismo sitio', () => {
    if (!alias) return
    expect(alias).not.toBe(project)
    expect(hasNoLinks(alias)).toBe(true)
    expect(canonicalPath(alias)).toBe(project)
    expect(isInsideCanonical(alias, join(project, 'Informe.pdf'))).toBe(true)
    expect(isInsideCanonical(project, canonicalPath(join(alias, 'Informe.pdf')))).toBe(true)
  })

  it.skipIf(!winOnly)('detecta una junction hacia el GUID del volumen, que Node no reconoce como enlace', () => {
    const outside = join(root, 'ajena')
    mkdirSync(outside)
    writeFileSync(join(outside, 'a.png'), PNG)
    const volume = execFileSync('mountvol.exe', [parse(root).root, '/L'], { encoding: 'utf8' }).trim() // \\\\?\\Volume{…}\\
    const inner = join(project, 'volumen')
    execFileSync('cmd.exe', ['/d', '/c', 'mklink', '/J', inner, join(volume, outside.slice(parse(outside).root.length))])
    try {
      expect(hasNoLinks(inner)).toBe(false)
      expect(hasNoLinks(join(inner, 'a.png'))).toBe(false)
    } finally {
      rmdirSync(inner) // el borrado recursivo de Node tampoco la reconoce como enlace y entraría en ella
    }
  })

  it('un enlace en cualquier tramo se detecta y no cuenta como dentro; una carpeta con el mismo prefijo tampoco', () => {
    const outside = join(root, 'Proyecto de Prueba 2')
    mkdirSync(outside)
    writeFileSync(join(outside, 'x.pdf'), '%PDF-1.4')
    const inner = join(project, 'atajo')
    link(outside, inner)
    expect(hasNoLinks(inner)).toBe(false)
    expect(hasNoLinks(join(inner, 'x.pdf'))).toBe(false)
    expect(isInsideCanonical(project, canonicalPath(join(inner, 'x.pdf')))).toBe(false)
    expect(isInsideCanonical(project, join(outside, 'x.pdf'))).toBe(false)
    expect(hasNoLinks(join(project, 'no-existe'))).toBe(false)
    expect(() => isInsideCanonical(join(project, 'no-existe'), project)).toThrow()
  })
})

describe('archivos legítimos con la ruta escrita de otra forma', () => {
  it('Chat y Code los reconocen dentro de su carpeta, en los dos sentidos; lo de fuera se sigue rechazando', () => {
    const outside = join(root, 'ajeno.pdf')
    writeFileSync(outside, '%PDF-1.4')
    link(root, join(project, 'sale'))
    for (const [folder, file] of [
      [project, alias ?? project],
      [alias ?? project, project]
    ]) {
      expect(resolveChatFile([folder], join(file, 'Informe.pdf')).kind).not.toBe('blocked')
      expect(resolveDocFile(folder, join(file, 'Informe.pdf')).bytes).toBe(8)
      for (const bad of [outside, join(file, 'sale', 'ajeno.pdf')]) {
        expect(() => resolveChatFile([folder], bad)).toThrow('fuera')
        expect(() => resolveDocFile(folder, bad)).toThrow('fuera')
      }
    }
  })

  it('un video usa la foto aunque el modelo escriba la carpeta con otra caja; un enlace no vale', async () => {
    const signal = new AbortController().signal
    const folder = otherSpelling(join(project, 'Fotos Verano'), { short: false })
    const name = folder ? folder.slice(Math.max(folder.lastIndexOf('/'), folder.lastIndexOf('\\')) + 1) : 'Fotos Verano'
    await expect(readMedia(project, `${name}/a.png`, 'photo', signal)).resolves.toEqual(PNG)
    await expect(checkProjectUpdate(alias ?? project, [{ path: 'index.html', size: 10 }], signal)).resolves.toBeUndefined()
    link(join(project, 'Fotos Verano'), join(project, 'enlace'))
    await expect(readMedia(project, 'enlace/a.png', 'photo', signal)).rejects.toThrow('enlaces')
    await expect(checkProjectUpdate(project, [{ path: 'index.html', size: 10 }], signal)).rejects.toThrow('enlaces')
  })

  it('copia la composición escrita con otra caja y rechaza la que llega por un enlace', async () => {
    const signal = new AbortController().signal
    const comp = join(project, 'Video Final')
    mkdirSync(comp)
    writeFileSync(join(comp, 'index.html'), '<!doctype html><p>hola</p>')
    const other = otherSpelling(comp, { short: false })
    const name = other ? other.slice(Math.max(other.lastIndexOf('/'), other.lastIndexOf('\\')) + 1) : 'Video Final'
    const dest = join(root, 'dest')
    mkdirSync(dest)
    await expect(copyComposition(project, `${name}/index.html`, dest, signal)).resolves.toMatchObject({ entry: join(dest, 'index.html') })
    link(comp, join(project, 'enlace'))
    const dest2 = join(root, 'dest2')
    mkdirSync(dest2)
    await expect(copyComposition(project, 'enlace/index.html', dest2, signal)).rejects.toThrow()
  })
})
