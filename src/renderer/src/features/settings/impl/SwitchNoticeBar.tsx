import { useState } from 'react'
import { errorMessage } from '../../../lib/opencode'
import { Check } from 'lucide-react'
import { Button } from '../../../components/Button'
import { useT } from '../../../lib/i18n'
import type { SwitchNotice } from './reconcileModels'

/** Aviso breve «Ahora usas …» tras cambiar de cuenta, con «Deshacer». */
export function SwitchNoticeBar({ notice, onClose }: { notice: SwitchNotice | null; onClose: () => void }): React.JSX.Element | null {
  const t = useT()
  const [failed, setFailed] = useState<{ notice: SwitchNotice; detail: string } | null>(null)
  const [busy, setBusy] = useState(false)
  if (!notice) return null
  return (
    <div
      role="status"
      data-testid="switch-notice"
      className="mt-2 flex flex-wrap items-center gap-2 rounded-ctl bg-success/10 px-3 py-2 text-xs ring-1 ring-success/30 ring-inset"
    >
      <Check size={13} className="text-success" aria-hidden />
      <span className="min-w-0 flex-1 text-fg">{notice.text}</span>
      <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        onClick={() => {
          setBusy(true)
          setFailed(null)
          void notice
            .undo()
            .then(onClose, (err) => setFailed({ notice, detail: errorMessage(err) }))
            .finally(() => setBusy(false))
        }}
      >
        {t('models.switched.undo')}
      </Button>
      {failed?.notice === notice && (
        <span role="alert" className="text-danger">
          {failed.detail}
        </span>
      )}
      <Button disabled={busy} size="sm" variant="ghost" aria-label={t('models.switched.dismiss')} onClick={onClose}>
        ×
      </Button>
    </div>
  )
}
