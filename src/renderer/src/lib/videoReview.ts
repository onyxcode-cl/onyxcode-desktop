/**
 * Revisión de cada MP4 entregado, compartida por Chat, Code y Overdrive. Se consulta aparte de la miniatura: una miniatura lenta, fallida o
 * sin turno no retrasa ni borra los avisos. Mientras no hay respuesta está pendiente; nunca se da por revisado lo que no lo está.
 */
import { useEffect, useState } from 'react'
import type { VideoFilePreview } from '@shared/ipc-extras'
import { cw } from '../features/tasks/bridge'
import { getExtras } from './extrasApi'

export interface VideoReview {
  state: 'pending' | 'clean' | 'warnings' | 'unreviewed'
  video?: VideoFilePreview
}

const PENDING: VideoReview = { state: 'pending' }
/** Sin respuesta en este plazo deja de decir «revisando». No se reintenta: la respuesta tardía o el próximo refresco la completan. */
const REVIEW_TIMEOUT_MS = 15_000

export function reviewOf(video: VideoFilePreview | undefined): VideoReview {
  return { state: !video?.warnings ? 'unreviewed' : video.warnings.length ? 'warnings' : 'clean', video }
}

/** `posters: false` = duración y avisos; `true` = además la miniatura, cuando le toque el turno. */
export async function requestVideo(path: string, task: boolean, posters: boolean): Promise<VideoFilePreview | undefined> {
  if (task) return (await cw('tasks:previewFile', { path, posters })).video
  return (await getExtras()?.invoke('extras:chatFile:info', { paths: [path], posters }))?.[0]?.video
}

/** `version` distingue dos exportaciones a la misma ruta: la revisión de una no vale para la otra. */
export interface ReviewedFile {
  path: string
  version: string
}
const keyOf = (f: ReviewedFile): string => `${f.path}|${f.version}`

/** Pide una vez la revisión de cada archivo cada vez que cambia `files` (memorizar la lista). */
export function useVideoReviews(files: readonly ReviewedFile[], task: boolean): (file: ReviewedFile) => VideoReview {
  const [reviews, setReviews] = useState<ReadonlyMap<string, VideoReview>>(new Map())
  useEffect(() => {
    if (!files.length) return
    let alive = true
    const current = new Set(files.map(keyOf))
    const answered = new Set<string>()
    const settle = (key: string, review: VideoReview): void => {
      if (alive) setReviews((prev) => new Map([...prev].filter(([k]) => current.has(k))).set(key, review))
    }
    // Sin respuesta se conservan los avisos ya conocidos de esa versión, nunca un «sin avisos».
    const fail = (key: string): void => {
      if (alive) setReviews((prev) => (prev.get(key)?.state === 'warnings' ? prev : new Map(prev).set(key, reviewOf(undefined))))
    }
    for (const file of files)
      requestVideo(file.path, task, false).then(
        (video) => {
          answered.add(keyOf(file))
          settle(keyOf(file), reviewOf(video))
        },
        () => {
          answered.add(keyOf(file))
          fail(keyOf(file))
        }
      )
    const timer = setTimeout(() => {
      for (const key of current) if (!answered.has(key)) fail(key)
    }, REVIEW_TIMEOUT_MS)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [files, task])
  return (file) => reviews.get(keyOf(file)) ?? PENDING
}
