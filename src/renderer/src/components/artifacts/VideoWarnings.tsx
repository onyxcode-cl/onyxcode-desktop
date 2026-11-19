import { useT } from '../../lib/i18n'

/** Nota de main: independiente de la respuesta escrita por el modelo. */
export function VideoWarnings({ warnings }: { warnings?: readonly string[] }): React.JSX.Element | null {
  const t = useT()
  if (!warnings?.length) return null
  return (
    <p role="note" className="basis-full text-meta text-warning">
      {t('viewer.video.warnings', {
        warnings: warnings
          .slice(0, 3)
          .map((s) => (s.length > 160 ? s.slice(0, 157) + '…' : s))
          .join(' · ')
      })}
    </p>
  )
}
