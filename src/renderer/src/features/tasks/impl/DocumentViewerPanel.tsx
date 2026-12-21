import { PptxFileActions } from '../../../components/artifacts/PptxFileActions'
/**
 * Panel del visor de documentos (Fase 0 del plan del visor): abre `path` con `tasks:viewer:open`,
 * sincroniza la vista nativa con `useViewerViewport` y cierra con `tasks:viewer:close` al
 * desmontarse. F1-F4 construyen el visor real por tipo; acá solo se abre/cierra el token y se
 * posiciona la vista — lo que se VE adentro lo pinta `src/viewer/` (otro proceso).
 */
import { useEffect, useRef, useState } from 'react'
import { AlertCircle, ExternalLink, FolderOpen, Loader2, X } from 'lucide-react'
import { getLang } from '@shared/i18n'
import { useT } from '../../../lib/i18n'
import { cw, onTasks } from '../bridge'
import { baseName } from './util'
import { useAppTheme } from '../../../lib/useAppTheme'
import { useViewerViewport } from './useViewerViewport'

type OpenState = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; mode: 'web' | 'classic' }

export function DocumentViewerPanel({
  path,
  visible,
  onClose
}: {
  path: string
  visible: boolean
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const [state, setState] = useState<OpenState>({ kind: 'loading' })
  const { hostRef, shouldShowNative, hasViewport } = useViewerViewport(visible && state.kind !== 'error', state.kind === 'ready')
  const failOpening = useRef<((message: string, reason: 'timeout' | 'error') => void) | undefined>(undefined)
  // El visor lee el tema al abrirse: si la persona cambia el tema con el panel abierto, se vuelve a abrir con el nuevo.
  const theme = useAppTheme()

  useEffect(() => {
    let cancelled = false
    let ready = false
    const openingId = crypto.randomUUID()
    setState({ kind: 'loading' })
    const fail = (message: string, reason: 'timeout' | 'error'): void => {
      if (cancelled) return
      cancelled = true
      setState({ kind: 'error', message })
      // Quitar la superficie nativa antes de mostrar el mensaje; de otro modo puede taparlo.
      void cw('tasks:viewer:close', { openingId, reason }).catch(() => undefined)
    }
    failOpening.current = fail
    const off = onTasks('tasks:viewer:event', (event) => {
      if (event.openingId !== openingId || !ready) return
      if (event.type === 'error' || event.type === 'crashed') fail(t('merr.viewer.openFailed'), 'error')
      if (event.type === 'escape') onClose()
    })
    cw('tasks:viewer:open', { path, lang: getLang(), theme, openingId })
      .then((res) => {
        if (cancelled) return
        if (res.ok) {
          ready = true
          setState({ kind: 'ready', mode: res.mode })
        } else
          fail(
            t(
              res.reason === 'too-large'
                ? 'merr.viewer.tooLarge'
                : res.reason === 'unsupported'
                  ? 'merr.viewer.unsupported'
                  : 'merr.viewer.openFailed'
            ),
            'error'
          )
      })
      .catch(() => fail(t('merr.viewer.openFailed'), 'error'))
    return () => {
      cancelled = true
      if (failOpening.current === fail) failOpening.current = undefined
      off()
      void cw('tasks:viewer:close', { openingId }).catch(() => undefined)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, theme])

  useEffect(() => {
    // Un panel oculto o tapado por un diálogo no es una vista en blanco. La respuesta de open y
    // el attach confirmado son señales distintas: al tener ambas, cancelar el reloj de esta apertura.
    if (!shouldShowNative || state.kind === 'error' || (state.kind === 'ready' && hasViewport)) return
    const fail = failOpening.current
    const timer = setTimeout(() => fail?.(t('viewer.timeout'), 'timeout'), 8_000)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, theme, state.kind, shouldShowNative, hasViewport])

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium" title={path}>
          {baseName(path)}
        </span>
        {/\.pptx$/i.test(path) && <PptxFileActions source={{ kind: 'tasks', path }} />}
        {/\.mp4$/i.test(path) && (
          <button
            type="button"
            onClick={() => void cw('tasks:reveal', { path })}
            title={t('tasks.deliv.finder')}
            aria-label={t('tasks.deliv.finder')}
            className="no-drag rounded-md p-1 text-muted hover:bg-hover"
          >
            <FolderOpen size={14} />
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label={t('tasks.deliv.close')}
          className="rounded-md p-1 text-muted hover:bg-hover hover:text-fg"
        >
          <X size={14} />
        </button>
      </div>
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2 text-xs text-muted" role="status">
        <span className="min-w-0 flex-1">
          {state.kind === 'loading'
            ? t('viewer.loading')
            : state.kind === 'error'
              ? t('merr.viewer.openFailed')
              : /\.mp4$/i.test(path)
                ? t('viewer.video.ready')
                : t(state.mode === 'classic' ? 'viewer.fallback' : 'viewer.ready')}
        </span>
        <button
          type="button"
          className="flex items-center gap-1 rounded-md px-2 py-1 hover:bg-hover hover:text-fg"
          onClick={() => void cw('tasks:openPath', { path }).catch(() => setState({ kind: 'error', message: t('viewer.systemFailed') }))}
        >
          <ExternalLink size={14} /> {t('viewer.openSystem')}
        </button>
      </div>
      <div ref={hostRef} className="relative min-h-0 flex-1">
        {state.kind === 'loading' && (
          <div className="flex h-full items-center justify-center text-muted">
            <Loader2 size={18} className="animate-spin" />
          </div>
        )}
        {state.kind === 'error' && (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-sm text-danger">
            <AlertCircle size={18} />
            <p>{state.message}</p>
          </div>
        )}
      </div>
    </div>
  )
}
