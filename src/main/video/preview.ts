/** Miniatura de MP4 sin red ni rutas de medios para el decodificador. Nunca instala piezas. */
import { spawn } from 'node:child_process'
import type { Stats } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import type { VideoFilePreview } from '@shared/ipc-extras'
import { readVideoWarnings } from './review-store'
import { MAX_BYTES, sniffDocKind } from '../viewer/doc-kind'
import { fileVersion } from '../util/file-version'
import { hasNoLinks } from '../util/real-path'

async function durationOf(file: FileHandle, size: number): Promise<number | null> {
  let boxes = 0
  async function walk(start: number, end: number): Promise<number | null> {
    for (let pos = start; pos + 8 <= end && ++boxes <= 10000;) {
      const buf = Buffer.alloc(Math.min(64, end - pos))
      const { bytesRead } = await file.read(buf, 0, buf.length, pos)
      if (bytesRead < 8) return null
      const type = buf.toString('ascii', 4, 8)
      const raw = buf.readUInt32BE(0)
      const header = raw === 1 ? 16 : 8
      const length = raw === 1 && bytesRead >= 16 ? Number(buf.readBigUInt64BE(8)) : raw === 0 ? end - pos : raw
      if (!Number.isSafeInteger(length) || length < header || pos + length > end) return null
      if (type === 'moov') return walk(pos + header, pos + length)
      if (type === 'mvhd') {
        const version = buf[header]
        const offset = header + (version === 1 ? 20 : 12)
        const needed = offset + (version === 1 ? 12 : 8)
        if ((version !== 0 && version !== 1) || bytesRead < needed || length < needed) return null
        const scale = buf.readUInt32BE(offset)
        const ticks = version === 1 ? Number(buf.readBigUInt64BE(offset + 4)) : buf.readUInt32BE(offset + 4)
        const seconds = ticks / scale
        return Number.isFinite(seconds) && seconds > 0 ? seconds : null
      }
      pos += length
    }
    return null
  }
  return walk(0, size)
}

function contentFrame(file: FileHandle, size: number, ffmpeg: string, seconds: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    // Solo pipe: incluso una referencia externa dentro de un MP4 hostil queda fuera de los protocolos admitidos.
    const child = spawn(
      ffmpeg,
      [
        '-v',
        'error',
        '-nostdin',
        '-protocol_whitelist',
        'pipe',
        '-threads',
        '1',
        '-f',
        'mov',
        '-i',
        'pipe:0',
        '-ss',
        String(seconds),
        '-an',
        '-frames:v',
        '1',
        '-vf',
        'scale=240:240:force_original_aspect_ratio=decrease',
        '-threads',
        '1',
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        'pipe:1'
      ],
      { env: {}, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }
    )
    const input = file.createReadStream({ start: 0, end: size - 1, autoClose: false })
    const chunks: Buffer[] = []
    let bytes = 0
    const timer = setTimeout(() => child.kill('SIGKILL'), 8000)
    const finish = (ok: boolean): void => {
      clearTimeout(timer)
      input.destroy()
      const image = Buffer.concat(chunks)
      resolve(
        ok && image.length > 2 && image[0] === 255 && image[1] === 216 ? `data:image/jpeg;base64,${image.toString('base64')}` : undefined
      )
    }
    child.stdout.on('data', (b: Buffer) => {
      bytes += b.length
      if (bytes > 256 * 1024) child.kill('SIGKILL')
      else chunks.push(b)
    })
    child.stdin.on('error', () => {
      input.destroy()
    })
    input.on('error', () => child.kill('SIGKILL'))
    child.once('error', () => finish(false))
    child.once('close', (code) => finish(code === 0 && bytes <= 256 * 1024))
    input.pipe(child.stdin)
  })
}

/** Instantes candidatos de la miniatura (fracción de la duración), lejos de la entrada y del cierre. */
export const POSTER_FRACTIONS: readonly number[] = [0.25, 0.35, 0.45, 0.55, 0.65, 0.75]
const SAMPLE = 64 * 64

/** Energía de bordes de una miniatura gris de 64×64 (misma medida que `emptyBands` del inspector): ~0 en un fondo liso. */
export function edgeEnergy(gray: Uint8Array, base = 0): number {
  let energy = 0
  for (let y = 1; y < 64; y++)
    for (let x = 1; x < 64; x++) {
      const p = base + y * 64 + x
      energy += Math.max(0, Math.abs(gray[p]! - gray[p - 1]!) + Math.abs(gray[p]! - gray[p - 64]!) - 6)
    }
  return energy
}

/**
 * Elige el instante de la miniatura entre los candidatos: el de más contenido (a igualdad, el primero).
 * Con muestras incompletas o sin contenido, conserva el 40 % de siempre.
 */
export function posterTime(gray: Uint8Array, duration: number): number {
  const fallback = duration * 0.4
  if (gray.length !== POSTER_FRACTIONS.length * SAMPLE) return fallback
  let best = -1,
    bestEnergy = 0
  POSTER_FRACTIONS.forEach((_, i) => {
    const energy = edgeEnergy(gray, i * SAMPLE)
    if (energy > bestEnergy) {
      best = i
      bestEnergy = energy
    }
  })
  return best < 0 ? fallback : duration * POSTER_FRACTIONS[best]!
}

/** Una pasada por el MP4 (solo pipe) que devuelve las miniaturas grises de los candidatos. */
function candidateFrames(file: FileHandle, size: number, ffmpeg: string, duration: number): Promise<Uint8Array> {
  return new Promise((resolve) => {
    const select = POSTER_FRACTIONS.map((f) => `gte(t\\,${(duration * f).toFixed(3)})*lt(prev_pts*TB\\,${(duration * f).toFixed(3)})`).join(
      '+'
    )
    const child = spawn(
      ffmpeg,
      [
        '-v',
        'error',
        '-nostdin',
        '-protocol_whitelist',
        'pipe',
        '-threads',
        '1',
        '-f',
        'mov',
        '-i',
        'pipe:0',
        '-an',
        '-vf',
        `select=${select},scale=64:64,format=gray`,
        '-fps_mode',
        'passthrough',
        '-frames:v',
        String(POSTER_FRACTIONS.length),
        '-threads',
        '1',
        '-f',
        'rawvideo',
        'pipe:1'
      ],
      { env: {}, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }
    )
    const input = file.createReadStream({ start: 0, end: size - 1, autoClose: false })
    const chunks: Buffer[] = []
    let bytes = 0
    const limit = POSTER_FRACTIONS.length * SAMPLE
    // Más corto que la extracción: si no llega a tiempo, la miniatura vuelve al 40 % de siempre.
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
    const finish = (): void => {
      clearTimeout(timer)
      input.destroy()
      resolve(new Uint8Array(Buffer.concat(chunks)))
    }
    child.stdout.on('data', (b: Buffer) => {
      bytes += b.length
      if (bytes > limit) child.kill('SIGKILL')
      else chunks.push(b)
    })
    child.stdin.on('error', () => {
      input.destroy()
    })
    input.on('error', () => child.kill('SIGKILL'))
    child.once('error', finish)
    child.once('close', finish)
    input.pipe(child.stdin)
  })
}

let active = 0
/** Miniaturas en espera de uno de los dos cupos (solo quien pide `wait`). */
const waiting: (() => void)[] = []

/** Duración y avisos, sin decodificar: no ocupa cupo, así una miniatura lenta no retrasa ni borra los avisos. */
export function videoInfo(path: string, assertPath: (path: string) => string): Promise<VideoFilePreview | undefined> {
  return readPreview(path, assertPath)
}

/** Con los dos cupos ocupados responde sin miniatura, o espera turno si se pide `wait`. */
export async function videoPreview(
  path: string,
  assertPath: (path: string) => string,
  ffmpeg?: string,
  { wait = false }: { wait?: boolean } = {}
): Promise<VideoFilePreview | undefined> {
  if (active < 2) active++
  else if (wait)
    await new Promise<void>((resolve) => waiting.push(resolve)) // hereda el cupo de quien termina
  else return videoInfo(path, assertPath)
  try {
    return await readPreview(path, assertPath, ffmpeg)
  } finally {
    const next = waiting.shift()
    if (next) next()
    else active--
  }
}

/**
 * Quien llama valida el ámbito ANTES y DESPUÉS de preparar la miniatura. Los avisos salen del registro de main: valen aunque falle la
 * miniatura o el archivo ya no se pueda leer. Un archivo ilegible sin avisos devuelve `undefined`: no pasa por revisado.
 */
async function readPreview(path: string, assertPath: (path: string) => string, ffmpeg?: string): Promise<VideoFilePreview | undefined> {
  try {
    const real = assertPath(path)
    if (!/\.mp4$/i.test(real) || !hasNoLinks(real)) return undefined
    const version = fileVersion(await stat(real, { bigint: true }))
    const media = await readMedia(real, () => assertPath(path), ffmpeg)
    const warnings = await readVideoWarnings(real)
    // Miniatura, duración y avisos son de la misma versión, o no se responde nada.
    if (assertPath(path) !== real || fileVersion(await stat(real, { bigint: true })) !== version) return undefined
    return media || warnings?.length ? { version, ...media, ...(warnings ? { warnings } : {}) } : undefined
  } catch {
    return undefined
  }
}

async function readMedia(real: string, current: () => string, ffmpeg?: string): Promise<VideoFilePreview | undefined> {
  let file: FileHandle | undefined
  try {
    file = await open(real, 'r')
    const info = await file.stat()
    const now = await stat(current())
    if (!info.isFile() || info.size > MAX_BYTES.mp4 || info.dev !== now.dev || info.ino !== now.ino) return undefined
    const head = Buffer.alloc(Math.min(info.size, 32))
    await file.read(head, 0, head.length, 0)
    if (sniffDocKind(real, head) !== 'mp4') return undefined
    const duration = await durationOf(file, info.size)
    if (duration === null) return undefined
    const poster = ffmpeg ? await posterOf(file, real, info, ffmpeg, duration).catch(() => undefined) : undefined
    return { duration, ...(poster ? { poster } : {}) }
  } catch {
    return undefined
  } finally {
    await file?.close().catch(() => undefined)
  }
}

/** Un cuadro con contenido: el 40 % fijo caía a veces en un fundido con solo el fondo (2 de 34 MP4 reales). */
async function posterOf(file: FileHandle, real: string, info: Stats, ffmpeg: string, duration: number): Promise<string | undefined> {
  let time = duration * 0.4
  // Cerrar la lectura de un FileHandle lo cierra: los candidatos usan su propio descriptor, del mismo archivo validado.
  const sampler = await open(real, 'r')
  try {
    const same = await sampler.stat()
    if (same.dev === info.dev && same.ino === info.ino && same.size === info.size)
      time = posterTime(await candidateFrames(sampler, info.size, ffmpeg, duration), duration)
  } finally {
    await sampler.close().catch(() => undefined)
  }
  return contentFrame(file, info.size, ffmpeg, time)
}
