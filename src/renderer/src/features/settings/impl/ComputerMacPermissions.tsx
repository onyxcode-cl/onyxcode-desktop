import { useCallback, useEffect, useRef, useState } from 'react'
import { DISPLAY_NAME } from '@shared/brand'
import type { ComputerStatus } from '@shared/ipc-tasks'
import { permissionIssue } from '@shared/mac-permissions'
import { permissionsComponent } from '@shared/preflight'
import { Button } from '../../../components/Button'
import { useT } from '../../../lib/i18n'
import { useMacSettingsReturn } from '../../../lib/useMacSettingsReturn'
import { AppLocationNotice, PermsHelp } from '../../onboarding/PermsNotices'
import { permissionHint } from '../../onboarding/preflight-view'
import { cw, hasTasksBridge } from '../../tasks/bridge'
import { Badge, Card, Row, SubTitle } from './ui'

/** Lee al ayudante directamente, incluso sin iniciar una sesión de trabajo ni conectar el motor. */
export function ComputerMacPermissions(): React.JSX.Element | null {
  const t = useT()
  const [status, setStatus] = useState<ComputerStatus | null>(null)
  const [checking, setChecking] = useState(true)
  const [asking, setAsking] = useState(false)
  const latest = useRef(0)
  const retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const available = hasTasksBridge()

  const invalidate = useCallback((): number => {
    clearTimeout(retry.current)
    return ++latest.current
  }, [])
  const refresh = useCallback(
    (settle = false): Promise<void> => {
      const id = invalidate()
      setChecking(true)
      const read = async (repeat: boolean): Promise<void> => {
        const s = await cw('computer:status').catch(() => null)
        if (id !== latest.current) return
        // La ubicación se obtiene de la app aunque falle el ayudante. Conservar los permisos
        // ya comprobados sin perder el aviso de una copia montada o temporal.
        if (repeat || s?.helperOk) setStatus(s)
        else if (s) {
          setStatus((previous) => {
            if (!previous?.helperOk) return s
            const macRepairUnavailable = s.macRepairUnavailable ?? previous.macRepairUnavailable
            return { ...previous, location: s.location, macRepairUnavailable }
          })
        }
        setChecking(false)
        // Tras autorizar, el ayudante puede tardar en responder o en reflejar lo que ya ve la app.
        const issue = s && permissionIssue(s)
        if (repeat && (!s?.helperOk || issue?.endsWith('-helper') || (settle && issue && !s.location)))
          retry.current = setTimeout(() => void read(false), 1200)
      }
      return read(true)
    },
    [invalidate]
  )
  useEffect(() => {
    if (!available) return
    void refresh()
    return () => {
      invalidate()
    }
  }, [available, refresh, invalidate])
  useMacSettingsReturn(() => void refresh(true), available && !asking)

  if (!available) return null
  const { reason, canRequestPermission: canAsk, canRepairPermission } = permissionsComponent(status)
  const grant = async (): Promise<void> => {
    if (!canAsk || checking || asking) return
    const id = invalidate()
    setAsking(true)
    await cw('computer:requestPermissions').catch(() => undefined)
    setAsking(false)
    if (id === latest.current) void refresh(true)
  }
  const badge = (ok: boolean): React.JSX.Element => (
    <Badge tone={ok ? 'ok' : 'muted'}>{t(ok ? 'preflight.state.ready' : 'preflight.state.pending')}</Badge>
  )

  return (
    <>
      <SubTitle>{t('preflight.perms.title')}</SubTitle>
      <Card>
        {status?.helperOk && (
          <>
            <Row label={t('tasksComputer.perms.accessibility')}>{badge(status.accessibility)}</Row>
            <Row label={t('tasksComputer.perms.screen')}>{badge(status.screenRecording)}</Row>
          </>
        )}
        <div className="px-4 py-3">
          <div role="status" className="text-xs text-muted">
            {checking
              ? t('settings.doctor.checking')
              : reason && !status?.location
                ? t(permissionHint(reason), { app: DISPLAY_NAME })
                : null}
          </div>
          <AppLocationNotice location={status?.location} />
          <div className="mt-2 flex flex-wrap gap-2">
            {canAsk && (
              <Button size="sm" variant="primary" loading={asking} disabled={checking || asking} onClick={() => void grant()}>
                {t('preflight.perms.grant')}
              </Button>
            )}
            <Button size="sm" variant="secondary" disabled={checking || asking} onClick={() => void refresh()}>
              {t('preflight.recheck')}
            </Button>
          </div>
          {status?.helperOk && !status.location && reason && (
            <PermsHelp
              reason={reason}
              showHelp={!!canAsk}
              allowRepair={canAsk === true && canRepairPermission === true}
              recheck={refresh}
            />
          )}
        </div>
      </Card>
    </>
  )
}
