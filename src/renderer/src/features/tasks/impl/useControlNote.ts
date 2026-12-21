import { useEffect, useRef, useState } from 'react'
import { isRemoteSurface } from '../../../lib/platform'
import { cw } from '../bridge'
import { useTasks } from './store'

/** La nota es una vista del mismo chat. Solo main puede confirmar si cabe en el escritorio. */
export function useControlNote(activeId: string | null, available: boolean) {
  const status = useTasks((s) => s.chatStatus)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [placed, setPlaced] = useState<string | null>(null)
  const body = useRef<HTMLDivElement>(null)
  const id = available && !isRemoteSurface() && status?.state === 'active' && status.sessionId === activeId ? activeId : null
  const requested = id && expanded !== id ? id : null
  const compact = !!requested && placed === requested

  useEffect(() => {
    if (status?.state === 'idle') setExpanded(null)
    else if (status?.expand && status.sessionId) setExpanded(status.sessionId)
  }, [status])

  useEffect(() => {
    if (!requested) {
      setPlaced(null)
      return
    }
    let current = true
    void cw('computer:chatLayout', { sessionId: requested, layout: 'note' })
      .catch(() => false)
      .then((ok) => {
        if (!current) return
        setPlaced(ok ? requested : null)
        if (!ok) setExpanded(requested)
      })
    return () => {
      current = false
      void cw('computer:chatLayout', { sessionId: requested, layout: 'chat' }).catch(() => undefined)
    }
  }, [requested])

  useEffect(() => {
    const node = body.current
    if (!compact || !requested || !node || typeof ResizeObserver === 'undefined') return
    let last = 0
    const update = (): void => {
      // El compositor crece con las líneas, los adjuntos y los avisos. Electron espera DIP.
      const scale = window.outerWidth / window.innerWidth || 1
      const height = Math.max(245, Math.min(440, Math.ceil((node.getBoundingClientRect().bottom + 2) * scale)))
      if (last === height) return
      last = height
      void cw('computer:chatLayout', { sessionId: requested, layout: 'note', height }).catch(() => undefined)
    }
    const observer = new ResizeObserver(update)
    observer.observe(node)
    return () => observer.disconnect()
  }, [compact, requested])

  return {
    body,
    compact,
    expand: () => setExpanded(id),
    collapse: id ? () => setExpanded(null) : undefined,
    flip: () => {
      if (id) void cw('computer:chatLayout', { sessionId: id, layout: 'flip' }).catch(() => undefined)
    }
  }
}
