/**
 * Avisos de los permisos de macOS que comparten la bienvenida, el asistente y la tarjeta de Ajustes: reiniciar para Grabación de
 * pantalla, app fuera de Aplicaciones y la ayuda «Los permisos no se activan». La reparación requiere una confirmación local.
 */
import { useLayoutEffect, useRef, useState } from 'react'
import { AlertTriangle, RotateCw, Wrench } from 'lucide-react'
import { DISPLAY_NAME } from '@shared/brand'
import type { AppLocation } from '@shared/mac-permissions'
import type { MacRepairResult, TasksConnection } from '@shared/ipc-tasks'
import { cw } from '../tasks/bridge'
import { Button } from '../../components/Button'
import { call } from '../../lib/api'
import { useT } from '../../lib/i18n'

/** «Mueve Lazunox a Aplicaciones…» cuando corre translocada o desde el .dmg. */
export function AppLocationNotice({ location }: { location: AppLocation | null | undefined }): React.JSX.Element | null {
  const t = useT()
  if (!location) return null
  return (
    <div
      role="alert"
      className="mt-3 flex items-start gap-2 rounded-ctl bg-inset px-3.5 py-3 text-left text-[13px] leading-[18px] text-muted"
    >
      <AlertTriangle size={16} className="mt-0.5 shrink-0 text-warning" />
      <p>{t(location === 'translocated' ? 'wizard.perms.location.translocated' : 'wizard.perms.location.volume', { app: DISPLAY_NAME })}</p>
    </div>
  )
}

/** Guía de 2 líneas para dar Grabación de pantalla / Acceso total al disco: en macOS la app no aparece sola en esas listas. */
export function AppAccessGuide(): React.JSX.Element {
  const t = useT()
  return (
    <p className="mt-3 text-left text-[12px] leading-[17px] text-muted" data-testid="preflight-app-guide">
      {t('preflight.perms.guide', { app: DISPLAY_NAME })}
    </p>
  )
}

/** Accesibilidad concedida y Pantalla no: explica el reinicio de inmediato y lo ofrece. */
export function ScreenRestartNotice(): React.JSX.Element {
  const t = useT()
  return (
    <div role="status" className="mt-3 rounded-ctl bg-inset px-3.5 py-3 text-left text-[13px] leading-[18px]">
      <p className="font-medium text-fg">{t('wizard.perms.restart.title')}</p>
      <p className="mt-1 text-muted">{t('wizard.perms.restart.body', { app: DISPLAY_NAME })}</p>
      <div className="mt-2">
        <Button variant="primary" onClick={() => void call('app:relaunch')}>
          <RotateCw size={14} /> {t('wizard.perms.restart.button', { app: DISPLAY_NAME })}
        </Button>
      </div>
    </div>
  )
}

type RepairFeedback = Exclude<MacRepairResult, 'cancelled' | 'ready'> | 'working'
/** La confirmación, la elección de permisos y la verificación se hacen en main. */
export function PermsHelp({
  stalled = false,
  allowRepair,
  reason,
  connection,
  showHelp = true,
  recheck
}: {
  stalled?: boolean
  allowRepair: boolean
  reason?: string
  connection?: TasksConnection
  showHelp?: boolean
  recheck: () => void | Promise<void>
}): React.JSX.Element | null {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [result, setResult] = useState<RepairFeedback | null>(null)
  const generation = useRef(0)
  // La ayuda pertenece a esta vista y conexión. Una respuesta tardía no debe volver a consultar otra.
  useLayoutEffect(() => {
    const current = generation.current
    setOpen(false)
    setResult(null)
    return () => {
      generation.current = current + 1
    }
  }, [connection])
  // El permiso pendiente puede cambiar antes o después de que responda el diálogo.
  useLayoutEffect(() => {
    setOpen(false)
    setResult((value) => (value === 'working' || value === 'partial' || value === 'reset' ? value : null))
  }, [reason])
  const completed = result === 'partial' || result === 'reset'
  const repair = async (): Promise<void> => {
    if (!allowRepair || result === 'working' || completed) return
    const current = generation.current
    setResult('working')
    const response = await cw('computer:repairPermissions').catch(() => 'failed' as const)
    if (current !== generation.current) return
    // La respuesta del diálogo puede quedar obsoleta. Solo la lectura de la vista confirma el acceso.
    if (response === 'ready') {
      await recheck()
      if (current === generation.current) setResult(null)
      return
    }
    setResult(response === 'cancelled' ? null : response)
    if (response !== 'cancelled') void recheck()
  }
  const notice = result ? (
    <p role="status" className="font-medium text-fg">
      {t(`wizard.perms.result.${result}`, { app: DISPLAY_NAME })}
    </p>
  ) : null
  if (!showHelp) return completed ? notice : null
  const canRepair = allowRepair && !completed
  const previousVersionHint = !open && !result && canRepair && (reason === 'both' || reason === 'accessibility' || reason === 'screen')
  return (
    <div className="mt-3 text-left text-[13px] leading-[18px]">
      {completed && notice}
      {previousVersionHint && <p className="mb-1 text-muted">{t('wizard.perms.help.previous', { app: DISPLAY_NAME })}</p>}
      <button
        type="button"
        className={stalled ? 'font-medium text-accent underline underline-offset-2' : 'text-accent underline-offset-2 hover:underline'}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {t('wizard.perms.help.toggle')}
      </button>
      {open && (
        <div className="mt-2 space-y-2 rounded-ctl bg-inset px-3.5 py-3 text-muted">
          <p>{t('wizard.perms.help.intro', { app: DISPLAY_NAME })}</p>
          {canRepair && <p>{t('wizard.perms.help.repair', { app: DISPLAY_NAME })}</p>}
          {!completed && notice}
          <div className="flex flex-wrap gap-2">
            {canRepair && (
              <Button variant="secondary" disabled={result === 'working'} onClick={() => void repair()}>
                <Wrench size={14} /> {t('wizard.perms.help.review')}
              </Button>
            )}
            <Button variant="secondary" onClick={() => void call('app:relaunch')}>
              <RotateCw size={14} /> {t('wizard.perms.help.restart', { app: DISPLAY_NAME })}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
