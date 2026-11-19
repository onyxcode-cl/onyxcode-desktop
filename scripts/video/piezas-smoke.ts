import { mkdir, writeFile, cp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { bakerySample, cafeSample, pieceNames, pieceSample, productSample, sceneFormatSample } from '../../src/main/video/fixtures/piezas'

type Call = (name: 'cuadros' | 'render', args: Record<string, unknown>) => Promise<{ text: Record<string, unknown> }>
const hash = async (file: string): Promise<string> =>
  createHash('sha256')
    .update(await readFile(file))
    .digest('hex')
async function run(file: string, args: string[]): Promise<string> {
  return new Promise((done, reject) => {
    const child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let stdout = '',
      stderr = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), 60000)
    child.stdout.on('data', (b) => {
      stdout += b
    })
    child.stderr.on('data', (b) => {
      stderr = (stderr + b).slice(-4000)
    })
    child.once('error', reject)
    child.once('close', (code) => {
      clearTimeout(timer)
      code === 0 ? done(stdout) : reject(Error(stderr))
    })
  })
}
export async function piecesSmoke(
  call: Call,
  folder: string,
  evidence: string,
  ffmpeg: string,
  ffprobe: string,
  only?: string
): Promise<Record<string, unknown>> {
  await mkdir(evidence, { recursive: true })
  const result: Record<string, unknown> = { piezas: {}, videos: {} }
  for (const name of only ? pieceNames.filter((name) => 'pieza-' + name === only) : pieceNames) {
    const html = pieceSample(name),
      composition = `pieza-${name}/index.html`
    await mkdir(join(folder, `pieza-${name}`))
    await writeFile(join(folder, composition), html)
    const review = await call('cuadros', { composicion: composition, formato: 'vertical', segundos: [0, 2, 4, 2, 0, 2] })
    const frames = review.text.cuadros as string[],
      hashes = await Promise.all(frames.map(hash))
    for (let i = 0; i < frames.length; i++) await cp(frames[i]!, join(evidence, `${name}-busqueda-${i}.png`))
    const pixelesIdenticos = hashes[0] === hashes[4] && hashes[1] === hashes[3] && hashes[1] === hashes[5]
    await cp(String(review.text.hojaContactos), join(evidence, `${name}-hoja.png`))
    for (let i = 0; i < 3; i++) await cp(frames[i]!, join(evidence, `${name}-${i}.png`))
    await writeFile(join(evidence, `${name}.html`), html)
    ;(result.piezas as Record<string, unknown>)[name] = {
      pixelesIdenticos,
      hashes,
      avisos: review.text.avisos,
      movimiento: review.text.movimiento
    }
    console.log('Pieza comprobada:', name)
    await writeFile(join(evidence, 'avance.json'), JSON.stringify(result, null, 2))
  }
  if (!only || only === 'formatos')
    for (const name of ['escenaFoto', 'escenaCierre'] as const)
      for (const format of ['cuadrado', 'horizontal'] as const) {
        const composition = `${name}-${format}/index.html`
        await mkdir(join(folder, `${name}-${format}`))
        await writeFile(join(folder, composition), sceneFormatSample(name, format))
        const review = await call('cuadros', { composicion: composition, formato: format, segundos: [0, 2, 4] })
        await cp(String(review.text.hojaContactos), join(evidence, `${name}-${format}-hoja.png`))
        ;(result.piezas as Record<string, unknown>)[`${name}-${format}`] = { avisos: review.text.avisos }
      }
  for (const [name, make, format] of [
    ['panaderia', bakerySample, 'vertical'],
    ['cafeteria', cafeSample, 'vertical'],
    ['producto', productSample, 'horizontal']
  ] as const) {
    if (only && only !== name && only !== 'videos') continue
    const composition = `muestra-${name}/index.html`,
      html = make()
    await mkdir(join(folder, `muestra-${name}`))
    await writeFile(join(folder, composition), html)
    await writeFile(join(evidence, `${name}.html`), html)
    const review = await call('cuadros', { composicion: composition, formato: format, segundos: [0, 2, 5.3, 7.2, 10.4, 14.8] })
    await cp(String(review.text.hojaContactos), join(evidence, `${name}-hoja.png`))
    const rendered = await call('render', { composicion: composition, formato: format, duracion: 15, fps: 30, nombre: name })
    const video = join(evidence, `${name}.mp4`)
    await cp(String(rendered.text.ruta), video)
    const metadata = JSON.parse(await run(ffprobe, ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', video]))
    const stream = metadata.streams.find((s: { codec_type: string }) => s.codec_type === 'video')
    if (
      stream.codec_name !== 'h264' ||
      stream.nb_read_frames !== '450' ||
      stream.r_frame_rate !== '30/1' ||
      Number(metadata.format.duration) !== 15
    )
      throw Error('MP4 incorrecto: ' + name)
    await run(ffmpeg, ['-v', 'error', '-i', video, '-f', 'null', '-'])
    // Las tiras contienen TODOS los cuadros: 90 por página, 5 páginas por video.
    await run(ffmpeg, [
      '-v',
      'error',
      '-y',
      '-i',
      video,
      '-vf',
      `scale=${format === 'vertical' ? '108:192' : '192:108'},tile=10x9`,
      '-fps_mode',
      'passthrough',
      '-threads',
      '1',
      join(evidence, `${name}-todos-%02d.png`)
    ])
    ;(result.videos as Record<string, unknown>)[name] = { ...rendered.text, ruta: video, cuadrosAvisos: review.text.avisos, metadata }
    console.log('Video comprobado:', name)
    await writeFile(join(evidence, 'avance.json'), JSON.stringify(result, null, 2))
  }
  return result
}
