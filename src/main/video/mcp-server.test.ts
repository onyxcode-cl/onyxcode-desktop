import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm, symlink, link, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { createConnection } from 'node:net'
import { once } from 'node:events'
import { VideoMcpServer, type VideoBinding, type VideoRenderDeps } from './mcp-server'
import { parseRenderError, VideoRenderError } from './render-errors'
import { synthesizeNarration } from './narration'
import { MAX_ASSET_BYTES, MAX_COMPOSITION_FILES } from './composition'
import type { RenderJob } from './render-process'
import { chatFilesInfo, assertNativeViewable } from '../files/chat-files'
import { macOnly, posixOnly } from '../../test/platform'

vi.mock('./narration', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./narration')>()),
  synthesizeNarration: vi.fn()
}))

class Server extends VideoMcpServer {
  invoke(binding: VideoBinding, name: string, args: Record<string, unknown>, signal?: AbortSignal) {
    return this.callTool(binding, name, args, signal)
  }
  tools() {
    return this.listTools()
  }
}
let dir: string, root: string, binding: VideoBinding, deps: VideoRenderDeps, server: Server
const png = Buffer.from('89504e470d0a1a0a0000000d494844520000010e000001e00806000000', 'hex')
const args = { composicion: 'promo/index.html', formato: 'vertical', segundos: [1, 5, 10] }
const result = async (job: RenderJob) => {
  const images = await Promise.all(
    job.times.map(async (_, i) => {
      const path = join(job.work, `control-${i + 1}.png`)
      await writeFile(path, png)
      return path
    })
  )
  const mp4 = job.seconds ? join(job.work, 'video.mp4') : undefined
  if (mp4) await writeFile(mp4, 'fake MP4 from trusted process double')
  return { images, mp4, duration: job.seconds }
}
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'lzx-video-mcp-test-')))
  root = join(dir, 'project')
  await mkdir(join(root, 'promo'), { recursive: true })
  await writeFile(join(root, 'promo/index.html'), '<html>composición</html>')
  binding = { folder: root }
  deps = {
    privateDir: join(dir, 'private'),
    pieces: () => ({ state: 'ready', paths: { chrome: '/chrome', ffmpeg: '/ffmpeg', ffprobe: '/ffprobe', hyperframes: '/hyperframes' } }),
    node: () => '/app-node',
    consent: vi.fn(async () => true),
    install: vi.fn(async () => {}),
    render: vi.fn(result),
    pollMs: 5
  }
  server = new Server(deps)
})
afterEach(async () => {
  await server.stop()
  await rm(dir, { recursive: true, force: true })
})
const text = (r: Awaited<ReturnType<Server['invoke']>>) =>
  r.content
    .filter((c) => c.type === 'text')
    .map((c) => c.text)
    .join('')

describe('edición previa a la revisión', () => {
  const render = { composicion: args.composicion, formato: 'vertical', duracion: 15, fps: 30, nombre: 'Demo' }
  it('usa la misma política en cuadros y MP4 y no expone el pedido al worker', async () => {
    const ajustes = { encuadres: 2, entradas: 3, listas: 1, campos: 1, selectores: 1 }
    const prompt = 'Crea un video vertical sobre un tema confidencial, sin audio. Evita mostrar el nombre del modelo de prueba.'
    binding.session = async () => 'ses_video'
    binding.request = async () => prompt
    const jobs: RenderJob[] = []
    deps.render = async (job) => {
      jobs.push(job)
      return { ...(await result(job)), ajustes }
    }
    for (const [tool, input] of [
      ['cuadros', args],
      ['render', render]
    ] as const) {
      const output = await server.invoke(binding, tool, input)
      expect(output.isError).toBeFalsy()
      expect(JSON.parse(text(output))).toMatchObject({ ajustes, avisos: [] })
    }
    expect(jobs).toHaveLength(2)
    for (const job of jobs) {
      expect(job.refinement).toEqual({ rhythm: true, hidePicker: true })
      expect(JSON.stringify(job)).not.toContain('confidencial')
    }
    expect(await readFile(join(root, args.composicion), 'utf8')).toBe('<html>composición</html>')
  })

  it('compara el ritmo entre revisiones del mismo pedido sin bloquear la entrega por una pausa', async () => {
    binding.session = async () => 'ses_video'
    let pedido = 'Crea un video vertical sin sonido'
    binding.request = async () => pedido
    deps.render = async (job) => ({
      ...(await result(job)),
      duration: 15,
      movimiento: { porcentajeQuieto: 40, tramos: [{ inicio: 5, fin: 11 }], intervalo: 0.25, aviso: 'Quietud' },
      avisos: ['Quietud']
    })
    const review = async () => JSON.parse(text(await server.invoke(binding, 'cuadros', args)))
    expect((await review()).reparaciones[0]).toContain('Entre 5 y 11 s')
    expect((await review()).reparaciones[0]).toContain('no redujo')
    pedido = 'Haz un video de otra cosa'
    expect((await review()).reparaciones[0]).not.toContain('no redujo')
    pedido = 'Crea un video con música'
    expect((await review()).reparaciones).toBeUndefined()
    pedido = 'Crea un video sin sonido'
    const exported = await server.invoke(binding, 'render', render)
    expect(exported.isError).toBeFalsy()
    expect(JSON.parse(text(exported))).toMatchObject({ avisosSinCorregir: [] })
  })

  it('conserva la puerta de publicación aunque se hayan corregido otros textos', async () => {
    const ajustes = { encuadres: 1, entradas: 0, listas: 0, campos: 0, selectores: 0 }
    binding.session = async () => 'ses_video'
    binding.request = async () => 'Haz un TikTok vertical sin sonido'
    deps.render = async (job) => ({ ...(await result(job)), ajustes, avisos: ['3–5 s: el texto se sale del área segura [#pie]'] })
    const output = await server.invoke(binding, 'render', render)
    expect(output.isError).toBe(true)
    expect(JSON.parse(text(output))).toMatchObject({ ajustes, reparaciones: [expect.stringContaining('salto de línea')] })
    expect((await readdir(root)).some((n) => n.endsWith('.mp4'))).toBe(false)
  })
})

describe('video: atadura, copia y resultados', () => {
  const auto = { formato: args.formato, composicion: args.composicion }
  it('si el modelo omite segundos y planos, usa los cuadros del motor y comunica el muestreo real', async () => {
    const reviewedTimes = [0, 5, 299 / 30, 449 / 30]
    deps.render = async (job) => {
      expect(job.times).toEqual([])
      expect(job.seconds).toBeUndefined()
      return { ...(await result({ ...job, times: reviewedTimes })), duration: 15, reviewedTimes }
    }
    const preview = await server.invoke(binding, 'cuadros', auto)
    expect(preview.isError).toBeFalsy()
    expect(JSON.parse(text(preview))).toMatchObject({
      segundosRevisados: reviewedTimes,
      muestreo: expect.stringContaining('automático'),
      adjuntos: { pedidos: 4, enviados: 4 }
    })
  })

  it('sin tiempos explícitos rechaza una respuesta vacía, fuera del video o sin las imágenes correspondientes', async () => {
    for (const reviewedTimes of [undefined, [], [0, 1], [15], [-1], [NaN], Array(7).fill(0)]) {
      deps.render = async (job) => ({ ...(await result({ ...job, times: [0] })), duration: 15, reviewedTimes })
      expect((await server.invoke(binding, 'cuadros', auto)).isError).toBe(true)
    }
    for (const segundos of [null, [], {}, false])
      expect((await server.invoke(binding, 'cuadros', { ...auto, segundos })).isError).toBe(true)
  })

  it('muestra cuadros interiores de planos desiguales y devuelve al agente los instantes elegidos', async () => {
    const planos = [
      { inicio: 0, fin: 0.4 },
      { inicio: 0.4, fin: 12 },
      { inicio: 12, fin: 12.6 }
    ]
    const preview = await server.invoke(binding, 'cuadros', { formato: 'vertical', composicion: args.composicion, planos })
    expect(preview.isError).toBeUndefined()
    const times = JSON.parse(text(preview)).segundosRevisados
    expect(times).toEqual([0.2, 6.2, 12.3])
    expect(JSON.parse(text(preview))).not.toHaveProperty('muestreo')
    expect(vi.mocked(deps.render).mock.lastCall![0].times).toEqual(times)
    expect(vi.mocked(deps.render).mock.lastCall![0].planEnd).toBe(12.6)
    const explicit = await server.invoke(binding, 'cuadros', args)
    expect(JSON.parse(text(explicit)).segundosRevisados).toEqual(args.segundos)
    expect(vi.mocked(deps.render).mock.lastCall![0].planEnd).toBeUndefined()
  })

  it.each([15, 120])('informa el último cuadro realmente visto en un clip de %i s', async (duration) => {
    const reviewedTimes = [0, (duration * 30 - 1) / 30]
    deps.render = async (job) => ({ ...(await result(job)), duration, reviewedTimes })
    const response = await server.invoke(binding, 'cuadros', { ...args, segundos: [0, duration] })
    expect(JSON.parse(text(response)).segundosRevisados).toEqual(reviewedTimes)
  })
  it('conserva orden y repeticiones hasta seis instantes y solo reduce listas largas', async () => {
    const request = async (segundos: number[]) => JSON.parse(text(await server.invoke(binding, 'cuadros', { ...args, segundos })))
    const six = [8, 2, 0, 3, 5, 2]
    const original = await request(six)
    expect(original.segundosRevisados).toEqual(six)
    expect(original).not.toHaveProperty('muestreo')
    const repeated = await request([2, 1, 2, 1, 2, 1, 2])
    expect(repeated.segundosRevisados).toEqual([1, 2])
    expect(repeated.muestreo).toContain('2 de 7')
    const full = await request(Array.from({ length: 60 }, (_, i) => 59 - i))
    expect(full.segundosRevisados).toEqual([0, 12, 24, 35, 47, 59])
    expect(full.muestreo).toContain('6 de 60')
    expect(vi.mocked(deps.render).mock.lastCall![0].times).toEqual(full.segundosRevisados)
  })

  it('rechaza intervalos inválidos o ambiguos antes del render y de pedir permisos', async () => {
    const valid = { inicio: 0, fin: 2 }
    for (const planos of [
      null,
      [],
      [null],
      [valid, valid],
      [{ fin: 2 }],
      [{ ...valid, texto: 'cambio' }],
      [valid, { inicio: 3, fin: 121 }]
    ]) {
      const res = await server.invoke(binding, 'cuadros', { formato: 'vertical', composicion: args.composicion, planos })
      expect(res.isError).toBe(true)
    }
    expect((await server.invoke(binding, 'cuadros', { ...args, planos: [valid] })).isError).toBe(true)
    expect(deps.render).not.toHaveBeenCalled()
    expect(deps.consent).not.toHaveBeenCalled()
  })

  it.each([
    ['vertical', 1080, 1920],
    ['cuadrado', 1080, 1080],
    ['horizontal', 1920, 1080]
  ])('formato %s, PNG chicos y MP4 verificado por el worker', async (formato, width, height) => {
    const preview = await server.invoke(binding, 'cuadros', { ...args, formato })
    expect(preview.isError).toBeUndefined()
    expect(preview.content.filter((i) => i.type === 'image')).toHaveLength(3)
    expect(deps.render).toHaveBeenLastCalledWith(expect.objectContaining({ width, height, node: '/app-node' }), expect.any(AbortSignal))
    const video = await server.invoke(binding, 'render', { composicion: args.composicion, formato, duracion: 15, fps: 30, nombre: 'Promo' })
    expect(JSON.parse(text(video))).toMatchObject({ duracion: 15, ruta: join(root, 'Promo.mp4'), bytes: 36 })
    expect(await readdir(join(dir, 'private'))).toEqual([])
    expect(await readdir(join(root, 'promo'))).toEqual(['index.html'])
  })
  it('los cuadros quedan en trabajo, con nombres estables incluso al recrear la atadura', async () => {
    const first = JSON.parse(text(await server.invoke(binding, 'cuadros', args)))
    const second = JSON.parse(text(await server.invoke({ folder: root }, 'cuadros', args)))
    expect(first.cuadros).toEqual(second.cuadros)
    expect(isAbsolute(first.cuadros[0])).toBe(true)
    expect(relative(root, first.cuadros[0]).split(sep).join('/')).toMatch(/^\.lazunox\/trabajo\/video\/[a-f0-9]{16}\/cuadro-1.png$/)
    expect((await readdir(root)).sort()).toEqual(['.lazunox', 'promo'])
  })
  it.skipIf(!posixOnly)('rechaza enlaces en la carpeta de cuadros y no escribe fuera de la raíz concedida', async () => {
    const first = JSON.parse(text(await server.invoke(binding, 'cuadros', args)))
    const frames = first.cuadros[0].slice(0, first.cuadros[0].lastIndexOf('/'))
    const outside = join(dir, 'fuera')
    await mkdir(outside)
    await rm(frames, { recursive: true })
    await symlink(outside, frames)
    expect((await server.invoke(binding, 'cuadros', args)).isError).toBe(true)
    expect(await readdir(outside)).toEqual([])
  })
  it('reemplaza MP4 propio intacto de la misma composición entre pedidos y protege ediciones', async () => {
    let request = 'msg_1'
    binding.session = async () => 'ses_1'
    binding.request = async () => request
    const render = { composicion: args.composicion, formato: 'vertical', duracion: 15, fps: 30, nombre: 'Promo' }
    const a = JSON.parse(text(await server.invoke(binding, 'render', render)))
    const b = JSON.parse(text(await server.invoke(binding, 'render', render)))
    expect(b.ruta).toBe(a.ruta)
    request = 'msg_2'
    const c = JSON.parse(text(await server.invoke(binding, 'render', render)))
    expect(c.ruta).toBe(a.ruta)
    const d = JSON.parse(text(await server.invoke(binding, 'render', render)))
    expect(d.ruta).toBe(c.ruta)
    await writeFile(c.ruta, 'edición de la persona')
    const e = JSON.parse(text(await server.invoke(binding, 'render', render)))
    expect(e.ruta).toBe(join(root, 'Promo (2).mp4'))
    expect(await readFile(c.ruta, 'utf8')).toBe('edición de la persona')
    binding.request = async () => null
    const f = JSON.parse(text(await server.invoke(binding, 'render', render)))
    expect(f.ruta).toBe(e.ruta)
  })
  it('no reemplaza salidas de otra composición o sesión aunque se repita el nombre', async () => {
    let session = 'ses_1'
    binding.session = async () => session
    binding.request = async () => 'msg_1'
    const render = { composicion: args.composicion, formato: 'vertical', duracion: 15, fps: 30, nombre: 'Promo' }
    const first = JSON.parse(text(await server.invoke(binding, 'render', render)))
    await mkdir(join(root, 'otra'))
    await writeFile(join(root, 'otra/index.html'), '<html>otra composición</html>')
    const other = JSON.parse(text(await server.invoke(binding, 'render', { ...render, composicion: 'otra/index.html' })))
    expect(other.ruta).toBe(join(root, 'Promo (2).mp4'))
    session = 'ses_2'
    const next = JSON.parse(text(await server.invoke(binding, 'render', render)))
    expect(next.ruta).toBe(join(root, 'Promo (3).mp4'))
    expect(first.ruta).toBe(join(root, 'Promo.mp4'))
  })
  it.skipIf(!posixOnly)('no reemplaza un MP4 cambiado por enlace simbólico o duro', async () => {
    binding.session = async () => 'ses_1'
    binding.request = async () => 'msg_1'
    const render = { composicion: args.composicion, formato: 'vertical', duracion: 15, fps: 30, nombre: 'Promo' }
    const a = JSON.parse(text(await server.invoke(binding, 'render', render)))
    const external = join(dir, 'persona.mp4')
    await writeFile(external, 'original')
    await rm(a.ruta)
    await symlink(external, a.ruta)
    const b = JSON.parse(text(await server.invoke(binding, 'render', render)))
    expect(b.ruta).toBe(join(root, 'Promo (2).mp4'))
    await link(b.ruta, join(dir, 'hard.mp4'))
    const c = JSON.parse(text(await server.invoke(binding, 'render', render)))
    expect(c.ruta).toBe(join(root, 'Promo (3).mp4'))
    expect(await readFile(external, 'utf8')).toBe('original')
    expect(await readFile(join(dir, 'hard.mp4'), 'utf8')).toBe('fake MP4 from trusted process double')
  })
  it('no publica si cambia el pedido durante el render', async () => {
    let request = 'msg_1'
    binding.session = async () => 'ses_1'
    binding.request = async () => request
    deps.render = async (job) => {
      request = 'msg_2'
      return result(job)
    }
    expect(text(await server.invoke(binding, 'cuadros', args))).toContain('pedido cambió')
    expect((await readdir(root)).sort()).toEqual(['promo'])
  })
  it.each(['../index.html', '/tmp/index.html', 'C:\\index.html', 'promo/../../index.html', 'promo/test.html', 'promo/index.html\0'])(
    'rechaza ruta %s antes de instalar o lanzar',
    async (composicion) => {
      const out = await server.invoke(binding, 'cuadros', { ...args, composicion })
      expect(out.isError).toBe(true)
      expect(deps.render).not.toHaveBeenCalled()
      expect(deps.consent).not.toHaveBeenCalled()
    }
  )
  it.skipIf(!posixOnly)('rechaza enlaces de carpeta, archivo y recurso, incluso hacia dentro', async () => {
    for (const [target, path] of [
      [join(root, 'promo'), join(root, 'alias')],
      [join(root, 'promo/index.html'), join(root, 'promo/ref.html')]
    ]) {
      await symlink(target, path)
    }
    expect((await server.invoke(binding, 'cuadros', { ...args, composicion: 'alias/index.html' })).isError).toBe(true)
    expect((await server.invoke(binding, 'cuadros', args)).isError).toBe(true)
    expect(deps.render).not.toHaveBeenCalled()
  })
  it('rechaza un enlace duro', async () => {
    await link(join(root, 'promo/index.html'), join(root, 'promo/copia.html'))
    expect((await server.invoke(binding, 'cuadros', args)).isError).toBe(true)
    expect(deps.render).not.toHaveBeenCalled()
  })
  it('aplica topes de archivos, tamaño y tipos', async () => {
    await writeFile(join(root, 'promo/big.png'), Buffer.alloc(MAX_ASSET_BYTES + 1))
    expect(text(await server.invoke(binding, 'cuadros', args))).toContain('tamaño')
    await rm(join(root, 'promo/big.png'))
    await Promise.all(Array.from({ length: MAX_COMPOSITION_FILES }, (_, i) => writeFile(join(root, `promo/${i}.css`), '')))
    expect(text(await server.invoke(binding, 'cuadros', args))).toContain('256')
    expect(deps.render).not.toHaveBeenCalled()
  })
  it('no publica un archivo arbitrario ni un resultado incompleto del proceso', async () => {
    deps.render = vi.fn(async () => ({ images: ['/etc/passwd'] }))
    expect((await server.invoke(binding, 'cuadros', { ...args, segundos: [1] })).isError).toBe(true)
    deps.render = vi.fn(async () => ({ images: [] }))
    expect(
      (await server.invoke(binding, 'render', { composicion: args.composicion, formato: 'vertical', duracion: 15, fps: 30, nombre: 'x' }))
        .isError
    ).toBe(true)
    expect((await readdir(root)).filter((f) => /\.(png|mp4)$/.test(f))).toEqual([])
  })
  it('devuelve las rutas de WSL solo en el resultado', async () => {
    binding.toAgentPath = (p) => '/win/c/project/' + relative(root, p).split(sep).join('/')
    const out = await server.invoke(binding, 'cuadros', args)
    expect(JSON.parse(text(out)).cuadros[0]).toMatch(/^\/win\/c\/project\/\.lazunox\/trabajo\/video\/[a-f0-9]{16}\/cuadro-1.png$/)
    expect(deps.render).toHaveBeenCalledWith(
      expect.objectContaining({ composition: expect.stringContaining(join(dir, 'private', 'render-')) }),
      expect.any(AbortSignal)
    )
  })
})
describe('video: validación y consentimiento', () => {
  it.each([
    { formato: 'bad' },
    { segundos: [] },
    { segundos: [NaN] },
    { segundos: [-1] },
    { segundos: [120.01] },
    { segundos: Array(61).fill(1) },
    { sessionId: 'ses_other' },
    { carpeta: '/outside' }
  ])('rechaza argumentos %o', async (extra) => {
    expect((await server.invoke(binding, 'cuadros', { ...args, ...extra })).isError).toBe(true)
    expect(deps.render).not.toHaveBeenCalled()
  })
  it('rechaza valores inválidos incluso en una posición que el muestreo omitiría', async () => {
    deps.pieces = vi.fn(deps.pieces)
    for (const invalid of [NaN, Infinity, -1, 120.01, '2', null, undefined, {}, []]) {
      const out = await server.invoke(binding, 'cuadros', { ...args, segundos: [0, 1, invalid, 3, 4, 5, 6, 7] })
      expect(out.isError).toBe(true)
    }
    expect(deps.pieces).not.toHaveBeenCalled()
    expect(deps.render).not.toHaveBeenCalled()
  })
  it.each([{ duracion: 121 }, { duracion: 0 }, { duracion: NaN }, { duracion: 0.01 }, { fps: 60 }, { nombre: '' }, { nombre: 'CON' }])(
    'rechaza render %o',
    async (extra) => {
      const out = await server.invoke(binding, 'render', {
        composicion: args.composicion,
        formato: 'vertical',
        duracion: 15,
        fps: 30,
        nombre: 'promo',
        ...extra
      })
      expect(out.isError).toBe(true)
    }
  )
  it('Ahora no no descarga; Instalar recibe los bytes y continúa tras verificar piezas', async () => {
    let installed = false
    deps.pieces = () =>
      installed
        ? { state: 'ready', paths: { chrome: '/chrome', ffmpeg: '/ffmpeg', ffprobe: '/ffprobe', hyperframes: '/hyperframes' } }
        : { state: 'missing', missingBytes: 245874652 }
    deps.consent = vi.fn(async () => false)
    expect(text(await server.invoke(binding, 'cuadros', args))).toContain('no se recibió autorización')
    expect(deps.install).not.toHaveBeenCalled()
    deps.consent = vi.fn(async () => true)
    deps.install = vi.fn(async () => {
      installed = true
    })
    expect((await server.invoke(binding, 'cuadros', args)).isError).toBeUndefined()
    expect(deps.consent).toHaveBeenCalledWith(245874652, expect.any(AbortSignal))
    expect(deps.install).toHaveBeenCalledOnce()
  })
  it('no continúa si instalar falla o siguen faltando piezas; unsupported no pregunta', async () => {
    deps.pieces = () => ({ state: 'missing', missingBytes: 100 })
    expect((await server.invoke(binding, 'cuadros', args)).isError).toBe(true)
    deps.install = vi.fn(async () => {
      throw Error('descarga cancelada')
    })
    expect(text(await server.invoke(binding, 'cuadros', args))).toContain('descarga cancelada')
    deps.pieces = () => ({ state: 'unsupported' })
    expect(text(await server.invoke(binding, 'cuadros', args))).toContain('no está disponible')
    expect(deps.consent).toHaveBeenCalledTimes(2)
    expect(deps.render).not.toHaveBeenCalled()
  })
})
describe('video: límites y cancelación', () => {
  const blockedRender = () =>
    vi.fn(
      (_job: RenderJob, signal: AbortSignal) =>
        new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(Error('cancelled')), { once: true }))
    )
  it('una llamada por atadura y dos globales; abortar libera ambos turnos', async () => {
    deps.render = blockedRender()
    const a = new AbortController(),
      b = new AbortController()
    const p1 = server.invoke(binding, 'cuadros', args, a.signal)
    await vi.waitFor(() => expect(deps.render).toHaveBeenCalledTimes(1))
    expect(text(await server.invoke(binding, 'cuadros', args))).toContain('atadura')
    const p2 = server.invoke({ folder: root }, 'cuadros', args, b.signal)
    await vi.waitFor(() => expect(deps.render).toHaveBeenCalledTimes(2))
    expect(text(await server.invoke({ folder: root }, 'cuadros', args))).toContain('dos operaciones')
    a.abort()
    b.abort()
    expect((await p1).isError).toBe(true)
    expect((await p2).isError).toBe(true)
    deps.render = vi.fn(result)
    expect((await server.invoke(binding, 'cuadros', args)).isError).toBeUndefined()
  })
  it('revocar token y detener servidor cancelan el proceso', async () => {
    deps.render = blockedRender()
    const { token } = await server.clientFor(binding)
    const p = server.invoke(binding, 'cuadros', args)
    await vi.waitFor(() => expect(deps.render).toHaveBeenCalled())
    server.revokeToken(token)
    expect(text(await p)).toContain('canceló')
    const p2 = server.invoke(binding, 'cuadros', args)
    await server.clientFor(binding)
    await vi.waitFor(() => expect(deps.render).toHaveBeenCalledTimes(2))
    await server.stop()
    expect((await p2).isError).toBe(true)
  })
  it('el tiempo máximo y una sesión que se detiene cancelan antes de publicar', async () => {
    deps.timeoutMs = 15
    deps.render = blockedRender()
    expect(text(await server.invoke(binding, 'cuadros', args))).toContain('superó el tiempo máximo')
    deps.timeoutMs = 1000
    let active = 'ses_123'
    binding.session = async () => active
    const p = server.invoke(binding, 'cuadros', args)
    await vi.waitFor(() => expect(deps.render).toHaveBeenCalledTimes(2))
    active = ''
    expect((await p).isError).toBe(true)
    expect(await readdir(join(dir, 'private'))).toEqual([])
  })
  it('cancelar mientras pregunta no instala', async () => {
    deps.pieces = () => ({ state: 'missing', missingBytes: 100 })
    deps.consent = vi.fn(
      (_b, signal) => new Promise<boolean>((done) => signal.addEventListener('abort', () => done(false), { once: true }))
    )
    const ac = new AbortController(),
      p = server.invoke(binding, 'cuadros', args, ac.signal)
    await vi.waitFor(() => expect(deps.consent).toHaveBeenCalled())
    ac.abort()
    expect((await p).isError).toBe(true)
    expect(deps.install).not.toHaveBeenCalled()
  })
})
describe('video: gráfica animada', () => {
  const grafica = { duracion: 10, escenas: [{ texto: 'Una idea.' }, { texto: 'Lazunox' }] }
  const frames = { grafica, formato: 'horizontal', segundos: [0, 5, 299 / 30] }
  const movie = { formato: 'horizontal', duracion: 10, fps: 30, nombre: 'Ideas' }

  it('solo ofrece grafica en cuadros y rechaza enviarla directamente al render', async () => {
    const tools = server.tools() as { name: string; inputSchema: { properties: Record<string, unknown> } }[]
    expect(tools.filter((t) => t.inputSchema.properties.grafica).map((t) => t.name)).toEqual(['cuadros'])
    const bad = await server.invoke(binding, 'render', { ...movie, composicion: args.composicion, grafica })
    expect(bad.isError).toBe(true)
    expect(text(bad)).toContain('no admitidos')
    expect(deps.render).not.toHaveBeenCalled()
  })

  it.each(['Chat', 'Code', 'Overdrive'])('%s crea una composición propia y la reutiliza al exportar', async (mode) => {
    const folder = mode === 'Code' ? { carpeta: root } : {}
    const chat = join(dir, 'chat')
    const scope = mode === 'Chat' ? join(chat, 'videos', createHashForTest('ses_abc')) : root
    if (mode === 'Chat') binding = { folder: '<sidecar>', chat: { directory: chat, activeSession: async () => 'ses_abc' } }
    if (mode === 'Code') binding = { folder: '<code>', code: { roots: () => [root] } }
    const preview = await server.invoke(binding, 'cuadros', { ...frames, ...folder })
    expect(preview.isError, text(preview)).toBeUndefined()
    const { composicion, duracion } = JSON.parse(text(preview))
    expect(composicion).toMatch(/^\.lazunox\/trabajo\/video\/composicion-[a-f0-9-]+\/index\.html$/)
    expect(duracion).toBe(grafica.duracion)
    expect(vi.mocked(deps.render).mock.lastCall![0]).toMatchObject({ width: 1920, height: 1080, times: frames.segundos })
    const source = await readFile(join(scope, composicion), 'utf8')
    expect(source).toContain('Una idea.')
    expect(source).toContain('window.lazunoxFrame')
    const asset = join(scope, dirname(composicion), 'assets', 'graphics.js')
    const library = await readFile(asset, 'utf8')
    expect(library).toContain('function drawRibbon')
    const render = await server.invoke(binding, 'render', { ...movie, ...folder, composicion })
    expect(render.isError, text(render)).toBeUndefined()
    expect(JSON.parse(text(render))).toMatchObject({ ruta: join(scope, 'Ideas.mp4'), duracion: 10 })
    expect(await readFile(join(scope, composicion), 'utf8')).toBe(source)
    expect(await readFile(asset, 'utf8')).toBe(library)
    expect(await readFile(join(root, args.composicion), 'utf8')).toBe('<html>composición</html>')
  })

  it('rechaza mezclas, escenas y tiempos inválidos antes de crear archivos o buscar medios', async () => {
    const chat = join(dir, 'chat')
    binding = { folder: '<sidecar>', chat: { directory: chat, activeSession: async () => 'ses_abc' } }
    deps.download = vi.fn()
    const invalid = [
      { html: '<html/>' },
      { archivos: { 'index.html': '<html/>' } },
      { composicion: args.composicion },
      { montaje: [{ foto: 'assets/foto.jpg', duracion: 2 }] },
      { fotos: [{ origen: 'https://example.org/foto.jpg', destino: 'assets/foto.jpg' }] },
      { grafica: { ...grafica, escenas: [] } },
      { segundos: [0, 10.01] },
      { segundos: [0, 1, 10.01, 3, 4, 5, 6, 7] },
      { audio: [{ origen: 'https://example.org/audio.mp3', inicio: 10 }] }
    ]
    for (const extra of invalid) {
      const response = await server.invoke(binding, 'cuadros', { ...frames, ...extra })
      expect(response.isError, JSON.stringify(extra)).toBe(true)
    }
    expect(await readdir(dir)).not.toContain('chat')
    expect(deps.render).not.toHaveBeenCalled()
    expect(deps.download).not.toHaveBeenCalled()
    expect(deps.consent).not.toHaveBeenCalled()
  })

  it.each(['Code', 'Overdrive'])('%s no acepta archivos libres ni con grafica ni sin ella', async (mode) => {
    const folder = mode === 'Code' ? { carpeta: root } : {}
    if (mode === 'Code') binding = { folder: '<code>', code: { roots: () => [root] } }
    for (const fields of [{ html: 'archivo' }, { archivos: { 'index.html': 'archivo' } }]) {
      for (const options of [frames, args]) {
        const response = await server.invoke(binding, 'cuadros', { ...folder, ...options, ...fields })
        expect(response.isError).toBe(true)
        expect(text(response)).toMatch(/html/)
      }
    }
    expect(await readdir(root)).toEqual(['promo'])
    expect(deps.render).not.toHaveBeenCalled()
  })

  it('usa audio de Chat solo en la sesión autorizada y rechaza exportar desde otra', async () => {
    const media = vi.fn(async () => Buffer.from('audio verificado en el worker'))
    let id = 'ses_abc'
    binding = { folder: '<sidecar>', chat: { directory: join(dir, 'chat'), activeSession: async () => id }, media }
    const audio = [{ origen: 'adjunto.wav', inicio: 1, volumen: 0.5 }]
    const preview = await server.invoke(binding, 'cuadros', { ...frames, audio })
    expect(preview.isError, text(preview)).toBeUndefined()
    expect(media).toHaveBeenCalledWith(id, 'adjunto.wav', 'audio')
    expect(vi.mocked(deps.render).mock.lastCall![0].audio?.[0]).toMatchObject({ inicio: 1, volumen: 0.5 })
    const { composicion } = JSON.parse(text(preview))
    id = 'ses_otra'
    expect((await server.invoke(binding, 'render', { ...movie, composicion })).isError).toBe(true)
    expect(deps.render).toHaveBeenCalledTimes(1)
  })
})

describe('video: narración local', () => {
  const voice = vi.mocked(synthesizeNarration)
  const narracion = [
    { inicio: 0, hasta: 4, texto: 'Una idea.' },
    { inicio: 5, hasta: 9, texto: 'Muchos pasos.' }
  ]
  const movie = { composicion: args.composicion, formato: 'vertical', duracion: 10, fps: 30, nombre: 'Ideas', narracion }
  const synth = async (lines: Parameters<typeof synthesizeNarration>[0]) =>
    lines.map(({ inicio, texto }) => ({
      track: { origen: 'voz-interna', inicio, desde: 0, rate: 1.16, volumen: 1, fundidoEntrada: 0, fundidoSalida: 0 },
      bytes: Buffer.from(texto)
    }))
  const withAudio = async (job: RenderJob) => ({ ...(await result(job)), audio: { codec: 'aac', duration: movie.duracion } })

  beforeEach(() => {
    voice.mockReset().mockImplementation(synth)
  })

  it('ofrece narracion solo en render y valida frases, límites y composición antes de sintetizar', async () => {
    const tools = server.tools() as { name: string; inputSchema: { properties: Record<string, unknown> } }[]
    expect(tools.filter((t) => t.inputSchema.properties.narracion).map((t) => t.name)).toEqual(['render'])
    expect((await server.invoke(binding, 'cuadros', { ...args, narracion })).isError).toBe(true)
    expect((await server.invoke(binding, 'render', { ...movie, narracion: [{ texto: 'Fin', inicio: 9, hasta: 11 }] })).isError).toBe(true)
    expect((await server.invoke(binding, 'render', { ...movie, composicion: 'ausente/index.html' })).isError).toBe(true)
    deps.download = vi.fn()
    const audio = Array(15).fill({ origen: 'https://example.org/musica.mp3' })
    const excess = await server.invoke(binding, 'render', { ...movie, audio })
    expect(text(excess)).toContain('16 pistas')
    expect(deps.download).not.toHaveBeenCalled()
    expect(voice).not.toHaveBeenCalled()
    expect(deps.render).not.toHaveBeenCalled()
  })

  it('mezcla la voz con el adjunto del video vertical sin exponerla como medio ni guardarla en la composición', async () => {
    const media = vi.fn(async () => Buffer.from('música'))
    binding = { folder: '<chat>', chat: { directory: join(dir, 'chat'), activeSession: async () => 'ses_video' }, media }
    const frame = await server.invoke(binding, 'cuadros', {
      formato: 'vertical',
      segundos: [0, 5],
      grafica: { duracion: 10, escenas: narracion.map(({ texto }) => ({ texto })) }
    })
    expect(frame.isError, text(frame)).toBeUndefined()
    expect(voice).not.toHaveBeenCalled()
    const { composicion } = JSON.parse(text(frame))
    const tracks: Buffer[] = []
    const render = vi.fn(async (job: RenderJob) => {
      for (const track of job.audio ?? []) tracks.push(await readFile(track.file))
      return withAudio(job)
    })
    deps.render = render
    const output = await server.invoke(binding, 'render', { ...movie, composicion, audio: [{ origen: 'musica.wav', volumen: 0.2 }] })
    expect(output.isError, text(output)).toBeUndefined()
    expect(JSON.parse(text(output))).toMatchObject({ audio: { codec: 'aac', duration: 10 }, fuentes: [] })
    expect(media).toHaveBeenCalledTimes(1)
    expect(media).toHaveBeenCalledWith('ses_video', 'musica.wav', 'audio')
    const [job] = render.mock.calls[0]!
    expect(voice).toHaveBeenCalledWith(expect.any(Array), job.work, expect.any(AbortSignal))
    expect(job.audio?.map((track) => track.inicio)).toEqual([0, 0, 5])
    expect(job.audio?.[1]).toMatchObject({ rate: 1.16 })
    expect(tracks.map((b) => b.toString())).toEqual(['música', 'Una idea.', 'Muchos pasos.'])
    expect(await readdir(deps.privateDir)).toEqual([])
  })

  it('computa el límite conjunto de medios incluyendo las voces', async () => {
    const bytes = Buffer.alloc(8 * 1024 * 1024)
    voice.mockImplementation(async (lines) => (await synth(lines)).map((item) => ({ ...item, bytes })))
    await writeFile(join(root, 'musica.wav'), 'audio')
    const lines = Array.from({ length: 12 }, (_, i) => ({ inicio: i * 4, hasta: i * 4 + 3, texto: 'Hola' }))
    const output = await server.invoke(binding, 'render', { ...movie, duracion: 48, narracion: lines, audio: [{ origen: 'musica.wav' }] })
    expect(text(output)).toContain('96 MiB')
    expect(deps.render).not.toHaveBeenCalled()
    expect(await readdir(deps.privateDir)).toEqual([])
  })

  it('«hablando de» sugiere locución en cuadros, pero no rechaza un MP4 mudo', async () => {
    binding.session = async () => 'ses_tema'
    binding.request = async () => 'Hazme un TikTok vertical hablando de música'
    const preview = await server.invoke(binding, 'cuadros', args)
    expect(JSON.parse(text(preview)).locucion).toContain('puede ser un video con voz')
    const silent = await server.invoke(binding, 'render', { ...movie, narracion: undefined })
    expect(text(silent)).not.toContain('Repite video_render con narracion')
  })

  it('reclama la pista si se pidió locución y el modelo omitió narracion, y admite una grabación del proyecto', async () => {
    binding.session = async () => 'ses_hablado'
    binding.request = async () => 'Hazme un TikTok vertical narrado sobre música'
    const preview = await server.invoke(binding, 'cuadros', args)
    expect(JSON.parse(text(preview)).locucion).toContain('video_render')
    const noVoice = { ...movie, narracion: undefined }
    const silent = await server.invoke(binding, 'render', noVoice)
    expect(silent.isError).toBe(true)
    expect(text(silent)).toContain('Repite video_render con narracion')
    expect(await readdir(root)).not.toContain('Ideas.mp4')
    deps.render = withAudio
    expect((await server.invoke(binding, 'render', noVoice)).isError).toBeUndefined()
    expect(voice).not.toHaveBeenCalled()
  })

  it('nunca publica un video mudo ni una narración incompleta', async () => {
    voice.mockResolvedValueOnce([])
    const incomplete = await server.invoke(binding, 'render', movie)
    expect(text(incomplete)).toContain('toda la narración')
    expect(deps.render).not.toHaveBeenCalled()
    const silent = await server.invoke(binding, 'render', movie)
    expect(text(silent)).toContain('no contiene la narración')
    expect(await readdir(root)).toEqual(['promo'])
    expect(await readdir(deps.privateDir)).toEqual([])
  })

  it('también detecta cifras ajenas en la voz y mantiene el bloqueo de una narración idéntica', async () => {
    binding.session = async () => 'ses_narracion'
    binding.request = async () => 'Haz un video hablado sobre el lanzamiento de nuestra tienda.'
    deps.render = withAudio
    const request = { ...movie, narracion: [{ texto: 'Descuento del 75%.', inicio: 0, hasta: 5 }] }
    const first = await server.invoke(binding, 'render', request)
    expect(first.isError).toBe(true)
    expect(text(first)).toContain('Dato que la persona no dio')
    expect(text(first)).toContain('en narración')
    const repeated = await server.invoke(binding, 'render', request)
    expect(repeated.isError).toBe(true)
    expect(text(repeated)).toContain('no cambió')
    const corrected = await server.invoke(binding, 'render', movie)
    expect(corrected.isError, text(corrected)).toBeUndefined()
  })

  it('interrumpe la síntesis con la operación y elimina los archivos temporales', async () => {
    voice.mockImplementation(
      (_lines, _work, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    )
    const ac = new AbortController()
    const render = server.invoke(binding, 'render', movie, ac.signal)
    await vi.waitFor(() => expect(voice).toHaveBeenCalled())
    ac.abort()
    expect(text(await render)).toContain('canceló')
    expect(deps.render).not.toHaveBeenCalled()
    expect(await readdir(deps.privateDir)).toEqual([])
  })
})

describe('video: Code, Chat y transporte MCP', () => {
  it('Code consulta los proyectos abiertos en cada llamada', async () => {
    let roots = [root]
    binding = { folder: '<code>', code: { roots: () => roots } }
    expect((await server.invoke(binding, 'cuadros', args)).isError).toBe(true)
    expect((await server.invoke(binding, 'cuadros', { ...args, carpeta: root })).isError).toBeUndefined()
    roots = []
    expect((await server.invoke(binding, 'cuadros', { ...args, carpeta: root })).isError).toBe(true)
  })
  it('Chat recupera solo la ruta abreviada de la vista previa vigente y comprueba el contenido', async () => {
    let id = 'ses_abc'
    let request = 'msg_original'
    const chat = join(dir, 'preview')
    binding = { folder: '<sidecar>', chat: { directory: chat, activeSession: async () => id }, request: async () => request }
    const preview = await server.invoke(binding, 'cuadros', { formato: 'vertical', segundos: [1], html: '<html>promo</html>' })
    const full = JSON.parse(text(preview)).composicion
    const short = full.slice('.lazunox/trabajo/video/'.length)
    const render = { composicion: short, formato: 'vertical', duracion: 15, fps: 30, nombre: 'Demo' }
    for (const composicion of [short, '.' + short]) {
      const out = await server.invoke(binding, 'render', { ...render, composicion })
      expect(JSON.parse(text(out))).toMatchObject({ composicion: full, composicionRecibida: composicion })
    }
    for (const extra of [{ formato: 'cuadrado' }, { composicion: '../' + short }, { composicion: 'composicion-aaa/index.html' }])
      expect((await server.invoke(binding, 'render', { ...render, ...extra })).isError).toBe(true)
    id = 'ses_other'
    expect((await server.invoke(binding, 'render', render)).isError).toBe(true)
    id = 'ses_abc'
    request = 'msg_other'
    expect((await server.invoke(binding, 'render', render)).isError).toBe(true)
    request = 'msg_original'
    await writeFile(join(chat, 'videos', createHashForTest(id), full), '<html>otro</html>')
    expect(text(await server.invoke(binding, 'render', render))).toContain('cambió')
    expect(deps.render).toHaveBeenCalledTimes(3)
  })
  it('distingue los parámetros de exportación enviados a la vista previa', async () => {
    const out = await server.invoke(binding, 'cuadros', { ...args, fps: 30, duracion: 15, nombre: 'Demo' })
    expect(out.isError).toBe(true)
    expect(text(out)).toContain('Reserva duracion, fps y nombre para video_render')
    expect(text(out)).toContain('data-duration')
    expect(text(out)).not.toContain('grafica.duracion')
    expect(deps.render).not.toHaveBeenCalled()
  })
  it('explica la causa real cuando falta la composición o la ruta no existe', async () => {
    binding = { folder: '<sidecar>', chat: { directory: join(dir, 'chat'), activeSession: async () => 'ses_abc' } }
    // Una llamada cortada por el límite de salida llega solo con formato: no es una ruta mal escrita.
    const cut = await server.invoke(binding, 'cuadros', { formato: 'vertical' })
    expect(cut.isError).toBe(true)
    expect(text(cut)).toContain('Falta la composición')
    expect(text(cut)).not.toContain('ruta relativa normal')
    expect(deps.render).not.toHaveBeenCalled()
    // Una ruta que no existe se nombra tal cual, en vez de culpar a archivos y permisos.
    binding = { folder: root }
    const missing = await server.invoke(binding, 'cuadros', { ...args, composicion: 'no-existe/index.html' })
    expect(missing.isError).toBe(true)
    expect(text(missing)).toContain('No existe la composición "no-existe/index.html"')
    expect(deps.render).not.toHaveBeenCalled()
  })
  it('Chat guarda html en una carpeta por conversación; rechaza sesión ambigua y html en Code', async () => {
    binding = { folder: '<sidecar>', chat: { directory: join(dir, 'chat'), activeSession: async () => 'ses_abc' } }
    const out = await server.invoke(binding, 'cuadros', { formato: 'vertical', segundos: [1], html: '<html>promo</html>' })
    expect(out.isError).toBeUndefined()
    expect(JSON.parse(text(out)).composicion).toMatch(/^\.lazunox\/trabajo\/video\/composicion-.+\/index.html$/)
    expect(JSON.parse(text(out)).cuadros[0]).toContain(join(dir, 'chat', 'videos'))
    expect(
      (await server.invoke(binding, 'cuadros', { formato: 'vertical', segundos: [1], html: 'x'.repeat(512 * 1024 + 1) })).isError
    ).toBe(true)
    binding.chat!.activeSession = async () => null
    expect((await server.invoke(binding, 'cuadros', args)).isError).toBe(true)
    expect((await server.invoke({ folder: root }, 'cuadros', { ...args, html: '<html>' })).isError).toBe(true)
  })
  it('Chat conserva el HTML con ocho instantes y devuelve las seis muestras reales en una sola llamada', async () => {
    const chat = join(dir, 'chat')
    binding = { folder: '<sidecar>', chat: { directory: chat, activeSession: async () => 'ses_abc' } }
    const html = '<html>Composición original</html>'
    const segundos = [4.4, 14.96, 0, 2.6, 6.4, 13.5, 11.2, 9]
    const out = await server.invoke(binding, 'cuadros', { formato: 'vertical', segundos, html })
    expect(out.isError).toBeUndefined()
    const preview = JSON.parse(text(out))
    expect(preview.segundosRevisados).toEqual([0, 2.6, 6.4, 9, 13.5, 14.96])
    expect(preview.muestreo).toContain('6 de 8')
    expect(preview.adjuntos).toMatchObject({ pedidos: 6, enviados: 6 })
    expect(preview.cuadros).toHaveLength(6)
    expect(preview.avisos).toEqual([])
    expect(deps.render).toHaveBeenCalledTimes(1)
    expect(vi.mocked(deps.render).mock.lastCall![0].times).toEqual(preview.segundosRevisados)
    expect(await readFile(join(chat, 'videos', createHashForTest('ses_abc'), preview.composicion), 'utf8')).toBe(html)
  })
  it.each([new VideoRenderError('sin_espacio'), Object.assign(Error('full'), { code: 'ENOSPC' })])(
    'si se agota el disco, conserva la composición sin pedir cambios de diseño',
    async (error) => {
      binding = { folder: '<sidecar>', chat: { directory: join(dir, 'disk'), activeSession: async () => 'ses_disk' } }
      deps.render = async () => {
        throw error
      }
      const response = await server.invoke(binding, 'cuadros', { formato: 'vertical', segundos: [1], html: '<b>texto</b>' })
      expect(response.isError).toBe(true)
      expect(text(response)).toContain('espacio en disco')
      expect(text(response)).toContain('misma composicion')
      expect(text(response)).not.toMatch(/cambios|Esqueleto/)
    }
  )
  // Ensayo lightning374, vista previa 190747: el worker ahora propone la corrección concreta del error.
  it('un error del script llega con su corrección y sin un esqueleto que invite a reescribir la pieza', async () => {
    binding = { folder: '<sidecar>', chat: { directory: join(dir, 'pista'), activeSession: async () => 'ses_pista' } }
    deps.render = async () => {
      throw parseRenderError({
        error: {
          code: 'no_inicializa',
          data: {
            console: 'index.html, línea 1, columna 2079. Uncaught TypeError: tl.label is not a function',
            pista: 'tl.label() no existe en GSAP 3. Usa tl.addLabel("nombre", segundos) y luego úsala como posición.'
          }
        }
      })
    }
    const response = await server.invoke(binding, 'cuadros', { formato: 'vertical', segundos: [1], html: '<b>texto</b>' })
    expect(response.isError).toBe(true)
    expect(text(response)).toContain('Corrección probable: tl.label() no existe en GSAP 3. Usa tl.addLabel')
    expect(text(response)).toContain('Conserva composicion')
    expect(text(response)).not.toContain('Esqueleto')
  })
  it('Chat devuelve la ruta tras un error y corrige solo fragmentos exactos del mismo HTML', async () => {
    const chat = join(dir, 'edit')
    binding = { folder: '<sidecar>', chat: { directory: chat, activeSession: async () => 'ses_edit' } }
    const first = { formato: 'vertical', segundos: [1], html: '<b>texto</b><script>const x = ;</script>' }
    deps.render = async () => {
      throw new VideoRenderError('no_inicializa', { console: 'index.html, línea 1, columna 31' })
    }
    const error = text(await server.invoke(binding, 'cuadros', first))
    const composicion = /Conserva composicion "([^"]+)"/.exec(error)?.[1]
    expect(composicion).toBeTruthy()
    expect(error).toContain('cambios')
    deps.render = vi.fn(result)
    const update = {
      ...args,
      composicion,
      cambios: [
        { antes: 'x = ;', despues: 'x = 1;' },
        { antes: 'texto', despues: 'Precio $&' }
      ]
    }
    const answer = await server.invoke(binding, 'cuadros', update)
    expect(JSON.parse(text(answer)).composicion).toBe(composicion)
    const path = join(chat, 'videos', createHash('sha256').update('ses_edit').digest('hex'), composicion!)
    const corrected = '<b>Precio $&</b><script>const x = 1;</script>'
    expect(await readFile(path, 'utf8')).toBe(corrected)
    for (const extra of [
      {
        cambios: [
          { antes: 'Precio', despues: 'Costo' },
          { antes: 'faltante', despues: 'x' }
        ]
      },
      { cambios: [{ antes: 'script', despues: 'X' }] },
      { cambios: [{ antes: 'x', despues: 'a'.repeat(8193) }] },
      { cambios: [] },
      { cambios: Array(13).fill(update.cambios[0]) },
      { cambios: [{ antes: 'Precio', despues: 'texto\0' }] },
      { composicion: undefined },
      { composicion: '../index.html' },
      { composicion: 'promo/index.html' },
      { html: first.html },
      { archivos: { 'index.html': first.html } }
    ])
      expect((await server.invoke(binding, 'cuadros', { ...update, ...extra })).isError).toBe(true)
    expect((await server.invoke({ folder: root }, 'cuadros', update)).isError).toBe(true)
    binding.chat!.activeSession = async () => 'ses_other'
    expect((await server.invoke(binding, 'cuadros', { ...update, cambios: [{ antes: 'Precio', despues: 'Costo' }] })).isError).toBe(true)
    expect(await readFile(path, 'utf8')).toBe(corrected)
    expect(deps.render).toHaveBeenCalledTimes(1)
  })

  it('Chat devuelve MP4 absoluto dentro del workspace: información y autorización del visor coinciden', async () => {
    const chat = join(dir, 'chat-workspace')
    binding = { folder: '<sidecar>', chat: { directory: chat, activeSession: async () => 'ses_chat' } }
    const preview = JSON.parse(
      text(await server.invoke(binding, 'cuadros', { formato: 'vertical', segundos: [1], html: '<html>promo</html>' }))
    )
    const out = await server.invoke(binding, 'render', {
      composicion: preview.composicion,
      formato: 'vertical',
      duracion: 15,
      fps: 30,
      nombre: 'Promo'
    })
    expect(out.isError).toBeUndefined()
    const video = JSON.parse(text(out))
    expect(isAbsolute(video.ruta)).toBe(true)
    expect(relative(chat, video.ruta).split(sep).join('/')).toMatch(/^videos\/[a-f0-9]{64}\/Promo\.mp4$/)
    expect(chatFilesInfo([chat], [video.ruta])).toEqual([expect.objectContaining({ path: video.ruta, canView: true, canOpen: true })])
    expect(assertNativeViewable([chat], video.ruta)).toBe(video.ruta)
    expect(chatFilesInfo([chat], [join(dir, 'project/Promo.mp4')])).toEqual([])
  })
  it('MCP autentica token, rechaza Origin y revoca ataduras anteriores', async () => {
    const { token, port } = await server.clientFor(binding)
    const url = `http://127.0.0.1:${port}/mcp`
    const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/list' }
    expect((await fetch(url, { method: 'POST', body: JSON.stringify(rpc) })).status).toBe(401)
    expect(
      (
        await fetch(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, Origin: 'http://evil.invalid' },
          body: JSON.stringify(rpc)
        })
      ).status
    ).toBe(403)
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...rpc, method: 'tools/call', params: { name: 'cuadros', arguments: args } })
    })
    expect((await response.json()).result.content.filter((i: { type: string }) => i.type === 'image')).toHaveLength(3)
    await server.clientFor({ folder: root })
    expect((await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(rpc) })).status).toBe(
      401
    )
    expect(server.tools()).toHaveLength(3)
  })
  it.skipIf(!macOnly)('copia sin seguir enlaces intermedios con O_NOFOLLOW_ANY', async () => {
    // El caso de enlace en un padre ya se rechaza en el recorrido; el flag cierra además la carrera en open.
    await symlink(join(root, 'promo'), join(root, 'padre'))
    expect((await server.invoke(binding, 'cuadros', { ...args, composicion: 'padre/index.html' })).isError).toBe(true)
  })
})

it('apagar video cierra también sockets TCP sin cabeceras y espera su limpieza', async () => {
  const { port } = await server.clientFor(binding)
  const socket = createConnection(port, '127.0.0.1')
  await once(socket, 'connect')
  socket.on('error', () => undefined) // cerrar una conexión sin HTTP puede terminar con ECONNRESET
  const closed = new Promise<void>((done) => socket.once('close', () => done()))
  await server.stop()
  await closed
  expect(socket.destroyed).toBe(true)
})

it('ambas descripciones enseñan el contrato obligatorio y qué hacer con los avisos', () => {
  for (const tool of (server.tools() as { name: string; description: string }[]).filter((tool) => tool.name !== 'musica_buscar')) {
    for (const key of [
      'data-composition-id',
      'data-width',
      'data-height',
      'data-duration',
      'window.__timelines.main',
      'GSAP local',
      'avisos'
    ])
      expect(tool.description).toContain(key)
  }
})
it('el contrato de cuadros recomienda de uno a seis instantes y permite muestrear hasta sesenta', () => {
  expect(server.tools()).toContainEqual(
    expect.objectContaining({
      name: 'cuadros',
      description: expect.stringContaining('pide de 1 a 6 instantes'),
      inputSchema: expect.objectContaining({
        properties: expect.objectContaining({
          segundos: { type: 'array', minItems: 1, maxItems: 60, items: { type: 'number', minimum: 0, maximum: 120 } }
        })
      })
    })
  )
})
it('devuelve los avisos, su segundo, cobertura y peso de imágenes sin bloquear la salida', async () => {
  deps.render = async (job) => ({
    ...(await result(job)),
    avisos: ['5 s: el texto "HORARIO" queda tapado por otro elemento'],
    cobertura: [{ segundo: 5, proporcion: 0.3 }]
  })
  const response = await server.invoke(binding, 'cuadros', args)
  expect(response.isError).toBeUndefined()
  expect(JSON.parse(text(response))).toMatchObject({
    avisos: [expect.stringContaining('5 s:')],
    cobertura: [{ segundo: 5, proporcion: 0.3 }],
    imagenesBytes: 3 * 4 * Math.ceil(png.length / 3)
  })
})
it('resume la cobertura solo tras comprobar cada muestra y distingue avisos de estructura de bloqueos', async () => {
  const cobertura = Array.from({ length: 200 }, (_, i) => ({ segundo: i / 10, proporcion: i === 71 ? 0.2 : 0.9 }))
  deps.render = async (job) => ({ ...(await result(job)), avisos: ['Revisión oficial (timeline_track_too_dense)'], cobertura })
  const response = () => server.invoke(binding, 'cuadros', args).then((r) => JSON.parse(text(r)))
  const clean = await response()
  expect(clean.muestrasAnalizadas).toBe(200)
  expect(clean.cobertura).toHaveLength(14)
  expect(clean.cobertura).toEqual(expect.arrayContaining([cobertura[0], cobertura[71], cobertura[199]]))
  expect(clean.accion).toContain('pasa a video_render')
  for (const sample of cobertura.slice(60, 85)) sample.proporcion = 0.2
  const blocked = await response()
  expect(blocked.avisos[0]).toContain('lienzo casi vacío')
  expect(blocked.accion).not.toContain('pasa a video_render')
})
it('el error de formato llega al modelo con esqueleto adaptado', async () => {
  const { VideoRenderError } = await import('./render-errors')
  deps.render = async () => {
    throw new VideoRenderError('formato_no_coincide', { width: 1920, height: 1080 })
  }
  const response = await server.invoke(binding, 'cuadros', args)
  expect(response.isError).toBe(true)
  expect(text(response)).toContain('1920×1080, pero pediste vertical (1080×1920)')
  expect(text(response)).toContain('data-composition-id="main"')
})

it('Chat crea escenas con archivos y permite actualizar solo un archivo conservando el resto', async () => {
  binding = { folder: '<chat>', chat: { directory: join(dir, 'chat'), activeSession: async () => 'ses_files' } }
  const preview = JSON.parse(
    text(
      await server.invoke(binding, 'cuadros', {
        formato: 'vertical',
        segundos: [1],
        archivos: {
          'index.html': '<html>root</html>',
          'compositions/uno.html': '<template>antes</template>',
          'assets/style.css': 'h1{color:red}'
        }
      })
    )
  )
  expect(preview.composicion).toContain('/index.html')
  const out = await server.invoke(binding, 'cuadros', {
    composicion: preview.composicion,
    formato: 'vertical',
    segundos: [1],
    archivos: { 'compositions/uno.html': '<template>después</template>' }
  })
  expect(out.isError).toBeUndefined()
  const render = vi.mocked(deps.render)
  expect(render).toHaveBeenCalledTimes(2)
  const actual = JSON.parse(text(out)).composicion
  const folder = join(dir, 'chat/videos', createHashForTest('ses_files'), actual, '..')
  expect(await readFile(join(folder, 'index.html'), 'utf8')).toBe('<html>root</html>')
  expect(await readFile(join(folder, 'compositions/uno.html'), 'utf8')).toContain('después')
  expect((await server.invoke(binding, 'cuadros', { formato: 'vertical', segundos: [1], archivos: { '../x.html': 'x' } })).isError).toBe(
    true
  )
  expect((await server.invoke({ folder: root }, 'cuadros', { ...args, archivos: { 'index.html': 'x' } })).isError).toBe(true)
})
function createHashForTest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}
it('fotos por ruta, id preparado o adjunto de Chat se copian a assets sin créditos; audio solo al temporal', async () => {
  await writeFile(join(root, 'foto.png'), png)
  const out = await server.invoke(binding, 'cuadros', { ...args, fotos: [{ origen: 'foto.png', destino: 'assets/foto.png' }] })
  expect(out.isError).toBeUndefined()
  expect(await readFile(join(root, 'promo/assets/foto.png'))).toEqual(png)
  expect(text(out)).not.toContain('credit')
  deps.photo = async () => null
  expect(
    (await server.invoke(binding, 'cuadros', { ...args, fotos: [{ origen: 'imagen:ajena', destino: 'assets/id.jpg' }] })).isError
  ).toBe(true)
  const jpg = Buffer.from('ffd8ffc0001108032004b003011100021100031100ffd9', 'hex')
  deps.photo = async (_root, _session, _chat, origin) =>
    origin === 'imagen:id'
      ? {
          bytes: jpg,
          ext: 'jpg',
          provenance: {
            origen: origin,
            urlFinal: 'https://example.org/photo',
            proveedor: 'Brave',
            uso: 'video',
            tipo: 'photo',
            sha256: 'a'.repeat(64)
          }
        }
      : null
  expect(
    (await server.invoke(binding, 'cuadros', { ...args, fotos: [{ origen: 'imagen:id', destino: 'assets/id.jpg' }] })).isError
  ).toBeUndefined()
  binding = {
    folder: '<chat>',
    chat: { directory: join(dir, 'chat'), activeSession: async () => 'ses_media' },
    media: async (_id, origin) => (origin === 'foto-adjunta' ? png : null)
  }
  const preview = await server.invoke(binding, 'cuadros', {
    formato: 'vertical',
    segundos: [1],
    archivos: { 'index.html': '<html/>' },
    fotos: [{ origen: 'foto-adjunta', destino: 'assets/persona.png' }]
  })
  expect(preview.isError).toBeUndefined()
  await writeFile(join(root, 'persona.wav'), 'se comprueba con ffprobe dentro del worker')
  const render = await server.invoke({ folder: root }, 'render', {
    composicion: 'promo/index.html',
    formato: 'vertical',
    duracion: 9,
    fps: 30,
    nombre: 'Audio',
    audio: [{ origen: 'persona.wav', desde: 1, hasta: 5, fundidoSalida: 0.4 }]
  })
  expect(render.isError).toBeUndefined()
  expect(vi.mocked(deps.render).mock.lastCall![0].audio?.[0]).toMatchObject({ desde: 1, hasta: 5, fundidoSalida: 0.4 })
  expect(await readdir(join(root, 'promo'))).not.toContain('audio-0')
})
it('publica hoja de contactos como imagen y rechaza una ruta de hoja ajena al worker', async () => {
  deps.render = async (job, signal) => {
    const output = await result(job)
    signal.throwIfAborted()
    const contactSheet = join(job.work, 'contactos.png')
    await writeFile(contactSheet, png)
    return { ...output, contactSheet }
  }
  const out = await server.invoke(binding, 'cuadros', args)
  expect(out.content.filter((c) => c.type === 'image')).toHaveLength(4)
  expect(JSON.parse(text(out)).hojaContactos).toMatch(/contactos.png$/)
  deps.render = async (job) => ({ ...(await result(job)), contactSheet: '/fuera.png' })
  expect((await server.invoke(binding, 'cuadros', args)).isError).toBe(true)
})
it('el transporte de video acepta archivos de Chat mayores de 1 MiB, con límites propios', async () => {
  const chatBinding = { folder: '<chat>', chat: { directory: join(dir, 'chat'), activeSession: async () => 'ses_body' } }
  const { port, token } = await server.clientFor(chatBinding)
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'cuadros',
        arguments: {
          formato: 'vertical',
          segundos: [1],
          archivos: { 'index.html': 'x'.repeat(400000), 'a.css': 'a'.repeat(400000), 'b.css': 'b'.repeat(400000) }
        }
      }
    })
  })
  expect(response.status).toBe(200)
  expect((await response.json()).result.isError).toBeUndefined()
})

it('la herramienta conserva el MP4 al cambiar nombre; nueva_version crea una salida aparte que se puede corregir', async () => {
  const render = { composicion: args.composicion, formato: 'vertical', duracion: 15, fps: 30, nombre: 'Original' }
  const first = JSON.parse(text(await server.invoke(binding, 'render', render)))
  const changed = await server.invoke(binding, 'render', { ...render, nombre: 'Original-alegre' })
  expect(changed.isError).toBeUndefined()
  expect(JSON.parse(text(changed)).ruta).toBe(first.ruta)
  const apart = JSON.parse(text(await server.invoke(binding, 'render', { ...render, nueva_version: true })))
  expect(apart.ruta).not.toBe(first.ruta)
  expect(JSON.parse(text(await server.invoke(binding, 'render', { ...render, nombre: 'Corrección' }))).ruta).toBe(apart.ruta)
  expect((await readdir(root)).filter((p) => p.endsWith('.mp4'))).toHaveLength(2)
  expect((await server.invoke(binding, 'render', { ...render, nueva_version: 'true' })).isError).toBe(true)
})
it('dos renders de Chat con mismo nombre y misma composición publican imágenes y reemplazan el mismo MP4', async () => {
  binding = { folder: '<chat>', chat: { directory: join(dir, 'chat'), activeSession: async () => 'ses_repeat' } }
  const preview = JSON.parse(text(await server.invoke(binding, 'cuadros', { formato: 'vertical', segundos: [0], html: '<html/>' })))
  const render = { composicion: preview.composicion, formato: 'vertical', duracion: 15, fps: 30, nombre: 'Promo' }
  const first = await server.invoke(binding, 'render', render)
  const second = await server.invoke(binding, 'render', render)
  expect(second.isError).toBeUndefined()
  expect(JSON.parse(text(first)).ruta).toBe(JSON.parse(text(second)).ruta)
  expect(second.content.filter((c) => c.type === 'image')).toHaveLength(3)
})
it('cancelar la espera de consentimiento informa cancelación, sin atribuir una respuesta a la persona', async () => {
  deps.pieces = () => ({ state: 'missing', missingBytes: 100 })
  const ac = new AbortController()
  deps.consent = async () => {
    ac.abort()
    return false
  }
  const out = text(await server.invoke(binding, 'cuadros', args, ac.signal))
  expect(out).toContain('canceló')
  expect(out).not.toContain('Ahora no')
  expect(deps.install).not.toHaveBeenCalled()
})
it('una revisión vuelve a ejecutar el worker con los bytes nuevos; no reutiliza movimiento', async () => {
  deps.render = vi.fn(async (job) => ({
    ...(await result(job)),
    movimiento: {
      porcentajeQuieto: (await readFile(job.composition, 'utf8')).includes('nuevo') ? 0 : 50,
      tramos: [],
      intervalo: 0.25,
      aviso: null
    }
  }))
  expect(JSON.parse(text(await server.invoke(binding, 'cuadros', args))).movimiento.porcentajeQuieto).toBe(50)
  await writeFile(join(root, 'promo/index.html'), '<html>nuevo</html>')
  expect(JSON.parse(text(await server.invoke(binding, 'cuadros', args))).movimiento.porcentajeQuieto).toBe(0)
  expect(deps.render).toHaveBeenCalledTimes(2)
})

it('la misma conversación conserva su salida al renovar la atadura del motor', async () => {
  const directory = join(dir, 'chat')
  binding = { folder: '<chat>', chat: { directory, activeSession: async () => 'ses_rebind' } }
  const preview = JSON.parse(text(await server.invoke(binding, 'cuadros', { formato: 'vertical', segundos: [0], html: '<html/>' })))
  const render = { composicion: preview.composicion, formato: 'vertical', duracion: 15, fps: 30, nombre: 'Promo' }
  const first = JSON.parse(text(await server.invoke(binding, 'render', render)))
  const rebound = { folder: '<chat>', chat: { directory, activeSession: async () => 'ses_rebind' } }
  const second = JSON.parse(text(await server.invoke(rebound, 'render', { ...render, nombre: 'Otro-nombre' })))
  expect(second.ruta).toBe(first.ruta)
})

it('pone los avisos graves primero y bloquea la primera entrega', async () => {
  deps.render = async (job) => ({
    ...(await result(job)),
    avisos: ['Revisión oficial: estructura', '5.3 s: texto tapado', '5.4 s: cuadro casi vacío']
  })
  const r = JSON.parse(
    text(
      await server.invoke(binding, 'render', {
        composicion: args.composicion,
        formato: 'vertical',
        duracion: 15,
        fps: 30,
        nombre: 'Avisos'
      })
    )
  )
  expect(Object.keys(r)[0]).toBe('avisos')
  // Orden de atención: visibilidad (cuadro vacío) antes que superposición; ambos bloqueantes antes que la estructura.
  expect(r.avisos.slice(0, 2)).toEqual(['5.4 s: cuadro casi vacío', '5.3 s: texto tapado'])
  expect(r.avisos[2]).toContain('estructura')
  expect(r.accion).toContain('Corrige')
  expect(r.accion).toBe('Corrige y vuelve a llamar a video_render')
})
it('declara explícitamente toda imagen que inesperadamente supera el tope; no finge revisión completa', async () => {
  deps.render = async (job) => {
    const r = await result(job)
    await writeFile(r.images[1], Buffer.concat([png, Buffer.alloc(300000)]))
    return r
  }
  const r = await server.invoke(binding, 'cuadros', args)
  const info = JSON.parse(text(r))
  expect(info.adjuntos).toMatchObject({ pedidos: 3, enviados: 2 })
  expect(info.adjuntos.noAdjuntados).toHaveLength(1)
  expect(info.avisos[0]).toContain('NO SE ADJUNTÓ')
  expect(info.avisos[0]).toContain('No afirmes haberla revisado visualmente')
  expect(r.content.filter((c) => c.type === 'image')).toHaveLength(2)
})

describe('F8-B338: la app obliga a corregir y conserva la nota', () => {
  const render = { composicion: 'promo/index.html', formato: 'vertical', duracion: 15, fps: 30, nombre: 'Promo' }
  const warning = '1–4 s: el texto "Horario" se sale de su caja [#horario]'
  it('repetir sin cambiar el proyecto queda bloqueado incluso si cambia la atadura o el nombre', async () => {
    binding.session = async () => 'ses_gate'
    deps.render = async (job) => ({ ...(await result(job)), avisos: [warning] })
    const first = await server.invoke(binding, 'render', render)
    expect(first.isError).toBe(true)
    expect(text(first)).toContain('Corrige y vuelve a llamar a video_render')
    expect(await readdir(root)).not.toContain('Promo.mp4')
    const repeated = await server.invoke({ ...binding }, 'render', { ...render, nombre: 'Otro' })
    expect(repeated.isError).toBe(true)
    expect(text(repeated)).toContain('La composición no cambió')
    expect(await readdir(root)).not.toContain('Otro.mp4')
    await writeFile(join(root, 'promo/index.html'), '<html><p style="font-size:32px">Horario</p></html>')
    const second = JSON.parse(text(await server.invoke({ ...binding }, 'render', render)))
    expect(second.avisosSinCorregir).toEqual([warning])
    const third = JSON.parse(text(await server.invoke({ ...binding }, 'render', { ...render, nombre: 'Otro', aceptar_avisos: true })))
    expect(third.ruta).toBe(second.ruta)
    const { readVideoWarnings } = await import('./review-store')
    expect(await readVideoWarnings(second.ruta)).toEqual([warning])
    deps.render = result
    const clean = await server.invoke(binding, 'render', render)
    expect(clean.isError).toBeUndefined()
    expect(await readVideoWarnings(second.ruta)).toEqual([])
  })
  it('aceptar_avisos publica desde el primer intento y mantiene la nota', async () => {
    deps.render = async (job) => ({ ...(await result(job)), avisos: [warning] })
    const accepted = await server.invoke(binding, 'render', { ...render, aceptar_avisos: true })
    expect(accepted.isError).toBeUndefined()
    expect(JSON.parse(text(accepted)).avisosSinCorregir).toEqual([warning])
    expect((await server.invoke(binding, 'render', { ...render, aceptar_avisos: 'sí' })).isError).toBe(true)
  })
  it('una composición limpia pasa a la primera y otra composición mantiene su propio contador', async () => {
    expect((await server.invoke(binding, 'render', render)).isError).toBeUndefined()
    deps.render = async (job) => ({ ...(await result(job)), avisos: [warning] })
    expect((await server.invoke(binding, 'render', render)).isError).toBe(true)
    await mkdir(join(root, 'otra'))
    await writeFile(join(root, 'otra/index.html'), '<html>Otra composición</html>')
    expect((await server.invoke(binding, 'render', { ...render, composicion: 'otra/index.html' })).isError).toBe(true)
  })
  it('datos visibles y música se comprueban con el pedido; cuadros no consume intentos', async () => {
    binding.session = async () => 'ses_content'
    binding.request = async () => 'Una promo para mi cafetería de 8 a 20 h'
    deps.render = async (job) => ({ ...(await result(job)), avisos: ['@video-text:"ABRIMOS CADA DÍA" [#dias]'] })
    const preview = await server.invoke(binding, 'cuadros', args)
    expect(preview.isError).toBeUndefined()
    const first = await server.invoke(binding, 'render', render)
    expect(first.isError).toBe(true)
    expect(text(first)).toContain('Dato que la persona no dio')
    expect(text(first)).toContain('sin pista de audio')
  })
})

it('cobertura inferior al 45 % durante más de 2 s bloquea el primer MP4', async () => {
  deps.render = async (job) => ({
    ...(await result(job)),
    cobertura: Array.from({ length: 13 }, (_, i) => ({ segundo: i / 4, proporcion: 0.4 }))
  })
  const response = await server.invoke(binding, 'render', {
    composicion: args.composicion,
    formato: 'vertical',
    duracion: 15,
    fps: 30,
    nombre: 'Vacío'
  })
  expect(response.isError).toBe(true)
  expect(text(response)).toContain('0–3 s: lienzo casi vacío')
})
it.each(['Una promo sin música', 'Un reel mudo'])('respeta la petición de silencio: %s', async (request) => {
  binding.session = async () => 'ses_silence'
  binding.request = async () => request
  const response = await server.invoke(binding, 'render', {
    composicion: args.composicion,
    formato: 'vertical',
    duracion: 15,
    fps: 30,
    nombre: 'Mudo'
  })
  expect(response.isError).toBeUndefined()
  expect(JSON.parse(text(response)).avisosSinCorregir).toEqual([])
})
it('los archivos humanos respaldan datos pero no pueden cambiar la indicación de música', async () => {
  const { videoRequest } = await import('./request')
  const session = 'ses_humanfiles',
    request = 'msg_human'
  await videoRequest({ baseUrl: 'http://127.0.0.1:1', authorization: 'test' }, root, session, async () =>
    Response.json([
      {
        info: { id: request, role: 'user', sessionID: session, time: { created: 1 } },
        parts: [
          { type: 'text', text: 'Un video para anunciar mi cafetería' },
          { type: 'file', url: 'data:text/plain;base64,' + Buffer.from('Todos los días. Sin música.').toString('base64') }
        ]
      }
    ])
  )
  binding.session = async () => session
  binding.request = async () => request
  deps.render = async (job) => ({ ...(await result(job)), avisos: ['@video-text:"Todos los días" [#dias]'] })
  const response = await server.invoke(binding, 'render', {
    composicion: args.composicion,
    formato: 'vertical',
    duracion: 15,
    fps: 30,
    nombre: 'Promo'
  })
  expect(response.isError).toBe(true)
  expect(text(response)).toContain('sin pista de audio')
  expect(text(response)).not.toContain('Dato que la persona no dio')
})

it.each([null, 'msg_unknown'])('evidencia desconocida (%s) no bloquea ni publica acusaciones', async (request) => {
  binding.session = async () => 'ses_unknown'
  binding.request = async () => request
  deps.render = async (job) => ({ ...(await result(job)), avisos: ['@video-text:"Av. Siempre Viva 742" (5–11 s) [#datos]'] })
  const response = await server.invoke(binding, 'render', {
    composicion: args.composicion,
    formato: 'vertical',
    duracion: 15,
    fps: 30,
    nombre: 'Sin acusar'
  })
  expect(response.isError).toBeUndefined()
  expect(JSON.parse(text(response)).avisosSinCorregir).toEqual([])
  expect(text(response)).not.toContain('Dato que la persona no dio')
})
it('Overdrive con cuadros voluminosos acepta horario/dirección y sigue bloqueando días inventados', async () => {
  const { overdriveEngine } = await import('./fixtures/overdrive')
  const { videoRequest } = await import('./request')
  const { activeDocumentSession } = await import('../documents/mcp-server')
  const connection = { baseUrl: 'http://127.0.0.1:1', authorization: 'test' }
  const fetcher = overdriveEngine('ses_overdriveRender', root)
  binding.session = async () => activeDocumentSession(connection, root, fetcher)
  binding.request = async (_root, session) => videoRequest(connection, root, session, fetcher)
  let visible = 'Av. Siempre Viva 742. Abrimos de 8:00 a 20:00'
  deps.render = async (job) => ({
    ...(await result(job)),
    audio: { codec: 'aac', duration: 15 },
    avisos: ['@video-text:' + JSON.stringify(visible) + ' (5–11 s) [#datos]']
  })
  const render = { composicion: args.composicion, formato: 'vertical', duracion: 15, fps: 30, nombre: 'Cafetería' }
  expect((await server.invoke(binding, 'render', render)).isError).toBeUndefined()
  visible = 'Todos los días de 8:00 a 20:00'
  const invented = await server.invoke(binding, 'render', render)
  expect(invented.isError).toBe(true)
  expect(text(invented)).toContain('Dato que la persona no dio')
})

it('una consulta perdida al motor no tira un render; una respuesta distinta o el silencio seguido, sí', async () => {
  const run = async (sessions: (string | null)[], requests: (string | null)[] = []) => {
    const next = (list: (string | null)[], rest: string) => async () => (list.length ? list.shift()! : rest)
    binding = {
      folder: root,
      session: next(['ses_viva', ...sessions], 'ses_viva'),
      request: next(['msg_pedido', ...requests], 'msg_pedido')
    }
    deps.render = async (job, signal) => {
      await new Promise((resolve) => setTimeout(resolve, 60))
      if (signal.aborted) throw new Error('El video se canceló.')
      return result(job)
    }
    const response = await server.invoke(binding, 'cuadros', { composicion: args.composicion, formato: 'vertical', segundos: [1] })
    return response.isError ? text(response) : 'entregado'
  }
  expect(await run([null, null])).toBe('entregado')
  expect(await run([], [null, null])).toBe('entregado')
  expect(await run(['ses_otra'])).toContain('se canceló')
  expect(await run(Array.from({ length: 50 }, () => null))).toContain('se canceló')
  expect(await run([], [null, null, null])).toContain('No se pudo confirmar el pedido')
  expect(await run([], ['msg_correccion'])).toContain('El pedido cambió')
})

describe('si el pedido no se pudo leer al empezar', () => {
  const pedido = 'Haz un video de mi tienda, sin inventar precios y sin música'
  let calls: number
  const call = async (name: 'cuadros' | 'render', misses: number, avisos = ['@video-text:"Precio $99" (0–3 s) [#price]']) => {
    calls = 0
    binding.session = async () => 'ses_sinlectura'
    binding.request = async () => (++calls <= misses ? null : pedido)
    deps.render = vi.fn(async (job) => ({ ...(await result(job)), textos: ['Precio $99'], avisos }))
    const video = { composicion: args.composicion, formato: 'vertical' }
    const response = await server.invoke(
      binding,
      name,
      name === 'cuadros' ? { ...video, segundos: [1] } : { ...video, duracion: 15, fps: 30, nombre: 'Tienda' }
    )
    return { response, reply: JSON.parse(text(response)) }
  }

  it('lo vuelve a leer al terminar y detecta el precio inventado', async () => {
    for (const misses of [0, 2, 3]) {
      const { reply } = await call('cuadros', misses)
      expect(reply.avisos, String(misses)).toEqual([expect.stringContaining('Dato que la persona no dio: "Precio $99"')])
      expect(reply).not.toHaveProperty('revisionParcial')
    }
    expect((await call('render', 3)).response.isError).toBe(true)
  })

  it('si sigue sin leerse lo dice, no da la pieza por limpia ni espera más', async () => {
    const { reply } = await call('cuadros', Infinity)
    // Tres consultas al empezar y una sola al terminar.
    expect(calls).toBe(4)
    expect(reply.avisos).toEqual([])
    expect(reply.accion).toMatch(/^Revisión parcial: la app no pudo leer el pedido\./)
    expect(reply.revisionParcial).toContain('No se pudo leer el texto del pedido')
    expect(JSON.stringify(reply)).not.toMatch(/sin bloqueos/i)

    for (const avisos of [undefined, ['Revisión oficial: estructura']]) {
      const { response, reply: mp4 } = await call('render', Infinity, avisos)
      expect(response.isError).toBeUndefined()
      expect(mp4.accion).toContain('dile que la app no pudo comparar sus datos con el pedido')
      expect(mp4.revisionParcial).toContain('Díselo a la persona al entregar.')
      expect(JSON.stringify(mp4)).not.toMatch(/(?:sin|no tiene) bloqueos/i)
    }
  })

  it('un error al volver a preguntar también queda como revisión parcial', async () => {
    binding.session = async () => 'ses_sinlectura'
    binding.request = async () => {
      throw new Error('motor caído')
    }
    const response = await server.invoke(binding, 'cuadros', { ...args, segundos: [1] })
    expect(JSON.parse(text(response)).revisionParcial).toContain('No se pudo leer el texto del pedido')
  })

  it('un identificador sin contenido legible tampoco cuenta como versión limpia', async () => {
    binding.session = async () => 'ses_sinlectura'
    binding.request = async () => 'msg_sincontenido'
    for (let n = 1; n <= 3; n++) {
      await writeFile(join(root, 'promo/index.html'), `<html>${n}</html>`)
      const reply = JSON.parse(text(await server.invoke(binding, 'cuadros', { ...args, segundos: [1] })))
      expect(reply.accion).toMatch(/^Revisión parcial/)
      expect(reply.revisionParcial).toContain('No se pudo leer el texto del pedido')
      expect(JSON.stringify(reply)).not.toMatch(/sin bloqueos/i)
    }
  })

  it('el render aplica los mismos retoques que la vista previa que recuperó el pedido', async () => {
    await call('cuadros', 3, [])
    const seen = vi.mocked(deps.render).mock.calls[0]![0].refinement
    await call('render', 0, [])
    expect(vi.mocked(deps.render).mock.calls[0]![0].refinement).toEqual(seen)
  })

  it('sin una conversación a la que preguntar no hay consultas ni nota', async () => {
    const response = await server.invoke({ folder: root }, 'cuadros', { ...args, segundos: [1] })
    expect(JSON.parse(text(response))).not.toHaveProperty('revisionParcial')
  })
})

it('dice qué dato del pedido falta en pantalla y no impide exportar', async () => {
  let textos = ['2 kilos de tomate a $1.990']
  deps.render = vi.fn(async (job) => ({ ...(await result(job)), avisos: [], textos }))
  binding = {
    folder: '<sidecar>',
    chat: { directory: join(dir, 'falta'), activeSession: async () => 'ses_falta' },
    request: async () => 'video para la verduleria Don Tito, tomate a $1.990, sin musica'
  }
  const call = async (name: 'cuadros' | 'render', input: object): Promise<Record<string, unknown>> => {
    const response = await server.invoke(binding, name, { formato: 'vertical', ...input })
    expect(response.isError).toBeUndefined()
    return JSON.parse(text(response))
  }
  const first = await call('cuadros', { segundos: [1], html: '<html>uno</html>' })
  expect(first.avisos).toEqual([expect.stringContaining('El pedido menciona "Don Tito"')])
  expect(first.accion).toContain('"Don Tito" viene en el pedido y no aparece escrito')
  expect(first).not.toHaveProperty('textos')
  await call('render', { composicion: first.composicion, duracion: 15, fps: 30, nombre: 'Oferta' })
  // Un render rechazado en Chat devuelve el texto exacto de la composición que hay que corregir.
  binding.request = async () => 'video de zapatos'
  deps.render = async (job) => ({ ...(await result(job)), avisos: ['5.4 s: cuadro casi vacío'], textos })
  const rejected = await server.invoke(binding, 'render', {
    formato: 'vertical',
    composicion: first.composicion,
    duracion: 15,
    fps: 30,
    nombre: 'Otra'
  })
  expect(rejected.isError).toBe(true)
  expect(text(rejected)).toContain('"htmlDePartida":"<html>uno</html>"')
  binding.request = async () => 'video para la verduleria Don Tito, tomate a $1.990, sin musica'
  deps.render = async (job) => ({ ...(await result(job)), avisos: [], textos })
  textos = ['Verdulería Don Tito', '2 kilos de tomate a $1.990']
  const second = await call('cuadros', { segundos: [1], html: '<html>dos</html>' })
  expect(second.avisos).toEqual([])
  expect(second.accion).toMatch(/^Sin bloqueos técnicos\. /)
})

it('compara los intentos del mismo pedido, manda volver a la mejor versión y no cuenta la exportación como repetición', async () => {
  const warnings: Record<string, string[]> = {
    uno: ['5.4 s: cuadro casi vacío'],
    dos: ['5.4 s: cuadro casi vacío', '5.3 s: el texto "Hola" queda tapado por otro elemento (#b) [#a]'],
    tres: []
  }
  deps.render = vi.fn(async (job) => {
    const html = await readFile(job.composition, 'utf8')
    return { ...(await result(job)), avisos: warnings[Object.keys(warnings).find((k) => html.includes(k))!] }
  })
  binding = {
    folder: '<sidecar>',
    chat: { directory: join(dir, 'ciclo'), activeSession: async () => 'ses_ciclo' },
    request: async () => 'Un video para presentar mi taller'
  }
  const preview = async (html: string) =>
    JSON.parse(text(await server.invoke(binding, 'cuadros', { formato: 'vertical', segundos: [1], html })))
  const first = await preview('<html>uno</html>')
  expect(first.progreso).toMatchObject({ intento: 1, estado: 'primero', detener: false })
  const second = await preview('<html>dos</html>')
  expect(second.progreso).toMatchObject({ intento: 2, estado: 'empeora', mejor: { intento: 1, composicion: first.composicion } })
  // En Chat la versión anterior se corrige con cambios sobre su ruta: el modelo no puede leer archivos.
  expect(second.accion).toContain('no supera a la del intento 1')
  expect(second.accion).toContain(`composicion "${first.composicion}" y cambios`)
  // Por eso la app le devuelve su texto exacto, solo cuando manda partir de ella.
  expect(second.htmlDePartida).toBe('<html>uno</html>')
  expect(second.accion).toContain('htmlDePartida')
  expect(second.progreso).not.toHaveProperty('volverA')
  expect(first).not.toHaveProperty('htmlDePartida')
  const third = await preview('<html>tres</html>')
  expect(third.progreso).toMatchObject({ intento: 3, estado: 'mejora' })
  // Sin bloqueos, el siguiente paso es exportar: la comparación no lo sustituye.
  expect(third.accion).toContain('Sin bloqueos técnicos')
  const mp4 = JSON.parse(
    text(
      await server.invoke(binding, 'render', {
        composicion: third.composicion,
        formato: 'vertical',
        duracion: 15,
        fps: 30,
        nombre: 'Ciclo'
      })
    )
  )
  expect(mp4.progreso).toBeUndefined()
  // Tampoco cuenta exportar una versión revisada antes que la última.
  const old = JSON.parse(
    text(
      await server.invoke(binding, 'render', {
        composicion: first.composicion,
        formato: 'vertical',
        duracion: 15,
        fps: 30,
        nombre: 'Viejo'
      })
    )
  )
  expect(old.progreso).toBeUndefined()
  expect(JSON.stringify(mp4)).not.toContain('idéntica')
  expect(mp4.ruta).toBeTruthy()
})

describe('orden de entrega de la app y bloqueo por pedido', () => {
  const vacio = ['5.4 s: cuadro casi vacío']
  const exportar = (composicion: string, nombre = 'Pieza') =>
    server.invoke(binding, 'render', { composicion, formato: 'vertical', duracion: 15, fps: 30, nombre })
  const chat = (id: string) => {
    deps.render = vi.fn(async (job) => {
      const html = await readFile(job.composition, 'utf8')
      return { ...(await result(job)), avisos: html.includes('vacio') ? vacio : [] }
    })
    binding = {
      folder: '<sidecar>',
      chat: { directory: join(dir, id), activeSession: async () => 'ses_' + id },
      request: async () => 'msg_' + id
    }
    return async (html: string) => JSON.parse(text(await server.invoke(binding, 'cuadros', { formato: 'vertical', segundos: [1], html })))
  }

  it('en Chat un html nuevo sin composicion no reinicia el bloqueo: el segundo render corregido sale con la nota', async () => {
    const preview = chat('nuevo')
    const a = await preview('<html>vacio a</html>')
    const blocked = await exportar(a.composicion)
    expect(blocked.isError).toBe(true)
    const b = await preview('<html>vacio b</html>')
    expect(b.composicion).not.toBe(a.composicion)
    const delivered = await exportar(b.composicion)
    expect(delivered.isError, text(delivered)).toBeUndefined()
    expect(JSON.parse(text(delivered)).avisosSinCorregir).toEqual(vacio)
  })

  it('exporta sin aceptar_avisos solo la versión exacta que la app ordenó entregar', async () => {
    const preview = chat('orden')
    const first = await preview('<html>vacio 1</html>')
    for (let n = 2; n <= 5; n++) expect((await preview(`<html>vacio ${n}</html>`)).progreso.detener).toBe(false)
    // Antes de la orden, la misma exportación se bloquea y repetirla idéntica también.
    expect((await exportar(first.composicion)).isError).toBe(true)
    expect(text(await exportar(first.composicion))).toContain('no cambió')
    const sixth = await preview('<html>vacio 6</html>')
    expect(sixth.progreso.detener).toBe(true)
    expect(sixth.accion).toContain(`composicion "${first.composicion}"`)
    // Tras la orden, esa misma versión (misma huella) sale con sus avisos pendientes y una nota para la persona.
    const delivered = await exportar(first.composicion)
    expect(delivered.isError, text(delivered)).toBeUndefined()
    const info = JSON.parse(text(delivered))
    expect(info.ruta).toBeTruthy()
    expect(info.avisosSinCorregir).toEqual(vacio)
    expect(info.pendiente).toContain('avisos quedan pendientes')
  })

  it('en un proyecto que reescribe index.html en su raíz, la orden vale para la versión que queda en disco', async () => {
    // Caso real: la mejor era la 5, la 6 la había sobrescrito y la app rechazó una y otra vez la exportación que ella misma pidió.
    const project = join(root, 'proyecto-raiz')
    await mkdir(project, { recursive: true })
    binding = { folder: project, session: async () => 'ses_raiz', request: async () => 'msg_raiz' }
    const texts = ['vacio', 'vacio', 'vacio', 'vacio', 'vacio', 'vacio']
    deps.render = async (job) => {
      const html = await readFile(job.composition, 'utf8')
      return { ...(await result(job)), avisos: html.includes('peor') ? [...vacio, '2 s: texto tapado por otro elemento [#a]'] : vacio }
    }
    let last: { progreso: { detener: boolean }; accion: string } | undefined
    for (const [n, body] of texts.entries()) {
      await writeFile(join(project, 'index.html'), `<html>${body} ${n}${n === 5 ? ' peor' : ''}</html>`)
      const response = await server.invoke(binding, 'cuadros', { composicion: 'index.html', formato: 'vertical', segundos: [1] })
      expect(response.isError, text(response)).toBeUndefined()
      last = JSON.parse(text(response))
    }
    expect(last!.progreso.detener).toBe(true)
    expect(last!.accion).toContain('entrega la versión actual (intento 6, index.html)')
    // La app dejó sus cuadros bajo la raíz: su contenido cambia en cada revisión.
    const [frames] = (await readdir(join(project, '.lazunox/trabajo/video'))).filter((n) => /^[0-9a-f]{16}$/.test(n))
    await writeFile(join(project, '.lazunox/trabajo/video', frames!, 'cuadro-9.png'), 'otra revisión')
    // Los cuadros que la app acaba de guardar bajo la raíz no cambian la huella de la composición.
    const render = { composicion: 'index.html', formato: 'vertical', duracion: 15, fps: 30, nombre: 'Historia' }
    const delivered = await server.invoke(binding, 'render', render)
    expect(delivered.isError, text(delivered)).toBeUndefined()
    expect(JSON.parse(text(delivered)).pendiente).toContain('avisos quedan pendientes')
    // Es la versión ya revisada, no un séptimo intento.
    expect(JSON.parse(text(delivered))).not.toHaveProperty('progreso')
  })

  it('la orden no desbloquea otra versión ni otro pedido', async () => {
    const preview = chat('ajena')
    const first = await preview('<html>vacio 1</html>')
    for (let n = 2; n <= 6; n++) await preview(`<html>vacio ${n}</html>`)
    const other = await preview('<html>vacio 7</html>')
    // La séptima no es la señalada: es un primer render de este pedido y se bloquea.
    expect((await exportar(other.composicion)).isError).toBe(true)
    expect(text(await exportar(other.composicion))).toContain('no cambió')
    binding.request = async () => 'msg_otro_pedido'
    expect((await exportar(first.composicion)).isError).toBe(true)
  })
})

describe('mismos retoques en la vista previa y en el MP4', () => {
  it('el render de la versión revisada reutiliza sus retoques aunque añada música, y una corrección no los pierde', async () => {
    const { videoRequest } = await import('./request')
    const session = 'ses_retoques'
    const messages: string[] = []
    const ask = async (text: string) => {
      messages.push(text)
      const list = messages.map((t, i) => ({
        info: { id: `msg_retoque${i}`, role: 'user', sessionID: session, time: { created: i + 1 } },
        parts: [{ type: 'text', text: t }]
      }))
      return (await videoRequest({ baseUrl: 'http://127.0.0.1:1', authorization: 'test' }, root, session, async () => Response.json(list)))!
    }
    let request = await ask('Crea un video vertical del ciclo del agua, sin voz')
    binding.session = async () => session
    binding.request = async () => request
    const jobs: RenderJob[] = []
    deps.render = async (job) => {
      jobs.push(job)
      return { ...(await result(job)), audio: job.audio?.length ? { codec: 'aac', duration: 15 } : undefined }
    }
    await writeFile(join(root, 'musica.wav'), 'audio')
    const render = { composicion: args.composicion, formato: 'vertical', duracion: 15, fps: 30, nombre: 'Agua' }
    expect((await server.invoke(binding, 'cuadros', args)).isError).toBeFalsy()
    expect((await server.invoke(binding, 'render', { ...render, audio: [{ origen: 'musica.wav' }] })).isError).toBeFalsy()
    expect(jobs[0]!.refinement).toEqual({ rhythm: true, hidePicker: false })
    expect(jobs[1]!.audio).toHaveLength(1)
    expect(jobs[1]!.refinement).toEqual(jobs[0]!.refinement)
    // Sin vista previa de esa versión, la música en la llamada conserva los tiempos del autor.
    await writeFile(join(root, args.composicion), '<html>otra versión</html>')
    expect((await server.invoke(binding, 'render', { ...render, audio: [{ origen: 'musica.wav' }] })).isError).toBeFalsy()
    expect(jobs[2]!.refinement).toEqual({ rhythm: false, hidePicker: false })
    request = await ask('cambia el color del título a rojo')
    expect((await server.invoke(binding, 'cuadros', args)).isError).toBeFalsy()
    expect(jobs[3]!.refinement).toEqual({ rhythm: true, hidePicker: false })
    // La narración se escribe contra los tiempos del autor: aunque la vista previa reajustara el ritmo, con voz no se toca.
    vi.mocked(synthesizeNarration).mockImplementation(async (lines) =>
      lines.map(({ inicio, texto }) => ({
        track: { origen: 'voz-interna', inicio, desde: 0, rate: 1, volumen: 1, fundidoEntrada: 0, fundidoSalida: 0 },
        bytes: Buffer.from(texto)
      }))
    )
    const narracion = [{ inicio: 0, hasta: 4, texto: 'El agua sube.' }]
    expect((await server.invoke(binding, 'render', { ...render, narracion })).isError).toBeFalsy()
    expect(jobs[4]!.refinement).toEqual({ rhythm: false, hidePicker: false })
  })
})

describe('el servidor no remite a versiones que ya no existen ni se contradice', () => {
  const chat = (id: string) => {
    binding = {
      folder: '<sidecar>',
      chat: { directory: join(dir, id), activeSession: async () => 'ses_' + id },
      request: async () => 'video para la verduleria Don Tito, tomate a $1.990, sin musica'
    }
    return async (input: object) => {
      const response = await server.invoke(binding, 'cuadros', { formato: 'vertical', segundos: [1], ...input })
      expect(response.isError, text(response)).toBeUndefined()
      return JSON.parse(text(response))
    }
  }
  const textos = ['Verdulería Don Tito', 'tomate a $1.990']

  it('corregir en la misma ruta y empeorar no devuelve esa ruta como la versión buena', async () => {
    deps.render = vi.fn(async (job) => {
      const html = await readFile(job.composition, 'utf8')
      return { ...(await result(job)), textos, avisos: html.includes('peor') ? ['5.4 s: cuadro casi vacío'] : ['consejo'] }
    })
    const preview = chat('misma-ruta')
    const first = await preview({ html: '<html>bien</html>' })
    const second = await preview({ composicion: first.composicion, cambios: [{ antes: 'bien', despues: 'peor' }] })
    expect(second.composicion).toBe(first.composicion)
    expect(second).not.toHaveProperty('htmlDePartida')
    expect(second.progreso.mejor).toEqual({ intento: 1, avisos: 1 })
    expect(second.accion).toContain('Deshaz en')
  })

  it('una versión anterior cambiada fuera de la revisión tampoco se ofrece', async () => {
    deps.render = vi.fn(async (job) => {
      const html = await readFile(job.composition, 'utf8')
      return { ...(await result(job)), textos, avisos: html.includes('peor') ? ['5.4 s: cuadro casi vacío'] : ['consejo'] }
    })
    const preview = chat('cambiada')
    const first = await preview({ html: '<html>bien</html>' })
    const saved = (await readdir(join(dir, 'cambiada'), { recursive: true })).filter((p) => p.endsWith('index.html'))
    expect(saved).toHaveLength(1)
    await writeFile(join(dir, 'cambiada', saved[0]!), '<html>otra cosa</html>')
    const second = await preview({ html: '<html>peor</html>' })
    expect(second).not.toHaveProperty('htmlDePartida')
    expect(second.accion).not.toContain(first.composicion)
    expect(second.accion).toContain('ya no se conserva')
  })

  it('cuando manda detenerse no pide a la vez completar y revisar otra vez', async () => {
    deps.render = vi.fn(async (job) => ({ ...(await result(job)), textos: ['otra cosa'], avisos: [] }))
    const preview = chat('detener')
    let last
    for (let n = 1; n <= 6; n++) last = await preview({ html: `<html>${n}</html>` })
    expect(last.progreso.detener).toBe(true)
    expect(last.accion).toBe(last.progreso.accion)
    expect(last.accion).toContain('No repitas')
    expect(JSON.stringify(last)).not.toContain('revisa una vez más')
    expect(last).not.toHaveProperty('reparaciones')
  })

  it('un análisis recortado dice qué no se comprobó, sin aviso ni orden de rehacer', async () => {
    deps.render = vi.fn(async (job) => ({ ...(await result(job)), textos: ['tomate'], recortes: { textos: true, avisos: 2 }, avisos: [] }))
    const preview = chat('recorte')
    const trimmed = await preview({ html: '<html>denso</html>' })
    expect(trimmed.avisos).toEqual([])
    expect(trimmed.accion).toMatch(/^Sin bloqueos técnicos\. /)
    expect(trimmed.revisionParcial).toContain('No se pudo comprobar si se lee "$1.990", "Don Tito"')
    expect(trimmed.revisionParcial).toContain('Quedaron fuera 2 avisos')
    // Con la lectura completa, lo que falta se sigue avisando.
    deps.render = vi.fn(async (job) => ({ ...(await result(job)), textos: ['tomate'], avisos: [] }))
    const whole = await preview({ html: '<html>completo</html>' })
    expect(whole.avisos).toEqual([expect.stringContaining('El pedido menciona "$1.990", "Don Tito"')])
    expect(whole).not.toHaveProperty('revisionParcial')
  })

  const revisar = (extra: object) => {
    deps.render = vi.fn(async (job) => ({ ...(await result(job)), textos, avisos: [], ...extra }))
  }

  it('con cifras sin comparar no dice que no hay bloqueos: pide una sola cosa y no manda rehacer', async () => {
    revisar({ recortes: { datos: 3 } })
    const reply = await chat('datos')({ html: '<html>tabla</html>' })
    expect(reply.accion).toBe(
      'Sin bloqueos en la parte revisada, pero 3 textos con cifras o fechas quedaron sin comprobar. Compara cada precio, cifra y fecha de tu composición con el pedido y cambia solo lo que no coincida. Si todo coincide, pasa a video_render con la composicion devuelta.'
    )
    expect(reply.revisionParcial).toContain('Sin comprobar: 3 textos con cifras o fechas')
  })

  it('un bloqueo que no cupo impide dar el video por limpio y exportarlo', async () => {
    revisar({ recortes: { avisos: 2, bloqueos: 2 } })
    const reply = await chat('oculto')({ html: '<html>enorme</html>' })
    expect(reply.accion).toMatch(/^No exportes todavía: hay 2 avisos graves/)
    expect(JSON.stringify(reply)).not.toContain('Sin bloqueos')
    const mp4 = await server.invoke(binding, 'render', {
      composicion: reply.composicion,
      formato: 'vertical',
      duracion: 15,
      fps: 30,
      nombre: 'Enorme'
    })
    expect(mp4.isError).toBe(true)
    expect(text(mp4)).toContain('No exportes todavía')
  })

  it('si toca exportar, el plan no pide correcciones', async () => {
    revisar({ avisos: ['Revisión oficial (css_transition_used): usa la línea de tiempo'] })
    const reply = await chat('limpio')({ html: '<html>limpio</html>' })
    expect(reply.accion).toMatch(/^Sin bloqueos técnicos\. /)
    expect(reply.progreso).not.toHaveProperty('plan')
    expect(reply.avisos).toHaveLength(1)
  })

  it('un aviso grave sí lleva plan, con la corrección de ese aviso', async () => {
    revisar({ avisos: ['el texto "Evento" queda casi ilegible: se confunde con lo que tiene detrás en el 80 % de sus letras. [#a]'] })
    const reply = await chat('contraste')({ html: '<html>pálido</html>' })
    expect(reply.progreso.plan).toHaveLength(1)
    expect(reply.progreso.plan[0].correccion).toContain('Cambia el color del texto')
  })

  it('al detenerse y al entregar no queda ninguna instrucción de corregir', async () => {
    revisar({ avisos: ['5.4 s: cuadro casi vacío'], recortes: { datos: 1 } })
    const preview = chat('sin-ordenes')
    const first = await preview({ html: '<html>1</html>' })
    expect(first.reparaciones).toHaveLength(1)
    let last
    for (let n = 2; n <= 6; n++) last = await preview({ html: `<html>${n}</html>` })
    expect(last.accion).toContain('sin modificarla')
    const render = { composicion: first.composicion, formato: 'vertical', duracion: 15, fps: 30, nombre: 'Final' }
    const mp4 = await server.invoke(binding, 'render', render)
    expect(mp4.isError, text(mp4)).toBeUndefined()
    const delivered = JSON.parse(text(mp4))
    expect(delivered.accion).toBe('Entrega este MP4 a la persona y explícale los avisos pendientes. No sigas corrigiendo.')
    for (const reply of [last, delivered]) {
      expect(reply).not.toHaveProperty('reparaciones')
      expect(reply.progreso ?? {}).not.toHaveProperty('plan')
      expect(reply.revisionParcial).toBe(
        'La revisión automática no cubrió todo el video. Sin comparar con el pedido: 1 texto con cifras o fechas. Díselo a la persona al entregar.'
      )
      expect(reply.avisos).toEqual(['5.4 s: cuadro casi vacío'])
    }
  })
})

describe('una versión limpia se exporta en vez de seguir puliéndola', () => {
  // Caso real (fotosíntesis, Overdrive): cinco revisiones «Sin bloqueos técnicos» sobre el mismo archivo y ningún video_render en 25 minutos.
  const LINT = 'Revisión oficial (gsap_fullscreen_overlay_starts_visible): Full-frame overlay "#s2-in" starts visible. [index.html]'
  const video = { composicion: 'promo/index.html', formato: 'vertical' }
  let request: string
  const versions: Record<string, object> = {
    limpia: { avisos: [LINT] },
    rota: { avisos: [LINT, '5.4 s: cuadro casi vacío'] },
    incompleta: { avisos: [LINT], textos: ['otra cosa'] }
  }
  beforeEach(() => {
    request = 'video para la verduleria Don Tito, sin musica'
    binding = { folder: root, session: async () => 'ses_pulir', request: async () => request }
    deps.render = vi.fn(async (job) => {
      const html = await readFile(job.composition, 'utf8')
      const kind = Object.keys(versions).find((k) => html.includes(k))!
      return { ...(await result(job)), textos: ['Verdulería Don Tito'], ...versions[kind] }
    })
  })
  let edits = 0
  /** Edita el mismo index.html, como en el caso real, y pide cuadros. */
  const edit = async (kind: keyof typeof versions) => {
    await writeFile(join(root, 'promo/index.html'), `<html>${String(kind)} ${++edits}</html>`)
    return preview()
  }
  const preview = async () => {
    const response = await server.invoke(binding, 'cuadros', { ...video, segundos: [1] })
    expect(response.isError, text(response)).toBeUndefined()
    return JSON.parse(text(response))
  }
  const render = () => server.invoke(binding, 'render', { ...video, duracion: 15, fps: 30, nombre: 'Pieza' })
  const ORDER = /^Exporta ya: llama ahora a video_render con composicion "promo\/index\.html" sin modificarla\./

  it('limpia, edición, limpia, edición, limpia: la primera deja mirar; desde la segunda, una sola orden de exportar', async () => {
    const first = await edit('limpia')
    expect(first.accion).toMatch(/^Sin bloqueos técnicos\. /)
    // Ese plan («Corrige primero el error de la revisión oficial») era lo que el modelo perseguía.
    expect(JSON.stringify(first)).not.toContain('Corrige primero')
    for (let n = 2; n <= 3; n++) {
      const next = await edit('limpia')
      expect(next.accion).toMatch(ORDER)
      expect(next.progreso).toMatchObject({ intento: n, detener: false, accion: next.accion })
      for (const key of ['plan', 'exportar']) expect(next.progreso).not.toHaveProperty(key)
      expect(next).not.toHaveProperty('reparaciones')
      expect(next.avisos).toEqual([LINT])
    }
    const mp4 = await render()
    expect(mp4.isError).toBeUndefined()
    // Con el MP4 hecho tampoco se manda seguir corrigiendo por avisos informativos.
    expect(JSON.parse(text(mp4)).accion).toBe('Entrega este MP4 a la persona: no tiene bloqueos y los avisos que quedan son informativos.')
  })
  it('la cuenta sobrevive a un reinicio de la app', async () => {
    await edit('limpia')
    await server.stop()
    server = new Server(deps)
    expect((await edit('limpia')).accion).toMatch(ORDER)
  })
  it('un pedido nuevo o una exportación hecha reinician la cuenta', async () => {
    await edit('limpia')
    request += ', con el título en rojo'
    expect((await edit('limpia')).accion).toMatch(/^Sin bloqueos técnicos\. /)
    expect((await render()).isError).toBeUndefined()
    expect((await edit('limpia')).accion).toMatch(/^Sin bloqueos técnicos\. /)
    expect((await edit('limpia')).accion).toMatch(ORDER)
  })
  it('un dato que falta se pide una vez; si sigue faltando se exporta y se dice', async () => {
    await edit('limpia')
    expect((await edit('incompleta')).accion).toContain('"Don Tito" viene en el pedido y no aparece escrito')
    const again = await edit('incompleta')
    expect(again.accion).toMatch(ORDER)
    expect(again.accion).toMatch(/Al entregar, di a la persona: no aparece escrito "Don Tito"\.$/)
  })
  it('un bloqueo nunca se manda exportar aunque hubiera una versión limpia en esa ruta', async () => {
    await edit('limpia')
    for (let n = 0; n < 3; n++) expect((await edit('rota')).accion).not.toContain('Exporta ya')
    expect((await render()).isError).toBe(true)
    expect((await edit('limpia')).accion).toMatch(ORDER)
  })
  it('si el MP4 de una versión limpia sale rechazado, no se manda exportar esa misma versión otra vez', async () => {
    await edit('limpia')
    await edit('limpia')
    versions.limpia = { avisos: [LINT, 'MP4 final: cuadro casi vacío entre 5 y 8 s'] }
    try {
      expect((await render()).isError).toBe(true)
    } finally {
      versions.limpia = { avisos: [LINT] }
    }
    expect((await preview()).accion).not.toContain('Exporta ya')
    expect((await edit('limpia')).accion).toMatch(ORDER)
  })
  it('en Chat, con bloqueos que no se cierran, ofrece la última versión limpia, que sigue intacta', async () => {
    binding = {
      folder: '<sidecar>',
      chat: { directory: join(dir, 'limpia'), activeSession: async () => 'ses_limpia' },
      request: async () => request
    }
    const send = async (html: string) =>
      JSON.parse(text(await server.invoke(binding, 'cuadros', { formato: 'vertical', segundos: [1], html })))
    const clean = await send('<html>limpia</html>')
    const broken = await send('<html>rota 1</html>')
    expect(broken.accion).not.toContain('Exporta ya')
    expect(broken.progreso.plan.map((p: { categoria: string }) => p.categoria)).toContain('visibilidad')
    const second = await send('<html>rota 2</html>')
    expect(second.accion).toContain('Exporta ya la última versión sin bloqueos (intento 1)')
    expect(second.accion).toContain(`video_render con composicion "${clean.composicion}" sin modificarla`)
    expect(second.progreso).not.toHaveProperty('plan')
    for (const key of ['reparaciones', 'htmlDePartida']) expect(second).not.toHaveProperty(key)
    const mp4 = await server.invoke(binding, 'render', {
      composicion: clean.composicion,
      formato: 'vertical',
      duracion: 15,
      fps: 30,
      nombre: 'Limpia'
    })
    expect(mp4.isError, text(mp4)).toBeUndefined()
  })
})
