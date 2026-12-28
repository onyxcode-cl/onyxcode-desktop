import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { OpencodeInfo } from '@shared/types'
import { useServer } from '../stores/server'
import { useSessions } from '../stores/sessions'
import { call } from './api'
import { useT } from './i18n'

/** Fases del cambio: aviso normal, pide confirmar (hay trabajo en marcha), cambiando, terminado o con un motivo de fallo. */
export type SwitchPhase =
  { name: 'idle' } | { name: 'confirm' } | { name: 'switching' } | { name: 'done' } | { name: 'error'; message: string }

/** ¿Hay alguna sesión trabajando ahora? Reiniciar el motor la cortaría. */
function hasRunningWork(): boolean {
  return Object.values(useSessions.getState().status).some((s) => s === 'busy' || s === 'retry')
}

export interface BundledSwitch<E extends HTMLElement> {
  phase: SwitchPhase
  /** Contenedor de los botones: al cambiar de fase, el foco pasa al primero o, si no queda ninguno, al contenedor (con `tabIndex={-1}`). */
  root: RefObject<E | null>
  /** Cambia al motor incluido; con trabajo en marcha, antes pide confirmar. */
  start: () => void
  confirm: () => void
  close: () => void
}

/** «Usar el motor incluido»: lo comparten la franja del motor y Ajustes > Acerca de. Solo dice «listo» si tras reiniciar es el incluido. */
export function useBundledSwitch<E extends HTMLElement>(onInfo: (info: OpencodeInfo) => void): BundledSwitch<E> {
  const t = useT()
  const [phase, setPhase] = useState<SwitchPhase>({ name: 'idle' })
  const root = useRef<E>(null)

  // El botón que tenía el foco desaparece al cambiar de fase: el foco pasa al primer botón del aviso.
  useEffect(() => {
    if (phase.name === 'idle') return
    const el = root.current?.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? root.current
    el?.focus()
  }, [phase.name])

  const confirm = useCallback(() => {
    const run = async (): Promise<SwitchPhase> => {
      const res = await call('app:useBundledEngine')
      if (res.status === 'pinned') return { name: 'error', message: t('notices.engine.pinned') }
      if (res.status === 'unavailable') return { name: 'error', message: t('notices.engine.unavailable') }
      await useServer.getState().restart()
      const err = useServer.getState().error
      if (err) return { name: 'error', message: t('notices.engine.restartFailed', { error: err.split('\n')[0] }) }
      const current = await call('app:opencodeInfo')
      onInfo(current)
      if (!current.found || current.source !== 'bundled') return { name: 'error', message: t('notices.engine.unavailable') }
      return { name: 'done' }
    }
    setPhase({ name: 'switching' })
    void run()
      .catch((): SwitchPhase => ({ name: 'error', message: t('notices.engine.failed') }))
      .then(setPhase)
  }, [t, onInfo])

  const start = useCallback(() => {
    if (hasRunningWork()) setPhase({ name: 'confirm' })
    else confirm()
  }, [confirm])

  const close = useCallback(() => setPhase({ name: 'idle' }), [])
  return { phase, root, start, confirm, close }
}
