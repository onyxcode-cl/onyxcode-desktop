import { Script } from 'node:vm'
import { expect, it } from 'vitest'
import { graphicsSchema, parseGraphics } from './graphics/score'
import { motionGraphics } from './motion-graphics'

const sample = { duracion: 7, escenas: [{ texto: 'Uno' }, { texto: 'Dos' }, { texto: 'Tres' }] }
it('explica al modelo que los textos son visibles y admite omitir el subtítulo', () => {
  const shot = graphicsSchema.properties.escenas.items
  expect(shot.properties.texto.description).toContain('visible en pantalla')
  expect(shot.properties.detalle.description).toContain('visible en pantalla')
  expect(shot.required).not.toContain('detalle')
  expect(parseGraphics(sample).scenes[0]!.detail).toBe('')
})
it.each([
  [1080, 1920],
  [1080, 1080],
  [1920, 1080]
])('entrega HTML autónomo para %i × %i y usa el reloj de video', (w, h) => {
  const { html, duration, library } = motionGraphics(sample, [w, h])
  expect(duration).toBe(7)
  expect(() => new Script(library)).not.toThrow()
  expect(library).toContain('function drawRibbon')
  expect(library).not.toContain('function drawArt')
  expect(html).toContain('src="assets/graphics.js"')
  expect(html).toContain(`data-width="${w}" data-height="${h}" data-duration="7" data-fps="30"`)
  expect(html).toContain('window.lazunoxFrame')
  expect(html).toContain('window.__timelines={main:tl}')
  expect(html).not.toMatch(/https?:|Math\.random|setInterval|requestAnimationFrame|Date\.now|innerHTML/)
  expect(() => new Script(html.split('<script>')[1]!.split('</script>')[0]!)).not.toThrow()
  expect(motionGraphics(sample, [w, h]).html).toBe(html)
})
it('toda la entrada se considera datos aunque contenga marcas, comillas o etiquetas de cierre', () => {
  const payload = '</script><script>alert(42)</script> & "${window}"'
  const { html } = motionGraphics(
    { ...sample, marca: '<svg onload=alert(1)>', escenas: [{ texto: payload, detalle: payload }] },
    [1920, 1080]
  )
  expect(html.match(/<script/g)).toHaveLength(3)
  expect(html).not.toContain('<svg onload')
  const data = JSON.parse(html.split('const score=')[1]!.split('\n')[0]!)
  expect(data.scenes[0].title).toBe(payload)
  expect(data.scenes[0].detail).toBe(payload)
})
it('distribuye el resto por fotograma, no por redondeo acumulado', () => {
  const result = parseGraphics({ ...sample, duracion: 7 + 1 / 30 })
  expect(result.scenes.map((s) => Math.round(30 * s.end))).toEqual([70, 141, 211])
  expect(result.scenes[1]!.start).toBe(result.scenes[0]!.end)
})
it('conserva los tiempos del modelo, hereda estilos y permite reemplazar capas por plano', () => {
  const capas = [{ tipo: 'modulos', x: 0.4, y: 0.25, escala: 1.4, velocidad: 2, opacidad: 0.55, color: '#C00FBE' }, { tipo: 'particulas' }]
  const r = parseGraphics({
    duracion: 6,
    estilo: 'papel',
    tipografia: 'mono',
    transicion: 'corte',
    escenas: [
      { texto: 'Tierra', duracion: 2 },
      { texto: 'Aire', duracion: 4, estilo: 'pulso', capas, transicion: 'barrido', tipografia: 'palo' }
    ]
  })
  expect(r.scenes[0]).toMatchObject({ type: 'mono', style: 'papel', transition: 'corte', layers: [{ tipo: 'recortes' }] })
  expect(r.scenes[1]).toMatchObject({ start: 2, end: 6, type: 'palo', style: 'pulso', transition: 'barrido', layers: capas })
})
it('admite varias familias gráficas y fondos claros u oscuros', () => {
  const escenas = ['papel', 'geometrico', 'tipografia', 'pulso', 'luz'].map((estilo) => ({
    estilo,
    texto: 'ñ',
    paleta: ['#ffffff', '#121212', '#defd13', '#ff0088']
  }))
  expect(parseGraphics({ duracion: 9, escenas }).scenes.map((s) => s.layers[0]?.tipo)).toEqual([
    'recortes',
    'modulos',
    'reticula',
    'espectro',
    'filamentos'
  ])
})
it('rechaza planes inválidos antes de crear archivos', () => {
  for (const x of [
    [],
    null,
    {},
    { ...sample, url: 'https://invalid' },
    { ...sample, paleta: 'rojo' },
    { ...sample, escenas: Array(13).fill({ texto: 'a' }) },
    { ...sample, duracion: 3 },
    { ...sample, duracion: 7.01 },
    { ...sample, duracion: Infinity },
    { ...sample, duracion: 121 },
    { ...sample, escenas: [{ texto: 'a', duracion: 2 }, { texto: 'b' }] },
    { ...sample, escenas: [{ texto: 'a', duracion: 2 }] }
  ])
    expect(() => parseGraphics(x)).toThrow()
  for (const x of [
    { texto: ' ' },
    { texto: 'a'.repeat(65) },
    { texto: 'a\n' },
    { forma: 'eval()' },
    { forma: 'constructor' },
    { capas: [] },
    { opacidad: 2 },
    { paleta: ['#FFFFFF', '#EEEEEE', '#000000', '#000000'] },
    { paleta: ['#000000', '#FFFFFF', '#bad', '#000000'] },
    { capas: [{ tipo: 'particulas', velocidad: NaN }] },
    { capas: [{ tipo: 'filamentos', x: -1 }] },
    { capas: [{ tipo: 'filamentos', url: 'no' }] },
    { capas: Array(5).fill({ tipo: 'recortes' }) },
    { capas: [{ tipo: 'constructor' }] },
    { capas: [{ tipo: 'recortes', color: 'red;' }] }
  ])
    expect(() => parseGraphics({ duracion: 5, escenas: [{ texto: 'ok', ...x }] })).toThrow()
})

it('un color corto o una paleta ilegible se rechazan diciendo qué escribir', () => {
  const parse = (paleta: string[]) => () => parseGraphics({ duracion: 5, paleta, escenas: [{ texto: 'ok' }] })
  expect(parse(['#e53935', '#fb8c00', '#fff', '#212121'])).toThrow('Escribe #ffffff en vez de #fff.')
  // Con un rojo medio ningún color de la paleta llega a 4,5:1: propone el neutro que sí.
  expect(parse(['#e53935', '#fb8c00', '#ffffff', '#212121'])).toThrow('con fondo #e53935 usa tinta #000000')
  // La tinta correcta ya estaba en la paleta, en otro lugar.
  expect(parse(['#101820', '#2b2b2b', '#fee715', '#7788aa'])).toThrow('con fondo #101820 usa tinta #fee715')
  expect(parse(['#e53935', '#000000', '#ffffff', '#212121'])).not.toThrow()
})
