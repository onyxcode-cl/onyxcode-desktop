/** Un único selector en el inicio y la conversación, con o sin el puente de apps. */
import { useEffect, useState } from 'react'
import { useT } from '../../../lib/i18n'
import { ApprovalModeChip } from '../../../components/ApprovalModeChip'
import { platformCaps } from '../../../lib/platform'
import { selectTaskApproval } from './actions'
import { useTasks } from './store'
import { taskApprovalMode, useUnified } from './unified'

export function AutoModeChip({ disabled, plain }: { disabled?: boolean; plain?: boolean } = {}): React.JSX.Element {
  const t = useT()
  const wantAuto = useUnified((s) => s.wantAuto)
  const lastAuto = useUnified((s) => s.lastAuto)
  const mode = useTasks((s) => taskApprovalMode(s, { wantAuto, lastAuto }))
  const unavailable = useTasks((s) => s.phase === 'starting' || s.sending || s.changingApproval || !!s.pendingFullAccess)
  const disableFull = useTasks((s) => !!s.policy?.disableFullAccess || !!s.fullAccessInfo?.disabled)
  const disableAuto = useTasks((s) => !!s.policy?.disableAutoMode || !!s.autoMode?.policyDisabled)
  const approval = useTasks((s) => (s.autoApprovedNotice?.sessionId === s.activeTaskId ? s.autoApprovedNotice : null))
  const [notice, setNotice] = useState<string>()
  useEffect(() => {
    const remaining = approval ? approval.at + 5000 - Date.now() : 0
    if (!approval || remaining <= 0) {
      setNotice(undefined)
      return
    }
    setNotice(t('tasksComputer.auto.approved', { summary: approval.summary }))
    const timer = setTimeout(() => setNotice(undefined), remaining)
    return () => clearTimeout(timer)
  }, [approval, t])

  return (
    <ApprovalModeChip
      value={mode}
      notice={notice}
      testId="auto-mode-chip"
      scope="tasks"
      plain={plain}
      disabled={disabled || unavailable}
      disableFull={!platformCaps().computer || disableFull}
      disableAuto={disableAuto}
      onSelect={(mode) => void selectTaskApproval(mode)}
    />
  )
}
