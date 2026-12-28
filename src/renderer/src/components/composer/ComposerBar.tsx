/** Piezas de la caja de escribir de escritorio, iguales en Chat, Code y Overdrive. Medidas y materiales: `app/desktop/conversation.css`. */
import type { ReactNode } from 'react'
import { ArrowUp, Loader2, Square } from 'lucide-react'

/** Columna del compositor: caja de 736 px como máximo y 24 px de margen a cada lado. */
export const COMPOSER_WIDTH = 'mx-auto w-full max-w-3xl px-6 desk:max-w-[calc(var(--composer-width)+48px)]'
/** El campo de texto: una línea, crece con lo escrito hasta el tope de cada modo y luego se desplaza. Cada modo pone su tono de ayuda. */
export const COMPOSER_TEXT =
  'block w-full resize-none bg-transparent px-4 pt-4 pb-2.5 text-[15px] leading-6 outline-none placeholder:truncate disabled:opacity-60'

/** Estado que NO es el de siempre (proyecto elegido, comparación armada, otra carpeta): a la vista, sobre el texto. Vacía no ocupa. */
export function ComposerContext({ children }: { children: ReactNode }): React.JSX.Element {
  return <div className="flex flex-wrap items-center gap-1.5 px-3 pt-3 empty:hidden">{children}</div>
}

interface SendState {
  label: string
  title?: string
  disabled?: boolean
  onClick: () => void
}

/** Botón redondo: flecha para enviar, cuadrado para detener. Con los dos (Code: hay algo escrito mientras trabaja) se ven ambos. */
export function ComposerSend({
  send,
  stop,
  sending
}: {
  send?: SendState
  stop?: SendState
  /** El envío ya salió y se está preparando: el botón espera. */
  sending?: string
}): React.JSX.Element {
  const base =
    'no-drag relative z-10 flex size-[30px] shrink-0 items-center justify-center rounded-full ml-1 transition desk:@max-[24rem]:ml-0'
  if (sending)
    return (
      <button
        type="button"
        disabled
        data-composer-round=""
        data-testid="composer-sending"
        title={sending}
        aria-label={sending}
        className={`${base} bg-accent text-accent-fg opacity-70`}
      >
        <Loader2 size={16} className="animate-spin motion-reduce:animate-none" aria-hidden />
      </button>
    )
  return (
    <>
      {stop && (
        <button
          type="button"
          data-composer-round=""
          data-composer-stop=""
          onClick={stop.onClick}
          title={stop.title ?? stop.label}
          aria-label={stop.label}
          className={`${base} bg-fg text-bg hover:opacity-85`}
        >
          <Square size={11} fill="currentColor" aria-hidden />
        </button>
      )}
      {send && (
        <button
          type="button"
          data-composer-round=""
          data-composer-send=""
          onClick={send.onClick}
          disabled={send.disabled}
          title={send.title ?? send.label}
          aria-label={send.label}
          className={`${base} bg-accent text-accent-fg hover:opacity-90 desk:disabled:bg-hover desk:disabled:text-muted desk:disabled:opacity-100`}
        >
          <ArrowUp size={17} strokeWidth={2.25} aria-hidden />
        </button>
      )}
    </>
  )
}

/** La única fila: «+», permiso y modo a la izquierda; modelo, esfuerzo, voz y enviar a la derecha. */
export function ComposerBar({ start, model, end }: { start: ReactNode; model?: ReactNode; end: ReactNode }): React.JSX.Element {
  return (
    <div data-composer-row="" className="flex min-w-0 flex-nowrap items-center gap-0.5 px-2.5 pt-1 pb-3 desk:@container">
      {start}
      <span className="min-w-0 flex-1" />
      {/* Lo único que cede es el nombre del modelo («…»): el resto de la fila siempre tiene su sitio reservado. */}
      <div className="flex min-w-0 shrink items-center [&>*]:shrink-0 [&>:has([data-model-picker])]:min-w-0 [&>:has([data-model-picker])]:shrink">
        {model}
      </div>
      {end}
    </div>
  )
}
