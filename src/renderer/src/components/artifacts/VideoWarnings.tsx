import { useT } from '../../lib/i18n'

/** Conserva texto y tiempos; los selectores sirven al modelo, no a la tarjeta. */
export function readableVideoWarning(warning: string): string {
  return warning
    .replace(/\s+\[[^\]]*\]\s*$/, '')
    .replace(/\s+\((?:#|[a-z]+:nth-child)[^"]*\)$/i, '')
    .replace(/\b(\d+)\.(\d+)(?=–| s|\))/g, '$1,$2')
    .trim()
}

/** Nota de main: independiente de la respuesta escrita por el modelo. */
export function VideoWarnings({ warnings }: { warnings?: readonly string[] }): React.JSX.Element | null {
  const t = useT()
  if (!warnings?.length) return null
  return (
    <p role="note" className="basis-full text-meta text-warning">
      {t('viewer.video.warnings', {
        warnings: warnings
          .slice(0, 3)
          .map((s) => readableVideoWarning(s).replace('Dato que la persona no dio:', t('viewer.video.unsupplied')))
          .map((s) => (s.length > 160 ? s.slice(0, 157) + '…' : s))
          .join(' · ')
      })}
    </p>
  )
}
