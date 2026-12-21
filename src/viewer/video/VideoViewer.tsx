import { useEffect, useState } from 'react'
import { docUrl } from '../params'
import { tv, type ViewerLang } from '../i18n'
import { findPoster } from './poster'

export function VideoViewer({ token, lang }: { token: string; lang: ViewerLang }): React.JSX.Element {
  const [failed, setFailed] = useState(false)
  // Póster con contenido (blob: local, permitido por img-src del visor). La reproducción empieza en el segundo 0.
  const [poster, setPoster] = useState<string>()
  useEffect(() => {
    const abort = new AbortController()
    let url: string | undefined
    void findPoster(docUrl(token), abort.signal).then((found) => {
      if (abort.signal.aborted) {
        if (found) URL.revokeObjectURL(found)
        return
      }
      url = found
      setPoster(found)
    })
    return () => {
      abort.abort()
      if (url) URL.revokeObjectURL(url)
      setPoster(undefined)
    }
  }, [token])
  return (
    <div className="viewer-center" style={{ height: '100vh', background: '#111' }}>
      {failed ? (
        <p role="alert">{tv(lang, 'videoFailed')}</p>
      ) : (
        <video
          src={docUrl(token)}
          poster={poster}
          controls
          muted
          playsInline
          preload="metadata"
          aria-label={tv(lang, 'videoLabel')}
          onError={() => setFailed(true)}
          style={{ width: '100%', height: '100%', objectFit: 'contain' }}
        />
      )}
    </div>
  )
}
