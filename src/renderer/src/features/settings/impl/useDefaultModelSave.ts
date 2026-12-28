import { useRef, useState } from 'react'
import type { ModelRef, Settings } from '@shared/types'

/** En Bienvenida se comparte entre pasos. Solo la última elección puede cambiar el aviso. */
export function useDefaultModelSave(update: (patch: Partial<Settings>) => Promise<void>) {
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const attempt = useRef(0)
  const save = async (defaultModel: ModelRef): Promise<void> => {
    const id = ++attempt.current
    setFailed(false)
    setBusy(true)
    try {
      await update({ defaultModel })
    } catch {
      if (id === attempt.current) setFailed(true)
    } finally {
      if (id === attempt.current) setBusy(false)
    }
  }
  return { save, failed, busy }
}
