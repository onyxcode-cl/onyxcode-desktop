/** La carpeta y el nivel de permisos son controles independientes. */
import { FolderOpen, Shield } from 'lucide-react'
import { ChipMenu } from '../../../components/ChipMenu'
import { useT } from '../../../lib/i18n'
import { AutoModeChip } from './AutoModeChip'
import { FolderMenu } from './FolderMenu'
import { continueInOtherFolder } from './actions'
import { useTasks } from './store'
import { chatFolderDate, isChatFolderForDisplay, isChatFolderPath } from './unified'
import { baseName } from './util'

/** La cabecera indica la carpeta. En una conversación aislada también permite continuar en otra. */
export function UnifiedScopeChip({ className = '', plain = false }: { className?: string; plain?: boolean }): React.JSX.Element {
  const t = useT()
  const full = useTasks((s) => s.conn?.fullAccess ?? s.fullAccess)
  const folder = useTasks((s) => s.folder)
  const chatOpen = useTasks((s) => !!s.activeTaskId)
  // Carpeta automática de este chat (ruta real) = «Sin carpeta elegida»; un chat antiguo (solo por su forma) se nombra «Chat sin carpeta».
  const date = folder && !isChatFolderPath(folder) && isChatFolderForDisplay(folder) ? chatFolderDate(folder) : null
  const label = !folder
    ? t('tasksComputer.unified.noFolderChat')
    : isChatFolderPath(folder)
      ? t('tasksComputer.unified.noFolderChat')
      : isChatFolderForDisplay(folder)
        ? t(date ? 'tasksComputer.unified.chatFolderNameDate' : 'tasksComputer.unified.chatFolderName', { date: date ?? '' })
        : plain
          ? baseName(folder)
          : t('tasksComputer.unified.folder', { name: baseName(folder) })
  // Con un chat abierto el chip es un menú: el chat no cambia de carpeta, se puede seguir en otra con una tarea nueva.
  if (chatOpen && !full) {
    return (
      <ChipMenu
        name={t('tasksComputer.unified.continueMenu')}
        valueLabel={label}
        icon={plain ? <FolderOpen size={14} aria-hidden /> : <Shield size={14} aria-hidden />}
        value="here"
        note={t('tasksComputer.unified.continueNote')}
        testId="unified-scope-chip"
        labelClass="max-w-[160px] truncate"
        collapseClass="inline desk:@max-[40rem]:sr-only"
        chevronClass="block desk:@max-[40rem]:hidden"
        className={`min-w-0 shrink ${className}`}
        options={[
          {
            id: 'elsewhere',
            action: true,
            label: t('tasksComputer.unified.continueElsewhere'),
            hint: t('tasksComputer.unified.continueElsewhereHint'),
            icon: <FolderOpen size={14} aria-hidden />
          }
        ]}
        onSelect={() => void continueInOtherFolder()}
      />
    )
  }
  const Icon = full || plain ? FolderOpen : Shield
  const style = plain ? 'gap-1.5 text-sm font-medium' : 'gap-1 rounded-full border border-border px-2 py-0.5 text-xs'
  return (
    <span
      data-testid="unified-scope-chip"
      title={folder ?? t('tasksComputer.unified.scopeTitle')}
      className={`flex max-w-[220px] shrink-0 items-center whitespace-nowrap text-fg ${style} ${className}`}
    >
      <Icon size={plain ? 14 : 12} aria-hidden className="shrink-0" /> <span className="truncate">{label}</span>
    </span>
  )
}

/** Inicio de Overdrive, tanto en la vista unificada como en la clásica. */
export function ScopePicker({ disabled }: { disabled?: boolean }): React.JSX.Element {
  const off = useTasks((s) => s.phase === 'starting' || s.sending || s.changingApproval)
  return (
    <div data-testid="scope-picker" className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-center gap-2 px-6">
      <FolderMenu variant="chip" placement="bottom" disabled={disabled || off} />
      <AutoModeChip disabled={disabled} />
    </div>
  )
}
