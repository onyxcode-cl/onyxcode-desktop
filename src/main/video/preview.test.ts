import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { videoPreview } from './preview'
const dirs: string[] = []
/** Registra la revisión del contenido actual del archivo, como al publicarlo. */
async function revisar(path: string, avisos: string[]): Promise<void> {
  const { saveVideoWarnings } = await import('./review-store')
  const bytes = readFileSync(path)
  await saveVideoWarnings(path, avisos, { sha: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length })
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function mp4(version = 0): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'video-preview-')))
  dirs.push(dir)
  const ftyp = Buffer.alloc(24)
  ftyp.writeUInt32BE(24)
  ftyp.write('ftypisom', 4)
  const mvhd = Buffer.alloc(48)
  mvhd.writeUInt32BE(48)
  mvhd.write('mvhd', 4)
  mvhd[8] = version
  const offset = version === 1 ? 28 : 20
  mvhd.writeUInt32BE(1000, offset)
  if (version === 1) mvhd.writeBigUInt64BE(15000n, offset + 4)
  else mvhd.writeUInt32BE(15000, offset + 4)
  const moov = Buffer.alloc(8)
  moov.writeUInt32BE(56)
  moov.write('moov', 4)
  const path = join(dir, 'clip.mp4')
  writeFileSync(path, Buffer.concat([ftyp, moov, mvhd]))
  return path
}
describe('videoPreview', () => {
  it.each([0, 1])('lee duración mvhd v%i sin cargar el video completo ni necesitar piezas', async (v) => {
    expect(await videoPreview(mp4(v), realpathSync)).toEqual({ version: expect.any(String), duration: 15 })
  })
  it('no consulta archivos fuera del ámbito', async () => {
    expect(
      await videoPreview(mp4(), () => {
        throw new Error('fuera')
      })
    ).toBeUndefined()
  })
  it('rechaza contenido falso o cajas truncadas', async () => {
    const file = mp4()
    writeFileSync(file, 'no es mp4')
    expect(await videoPreview(file, realpathSync)).toBeUndefined()
    const truncated = mp4()
    writeFileSync(truncated, Buffer.from([0, 0, 0, 24, 102, 116, 121, 112]))
    expect(await videoPreview(truncated, realpathSync)).toBeUndefined()
  })
  it('un decodificador ausente conserva la duración y cierra el descriptor', async () => {
    expect(await videoPreview(mp4(), realpathSync, '/inexistente/ffmpeg')).toEqual({ version: expect.any(String), duration: 15 })
  })
})

it('los avisos de main sobreviven a volver a configurar el registro y solo se borran con una revisión limpia', async () => {
  const { configureVideoReviews } = await import('./review-store')
  const file = mp4()
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lzx-video-reviews-')))
  dirs.push(dir)
  configureVideoReviews(dir)
  await revisar(file, ['Texto fuera de su caja'])
  configureVideoReviews(dir)
  expect(await videoPreview(file, realpathSync)).toEqual({
    version: expect.any(String),
    duration: 15,
    warnings: ['Texto fuera de su caja']
  })
  await revisar(file, [])
  expect(await videoPreview(file, realpathSync)).toEqual({ version: expect.any(String), duration: 15, warnings: [] })
})

it('videoInfo da duración y avisos; sin cupo, videoPreview espera turno solo si se pide', async () => {
  const { videoInfo } = await import('./preview')
  const file = mp4()
  const busy = [videoPreview(file, realpathSync), videoPreview(file, realpathSync)]
  const info = videoInfo(file, realpathSync)
  const dropped = videoPreview(file, realpathSync)
  const queued = videoPreview(file, realpathSync, undefined, { wait: true })
  expect(await info).toEqual({ version: expect.any(String), duration: 15 })
  expect(await dropped).toEqual({ version: expect.any(String), duration: 15 })
  expect(await queued).toEqual({ version: expect.any(String), duration: 15 })
  await Promise.all(busy)
  // El cupo queda libre después de vaciar la cola.
  expect(await videoPreview(file, realpathSync)).toEqual({ version: expect.any(String), duration: 15 })
})

describe('los avisos no dependen de la miniatura', () => {
  async function registro(): Promise<void> {
    const store = await import('./review-store')
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lzx-video-reviews-')))
    dirs.push(dir)
    store.configureVideoReviews(dir)
  }

  it('con los dos cupos ocupados, un tercer MP4 devuelve igual su duración y sus avisos', async () => {
    await registro()
    const third = mp4()
    await revisar(third, ['Texto fuera de su caja'])
    const busy = [videoPreview(mp4(), realpathSync), videoPreview(mp4(), realpathSync)]
    expect(await videoPreview(third, realpathSync, '/inexistente/ffmpeg')).toEqual({
      version: expect.any(String),
      duration: 15,
      warnings: ['Texto fuera de su caja']
    })
    await Promise.all(busy)
  })

  it('un MP4 que no se puede interpretar conserva sus avisos, y sin avisos no pasa por revisado', async () => {
    await registro()
    const broken = mp4()
    writeFileSync(broken, 'no se puede interpretar')
    await revisar(broken, ['Sin pista de audio'])
    expect(await videoPreview(broken, realpathSync, '/inexistente/ffmpeg')).toEqual({
      version: expect.any(String),
      warnings: ['Sin pista de audio']
    })
    await revisar(broken, [])
    expect(await videoPreview(broken, realpathSync)).toBeUndefined()
  })

  it('distingue «revisado sin avisos» de «sin revisión registrada» y de un registro dañado', async () => {
    await registro()
    const file = mp4()
    expect((await videoPreview(file, realpathSync))?.warnings).toBeUndefined()
    await revisar(file, [])
    expect((await videoPreview(file, realpathSync))?.warnings).toEqual([])
    const dir = dirs.find((d) => d.includes('lzx-video-reviews-'))!
    writeFileSync(join(dir, readdirSync(dir)[0]!), '{"roto":')
    expect((await videoPreview(file, realpathSync))?.warnings).toBeUndefined()
  })
})

it('si el archivo cambia mientras se prepara la respuesta, no se mezclan versiones', async () => {
  const file = mp4()
  let veces = 0
  // La segunda validación de ámbito ocurre con el archivo ya abierto: ahí se reemplaza por otro del mismo peso.
  const reemplaza = (p: string): string => {
    if (++veces === 2) {
      writeFileSync(file + '.nuevo', readFileSync(file))
      renameSync(file + '.nuevo', file)
    }
    return realpathSync(p)
  }
  expect(await videoPreview(file, reemplaza)).toBeUndefined()
  expect(await videoPreview(file, realpathSync)).toMatchObject({ duration: 15 })
})

describe('posterTime', () => {
  it('elige el candidato con más contenido y, sin muestras completas o sin contenido, el 40 %', async () => {
    const { posterTime, POSTER_FRACTIONS } = await import('./preview')
    const frames = new Uint8Array(POSTER_FRACTIONS.length * 4096).fill(30)
    expect(posterTime(frames, 20)).toBe(8)
    expect(posterTime(frames.subarray(0, 4096), 20)).toBe(8)
    // Rótulo en el segundo candidato (35 % de 20 s) y otro más débil en el quinto.
    for (let x = 4; x < 60; x += 3) frames[1 * 4096 + 30 * 64 + x] = 220
    for (let x = 4; x < 20; x += 3) frames[4 * 4096 + 30 * 64 + x] = 220
    expect(posterTime(frames, 20)).toBe(7)
  })
})
