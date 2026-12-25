import type { PriceStatus } from '@shared/ai-availability'
import { useT } from '../lib/i18n'

/** Precio de un modelo en una lista: gratis confirmado, de pago o sin confirmar. */
export function ModelPrice({ status }: { status: PriceStatus | null }): React.JSX.Element | null {
  const t = useT()
  if (!status) return null
  return (
    <span
      data-price={status}
      title={t(`common.modelPrice.${status}.title`)}
      className={`shrink-0 text-caption ${status === 'free' ? 'text-success' : 'text-subtle desk:text-muted'}`}
    >
      {t(`common.modelPrice.${status}`)}
    </span>
  )
}
