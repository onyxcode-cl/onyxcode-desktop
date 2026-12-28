import { useEffect, useState } from 'react'
import type { OpencodeInfo } from '@shared/types'
import { Button } from '../../../components/Button'
import { api } from '../../../lib/api'
import { canUseBundled, engineNoticeText, engineSummary } from '../../../lib/engine-notice'
import { useT } from '../../../lib/i18n'
import { useBundledSwitch } from '../../../lib/use-bundled-switch'
import { useServer } from '../../../stores/server'
import { Row } from './ui'

/** Ajustes > Acerca de > Motor: cuál está en marcha y de dónde sale; con una ruta elegida, permite volver al incluido. */
export function EngineRow(): React.JSX.Element {
  const t = useT()
  const state = useServer((s) => s.status.state)
  const [engine, setEngine] = useState<OpencodeInfo | null>(null)
  const { phase, root, start, confirm, close } = useBundledSwitch<HTMLSpanElement>(setEngine)

  useEffect(() => {
    let alive = true
    void api.invoke('app:opencodeInfo').then((r) => {
      if (alive && r.ok) setEngine(r.data)
    })
    return () => {
      alive = false
    }
  }, [state])

  const external = engine?.found === true && engine.source !== 'bundled'
  const note = engineNoticeText(engine)
  const status =
    phase.name === 'confirm'
      ? t('notices.engine.busy')
      : phase.name === 'switching'
        ? t('notices.engine.switching')
        : phase.name === 'done'
          ? t('notices.engine.done')
          : null

  return (
    <Row
      label={t('settings.about.engine')}
      description={
        <span data-testid="engine-origin" data-source={engine?.source ?? undefined}>
          {external && <span className="block font-mono break-all select-text">{engine.path}</span>}
          {engine?.source === 'env' && <span className="block">{t('notices.engine.pinned')}</span>}
          {phase.name === 'idle' && note && <span className="block">{note}</span>}
          {phase.name === 'error' && (
            <span role="alert" className="block text-danger">
              {phase.message}
            </span>
          )}
          <span role="status" className="block text-fg">
            {status}
          </span>
        </span>
      }
    >
      <span ref={root} tabIndex={-1} className="outline-none flex flex-col items-end gap-2">
        <span className="font-mono text-sm desk:text-meta desk:text-muted">{engineSummary(engine) ?? '—'}</span>
        {phase.name === 'confirm' ? (
          <span className="flex gap-2">
            <Button size="sm" onClick={close}>
              {t('notices.engine.cancel')}
            </Button>
            <Button size="sm" variant="primary" onClick={confirm}>
              {t('notices.engine.confirm')}
            </Button>
          </span>
        ) : (
          canUseBundled(engine) && (
            <Button size="sm" onClick={start} disabled={phase.name === 'switching'}>
              {t('notices.engine.use')}
            </Button>
          )
        )}
      </span>
    </Row>
  )
}
