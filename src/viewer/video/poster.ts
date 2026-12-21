/**
 * Póster del visor de MP4: un cuadro con contenido en lugar del primero. Muchos videos entran desde el fondo
 * liso (el primer cuadro sale en blanco o de un solo color: 14 de 34 MP4 reales en
 * `Revision-Lazunox/continuacion-2026-12-18/video-calidad/ronda5`). Solo cambia la imagen previa al reproducir;
 * el video y su reproducción empiezan en el segundo 0 como siempre.
 */

/** Instantes candidatos (fracción de la duración): lejos de la entrada y del cierre. */
export const POSTER_FRACTIONS: readonly number[] = [0.25, 0.35, 0.45, 0.55, 0.65, 0.75]
/** Lado de la miniatura gris con la que se puntúa cada candidato (la misma escala que el inspector de video). */
export const POSTER_SAMPLE = 64

/** Energía de bordes de una miniatura gris cuadrada: sube con texto, dibujos y formas; un fondo liso o un degradado da casi 0. */
export function edgeEnergy(gray: ArrayLike<number>, size = POSTER_SAMPLE): number {
  let energy = 0
  for (let y = 1; y < size; y++)
    for (let x = 1; x < size; x++) {
      const p = y * size + x
      energy += Math.max(0, Math.abs(gray[p]! - gray[p - 1]!) + Math.abs(gray[p]! - gray[p - size]!) - 6)
    }
  return energy
}

/** RGBA (getImageData) → gris de un byte por píxel. */
export function toGray(rgba: ArrayLike<number>): Uint8Array {
  const gray = new Uint8Array(Math.floor(rgba.length / 4))
  for (let i = 0; i < gray.length; i++) gray[i] = Math.round(0.299 * rgba[i * 4]! + 0.587 * rgba[i * 4 + 1]! + 0.114 * rgba[i * 4 + 2]!)
  return gray
}

/** El candidato con más contenido; a igualdad, el más temprano. Sin contenido en ninguno, no hay póster. */
export function pickPosterTime(samples: readonly { time: number; energy: number }[]): number | undefined {
  let best: { time: number; energy: number } | undefined
  for (const s of samples) if (Number.isFinite(s.energy) && s.energy > 0 && (!best || s.energy > best.energy)) best = s
  return best?.time
}

const settle = (video: HTMLVideoElement, event: 'loadeddata' | 'seeked', ms: number): Promise<boolean> =>
  new Promise((resolve) => {
    const done = (ok: boolean): void => {
      clearTimeout(timer)
      video.removeEventListener(event, onEvent)
      video.removeEventListener('error', onError)
      resolve(ok)
    }
    const onEvent = (): void => done(true)
    const onError = (): void => done(false)
    const timer = setTimeout(() => done(false), ms)
    video.addEventListener(event, onEvent)
    video.addEventListener('error', onError)
  })

/**
 * Decodifica unos pocos cuadros en un elemento propio (nunca toca el reproductor visible) y devuelve un blob: con el
 * más representativo. Cualquier fallo (sin decodificador, tiempo agotado, lienzo no disponible) devuelve undefined
 * y el visor queda como antes.
 */
export async function findPoster(src: string, signal: AbortSignal): Promise<string | undefined> {
  const video = document.createElement('video')
  video.muted = true
  video.preload = 'auto'
  video.playsInline = true
  try {
    video.src = src
    if (!(await settle(video, 'loadeddata', 8000)) || signal.aborted) return undefined
    const duration = video.duration
    if (!Number.isFinite(duration) || duration <= 0 || !video.videoWidth || !video.videoHeight) return undefined
    const small = document.createElement('canvas')
    small.width = small.height = POSTER_SAMPLE
    const ctx = small.getContext('2d', { willReadFrequently: true })
    if (!ctx) return undefined
    const samples: { time: number; energy: number }[] = []
    for (const fraction of POSTER_FRACTIONS) {
      video.currentTime = duration * fraction
      if (!(await settle(video, 'seeked', 4000)) || signal.aborted) return undefined
      ctx.drawImage(video, 0, 0, POSTER_SAMPLE, POSTER_SAMPLE)
      samples.push({ time: video.currentTime, energy: edgeEnergy(toGray(ctx.getImageData(0, 0, POSTER_SAMPLE, POSTER_SAMPLE).data)) })
    }
    const time = pickPosterTime(samples)
    if (time === undefined) return undefined
    video.currentTime = time
    if (!(await settle(video, 'seeked', 4000)) || signal.aborted) return undefined
    const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight))
    const frame = document.createElement('canvas')
    frame.width = Math.max(1, Math.round(video.videoWidth * scale))
    frame.height = Math.max(1, Math.round(video.videoHeight * scale))
    frame.getContext('2d')?.drawImage(video, 0, 0, frame.width, frame.height)
    const blob = await new Promise<Blob | null>((resolve) => frame.toBlob(resolve, 'image/jpeg', 0.88))
    return blob && !signal.aborted ? URL.createObjectURL(blob) : undefined
  } catch {
    return undefined
  } finally {
    video.removeAttribute('src')
    video.load()
  }
}
