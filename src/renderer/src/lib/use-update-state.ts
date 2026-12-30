import { useCallback, useEffect, useRef, useState } from 'react'
import type { UpdateState } from '@shared/update-check'
import { api, call } from './api'
import { downloadUrl, type UpdateActionId } from './update-notice'
import { isRemoteSurface } from './platform'
import { t } from '@shared/i18n'

/** Un rechazo pertenece al intento que lo produjo. La descarga puede avanzar desde otra vista. */
export function useUpdateState() {
  const [state, setState] = useState<UpdateState | null>(null)
  const [actionError, setActionError] = useState('')
  const latest = useRef<UpdateState | null>(null)
  const revision = useRef(0)
  const advance = useCallback(() => ++revision.current, [])
  const receive = useCallback(
    (next: UpdateState) => {
      const prev = latest.current
      // Releer la misma oferta o descubrir que la carpeta no admite instalación conserva el motivo.
      if (
        prev &&
        (prev.install.phase !== next.install.phase ||
          prev.install.version !== next.install.version ||
          prev.latest?.version !== next.latest?.version ||
          (!prev.installable && next.installable) ||
          prev.available !== next.available)
      ) {
        advance()
        setActionError('')
      }
      latest.current = next
      setState(next)
    },
    [advance]
  )
  useEffect(() => {
    // PWA del celular: no hay actualizador (el Mac se actualiza solo desde el Mac); ni se pide el estado ni se escuchan eventos.
    if (isRemoteSurface()) return
    let alive = true
    call('app:updateState')
      .then((s) => {
        if (alive && !latest.current) receive(s)
      })
      .catch(() => undefined)
    const off = api.on('app:updateState', receive)
    // Progreso de la descarga: solo cambia la parte `install` del estado.
    const offProgress = api.on('app:updateProgress', (install) => {
      if (latest.current) receive({ ...latest.current, install })
    })
    return () => {
      alive = false
      advance()
      off()
      offProgress()
    }
  }, [advance, receive])
  // Los eventos de main ya traen el estado nuevo. Una respuesta en vuelo no debe sustituirlo.
  const acceptReply = () => {
    const base = latest.current
    const mine = revision.current
    return (next: UpdateState): void => {
      if (mine === revision.current && base === latest.current) receive(next)
    }
  }
  const act = (id: UpdateActionId): void => {
    if (!state) return
    // Abrir la página externa no sustituye el intento que sigue en curso.
    const mine = id === 'download-manual' ? revision.current : advance()
    runUpdateAction(id, state, acceptReply(), setActionError, () => mine === revision.current)
  }
  const checkNow = async (): Promise<UpdateState | null> => {
    const accept = acceptReply()
    const result = await api.invoke('app:checkUpdates')
    if (!result.ok) return null
    accept(result.data)
    // La respuesta puede adelantarse al evento final. El texto de «Buscar ahora» corresponde
    // a la consulta terminada, salvo que ya se haya recibido una comprobación más reciente.
    const current = latest.current
    return current && (current.lastCheck ?? 0) > (result.data.lastCheck ?? 0) ? current : result.data
  }
  return { state, actionError, act, checkNow }
}

/** Ejecuta la acción de un botón del aviso. El renderer solo pide acciones: URLs y rutas las decide main. */
export function runUpdateAction(
  id: UpdateActionId,
  state: UpdateState,
  setState: (s: UpdateState) => void,
  onError?: (message: string) => void,
  canReportError: () => boolean = () => true
): void {
  const apply = (p: Promise<UpdateState>): void => {
    onError?.('')
    p.then(setState).catch((err: unknown) => {
      if (!canReportError()) return
      // Si main rechaza (p.ej. la copia no se puede actualizar sola), se dice por qué y se relee el estado: «installable» habrá cambiado.
      const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : ''
      onError?.(msg || t('notices.update.actionFailed'))
      call('app:updateState')
        .then(setState)
        .catch(() => undefined)
    })
  }
  switch (id) {
    case 'install':
    case 'retry':
      return apply(call('app:updateDownload'))
    case 'cancel':
      return apply(call('app:updateCancel'))
    case 'restart':
      return apply(call('app:updateInstall'))
    case 'download-manual': {
      const url = downloadUrl(state)
      if (url) void api.invoke('app:openExternal', { url })
      return
    }
    case 'later':
      if (state.install.phase === 'error') return apply(call('app:updateCancel'))
      if (state.latest) return apply(call('app:dismissUpdate', { version: state.latest.version }))
  }
}
