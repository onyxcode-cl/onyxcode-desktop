import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { nearestLines, reviseChatHtml } from './project-input'

const html = [
  '<style>.title { position:absolute; top:150px; font-size:130px; }</style>',
  '<svg>',
  '  <!-- Banda decorativa que ocupa el centro -->',
  '  <rect id="band" x="0" y="700" width="1080" height="600" fill="#ffb6c1" />',
  '  <circle cx="100" cy="150" r="50" fill="#ff69b4" />',
  '</svg>',
  '<h1 class="title">Hola</h1>'
].join('\n')

describe('cambios sobre una composición que el modelo no puede leer', () => {
  let root: string
  const composition = '.lazunox/trabajo/video/composicion-1f3c8fb5-4535-4669-81a0-e78bce6dd46f/index.html'
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'lazunox-cambios-')))
    await mkdir(join(root, composition, '..'), { recursive: true })
    await writeFile(join(root, composition), html)
  })
  afterEach(() => rm(root, { recursive: true, force: true }))
  const revise = (antes: string, despues: string): Promise<string> =>
    reviseChatHtml(root, composition, [{ antes, despues }], new AbortController().signal)

  it('caso real: cita el rectángulo de otro intento y el error le devuelve el de esta versión', async () => {
    const wanted = '<rect id="lower" x="0" y="1100" width="1080" height="820" fill="#ffb6c1"/>'
    const error = await revise(wanted, '<rect/>').catch((e: Error) => e.message)
    expect(error).toContain('no está en la composición')
    const line = '  <rect id="band" x="0" y="700" width="1080" height="600" fill="#ffb6c1" />'
    expect(error).toContain(line)
    expect(error).not.toContain('class="title"')
    // Copiado tal cual, el siguiente intento funciona.
    expect(await revise(line, '  <rect id="band" />')).toContain('<rect id="band" />')
    expect(await readFile(join(root, composition), 'utf8')).toBe(html)
  })
  it('caso real: si cambios llega como texto, el error dice que es una lista', async () => {
    const error = await reviseChatHtml(root, composition, '[{"antes":\n<!DOCTYPE html>', new AbortController().signal).catch(
      (e: Error) => e.message
    )
    expect(error).toContain('lista [{antes, despues}]')
    expect(await readFile(join(root, composition), 'utf8')).toBe(html)
  })
  it('caso real: acepta la clave «después» con tilde, y sigue rechazando claves ajenas', async () => {
    const signal = new AbortController().signal
    expect(await reviseChatHtml(root, composition, [{ antes: 'Hola', después: 'Adiós' }], signal)).toContain('>Adiós</h1>')
    await expect(reviseChatHtml(root, composition, [{ antes: 'Hola', despues: 'x', otra: 'y' }], signal)).rejects.toThrow(
      'solo antes y despues'
    )
  })
  it('distingue un texto repetido de uno ausente y dice qué hacer si nada se parece', async () => {
    await expect(revise('title', 'x')).rejects.toThrow('aparece varias veces')
    await expect(revise('gsap.registerPlugin(MorphSVG)', 'x')).rejects.toThrow('envía el html completo')
  })
  it('no devuelve líneas enormes ni más de tres', () => {
    const many = Array.from({ length: 9 }, (_, i) => `<rect id="barra${i}" width="100" height="40" fill="#123456"/>`).join('\n')
    expect(nearestLines(many, '<rect id="otra" width="100" height="40" fill="#123456"/>').split('\n')).toHaveLength(3)
    expect(nearestLines('<svg data="' + 'rect width height fill '.repeat(60) + '">', '<rect width height fill>')).toBe('')
  })
})
