import { useEffect, useRef, useState } from 'react'
import { Check, CircleAlert, Copy } from 'lucide-react'
import { useT } from '../lib/i18n'
import { announce } from '../lib/announce'
import { isRemoteSurface } from '../lib/platform'

/** Botón de copiar reutilizable (código, mensajes). */
export function CopyButton({
  text,
  label,
  className = '',
  showLabel = false,
  size = 13
}: {
  text: string | (() => string)
  label?: string
  className?: string
  showLabel?: boolean
  size?: number
}): React.JSX.Element {
  const tr = useT()
  const labelText = label ?? tr('common.copy')
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  const request = useRef(0)
  const reset = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(
    () => () => {
      request.current++
      clearTimeout(reset.current)
    },
    []
  )
  const copy = async (): Promise<void> => {
    const id = ++request.current
    let failed = false
    try {
      await navigator.clipboard.writeText(typeof text === 'function' ? text() : text)
    } catch {
      if (isRemoteSurface()) return
      failed = true
    }
    // El aviso pertenece al último clic y desaparece si el mensaje se desmonta.
    if (id !== request.current) return
    clearTimeout(reset.current)
    setStatus(failed ? 'failed' : 'copied')
    if (failed) announce(tr('chat.msg.copyFailed'), 'assertive')
    else announce(tr('common.copied'))
    reset.current = setTimeout(() => setStatus('idle'), failed ? 3000 : 1500)
  }
  const caption = status === 'idle' ? labelText : tr(status === 'copied' ? 'common.copied' : 'chat.msg.copyFailed')
  return (
    <button
      type="button"
      onClick={copy}
      title={caption}
      aria-label={labelText}
      className={`no-drag inline-flex items-center gap-1 rounded-md px-1.5 py-1 desk:justify-center desk:min-h-6 desk:min-w-6 text-muted transition-colors hover:bg-hover hover:text-fg ${className}`}
    >
      {status === 'copied' ? (
        <Check size={size} className="text-success" />
      ) : status === 'failed' ? (
        <CircleAlert size={size} className="text-danger" />
      ) : (
        <Copy size={size} />
      )}
      {showLabel && <span>{caption}</span>}
    </button>
  )
}
