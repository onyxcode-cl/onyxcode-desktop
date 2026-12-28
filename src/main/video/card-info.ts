/** Datos de un MP4 para su tarjeta (Chat, Code y Overdrive): los avisos se piden aparte de la miniatura. */
import type { VideoFilePreview } from '@shared/ipc-extras'
import { videoInfo, videoPreview } from './preview'
import { videoService } from './service'

/** `posters: false` = duración y avisos, sin miniatura ni cupo; `true` = espera turno para la miniatura. */
export async function videoCardInfo(
  path: string,
  assertPath: (path: string) => string,
  posters?: boolean
): Promise<VideoFilePreview | undefined> {
  if (posters === false) return videoInfo(path, assertPath)
  const pieces = videoService().asegurarPiezasVideo()
  return videoPreview(path, assertPath, pieces.state === 'ready' ? pieces.paths.ffmpeg : undefined, { wait: posters === true })
}
