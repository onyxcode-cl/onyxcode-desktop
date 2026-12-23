import { useEffect, useState } from 'react'
import { Film } from 'lucide-react'
import type { VideoFilePreview } from '@shared/ipc-extras'
import { useT } from '../../lib/i18n'
import { requestVideo } from '../../lib/videoReview'

let running = 0
const queue: (() => void)[] = []
/** Dos miniaturas a la vez. La función devuelta suelta el turno (o la espera) de una tarjeta que ya no se ve. */
function takeTurn(job: () => Promise<void>): () => void {
  let state: 'waiting' | 'running' | 'done' = 'waiting'
  const release = (): void => {
    if (state === 'waiting') queue.splice(queue.indexOf(start), 1)
    else if (state === 'running') {
      running--
      queue.shift()?.()
    }
    state = 'done'
  }
  const start = (): void => {
    state = 'running'
    running++
    void job().then(release, release)
  }
  if (running < 2) start()
  else queue.push(start)
  return release
}

export function VideoThumbnail({
  path,
  onOpen,
  task = false,
  preview,
  known
}: {
  path: string
  onOpen: () => void
  task?: boolean
  /** Quien ya pide la miniatura por su cuenta (Chat) la pasa aquí. */
  preview?: VideoFilePreview
  /** Lo que ya se sabe (la duración) mientras llega la miniatura. */
  known?: VideoFilePreview
}): React.JSX.Element {
  const t = useT()
  const [result, setResult] = useState<{ path: string; video?: VideoFilePreview } | null>(null)
  useEffect(() => {
    if (preview) return
    let alive = true
    const release = takeTurn(async () => {
      const video = await requestVideo(path, task, true)
      if (alive) setResult({ path, video })
    })
    return () => {
      alive = false
      release()
    }
  }, [path, task, preview])
  // Una miniatura de otra versión del archivo no representa lo que hay ahora.
  const own = result?.path === path ? result.video : undefined
  const stale = known?.version !== undefined && own?.version !== undefined && own.version !== known.version
  const video = preview ?? (stale ? known : (own ?? known))
  const seconds = video?.duration === undefined ? null : Math.round(video.duration)
  const duration = seconds === null ? null : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  return (
    <button
      type="button"
      aria-label={t('viewer.video.preview')}
      onClick={onOpen}
      className="relative my-1 flex h-24 w-32 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-code text-accent"
    >
      {video?.poster ? <img src={video.poster} alt="" className="h-full w-full object-contain" /> : <Film size={24} aria-hidden="true" />}
      {duration && <span className="absolute bottom-1 right-1 rounded bg-black/80 px-1 text-xs text-white">{duration}</span>}
    </button>
  )
}
