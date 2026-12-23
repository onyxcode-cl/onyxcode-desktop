import { approvalModes as modes, type ApprovalMode } from '@shared/approval-mode'
import { useLayoutEffect, useRef } from 'react'
import { Shield, ShieldAlert, ShieldCheck } from 'lucide-react'
import { useT } from '../lib/i18n'
import { ChipMenu, type ChipMenuOption } from './ChipMenu'
import { confirmDialog } from './ConfirmDialog'

export type { ApprovalMode }

interface Props {
  scope: 'code' | 'tasks' | 'chat' | 'routines'
  value: ApprovalMode
  onSelect: (mode: ApprovalMode) => void
  testId: string
  confirmFull?: boolean
  /** Rutinas: qué significa «Acceso completo» depende de dónde trabaja. */
  fullHint?: string
  notice?: string
  disabled?: boolean
  disableAuto?: boolean
  disableFull?: boolean
}

export function ApprovalModeChip({
  scope,
  value,
  onSelect,
  testId,
  confirmFull = true,
  fullHint,
  notice,
  disabled,
  disableAuto,
  disableFull
}: Props): React.JSX.Element {
  const t = useT()
  const generation = useRef(0)
  useLayoutEffect(
    () => () => {
      generation.current++
    },
    [value, disabled, disableFull, scope]
  )
  const Icon = value === 'manual' ? Shield : value === 'auto' ? ShieldCheck : ShieldAlert
  const options: ChipMenuOption[] = modes.map((id) => ({
    id,
    label: t(`code.mode.${id}`),
    shortLabel: t(`code.mode.${id}.short`),
    hint: id === 'bypass' && fullHint ? fullHint : scope !== 'code' ? t(`code.mode.${scope}.${id}`) : t(`code.mode.${id}.hint`),
    tone: id === 'bypass' ? 'warning' : undefined,
    disabled: id === 'bypass' ? disableFull : id === 'auto' ? disableAuto : false
  }))

  const select = async (id: string): Promise<void> => {
    const next = modes.find((mode) => mode === id)
    if (!next || disabled || options.find((o) => o.id === next)?.disabled) return
    const request = ++generation.current
    // Overdrive confirma al cambiar de entorno (`selectTaskApproval`), con o sin consentimiento previo del equipo.
    if (confirmFull && next === 'bypass' && value !== next && scope !== 'tasks') {
      const ok = await confirmDialog({
        title: t('code.mode.confirm'),
        message: scope === 'code' ? t('code.mode.confirmDetail') : t(`code.mode.${scope}.bypass`),
        confirmLabel: t('code.mode.bypass'),
        focusCancel: true,
        danger: true
      })
      if (!ok || request !== generation.current) return
    }
    onSelect(next)
  }

  return (
    <ChipMenu
      name={t('code.mode.title')}
      heading={t('code.mode.heading')}
      help={{ label: t('code.mode.learn'), text: t('code.mode.note') }}
      value={value}
      valueLabel={t(`code.mode.${value}`)}
      onSelect={(id) => void select(id)}
      allowReselect
      options={options}
      icon={<Icon size={14} aria-hidden />}
      tone={value === 'bypass' ? 'warning' : undefined}
      disabled={disabled}
      collapseClass={scope === 'code' ? 'inline desk:@max-[56rem]:sr-only' : scope === 'routines' ? '' : 'inline desk:@max-[34rem]:sr-only'}
      shortClass={scope === 'code' ? 'hidden desk:@max-[56rem]:inline desk:@max-[48rem]:sr-only' : ''}
      chevronClass={scope === 'code' ? 'block desk:@max-[48rem]:hidden' : scope === 'routines' ? '' : 'block desk:@max-[34rem]:hidden'}
      notice={notice}
      testId={testId}
    />
  )
}
