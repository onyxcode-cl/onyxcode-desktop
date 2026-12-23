import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarcaLatencia, MarcaVentana } from '@shared/latencia'
import { posixOnly } from '../../test/platform'
import { IPC_SCHEMAS } from '../ipc/schemas'
import { initLatencia, latenciaArgs, MedidorLatencia, medirLatencia, medirVideo, modeloPublico } from './latencia'

let dir: string
let archivo: string
let catalogo: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lzx-latencia-'))
  archivo = join(dir, 'medicion.jsonl')
  // El catálogo público descargado (models.dev), no lo que devuelve el motor ya mezclado con la configuración de la persona.
  catalogo = join(dir, 'models.json')
  const de = (...ids: string[]): object => ({ models: Object.fromEntries(ids.map((id) => [id, { id }])) })
  writeFileSync(
    catalogo,
    JSON.stringify({ openai: de('gpt-5.5'), opencode: de('iceman-free'), azure: de('gpt-5.5'), 'google-vertex': de('gemini-3-pro') })
  )
})
afterEach(() => {
  initLatencia('')
  rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

const lineas = (): Record<string, unknown>[] =>
  readFileSync(archivo, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as Record<string, unknown>)
const marca = (extra: Partial<MarcaVentana> = {}): MarcaVentana => ({
  hito: 'envio',
  t: Date.now(),
  modo: 'chat',
  sesion: 'ses_secreta',
  turno: 7,
  ...extra
})

describe('medición de latencia (main)', () => {
  it('apagada: no crea archivos, no avisa a la ventana y no mide video', () => {
    expect(initLatencia('')).toBe(false)
    medirLatencia(marca())
    expect(medirVideo('render')).toBeUndefined()
    expect(latenciaArgs()).toEqual([])
    expect(existsSync(archivo)).toBe(false)
  })

  it('escribe una línea por hito con contadores en lugar de identificadores', () => {
    expect(initLatencia(archivo, catalogo)).toBe(true)
    expect(latenciaArgs()).toEqual(['--lazunox-latencia'])
    const t = Date.now()
    medirLatencia(marca({ t, proveedor: 'openai', modelo: 'gpt-5.5', variante: 'high' }))
    medirLatencia(marca({ hito: 'admision', t: t + 3, aceptado: true }))
    medirLatencia(marca({ t: t + 9, turno: 8 }))
    const [a, b, c] = lineas()
    expect(a).toEqual({
      v: 1,
      proceso: expect.stringMatching(/^[0-9a-f]{6}$/),
      t,
      hito: 'envio',
      sesion: 1,
      turno: 1,
      modo: 'chat',
      proveedor: 'openai',
      modelo: 'gpt-5.5',
      variante: 'high'
    })
    expect(b).toMatchObject({ hito: 'admision', turno: 1, aceptado: true })
    expect(c).toMatchObject({ sesion: 1, turno: 2 })
    expect(readFileSync(archivo, 'utf8')).not.toContain('secreta')
  })

  it('descarta campos no permitidos, texto libre, rutas y claves', () => {
    initLatencia(archivo, catalogo)
    const ruta = '/Users/ana/Proyecto secreto/modelo.gguf'
    const clave = 'sk-ant-abcdefghijklmnop'
    medirLatencia({ ...marca(), prompt: 'texto privado', titulo: 'Mi viaje', url: 'https://x.test', n: ruta } as never)
    medirLatencia(marca({ proveedor: 'empresa-de-ana', modelo: 'interno-ana', variante: clave }))
    medirLatencia(marca({ proveedor: 'openai', modelo: ruta }))
    medirLatencia(marca({ proveedor: 'openai', modelo: clave, modo: ruta as never }))
    medirLatencia({ ...marca(), hito: 'texto privado' } as never)
    medirLatencia({ ...marca(), hito: ruta } as never)
    medirLatencia(marca({ t: 5 }))
    medirLatencia(null as never)
    const filas = lineas()
    expect(filas).toHaveLength(4)
    expect(Object.keys(filas[0]!).sort()).toEqual(['hito', 'modo', 'proceso', 'sesion', 't', 'turno', 'v'])
    expect(filas[1]).toMatchObject({ proveedor: 'otro', modelo: 'otro', variante: 'otra' })
    expect(filas[2]).toMatchObject({ proveedor: 'otro', modelo: 'otro' })
    expect(readFileSync(archivo, 'utf8')).not.toMatch(/ana|privado|viaje|secret|x\.test|sk-/i)
  })

  it('conserva el nombre solo si el PAR está en el catálogo público y el proveedor tiene un destino fijo', () => {
    initLatencia(archivo, catalogo)
    const pares: [string, string, boolean][] = [
      ['opencode', 'iceman-free', true],
      ['openai', 'gpt-5.5', true],
      ['azure', 'proyecto-interno-ejemplo', false],
      ['azure', 'gpt-5.5', false],
      ['google-vertex', 'gemini-3-pro', false],
      ['amazon-bedrock', 'gpt-5.5', false],
      ['openai', 'proyecto-interno-ejemplo', false],
      ['opencode', 'gpt-5.5', false],
      ['openai', 'constructor', false]
    ]
    for (const [proveedor, modelo] of pares) medirLatencia({ ...marca({ proveedor, modelo }), release_date: '2026-01-01' } as never)
    expect(lineas().map((l) => [l.proveedor, l.modelo])).toEqual(
      pares.map(([proveedor, modelo, publico]) => (publico ? [proveedor, modelo] : ['otro', 'otro']))
    )
    expect(readFileSync(archivo, 'utf8')).not.toMatch(/interno|2026-01-01/)
  })

  it('sin catálogo todo sale como «otro», y lo usa en cuanto aparece', () => {
    const tarde = join(dir, 'tarde.json')
    initLatencia(archivo, tarde)
    medirLatencia(marca({ proveedor: 'openai', modelo: 'gpt-5.5' }))
    writeFileSync(tarde, 'no es json')
    medirLatencia(marca({ proveedor: 'openai', modelo: 'gpt-5.5' }))
    writeFileSync(tarde, readFileSync(catalogo))
    utimesSync(tarde, 1, 1)
    medirLatencia(marca({ proveedor: 'openai', modelo: 'gpt-5.5' }))
    expect(lineas().map((l) => l.modelo)).toEqual(['otro', 'otro', 'gpt-5.5'])
  })

  it('anota rechazos, esperas y cambios de modelo con valores de lista cerrada', () => {
    initLatencia(archivo, catalogo)
    const { sesion: _s, turno: _t, ...suelta } = marca({ hito: 'rechazo', motivo: 'previo' })
    medirLatencia(suelta)
    medirLatencia(marca({ hito: 'rechazo', motivo: 'texto privado' as never }))
    medirLatencia(marca({ hito: 'primer_visible', espero: 'oculta', distinto: true }))
    medirLatencia(marca({ hito: 'primer_visible', espero: 'texto privado' as never, distinto: 'texto privado' as never }))
    const filas = lineas()
    expect(filas[0]).toEqual({ v: 1, proceso: expect.any(String), t: expect.any(Number), hito: 'rechazo', modo: 'chat', motivo: 'previo' })
    expect(filas[2]).toMatchObject({ espero: 'oculta', distinto: true })
    expect(readFileSync(archivo, 'utf8')).not.toContain('privado')
    const esquema = IPC_SCHEMAS['diag:latency']
    expect(() => esquema(suelta)).not.toThrow()
    expect(() => esquema({ ...suelta, motivo: 'otra cosa' } as never)).toThrow()
  })

  it('conserva los modelos públicos y oculta los que pueden identificar a alguien', () => {
    for (const m of [
      'gpt-5.5',
      'claude-3-5-sonnet-20241022',
      'anthropic/claude-opus-5.5',
      'deepseek-v4.1-flash-free',
      'nvidia-nemotron-3-super-120b-a12b-free',
      'accounts/fireworks/models/llama-v3p1-405b-instruct'
    ])
      expect(modeloPublico(m)).toBe(m)
    for (const m of [
      'ft:gpt-4o:mi-empresa::abc123',
      'arn:aws:bedrock:us-east-1:123456789012:profile/x',
      'accounts/ana/deployments/x',
      'Users/ana/modelo',
      'C:/modelos/x',
      'https://host/modelo',
      'ana@empresa.com',
      'AKIA' + 'ABCDEFGHIJKLMNOP',
      'modelo con espacios',
      'x'.repeat(200),
      undefined
    ])
      expect(modeloPublico(m), String(m)).toBe('otro')
  })

  it('al llegar al tope lo dice una vez y deja de crecer', () => {
    const m = new MedidorLatencia({ archivo, catalogo, maxBytes: 600 })
    for (let i = 0; i < 50; i++) m.registrar(marca())
    const filas = lineas()
    expect(filas.at(-1)).toMatchObject({ hito: 'tope' })
    expect(filas.filter((f) => f.hito === 'tope')).toHaveLength(1)
    expect(statSync(archivo).size).toBeLessThan(700)
  })

  it('no añade a un archivo ajeno ni usa rutas que no sirven', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    writeFileSync(archivo, '{"nota":"mía"}\n')
    expect(initLatencia(archivo, catalogo)).toBe(false)
    expect(readFileSync(archivo, 'utf8')).toBe('{"nota":"mía"}\n')
    expect(initLatencia('relativa.jsonl')).toBe(false)
    expect(initLatencia(join(dir, 'notas.txt'))).toBe(false)
    expect(initLatencia(dir)).toBe(false)
  })

  it.skipIf(!posixOnly)('no sigue enlaces y un disco que falla no rompe nada', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const real = join(dir, 'real.jsonl')
    writeFileSync(real, '')
    symlinkSync(real, archivo)
    expect(initLatencia(archivo, catalogo)).toBe(false)
    expect(initLatencia(real)).toBe(true)
    chmodSync(real, 0o400)
    expect(() => medirLatencia(marca())).not.toThrow()
  })

  it('continúa una medición anterior y separa los arranques', () => {
    initLatencia(archivo, catalogo)
    medirLatencia(marca())
    expect(initLatencia(archivo, catalogo)).toBe(true)
    medirLatencia(marca())
    const [a, b] = lineas()
    expect(a!.proceso).not.toBe(b!.proceso)
  })

  it('video: tramos encadenados y el turno que anunció la ventana', () => {
    initLatencia(archivo, catalogo)
    medirLatencia(marca())
    const m = medirVideo('render')!
    m.lanzar('chat', 'ses_secreta')
    const t = Date.now()
    m.fases({ navegador: t + 10, revision: t + 30, codificacion: t + 70, verificacion: t + 75 })
    m.publicado()
    m.cerrar()
    const video = lineas().slice(1)
    expect(video.map((x) => x.hito)).toEqual([
      'video_preparacion',
      'video_navegador',
      'video_revision',
      'video_codificacion',
      'video_verificacion',
      'video_mp4'
    ])
    expect(video.slice(2, 5).map((x) => x.ms)).toEqual([20, 40, 5])
    for (const v of video) expect(v).toMatchObject({ sesion: 1, turno: 1, modo: 'chat', operacion: 'render' })
  })

  it('video: cuadros no dice codificación; una llamada rechazada no cuenta como MP4; sin sesión no se inventa', () => {
    initLatencia(archivo, catalogo)
    const c = medirVideo('cuadros')!
    c.lanzar('code', null)
    const t = Date.now()
    c.fases({ navegador: t + 1, revision: t + 2, verificacion: t + 3 })
    c.publicado()
    c.cerrar()
    const r = medirVideo('render')!
    r.lanzar('code', null)
    r.cerrar()
    const filas = lineas()
    expect(filas.map((x) => x.hito)).not.toContain('video_codificacion')
    expect(filas.map((x) => x.hito)).toContain('video_previsualizacion')
    expect(filas.at(-1)).toMatchObject({ hito: 'video_sin_entrega', operacion: 'render' })
    for (const f of filas) expect(f).not.toHaveProperty('sesion')
  })

  it('el canal rechaza campos de más y los hitos de main', () => {
    const esquema = IPC_SCHEMAS['diag:latency']
    expect(() => esquema(marca())).not.toThrow()
    expect(() => esquema({ ...marca(), prompt: 'x' })).toThrow()
    expect(() => esquema({ ...marca(), hito: 'video_mp4' } as unknown as MarcaLatencia)).toThrow()
    expect(() => esquema({ ...marca(), t: 'ayer' })).toThrow()
  })
})
