import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { initLatencia } from '../diagnostics/latencia'
import { VideoMcpServer, type VideoBinding } from './mcp-server'
import type { RenderJob, RenderOutput } from './render-process'

class Server extends VideoMcpServer {
  invoke(binding: VideoBinding, name: string, args: Record<string, unknown>) {
    return this.callTool(binding, name, args)
  }
}

let dir: string, root: string, server: Server, jobs: RenderJob[]
let falla = false
const png = Buffer.from('89504e470d0a1a0a0000000d494844520000010e000001e00806000000', 'hex')
const render = async (job: RenderJob): Promise<RenderOutput> => {
  jobs.push(job)
  if (falla) throw new Error('fallo privado en /ruta/privada')
  const images = job.times.map((_, i) => join(job.work, `control-${i + 1}.png`))
  for (const f of images) await writeFile(f, png)
  const mp4 = job.seconds ? join(job.work, 'video.mp4') : undefined
  if (mp4) await writeFile(mp4, 'mp4')
  const t = Date.now()
  return {
    images,
    mp4,
    duration: job.seconds,
    ...(job.medir ? { fases: { navegador: t, revision: t, ...(mp4 ? { codificacion: t } : {}), verificacion: t } } : {})
  }
}
const cuadros = { composicion: 'privado/index.html', formato: 'vertical', segundos: [1] }
const exportar = { composicion: 'privado/index.html', formato: 'vertical', duracion: 3, fps: 30, nombre: 'Nombre privado' }

beforeEach(async () => {
  falla = false
  jobs = []
  dir = await realpath(await mkdtemp(join(tmpdir(), 'lzx-video-latencia-')))
  root = join(dir, 'proyecto')
  await mkdir(join(root, 'privado'), { recursive: true })
  await writeFile(join(root, 'privado/index.html'), '<html></html>')
  server = new Server({
    privateDir: join(dir, 'private'),
    pieces: () => ({ state: 'ready', paths: { chrome: '/c', ffmpeg: '/f', ffprobe: '/p', hyperframes: '/h' } }),
    node: () => '/node',
    consent: async () => true,
    install: async () => undefined,
    render
  })
})
afterEach(async () => {
  initLatencia('')
  await server.stop()
  await rm(dir, { recursive: true, force: true })
})

describe('video: medición de latencia', () => {
  it('apagada, el proceso de render recibe el mismo trabajo de siempre', async () => {
    expect((await server.invoke({ folder: root }, 'cuadros', cuadros)).isError).toBeFalsy()
    expect(jobs[0]).not.toHaveProperty('medir')
  })

  it('separa previsualización, MP4 publicado y llamada sin entrega, sin datos del pedido ni cambios en la respuesta', async () => {
    const archivo = join(dir, 'medicion.jsonl')
    expect(initLatencia(archivo)).toBe(true)
    const vista = await server.invoke({ folder: root }, 'cuadros', cuadros)
    const mp4 = await server.invoke({ folder: root }, 'render', exportar)
    falla = true
    expect((await server.invoke({ folder: root }, 'render', { ...exportar, nueva_version: true })).isError).toBe(true)
    expect(JSON.stringify([vista, mp4])).not.toContain('fases')
    const texto = await readFile(archivo, 'utf8')
    const hitos = texto
      .trim()
      .split('\n')
      .map((l) => (JSON.parse(l) as { hito: string }).hito.replace('video_', ''))
    expect(hitos).toEqual([
      ...['preparacion', 'navegador', 'revision', 'verificacion', 'previsualizacion'],
      ...['preparacion', 'navegador', 'revision', 'codificacion', 'verificacion', 'mp4'],
      ...['preparacion', 'sin_entrega']
    ])
    expect(texto).not.toMatch(/privad|proyecto/i)
  })
})
